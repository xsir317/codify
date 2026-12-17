import { createDraft } from './handoff-state.ts'
import { allowedByReview } from './authority.ts'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID, type KeyObject } from 'node:crypto'
import {
  makeDispatch,
  checkedDelta,
  validateParent,
  workFamily,
  supports,
  type Target,
} from '../../../packages/shared/src/dispatch.ts'
import {
  progressLabels,
  terminal,
  type Role,
  type Access,
  type ScopeChoice,
  type Project,
  type Task,
  type TaskEvent,
  type TaskStatus,
  type CreateRequest,
  type Step,
  type Attempt,
  type RunResult,
} from '../../../packages/shared/src/model.ts'
import type { Patch } from '../../../packages/shared/src/artifacts.ts'
import { assertMember, scopeFor, policyVersion } from './roles.ts'

const paths: Partial<Record<TaskStatus, TaskStatus[]>> = {
  CREATED: ['REVIEWING'],
  REVIEWING: ['QUEUED', 'AWAITING_SCOPE', 'ESCALATED', 'PAUSED', 'WAITING_EVIDENCE'],
  WAITING_EVIDENCE: ['REVIEWING', 'CHECKING'],
  PAUSED: ['REVIEWING', 'CHECKING', 'AWAITING_REVISION'],
  AWAITING_SCOPE: ['REVIEWING'],
  AWAITING_REVISION: ['REVIEWING', 'PAUSED'],
  QUEUED: ['DISPATCHED', 'REVIEWING'],
  DISPATCHED: ['RUNNING', 'QUEUED'],
  RUNNING: ['CHECKING'],
  CHECKING: ['READY', 'PAUSED', 'WAITING_EVIDENCE', 'COMPLETED'],
  READY: ['DELIVERING', 'CHECKING'],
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

export function authorize(role: Role, request: CreateRequest): Access {
  const { kind } = request
  const denied: Access = { decision: 'DENY', work: null, reason: '当前授权不允许修改目标目录' }
  if (kind === 'production') return { ...denied, reason: '项目禁止工作 Agent 直接写入生产服务' }
  if (!role.canCreate) return denied
  if (kind === 'dependency')
    return {
      decision: 'ESCALATE_COLLAB',
      work: null,
      reason:
        '当前样本仅支持 CSV。导出多工作表 Excel 需要项目技术负责人确认依赖方案，交接草稿尚未发送。',
    }
  const work = { kind: kind === 'mixed' ? ('style' as const) : kind }
  if (!supports(work, scopeFor(role, work))) {
    if (kind === 'price')
      return {
        decision: 'ESCALATE_COLLAB',
        work: null,
        reason: '计价规则需要由有权人员接手，交接草稿尚未发送',
      }
    return denied
  }
  if (kind === 'mixed')
    return {
      decision: 'PARTIAL_ALLOW',
      work,
      reason: '可改按钮样式。计价变更需要另行处理，建议先等规则落实。',
    }
  return { decision: 'ALLOW', work, reason: '范围核对完成，等待执行节点' }
}
export function requireWork(task: Task, role: Role) {
  const rev = current(task)
  const access = authorize(role, rev.request)
  if (
    !access.work ||
    rev.access?.decision !== access.decision ||
    rev.access.work?.kind !== access.work.kind
  )
    throw new Error('任务未获授权')
  if (access.decision === 'PARTIAL_ALLOW' && task.workflow.scope?.revisionId !== rev.id)
    throw new Error('范围尚未确认')
  return access.work
}
export function confirmScope(
  task: Task,
  project: Project,
  role: Role,
  version: number,
  choice: ScopeChoice,
) {
  requireCurrent(task, project, role)
  if (
    task.status !== 'AWAITING_SCOPE' ||
    task.events.length !== version ||
    authorize(role, current(task).request).decision !== 'PARTIAL_ALLOW'
  )
    throw new Error('范围或授权已变化')
  task.workflow.scope = { choice, revisionId: current(task).id, at: now(), actorId: role.actorId }
  transition(
    task,
    'REVIEWING',
    choice === 'INDEPENDENT' ? '发起人确认样式与计价独立' : '发起人已确认计价依赖落实',
    'human',
  )
  requireWork(task, role)
  note(task, '仅评审已确认的页面样式调整，计价工作单独跟踪')
}
export function createTask(project: Project, role: Role, request: CreateRequest): Task {
  assertMember(project, role, role.actorId)
  const access = authorize(role, request)
  const createdAt = now()
  const task: Task = {
    id: randomUUID(),
    actorId: role.actorId,
    projectId: project.id,
    status: 'CREATED',
    createdAt,
    workflow: {},
    revisions: [
      {
        id: randomUUID(),
        request,
        access,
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
  if (access.decision === 'PARTIAL_ALLOW' || access.decision === 'ESCALATE_COLLAB') {
    task.workflow.handoff = createDraft(
      undefined,
      request.kind === 'dependency' ? 'dependency' : undefined,
    )
  }
  if (access.decision === 'ALLOW') {
    if (access.work?.kind === 'diagnose') transition(task, 'QUEUED', '已核对只读排障范围')
    return task
  }
  const next = {
    PARTIAL_ALLOW: 'AWAITING_SCOPE',
    ESCALATE_COLLAB: 'ESCALATED',
    DENY: 'BLOCKED',
  } as const
  transition(task, next[access.decision], access.reason)
  return task
}

function chatBinding(task: Task) {
  const chat = task.workflow.chat
  if (!chat) return {}
  const { threadId, parent } = chat
  return {
    threadId,
    chatProject: chat.project,
    ...(chat.agentSessionRef && { agentSessionRef: chat.agentSessionRef }),
    ...(chat.agentRequest && { agentRequest: chat.agentRequest }),
    ...(chat.openCodePage && { openCodePage: chat.openCodePage }),
    ...(chat.registeredBase && { registeredBase: chat.registeredBase }),
    ...(chat.syncFrom && { syncFrom: chat.syncFrom }),
    ...(parent ? { parentCandidate: { id: parent.id, digest: parent.digest } } : {}),
  }
}
export function requireCurrent(task: Task, project: Project, role: Role) {
  assertMember(project, role, task.actorId)
  const rev = current(task)
  if (
    project.id !== task.projectId ||
    !role.canCreate ||
    rev.policyVersion !== policyVersion(project, role) ||
    (task.workflow.chat?.registeredBase ?? rev.baseCommitSha) !== project.baseCommitSha
  )
    throw new Error('主体、权限或基线已变化')
  const parent = task.workflow.chat?.parent
  const work = rev.access?.work
  if (parent && work) validateParent(chatBinding(task), work, scopeFor(role, work), parent.changes)
}
export function dispatch(task: Task, project: Project, role: Role, key: KeyObject): Attempt {
  requireCurrent(task, project, role)
  const previous = latest(task)
  if (task.status !== 'QUEUED' || (previous && (previous.startedAt || !previous.finishedAt)))
    throw new Error('无法再次派单')
  const rev = current(task)
  const id = randomUUID()
  const work = requireWork(task, role)
  if (work.kind !== 'diagnose') {
    const plan = task.workflow.reviews?.at(-1)
    if (
      plan?.target.revisionId !== rev.id ||
      plan.target.stage !== 'PLAN' ||
      !allowedByReview(task, plan)
    )
      throw new Error('缺少有效方案评审')
  }
  const packet = makeDispatch(
    targetFor(task, id),
    work,
    scopeFor(role, work),
    Date.now(),
    key,
    role.createPr === true,
    task.workflow.chat?.parent?.changes,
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

function checkedEvidence(patch: Patch, requiresReproduction: boolean) {
  const checks = patch.verification
  const regression = checks?.at(-1)
  if (!checks || regression?.phase !== 'regression' || regression.exitCode !== 0) return false
  if (!requiresReproduction) return checks.length === 1
  const [red, green] = checks
  return (
    checks.length === 3 &&
    red?.phase === 'red' &&
    red.exitCode === 1 &&
    red.requests === 2 &&
    green?.phase === 'green' &&
    green.exitCode === 0 &&
    green.requests === 1
  )
}
export function report(task: Task, id: string, result: RunResult) {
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
    const { manifest, work, parentChanges } = attempt.packet
    try {
      if (!patch || (!patch.changes.length && patch.exitCode === 0)) throw new Error('缺少候选变更')
      const delta = checkedDelta(manifest, work, manifest.git, patch.changes, parentChanges)
      if ((manifest.threadId || patch.incremental) && !isDeepStrictEqual(delta, patch.incremental))
        throw new Error('增量与累计补丁不符')
    } catch {
      attempt.result = { ok: false, reason: 'scope', elapsedMs: result.elapsedMs, cleaned: true }
      transition(task, 'BLOCKED', '实际改动超出授权范围，原补丁已隔离', 'runner')
      return
    }
    transition(task, 'CHECKING', '已核对真实文件与允许修改的范围', 'runner')
    if (
      patch.exitCode === 0 &&
      (manifest.threadId || kind === 'dedupe' || patch.verification) &&
      !checkedEvidence(patch, kind === 'dedupe' && patch.incremental?.length !== 0)
    ) {
      attempt.result = { ...result, diagnosis: null, patch: { ...patch, exitCode: null } }
      transition(task, 'FAILED', '必要检查缺少有效的运行证据，不能交付', 'runner')
      return
    }
    if (patch.exitCode !== 0) {
      transition(task, 'FAILED', '隔离检查未通过，不交付改动', 'runner')
      return
    }
    if (patch.incremental?.length === 0 && !manifest.syncFrom) {
      transition(task, 'COMPLETED', '与父候选相比无实际变化，保留原版本', 'runner')
      return
    }
    const impact = patch.impact
    const expected =
      kind === 'compat'
        ? ['CONTRACT']
        : kind === 'price' || workFamily(kind) === 'page'
          ? ['NONE']
          : ['LOCAL', 'READ']
    if (
      !impact ||
      !expected.includes(impact.type) ||
      (impact.type === 'CONTRACT' && impact.evidence !== null)
    ) {
      transition(task, 'FAILED', '缺少与本次改动匹配的宿主证据', 'runner')
      return
    }
    note(task, '隔离检查通过，开始独立变更评审', 'runner')
    return
  }
  if (!result.diagnosis) throw new Error('缺少排障依据')
  transition(task, 'CHECKING', '宿主已核对排障依据并回收工作区', 'runner')
  transition(task, 'READY', '排障报告已就绪')
  transition(task, 'DELIVERING', '正在整理获准展示的结论')
  transition(task, 'COMPLETED', '排障完成，项目文件未修改')
}
export function targetFor(task: Task, attemptId = latest(task)!.id): Target {
  const rev = current(task)
  return {
    taskId: task.id,
    revisionId: rev.id,
    attemptId,
    ...chatBinding(task),
    actorId: task.actorId,
    projectId: task.projectId,
    runnerId: 'local',
    baseCommitSha: rev.baseCommitSha,
    policyVersion: rev.policyVersion,
  }
}
