import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { digest } from '../../../packages/shared/src/sign.ts'
import { supportsAction, workbenchIssue } from '../../../packages/shared/src/agent-workbench.ts'
import type { Role } from '../../../packages/shared/src/model.ts'
import { ApiError } from './api-error.ts'
import { threads } from './schema.ts'
import type { Store, Transaction } from './store.ts'
import type { threadContext, send, RunnerAccess } from './threads.ts'
import { workAdapter } from './work-adapter.ts'
import { dependencyIntent } from './dependency-flow.ts'
import { queryIntent } from './mock-test-environment.ts'
import { openCodeWorker } from './opencode-worker.ts'
import { requestStop } from './stop.ts'

type Context = Awaited<ReturnType<typeof threadContext>>
const keys = { requestId: z.uuid(), operationId: z.uuid(), version: z.string() }
const text = z.string().trim().min(1).max(1000)
const action = z.discriminatedUnion('action', [
  z.strictObject({ ...keys, action: z.literal('answer'), questionId: z.uuid(), text }),
  z.strictObject({ ...keys, action: z.literal('withdraw'), queueId: z.uuid() }),
  z.strictObject({ ...keys, action: z.enum(['queue', 'steer']), text }),
  z.strictObject({ ...keys, action: z.enum(['stop', 'forceStop']) }),
])
function guard(ctx: Context) {
  const { view, project, owner, settings } = ctx
  return digest({
    policy: project.policyVersion,
    role: owner.version,
    agent: settings.version,
    setup: view.setup?.version ?? null,
    base: view.baseline ?? null,
    candidate: view.candidates.at(-1)?.id ?? null,
    runs: view.runs.map((r) => r.version),
  })
}
async function persist(tx: Transaction, { view, state }: Context) {
  await tx.update(threads).set({ data: state, updatedAt: new Date() }).where(eq(threads.id, view.id))
}
async function act(store: Store, tx: Transaction, ctx: Context, input: z.infer<typeof action>) {
  const { state, view, owner } = ctx
  const history = state.agent
  const { operationId, version, ...operation } = input
  const previous = history?.actions?.[operationId]
  if (previous) {
    if (previous !== digest(operation)) throw new ApiError(409, '同一操作不能改写。')
    return
  }
  const item = history?.active && history.requests[history.active]
  if (
    !item ||
    !history ||
    item.run.requestId !== input.requestId ||
    view.version !== version ||
    view.status !== 'OPEN'
  )
    throw new ApiError(409, '请求已变化，请重新核对本轮工作。')
  const { run } = item
  const pending = run.external?.phase === 'pending'
  const adapter = workAdapter(run.engine)
  const now = store.sessions.now()
  const status = adapter.inspect(run, now).status
  if (status !== 'running' && status !== 'waiting') throw new ApiError(409, '本轮已经结束，请重新发送。')
  const stop = input.action === 'stop' || input.action === 'forceStop'
  const capabilities = adapter.probe().models.find((model) => model.id === run.modelId)?.capabilities
  if (!supportsAction(capabilities, input.action)) throw new ApiError(409, '当前模型不支持此操作。')
  if (!stop && input.action !== 'withdraw') {
    if (input.action === 'steer' || input.action === 'queue') {
      const issue = workbenchIssue(view.agent?.workbench, view.project, !!state.freshMain, input.text)
      if (issue) throw new ApiError(409, issue)
    }
    if (!owner.canCreate || item.roleVersion !== owner.version || view.agent?.warning)
      throw new ApiError(409, '授权或选项已变化，请停止本轮并重新核对。')
    await store.sessions.verify(
      tx,
      { threadId: view.id, agentSessionRef: run.agentSessionRef, project: view.project },
      owner,
      true,
    )
  }
  switch (input.action) {
    case 'answer':
      adapter.answer(run, input.questionId, input.text, now)
      break
    case 'stop':
    case 'forceStop':
      adapter.stop(run, input.action === 'forceStop', now)
      if (item.queued) item.notice = '排队内容未发送，请重新确认「' + item.queued.text + '」。'
      delete item.queued
      break
    case 'steer':
      adapter.steer(run, input.text, now)
      break
    case 'queue': {
      const plan = adapter.plan(input.text)
      if (
        status !== 'running' ||
        item.queued ||
        plan.intent ||
        plan.main ||
        plan.kind === 'production' ||
        dependencyIntent(input.text) ||
        queryIntent(input.text) ||
        /发布|回滚|提测|上线|裁决|批准|创建.*PR/i.test(input.text)
      )
        throw new ApiError(409, '仅可安排一条普通工作消息，平台操作请在本轮结束后确认。')
      item.queued = { id: randomUUID(), text: input.text, guard: guard(ctx) }
      break
    }
    case 'withdraw':
      if (!item.queued || item.queued.id !== input.queueId)
        throw new ApiError(409, '没有对应的排队消息。')
      delete item.queued
      break
  }
  ;(history.actions ??= {})[operationId] = digest(operation)
  if (stop && pending && run.external) {
    run.stopped = true
    run.external.phase = 'settled'
    run.output = '本轮尚未发送，已停止。'
    run.endAt = now
    const turn = state.turns.find((t) => t.clientMessageId === history.active)
    if (turn?.runId) await store.changeIn(tx, turn.runId, (task) => requestStop(task, 'cancelled'))
  }
  if ((!run.external || pending) && (stop || input.action === 'answer')) {
    delete history.active
    delete history.due
    await store.sessions.finish(tx, run.agentSessionRef)
  }
  await persist(tx, ctx)
}

