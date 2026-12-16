import { sampleHead } from '../packages/shared/src/assets.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'

test('生成可重放的真实历史，能分辨轮询回归、基线和已删除的标记', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify sample-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fixture = createFixture(join(root, 'one'))
  const copy = createFixture(join(root, 'two'))
  assert.deepEqual(fixture, copy)
  assert.equal(fixture.head, sampleHead)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', join(root, 'one'), ...args], { encoding: 'utf8' }).trim()
  const { before, regression, head, file, line } = fixture
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('rev-parse', regression + '^'), before)
  assert.notEqual(head, regression)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('remote'), '')
  assert.match(git('show', head + ':activity/page/index.html'), /库存/)
  assert.match(git('ls-tree', '--name-only', 'HEAD'), /pricing/)
  assert.match(git('show', before + ':pricing/retired.txt'), /SAMPLE-HISTORY-ONLY/)
  assert.doesNotMatch(git('ls-tree', '-r', '--name-only', 'HEAD'), /retired.txt/)
  assert.equal(git('blame', '--porcelain', '-L', line + ',+1', '--', file).split(' ')[0], regression)

  // Execute only the known synthetic module with a recording timer, never real requests.
  async function scheduledAt(rev: string) {
    const src = git('show', rev + ':' + file)
    const mod = await import('data:text/javascript,' + encodeURIComponent(src))
    const delays: number[] = []
    mod.showStock(
      () => {},
      (_: unknown, ms: number) => delays.push(ms),
    )
    return delays
  }
  assert.deepEqual(await scheduledAt(before), [])
  assert.deepEqual(await scheduledAt(regression), [1000])
  assert.deepEqual(await scheduledAt(head), [1000])
})

test('样本生成器拒绝覆盖已有目录', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-existing-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.throws(() => createFixture(root), { code: 'EEXIST' })
})
