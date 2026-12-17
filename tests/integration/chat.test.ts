import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { session } from './session.ts'

const message = (text: string) => ({ clientMessageId: randomUUID(), text })
test('M4-03 讨论和澄清不执行。明确只加时间后独立核验，过期页面、并发或重复指令不能多做一次', async (t) => {
  const { as, run, get } = await session(t)
  const mira = await as('mira')
  const first = (await mira('threads', { project: 'activity', ...message('改成 15 秒会怎样') })).json()
  const path = 'threads/' + first.id
  assert.equal(first.runs.length, 0)
  assert.match(first.turns[0].answer, /负载/)
  const ask = (
    await mira(path + '/messages', { version: first.version, ...message('按刚才的改') })
  ).json()
  assert.equal(ask.runs.length, 0)
  assert.match(ask.turns[1].answer, /明确/)
  const input = { ...message('只加上次更新时间，别改频率'), version: ask.version }
  const results = await Promise.all([mira(path + '/messages', input), mira(path + '/messages', input)])
  assert.equal(results[0]!.statusCode, 200, results[0]!.body)
  assert.deepEqual(results[0]!.json(), results[1]!.json())
  assert.equal(
    (await mira(path + '/messages', { ...input, clientMessageId: randomUUID() })).statusCode,
    409,
  )
  const view = results[0]!.json()
  assert.equal(view.runs.length, 1)
  assert.equal(view.runs[0].status, 'QUEUED')
  await run()
  const current = await get(view.runs[0].id)
  assert.equal(current.status, 'READY', JSON.stringify(current.events))
  assert.equal(current.attempts.length, 1)
  assert.equal(current.workflow.reviews?.length, 2)
})
test('M4-04 逐版改时间、标签、窄屏，重复修改、停止本轮、讨论和旧版按钮不替换现版', async (t) => {
  const { as, run, get } = await session(t)
  const mira = await as('mira')
  const first = (await mira('threads', { project: 'pr', ...message('只加上次更新时间') })).json()
  const path = 'threads/' + first.id
  const read = async () => (await mira(path)).json()
  const send = async (text: string) => {
    const res = await mira(path + '/messages', { ...message(text), version: (await read()).version })
    assert.equal(res.statusCode, 200, res.body)
    return res.json()
  }
  await run()
  const start = await read()
  assert.equal(start.candidates.length, 1)
  const v1 = start.candidates[0],
    orig = start.runs[0]
  assert.equal(v1.preview.timestampLabel, '上次更新时间')
  assert.equal(orig.canDeliver, true)
  await send('把标签改成上次获取库存')
  const deliver = () =>
    mira('tasks/' + orig.id + '/deliveries', { version: orig.version, revisionId: orig.revisionId })
  assert.equal((await deliver()).statusCode, 409)
  await run()
  const second = await read()
  const v2 = second.candidates[1]
  assert.equal(v2.preview.timestampLabel, '上次获取库存')
  assert.equal(v2.delta[0].before.text, v1.patch.changes[0].after.text)
  assert.equal((await get(v2.runId)).workflow.chat?.parent?.id, v1.id)
  assert.equal(second.runs[0].canDeliver, false)
  assert.equal((await deliver()).statusCode, 409)
  await send('把标签改成上次获取库存')
  await run()
  assert.equal((await read()).candidates.length, 2)
  const third = await send('再改一下小屏排版')
  assert.equal((await mira('tasks/' + third.runs.at(-1).id + '/cancel', {})).statusCode, 200)
  const feedback = await send('测试问为什么切到后台再回来，时间没变？')
  assert.equal(feedback.candidates.length, 2)
  assert.equal(feedback.runs[1].canDeliver, true)
  await send('再改一下小屏排版')
  await run()
  const end = await read()
  assert.equal(end.candidates.length, 3)
  assert.equal(end.candidates[2].preview.compact, true)
  assert.equal(end.candidates[2].preview.timestampLabel, '上次获取库存')
  assert.equal(end.candidates[2].delta.length, 1)
  assert.equal(end.candidates[2].patch.changes.length, 2)
})
test('M4-07 旧单轮链接返回对话位置，迟到的停止操作不能撤销已核验草稿或修改旧版本', async (t) => {
  const { as, run } = await session(t)
  const mira = await as('mira')
  const thread = (await mira('threads', { project: 'pr', ...message('修改按钮样式') })).json()
  const task = 'tasks/' + thread.runs[0].id
  await run()
  assert.equal((await mira(task + '/cancel', {})).statusCode, 409)
  const before = (await mira(task)).json()
  assert.equal(before.threadId, thread.id)
  assert.equal(before.canDeliver, true)
  const path = 'threads/' + thread.id
  const version = (await mira(path)).json().version
  await mira(path + '/messages', { ...message('修改活动文案'), version })
  await run()
  assert.equal((await mira(task)).json().canDeliver, false)
  assert.equal((await mira(path)).json().candidates.length, 2)
  assert.equal(
    (await mira('tasks')).json().some((r: { id: string }) => r.id === before.id),
    false,
  )
})
