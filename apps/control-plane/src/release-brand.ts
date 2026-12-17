import { randomUUID } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import { bigserial, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { Role } from '../../../packages/shared/src/model.ts'
import type { BrandStatus } from '../../../packages/shared/src/releases.ts'
import type { CandidateView } from '../../../packages/shared/src/threads.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { ApiError } from './api-error.ts'
import { mockGrants, workflows } from './release-policy.ts'
import type { Delivery } from './release-store.ts'
import { diagnosisScope } from './roles.ts'
import type { Store, Transaction } from './store.ts'

interface CheckpointData {
  workflowVersion: number
  actorId: string
  roleVersion: number
  reviewer: string
  reviewerVersion: number
  candidateId: string
  digest: string
  generation: number
}
const checkpoints = pgTable('brand_checkpoints', {
  seq: bigserial({ mode: 'number' }).primaryKey(),
  id: uuid().notNull(),
  projectId: text('project_id').notNull(),
  threadId: uuid('thread_id').notNull(),
  deploymentId: uuid('deployment_id').notNull(),
  binding: text().notNull(),
  status: text().$type<BrandStatus>().notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  data: jsonb().$type<CheckpointData>().notNull(),
})
type Checkpoint = typeof checkpoints.$inferSelect
export function designated(role: Role) {
  return role.actorId === workflows.brand.reviewer && mockGrants(role).checkpoint === true
}
export function brandStep(
  current: CheckpointData,
  entry: Pick<Checkpoint, 'status' | 'id' | 'data'> | undefined,
  reviewer: Role,
) {
  if (
    !designated(reviewer) ||
    current.reviewer !== reviewer.actorId ||
    current.reviewerVersion !== reviewer.version
  )
    return
  return entry && digest(current) === digest(entry.data) ? entry : undefined
}

export async function brandState(
  tx: Transaction,
  store: Store,
  owner: Role,
  threadId: string,
  candidate?: CandidateView,
  test?: Delivery,
) {
  if (
    !candidate?.patch ||
    !test?.generation ||
    test.threadId !== threadId ||
    test.status !== 'SUCCEEDED' ||
    test.data.candidate.id !== candidate.id ||
    test.data.candidate.digest !== candidate.digest ||
    test.data.workflowVersion !== workflows.brand.version
  )
    return
  const reviewer = await store.getRole(owner.projectId, workflows.brand.reviewer, tx)
  if (!reviewer || !designated(reviewer)) return
  const scope = diagnosisScope(reviewer)
  if (!candidate.patch.changes.every((c) => readable(scope, c.path))) return
  const data: CheckpointData = {
    actorId: owner.actorId,
    roleVersion: owner.version,
    reviewer: reviewer.actorId,
    reviewerVersion: reviewer.version,
    workflowVersion: workflows.brand.version,
    candidateId: candidate.id,
    digest: candidate.digest,
    generation: test.generation,
  }
  const target = { threadId, projectId: owner.projectId, deploymentId: test.id, data }
  const [last] = await tx
    .select()
    .from(checkpoints)
    .where(and(eq(checkpoints.threadId, threadId), eq(checkpoints.deploymentId, test.id)))
    .orderBy(desc(checkpoints.seq))
    .limit(1)
  const current = brandStep(data, last, reviewer)
  return {
    ...target,
    reviewer: reviewer.name,
    id: current?.id,
    status: current?.status,
    requestBinding: digest({ target, previous: last?.id ?? null }),
    decisionBinding: current ? digest({ target, checkpoint: current.id }) : undefined,
  }
}

export type BrandState = NonNullable<Awaited<ReturnType<typeof brandState>>>

export async function requestBrand(tx: Transaction, step: BrandState) {
  const { projectId, threadId, deploymentId, requestBinding: binding, data } = step
  await tx
    .insert(checkpoints)
    .values({ id: randomUUID(), projectId, threadId, deploymentId, binding, status: 'PENDING', data })
}

export async function pendingBrands(tx: Transaction, actor: Role, threadId?: string) {
  if (!designated(actor)) throw new ApiError(403, '仅指定的品牌验收人可查看本次验收。')
  return tx
    .select()
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.projectId, actor.projectId),
        eq(checkpoints.status, 'PENDING'),
        threadId ? eq(checkpoints.threadId, threadId) : undefined,
      ),
    )
    .orderBy(desc(checkpoints.seq))
}
export async function decideBrand(tx: Transaction, id: string, status: 'PASS' | 'REVISE') {
  const changed = await tx
    .update(checkpoints)
    .set({ status, decidedAt: new Date() })
    .where(and(eq(checkpoints.id, id), eq(checkpoints.status, 'PENDING')))
    .returning({ id: checkpoints.id })
  if (!changed.length) throw new ApiError(409, '品牌验收已变化，请刷新。')
  return { status }
}
