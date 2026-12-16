import { randomUUID, type KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Change } from './artifacts.ts'
import { digest, sign, validSignature, type Signed } from './sign.ts'
import {
  featureBranch,
  filesFor,
  supports,
  type Dispatch,
  type Target,
  type PermissionManifest,
  type Work,
} from './dispatch.ts'
import { writable } from './scope.ts'
import { titles } from './views.ts'

export type Finding = 'CONFIRMED' | 'ABSENT' | 'CONFLICT' | 'UNKNOWN'
export const localPrRef = (deliveryId: string) => 'local-pr/' + deliveryId
export type DeliveryStep = 'PUSH' | 'PR'
export type DeliverySpec = {
  deliveryId: string
  repository: 'local-sample'
  target: Target
  work: Work
  git: PermissionManifest['git']
  scopeHash: string
  reviewId: string
  subjectDigest: string
  patchDigest: string
  baseBranch: 'main'
  title: string
  body: string
  createdAt: number
}
export type DeliveryJob = { spec: DeliverySpec; changes: Change[] }
export const approvalTTL = 10000
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const sha = /^[a-f0-9]{40}$/
const fingerprint = /^[a-f0-9]{64}$/
export function prText(work: Work, target: Target, patchDigest: string) {
  return {
    title: 'Codify · ' + titles[work.kind] + ' #' + target.taskId.slice(0, 8),
    body:
      '本机合成样本 · 版本 ' +
      target.revisionId +
      ' · 补丁 ' +
      patchDigest +
      '。仅供审阅，未合并、未发布。',
  }
}
export function prepareDelivery(
  target: Target,
  packet: Dispatch,
  changes: Change[],
  reviewId: string,
  subjectDigest: string,
  deliveryId: string,
  createdAt: number,
): DeliveryJob {
  const { manifest, work } = packet
  if (Object.entries(target).some(([k, v]) => manifest[k as keyof Target] !== v))
    throw new Error('交付目标不符')
  const patchDigest = digest(changes)
  const job: DeliveryJob = {
    changes,
    spec: {
      target,
      work,
      git: manifest.git,
      scopeHash: manifest.scopeHash,
      deliveryId,
      createdAt,
      reviewId,
      subjectDigest,
      patchDigest,
      repository: 'local-sample',
      baseBranch: 'main',
      ...prText(work, target, patchDigest),
    },
  }
  checkJob(job)
  return job
}
export function checkJob(job: DeliveryJob) {
  const { spec: s, changes } = job
  const { work, git, target: t } = s
  const text = prText(work, t, s.patchDigest)
  if (
    s.repository !== 'local-sample' ||
    s.baseBranch !== 'main' ||
    s.title !== text.title ||
    s.body !== text.body ||
    ![t.taskId, t.revisionId, t.attemptId, s.deliveryId, s.reviewId].every(
      (v) => typeof v === 'string' && uuid.test(v),
    ) ||
    !sha.test(t.baseCommitSha) ||
    t.runnerId !== 'local' ||
    !t.projectId ||
    !t.actorId ||
    !t.policyVersion ||
    !Number.isSafeInteger(s.createdAt) ||
    s.createdAt <= 0 ||
    !fingerprint.test(s.subjectDigest) ||
    git.allowCreatePr !== true ||
    git.targetBranch !== featureBranch(t) ||
    work.kind === 'diagnose' ||
    !supports(work, git) ||
    s.scopeHash !== digest({ work, git }) ||
    digest(changes) !== s.patchDigest
  )
    throw new Error('交付目标、授权或审核摘要不一致')
  const paths = filesFor(work.kind)
  if (changes.length !== paths.length || new Set(changes.map((c) => c.path)).size !== paths.length)
    throw new Error('交付文件数量不符')
  for (const { path, before, after } of changes) {
    if (
      !paths.includes(path) ||
      !writable(git, path) ||
      isDeepStrictEqual(before, after) ||
      [before, after].some(
        (c) =>
          c !== null &&
          (!['100644', '100755'].includes(c.mode) ||
            typeof c.text !== 'string' ||
            c.text.includes('\0') ||
            Buffer.byteLength(c.text) > 65536),
      )
    ) {
      throw new Error('补丁不符合已批准的文件范围')
    }
  }
}
function payload(
  job: DeliveryJob,
  step: DeliveryStep,
  commit: string,
  issuedAt: number,
  commandId: string,
) {
  checkJob(job)
  if (
    !['PUSH', 'PR'].includes(step) ||
    !sha.test(commit) ||
    commit === job.spec.target.baseCommitSha ||
    !uuid.test(commandId) ||
    !Number.isSafeInteger(issuedAt) ||
    issuedAt < job.spec.createdAt
  )
    throw new Error('交付步骤参数无效')
  return {
    version: '1.0',
    commandId,
    step,
    commit,
    deliveryId: job.spec.deliveryId,
    specDigest: digest(job.spec),
    issuedAt,
    expiresAt: issuedAt + approvalTTL,
  }
}
export type Approval = Signed<ReturnType<typeof payload>>
export function approve(
  job: DeliveryJob,
  step: DeliveryStep,
  commit: string,
  issuedAt: number,
  key: KeyObject,
): Approval {
  return sign('deliver', payload(job, step, commit, issuedAt, randomUUID()), key)
}
export function verifyApproval(
  token: unknown,
  job: DeliveryJob,
  step: DeliveryStep,
  commit: string,
  now: number,
  key: KeyObject,
): Approval {
  if (!validSignature('deliver', token, key)) throw new Error('交付指令验签失败')
  const { signature, ...body } = token as Approval
  const expected = payload(job, step, commit, body.issuedAt, body.commandId)
  if (
    !Number.isFinite(now) ||
    now < body.issuedAt - 5000 ||
    now >= body.expiresAt ||
    !isDeepStrictEqual(body, expected)
  )
    throw new Error('交付指令失效或目标不符')
  return token as Approval
}
export interface DeliveryRecord {
  spec: DeliverySpec
  phase: 'PENDING' | 'ISSUED' | 'RETRY' | 'UNKNOWN' | 'STOPPED' | 'DONE'
  command?: { commandId: string; step: DeliveryStep; commit: string }
  receipts: { commandId: string; step: DeliveryStep; commit: string; finding: Finding; at: string }[]
  cancelRequested?: boolean
  pushed?: string
  pr?: string
}
export interface DeliveryView {
  id: string
  phase: DeliveryRecord['phase']
  branch: string
  base: string
  title: string
  body: string
  commit?: string
  pr?: string
}
