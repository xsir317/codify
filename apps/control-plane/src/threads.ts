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
  activeStatuses,
  appendTurn,
  carryRestrictions,
  closeBarrier,
  replay,
  startThread,
  threadTurns,
} from './thread-state.ts'
import { workAdapter } from './work-adapter.ts'
import { checkPageRequest } from './opencode-policy.ts'
import { registerAgentActions } from './agent-actions.ts'
import { callAgent, describeAgent, selectAgent } from './agent-history.ts'
import { readAgentSettings, liveOptions } from './agent-settings.ts'
import { sampleHead } from '../../../packages/shared/src/assets.ts'
import {
  openCodeInitialPage,
  openCodePagePath,
  parseOpenCodePage,
} from '../../../packages/shared/src/opencode-page.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { diagnosisScope } from './roles.ts'
import { maxAgentFiles } from '../../../packages/shared/src/agent-files.ts'
import { evaluateStep, validGate } from './workflow.ts'
import { releasePending } from './release-store.ts'
import { executionBlock } from './release-policy.ts'
import { candidatesFor, workRequest, runAnswer } from './thread-work.ts'
import { createTask } from './tasks.ts'
import { projectTask } from './views.ts'
import { planSync, settleBaseline, describeMain, type SyncMain } from './thread-sync.ts'
import { dependencyMessage } from './dependency-flow.ts'
import { testDataMessage, describeTestData } from './test-data.ts'
import { activeSetup } from '../../../packages/shared/src/project-setup.ts'
import { environmentCurrent } from './setup-check.ts'

export type RunnerAccess = {
  online: () => boolean
  resolveMain?: (projectId: string) => Promise<string>
  syncMain?: SyncMain
}

const input = z.strictObject({
  settingsVersion: z.number().int().positive().optional(),
  clientMessageId: z.uuid(),
  text: z.string().trim().min(1).max(1000),
  fileIds: z.array(z.uuid()).max(maxAgentFiles).optional(),
  modelId: z.string().min(1).max(100).optional(),
  effortId: z.string().min(1).max(100).optional(),
})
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
  const settings = await readAgentSettings(tx, owner.projectId)
  const sessionBusy = state.agent?.active ? '工作 AI 正在处理，请等待本轮结束或停止本轮。' : undefined
  const runs = tasks.map((task) => projectTask(task, owner))
  const { candidates, allCandidates } = candidatesFor(tasks, runs)
  settleBaseline(state, tasks, { candidates })
  const setup = activeSetup(project)
  const pending = await releasePending(tx, id)
  const statuses = runs.map((r) => r.status)
  const executionBarrier =
    sessionBusy ??
    executionBlock(state.status, statuses) ??
    (pending ? '交付结果未知，请先核对回执。' : undefined)
  const integrated = !!state.integratedCandidate && state.integratedCandidate === candidates.at(-1)?.id
  const installation = state.dependency
  const dependencyBlock =
    installation &&
    (installation.status !== 'ready' ||
      installation.sha !== state.baseline?.sha ||
      installation.environmentVersion !== setup.environmentVersion)
      ? '项目依赖尚未通过安装验证，请同步主干后重试。'
      : undefined
  const writeBlock =
    executionBarrier ??
    (state.conflict ? '主干合并冲突尚未解决，请先处理。' : undefined) ??
    dependencyBlock ??
    (integrated ? '当前没有待交付的改动。' : undefined)
  for (const [index, run] of runs.entries()) {
    if (!environmentCurrent(tasks[index]!, project)) {
      run.canDeliver = false
      run.canDownload = false
      delete run.deliveryPlan
    }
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
  const answers = new Map(runs.map((run) => [run.id, runAnswer(run, allCandidates)]))
  const version = digest({
    agentSettings: settings.version,
    id,
    state,
    policy: project.policyVersion,
    environmentVersion: setup.environmentVersion,
    owner: owner.version,
    runs: runs.map((r) => r.version),
  })
  const closeReason = sessionBusy ?? closeBarrier(statuses, pending)
  // A delivery may delay disposal, but cannot reactivate an expired session.
  const working = !!sessionBusy || statuses.some((status) => activeStatuses.includes(status))
  const session = await store.sessions.view(tx, id, working)
  const bound =
    state.agent?.bound ??
    (session ? { engine: 'mock-opencode', modelId: 'demo-vision', effortId: 'standard' } : undefined)
  const view: ThreadView = {
    ...summary(row),
    baseline: state.baseline?.sha ?? project.baseCommitSha,
    ...(integrated ? { integrated: true } : {}),
    setup: {
      version: setup.version,
      environmentVersion: setup.environmentVersion,
      guide: setup.config.guide,
    },
    ...(candidates.at(-1)?.patch &&
    tasks.some((t) => t.id === candidates.at(-1)?.runId && !environmentCurrent(t, project))
      ? { environmentCheck: setup.environmentVersion }
      : {}),
    session,
    agent: await liveOptions(tx, owner.projectId, selectAgent(settings, bound)),
    version,
    turns: threadTurns(state, answers),
    runs,
    candidates,
    canClose: state.status === 'OPEN' && !closeReason,
    closeReason: closeReason || undefined,
  }
  describeMain(state, view, owner, allCandidates)
  await describeAgent(tx, owner, state, view, store.sessions.now())
  await describeTestData(tx, state, view, owner, allCandidates)
  return {
    view,
    allCandidates,
    tasks,
    owner,
    project,
    state,
    writeBlock,
    executionBarrier,
    working,
    settings,
    bound,
  }
}

