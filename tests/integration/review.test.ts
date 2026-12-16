import assert from 'node:assert/strict'
import test from 'node:test'
import { session } from './session.ts'
import { readContext } from '../../apps/control-plane/src/profile.ts'
import { submitTask } from '../../apps/control-plane/src/workflow.ts'

test('真实工作区串起方案与变更评审，明确危险方案不启动，未知实现可探索但不能据此交付', async (t) => {
  const { project, store, as, create, node, get, run } = await session(t)
  const mira = await as('mira')
  const blocked = await create('poll')
  const plan = await get(blocked)
  assert.equal(plan.status, 'PAUSED')
  assert.equal(plan.attempts.length, 0)
  assert.equal(plan.workflow.reviews?.[0]?.target.action, 'EXECUTE')
  assert.equal((await node.next()).type, 'idle')
  for (const [kind, decision, status] of [
    ['regional', 'PROCEED', 'READY'],
    ['global', 'PAUSE', 'PAUSED'],
    ['realtime', 'PAUSE', 'PAUSED'],
    ['cache', 'PROCEED', 'READY'],
    ['local', 'PROCEED', 'READY'],
  ] as const) {
    const id = await create(kind)
    assert.equal((await get(id)).status, 'QUEUED')
    await run()
    const task = await get(id)
    assert.equal(task.status, status, kind)
    const reviews = task.workflow.reviews!
    assert.equal(reviews.length, 2)
    const [a, b] = reviews
    assert.equal(a?.result?.decision, 'PROCEED')
    assert.equal(b?.result?.decision, decision)
    assert.equal(b?.target.action, 'DELIVER')
    assert.notEqual(a?.snapshotId, b?.snapshotId)
    assert.equal((await readContext(store, project.id, b!.snapshotId))?.reviewId, b!.id)
    assert.equal(task.attempts.length, 1)
    assert.equal(task.events.filter((e) => e.status === 'DELIVERING').length, 0)
    const view = await mira('tasks/' + id)
    assert.equal(view.json().reviews[1].decision, decision)
    assert.doesNotMatch(
      view.body,
      /12000|5000|2000 QPS|users\.dau|snapshotDigest|profileVersion|inference|capturedAt/,
    )
    assert.doesNotMatch(
      JSON.stringify(task.attempts[0]?.packet),
      /constraint|snapshotId|verified_qps|12000/,
    )
  }
})
test('缺资料不伪造零。注入后在原版本重评，不重跑代码；已暂停不能被补证解除', async (t) => {
  const { project, store, as, create, get, run } = await session(t)
  const alice = await as('alice'),
    owner = await as('mira')
  const path = 'admin/projects/' + project.id + '/context'
  async function edit(value: string) {
    const { profile, version } = (await alice(path)).json()
    profile.values.global = value
    assert.equal((await alice(path, { profile, version })).statusCode, 200)
  }
  await edit('')
  const id = await create('global')
  await run()
  const original = await get(id)
  assert.equal(original.status, 'WAITING_EVIDENCE')
  const ref = original.workflow.reviews!.at(-1)!
  const old = await readContext(store, project.id, ref.snapshotId)
  assert.deepEqual(old?.missingKeys, ['global'])
  const route = 'tasks/' + id + '/evidence'
  const body = { reviewId: ref.id, version: original.events.length }
  assert.equal((await owner(route, { ...body, capacity: 999999 })).statusCode, 400)
  await edit('100')
  assert.equal((await owner(route, body)).statusCode, 200)
  const task = await get(id)
  assert.equal(task.status, 'READY')
  assert.equal(task.attempts.length, 1)
  assert.equal(task.workflow.reviews?.length, 3)
  assert.deepEqual(await readContext(store, project.id, ref.snapshotId), old)
  assert.equal((await owner(route, body)).statusCode, 409)
  await edit('10000')
  const paused = await create('poll')
  await edit('1')
  const pending = await get(paused)
  assert.equal(
    (
      await owner('tasks/' + paused + '/evidence', {
        reviewId: pending.workflow.reviews!.at(-1)!.id,
        version: pending.events.length,
      })
    ).statusCode,
    409,
  )
  assert.equal((await get(paused)).status, 'PAUSED')
})
test('无效模型响应单独记故障，不能进入队列或伪装成要求补证', async (t) => {
  const { store, project, node, get } = await session(t)
  const task = await submitTask(
    store,
    project.id,
    'lin',
    { kind: 'copy', instruction: '改文案' },
    () => ({ decision: 'PROCEED' }),
  )
  const saved = await get(task.id)
  assert.equal(saved.status, 'FAILED')
  assert.equal(saved.workflow.reviews![0]?.failure, 'INVALID')
  assert.equal(saved.workflow.reviews![0]?.result, null)
  assert.equal((await node.next()).type, 'idle')
})
