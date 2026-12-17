import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { releaseInput } from '../../apps/control-plane/src/release-policy.ts'
import { releaseService } from '../../apps/control-plane/src/releases.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { openHold } from './hold.ts'
import { session } from './session.ts'

const day = 86_400_000
const lifetime = 14 * day
const initialTime = Date.parse('2026-12-01T08:00:00Z')
const expiry = (elapsed: number) => new Date(initialTime + elapsed + lifetime).toISOString()
const message = (text: string) => ({ text, clientMessageId: randomUUID() })
const path = (id: string) => 'threads/' + id
const recall = '我上一条说了什么？'

async function setup(t: TestContext) {
  const env = await session(t)
  const { store, project } = env
  const call = await env.as('mira')
  const at = (elapsed: number) => {
    store.sessions.now = () => initialTime + elapsed
  }
  at(0)
  const sweep = (online = true) => store.sessions.sweep(project.id, online)
  async function read(id: string) {
    const response = await call(path(id))
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ThreadView>()
  }
  async function create(text: string, sourceId?: string) {
    const response = await call('threads', { project: 'activity', ...message(text), sourceId })
    assert.equal(response.statusCode, 201, response.body)
    return response.json<ThreadView>()
  }
  async function send(view: ThreadView, text: string) {
    const body = { ...message(text), version: view.version }
    const response = await call(path(view.id) + '/messages', body)
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ThreadView>()
  }
  const sql = store.db.$client
  async function native(id: string) {
    const rows = await sql<{ id: string; turns: number }[]>`
      select m.id, m.turns from mock_agent_sessions m
      join agent_sessions s on s.binding_id = m.binding_id and s.native_id = m.id
      where m.thread_id = ${id} and s.thread_id = ${id} and s.ended_at is null`
    assert.equal(rows.length, 1)
    return rows[0]!
  }
  return { ...env, call, at, sweep, create, read, send, native, sql }
}

test('SESSION-01、03 首次发送并发重试只创建一次，交替讨论和排查都按原会话续接', async (t) => {
  const { call, create, send, read, native, at, run } = await setup(t)
  const first = { project: 'activity', ...message('只考虑给库存加时间') }
  const [one, two] = await Promise.all([call('threads', first), call('threads', first)])
  assert.equal(one.statusCode, 201, one.body)
  const a = one.json<ThreadView>()
  assert.deepEqual(two.json(), a)
  assert.deepEqual(a.runs, [])
  const original = await native(a.id)
  assert.equal(original.turns, 1)
  const b = await create('另一个方案只改按钮')
  const separate = await native(b.id)
  assert.notEqual(original.id, separate.id)
  at(8 * day)
  const resumed = await send(await read(a.id), recall)
  assert.match(resumed.turns.at(-1)!.answer, /只考虑给库存加时间/)
  assert.deepEqual(resumed.session, { status: 'ACTIVE', expiring: false, expiresAt: expiry(8 * day) })
  await send(resumed, '排查库存，先查别改')
  await run()
  const diagnosis = await read(a.id)
  assert.equal(diagnosis.runs[0]?.status, 'COMPLETED')
  assert.deepEqual(diagnosis.candidates, [])
  assert.deepEqual(await native(a.id), { id: original.id, turns: 3 })
  assert.deepEqual(await native(b.id), separate)
})

test('SESSION-02 在原会话上提测、追问、返工。提测和等待不续期，V2 仍要重新提测', async (t) => {
  const { call, create, at, read, send, native, run, get } = await setup(t)
  const { id } = await create('只加上次更新时间，别改频率')
  await run()
  const first = await native(id)
  const url = path(id) + '/releases'
  const releases = async () => (await call(url)).json<ReleaseView>()
  at(day)
  const action = 'DEPLOY_TEST'
  const binding = (await releases()).actions[action].binding
  const deployed = await call(url, { action, binding })
  assert.equal(deployed.statusCode, 200, deployed.body)
  at(7 * day)
  const v1 = await read(id)
  assert.equal(v1.session?.expiresAt, expiry(0))
  assert.equal(v1.session?.expiring, true)
  assert.deepEqual(await native(id), first)
  const feedback = await send(v1, '测试反馈，时间的标签不清楚')
  const question = await send(feedback, recall)
  assert.match(question.turns.at(-1)!.answer, /标签不清楚/)
  await send(question, '把标签改成上次获取库存')
  await run()
  const v2 = await read(id)
  assert.equal(v2.candidates.length, 2)
  const edited = await get(v2.candidates[1]!.runId)
  assert.equal(edited.workflow.chat?.parent?.id, v1.candidates[0]!.id)
  assert.equal(edited.workflow.reviews?.length, 2)
  assert.deepEqual(await native(id), { id: first.id, turns: 4 })
  const state = await releases()
  assert.equal(state.test.number, 1)
  assert.equal(state.actions.PUBLISH.binding, undefined)
})

