import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { session } from './session.ts'

test('M4-01 只读完成 → 追问 → 刷新，重传不另建任务，不产生候选、分支或 PR', async (t) => {
  const { as, run, get } = await session(t)
  const mira = await as('mira')
  const first = { project: 'activity', clientMessageId: randomUUID(), text: '库存为什么慢，先查别改' }
  const r = await mira('threads', first)
  assert.equal(r.statusCode, 201, r.body)
  const { id } = r.json()
  assert.equal((await mira('threads', first)).json().id, id)
  await run()
  const path = 'threads/' + id
  const view = (await mira(path)).json()
  assert.equal(view.status, 'OPEN')
  assert.equal(view.turns.length, 1)
  assert.match(view.turns[0].answer, /库存|轮询|请求/)
  const task = await get(view.turns[0].runId)
  assert.equal(task.status, 'COMPLETED')
  assert.equal(task.attempts.length, 1)
  assert.equal(task.workflow.delivery, undefined)
  const follow = { clientMessageId: randomUUID(), text: '那上次取数是什么时候？', version: view.version }
  for (let i = 0; i < 2; i++) {
    const r = await mira(path + '/messages', follow)
    assert.equal(r.statusCode, 200, r.body)
  }
  const updated = (await (await as('mira'))(path)).json()
  assert.equal(updated.turns.length, 2)
  assert.equal(updated.status, 'OPEN')
  assert.match(updated.turns[1].answer, /运行时/)
  assert.deepEqual(updated.candidates, [])
  assert.equal(updated.runs.length, 1)
  assert.equal((await (await as('bob'))(path)).statusCode, 404)
})
test('M4-01 回填旧任务可重放，保留旧链接、预警、已交付 PR 和执行历史', async (t) => {
  const { create, run, as, store, get } = await session(t)
  const mira = await as('mira')
  const paused = await create('poll')
  const id = await create('style')
  await run()
  const before = (await mira('tasks/' + id)).json()
  const pr = await mira('tasks/' + id + '/deliveries', {
    version: before.version,
    revisionId: before.revisionId,
  })
  assert.equal(pr.statusCode, 202, pr.body)
  await run()
  await run()
  const draft = await create('copy')
  await run()
  const legacy = await get(id)
  assert.equal(legacy.status, 'COMPLETED')
  const migration = readFileSync(
    new URL('../../apps/control-plane/drizzle/0008_threads.sql', import.meta.url),
    'utf8',
  )
  for (let i = 0; i < 2; i++)
    await store.db.$client.unsafe(migration.split('--> statement-breakpoint').at(-1)!)
  const old = (await mira('tasks/' + id)).json()
  const view = (await mira('threads/' + id)).json()
  assert.equal(view.status, 'OPEN')
  assert.deepEqual(view.runs[0].delivery, old.delivery)
  assert.ok(old.delivery.pr)
  assert.equal(old.threadId, id)
  const previous = (await mira('tasks/' + draft)).json()
  assert.equal(previous.threadId, draft)
  assert.ok(previous.canDeliver)
  assert.equal((await mira('tasks/' + draft + '/cancel', {})).statusCode, 409)
  const path = 'threads/' + draft
  const next = await mira(path + '/messages', {
    clientMessageId: randomUUID(),
    text: '修改按钮样式',
    version: (await mira(path)).json().version,
  })
  assert.equal(next.statusCode, 200, next.body)
  await run()
  assert.equal((await mira(path)).json().candidates.length, 2)
  assert.equal((await mira('tasks/' + draft)).json().canDeliver, false)
  assert.deepEqual(view.runs[0].events, legacy.events)
  assert.equal(view.turns.length, 1)
  assert.equal((await mira('threads/' + paused)).json().runs[0].status, 'PAUSED')
})
test('M4-02 停止本轮仍可追问。本人主动关闭，旧入口只读，关联继续重验项目和权限', async (t) => {
  const { as } = await session(t),
    mira = await as('mira'),
    bob = await as('bob')
  const first = { project: 'activity', clientMessageId: randomUUID(), text: '先查库存为什么慢，别改' }
  const start = (await mira('threads', first)).json()
  const path = 'threads/' + start.id,
    runPath = 'tasks/' + start.runs[0].id
  const close = (version: string) => mira(path + '/close', { version })
  assert.equal((await close(start.version)).statusCode, 409)
  assert.equal((await mira(runPath + '/cancel', {})).statusCode, 200)
  const after = (await mira(path)).json()
  assert.equal(after.status, 'OPEN')
  assert.equal(after.canClose, true)
  assert.equal((await close(start.version)).statusCode, 409)
  const input = { clientMessageId: randomUUID(), text: '这会影响实际下单吗？', version: after.version }
  const answer = (await mira(path + '/messages', input)).json()
  assert.equal(answer.turns.length, 2)
  assert.match(answer.turns[1].answer, /后端/)
  const related = { ...first, sourceId: start.id, clientMessageId: randomUUID() }
  assert.equal((await mira('threads', related)).statusCode, 409)
  assert.equal((await bob(path + '/close', { version: answer.version })).statusCode, 404)
  const end = (await close(answer.version)).json()
  assert.equal(end.status, 'CLOSED')
  assert.equal((await mira('threads')).json()[0].status, 'CLOSED')
  assert.equal((await bob('threads')).json().length, 0)
  assert.equal(
    (await mira(path + '/messages', { ...input, clientMessageId: randomUUID(), version: end.version }))
      .statusCode,
    409,
  )
  assert.equal((await bob('threads', related)).statusCode, 404)
  assert.equal((await mira('threads', { ...related, project: 'pr' })).statusCode, 409)
  const next = (await mira('threads', related)).json()
  assert.equal(next.sourceId, start.id)
  assert.equal(next.status, 'OPEN')
  assert.notEqual(next.id, start.id)
  assert.equal(next.candidates.length, 0)
})
