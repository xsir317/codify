import { deliveryService } from './deliveries.ts'
import { evaluateStep, refreshPlan } from './workflow.ts'
import { requestStop, ackStop } from './stop.ts'
import { assetService } from './assets.ts'
import type { KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { progressLabels, terminal, type Project } from '../../../packages/shared/src/model.ts'
import type { NodeAction, Reply } from '../../../packages/shared/src/protocol.ts'
import type { Store } from './store.ts'
import {
  ackStart,
  targetFor,
  attemptFor,
  current,
  dispatch,
  latest,
  note,
  progress,
  report,
  requireCurrent,
  transition,
} from './tasks.ts'
import { z } from 'zod'

const duration = z.number().int().nonnegative()
const fileContent = z
  .strictObject({ mode: z.enum(['100644', '100755']), text: z.string().max(65536) })
  .nullable()
const changes = z
  .array(z.strictObject({ path: z.string(), before: fileContent, after: fileContent }))
  .max(100)
const resultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    cleaned: z.literal(true),
    elapsedMs: duration,
    diagnosis: z.null(),
    patch: z.strictObject({
      changes,
      incremental: changes.optional(),
      verification: z
        .array(
          z.strictObject({
            phase: z.enum(['red', 'green', 'regression']),
            exitCode: z.number().int().nullable(),
            requests: z.number().int().nonnegative().max(2).optional(),
            detail: z.string().max(120),
          }),
        )
        .max(3)
        .optional(),
      impact: z
        .union([
          z.strictObject({ type: z.enum(['NONE', 'LOCAL']) }),
          z.strictObject({ type: z.literal('CONTRACT'), evidence: z.null() }),
          z.strictObject({
            type: z.literal('READ'),
            audience: z.enum(['regional', 'global']),
            seconds: z.union([z.literal(1), z.literal(60)]),
          }),
        ])
        .optional(),
      exitCode: z.number().int().nullable(),
      untested: z.array(z.string().max(100)).max(10),
    }),
  }),
  z.strictObject({
    ok: z.literal(true),
    cleaned: z.literal(true),
    elapsedMs: duration,
    diagnosis: z.strictObject({
      file: z.literal('activity/stock.mjs'),
      line: z.literal(3),
      intervalMs: z.literal(1000),
      commit: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .nullable(),
    }),
  }),
  z.strictObject({
    ok: z.literal(false),
    cleaned: z.boolean(),
    elapsedMs: duration,
    reason: z.enum(['scope', 'cleanup', 'sandbox', 'invalid', 'timeout', 'cancelled', 'interrupted']),
  }),
])

