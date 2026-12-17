import test from 'node:test'
import assert from 'node:assert/strict'
import { agentOptions, initialAgentSettings, probeAgent } from '../packages/shared/src/agent-catalog.ts'

test('ADP-09 真实引擎须显式选择，只开放本机已登记的 Kimi 组合，在线状态需实际探测', () => {
  const real = probeAgent('opencode')
  const opts = agentOptions({ ...initialAgentSettings, engine: real.engine })
  assert.equal(opts.external?.online, false)
  assert.equal(opts.modelId, 'qianmian/kimi-k3.1-pro')
  assert.equal(opts.models.length, 1)
  assert.equal(opts.capabilities.images, false)
  assert.equal(opts.allowEffort, false)
  assert.equal(agentOptions(initialAgentSettings).external, undefined)
  assert.throws(() => agentOptions(initialAgentSettings, opts, { effortId: 'high' }))
})
