import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role, Task } from '../../../packages/shared/src/model.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { projectModes, type ThreadView } from '../../../packages/shared/src/threads.ts'
import { ApiError } from './api-error.ts'
import { threads } from './schema.ts'
import type { Store, Transaction } from './store.ts'
import { appendTurn, replay, startThread, threadTurns } from './thread-state.ts'
import { createTask } from './tasks.ts'
import { projectTask } from './views.ts'

const input = z.strictObject({ clientMessageId: z.uuid(), text: z.string().trim().min(1).max(1000) })
const newInput = input.extend({ project: z.enum(projectModes) })
const messageInput = input.extend({ version: z.string() })
const threadId = (req: FastifyRequest) => z.object({ id: z.uuid() }).parse(req.params).id
const owned = (actor: Role) =>
  and(eq(threads.actorId, actor.actorId), eq(threads.projectId, actor.projectId))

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
  const answers = new Map(
    runs.map((run) => [run.id, run.conclusion || run.events.at(-1)?.message || '正在处理']),
  )
  const version = digest({
    id,
    state,
    policy: project.policyVersion,
    owner: owner.version,
    runs: runs.map((r) => r.version),
  })
  const view: ThreadView = {
    id,
    project: state.project,
    status: state.status,
    updatedAt: row.updatedAt.toISOString(),
    title: state.turns[0]?.text.slice(0, 48) ?? '新对话',
    version,
    turns: threadTurns(state, answers),
    runs,
    candidates: [],
    canClose: false,
  }
  return { view, tasks, owner, project, state }
}

async function send(
  store: Store,
  tx: Transaction,
  actor: Role,
  id: string,
  body: z.infer<typeof input>,
  version?: string,
) {
  const { view, state, owner, project } = await threadContext(store, tx, actor, id, true)
  if (replay(state, body)) return view
  if ((state.turns.length > 0 && version !== view.version) || state.status !== 'OPEN')
    throw new ApiError(409, '对话已变化，请刷新后核对')
  if (!owner.canCreate) throw new ApiError(403, '无权发起工作')
  if (/库存/.test(body.text) && /慢|排查/.test(body.text)) {
    const task = createTask(project, owner, { kind: 'diagnose', instruction: body.text })
    task.workflow.chat = { threadId: id, project: state.project }
    await store.insert(tx, task)
    appendTurn(state, body, { runId: task.id })
  } else
    appendTurn(state, body, {
      reply: /取数/.test(body.text)
        ? '样本没有运行时数据，无法核实上次成功取数时间。'
        : '当前模拟样本无法回答，请补充具体目标。',
    })
  await tx.update(threads).set({ data: state, updatedAt: new Date() }).where(eq(threads.id, id))
  return (await threadContext(store, tx, actor, id, false)).view
}

export function registerThreads(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  app.post('/api/threads', async (req, reply) => {
    const actor = await member(req)
    const body = newInput.parse(req.body)
    const view = await store.db.transaction(async (tx) => {
      const { actorId, projectId } = actor
      const firstMessage = body.clientMessageId
      const id = randomUUID()
      const [created] = await tx
        .insert(threads)
        .values({
          id,
          actorId,
          projectId,
          firstMessage,
          updatedAt: new Date(),
          data: startThread(body.project),
        })
        .onConflictDoNothing()
        .returning()
      if (!created) {
        const [old] = await tx
          .select()
          .from(threads)
          .where(and(owned(actor), eq(threads.firstMessage, firstMessage)))
        if (!old || old.data.project !== body.project || !replay(old.data, body))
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
  app.post('/api/threads/:id/messages', async (req) => {
    const actor = await member(req)
    const body = messageInput.parse(req.body)
    return store.db.transaction((tx) => send(store, tx, actor, threadId(req), body, body.version))
  })
}
