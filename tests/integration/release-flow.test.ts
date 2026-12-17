import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ProjectMode, ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseView, ReleaseAction } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'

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
