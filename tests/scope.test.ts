import assert from 'node:assert/strict'
import test from 'node:test'
import { compileScope, readable, writable, safePath } from '../packages/shared/src/scope.ts'

const grants = { read: ['**'], write: ['activity/**'], history: true }
const query = { read: ['**'], write: [] }
test('整仓与历史权缺一不可，拒绝优先于所有授权，读历史不能扩大写权限', () => {
  const full = compileScope(grants, query)
  assert.equal(full.historyMode, 'full')
  assert.equal(full.workspaceMode, 'readonly')
  assert.equal(readable(full, '.github/CODEOWNERS'), true)
  assert.equal(writable(full, 'activity/style.css'), false)
  const page = compileScope(grants, { read: ['**'], write: ['activity/page/**'] })
  assert.equal(page.historyMode, 'full')
  assert.equal(page.workspaceMode, 'write_isolated')
  assert.equal(writable(page, 'activity/page/style.css'), true)
  assert.equal(writable(page, 'activity/stock.mjs'), false)
  assert.equal(writable(page, 'pricing/discount.mjs'), false)
  for (const g of [
    { ...grants, read: ['activity/**'] },
    { ...grants, history: false },
    { ...grants, denyRead: ['pricing/**'] },
  ]) {
    assert.equal(compileScope(g, query).historyMode, 'snapshot')
  }
  const limited = compileScope(
    { ...grants, denyRead: ['pricing/**'], denyWrite: ['activity/page/**'] },
    { read: ['**'], write: ['activity/page/**'] },
  )
  assert.equal(readable(limited, 'pricing/discount.mjs'), false)
  assert.equal(writable(limited, 'activity/page/style.css'), false)
  assert.equal(limited.workspaceMode, 'readonly')
  const none = compileScope({ ...grants, read: [] }, query)
  assert.equal(readable(none, 'activity/page/style.css'), false)
  assert.equal(none.historyMode, 'snapshot')
})

test('不接受含糊的路径、越界路径或无法落实的目录规则', () => {
  for (const path of [
    '',
    '../a',
    '/a',
    'a/.git/config',
    'a/.GIT/b',
    'a/./b',
    'x\\y',
    'x//z',
    'C:/a',
    'x\u0000y',
    'b/.. ',
    'x/a:stream',
    'aux.txt',
  ])
    assert.equal(safePath(path), false, path)
  for (const glob of ['../a/**', '**/file', 'activity/*.ts', 'activity/', '/activity/**']) {
    assert.throws(() => compileScope({ ...grants, read: [glob] }, query))
  }
  assert.throws(
    () =>
      compileScope(
        { ...grants, denyWrite: ['activity/page/**'] },
        { read: ['**'], write: ['activity/**'] },
      ),
    /目录/,
  )
})
