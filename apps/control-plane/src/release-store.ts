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

// Faults are supplied by in-process fixtures only. HTTP input cannot select
// a fault or provide an effect, a generation or a receipt.
export type MockFault = 'FAIL' | 'TIMEOUT' | 'LOST_RECEIPT'
export function adapterOutcome(fault?: MockFault): { apply: boolean; status: ReleaseRecord['status'] } {
  switch (fault) {
    case 'FAIL':
      return { apply: false, status: 'FAILED' }
    case 'TIMEOUT':
      return { apply: false, status: 'UNKNOWN' }
    case 'LOST_RECEIPT':
      return { apply: true, status: 'UNKNOWN' }
    default:
      return { apply: true, status: 'SUCCEEDED' }
  }
}

export async function recordRelease(tx: Transaction, data: Order, fault?: MockFault) {
  const { projectId, mode, threadId, action } = data
  await lockEnvironment(tx, data)
  const binding = digest(data)
  const [duplicate] = await tx
    .select({ id: releases.id })
    .from(releases)
    .where(eq(releases.binding, binding))
  if (duplicate) return duplicate
  const { test, live, history } = await effectState(tx, data, threadId)
  if (history.some((r) => r.status === 'UNKNOWN')) throw new ApiError(409, '请先核对模拟交付结果。')
  const testing = action === 'DEPLOY_TEST'
  if (
    (action !== 'ROLLBACK' && data.testGeneration !== (test?.generation ?? 0)) ||
    (!testing && data.liveGeneration !== (live?.generation ?? 0))
  )
    throw new ApiError(409, '共享环境已变化，请刷新后核对。')
  const id = randomUUID()
  const { apply, status } = adapterOutcome(fault)
  await tx.insert(releases).values({ id, projectId, mode, threadId, binding, status, data })
  if (!apply) return { id }
  await tx.insert(effects).values({
    deliveryId: id,
    projectId,
    mode,
    target: testing ? 'test' : 'live',
    generation: 1 + (testing ? data.testGeneration : data.liveGeneration),
  })
  return { id }
}

// Reconciliation never writes the adapter ledger. An old successful effect
// remains an historical fact even if the shared environment has since moved.
export async function reconcileRelease(tx: Transaction, threadId: string, id: string) {
  const match = and(eq(releases.id, id), eq(releases.threadId, threadId))
  const [entry] = await tx.select().from(releases).where(match).for('update')
  if (!entry || entry.status !== 'UNKNOWN') throw new ApiError(409, '当前没有待核对的回执。')
  const [receipt] = await tx.select().from(effects).where(eq(effects.deliveryId, id))
  const testing = entry.data.action === 'DEPLOY_TEST'
  if (
    receipt &&
    (receipt.mode !== entry.mode ||
      receipt.projectId !== entry.projectId ||
      receipt.target !== (testing ? 'test' : 'live') ||
      receipt.generation !== 1 + (testing ? entry.data.testGeneration : entry.data.liveGeneration))
  )
    throw new ApiError(409, '回执与本次操作不符，请保留原记录。')
  await tx
    .update(releases)
    .set({ status: receipt ? 'SUCCEEDED' : 'FAILED' })
    .where(match)
}
