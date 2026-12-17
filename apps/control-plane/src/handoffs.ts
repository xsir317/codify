import { and, eq, sql, desc, or } from 'drizzle-orm'
import type { Role, Task, TaskStatus } from '../../../packages/shared/src/model.ts'
import type { HandoffItem } from '../../../packages/shared/src/views.ts'
import type { Store, Transaction } from './store.ts'
import { tasks } from './schema.ts'
import { authorize, note } from './tasks.ts'
import { submitIn } from './workflow.ts'
import {
  changeHandoff,
  createDraft,
  senderOnly,
  senderView,
  type HandoffAction,
} from './handoff-state.ts'

export class HandoffDenied extends Error {}
const canTake = (role?: Role, topic?: 'dependency') =>
  !!role?.active &&
  (topic === 'dependency'
    ? !!role.manage
    : authorize(role, { kind: 'price', instruction: '' }).decision === 'ALLOW')
const dependencyMessages = {
  EDIT: '发起人更新了依赖协作草稿',
  SEND: '已发送给 Alice，等待技术负责人决定',
  WITHDRAW: '发起人撤回了依赖请求',
  ACCEPT: 'Alice 已同意引入，等待项目更新。工作 Agent 的权限保持不变。',
  DECLINE: 'Alice 已退回依赖方案。请查看反馈，决定如何调整需求。',
  FINISH: '已登记反馈',
  EXTERNAL: '已登记维护结果。请同步主干，核实依赖是否可用。',
}
const messages = {
  EDIT: '发起人更新了私有交接草稿',
  SEND: '发起人已确认发送计价需求给 Alice',
  WITHDRAW: '发起人已撤回计价提案',
  ACCEPT: 'Alice 已用自己的权限新建计价任务',
  DECLINE: 'Alice 已退回提案，请查看反馈',
  FINISH: 'Alice 已反馈处理结果，交接结束',
  EXTERNAL: 'Alice 已登记外部处理结果，交接结束',
}
async function progress(
  tx: Transaction,
  projectId: string,
  handoffId: string,
  childId: string,
  recipient: string,
) {
  const [child] = await tx
    .select({ status: tasks.status })
    .from(tasks)
    .where(
      and(
        eq(tasks.id, childId),
        eq(tasks.projectId, projectId),
        eq(tasks.actorId, recipient),
        sql`${tasks.workflow}->'origin'->>'handoffId' = ${handoffId}`,
      ),
    )
  return child?.status
}

export function projectHandoff(
  row: Pick<Task, 'id' | 'projectId' | 'actorId' | 'workflow'>,
  viewer: Role,
): Omit<HandoffItem, 'requester' | 'progress'> | undefined {
  const data = row.workflow.handoff
  if (!data || !viewer.active || row.projectId !== viewer.projectId) return
  const h = data.version ? data : createDraft(data.id)
  const archived = row.workflow.archived === true
  if (row.actorId === viewer.actorId)
    return {
      ...senderView(h),
      mine: true,
      archived,
      parentId: row.id,
      threadId: row.workflow.chat?.threadId ?? (archived ? row.id : undefined),
    }
  if (
    !canTake(viewer, h.topic) ||
    h.recipient !== viewer.actorId ||
    !h.sentAt ||
    h.status === 'WITHDRAWN'
  )
    return
  return { ...h, mine: false, archived }
}

export async function handoffList(store: Store, actor: Role): Promise<HandoffItem[]> {
  return store.db.transaction(async (tx) => {
    const viewer = await store.getRole(actor.projectId, actor.actorId, tx)
    if (!viewer?.active) throw new HandoffDenied()
    const incoming = canTake(viewer) || canTake(viewer, 'dependency')
    const rows = await tx
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, actor.projectId),
          sql`${tasks.workflow}->'handoff' is not null`,
          or(
            eq(tasks.actorId, actor.actorId),
            incoming ? sql`${tasks.workflow}->'handoff'->>'recipient' = ${actor.actorId}` : undefined,
          ),
        ),
      )
      .orderBy(desc(tasks.createdAt))
    const names = new Map<string, string>()
    const items: HandoffItem[] = []
    for (const row of rows) {
      const item = projectHandoff(row, viewer)
      if (!item) continue
      const childId = row.workflow.handoff?.childId
      if (!names.has(row.actorId))
        names.set(row.actorId, (await store.getRole(row.projectId, row.actorId, tx))?.name ?? '成员')
      items.push({
        ...item,
        requester: names.get(row.actorId)!,
        progress: childId
          ? await progress(tx, row.projectId, item.id, childId, item.recipient)
          : undefined,
      })
    }
    return items
  })
}

export async function handleHandoff(store: Store, actor: Role, id: string, input: HandoffAction) {
  const [row] = await store.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.projectId, actor.projectId), sql`${tasks.workflow}->'handoff'->>'id'=${id}`))
  if (!row) throw new HandoffDenied()
  return store.change(row.id, async (task, p, owner, tx) => {
    const draft = task.workflow.handoff
    if (!draft || draft.id !== id || p.id !== actor.projectId) throw new HandoffDenied()
    const sending = senderOnly(input.action)
    if (actor.actorId !== (sending ? owner.actorId : draft.recipient)) throw new HandoffDenied()
    if (sending && (!owner.active || (!owner.canCreate && input.action !== 'WITHDRAW')))
      throw new HandoffDenied()
    if (!sending || input.action === 'SEND') {
      const recipient = await store.getRole(p.id, draft.recipient, tx)
      if (!canTake(recipient, draft.topic)) throw new HandoffDenied()
    }
    let childId: string | undefined
    if (input.action === 'ACCEPT' && draft.topic !== 'dependency') {
      if (draft.version !== input.version || draft.status !== 'SENT') throw new Error('提案已变化')
      const child = await submitIn(
        tx,
        store,
        p.id,
        actor.actorId,
        { kind: 'price', instruction: input.instruction },
        undefined,
        { taskId: task.id, handoffId: id },
      )
      childId = child.id
    }
    if (input.action === 'FINISH') {
      const status = draft.childId && (await progress(tx, p.id, id, draft.childId, draft.recipient))
      const reportable: TaskStatus[] = ['READY', 'COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED']
      if (!status || !reportable.includes(status)) throw new Error('关联任务尚无结果')
    }
    const updated = changeHandoff(draft, sending ? 'sender' : 'recipient', input, childId)
    task.workflow.handoff = updated
    note(task, (draft.topic === 'dependency' ? dependencyMessages : messages)[input.action], 'human')
    return sending ? senderView(updated) : updated
  })
}
