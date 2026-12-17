import { digest } from '../../../packages/shared/src/sign.ts'
import { workFamily } from '../../../packages/shared/src/dispatch.ts'
import { draft } from './artifacts.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Role, Task, Project } from '../../../packages/shared/src/model.ts'
import { inventoryKinds } from '../../../packages/shared/src/dispatch.ts'
import { holdFor } from './authority.ts'
import { authorize, current, latest, note, transition, requireCurrent } from './tasks.ts'
import { evaluateStep } from './workflow.ts'
import type { Transaction } from './store.ts'
const parent = z.strictObject({ version: z.number().int(), parentRevisionId: z.uuid() })
export const reviseInput = parent.extend({
  kind: z.enum(inventoryKinds),
  instruction: z.string().trim().min(1).max(1000),
})
export const reconsiderInput = parent.extend({ evidence: z.string().trim().min(1).max(1000) })
type Response = z.infer<typeof reviseInput> | z.infer<typeof reconsiderInput>
export async function respond(tx: Transaction, task: Task, p: Project, owner: Role, body: Response) {
  const rev = current(task)
  const last = task.workflow.reviews?.at(-1)
  const hold = last && holdFor(task, last)
  const version = hold?.versions.at(-1)
  if (
    task.status !== 'AWAITING_REVISION' ||
    body.version !== task.events.length ||
    rev.id !== body.parentRevisionId ||
    !hold ||
    !last ||
    version?.reviewId !== last.id ||
    version.revisionId !== rev.id ||
    version.decision?.choice !== 'REVISE'
  )
    throw new Error('请核对原版和预警')
  requireCurrent(task, p, owner)
  const at = new Date().toISOString()
  if ('evidence' in body) {
    const appeals = (task.workflow.appeals ??= [])
    appeals.push({
      holdId: hold.id,
      revisionId: rev.id,
      actorId: owner.actorId,
      evidence: body.evidence,
      at,
    })
    note(task, '发起人申请保留原方案，提交补充说明供技术复核', 'human')
  } else {
    const request = { kind: body.kind, instruction: body.instruction }
    const access = authorize(owner, request)
    if (access.decision !== 'ALLOW' || hold.service !== 'inventory') throw new Error('修订超出授权范围')
    if (task.workflow.chat && last.target.stage === 'CHANGE') {
      const patch = draft(task, owner)
      const prior = latest(task)
      if (!patch || !prior || workFamily(prior.packet.work.kind) !== workFamily(body.kind))
        throw new Error('请核对修订范围和父候选')
      task.workflow.chat.parent = { id: prior.id, digest: digest(patch.changes), changes: patch.changes }
    }
    // A human revision is an edit, even when the previous round only checked a rebase.
    if (task.workflow.chat) delete task.workflow.chat.syncFrom
    task.revisions.push({
      id: randomUUID(),
      parentId: rev.id,
      holdId: hold.id,
      createdAt: at,
      baseCommitSha: rev.baseCommitSha,
      policyVersion: rev.policyVersion,
      request,
      access,
    })
    transition(
      task,
      'REVIEWING',
      '发起人提交第 ' + task.revisions.length + ' 版方案，保留原预警',
      'human',
    )
  }
  await evaluateStep(tx, task, owner)
  return { id: task.id, revisionId: current(task).id, status: task.status }
}
