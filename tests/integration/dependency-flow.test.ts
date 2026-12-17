import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { updateDemoDependency } from '../../apps/runner/src/demo-dependency.ts'
import type { Suggestion } from '../../packages/shared/src/suggestions.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'

const message = (text: string) => ({ text, clientMessageId: randomUUID() })
const suggestions = 'admin/environment-suggestions'

test('CFG-06 手册建议按项目、环境和任务去重，不泄露对话，处理状态不更改原任务', async (t) => {
  const { as, store, project, changeRole } = await session(t)
  const member = await as('lin')
  const manager = await as('alice')
  const start = async () => {
    const response = await member('threads', { project: 'activity', ...message('检查开发环境') })
    assert.equal(response.statusCode, 201, response.body)
    return response.json<ThreadView>()
  }
  const view = await start()
  const path = 'threads/' + view.id
  const again = await member(path + '/messages', { ...message('检查开发环境'), version: view.version })
  assert.equal(again.statusCode, 200, again.body)
  assert.equal((await member(suggestions)).statusCode, 403)
  const [first] = (await manager(suggestions)).json<Suggestion[]>()
  assert.equal(first?.count, 1)
  await start()
  const stale = await manager(suggestions, { ...first, disposition: 'dismissed' })
  assert.equal(stale.statusCode, 409)
  const list = await manager(suggestions)
  const [item] = list.json<Suggestion[]>()
  assert.equal(item?.count, 2)
  assert.equal(item.issue, 'guide')
  assert.ok(!list.body.includes(view.id))
  const previous = await store.getProject(project.id)
  const mark = await manager(suggestions, { ...item, disposition: 'resolved' })
  assert.equal(mark.statusCode, 200, mark.body)
  assert.equal(mark.json<Suggestion[]>()[0]?.disposition, 'resolved')
  assert.deepEqual((await member(path)).json(), again.json())
  assert.deepEqual(await store.getProject(project.id), previous)
  await changeRole('alice', { manage: false })
  assert.equal((await manager(suggestions)).statusCode, 403)
})

test('CFG-08 交接等待项目更新，登记结果不替代同步，安装失败后由维护人修复再验证', async (t) => {
  const { as, runner } = await session(t)
  const member = await as('mira')
  const manager = await as('alice')
  const excel = '导出多工作表 Excel'
  const response = await member('threads', { project: 'activity', ...message(excel) })
  assert.equal(response.statusCode, 201, response.body)
  const view = response.json<ThreadView>()
  const draft = view.runs[0]?.handoff
  assert.equal(draft?.topic, 'dependency', response.body)
  const path = 'threads/' + view.id
  const send = async (text: string) => {
    const { version } = (await member(path)).json<ThreadView>()
    const page = await member(path + '/messages', { ...message(text), version })
    assert.equal(page.statusCode, 200, page.body)
    return page.json<ThreadView>().turns.at(-1)!.answer
  }
  const actions = 'handoffs/' + draft.id + '/actions'
  assert.equal((await member(actions, { action: 'SEND', version: 1 })).statusCode, 200)
  const accept = { action: 'ACCEPT', version: 2, instruction: '引入 ExcelJS，由维护组更新项目' }
  assert.equal((await member(actions, accept)).statusCode, 403)
  const approved = await manager(actions, accept)
  assert.equal(approved.statusCode, 200, approved.body)
  assert.equal(approved.json().childId, undefined)
  assert.match(await send(excel), /同步主干/)
  assert.equal(
    (await manager(actions, { action: 'EXTERNAL', version: 3, feedback: '已维护', reference: 'PR-123' }))
      .statusCode,
    200,
  )
  assert.match(await send(excel), /同步主干/)
  updateDemoDependency(runner, true, true)
  assert.match(await send('同步主干'), /安装失败/)
  const [failed] = (await manager(suggestions)).json<Suggestion[]>()
  assert.equal(failed?.issue, 'unavailable')
  assert.equal((await manager(suggestions, { ...failed, disposition: 'resolved' })).statusCode, 200)
  assert.match(await send(excel), /安装失败/)
  updateDemoDependency(runner, true, false)
  assert.match(await send('同步主干'), /依赖可用/)
  assert.match(await send(excel), /可用/)
  assert.equal((await member(path)).json<ThreadView>().runs.length, 1)
})

test('CFG-07 含新依赖的候选在安装失败时不能交付，主干修复后重新提测', async (t) => {
  const { as, run, runner } = await session(t)
  const call = await as('mira')
  const started = await call('threads', { project: 'activity', ...message('只加上次更新时间') })
  assert.equal(started.statusCode, 201, started.body)
  const path = 'threads/' + started.json<ThreadView>().id
  const read = async () => (await call(path)).json<ThreadView>()
  const release = async (body?: object) => (await call(path + '/releases', body)).json<ReleaseView>()
  await run()
  const deployed = await release({
    action: 'DEPLOY_TEST',
    binding: (await release()).actions.DEPLOY_TEST.binding,
  })
  const publish = { action: 'PUBLISH', confirmed: true, binding: deployed.actions.PUBLISH.binding }
  assert.ok(publish.binding)
  const sync = async (unavailable: boolean) => {
    updateDemoDependency(runner, true, unavailable)
    const response = await call(path + '/messages', {
      ...message('同步主干'),
      version: (await read()).version,
    })
    assert.equal(response.statusCode, 200, response.body)
    await run()
    return (await read()).turns.at(-1)?.answer ?? ''
  }
  assert.match(await sync(true), /安装失败/)
  const failed = await release()
  assert.equal(failed.actions.DEPLOY_TEST.binding, undefined)
  assert.equal(failed.actions.PUBLISH.binding, undefined)
  assert.equal((await call(path + '/releases', publish)).statusCode, 409)
  assert.match(await sync(false), /可用/)
  const ready = await release()
  assert.ok(ready.actions.DEPLOY_TEST.binding, ready.hint)
  assert.equal(ready.actions.PUBLISH.binding, undefined)
})
