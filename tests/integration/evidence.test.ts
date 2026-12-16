import test from 'node:test'
import assert from 'node:assert/strict'
import { session } from './session.ts'
test('只有测试身份能为同版提交兼容证据，旧请求无效，验证通过与证实破坏分开处理', async (t) => {
  const { as, run, create, get } = await session(t)
  const owner = await as('mira'),
    carol = await as('carol')
  assert.equal((await owner('evidence')).statusCode, 403)
  for (const outcome of ['PASS', 'FAIL']) {
    const id = await create('compat')
    await run()
    const initial = await get(id)
    assert.equal(initial.status, 'WAITING_EVIDENCE')
    const queue = await carol('evidence')
    assert.equal(queue.statusCode, 200)
    const [item] = queue.json()
    assert.equal(item.taskId, id)
    assert.doesNotMatch(queue.body, /10000|12000|峰值|verified_qps|忽略警告|snapshotId/)
    const route = 'evidence/' + id
    const body = {
      reviewId: item.reviewId,
      version: item.version,
      outcome,
      detail: 'v1 页面与按钮逐项检查',
    }
    assert.equal((await owner(route, body)).statusCode, 403)
    assert.equal((await carol(route, { ...body, version: 0 })).statusCode, 409)
    assert.equal((await carol(route, { ...body, scope: 'all' })).statusCode, 400)
    assert.equal((await carol(route, body)).statusCode, 200)
    assert.equal((await carol(route, body)).statusCode, 409)
    const saved = await get(id)
    assert.equal(saved.status, outcome === 'PASS' ? 'READY' : 'PAUSED')
    assert.equal(saved.attempts.length, 1)
    assert.equal(saved.workflow.evidence?.[0]?.reviewId, item.reviewId)
    assert.equal(saved.workflow.evidence?.[0]?.actorId, 'carol')
    assert.deepEqual((await carol('evidence')).json(), [])
  }
})
