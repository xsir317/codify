import type { AgentFile } from './agent-files.ts'

export type AgentStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'
export interface AgentTurnView {
  // A task can remain running while its agent has already handed off to the runner.
  isActive?: boolean
  external?: boolean
  transport?: string
  fallback?: boolean
  requestId: string
  status: AgentStatus
  modelId: string
  effortId?: string
  actualModelId?: string
  actualEffortId?: string
  files?: AgentFile[]
  artifact?: AgentFile
  usage?: { input: number; output: number; unit?: 'characters' | 'tokens' }
  tools?: string[]
  progress?: string
  question?: { id: string; text: string; options: string[] }
  supplements?: string[]
  queued?: { id: string; text: string }
  notice?: string
}

export type AgentEvent = {
  requestId: string
  agentSessionRef: string
  eventSeq: number
  type: 'accepted' | 'textDelta' | 'completed' | 'cancelled' | 'failed'
  text: string
}
export function newStream(agentSessionRef: string, requestId: string) {
  return {
    agentSessionRef,
    requestId,
    status: 'running' as AgentStatus,
    text: '',
    next: 1,
    seen: new Map<number, AgentEvent>(),
  }
}
// This cursor belongs to a single request. The public thread version is independent.
export function consume(stream: ReturnType<typeof newStream>, event: AgentEvent) {
  if (event.requestId !== stream.requestId || event.agentSessionRef !== stream.agentSessionRef)
    return 'foreign'
  const n = event.eventSeq
  if (!Number.isSafeInteger(n) || n < 1 || n > stream.next + 256) return 'conflict'
  const old = stream.seen.get(n)
  if (old) return old.type === event.type && old.text === event.text ? 'duplicate' : 'conflict'
  if (stream.status !== 'running') return 'late'
  if ((n === 1) !== (event.type === 'accepted')) return 'conflict'
  stream.seen.set(n, { ...event })
  if (n !== stream.next) return 'gap'
  while (stream.status === 'running') {
    const current = stream.seen.get(stream.next)
    if (!current) break
    stream.next++
    if (current.type === 'accepted') continue
    if (current.type === 'textDelta') stream.text += current.text
    else {
      stream.status = current.type
      stream.text = current.text
    }
  }
  return 'applied'
}

export function normalizeReply(
  agentSessionRef: string,
  requestId: string,
  text: string,
  incremental: boolean,
): AgentEvent[] {
  const events: AgentEvent[] = []
  function add(type: AgentEvent['type'], part: string) {
    events.push({ requestId, agentSessionRef, eventSeq: events.length + 1, type, text: part })
  }
  add('accepted', '')
  if (incremental) {
    const chars = Array.from(text),
      half = Math.ceil(chars.length / 2)
    add('textDelta', chars.slice(0, half).join(''))
    add('textDelta', chars.slice(half).join(''))
  }
  add('completed', text)
  return events
}
