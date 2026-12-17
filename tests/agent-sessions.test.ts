import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sessionView } from '../apps/control-plane/src/session-policy.ts'
import { demoProject, demoRoles } from '../apps/control-plane/src/roles.ts'
import { createTask, requireCurrent, targetFor } from '../apps/control-plane/src/tasks.ts'

const firstUse = new Date('2026-12-01T01:00:00Z')
const day = 86_400_000
const expiresAt = '2026-12-15T01:00:00.000Z'
const view = (elapsed: number, busy = false, lost = false) =>
  sessionView(firstUse, firstUse.getTime() + elapsed, busy, lost)

test('从上次使用算起，半小时休眠，七天提醒，十四天停用', () => {
  assert.equal(view(1_799_999).status, 'ACTIVE')
  assert.deepEqual(view(1_800_000), { status: 'DORMANT', expiresAt, expiring: false })
  assert.equal(view(7 * day - 1).expiring, false)
  assert.deepEqual(view(7 * day), { status: 'DORMANT', expiresAt, expiring: true })
  assert.equal(view(14 * day - 1).status, 'DORMANT')
  assert.deepEqual(view(14 * day), { status: 'EXPIRED', expiresAt, expiring: false })
})

test('执行和回执未决时保留会话，确认历史丢失则停止续聊', () => {
  assert.equal(view(15 * day, true).status, 'ACTIVE')
  assert.equal(view(15 * day).status, 'EXPIRED')
  assert.equal(view(1, false, true).status, 'EXPIRED')
})

test('新主干、登记基线和会话引用分别绑定到派工，项目登记变化后拒绝继续', () => {
  const project = demoProject('a'.repeat(40))
  const owner = { ...demoRoles.mira!, projectId: project.id }
  const task = createTask(project, owner, { kind: 'diagnose', instruction: '排查库存' })
  task.workflow.chat = {
    threadId: 'thread',
    project: 'pr',
    registeredBase: project.baseCommitSha,
    agentSessionRef: 'binding',
  }
  task.revisions[0]!.baseCommitSha = 'b'.repeat(40)
  const target = targetFor(task, 'attempt')
  assert.equal(target.agentSessionRef, 'binding')
  assert.equal(target.registeredBase, project.baseCommitSha)
  assert.equal(target.baseCommitSha, 'b'.repeat(40))
  requireCurrent(task, project, owner)
  assert.throws(() => requireCurrent(task, { ...project, baseCommitSha: 'c'.repeat(40) }, owner), /基线/)
})
