import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { demoProject, demoRoles } from '../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart, report } from '../apps/control-plane/src/tasks.ts'
import { projectTask, eventFrame } from '../apps/control-plane/src/views.ts'

test('进度及重连视图从当前权限重新生成，不回放私有清单或被收回的历史', () => {
  const project = demoProject('b'.repeat(40))
  const alice = demoRoles.alice
  const task = createTask(project, alice, { kind: 'diagnose', instruction: '排查库存' })
  const attempt = dispatch(task, project, alice, generateKeyPairSync('ed25519').privateKey)
  ackStart(task, attempt.id)
  const commit = 'd'.repeat(40)
  report(task, attempt.id, {
    ok: true,
    diagnosis: { file: 'activity/stock.mjs', commit, line: 3, intervalMs: 1000 },
    cleaned: true,
    elapsedMs: 222,
  })
  const full = projectTask(task, alice)
  assert.equal(full.diagnosis?.commit, commit)
  assert.equal(full.historyMode, 'full')
  assert.ok(eventFrame(full).includes(commit))
  assert.ok(eventFrame(full).startsWith('id: ' + task.events.length + '\n'))
  assert.doesNotMatch(eventFrame(full), /scopeHash|signature|tools|runnerId/)
  const restricted = projectTask(task, { ...alice, repo: demoRoles.bob.repo, version: 2 })
  assert.equal(restricted.diagnosis?.commit, null)
  assert.match(restricted.conclusion, /历史/)
  assert.ok(!eventFrame(restricted).includes(commit))
  const revoked = projectTask(task, {
    ...alice,
    repo: { read: [], write: [], history: false },
    version: 3,
  })
  assert.equal(revoked.diagnosis, null)
  assert.doesNotMatch(eventFrame(revoked), /stock\.mjs/)
  assert.throws(() => projectTask(task, demoRoles.bob))
  assert.throws(() => projectTask(task, { ...alice, projectId: 'other' }))
})
