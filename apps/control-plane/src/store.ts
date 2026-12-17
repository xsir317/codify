import { createDraft } from './handoff-state.ts'
import { agentSessionService } from './agent-sessions.ts'
import { seedProfile } from './profile.ts'
import { fileURLToPath } from 'node:url'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import type { Project, Role, Task, TaskStatus } from '../../../packages/shared/src/model.ts'
import { demoRoles } from './roles.ts'
import { roleChanges, attempts, events, projects, revisions, roles, tasks, threads } from './schema.ts'

export type Store = ReturnType<typeof connect>
export type Transaction = Parameters<Parameters<Store['db']['transaction']>[0]>[0]
export function connect(url: string) {
  const client = postgres(url, { max: 8, onnotice: () => {} })
  const db = drizzle(client)
  const sessions = agentSessionService(db)
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

  async function init(project: Project) {
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
    await db.transaction(async (tx) => {
      await tx.insert(projects).values({ id: project.id, data: project }).onConflictDoNothing()
      await seedProfile(tx, project.id)
      await tx
        .insert(roles)
        .values(
          Object.values(demoRoles).map((r) => ({
            projectId: project.id,
            actorId: r.actorId,
            data: { ...r, projectId: project.id },
          })),
        )
        .onConflictDoNothing()
    })
  }
  async function getRole(projectId: string, actorId: string, tx?: Tx) {
    const query = (tx ?? db)
      .select()
      .from(roles)
      .where(and(eq(roles.projectId, projectId), eq(roles.actorId, actorId)))
    return (await (tx ? query.for('share') : query))[0]?.data
  }
  async function threadFor(task: Task, tx?: Tx) {
    if (task.workflow.chat) return task.workflow.chat.threadId
    // Backfilled first runs keep their original signed manifest. Their task
    // id doubles as thread id without rewriting prior execution bindings.
    const [legacy] = await (tx ?? db)
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, task.id))
    return legacy?.id
  }
  async function getProject(id: string, tx?: Tx) {
    const query = (tx ?? db).select().from(projects).where(eq(projects.id, id))
    return (await (tx ? query.for('share') : query))[0]?.data
  }
  async function load(tx: Tx, id: string, lock: boolean): Promise<Task | undefined> {
    const query = tx.select().from(tasks).where(eq(tasks.id, id))
    const [row] = await (lock ? query.for('update') : query)
    if (!row) return
    const { version, createdAt, ...head } = row
    // Existing M2 demo drafts only stored the recipient and id.
    if (head.workflow.handoff && !head.workflow.handoff.version)
      head.workflow.handoff = createDraft(head.workflow.handoff.id)
    const revs = await tx
      .select()
      .from(revisions)
      .where(eq(revisions.taskId, id))
      .orderBy(revisions.ordinal)
    const runs = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.taskId, id))
      .orderBy(attempts.ordinal)
    const log = await tx.select().from(events).where(eq(events.taskId, id)).orderBy(events.seq)
    if (log.length !== version) throw new Error('事件记录不完整')
    return {
      ...head,
      createdAt: createdAt.toISOString(),
      revisions: revs.map((r) => r.data),
      attempts: runs.map((r) => r.data),
      events: log.map((r) => r.data),
    }
  }
  async function append(tx: Tx, task: Task, revCount = 0, seq = 0) {
    const taskId = task.id
    for (let i = revCount; i < task.revisions.length; i++) {
      const data = task.revisions[i]!
      await tx.insert(revisions).values({ id: data.id, taskId, ordinal: i, data })
    }
    // Only the latest attempt can receive progress or a receipt.
    const data = task.attempts.at(-1)
    if (data) {
      const active = !data.finishedAt
      await tx
        .insert(attempts)
        .values({
          id: data.id,
          taskId,
          ordinal: task.attempts.length - 1,
          revisionId: data.revisionId,
          data,
          active,
        })
        .onConflictDoUpdate({ target: attempts.id, set: { data, active } })
    }
    if (task.events.length > seq) {
      await tx
        .insert(events)
        .values(task.events.slice(seq).map((data) => ({ taskId, seq: data.seq, data })))
    }
  }
  async function insert(tx: Tx, task: Task) {
    const { id, projectId, actorId, status, createdAt } = task
    await tx.insert(tasks).values({
      id,
      projectId,
      actorId,
      status,
      createdAt: new Date(createdAt),
      workflow: task.workflow,
      version: task.events.length,
    })
    await append(tx, task)
  }

  type Change<T> = (task: Task, project: Project, owner: Role, tx: Tx) => T | Promise<T>
  function change<T>(id: string, apply: Change<T>) {
    return db.transaction((tx) => changeIn(tx, id, apply))
  }
  async function changeIn<T>(tx: Tx, id: string, apply: Change<T>) {
    const task = await load(tx, id, true)
    if (!task) throw new Error('未找到任务')
    if (task.workflow.archived) throw new Error('已关闭的对话仅可回看')
    const project = await getProject(task.projectId, tx)
    const role = await getRole(task.projectId, task.actorId, tx)
    if (!project || !role) throw new Error('未找到项目或角色')
    const revCount = task.revisions.length
    const seq = task.events.length
    const before = task.status
    const result = await apply(task, project, role, tx)
    // Cover all ways to start more Agent work, including approval of an
    // earlier plan. Reviewing or delivering existing bytes remains possible.
    const chat = task.workflow.chat
    const starting =
      (task.status === 'QUEUED' && !['QUEUED', 'DISPATCHED'].includes(before)) ||
      task.revisions.length > revCount ||
      (!['CANCELLED', 'BLOCKED'].includes(task.status) &&
        before === 'AWAITING_SCOPE' &&
        !!task.workflow.scope)
    if (starting) {
      const threadId = await threadFor(task, tx)
      if (threadId) await sessions.verify(tx, chat ?? { threadId, project: 'pr' }, role)
    }
    if (before === 'RUNNING' && task.status !== 'RUNNING' && chat?.agentSessionRef)
      await sessions.finish(tx, chat.agentSessionRef)
    await tx
      .update(tasks)
      .set({ status: task.status, version: task.events.length, workflow: task.workflow })
      .where(eq(tasks.id, id))
    await append(tx, task, revCount, seq)
    return result
  }
  function list(
    projectId: string,
    statuses?: TaskStatus[],
    limit = 50,
    actorId?: string,
    standalone = false,
  ) {
    return db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, projectId),
          statuses ? sql`${tasks.workflow}->>'archived' IS DISTINCT FROM 'true'` : undefined,
          standalone ? sql`${tasks.workflow}->'chat' IS NULL` : undefined,
          statuses ? inArray(tasks.status, statuses) : undefined,
          // OpenCode first produces a constrained edit outside any transaction.
          // Never dispatch its pending task to the sample developer.
          statuses?.includes('QUEUED')
            ? sql`(${tasks.workflow}->'chat'->'agentRequest'->>'engine' IS DISTINCT FROM 'opencode' OR ${tasks.workflow}->'chat'->'openCodePage' IS NOT NULL)`
            : undefined,
          actorId ? eq(tasks.actorId, actorId) : undefined,
        ),
      )
      .orderBy(statuses ? asc(tasks.createdAt) : desc(tasks.createdAt))
      .limit(limit)
  }
  async function setTraining(projectId: string, manager: string, actorId: string, enabled: boolean) {
    if (!['bob', 'lin'].includes(actorId)) throw new Error('无对应样本授权')
    return db.transaction(async (tx) => {
      const admin = await getRole(projectId, manager, tx)
      if (!admin?.manage || !admin.active) throw new Error('需要项目管理权')
      const match = and(eq(roles.projectId, projectId), eq(roles.actorId, actorId))
      const [row] = await tx.select().from(roles).where(match).for('update')
      if (!row || !row.data.active) throw new Error('无对应成员')
      const role = row.data
      const page = 'activity/page/**'
      if (enabled === role.repo.write.includes(page)) return role
      role.repo.write = enabled ? [...role.repo.write, page] : role.repo.write.filter((g) => g !== page)
      if (actorId === 'bob') role.title = enabled ? '新人 · 页面开发' : '新人 · 只读'
      role.createPr = enabled
      role.version++
      await tx.update(roles).set({ data: role }).where(match)
      await tx
        .insert(roleChanges)
        .values({ projectId, actorId, version: role.version, changedBy: manager, pageDev: enabled })
      return role
    })
  }
  return {
    init,
    sessions,
    setTraining,
    db,
    getRole,
    getProject,
    threadFor,
    list,
    change,
    changeIn,
    insert,
    load,
    create: (task: Task) => db.transaction((tx) => insert(tx, task)),
    get: (id: string) =>
      db.transaction((tx) => load(tx, id, false), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      }),
    close: () => client.end({ timeout: 5 }),
  }
}
