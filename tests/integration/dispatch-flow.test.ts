import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { openChannel, credentials } from '../../apps/control-plane/src/channel.ts'
import { connectNode } from '../../apps/runner/src/channel.ts'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import { demoProject } from '../../apps/control-plane/src/roles.ts'
import { createTask } from '../../apps/control-plane/src/tasks.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { runNext } from '../../apps/runner/src/run.ts'

test('数据库、WSS 派单、独立沙箱和回执完整串联，任务只执行一次', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-run-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const fixture = createFixture(repo)
  const project = { ...demoProject(fixture.head), id: randomUUID() }
  const pair = join(root, 'pair')
  const state = join(root, 'ledger')
  mkdirSync(pair)
  mkdirSync(state)
  const store = connect(process.env.DATABASE_URL!)
  t.after(() => store.close())
  await store.init(project)
  const keys = credentials(root, pair, 'localhost')
  const service = broker(store, project, keys.privateKey)
  const server = await openChannel(keys, service.handle, 0)
  t.after(() => server.close())
  const link = await connectNode('wss://localhost:' + server.port + '/ws/runner', pair)
  t.after(() => link.close())
  const runner = { repo, fixture, state, projectId: project.id, exchange: '/exchange' }
  for (const id of ['alice', 'bob']) {
    const role = await store.getRole(project.id, id)
    const task = createTask(project, role!, { kind: 'diagnose', instruction: '哪次提交引入问题' })
    await store.create(task)
    assert.equal(await runNext(runner, link), true)
    assert.equal(await runNext(runner, link), false)
    const saved = await store.get(task.id)
    assert.equal(saved?.status, 'COMPLETED')
    assert.equal(saved.attempts.length, 1)
    const result = saved.attempts[0]!.result
    assert.ok(result?.ok)
    assert.equal(result.diagnosis?.commit, id === 'alice' ? fixture.regression : null)
    assert.deepEqual(readdirSync('/exchange'), [])
  }
  assert.equal(readdirSync(state).filter((s) => s.endsWith('.started')).length, 2)
})
