import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { textGit } from '../../apps/runner/src/git.ts'
import { sampleRemote } from '../../apps/runner/src/sample-remote.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { mainWriter } from '../main-writer.ts'
import { session } from './session.ts'

const message = (text: string) => ({ text, clientMessageId: randomUUID() })

test('SESSION-08 过期后从最新主干排查和交付，保留旧任务及未合并分支。主干不可核实时可原样重试', async (t) => {
  const { as, get, project, run, runner, store } = await session(t)
  const call = await as('mira')
  const read = async (id: string) => (await call('threads/' + id)).json<ThreadView>()
  async function start(text: string, sourceId?: string) {
    const result = await call('threads', { project: 'pr', ...message(text), sourceId })
    assert.equal(result.statusCode, 201, result.body)
    return result.json<ThreadView>()
  }
  async function edit(thread: ThreadView, text: string) {
    const result = await call('threads/' + thread.id + '/messages', {
      ...message(text),
      version: thread.version,
    })
    assert.equal(result.statusCode, 200, result.body)
    await run()
    return read(thread.id)
  }
  async function deliver(thread: ThreadView) {
    const { id, revisionId, version } = thread.runs.at(-1)!
    const response = await call('tasks/' + id + '/deliveries', { revisionId, version })
    assert.equal(response.statusCode, 202, response.body)
    await run()
    await run()
    const { delivery } = (await read(thread.id)).runs.at(-1)!
    assert.ok(delivery?.pr)
    return delivery.branch
  }
  const original = await start('只加上次更新时间')
  await run()
  const second = await edit(await read(original.id), '把标签改成上次获取库存')
  assert.equal(second.candidates.length, 2)
  const oldBranch = await deliver(second)
  const remote = sampleRemote(runner)
  const oldHead = textGit(remote, 'rev-parse', oldBranch)
  const before = await read(original.id)
  const advance = mainWriter(runner)
  const style = 'button { color: green; }\n'
  const base = advance(style)
  assert.notEqual(base, project.baseCommitSha)
  const later = Date.now() + 15 * 86_400_000
  store.sessions.now = () => later
  await store.sessions.sweep(project.id, true)
  const expired = await read(original.id)
  assert.equal(expired.session?.status, 'EXPIRED')
  assert.equal(expired.status, 'OPEN')
  assert.deepEqual(expired.candidates, before.candidates)

  // Discussion must not read or pin the unavailable branch.
  textGit(remote, 'update-ref', '-d', 'refs/heads/main')
  const linked = await start('改成 15 秒会怎样？', original.id)
  assert.deepEqual(linked.runs, [])
  assert.deepEqual(linked.candidates, [])
  const request = { ...message('排查库存，先查别改'), version: linked.version }
  const diagnose = () => call('threads/' + linked.id + '/messages', request)
  const error = await diagnose()
  assert.equal(error.statusCode, 503, error.body)
  assert.match(error.json().message, /重试/)
  assert.deepEqual(await read(linked.id), linked)
  textGit(remote, 'update-ref', 'refs/heads/main', base)
  const refs = () => textGit(remote, 'for-each-ref', 'refs/heads')
  const branches = refs()
  const retry = await diagnose()
  assert.equal(retry.statusCode, 200, retry.body)
  await run()
  const first = await read(linked.id)
  assert.equal(first.runs[0]?.baseCommitSha, base)
  assert.equal(first.runs[0]?.status, 'COMPLETED')
  assert.equal(refs(), branches)
  assert.deepEqual(await read(original.id), expired)

  const close = await call('threads/' + original.id + '/close', { version: expired.version })
  assert.equal(close.statusCode, 200, close.body)
  const next = await start('修改按钮样式', original.id)
  await run()
  const updated = await read(next.id)
  const current = await get(updated.runs[0]!.id)
  assert.equal(current.workflow.chat?.parent, undefined)
  assert.equal(current.attempts[0]?.packet.parentChanges, undefined)
  assert.equal(current.attempts[0]?.packet.manifest.baseCommitSha, base)
  assert.equal(updated.candidates[0]?.patch?.changes[0]?.before?.text, style)
  const branch = await deliver(updated)
  assert.notEqual(branch, oldBranch)
  assert.equal(textGit(remote, 'rev-parse', branch + '^'), base)
  assert.equal(textGit(remote, 'diff', '--name-only', base, branch), 'activity/page/style.css')
  assert.equal(textGit(remote, 'rev-parse', oldBranch), oldHead)
  assert.equal((await read(original.id)).status, 'CLOSED')

  // The first linked thread already pinned the commit during read-only work.
  advance('button { color: red; }\n')
  const changed = await edit(first, '修改按钮样式')
  assert.equal(changed.runs.at(-1)?.baseCommitSha, base)
  assert.equal(changed.candidates[0]?.patch?.changes[0]?.before?.text, style)
  const refined = await edit(changed, '再改一下小屏排版')
  assert.equal(refined.candidates.length, 2)
  assert.equal(refined.runs.at(-1)?.baseCommitSha, base)
  assert.equal(refined.candidates[1]?.patch?.changes[0]?.before?.text, style)
  assert.deepEqual(await store.getProject(project.id), project)
})