export function broker(store: Store, project: Project, key: KeyObject) {
  const deliveries = deliveryService(store, project.id, key)
  const assets = assetService(store, project.id)
  async function next(): Promise<Reply> {
    const job = await assets.next()
    if (job) return { type: 'import', job }
    const [item] = await store.list(project.id, ['QUEUED', 'DISPATCHED', 'RUNNING'], 1)
    if (!item) return deliveries.next()
    return store.change<Reply>(item.id, async (task, p, r, tx) => {
      if (terminal(task.status)) return { type: 'idle' }
      if (task.status === 'RUNNING') return { type: 'reconcile', target: targetFor(task) }
      try {
        requireCurrent(task, p, r)
        if (task.workflow.chat) await store.sessions.verify(tx, task.workflow.chat, r, true)
      } catch {
        transition(task, 'BLOCKED', '项目权限、工作会话或基线已变化，停止派单')
        return { type: 'stop' }
      }
      if (task.status === 'QUEUED' || task.status === 'DISPATCHED') await refreshPlan(store, tx, task, r)
      if (task.status === 'QUEUED') dispatch(task, p, r, key)
      const a = latest(task)
      if (!a || task.status !== 'DISPATCHED') return { type: 'idle' }
      return { type: 'dispatch', packet: a.packet, target: targetFor(task) }
    })
  }
  async function handle(action: NodeAction): Promise<Reply> {
    if (action.type === 'metadata') {
      await assets.receive(action.job, action.metadata)
      return { type: 'ok' }
    }
    if (action.type === 'next') return next()
    if (
      action.type === 'delivery:authorize' ||
      action.type === 'delivery:blocked' ||
      action.type === 'delivery:receipt'
    )
      return deliveries.handle(action)
    const { target } = action
    return store.change<Reply>(target.taskId, async (task, p, r, tx) => {
      const a = attemptFor(task, target.attemptId)
      if (p.id !== project.id || !isDeepStrictEqual(target, targetFor(task)))
        throw new Error('无效的派单目标')
      const receipt = action.type === 'result' || action.type === 'reconcile'
      if (receipt && a.finishedAt) return { type: 'ok' }
      if (terminal(task.status)) return { type: 'stop' }
      const now = Date.now()
      try {
        requireCurrent(task, p, r)
        if (task.workflow.chat) await store.sessions.verify(tx, task.workflow.chat, r, true)
      } catch {
        requestStop(task, 'revoked', now)
      }
      if (terminal(task.status)) return { type: 'stop' }
      if (a.stop) {
        if (receipt || action.type === 'orphan') ackStop(task, a, receipt ? action.result.cleaned : true)
        return { type: 'stop' }
      }
      const until = Math.min(
        Date.parse(a.packet.manifest.expiresAt),
        a.acceptedAt ? Date.parse(a.acceptedAt) + 30000 : Infinity,
      )
      if (
        action.type === 'decline' ||
        action.type === 'orphan' ||
        now >= Math.min(until, a.leaseUntil ?? Infinity)
      ) {
        if (task.status === 'RUNNING' && !receipt && action.type !== 'orphan') return { type: 'stop' }
        a.finishedAt = new Date(now).toISOString()
        a.result = {
          ok: false,
          reason: action.type === 'orphan' ? 'interrupted' : 'timeout',
          cleaned: receipt ? action.result.cleaned : true,
          elapsedMs: receipt ? action.result.elapsedMs : 0,
        }
        transition(task, 'FAILED', '执行许可失效、执行中断或节点拒绝接单，未复用旧结果', 'runner')
        return { type: 'stop' }
      }
      if (action.type === 'heartbeat') {
        if (task.status !== 'RUNNING') return { type: 'stop' }
        a.leaseUntil = Math.min(until, now + 5000)
        return { type: 'lease', until: a.leaseUntil }
      }
      if (task.status === 'DISPATCHED' && (action.type === 'accept' || action.type === 'started')) {
        await refreshPlan(store, tx, task, r)
        if (a.finishedAt) return { type: 'stop' }
      }
      if (action.type === 'accept') {
        if (task.status !== 'DISPATCHED') return { type: 'stop' }
        if (!a.acceptedAt) {
          a.acceptedAt = new Date().toISOString()
          note(task, '执行节点已核对授权签名并接单', 'runner')
        }
        a.leaseUntil ??= Math.min(until, now + 5000)
        return { type: 'start', until: a.leaseUntil }
      }
      if (!a.acceptedAt) throw new Error('节点尚未接单')
      if (action.type === 'started') ackStart(task, a.id)
      else if (action.type === 'progress') {
        if (!Number.isSafeInteger(action.seq) || !Object.hasOwn(progressLabels, action.step))
          throw new Error('未知进度')
        progress(task, a.id, action.seq, action.step)
      } else if (receipt) {
        if (action.type === 'reconcile') {
          if (!Array.isArray(action.steps) || action.steps.length > 32) throw new Error('进度补传无效')
          action.steps.forEach((step, i) => progress(task, a.id, i + 1, step))
        }
        const result = resultSchema.parse(action.result)
        if (
          result.ok &&
          result.diagnosis &&
          (result.diagnosis.commit !== null) !== (a.packet.manifest.git.historyMode === 'full')
        )
          throw new Error('历史依据不匹配')
        report(task, a.id, result)
        if (task.status === 'CHECKING') await evaluateStep(tx, task, r)
      } else throw new Error('不支持的节点消息')
      return { type: 'ok' }
    })
  }
  return { next, handle }
}
