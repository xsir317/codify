import type { Role } from '../../../packages/shared/src/model.ts'
import type { MockAction, ReleaseRecord, ReleaseView } from '../../../packages/shared/src/releases.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { mockGrants, workflows } from './release-policy.ts'
import {
  environmentPointer,
  type Delivery,
  type MockScope,
  type Order,
  type VersionRef,
} from './release-store.ts'

export interface ReleaseContext {
  owner: Role
  mode: MockScope['mode']
  threadId: string
  threadVersion: string
  candidate?: VersionRef
  reviewId?: string
  block?: string
  test?: Delivery
  live?: Delivery
  history: Delivery[]
  rollback?: { target: Delivery; reviewId?: string }
}

function publicHistory(history: Delivery[]): ReleaseRecord[] {
  return history.map(({ id, status, data, createdAt, generation }) => ({
    id,
    status,
    action: data.action,
    number: data.candidate.number,
    actor: data.actorName,
    at: createdAt.toISOString(),
    generation: status === 'SUCCEEDED' ? (generation ?? undefined) : undefined,
    testId: data.testId,
    previous: history.find((row) => row.id === data.previousLiveId)?.data.candidate.number,
  }))
}

// Both button and conversation proposals use this calculation. We compute it
// again under the project lock before accepting a specific confirmation.
export function planRelease(input: ReleaseContext) {
  const { owner, threadId, threadVersion, candidate, reviewId, mode, history } = input
  const grants = mockGrants(owner)
  const workflowVersion = workflows[mode].version
  const test = environmentPointer(threadId, input.test)
  const live = environmentPointer(threadId, input.live)
  const matches = (record?: Delivery) =>
    !!(
      candidate &&
      record?.status === 'SUCCEEDED' &&
      record.threadId === threadId &&
      record.data.workflowVersion === workflowVersion &&
      record.data.candidate.id === candidate.id &&
      record.data.candidate.digest === candidate.digest
    )
  const tested = matches(input.test),
    online = matches(input.live)
  const wasTested = history.some((r) => r.data.action === 'DEPLOY_TEST' && matches(r))
  const block =
    input.block ??
    (!candidate
      ? '请先生成可供审阅的候选版本。'
      : !reviewId
        ? '请先核对必要检查和评审依据。'
        : undefined)
  const missingTest = wasTested ? '共享测试环境已更新，请重新提交测试。' : '本版尚未提测，请先提交测试。'
  const actions: ReleaseView['actions'] = {
    DEPLOY_TEST: {},
    PUBLISH: {},
    ROLLBACK: { reason: '无可回滚的历史发布。' },
    REQUEST_BRAND: { reason: '此项目无需额外验收。' },
    CHECK: { reason: '没有待核对的模拟回执。' },
  }
  const orders: Partial<Record<MockAction, Order>> = {}
  function offer(action: MockAction, reason: string | undefined) {
    const restore = action === 'ROLLBACK' ? input.rollback : undefined
    const target = restore?.target.data.candidate ?? candidate
    const review = restore ? restore.reviewId : reviewId
    if (reason || !target || !review) {
      actions[action] = { reason }
      return
    }
    const order: Order = {
      projectId: owner.projectId,
      mode,
      workflowVersion,
      threadId,
      threadVersion,
      actorId: owner.actorId,
      actorName: owner.name,
      roleVersion: owner.version,
      action,
      candidate: target,
      reviewId: review,
      testGeneration: test.generation,
      liveGeneration: live.generation,
      previousAttempt: history.at(-1)?.id ?? null,
      ...(action === 'PUBLISH' && input.test ? { testId: input.test.id } : {}),
      ...(action !== 'DEPLOY_TEST' && input.live ? { previousLiveId: input.live.id } : {}),
      ...(restore ? { rollbackTargetId: restore.target.id } : {}),
    }
    orders[action] = order
    actions[action] = { binding: digest(order), target: target.number }
  }
  offer(
    'DEPLOY_TEST',
    block ?? (!grants.deploy ? '当前身份没有模拟提测权。' : tested ? '本版已提交测试。' : undefined),
  )
  if (input.rollback)
    offer(
      'ROLLBACK',
      input.block ??
        (!grants.rollback
          ? '当前身份没有模拟回滚权。'
          : !input.rollback.reviewId
            ? '请先核对当前线上与恢复目标的技术风险。'
            : undefined),
    )
  const brandRequired = workflows[mode].steps.some((step) => step === 'REQUEST_BRAND')
  offer(
    'PUBLISH',
    block ??
      (!grants.publish
        ? '当前身份没有模拟发布权。'
        : online
          ? '本版已上线。'
          : !tested
            ? missingTest
            : brandRequired
              ? '请先提交品牌验收。'
              : undefined),
  )
  const next = !candidate || online ? undefined : !tested ? 'DEPLOY_TEST' : 'PUBLISH'
  const hint =
    block ??
    (next && actions[next].reason) ??
    (online
      ? '本版已模拟上线，可继续观察。'
      : tested
        ? '请打开模拟测试页核对效果，满意后确认发布。'
        : missingTest)
  const view: ReleaseView = {
    simulated: true,
    workflowVersion,
    draft: candidate?.number,
    progress: online ? '已上线' : tested ? '已提交测试' : candidate ? '开发中' : '无改动',
    next,
    hint,
    actions,
    test,
    live,
    history: publicHistory(history),
  }
  return { view, orders }
}
