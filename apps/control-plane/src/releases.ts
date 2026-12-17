import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role } from '../../../packages/shared/src/model.ts'
import type { CandidateView } from '../../../packages/shared/src/threads.ts'
import type { TestPage } from '../../../packages/shared/src/releases.ts'
import { ApiError } from './api-error.ts'
import { threadContext } from './threads.ts'
import { environmentCurrent } from './setup-check.ts'
import { latest, requireCurrent } from './tasks.ts'
import type { Store, Transaction } from './store.ts'
import { validGate } from './workflow.ts'
import { bindingInput, releaseInput, releaseWorkflow } from './release-policy.ts'
import { brandState, requestBrand, pendingBrands, decideBrand } from './release-brand.ts'
import { planRelease } from './release-plan.ts'
import { rollbackTarget } from './release-rollback.ts'
import {
  effectState,
  lockEnvironment,
  recordRelease,
  reconcileRelease,
  type MockFault,
  type MockScope,
  type Delivery,
  type VersionRef,
} from './release-store.ts'

type Context = Awaited<ReturnType<typeof threadContext>>
type Command = z.infer<typeof releaseInput>
const threadId = z.object({ id: z.uuid() })
function scope({ owner, view }: Context): MockScope {
  if (view.project === 'pr') throw new ApiError(403, '本项目仅开放本地分支和模拟 PR。')
  return { projectId: owner.projectId, mode: view.project }
}

function reference({ id, runId, revisionId, digest, number }: CandidateView): VersionRef {
  return { id, runId, revisionId, digest, number }
}

async function reviewed(
  store: Store,
  tx: Transaction,
  { tasks, owner, project }: Context,
  candidate: CandidateView,
) {
  const task = tasks.find((t) => t.id === candidate.runId)
  if (
    !task ||
    task.status !== 'READY' ||
    task.workflow.archived ||
    !candidate.patch ||
    candidate.patch.exitCode !== 0 ||
    latest(task)?.id !== candidate.id ||
    task.revisions.at(-1)?.id !== candidate.revisionId
  )
    return
  try {
    requireCurrent(task, project, owner)
  } catch {
    return
  }
  if (await validGate(store, tx, task, owner, 'CHANGE')) return task.workflow.reviews?.at(-1)?.id
}

async function evaluate(store: Store, tx: Transaction, ctx: Context) {
  const { owner, view, writeBlock: block } = ctx
  const project = scope(ctx)
  const env = await effectState(tx, project, view.id)
  const candidate = view.candidates.at(-1)
  const task = candidate && ctx.tasks.find((t) => t.id === candidate.runId)
  const check =
    task && !environmentCurrent(task, ctx.project)
      ? '项目开发环境已更新，请重新运行环境检查。'
      : undefined
  const workflow = releaseWorkflow(project.mode, ctx.project)
  const brand = workflow.brand
    ? await brandState(tx, store, owner, view.id, workflow.version, candidate, env.test)
    : undefined
  const reviewId = candidate && !block ? await reviewed(store, tx, ctx, candidate) : undefined
  const target = rollbackTarget(env.history, env.live)
  // Recheck the exact source and restore version. A new draft or an old
  // publish approval is never a substitute for this pair.
  let recheckCandidateId: string | undefined
  async function checkVersion(row: Delivery) {
    const version = ctx.allCandidates.find(
      (c) => c.id === row.data.candidate.id && c.digest === row.data.candidate.digest,
    )
    if (!version || block) return
    const approved = await reviewed(store, tx, ctx, version)
    if (!approved && version.patch) recheckCandidateId = version.id
    return approved
  }
  const restoreReview =
    target && env.live && (await checkVersion(env.live)) ? await checkVersion(target) : undefined
  const plan = planRelease({
    owner,
    mode: project.mode,
    threadId: view.id,
    threadVersion: view.version,
    block: block ?? check,
    candidate: candidate && reference(candidate),
    reviewId,
    rollback: target && { target, reviewId: restoreReview, recheckCandidateId },
    brand,
    workflow,
    ...env,
  })
  return { ...plan, history: env.history, brand }
}

export function releaseService(
  store: Store,
  actor: Role,
  id: string,
  command?: Command,
  fault?: MockFault,
) {
  return store.db.transaction(
    async (tx) => {
      const ctx = await threadContext(store, tx, actor, id, !!command)
      if (command) await lockEnvironment(tx, scope(ctx))
      const plan = await evaluate(store, tx, ctx)
      if (!command) return plan.view
      if (ctx.view.status !== 'OPEN') throw new ApiError(409, '对话已关闭。')
      const { action, binding } = command
      const previous = plan.history.find((d) => d.binding === binding && d.data.action === action)
      if (previous) return plan.view
      const option = plan.view.actions[action]
      if (!option.binding || option.binding !== binding)
        throw new ApiError(409, option.reason ?? '候选、权限或环境已变化，请刷新后重新确认。')
      if (action === 'REQUEST_BRAND') {
        if (!plan.brand) throw new ApiError(409, '请核对品牌验收条件。')
        await requestBrand(tx, plan.brand)
      } else if (action === 'CHECK') {
        const unknown = plan.history.find((row) => row.status === 'UNKNOWN')
        if (!unknown) throw new ApiError(409, '没有待核对的回执。')
        await reconcileRelease(tx, id, unknown.id)
      } else {
        const order = plan.orders[action]
        if (!order) throw new ApiError(409, '当前没有可执行的操作。')
        await recordRelease(tx, order, fault)
      }
      return (await evaluate(store, tx, await threadContext(store, tx, actor, id, false))).view
    },
    command ? undefined : { isolationLevel: 'repeatable read' },
  )
}

