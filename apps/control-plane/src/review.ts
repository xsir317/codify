import { isDeepStrictEqual } from 'node:util'
import { digest } from '../../../packages/shared/src/sign.ts'
import type { Slot, Rated } from '../../../packages/shared/src/context.ts'
import type {
  Finding,
  Impact,
  ReviewCase,
  Review,
  FailureCode,
} from '../../../packages/shared/src/review.ts'

export function needed(impact: Impact): Slot[] {
  if (impact.type === 'READ') return [impact.audience, 'peak', 'capacity']
  if (impact.type === 'WRITE') return [impact.audience]
  return []
}
function selected(input: ReviewCase, slot: Slot) {
  const { snapshot } = input
  const id = snapshot.selected[slot]
  return snapshot.metrics.find(
    (m) =>
      m.id === id && m.slot === slot && m.projectId === snapshot.projectId && m.quality === 'USABLE',
  )
}
function bounds(metric: Rated): [number, number] {
  const value = metric.value
  if (value.kind === 'UNKNOWN') throw new Error('指标未知')
  if (value.kind === 'POINT') return [Number(value.value), Number(value.value)]
  return [Number(value.low), Number(value.high)]
}
const evidenceNames: Partial<Record<Slot, string>> = {
  regional: '小范围峰值并发',
  global: '全球峰值并发',
  peak: '服务已有峰值',
  capacity: '同一请求组合下的已验证上限',
}
function evaluate(input: ReviewCase): Finding {
  const {
    target: { impact },
  } = input
  const metrics = needed(impact).map((k) => selected(input, k))
  const facts = metrics.flatMap((m) => (m ? [{ slot: m.slot, id: m.id }] : []))
  const finding = (
    decision: Finding['decision'],
    summary: string,
    inference = summary,
    required: string[] = [],
  ): Finding => ({ decision, summary, inference, required, facts })
  if (impact.type === 'CONTRACT') {
    if (!impact.evidence)
      return finding(
        'VERIFY',
        '需要验证旧版客户端的库存展示。',
        '改动涉及响应字段，现有检查只覆盖新版。',
        ['请测试人员核对 v1 客户端的库存字段与按钮状态'],
      )
    return impact.evidence === 'PASS'
      ? finding('PROCEED', '已确认旧版库存展示兼容。')
      : finding('PAUSE', '旧版客户端的库存功能受损，需要技术复核。')
  }
  if (impact.type === 'EXPLORE')
    return finding('PROCEED', '可以先在获准范围内探索，产出后按实际改动重评。')
  if (impact.type === 'LOCAL') return finding('PROCEED', '仅刷新本地数据，没有新增远程请求。')
  if (impact.type === 'NONE') return finding('PROCEED', '未发现影响现有服务的技术风险。')
  if (
    (impact.type !== 'READ' && impact.type !== 'WRITE') ||
    !Number.isSafeInteger(impact.seconds) ||
    impact.seconds < 1
  )
    throw new Error('刷新间隔无效')
  const label = (low: number, high: number) => (low === high ? String(low) : low + '–' + high)
  if (impact.type === 'WRITE') {
    const scope = impact.audience === 'regional' ? '小范围' : '全球'
    const metric = metrics[0]
    let estimate = '并发未知，无法估算每秒写入次数。'
    if (metric) {
      const [low, high] = bounds(metric)
      const rate = label(Math.ceil(low / impact.seconds), Math.ceil(high / impact.seconds))
      estimate = '按峰值并发 ' + label(low, high) + ' 人均匀分布估算，每秒新增约 ' + rate + ' 次写入。'
    }
    return finding(
      'PAUSE',
      '重复写入可能影响业务数据完整性，需要技术复核。',
      scope +
        '活动每人每 ' +
        impact.seconds +
        ' 秒写一次共享库存。' +
        estimate +
        '写入幂等性和冲突处理尚未确认，读容量不能证明写入安全。',
    )
  }
  const [audience, peak, capacity] = metrics
  if (!audience || !peak || !capacity) {
    const missing = needed(impact)
      .filter((slot) => !selected(input, slot))
      .map((k) => evidenceNames[k]!)
    return finding(
      'VERIFY',
      '需要补齐库存请求的负载依据。',
      '缺少适用的并发或承载数据，无法判断是否影响正常下单。',
      missing,
    )
  }
  const [min, max] = bounds(audience)
  const [baseLow, baseHigh] = bounds(peak)
  const [capLow, capHigh] = bounds(capacity)
  const extraLow = Math.ceil(min / impact.seconds),
    extraHigh = Math.ceil(max / impact.seconds)
  const low = baseLow + extraLow,
    high = baseHigh + extraHigh
  const math =
    '按峰值重叠、刷新均匀分布估算，' +
    label(min, max) +
    ' 人每 ' +
    impact.seconds +
    ' 秒请求一次。已有 ' +
    label(baseLow, baseHigh) +
    ' + 新增 ' +
    label(extraLow, extraHigh) +
    ' = ' +
    label(low, high) +
    ' QPS，已验证上限 ' +
    label(capLow, capHigh) +
    ' QPS。'
  if (low > capHigh) return finding('PAUSE', '库存请求可能挤占下单容量，需要技术复核。', math)
  if (high > capLow)
    return finding('VERIFY', '请求量估计跨过承载边界，需补充较精确的依据。', math, [
      '请缩小峰值并发或容量的估算区间',
    ])
  return finding('PROCEED', '预计请求量在已验证的承载范围内。', math)
}

