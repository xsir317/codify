import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ThreadView, ProjectMode } from '../../packages/shared/src/threads.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'
import { mainWriter } from '../main-writer.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { textGit } from '../../apps/runner/src/git.ts'
import { sampleRemote, resolveMain } from '../../apps/runner/src/sample-remote.ts'

async function demo(
  t: TestContext,
  project: ProjectMode = 'activity',
  text = '只加上次更新时间',
  actor = 'mira',
) {
  const env = await session(t)
  const call = await env.as(actor)
  const first = await call('threads', { project, text, clientMessageId: randomUUID() })
  assert.equal(first.statusCode, 201, first.body)
  const path = 'threads/' + first.json().id
  const read = async () => (await call(path)).json<ThreadView>()
  const send = async (text: string, id = randomUUID(), version?: string) => {
    const response = await call(path + '/messages', {
      text,
      clientMessageId: id,
      version: version ?? (await read()).version,
    })
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ThreadView>()
  }
  await env.run()
  resolveMain(env.runner, env.project.id)
  return { ...env, call, path, read, send, advance: mainWriter(env.runner) }
}

function publishFile({ runner }: Awaited<ReturnType<typeof demo>>, file: string, text: string) {
  const writer = join(runner.state, 'maintainer')
  writeFileSync(join(writer, file), text + '\n')
  textGit(writer, 'commit', '-am', 'Edit on main')
  textGit(writer, 'push', 'origin', 'main')
  return textGit(writer, 'rev-parse', 'HEAD')
}

test('SYNC-03 模拟工作 Agent 自动合并同一行标题和时间提示，保留双方改动', async (t) => {
  const env = await demo(t)
  const head = publishFile(
    env,
    'activity/page/index.html',
    '<main><h1>迎春活动</h1><button>查看库存</button></main>',
  )
  await env.send('同步主干')
  await env.run()
  const next = await env.read()
  assert.equal(next.baseline, head)
  assert.equal(next.candidates.length, 2)
  assert.match(next.turns.at(-1)!.answer, /自动合并/)
  const file = next.candidates[1]!.patch!.changes[0]!
  assert.match(file.before!.text, /迎春活动/)
  assert.match(file.after!.text, /迎春活动.*上次更新时间/)
})

test('SYNC-04 计价方案冲突必须由人明确选择，主干推进使旧选择失效', async (t) => {
  const env = await demo(t, 'pr', '修改计价规则', 'alice')
  const initial = await env.read()
  const price = (rate: number) =>
    publishFile(env, 'pricing/discount.mjs', 'export const discount = ' + rate)
  price(0.85)
  const conflict = await env.send('同步主干')
  assert.match(conflict.turns.at(-1)!.answer, /75%.*85%/)
  assert.ok(conflict.conflict)
  assert.equal(conflict.baseline, initial.baseline)
  assert.equal(conflict.runs.at(-1)?.canDeliver, false)
  const question = await env.send('如果采用主干方案呢？')
  assert.equal(question.runs.length, 1)
  assert.ok(question.conflict)
  const head = price(0.9)
  const stale = await env.send('冲突处保留本任务方案')
  assert.match(stale.turns.at(-1)!.answer, /主干.*变化/)
  assert.equal(stale.baseline, initial.baseline)
  assert.equal(stale.runs.length, 1)
  const updated = await env.send('同步主干')
  assert.match(updated.turns.at(-1)!.answer, /90%/)
  const result = await env.send('冲突处采用主干方案')
  assert.equal(result.baseline, head)
  assert.match(result.turns.at(-1)!.answer, /采用主干方案/)
  assert.doesNotMatch(result.turns.at(-1)!.answer, /包含本任务的全部改动/)
  assert.equal(result.integrated, true)
  assert.equal(result.conflict, undefined)
  assert.equal((await env.send('冲突处保留本任务方案')).runs.length, 1)
})