export async function send(
  store: Store,
  tx: Transaction,
  runner: RunnerAccess,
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
  if (view.session?.status === 'EXPIRED') throw new ApiError(409, '工作会话已过期，请新开关联对话。')
  if (ctx.working) throw new ApiError(409, '请等待本轮结束或停止本轮。')
  const plan = workAdapter(view.agent!.engine).plan(body.text)
  let page: string | undefined
  if (view.agent?.external && !plan.intent) {
    if (body.settingsVersion !== ctx.settings.version)
      throw new ApiError(409, '请重新核对工作 AI 和数据去向。')
    if (!view.agent.external.online)
      throw new ApiError(409, '本机 OpenCode 未连接，请启动 pnpm opencode。')
    if (
      view.project !== 'activity' ||
      view.baseline !== sampleHead ||
      state.freshMain ||
      ctx.writeBlock ||
      !readable(diagnosisScope(owner), openCodePagePath)
    )
      throw new ApiError(409, '本机 OpenCode 仅开放授权的普通活动页静态样本。')
    const parent = view.candidates.at(-1)
    page = parent
      ? parent.patch?.changes.find((c) => c.path === openCodePagePath)?.after?.text
      : openCodeInitialPage
    if (!page || !parseOpenCodePage(page))
      throw new ApiError(409, '无法核对当前活动页，请重新确认授权和版本。')
    if (plan.kind) checkPageRequest(body.text, page)
  }
  const sync = plan.main
    ? await planSync(tx, ctx, runner.syncMain, plan.main, body.clientMessageId)
    : undefined
  const special =
    sync ??
    (await testDataMessage(tx, ctx, body.text, body.clientMessageId)) ??
    (await dependencyMessage(tx, {
      id,
      state,
      owner,
      tasks: ctx.tasks,
      text: body.text,
      writeBlock: ctx.executionBarrier,
    }))
  const pinned = state.baseline
  if (special && page) throw new ApiError(409, '本次试用仅开放普通活动页对话和文案编辑。')
  if ((special || plan.intent) && body.fileIds?.length)
    throw new ApiError(409, '此操作不接收附件，请先单独讨论材料。')
  const work =
    special ??
    workRequest(plan, {
      ...ctx,
      writeBlock: plan.intent ? ctx.writeBlock : ctx.executionBarrier,
      project: pinned ? { ...project, baseCommitSha: pinned.sha } : project,
    })
  if ('kind' in work) {
    const task = createTask(project, owner, { kind: work.kind, instruction: body.text })
    if ((state.freshMain || state.baseline) && task.revisions[0]!.access?.work) {
      if (!state.baseline) {
        const sha = await runner.resolveMain?.(project.id).catch(() => undefined)
        if (!sha || !/^[a-f0-9]{40}$/.test(sha))
          throw new ApiError(503, '暂时无法核实最新 main，请稍后重试。')
        state.baseline = { registeredBase: project.baseCommitSha, sha }
      }
      if (state.baseline.registeredBase !== project.baseCommitSha)
        throw new ApiError(409, '项目登记的基线已变化，请重新核对。')
      task.revisions[0]!.baseCommitSha = state.baseline.sha
    }
    const { version: setupVersion, environmentVersion } = activeSetup(project)
    const syncing = sync && 'syncFrom' in sync
    if (syncing && state.pendingBaseline) state.pendingBaseline.runId = task.id
    task.workflow.chat = {
      setupVersion,
      environmentVersion,
      ...(syncing ? { syncFrom: sync.syncFrom, unchanged: sync.unchanged } : {}),
      threadId: id,
      project: state.project,
      ...(state.baseline && { registeredBase: state.baseline.registeredBase }),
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
    if (task.status !== 'BLOCKED' && task.status !== 'ESCALATED') {
      const mode =
        syncing || task.status !== 'QUEUED' ? 'reserve' : work.kind === 'diagnose' ? 'read' : 'edit'
      const options = selectAgent(ctx.settings, ctx.bound, body)
      const { session, request } = await callAgent(
        store,
        tx,
        owner,
        id,
        state,
        body,
        options,
        runner.online(),
        mode,
        undefined,
        page,
      )
      task.workflow.chat.agentSessionRef = session.bindingId
      task.workflow.chat.agentRequest = request
    } else if (body.fileIds?.length) throw new ApiError(409, '该请求未获准接收附件。')
    await store.insert(tx, task)
    appendTurn(state, body, { runId: task.id })
  } else {
    if (!special && !plan.intent && !plan.kind) {
      const options = selectAgent(ctx.settings, ctx.bound, body)
      await callAgent(
        store,
        tx,
        owner,
        id,
        state,
        body,
        options,
        runner.online(),
        'discuss',
        work.reply,
        page,
      )
    } else if (body.fileIds?.length) throw new ApiError(409, '当前请求未接收材料，请先单独讨论附件。')
    appendTurn(state, body, work)
  }
  await tx.update(threads).set({ data: state, updatedAt: new Date() }).where(eq(threads.id, id))
  return (await threadContext(store, tx, actor, id, false)).view
}

export function registerThreads(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
  runner: RunnerAccess,
  projectId: string,
) {
  registerAgentActions(app, store, projectId, member, runner, threadContext, send)
  app.get('/api/threads', async (req) => {
    const actor = await member(req)
    return store.db.transaction(
      async (tx) => {
        const rows = await tx
          .select()
          .from(threads)
          .where(owned(actor))
          .orderBy(desc(threads.updatedAt))
          .limit(100)
        const sessions = await store.sessions.summaries(tx, rows)
        return rows.map((row) => ({ ...summary(row), session: sessions.get(row.id) }))
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
  })
  app.post('/api/threads', async (req, reply) => {
    const actor = await member(req)
    const body = newInput.parse(req.body)
    const view = await store.db.transaction(async (tx) => {
      const { actorId, projectId } = actor
      const firstMessage = body.clientMessageId
      const data = startThread(body.project, body.sourceId)
      if (body.sourceId) {
        const original = await threadContext(store, tx, actor, body.sourceId, true)
        const expired = original.view.session?.status === 'EXPIRED'
        if ((!expired && original.state.status !== 'CLOSED') || original.state.project !== body.project)
          throw new ApiError(409, '只能关联同项目中已关闭或工作会话已过期的对话')
        if (expired || original.state.freshMain) data.freshMain = true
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
      return send(store, tx, runner, actor, id, body)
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
      await store.sessions.close(tx, id, runner.online())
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
    return store.db.transaction((tx) =>
      send(store, tx, runner, actor, threadId(req), body, body.version),
    )
  })
}
