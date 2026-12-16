import type { Task, Role } from '../../../packages/shared/src/model.ts'
import type { PastDecision } from '../../../packages/shared/src/review.ts'
import { titles } from '../../../packages/shared/src/views.ts'
import { canDecide, type Origin } from './authority.ts'

// This projection deliberately excludes tokens, private work, PR credentials
// and any controls for resubmitting a decision.
export function decisionHistory(
  task: Task,
  actor: Role,
  source: Origin,
  requester: string,
): PastDecision[] {
  const records: PastDecision[] = []
  for (const hold of task.workflow.holds ?? []) {
    if (!canDecide(actor, source, task.projectId, hold.service, task.actorId)) continue
    for (const version of hold.versions) {
      const decision = version.decision
      if (!decision || decision.actorId !== actor.actorId) continue
      const review = task.workflow.reviews?.find((r) => r.id === version.reviewId)
      const index = task.revisions.findIndex((r) => r.id === version.revisionId)
      const revision = task.revisions[index]
      if (
        !revision ||
        !review?.result ||
        decision.binding !== review.binding ||
        review.target.revisionId !== revision.id ||
        review.target.taskId !== task.id ||
        review.target.projectId !== task.projectId ||
        review.target.service !== hold.service ||
        review.target.action !== hold.action
      )
        continue
      const seen = version.views?.findLast(
        (v) =>
          v.actorId === actor.actorId && v.roleVersion === decision.roleVersion && v.at <= decision.at,
      )
      records.push({
        id: hold.id,
        taskId: task.id,
        revision: index + 1,
        title: titles[revision.request.kind],
        version: version.version,
        reviewId: version.reviewId,
        action: hold.action,
        service: hold.service,
        actor: actor.name,
        requester,
        own: decision.own,
        openedAt: version.openedAt,
        noticedAt: version.notices?.find((n) => n.actorId === actor.actorId)?.at ?? null,
        viewedAt: seen?.at ?? null,
        decidedAt: decision.at,
        choice: decision.choice,
        reason: decision.reason,
        result: decision.status,
        summary: review.result.summary,
        inference: actor.contextRead?.includes(hold.service) ? review.result.inference : null,
      })
    }
  }
  return records
}