test('只变基线不生成空版本，原提测链接、回滚证据仍能按原候选核对', async (t) => {
  const env = await demo(t)
  const url = env.path + '/releases'
  const release = async (action: 'DEPLOY_TEST' | 'PUBLISH' | 'ROLLBACK') => {
    const view = (await env.call(url)).json<ReleaseView>()
    const option = view.actions[action]
    assert.ok(option.binding, option.reason)
    const result = await env.call(url, {
      action,
      binding: option.binding,
      ...(action !== 'DEPLOY_TEST' ? { confirmed: true } : {}),
    })
    assert.equal(result.statusCode, 200, result.body)
    return result.json<ReleaseView>()
  }
  const first = await release('DEPLOY_TEST')
  await release('PUBLISH')
  const writer = join(env.runner.state, 'maintainer')
  textGit(writer, 'commit', '--allow-empty', '-m', 'no tree changes')
  textGit(writer, 'push', 'origin', 'main')
  await env.send('同步主干')
  await env.run()
  assert.equal((await env.read()).candidates.length, 1)
  assert.equal((await env.call(url + '/' + first.test.deliveryId + '/test')).statusCode, 200)
  await env.send('把标签改成上次获取库存')
  await env.run()
  await release('DEPLOY_TEST')
  assert.equal((await release('PUBLISH')).live.number, 2)
  assert.equal((await release('ROLLBACK')).live.number, 1)
})

test('暂缓合并后原版本仍不可交付，可以重新同步并决定', async (t) => {
  const env = await demo(t, 'activity', '修改按钮样式')
  const head = env.advance('button { color: red; }\n')
  assert.ok((await env.send('同步主干')).conflict)
  assert.equal((await env.send('暂缓合并')).conflict, undefined)
  const releases = (await env.call(env.path + '/releases')).json<ReleaseView>()
  assert.equal(releases.actions.DEPLOY_TEST.binding, undefined)
  assert.ok((await env.send('同步主干')).conflict)
  await env.send('冲突处保留本任务方案')
  await env.run()
  assert.equal((await env.read()).baseline, head)
})

test('用户选择后检查失败，恢复冲突并要求重新核对主干', async (t) => {
  const env = await demo(t, 'activity', '修改按钮样式')
  env.advance('button { color: red; }\n')
  publishFile(env, 'activity/page/index.html', '<main></main>')
  assert.ok((await env.send('同步主干')).conflict?.selectable)
  await env.send('冲突处保留本任务方案')
  await env.run()
  const failed = await env.read()
  assert.equal(failed.runs.at(-1)?.status, 'FAILED')
  assert.equal(failed.conflict?.selectable, false)
  assert.equal(
    (await env.call(env.path + '/releases')).json<ReleaseView>().actions.DEPLOY_TEST.binding,
    undefined,
  )
})

