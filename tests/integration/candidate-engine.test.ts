import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import type { Change } from '../../packages/shared/src/artifacts.ts'
import { verifyDispatch, type Work } from '../../packages/shared/src/dispatch.ts'
import { demoProject, demoRoles } from '../../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart, report, targetFor } from '../../apps/control-plane/src/tasks.ts'
import { preview } from '../../apps/control-plane/src/artifacts.ts'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { runSandbox } from '../../apps/runner/src/sandbox.ts'
import { digest } from '../../packages/shared/src/sign.ts'
import { session } from './session.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { sampleRemote } from '../../apps/runner/src/local-delivery.ts'
import { textGit } from '../../apps/runner/src/git.ts'
import { sampleReview } from '../gate.ts'

function setup(t: test.TestContext, actor = demoRoles.mira) {
  const root = mkdtempSync(join(tmpdir(), 'codify-candidate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const project = demoProject(fixture.head)
  const keys = generateKeyPairSync('ed25519')
  const threadId = randomUUID()
  async function run(kind: Work['kind'], changes?: Change[]) {
    const task = createTask(project, actor, { kind, instruction: kind })
    task.workflow.chat = {
      threadId,
      project: 'activity',
      ...(changes ? { parent: { id: randomUUID(), digest: digest(changes), changes } } : {}),
    }
    if (kind !== 'diagnose') await sampleReview(task, actor)
    const attempt = dispatch(task, project, actor, keys.privateKey)
    verifyDispatch(attempt.packet, targetFor(task), Date.now(), keys.publicKey)
    ackStart(task, attempt.id)
    const steps: string[] = []
    const result = await runSandbox({
      repo,
      fixture,
      packet: attempt.packet,
      exchange: '/exchange',
      until: Date.now() + 10000,
      progress: async (step) => {
        steps.push(step)
        if (step === 'prepared')
          for (const c of changes ?? []) {
            assert.equal(
              readFileSync(join('/exchange', attempt.id, 'work', c.path), 'utf8'),
              c.after!.text,
            )
          }
      },
    })
    report(task, attempt.id, result)
    if (task.status === 'CHECKING') await sampleReview(task, actor)
    assert.deepEqual(readdirSync('/exchange'), [])
    return { task, result, steps }
  }
  async function edit(kind: Work['kind'], changes?: Change[]) {
    const { task, result } = await run(kind, changes)
    assert.ok(result.ok && result.patch, JSON.stringify(result))
    assert.equal(result.patch.exitCode, 0)
    assert.equal(
      task.status,
      result.patch.incremental?.length === 0 ? 'COMPLETED' : 'READY',
      JSON.stringify(task.events),
    )
    return result.patch
  }
  return { edit, run }
}

test('跨沙箱时间、标签、小屏样式逐版叠加。重复要求不升版，可只读复核固定轮询', async (t) => {
  for (const actor of [demoRoles.mira, demoRoles.dave]) {
    const { edit, run } = setup(t, actor)
    const v1 = await edit('timestamp')
    assert.deepEqual(v1.incremental, v1.changes)
    assert.deepEqual(
      v1.changes.map((c) => c.path),
      ['activity/page/index.html'],
    )
    assert.equal(preview(v1.changes)?.timestampLabel, '上次更新时间')
    const v2 = await edit('label', v1.changes)
    assert.equal(v2.incremental!.length, 1)
    assert.deepEqual(v2.incremental![0]!.before, v1.changes[0]!.after)
    assert.deepEqual(v2.changes[0]!.before, v1.changes[0]!.before)
    assert.equal(
      v2.changes[0]!.after!.text,
      v1.changes[0]!.after!.text.replace('上次更新时间', '上次获取库存'),
    )
    const v3 = await edit('compact', v2.changes)
    assert.deepEqual(
      v3.incremental!.map((c) => c.path),
      ['activity/page/style.css'],
    )
    assert.deepEqual(v3.changes[0], v2.changes[0])
    assert.deepEqual(preview(v3.changes), {
      title: '冬日活动',
      accent: false,
      timestampLabel: '上次获取库存',
      compact: true,
    })
    const same = await edit('label', v3.changes)
    assert.deepEqual(same.incremental, [])
    assert.deepEqual(same.changes, v3.changes)
    const diagnostic = await run('diagnose', v3.changes)
    assert.ok(diagnostic.result.ok && diagnostic.result.diagnosis?.intervalMs === 1000)
    const styled = await edit('style', v3.changes)
    const copy = await edit('copy', styled.changes)
    assert.deepEqual(preview(copy.changes), {
      title: '冬日限时特惠',
      accent: true,
      timestampLabel: '上次获取库存',
      compact: true,
    })
  }
})
test('父版与固定原文不匹配时，在写入、启动 Agent 前拒绝并清理', async (t) => {
  const { edit, run } = setup(t)
  const v1 = await edit('style')
  v1.changes[0]!.before!.text = '旧基线'
  const { result, steps } = await run('copy', v1.changes)
  assert.equal(result.ok, false)
  assert.deepEqual(steps, [])
})
test('Docker 双击样本实测两次请求，修复后仅发一次，回归继续覆盖先前行为，重复操作无新候选', async (t) => {
  const { edit } = setup(t)
  const style = await edit('style')
  assert.deepEqual(
    style.verification?.map((v) => v.phase),
    ['regression'],
  )
  assert.ok(style.untested.some((x) => /视觉|人工/.test(x)))
  const fixed = await edit('dedupe', style.changes)
  assert.deepEqual(
    fixed.verification?.map(({ phase, exitCode, requests }) => [phase, exitCode, requests]),
    [
      ['red', 1, 2],
      ['green', 0, 1],
      ['regression', 0, undefined],
    ],
  )
  assert.match(fixed.verification![2]!.detail, /重试/)
  assert.match(fixed.verification![0]!.detail, /自编用例.*3 次/)
  assert.match(fixed.verification![1]!.detail, /自编用例.*1 次/)
  assert.match(fixed.verification![2]!.detail, /自测回归/)
  assert.deepEqual(
    fixed.incremental!.map((change) => change.path),
    ['activity/page/click.mjs'],
  )
  assert.deepEqual(preview(fixed.changes), { title: '冬日活动', accent: true, dedupe: true })
  const repeat = await edit('dedupe', fixed.changes)
  assert.deepEqual(repeat.incremental, [])
  assert.deepEqual(
    repeat.verification?.map((v) => v.phase),
    ['regression'],
  )
  const next = await edit('timestamp', fixed.changes)
  assert.match(next.verification![0]!.detail, /重试/)
  assert.equal(preview(next.changes)?.dedupe, true)
})
test('模拟父版本缺失按钮，检查脚本异常不会被当作完成预期失败的证据', async (t) => {
  const { edit, run } = setup(t)
  const copy = await edit('copy')
  copy.changes[0]!.after!.text = '<main></main>\n'
  const { task, result } = await run('dedupe', copy.changes)
  assert.equal(task.status, 'FAILED')
  assert.ok(result.ok && result.patch)
  assert.notEqual(result.patch.exitCode, 0)
  assert.deepEqual(result.patch.incremental, [])
  const rows = result.patch.verification!
  assert.equal(rows[0]!.phase, 'red')
  assert.equal(rows[0]!.requests, undefined)
  assert.match(rows[0]!.detail, /无法|异常/)
  assert.equal(rows[1]!.exitCode, null)
  assert.equal(rows[2]!.exitCode, null)
})
test('经控制面、数据库与 Runner 流转后，本地 PR 重建含样式和双击修复的累计版本', async (t) => {
  const { as, get, run, project, runner } = await session(t)
  const actor = await as('lin')
  const created = await actor('threads', {
    project: 'pr',
    clientMessageId: randomUUID(),
    text: '修改按钮样式',
  })
  assert.equal(created.statusCode, 201, created.body)
  const path = 'threads/' + created.json().id
  await run()
  const first = (await actor(path)).json<ThreadView>()
  assert.equal(first.candidates.length, 1)
  const updated = await actor(path + '/messages', {
    version: first.version,
    clientMessageId: randomUUID(),
    text: '修复连续点击出现重复请求',
  })
  assert.equal(updated.statusCode, 200, updated.body)
  await run()
  const view = (await actor(path)).json<ThreadView>()
  const next = view.runs.at(-1)!
  assert.equal(view.candidates.length, 2, JSON.stringify(view.turns))
  const patch = next.patch!
  assert.equal(patch.incremental?.length, 1)
  assert.equal(patch.changes.length, 2)
  assert.equal(patch.verification?.[0]?.requests, 2)
  const requested = await actor('tasks/' + next.id + '/deliveries', {
    version: next.version,
    revisionId: next.revisionId,
  })
  assert.equal(requested.statusCode, 202, requested.body)
  await run()
  await run()
  const done = await get(next.id)
  assert.equal(done.status, 'COMPLETED')
  const remote = sampleRemote(runner)
  const delivered = done.workflow.delivery!.pushed!
  for (const c of patch.changes)
    assert.equal(textGit(remote, 'show', delivered + ':' + c.path), c.after!.text.trim())
  assert.equal(textGit(remote, 'rev-parse', 'main'), project.baseCommitSha)
})
