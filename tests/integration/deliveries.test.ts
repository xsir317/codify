import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { session } from './session.ts'
import { openHold } from './hold.ts'
import { sampleRemote } from '../../apps/runner/src/local-delivery.ts'
import { textGit } from '../../apps/runner/src/git.ts'
import { runNext } from '../../apps/runner/src/run.ts'

test('本人明确申请当前版本，分两次独立鉴权建分支和单个模拟 PR。草稿、回执不泄露交付权限', async (t) => {
  const { as, get, create, runner, run, project, node } = await session(t)
  const lin = await as('lin'),
    bob = await as('bob')
  const id = await create('copy', 'lin', '样本改文案，不写入 PR 的原始内容')
  const path = 'tasks/' + id,
    endpoint = path + '/deliveries'
  await run()
  const current = (await lin(path)).json()
  assert.equal(current.canDeliver, true)
  assert.equal(current.deliveryPlan.branch, 'codify/' + id + '/' + current.revisionId)
  assert.equal(current.status, 'READY')
  assert.ok(!existsSync(sampleRemote(runner)))
  assert.equal((await node.next()).type, 'idle')
  const confirm = { revisionId: current.revisionId, version: current.version }
  assert.equal((await bob(endpoint, confirm)).statusCode, 403)
  assert.equal((await lin(endpoint, { ...confirm, branch: 'main' })).statusCode, 400)
  assert.equal((await lin(endpoint, { ...confirm, revisionId: randomUUID() })).statusCode, 409)
  const results = await Promise.all([lin(endpoint, confirm), lin(endpoint, confirm)])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [202, 409])
  const delivery = results.find((r) => r.statusCode === 202)!.json()
  assert.equal((await get(id)).status, 'DELIVERING')
  await run()
  const partial = (await lin(path)).json()
  assert.equal(partial.status, 'DELIVERING')
  assert.equal(partial.delivery.id, delivery.deliveryId)
  assert.match(partial.delivery.commit, /^[0-9a-f]{40}$/)
  assert.equal(partial.delivery.pr, undefined)
  assert.ok(!existsSync(join(runner.state, 'prs')))
  await run()
  const final = await lin(path)
  const item = final.json()
  assert.equal(item.status, 'COMPLETED')
  assert.equal(item.canDeliver, false)
  assert.equal(item.delivery.title, current.deliveryPlan.title)
  assert.equal(item.delivery.body, current.deliveryPlan.body)
  assert.equal(item.delivery.pr, 'local-pr/' + delivery.deliveryId)
  assert.equal(item.delivery.branch, 'codify/' + id + '/' + current.revisionId)
  assert.doesNotMatch(final.body, /commandId|signature|scopeHash|tokenSecret/)
  assert.doesNotMatch(item.delivery.body, /原始内容/)
  assert.equal((await lin(endpoint, confirm)).statusCode, 409)
  assert.equal((await node.next()).type, 'idle')
  assert.equal(readdirSync(join(runner.state, 'prs')).length, 1)
  assert.equal(textGit(sampleRemote(runner), 'rev-parse', 'main'), project.baseCommitSha)
  assert.equal(
    textGit(sampleRemote(runner), 'diff', '--name-only', 'main', item.delivery.branch),
    'activity/page/index.html',
  )
  assert.match(
    textGit(sampleRemote(runner), 'show', item.delivery.branch + ':activity/page/index.html'),
    /冬日限时特惠/,
  )
})

test('暂停、任意身份批准后的过期决定、越界产物与撤回的交付权限均不能产生分支', async (t) => {
  const { as, get, create, run, runner, store, changeRole } = await session(t)
  const dave = await as('dave'),
    mira = await as('mira')
  const id = await create('global')
  const path = 'tasks/' + id
  const request = async () => {
    const { version, revisionId } = (await mira(path)).json()
    return mira(path + '/deliveries', { version, revisionId })
  }
  await run()
  assert.equal((await get(id)).status, 'PAUSED')
  assert.equal((await request()).statusCode, 409)
  const hold = await openHold(dave, id)
  assert.equal((await hold.decide('APPROVE', '已核对容量假设')).statusCode, 200)
  assert.equal((await get(id)).status, 'READY')
  await changeRole('dave', { decide: [] })
  assert.equal((await request()).statusCode, 409)
  assert.equal((await get(id)).status, 'PAUSED')
  const another = await create('regional')
  await run()
  const view = (await mira('tasks/' + another)).json()
  const confirm = { version: view.version, revisionId: view.revisionId }
  await store.change(another, (task) => {
    const result = task.attempts.at(-1)!.result
    assert.ok(result?.ok && result.patch)
    result.patch.changes[0]!.path = 'pricing/discount.mjs'
  })
  assert.equal((await mira('tasks/' + another + '/deliveries', confirm)).statusCode, 409)
  await run()
  assert.ok(!existsSync(sampleRemote(runner)))
  const safe = await create('local')
  await run()
  const next = (await mira('tasks/' + safe)).json()
  assert.equal(
    (await mira('tasks/' + safe + '/deliveries', { version: next.version, revisionId: next.revisionId }))
      .statusCode,
    202,
  )
  await changeRole('mira', { createPr: false })
  await run()
  assert.equal((await get(safe)).status, 'BLOCKED')
  assert.ok(!existsSync(sampleRemote(runner)))
})

