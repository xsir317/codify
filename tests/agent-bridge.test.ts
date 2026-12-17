import assert from 'node:assert/strict'
import test from 'node:test'
import { consume, newStream, normalizeReply } from '../packages/shared/src/agent.ts'

test('ADP-03 乱序等待补齐，重复只消费一次，最终回复取代分段文本', () => {
  const stream = newStream('binding', 'request')
  const events = normalizeReply('binding', 'request', '原始答复', true)
  const [accepted, first, second, done] = events
  assert.equal(consume(stream, first!), 'gap')
  assert.equal(stream.text, '')
  assert.equal(consume(stream, accepted!), 'applied')
  assert.equal(stream.text, '原始')
  assert.equal(consume(stream, first!), 'duplicate')
  assert.equal(consume(stream, { ...second!, requestId: 'other' }), 'foreign')
  assert.equal(consume(stream, { ...second!, agentSessionRef: 'other' }), 'foreign')
  assert.equal(consume(stream, second!), 'applied')
  assert.equal(consume(stream, done!), 'applied')
  assert.equal(stream.text, '原始答复')
  assert.equal(stream.status, 'completed')
  assert.equal(consume(stream, { ...done!, eventSeq: 5 }), 'late')
  assert.equal(consume(stream, { ...first!, text: '被篡改' }), 'conflict')
})

test('ADP-03 仅最终回复和分段回复归一化后得到同样的正文，取消后不再接收迟到结果', () => {
  const s = newStream('b', 'r')
  const events = normalizeReply('b', 'r', '只有最终回复', false)
  assert.equal(events.length, 2)
  consume(s, events[0]!)
  consume(s, { ...events[1]!, type: 'cancelled', text: '已停止' })
  assert.equal(consume(s, { ...events[1]!, eventSeq: 3 }), 'late')
  assert.equal(s.text, '已停止')
})