test('SESSION-03、07 运行超过期限时等待停止确认，迟到回执不能续期或重新派单', async (t) => {
  const { create, node, call, read, native, at, sweep } = await setup(t)
  const start = await create('排查库存')
  const original = await native(start.id)
  const job = await node.next()
  assert.equal(job.type, 'dispatch')
  const { target } = job
  assert.ok(target.agentSessionRef)
  assert.ok(!JSON.stringify(start).includes(target.agentSessionRef))
  assert.equal((await node.handle({ type: 'accept', target })).type, 'start')
  assert.equal((await node.handle({ type: 'started', target })).type, 'ok')
  at(lifetime)
  assert.equal((await call('tasks/' + target.taskId + '/cancel', {})).statusCode, 200)
  await sweep()
  assert.equal((await read(start.id)).session?.status, 'ACTIVE')
  assert.equal((await node.handle({ type: 'orphan', target })).type, 'stop')
  const stopped = await read(start.id)
  assert.equal(stopped.status, 'OPEN')
  assert.equal(stopped.runs[0]?.status, 'CANCELLED')
  at(lifetime + day)
  const result = { ok: false, cleaned: true, elapsedMs: 10, reason: 'cancelled' } as const
  await node.handle({ type: 'result', target, result })
  assert.deepEqual((await read(start.id)).session, { ...stopped.session, status: 'DORMANT' })
  assert.deepEqual(await native(start.id), original)
  assert.equal((await node.next()).type, 'idle')
})

test('SESSION-03 排查期间确认先前的修改范围不能并发派工，排查结束后可重试', async (t) => {
  const { create, send, node, call, read, run } = await setup(t)
  const original = await create('改按钮和计价')
  const waiting = original.runs[0]!
  assert.equal(waiting.status, 'AWAITING_SCOPE')
  const context = await send(original, '排查库存')
  assert.equal(context.runs[1]?.status, 'QUEUED')
  const scope = () =>
    call('tasks/' + waiting.id + '/scope', { choice: 'INDEPENDENT', version: waiting.version })
  assert.equal((await scope()).statusCode, 409)
  assert.equal((await read(original.id)).runs[0]?.status, 'AWAITING_SCOPE')
  await run()
  assert.equal((await scope()).statusCode, 200)
  assert.equal((await node.next()).type, 'dispatch')
})

test('SESSION-04 开始执行后绑定归属发生变化，迟到的成功回执不能成为可信结果', async (t) => {
  const { create, node, sql, read } = await setup(t)
  const original = await create('排查库存')
  const other = await create('帮我提测')
  const job = await node.next()
  assert.equal(job.type, 'dispatch')
  const { target } = job
  await node.handle({ type: 'accept', target })
  await node.handle({ type: 'started', target })
  await sql`update mock_agent_sessions set thread_id = ${other.id} where thread_id = ${original.id}`
  const result = {
    ok: true,
    cleaned: true,
    elapsedMs: 42,
    diagnosis: { file: 'activity/stock.mjs', intervalMs: 1000, line: 3, commit: null },
  } as const
  const response = await node.handle({ type: 'result', target, result })
  assert.equal(response.type, 'stop')
  const view = await read(original.id)
  assert.equal(view.session?.status, 'EXPIRED')
  assert.equal(view.runs[0]?.status, 'BLOCKED')
  assert.ok(!view.runs[0]?.diagnosis)
})

test('SESSION-04 读取范围收窄后讨论改用新绑定，不能从旧会话回忆材料', async (t) => {
  const { changeRole, create, read, native, send } = await setup(t)
  const { id } = await create('此前的库存策略仅供本轮参考')
  const original = await native(id)
  await changeRole('mira', {
    repo: { read: ['activity/page/**'], write: [], history: false },
  })
  const response = await send(await read(id), recall)
  assert.doesNotMatch(response.turns.at(-1)!.answer, /此前的库存策略/)
  const next = await native(id)
  assert.notEqual(next.id, original.id)
  assert.equal(next.turns, 1)
})

test('SESSION-04、05 原生记录归属不符或确认丢失时提前过期，不在原窗口另建绑定', async (t) => {
  const { call, create, read, sql } = await setup(t)
  const missing = await create('改成 15 秒会怎样？')
  const mismatch = await create('只讨论按钮样式')
  const other = await create('帮我提测')
  await sql`delete from mock_agent_sessions where thread_id = ${missing.id}`
  await sql`update mock_agent_sessions set thread_id = ${other.id} where thread_id = ${mismatch.id}`
  for (const original of [missing, mismatch]) {
    const view = await read(original.id)
    assert.equal(view.status, 'OPEN')
    assert.equal(view.session?.status, 'EXPIRED')
    assert.deepEqual(view.turns, original.turns)
    const result = await call(path(view.id) + '/messages', { ...message(recall), version: view.version })
    assert.equal(result.statusCode, 409)
    assert.equal((await sql`select id from mock_agent_sessions where thread_id = ${view.id}`).length, 0)
  }
})

