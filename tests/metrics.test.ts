import test from 'node:test'
import assert from 'node:assert/strict'
import { metricReader } from '../apps/control-plane/src/metric-reader.ts'
const grant = {
  projectId: 'orders',
  reviewId: 'r1',
  required: ['global', 'capacity', 'peak'] as const,
  enabled: true,
  now: Date.now(),
}
const request = {
  projectId: 'orders',
  reviewId: 'r1',
  purpose: 'risk',
  window: 'rolling-day',
  tool: 'get_project_metric',
  key: 'global',
}
test('只读汇总查询只给独立评审，限定当前项目、评审目标、指标、窗口和调用数量', async () => {
  const reader = metricReader('independent-review', grant)
  const first = await reader.query(request)
  assert.equal(first[0]?.source, 'MCP')
  assert.equal(first[0]?.slot, 'global')
  const second = await reader.query({
    projectId: 'orders',
    reviewId: 'r1',
    purpose: 'risk',
    tool: 'get_service_capacity',
    service: 'inventory',
    environment: 'production',
    operation: 'read',
  })
  assert.deepEqual(
    second.map((m) => m.slot),
    ['peak', 'capacity'],
  )
  assert.deepEqual(await reader.query(request), [])
  assert.deepEqual(
    reader.reads.map((r) => r.result),
    ['OK', 'OK', 'BUDGET'],
  )
  const broken = metricReader('independent-review', grant, () => {
    throw Error('故障，不能外显连接信息')
  })
  assert.deepEqual(await broken.query(request), [])
  assert.equal(broken.reads[0]?.result, 'ERROR')
  assert.doesNotMatch(JSON.stringify(broken.reads), /连接信息/)
})
test('越界、明细、写入和 SQL 全部在调用数据源前被拒绝，审计不留原查询内容', async () => {
  let calls = 0
  for (const [actor, enabled, bad] of [
    ['worker', true, {}],
    ['runner', true, {}],
    ['user', true, {}],
    ['independent-review', false, {}],
    ...[
      { key: 'account.detail' },
      { projectId: 'other' },
      { reviewId: 'other' },
      { purpose: 'work' },
      { window: 'raw' },
      { tool: 'update' },
      { key: 'regional' },
      { sql: 'select address' },
    ].map((body) => ['independent-review', true, body] as const),
  ] as const) {
    const reader = metricReader(actor, { ...grant, enabled }, () => {
      calls++
      return ''
    })
    assert.deepEqual(await reader.query({ ...request, ...bad }), [])
    assert.equal(reader.reads[0]?.result, 'DENIED')
    assert.doesNotMatch(JSON.stringify(reader.reads), /account.detail|select address/)
  }
  assert.equal(calls, 0)
})
