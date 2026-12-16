import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { demoProject, demoRoles } from '../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart } from '../apps/control-plane/src/tasks.ts'
import { requestStop, ackStop } from '../apps/control-plane/src/stop.ts'
import { lease } from '../apps/runner/src/lease.ts'

test('租约、任务、清单与失联宽限取最短值，断线后不再许可外部动作', () => {
  const clock = lease(15000, 16000, 9000)
  assert.equal(clock.limit(), 9000)
  assert.ok(clock.canBegin(2000))
  clock.renew(13000, 3000)
  assert.equal(clock.limit(), 13000)
  clock.disconnect(4100)
  assert.equal(clock.canBegin(4110), false)
  assert.equal(clock.limit(), 5600)
  clock.renew(16000, 4200)
  clock.disconnect(5100)
  assert.equal(clock.limit(), 5600)
  const late = lease(30000, 20000, 9000)
  late.renew(15000, 9010)
  assert.equal(late.limit(), 9000)
  assert.equal(lease(4000, 10000, 15000).limit(), 4000)
  assert.equal(lease(23000, 10000, 15000).limit(), 10000)
})

test('排队时可直接取消，运行中先停止后确认，记录等待时长和清理结果', () => {
  const p = demoProject('a'.repeat(40))
  const role = demoRoles.bob
  const create = () => createTask(p, role, { kind: 'diagnose', instruction: '查询' })
  const queued = create()
  requestStop(queued, 'cancelled', 1000)
  assert.equal(queued.status, 'CANCELLED')
  for (const reason of ['cancelled', 'revoked'] as const) {
    const task = create()
    const attempt = dispatch(task, p, role, generateKeyPairSync('ed25519').privateKey)
    ackStart(task, attempt.id)
    requestStop(task, reason, 1000)
    requestStop(task, reason, 1100)
    assert.equal(task.status, 'RUNNING')
    ackStop(task, attempt, true, 1270)
    assert.equal(task.status, reason === 'revoked' ? 'BLOCKED' : 'CANCELLED')
    assert.equal(attempt.stop?.latencyMs, 270)
    assert.equal(attempt.result?.cleaned, true)
  }
})
