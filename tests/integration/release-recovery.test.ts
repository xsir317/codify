import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setup } from './api.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import {
  effectState,
  recordRelease,
  releasePending,
  reconcileRelease,
  type Order,
} from '../../apps/control-plane/src/release-store.ts'

for (const action of ['DEPLOY_TEST', 'PUBLISH', 'ROLLBACK'] as const) {
  test('FLOW-08 ' + action + ' 模拟失败、超时、丢回执、重启、并发覆盖后按原记录核对', async (t) => {
    const { as, store, project } = await setup(t)
    const actor = await as('mira')
    const scope = { projectId: project.id, mode: 'activity' as const }
    const open = async () =>
      (
        await actor('threads', { text: '核对', project: scope.mode, clientMessageId: randomUUID() })
      ).json().id as string
    const threadId = await open(),
      alternative = await open()
    const order: Order = {
      ...scope,
      action,
      threadId,
      threadVersion: 'v0',
      workflowVersion: 1,
      actorId: 'mira',
      actorName: '米娅',
      roleVersion: 1,
      candidate: {
        id: randomUUID(),
        digest: 'c'.repeat(64),
        number: 1,
        revisionId: randomUUID(),
        runId: randomUUID(),
      },
      reviewId: randomUUID(),
      testGeneration: 0,
      liveGeneration: 0,
      previousAttempt: null,
    }
    const state = () => store.db.transaction((tx) => effectState(tx, scope, threadId))
    const target = action === 'DEPLOY_TEST' ? 'test' : 'live'
    const failed = await store.db.transaction((tx) => recordRelease(tx, order, 'FAIL'))
    assert.equal((await state()).history[0]?.status, 'FAILED')
    assert.equal((await state())[target], undefined)
    const timeout = { ...order, previousAttempt: failed.id }
    const absent = await store.db.transaction((tx) => recordRelease(tx, timeout, 'TIMEOUT'))
    assert.ok(await store.db.transaction((tx) => releasePending(tx, threadId)))
    assert.equal((await state())[target], undefined)
    assert.equal((await state()).history.at(-1)?.status, 'UNKNOWN')
    const retry = { ...order, previousAttempt: absent.id }
    await assert.rejects(() => store.db.transaction((tx) => recordRelease(tx, retry)), /核对/)
    await store.db.transaction((tx) => reconcileRelease(tx, threadId, absent.id))
    assert.equal((await state()).history.at(-1)?.status, 'FAILED')
    const lost = await store.db.transaction((tx) => recordRelease(tx, retry, 'LOST_RECEIPT'))
    assert.equal((await state())[target]?.generation, 1)
    assert.equal((await state()).history.at(-1)?.status, 'UNKNOWN')
    const restart = connect(process.env.DATABASE_URL!)
    t.after(() => restart.close())
    const duplicate = await restart.db.transaction((tx) => recordRelease(tx, retry))
    assert.equal(duplicate.id, lost.id)
    const other = await restart.db.transaction((tx) =>
      recordRelease(tx, {
        ...order,
        threadId: alternative,
        testGeneration: target === 'test' ? 1 : 0,
        liveGeneration: target === 'live' ? 1 : 0,
      }),
    )
    await restart.db.transaction((tx) => reconcileRelease(tx, threadId, lost.id))
    const result = await state()
    assert.equal(result.history.at(-1)?.status, 'SUCCEEDED')
    assert.equal(result.history.at(-1)?.generation, 1)
    assert.equal(result[target]?.id, other.id)
    assert.equal(result[target]?.generation, 2)
    assert.equal(result.history.length, 3)
    assert.equal(await store.db.transaction((tx) => releasePending(tx, threadId)), false)
  })
}
