import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { projects } from '../../apps/control-plane/src/schema.ts'
import { session } from './session.ts'
import { openCodeWorker } from '../../apps/control-plane/src/opencode-worker.ts'
import type { OpenCodeJob } from '../../packages/shared/src/opencode.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'

const msg = (text: string) => ({ clientMessageId: randomUUID(), text, settingsVersion: 2 })
async function start(t: TestContext) {
  const native = 'ses_' + randomUUID()
  const env = await session(t)
  const { store, project, as } = env
  const alice = await as('alice')
  const call = await as('mira')
  const path = 'admin/projects/' + project.id + '/agent-settings'
  const policy = (await alice(path))
    .json()
    .settings.policies.find((p: { engine: string }) => p.engine === 'opencode')
  const configure = () => alice(path, { engine: 'opencode', version: 1, policy })
  const worker = openCodeWorker(store, project.id)
  assert.equal((await configure()).statusCode, 409)
  await worker.heartbeat('2.5.1')
  assert.equal((await configure()).statusCode, 200)
  const first = { project: 'activity', ...msg('先看看页面标题，不要动代码') }
  assert.equal((await call('threads', { ...first, settingsVersion: undefined })).statusCode, 409)
  const created = await call('threads', first)
  assert.equal(created.statusCode, 201, created.body)
  const v = created.json<ThreadView>()
  assert.ok(v.agent?.external?.online)
  assert.equal(v.turns[0]?.agent?.status, 'running')
  const url = 'threads/' + v.id
  const read = async () => (await call(url)).json<ThreadView>()
  const send = async (text: string) =>
    call(url + '/messages', { version: (await read()).version, ...msg(text) })
  const claim = async () => {
    const job = await worker.claim()
    assert.ok(job)
    return job
  }
  const finish = async (job: OpenCodeJob, page = job.page, sessionId = native) =>
    worker.finish(job, {
      ok: true,
      sessionId,
      actualModelId: 'qianmian/kimi-k3.1-pro',
      text: '已核对活动页。',
      page,
      tools: page === job.page ? ['read'] : ['read', 'edit'],
    })
  return { ...env, worker, first, claim, finish, read, send, url, call, native }
}