test('SESSION-06 交付意图不创建会话。仅实际讨论开始计时，登录、轮询和重复发送不续期', async (t) => {
  const { as, call, at, read, create, native } = await setup(t)
  const first = await create('帮我提测')
  assert.equal(first.session, undefined)
  const url = path(first.id)
  const input = { ...message('改成 15 秒会怎样？'), version: first.version }
  const post = () => call(url + '/messages', input)
  const replies = await Promise.all([post(), post()])
  assert.deepEqual(
    replies.map((r) => r.statusCode),
    [200, 200],
  )
  const { id } = await native(first.id)
  const relogin = await as('mira')
  for (const [elapsed, status, expiring] of [
    [30 * 60_000 - 1, 'ACTIVE', false],
    [30 * 60_000, 'DORMANT', false],
    [7 * day - 1, 'DORMANT', false],
    [7 * day, 'DORMANT', true],
    [lifetime - 1, 'DORMANT', true],
  ] as const) {
    at(elapsed)
    const view = (await relogin(url)).json<ThreadView>()
    assert.deepEqual(view.session, { status, expiring, expiresAt: expiry(0) })
    assert.ok(!JSON.stringify(view).includes(id))
    assert.equal((await post()).statusCode, 200)
  }
  assert.equal((await native(first.id)).turns, 1)
  at(lifetime)
  assert.equal((await read(first.id)).session?.status, 'EXPIRED')
})

test('SESSION-06、08 到期立即拦截旧消息、修订和范围确认。关联只延续适用的暂停', async (t) => {
  const { call, create, as, read, at, node, run, send, native } = await setup(t)
  const thread = await create('开放全球活动')
  await run()
  const hold = await openHold(await as('dave'), thread.runs[0]!.id)
  assert.equal((await hold.decide('REVISE', '技术意见不能成为新任务指令')).statusCode, 200)
  const original = await read(thread.id)
  const revision = original.runs[0]!
  assert.equal(revision.status, 'AWAITING_REVISION')
  assert.equal(original.candidates.length, 1)
  const mixed = (await create('改按钮和计价')).runs[0]!
  assert.equal(mixed.status, 'AWAITING_SCOPE')
  const url = path(original.id)
  at(lifetime)
  const stale = await call(url + '/messages', { ...message('缓存 60 秒'), version: original.version })
  assert.equal(stale.statusCode, 409)
  const revise = await call('tasks/' + revision.id + '/revisions', {
    version: revision.version,
    parentRevisionId: revision.revisionId,
    kind: 'cache',
    instruction: '缓存 60 秒',
  })
  assert.equal(revise.statusCode, 409)
  const scope = await call('tasks/' + mixed.id + '/scope', {
    version: mixed.version,
    choice: 'INDEPENDENT',
  })
  assert.equal(scope.statusCode, 409)
  assert.equal((await node.next()).type, 'idle')
  const linked = await create(recall, thread.id)
  assert.equal(linked.sourceId, thread.id)
  assert.equal(linked.turns.length, 1)
  assert.doesNotMatch(JSON.stringify(linked), /全球活动|技术意见不能成为新任务指令/)
  assert.deepEqual(linked.candidates, [])
  assert.equal((await native(linked.id)).turns, 1)
  const next = await send(linked, '刷新本地数据')
  await run()
  assert.equal((await read(next.id)).runs[0]?.status, 'PAUSED')
  const expired = await read(thread.id)
  assert.equal(expired.status, 'OPEN')
  assert.equal(expired.session?.status, 'EXPIRED')
  assert.deepEqual(expired.turns, original.turns)
  assert.deepEqual(expired.candidates, original.candidates)
  assert.equal(expired.runs[0]?.revisionCount, 1)
  assert.equal((await call(url + '/close', { version: expired.version })).statusCode, 200)
  assert.equal((await read(thread.id)).status, 'CLOSED')
})

