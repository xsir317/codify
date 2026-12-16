import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'
import { compileScope } from '../packages/shared/src/scope.ts'
import { prepare } from '../apps/runner/src/prepare.ts'
import { diagnose } from '../apps/runner/sandbox/diagnose.ts'

test('整仓提供固定版本的独立历史，目录快照仅含获准路径，基线与工作区同口径', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-work-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'original')
  const fixture = createFixture(repo)
  const query = { read: ['**'], write: [] }
  const grants = { read: ['**'], write: [], history: true }
  const full = compileScope(grants, query)
  const directory = join(root, 'work')
  const baseline = prepare(repo, directory, fixture.head, full)
  assert.ok(existsSync(join(directory, 'activity/page/style.css')))
  assert.ok(!existsSync(join(directory, 'activity/style.css')))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
  assert.equal(git('rev-parse', 'HEAD'), fixture.head)
  assert.equal(git('remote'), '')
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('rev-list', '--count', 'HEAD'), '3')
  assert.equal(git('show', fixture.before + ':pricing/retired.txt'), 'SAMPLE-HISTORY-ONLY')
  assert.equal(existsSync(join(directory, '.git/objects/info/alternates')), false)
  assert.equal(diagnose(directory).commit, fixture.regression)
  const limited = compileScope({ ...grants, read: ['activity/**'] }, query)
  const narrow = join(root, 'limited')
  const trimmed = prepare(repo, narrow, fixture.head, limited)
  assert.deepEqual(readdirSync(narrow), ['activity'])
  assert.deepEqual(
    trimmed,
    baseline.filter((f) => f.path.startsWith('activity/')),
  )
  assert.equal(diagnose(narrow).commit, null)
  const current = join(root, 'current')
  assert.deepEqual(
    prepare(repo, current, fixture.head, compileScope({ ...grants, history: false }, query)),
    baseline,
  )
  assert.equal(existsSync(join(current, '.git')), false)
  assert.equal(existsSync(join(current, 'pricing/retired.txt')), false)
  assert.throws(
    () => prepare(repo, join(root, 'invalid'), fixture.head, { ...limited, historyMode: 'full' }),
    /历史/,
  )
  assert.throws(() => prepare(repo, join(root, 'stale'), 'a'.repeat(40), limited))
  assert.throws(() => prepare(repo, join(root, 'moving'), 'main', full))
  assert.throws(() => prepare(repo, directory, fixture.head, full))
})
