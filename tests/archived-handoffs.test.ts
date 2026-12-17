import assert from 'node:assert/strict'
import test from 'node:test'
import { createDraft } from '../apps/control-plane/src/handoff-state.ts'
import { projectHandoff } from '../apps/control-plane/src/handoffs.ts'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import type { Task } from '../packages/shared/src/model.ts'

test('关闭对话保留交接事实，当前身份只能看到自己的入口，草稿不会公开', () => {
  const row: Pick<Task, 'id' | 'projectId' | 'actorId' | 'workflow'> = {
    id: 'run',
    projectId: demoRoles.lin.projectId,
    actorId: 'lin',
    workflow: {
      chat: { threadId: 'thread', project: 'activity' },
      archived: true,
      handoff: createDraft(),
    },
  }
  const own = projectHandoff(row, demoRoles.lin)
  assert.equal(own?.archived, true)
  assert.equal(own?.threadId, 'thread')
  assert.equal(own?.status, 'DRAFT')
  assert.equal(projectHandoff(row, demoRoles.alice), undefined)
  row.workflow.handoff = {
    ...row.workflow.handoff!,
    status: 'ACCEPTED',
    sentAt: new Date().toISOString(),
    childId: 'child',
  }
  const accepted = projectHandoff(row, demoRoles.alice)
  assert.equal(accepted?.archived, true)
  assert.equal(accepted?.childId, 'child')
  assert.equal(accepted?.threadId, undefined)
  assert.equal(accepted?.parentId, undefined)
  assert.equal(projectHandoff(row, demoRoles.lin)?.childId, undefined)
  assert.equal(projectHandoff(row, { ...demoRoles.alice, active: false }), undefined)
  assert.equal(projectHandoff(row, { ...demoRoles.alice, projectId: 'other' }), undefined)
  assert.equal(projectHandoff(row, { ...demoRoles.alice, canCreate: false }), undefined)
  assert.equal(projectHandoff(row, demoRoles.bob), undefined)
  delete row.workflow.chat
  assert.equal(projectHandoff(row, demoRoles.lin)?.threadId, row.id)
})
