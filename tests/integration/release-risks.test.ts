import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import type { ReleaseAction, ReleaseView } from '../../packages/shared/src/releases.ts'
import { session } from './session.ts'
import { openHold } from './hold.ts'

async function setup(t: test.TestContext, text: string, project: 'activity' | 'brand' = 'activity') {
  const env = await session(t)
  const mira = await env.as('mira')
  const start = await mira('threads', { clientMessageId: randomUUID(), project, text })
  assert.equal(start.statusCode, 201, start.body)
  const path = 'threads/' + start.json().id
  const view = async () => (await mira(path)).json<ThreadView>()
  const url = path + '/releases'
  async function inspect(input?: object) {
    const response = await mira(url, input)
    assert.equal(response.statusCode, 200, response.body)
    return response.json<ReleaseView>()
  }
  async function action(kind: ReleaseAction) {
    const { binding, reason } = (await inspect()).actions[kind]
    assert.ok(binding, reason)
    return {
      action: kind,
      binding,
      ...(['PUBLISH', 'ROLLBACK'].includes(kind) ? { confirmed: true } : {}),
    }
  }
  const apply = async (kind: ReleaseAction) => inspect(await action(kind))
  await env.run()
  return { ...env, path, view, url, inspect, action, apply, mira }
}

test('FLOW-06、10 技术退回后继续讨论，主动修订并重新裁决。批准不自动发布，裁决人失权使上线确认失效', async (t) => {
  const { as, view, run, inspect, action, apply, mira, changeRole, path, url } = await setup(
    t,
    '开放全球活动',
  )
  const dave = await as('dave')
  const runId = (await view()).runs[0]!.id
  const hold = await openHold(dave, runId)
  assert.equal((await hold.decide('REVISE')).statusCode, 200)
  const discussed = await mira(path + '/messages', {
    clientMessageId: randomUUID(),
    version: (await view()).version,
    text: '缩短缓存会怎样？',
  })
  assert.equal(discussed.statusCode, 200, discussed.body)
  const prior = (await view()).runs[0]!
  assert.equal(prior.status, 'AWAITING_REVISION')
  assert.equal((await inspect()).actions.DEPLOY_TEST.binding, undefined)
  const response = await mira('tasks/' + runId + '/revisions', {
    kind: 'cache',
    instruction: '改为缓存 60 秒',
    parentRevisionId: prior.revisionId,
    version: prior.version,
  })
  assert.equal(response.statusCode, 200, response.body)
  await run()
  assert.equal((await view()).runs[0]?.status, 'PAUSED')
  assert.equal((await inspect()).actions.DEPLOY_TEST.binding, undefined)
  const newer = await openHold(dave, runId)
  assert.equal((await newer.decide('APPROVE')).statusCode, 200)
  assert.deepEqual((await inspect()).history, [])
  assert.equal((await apply('DEPLOY_TEST')).test.number, 2)
  const publish = await action('PUBLISH')
  assert.equal((await dave(url, publish)).statusCode, 404)
  await changeRole('dave', { decide: [] })
  assert.equal((await mira(url, publish)).statusCode, 409)
  assert.equal((await inspect()).live.generation, 0)
})
test('FLOW-06 已提测后必要行为检查证据丢失，过期确认不可补发', async (t) => {
  const env = await setup(t, '修复连续点击出现重复请求')
  const run = (await env.view()).runs[0]!
  await env.apply('DEPLOY_TEST')
  const publish = await env.action('PUBLISH')
  await env.store.change(run.id, (task) => {
    const result = task.attempts.at(-1)?.result
    assert.ok(result?.ok && result.patch?.verification?.length)
    result.patch.verification = []
  })
  assert.equal((await env.mira(env.url, publish)).statusCode, 409)
  const blocked = await env.inspect()
  assert.equal(blocked.actions.PUBLISH.binding, undefined)
  assert.equal(blocked.live.generation, 0)
})
test('FLOW-06、09 指定人员在提测后撤权，不能沿用验收签字或查看原待办', async (t) => {
  const env = await setup(t, '修改活动文案', 'brand')
  await env.apply('DEPLOY_TEST')
  await env.apply('REQUEST_BRAND')
  const carol = await env.as('carol')
  const [{ binding }] = (await carol('checkpoints')).json()
  const endpoint = env.path + '/checkpoints/brand'
  assert.equal((await carol(endpoint, { binding, decision: 'PASS' })).statusCode, 200)
  const publish = await env.action('PUBLISH')
  await env.changeRole('carol', {
    mock: { deploy: false, publish: false, rollback: false, checkpoint: false },
  })
  assert.equal((await carol('checkpoints')).statusCode, 403)
  assert.equal((await env.mira(env.url, publish)).statusCode, 409)
  assert.equal((await env.inspect()).live.generation, 0)
})
test('FLOW-07 独立复核线上来源与恢复目标，旧回滚确认永久失效，新确认仍只改变线上', async (t) => {
  const env = await setup(t, '修改按钮样式')
  await env.apply('DEPLOY_TEST')
  await env.apply('PUBLISH')
  const response = await env.mira(env.path + '/messages', {
    version: (await env.view()).version,
    text: '修改活动文案',
    clientMessageId: randomUUID(),
  })
  assert.equal(response.statusCode, 200)
  await env.run()
  await env.apply('DEPLOY_TEST')
  await env.apply('PUBLISH')
  const old = await env.action('ROLLBACK')
  const alice = await env.as('alice')
  const profileUrl = 'admin/projects/' + env.project.id + '/context'
  const { profile, version } = (await alice(profileUrl)).json()
  profile.values.global = '999'
  assert.equal((await alice(profileUrl, { profile, version })).statusCode, 200)
  for (const ordinal of [1, 0]) {
    const current = await env.view()
    const { recheckCandidateId, binding } = (await env.inspect()).actions.ROLLBACK
    assert.equal(recheckCandidateId, current.candidates[ordinal]!.id)
    assert.equal(binding, undefined)
    const check = await env.mira(env.path + '/recheck', {
      version: current.version,
      candidateId: recheckCandidateId,
    })
    assert.equal(check.statusCode, 200, check.body)
  }
  assert.equal((await env.mira(env.url, old)).statusCode, 409)
  const restored = await env.apply('ROLLBACK')
  assert.deepEqual([restored.draft, restored.test.number, restored.live.number], [2, 2, 1])
})
