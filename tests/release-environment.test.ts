import assert from 'node:assert/strict'
import test from 'node:test'
import { environmentPointer, type Delivery } from '../apps/control-plane/src/release-store.ts'

test('FLOW-02、03 只按回执展示当前版本，其他任务和未确认回执不透露候选', () => {
  const item = {
    id: 'deployment',
    threadId: 'A',
    status: 'SUCCEEDED',
    generation: 2,
    data: { action: 'DEPLOY_TEST', candidate: { number: 3 } },
  } as Delivery
  assert.deepEqual(environmentPointer('A'), { generation: 0 })
  assert.deepEqual(environmentPointer('A', item), {
    generation: 2,
    number: 3,
    deliveryId: 'deployment',
    action: 'DEPLOY_TEST',
  })
  assert.deepEqual(environmentPointer('B', item), { generation: 2, other: true })
  assert.deepEqual(environmentPointer('A', { ...item, status: 'UNKNOWN' }), { generation: 2 })
})
