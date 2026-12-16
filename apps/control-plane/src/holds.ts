import { decisionHistory } from './decision-history.ts'
import { draft } from './artifacts.ts'
import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import type {
  Hold,
  Review,
  AlertItem,
  AlertDetail,
  HoldVersion,
} from '../../../packages/shared/src/review.ts'
import type { Role, Task, TaskStatus } from '../../../packages/shared/src/model.ts'
import { titles } from '../../../packages/shared/src/views.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { canDecide, holdFor, type Origin } from './authority.ts'
import { current, note, requireCurrent, transition } from './tasks.ts'
import { evaluateStep, release, reviewSubject, stale } from './workflow.ts'
import type { Store, Transaction } from './store.ts'
import { snapshots, tasks } from './schema.ts'

export interface Interaction {
  role: Role
  session: string
  source: Origin
}
export const viewInput = z.strictObject({
  taskId: z.uuid(),
  reviewId: z.uuid(),
  version: z.number().int().positive(),
})
export const decisionInput = viewInput.extend({
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  receipt: z.uuid(),
  decision: z.enum(['APPROVE', 'REJECT', 'REVISE']),
  reason: z.string().trim().min(1).max(500),
})
interface State {
  hold: Hold
  check: HoldVersion
  review: Review
  actor: Role
}
export class DecisionDenied extends Error {}
function locate(
  task: Task,
  actor: Role | undefined,
  who: Interaction,
  id: string,
  version: number,
  reviewId: string,
): State {
  const hold = task.workflow.holds?.find((h) => h.id === id)
  if (
    !hold ||
    !actor ||
    actor.projectId !== who.role.projectId ||
    !canDecide(actor, who.source, task.projectId, hold.service, task.actorId)
  )
    throw new DecisionDenied()
  const check = hold.versions.at(-1)
  const review = task.workflow.reviews?.find((r) => r.id === reviewId)
  if (
    !check ||
    !review?.result ||
    check.reviewId !== review.id ||
    check.version !== version ||
    review.target.revisionId !== check.revisionId ||
    holdFor(task, review)?.id !== id
  )
    throw new Error('预警已更新')
  return { hold, check, review, actor }
}
function item(state: State, task: Task, owner: Role): AlertItem {
  const { hold, check, actor } = state
  return {
    id: hold.id,
    taskId: task.id,
    version: check.version,
    reviewId: check.reviewId,
    action: hold.action,
    service: hold.service,
    title: titles[current(task).request.kind],
    requester: owner.name,
    own: actor.actorId === task.actorId,
    openedAt: check.openedAt,
  }
}
function ensureOpen(task: Task, { check, review }: State) {
  if (
    task.status !== 'PAUSED' ||
    check.decision ||
    check.revisionId !== current(task).id ||
    task.workflow.reviews?.at(-1)?.id !== review.id
  )
    throw new Error('预警已失效')
}
const iso = () => new Date().toISOString()
function notify(task: Task, { check, actor }: State) {
  const notices = (check.notices ??= [])
  if (!notices.some((n) => n.actorId === actor.actorId)) {
    notices.push({ actorId: actor.actorId, at: iso() })
    note(task, '技术预警已送达有权人员的站内待办')
  }
}
function proof(who: Interaction, receipt: string, review: Review) {
  return digest({ session: who.session, actorId: who.role.actorId, receipt, binding: review.binding })
}
export function holdService(store: Store, who: Interaction) {
  const { projectId, actorId } = who.role
  const caller = (tx: Transaction) => store.getRole(projectId, actorId, tx)
  async function list() {
    const rows = await store.list(projectId, ['PAUSED'], 1000)
    const result: AlertItem[] = []
    for (const row of rows) {
      const review = row.workflow.reviews?.at(-1)
      const hold = row.workflow.holds?.find((h) => h.versions.at(-1)?.reviewId === review?.id)
      if (!review || !hold || !canDecide(who.role, who.source, projectId, hold.service, row.actorId))
        continue
      const entry = await store.change(row.id, async (task, p, owner, tx) => {
        if (task.status !== 'PAUSED' || task.workflow.reviews?.at(-1)?.id !== review.id) return
        const state = locate(task, await caller(tx), who, hold.id, hold.versions.length, review.id)
        ensureOpen(task, state)
        notify(task, state)
        return item(state, task, owner)
      })
      if (entry) result.push(entry)
    }
    return result
  }
  async function view(id: string, body: z.infer<typeof viewInput>) {
    return store.change<AlertDetail>(body.taskId, async (task, p, owner, tx) => {
      const state = locate(task, await caller(tx), who, id, body.version, body.reviewId)
      ensureOpen(task, state)
      notify(task, state)
      const { check, review, actor, hold } = state
      const [saved] = await tx
        .select()
        .from(snapshots)
        .where(
          and(
            eq(snapshots.id, review.snapshotId),
            eq(snapshots.projectId, p.id),
            eq(snapshots.reviewId, review.id),
          ),
        )
      if (!saved || saved.data.digest !== review.snapshotDigest) throw new Error('预警依据已失效')
      const receipt = randomUUID()
      const views = (check.views ??= [])
      views.push({ actorId, proof: proof(who, receipt, review), roleVersion: actor.version, at: iso() })
      note(task, '技术负责人已查看本版预警', 'human')
      const finding = review.result!
      const disclose = actor.contextRead?.includes(hold.service)
      return {
        ...item(state, task, owner),
        receipt,
        binding: review.binding,
        summary: finding.summary,
        required: finding.required,
        canApprove: finding.decision !== 'VERIFY',
        inference: disclose ? finding.inference : '当前无权查看详细估算。',
        capturedAt: saved.data.capturedAt,
        subject: review.target.subjectDigest,
        revision: task.revisions.length,
        patch: draft(task, actor, current(task).id, true),
        previousPatch:
          task.revisions.length > 1 ? draft(task, actor, task.revisions.at(-2)!.id, true) : null,
        instruction: current(task).request.instruction,
        appeal:
          task.workflow.appeals?.findLast((a) => a.revisionId === current(task).id && a.holdId === id)
            ?.evidence ?? null,
        metrics: disclose
          ? saved.data.metrics
              .filter((m) => finding.facts.some((f) => f.id === m.id))
              .map(({ slot, unit, definition, value, observedAt, source, basis, validUntil }) => ({
                slot,
                unit,
                definition,
                value,
                observedAt,
                source,
                basis,
                validUntil,
              }))
          : [],
        history: hold.versions.flatMap((v) =>
          v.decision
            ? [
                {
                  actorId: v.decision.actorId,
                  at: v.decision.at,
                  choice: v.decision.choice,
                  reason: v.decision.reason,
                },
              ]
            : [],
        ),
      }
    })
  }
  async function decide(id: string, body: z.infer<typeof decisionInput>) {
    return store.change<{ status: TaskStatus; stale?: boolean }>(
      body.taskId,
      async (task, p, owner, tx) => {
        const state = locate(task, await caller(tx), who, id, body.version, body.reviewId)
        const { check, review, actor } = state
        const requestDigest = digest({ actorId, session: who.session, body })
        if (check.decision?.requestDigest === requestDigest) return { status: check.decision.status }
        ensureOpen(task, state)
        const viewed = check.views?.some(
          (v) =>
            v.actorId === actorId &&
            v.roleVersion === actor.version &&
            v.proof === proof(who, body.receipt, review),
        )
        if (!viewed || body.binding !== review.binding) throw new Error('需本人在当前会话查看本次预警')
        requireCurrent(task, p, owner)
        const stage = review.target.stage
        if (digest(reviewSubject(task, owner, stage).target) !== digest(review.target))
          throw new Error('目标发生变化')
        if (await stale(tx, review)) {
          transition(task, stage === 'PLAN' ? 'REVIEWING' : 'CHECKING', '评审依据已变化，旧决定不生效')
          await evaluateStep(tx, task, owner)
          return { status: task.status, stale: true }
        }
        if (body.decision === 'APPROVE') {
          if (review.result!.decision === 'VERIFY') throw new Error('仍缺必要依据')
          transition(
            task,
            stage === 'PLAN' ? 'REVIEWING' : 'CHECKING',
            '技术负责人已批准本版受阻动作，重新核对授权',
            'human',
          )
          release(task, stage)
        } else if (body.decision === 'REJECT') {
          transition(task, 'BLOCKED', '技术负责人已拒绝本版方案', 'human')
        } else {
          transition(task, 'AWAITING_REVISION', '技术意见已交给发起人，等待发起人决定下一步', 'human')
        }
        check.decision = {
          actorId,
          roleVersion: actor.version,
          own: actorId === task.actorId,
          binding: body.binding,
          requestDigest,
          at: iso(),
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
          choice: body.decision,
          reason: body.reason,
          status: task.status,
        }
        return { status: task.status }
      },
    )
  }
  async function history() {
    if (who.source !== 'person' || !who.role.decide?.length) return []
    const mine = JSON.stringify([{ versions: [{ decision: { actorId } }] }])
    const rows = await store.db
      .select({ id: tasks.id, actorId: tasks.actorId })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), sql`${tasks.workflow}->'holds' @> ${mine}::jsonb`))
    if (!rows.length) return []
    const items = await Promise.all(
      rows.map(async (row) => ({
        task: await store.get(row.id),
        owner: await store.getRole(projectId, row.actorId),
      })),
    )
    const actor = await store.getRole(projectId, actorId)
    if (!actor) return []
    return items
      .flatMap(({ task, owner }) =>
        task && owner ? decisionHistory(task, actor, who.source, owner.name) : [],
      )
      .sort((a, b) => b.decidedAt.localeCompare(a.decidedAt))
  }
  return { list, view, decide, history }
}
