import test from 'node:test'
import assert from 'node:assert/strict'
import { session } from './session.ts'
import { openHold } from './hold.ts'

test('同一份页面草稿按身份显示预览和真实差异。旧下载地址和事件回放使用最新授权', async (t) => {
  const { as, get, create, run, store, project } = await session(t)
  const lin = await as('lin'),
    bob = await as('bob')
  const id = await create('style', 'lin', '不向观摩者披露的需求')
  const path = 'tasks/' + id
  const initial = await get(id)
  assert.deepEqual((await bob('observations')).json(), [])
  assert.equal(
    (await bob(path + '/observe', { visible: true, version: initial.events.length })).statusCode,
    403,
  )
  assert.equal(
    (await lin(path + '/observe', { visible: true, version: initial.events.length })).statusCode,
    200,
  )
  assert.equal((await bob('observations')).json()[0].status, 'QUEUED')
  await run()
  const task = await get(id)
  const own = (await lin(path)).json()
  assert.equal(own.preview.accent, true)
  assert.equal(own.canDownload, true)
  assert.equal(own.baseCommitSha, project.baseCommitSha)
  const route = path + '/patch/' + own.revisionId
  const patch = await lin(route)
  assert.equal(patch.statusCode, 200, patch.body)
  assert.match(patch.body, /diff --git a\/activity\/page\/style.css/)
  assert.match(patch.headers['content-disposition']!, /attachment/)
  const observed = await bob('observations')
  assert.equal(observed.json()[0].preview.accent, true)
  assert.doesNotMatch(observed.body, /披露|style.css|background|instruction|snapshotId|receipt/)
  assert.equal((await bob(route)).statusCode, 404)
  assert.equal((await bob(path)).statusCode, 404)
  await store.setTraining(project.id, 'alice', 'lin', false)
  const revoked = await lin(path)
  assert.equal(revoked.json().canDownload, false)
  assert.equal(revoked.json().patch, null)
  assert.doesNotMatch(revoked.body, /background|style.css/)
  assert.equal((await lin(route)).statusCode, 403)
  assert.equal((await get(id)).status, task.status)
})
test('技术负责人可按权审阅受阻差异，但打开差异和旧链接都无法解除交付暂停', async (t) => {
  const { as, get, create, run } = await session(t)
  const id = await create('global')
  await run()
  const owner = await as('mira'),
    dave = await as('dave'),
    path = 'tasks/' + id
  const current = (await owner(path)).json()
  const link = path + '/patch/' + current.revisionId
  assert.equal((await owner(link)).statusCode, 403)
  const details = await openHold(dave, id)
  assert.equal(details.view.patch.changes[0].path, 'activity/audience.json')
  assert.equal((await dave(link)).statusCode, 404)
  assert.equal((await get(id)).status, 'PAUSED')
  assert.equal(
    (await owner(path + '/observe', { version: (await get(id)).events.length, visible: true }))
      .statusCode,
    409,
  )
})
