import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setup } from './api.ts'
import { effectState, recordRelease, type Order } from '../../apps/control-plane/src/release-store.ts'

test('FLOW-02、03 模拟接收端按环境串行核对，重复受理不升代，另一个项目和线上保持隔离', async (t) => {
  const { as, project, store } = await setup(t)
  async function start(actor: string) {
    const call = await as(actor)
    const response = await call('threads', {
      project: 'activity',
      clientMessageId: randomUUID(),
      text: '讨论库存',
    })
    assert.equal(response.statusCode, 201)
    return response.json().id as string
  }
  const scope = { projectId: project.id, mode: 'activity' as const }
  const idA = await start('mira')
  const idB = await start('lin')
  function deploy(threadId: string, actorId: string, generation: number) {
    const order: Order = {
      ...scope,
      threadId,
      actorId,
      actorName: actorId,
      roleVersion: 1,
      action: 'DEPLOY_TEST',
      workflowVersion: 1,
      candidate: {
        id: randomUUID(),
        runId: randomUUID(),
        revisionId: randomUUID(),
        digest: '3'.repeat(64),
        number: 1,
      },
      threadVersion: 'initial',
      reviewId: randomUUID(),
      testGeneration: generation,
      liveGeneration: 0,
      previousAttempt: null,
    }
    return () => store.db.transaction((tx) => recordRelease(tx, order))
  }
  const first = deploy(idA, 'mira', 0)
  const results = await Promise.all([first(), first()])
  assert.equal(results[0].id, results[1].id)
  await assert.rejects(deploy(idB, 'lin', 0), /环境已变化/)
  const race = await Promise.allSettled([deploy(idA, 'mira', 1)(), deploy(idB, 'lin', 1)()])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  await store.db.transaction(async (tx) => {
    const env = await effectState(tx, scope, idA)
    assert.equal(env.test?.generation, 2)
    assert.equal(env.live, undefined)
    const brand = await effectState(tx, { ...scope, mode: 'brand' }, idA)
    assert.equal(brand.test, undefined)
    assert.deepEqual(brand.history, [])
  })
})
