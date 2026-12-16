import assert from 'node:assert/strict'
import test from 'node:test'
import { fact, freezeContext, parseQuantity, sampleProfile } from '../apps/control-plane/src/context.ts'
import type { Metric, Slot } from '../packages/shared/src/context.ts'

const now = Date.parse('2026-12-01T12:00:00Z')
function point(slot: Slot, value: string, extra: Partial<Metric> = {}): Metric {
  return { ...fact('order', 'MANUAL', 'v1', slot, value, now), ...extra }
}
function take(metrics: Metric[], required: Slot[], at = now) {
  return freezeContext({
    projectId: 'order',
    reviewId: 'R1',
    profile: sampleProfile,
    version: 1,
    metrics,
    required,
    now: at,
  })
}
test('规模、流水和区间保留十进制口径，空白不等于零', () => {
  assert.deepEqual(parseQuantity('0'), { kind: 'POINT', value: '0' })
  assert.deepEqual(parseQuantity(' 100 - 200 '), { kind: 'RANGE', low: '100', high: '200' })
  assert.equal(parseQuantity('').kind, 'UNKNOWN')
  for (const invalid of ['1e4', '-50', '20-10', '10-', '0.2', '99,000', '00010'])
    assert.throws(() => parseQuantity(invalid))
  const flow = point('turnover', '1234567890123.40-1234567890123.41')
  assert.equal(flow.currency, 'CNY')
  assert.equal(flow.unit, '元')
  assert.equal(Date.parse(flow.windowEnd) - Date.parse(flow.windowStart), 30 * 86400000)
  assert.match(flow.definition, /退款/)
  assert.throws(() => point('turnover', '1234567890123.41-1234567890123.40'))
  assert.throws(() => point('turnover', '1.001'))
  assert.equal(point('global', '0').key, 'audience.peak_concurrent')
  assert.notEqual(point('global', '0').subjectRef, point('regional', '0').subjectRef)
})
test('过期、冲突、口径错误与缺失分开保留，可用来源替代旧证据', () => {
  const a = point('capacity', '5000')
  const b = point('capacity', '3000', { source: 'PUSH', id: 'b' })
  const invalid = [
    point('peak', '50', { environment: 'staging' }),
    point('global', '20', { unit: '次/日' }),
    point('regional', '0', { projectId: 'other' }),
  ]
  const conflict = take([a, b, ...invalid], ['capacity', 'peak', 'global', 'regional'])
  assert.deepEqual(conflict.missingKeys, ['capacity', 'peak', 'global', 'regional'])
  assert.deepEqual(
    conflict.metrics.map((m) => m.quality),
    ['CONFLICT', 'CONFLICT', 'UNVERIFIED', 'UNVERIFIED'],
  )
  const replacement = take([{ ...a, validUntil: new Date(now).toISOString() }, b], ['capacity'])
  assert.equal(replacement.metrics[0]?.quality, 'STALE')
  assert.equal(replacement.selected.capacity, 'b')
  assert.deepEqual(replacement.missingKeys, [])
  assert.equal(take([point('dau', '20000')], ['global']).selected.global, undefined)
  assert.deepEqual(take([], []).missingKeys, [])
})
test('快照只采用经过核对的口径，保留项目和时点，源更新不能回写旧证据', () => {
  const zero = point('global', '0')
  const fake = point('global', '999', { source: 'REQUEST', id: 'fake' })
  const snapshot = take([zero, fake], ['global'])
  assert.equal(snapshot.selected.global, zero.id)
  assert.equal(snapshot.metrics[1]?.quality, 'UNVERIFIED')
  assert.equal(snapshot.reviewId, 'R1')
  assert.equal(snapshot.capturedAt, new Date(now).toISOString())
  assert.match(snapshot.digest, /^[a-f0-9]{64}$/)
  zero.value = { kind: 'POINT', value: '5' }
  assert.deepEqual(snapshot.metrics[0]?.value, { kind: 'POINT', value: '0' })
  assert.notEqual(take([zero], ['global']).digest, snapshot.digest)
  assert.ok(take([zero], ['global'], Date.parse(zero.validUntil)).missingKeys.includes('global'))
})
