import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role } from '../../../packages/shared/src/model.ts'
import type { CandidateView, ThreadView } from '../../../packages/shared/src/threads.ts'
import { ApiError } from './api-error.ts'
import { changeTestRead, queryIntent, testAnswer, testRef } from './mock-test-environment.ts'
import { effectState, environmentPointer } from './release-store.ts'
import { roles } from './schema.ts'
import type { Store, Transaction } from './store.ts'
import type { ThreadState } from './thread-state.ts'

export type { TestQueryRef } from './mock-test-environment.ts'

const grant = z.strictObject({
  actorId: z.string().min(1),
  enabled: z.boolean(),
  revision: z.number().int().nonnegative(),
})

export function registerTestData(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  const path = '/api/admin/projects/:project/test-data'
  async function access(req: FastifyRequest, save: boolean) {
    const actor = await member(req)
    const { project } = z.object({ project: z.string() }).parse(req.params)
    if (actor.projectId !== project || !actor.manage) throw new ApiError(403, '需要项目管理权。')
    const input = save ? grant.parse(req.body) : undefined
    return store.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(roles)
        .where(eq(roles.projectId, project))
        .orderBy(roles.actorId)
        .for(input ? 'update' : 'share')
      const admin = rows.find((row) => row.actorId === actor.actorId)?.data
      if (!admin?.active || !admin.manage) throw new ApiError(403, '需要项目管理权。')
      if (input) {
        const subject = rows.find((row) => row.actorId === input.actorId)
        if (!subject) throw new ApiError(404, '未找到项目成员。')
        subject.data = changeTestRead(admin, subject.data, input.enabled, input.revision)
        await tx
          .update(roles)
          .set({ data: subject.data })
          .where(and(eq(roles.projectId, project), eq(roles.actorId, subject.actorId)))
      }
      return rows
        .filter((row) => row.data.active)
        .map(({ actorId, data }) => ({
          actorId,
          name: data.name,
          enabled: !!data.demoTestRead,
          revision: data.demoTestRevision ?? 0,
        }))
    })
  }
  app.get(path, (req) => access(req, false))
  app.post(path, (req) => access(req, true))
}

async function deployed(tx: Transaction, view: ThreadView, owner: Role) {
  if (view.project === 'pr') return
  const { test, history } = await effectState(
    tx,
    { projectId: owner.projectId, mode: view.project },
    view.id,
  )
  if (history.some((entry) => entry.status === 'UNKNOWN' && entry.data.action === 'DEPLOY_TEST')) return
  const pointer = environmentPointer(view.id, test)
  return { pointer, target: pointer.deliveryId ? test?.data.candidate : undefined }
}

export async function testDataMessage(
  tx: Transaction,
  { state, owner, view }: { state: ThreadState; owner: Role; view: ThreadView },
  text: string,
  messageId: string,
) {
  if (!queryIntent(text)) return
  if (view.project === 'pr') return { reply: '仅交付 PR 的项目没有模拟测试环境。' }
  if (!owner.demoTestRead)
    return {
      reply: '没有测试数据只读权限。仅凭代码无法确认测试账号地区和当前活动配置，请联系项目技术负责人。',
    }
  const pointer = (await deployed(tx, view, owner))?.pointer
  const ref = pointer && testRef(owner, pointer)
  if (!ref)
    return {
      reply: pointer?.other
        ? '共享测试环境已被其他任务覆盖，请先核对本任务的测试版本。'
        : '提测回执尚未核实，请先核对实际测试版本。',
    }
  ;(state.testQueries ??= {})[messageId] = ref
  return { reply: '请核对当前查询权限和测试版本。' }
}

// Never persist answers in chat, the working session or the role record.
export async function describeTestData(
  tx: Transaction,
  state: ThreadState,
  view: ThreadView,
  owner: Role,
  allCandidates: CandidateView[] = view.candidates,
) {
  if (!state.testQueries) return
  const current = owner.demoTestRead ? await deployed(tx, view, owner) : undefined
  const target = current?.target
  const version = target && allCandidates.find((c) => c.id === target.id && c.digest === target.digest)
  const pointer =
    target && (!version?.patch || version.patch.exitCode !== 0) ? undefined : current?.pointer
  const audience = version?.patch?.changes.find((c) => c.path === 'activity/audience.json')
  const global = audience?.after?.text.trim() === '{"regions":["*"]}'
  for (const turn of view.turns) {
    const ref = state.testQueries[turn.clientMessageId]
    if (ref)
      turn.answer = pointer
        ? testAnswer(owner, ref, pointer, global)
        : '当前无权核对测试数据或提测结果未明，原结果已隐藏。'
  }
}
