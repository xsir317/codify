import type { Role } from '../../../packages/shared/src/model.ts'
import type { EvidenceRequest } from '../../../packages/shared/src/views.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { diagnosisScope } from './roles.ts'
import { current, transition, requireCurrent } from './tasks.ts'
import { evaluateStep, reviewSubject } from './workflow.ts'
import type { Store } from './store.ts'
function authorized(role?: Role) {
  return role?.active && role.testEvidence && readable(diagnosisScope(role), 'activity/stock-label.mjs')
}
export async function pendingTests(store: Store, role: Role): Promise<EvidenceRequest[]> {
  if (!authorized(role)) throw new Error('没有补证权限')
  const pending = await store.list(role.projectId, ['WAITING_EVIDENCE'])
  return pending.flatMap(({ workflow, id, version }) => {
    const review = workflow.reviews?.at(-1)
    if (review?.target.impact.type !== 'CONTRACT' || review.result?.decision !== 'VERIFY') return []
    return [
      {
        taskId: id,
        reviewId: review.id,
        version,
        title: '库存展示兼容性',
        subject: review.target.subjectDigest.slice(0, 12),
        required: review.result.required,
      },
    ]
  })
}
export async function checkContract(
  store: Store,
  role: Role,
  id: string,
  body: { version: number; reviewId: string; outcome: 'PASS' | 'FAIL'; detail: string },
) {
  return store.change(id, async (task, p, r, tx) => {
    const actor = await store.getRole(role.projectId, role.actorId, tx)
    const review = task.workflow.reviews?.at(-1)
    if (
      !actor ||
      !authorized(actor) ||
      p.id !== actor.projectId ||
      task.status !== 'WAITING_EVIDENCE' ||
      task.events.length !== body.version ||
      review?.id !== body.reviewId ||
      review.target.impact.type !== 'CONTRACT' ||
      review.target.revisionId !== current(task).id ||
      review.target.subjectDigest !== reviewSubject(task, r, 'CHANGE').target.subjectDigest
    )
      throw new Error('验证对象或权限已变化')
    requireCurrent(task, p, r)
    const evidence = (task.workflow.evidence ??= [])
    evidence.push({
      actorId: actor.actorId,
      roleVersion: actor.version,
      reviewId: review.id,
      revisionId: current(task).id,
      subjectDigest: review.target.subjectDigest,
      createdAt: new Date().toISOString(),
      outcome: body.outcome,
      detail: body.detail,
    })
    transition(task, 'CHECKING', '测试人员已登记 v1 兼容性结果，重新评审本次改动', 'human')
    await evaluateStep(tx, task, r)
    return { recorded: true }
  })
}
