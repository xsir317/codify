import type { FastifyInstance, FastifyRequest } from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Role } from '../../../packages/shared/src/model.ts'
import {
  activeSetup,
  initialSetup,
  type ProjectSetupView,
} from '../../../packages/shared/src/project-setup.ts'
import { ApiError } from './api-error.ts'
import { projects, threads } from './schema.ts'
import type { Store } from './store.ts'
import { checkSetupPatch, environmentCurrent } from './setup-check.ts'
import { changeSetup, setupInput } from './setup-policy.ts'
import { latest, note, requireCurrent } from './tasks.ts'
import { threadContext } from './threads.ts'

export function registerProjectSetup(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  const path = '/api/admin/projects/:project/setup'
  async function settings(req: FastifyRequest, save: boolean) {
    const requester = await member(req)
    const { project: id } = z.object({ project: z.string() }).parse(req.params)
    if (requester.projectId !== id || !requester.manage) throw new ApiError(403, '需要项目管理权。')
    const input = save ? setupInput.parse(req.body) : undefined
    return store.db.transaction(async (tx): Promise<ProjectSetupView> => {
      // Serialize revision checks with dispatch and release authorization,
      // which both acquire a shared lock on this project.
      const [row] = await tx
        .select()
        .from(projects)
        .where(eq(projects.id, id))
        .for(input ? 'update' : 'share')
      const manager = await store.getRole(id, requester.actorId, tx)
      if (!row || !manager?.active || !manager.manage) throw new ApiError(403, '需要项目管理权。')
      const current = row.data.setup ?? initialSetup
      const setup = input ? changeSetup(current, input, manager.actorId) : current
      if (input)
        await tx
          .update(projects)
          .set({ data: { ...row.data, setup } })
          .where(eq(projects.id, id))
      const [counts] = await tx
        .select({
          openTasks: sql<number>`count(*)::int`,
          activityTasks: sql<number>`(count(*) filter (where ${threads.data}->>'project' = 'activity'))::int`,
        })
        .from(threads)
        .where(and(eq(threads.projectId, id), sql`${threads.data}->>'status' = 'OPEN'`))
      return { ...setup, ...counts! }
    })
  }
  app.get(path, (req) => settings(req, false))
  app.post(path, (req) => settings(req, true))

  app.post('/api/threads/:id/environment-check', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { version, candidateId } = z
      .strictObject({ version: z.string(), candidateId: z.uuid() })
      .parse(req.body)
    return store.db.transaction(async (tx) => {
      const { view, writeBlock, owner } = await threadContext(store, tx, actor, id, true)
      const candidate = view.candidates.at(-1)
      if (
        writeBlock ||
        view.session?.status === 'EXPIRED' ||
        view.version !== version ||
        !candidate?.patch ||
        candidate.id !== candidateId
      )
        throw new ApiError(409, writeBlock ?? '请核对当前候选和工作会话。')
      await store.changeIn(tx, candidate.runId, (task, project) => {
        requireCurrent(task, project, owner)
        if (
          task.status !== 'READY' ||
          latest(task)?.id !== candidateId ||
          task.workflow.chat?.threadId !== id ||
          environmentCurrent(task, project)
        )
          throw new ApiError(409, '候选已变化或无需重新检查。')
        const { config, environmentVersion } = activeSetup(project)
        const failure = checkSetupPatch(config, candidate.patch!)
        if (failure) throw new ApiError(409, failure)
        task.workflow.setupCheck = {
          candidateId,
          environmentVersion,
          digest: candidate.digest,
          at: new Date().toISOString(),
        }
        note(task, `环境 v${environmentVersion} · ${config.test} 模拟检查通过，未执行发布或提测。`)
      })
      return { ok: true }
    })
  })
}