test('Runner 准备完成后，签发推送前再次核对权限。已推送后撤权保留事实并停止开 PR', async (t) => {
  const { as, get, create, run, runner, changeRole, link } = await session(t)
  const lin = await as('lin')
  async function queue() {
    const id = await create('style', 'lin')
    await run()
    const path = 'tasks/' + id
    const { version, revisionId } = (await lin(path)).json()
    assert.equal((await lin(path + '/deliveries', { version, revisionId })).statusCode, 202)
    return id
  }
  const first = await queue()
  await runNext(runner, {
    ...link,
    send: async (action) => {
      if (action.type === 'delivery:authorize') await changeRole('lin', { createPr: false })
      return link.send(action)
    },
  })
  assert.equal((await get(first)).status, 'BLOCKED')
  const remote = sampleRemote(runner)
  assert.equal(textGit(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/codify'), '')
  await changeRole('lin', { createPr: true })
  const second = await queue()
  await run()
  const partial = (await lin('tasks/' + second)).json()
  assert.ok(partial.delivery.commit)
  await changeRole('lin', { createPr: false })
  await run()
  const stopped = (await lin('tasks/' + second)).json()
  assert.equal(stopped.status, 'BLOCKED')
  assert.equal(stopped.delivery.commit, partial.delivery.commit)
  assert.equal(stopped.delivery.pr, undefined)
  assert.ok(!existsSync(join(runner.state, 'prs')))
})

test('Bob 培训前无权修改，获权后新任务能交付，旧授权不能用于其他任务', async (t) => {
  const { as, get, create, run, store, project } = await session(t)
  const bob = await as('bob')
  const oldId = await create('style', 'bob')
  assert.equal((await get(oldId)).status, 'BLOCKED')
  await store.setTraining(project.id, 'alice', 'bob', true)
  const id = await create('style', 'bob')
  await run()
  const { revisionId, version } = (await bob('tasks/' + id)).json()
  assert.equal((await bob('tasks/' + oldId + '/deliveries', { revisionId, version })).statusCode, 409)
  assert.equal((await bob('tasks/' + id + '/deliveries', { revisionId, version })).statusCode, 202)
  await run()
  await run()
  assert.equal((await get(id)).status, 'COMPLETED')
  assert.equal((await get(oldId)).attempts.length, 0)
})
test('裁决权回收后，任务快照不再展示下载和直接交付。单纯复核只更新待办，绝不启动交付', async (t) => {
  const { as, create, run, get, node, changeRole } = await session(t)
  const mira = await as('mira'),
    dave = await as('dave')
  const id = await create('global')
  await run()
  const page = 'tasks/' + id
  const view = async () => (await mira(page)).json()
  const hold = await openHold(dave, id)
  await hold.decide('APPROVE')
  const valid = await view()
  assert.equal(valid.canDownload, true)
  assert.equal(valid.canDeliver, true)
  await changeRole('dave', { decide: [] })
  const after = await view()
  assert.equal(after.canDownload, false)
  assert.equal(after.canDeliver, false)
  assert.equal(after.recheckDelivery, true)
  const verify = await mira(page + '/deliveries', {
    revisionId: after.revisionId,
    version: after.version,
    checkOnly: true,
  })
  assert.equal(verify.statusCode, 200, verify.body)
  assert.equal((await view()).status, 'PAUSED')
  assert.equal((await get(id)).workflow.delivery, undefined)
  const next = await openHold(await as('eve'), id)
  await next.decide('APPROVE')
  const renewed = await view()
  const again = await mira(page + '/deliveries', {
    revisionId: renewed.revisionId,
    version: renewed.version,
    checkOnly: true,
  })
  assert.equal(again.statusCode, 200)
  assert.equal((await get(id)).status, 'READY')
  assert.equal((await node.next()).type, 'idle')
})
