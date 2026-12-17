import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ProjectMode, ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseView, ReleaseAction } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'
import { releaseService } from '../../apps/control-plane/src/releases.ts'
import { releaseInput } from '../../apps/control-plane/src/release-policy.ts'

type Session = Awaited<ReturnType<typeof session>>
const v1 = '只加上次更新时间，别改频率'
const v2 = '把标签改成上次获取库存'

async function open(env: Session, actor = 'mira', project: ProjectMode = 'activity', text = v1) {
  const call = await env.as(actor)
  const response = await call('threads', { project, clientMessageId: randomUUID(), text })
  assert.equal(response.statusCode, 201, response.body)
  const id = response.json().id as string
  const path = 'threads/' + id,
    url = path + '/releases'
  const thread = async () => (await call(path)).json<ThreadView>()
  async function message(text: string) {
    const version = (await thread()).version
    const result = await call(path + '/messages', { version, text, clientMessageId: randomUUID() })
    assert.equal(result.statusCode, 200, result.body)
    return result.json<ThreadView>()
  }
  async function state(body?: object) {
    const result = await call(url, body)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<ReleaseView>()
  }
  function command(view: ReleaseView, action: ReleaseAction) {
    const { binding, reason } = view.actions[action]
    assert.ok(binding, reason ?? view.hint)
    return { action, binding, ...(['PUBLISH', 'ROLLBACK'].includes(action) ? { confirmed: true } : {}) }
  }
  async function act(action: ReleaseAction) {
    return state(command(await state(), action))
  }
  await env.run()
  return { call, id, path, url, thread, state, message, command, act }
}
test('FLOW-01、02、03 提测明确版本，旧链接、换身份、覆盖后重投均无法误用测试回执', async (t) => {
  const env = await session(t)
  const a = await open(env)
  const first = await a.state()
  assert.equal(first.progress, '开发中')
  assert.equal(first.simulated, true)
  const message = await a.message('帮我提测')
  assert.equal(message.turns.at(-1)?.intent, 'DEPLOY_TEST')
  const deploy = a.command(await a.state(), 'DEPLOY_TEST')
  const [tested, repeat] = await Promise.all([a.state(deploy), a.state(deploy)])
  assert.deepEqual(tested.history, repeat.history)
  assert.equal(tested.history.length, 1)
  assert.equal(tested.test.number, 1)
  assert.equal(tested.live.generation, 0)
  const link = a.url + '/' + tested.test.deliveryId + '/test'
  const page = await a.call(link)
  assert.equal(page.statusCode, 200, page.body)
  assert.equal(page.json().preview.timestampLabel, '上次更新时间')
  assert.ok(Array.isArray(page.json().verification))
  assert.ok(page.json().simulated)
  const publish = a.command(tested, 'PUBLISH')
  const b = await open(env, 'lin', 'activity', '修改按钮样式')
  assert.equal((await b.call(link)).statusCode, 404)
  const other = await b.act('DEPLOY_TEST')
  assert.equal(other.test.generation, 2)
  assert.match(other.actions.PUBLISH.reason!, /发布权/)
  assert.equal((await a.call(link)).statusCode, 409)
  const current = await a.state()
  assert.equal(current.progress, '开发中')
  assert.doesNotMatch(JSON.stringify(current), new RegExp(b.id + '|林夏|' + other.test.deliveryId))
  assert.equal((await a.call(a.url, publish)).statusCode, 409)
  const restored = await a.act('DEPLOY_TEST')
  assert.equal(restored.test.generation, 3)
  assert.equal((await a.call(a.url, publish)).statusCode, 409)
  assert.equal((await a.call(link)).statusCode, 409)
})
test('FLOW-04、05 保留讨论资格，变更必须重新提测，单次本人确认和历史均可回看', async (t) => {
  const env = await session(t)
  const a = await open(env)
  const v1test = await a.act('DEPLOY_TEST')
  const old = a.command(v1test, 'PUBLISH')
  await a.message('测过了')
  assert.equal((await a.state()).progress, '已提交测试')
  await a.message(v2)
  await env.run()
  const edited = await a.state()
  assert.equal(edited.draft, 2)
  assert.equal(edited.test.number, 1)
  assert.equal(edited.actions.PUBLISH.binding, undefined)
  assert.equal((await a.call(a.url, old)).statusCode, 409)
  const tested = await a.act('DEPLOY_TEST')
  assert.equal(tested.test.number, 2)
  const ask = await a.message('这版上线')
  assert.equal(ask.turns.at(-1)?.intent, 'PUBLISH')
  const request = a.command(await a.state(), 'PUBLISH')
  assert.equal(
    (await a.call(a.url, { action: request.action, binding: request.binding })).statusCode,
    400,
  )
  assert.equal((await a.state()).live.generation, 0)
  const published = await a.state(request)
  assert.equal(published.live.number, 2)
  assert.equal(published.history.at(-1)?.testId, tested.test.deliveryId)
  assert.equal(published.history.at(-1)?.actor, '米娅')
  assert.equal(published.actions.ROLLBACK.binding, undefined)
  assert.equal((await a.state(request)).live.generation, 1)
  assert.equal((await a.thread()).status, 'OPEN')
  assert.ok((await a.thread()).runs.every((run) => !run.delivery))
})
test('FLOW-06 评审暂停和补证不得绕过，发布前撤权使旧确认失效', async (t) => {
  const env = await session(t)
  const a = await open(env, 'mira', 'activity', '开放全球活动')
  const held = await a.state()
  assert.match(held.hint, /暂停|技术/)
  assert.equal(held.actions.DEPLOY_TEST.binding, undefined)
  const b = await open(env, 'mira', 'activity', '调整库存字段')
  assert.match((await b.state()).hint, /补证|依据/)
  const c = await open(env)
  const request = c.command(await c.act('DEPLOY_TEST'), 'PUBLISH')
  await env.changeRole('mira', { mock: { deploy: true, publish: false, rollback: true } })
  assert.ok([403, 409].includes((await c.call(c.url, request)).statusCode))
  assert.equal((await c.state()).live.generation, 0)
})
async function twoReleases(env: Session) {
  const a = await open(env)
  await a.act('DEPLOY_TEST')
  await a.message('测试反馈，标签不清楚')
  await a.message(v2)
  await env.run()
  await a.act('DEPLOY_TEST')
  const first = await a.act('PUBLISH')
  assert.equal(first.live.number, 2)
  assert.equal(first.actions.ROLLBACK.binding, undefined)
  await a.message('再改一下小屏排版')
  await env.run()
  await a.act('DEPLOY_TEST')
  const second = await a.act('PUBLISH')
  assert.equal(second.live.number, 3)
  return a
}

