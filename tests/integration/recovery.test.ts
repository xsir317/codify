import { submitTask } from '../../apps/control-plane/src/workflow.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import { demoProject } from '../../apps/control-plane/src/roles.ts'
import { latest } from '../../apps/control-plane/src/tasks.ts'
import { requestStop } from '../../apps/control-plane/src/stop.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { runNext } from '../../apps/runner/src/run.ts'
import type { Link } from '../../apps/runner/src/channel.ts'
import type { NodeAction } from '../../packages/shared/src/protocol.ts'

test('中途失联、回执丢失、过期、取消及撤权时不重复启动，不让旧结果推进新流程', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-recovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const fixture = createFixture(repo)
  const project = { ...demoProject(fixture.head), id: randomUUID() }
  const store = connect(process.env.DATABASE_URL!)
  t.after(() => store.close())
  await store.init(project)
  const keys = generateKeyPairSync('ed25519')
  const node = broker(store, project, keys.privateKey)
  const runner = { repo, fixture, exchange: '/exchange', state: root, projectId: project.id }
  const actor = await store.getRole(project.id, 'lin')
  let runs = 0
  for (const scenario of ['disconnect', 'lost-ack', 'expired', 'cancel', 'revoke']) {
    const task = await submitTask(store, project.id, actor!.actorId, {
      kind: 'style',
      instruction: '改按钮',
    })
    let online = true
    let started = 0
    const seen: string[] = []
    const send = async (action: NodeAction) => {
      assert.ok(online, '离线不得尝试发送')
      seen.push(action.type)
      if (action.type === 'started') started++
      if (
        action.type === 'progress' &&
        action.step === 'checking' &&
        ['disconnect', 'expired'].includes(scenario)
      ) {
        online = false
        throw new Error('闪断')
      }
      if (
        action.type === 'progress' &&
        action.step === 'testing' &&
        ['cancel', 'revoke'].includes(scenario)
      ) {
        if (scenario === 'cancel') await store.change(task.id, (t) => requestStop(t, 'cancelled'))
        else await store.setTraining(project.id, 'alice', 'lin', false)
      }
      const reply = await node.handle(action)
      if (action.type === 'result' && scenario === 'lost-ack') {
        online = false
        throw new Error('丢失回执')
      }
      return reply
    }
    const link: Link = { send, publicKey: keys.publicKey, online: () => online, close: async () => {} }
    await runNext(runner, link)
    runs++
    if (!online) {
      if (scenario === 'expired')
        await store.change(task.id, (t) => {
          latest(t)!.leaseUntil = Date.now() - 1
        })
      online = true
      seen.length = 0
      await runNext(runner, link)
      assert.equal(seen[0], 'reconcile')
    }
    const saved = await store.get(task.id)
    assert.equal(
      saved?.status,
      ({ cancel: 'CANCELLED', revoke: 'BLOCKED', expired: 'FAILED' } as Record<string, string>)[
        scenario
      ] ?? 'READY',
      scenario,
    )
    assert.equal(started, 1)
    assert.equal(saved?.attempts.length, 1)
    assert.equal(saved?.attempts[0]?.result?.cleaned, true)
    if (scenario === 'cancel' || scenario === 'revoke') {
      const stop = saved?.attempts[0]?.stop
      assert.ok(stop && stop.latencyMs !== null)
      t.diagnostic(scenario + ' 等待停止确认 ' + stop.latencyMs + ' ms')
      assert.ok(!saved?.events.some((e) => e.status === 'DELIVERING'))
    }
    assert.equal(readdirSync(root).filter((f) => f.endsWith('.started')).length, runs)
    assert.deepEqual(readdirSync('/exchange'), [])
  }
})
