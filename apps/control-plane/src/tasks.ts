import { randomUUID, type KeyObject } from 'node:crypto'
import { makeDispatch, filesFor, supports } from '../../../packages/shared/src/dispatch.ts'
import {
  progressLabels,
  terminal,
  type Role,
  type Project,
  type Task,
  type TaskEvent,
  type TaskStatus,
  type CreateRequest,
  type Step,
  type Attempt,
  type RunResult,
} from '../../../packages/shared/src/model.ts'
import { writable } from '../../../packages/shared/src/scope.ts'
import { assertMember, scopeFor, policyVersion } from './roles.ts'

const paths: Partial<Record<TaskStatus, TaskStatus[]>> = {
  CREATED: ['REVIEWING'],
  REVIEWING: ['QUEUED'],
  QUEUED: ['DISPATCHED'],
  DISPATCHED: ['RUNNING'],
  RUNNING: ['CHECKING'],
  CHECKING: ['READY', 'PAUSED'],
  READY: ['DELIVERING'],
  DELIVERING: ['COMPLETED'],
}
const now = () => new Date().toISOString()
export const current = (task: Task) => task.revisions.at(-1)!
export const latest = (task: Task) => task.attempts.findLast((a) => a.revisionId === current(task).id)
export function note(task: Task, message: string, source: TaskEvent['source'] = 'control') {
  task.events.push({
    seq: task.events.length + 1,
    source,
    message,
    at: now(),
    status: task.status,
    revisionId: current(task).id,
    attemptId: latest(task)?.id ?? null,
  })
}
export function transition(
  task: Task,
  to: TaskStatus,
  message: string,
  source: TaskEvent['source'] = 'control',
) {
  if (
    terminal(task.status) ||
    (!paths[task.status]?.includes(to) && !['CANCELLED', 'FAILED', 'BLOCKED'].includes(to))
  )
    throw new Error('不允许的任务状态变更')
  task.status = to
  note(task, message, source)
}

export function createTask(project: Project, role: Role, request: CreateRequest): Task {
  assertMember(project, role, role.actorId)
  if (!role.canCreate || !supports(request, scopeFor(role, request))) throw new Error('无权执行所选任务')
  const createdAt = now()
  const task: Task = {
    id: randomUUID(),
    actorId: role.actorId,
    projectId: project.id,
    status: 'CREATED',
    createdAt,
    revisions: [
      {
        id: randomUUID(),
        request,
        createdAt,
        baseCommitSha: project.baseCommitSha,
        policyVersion: policyVersion(project, role),
      },
    ],
    attempts: [],
    events: [],
  }
  note(task, '已提交任务', 'human')
  transition(task, 'REVIEWING', '正在核对项目权限与可读范围')
  transition(task, 'QUEUED', '范围核对完成，等待执行节点')
  return task
}

export function requireCurrent(task: Task, project: Project, role: Role) {
  assertMember(project, role, task.actorId)
  const rev = current(task)
  if (
    project.id !== task.projectId ||
    !role.canCreate ||
    rev.policyVersion !== policyVersion(project, role) ||
    rev.baseCommitSha !== project.baseCommitSha
  )
    throw new Error('主体、权限或基线已变化')
}
export function dispatch(task: Task, project: Project, role: Role, key: KeyObject): Attempt {
  requireCurrent(task, project, role)
  if (task.status !== 'QUEUED' || latest(task)) throw new Error('无法再次派单')
  const rev = current(task)
  const id = randomUUID()
  const packet = makeDispatch(
    {
      taskId: task.id,
      revisionId: rev.id,
      attemptId: id,
      actorId: role.actorId,
      projectId: project.id,
      runnerId: 'local',
      baseCommitSha: rev.baseCommitSha,
      policyVersion: rev.policyVersion,
    },
    { kind: rev.request.kind },
    scopeFor(role, rev.request),
    Date.now(),
    key,
  )
  const attempt: Attempt = {
    id,
    revisionId: rev.id,
    packet,
    acceptedAt: null,
    startedAt: null,
    finishedAt: null,
    localSeq: 0,
    result: null,
  }
  task.attempts.push(attempt)
  transition(task, 'DISPATCHED', '已签发本次尝试的授权清单')
  return attempt
}

export function attemptFor(task: Task, id: string) {
  const last = latest(task)
  if (!last || last.id !== id) throw new Error('执行尝试不匹配')
  return last
}
export function ackStart(task: Task, id: string) {
  const attempt = attemptFor(task, id)
  if (task.status === 'RUNNING' && attempt.startedAt) return
  if (task.status !== 'DISPATCHED') throw new Error('当前任务不可启动')
  attempt.startedAt = now()
  transition(task, 'RUNNING', '执行节点已启动本次任务', 'runner')
}

export function progress(task: Task, id: string, seq: number, step: Step) {
  const attempt = attemptFor(task, id)
  if (task.status !== 'RUNNING' || !Object.hasOwn(progressLabels, step)) throw new Error('不接受该进度')
  if (seq <= attempt.localSeq) return
  if (seq !== attempt.localSeq + 1) throw new Error('进度序号不连续')
  attempt.localSeq = seq
  note(task, progressLabels[step], ['diagnosing', 'editing'].includes(step) ? 'agent' : 'runner')
}

export function report(
  task: Task,
  id: string,
  result: RunResult,
  shouldPause: () => boolean = () => false,
) {
  const attempt = attemptFor(task, id)
  if (attempt.finishedAt) return
  if (task.status !== 'RUNNING') throw new Error('当前任务不接受产物')
  attempt.finishedAt = now()
  attempt.result = result
  if (!result.ok && result.reason === 'scope') {
    transition(task, 'BLOCKED', '实际改动超出授权范围，原补丁已隔离', 'runner')
    return
  }
  if (!result.ok) {
    transition(
      task,
      'FAILED',
      result.cleaned ? '执行异常，未交付结果' : '清理未确认，节点已停止接单',
      'runner',
    )
    return
  }
  const { kind } = attempt.packet.work
  if (kind !== 'diagnose') {
    const patch = result.patch
    const changes = patch?.changes
    if (
      !changes?.length ||
      changes.some(
        (c) => !writable(attempt.packet.manifest.git, c.path) || !filesFor(kind).includes(c.path),
      )
    ) {
      attempt.result = { ok: false, reason: 'scope', elapsedMs: result.elapsedMs, cleaned: true }
      transition(task, 'BLOCKED', '实际改动超出授权范围，原补丁已隔离', 'runner')
      return
    }
    transition(task, 'CHECKING', '已核对真实文件与允许修改的范围', 'runner')
    if (patch?.exitCode !== 0) {
      transition(task, 'FAILED', '隔离检查未通过，不交付改动', 'runner')
      return
    }
    if (shouldPause()) {
      transition(task, 'PAUSED', '交付已暂停，等待技术复核', 'review')
      return
    }
    transition(task, 'READY', '隔离检查通过')
    transition(task, 'DELIVERING', '正在整理授权内差异')
    transition(task, 'COMPLETED', '修改已完成，可查看差异，未推送分支')
    return
  }
  if (!result.diagnosis) throw new Error('缺少排障依据')
  transition(task, 'CHECKING', '宿主已核对排障依据并回收工作区', 'runner')
  transition(task, 'READY', '排障报告已就绪')
  transition(task, 'DELIVERING', '正在整理获准展示的结论')
  transition(task, 'COMPLETED', '排障完成，项目文件未修改')
}