test('FLOW-07、10 V1 只提测，V2 和 V3 发布。保留未提测的 V4，单独确认回滚并在原对话关闭', async (t) => {
  const env = await session(t)
  const a = await twoReleases(env)
  const q = await a.message('撤回')
  assert.equal(q.turns.at(-1)?.intent, undefined)
  const before = await a.state()
  assert.equal(before.actions.ROLLBACK.target, 2)
  const old = a.command(before, 'ROLLBACK')
  await a.message('修改按钮样式')
  await env.run()
  assert.equal((await a.call(a.url, old)).statusCode, 409)
  const ask = await a.message('线上回滚')
  assert.equal(ask.turns.at(-1)?.intent, 'ROLLBACK')
  const request = a.command(await a.state(), 'ROLLBACK')
  const [one, two] = await Promise.all([a.state(request), a.state(request)])
  assert.deepEqual(one, two)
  assert.deepEqual([one.draft, one.test.number, one.live.number], [4, 3, 2])
  assert.equal(one.live.generation, 3)
  assert.equal(one.actions.ROLLBACK.binding, undefined)
  assert.equal(one.history.length, 6)
  assert.equal(one.history.at(-1)?.previous, 3)
  assert.equal(one.history.at(-1)?.action, 'ROLLBACK')
  const final = await a.message('线上还好吗？')
  assert.equal(final.candidates.length, 4)
  assert.ok(final.turns.some((item) => item.text === '测试反馈，标签不清楚'))
  assert.ok(final.runs.every((run) => !run.delivery))
  const closed = await a.call(a.path + '/close', { version: final.version })
  assert.equal(closed.statusCode, 200, closed.body)
  assert.equal((await a.call(a.url, request)).statusCode, 409)
  assert.equal((await a.state()).history.length, 6)
})
test('FLOW-07 当前线上被其他对话替换后，旧回滚确认不可生效，也不能跳过不可见版本', async (t) => {
  const env = await session(t)
  const a = await twoReleases(env)
  const old = a.command(await a.state(), 'ROLLBACK')
  const b = await open(env, 'mira', 'activity', '修改活动文案')
  await b.act('DEPLOY_TEST')
  const other = await b.act('PUBLISH')
  assert.equal(other.live.generation, 3)
  assert.equal((await a.call(a.url, old)).statusCode, 409)
  const former = await a.state()
  assert.ok(former.live.other)
  assert.equal(former.actions.ROLLBACK.binding, undefined)
  assert.equal(other.actions.ROLLBACK.binding, undefined)
})
test('FLOW-08 失去回执后禁止通过新命令或关闭绕过核对，超时确认未发生后需要新确认', async (t) => {
  const env = await session(t)
  const a = await open(env)
  const mira = await env.store.getRole(env.project.id, 'mira')
  assert.ok(mira)
  const first = a.command(await a.state(), 'DEPLOY_TEST')
  const pending = await releaseService(env.store, mira, a.id, releaseInput.parse(first), 'LOST_RECEIPT')
  assert.equal(pending.next, 'CHECK')
  assert.equal(pending.progress, '待核对')
  assert.equal(pending.test.deliveryId, undefined)
  const current = await a.thread()
  assert.equal(current.canClose, false)
  assert.equal((await a.call(a.path + '/close', { version: current.version })).statusCode, 409)
  const ask = await a.message('帮我提测')
  assert.equal(ask.candidates.length, 1)
  assert.equal((await a.state()).actions.DEPLOY_TEST.binding, undefined)
  assert.equal((await a.state(first)).history.length, 1)
  const known = await a.act('CHECK')
  assert.equal(known.test.number, 1)
  const publish = a.command(known, 'PUBLISH')
  const unknown = await releaseService(env.store, mira, a.id, releaseInput.parse(publish), 'TIMEOUT')
  assert.equal(unknown.actions.PUBLISH.binding, undefined)
  const none = await a.act('CHECK')
  assert.equal(none.live.generation, 0)
  assert.equal(none.history.at(-1)?.status, 'FAILED')
  assert.notEqual(none.actions.PUBLISH.binding, publish.binding)
  assert.equal((await a.state(publish)).live.generation, 0)
  assert.equal((await a.act('PUBLISH')).live.generation, 1)
  assert.equal((await a.thread()).canClose, true)
})

