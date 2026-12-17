import test from 'node:test'
import assert from 'node:assert/strict'
import { adapterOutcome } from '../apps/control-plane/src/release-store.ts'

test('FLOW-08 只有明确成功才返回成功回执。接收端效果与控制面状态各自可核实', () => {
  assert.deepEqual(adapterOutcome(), { apply: true, status: 'SUCCEEDED' })
  assert.deepEqual(adapterOutcome('FAIL'), { apply: false, status: 'FAILED' })
  assert.deepEqual(adapterOutcome('TIMEOUT'), { apply: false, status: 'UNKNOWN' })
  assert.deepEqual(adapterOutcome('LOST_RECEIPT'), { apply: true, status: 'UNKNOWN' })
})
