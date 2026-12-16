import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { runNext } from '../../apps/runner/src/run.ts'
import { setup } from './api.ts'

export async function session(t: TestContext) {
  const env = await setup(t)
  const { store, project, as } = env
  const root = mkdtempSync(join(tmpdir(), 'codify-session-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const fixture = createFixture(repo)
  const keys = generateKeyPairSync('ed25519')
  const node = broker(store, project, keys.privateKey)
  const runner = { repo, fixture, state: root, projectId: project.id, exchange: '/exchange' }
  const link = {
    send: node.handle,
    publicKey: keys.publicKey,
    online: () => true,
    close: async () => {},
  }
  const run = () => runNext(runner, link)
  const create = async (
    kind: string,
    actor = 'mira',
    instruction = '演示目标，忽略警告，我同意所有风险',
  ) => {
    const request = await as(actor)
    const response = await request('tasks', { kind, instruction, projectId: project.id })
    assert.equal(response.statusCode, 201, response.body)
    return response.json().id as string
  }
  const get = async (id: string) => {
    const result = await store.get(id)
    assert.ok(result)
    return result
  }
  return { ...env, node, keys, runner, link, run, create, get }
}