function binding({ target, snapshot }: ReviewCase) {
  return digest({ target, snapshotId: snapshot.id, snapshotDigest: snapshot.digest })
}
function expected(input: ReviewCase, finding: Finding) {
  return {
    binding: binding(input),
    decision: finding.decision,
    facts: finding.facts,
    coverage: input.coverage,
  }
}
// The sample adapter has no execution credentials. The controller accepts only
// the finite, fully verifiable responses supported by these synthetic cases.
export function mockReviewer(input: ReviewCase) {
  return expected(input, evaluate(input))
}
export type Reviewer = (input: ReviewCase) => unknown
export async function judge(
  input: ReviewCase,
  reviewer: Reviewer = mockReviewer,
  timeoutMs = 1000,
): Promise<Review> {
  const { target, snapshot, coverage } = input
  const { id, digest: hash, ...data } = snapshot
  const base = {
    id: snapshot.reviewId,
    target,
    createdAt: new Date().toISOString(),
    snapshotId: id,
    snapshotDigest: hash,
    profileVersion: snapshot.profileVersion,
    policyVersion: snapshot.policyVersion,
    reviewerVersion: 'mock-review-v1',
    coverage,
    binding: binding(input),
  }
  const fail = (failure: FailureCode): Review => ({ ...base, failure, result: null, validUntil: null })
  if (
    snapshot.projectId !== target.projectId ||
    digest(data) !== hash ||
    !coverage.length ||
    new Set(coverage).size !== coverage.length
  )
    return fail('INVALID')
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = Symbol()
  let candidate: unknown
  try {
    candidate = await Promise.race([
      Promise.resolve().then(() => reviewer(structuredClone(input))),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(timedOut), timeoutMs)
      }),
    ])
  } catch {
    return fail('UNAVAILABLE')
  } finally {
    clearTimeout(timer)
  }
  if (candidate === timedOut) return fail('TIMEOUT')
  try {
    const result = evaluate(input)
    if (!isDeepStrictEqual(candidate, expected(input, result))) return fail('INVALID')
    const expiry = Math.min(
      ...result.facts.map(({ slot }) => Date.parse(selected(input, slot)!.validUntil)),
    )
    if (expiry <= Date.now()) return fail('INVALID')
    return {
      ...base,
      failure: null,
      result,
      validUntil: Number.isFinite(expiry) ? new Date(expiry).toISOString() : null,
    }
  } catch {
    return fail('INVALID')
  }
}
