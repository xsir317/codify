import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { runSandbox } from '../../apps/runner/src/sandbox.ts'
import { compileScope } from '../../packages/shared/src/scope.ts'
import { makeDispatch } from '../../packages/shared/src/dispatch.ts'

test('非特权无网络 Docker 工作者独立取证，宿主核对两种授权并回收', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-execution-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const fixture = createFixture(repo)
  const { privateKey } = generateKeyPairSync('ed25519')
  for (const history of [true, false]) {
    const scope = compileScope(
      { read: history ? ['**'] : ['activity/**'], write: [], history },
      { read: ['**'], write: [] },
    )
    const target = {
      taskId: randomUUID(),
      revisionId: randomUUID(),
      attemptId: randomUUID(),
      actorId: 'bob',
      projectId: 'order-center',
      runnerId: 'local',
      baseCommitSha: fixture.head,
      policyVersion: '1',
    }
    const packet = makeDispatch(target, { kind: 'diagnose' }, scope, Date.now(), privateKey)
    const events: string[] = []
    const result = await runSandbox({
      repo,
      fixture,
      packet,
      exchange: '/exchange',
      until: Date.now() + 10000,
      progress: async (step: string) => {
        events.push(step)
      },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.cleaned, true)
    assert.equal(result.diagnosis?.commit, history ? fixture.regression : null)
    assert.deepEqual(events, ['prepared', 'diagnosing', 'checking'])
    assert.deepEqual(readdirSync('/exchange'), [])
  }
})
