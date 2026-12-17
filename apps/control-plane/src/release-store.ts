import { randomUUID } from 'node:crypto'
import { and, desc, eq, sql } from 'drizzle-orm'
import { bigserial, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { MockAction, ReleasePointer, ReleaseRecord } from '../../../packages/shared/src/releases.ts'
import type { CandidateView } from '../../../packages/shared/src/threads.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { ApiError } from './api-error.ts'
import type { Transaction } from './store.ts'

export type MockScope = { projectId: string; mode: 'activity' | 'brand' }
export type VersionRef = Pick<CandidateView, 'id' | 'runId' | 'revisionId' | 'digest' | 'number'>
export interface Order extends MockScope {
  threadId: string
  threadVersion: string
  actorId: string
  actorName: string
  roleVersion: number
  action: MockAction
  workflowVersion: number
  candidate: VersionRef
  reviewId: string
  testGeneration: number
  liveGeneration: number
  previousAttempt: string | null
  testId?: string
  previousLiveId?: string
  rollbackTargetId?: string
  checkpointId?: string
}

const releases = pgTable('mock_releases', {
  seq: bigserial({ mode: 'number' }).primaryKey(),
  id: uuid().notNull(),
  projectId: text('project_id').notNull(),
  mode: text().notNull(),
  threadId: uuid('thread_id').notNull(),
  binding: text().notNull(),
  status: text().$type<ReleaseRecord['status']>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  data: jsonb().$type<Order>().notNull(),
})
const effects = pgTable('mock_effects', {
  deliveryId: uuid('delivery_id').primaryKey(),
  projectId: text('project_id').notNull(),
  mode: text().notNull(),
  target: text().notNull(),
  generation: integer().notNull(),
})
export type Delivery = typeof releases.$inferSelect & { generation: number | null }

export async function releasePending(tx: Transaction, threadId: string) {
  const [item] = await tx
    .select({ id: releases.id })
    .from(releases)
    .where(and(eq(releases.threadId, threadId), eq(releases.status, 'UNKNOWN')))
    .limit(1)
  return !!item
}

export function environmentPointer(threadId: string, current?: Delivery): ReleasePointer {
  if (!current?.generation) return { generation: 0 }
  const { generation } = current
  if (current.threadId !== threadId) return { generation, other: true }
  if (current.status !== 'SUCCEEDED') return { generation }
  return {
    generation,
    number: current.data.candidate.number,
    deliveryId: current.id,
    action: current.data.action,
  }
}

export async function lockEnvironment(tx: Transaction, { projectId, mode }: MockScope) {
  // 发布同时比较两个代次。即使尚无任何部署也须串行。
  const key = projectId + ':mock:' + mode
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`)
}
export async function effectState(tx: Transaction, { projectId, mode }: MockScope, threadId: string) {
  async function current(target: 'test' | 'live') {
    const [latest] = await tx
      .select({ row: releases, generation: effects.generation })
      .from(effects)
      .innerJoin(releases, eq(releases.id, effects.deliveryId))
      .where(and(eq(effects.projectId, projectId), eq(effects.mode, mode), eq(effects.target, target)))
      .orderBy(desc(effects.generation))
      .limit(1)
    return latest && { ...latest.row, generation: latest.generation }
  }
  const history = await tx
    .select({ row: releases, generation: effects.generation })
    .from(releases)
    .leftJoin(effects, eq(releases.id, effects.deliveryId))
    .where(
      and(eq(releases.projectId, projectId), eq(releases.mode, mode), eq(releases.threadId, threadId)),
    )
    .orderBy(releases.seq)
  return {
    test: await current('test'),
    live: await current('live'),
    history: history.map(({ row, generation }) => ({ ...row, generation })),
  }
}

export async function recordRelease(tx: Transaction, data: Order) {
  const { projectId, mode, threadId, action } = data
  await lockEnvironment(tx, data)
  const binding = digest(data)
  const [duplicate] = await tx
    .select({ id: releases.id })
    .from(releases)
    .where(eq(releases.binding, binding))
  if (duplicate) return duplicate
  const { test, live } = await effectState(tx, data, threadId)
  const testing = action === 'DEPLOY_TEST'
  if (
    (action !== 'ROLLBACK' && data.testGeneration !== (test?.generation ?? 0)) ||
    (!testing && data.liveGeneration !== (live?.generation ?? 0))
  )
    throw new ApiError(409, '共享环境已变化，请刷新后核对。')
  const id = randomUUID()
  await tx.insert(releases).values({ id, projectId, mode, threadId, binding, status: 'SUCCEEDED', data })
  await tx
    .insert(effects)
    .values({
      deliveryId: id,
      projectId,
      mode,
      target: testing ? 'test' : 'live',
      generation: 1 + (testing ? data.testGeneration : data.liveGeneration),
    })
  return { id }
}