test('SESSION-07 离线时到期先停用，重连逐一回收。重复清理不能影响刚续聊的会话', async (t) => {
  const { create, read, native, at, send, sql, project, sweep } = await setup(t)
  const batch = await Promise.all(Array.from({ length: 24 }, (_, i) => create('讨论方案 ' + i)))
  const [active, stale] = batch
  assert.ok(active && stale)
  const original = await native(active.id)
  at(lifetime - 1)
  await send(await read(active.id), recall)
  at(lifetime)
  await sweep(false)
  assert.equal((await read(stale.id)).session?.status, 'EXPIRED')
  assert.equal((await sql`select id from mock_agent_sessions where thread_id = ${stale.id}`).length, 1)
  const pending = await sql`
    select s.thread_id from agent_sessions s join threads t on t.id = s.thread_id
    where t.project_id = ${project.id} and s.ended_at is not null and s.cleaned_at is null`
  assert.equal(pending.length, batch.length - 1)
  await sweep()
  await sweep()
  const cleaned = await sql`
    select s.thread_id from agent_sessions s join threads t on t.id = s.thread_id
    left join mock_agent_sessions m on m.thread_id = t.id
    where t.project_id = ${project.id} and s.cleaned_at is not null and m.id is null`
  assert.equal(cleaned.length, batch.length - 1)
  assert.deepEqual((await read(stale.id)).turns, stale.turns)
  assert.deepEqual(await native(active.id), { id: original.id, turns: 2 })
})

test('SESSION-07 工作完成后才重新计时。提测回执未知时暂缓回收，核对后仍可查交付', async (t) => {
  const { create, read, run, native, at, sweep, store, project, call } = await setup(t)
  const { id } = await create('修改按钮样式')
  const original = await native(id)
  at(lifetime)
  await sweep()
  assert.notEqual((await read(id)).session?.status, 'EXPIRED')
  assert.deepEqual(await native(id), original)
  await run()
  const completed = await read(id)
  assert.equal(completed.session?.expiresAt, expiry(lifetime))
  const actor = await store.getRole(project.id, 'mira')
  assert.ok(actor)
  const url = path(id) + '/releases'
  const releases = async () => (await call(url)).json<ReleaseView>()
  const binding = (await releases()).actions.DEPLOY_TEST.binding
  const deploy = releaseInput.parse({ action: 'DEPLOY_TEST', binding })
  const pending = await releaseService(store, actor, id, deploy, 'LOST_RECEIPT')
  assert.equal(pending.next, 'CHECK')
  at(2 * lifetime)
  await sweep()
  assert.deepEqual(await native(id), original)
  const pastDue = await read(id)
  assert.equal(pastDue.session?.status, 'EXPIRED')
  const listed = (await call('threads')).json<ThreadView[]>().find((r) => r.id === id)
  assert.deepEqual(listed?.session, pastDue.session)
  const retry = await call(path(id) + '/messages', { ...message(recall), version: pastDue.version })
  assert.equal(retry.statusCode, 409)
  const check = await call(url, { action: 'CHECK', binding: (await releases()).actions.CHECK.binding })
  assert.equal(check.statusCode, 200, check.body)
  const receipt = check.json<ReleaseView>()
  assert.equal(receipt.test.number, 1)
  await sweep()
  const expired = await read(id)
  assert.equal(expired.session?.status, 'EXPIRED')
  assert.deepEqual(expired.candidates, completed.candidates)
  assert.deepEqual((await releases()).history, receipt.history)
})

test('SESSION-08 过期后仍能核验并交付已有候选。关闭后新开关联对话不继承提测资格', async (t) => {
  const { create, read, run, at, sweep, call } = await setup(t)
  const { id } = await create('只加上次更新时间')
  await run()
  at(lifetime)
  await sweep()
  assert.equal((await read(id)).session?.status, 'EXPIRED')
  const url = path(id) + '/releases'
  let state = (await call(url)).json<ReleaseView>()
  for (const action of ['DEPLOY_TEST', 'PUBLISH'] as const) {
    const { binding, reason } = state.actions[action]
    assert.ok(binding, reason)
    const result = await call(url, { action, binding, ...(action === 'PUBLISH' && { confirmed: true }) })
    assert.equal(result.statusCode, 200, result.body)
    state = result.json<ReleaseView>()
  }
  assert.equal(state.live.number, 1)
  const { version, session } = await read(id)
  assert.equal(session?.status, 'EXPIRED')
  const retry = await call(path(id) + '/messages', { ...message('把标签改成上次获取库存'), version })
  assert.equal(retry.statusCode, 409)
  assert.equal((await call(path(id) + '/close', { version })).statusCode, 200)
  const linked = await create(recall, id)
  assert.equal(linked.sourceId, id)
  assert.deepEqual(linked.candidates, [])
  const fresh = (await call(path(linked.id) + '/releases')).json<ReleaseView>()
  assert.deepEqual(fresh.history, [])
  assert.equal(fresh.actions.PUBLISH.binding, undefined)
  assert.equal((await read(id)).status, 'CLOSED')
  assert.deepEqual((await call(url)).json<ReleaseView>().history, state.history)
})
