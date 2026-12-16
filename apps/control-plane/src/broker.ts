import { assetService } from './assets.ts'
import type { KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Target } from '../../../packages/shared/src/dispatch.ts'
import { progressLabels, terminal, type Project, type Task } from '../../../packages/shared/src/model.ts'
import type { NodeAction, Reply } from '../../../packages/shared/src/protocol.ts'
import type { Store } from './store.ts'
import {
  ackStart,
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
const resultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    cleaned: z.literal(true),
    elapsedMs: duration,
    diagnosis: z.null(),
    patch: z.strictObject({
      changes: z
        .array(z.strictObject({ path: z.string(), before: fileContent, after: fileContent }))
        .max(100),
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

function targetFor(task: Task): Target {
  const rev = current(task)
  return {
    taskId: task.id,
    revisionId: rev.id,
    attemptId: latest(task)!.id,
    actorId: task.actorId,
    projectId: task.projectId,
    runnerId: 'local',
    baseCommitSha: rev.baseCommitSha,
    policyVersion: rev.policyVersion,
  }
}

export function broker(store: Store, project: Project, key: KeyObject) {
  const assets = assetService(store, project.id)
  async function next(): Promise<Reply> {
    const job = await assets.next()
    if (job) return { type: 'import', job }
    const [item] = await store.list(project.id, ['QUEUED', 'DISPATCHED', 'RUNNING'], 1)
    if (!item) return { type: 'idle' }
    return store.change<Reply>(item.id, (task, p, r) => {
      if (terminal(task.status)) return { type: 'idle' }
      try {
        requireCurrent(task, p, r)
      } catch {
        transition(task, 'BLOCKED', '项目权限或基线已变化，停止派单')
        return { type: 'stop' }
      }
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
    const { target } = action
    return store.change<Reply>(target.taskId, (task, p, r) => {
      const a = attemptFor(task, target.attemptId)
      if (p.id !== project.id || !isDeepStrictEqual(target, targetFor(task)))
        throw new Error('无效的派单目标')
      if (action.type === 'result' && a.finishedAt) return { type: 'ok' }
      if (terminal(task.status)) return { type: 'stop' }
      requireCurrent(task, p, r)
      const until = Date.parse(a.packet.manifest.expiresAt)
      if (action.type === 'decline' || Date.now() >= until) {
        a.finishedAt = new Date().toISOString()
        transition(task, 'FAILED', '执行许可失效或节点拒绝接单', 'runner')
        return { type: 'stop' }
      }
      if (action.type === 'accept') {
        if (task.status !== 'DISPATCHED') return { type: 'stop' }
        if (!a.acceptedAt) {
          a.acceptedAt = new Date().toISOString()
          note(task, '执行节点已核对授权签名并接单', 'runner')
        }
        return { type: 'start', until: Math.min(until, Date.now() + 30_000) }
      }
      if (!a.acceptedAt) throw new Error('节点尚未接单')
      if (action.type === 'started') ackStart(task, a.id)
      else if (action.type === 'progress') {
        if (!Number.isSafeInteger(action.seq) || !Object.hasOwn(progressLabels, action.step))
          throw new Error('未知进度')
        progress(task, a.id, action.seq, action.step)
      } else if (action.type === 'result') {
        const result = resultSchema.parse(action.result)
        if (
          result.ok &&
          result.diagnosis &&
          (result.diagnosis.commit !== null) !== (a.packet.manifest.git.historyMode === 'full')
        )
          throw new Error('历史依据不匹配')
        report(task, a.id, result)
      } else throw new Error('不支持的节点消息')
      return { type: 'ok' }
    })
  }
  return { next, handle }
}