// The mock has no resident process. Persist its completion time and reconcile
// under the thread lock even when no browser is connected.
export function registerAgentActions(
  app: FastifyInstance,
  store: Store,
  projectId: string,
  member: (req: FastifyRequest) => Promise<Role>,
  runner: RunnerAccess,
  context: typeof threadContext,
  post: typeof send,
) {
  app.post('/api/threads/:id/agent-actions', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const input = action.parse(req.body)
    return store.db.transaction(async (tx) => {
      const ctx = await context(store, tx, actor, id, true)
      await act(store, tx, ctx, input)
      return (await context(store, tx, actor, id, false)).view
    })
  })
  const reconcile = async () => {
    const now = store.sessions.now()
    const due = sql`${threads.data}->'agent'->>'due'`
    const jobs = await store.db
      .select({ id: threads.id, actorId: threads.actorId })
      .from(threads)
      .where(
        and(eq(threads.projectId, projectId), sql`${due} is not null and (${due})::bigint <= ${now}`),
      )
      .limit(50)
    for (const job of jobs)
      await store.db.transaction(async (tx) => {
        const [thread] = await tx.select().from(threads).where(eq(threads.id, job.id)).for('update')
        if (!thread) return
        const history = thread.data.agent
        if (!history?.active || !history.due || history.due > now) return
        const current = history.requests[history.active]!
        const { run, queued } = current
        if (run.external) return openCodeWorker(store, projectId).expire(tx, job.id)
        const finished = workAdapter(run.engine).inspect(run, now)
        delete history.active
        delete history.due
        delete current.queued
        if (finished.status === 'failed') {
          run.failed = true
          run.output = finished.text
          delete run.question
        }
        await store.sessions.finish(tx, run.agentSessionRef)
        const save = () =>
          tx
            .update(threads)
            .set({ data: thread.data, updatedAt: new Date() })
            .where(eq(threads.id, job.id))
        await save()
        if (!queued) return
        try {
          await tx.transaction(async (nested) => {
            const actor = await store.getRole(projectId, job.actorId, nested)
            if (!actor?.active || !actor.canCreate || finished.status !== 'completed')
              throw new ApiError(409, '排队条件已变化。')
            const next = await context(store, nested, actor, job.id, true)
            const { owner, view } = next
            if (queued.guard !== guard(next) || view.agent?.warning)
              throw new ApiError(409, '排队条件已变化。')
            if (next.executionBarrier) throw new ApiError(409, next.executionBarrier)
            await store.sessions.verify(
              nested,
              { threadId: job.id, project: view.project, agentSessionRef: run.agentSessionRef },
              owner,
            )
            await post(
              store,
              nested,
              runner,
              owner,
              job.id,
              { clientMessageId: queued.id, text: queued.text },
              next.view.version,
            )
          })
        } catch (error) {
          if (!(error instanceof ApiError)) throw error
          current.notice = '条件已变化，排队内容未发送，请重新核对「' + queued.text + '」。'
          await save()
        }
      })
  }
  let tick: Promise<void> | undefined
  const timer = setInterval(() => {
    if (!tick)
      tick = reconcile()
        .catch(() => app.log.error('工作 AI 到期请求核对失败，将重试'))
        .finally(() => {
          tick = undefined
        })
  }, 500)
  timer.unref()
  app.addHook('onClose', async () => {
    clearInterval(timer)
    await tick
  })
}
