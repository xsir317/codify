import assert from 'node:assert/strict'
import test from 'node:test'
import { session } from './session.ts'
import { readContext } from '../../apps/control-plane/src/profile.ts'
test('MCP 默认关，缺证时可开，已有充分依据时不查询，不能被工作 Agent 或人员借用', async (t) => {
  const { as, create, project, store, get } = await session(t)
  const manager = await as('alice'),
    owner = await as('mira')
  const settings = 'admin/projects/' + project.id + '/context'
  const load = async (id: string) => {
    const review = (await get(id)).workflow.reviews!.at(-1)!
    const snapshot = await readContext(store, project.id, review.snapshotId)
    assert.ok(snapshot)
    return { snapshot, review }
  }
  const profile = (await manager(settings)).json()
  assert.equal(!!profile.profile.mcp, false)
  const a = await load(await create('poll'))
  assert.deepEqual(a.snapshot.reads, [])
  profile.profile.mcp = true
  const saved = (await manager(settings, { profile: profile.profile, version: profile.version })).json()
  const full = await load(await create('poll'))
  assert.deepEqual(full.snapshot.reads, [])
  saved.profile.values.global = ''
  saved.profile.values.peak = ''
  saved.profile.values.capacity = ''
  assert.equal(
    (await manager(settings, { profile: saved.profile, version: saved.version })).statusCode,
    200,
  )
  const id = await create('poll')
  const b = await load(id)
  assert.equal(b.review.result?.decision, a.review.result?.decision)
  assert.equal(b.review.result?.inference, a.review.result?.inference)
  assert.deepEqual(
    b.snapshot.reads.map((r) => r.result),
    ['OK', 'OK'],
  )
  assert.equal(b.snapshot.metrics.filter((m) => m.source === 'MCP').length, 3)
  assert.equal(
    b.snapshot.metrics.some((m) => m.slot === 'regional'),
    true,
  )
  assert.doesNotMatch((await owner('tasks/' + id)).body, /get_service_capacity|MCP|10000|5000/)
  assert.equal((await owner('metrics/query', { tool: 'get_service_capacity' })).statusCode, 404)
})
