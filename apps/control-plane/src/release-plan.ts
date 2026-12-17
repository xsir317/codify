import type { Role } from '../../../packages/shared/src/model.ts'
import type { MockAction, ReleaseRecord, ReleaseView } from '../../../packages/shared/src/releases.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { mockGrants, releaseWorkflow } from './release-policy.ts'
import type { BrandState } from './release-brand.ts'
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
  rollback?: { target: Delivery; reviewId?: string; recheckCandidateId?: string }
  brand?: BrandState
  workflow?: ReturnType<typeof releaseWorkflow>
}

function publicHistory(history: Delivery[]): ReleaseRecord[] {
  const versions = new Map(history.map((row) => [row.id, row.data.candidate.number]))
  return history.map(({ id, status, data, createdAt, generation }) => ({
    id,
    status,
    action: data.action,
    number: data.candidate.number,
    actor: data.actorName,
    at: createdAt.toISOString(),
    generation: status === 'SUCCEEDED' ? (generation ?? undefined) : undefined,
    testId: data.testId,
    previous: data.previousLiveId ? versions.get(data.previousLiveId) : undefined,
  }))
}

// Both button and conversation proposals use this calculation. We compute it
// again under the project lock before accepting a specific confirmation.
export function planRelease(input: ReleaseContext) {
  const { owner, threadId, threadVersion, candidate, reviewId, mode, history } = input
  const grants = mockGrants(owner)
  const { version: workflowVersion, brand: brandRequired } = input.workflow ?? releaseWorkflow(mode)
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
  const unknown = history.find((r) => r.status === 'UNKNOWN')
  const restricted = unknown ? '模拟回执待核对，请先核对原操作的实际结果。' : input.block
  const block =
    restricted ??
    (!candidate
      ? '请先生成可供审阅的候选版本。'
      : !reviewId
        ? '请先核对必要检查和评审依据。'
        : undefined)
  function missingTest() {
    if (wasTested) return '共享测试环境已更新，本版不能上线，请重新提交测试。'
    if (
      candidate &&
      history.some(
        (r) =>
          r.data.action === 'DEPLOY_TEST' &&
          r.status === 'SUCCEEDED' &&
          r.data.candidate.id === candidate.id &&
          r.data.workflowVersion !== workflowVersion,
      )
    )
      return brandRequired
        ? '项目流程已更新，请重新提测，再提交品牌验收。'
        : '项目流程已更新，请重新提测。'
    if (candidate && test.number && test.number < candidate.number)
      return `测试环境仍是 V${test.number}，V${candidate.number} 的新改动未测试，不能上线。`
    return '本版尚未提测，不能上线。请先提交测试。'
  }
  const actions: ReleaseView['actions'] = {
    DEPLOY_TEST: {},
    PUBLISH: {},
    ROLLBACK: { reason: '无可回滚的历史发布。' },
    REQUEST_BRAND: { reason: '此项目无需额外验收。' },
    CHECK: { reason: '没有待核对的模拟回执。' },
  }
  const orders: Partial<Record<MockAction, Order>> = {}
  if (unknown)
    actions.CHECK = { binding: digest({ threadId, deliveryId: unknown.id, actorId: owner.actorId }) }
  const brand = input.brand
  const accepted = brand?.status === 'PASS'
  function brandReason() {
    if (block) return block
    if (!tested) return missingTest()
    if (!grants.deploy) return '当前身份无权提交品牌验收。'
    if (!brand) return '品牌验收人当前无权查看本版。'
    if (accepted) return '本版已通过品牌验收。'
    if (brand.status === 'PENDING') return '等待 ' + brand.reviewer + ' 完成品牌验收。'
  }
  if (brandRequired) {
    const reason = brandReason()
    actions.REQUEST_BRAND = reason
      ? { reason }
      : { binding: brand?.requestBinding, target: candidate?.number }
  }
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
      ...(action === 'PUBLISH' && brand?.id ? { checkpointId: brand.id } : {}),
      ...(action !== 'DEPLOY_TEST' && input.live ? { previousLiveId: input.live.id } : {}),
      ...(restore ? { rollbackTargetId: restore.target.id } : {}),
    }
    orders[action] = order
    actions[action] = { binding: digest(order), target: target.number }
  }
  function deployReason() {
    if (restricted) return restricted
    if (!grants.deploy) return '当前身份没有模拟提测权。'
    if (block) return block
    if (tested) return '本版已提交测试。'
  }
  function publishReason() {
    if (restricted) return restricted
    if (!grants.publish) return '当前身份没有模拟发布权。'
    if (block) return block
    if (online) return '本版已上线。'
    if (!tested) return missingTest()
    if (brandRequired && !accepted) return '请先提交品牌验收。'
  }
  function rollbackReason() {
    if (restricted) return restricted
    if (!grants.rollback) return '当前身份没有模拟回滚权。'
    if (!input.rollback?.reviewId) return '请先核对当前线上与恢复目标的技术风险。'
  }
  offer('DEPLOY_TEST', deployReason())
  offer('PUBLISH', publishReason())
  if (input.rollback) offer('ROLLBACK', rollbackReason())
  if (!restricted && grants.rollback && input.rollback?.recheckCandidateId)
    actions.ROLLBACK.recheckCandidateId = input.rollback.recheckCandidateId
  function progress(): Pick<ReleaseView, 'progress' | 'next'> {
    if (unknown) return { progress: '待核对', next: 'CHECK' }
    if (!candidate) return { progress: '无改动' }
    if (online) return { progress: '已上线' }
    if (!tested) return { progress: '开发中 · 未测试', next: 'DEPLOY_TEST' }
    return { progress: '测试中', next: brandRequired && !accepted ? 'REQUEST_BRAND' : 'PUBLISH' }
  }
  const status = progress()
  function hint() {
    const { next } = status
    const reason = (next && actions[next].reason) ?? block
    if (reason) return reason
    const recent = history.at(-1)
    if (recent?.status === 'FAILED' && recent.data.action === next)
      return '上次操作未生效，请核对条件后重试。'
    if (next === 'REQUEST_BRAND')
      return brand?.status === 'REVISE' ? '品牌验收已退回，可继续修改或再次提交。' : '请先提交品牌验收。'
    if (online) return '本版已模拟上线，可继续观察。'
    return tested ? '本版全部改动已进入测试环境。请查看效果，满意后再发布。' : missingTest()
  }
  const view: ReleaseView = {
    simulated: true,
    workflowVersion,
    draft: candidate?.number,
    ...status,
    ...(brandRequired ? { brand: { reviewer: brand?.reviewer ?? 'Carol', status: brand?.status } } : {}),
    hint: hint(),
    actions,
    test,
    live,
    history: publicHistory(history),
  }
  return { view, orders }
}