test('选择主干颜色仍保留本任务其他样式和主干新增的属性，重新检查', async (t) => {
  const env = await demo(t, 'activity', '修改按钮样式')
  const head = env.advance('button { color: red; font-size: 15px; }\n')
  const asked = await env.send('同步主干')
  assert.match(asked.turns.at(-1)!.answer, /白色.*红色/)
  await env.send('冲突处采用主干方案')
  await env.run()
  const updated = await env.read()
  assert.equal(updated.baseline, head)
  const result = updated.candidates.at(-1)!.patch!.changes[0]!.after!.text
  assert.match(result, /font-size: 15px/)
  assert.match(result, /background: #5046df/)
  assert.match(result, /color: red/)
})

test('SYNC-01 原对话预览、同步、重新提测和续改，旧发布确认不可重放', async (t) => {
  const { send, call, read, path, run, get, advance } = await demo(t)
  await send('把标签改成上次获取库存')
  await run()
  const before = await read()
  const releases = async (body?: object) => (await call(path + '/releases', body)).json<ReleaseView>()
  const deployed = await releases({
    action: 'DEPLOY_TEST',
    binding: (await releases()).actions.DEPLOY_TEST.binding,
  })
  assert.equal(deployed.test.number, 2)
  const old = { action: 'PUBLISH', confirmed: true, binding: deployed.actions.PUBLISH.binding }
  const head = advance('button { color: green; }\n')
  const peek = await send('查看主干变化')
  assert.match(peek.turns.at(-1)!.answer, /style\.css/)
  assert.deepEqual(peek.candidates, before.candidates)
  assert.equal((await releases()).progress, '测试中')
  const key = randomUUID()
  const sync = await send('同步主干', key, peek.version)
  assert.equal(sync.runs.length, 3)
  assert.equal((await send('同步主干', key, peek.version)).runs.length, 3)
  await run()
  const after = await read()
  const v3 = after.candidates.at(-1)!
  assert.equal(v3.number, 3, JSON.stringify(after.turns))
  assert.equal(v3.preview?.timestampLabel, '上次获取库存')
  assert.deepEqual(
    v3.patch?.changes.map((c) => c.path),
    ['activity/page/index.html'],
  )
  assert.equal(after.runs.at(-1)?.baseCommitSha, head)
  assert.equal(
    (await get(v3.runId)).workflow.chat?.agentSessionRef,
    (await get(before.runs[0]!.id)).workflow.chat?.agentSessionRef,
  )
  assert.equal((await releases()).progress, '开发中 · 未测试')
  assert.equal((await call(path + '/releases', old)).statusCode, 409)
  assert.equal((await send('同步主干')).runs.length, 3)
  await send('再改一下小屏排版')
  await run()
  const edited = await read()
  assert.equal(edited.candidates.length, 4)
  assert.equal(edited.runs.at(-1)!.baseCommitSha, head)
  assert.match(
    edited.candidates.at(-1)!.patch!.changes.find((c) => c.path.endsWith('.css'))!.before!.text,
    /green/,
  )
})

test('SYNC-02 冲突和过时请求保留原版，撤权后隐藏变化与冲突文件名', async (t) => {
  const { send, read, call, path, changeRole, advance } = await demo(t, 'pr', '修改按钮样式')
  const before = await read()
  advance('button { color: red; }\n')
  const conflict = await send('帮我 rebase 一下 main')
  assert.match(conflict.turns.at(-1)!.answer, /冲突/)
  assert.deepEqual(conflict.candidates, before.candidates)
  const stale = await call(path + '/messages', {
    text: '同步主干',
    version: before.version,
    clientMessageId: randomUUID(),
  })
  assert.equal(stale.statusCode, 409)
  await changeRole('mira', { repo: { read: ['pricing/**'], write: [], history: false } })
  const restricted = await read()
  assert.doesNotMatch(JSON.stringify(restricted.turns), /style\.css/)
  assert.ok(!restricted.candidates[0]?.patch)
})

test('同步后的 PR 仅包含本任务自己的修改，父提交为核准后的主干', async (t) => {
  const { send, call, read, run, runner, advance } = await demo(t, 'pr')
  const head = advance('button { color: gray; }\n')
  await send('同步主干')
  await run()
  const last = (await read()).runs.at(-1)!
  assert.equal(last.baseCommitSha, head)
  assert.equal(last.canDeliver, true, JSON.stringify(last))
  const response = await call('tasks/' + last.id + '/deliveries', {
    version: last.version,
    revisionId: last.revisionId,
  })
  assert.equal(response.statusCode, 202, response.body)
  await run()
  await run()
  const branch = (await read()).runs.at(-1)!.delivery!.branch
  const remote = sampleRemote(runner)
  assert.equal(textGit(remote, 'rev-parse', branch + '^'), head)
  assert.equal(textGit(remote, 'diff', '--name-only', head, branch), 'activity/page/index.html')
})

test('已被主干采纳的改动不重复交付，同一对话基于新提交继续，保留历史', async (t) => {
  const { send, read, advance, runner, run, call, path } = await demo(t, 'activity', '修改按钮样式')
  const before = (await read()).candidates[0]!
  const head = advance(before.patch!.changes[0]!.after!.text)
  const integrated = await send('同步主干')
  assert.equal(integrated.baseline, head)
  assert.deepEqual(integrated.candidates, [before])
  assert.equal(
    (await call(path + '/releases')).json<ReleaseView>().actions.DEPLOY_TEST.binding,
    undefined,
  )
  await send('只加上次更新时间')
  await run()
  const next = await read()
  assert.equal(next.candidates.length, 2)
  assert.equal(next.runs.at(-1)!.baseCommitSha, head)
  assert.deepEqual(
    next.candidates[1]!.patch!.changes.map((c) => c.path),
    ['activity/page/index.html'],
  )
  assert.equal(textGit(sampleRemote(runner), 'rev-parse', 'main'), head)
})

test('同步的沙箱检查失败时不覆盖当前候选，下一轮仍可基于原提交工作', async (t) => {
  const { runner, send, read, run } = await demo(t)
  const before = await read()
  const writer = join(runner.state, 'maintainer')
  writeFileSync(join(writer, 'activity/page/style.css'), 'button {}\n')
  textGit(writer, 'commit', '-am', 'invalid page')
  textGit(writer, 'push', 'origin', 'main')
  await send('同步主干')
  await run()
  const failed = await read()
  assert.equal(failed.runs.at(-1)?.status, 'FAILED')
  assert.equal(failed.baseline, before.baseline)
  assert.deepEqual(failed.candidates, before.candidates)
  await send('把标签改成上次获取库存')
  await run()
  const next = await read()
  assert.equal(next.candidates.at(-1)?.preview?.timestampLabel, '上次获取库存')
  assert.equal(next.runs.at(-1)?.baseCommitSha, before.baseline)
})
