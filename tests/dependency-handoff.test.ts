import assert from 'node:assert/strict'
import test from 'node:test'
import { createTask } from '../apps/control-plane/src/tasks.ts'
import { demoRoles, demoProject } from '../apps/control-plane/src/roles.ts'
import { projectHandoff } from '../apps/control-plane/src/handoffs.ts'
import { changeHandoff } from '../apps/control-plane/src/handoff-state.ts'

test('CFG-08 新增依赖必须由技术负责人确认，不能直接签发执行或送交计价 Agent', () => {
  const task = createTask(demoProject('a'.repeat(40)), demoRoles.lin, {
    kind: 'dependency',
    instruction: '导出多工作表 Excel',
  })
  assert.equal(task.status, 'ESCALATED')
  assert.equal(task.revisions[0]?.access?.work, null)
  const draft = task.workflow.handoff!
  assert.equal(draft.topic, 'dependency')
  assert.match(draft.proposal, /Excel/)
  assert.equal(projectHandoff(task, demoRoles.alice), undefined)
  const sent = changeHandoff(draft, 'sender', { action: 'SEND', version: 1 })
  task.workflow.handoff = sent
  assert.equal(projectHandoff(task, demoRoles.alice)?.topic, 'dependency')
  assert.equal(projectHandoff(task, { ...demoRoles.alice, manage: false }), undefined)
  const external = {
    action: 'EXTERNAL',
    version: 2,
    feedback: '主干已更新',
    reference: 'PR-123',
  } as const
  assert.throws(() => changeHandoff(sent, 'recipient', external))
  const accept = { action: 'ACCEPT', version: 2, instruction: '同意 ExcelJS 4.4.0' } as const
  assert.throws(() => changeHandoff(sent, 'sender', accept))
  const approved = changeHandoff(sent, 'recipient', accept)
  assert.equal(approved.status, 'ACCEPTED')
  assert.equal(approved.childId, undefined)
  assert.equal(approved.approval, accept.instruction)
  const done = changeHandoff(approved, 'recipient', { ...external, version: 3 })
  assert.equal(done.status, 'DONE')
  assert.equal(done.approval, accept.instruction)
  assert.equal(done.feedback, external.feedback)
  assert.equal(done.reference, external.reference)
})
