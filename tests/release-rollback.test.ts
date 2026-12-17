import test from 'node:test'
import assert from 'node:assert/strict'
import { rollbackTarget } from '../apps/control-plane/src/release-rollback.ts'
import type { Delivery } from '../apps/control-plane/src/release-store.ts'

function item(
  sequence: number,
  kind: 'DEPLOY_TEST' | 'PUBLISH' | 'ROLLBACK',
  version: number,
): Delivery {
  return {
    seq: sequence,
    id: 'delivery-' + sequence,
    projectId: 'p',
    mode: 'activity',
    threadId: 'a',
    generation: sequence,
    status: 'SUCCEEDED',
    data: { action: kind, candidate: { id: 'v' + version, digest: 'digest' + version } },
  } as Delivery
}
test('FLOW-07 当前线上与回滚目标必须是同项目可用的不同发布版，测试或未知记录不参与', () => {
  const v1 = item(1, 'DEPLOY_TEST', 1)
  const v2 = item(2, 'PUBLISH', 2)
  const v3 = item(5, 'PUBLISH', 3)
  v3.data.previousLiveId = v2.id
  const v4 = item(6, 'DEPLOY_TEST', 4)
  assert.equal(rollbackTarget([v1, v2], v2), undefined)
  assert.equal(rollbackTarget([v1, v2, v3, v4], v3)?.id, v2.id)
  assert.equal(rollbackTarget([v1, v2, v3], undefined), undefined)
  assert.equal(rollbackTarget([{ ...v2, status: 'UNKNOWN' }, v3], v3), undefined)
  assert.equal(rollbackTarget([{ ...v2, mode: 'brand' }, v3], v3), undefined)
  assert.equal(
    rollbackTarget([v2, { ...v3, status: 'UNKNOWN' }], { ...v3, status: 'UNKNOWN' }),
    undefined,
  )
  assert.equal(rollbackTarget([v2, v3], item(8, 'PUBLISH', 8)), undefined)
  assert.equal(rollbackTarget([item(1, 'PUBLISH', 3), v3], v3), undefined)
  v3.data.previousLiveId = 'another-thread'
  assert.equal(rollbackTarget([v2, v3], v3), undefined)
})
test('FLOW-07 已恢复到 V2 的记录继续向前寻找，不能将已撤下的 V3 当成回滚目标', () => {
  const first = item(1, 'PUBLISH', 1)
  const v2 = item(2, 'PUBLISH', 2)
  const v3 = item(3, 'PUBLISH', 3)
  const restored = item(4, 'ROLLBACK', 2)
  v2.data.previousLiveId = first.id
  v3.data.previousLiveId = v2.id
  restored.data.previousLiveId = v3.id
  restored.data.rollbackTargetId = v2.id
  assert.equal(rollbackTarget([first, v2, v3, restored], restored)?.id, first.id)
  assert.equal(rollbackTarget([v2, v3, restored], restored), undefined)
})
