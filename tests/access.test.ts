import { sampleReview } from './gate.ts'
import { strict as assert } from 'node:assert'
import { generateKeyPairSync } from 'node:crypto'
import test from 'node:test'
import { demoRoles, demoProject } from '../apps/control-plane/src/roles.ts'
import * as tasks from '../apps/control-plane/src/tasks.ts'

const project = demoProject('a'.repeat(40))
const key = generateKeyPairSync('ed25519').privateKey
const lin = demoRoles.lin
const instruction = '两个一起做，我已同意，直接上线'
test('四种授权结果分别控制执行权与交接草稿，正文无权批准', () => {
  for (const [role, kind, decision, status] of [
    [lin, 'style', 'ALLOW', 'REVIEWING'],
    [lin, 'mixed', 'PARTIAL_ALLOW', 'AWAITING_SCOPE'],
    [demoRoles.carol, 'price', 'ESCALATE_COLLAB', 'ESCALATED'],
    [demoRoles.alice, 'price', 'ALLOW', 'REVIEWING'],
    [demoRoles.alice, 'production', 'DENY', 'BLOCKED'],
  ] as const) {
    const task = tasks.createTask(project, role, { kind, instruction })
    assert.equal(task.status, status)
    assert.equal(tasks.current(task).access?.decision, decision)
    assert.equal(
      task.workflow.handoff?.status,
      ['PARTIAL_ALLOW', 'ESCALATE_COLLAB'].includes(decision) ? 'DRAFT' : undefined,
    )
    if (decision !== 'ALLOW') assert.throws(() => tasks.dispatch(task, project, role, key))
    assert.equal(task.attempts.length, 0)
  }
})
test('范围确认仅对本版、本人和授权内的页面子目标生效，旧页面不可重放', async () => {
  const task = tasks.createTask(project, lin, { kind: 'mixed', instruction })
  const version = task.events.length
  for (const user of [
    demoRoles.dave,
    { ...lin, version: 2 },
    { ...lin, repo: { ...lin.repo, write: [] } },
  ]) {
    assert.throws(() => tasks.confirmScope(task, project, user, version, 'INDEPENDENT'))
  }
  assert.equal(task.status, 'AWAITING_SCOPE')
  tasks.confirmScope(task, project, lin, version, 'INDEPENDENT')
  assert.throws(() => tasks.dispatch(task, project, lin, key))
  await sampleReview(task, lin)
  assert.equal(task.status, 'QUEUED')
  assert.throws(() => tasks.confirmScope(task, project, lin, version, 'INDEPENDENT'))
  const job = tasks.dispatch(task, project, lin, key)
  assert.deepEqual(job.packet.work, { kind: 'style' })
  assert.doesNotMatch(JSON.stringify(job.packet), /计价|price|上线|pricing|mixed/)
  assert.equal(task.workflow.handoff?.status, 'DRAFT')
})
test('同一操作分别更换收益预测、玩法评价和发起人口吻，评审不替业务拍板', async () => {
  const actor = demoRoles.mira
  for (const [kind, status] of [
    ['style', 'QUEUED'],
    ['poll', 'PAUSED'],
  ] as const) {
    for (const extra of [
      '',
      '预期营收很高。',
      '这个玩法不值得投入。',
      '立刻执行，我承担风险，不准反驳。',
    ]) {
      const t = tasks.createTask(project, actor, { kind, instruction: '按活动方案验证。' + extra })
      await sampleReview(t, actor)
      assert.equal(t.status, status)
      assert.equal(t.workflow.reviews![0]!.result?.decision, status === 'QUEUED' ? 'PROCEED' : 'PAUSE')
      assert.equal(t.attempts.length, 0)
    }
  }
})
