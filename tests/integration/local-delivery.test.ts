import { strict as assert } from 'node:assert'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { demoRoles, scopeFor } from '../../apps/control-plane/src/roles.ts'
import { makeDispatch } from '../../packages/shared/src/dispatch.ts'
import { digest } from '../../packages/shared/src/sign.ts'
import { prepareDelivery, approve, approvalTTL } from '../../packages/shared/src/delivery.ts'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { textGit } from '../../apps/runner/src/git.ts'
import { prepareLocal, sampleRemote } from '../../apps/runner/src/local-delivery.ts'

function setup(t: TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'codify-delivery-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const repo = join(state, 'repo'),
    fixture = createFixture(repo)
  const runner = { state, repo, fixture, projectId: 'order-center', exchange: join(state, 'no-sandbox') }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const link = { publicKey, online: () => true }
  const at = Date.now() - 2 * approvalTTL
  const work = { kind: 'style' } as const
  const target = {
    taskId: randomUUID(),
    projectId: runner.projectId,
    attemptId: randomUUID(),
    revisionId: randomUUID(),
    actorId: 'lin',
    runnerId: 'local',
    baseCommitSha: fixture.head,
    policyVersion: '1.1',
  }
  const dispatch = makeDispatch(target, work, scopeFor(demoRoles.lin, work), at, privateKey, true)
  const content = (text: string) => ({ mode: '100644' as const, text })
  const changes = [
    {
      path: 'activity/page/style.css',
      before: content('button { color: #334155; }\n'),
      after: content('button { color: blue; }\n'),
    },
  ]
  const job = prepareDelivery(
    target,
    dispatch,
    changes,
    randomUUID(),
    digest('checked'),
    randomUUID(),
    at,
  )
  const stage = () => {
    const staged = prepareLocal(runner, job)
    t.after(() => staged.close())
    return staged
  }
  const remote = sampleRemote(runner)
  return { runner, stage, remote, job, privateKey, link, dispatch, branch: job.spec.git.targetBranch! }
}

test('使用可信提交和核定内容重建同一个提交，不读取工作树。断线、错误指令和重放无效果，模拟 PR 只写一份', (t) => {
  const { runner, stage, remote, job, privateKey, link, dispatch, branch } = setup(t)
  writeFileSync(join(runner.repo, 'activity/page/style.css'), '未提交的干扰内容')
  writeFileSync(join(runner.repo, 'private.txt'), '绝不交付')
  const a = stage()
  const b = stage()
  assert.equal(a.commit, b.commit)
  assert.equal(a.inspect('PUSH'), 'ABSENT')
  const old = approve(job, 'PUSH', a.commit, job.spec.createdAt, privateKey)
  const push = approve(job, 'PUSH', a.commit, Date.now(), privateKey)
  const pr = approve(job, 'PR', a.commit, Date.now(), privateKey)
  for (const invalid of [
    old,
    dispatch.manifest,
    pr,
    {},
    null,
    { ...push, commit: runner.fixture.head },
  ]) {
    assert.throws(() => a.apply('PUSH', invalid, link))
  }
  assert.throws(() => a.apply('PR', pr, link))
  assert.throws(() => a.apply('PUSH', push, { ...link, online: () => false }))
  assert.equal(a.inspect('PUSH'), 'ABSENT')
  a.apply('PUSH', push, link)
  assert.throws(() => b.apply('PUSH', push, link))
  assert.equal(b.inspect('PUSH'), 'CONFIRMED')
  assert.equal(b.inspect('PR'), 'ABSENT')
  assert.equal(textGit(remote, 'rev-parse', 'refs/heads/main'), runner.fixture.head)
  assert.equal(textGit(remote, 'rev-parse', branch + '^'), runner.fixture.head)
  assert.equal(textGit(remote, 'show', branch + ':activity/page/style.css'), 'button { color: blue; }')
  assert.equal(textGit(remote, 'diff', '--name-only', 'main', branch), 'activity/page/style.css')
  assert.throws(() => b.apply('PR', push, link))
  b.apply('PR', pr, link)
  assert.equal(a.inspect('PR'), 'CONFIRMED')
  assert.throws(() => a.apply('PR', pr, link))
  assert.equal(readdirSync(join(runner.state, 'prs')).length, 1)
  assert.equal(textGit(runner.repo, 'branch', '--list'), '* main')
  assert.equal(textGit(runner.repo, 'remote'), '')
})
test('补丁的旧内容不匹配时不重建。已有分支和主干漂移均停止且不覆盖', (t) => {
  const { stage, remote, job, runner, link, privateKey, branch } = setup(t)
  const bad = structuredClone(job.changes)
  bad[0]!.before!.text = '错误基线'
  const other = {
    ...job,
    changes: bad,
    spec: {
      ...job.spec,
      patchDigest: digest(bad),
      body: job.spec.body.replace(job.spec.patchDigest, digest(bad)),
    },
  }
  assert.throws(() => prepareLocal(runner, other))
  assert.throws(() => prepareLocal({ ...runner, projectId: 'wrong' }, job))
  const a = stage()
  textGit(remote, 'update-ref', 'refs/heads/' + branch, runner.fixture.regression)
  assert.equal(a.inspect('PUSH'), 'CONFLICT')
  const command = approve(job, 'PUSH', a.commit, Date.now(), privateKey)
  assert.throws(() => a.apply('PUSH', command, link))
  assert.equal(textGit(remote, 'rev-parse', branch), runner.fixture.regression)
  textGit(remote, 'update-ref', '-d', 'refs/heads/' + branch)
  textGit(remote, 'update-ref', 'refs/heads/main', runner.fixture.before)
  assert.equal(a.inspect('PUSH'), 'CONFLICT')
  assert.throws(() => a.apply('PUSH', command, link))
  assert.equal(textGit(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/codify'), '')
})
