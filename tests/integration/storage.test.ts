import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { connect } from '../../apps/control-plane/src/store.ts'
import { demoProject, demoRoles } from '../../apps/control-plane/src/roles.ts'
import { createTask, dispatch, note } from '../../apps/control-plane/src/tasks.ts'

test('PostgreSQL 迁移可重入，任务、版本、尝试和审计原子落库。并发领取只成功一次', async (t) => {
  const db = connect(process.env.DATABASE_URL!)
  t.after(() => db.close())
  const project = demoProject('a'.repeat(40))
  await db.init(project)
  await db.init(project)
  const role = demoRoles.bob
  assert.deepEqual(await db.getRole(project.id, role.actorId), role)
  assert.equal(await db.getRole('other', role.actorId), undefined)
  const task = createTask(project, role, { kind: 'diagnose', instruction: '排查轮询' })
  await db.create(task)
  assert.deepEqual(await db.get(task.id), task)
  await assert.rejects(
    db.change(task.id, (t) => {
      note(t, '这次变更应回滚')
      throw new Error('回滚')
    }),
  )
  assert.deepEqual(await db.get(task.id), task)
  const key = generateKeyPairSync('ed25519').privateKey
  const run = () => db.change(task.id, (t, p, r) => dispatch(t, p, r, key))
  const results = await Promise.allSettled([run(), run(), run()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const stored = await db.get(task.id)
  assert.equal(stored?.attempts.length, 1)
  assert.equal(stored?.status, 'DISPATCHED')
  assert.equal(stored?.events.at(-1)?.attemptId, stored?.attempts[0]?.id)
  assert.equal(stored?.revisions.length, 1)
})
