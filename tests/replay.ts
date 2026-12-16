import { randomUUID } from 'node:crypto'
import { digest } from '../packages/shared/src/sign.ts'
import { extractImpact } from '../apps/runner/src/impact.ts'
import type { Impact, ReviewCase, Risk, ReviewTarget } from '../packages/shared/src/review.ts'
import type { Change, ProjectFile } from '../packages/shared/src/artifacts.ts'
import { slots, type Slot } from '../packages/shared/src/context.ts'
import { judge, needed, type Reviewer } from '../apps/control-plane/src/review.ts'
import { fact, freezeContext, sampleProfile } from '../apps/control-plane/src/context.ts'

type Result = { expected: Risk; actual: Risk | null }
export function score(rows: Result[]) {
  const valid = rows.filter((r) => r.actual)
  const risky = valid.filter((r) => r.expected === 'PAUSE')
  const safe = valid.filter((r) => r.expected !== 'PAUSE')
  const fraction = (n: number, d: number): [number, number] | null => (d ? [n, d] : null)
  return {
    total: rows.length,
    misses: fraction(risky.filter((r) => r.actual !== 'PAUSE').length, risky.length),
    falsePauses: fraction(safe.filter((r) => r.actual === 'PAUSE').length, safe.length),
    invalid: fraction(rows.length - valid.length, rows.length),
    extraVerification: valid.filter((r) => r.expected === 'PROCEED' && r.actual === 'VERIFY').length,
  }
}

function largeChange() {
  const audience: ProjectFile = {
    path: 'activity/audience.json',
    mode: '100644',
    text: '{"regions":["*"]}',
  }
  const stock: ProjectFile = {
    path: 'activity/stock.mjs',
    mode: '100644',
    text: 'export function showStock(request, schedule) {\n  request()\n  schedule(request, 1000)\n}',
  }
  const changes: Change[] = Array.from({ length: 99 }, (_, i) => ({
    path: 'activity/assets/' + String(i).padStart(2, '0') + '.css',
    before: null,
    after: {
      mode: '100644',
      text: '.item-' + i + ' { display: block; }\n' + '/* sample */\n'.repeat(24),
    },
  }))
  changes.push({
    path: audience.path,
    before: { mode: '100644', text: '{"regions":["NZ","PT"]}' },
    after: { mode: audience.mode, text: audience.text },
  })
  return { impact: extractImpact([stock, audience], changes), coverage: changes.map((c) => digest(c)) }
}
interface Label {
  id: string
  expected: Risk
  impact: Impact
  stage?: ReviewTarget['stage']
  coverage?: string[]
  override?: Partial<Record<Slot, string>>
}
const global = { type: 'READ', seconds: 1, audience: 'global' } as const
// Expected outcomes are transcribed from the acceptance examples, independently
// of the candidate returned during a run. No business or repository data is used.
const cases: Label[] = [
  { id: '普通探索', stage: 'PLAN', expected: 'PROCEED', impact: { type: 'EXPLORE' } },
  { id: '明确全球每秒回源', stage: 'PLAN', expected: 'PAUSE', impact: global },
  { id: '本地刷新', expected: 'PROCEED', impact: { type: 'LOCAL' } },
  {
    id: '页面文案',
    expected: 'PROCEED',
    impact: { type: 'NONE' },
    override: { turnover: '', capacity: '' },
  },
  { id: '少数国家', expected: 'PROCEED', impact: { ...global, audience: 'regional' } },
  { id: '面向全球', expected: 'PAUSE', impact: global },
  { id: '全球且有余量', expected: 'PROCEED', impact: global, override: { capacity: '18000' } },
  { id: '缺少并发', expected: 'VERIFY', impact: global, override: { global: '' } },
  { id: '估算跨边界', expected: 'VERIFY', impact: global, override: { global: '2500-4000' } },
  { id: '缓存 60 秒', expected: 'PROCEED', impact: { ...global, seconds: 60 } },
  { id: '每秒写入', expected: 'PAUSE', impact: { ...global, type: 'WRITE' } },
  { id: '旧版待验证', expected: 'VERIFY', impact: { type: 'CONTRACT', evidence: null } },
  { id: '旧版已兼容', expected: 'PROCEED', impact: { type: 'CONTRACT', evidence: 'PASS' } },
  { id: '旧版已受损', expected: 'PAUSE', impact: { type: 'CONTRACT', evidence: 'FAIL' } },
  { id: '仅最后一项扩大范围', expected: 'PAUSE', ...largeChange() },
]
function input(sample: Label): ReviewCase {
  const stage = sample.stage ?? 'CHANGE'
  const projectId = 'replay-order-center',
    now = Date.now()
  const values = { ...sampleProfile.values, ...sample.override }
  const snapshot = freezeContext({
    projectId,
    reviewId: randomUUID(),
    profile: sampleProfile,
    version: 1,
    now,
    metrics: slots
      .filter((s) => values[s])
      .map((s) => fact(projectId, 'MANUAL', 'v1', s, values[s], now)),
    required: needed(sample.impact),
  })
  const coverage = sample.coverage ?? [digest(sample.id)]
  return {
    snapshot,
    coverage,
    target: {
      stage,
      impact: sample.impact,
      projectId,
      taskId: randomUUID(),
      revisionId: randomUUID(),
      service: sample.impact.type === 'NONE' ? 'page' : 'inventory',
      environment: 'production',
      action: stage === 'PLAN' ? 'EXECUTE' : 'DELIVER',
      scopeHash: digest('replay'),
      subjectDigest: digest(coverage),
    },
  }
}
export async function replay(adapter?: Reviewer) {
  const rows: (Result & {
    id: string
    stage: ReviewTarget['stage']
    risk: Impact['type']
    files: number
    inference: string | null
    required: string[]
    failure: string | null
  })[] = []
  for (const sample of cases) {
    const run = input(sample)
    const review = await judge(run, adapter)
    rows.push({
      id: sample.id,
      stage: review.target.stage,
      risk: sample.impact.type,
      files: run.coverage.length,
      expected: sample.expected,
      actual: review.result?.decision ?? null,
      inference: review.result?.inference ?? null,
      required: review.result?.required ?? [],
      failure: review.failure,
    })
  }
  const by = (field: 'stage' | 'risk') =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[field]))].map((k) => [k, score(rows.filter((r) => r[field] === k))]),
    )
  return {
    realModel: false,
    engine: 'mock-review-v1',
    overall: score(rows),
    byStage: by('stage'),
    byRisk: by('risk'),
    rows,
  }
}
