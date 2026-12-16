import { strict as assert } from 'node:assert'
import test, { type TestContext } from 'node:test'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { session } from './session.ts'
import { runNext } from '../../apps/runner/src/run.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { textGit } from '../../apps/runner/src/git.ts'
import { sampleRemote } from '../../apps/runner/src/local-delivery.ts'
import type { NodeAction } from '../../packages/shared/src/protocol.ts'

async function pending(t: TestContext) {
  const env = await session(t)
  const { as, create, run, link, runner, project, keys, store } = env
  const lin = await as('lin')
  const id = await create('style', 'lin')
  const path = 'tasks/' + id
  const view = async () => (await lin(path)).json()
  await run()
  const { revisionId, version } = await view()
  const accepted = await lin(path + '/deliveries', { revisionId, version })
  assert.equal(accepted.statusCode, 202)
  const { deliveryId } = accepted.json()
  const endpoint = path + '/deliveries/' + deliveryId + '/recover'
  const recover = async (action: 'CHECK' | 'RETRY') =>
    lin(endpoint, { action, version: (await view()).version })
  const prs = join(runner.state, 'prs')
  const remote = sampleRemote(runner)
  const calls: string[] = []
  const again = async (hook?: (a: NodeAction) => Promise<NodeAction>) => {
    const node = broker(store, project, keys.privateKey)
    return runNext(runner, {
      ...link,
      send: async (a) => {
        calls.push(a.type + ('step' in a ? ' ' + a.step : ''))
        return node.handle(hook ? await hook(a) : a)
      },
    })
  }
  return { ...env, again, lin, view, prs, remote, deliveryId, endpoint, recover, path, calls, id }
}

test('推送和建 PR 后各丢失一次回执。重启先只读核对，每步只签发一次，重复回执没有额外效果', async (t) => {
  const { again, view, prs, deliveryId, calls, node, remote } = await pending(t)
  const sent: NodeAction[] = []
  for (const step of ['PUSH', 'PR']) {
    await assert.rejects(
      again(async (a) => {
        if (a.type === 'delivery:receipt') {
          assert.equal(a.step, step)
          sent.push(a)
          throw Error('回执丢失')
        }
        return a
      }),
      /回执丢失/,
    )
    assert.equal((await view()).delivery.phase, 'ISSUED')
    assert.equal((await node.next()).type, 'delivery:probe')
    await again()
    assert.equal((await view()).delivery.phase, step === 'PUSH' ? 'PENDING' : 'DONE')
    assert.equal((await node.handle(sent.at(-1)!)).type, 'ok')
  }
  assert.deepEqual(
    calls.filter((c) => c.includes('authorize')),
    ['delivery:authorize PUSH', 'delivery:authorize PR'],
  )
  assert.equal((await node.next()).type, 'idle')
  assert.deepEqual(readdirSync(prs), [deliveryId + '.json'])
  const final = await view()
  assert.equal(final.status, 'COMPLETED')
  assert.equal(textGit(remote, 'rev-parse', final.delivery.branch), final.delivery.commit)
  assert.equal(final.events.filter((e: { status: string }) => e.status === 'COMPLETED').length, 1)
})

test('已推送，建 PR 前掉线。先核实缺失再明确重试，只补 PR，重试不接受他人或旧页面', async (t) => {
  const { as, lin, link, runner, again, view, prs, deliveryId, endpoint, remote, calls, node } =
    await pending(t)
  await again()
  const partial = await view()
  const ref = join(remote, 'refs', 'heads', partial.delivery.branch)
  const stamp = statSync(ref).mtimeMs
  await assert.rejects(
    runNext(runner, {
      ...link,
      send: async (a) => {
        const reply = await link.send(a)
        if (reply.type === 'delivery:approved') throw Error('签发后连接中断')
        return reply
      },
    }),
    /签发后连接中断/,
  )
  assert.equal((await view()).delivery.phase, 'ISSUED')
  assert.equal(
    (await lin(endpoint, { version: (await view()).version, action: 'RETRY' })).statusCode,
    409,
  )
  await again()
  assert.equal((await node.next()).type, 'idle')
  const failed = await view()
  assert.equal(failed.delivery.phase, 'RETRY')
  assert.equal(failed.delivery.commit, partial.delivery.commit)
  assert.ok(!existsSync(prs))
  const retry = { action: 'RETRY', version: failed.version }
  const bob = await as('bob')
  assert.equal((await bob(endpoint, retry)).statusCode, 403)
  assert.equal((await lin(endpoint, { ...retry, version: 0 })).statusCode, 409)
  const replies = await Promise.all([lin(endpoint, retry), lin(endpoint, retry)])
  assert.deepEqual(replies.map((r) => r.statusCode).sort(), [202, 409])
  await again()
  const done = await view()
  assert.equal(done.delivery.id, deliveryId)
  assert.equal(done.status, 'COMPLETED')
  assert.deepEqual(readdirSync(prs), [deliveryId + '.json'])
  assert.equal(statSync(ref).mtimeMs, stamp)
  assert.equal(calls.filter((c) => c === 'delivery:authorize PUSH').length, 1)
})

test('不确定结果只能核对。连续两次未知不会自动派单，随后确认 PR 已存在则直接结束', async (t) => {
  const { again, view, recover, prs, deliveryId, node, calls } = await pending(t)
  await again()
  const unknown = async (a: NodeAction): Promise<NodeAction> =>
    a.type === 'delivery:receipt' ? { ...a, finding: 'UNKNOWN' } : a
  for (let i = 0; i < 2; i++) {
    await again(unknown)
    assert.deepEqual(readdirSync(prs), [deliveryId + '.json'])
    assert.equal((await view()).delivery.phase, 'UNKNOWN')
    assert.equal((await node.next()).type, 'idle')
    assert.equal((await recover('RETRY')).statusCode, 409)
    assert.equal((await recover('CHECK')).statusCode, 202)
  }
  await again()
  const done = await view()
  assert.equal(done.status, 'COMPLETED')
  assert.equal(calls.filter((c) => c === 'delivery:authorize PR').length, 1)
  assert.deepEqual(readdirSync(prs), [deliveryId + '.json'])
})

test('签发中取消先记录分支事实，然后停止。无法用猜测的回执冒充已完成', async (t) => {
  const { node, view, lin, path, again, prs, remote } = await pending(t)
  await again(async (a) => {
    if (a.type === 'delivery:receipt') {
      assert.equal((await node.handle({ ...a, commandId: randomUUID() })).type, 'stop')
      assert.equal((await lin(path + '/cancel', {})).statusCode, 200)
      assert.equal((await view()).stopping, true)
    }
    return a
  })
  const cancelled = await view()
  assert.equal(cancelled.status, 'CANCELLED')
  assert.equal(cancelled.delivery.phase, 'STOPPED')
  assert.equal(cancelled.delivery.commit, textGit(remote, 'rev-parse', cancelled.delivery.branch))
  assert.ok(!existsSync(prs))
  assert.equal((await node.next()).type, 'idle')
})
