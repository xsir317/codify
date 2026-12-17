import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  activeSetup,
  type SetupConfig,
  type ProjectSetupView,
} from '../../packages/shared/src/project-setup.ts'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { session } from './session.ts'

async function start(t: test.TestContext) {
  const data = await session(t)
  const admin = await data.as('alice')
  const member = await data.as('mira')
  const setup = 'admin/projects/' + data.project.id + '/setup'
  const response = await member('threads', {
    project: 'activity',
    clientMessageId: randomUUID(),
    text: '修改按钮样式',
  })
  assert.equal(response.statusCode, 201, response.body)
  const path = 'threads/' + response.json().id
  const read = async () => (await member(path)).json<ThreadView>()
  const plan = async () => (await member(path + '/releases')).json<ReleaseView>()
  const activate = async (changes: Partial<SetupConfig>) => {
    const state = (await admin(setup)).json<ProjectSetupView>()
    const config = { ...activeSetup({ setup: state }).config, ...changes }
    let revision = state.revision
    for (const input of [
      { action: 'DRAFT', config, reason: '接入测试' },
      { action: 'VALIDATE' },
      { action: 'ACTIVATE' },
    ]) {
      const result = await admin(setup, { ...input, revision: revision++ })
      assert.equal(result.statusCode, 200, result.body)
    }
  }
  return { ...data, admin, member, setup, path, read, plan, activate }
}
test('CFG-02、03 仅负责人可启用，手册保持提测，品牌流程启用会使旧确认失效', async (t) => {
  const { admin, member, setup, path, run, read, plan, activate, as } = await start(t)
  await run()
  assert.equal((await member(setup)).statusCode, 403)
  const current = (await admin(setup)).json<ProjectSetupView>()
  assert.equal(current.activityTasks, 1)
  const version = (await read()).version
  const test = (await plan()).actions.DEPLOY_TEST.binding
  const deployed = await member(path + '/releases', { action: 'DEPLOY_TEST', binding: test })
  assert.equal(deployed.statusCode, 200, deployed.body)
  const prior = deployed.json<ReleaseView>()
  await activate({ guide: '查看项目页面和库存接口。' })
  assert.equal((await read()).version, version)
  assert.equal((await plan()).actions.PUBLISH.binding, prior.actions.PUBLISH.binding)
  await activate({ brand: true })
  const next = await plan()
  assert.equal(next.next, 'DEPLOY_TEST')
  assert.equal(
    (
      await member(path + '/releases', {
        action: 'PUBLISH',
        binding: prior.actions.PUBLISH.binding,
        confirmed: true,
      })
    ).statusCode,
    409,
  )
  await member(path + '/releases', { action: 'DEPLOY_TEST', binding: next.actions.DEPLOY_TEST.binding })
  const checkpoint = await plan()
  assert.equal(checkpoint.next, 'REQUEST_BRAND')
  const request = await member(path + '/releases', {
    action: 'REQUEST_BRAND',
    binding: checkpoint.actions.REQUEST_BRAND.binding,
  })
  assert.equal(request.statusCode, 200, request.body)
  const qa = await as('carol')
  const [row] = (await qa('checkpoints')).json()
  const accepted = await qa(path + '/checkpoints/brand', { binding: row.binding, decision: 'PASS' })
  assert.equal(accepted.statusCode, 200, accepted.body)
  assert.ok((await plan()).actions.PUBLISH.binding)
})

test('CFG-05 在途工作保留原版本，生效后须按新环境重新检查，不能借此通过技术评审或提测', async (t) => {
  const { member, path, run, read, plan, activate } = await start(t)
  await activate({ image: 'demo/node:24', test: 'npm run test:ci' })
  await run()
  const before = await read()
  assert.equal(before.environmentCheck, 2)
  assert.ok(!before.runs[0]?.canDownload)
  assert.equal((await plan()).actions.DEPLOY_TEST.binding, undefined)
  const input = { candidateId: before.candidates[0]!.id, version: before.version }
  const response = await member(path + '/environment-check', input)
  assert.equal(response.statusCode, 200, response.body)
  const now = await read()
  assert.equal(now.environmentCheck, undefined)
  assert.equal(now.candidates[0]?.digest, before.candidates[0]?.digest)
  assert.ok((await plan()).actions.DEPLOY_TEST.binding)
  assert.equal((await plan()).test.generation, 0)
  assert.equal((await member(path + '/environment-check', input)).statusCode, 409)
})
