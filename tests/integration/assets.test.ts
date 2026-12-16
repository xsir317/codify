import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { demoProject } from '../../apps/control-plane/src/roles.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import { assetService } from '../../apps/control-plane/src/assets.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
test('仅项目管理员可导入和补录，草稿不生效，并发确认不覆盖且永不赋权', async (t) => {
  const store = connect(process.env.DATABASE_URL!)
  t.after(() => store.close())
  const project = { ...demoProject('a'.repeat(40)), id: randomUUID() }
  await store.init(project)
  const api = assetService(store, project.id)
  const pipeline = broker(store, project, generateKeyPairSync('ed25519').privateKey)
  const original = await store.getRole(project.id, 'lin')
  await assert.rejects(api.start('lin'))
  async function preview() {
    const draft = await api.start('alice')
    const response = await pipeline.next()
    assert.equal(response.type, 'import')
    assert.equal(response.job.id, draft.id)
    const metadata = { directories: ['page', 'other'], owners: '/page/ @design' }
    await pipeline.handle({ type: 'metadata', job: response.job, metadata })
    return draft.id
  }
  const a = await preview()
  const b = await preview()
  assert.equal((await api.get('alice')).rules.length, 0)
  assert.equal((await api.get('alice', a)).draft?.rows.length, 2)
  const rules = [
    { path: 'page', owner: 'lin' },
    { path: 'other', owner: 'carol' },
  ]
  await assert.rejects(api.confirm('bob', a, 1, rules))
  await assert.rejects(api.confirm('alice', a, 0, rules))
  await assert.rejects(api.confirm('alice', a, 1, [{ path: 'missing', owner: 'dave' }]))
  await assert.rejects(api.confirm('alice', a, 1, [...rules, ...rules]))
  await api.confirm('alice', a, 1, rules)
  await api.confirm('alice', a, 1, rules)
  await assert.rejects(api.confirm('alice', b, 1, rules))
  const state = await api.get('alice')
  assert.equal(state.version, 1)
  assert.deepEqual(state.rules, rules)
  assert.deepEqual(await store.getRole(project.id, 'lin'), original)
  assert.deepEqual(await store.list(project.id), [])
  const pending = await api.start('alice')
  const next = await pipeline.next()
  assert.equal(next.type, 'import')
  await pipeline.handle({
    type: 'metadata',
    job: next.job,
    metadata: { directories: ['../unsafe'], owners: null },
  })
  const failed = await api.get('alice', pending.id)
  assert.equal(failed.draft?.state, 'failed')
  assert.deepEqual(failed.rules, rules)
  assert.equal((await pipeline.next()).type, 'idle')
})
