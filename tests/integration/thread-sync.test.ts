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

async function demo(t: TestContext, project: ProjectMode = 'activity', text = '只加上次更新时间') {
  const env = await session(t)
  const call = await env.as('mira')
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
