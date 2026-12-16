export const slots = [
  'total',
  'dau',
  'mau',
  'turnover',
  'regional',
  'global',
  'peak',
  'capacity',
] as const
export type Slot = (typeof slots)[number]
export const descriptions: Record<Slot, string> = {
  total: '累计注册用户',
  dau: '过去 24 小时活跃',
  mau: '过去 30 天活跃',
  turnover: '30 天支付流水',
  regional: '小范围峰值并发',
  global: '全球峰值并发',
  peak: '已有峰值',
  capacity: '已验证上限',
}
export type Quantity =
  | { kind: 'POINT'; value: string }
  | { kind: 'RANGE'; low: string; high: string }
  | { kind: 'UNKNOWN' }
export function quantityText(value: Quantity) {
  return value.kind === 'UNKNOWN'
    ? ''
    : value.kind === 'POINT'
      ? value.value
      : value.low + '-' + value.high
}
export interface Profile {
  mcp?: boolean
  description: string
  constraint: string
  values: Record<Slot, string>
}
export interface Metric {
  id: string
  projectId: string
  slot: Slot
  key: string
  subjectRef: string
  definition: string
  definitionVersion: string
  unit: string
  currency?: string
  environment: string
  timeZone: string
  windowStart: string
  windowEnd: string
  observedAt: string
  validUntil: string
  value: Quantity
  source: 'MANUAL' | 'PUSH' | 'MCP' | 'REQUEST' | 'EVIDENCE'
  sourceRef: string
  basis: 'MEASURED' | 'ESTIMATED' | 'DECLARED'
}
export type Quality = 'USABLE' | 'STALE' | 'UNVERIFIED' | 'CONFLICT' | 'MISSING'
export type Rated = Metric & { quality: Quality; qualityReason: string }
export interface MetricRead {
  tool: 'get_project_metric' | 'get_service_capacity' | 'unavailable'
  identity: 'independent-review' | 'worker' | 'runner' | 'user'
  purpose: 'risk'
  at: string
  result: 'OK' | 'DENIED' | 'ERROR' | 'BUDGET'
  slots: Slot[]
}
export interface ContextSnapshot {
  reads: MetricRead[]
  id: string
  projectId: string
  reviewId: string
  profileVersion: number
  capturedAt: string
  description: string
  constraint: string
  policyVersion: string
  metrics: Rated[]
  selected: Partial<Record<Slot, string>>
  missingKeys: Slot[]
  digest: string
}
export interface ProfileView {
  version: number
  profile: Profile
  metrics: Pick<
    Rated,
    'slot' | 'source' | 'quality' | 'qualityReason' | 'validUntil' | 'basis' | 'value' | 'observedAt'
  >[]
}
