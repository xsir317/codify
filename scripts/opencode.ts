import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { runOpenCode, disposeOpenCode, probeOpenCode } from './opencode-client.ts'
import type { BridgeRequest, BridgeReply } from '../apps/control-plane/src/opencode-channel.ts'
import { openCodeModel, type OpenCodeProgress } from '../packages/shared/src/opencode.ts'

async function main() {
  const version = await probeOpenCode()
  const pipe = spawn(
    'docker',
    ['compose', 'exec', '-T', 'control', 'node', 'apps/control-plane/src/opencode-pipe.ts'],
    {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const stop = new AbortController()
  const end = () => stop.abort()
  process.once('SIGINT', end)
  process.once('SIGTERM', end)
  pipe.once('exit', end)
  pipe.once('error', end)
  pipe.stdin.on('error', end)
  const replies = createInterface({ input: pipe.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
  async function send(request: BridgeRequest): Promise<BridgeReply> {
    pipe.stdin.write(JSON.stringify(request) + '\n')
    const timeout = setTimeout(() => pipe.kill(), 10000)
    try {
      const next = await replies.next()
      if (next.done) throw new Error('控制面已断开，请检查 Compose 项目。')
      return JSON.parse(next.value)
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    await send({ type: 'start', version })
    console.log('OpenCode', version, openCodeModel, '已连接本机合成项目。停止此进程即可断开。')
    while (!stop.signal.aborted) {
      const { job, dispose } = await send({ type: 'poll' })
      if (dispose) {
        await disposeOpenCode(dispose)
        await send({ type: 'cleaned', bindingId: dispose })
        continue
      }
      if (!job) {
        await delay(750)
        continue
      }
      const cancel = new AbortController()
      const signal = AbortSignal.any([stop.signal, cancel.signal])
      console.log('开始', job.mode, job.requestId)
      let progress: OpenCodeProgress | undefined
      const result = runOpenCode(job, signal, (next) => {
        progress = next
      })
      try {
        while (!signal.aborted) {
          if (await Promise.race([result, delay(900, false)])) break
          if ((await send({ type: 'poll', progress })).abort) cancel.abort()
        }
        const receipt = await result
        await send({ type: 'finish', requestId: job.requestId, result: receipt })
        console.log(
          '回执',
          job.requestId,
          receipt.transport,
          receipt.fallback ? '备用' : '',
          receipt.ok
            ? '会话摘要 ' +
                createHash('sha256').update(receipt.sessionId).digest('hex').slice(0, 12) +
                ' 工具 ' +
                receipt.tools.join(',')
            : receipt.reason,
        )
      } finally {
        cancel.abort()
        await result
      }
    }
  } finally {
    end()
    pipe.stdin.end()
  }
}
main().catch((e) => {
  console.error('OpenCode 本机节点退出。', e instanceof Error ? e.message : '通信异常')
  process.exitCode = 1
})
