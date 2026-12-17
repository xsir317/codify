import type { acpRpc } from './acp-rpc.ts'
import {
  openCodeModel,
  type OpenCodeProgress,
  type OpenCodeJob,
} from '../packages/shared/src/opencode.ts'

export type AcpConnect = typeof acpRpc
interface AcpInput {
  connect: AcpConnect
  executable: string
  cwd: string
  db: string
  mode: OpenCodeJob['mode']
  sessionId?: string
  text: string
  signal: AbortSignal
  beforePrompt: () => void
  onProgress?: (p: OpenCodeProgress) => void
}
type AcpOutcome =
  | { state: 'complete'; sessionId: string; tools: string[]; text: string }
  | { state: 'cancelled'; sessionId: string }
  | { state: 'offline' | 'invalid' | 'unknown' | 'lost' }

function checkConfig(options: unknown) {
  if (!Array.isArray(options)) throw new Error('缺少会话配置')
  for (const [id, expected] of [
    ['model', openCodeModel],
    ['mode', 'build'],
  ] as const) {
    const values = options.filter((o) => o.id === id)
    if (values.length !== 1 || values[0].currentValue !== expected) throw new Error('会话配置不匹配')
  }
}

// Notifications are untrusted. Only emit fixed progress codes while collecting the
// final reply. Tool output, arguments, raw text deltas and thoughts stay local.
function updates(input: AcpInput) {
  const tools = new Map<string, { name: string; complete: boolean }>()
  let text = '',
    last: OpenCodeProgress | undefined
  function progress(p: OpenCodeProgress) {
    if (last !== p) input.onProgress?.(p)
    last = p
  }
  function onUpdate(update: any) {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content?.type !== 'text' || typeof update.content.text !== 'string') throw new Error()
        text += update.content.text
        if (text.length > 2000) throw new Error()
        progress('responding')
        return
      case 'tool_call':
      case 'tool_call_update': {
        const { toolCallId: id, status } = update
        if (typeof id !== 'string' || !id) throw new Error()
        if (update.sessionUpdate === 'tool_call') {
          const name = update.name ?? update.kind
          if (tools.has(id) || !(name === 'read' || (input.mode === 'edit' && name === 'edit')))
            throw new Error()
          tools.set(id, { name, complete: false })
        }
        const tool = tools.get(id)
        if (
          !tool ||
          tool.complete ||
          (update.name != null && update.name !== tool.name) ||
          (update.kind != null && update.kind !== tool.name) ||
          ![undefined, 'pending', 'in_progress', 'completed'].includes(status)
        )
          throw new Error()
        tool.complete = status === 'completed'
        progress(tool.name === 'read' ? 'reading' : 'editing')
        return
      }
      case 'config_option_update':
        checkConfig(update.configOptions)
        return
      case 'agent_thought_chunk':
      case 'available_commands_update':
      case 'session_info_update':
      case 'usage_update':
        return
      default:
        throw new Error('未识别的会话事件')
    }
  }
  return {
    onUpdate,
    tools,
    result(sessionId: string): AcpOutcome {
      if (!text.trim() || [...tools.values()].some((t) => !t.complete)) return { state: 'invalid' }
      return { state: 'complete', sessionId, text, tools: [...tools.values()].map((t) => t.name) }
    },
  }
}

// One process per turn, same private DB and cwd as the CLI. No cwd, model or
// native session supplied by the browser. No history replay on resume.
export async function acpTurn(input: AcpInput): Promise<AcpOutcome> {
  const { signal, cwd, db, executable } = input
  let sessionId = input.sessionId
  let rpc: ReturnType<AcpConnect> | undefined
  let phase: 'handshake' | 'session' | 'prompt' = 'handshake'
  let grace: ReturnType<typeof setTimeout> | undefined
  const events = updates(input)
  const close = () => {
    void rpc?.close()
  }
  const cancel = () => {
    if (phase !== 'prompt') return close()
    try {
      rpc!.notify('session/cancel', { sessionId })
    } catch {
      return close()
    }
    grace = setTimeout(close, 3000)
  }
  if (signal.aborted) return { state: 'unknown' }
  const handshake = setTimeout(close, 10000)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    rpc = input.connect({
      executable,
      cwd,
      db,
      onNotification(method, params) {
        if (method !== 'session/update') return
        if (sessionId && params?.sessionId !== sessionId) throw new Error('会话不匹配')
        const update = params?.update
        if (phase !== 'prompt') {
          if (!['available_commands_update', 'session_info_update'].includes(update?.sessionUpdate))
            throw new Error('拒绝历史回放')
          return
        }
        events.onUpdate(update)
      },
    })
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'Codify', version: '0.1' },
    })
    clearTimeout(handshake)
    if (
      init?.protocolVersion !== 1 ||
      init.agentInfo?.name !== 'OpenCode' ||
      !init.agentCapabilities?.sessionCapabilities?.resume ||
      !init.agentCapabilities?.sessionCapabilities?.list
    )
      return { state: 'invalid' }
    phase = 'session'
    signal.throwIfAborted()
    if (sessionId) {
      // One isolated database per binding. No fallback to the latest or a new session.
      const listing = await rpc.request('session/list', { cwd })
      if (!Array.isArray(listing?.sessions)) return { state: 'invalid' }
      if (!listing.sessions.some((s: { sessionId: string }) => s.sessionId === sessionId))
        return { state: listing.nextCursor ? 'invalid' : 'lost' }
      signal.throwIfAborted()
    }
    const opened = await rpc.request(sessionId ? 'session/resume' : 'session/new', {
      cwd,
      mcpServers: [],
      ...(sessionId ? { sessionId } : {}),
    })
    if (sessionId && opened.sessionId !== undefined && opened.sessionId !== sessionId)
      return { state: 'invalid' }
    sessionId ??= opened.sessionId
    if (typeof sessionId !== 'string' || !/^ses_[a-zA-Z0-9_-]{6,100}$/.test(sessionId))
      return { state: 'invalid' }
    checkConfig(opened.configOptions)
    signal.throwIfAborted()
    input.beforePrompt()
    phase = 'prompt'
    const end = await rpc.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: input.text }],
    })
    if (signal.aborted) {
      if (end?.stopReason === 'cancelled' && events.tools.size === 0)
        return { state: 'cancelled', sessionId }
      return { state: 'unknown' }
    }
    if (end?.stopReason !== 'end_turn') return { state: 'unknown' }
    return events.result(sessionId)
  } catch (error) {
    if (phase === 'prompt' || signal.aborted) return { state: 'unknown' }
    if (phase === 'handshake' && !(error instanceof Error && 'code' in error))
      return { state: 'offline' }
    return { state: 'invalid' }
  } finally {
    clearTimeout(handshake)
    clearTimeout(grace)
    signal.removeEventListener('abort', cancel)
    await rpc?.close()
  }
}
