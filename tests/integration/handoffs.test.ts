import { strict as assert } from 'node:assert'
import test from 'node:test'
import { session } from './session.ts'

test('先发计价提案不派页面任务，只有 Alice 能接手。两个并发接手只有一个关联任务，双方只看到各自有权的内容', async (t) => {
  const { as, create, get, run, node, store, project } = await session(t)
  const lin = await as('lin'),
    alice = await as('alice'),
    bob = await as('bob')
  const id = await create('mixed', 'lin', '仅我可见的页面目标')
  const draft = (await lin('tasks/' + id)).json().handoff
  const api = 'handoffs/' + draft.id,
    actions = api + '/actions'
  const edit = { version: 1, proposal: '只评估活动计价，不涉及页面' }
  assert.equal((await lin(api, edit, 'PATCH')).statusCode, 200)
  assert.equal((await bob(api, edit, 'PATCH')).statusCode, 403)
  assert.deepEqual((await alice('handoffs')).json(), [])
  assert.equal((await lin(actions, { action: 'SEND', version: 1 })).statusCode, 409)
  assert.equal((await lin(actions, { action: 'SEND', version: 2, recipient: 'bob' })).statusCode, 400)
  assert.equal((await lin(actions, { action: 'SEND', version: 2 })).statusCode, 200)
  const inbox = await alice('handoffs')
  assert.equal(inbox.json()[0].proposal, edit.proposal)
  assert.doesNotMatch(inbox.body, /仅我可见|patch|versionId|scopeHash|pricing\//)
  assert.equal((await get(id)).status, 'AWAITING_SCOPE')
  assert.equal((await node.next()).type, 'idle')
  const accept = { version: 3, action: 'ACCEPT', instruction: 'Alice 自己决定的七五折样本修改' }
  assert.equal((await lin(actions, accept)).statusCode, 403)
  assert.equal((await bob(actions, accept)).statusCode, 403)
  assert.equal((await alice(actions, { ...accept, patch: {} })).statusCode, 400)
  const results = await Promise.all([alice(actions, accept), alice(actions, accept)])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409])
  const childId = results.find((r) => r.statusCode === 200)!.json().childId
  const child = await get(childId)
  assert.equal(child.actorId, 'alice')
  assert.equal(child.revisions[0]?.request.instruction, accept.instruction)
  assert.equal(child.revisions[0]?.access?.decision, 'ALLOW')
  assert.equal(child.workflow.origin?.handoffId, draft.id)
  assert.equal((await store.list(project.id)).length, 2)
  assert.equal((await lin('tasks/' + childId)).statusCode, 404)
  assert.equal((await lin(actions, { version: 4, action: 'WITHDRAW' })).statusCode, 409)
  await run()
  assert.equal((await get(childId)).status, 'READY')
  const sender = await lin('handoffs')
  assert.equal(sender.json()[0].progress, 'READY')
  assert.doesNotMatch(sender.body, /Alice 自己|pricing|patch|childId/)
  assert.ok(!(await lin('tasks/' + id)).body.includes(childId))
  const feedback = { action: 'FINISH', feedback: '计价草稿已检查，尚未交付', version: 4 }
  assert.equal((await alice(actions, feedback)).statusCode, 200)
  const parent = (await lin('tasks/' + id)).json()
  assert.equal(parent.handoff.feedback, feedback.feedback)
  assert.equal(parent.status, 'AWAITING_SCOPE')
  assert.equal(parent.attemptCount, 0)
  assert.equal(
    (await lin('tasks/' + id + '/scope', { choice: 'INDEPENDENT', version: parent.version })).statusCode,
    200,
  )
  await run()
  const partial = (await lin('tasks/' + id)).json()
  assert.equal(partial.patch.changes[0].path, 'activity/page/style.css')
  assert.equal(partial.handoff.status, 'DONE')
})

test('原任务终态后仍能交接。发送前、接手前核对权限，撤回、退回和外部结果不自动派单', async (t) => {
  const { as, create, get, node, changeRole } = await session(t)
  const carol = await as('carol'),
    alice = await as('alice')
  async function proposal() {
    const id = await create('price', 'carol')
    const task = (await carol('tasks/' + id)).json()
    assert.equal(task.status, 'ESCALATED')
    return { id, actions: 'handoffs/' + task.handoff.id + '/actions' }
  }
  const a = await proposal()
  const send = { action: 'SEND', version: 1 }
  await changeRole('alice', { canCreate: false })
  assert.equal((await carol(a.actions, send)).statusCode, 403)
  await changeRole('alice', { canCreate: true })
  assert.equal((await carol(a.actions, send)).statusCode, 200)
  await changeRole('alice', { canCreate: false })
  assert.deepEqual((await alice('handoffs')).json(), [])
  assert.equal(
    (await alice(a.actions, { action: 'ACCEPT', version: 2, instruction: '改计价' })).statusCode,
    403,
  )
  assert.equal((await carol(a.actions, { action: 'WITHDRAW', version: 2 })).statusCode, 200)
  await changeRole('alice', { canCreate: true })
  assert.deepEqual((await alice('handoffs')).json(), [])
  const b = await proposal()
  await carol(b.actions, send)
  assert.equal(
    (await alice(b.actions, { action: 'DECLINE', version: 2, feedback: '请给出范围' })).statusCode,
    200,
  )
  assert.equal((await get(b.id)).workflow.handoff?.status, 'DECLINED')
  const c = await proposal()
  await carol(c.actions, send)
  const result = { action: 'EXTERNAL', version: 2, feedback: '已在原流程落实' }
  assert.equal((await alice(c.actions, result)).statusCode, 400)
  assert.equal((await alice(c.actions, { ...result, reference: 'CHG-515' })).statusCode, 200)
  assert.equal((await get(c.id)).status, 'ESCALATED')
  assert.equal((await node.next()).type, 'idle')
})
