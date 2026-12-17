import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentOptions,
  type AgentPolicy,
  initialAgentSettings as first,
} from '../packages/shared/src/agent-catalog.ts'
import { changeAgentSettings } from '../apps/control-plane/src/agent-settings.ts'

const [original, other] = first.policies as [AgentPolicy, AgentPolicy]
const vision = original.models[0]!
const text = original.models[1]!
const update = (policy: AgentPolicy, current = first) =>
  changeAgentSettings(current, { version: current.version, engine: policy.engine, policy }, 'alice')

test('ADP-11 旧配置按自动接入，已绑定 OpenCode 的会话下一轮读取当前项目设置', () => {
  const native = { ...first.policies.find((p) => p.engine === 'opencode')! }
  delete native.transport
  let current = update(native)
  const bound = agentOptions(current)
  assert.equal(bound.external?.transport, 'auto')
  for (const transport of ['acp', 'cli', 'auto'] as const) {
    current = update({ ...native, transport }, current)
    assert.equal(agentOptions(current).external?.transport, transport)
    const next = agentOptions(current, bound)
    assert.equal(next.external?.transport, transport)
    assert.equal(next.modelId, bound.modelId)
    assert.equal(next.settingsVersion, current.version)
    assert.equal(next.warning, undefined)
    assert.equal(bound.external?.transport, 'auto')
    current = update(other, current)
    assert.equal(agentOptions(current).external, undefined)
    assert.equal(agentOptions(current, bound).external?.transport, transport)
    assert.equal(agentOptions(first, bound).external?.transport, 'auto')
  }
})

test('ADP-11 只允许在 OpenCode 策略内指定已登记的接入方式', () => {
  const policy = first.policies.find((p) => p.engine === 'opencode')!
  const action = { version: first.version, engine: policy.engine, policy }
  for (const transport of [null, 'sdk', '', false, 'ACP'])
    assert.throws(() =>
      changeAgentSettings(first, { ...action, policy: { ...policy, transport } }, 'alice'),
    )
  assert.throws(() => changeAgentSettings(first, { ...action, transport: 'cli' }, 'alice'))
  for (const mock of [original, other]) {
    assert.throws(() => update({ ...mock, transport: 'auto' }), /接入方式/)
    assert.throws(() => update({ ...mock, transport: 'cli' }), /接入方式/)
  }
})

test('ADP-10 可调整项受项目单独约束，关闭选择时不得伪造和请求未开放的参数', () => {
  const fixedModel = update({ ...original, allowModel: false })
  assert.throws(() => agentOptions(fixedModel, undefined, { modelId: 'demo-text' }), /模型/)
  assert.equal(agentOptions(fixedModel, undefined, { effortId: 'deep' }).effortId, 'deep')
  const fixedEffort = update({ ...original, allowEffort: false })
  assert.throws(() => agentOptions(fixedEffort, undefined, { effortId: 'deep' }), /强度/)
  assert.equal(agentOptions(fixedEffort, undefined, { modelId: text.id }).modelId, text.id)
  assert.throws(() => agentOptions(first, undefined, { effortId: 'invalid' }), /强度/)
  assert.equal(first.version, 1)
})

test('ADP-10 改默认模型不改历史选择，已收回模型与档位需要重新确认', () => {
  const deep = agentOptions(first, undefined, { effortId: 'deep' })
  const changed = update({ ...original, defaultModelId: text.id })
  assert.equal(changed.version, first.version + 1)
  assert.equal(changed.updatedBy, 'alice')
  assert.equal(agentOptions(changed, deep).effortId, 'deep')
  assert.equal(agentOptions(changed).modelId, text.id)
  const lower = update({ ...original, models: [{ ...vision, efforts: ['standard'] }] }, changed)
  assert.match(agentOptions(lower, deep).warning!, /确认/)
  assert.equal(
    agentOptions(lower, deep, { modelId: vision.id, effortId: 'standard' }).warning,
    undefined,
  )
  assert.throws(() => agentOptions(lower, deep, { modelId: vision.id, effortId: 'deep' }), /强度/)
  const locked = update({ ...original, models: [text], defaultModelId: text.id }, lower)
  assert.equal(agentOptions(locked).allowModel, false)
  assert.match(agentOptions(locked, deep).warning!, /确认/)
  assert.equal(agentOptions(locked, deep, { modelId: text.id }).warning, undefined)
  assert.throws(() => agentOptions(locked, deep, { modelId: vision.id }), /模型/)
  const next = update(other, locked)
  assert.equal(agentOptions(next).engine, other.engine)
  assert.equal(agentOptions(next, deep).engine, original.engine)
  assert.match(agentOptions(next, deep).warning!, /确认/)
})

test('ADP-10 不接受伪造引擎、重复清单、原生参数、越界默认值或过时的管理员写入', () => {
  const input = { version: first.version, engine: first.engine, policy: original }
  for (const invalid of [
    { ...input, engine: other.engine },
    { ...input, engine: 'unknown', policy: { ...original, engine: 'unknown' } },
    { ...input, modelOptions: { baseURL: 'untrusted' } },
    { ...input, policy: { ...original, modelOptions: { baseURL: 'untrusted' } } },
    { ...input, policy: { ...original, defaultModelId: 'missing' } },
    ...[
      [vision, vision],
      [vision, { ...text, id: 'demo-basic' }],
      [{ ...vision, efforts: ['deep'] }],
      [{ ...vision, efforts: [], defaultEffortId: undefined }],
      [{ ...vision, efforts: ['standard', 'standard'] }],
      [{ ...vision, efforts: ['standard', 'invalid'] }],
      [vision, { ...text, efforts: ['standard'], defaultEffortId: 'standard' }],
      [vision, { ...text, defaultEffortId: 'standard' }],
    ].map((models) => ({ ...input, policy: { ...original, models } })),
  ])
    assert.throws(() => changeAgentSettings(first, invalid, 'alice'))
  assert.throws(() => changeAgentSettings(update(other), input, 'alice'), /变化/)
})
