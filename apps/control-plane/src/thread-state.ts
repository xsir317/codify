import type { ProjectMode, ThreadTurn, ThreadSummary } from '../../../packages/shared/src/threads.ts'
import { ApiError } from './api-error.ts'

type Message = Pick<ThreadTurn, 'clientMessageId' | 'text'>
type Outcome = ({ runId: string; reply?: never } | { reply: string; runId?: never }) &
  Pick<ThreadTurn, 'intent'>
export interface ThreadState {
  status: ThreadSummary['status']
  project: ProjectMode
  sourceId?: string
  turns: (Message & Outcome & { at: string })[]
}
export function startThread(project: ProjectMode, sourceId?: string): ThreadState {
  return { status: 'OPEN', project, sourceId, turns: [] }
}
export function replay(thread: ThreadState, message: Message) {
  const existing = thread.turns.find((t) => t.clientMessageId === message.clientMessageId)
  if (existing && existing.text !== message.text) throw new ApiError(409, '同一条消息不能改写')
  return !!existing
}
export function appendTurn(thread: ThreadState, { clientMessageId, text }: Message, outcome: Outcome) {
  if (replay(thread, { clientMessageId, text })) return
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
