import { carryRestrictions } from '../apps/control-plane/src/thread-state.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  closeBarrier,
  startThread,
  appendTurn,
  threadTurns,
} from '../apps/control-plane/src/thread-state.ts'

test('M4-01 首次回答不关闭任务，追问可恢复、重复投递不新增工作或版本', () => {
  const thread = startThread('activity')
  appendTurn(thread, { clientMessageId: 'a', text: '库存为什么慢，先查别改' }, { runId: 'read' })
  const results = new Map([['read', '页面会定时获取库存。']])
  const follow = { clientMessageId: 'b', text: '那上次取数是什么时候？' }
  appendTurn(thread, follow, { reply: '没有运行时数据。' })
  appendTurn(thread, follow, { reply: '不能重复回答。' })
  assert.equal(thread.status, 'OPEN')
  assert.deepEqual(
    threadTurns(thread, results).map((m) => m.answer),
    ['页面会定时获取库存。', '没有运行时数据。'],
  )
  assert.throws(() => appendTurn(thread, { ...follow, text: '另一条消息' }, { reply: '错误' }))
})

test('M4-02 等待执行、停止确认或不明回执不能关闭，暂停可关闭', () => {
  assert.match(closeBarrier(['RUNNING']), /停止/)
  assert.match(closeBarrier(['DELIVERING']), /核对/)
  assert.equal(closeBarrier(['PAUSED', 'AWAITING_REVISION', 'READY', 'CANCELLED']), '')
})
test('M4-06 关联继续只延续受限服务和动作，重复关联不复制裁决权或旧版批准', () => {
  const input = {
    action: 'EXECUTE' as const,
    service: 'inventory' as const,
    id: 'old',
    versions: [{ decision: 'APPROVE' }],
  }
  assert.deepEqual(carryRestrictions([input, input]), [{ action: 'EXECUTE', service: 'inventory' }])
})
