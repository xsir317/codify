import test from 'node:test'
import assert from 'node:assert/strict'
import { planRelease, type ReleaseContext } from '../apps/control-plane/src/release-plan.ts'
import type { Delivery, Order } from '../apps/control-plane/src/release-store.ts'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import { digest } from '../packages/shared/src/sign.ts'

const initial: ReleaseContext = {
  owner: demoRoles.mira,
  mode: 'activity',
  threadId: 'a',
  threadVersion: 'initial',
  candidate: { id: 'first', digest: 'abc', number: 1, runId: 'run', revisionId: 'version' },
  reviewId: 'passed',
  history: [],
}
function receipt(data: Order, generation: number): Delivery {
  return {
    id: 'receipt-' + data.action + generation,
    status: 'SUCCEEDED',
    generation,
    data,
    seq: generation,
    threadId: data.threadId,
    projectId: data.projectId,
    mode: data.mode,
    binding: digest(data),
    createdAt: new Date(),
  }
}
test('FLOW-01~04 模拟提测只改变测试。普通页面无额外会签，回执和当前版共同决定下一步', () => {
  const first = planRelease(initial)
  assert.equal(first.view.progress, '开发中')
  assert.equal(first.view.next, 'DEPLOY_TEST')
  assert.match(first.view.actions.PUBLISH.reason!, /提测|提交测试/)
  assert.equal(first.view.actions.PUBLISH.binding, undefined)
  const order = first.orders.DEPLOY_TEST!
  assert.equal(first.view.actions.DEPLOY_TEST.binding, digest(order))
  const test = receipt(order, 1)
  const submitted = planRelease({ ...initial, test, history: [test] })
  assert.equal(submitted.view.progress, '已提交测试')
  assert.equal(submitted.view.next, 'PUBLISH')
  assert.equal(submitted.orders.PUBLISH?.testId, test.id)
  assert.equal(submitted.view.brand, undefined)
  const live = receipt(submitted.orders.PUBLISH!, 1)
  const done = planRelease({ ...initial, test, live, history: [test, live] })
  assert.equal(done.view.progress, '已上线')
  assert.equal(done.view.actions.PUBLISH.binding, undefined)
  assert.equal(done.view.actions.ROLLBACK.binding, undefined)
  assert.equal(done.view.live.number, 1)
})
test('FLOW-03、05 旧版失效，覆盖者仅可见代次。即使再部署同一内容，也不能沿用旧确认', () => {
  const order = planRelease(initial).orders.DEPLOY_TEST!
  const test = receipt(order, 1)
  const publish = planRelease({ ...initial, test, history: [test] }).view.actions.PUBLISH.binding
  const second = planRelease({
    ...initial,
    candidate: { ...initial.candidate!, id: 'second', number: 2 },
    test,
    history: [test],
  })
  assert.equal(second.view.draft, 2)
  assert.equal(second.view.test.number, 1)
  assert.equal(second.view.actions.PUBLISH.binding, undefined)
  const other = receipt({ ...order, threadId: 'private' }, 2)
  const replaced = planRelease({ ...initial, test: other, history: [test] })
  assert.match(replaced.view.hint, /重新/)
  assert.doesNotMatch(JSON.stringify(replaced.view), /private/)
  const again = receipt(replaced.orders.DEPLOY_TEST!, 3)
  const changed = planRelease({ ...initial, test: again, history: [test, again] })
  assert.notEqual(changed.view.actions.PUBLISH.binding, publish)
})
test('FLOW-06 缺少评审、提测和发布权限各自限制动作', () => {
  assert.equal(planRelease({ ...initial, reviewId: undefined }).orders.DEPLOY_TEST, undefined)
  assert.equal(planRelease({ ...initial, block: '暂停' }).orders.DEPLOY_TEST, undefined)
  assert.equal(planRelease({ ...initial, owner: demoRoles.bob }).orders.DEPLOY_TEST, undefined)
  const lin = { ...initial, owner: demoRoles.lin }
  const test = receipt(planRelease(lin).orders.DEPLOY_TEST!, 1)
  const state = planRelease({ ...lin, test, history: [test] })
  assert.match(state.view.actions.PUBLISH.reason!, /发布权/)
  assert.equal(state.orders.PUBLISH, undefined)
})
test('FLOW-07 回滚单独核对线上来源、恢复目标、权限和证据，不依赖最新草稿的测试资格', () => {
  const deploy1 = receipt(planRelease(initial).orders.DEPLOY_TEST!, 1)
  const live1 = receipt(
    planRelease({ ...initial, test: deploy1, history: [deploy1] }).orders.PUBLISH!,
    1,
  )
  const second = {
    ...initial,
    candidate: { ...initial.candidate!, id: 'second', digest: 'def', number: 2 },
    test: deploy1,
    live: live1,
    history: [deploy1, live1],
  }
  const deploy2 = receipt(planRelease(second).orders.DEPLOY_TEST!, 2)
  const live2 = receipt(planRelease({ ...second, test: deploy2 }).orders.PUBLISH!, 2)
  const env = {
    ...second,
    live: live2,
    test: deploy2,
    history: [deploy1, live1, deploy2, live2],
    rollback: { target: live1, reviewId: 'approved' },
  }
  const allowed = planRelease(env)
  assert.equal(allowed.orders.ROLLBACK?.candidate.number, 1)
  assert.equal(allowed.orders.ROLLBACK?.previousLiveId, live2.id)
  assert.equal(allowed.orders.ROLLBACK?.rollbackTargetId, live1.id)
  assert.equal(planRelease({ ...env, owner: demoRoles.lin }).orders.ROLLBACK, undefined)
  assert.equal(planRelease({ ...env, block: '技术暂停' }).orders.ROLLBACK, undefined)
  assert.equal(planRelease({ ...env, rollback: undefined }).orders.ROLLBACK, undefined)
})
test('FLOW-08 未核对结果之前不生成任何新指令', () => {
  const unknown = { ...receipt(planRelease(initial).orders.DEPLOY_TEST!, 1), status: 'UNKNOWN' as const }
  const result = planRelease({ ...initial, history: [unknown] })
  assert.deepEqual(result.orders, {})
  assert.equal(result.view.next, 'CHECK')
  assert.ok(result.view.actions.CHECK.binding)
})
test('FLOW-06 环境仍在测试版但已经撤权时，优先说明缺少的权限', () => {
  const deployed = receipt(planRelease(initial).orders.DEPLOY_TEST!, 1)
  const owner = { ...demoRoles.mira, version: 2, mock: { deploy: true, publish: false, rollback: true } }
  const changed = planRelease({
    ...initial,
    owner,
    reviewId: undefined,
    test: deployed,
    history: [deployed],
  })
  assert.match(changed.view.actions.PUBLISH.reason!, /发布权/)
  assert.match(changed.view.hint, /发布权/)
})
test('FLOW-08 已核对失败后，给出可重新尝试的明确提示', () => {
  const failed = {
    ...receipt(planRelease(initial).orders.DEPLOY_TEST!, 1),
    status: 'FAILED' as const,
    generation: null,
  }
  const retry = planRelease({ ...initial, history: [failed] })
  assert.match(retry.view.hint, /失败|未生效/)
  assert.equal(retry.view.next, 'DEPLOY_TEST')
  assert.notEqual(retry.view.actions.DEPLOY_TEST.binding, failed.binding)
})
