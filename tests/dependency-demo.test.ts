import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'
import {
  dependencyManifest,
  dependencyLockfile,
  inspectDependency,
} from '../packages/shared/src/dependencies.ts'
import { textGit } from '../apps/runner/src/git.ts'
import { initializeRemote, readMain } from '../apps/runner/src/sample-remote.ts'
import { updateDemoDependency } from '../apps/runner/src/demo-dependency.ts'

test('演示维护命令先预览，显式更新后仅修改本地样本主干的清单和锁文件', (t) => {
  const state = mkdtempSync(join(tmpdir(), 'codify-demo-dep-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const repo = join(state, 'fixture')
  const fixture = createFixture(repo)
  const runner = { repo, state, fixture, exchange: 'unused', projectId: 'order-center' }
  const remote = initializeRemote(runner)
  const show = (path: string) => textGit(remote, 'show', 'main:' + path)
  const installed = () => inspectDependency(show(dependencyManifest), show(dependencyLockfile))
  const before = readMain(remote)
  updateDemoDependency(runner, false, true)
  assert.equal(readMain(remote), before)
  updateDemoDependency(runner, true, true)
  assert.equal(installed(), 'unavailable')
  updateDemoDependency(runner, true, false)
  assert.equal(installed(), 'ready')
  const ready = readMain(remote)
  assert.deepEqual(
    textGit(remote, 'diff', '--name-only', before, ready).split('\n').sort(),
    [dependencyLockfile, dependencyManifest].sort(),
  )
  updateDemoDependency(runner, true, false)
  assert.equal(readMain(remote), ready)
  assert.equal(textGit(repo, 'rev-parse', 'HEAD'), before)
})
