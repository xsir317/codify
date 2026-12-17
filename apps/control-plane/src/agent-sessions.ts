import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import type { Role, Task } from '../../../packages/shared/src/model.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { ApiError } from './api-error.ts'
import { workAdapter } from './work-adapter.ts'
import { agentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import { readAgentSettings } from './agent-settings.ts'
import { releasePending } from './release-store.ts'
import {
  agentRequests,
  agentSessions as sessions,
  mockAgentSessions as native,
  tasks,
  threads,
} from './schema.ts'
import { expireAfter, sessionView } from './session-policy.ts'
import type { Transaction } from './store.ts'
import { activeStatuses, closeBarrier } from './thread-state.ts'

type Binding = typeof sessions.$inferSelect
type Thread = typeof threads.$inferSelect
const current = sql`${sessions.endReason} is distinct from 'replaced'`
const matches = and(
  eq(sessions.nativeId, native.id),
  eq(sessions.bindingId, native.bindingId),
  eq(sessions.threadId, native.threadId),
)
const scope = ({ actorId, projectId, repo, contextRead }: Role) =>
  digest({
    actorId,
    projectId,
    read: repo.read,
    denied: repo.denyRead ?? [],
    history: repo.history,
    context: contextRead ?? [],
  })
function bindings(tx: Transaction, ids: string[]) {
  return tx
    .select({ binding: sessions, found: native.id })
    .from(sessions)
    .leftJoin(native, matches)
    .where(and(inArray(sessions.threadId, ids), current))
}

export function agentSessionService(db: PostgresJsDatabase) {
  const service = { now: () => Date.now(), view, summaries, receive, verify, finish, close, sweep }
  const snapshot = (row: { binding: Binding; found: string | null }, busy: boolean) =>
    row.binding.endReason === 'closed'
      ? undefined
      : sessionView(
          row.binding.lastUsedAt,
          service.now(),
          busy,
          !!row.binding.endedAt || (row.binding.engine !== 'opencode' && !row.found),
        )

  async function view(tx: Transaction, id: string, busy: boolean) {
    const [row] = await bindings(tx, [id])
    return row && snapshot(row, busy)
  }
  async function summaries(tx: Transaction, rows: Thread[]) {
    const ids = rows.map((r) => r.id)
    const records = await bindings(tx, ids)
    const busy = new Set(rows.filter((r) => r.data.agent?.active).map((r) => r.id))
    const byRun = new Map<string, string>()
    for (const row of rows)
      for (const turn of row.data.turns) if (turn.runId) byRun.set(turn.runId, row.id)
    const working = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(inArray(tasks.id, [...byRun.keys()]), inArray(tasks.status, activeStatuses)))
    for (const { id } of working) busy.add(byRun.get(id)!)
    return new Map(
      records.map((row) => [row.binding.threadId, snapshot(row, busy.has(row.binding.threadId))]),
    )
  }

  // The caller holds the thread and its runs. Do not let message replay, a
  // platform command or reading the thread enter this adapter.
  async function receive(
    tx: Transaction,
    threadId: string,
    role: Role,
    messageId: string | undefined,
    busy: boolean,
    online: boolean,
    engine = 'mock-opencode',
  ) {
    if (busy) throw new ApiError(409, '请等待本轮结束或停止本轮。')
    const adapter = workAdapter(engine)
    const [row] = await bindings(tx, [threadId]).for('update', { of: sessions })
    const readScope = scope(role)
    if (row) {
      if (snapshot(row, busy)?.status === 'EXPIRED' || row.binding.endedAt)
        throw new ApiError(409, '工作会话已过期，请新开关联对话。')
      const { binding } = row
      if (binding.engine !== engine) throw new ApiError(409, '不能在原会话更换工作 AI。')
      if (binding.readScope === readScope) {
        const previousId = messageId ? await adapter.resume(tx, binding, messageId) : undefined
        if (messageId) await finish(tx, binding.bindingId)
        return { bindingId: binding.bindingId, previousId }
      }
      await retire(tx, binding, 'replaced', online)
    }
    const bindingId = randomUUID()
    const nativeId = await adapter.prepare(tx, threadId, bindingId, messageId)
    await tx.insert(sessions).values({
      engine,
      bindingId,
      threadId,
      nativeId,
      readScope,
      lastUsedAt: new Date(service.now()),
    })
    return { bindingId, previousId: undefined }
  }

  // A human reply or a scope confirmation can start a run without a new chat message.
  async function verify(
    tx: Transaction,
    chat: NonNullable<Task['workflow']['chat']>,
    role: Role,
    busy = false,
  ) {
    const [row] = await bindings(tx, [chat.threadId]).for('update', { of: sessions })
    if (!busy) {
      const [thread] = await tx
        .select({ data: threads.data })
        .from(threads)
        .where(eq(threads.id, chat.threadId))
      if (thread?.data.agent?.active) throw new ApiError(409, '这段对话仍有工作在执行。')
      // A scope/approval request already holds a run lock. Serialize on the
      // binding and read sibling states without reversing the thread lock order.
      const [other] = await tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(
            or(
              eq(tasks.id, chat.threadId),
              sql`${tasks.workflow}->'chat'->>'threadId' = ${chat.threadId}`,
            ),
            inArray(tasks.status, activeStatuses),
          ),
        )
        .limit(1)
      if (other) throw new ApiError(409, '这段对话仍有工作在执行，请等待本轮结束。')
    }
    if (!row && !chat.agentSessionRef && !chat.agentRequest) return // historical, unbound workflow
    if (chat.agentRequest) {
      const request = chat.agentRequest
      if (!chat.agentSessionRef || request.engine !== row?.binding.engine)
        throw new ApiError(409, '工作请求与绑定的执行者不符。')
      const [record] = await tx
        .select()
        .from(agentRequests)
        .where(and(eq(agentRequests.id, request.requestId), eq(agentRequests.threadId, chat.threadId)))
      if (!record || digest(record.selection) !== digest(request))
        throw new ApiError(409, '工作请求与已登记的模型或档位不符。')
      const settings = await readAgentSettings(tx, role.projectId)
      const current = agentOptions(settings, chat.agentRequest)
      if (current.warning) throw new ApiError(409, current.warning)
    }
    if (!row || row.binding.endedAt || snapshot(row, busy)?.status === 'EXPIRED')
      throw new ApiError(409, '工作会话已过期，请新开关联对话。')
    if (
      (chat.agentSessionRef && row.binding.bindingId !== chat.agentSessionRef) ||
      row.binding.readScope !== scope(role)
    )
      throw new ApiError(409, '工作会话或读取范围已变更，请重新核对。')
  }
  async function finish(tx: Transaction, bindingId: string) {
    await tx
      .update(sessions)
      .set({ lastUsedAt: new Date(service.now()) })
      .where(and(eq(sessions.bindingId, bindingId), isNull(sessions.endedAt)))
  }

  async function retire(
    tx: Transaction,
    binding: Binding,
    reason: NonNullable<Binding['endReason']>,
    online: boolean,
  ) {
    if (binding.cleanedAt) return
    const now = new Date(service.now())
    const cleaned = online && (await workAdapter(binding.engine).disposeSession(tx, binding))
    await tx
      .update(sessions)
      .set({
        endedAt: binding.endedAt ?? now,
        endReason: binding.endReason ?? reason,
        cleanedAt: cleaned ? now : null,
      })
      .where(eq(sessions.bindingId, binding.bindingId))
  }
  async function close(tx: Transaction, threadId: string, online: boolean) {
    const [row] = await bindings(tx, [threadId]).for('update', { of: sessions })
    if (row)
      await retire(
        tx,
        row.binding,
        !row.found && row.binding.engine !== 'opencode'
          ? 'lost'
          : snapshot(row, false)?.status === 'EXPIRED'
            ? 'expired'
            : 'closed',
        online,
      )
  }

  async function sweep(projectId: string, online: boolean) {
    const due = await db
      .select({ bindingId: sessions.bindingId, threadId: sessions.threadId })
      .from(sessions)
      .innerJoin(threads, eq(threads.id, sessions.threadId))
      .leftJoin(native, matches)
      .where(
        and(
          eq(threads.projectId, projectId),
          isNull(sessions.cleanedAt),
          or(
            isNotNull(sessions.endedAt),
            and(sql`${sessions.engine} <> 'opencode'`, isNull(native.id)),
            lte(sessions.lastUsedAt, new Date(service.now() - expireAfter)),
          ),
        ),
      )
    // A scan is only a hint. Match the same binding and re-read activity under
    // the same lock order as send/close, in a short transaction per thread.
    for (const { bindingId, threadId } of due)
      await db.transaction(async (tx) => {
        const [thread] = await tx.select().from(threads).where(eq(threads.id, threadId)).for('update')
        if (!thread || thread.data.agent?.active) return
        const ids = thread.data.turns.flatMap((t) => (t.runId ? [t.runId] : []))
        const runs = await tx
          .select({ status: tasks.status })
          .from(tasks)
          .where(inArray(tasks.id, ids))
          .for('update')
        if (
          closeBarrier(
            runs.map((r) => r.status),
            await releasePending(tx, threadId),
          )
        )
          return
        const [row] = await tx
          .select({ binding: sessions, found: native.id })
          .from(sessions)
          .leftJoin(native, matches)
          .where(eq(sessions.bindingId, bindingId))
          .for('update', { of: sessions })
        if (!row || row.binding.cleanedAt || (row.binding.endedAt && !online)) return
        if (row.binding.endedAt || snapshot(row, false)?.status === 'EXPIRED')
          await retire(
            tx,
            row.binding,
            row.found || row.binding.engine === 'opencode' ? 'expired' : 'lost',
            online,
          )
      })
  }
  return service
}
