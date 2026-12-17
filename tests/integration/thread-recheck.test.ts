import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'
import { openHold } from './hold.ts'

async function start(
  t: test.TestContext,
  text: string,
  project: 'activity' | 'brand' | 'pr' = 'activity',
) {
  const env = await session(t)
  const owner = await env.as('mira')
  const admin = await env.as('alice')
  const profilePath = 'admin/projects/' + env.project.id + '/context'
  const created = await owner('threads', { clientMessageId: randomUUID(), text, project })
  assert.equal(created.statusCode, 201, created.body)
  const path = 'threads/' + created.json().id
  await env.run()
  async function changeProfile(global: string) {
    const { profile, version } = (await admin(profilePath)).json()
    profile.values.global = global
    const response = await admin(profilePath, { profile, version })
    assert.equal(response.statusCode, 200, response.body)
  }
  const view = async () => (await owner(path)).json<ThreadView>()
  const release = async () => (await owner(path + '/releases')).json<ReleaseView>()
  const input = (v: ThreadView) => ({ version: v.version, candidateId: v.candidates.at(-1)!.id })
  return { ...env, path, owner, view, release, input, changeProfile, url: path + '/recheck' }
}

test('提测后画像更新，发起人可重评当前候选。重新评审不改动代码、不发布，失效确认也不会重新可用', async (t) => {
  const { path, owner, url, changeProfile, view, input, release, as, get } = await start(
    t,
    '修改按钮样式',
  )
  const original = await view()
  const deploy = (await release()).actions.DEPLOY_TEST.binding
  const deployed = await owner(path + '/releases', { action: 'DEPLOY_TEST', binding: deploy })
  assert.equal(deployed.statusCode, 200, deployed.body)
  const prior = deployed.json<ReleaseView>()
  const old = { action: 'PUBLISH', binding: prior.actions.PUBLISH.binding, confirmed: true }
  assert.ok(old.binding)
  assert.equal((await owner(url, input(original))).statusCode, 409)
  await changeProfile('123')
  const stale = await view()
  const request = input(stale)
  assert.equal(stale.runs[0]?.recheckDelivery, true)
  assert.equal((await release()).actions.PUBLISH.binding, undefined)
  assert.equal((await (await as('bob'))(url, request)).statusCode, 404)
  assert.equal((await owner(url, { ...request, candidateId: randomUUID() })).statusCode, 409)
  assert.equal((await owner(url, { ...request, action: 'PUBLISH' })).statusCode, 400)
  const results = await Promise.all([owner(url, request), owner(url, request)])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409])
  const refreshed = results.find((r) => r.statusCode === 200)!.json<ThreadView>()
  assert.equal(refreshed.runs[0]?.status, 'READY')
  assert.equal(refreshed.runs[0]?.reviews.length, 3)
  assert.ok(!refreshed.runs[0]?.recheckDelivery)
  assert.deepEqual(refreshed.candidates, original.candidates)
  assert.equal((await get(original.runs[0]!.id)).attempts.length, 1)
  const next = await release()
  assert.deepEqual(next.history, prior.history)
  assert.equal(next.live.generation, 0)
  assert.ok(next.actions.PUBLISH.binding)
  assert.notEqual(next.actions.PUBLISH.binding, old.binding)
  assert.equal((await owner(path + '/releases', old)).statusCode, 409)
})
test('旧的人工裁决失效，更新依据即使风险降低仍需再次人工处理，暂停期间拒绝再评', async (t) => {
  const { as, owner, url, changeProfile, view, input, release } = await start(t, '开放全球活动')
  const initial = await view()
  const run = initial.runs[0]!
  assert.equal(run.status, 'PAUSED')
  assert.equal((await owner(url, input(initial))).statusCode, 409)
  const hold = await openHold(await as('dave'), run.id)
  assert.equal((await hold.decide('APPROVE')).statusCode, 200)
  assert.ok((await release()).actions.DEPLOY_TEST.binding)
  await changeProfile('1')
  const response = await owner(url, input(await view()))
  assert.equal(response.statusCode, 200, response.body)
  const next = response.json<ThreadView>()
  assert.equal(next.runs[0]?.reviews.at(-1)?.decision, 'PROCEED')
  assert.equal(next.runs[0]?.status, 'PAUSED')
  assert.equal((await release()).actions.DEPLOY_TEST.binding, undefined)
  assert.equal((await owner(url, input(next))).statusCode, 409)
})
test('不能复核已被替换或已失权的候选，也不能代替 PR 项目的交付核验', async (t) => {
  const { owner, url, path, changeProfile, view, input, run, changeRole } = await start(
    t,
    '只加上次更新时间',
    'brand',
  )
  const first = await view()
  await owner(path + '/messages', {
    text: '把标签改为上次获取库存',
    clientMessageId: randomUUID(),
    version: first.version,
  })
  await run()
  await changeProfile('1')
  const second = await view()
  assert.equal(second.candidates.length, 2)
  assert.equal((await owner(url, { ...input(first), version: second.version })).statusCode, 409)
  assert.ok(!second.runs[0]?.recheckDelivery)
  assert.equal(second.runs[1]?.recheckDelivery, true)
  await changeRole('mira', { repo: { read: ['activity/**'], write: [], history: false } })
  assert.equal((await owner(url, input(await view()))).statusCode, 409)
  const pr = await start(t, '修改按钮样式', 'pr')
  await pr.changeProfile('2')
  assert.equal((await pr.owner(pr.url, pr.input(await pr.view()))).statusCode, 409)
})
