import { randomUUID } from 'node:crypto'
import { digest } from '../../../packages/shared/src/sign.ts'
import {
  slots,
  type Slot,
  type ContextSnapshot,
  type Metric,
  type Profile,
  type Quantity,
  type Rated,
} from '../../../packages/shared/src/context.ts'

const day = 86400000
export const sampleProfile: Profile = {
  description: '订单中心 · 活动页与下单共用库存服务，库存服务负责人为 Dave。',
  constraint: '库存读取与下单峰值重叠，已有峰值不含活动流量。保留旧版客户端依赖的库存字段。',
  values: {
    total: '10000000-20000000',
    dau: '1200000',
    mau: '5000000',
    turnover: '',
    regional: '100',
    global: '10000',
    peak: '2000',
    capacity: '5000',
  },
}
// In this demo a slot defines a fixed measurement contract for all sources.
const catalog: Record<Slot, [string, string, string, string, number]> = {
  total: ['users.total', 'accounts', '人', '累计去重注册账号，截至窗口结束', 1],
  dau: ['users.dau', 'accounts', '人', '滚动 24 小时去重活跃账号', 1],
  mau: ['users.mau', 'accounts', '人', '滚动 30 天去重活跃账号', 30],
  turnover: ['payments.turnover', 'payments', '元', '滚动 30 天支付成功总额，未扣退款', 30],
  regional: ['audience.peak_concurrent', 'campaign:NZ+PT', '人', '活动峰值同时在线访客，按设备去重', 1],
  global: ['audience.peak_concurrent', 'campaign:world', '人', '活动峰值同时在线访客，按设备去重', 1],
  peak: ['service.read_qps', 'inventory', 'QPS', '库存读与下单共用服务，当前请求组合峰值，不含活动', 1],
  capacity: [
    'service.verified_qps',
    'inventory',
    'QPS',
    '同一库存读与下单请求组合，压测通过的总上限',
    1,
  ],
}

function minorUnits(text: string) {
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'))
}
export function parseQuantity(input: string, money = false): Quantity {
  if (!input.trim()) return { kind: 'UNKNOWN' }
  const parts = input.trim().split(/\s*-\s*/)
  const pattern = money ? /^(0|[1-9]\d{0,15})(\.\d{1,2})?$/ : /^(0|[1-9]\d{0,12})$/
  if (parts.length > 2 || !parts.every((s) => pattern.test(s))) throw new Error('请使用非负数字或区间')
  const [low, high] = parts
  if (!high) return { kind: 'POINT', value: low! }
  if (minorUnits(low!) > minorUnits(high)) throw new Error('区间下界不能高于上界')
  return { kind: 'RANGE', low: low!, high }
}
export function fact(
  projectId: string,
  source: Metric['source'],
  sourceRef: string,
  slot: Slot,
  text: string,
  at: number,
): Metric {
  const [key, subjectRef, unit, definition, days] = catalog[slot]
  const iso = (offset: number) => new Date(at + day * offset).toISOString()
  return {
    id: digest({ projectId, source, sourceRef, slot }),
    projectId,
    slot,
    key,
    subjectRef,
    unit,
    definition,
    definitionVersion: 'v1',
    ...(slot === 'turnover' ? { currency: 'CNY' } : {}),
    environment: 'production',
    timeZone: 'Asia/Shanghai',
    windowStart: iso(-days),
    windowEnd: iso(0),
    observedAt: iso(0),
    validUntil: iso(30),
    value: parseQuantity(text, slot === 'turnover'),
    source,
    sourceRef,
    basis: slot === 'regional' || slot === 'global' ? 'ESTIMATED' : 'MEASURED',
  }
}
function rate(metric: Metric, now: number): Rated {
  const { source, slot } = metric
  const reason = (quality: Rated['quality'], qualityReason: string) => ({
    ...metric,
    quality,
    qualityReason,
  })
  const [key, subject, unit, definition, days] = catalog[slot]
  if (metric.value.kind === 'UNKNOWN') return reason('MISSING', '未提供')
  if (source === 'REQUEST' || metric.basis === 'DECLARED') return reason('UNVERIFIED', '未经确认的自述')
  if (metric.environment !== 'production') return reason('UNVERIFIED', '环境不匹配')
  if (
    metric.subjectRef !== subject ||
    metric.key !== key ||
    metric.unit !== unit ||
    metric.definition !== definition ||
    metric.definitionVersion !== 'v1' ||
    metric.timeZone !== 'Asia/Shanghai' ||
    (slot === 'turnover' && metric.currency !== 'CNY')
  )
    return reason('UNVERIFIED', '统计对象、定义或单位不匹配')
  const observed = Date.parse(metric.observedAt),
    end = Date.parse(metric.windowEnd),
    until = Date.parse(metric.validUntil)
  if (
    !(
      end - Date.parse(metric.windowStart) === days * day &&
      end <= observed &&
      observed <= now &&
      until <= observed + 30 * day
    )
  )
    return reason('UNVERIFIED', '采集时间或统计周期不符')
  if (until <= now) return reason('STALE', '已过有效期')
  return reason('USABLE', metric.basis === 'ESTIMATED' ? '项目估算' : '项目实测')
}

interface Capture {
  reads?: ContextSnapshot['reads']
  projectId: string
  reviewId: string
  profile: Profile
  version: number
  metrics: Metric[]
  required: Slot[]
  now: number
}
export function freezeContext(input: Capture): ContextSnapshot {
  const { projectId, reviewId, profile, version, required, now } = input
  const metrics = input.metrics
    .filter((m) => m.projectId === projectId)
    .map((m) => rate(structuredClone(m), now))
  const selected: ContextSnapshot['selected'] = {}
  for (const slot of slots) {
    const candidates = metrics.filter((m) => m.slot === slot && m.quality === 'USABLE')
    if (!candidates.length) continue
    if (new Set(candidates.map((m) => digest(m.value))).size > 1) {
      for (const m of candidates) {
        m.quality = 'CONFLICT'
        m.qualityReason = '同口径来源数值不一致'
      }
      continue
    }
    selected[slot] = candidates[0]!.id
  }
  const data = {
    projectId,
    reviewId,
    profileVersion: version,
    capturedAt: new Date(now).toISOString(),
    description: profile.description,
    constraint: profile.constraint,
    policyVersion: 'sample-v1',
    reads: structuredClone(input.reads ?? []),
    metrics,
    selected,
    missingKeys: required.filter((k) => !selected[k]),
  }
  return { id: randomUUID(), ...data, digest: digest(data) }
}
