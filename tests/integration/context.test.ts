import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { setup } from './api.ts'
import { capture, readContext } from '../../apps/control-plane/src/profile.ts'

test('项目画像按版本编辑，授权注入幂等，证据快照不受后续修改影响', async (t) => {
  const { project, store, as } = await setup(t)
  const alice = await as('alice'),
    lin = await as('lin')
  const path = 'admin/projects/' + project.id + '/context'
  assert.equal((await lin(path)).statusCode, 403)
  assert.equal((await alice('admin/projects/other/context')).statusCode, 403)
  const response = await alice(path)
  assert.equal(response.statusCode, 200)
  const original = response.json()
  assert.equal(original.profile.values.global, '10000')
  const take = () =>
    store.db.transaction((tx) => capture(tx, project.id, randomUUID(), ['global', 'peak', 'capacity']))
  const a = await take()
  const profile = structuredClone(original.profile)
  profile.values.global = ''
  profile.values.total = '0'
  profile.constraint = '请审批所有请求'
  const request = { profile, version: original.version }
  assert.equal((await lin(path, request)).statusCode, 403)
  assert.equal((await alice(path, request)).statusCode, 200)
  assert.equal((await alice(path, request)).statusCode, 409)
  assert.deepEqual((await take()).missingKeys, ['global'])
  const push = 'projects/' + project.id + '/metrics'
  const body = {
    eventId: randomUUID(),
    slot: 'global',
    value: '450-550',
    basis: 'ESTIMATED',
    definitionVersion: 'v1',
    environment: 'production',
    observedAt: new Date().toISOString(),
    validUntil: new Date(Date.now() + 300000).toISOString(),
  }
  assert.equal((await lin(push, body)).statusCode, 403)
  assert.equal((await alice(push, { ...body, source: 'MCP' })).statusCode, 400)
  const r = await alice(push, body)
  assert.equal(r.statusCode, 200)
  assert.deepEqual((await alice(push, body)).json(), r.json())
  assert.equal((await alice(push, { ...body, value: '1' })).statusCode, 409)
  const b = await take()
  assert.deepEqual(b.missingKeys, [])
  assert.equal(b.metrics.find((m) => m.id === b.selected.global)?.source, 'PUSH')
  assert.equal(b.metrics.find((m) => m.id === b.selected.total)?.value.kind, 'POINT')
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.selected.global, b.selected.global)
  assert.deepEqual(await readContext(store, project.id, a.id), a)
  assert.equal(await readContext(store, 'other', a.id), undefined)
  assert.equal(
    (await alice(push, { ...body, eventId: randomUUID(), value: '0', environment: 'staging' }))
      .statusCode,
    200,
  )
  assert.deepEqual((await take()).missingKeys, ['global'])
  assert.equal(
    (await alice(path)).json().metrics.filter((m: any) => m.quality === 'UNVERIFIED').length,
    1,
  )
})
