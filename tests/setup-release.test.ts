import assert from 'node:assert/strict'
import test from 'node:test'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import { planRelease, type ReleaseContext } from '../apps/control-plane/src/release-plan.ts'
import type { Delivery, Order } from '../apps/control-plane/src/release-store.ts'
import { digest } from '../packages/shared/src/sign.ts'

const input: ReleaseContext = {
  owner: demoRoles.mira,
  mode: 'activity',
  threadId: 'page',
  threadVersion: 'initial',
  candidate: { id: 'candidate', number: 2, digest: 'abc', revisionId: 'rev', runId: 'run' },
  reviewId: 'ok',
  history: [],
}
function effect(data: Order, generation: number): Delivery {
  return {
    id: String(generation),
    generation,
    seq: generation,
    data,
    status: 'SUCCEEDED',
    threadId: data.threadId,
    projectId: data.projectId,
    mode: data.mode,
    binding: digest(data),
    createdAt: new Date(),
  }
}
test('CFG-03 增加品牌验收后，旧提测仍能查看但不能授权上线，重新提测后先请求品牌验收', () => {
  const test = effect(planRelease(input).orders.DEPLOY_TEST!, 1)
  const current = { ...input, test, history: [test] }
  assert.ok(planRelease(current).view.actions.PUBLISH.binding)
  const workflow = { version: 2, brand: true }
  const upgraded = planRelease({ ...current, workflow })
  assert.equal(upgraded.view.progress, '开发中 · 未测试')
  assert.match(upgraded.view.hint, /流程.*重新提测/)
  assert.equal(upgraded.view.test.generation, 1)
  assert.equal(upgraded.view.actions.PUBLISH.binding, undefined)
  const retest = effect(upgraded.orders.DEPLOY_TEST!, 2)
  assert.equal(retest.data.workflowVersion, 2)
  const now = planRelease({ ...current, workflow, test: retest, history: [test, retest] })
  assert.equal(now.view.next, 'REQUEST_BRAND')
  assert.equal(now.view.actions.PUBLISH.binding, undefined)
})
test('CFG-04 旧入口回执未确定时仍只能核对原交付，不重放', () => {
  const test = effect(planRelease(input).orders.DEPLOY_TEST!, 1)
  const history: Delivery[] = [{ ...test, status: 'UNKNOWN', generation: null }]
  const initial = planRelease({ ...input, history })
  const upgraded = planRelease({ ...input, history, workflow: { version: 2, brand: true } })
  assert.equal(upgraded.view.next, 'CHECK')
  assert.ok(initial.view.actions.CHECK.binding)
  assert.equal(initial.view.actions.CHECK.binding, upgraded.view.actions.CHECK.binding)
  assert.deepEqual(upgraded.orders, {})
})
