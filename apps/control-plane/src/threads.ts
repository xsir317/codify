import { randomUUID } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role, Task } from '../../../packages/shared/src/model.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { projectModes, type ThreadView } from '../../../packages/shared/src/threads.ts'
import { ApiError } from './api-error.ts'
import { threads, tasks as tasksTable } from './schema.ts'
import type { Store, Transaction } from './store.ts'
import {
  appendTurn,
  carryRestrictions,
  closeBarrier,
  replay,
  startThread,
  threadTurns,
} from './thread-state.ts'
import { interpret } from './chat-input.ts'
import { evaluateStep, validGate } from './workflow.ts'
import { releasePending } from './release-store.ts'
import { executionBlock } from './release-policy.ts'
import { candidatesFor, workRequest, runAnswer } from './thread-work.ts'
import { createTask } from './tasks.ts'
import { projectTask } from './views.ts'

const input = z.strictObject({ clientMessageId: z.uuid(), text: z.string().trim().min(1).max(1000) })
const newInput = input.extend({ project: z.enum(projectModes), sourceId: z.uuid().optional() })
const messageInput = input.extend({ version: z.string() })
const threadId = (req: FastifyRequest) => z.object({ id: z.uuid() }).parse(req.params).id
const owned = (actor: Role) =>
  and(eq(threads.actorId, actor.actorId), eq(threads.projectId, actor.projectId))