const brandInput = z.strictObject({ binding: bindingInput, decision: z.enum(['PASS', 'REVISE']) })
async function brandQueue(
  store: Store,
  actor: Role,
  change?: z.infer<typeof brandInput> & { id: string },
) {
  return store.db.transaction(
    async (tx) => {
      const reviewer = await store.getRole(actor.projectId, actor.actorId, tx)
      if (!reviewer) throw new ApiError(403, '验收身份已失效。')
      const entries = await pendingBrands(tx, reviewer, change?.id)
      const results = []
      for (const row of entries) {
        if (row.data.reviewer !== reviewer.actorId || row.data.reviewerVersion !== reviewer.version)
          continue
        const author = await store.getRole(reviewer.projectId, row.data.actorId, tx)
        if (!author?.active) continue
        const ctx = await threadContext(store, tx, author, row.threadId, !!change)
        if (ctx.view.project === 'pr' || ctx.writeBlock) continue
        const project = scope(ctx)
        const workflow = releaseWorkflow(project.mode, ctx.project)
        if (!workflow.brand) continue
        if (change) await lockEnvironment(tx, project)
        const env = await effectState(tx, project, row.threadId)
        const candidate = ctx.view.candidates.at(-1)
        if (
          candidate &&
          ctx.tasks.some((t) => t.id === candidate.runId && !environmentCurrent(t, ctx.project))
        )
          continue
        if (!candidate || !(await reviewed(store, tx, ctx, candidate))) continue
        const step = await brandState(
          tx,
          store,
          author,
          row.threadId,
          workflow.version,
          candidate,
          env.test,
        )
        if (step?.id !== row.id || step.status !== 'PENDING' || !step.decisionBinding) continue
        if (change) {
          if (step.decisionBinding === change.binding) return decideBrand(tx, row.id, change.decision)
          continue
        }
        // The designated reviewer receives only the current, authorized test
        // preview. Neither the original conversation nor the patch is exposed.
        results.push({
          threadId: row.threadId,
          binding: step.decisionBinding,
          ...readTestPage(ctx, row.deploymentId, env),
        })
      }
      if (change) throw new ApiError(409, '验收版本或环境已变化，请重新核对。')
      return results
    },
    change ? undefined : { isolationLevel: 'repeatable read' },
  )
}

function readTestPage(
  ctx: Context,
  deliveryId: string,
  env: Awaited<ReturnType<typeof effectState>>,
): TestPage {
  const { test } = env
  if (!test || test.id !== deliveryId || test.status !== 'SUCCEEDED' || test.threadId !== ctx.view.id)
    throw new ApiError(409, '共享测试环境已变化，请重新提交测试。')
  const candidate = ctx.allCandidates.find(
    (c) => c.id === test.data.candidate.id && c.digest === test.data.candidate.digest,
  )
  if (!candidate?.patch || candidate.patch.exitCode !== 0)
    throw new ApiError(403, '当前身份无法查看本版测试结果。')
  return {
    simulated: true,
    number: candidate.number,
    generation: test.generation,
    preview: candidate.preview,
    verification: candidate.patch.verification ?? [],
    untested: candidate.patch.untested,
  }
}

export function registerReleases(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  const path = '/api/threads/:id/releases'
  app.get('/api/checkpoints', async (req) => brandQueue(store, await member(req)))
  app.post('/api/threads/:id/checkpoints/brand', async (req) =>
    brandQueue(store, await member(req), {
      id: threadId.parse(req.params).id,
      ...brandInput.parse(req.body),
    }),
  )
  app.get(path, async (req) => releaseService(store, await member(req), threadId.parse(req.params).id))
  app.post(path, async (req) =>
    releaseService(
      store,
      await member(req),
      threadId.parse(req.params).id,
      releaseInput.parse(req.body),
    ),
  )
  app.get(path + '/:deliveryId/test', async (req) => {
    const { id, deliveryId } = threadId.extend({ deliveryId: z.uuid() }).parse(req.params)
    const actor = await member(req)
    return store.db.transaction(
      async (tx) => {
        const ctx = await threadContext(store, tx, actor, id, false)
        return readTestPage(ctx, deliveryId, await effectState(tx, scope(ctx), id))
      },
      { isolationLevel: 'repeatable read' },
    )
  })
}
