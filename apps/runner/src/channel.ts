import { createPublicKey, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import WebSocket from 'ws'
import type { MainSyncRequest, MainSyncResult } from '../../../packages/shared/src/main-sync.ts'
import {
  checkEnvelope,
  maxChannelBytes,
  type Envelope,
  type MainAnswer,
  type MainQuery,
  type NodeAction,
  type Reply,
} from '../../../packages/shared/src/protocol.ts'

export type Link = Awaited<ReturnType<typeof connectNode>>

export async function connectNode(
  url: string,
  pair: string,
  resolveMain?: (projectId: string) => string,
  syncMain?: (request: MainSyncRequest) => MainSyncResult,
) {
  if (!url.startsWith('wss://')) throw new Error('需要 WSS 通道')
  const read = (name: string) => readFileSync(join(pair, name))
  const publicKey = createPublicKey(read('control.pub'))
  const socket = new WebSocket(url, {
    ca: read('channel.crt'),
    handshakeTimeout: 5000,
    maxPayload: maxChannelBytes,
    perMessageDeflate: false,
    headers: { Authorization: 'Bearer ' + read('node.token').toString(), 'X-Codify-Runner': 'local' },
  })
  const pending = new Map<string, { resolve: (value: Reply) => void; reject: () => void }>()
  socket.on('error', () => socket.terminate())
  socket.on('close', () => {
    for (const request of pending.values()) request.reject()
    pending.clear()
  })
  const timer = setTimeout(() => socket.terminate(), 6000)
  let sessionId: string
  try {
    const [raw] = await Promise.race([
      once(socket, 'message'),
      once(socket, 'close').then(() => {
        throw new Error('注册失败')
      }),
    ])
    sessionId = JSON.parse(raw.toString()).sessionId
    if (!sessionId) throw new Error('未分配会话')
  } catch (error) {
    socket.terminate()
    throw error
  } finally {
    clearTimeout(timer)
  }

  socket.on('message', (raw) => {
    try {
      const reply = JSON.parse(raw.toString()) as Envelope<Reply | MainQuery>
      checkEnvelope(reply, sessionId, Date.now())
      if (reply.data.type === 'main:query' || reply.data.type === 'main:sync') {
        const query = reply.data
        let data: MainAnswer
        if (query.type === 'main:query') {
          data = { type: 'main:answer', projectId: query.projectId, sha: null }
        } else {
          const { projectId, base } = query.request
          data = { type: 'main:sync-answer', projectId, base, result: null }
        }
        try {
          if (data.type === 'main:answer') data.sha = resolveMain?.(data.projectId) ?? null
          else if (query.type === 'main:sync') data.result = syncMain?.(query.request) ?? null
        } catch {
          // Do not forward raw Git errors, file content or stale results.
        }
        const answer: Envelope<MainAnswer> = {
          version: 1,
          sessionId,
          id: reply.id,
          sentAt: Date.now(),
          data,
        }
        const serialized = JSON.stringify(answer)
        if (data.type === 'main:sync-answer' && Buffer.byteLength(serialized) > maxChannelBytes) {
          data.result = null
          socket.send(JSON.stringify(answer))
        } else socket.send(serialized)
        return
      }
      pending.get(reply.id)?.resolve(reply.data)
      pending.delete(reply.id)
    } catch {
      socket.terminate()
    }
  })
  function send(data: NodeAction) {
    return new Promise<Reply>((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(new Error('节点已离线'))
      const id = randomUUID()
      const timer = setTimeout(() => socket.terminate(), 5000)
      pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer)
          resolve(r)
        },
        reject: () => {
          clearTimeout(timer)
          reject(new Error('节点会话已断开'))
        },
      })
      socket.send(JSON.stringify({ version: 1, id, sessionId, sentAt: Date.now(), data }))
    })
  }
  async function close() {
    if (socket.readyState === WebSocket.CLOSED) return
    const done = once(socket, 'close')
    socket.close()
    await done
  }
  return { send, close, publicKey, online: () => socket.readyState === WebSocket.OPEN }
}
