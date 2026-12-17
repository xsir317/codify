import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentOptions,
  agentRegistry,
  initialAgentSettings as initial,
  probeAgent,
} from '../packages/shared/src/agent-catalog.ts'

test('ADP-01 注册入口按实际探测报告能力，不启用未知契约、不猜测未声明的能力', () => {
  const probe = probeAgent('mock-opencode')
  const adapter = { probe: () => probe }
  assert.throws(() => agentRegistry([adapter, adapter]), /重复/)
  assert.throws(() => agentRegistry([{ probe: () => ({ ...probe, contractVersion: 2 }) }]), /版本/)
  assert.throws(() => probeAgent('unregistered'), /未登记/)
  const partial = { ...probe.models[0]!, capabilities: { images: true } }
  const registry = agentRegistry([{ probe: () => ({ ...probe, models: [partial] }) }])
  const features = registry.probe(probe.engine).models[0]!.capabilities
  assert.equal(features.images, true)
  assert.equal(features.files, false)
  assert.equal(features.steer, false)
})

test('ADP-01 同一入口按模型区分图片、思考档位，按引擎区分增量、提问和追加', () => {
  const options = agentOptions(initial)
  assert.equal(options.engine, 'mock-opencode')
  assert.equal(options.modelId, 'demo-vision')
  assert.equal(options.effortId, 'standard')
  assert.equal(options.models.length, 2)
  assert.equal(options.allowModel, true)
  assert.equal(options.allowEffort, true)
  assert.ok(Object.values(options.capabilities).every(Boolean))
  const text = agentOptions(initial, options, { modelId: 'demo-text' })
  assert.equal(text.capabilities.images, false)
  assert.equal(text.capabilities.files, true)
  assert.equal(text.capabilities.questions, true)
  assert.equal(text.effortId, undefined)
  assert.throws(() => agentOptions(initial, text, { effortId: 'deep' }), /强度/)
  const other = { ...initial, engine: 'mock-text', version: initial.version + 1 }
  const basic = agentOptions(other)
  assert.equal(basic.engine, 'mock-text')
  assert.equal(basic.allowModel, false)
  assert.equal(basic.models.length, 1)
  assert.equal(basic.effortId, undefined)
  assert.ok(Object.values(basic.capabilities).every((value) => !value))
  assert.equal(agentOptions(other, options).engine, options.engine)
  assert.throws(() => agentOptions(other, basic, { modelId: options.modelId }), /模型/)
})
