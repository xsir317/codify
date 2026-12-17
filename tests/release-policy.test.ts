import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import {
  mockGrants,
  releaseInput,
  workflows,
  executionBlock,
} from '../apps/control-plane/src/release-policy.ts'

test('FLOW-01 项目定义可用动作，授权分别读取，撤权后不得使用样本默认值', () => {
  assert.deepEqual(workflows.pr.steps, ['PR'])
  assert.deepEqual(workflows.activity.steps, ['DEPLOY_TEST', 'PUBLISH'])
  assert.deepEqual(workflows.brand.steps, ['DEPLOY_TEST', 'REQUEST_BRAND', 'PUBLISH'])
  assert.deepEqual(mockGrants(demoRoles.mira), { deploy: true, publish: true, rollback: true })
  assert.equal(mockGrants(demoRoles.lin).deploy, true)
  assert.equal(mockGrants(demoRoles.lin).publish, false)
  assert.equal(mockGrants(demoRoles.carol).checkpoint, true)
  assert.equal(mockGrants(demoRoles.dave).publish, false)
  assert.equal(mockGrants({ ...demoRoles.mira, active: false }).deploy, false)
  assert.equal(
    mockGrants({ ...demoRoles.mira, mock: { deploy: true, publish: false, rollback: false } }).rollback,
    false,
  )
})

test('FLOW-01 明确动作只接受对应参数。对话、错别字和代理字段不能构成确认', () => {
  const binding = 'a'.repeat(64)
  const valid = (input: object) => releaseInput.safeParse(input).success
  assert.ok(valid({ action: 'DEPLOY_TEST', binding }))
  for (const action of ['PUBLISH', 'ROLLBACK']) {
    assert.equal(valid({ action, binding }), false)
    assert.ok(valid({ action, binding, confirmed: true }))
    assert.equal(valid({ action, binding, confirmed: true, actor: 'mira' }), false)
  }
  for (const action of ['提测', '帮我上线', '撤回来', 'PR', 'RETRY', 'PUBLISH '])
    assert.equal(valid({ action, binding }), false)
  assert.equal(valid({ action: 'DEPLOY_TEST', binding, fault: 'LOST' }), false)
})

test('FLOW-01、06 不混淆只读、执行中、检查失败、缺证、人工限制和关闭', () => {
  assert.equal(executionBlock('OPEN', ['READY']), undefined)
  assert.equal(executionBlock('OPEN', ['COMPLETED', 'READY']), undefined)
  assert.match(executionBlock('CLOSED', ['READY'])!, /已关闭/)
  assert.match(executionBlock('OPEN', ['PAUSED', 'READY'])!, /暂停/)
  assert.match(executionBlock('OPEN', ['WAITING_EVIDENCE'])!, /补证/)
  assert.match(executionBlock('OPEN', ['AWAITING_REVISION'])!, /修订/)
  assert.match(executionBlock('OPEN', ['READY', 'RUNNING'])!, /进行中/)
})
