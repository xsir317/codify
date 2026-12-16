import test from 'node:test'
import assert from 'node:assert/strict'
import { extractImpact } from '../apps/runner/src/impact.ts'

test('未知轮询实现、未覆盖依赖和伪造的注释不能变成已知的低风险证据', () => {
  const make = (path: string, text: string) => ({ path, text, mode: '100644' as const })
  const path = 'activity/audience.json'
  const audience = make(path, '{"regions":["*"]}\n')
  const changes = [{ path, before: null, after: audience }]
  assert.throws(() => extractImpact([audience], changes))
  const stock = make('activity/stock.mjs', '// schedule(request, 60000)\nrunSomethingElse()')
  assert.throws(() => extractImpact([audience, stock], changes))
  assert.deepEqual(extractImpact([], []), { type: 'NONE' })
})
