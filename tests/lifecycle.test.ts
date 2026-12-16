import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { demoRoles, demoProject } from '../apps/control-plane/src/roles.ts'
import {
  createTask,
  dispatch,
  ackStart,
  report,
  progress,
  transition,
} from '../apps/control-plane/src/tasks.ts'

const project = demoProject('c'.repeat(40))
const key = generateKeyPairSync('ed25519').privateKey
const request = { kind: 'diagnose', instruction: '哪一次修改引入轮询？' } as const
const result = {
  ok: true,
  diagnosis: { file: 'activity/stock.mjs', intervalMs: 1000, line: 3, commit: null },
  elapsedMs: 52,
  cleaned: true,
} as const

test('只读任务从首个修订进入队列，重复确认和报告不重放，事件序号连续', () => {
  const role = demoRoles.bob
  const task = createTask(project, role, request)
  assert.equal(task.status, 'QUEUED')
  assert.equal(task.revisions.length, 1)
  assert.equal(task.attempts.length, 0)
  assert.throws(() => transition(task, 'COMPLETED', 'invalid'))
  const attempt = dispatch(task, project, role, key)
  assert.equal(attempt.packet.manifest.revisionId, task.revisions[0]!.id)
  assert.equal(attempt.packet.manifest.git.historyMode, 'snapshot')
  assert.equal(task.status, 'DISPATCHED')
  assert.throws(() => dispatch(task, project, role, key))
  assert.equal(task.attempts.length, 1)
  assert.throws(() => report(task, attempt.id, result))
  assert.throws(() => ackStart(task, randomUUID()))
  ackStart(task, attempt.id)
  ackStart(task, attempt.id)
  assert.equal(task.status, 'RUNNING')
  progress(task, attempt.id, 1, 'prepared')
  progress(task, attempt.id, 1, 'prepared')
  assert.throws(() => progress(task, attempt.id, 3, 'prepared'))
  report(task, attempt.id, result)
  const count = task.events.length
  report(task, attempt.id, result)
  assert.equal(task.events.length, count)
  assert.deepEqual(
    task.events.map((e: { seq: number }) => e.seq),
    Array.from({ length: count }, (_, i) => i + 1),
  )
  assert.equal(task.status, 'COMPLETED')
  assert.deepEqual(task.attempts[0]!.result, result)
})

test('派单重新核对当前的人员、项目和授权版本，失败和清理异常不能显示完成', () => {
  const role = demoRoles.alice
  const task = createTask(project, role, request)
  for (const bad of [
    demoRoles.bob,
    { ...role, active: false },
    { ...role, projectId: 'other' },
    { ...role, version: 2 },
  ]) {
    assert.throws(() => dispatch(task, project, bad, key))
  }
  assert.equal(task.attempts.length, 0)
  assert.throws(() => createTask({ ...project, id: 'other' }, role, request))
  const attempt = dispatch(task, project, role, key)
  assert.equal(attempt.packet.manifest.git.historyMode, 'full')
  ackStart(task, attempt.id)
  report(task, attempt.id, { ok: false, reason: 'cleanup', cleaned: false, elapsedMs: 110 })
  assert.equal(task.status, 'FAILED')
  assert.throws(() => ackStart(task, attempt.id))
})