function summary(row: typeof threads.$inferSelect) {
  const { project, status, sourceId, turns } = row.data
  return {
    id: row.id,
    project,
    status,
    sourceId,
    title: turns[0]?.text.slice(0, 48) ?? '新对话',
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function threadContext(
  store: Store,
  tx: Transaction,
  actor: Role,
  id: string,
  lock: boolean,
) {
  const query = tx
    .select()
    .from(threads)
    .where(and(eq(threads.id, id), owned(actor)))
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new ApiError(404, '对话不可见')
  const state = row.data
  const tasks: Task[] = []
  for (const { runId } of state.turns) {
    if (!runId) continue
    const task = await store.load(tx, runId, lock)
    if (!task || task.projectId !== row.projectId || task.actorId !== row.actorId)
      throw new Error('执行记录不完整')
    tasks.push(task)
  }
  const project = await store.getProject(row.projectId, tx)
  const owner = await store.getRole(row.projectId, row.actorId, tx)
  if (!project || !owner?.active) throw new ApiError(403, '访问权限已变化')
  const runs = tasks.map((task) => projectTask(task, owner))
  const candidates = candidatesFor(tasks, runs)
  const pending = await releasePending(tx, id)
  const statuses = runs.map((r) => r.status)
  const writeBlock =
    executionBlock(state.status, statuses) ?? (pending ? '交付结果未知，请先核对回执。' : undefined)
  for (const [index, run] of runs.entries()) {
    if (state.project !== 'pr' || writeBlock || run.id !== candidates.at(-1)?.runId) {
      run.canDeliver = false
      delete run.deliveryPlan
    }
    const canReview =
      state.project !== 'pr' &&
      !writeBlock &&
      run.status === 'READY' &&
      !!run.patch &&
      run.id === candidates.at(-1)?.runId &&
      tasks[index]!.revisions.at(-1)!.policyVersion === project.policyVersion + '.' + owner.version
    if (
      (run.canDeliver || run.canDownload || canReview) &&
      !(await validGate(store, tx, tasks[index]!, owner, 'CHANGE'))
    ) {
      run.canDownload = false
      run.recheckDelivery = run.canDeliver || canReview
      run.canDeliver = false
    }
  }
  const answers = new Map(runs.map((run) => [run.id, runAnswer(run, candidates)]))
  const version = digest({
    id,
    state,
    policy: project.policyVersion,
    owner: owner.version,
    runs: runs.map((r) => r.version),
  })
  const closeReason = closeBarrier(statuses, pending)
  const view: ThreadView = {
    ...summary(row),
    version,
    turns: threadTurns(state, answers),
    runs,
    candidates,
    canClose: state.status === 'OPEN' && !closeReason,
    closeReason: closeReason || undefined,
  }
  return { view, tasks, owner, project, state, writeBlock }
}

async function send(
  store: Store,
  tx: Transaction,
  actor: Role,
  id: string,
  body: z.infer<typeof input>,
  version?: string,
) {
  const ctx = await threadContext(store, tx, actor, id, true)
  const { view, state, owner, project } = ctx
  if (replay(state, body)) return view
  if ((state.turns.length > 0 && version !== view.version) || state.status !== 'OPEN')
    throw new ApiError(409, '对话已变化，请刷新后核对')
  if (!owner.canCreate) throw new ApiError(403, '无权发起工作')
  const plan = interpret(body.text)
  const work = workRequest(plan, ctx)
  if ('kind' in work) {
    const task = createTask(project, owner, { kind: work.kind, instruction: body.text })
    task.workflow.chat = {
      threadId: id,
      project: state.project,
      ...(work.parent && { parent: work.parent }),
    }
    if (task.status === 'REVIEWING') {
      // Keep only the constrained service and action. Fresh review ids and
      // decisions are mandatory, including after a linked continuation.
      const restrictions = carryRestrictions([
        ...(state.restrictions ?? []),
        ...ctx.tasks.flatMap((t) => t.workflow.holds ?? []),
      ])
      if (
        restrictions.length &&
        ['poll', 'global', 'regional', 'realtime', 'cache', 'local', 'compat'].includes(work.kind)
      )
        task.workflow.holds = restrictions
          .filter((r) => r.service === 'inventory')
          .map((r) => ({ ...r, id: randomUUID(), versions: [] }))
      await evaluateStep(tx, task, owner)
    }
    await store.insert(tx, task)
    appendTurn(state, body, { runId: task.id })
  } else appendTurn(state, body, work)
  await tx.update(threads).set({ data: state, updatedAt: new Date() }).where(eq(threads.id, id))
  return (await threadContext(store, tx, actor, id, false)).view
}

export function registerThreads(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  app.get('/api/threads', async (req) => {
    const actor = await member(req)
    const rows = await store.db
      .select()
      .from(threads)
      .where(owned(actor))
      .orderBy(desc(threads.updatedAt))
      .limit(100)
    return rows.map(summary)
  })
  app.post('/api/threads', async (req, reply) => {
    const actor = await member(req)
    const body = newInput.parse(req.body)
    const view = await store.db.transaction(async (tx) => {
      const { actorId, projectId } = actor
      const firstMessage = body.clientMessageId
      const data = startThread(body.project, body.sourceId)
      if (body.sourceId) {
        const original = await threadContext(store, tx, actor, body.sourceId, false)
        if (original.state.status !== 'CLOSED' || original.state.project !== body.project)
          throw new ApiError(409, '只能关联同项目中已关闭的对话')
        data.restrictions = carryRestrictions([
          ...(original.state.restrictions ?? []),
          ...original.tasks.flatMap((t) => t.workflow.holds ?? []),
        ])
      }
      const id = randomUUID()
      const [created] = await tx
        .insert(threads)
        .values({
          id,
          actorId,
          projectId,
          firstMessage,
          updatedAt: new Date(),
          data,
        })
        .onConflictDoNothing()
        .returning()
      if (!created) {
        const [old] = await tx
          .select()
          .from(threads)
          .where(and(owned(actor), eq(threads.firstMessage, firstMessage)))
        if (
          !old ||
          old.data.sourceId !== body.sourceId ||
          old.data.project !== body.project ||
          !replay(old.data, body)
        )
          throw new ApiError(409, '首条消息不一致')
        return (await threadContext(store, tx, actor, old.id, true)).view
      }
      return send(store, tx, actor, id, body)
    })
    return reply.code(201).send(view)
  })
  app.get('/api/threads/:id', async (req) => {
    const actor = await member(req)
    return store.db.transaction(
      async (tx) => (await threadContext(store, tx, actor, threadId(req), false)).view,
      { isolationLevel: 'repeatable read' },
    )
  })
  app.post('/api/threads/:id/close', async (req) => {
    const actor = await member(req)
    const id = threadId(req)
    const { version } = z.strictObject({ version: z.string() }).parse(req.body)
    return store.db.transaction(async (tx) => {
      const { state, view, tasks } = await threadContext(store, tx, actor, id, true)
      if (state.status === 'CLOSED') return view
      if (view.version !== version || !view.canClose)
        throw new ApiError(409, view.closeReason ?? '对话已变化，请刷新后再关闭')
      state.status = 'CLOSED'
      await tx.update(threads).set({ data: state, updatedAt: new Date() }).where(eq(threads.id, id))
      // Keep the original status, receipts and holds. Legacy mutation routes lock the same run row.
      for (const task of tasks)
        await tx
          .update(tasksTable)
          .set({ workflow: { ...task.workflow, archived: true } })
          .where(eq(tasksTable.id, task.id))
      return (await threadContext(store, tx, actor, id, false)).view
    })
  })
  app.post('/api/threads/:id/messages', async (req) => {
    const actor = await member(req)
    const body = messageInput.parse(req.body)
    return store.db.transaction((tx) => send(store, tx, actor, threadId(req), body, body.version))
  })
}
