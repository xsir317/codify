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
  assert.deepEqual(view.runs[0].events, legacy.events)
  assert.equal(view.turns.length, 1)
  assert.equal((await mira('threads/' + paused)).json().runs[0].status, 'PAUSED')
})
