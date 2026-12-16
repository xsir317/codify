import { terminal, type Task, type Attempt } from '../../../packages/shared/src/model.ts'
import { latest, note, transition } from './tasks.ts'

export function requestStop(task: Task, reason: 'cancelled' | 'revoked', now = Date.now()) {
  if (terminal(task.status)) return
  const delivery = task.workflow.delivery
  if (task.status === 'DELIVERING' && delivery) {
    if (delivery.command) {
      delivery.cancelRequested = true
      delivery.phase = 'ISSUED'
      note(task, '已停止后续交付，等待核对已签发步骤的实际结果', 'human')
      return
    }
    delivery.phase = 'STOPPED'
  }
  const attempt = latest(task)
  if (task.status === 'RUNNING' && attempt) {
    if (attempt.stop) return
    attempt.stop = { reason, askedAt: now, latencyMs: null }
    note(task, reason === 'cancelled' ? '已申请取消，等待节点停止确认' : '授权已变化，等待节点停止确认')
    return
  }
  if (attempt && !attempt.finishedAt) attempt.finishedAt = new Date(now).toISOString()
  transition(
    task,
    reason === 'cancelled' ? 'CANCELLED' : 'BLOCKED',
    reason === 'cancelled' ? '发起人已取消任务' : '授权已变化，已停止任务',
  )
}

export function ackStop(task: Task, attempt: Attempt, cleaned: boolean, now = Date.now()) {
  if (!attempt.stop || attempt.finishedAt) return
  const { reason, askedAt } = attempt.stop
  const latency = Math.max(now - askedAt, 0)
  attempt.stop.latencyMs = latency
  attempt.finishedAt = new Date(now).toISOString()
  attempt.result = {
    ok: false,
    reason: 'cancelled',
    cleaned,
    elapsedMs: Math.max(0, now - Date.parse(attempt.startedAt!)),
  }
  transition(
    task,
    reason === 'cancelled' ? 'CANCELLED' : 'BLOCKED',
    (reason === 'cancelled' ? '任务已取消' : '授权变化，任务已停止') +
      '，等待确认 ' +
      latency +
      ' ms。' +
      (cleaned ? '工作区已回收。' : '清理异常，节点已停用。'),
    'runner',
  )
}
