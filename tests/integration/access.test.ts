import { strict as assert } from 'node:assert'
import test from 'node:test'
import { setup } from './api.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { generateKeyPairSync } from 'node:crypto'
test('范围确认与拒绝独立存储，确认前不占 Runner，派单只含允许部分', async (t) => {
  const { store, project, as } = await setup(t)
  const lin = await as('lin'),
    alice = await as('alice')
  const pipeline = broker(store, project, generateKeyPairSync('ed25519').privateKey)
  async function create(kind: string) {
    const res = await lin('tasks', { projectId: project.id, kind, instruction: '混合请求' })
    assert.equal(res.statusCode, 201)
    return (await lin('tasks/' + res.json().id)).json()
  }
  const mixed = await create('mixed')
  assert.equal(mixed.status, 'AWAITING_SCOPE')
  assert.equal(mixed.handoff.status, 'DRAFT')
  assert.equal((await create('price')).status, 'ESCALATED')
  const denied = await create('production')
  assert.equal(denied.status, 'BLOCKED')
  assert.match(denied.events.at(-1).message, /生产/)
  assert.equal((await pipeline.next()).type, 'idle')
  const path = 'tasks/' + mixed.id + '/scope'
  const body = { version: mixed.version, choice: 'INDEPENDENT' }
  assert.equal((await alice(path, body)).statusCode, 403)
  assert.equal((await lin(path, { ...body, send: true })).statusCode, 400)
  assert.equal((await pipeline.next()).type, 'idle')
  const replies = await Promise.all([lin(path, body), lin(path, body)])
  assert.deepEqual(replies.map((r) => r.statusCode).sort(), [200, 409])
  const packet = await pipeline.next()
  assert.equal(packet.type, 'dispatch')
  assert.equal(packet.packet.work.kind, 'style')
  assert.equal((await store.get(mixed.id))?.workflow.handoff?.status, 'DRAFT')
})
