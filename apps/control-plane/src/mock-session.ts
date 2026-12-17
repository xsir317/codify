import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { ApiError } from './api-error.ts'
import { mockAgentSessions as native, type agentSessions } from './schema.ts'
import type { Transaction } from './store.ts'
import type { ThreadState } from './thread-state.ts'

type Binding = Pick<typeof agentSessions.$inferSelect, 'threadId' | 'bindingId' | 'nativeId'>
const match = (ref: Binding) =>
  and(
    eq(native.id, ref.nativeId),
    eq(native.threadId, ref.threadId),
    eq(native.bindingId, ref.bindingId),
  )

// The local adapter participates in the message transaction. A real engine
// must instead reconcile its own request id after a disconnect.
export async function startMockSession(
  tx: Transaction,
  threadId: string,
  bindingId: string,
  lastMessageId?: string,
) {
  const id = randomUUID()
  await tx
    .insert(native)
    .values({ id, bindingId, threadId, turns: lastMessageId ? 1 : 0, lastMessageId })
  return id
}

export async function resumeMockSession(tx: Transaction, ref: Binding, lastMessageId: string) {
  const [previous] = await tx.select().from(native).where(match(ref)).for('update')
  if (!previous) throw new ApiError(409, '工作会话已失效，请新开关联对话。')
  await tx
    .update(native)
    .set({ lastMessageId, turns: previous.turns + 1 })
    .where(match(ref))
  return previous.lastMessageId ?? undefined
}

export async function disposeMockSession(tx: Transaction, ref: Binding) {
  await tx.delete(native).where(match(ref))
  // Never dispose another thread's data, even if the returned id is wrong.
  const [conflict] = await tx.select({ id: native.id }).from(native).where(eq(native.id, ref.nativeId))
  return !conflict
}

export function recallReply(state: ThreadState, text: string, previousId?: string) {
  if (!/^我上一条说了什么[？?]?$/.test(text)) return
  const turn = state.turns.find((m) => m.clientMessageId === previousId)
  return turn ? '你上一条发给我的消息是「' + turn.text + '」。' : '这段工作会话里还没有更早的消息。'
}
