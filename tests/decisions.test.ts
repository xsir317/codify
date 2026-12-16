import { sampleReview } from './gate.ts'
import { createTask } from '../apps/control-plane/src/tasks.ts'
import { demoProject } from '../apps/control-plane/src/roles.ts'
import { decisionHistory } from '../apps/control-plane/src/decision-history.ts'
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
test('历史决定只供本人按当前裁决权查看，其他负责人和代理不能读，资格与证据独立检查', async () => {
  const actor = demoRoles.dave
  const task = createTask(demoProject('c'.repeat(40)), demoRoles.mira, {
    kind: 'poll',
    instruction: '内部原文',
  })
  await sampleReview(task, demoRoles.mira)
  const review = task.workflow.reviews![0]!
  const row = task.workflow.holds![0]!.versions[0]!
  row.decision = {
    actorId: actor.actorId,
    roleVersion: 1,
    own: false,
    binding: review.binding,
    requestDigest: 'secret',
    at: row.openedAt,
    expiresAt: row.openedAt,
    choice: 'REJECT',
    reason: '容量不足',
    status: 'BLOCKED',
  }
  const read = () => decisionHistory(task, actor, 'person', '米娅')
  assert.equal(read().length, 1)
  assert.doesNotMatch(JSON.stringify(read()), /secret|内部原文/)
  assert.deepEqual(decisionHistory(task, demoRoles.eve, 'person', '米娅'), [])
  assert.deepEqual(decisionHistory(task, actor, 'agent', '米娅'), [])
  assert.deepEqual(decisionHistory(task, { ...actor, active: false }, 'person', '米娅'), [])
  row.decision.binding = 'other'
  assert.deepEqual(read(), [])
})
