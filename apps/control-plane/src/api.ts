import { requestDelivery, recoverDelivery, DeliveryDenied } from './deliveries.ts'
import { handoffList, handleHandoff, HandoffDenied } from './handoffs.ts'
import { draftInput, handoffInput } from './handoff-state.ts'
import { canShare, publicPreview, unified, draft } from './artifacts.ts'
import { confirmScope, current, note, requireCurrent } from './tasks.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { reviseInput, reconsiderInput, respond } from './revisions.ts'
import { holdService, decisionInput, viewInput, DecisionDenied } from './holds.ts'
import { checkContract, pendingTests } from './evidence.ts'
import { submitTask, evaluateStep, recheck, validGate } from './workflow.ts'
import { contextService, profileInput, metricInput } from './profile.ts'
import { requestStop } from './stop.ts'
import { assetService } from './assets.ts'
import { workKinds } from '../../../packages/shared/src/dispatch.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { terminal } from '../../../packages/shared/src/model.ts'
import { followTask } from '../../../packages/shared/src/views.ts'
import { eventFrame, projectTask, taskSummary } from './views.ts'
import Fastify, { type FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Project } from '../../../packages/shared/src/model.ts'
import type { Store } from './store.ts'
import { demoRoles, diagnosisScope, allowedWork } from './roles.ts'

import { ApiError } from './api-error.ts'
import { mockGrants } from './release-policy.ts'
import { registerReleases } from './releases.ts'
import { canStop } from './thread-state.ts'
import { registerRecheck } from './thread-recheck.ts'
import { registerThreads, threadContext, type RunnerAccess } from './threads.ts'
import { registerSuggestions } from './dependency-flow.ts'
import { registerProjectSetup } from './project-setup.ts'
import { registerTestData } from './test-data.ts'
import { registerAgentSettings } from './agent-settings.ts'
import { registerAgentFiles } from './agent-files.ts'
import { activeSetup } from '../../../packages/shared/src/project-setup.ts'
import { environmentCurrent } from './setup-check.ts'

const taskInput = z.strictObject({
  projectId: z.string(),
  kind: z.enum([...workKinds, 'mixed', 'production', 'dependency']),
  instruction: z.string().trim().min(1).max(1000),
})

