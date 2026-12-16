import type { Role, Task } from '../../../packages/shared/src/model.ts'
import type { Review } from '../../../packages/shared/src/review.ts'

export type Origin = 'person' | 'agent' | 'delegate' | 'runner'
export function canDecide(
  role: Role | undefined,
  source: Origin,
  projectId: string,
  service: string,
  owner: string,
): boolean {
  return !!(
    role?.active &&
    source === 'person' &&
    role.projectId === projectId &&
    role.decide?.includes(service) &&
    (role.actorId !== owner || role.decideOwn?.includes(service))
  )
}
export function holdFor(task: Task, review: Review) {
  return task.workflow.holds?.find(
    (h) => h.action === review.target.action && h.service === review.target.service,
  )
}
export function allowedByReview(task: Task, review: Review, now = Date.now()) {
  if (
    !review.result ||
    review.result.decision === 'VERIFY' ||
    review.target.taskId !== task.id ||
    review.target.revisionId !== task.revisions.at(-1)?.id ||
    review.target.projectId !== task.projectId ||
    (review.validUntil && Date.parse(review.validUntil) <= now)
  )
    return false
  const hold = holdFor(task, review)
  if (!hold) return review.result.decision === 'PROCEED'
  const version = hold.versions.at(-1)
  const d = version?.decision
  return !!(
    version?.reviewId === review.id &&
    d?.choice === 'APPROVE' &&
    d.binding === review.binding &&
    Date.parse(d.expiresAt) > now
  )
}
