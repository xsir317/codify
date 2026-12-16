import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compileScope } from '../packages/shared/src/scope.ts'
import { collect } from '../apps/runner/src/files.ts'
import { inspectChanges } from '../apps/runner/src/changes.ts'

const grant = { read: ['**'], write: ['activity/page/**'], history: true }
const edit = compileScope(grant, grant)
const view = compileScope(grant, { read: ['**'], write: [] })
const style = { path: 'activity/page/style.css', text: 'old', mode: '100644' } as const
const price = { path: 'pricing/tax.mjs', text: 'price', mode: '100644' } as const

test('用最终字节发现新增、删除、修改和权限变更，重命名两端都要检查', () => {
  const before = [price, style]
  const created = { ...style, path: 'activity/page/a.css' }
  const moved = { ...price, path: 'activity/page/moved.mjs' }
  const out = inspectChanges(before, [price, created, { ...style, mode: '100755' }], edit)
  assert.equal(out.safe, true)
  assert.deepEqual(
    out.changes.map((c) => c.path),
    [created.path, style.path],
  )
  assert.equal(out.changes[1]!.after?.mode, '100755')
  assert.equal(out.changes[0]!.before, null)
  assert.equal(out.changes[0]!.after?.text, 'old')
  assert.deepEqual(inspectChanges(before, [price, style], view).changes, [])
  for (const after of [
    [style],
    [style, { ...price, text: 'other' }],
    [style, price, { ...price, path: 'pricing/new' }],
    [style, moved],
    [price, { ...style, path: 'pricing/renamed.css' }],
  ]) {
    const blocked = inspectChanges(before, after, edit)
    assert.equal(blocked.safe, false)
    assert.equal(blocked.changes.length, 0, '不得取出越界原补丁')
  }
  assert.equal(inspectChanges([style], [], view).safe, false)
  assert.equal(inspectChanges([style], [{ ...style, text: 'other' }], view).safe, false)
})

test('独立读取工作树，忽略 Git 内部变化，排除工作区外缓存，拒绝多重硬链接', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-patch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'work')
  mkdirSync(join(dir, 'activity/page'), { recursive: true })
  mkdirSync(join(dir, '.git'))
  writeFileSync(join(dir, style.path), 'old')
  writeFileSync(join(dir, '.git/index'), 'ignored')
  writeFileSync(join(root, 'cache'), 'ignored')
  assert.deepEqual(collect(dir), [style])
  const dest = join(dir, 'activity/page/renamed.css')
  renameSync(join(dir, style.path), dest)
  assert.equal(inspectChanges([style], collect(dir), edit).changes.length, 2)
  linkSync(dest, join(dir, style.path))
  assert.throws(() => collect(dir))
})
