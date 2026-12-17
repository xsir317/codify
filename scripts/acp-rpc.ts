import { spawn } from 'node:child_process'

const maxFrame = 1024 * 1024
const maxOutput = 8 * maxFrame
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

export function acpRpc(options: {
  executable: string
  cwd: string
  db: string
  onNotification: (method: string, params: any) => void
}) {
  const child = spawn(options.executable, ['acp'], {
    cwd: options.cwd,
    env: { ...process.env, OPENCODE_DB: options.db },
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const pending = new Map<number, Pending>()
  let nextId = 1,
    closed = false
  function stop() {
    if (closed) return
    closed = true
    for (const item of pending.values()) item.reject(new Error('ACP 通信已中断，不能确认请求结果。'))
    pending.clear()
    child.stdin.destroy()
    child.stdout.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => {
      stop()
      resolve()
    }),
  )
  child.on('error', stop)
  child.stdin.on('error', stop)

  function send(fields: object) {
    if (closed) throw new Error('ACP 连接已关闭。')
    const line = JSON.stringify({ jsonrpc: '2.0', ...fields }) + '\n'
    if (Buffer.byteLength(line) > maxFrame || child.stdin.writableLength > maxFrame)
      throw new Error('ACP 写入超过限制。')
    child.stdin.write(line)
  }
  async function receive(message: any) {
    if (message?.jsonrpc !== '2.0') throw new Error()
    const { id, method, params } = message
    if ('method' in message) {
      if (typeof method !== 'string' || !method || 'result' in message || 'error' in message)
        throw new Error()
      if (!('id' in message)) {
        await options.onNotification(method, params)
        return
      }
      // 双向请求分别编号，Agent 请求可能与本端尚未完成的请求使用相同 ID。
      if (typeof id !== 'string' && !Number.isSafeInteger(id)) throw new Error()
      if (method === 'session/request_permission')
        send({ id, result: { outcome: { outcome: 'cancelled' } } })
      else send({ id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    const item = pending.get(id)
    const hasResult = 'result' in message
    const hasError = 'error' in message
    if (!item || 'params' in message || hasResult === hasError) throw new Error()
    if (hasError) {
      const { code, message: detail } = message.error
      if (!Number.isSafeInteger(code) || typeof detail !== 'string') throw new Error()
      item.reject(Object.assign(new Error('OpenCode 拒绝了 ACP 请求。'), { code }))
    } else item.resolve(message.result)
    pending.delete(id)
  }
  async function read() {
    // 一个 UTF-8 字符可能跨两个数据块，先按字节分行再解码。
    const frame = Buffer.allocUnsafe(maxFrame)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let offset = 0,
      total = 0
    for await (const chunk of child.stdout) {
      total += chunk.length
      if (total > maxOutput) throw new Error()
      let start = 0
      while (start < chunk.length && !closed) {
        const newline = chunk.indexOf(10, start)
        const end = newline === -1 ? chunk.length : newline
        if (offset + end - start > maxFrame) throw new Error()
        offset += chunk.copy(frame, offset, start, end)
        if (newline === -1) break
        await receive(JSON.parse(decoder.decode(frame.subarray(0, offset))))
        offset = 0
        start = end + 1
      }
    }
  }
  // 通知处理异常时终止连接，即使后面紧跟着成功响应也丢弃。
  void read().then(stop, stop)

  return {
    request(method: string, params: unknown): Promise<any> {
      return new Promise((resolve, reject) => {
        const id = nextId++
        send({ id, method, params })
        pending.set(id, { resolve, reject })
      })
    },
    notify(method: string, params: unknown) {
      send({ method, params })
    },
    close() {
      stop()
      return exited
    },
  }
}
