import test from 'node:test'
import assert from 'node:assert/strict'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import { canDecide } from '../apps/control-plane/src/authority.ts'

test('技术裁决不能委托。本人例外与通常裁决权缺一不可，管理员和无关项目无权拍板', () => {
  const role = { ...demoRoles.dave, decide: ['inventory'], decideOwn: ['inventory'] }
  for (const source of ['agent', 'delegate', 'runner'] as const)
    assert.equal(canDecide(role, source, 'order-center', 'inventory', 'dave'), false)
  assert.equal(canDecide(role, 'person', 'order-center', 'inventory', 'dave'), true)
  assert.equal(canDecide(role, 'person', 'order-center', 'pricing', 'mira'), false)
  assert.equal(canDecide(role, 'person', 'elsewhere', 'inventory', 'mira'), false)
  for (const invalid of [
    { ...role, decideOwn: [] },
    { ...role, active: false },
    { ...role, decide: [] },
    demoRoles.alice,
  ])
    assert.equal(canDecide(invalid, 'person', 'order-center', 'inventory', 'dave'), false)
  assert.equal(canDecide(demoRoles.dave, 'person', 'order-center', 'inventory', 'mira'), true)
})
