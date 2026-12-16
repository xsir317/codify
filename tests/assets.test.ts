import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'
import { readAssets } from '../apps/runner/src/assets.ts'
import { propose } from '../apps/control-plane/src/assets.ts'

test('固定仓库和提交只取浅层目录与 CODEOWNERS，来源错误不读取', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const node = { repo, fixture, projectId: 'sample' }
  const job = {
    id: 'id',
    projectId: 'sample',
    baseCommitSha: fixture.head,
    repository: 'registered-sample',
  }
  const data = readAssets(node, job)
  assert.deepEqual(data, {
    directories: ['.github', 'activity', 'pricing'],
    owners: '/activity/ @design\n/pricing/ @pricing',
  })
  for (const bad of [
    { projectId: 'other' },
    { repository: 'other' },
    { baseCommitSha: fixture.before },
  ]) {
    assert.throws(() => readAssets(node, { ...job, ...bad }))
  }
  const proposals = propose(data)
  assert.deepEqual(
    proposals.rows.map((r) => [r.path, r.owner, r.issue]),
    [
      ['.github', null, 'missing'],
      ['activity', 'lin', null],
      ['pricing', 'alice', null],
    ],
  )
})

test('缺失、冲突和无法匹配均不默认选人。只解析明确一级目录', () => {
  const directories = ['area', 'tools', 'third']
  const a = propose({ directories, owners: null })
  assert.ok(a.rows.every((r) => r.owner === null))
  assert.ok(a.warnings.length)
  const b = propose({
    directories,
    owners: '/area/ @design\n/area/ @pricing\n/tools/ @unmapped\n/**/file @pricing',
  })
  assert.deepEqual(
    b.rows.map((r) => r.issue),
    ['conflict', 'unmapped', 'missing'],
  )
  assert.ok(b.rows.every((r) => r.owner === null))
  assert.ok(b.warnings.length)
})
