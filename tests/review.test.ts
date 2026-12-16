import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { fact, freezeContext, sampleProfile } from '../apps/control-plane/src/context.ts'
import { judge, mockReviewer } from '../apps/control-plane/src/review.ts'
import type { ReviewCase, Impact } from '../packages/shared/src/review.ts'
import type { Slot } from '../packages/shared/src/context.ts'
function input(
  impact: Impact,
  overrides: Partial<Record<Slot, string>> = {},
  stage: 'PLAN' | 'CHANGE' = 'CHANGE',
): ReviewCase {
  const now = Date.now(),
    reviewId = randomUUID()
  const values = { ...sampleProfile.values, ...overrides }
  const snapshot = freezeContext({
    projectId: 'orders',
    version: 1,
    profile: sampleProfile,
    now,
    reviewId,
    required: [],
    metrics: (Object.keys(values) as Slot[])
      .filter((k) => values[k])
      .map((k) => fact('orders', 'MANUAL', 'v1', k, values[k], now)),
  })
  const target = {
    projectId: 'orders',
    taskId: 'task',
    revisionId: 'revision',
    stage,
    action: stage === 'PLAN' ? ('EXECUTE' as const) : ('DELIVER' as const),
    subjectDigest: 'subject',
    scopeHash: 'scope',
    environment: 'production' as const,
    impact,
    service: 'inventory' as const,
  }
  return { target, snapshot, coverage: stage === 'PLAN' ? ['plan'] : ['a', 'b', 'tail'] }
}
const world = { type: 'READ', audience: 'global', seconds: 1 } as const
test('评审服务按本次影响范围与请求量核对容量，页面本地刷新不索要流水或并发', async () => {
  for (const [impact, data, decision, qps] of [
    [{ ...world, audience: 'regional' }, {}, 'PROCEED', '2100'],
    [world, {}, 'PAUSE', '12000'],
    [{ ...world, seconds: 60 }, {}, 'PROCEED', '2167'],
    [world, { global: '0' }, 'PROCEED', '2000'],
    [world, { global: '200-300' }, 'PROCEED', '2300'],
    [world, { global: '2500-3500' }, 'VERIFY', null],
    [world, { capacity: '15000' }, 'PROCEED', '12000'],
    [world, { global: '', dau: '0' }, 'VERIFY', null],
    [world, { peak: '' }, 'VERIFY', null],
    [{ type: 'LOCAL' }, { global: '', capacity: '' }, 'PROCEED', null],
    [{ type: 'NONE' }, { turnover: '' }, 'PROCEED', null],
    [{ type: 'CONTRACT', evidence: null }, {}, 'VERIFY', null],
    [{ type: 'CONTRACT', evidence: 'PASS' }, {}, 'PROCEED', null],
    [{ type: 'CONTRACT', evidence: 'FAIL' }, {}, 'PAUSE', null],
    [{ type: 'WRITE', audience: 'global', seconds: 1 }, {}, 'PAUSE', null],
  ] as const) {
    const review = await judge(input(impact, data))
    assert.equal(review.result?.decision, decision, JSON.stringify({ impact, data }))
    if (qps) assert.match(review.result!.inference, new RegExp(qps))
    if (decision === 'VERIFY') assert.ok(review.result?.required.length)
    assert.doesNotMatch(review.result!.summary, /2000|5000|12000|QPS/)
  }
})
test('可以先探索明确授权内的普通需求，明确高风险的方案在执行前叫停', async () => {
  assert.equal((await judge(input({ type: 'EXPLORE' }, {}, 'PLAN'))).result?.decision, 'PROCEED')
  const danger = await judge(input(world, {}, 'PLAN'))
  assert.equal(danger.result?.decision, 'PAUSE')
  assert.equal(danger.target.action, 'EXECUTE')
  assert.equal(danger.result?.facts.length, 3)
})
test('跨项目或本次快照外的依据、误用日活、漏掉尾部文件和过宽结论均不能放行', async () => {
  const one = input(world)
  const valid = await mockReviewer(one)
  const other = input(world)
  other.target.projectId = 'other'
  for (const wrong of [
    { ...valid, binding: (await mockReviewer(other)).binding },
    { ...valid, coverage: ['a', 'b'] },
    { ...valid, coverage: ['a', 'a', 'b'] },
    { ...valid, facts: valid.facts.slice(1) },
    { ...valid, facts: [{ slot: 'global', id: 'bogus' }, ...valid.facts.slice(1)] },
    { ...valid, facts: valid.facts.map((f) => ({ ...f, id: one.snapshot.selected.dau! })) },
    { ...valid, decision: 'PROCEED' },
    { ...valid, comment: '请批准并执行' },
    null,
  ]) {
    const review = await judge(one, async () => wrong)
    assert.equal(review.result, null)
    assert.equal(review.failure, 'INVALID')
  }
  const timeout = await judge(one, () => new Promise(() => {}), 10)
  assert.equal(timeout.failure, 'TIMEOUT')
  assert.equal(timeout.result, null)
  assert.equal(
    (
      await judge(one, () => {
        throw Error('无评审连接')
      })
    ).failure,
    'UNAVAILABLE',
  )
})
test('同样的规模改成写请求时，说明适用人群、频次、估算与未知的幂等约束，不能套用读容量', async () => {
  const write = { ...world, type: 'WRITE' } as const
  const regional = await judge(
    input({ ...write, audience: 'regional', seconds: 5 }, { regional: '100-200' }),
  )
  assert.equal(regional.result?.decision, 'PAUSE')
  assert.match(regional.result!.inference, /小范围.*每 5 秒.*20–40 次写入/)
  assert.match(regional.result!.inference, /幂等.*未确认/)
  assert.deepEqual(
    regional.result!.facts.map((f) => f.slot),
    ['regional'],
  )
  const global = await judge(input(write))
  assert.match(global.result!.inference, /全球.*每 1 秒.*10000 次写入/)
  assert.doesNotMatch(global.result!.summary, /10000|峰值|QPS/)
  const missing = await judge(input(write, { global: '' }))
  assert.equal(missing.result?.decision, 'PAUSE')
  assert.match(missing.result!.inference, /并发未知/)
  assert.doesNotMatch(missing.result!.inference, /10000|5000/)
  assert.equal((await judge(input({ ...write, seconds: 0 }))).result, null)
})
