import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Handoff } from '../../../packages/shared/src/model.ts'

const version = z.number().int().positive()
const description = z.string().trim().min(1).max(500)
export const draftInput = z.strictObject({ version, proposal: description })
export const handoffInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('SEND'), version }),
  z.strictObject({ action: z.literal('WITHDRAW'), version }),
  z.strictObject({
    action: z.literal('ACCEPT'),
    version,
    instruction: z.string().trim().min(1).max(1000),
  }),
  z.strictObject({ action: z.literal('DECLINE'), version, feedback: description }),
  z.strictObject({ action: z.literal('FINISH'), version, feedback: description }),
  z.strictObject({
    action: z.literal('EXTERNAL'),
    version,
    feedback: description,
    reference: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{1,79}$/),
  }),
])
export type HandoffAction =
  | z.infer<typeof handoffInput>
  | ({ action: 'EDIT' } & z.infer<typeof draftInput>)
export const senderOnly = (action: HandoffAction['action']) =>
  ['EDIT', 'SEND', 'WITHDRAW'].includes(action)
export function createDraft(id: string = randomUUID(), topic?: Handoff['topic']): Handoff {
  return {
    id,
    version: 1,
    status: 'DRAFT',
    recipient: 'alice',
    ...(topic ? { topic } : {}),
    proposal:
      topic === 'dependency'
        ? '现有 CSV 无法在一个文件中导出多个工作表。请评估共用导出服务，或决定是否引入 ExcelJS 及其版本，并安排项目维护人员核验兼容性、更新清单和锁文件。'
        : '请评估冬日活动的折扣能否由八折改为七五折，并反馈计价规则的处理结果。',
  }
}
export function changeHandoff(
  previous: Handoff,
  who: 'sender' | 'recipient',
  input: HandoffAction,
  childId?: string,
): Handoff {
  if (input.version !== previous.version || senderOnly(input.action) !== (who === 'sender'))
    throw new Error('交接版本或身份不匹配')
  const next = { ...previous, version: previous.version + 1 }
  switch (input.action) {
    case 'EDIT':
      if (previous.status === 'DRAFT') return { ...next, proposal: input.proposal }
      break
    case 'SEND':
      if (previous.status === 'DRAFT')
        return { ...next, status: 'SENT', sentAt: new Date().toISOString() }
      break
    case 'WITHDRAW':
      if (previous.status === 'SENT' || previous.status === 'DRAFT')
        return { ...next, status: 'WITHDRAWN' }
      break
    case 'DECLINE':
      if (previous.status === 'SENT') return { ...next, status: 'DECLINED', feedback: input.feedback }
      break
    case 'ACCEPT':
      if (previous.topic === 'dependency') {
        if (previous.status === 'SENT' && !childId)
          return { ...next, status: 'ACCEPTED', approval: input.instruction }
        break
      }
      if (previous.status === 'SENT' && childId) return { ...next, status: 'ACCEPTED', childId }
      break
    case 'FINISH':
      if (previous.status === 'ACCEPTED' && previous.childId)
        return { ...next, status: 'DONE', feedback: input.feedback }
      break
    case 'EXTERNAL':
      if (previous.status === (previous.topic === 'dependency' ? 'ACCEPTED' : 'SENT'))
        return { ...next, status: 'DONE', feedback: input.feedback, reference: input.reference }
  }
  throw new Error('当前状态不支持本次交接操作')
}
export function senderView({ childId, ...visible }: Handoff) {
  return visible
}
