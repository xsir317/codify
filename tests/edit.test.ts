import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { demoProject, demoRoles } from '../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart, report } from '../apps/control-plane/src/tasks.ts'
import { projectTask } from '../apps/control-plane/src/views.ts'
import type { Change } from '../packages/shared/src/artifacts.ts'
const project = demoProject('c'.repeat(40))
const key = generateKeyPairSync('ed25519').privateKey
const request = { kind: 'style', instruction: '修改按钮样式' } as const
const change: Change = {
  path: 'activity/page/style.css',
  before: { mode: '100644', text: 'a' },
  after: { mode: '100644', text: 'b' },
}
const passed: Extract<import('../packages/shared/src/model.ts').RunResult, { diagnosis: null }> = {
  ok: true,
  diagnosis: null,
  patch: { changes: [change], exitCode: 0, untested: ['浏览器兼容性'] },
  cleaned: true,
  elapsedMs: 123,
}
function edit() {
  const role = demoRoles.lin
  const task = createTask(project, role, request)
  const a = dispatch(task, project, role, key)
  assert.deepEqual(a.packet.manifest.git.writableGlobs, ['activity/page/**'])
  assert.equal(a.packet.manifest.git.allowCreatePr, false)
  ackStart(task, a.id)
  return { task, id: a.id }
}
test('页面开发者获得最小写权限，普通核验通过后才能交付片段，模拟暂停能阻止交付', () => {
  const { task, id } = edit()
  report(task, id, structuredClone(passed))
  assert.equal(task.status, 'COMPLETED')
  assert.deepEqual(projectTask(task, demoRoles.lin).patch?.changes, [change])
  const second = edit()
  report(second.task, second.id, structuredClone(passed), () => true)
  assert.equal(second.task.status, 'PAUSED')
  assert.equal(second.task.events.filter((e) => e.status === 'DELIVERING').length, 0)
  assert.equal(projectTask(second.task, demoRoles.lin).patch, null)
})
test('越界结果、缺检查、非零退出都不交付，故障与越界有区分', () => {
  const bad = edit()
  report(bad.task, bad.id, {
    ...passed,
    patch: { ...passed.patch, changes: [{ ...change, path: 'pricing/tax.mjs' }] },
  })
  assert.equal(bad.task.status, 'BLOCKED')
  assert.equal(projectTask(bad.task, demoRoles.lin).patch, null)
  assert.doesNotMatch(JSON.stringify(bad.task.attempts), /tax.mjs/)
  for (const exitCode of [null, 1]) {
    const { task, id } = edit()
    report(task, id, { ...passed, patch: { ...passed.patch, exitCode } })
    assert.equal(task.status, 'FAILED')
    assert.equal(projectTask(task, demoRoles.lin).patch, null)
  }
})
