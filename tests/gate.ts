import { fact, freezeContext, sampleProfile } from '../apps/control-plane/src/context.ts'
import { reviewStep } from '../apps/control-plane/src/workflow.ts'
import type { Task, Role } from '../packages/shared/src/model.ts'
export function sampleReview(task: Task, role: Role) {
  return reviewStep(task, role, async (reviewId, required) => {
    const projectId = task.projectId
    const now = Date.now()
    return freezeContext({
      projectId,
      reviewId,
      profile: sampleProfile,
      metrics: required.map((k) => fact(projectId, 'MANUAL', 'test', k, sampleProfile.values[k], now)),
      now,
      version: 1,
      required,
    })
  })
}