test('FLOW-09 PR 项目拒绝模拟操作，联名项目中仅指定人员可对当前候选验收，退回后可再提', async (t) => {
  const env = await session(t)
  const pr = await open(env, 'mira', 'pr')
  assert.equal(
    (await pr.call(pr.url, { action: 'DEPLOY_TEST', binding: 'a'.repeat(64) })).statusCode,
    403,
  )
  const a = await open(env, 'mira', 'brand')
  const carol = await env.as('carol')
  const endpoint = a.path + '/checkpoints/brand'
  const list = async () => (await carol('checkpoints')).json()
  assert.equal((await a.call('checkpoints')).statusCode, 403)
  const start = await a.act('DEPLOY_TEST')
  assert.equal(start.next, 'REQUEST_BRAND')
  assert.equal(start.actions.PUBLISH.binding, undefined)
  const pending = await a.act('REQUEST_BRAND')
  assert.equal(pending.brand?.status, 'PENDING')
  const [item] = await list()
  assert.equal(item.number, 1)
  assert.equal(item.threadId, a.id)
  assert.equal(item.preview.timestampLabel, '上次更新时间')
  assert.doesNotMatch(JSON.stringify(item), /clientMessageId|instruction|changes|别改频率/)
  const pass = { binding: item.binding, decision: 'PASS' }
  assert.equal((await a.call(endpoint, pass)).statusCode, 403)
  assert.equal((await carol(endpoint, { ...pass, decision: 'REVISE' })).statusCode, 200)
  assert.equal((await a.state()).brand?.status, 'REVISE')
  await a.act('REQUEST_BRAND')
  assert.equal((await carol(endpoint, pass)).statusCode, 409)
  const second = (await list())[0]
  assert.equal((await carol(endpoint, { binding: second.binding, decision: 'PASS' })).statusCode, 200)
  assert.equal((await a.state()).brand?.status, 'PASS')
  assert.equal((await a.act('PUBLISH')).live.number, 1)
  await a.message(v2)
  await env.run()
  const updated = await a.act('DEPLOY_TEST')
  assert.equal(updated.next, 'REQUEST_BRAND')
  assert.equal(updated.actions.PUBLISH.binding, undefined)
  await a.act('REQUEST_BRAND')
  const old = (await list())[0]
  const b = await open(env, 'lin', 'brand', '修改按钮样式')
  await b.act('DEPLOY_TEST')
  assert.equal((await carol(endpoint, { binding: old.binding, decision: 'PASS' })).statusCode, 409)
  assert.equal((await list()).length, 0)
  assert.equal((await a.state()).actions.PUBLISH.binding, undefined)
})
