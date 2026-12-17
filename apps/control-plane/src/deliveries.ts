import { createPublicKey, randomUUID, type KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  type DeliveryJob,
  type DeliveryRecord,
  approve,
  localPrRef,
  prepareDelivery,
} from '../../../packages/shared/src/delivery.ts'
import type { Role, Task, Project } from '../../../packages/shared/src/model.ts'
import { verifyDispatch, workspaceScope } from '../../../packages/shared/src/dispatch.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import type { DeliveryAction, Reply } from '../../../packages/shared/src/protocol.ts'
import { tasks, threads } from './schema.ts'
import { threadContext } from './threads.ts'
import type { Store, Transaction } from './store.ts'
import { draft } from './artifacts.ts'
import { scopeFor } from './roles.ts'
import { current, latest, targetFor, requireCurrent, requireWork, note, transition } from './tasks.ts'
import { evaluateStep, reviewSubject, validGate } from './workflow.ts'

export class DeliveryDenied extends Error {}
function buildJob(task: Task, p: Project, owner: Role, deliveryId: string, createdAt: number) {
  requireCurrent(task, p, owner)
  const attempt = latest(task)
  const review = task.workflow.reviews?.at(-1)
  const patch = draft(task, owner)
  const work = requireWork(task, owner)
  if (
    !owner.createPr ||
    !attempt?.finishedAt ||
    !attempt.result?.cleaned ||
    !patch ||
    !review ||
    review.target.stage !== 'CHANGE' ||
    review.target.action !== 'DELIVER' ||
    !attempt.packet.manifest.git.allowCreatePr ||
    !isDeepStrictEqual(work, attempt.packet.work) ||
    !isDeepStrictEqual(scopeFor(owner, work), workspaceScope(attempt.packet.manifest.git)) ||
    !isDeepStrictEqual(reviewSubject(task, owner, 'CHANGE').target, review.target) ||
    task.workflow.holds?.some(
      (h) =>
        h.action === 'DELIVER' && h.service !== review.target.service && !h.versions.at(-1)?.decision,
    )
  )
    throw new Error('本次交付不满足授权、评审或内容条件')
  return prepareDelivery(
    targetFor(task),
    attempt.packet,
    patch.changes,
    review.id,
    review.target.subjectDigest,
    deliveryId,
    createdAt,
  )
}
export function requestDelivery(
  store: Store,
  actor: Role,
  id: string,
  version: number,
  revisionId: string,
  checkOnly = false,
) {
  return store.change(id, async (task, p, owner, tx) => {
    if (task.actorId !== actor.actorId || task.projectId !== actor.projectId) throw new DeliveryDenied()
    if (
      task.status !== 'READY' ||
      task.events.length !== version ||
      current(task).id !== revisionId ||
      task.workflow.delivery
    )
      throw new Error('交付条件已变化')
    // store.change already holds this run's row. A concurrent edit or close
    // locks the same row before it may advance the conversation.
    const threadId = task.workflow.chat?.threadId ?? task.id
    if (
      task.workflow.chat ||
      (await tx.select({ id: threads.id }).from(threads).where(eq(threads.id, id)))[0]
    ) {
      const { view, writeBlock } = await threadContext(store, tx, owner, threadId, false)
      if (view.project !== 'pr' || writeBlock || view.candidates.at(-1)?.runId !== task.id)
        throw new Error('项目流程或候选已变化')
    }
    const job = buildJob(task, p, owner, randomUUID(), Date.now())
    if (!(await validGate(store, tx, task, owner, 'CHANGE'))) {
      transition(task, 'CHECKING', '交付前重新核对评审依据和裁决权限')
      await evaluateStep(tx, task, owner)
      return null
    }
    if (checkOnly) return null
    task.workflow.delivery = { spec: job.spec, phase: 'PENDING', receipts: [] }
    transition(task, 'DELIVERING', '发起人确认本版交付，准备本地特性分支', 'human')
    return job.spec.deliveryId
  })
}
const binding = { taskId: z.uuid(), deliveryId: z.uuid(), step: z.enum(['PUSH', 'PR']) }
const commit = z.string().regex(/^[a-f0-9]{40}$/)
const nodeInput = z.discriminatedUnion('type', [
  z.strictObject({
    ...binding,
    type: z.literal('delivery:authorize'),
    specDigest: z.string().regex(/^[a-f0-9]{64}$/),
    commit,
  }),
  z.strictObject({ ...binding, type: z.literal('delivery:blocked') }),
  z.strictObject({
    ...binding,
    type: z.literal('delivery:receipt'),
    commandId: z.uuid(),
    commit,
    finding: z.enum(['CONFIRMED', 'ABSENT', 'CONFLICT', 'UNKNOWN']),
  }),
])
function stop(task: Task, delivery: DeliveryRecord, reason: string): Reply {
  delivery.phase = 'STOPPED'
  transition(task, delivery.cancelRequested ? 'CANCELLED' : 'BLOCKED', reason)
  return { type: 'stop' }
}
function receipt(
  task: Task,
  delivery: DeliveryRecord,
  action: Extract<DeliveryAction, { type: 'delivery:receipt' }>,
): Reply {
  const { step, commandId, commit, finding } = action
  const expected = delivery.command
  if (
    (finding !== 'UNKNOWN' || delivery.phase !== 'ISSUED') &&
    delivery.receipts.some(
      (r) =>
        r.commandId === commandId && r.commit === commit && r.step === step && r.finding === finding,
    )
  )
    return { type: 'ok' }
  if (
    task.status !== 'DELIVERING' ||
    delivery.phase !== 'ISSUED' ||
    !expected ||
    commandId !== expected.commandId ||
    commit !== expected.commit ||
    step !== expected.step
  )
    return { type: 'stop' }
  delivery.receipts.push({ commandId, step, commit, finding, at: new Date().toISOString() })
  if (finding === 'UNKNOWN') {
    delivery.phase = 'UNKNOWN'
    note(task, '无法确定本次交付结果，等待核对，不会重复提交', 'runner')
    return { type: 'stop' }
  }
  delete delivery.command
  if (finding === 'CONFLICT') return stop(task, delivery, '本地分支或 PR 记录冲突，已停止交付')
  if (finding === 'CONFIRMED') {
    if (step === 'PR') {
      delivery.pr = localPrRef(delivery.spec.deliveryId)
      delivery.phase = 'DONE'
      transition(task, 'COMPLETED', '已确认本地模拟 PR，未合并、未发布', 'runner')
      return { type: 'ok' }
    }
    delivery.pushed = commit
    note(task, '已确认本地特性分支提交 ' + commit.slice(0, 7), 'runner')
  }
  if (delivery.cancelRequested) return stop(task, delivery, '已核对实际结果，按发起人要求停止后续交付')
  if (finding === 'ABSENT') {
    delivery.phase = 'RETRY'
    note(task, '已核对该步骤尚未完成，可单独重试', 'runner')
  } else delivery.phase = 'PENDING'
  return { type: 'ok' }
}
export function deliveryService(store: Store, projectId: string, key: KeyObject) {
  const publicKey = createPublicKey(key)
  async function revalidate(
    tx: Transaction,
    task: Task,
    p: Project,
    owner: Role,
    d: DeliveryRecord,
  ): Promise<DeliveryJob | undefined> {
    let job: DeliveryJob
    try {
      job = buildJob(task, p, owner, d.spec.deliveryId, d.spec.createdAt)
      const packet = latest(task)!.packet
      // Check provenance at dispatch. Current authority is established separately
      // below. An execution manifest alone can never authorize a delivery.
      verifyDispatch(packet, targetFor(task), Date.parse(packet.manifest.issuedAt), publicKey)
      if (!isDeepStrictEqual(job.spec, d.spec)) return
    } catch {
      return
    }
    if (!(await validGate(store, tx, task, owner, 'CHANGE'))) return
    return job
  }
  async function next(): Promise<Reply> {
    const [row] = await store.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, projectId),
          eq(tasks.status, 'DELIVERING'),
          sql`${tasks.workflow}->'delivery'->>'phase' IN ('PENDING','ISSUED')`,
        ),
      )
      .orderBy(tasks.createdAt)
      .limit(1)
    if (!row) return { type: 'idle' }
    return store.change<Reply>(row.id, async (task, p, owner, tx) => {
      const d = task.workflow.delivery
      if (p.id !== projectId || task.status !== 'DELIVERING' || !d) return { type: 'idle' }
      if (d.phase === 'ISSUED' && d.command)
        return { type: 'delivery:probe', spec: d.spec, ...d.command }
      if (d.phase !== 'PENDING' || d.command) return { type: 'idle' }
      const job = await revalidate(tx, task, p, owner, d)
      if (!job) return stop(task, d, '授权、基线、补丁或评审依据已变化，已停止交付')
      return { type: 'delivery', job, step: d.pushed ? 'PR' : 'PUSH' }
    })
  }
  async function handle(raw: DeliveryAction): Promise<Reply> {
    const action = nodeInput.parse(raw)
    return store.change<Reply>(action.taskId, async (task, p, owner, tx) => {
      const d = task.workflow.delivery
      if (p.id !== projectId || !d || d.spec.deliveryId !== action.deliveryId) return { type: 'stop' }
      if (action.type === 'delivery:receipt') return receipt(task, d, action)
      if (
        task.status !== 'DELIVERING' ||
        d.phase !== 'PENDING' ||
        d.command ||
        d.cancelRequested ||
        action.step !== (d.pushed ? 'PR' : 'PUSH')
      )
        return { type: 'stop' }
      if (action.type === 'delivery:blocked')
        return stop(task, d, '无法核对本地基线、分支或产物，停止交付')
      const job = await revalidate(tx, task, p, owner, d)
      if (!job || digest(d.spec) !== action.specDigest || (d.pushed && action.commit !== d.pushed))
        return stop(task, d, '在线复核未通过，停止后续交付')
      const proof = approve(job, action.step, action.commit, Date.now(), key)
      d.phase = 'ISSUED'
      d.command = { commandId: proof.commandId, step: action.step, commit: action.commit }
      note(
        task,
        action.step === 'PUSH'
          ? '在线核验通过，已签发一次性分支指令'
          : '在线核验通过，已签发一次性模拟 PR 指令',
      )
      return { type: 'delivery:approved', approval: proof }
    })
  }
  return { next, handle }
}
export function recoverDelivery(
  store: Store,
  actor: Role,
  id: string,
  deliveryId: string,
  version: number,
  action: 'CHECK' | 'RETRY',
) {
  return store.change(id, async (task, p, owner, tx) => {
    if (task.actorId !== actor.actorId || p.id !== actor.projectId || !owner.active)
      throw new DeliveryDenied()
    const d = task.workflow.delivery
    if (
      !d ||
      d.spec.deliveryId !== deliveryId ||
      task.status !== 'DELIVERING' ||
      task.events.length !== version
    )
      throw new Error('交付已变化')
    if (action === 'CHECK') {
      if (!d.command || d.phase !== 'UNKNOWN') throw new Error('无需核对')
      d.phase = 'ISSUED'
      note(task, '发起人要求核对已有交付结果，本次不签发新指令', 'human')
    } else {
      if (d.phase !== 'RETRY' || d.command || d.cancelRequested) throw new Error('未确认上一步结果')
      const job = buildJob(task, p, owner, d.spec.deliveryId, d.spec.createdAt)
      if (!isDeepStrictEqual(job.spec, d.spec) || !(await validGate(store, tx, task, owner, 'CHANGE')))
        throw new Error('交付条件已变化')
      d.phase = 'PENDING'
      note(task, d.pushed ? '发起人确认只重试创建模拟 PR' : '发起人确认重试尚未创建的特性分支', 'human')
    }
    return { deliveryId }
  })
}
