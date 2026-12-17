import type { Hold } from '../../../packages/shared/src/review.ts'
import type { TaskStatus } from '../../../packages/shared/src/model.ts'
import type { ProjectMode, ThreadTurn, ThreadSummary } from '../../../packages/shared/src/threads.ts'
import { ApiError } from './api-error.ts'
import { digest } from '../../../packages/shared/src/sign.ts'

type Message = Pick<ThreadTurn, 'clientMessageId' | 'text'> & {
  settingsVersion?: number
  fileIds?: string[]
  modelId?: string
  effortId?: string
}
type Outcome = ({ runId: string; reply?: never } | { reply: string; runId?: never }) &
  Pick<ThreadTurn, 'intent'>
export type Restriction = Pick<Hold, 'service' | 'action'>
export function carryRestrictions(input: Restriction[]) {
  const result = new Map<string, Restriction>()
  for (const { service, action } of input) result.set(service + '/' + action, { service, action })
  return [...result.values()]
}
export interface ThreadState {
  agent?: import('./agent-history.ts').AgentHistory
  messageOptions?: Record<string, string>
  testQueries?: Record<string, import('./test-data.ts').TestQueryRef>
  integratedCandidate?: string
  dependency?: import('../../../packages/shared/src/dependencies.ts').DependencyInstallation
  conflict?: { messageId: string; sha: string; binding: string; stale?: boolean; deferred?: boolean }
  mainUpdates?: Record<
    string,
    {
      paths: string[]
      conflicts: string[]
      automatic?: string[]
      options?: import('../../../packages/shared/src/main-sync.ts').MainSyncResult['options']
      installation?: string
    }
  >
  pendingBaseline?: {
    runId: string
    previous?: ThreadState['baseline']
    previousConflict?: ThreadState['conflict']
    dependency?: ThreadState['dependency']
  }
  freshMain?: true
  baseline?: { registeredBase: string; sha: string }
  restrictions?: Restriction[]
  status: ThreadSummary['status']
  project: ProjectMode
  sourceId?: string
  turns: (Message & Outcome & { at: string })[]
}
export function startThread(project: ProjectMode, sourceId?: string): ThreadState {
  return { status: 'OPEN', project, sourceId, turns: [] }
}
function optionDigest({ modelId, effortId, fileIds, settingsVersion }: Message) {
  if (settingsVersion) return digest([modelId ?? null, effortId ?? null, fileIds ?? [], settingsVersion])
  return modelId || effortId || fileIds?.length
    ? digest([modelId ?? null, effortId ?? null, fileIds ?? []])
    : undefined
}
export function replay(thread: ThreadState, message: Message) {
  const existing = thread.turns.find((t) => t.clientMessageId === message.clientMessageId)
  if (
    existing &&
    (existing.text !== message.text ||
      thread.messageOptions?.[message.clientMessageId] !== optionDigest(message))
  )
    throw new ApiError(409, '同一条消息不能改写')
  return !!existing
}
export function appendTurn(thread: ThreadState, message: Message, outcome: Outcome) {
  if (replay(thread, message)) return
  const { clientMessageId, text } = message
  const signature = optionDigest(message)
  if (signature) (thread.messageOptions ??= {})[clientMessageId] = signature
  if (thread.status !== 'OPEN') throw new ApiError(409, '对话已关闭')
  thread.turns.push({ clientMessageId, text, at: new Date().toISOString(), ...outcome })
}
// 只保存引用，排查证据、结论和版本每次读取时按当前身份重建。
export function threadTurns(thread: ThreadState, answers: Map<string, string>): ThreadTurn[] {
  return thread.turns.map(({ reply, ...turn }) => ({
    ...turn,
    answer: reply ?? answers.get(turn.runId!) ?? '当前无权查看本轮结果。',
  }))
}
export const activeStatuses: TaskStatus[] = [
  'CREATED',
  'REVIEWING',
  'QUEUED',
  'DISPATCHED',
  'RUNNING',
  'CHECKING',
]
export function closeBarrier(statuses: TaskStatus[], pending = false) {
  if (pending || statuses.includes('DELIVERING')) return '交付尚未结束，请先核对回执。'
  if (statuses.some((status) => activeStatuses.includes(status)))
    return '仍有工作在执行，请先停止本轮或等待完成。'
  return ''
}
type StopTarget = { revisionId: string; version: number }
export function canStop(status: TaskStatus, current: StopTarget, seen: Partial<StopTarget>) {
  if (seen.revisionId && seen.revisionId !== current.revisionId) return false
  if (['QUEUED', 'DISPATCHED', 'RUNNING'].includes(status)) return true
  // Discarding a pending proposal or stopping delivery must never be inferred
  // from a delayed request to stop a previous execution.
  return (
    ['PAUSED', 'AWAITING_SCOPE', 'AWAITING_REVISION', 'WAITING_EVIDENCE', 'DELIVERING'].includes(
      status,
    ) &&
    current.revisionId === seen.revisionId &&
    current.version === seen.version
  )
}
