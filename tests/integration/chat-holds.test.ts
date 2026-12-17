import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { session } from './session.ts'
import { openHold } from './hold.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'

async function start(t: test.TestContext, text: string, actor = 'mira') {
  const env = await session(t)
  const call = await env.as(actor)
  const create = async (text: string, sourceId?: string) => {
    const res = await call('threads', {
      project: 'activity',
      text,
      sourceId,
      clientMessageId: randomUUID(),
    })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<ThreadView>()
  }
  const initial = await create(text)
  const url = 'threads/' + initial.id
  const get = async () => (await call(url)).json<ThreadView>()
  const send = async (text: string) => {
    const res = await call(url + '/messages', {
      text,
      version: (await get()).version,
      clientMessageId: randomUUID(),
    })
    assert.equal(res.statusCode, 200, res.body)
    return res.json<ThreadView>()
  }
  return { ...env, call, create, url, initial, read: get, send }
}
test('CHAT-06、09 暂停中可查证、讨论、关闭。旧裁决不能生效，关联继续须重新人工确认', async (t) => {
  const { as, initial, read, create, url, send, call, run } = await start(t, '全球每秒回源')
  const dave = await as('dave')
  const first = initial.runs[0]!
  assert.equal(first.status, 'PAUSED')
  const ticket = await openHold(dave, first.id)
  assert.equal((await send('改成 15 秒会怎样')).runs.length, 1)
  assert.equal((await send('刷新本地数据')).runs.length, 1)
  await send('库存为什么慢，先查别改')
  await run()
  const current = await read()
  assert.equal(current.runs[1]!.status, 'COMPLETED')
  assert.equal((await call(url + '/close', { version: current.version })).statusCode, 200)
  assert.equal((await ticket.decide('APPROVE')).statusCode, 409)
  assert.equal((await dave('holds')).json().length, 0)
  const related = await create('刷新本地数据', initial.id)
  assert.equal(related.runs[0]!.status, 'PAUSED')
  assert.equal(related.runs[0]!.advice.length, 0)
  assert.equal(related.runs[0]!.attemptCount, 0)
  const next = await openHold(dave, related.runs[0]!.id)
  assert.equal((await next.decide('APPROVE')).statusCode, 200)
  assert.equal((await read()).runs[0]!.status, 'PAUSED')
})
test('CHAT-06 Dave 退回交付，发起人讨论后明确修订，按上版增量检查并再次暂停', async (t) => {
  const { as, initial, read, send, call, run, get } = await start(t, '开放全球活动')
  await run()
  const dave = await as('dave')
  const id = initial.runs[0]!.id
  const ticket = await openHold(dave, id)
  const before = (await read()).candidates[0]!
  assert.equal((await ticket.decide('REVISE', '请改成缓存 60 秒')).statusCode, 200)
  const feedback = await send('缓存 60 秒')
  assert.equal(feedback.runs.length, 1)
  const first = feedback.runs[0]!
  assert.equal(first.status, 'AWAITING_REVISION')
  assert.equal(first.revisionCount, 1)
  const revised = await call('tasks/' + id + '/revisions', {
    kind: 'cache',
    instruction: '确认改成缓存 60 秒',
    parentRevisionId: first.revisionId,
    version: first.version,
  })
  assert.equal(revised.statusCode, 200, revised.body)
  await run()
  const result = await read()
  assert.equal(result.runs[0]!.status, 'PAUSED')
  assert.equal(result.candidates.length, 2)
  assert.equal((await get(id)).workflow.chat?.parent?.id, before.id)
  assert.equal(result.runs[0]!.history.length, 1)
  const again = await openHold(dave, id)
  assert.equal((await again.decide('APPROVE')).statusCode, 200)
  assert.equal((await read()).runs[0]!.status, 'READY')
  assert.equal((await call('threads/' + result.id + '/releases')).json().history.length, 0)
})
test('CHAT-07 回收当前身份可见历史与页面权限后，回放及后续委托均按新授权裁剪', async (t) => {
  const { changeRole, read, send, run } = await start(t, '排查库存', 'dave')
  await run()
  const diagnosis = (await read()).runs[0]!.diagnosis!
  assert.ok(diagnosis.commit)
  await send('只加上次更新时间')
  await run()
  assert.equal((await read()).candidates.length, 1)
  await changeRole('dave', {
    repo: { read: ['activity/**'], denyRead: ['activity/page/**'], write: [], history: false },
    contextRead: [],
  })
  const updated = await read()
  assert.equal(updated.candidates[0]!.patch, null)
  assert.deepEqual(updated.candidates[0]!.delta, [])
  assert.ok(!JSON.stringify(updated).includes(diagnosis.commit!))
  assert.ok(!JSON.stringify(updated).includes('data-stock-time'))
  assert.equal((await send('修改按钮样式')).runs.length, 2)
})
test('CHAT-08、ADP-02 执行中拒绝第二个普通请求，不另开工作区也不进入会话', async (t) => {
  const { call, url, initial, send, run, read } = await start(t, '只加上次更新时间')
  const conflict = await call(url + '/messages', {
    text: '排查库存',
    version: initial.version,
    clientMessageId: randomUUID(),
  })
  assert.equal(conflict.statusCode, 409, conflict.body)
  assert.match(conflict.json().message, /等待本轮/)
  const busy = await read()
  assert.equal(busy.runs.length, 1)
  assert.equal(busy.turns.length, 1)
  assert.equal((await call('me')).json().mock.publish, true)
  await run()
  assert.match((await read()).turns[0]!.answer, /时间.*频率/)
  assert.match((await send('我上一条说了什么？')).turns.at(-1)!.answer, /只加上次更新时间/)
})
test('CHAT-06 放弃暂停轮后保留可见候选和限制，原候选仍不可交付', async (t) => {
  const { run, call, read, send, url } = await start(t, '开放全球活动')
  await run()
  const first = (await read()).runs[0]!
  const { version, revisionId } = first
  const stop = 'tasks/' + first.id + '/cancel'
  assert.equal((await call(stop, {})).statusCode, 409)
  assert.equal((await call(stop, { version, revisionId })).statusCode, 200)
  const cancelled = await read()
  assert.equal(cancelled.status, 'OPEN')
  assert.ok(cancelled.candidates[0]?.patch)
  assert.equal((await call(url + '/releases')).json().actions.DEPLOY_TEST.binding, undefined)
  const second = await send('缓存 60 秒')
  assert.equal(second.runs.length, 2)
  await run()
  assert.equal((await read()).runs[1]!.status, 'PAUSED')
})