test('ADP-09 真实边界复用原生会话，签名后只核验实际代码，提测后改动不准直接发布', async (t) => {
  const { worker, first, claim, finish, read, send, url, call, run, get, native } = await start(t)
  const job = await claim()
  assert.equal(job.sessionId, undefined)
  assert.equal(job.mode, 'discuss')
  assert.equal((await call('threads', first)).statusCode, 201)
  assert.equal(await worker.claim(), undefined)
  assert.equal((await send('能继续吗')).statusCode, 409)
  await finish(job)
  await finish(job)
  const reply = await read()
  assert.equal(reply.turns[0]?.answer, '已核对活动页。')
  assert.equal(reply.turns[0]?.agent?.actualModelId, 'qianmian/kimi-k3.1-pro')
  assert.ok(!JSON.stringify(reply).includes(native))
  const firstEdit = await send('把活动页标题改为「暖冬特惠」')
  assert.equal(firstEdit.statusCode, 200, firstEdit.body)
  const a = await claim()
  assert.equal(a.sessionId, native)
  assert.equal(a.bindingId, job.bindingId)
  assert.equal(a.mode, 'edit')
  assert.equal(await run(), false)
  const v1 = a.page.replace('冬日活动', '暖冬特惠')
  await finish(a, v1)
  await run()
  const ready = await read()
  const task = await get(ready.runs[0]!.id)
  assert.equal(task.status, 'READY', JSON.stringify(task.events))
  assert.equal(task.attempts[0]?.packet.manifest.engine, 'opencode')
  assert.equal(ready.candidates[0]?.preview?.title, '暖冬特惠')
  assert.ok(!ready.turns.at(-1)?.answer.includes('冬日限时特惠'))
  const release = async (body?: object) => (await call(url + '/releases', body)).json<ReleaseView>()
  const testIt = async () =>
    release({ action: 'DEPLOY_TEST', binding: (await release()).actions.DEPLOY_TEST.binding })
  await send('提测')
  assert.equal(await worker.claim(), undefined)
  const tested = await testIt()
  assert.ok(tested.actions.PUBLISH.binding, tested.hint)
  assert.equal((await send('把按钮文案改为「查询库存」')).statusCode, 200)
  const b = await claim()
  assert.equal(b.page, v1)
  await finish(b, v1.replace('查看库存', '查询库存'))
  await run()
  assert.equal((await read()).candidates[1]?.preview?.buttonLabel, '查询库存')
  assert.equal((await release()).actions.PUBLISH.binding, undefined)
  assert.ok((await testIt()).actions.PUBLISH.binding)
})
test('ADP-09 真实回执缺少模型信息时不推断，实际模型不匹配时不采用结果', async (t) => {
  const { worker, claim, read, send, native } = await start(t)
  const job = await claim()
  const result = { ok: true as const, sessionId: native, text: '已核对', page: job.page, tools: [] }
  await worker.finish(job, result)
  assert.equal((await read()).turns[0]?.agent?.actualModelId, undefined)
  await send('请继续讨论')
  await worker.finish(await claim(), { ...result, actualModelId: 'other/model', text: '不应展示' })
  const view = await read()
  assert.equal(view.session?.status, 'EXPIRED')
  assert.ok(!JSON.stringify(view).includes('不应展示'))
})
test('ADP-09 没有实际改动时保留原会话，不调用工作节点', async (t) => {
  const { worker, claim, finish, send, read } = await start(t)
  await finish(await claim())
  assert.equal((await send('把按钮改成查看库存')).statusCode, 409)
  assert.equal(await worker.claim(), undefined)
  assert.equal((await read()).session?.status, 'ACTIVE')
})
test('ADP-09 编辑期间项目策略变更时停止并拒收，节点可继续领单', async (t) => {
  const { store, project, worker, claim, finish, send, read } = await start(t)
  await finish(await claim())
  await send('把按钮改成查询库存')
  const job = await claim()
  const data = { ...project, policyVersion: project.policyVersion + 1 }
  await store.db
    .insert(projects)
    .values({ id: project.id, data })
    .onConflictDoUpdate({ target: projects.id, set: { data } })
  assert.equal(await worker.valid(job), false)
  await finish(job, job.page.replace('查看库存', '查询库存'))
  const view = await read()
  assert.equal(view.candidates.length, 0)
  assert.equal(view.turns.at(-1)?.agent?.status, 'failed')
  assert.equal(await worker.claim(), undefined)
})
test('ADP-09 未领取前可立即停止，不会再进入工作节点', async (t) => {
  const { worker, read, call, url } = await start(t)
  const v = await read()
  const reply = await call(url + '/agent-actions', {
    action: 'stop',
    operationId: randomUUID(),
    version: v.version,
    requestId: v.turns[0]!.agent!.requestId,
  })
  assert.equal(reply.statusCode, 200)
  assert.equal((await read()).turns[0]!.agent!.status, 'cancelled')
  assert.equal((await read()).canClose, true)
  assert.equal(await worker.claim(), undefined)
})
test('ADP-09 错误会话或失联只停用原绑定，不重发，不生成候选', async (t) => {
  const { worker, claim, finish, read, send, run } = await start(t)
  await finish(await claim())
  await send('把按钮改成查询库存')
  const job = await claim()
  await finish(job, job.page.replace('查看库存', '查询库存'), 'ses_mismatch111111')
  const v = await read()
  assert.equal(v.session?.status, 'EXPIRED')
  assert.equal(v.candidates.length, 0)
  assert.equal((await send('重试')).statusCode, 409)
  assert.equal(await worker.claim(), undefined)
  assert.equal(await run(), false)
})
test('ADP-09 读权限变更后不提交模型输出，取消等待回执且拒绝迟到结果', async (t) => {
  const { worker, claim, finish, read, call, url, send, changeRole } = await start(t)
  const job = await claim()
  const v = await read()
  const stopped = await call(url + '/agent-actions', {
    action: 'stop',
    operationId: randomUUID(),
    requestId: job.requestId,
    version: v.version,
  })
  assert.equal(stopped.statusCode, 200, stopped.body)
  assert.equal(await worker.valid(job), false)
  assert.equal((await send('下一轮')).statusCode, 409)
  await finish(job)
  assert.equal((await read()).turns[0]?.agent?.status, 'cancelled')
  assert.ok(!JSON.stringify(await read()).includes('已核对活动页。'))
  await changeRole('mira', { canCreate: false })
  assert.ok(!JSON.stringify(await read()).includes(job.bindingId))
})
test('ADP-09 讨论不落盘，权限撤销后停止，旧页面不能绕过真实引擎的确认', async (t) => {
  const { worker, claim, finish, read, changeRole } = await start(t)
  const job = await claim()
  await changeRole('mira', { canCreate: false })
  assert.equal(await worker.valid(job), false)
  await finish(job)
  assert.ok(!JSON.stringify(await read()).includes('已核对活动页。'))
  assert.equal((await read()).canClose, true)
})
