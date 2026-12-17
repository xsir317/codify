import assert from 'node:assert/strict'
import test from 'node:test'
import { agentOptions, initialAgentSettings } from '../packages/shared/src/agent-catalog.ts'
import { workAdapter, mockDuration } from '../apps/control-plane/src/work-adapter.ts'

const options = agentOptions(initialAgentSettings)
const input = {
  requestId: 'r',
  agentSessionRef: 's',
  text: '分析活动页面',
  at: 1000,
  mode: 'discuss' as const,
  options,
}
test('ADP-03 纯文本实现一次性返回，图文实现按时产生可核验分段', () => {
  const full = workAdapter(options.engine)
  const started = full.send(input)
  assert.equal(full.inspect(started, 1000).status, 'running')
  const partial = full.inspect(started, 1000 + mockDuration * 0.5)
  assert.match(partial.text, /移动端/)
  assert.equal(partial.status, 'running')
  const final = full.inspect(started, 1000 + mockDuration)
  assert.equal(final.status, 'completed')
  assert.ok(final.text.length > partial.text.length)
  const basic = workAdapter('mock-text')
  const single = basic.send({
    ...input,
    options: agentOptions({ ...initialAgentSettings, engine: 'mock-text' }),
  })
  assert.equal(basic.inspect(single, 1000).status, 'completed')
  assert.equal(single.actualEffortId, undefined)
  assert.throws(() => workAdapter('unknown'))
})

test('ADP-05 至 07 定向停止、只允许已核对的补充要求、回答不能代批', () => {
  const adapter = workAdapter(options.engine)
  const r = adapter.send(input)
  assert.throws(() => adapter.steer(r, '只调移动端并上线', 1200))
  adapter.steer(r, '只调移动端', 1200)
  assert.match(adapter.inspect(r, 1000 + mockDuration).text, /只调移动端/)
  assert.throws(() => adapter.stop(r, false, 1000 + mockDuration))
  const q = adapter.send({ ...input, text: '规划活动结束页' })
  assert.ok(q.question)
  assert.throws(() => adapter.answer(q, q.question!.id, '批准', 1200))
  adapter.answer(q, q.question!.id, q.question!.options[0]!, 1200)
  assert.equal(adapter.inspect(q, 1300).status, 'completed')
  const other = adapter.send(input)
  adapter.stop(other, true, 1200)
  assert.equal(adapter.inspect(other, 2000 + mockDuration).status, 'cancelled')
})
