import { allowedByReview, holdFor, canDecide } from './authority.ts'
import { randomUUID } from 'node:crypto'
import { digest } from '../../../packages/shared/src/sign.ts'
import { workFamily, type Work } from '../../../packages/shared/src/dispatch.ts'
import type { Review, Impact, ReviewTarget } from '../../../packages/shared/src/review.ts'
import type { Slot, ContextSnapshot } from '../../../packages/shared/src/context.ts'
import type { Task, Role, CreateRequest, Project } from '../../../packages/shared/src/model.ts'
import { scopeFor } from './roles.ts'
import { judge, needed, type Reviewer } from './review.ts'
import { createTask, current, latest, note, requireCurrent, requireWork, transition } from './tasks.ts'
import { capture, profileVersion } from './profile.ts'
import type { Store, Transaction } from './store.ts'

function planImpact({ kind }: Work): Impact {
  if (kind === 'poll') return { type: 'READ', audience: 'global', seconds: 1 }
  if (kind === 'local') return { type: 'LOCAL' }
  if (kind === 'price' || workFamily(kind) === 'page') return { type: 'NONE' }
  return { type: 'EXPLORE' }
}
export function reviewSubject(task: Task, actor: Role, stage: ReviewTarget['stage']) {
  const rev = current(task)
  const work = requireWork(task, actor)
  const attempt = latest(task)
  const patch = attempt?.result?.ok ? attempt.result.patch : undefined
  if (stage === 'CHANGE' && (!patch?.impact || patch.exitCode !== 0)) throw new Error('缺少宿主变更证据')
  const impact = stage === 'PLAN' ? planImpact(work) : patch!.impact!
  const service =
    work.kind === 'price' ? 'pricing' : workFamily(work.kind) === 'page' ? 'page' : 'inventory'
  const subject = stage === 'PLAN' ? { rev, work } : { rev, patch, attemptId: attempt!.id }
  const chat = task.workflow.chat
  const bound = chat
    ? {
        ...subject,
        threadId: chat.threadId,
        project: chat.project,
        parent: chat.parent ? { id: chat.parent.id, digest: chat.parent.digest } : null,
      }
    : subject
  const target: ReviewTarget = {
    projectId: task.projectId,
    taskId: task.id,
    revisionId: rev.id,
    stage,
    action: stage === 'PLAN' ? 'EXECUTE' : 'DELIVER',
    subjectDigest: digest(bound),
    scopeHash: digest({
      actorId: actor.actorId,
      scope: scopeFor(actor, work),
      policy: rev.policyVersion,
      work,
    }),
    service,
    environment: 'production',
    impact,
  }
  const test = task.workflow.evidence?.findLast(
    (e) => e.revisionId === rev.id && e.subjectDigest === target.subjectDigest,
  )
  if (test && impact.type === 'CONTRACT') target.impact = { ...impact, evidence: test.outcome }
  const coverage = stage === 'PLAN' ? [target.subjectDigest] : patch!.changes.map((c) => digest(c))
  return { target, coverage }
}
type SnapshotProvider = (reviewId: string, slots: Slot[]) => Promise<ContextSnapshot>
export function release(task: Task, stage: ReviewTarget['stage']) {
  if (stage === 'PLAN') transition(task, 'QUEUED', '方案核验完成，等待执行节点')
  else transition(task, 'READY', '检查和评审已完成，等待发起人确认交付')
}
function applyReview(task: Task, review: Review) {
  const reviews = (task.workflow.reviews ??= [])
  const { target, result } = review
  const previous = reviews.findLast((r) => r.target.stage === target.stage)
  if (previous) review.previous = previous.id
  reviews.push(review)
  if (!result) {
    transition(task, 'FAILED', '评审服务未返回有效结果，已停止推进', 'review')
    return
  }
  note(task, (target.stage === 'PLAN' ? '方案评审 · ' : '变更评审 · ') + result.summary, 'review')
  const holds = (task.workflow.holds ??= [])
  let hold = holds.find((h) => h.action === target.action && h.service === target.service)
  if (result.decision === 'PAUSE' || hold) {
    if (!hold) {
      hold = { id: randomUUID(), action: target.action, service: target.service, versions: [] }
      holds.push(hold)
    }
    hold.versions.push({
      version: hold.versions.length + 1,
      reviewId: review.id,
      revisionId: target.revisionId,
      openedAt: new Date().toISOString(),
    })
    transition(
      task,
      'PAUSED',
      target.action === 'EXECUTE'
        ? '方案已暂停，未派单。等待技术负责人裁决。'
        : '交付已暂停，未推送。等待技术负责人裁决。',
      'review',
    )
  } else if (result.decision === 'VERIFY')
    transition(task, 'WAITING_EVIDENCE', '请补齐本次评审所需依据，再申请复核。', 'review')
  else release(task, target.stage)
}
export async function reviewStep(
  task: Task,
  actor: Role,
  provide: SnapshotProvider,
  reviewer?: Reviewer,
) {
  let stage: ReviewTarget['stage']
  if (task.status === 'REVIEWING') stage = 'PLAN'
  else if (task.status === 'CHECKING') stage = 'CHANGE'
  else if (task.status === 'AWAITING_REVISION') {
    const last = task.workflow.reviews?.at(-1)
    if (!last || holdFor(task, last)?.versions.at(-1)?.decision?.choice !== 'REVISE')
      throw new Error('原预警不符')
    stage = last.target.stage
  } else throw new Error('当前任务不在评审阶段')
  const { target, coverage } = reviewSubject(task, actor, stage)
  const id = randomUUID()
  const snapshot = await provide(id, needed(target.impact))
  if (snapshot.reviewId !== id) throw new Error('快照不属于本次评审')
  const review = await judge({ target, snapshot, coverage }, reviewer)
  applyReview(task, review)
}
export async function evaluateStep(tx: Transaction, task: Task, owner: Role, reviewer?: Reviewer) {
  return reviewStep(task, owner, (id, required) => capture(tx, task.projectId, id, required), reviewer)
}
export async function submitIn(
  tx: Transaction,
  store: Store,
  projectId: string,
  actorId: string,
  request: CreateRequest,
  reviewer?: Reviewer,
  origin?: Task['workflow']['origin'],
) {
  const project = await store.getProject(projectId, tx)
  const owner = await store.getRole(projectId, actorId, tx)
  if (!project || !owner?.active || !owner.canCreate) throw new Error('无权创建任务')
  const task = createTask(project, owner, request)
  if (origin) {
    task.workflow.origin = origin
    note(task, '已按接手人的身份和目标新建关联任务', 'human')
  }
  if (task.status === 'REVIEWING') await evaluateStep(tx, task, owner, reviewer)
  await store.insert(tx, task)
  return task
}
export async function submitTask(
  store: Store,
  projectId: string,
  actorId: string,
  request: CreateRequest,
  reviewer?: Reviewer,
) {
  return store.db.transaction((tx) => submitIn(tx, store, projectId, actorId, request, reviewer))
}
export async function stale(tx: Transaction, review: Review) {
  return (
    (review.validUntil !== null && Date.parse(review.validUntil) <= Date.now()) ||
    review.profileVersion !== (await profileVersion(tx, review.target.projectId))
  )
}
export async function validGate(
  store: Store,
  tx: Transaction,
  task: Task,
  owner: Role,
  stage: ReviewTarget['stage'],
) {
  const review = task.workflow.reviews?.at(-1)
  if (
    !review ||
    review.target.stage !== stage ||
    !allowedByReview(task, review) ||
    (await stale(tx, review))
  )
    return false
  if (digest(reviewSubject(task, owner, stage).target) !== digest(review.target)) return false
  const decision = holdFor(task, review)?.versions.at(-1)?.decision
  if (!decision) return true
  const actor = await store.getRole(task.projectId, decision.actorId, tx)
  return (
    actor?.version === decision.roleVersion &&
    canDecide(actor, 'person', task.projectId, review.target.service, task.actorId)
  )
}
export async function refreshPlan(store: Store, tx: Transaction, task: Task, owner: Role) {
  if (requireWork(task, owner).kind === 'diagnose' || (await validGate(store, tx, task, owner, 'PLAN')))
    return
  if (task.status === 'DISPATCHED') {
    const attempt = latest(task)
    if (!attempt || attempt.startedAt) throw new Error('已有运行中的任务')
    attempt.finishedAt = new Date().toISOString()
    transition(task, 'QUEUED', '授权或依据变化，撤销尚未启动的派单')
  }
  transition(task, 'REVIEWING', '派单前重新核对项目依据和裁决权')
  await evaluateStep(tx, task, owner)
}
export async function recheck(
  tx: Transaction,
  task: Task,
  project: Project,
  owner: Role,
  body: { reviewId: string; version: number },
) {
  requireCurrent(task, project, owner)
  const review = task.workflow.reviews?.at(-1)
  if (
    task.status !== 'WAITING_EVIDENCE' ||
    review?.id !== body.reviewId ||
    task.events.length !== body.version
  )
    throw new Error('没有可复核的待补证事项')
  if (!(await stale(tx, review))) throw new Error('请先补充项目资料')
  transition(
    task,
    review.target.stage === 'PLAN' ? 'REVIEWING' : 'CHECKING',
    '发起人申请用最新资料复核',
    'human',
  )
  await evaluateStep(tx, task, owner)
}
