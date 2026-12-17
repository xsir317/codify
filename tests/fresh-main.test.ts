import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { demoRoles, scopeFor } from '../apps/control-plane/src/roles.ts'
import { textGit } from '../apps/runner/src/git.ts'
import { prepareLocal, sampleRemote } from '../apps/runner/src/local-delivery.ts'
import { resolveMain } from '../apps/runner/src/sample-remote.ts'
import { runNext } from '../apps/runner/src/run.ts'
import { createFixture } from '../packages/sample/src/fixture.ts'
import { approve, prepareDelivery } from '../packages/shared/src/delivery.ts'
import { makeDispatch } from '../packages/shared/src/dispatch.ts'
import { digest } from '../packages/shared/src/sign.ts'
import type { NodeAction } from '../packages/shared/src/protocol.ts'
import { mainWriter } from './main-writer.ts'

function setup(t: TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'codify-main-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const repo = join(state, 'repo')
  const fixture = createFixture(repo)
  const runner = { state, repo, fixture, projectId: 'order-center', exchange: join(state, 'no-work') }
  const remote = sampleRemote(runner)
  assert.equal(resolveMain(runner, runner.projectId), fixture.head)
  const advance = mainWriter(runner)
  const before = 'button { color: green; }\n'
  const baseCommitSha = advance(before)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const target = {
    projectId: runner.projectId,
    taskId: randomUUID(),
    revisionId: randomUUID(),
    attemptId: randomUUID(),
    threadId: randomUUID(),
    chatProject: 'pr' as const,
    actorId: 'lin',
    runnerId: 'local',
    policyVersion: '1.1',
    registeredBase: fixture.head,
    baseCommitSha,
  }
  return { runner, before, remote, advance, target, publicKey, privateKey }
}

test('读取裸库 main 的提交，不能用工作树、同名标签、其他分支或初始样本替代', (t) => {
  const { runner, target, remote } = setup(t)
  assert.throws(() => resolveMain(runner, 'wrong'))
  assert.equal(resolveMain(runner, runner.projectId), target.baseCommitSha)
  assert.equal(textGit(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/main')
  textGit(remote, 'update-ref', 'refs/tags/main', runner.fixture.head)
  textGit(remote, 'update-ref', '-d', 'refs/heads/main')
  assert.throws(() => resolveMain(runner, runner.projectId))
  textGit(remote, 'update-ref', 'refs/heads/stale', runner.fixture.head)
  textGit(remote, 'symbolic-ref', 'refs/heads/main', 'refs/heads/stale')
  assert.throws(() => resolveMain(runner, runner.projectId))
  renameSync(remote, remote + '.offline')
  assert.throws(() => resolveMain(runner, runner.projectId))
  assert.equal(existsSync(remote), false)
})

test('主干推进后仍接受已签名的新任务基线，拒绝错误项目登记与未获准的基线变更', async (t) => {
  const { runner, target, advance, publicKey, privateKey } = setup(t)
  advance('button { color: red; }\n')
  async function decision(binding: typeof target | Omit<typeof target, 'registeredBase'>) {
    const work = { kind: 'diagnose' } as const
    const packet = makeDispatch(binding, work, scopeFor(demoRoles.lin, work), Date.now(), privateKey)
    const actions: NodeAction['type'][] = []
    await runNext(runner, {
      publicKey,
      online: () => true,
      close: async () => {},
      send: async (action) => {
        actions.push(action.type)
        if (action.type === 'next') return { type: 'dispatch', target: binding, packet }
        return { type: 'stop' }
      },
    })
    return actions
  }
  const { registeredBase, ...legacy } = target
  assert.deepEqual(await decision(target), ['next', 'accept'])
  assert.deepEqual(await decision(legacy), ['next', 'decline'])
  assert.deepEqual(await decision({ ...legacy, baseCommitSha: registeredBase }), ['next', 'accept'])
  assert.deepEqual(await decision({ ...target, registeredBase: runner.fixture.before }), [
    'next',
    'decline',
  ])
  assert.deepEqual(await decision({ ...target, baseCommitSha: 'a'.repeat(40) }), ['next', 'decline'])
})

test('新版以主干实际内容重建，只创建自己的分支，主干变化后不得继续交付', (t) => {
  const { runner, target, advance, before, remote, publicKey, privateKey } = setup(t)
  const old = 'refs/heads/codify/old'
  textGit(remote, 'update-ref', old, runner.fixture.head)
  const work = { kind: 'style' } as const
  const packet = makeDispatch(target, work, scopeFor(demoRoles.lin, work), Date.now(), privateKey, true)
  const content = (text: string) => ({ mode: '100644' as const, text })
  const job = prepareDelivery(
    target,
    packet,
    [{ path: 'activity/page/style.css', before: content(before), after: content('blue\n') }],
    randomUUID(),
    digest('review'),
    randomUUID(),
    Date.now(),
  )
  const local = prepareLocal(runner, job)
  t.after(() => local.close())
  const link = { publicKey, online: () => true }
  local.apply('PUSH', approve(job, 'PUSH', local.commit, Date.now(), privateKey), link)
  const branch = job.spec.git.targetBranch!
  assert.equal(textGit(remote, 'rev-parse', branch + '^'), target.baseCommitSha)
  assert.equal(textGit(remote, 'rev-parse', old), runner.fixture.head)
  assert.equal(local.inspect('PR'), 'ABSENT')
  advance('button { color: red; }\n')
  assert.equal(local.inspect('PUSH'), 'CONFIRMED')
  assert.equal(local.inspect('PR'), 'CONFLICT')
  assert.throws(() => local.apply('PR', approve(job, 'PR', local.commit, Date.now(), privateKey), link))
})
