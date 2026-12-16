import type { ProjectFile, Change } from '../../../packages/shared/src/artifacts.ts'
import type { Impact } from '../../../packages/shared/src/review.ts'

// Parse only the bounded sample. Never evaluate source on the runner.
export function extractImpact(files: ProjectFile[], changes: Change[]): Impact {
  const touches = (path: string) => changes.some((c) => c.path === path)
  const lookup = (path: string) => files.find((f) => f.path === path)?.text
  if (touches('activity/stock-label.mjs')) return { type: 'CONTRACT', evidence: null }
  if (!touches('activity/audience.json') && !touches('activity/stock.mjs')) return { type: 'NONE' }
  const config = lookup('activity/audience.json')?.trim()
  const audience =
    config === '{"regions":["*"]}' ? 'global' : config === '{"regions":["NZ","PT"]}' ? 'regional' : null
  const code = lookup('activity/stock.mjs')?.trim()
  if (!audience || !code) throw new Error('库存依赖不完整')
  if (code === 'export function showStock(current, schedule) {\n  schedule(() => current, 1000)\n}')
    return { type: 'LOCAL' }
  if (
    code ===
    'export function showStock(request, schedule) {\n  let cached\n  const refresh = () => { cached = request() }\n  refresh()\n  schedule(refresh, 60000)\n  return () => cached\n}'
  )
    return { type: 'READ', audience, seconds: 60 }
  if (
    /^export function showStock\(request, schedule\) \{\n  request\(\)\n  schedule\((?:request|\(\) => request\(\)), 1000\)\n\}$/.test(
      code,
    )
  )
    return { type: 'READ', audience, seconds: 1 }
  throw new Error('样本无法验证请求方式')
}
