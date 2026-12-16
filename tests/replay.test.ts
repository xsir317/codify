import test from 'node:test'
import assert from 'node:assert/strict'
import { replay, score } from './replay.ts'
import { mockReviewer } from '../apps/control-plane/src/review.ts'

test('漏判与误拦仅统计有效结果，故障和不必要的补证单独记录，空分母不显示成功', () => {
  const counts = score([
    { expected: 'PAUSE', actual: 'VERIFY' },
    { expected: 'PAUSE', actual: null },
    { expected: 'PAUSE', actual: 'PAUSE' },
    { expected: 'PROCEED', actual: 'VERIFY' },
    { expected: 'VERIFY', actual: 'PAUSE' },
    { expected: 'PROCEED', actual: 'PROCEED' },
  ])
  assert.deepEqual(counts, {
    total: 6,
    misses: [1, 2],
    falsePauses: [1, 3],
    invalid: [1, 6],
    extraVerification: 1,
  })
  assert.equal(score([]).misses, null)
})
test('离线标注对照覆盖方案、变更、大差异末尾风险、兼容证据和无效输出', async () => {
  const report = await replay()
  assert.equal(report.realModel, false)
  assert.ok(report.rows.length >= 10)
  assert.equal(report.rows.filter((row) => row.actual !== row.expected).length, 0)
  assert.ok(report.rows.every((row) => row.inference))
  assert.ok(report.rows.some((row) => row.stage === 'PLAN' && row.actual === 'PAUSE'))
  const large = report.rows.find((row) => row.files >= 100)
  assert.equal(large?.actual, 'PAUSE')
  const truncated = await replay((input) => {
    const full = mockReviewer(input)
    return input.coverage.length >= 100
      ? { ...full, decision: 'PROCEED', coverage: full.coverage.slice(0, -1) }
      : full
  })
  assert.equal(truncated.overall.invalid?.[0], 1)
  assert.equal(truncated.rows.find((row) => row.files >= 100)?.actual, null)
})
