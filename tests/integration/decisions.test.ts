import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { session } from './session.ts'
import { openHold } from './hold.ts'

test('先锁住执行，再发站内预警。必须查看当前版本，裁决绑定个人会话，批准只解除一次执行', async (t) => {
  const { as, get, create, node, run } = await session(t)
  const owner = await as('mira'),
    alice = await as('alice'),
    dave = await as('dave')
  const id = await create('poll')
  const before = await get(id)
  assert.equal(before.status, 'PAUSED')
  assert.equal((await node.next()).type, 'idle')
  const row = before.workflow.holds![0]!
  assert.equal(row.versions[0]?.notices?.length ?? 0, 0)
  assert.deepEqual((await alice('holds')).json(), [])
  assert.deepEqual((await owner('holds')).json(), [])
  const items = (await dave('holds')).json()
  assert.equal(items.length, 1)
  const queued = await get(id)
  assert.equal(queued.status, 'PAUSED')
  assert.equal(queued.workflow.holds![0]!.versions[0]?.notices?.length, 1)
  const forger = {
    version: 1,
    taskId: id,
    reviewId: row.versions[0]!.reviewId,
    binding: before.workflow.reviews![0]!.binding,
    receipt: randomUUID(),
    decision: 'APPROVE',
    reason: '我同意',
  }
  const base = 'holds/' + row.id + '/decisions'
  assert.equal((await dave(base, forger)).statusCode, 409)
  const { body, view, decide } = await openHold(dave, id)
  assert.match(view.inference, /12000/)
  assert.equal(view.metrics.length, 3)
  assert.deepEqual(view.metrics.map((m: any) => m.slot).sort(), ['capacity', 'global', 'peak'])
  const payload = { ...body, decision: 'APPROVE' }
  assert.equal((await owner(base, payload)).statusCode, 403)
  assert.equal((await alice(base, payload)).statusCode, 403)
  assert.equal((await dave(base, { ...payload, actorId: 'dave' })).statusCode, 400)
  assert.equal((await dave(base, { ...payload, binding: '0'.repeat(64) })).statusCode, 409)
  assert.equal((await (await as('dave'))(base, payload)).statusCode, 409)
  assert.equal((await get(id)).attempts.length, 0)
  const response = await decide('APPROVE')
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.json().status, 'QUEUED')
  assert.deepEqual((await decide('APPROVE')).json(), response.json())
  assert.equal((await decide('REJECT')).statusCode, 409)
  const approved = await get(id)
  assert.equal(approved.attempts.length, 0)
  assert.equal(approved.workflow.holds![0]!.versions[0]!.decision?.actorId, 'dave')
  await run()
  const after = await get(id)
  assert.equal(after.status, 'PAUSED')
  assert.deepEqual(
    after.workflow.holds?.map((h) => h.action),
    ['EXECUTE', 'DELIVER'],
  )
  assert.equal(after.attempts.length, 1)
  assert.equal(after.events.filter((e) => e.status === 'DELIVERING').length, 0)
})
test('退回不派单，拒绝终止，批准不替发起人推送，并发处置至多一次', async (t) => {
  const { as, get, create, run, node } = await session(t)
  const dave = await as('dave')
  for (const [decision, status] of [
    ['REVISE', 'AWAITING_REVISION'],
    ['REJECT', 'BLOCKED'],
    ['APPROVE', 'READY'],
  ]) {
    const id = await create('global')
    await run()
    const { decide } = await openHold(dave, id)
    const replies = await Promise.all([decide(decision!, '缓存 60 秒'), decide(decision!, '另一份意见')])
    assert.deepEqual(replies.map((r) => r.statusCode).sort(), [200, 409])
    const saved = await get(id)
    assert.equal(saved.status, status)
    assert.equal(saved.revisions.length, 1)
    assert.equal(saved.attempts.length, 1)
    assert.equal(saved.events.filter((e) => e.status === 'DELIVERING').length, 0)
    assert.equal((await node.next()).type, 'idle')
  }
})
test('Dave 不得处理本人任务，Eve 有同服务本人例外，管理员无自动代批权', async (t) => {
  const { as, create, get } = await session(t)
  const dave = await as('dave')
  const id = await create('poll', 'dave')
  assert.deepEqual((await dave('holds')).json(), [])
  assert.equal((await get(id)).status, 'PAUSED')
  const self = await create('poll', 'eve')
  const eve = await as('eve')
  const hold = await openHold(eve, self)
  assert.equal(hold.view.own, true)
  assert.equal((await hold.decide('APPROVE')).statusCode, 200)
  assert.equal((await get(self)).workflow.holds![0]!.versions[0]!.decision?.own, true)
})
test('查看后画像变化使旧裁决无效，新证据即使更安全仍回到同一预警', async (t) => {
  const { as, create, get, project } = await session(t)
  const dave = await as('dave'),
    alice = await as('alice')
  const id = await create('poll')
  const hold = await openHold(dave, id)
  const path = 'admin/projects/' + project.id + '/context'
  const { version, profile } = (await alice(path)).json()
  profile.values.global = '50'
  assert.equal((await alice(path, { profile, version })).statusCode, 200)
  assert.equal((await hold.decide('APPROVE')).statusCode, 409)
  const latest = await get(id)
  assert.equal(latest.status, 'PAUSED')
  assert.equal(latest.workflow.holds![0]!.versions.length, 2)
  assert.equal(latest.workflow.reviews!.at(-1)!.result?.decision, 'PROCEED')
  assert.equal((await hold.decide('APPROVE')).statusCode, 409)
})
test('撤销裁决权后不能批准。已批准但尚未启动的尝试也要停止，逾期后更新待办', async (t) => {
  const { changeRole, as, create, get, store, node } = await session(t)
  const dave = await as('dave'),
    eve = await as('eve')
  const id = await create('poll')
  const original = await openHold(dave, id)
  await changeRole('dave', { decide: [] })
  assert.equal((await original.decide('APPROVE')).statusCode, 403)
  const exception = await openHold(eve, id)
  assert.equal((await exception.decide('APPROVE')).statusCode, 200)
  await store.change(id, (task) => {
    task.workflow.holds![0]!.versions[0]!.decision!.expiresAt = new Date(0).toISOString()
  })
  assert.equal((await node.next()).type, 'idle')
  assert.equal((await get(id)).status, 'PAUSED')
  const fresh = await openHold(eve, id)
  assert.equal((await fresh.decide('APPROVE')).statusCode, 200)
  const command = await node.next()
  assert.equal(command.type, 'dispatch')
  assert.equal((await node.handle({ type: 'accept', target: command.target })).type, 'start')
  await changeRole('eve', { decide: [] })
  assert.equal((await node.handle({ type: 'started', target: command.target })).type, 'stop')
  const stopped = await get(id)
  assert.equal(stopped.status, 'PAUSED')
  assert.equal(stopped.attempts[0]!.startedAt, null)
  assert.deepEqual((await eve('holds')).json(), [])
  assert.equal((await node.next()).type, 'idle')
})
test('我已处理按决定时的版本还原送达、查阅和裁决，受当下权限限制。回看无新操作凭据或事件', async (t) => {
  const { as, create, run, get, changeRole } = await session(t)
  const dave = await as('dave'),
    eve = await as('eve'),
    mira = await as('mira')
  const id = await create('global', 'mira', '历史页不要直接返回这段完整请求')
  await run()
  const first = await openHold(dave, id)
  await first.decide('REVISE', '需要降低每秒频率')
  const returned = await get(id)
  await mira('tasks/' + id + '/revisions', {
    version: returned.events.length,
    parentRevisionId: returned.revisions[0]!.id,
    kind: 'cache',
    instruction: '使用缓存，改变节奏',
  })
  await run()
  const second = await openHold(dave, id)
  await second.decide('APPROVE', '认可新版缓存')
  const seq = (await get(id)).events.length
  const history = await dave('holds/history')
  assert.equal(history.statusCode, 200)
  const records = history.json()
  assert.equal(records.length, 2)
  assert.equal(records[0].id, records[1].id)
  assert.equal(records[0].revision, 2)
  assert.equal(records[0].title, '缓存 60 秒')
  assert.equal(records[0].choice, 'APPROVE')
  assert.equal(records[0].result, 'READY')
  assert.match(records[0].inference, /2167/)
  assert.equal(records[1].revision, 1)
  assert.equal(records[1].title, '开放全球活动')
  assert.equal(records[1].choice, 'REVISE')
  assert.equal(records[1].result, 'AWAITING_REVISION')
  assert.match(records[1].inference, /12000/)
  assert.ok(records[1].noticedAt <= records[1].viewedAt && records[1].viewedAt <= records[1].decidedAt)
  assert.doesNotMatch(history.body, /receipt|binding|proof|requestDigest|patch|完整请求/)
  assert.deepEqual((await eve('holds/history')).json(), [])
  assert.deepEqual((await mira('holds/history')).json(), [])
  await changeRole('dave', { contextRead: [] })
  const restricted = await dave('holds/history')
  assert.equal(restricted.json().length, 2)
  assert.equal(restricted.json()[0].inference, null)
  assert.doesNotMatch(restricted.body, /12000 QPS|2167 QPS/)
  await changeRole('dave', { decide: [] })
  assert.deepEqual((await dave('holds/history')).json(), [])
  assert.equal((await get(id)).events.length, seq)
})