export function createApi(
  store: Store,
  project: Project,
  online: () => boolean,
  resolveMain?: (projectId: string) => Promise<string>,
  syncMain?: RunnerAccess['syncMain'],
) {
  const app = Fastify({ bodyLimit: 32768, logger: false })
  // Deliberately local demo identities. Neither task bodies nor URL parameters
  // can promote a session, and no node credential is accepted here.
  const sessions = new Map<string, { actorId: string; until: number }>()
  const sessionKey = (req: FastifyRequest) =>
    req.headers.cookie?.match(/(?:^|; *)codify=([a-f0-9-]+)/)?.[1] ?? ''
  async function member(req: FastifyRequest) {
    const session = sessions.get(sessionKey(req))
    if (!session || session.until <= Date.now()) throw new ApiError(401, '请先选择演示身份')
    const role = await store.getRole(project.id, session.actorId)
    if (!role?.active) throw new ApiError(403, '当前身份已停用')
    return role
  }
  app.setErrorHandler((error, req, reply) => {
    if ((error as { statusCode?: number }).statusCode === 413)
      return reply.code(413).send({ message: '请求内容过大，请缩小文件后重试。' })
    if (error instanceof DeliveryDenied)
      return reply.code(403).send({ message: '只有有权的发起人可以交付' })
    if (error instanceof HandoffDenied)
      return reply.code(403).send({ message: '当前身份无法处理此交接' })
    if (error instanceof DecisionDenied) return reply.code(403).send({ message: '无权裁决本次预警' })
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ message: error.message })
    if (error instanceof z.ZodError || (error as { statusCode?: number }).statusCode === 400)
      return reply.code(400).send({ message: '请求内容无效，请检查后重试' })
    return reply.code(409).send({ message: '任务或权限已变化，请刷新后重试' })
  })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
    if (
      req.method !== 'GET' &&
      req.headers.origin &&
      req.headers.origin !== 'http://' + req.headers.host
    )
      throw new ApiError(403, '不接受跨站请求')
  })
  registerThreads(app, store, member, { online, resolveMain, syncMain }, project.id)
  registerProjectSetup(app, store, member)
  registerTestData(app, store, member)
  registerAgentSettings(app, store, member)
  registerAgentFiles(app, store, member)
  registerSuggestions(app, store, member)
  registerRecheck(app, store, member)
  registerReleases(app, store, member)
  app.get('/health', async () => ({ ok: true, runner: online() }))
  app.get('/api/demo', async (req) => {
    const sid = sessions.get(sessionKey(req))
    return {
      current: sid && sid.until > Date.now() ? sid.actorId : null,
      members: Object.values(demoRoles).map(({ actorId, name, title }) => ({ actorId, name, title })),
    }
  })
  app.post('/api/session', async (req, reply) => {
    const { actorId } = z.strictObject({ actorId: z.string() }).parse(req.body)
    const member = await store.getRole(project.id, actorId)
    if (!member?.active) throw new ApiError(403, '演示身份不可用')
    sessions.delete(sessionKey(req))
    for (const [key, value] of sessions) if (value.until <= Date.now()) sessions.delete(key)
    const sid = randomUUID()
    sessions.set(sid, { actorId, until: Date.now() + 8 * 3600_000 })
    reply.header('Set-Cookie', 'codify=' + sid + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800')
    return { actorId }
  })
  app.get('/api/me', async (req) => {
    const role = await member(req)
    const { actorId, name, title } = role
    const { version, environmentVersion, config } = activeSetup(
      (await store.getProject(project.id)) ?? project,
    )
    return {
      setup: { version, environmentVersion, guide: config.guide },
      actorId,
      name,
      title,
      project: { id: project.id, name: project.name },
      scope: diagnosisScope(role),
      allowed: allowedWork(role),
      write: role.repo.write,
      createPr: !!role.createPr,
      mock: mockGrants(role),
      manage: !!role.manage,
      testEvidence: !!role.testEvidence,
      canDecide: !!role.decide?.length,
      decideOwn: !!role.decide?.some((s) => role.decideOwn?.includes(s)),
      roleVersion: role.version,
      online: online(),
    }
  })
  app.post('/api/tasks', async (req, reply) => {
    const role = await member(req)
    const { projectId, ...input } = taskInput.parse(req.body)
    if (projectId !== project.id) throw new ApiError(403, '项目不可用')
    const task = await submitTask(store, project.id, role.actorId, input)
    return reply.code(201).send({ id: task.id, status: task.status })
  })
  async function view(req: FastifyRequest) {
    const role = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const task = await store.get(id)
    if (!task || task.projectId !== role.projectId || task.actorId !== role.actorId)
      throw new ApiError(404, '任务不可见')
    const threadId = await store.threadFor(task)
    if (threadId) {
      return store.db.transaction(
        async (tx) => {
          const ctx = await threadContext(store, tx, role, threadId, false)
          const run = ctx.view.runs.find((r) => r.id === task.id)
          if (!run) throw new ApiError(404, '任务不可见')
          return { ...run, threadId }
        },
        { isolationLevel: 'repeatable read' },
      )
    }
    const projected = projectTask(task, role)
    if (projected.canDownload || projected.canDeliver) {
      const valid = await store.db.transaction((tx) => validGate(store, tx, task, role, 'CHANGE'))
      if (!valid || !environmentCurrent(task, (await store.getProject(role.projectId)) ?? project)) {
        projected.canDownload = false
        projected.recheckDelivery = projected.canDeliver
        projected.canDeliver = false
      }
    }
    return projected
  }
  app.get('/api/tasks', async (req) => {
    const role = await member(req)
    const rows = await store.list(project.id, undefined, 30, role.actorId, true)
    const entries = await Promise.all(rows.map((r) => store.get(r.id)))
    return entries.flatMap((t) => (t ? [taskSummary(t)] : []))
  })
  app.get('/api/tasks/:id', view)
  app.get('/api/handoffs', async (req) => handoffList(store, await member(req)))
  app.patch('/api/handoffs/:id', async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    return handleHandoff(store, await member(req), id, { action: 'EDIT', ...draftInput.parse(req.body) })
  })
  app.post('/api/handoffs/:id/actions', async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    return handleHandoff(store, await member(req), id, handoffInput.parse(req.body))
  })
  app.get('/api/observations', async (req) => {
    const role = await member(req)
    if (
      !role.observe ||
      !readable(diagnosisScope(role), 'activity/page/index.html') ||
      !readable(diagnosisScope(role), 'activity/page/style.css')
    )
      return []
    const candidates = (await store.list(project.id, undefined, 200)).filter(
      (row) => row.workflow.observation && row.actorId !== role.actorId,
    )
    const rows = await Promise.all(
      candidates.map(async (row) => {
        const t = await store.get(row.id)
        const author = await store.getRole(role.projectId, row.actorId)
        const grant = t?.workflow.observation
        if (!t || !author || !grant || grant.revisionId !== current(t).id || !canShare(t, author))
          return []
        const preview = publicPreview(t, role)
        return [
          {
            id: t.id,
            title: taskSummary(t).title,
            requester: author.name,
            status: t.status,
            at: grant.publishedAt,
            preview,
            checksPassed: !!preview,
          },
        ]
      }),
    )
    return rows.flat()
  })
  app.post('/api/tasks/:id/observe', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { visible, version } = z
      .strictObject({ visible: z.boolean(), version: z.number().int() })
      .parse(req.body)
    return store.change(id, (task, p, owner) => {
      if (task.projectId !== actor.projectId || task.actorId !== actor.actorId)
        throw new ApiError(403, '仅发起人可以开放观摩')
      if (task.events.length !== version) throw new Error('任务已变化')
      if (visible) {
        requireCurrent(task, p, owner)
        if (!canShare(task, owner)) throw new Error('仅支持已授权的页面样本')
        task.workflow.observation = {
          revisionId: current(task).id,
          publishedAt: new Date().toISOString(),
        }
      } else delete task.workflow.observation
      note(task, visible ? '已开放本版页面效果与进度观摩' : '已停止页面观摩', 'human')
      return { visible }
    })
  })
  app.get('/api/tasks/:id/patch/:revisionId', async (req, reply) => {
    const actor = await member(req)
    const { id, revisionId } = z.object({ id: z.uuid(), revisionId: z.uuid() }).parse(req.params)
    const content = await store.change(id, async (task, p, owner, tx) => {
      if (
        task.actorId !== actor.actorId ||
        task.projectId !== actor.projectId ||
        current(task).id !== revisionId
      )
        throw new ApiError(404, '补丁不可见')
      const patch = draft(task, owner)
      if (
        !patch ||
        !environmentCurrent(task, p) ||
        !['READY', 'COMPLETED'].includes(task.status) ||
        !(await validGate(store, tx, task, owner, 'CHANGE'))
      )
        throw new ApiError(403, '当前权限或评审条件不允许下载')
      requireCurrent(task, p, owner)
      const text = unified(patch.changes)
      note(task, '已授权下载本版改动补丁', 'human')
      return text
    })
    return reply
      .header('Content-Disposition', 'attachment; filename="codify-' + revisionId + '.patch"')
      .type('text/plain; charset=utf-8')
      .send(content)
  })
  app.post('/api/tasks/:id/scope', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { version, choice } = z
      .strictObject({ version: z.number().int(), choice: z.enum(['INDEPENDENT', 'RESOLVED']) })
      .parse(req.body)
    return store.change(id, async (task, project, owner, tx) => {
      if (task.projectId !== actor.projectId || task.actorId !== actor.actorId)
        throw new ApiError(403, '仅发起人可确认范围')
      confirmScope(task, project, owner, version, choice)
      await evaluateStep(tx, task, owner)
      return { status: task.status }
    })
  })
  async function tester(req: FastifyRequest) {
    const role = await member(req)
    if (!role.testEvidence) throw new ApiError(403, '需要指定的验证权限')
    return role
  }
  app.get('/api/evidence', async (req) => pendingTests(store, await tester(req)))
  app.post('/api/evidence/:id', async (req) => {
    const role = await tester(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const body = z
      .strictObject({
        version: z.number().int(),
        reviewId: z.uuid(),
        outcome: z.enum(['PASS', 'FAIL']),
        detail: z.string().trim().min(1).max(500),
      })
      .parse(req.body)
    return checkContract(store, role, id, body)
  })
  app.post('/api/tasks/:id/evidence', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const body = z.strictObject({ reviewId: z.uuid(), version: z.number().int() }).parse(req.body)
    return store.change(id, async (task, p, r, tx) => {
      if (task.projectId !== actor.projectId || task.actorId !== actor.actorId)
        throw new ApiError(403, '仅发起人可以申请重评')
      await recheck(tx, task, p, r, body)
      return { status: task.status }
    })
  })
  for (const action of ['revisions', 'reconsider']) {
    app.post('/api/tasks/:id/' + action, async (req) => {
      const actor = await member(req)
      const { id } = z.object({ id: z.uuid() }).parse(req.params)
      const body = (action === 'revisions' ? reviseInput : reconsiderInput).parse(req.body)
      return store.change(id, async (task, p, owner, tx) => {
        if (task.actorId !== actor.actorId || p.id !== actor.projectId)
          throw new ApiError(403, '仅发起人可回应修订意见')
        if (action === 'revisions' && task.workflow.chat) {
          const { view, allCandidates } = await threadContext(
            store,
            tx,
            owner,
            task.workflow.chat.threadId,
            false,
          )
          const latest = view.candidates.at(-1)
          if (latest && allCandidates.some((c) => c.runId === id) && latest.runId !== id)
            throw new ApiError(409, '该版本已是历史记录，请补充说明申请复核，或在当前草稿上修改。')
        }
        return respond(tx, task, p, owner, body)
      })
    })
  }
  async function holds(req: FastifyRequest) {
    const role = await member(req)
    return holdService(store, { role, source: 'person', session: sessionKey(req) })
  }
  app.get('/api/holds', async (req) => (await holds(req)).list())
  app.get('/api/holds/history', async (req) => (await holds(req)).history())
  app.post('/api/holds/:id/view', async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    return (await holds(req)).view(id, viewInput.parse(req.body))
  })
  app.post('/api/holds/:id/decisions', async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const result = await (await holds(req)).decide(id, decisionInput.parse(req.body))
    if (result.stale) return reply.code(409).send({ message: '资料已变化，请查看更新后的预警' })
    return result
  })
  app.post('/api/tasks/:id/deliveries', async (req, reply) => {
    const role = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { version, revisionId, checkOnly } = z
      .strictObject({
        version: z.number().int(),
        revisionId: z.uuid(),
        checkOnly: z.literal(true).optional(),
      })
      .parse(req.body)
    const result = await requestDelivery(store, role, id, version, revisionId, checkOnly)
    if (checkOnly) return { checked: true }
    if (!result) return reply.code(409).send({ message: '交付依据已变化，请查看最新核验结果后再确认' })
    return reply.code(202).send({ deliveryId: result })
  })
  app.post('/api/tasks/:id/deliveries/:deliveryId/recover', async (req, reply) => {
    const role = await member(req)
    const { id, deliveryId } = z.object({ id: z.uuid(), deliveryId: z.uuid() }).parse(req.params)
    const { version, action } = z
      .strictObject({ version: z.number().int(), action: z.enum(['CHECK', 'RETRY']) })
      .parse(req.body)
    return reply.code(202).send(await recoverDelivery(store, role, id, deliveryId, version, action))
  })
  app.post('/api/tasks/:id/cancel', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    return store.change(id, async (task, _project, _role, tx) => {
      if (task.actorId !== actor.actorId || task.projectId !== actor.projectId)
        throw new ApiError(403, '只能取消自己发起的任务')
      if (terminal(task.status)) throw new ApiError(409, '任务已结束')
      if (await store.threadFor(task, tx)) {
        const seen = z
          .strictObject({ revisionId: z.uuid().optional(), version: z.number().int().optional() })
          .parse(req.body ?? {})
        if (!canStop(task.status, { revisionId: current(task).id, version: task.events.length }, seen))
          throw new ApiError(409, '本轮状态已变化，请核对后再操作。')
      }
      requestStop(task, 'cancelled')
      return { status: task.status }
    })
  })
  app.get('/api/tasks/:id/events', async (req, reply) => {
    let current = await view(req)
    reply.hijack()
    const stream = reply.raw
    stream.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    })
    try {
      let previous = ''
      let heartbeat = Date.now()
      while (!stream.destroyed) {
        const frame = eventFrame(current)
        if (frame !== previous) {
          if (!stream.write(frame)) break
          previous = frame
        } else if (Date.now() - heartbeat > 10000) {
          stream.write(': ping\n\n')
          heartbeat = Date.now()
        }
        if (!followTask(current)) break
        await delay(350)
        if (!stream.destroyed) current = await view(req)
      }
    } catch {
      if (!stream.destroyed) stream.write('event: revoked\ndata: {}\n\n')
    } finally {
      stream.end()
    }
  })
  const assets = assetService(store, project.id)
  const imports = '/api/admin/projects/:project/asset-imports'
  async function admin(req: FastifyRequest) {
    const role = await member(req)
    const selected = z.object({ project: z.string() }).parse(req.params)
    if (!role.manage || selected.project !== project.id) throw new ApiError(403, '需要项目管理权')
    return role.actorId
  }
  app.post(imports, async (req) => assets.start(await admin(req)))
  app.get(imports, async (req) => assets.get(await admin(req)))
  app.get(imports + '/:id', async (req) =>
    assets.get(await admin(req), z.object({ id: z.uuid() }).parse(req.params).id),
  )
  app.post(imports + '/:id/confirm', async (req) => {
    const actor = await admin(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { revision, selected } = z
      .strictObject({
        revision: z.number().int(),
        selected: z.array(z.strictObject({ path: z.string(), owner: z.string() })).max(100),
      })
      .parse(req.body)
    await assets.confirm(actor, id, revision, selected)
    return assets.get(actor, id)
  })
  const training = '/api/admin/projects/:project/training'
  app.get(training, async (req) => {
    await admin(req)
    return Promise.all(
      ['bob', 'lin'].map(async (actorId) => {
        const role = await store.getRole(project.id, actorId)
        return {
          actorId,
          name: role?.name,
          enabled: role?.repo.write.includes('activity/page/**') ?? false,
        }
      }),
    )
  })
  app.post(training, async (req) => {
    const manager = await admin(req)
    const { actorId, enabled } = z
      .strictObject({ actorId: z.enum(['bob', 'lin']), enabled: z.boolean() })
      .parse(req.body)
    const role = await store.setTraining(project.id, manager, actorId, enabled)
    return { version: role.version }
  })
  const context = contextService(store, project.id)
  const profile = '/api/admin/projects/:project/context'
  app.get(profile, async (req) => context.view(await admin(req)))
  app.post(profile, async (req) => context.save(await admin(req), profileInput.parse(req.body)))
  app.post('/api/projects/:project/metrics', async (req) =>
    context.push(await admin(req), metricInput.parse(req.body)),
  )
  return app
}
