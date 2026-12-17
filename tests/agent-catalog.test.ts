import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentOptions,
  agentRegistry,
  initialAgentSettings as initial,
  probeAgent,
} from '../packages/shared/src/agent-catalog.ts'
import { agentFileAccept, maxAgentFileBytes, maxAgentFiles } from '../packages/shared/src/agent-files.ts'

test('ADP-01 探测逐模型报告可接收的格式、数量和大小，符合受控附件限制', () => {
  const [vision, text] = probeAgent('mock-opencode').models
  const limits = { maxFiles: maxAgentFiles, maxFileBytes: maxAgentFileBytes }
  assert.deepEqual(vision!.inputLimits, { ...limits, formats: agentFileAccept.split(',') })
  assert.deepEqual(text!.inputLimits, { ...limits, formats: ['.txt', '.md', '.csv', '.json'] })
  assert.equal(probeAgent('mock-text').models[0]!.inputLimits, undefined)
  vision!.inputLimits!.formats.length = 0
  assert.deepEqual(agentOptions(initial).models[0]!.inputLimits?.formats, agentFileAccept.split(','))
})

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
  assert.equal(features.queue, false)
})

test('ADP-15 项目按注册清单提供接入选项，默认限制在服务端登记，历史选项不能伪造', () => {
  const real = probeAgent('opencode')
  assert.deepEqual(
    real.transports?.map((t) => t.id),
    ['auto', 'acp', 'cli'],
  )
  const options = agentOptions({ ...initial, engine: real.engine })
  assert.equal(options.capabilities.queue, false)
  assert.equal(options.workbench?.singleLine, true)
  assert.deepEqual(options.workbench?.projects, ['activity'])
  assert.ok(options.workbench?.examples?.length)
  const mock = agentOptions(initial)
  assert.equal(mock.capabilities.queue, true)
  assert.ok(mock.workbench?.mainEnvironment && mock.workbench.freshMain)
  assert.equal(mock.workbench?.singleLine, false)
  assert.ok(mock.workbench?.examples?.length)
  const bound = agentOptions(initial, mock)
  assert.equal(bound.workbench?.examples, undefined)
  assert.equal(bound.workbench?.welcome, undefined)
  assert.equal(bound.workbench?.steerHint, mock.workbench?.steerHint)
  const policies = initial.policies.map((p) => ({ ...p, transport: 'unregistered' }))
  assert.throws(() => agentOptions({ ...initial, engine: real.engine, policies }), /接入方式/)
})

test('ADP-15 未知接入方式由 Adapter 声明并校验，允许自定义名称，拒绝重复登记和非法上限', () => {
  const probe = {
    ...probeAgent('mock-text'),
    engine: 'other',
    transports: [{ id: 'sdk', label: '自定义' }],
  }
  const register = (value: typeof probe) => agentRegistry([{ probe: () => value }]).probe('other')
  assert.deepEqual(register(probe).transports, probe.transports)
  assert.throws(() => register({ ...probe, transports: [...probe.transports, ...probe.transports] }))
  assert.throws(() => register({ ...probe, workbench: { maxChars: 0 } }))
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
