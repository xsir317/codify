import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentOptions, AgentSettings } from '../../packages/shared/src/agent-catalog.ts'
import { setup } from './api.ts'

test('ADP-10 管理员按项目保存默认模型，跨项目、伪造参数和版本冲突保持现状', async (t) => {
  const { as, project } = await setup(t)
  const admin = await as('alice')
  const user = await as('mira')
  const path = 'admin/projects/' + project.id + '/agent-settings'
  const options = async () => (await user('agent-options')).json<AgentOptions>()
  const read = async () => (await admin(path)).json<{ settings: AgentSettings }>().settings
  const initial = await read()
  const policy = initial.policies.find((p) => p.engine === initial.engine)!
  const action = {
    version: initial.version,
    engine: policy.engine,
    policy: { ...policy, allowModel: false },
  }
  assert.equal((await user(path)).statusCode, 403)
  assert.equal((await user(path, action)).statusCode, 403)
  assert.equal((await admin('admin/projects/another/agent-settings', action)).statusCode, 403)
  assert.equal(
    (await admin(path, { ...action, policy: { ...policy, defaultModelId: 'bad' } })).statusCode,
    400,
  )
  assert.deepEqual(await read(), initial)
  const both = await Promise.all([admin(path, action), admin(path, action)])
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409])
  const applied = await options()
  assert.equal(applied.settingsVersion, initial.version + 1)
  assert.equal(applied.allowModel, false)
  assert.equal(applied.allowEffort, true)
  assert.equal('policies' in applied, false)
  const other = initial.policies.find((p) => p.engine === 'mock-text')!
  const switched = await admin(path, {
    version: applied.settingsVersion,
    engine: other.engine,
    policy: other,
  })
  assert.equal(switched.statusCode, 200, switched.body)
  assert.equal((await options()).engine, other.engine)
  const second = await setup(t)
  const differentUser = await second.as('mira')
  assert.equal((await differentUser('agent-options')).json<AgentOptions>().engine, initial.engine)
})
