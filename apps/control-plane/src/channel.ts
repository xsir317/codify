import type { IncomingMessage } from 'node:http'
import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:https'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import { checkSyncResult, type MainSyncRequest } from '../../../packages/shared/src/main-sync.ts'
import {
  checkEnvelope,
  maxChannelBytes,
  type Envelope,
  type MainAnswer,
  type MainQuery,
  type NodeAction,
  type Reply,
} from '../../../packages/shared/src/protocol.ts'

// Single-host demo enrollment. The node mounts only the public material
// and its own bearer token. The signing and TLS keys stay in a private volume.
export function credentials(state: string, pair: string, host = 'control') {
  const path = join(state, 'control.key')
  if (!existsSync(path)) {
    const { privateKey } = generateKeyPairSync('ed25519')
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' })
  }
  const privateKey = createPrivateKey(readFileSync(path))
  writeFileSync(
    join(pair, 'control.pub'),
    createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }),
  )
  const token = randomBytes(32).toString('base64url')
  writeFileSync(join(pair, 'node.token'), token, { mode: 0o600 })
  const keyPath = join(state, 'channel.key')
  const certPath = join(pair, 'channel.crt')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '30',
      '-subj',
      '/CN=' + host,
      '-addext',
      'subjectAltName=DNS:' + host,
      '-keyout',
      keyPath,
      '-out',
      certPath,
    ],
    { stdio: 'ignore' },
  )
  return { privateKey, token, key: readFileSync(keyPath), cert: readFileSync(certPath) }
}

function mainQueries(socket: WebSocket, sessionId: string) {
  const waiting = new Map<string, (answer?: MainAnswer) => void>()
  socket.once('close', () => {
    for (const finish of waiting.values()) finish()
  })
  function query(data: MainQuery) {
    return new Promise<MainAnswer>((resolve, reject) => {
      const id = randomUUID()
      const request: Envelope<MainQuery> = {
        version: 1,
        id,
        sessionId,
        sentAt: Date.now(),
        data,
      }
      function finish(answer?: MainAnswer) {
        clearTimeout(timeout)
        waiting.delete(id)
        if (answer) resolve(answer)
        else reject(new Error('无法核实主干提交'))
      }
      const serialized = JSON.stringify(request)
      if (Buffer.byteLength(serialized) > maxChannelBytes) throw new Error('主干比较请求过大')
      const timeout = setTimeout(finish, data.type === 'main:query' ? 3000 : 10000)
      waiting.set(id, finish)
      socket.send(serialized)
    })
  }
  async function resolveMain(projectId: string) {
    const answer = await query({ type: 'main:query', projectId })
    if (
      answer.type !== 'main:answer' ||
      answer.projectId !== projectId ||
      typeof answer.sha !== 'string' ||
      !/^[0-9a-f]{40}$/.test(answer.sha)
    )
      throw new Error('无法核实主干提交')
    return answer.sha
  }
  async function syncMain(request: MainSyncRequest) {
    const answer = await query({ type: 'main:sync', request })
    if (
      answer.type !== 'main:sync-answer' ||
      answer.projectId !== request.projectId ||
      answer.base !== request.base ||
      !answer.result
    )
      throw new Error('无法核实主干改动')
    checkSyncResult(request, answer.result)
    return answer.result
  }
  return { socket, resolveMain, syncMain, waiting }
}

export async function openChannel(
  keys: ReturnType<typeof credentials>,
  handle: (action: NodeAction) => Promise<Reply>,
  port: number,
) {
  const server = createServer({ cert: keys.cert, key: keys.key })
  const auth = Buffer.from('Bearer ' + keys.token)
  let current: ReturnType<typeof mainQueries> | undefined
  const ws = new WebSocketServer({
    server,
    path: '/ws/runner',
    maxPayload: maxChannelBytes,
    perMessageDeflate: false,
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const input = Buffer.from(req.headers.authorization ?? '')
      return (
        !current &&
        !req.headers.origin &&
        req.headers['x-codify-runner'] === 'local' &&
        auth.length === input.length &&
        timingSafeEqual(input, auth)
      )
    },
  })
  ws.on('connection', (socket) => {
    const sessionId = randomUUID()
    const queries = mainQueries(socket, sessionId)
    current = queries
    const cache = new Map<string, string>()
    let pending = Promise.resolve()
    let lastSeen = Date.now()
    const heartbeat = setInterval(() => {
      if (Date.now() - lastSeen > 15000) socket.terminate()
      else socket.ping()
    }, 5000)
    socket.on('pong', () => {
      lastSeen = Date.now()
    })
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      clearInterval(heartbeat)
      if (current === queries) current = undefined
    })
    socket.send(JSON.stringify({ sessionId }))
    socket.on('message', async (raw) => {
      try {
        if (current !== queries || socket.readyState !== WebSocket.OPEN) return
        const request = JSON.parse(raw.toString()) as Envelope<NodeAction | MainAnswer>
        const action = request.data
        // An HTTP transaction can hold a lock needed by a pending node action.
        // Resolve its read-only query independently of that serial queue.
        if (action.type === 'main:answer' || action.type === 'main:sync-answer') {
          checkEnvelope(request, sessionId, Date.now())
          queries.waiting.get(request.id)?.(action)
          return
        }
        pending = pending.then(async () => {
          if (current !== queries || socket.readyState !== WebSocket.OPEN) return
          checkEnvelope(request, sessionId, Date.now())
          const id = request.id
          const previous = cache.get(id)
          if (previous) {
            socket.send(previous)
            return
          }
          const data = await handle(action)
          const reply = JSON.stringify({ version: 1, id, sessionId, sentAt: Date.now(), data })
          cache.set(id, reply)
          if (cache.size > 128) cache.delete(cache.keys().next().value!)
          if (socket.readyState === WebSocket.OPEN) socket.send(reply)
        })
        await pending
      } catch {
        socket.close(1008, 'invalid request')
      }
    })
  })
  server.listen(port)
  await once(server, 'listening')
  return {
    online: () => current?.socket.readyState === WebSocket.OPEN,
    resolveMain: async (projectId: string) => {
      if (current?.socket.readyState !== WebSocket.OPEN) throw new Error('执行节点已离线')
      return current.resolveMain(projectId)
    },
    syncMain: async (request: MainSyncRequest) => {
      if (current?.socket.readyState !== WebSocket.OPEN) throw new Error('执行节点已离线')
      return current.syncMain(request)
    },
    port: (server.address() as { port: number }).port,
    close: async () => {
      current?.socket.terminate()
      ws.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
