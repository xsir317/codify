import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { makeDispatch, type Work } from '../../packages/shared/src/dispatch.ts'
import { demoRoles, scopeFor } from '../../apps/control-plane/src/roles.ts'
import { runSandbox } from '../../apps/runner/src/sandbox.ts'

test('库存样本在隔离工作区运行真实检查，宿主从最后文件提取频率和范围，包含没有改动的依赖', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-stock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const key = generateKeyPairSync('ed25519').privateKey
  async function sample(kind: Work['kind']) {
    const work = { kind }
    const scope = scopeFor(demoRoles.dave, work)
    const packet = makeDispatch(
      {
        projectId: 'order-center',
        actorId: 'dave',
        runnerId: 'local',
        baseCommitSha: fixture.head,
        taskId: randomUUID(),
        revisionId: randomUUID(),
        attemptId: randomUUID(),
        policyVersion: '1',
      },
      work,
      scope,
      Date.now(),
      key,
    )
    const result = await runSandbox({
      repo,
      fixture,
      packet,
      exchange: '/exchange',
      until: Date.now() + 10000,
      progress: async () => {},
    })
    assert.equal(result.ok, true, JSON.stringify({ kind, result }))
    assert.equal(result.patch?.exitCode, 0, kind)
    assert.ok(result.patch?.impact)
    return result.patch
  }
  const world = { type: 'READ', audience: 'global', seconds: 1 }
  const opened = await sample('global')
  assert.deepEqual(
    opened.changes.map((c) => c.path),
    ['activity/audience.json'],
  )
  assert.deepEqual(opened.impact, world)
  assert.deepEqual((await sample('regional')).impact, { ...world, audience: 'regional' })
  for (const kind of ['poll', 'realtime'] as const) assert.deepEqual((await sample(kind)).impact, world)
  assert.deepEqual((await sample('cache')).impact, { ...world, seconds: 60 })
  assert.deepEqual((await sample('local')).impact, { type: 'LOCAL' })
  assert.deepEqual((await sample('compat')).impact, { type: 'CONTRACT', evidence: null })
})
