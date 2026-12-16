import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createDraft, changeHandoff } from '../apps/control-plane/src/handoff-state.ts'

test('编辑草稿与发送独立，只有本人可以发送当前版本，对方接手后不能撤回', () => {
  const draft = createDraft()
  const saved = changeHandoff(draft, 'sender', {
    action: 'EDIT',
    version: 1,
    proposal: '仅评估活动折扣',
  })
  assert.equal(saved.status, 'DRAFT')
  assert.equal(saved.version, 2)
  assert.notEqual(saved.proposal, draft.proposal)
  assert.throws(() => changeHandoff(saved, 'recipient', { action: 'SEND', version: 2 }))
  assert.throws(() => changeHandoff(saved, 'sender', { action: 'SEND', version: 1 }))
  const sent = changeHandoff(saved, 'sender', { action: 'SEND', version: 2 })
  assert.ok(sent.sentAt)
  assert.throws(() => changeHandoff(sent, 'sender', { action: 'EDIT', version: 3, proposal: '换请求' }))
  assert.throws(() =>
    changeHandoff(sent, 'sender', { action: 'ACCEPT', version: 3, instruction: '自己接手' }, 'child'),
  )
  const accepted = changeHandoff(
    sent,
    'recipient',
    { action: 'ACCEPT', version: 3, instruction: '只改样本定价' },
    'child',
  )
  assert.equal(accepted.status, 'ACCEPTED')
  assert.equal(accepted.childId, 'child')
  assert.ok(!JSON.stringify(accepted).includes('只改样本定价'))
  assert.throws(() => changeHandoff(accepted, 'sender', { action: 'WITHDRAW', version: 4 }))
  assert.throws(() =>
    changeHandoff(accepted, 'recipient', { action: 'DECLINE', version: 4, feedback: '迟到' }),
  )
  const done = changeHandoff(accepted, 'recipient', {
    action: 'FINISH',
    version: 4,
    feedback: '已完成检查',
  })
  assert.equal(done.status, 'DONE')
  assert.equal(done.feedback, '已完成检查')
})
test('发起人可放弃未发草稿、撤回已发提案。接收方也可退回或登记外部处理结果', () => {
  const draft = createDraft()
  assert.equal(changeHandoff(draft, 'sender', { action: 'WITHDRAW', version: 1 }).status, 'WITHDRAWN')
  const sent = changeHandoff(draft, 'sender', { action: 'SEND', version: 1 })
  const declined = changeHandoff(sent, 'recipient', {
    action: 'DECLINE',
    version: 2,
    feedback: '请补充适用范围',
  })
  assert.equal(declined.status, 'DECLINED')
  assert.throws(() => changeHandoff(declined, 'sender', { action: 'SEND', version: 3 }))
  const withdrawn = changeHandoff(sent, 'sender', { action: 'WITHDRAW', version: 2 })
  assert.throws(() =>
    changeHandoff(
      withdrawn,
      'recipient',
      { action: 'ACCEPT', version: 3, instruction: '继续' },
      'child',
    ),
  )
  const done = changeHandoff(sent, 'recipient', {
    action: 'EXTERNAL',
    version: 2,
    reference: 'OPS-345',
    feedback: '测试环境已核对',
  })
  assert.equal(done.status, 'DONE')
  assert.equal(done.reference, 'OPS-345')
  assert.equal(done.childId, undefined)
})
