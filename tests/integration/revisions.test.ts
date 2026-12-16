import test from 'node:test'
import assert from 'node:assert/strict'
import { session } from './session.ts'
import { openHold } from './hold.ts'
const advice = '建议做 60 秒缓存，意见只给产品'
test('执行前与交付前的退回沿原任务分别继承限制，采纳与另拟都由发起人决定且不能重放', async (t) => {
  const { as, create, get, run, node } = await session(t)
  const dave = await as('dave'),
    mira = await as('mira')
  for (const [initial, kind, action] of [
    ['poll', 'cache', 'EXECUTE'],
    ['global', 'local', 'DELIVER'],
  ] as const) {
    const id = await create(initial)
    if (action === 'DELIVER') await run()
    const original = await get(id)
    const hold = await openHold(dave, id)
    await hold.decide('REVISE', advice)
    const pending = await get(id)
    assert.equal(pending.status, 'AWAITING_REVISION')
    assert.deepEqual(pending.attempts, original.attempts)
    assert.deepEqual(pending.revisions, original.revisions)
    assert.equal((await node.next()).type, 'idle')
    const path = 'tasks/' + id + '/revisions'
    const parentRevisionId = original.revisions[0]!.id
    const instruction = '由我确认，使用 ' + kind + ' 方案'
    const body = { version: pending.events.length, parentRevisionId, kind, instruction }
    assert.equal((await dave(path, body)).statusCode, 403)
    assert.equal((await mira(path, { ...body, kind: 'price' })).statusCode, 400)
    assert.equal((await mira(path, { ...body, instruction: ' ' })).statusCode, 400)
    const replies = await Promise.all([mira(path, body), mira(path, body)])
    assert.deepEqual(replies.map((r) => r.statusCode).sort(), [200, 409])
    const next = await get(id)
    assert.equal(next.revisions.length, 2)
    assert.equal(next.revisions[1]!.parentId, parentRevisionId)
    assert.equal(next.revisions[1]!.holdId, hold.item.id)
    assert.equal(next.revisions[1]!.request.instruction, instruction)
    assert.equal(next.workflow.reviews!.at(-1)!.result?.decision, 'PROCEED')
    assert.equal(next.status, action === 'DELIVER' ? 'QUEUED' : 'PAUSED')
    if (action === 'DELIVER') await run()
    const paused = await get(id)
    assert.equal(paused.status, 'PAUSED')
    assert.equal(!!paused.attempts.length, action === 'DELIVER')
    assert.equal(paused.workflow.holds![0]!.id, hold.item.id)
    assert.equal(paused.workflow.holds![0]!.versions.length, 2)
    assert.equal(heldReview(paused).target.action, action)
    assert.equal(heldReview(paused).result?.decision, 'PROCEED')
    assert.equal((await hold.decide('APPROVE')).statusCode, 409)
    const current = await openHold(dave, id)
    assert.equal(current.view.revision, 2)
    assert.equal(current.view.history[0].reason, advice)
    assert.equal(current.view.instruction, instruction)
    assert.equal((await current.decide('APPROVE')).statusCode, 200)
    if (action === 'EXECUTE') await run()
    const result = await get(id)
    assert.equal(result.status, 'READY')
    assert.equal(result.attempts.length, original.attempts.length + 1)
    assert.deepEqual(result.attempts.slice(0, -1), original.attempts)
    assert.doesNotMatch(JSON.stringify(result.attempts), /意见只给产品/)
    assert.equal(result.events.filter((e) => e.status === 'DELIVERING').length, 0)
  }
  function heldReview(task: Awaited<ReturnType<typeof get>>) {
    return task.workflow.reviews!.at(-1)!
  }
})
test('原计划补充依据只更新人工待办，继续等待与取消都保留历史', async (t) => {
  const { project, as, create, get, node } = await session(t)
  const id = await create('poll')
  const dave = await as('dave'),
    mira = await as('mira'),
    alice = await as('alice')
  const hold = await openHold(dave, id)
  await hold.decide('REVISE', advice)
  const pending = await get(id)
  const path = 'admin/projects/' + project.id + '/context'
  const { version, profile } = (await alice(path)).json()
  profile.values.global = '250'
  await alice(path, { version, profile })
  const route = 'tasks/' + id + '/reconsider'
  const body = {
    parentRevisionId: pending.revisions[0]!.id,
    version: pending.events.length,
    evidence: '项目已补齐更新的并发数据，请复核。',
  }
  assert.equal((await dave(route, body)).statusCode, 403)
  assert.equal((await mira(route, body)).statusCode, 200)
  const after = await get(id)
  assert.equal(after.status, 'PAUSED')
  assert.equal(after.attempts.length, 0)
  assert.equal(after.revisions.length, 1)
  assert.equal(after.workflow.reviews!.at(-1)!.result?.decision, 'PROCEED')
  const updated = await openHold(dave, id)
  assert.equal(updated.view.appeal, body.evidence)
  assert.equal(updated.item.id, hold.item.id)
  assert.equal(updated.item.version, 2)
  assert.equal((await node.next()).type, 'idle')
  await updated.decide('REVISE', '保留意见')
  await mira('tasks/' + id + '/cancel', {})
  const cancelled = await get(id)
  assert.equal(cancelled.status, 'CANCELLED')
  assert.equal(cancelled.workflow.holds![0]!.versions.length, 2)
  assert.equal(cancelled.attempts.length, 0)
  assert.equal((await mira(route, body)).statusCode, 409)
})
