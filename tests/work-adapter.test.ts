import assert from 'node:assert/strict'
import test from 'node:test'
import { agentOptions, initialAgentSettings } from '../packages/shared/src/agent-catalog.ts'
import { workAdapter, mockDuration } from '../apps/control-plane/src/work-adapter.ts'
import * as workbench from '../packages/shared/src/agent-workbench.ts'

const options = agentOptions(initialAgentSettings)
test('ADP-15 控制面按本轮有效能力独立核对操作，未声明的动作不能执行', () => {
  const limited = { ...options.capabilities, steer: false, forceStop: false, questions: false }
  assert.ok(workbench.supportsAction(limited, 'queue'))
  assert.ok(!workbench.supportsAction(limited, 'steer'))
  assert.ok(!workbench.supportsAction(limited, 'answer'))
  assert.ok(!workbench.supportsAction(limited, 'forceStop'))
  assert.ok(workbench.supportsAction({ ...limited, steer: true, queue: false }, 'steer'))
  assert.ok(!workbench.supportsAction({ ...limited, queue: false }, 'queue'))
  assert.ok(workbench.supportsAction(undefined, 'stop'))
  assert.ok(!workbench.supportsAction(undefined, 'answer'))
})

test('ADP-15 真实活动页样本核验由对应的工作适配器提供，保留范围检查', () => {
  const native = workAdapter('opencode')
  assert.equal(workAdapter(options.engine).resolvePage, undefined)
  assert.equal(typeof native.resolvePage, 'function')
})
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
  const optionsForBasic = agentOptions({ ...initialAgentSettings, engine: 'mock-text' })
  const followUp = {
    ...input,
    options: optionsForBasic,
    text: '保留页面并显示已结束',
    reply: '请先说明方案。',
  }
  assert.equal(basic.send(followUp).output, followUp.reply)
  assert.match(
    basic.send({ ...followUp, previousText: '规划活动结束页' }).output,
    /已选择「保留页面并显示已结束」/,
  )
  assert.equal(
    basic.send({ ...followUp, previousText: '规划活动结束页', text: '批准上线' }).output,
    followUp.reply,
  )
  assert.throws(() => basic.stop({ ...single, endAt: 2000 }, true, 1500), /强制停止/)
  assert.throws(() => workAdapter('unknown'))
})

test('ADP-03、08 追加不改写已展示的片段，模拟字符用量随答复和追加更新', () => {
  const adapter = workAdapter(options.engine)
  const r = adapter.send(input)
  const before = adapter.inspect(r, 9300)
  adapter.steer(r, '只调移动端', 9400)
  assert.equal(adapter.inspect(r, 9500).text, before.text)
  const final = adapter.inspect(r, 17000)
  assert.deepEqual(r.usage, {
    input: Array.from(input.text + '只调移动端').length,
    output: Array.from(final.text).length,
  })
  const q = adapter.send({ ...input, text: '规划活动结束页' })
  const choice = q.question!.options[1]!
  adapter.answer(q, q.question!.id, choice, 1500)
  assert.deepEqual(q.usage, {
    input: Array.from('规划活动结束页' + choice).length,
    output: Array.from(q.output).length,
  })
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
