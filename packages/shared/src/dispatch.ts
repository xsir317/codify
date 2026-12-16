import type { KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { digest, sign, validSignature, type Signed } from './sign.ts'
import { writable, readable, type GitScope } from './scope.ts'

export interface Target {
  taskId: string
  revisionId: string
  attemptId: string
  actorId: string
  projectId: string
  runnerId: string
  baseCommitSha: string
  policyVersion: string
}
export const inventoryKinds = [
  'global',
  'regional',
  'poll',
  'realtime',
  'local',
  'cache',
  'compat',
] as const
export const workKinds = ['diagnose', 'style', 'copy', 'price', ...inventoryKinds] as const
export type Work = { kind: (typeof workKinds)[number] }
export function filesFor(kind: Work['kind']) {
  return {
    diagnose: ['activity/stock.mjs'],
    style: ['activity/page/style.css'],
    copy: ['activity/page/index.html'],
    price: ['pricing/discount.mjs'],
    regional: ['activity/stock.mjs'],
    global: ['activity/audience.json'],
    realtime: ['activity/stock.mjs', 'activity/audience.json'],
    poll: ['activity/stock.mjs', 'activity/audience.json'],
    cache: ['activity/stock.mjs', 'activity/audience.json'],
    local: ['activity/stock.mjs', 'activity/audience.json'],
    compat: ['activity/stock-label.mjs'],
  }[kind]
}
export function supports(work: Work, scope: GitScope) {
  if (!workKinds.includes(work.kind)) return false
  const editable = work.kind !== 'diagnose'
  return (
    (scope.workspaceMode === 'write_isolated') === editable &&
    filesFor(work.kind).every((path) => (editable ? writable(scope, path) : readable(scope, path)))
  )
}
export const sandbox = {
  profileId: 'local-mock-v1',
  egressPolicyId: 'none',
  timeoutSec: 30,
  cpuLimit: 1,
  memoryLimitMb: 256,
  maxOutputBytes: 65536,
  maxTokens: 0,
} as const
export const validityMs = 120_000

export function featureBranch(target: Pick<Target, 'taskId' | 'revisionId'>) {
  return 'codify/' + target.taskId + '/' + target.revisionId
}
function permissions(target: Target, work: Work, scope: GitScope, at: number, allow: boolean) {
  if (Object.keys(work).length !== 1 || !supports(work, scope)) throw new Error('不支持的执行请求')
  const allowCreatePr =
    allow === true && scope.workspaceMode === 'write_isolated' && work.kind !== 'diagnose'
  const git = { ...scope, allowCreatePr, targetBranch: allowCreatePr ? featureBranch(target) : null }
  return {
    ...target,
    version: '1.0',
    engine: 'mock-opencode',
    scopeHash: digest({ work, git }),
    issuedAt: new Date(at).toISOString(),
    expiresAt: new Date(at + validityMs).toISOString(),
    git,
    sandbox,
    tools: work.kind === 'diagnose' ? [] : ['sample:check'],
  }
}
export type PermissionManifest = Signed<ReturnType<typeof permissions>>
export interface Dispatch {
  work: Work
  manifest: PermissionManifest
}
export function makeDispatch(
  target: Target,
  work: Work,
  scope: GitScope,
  at: number,
  key: KeyObject,
  allowCreatePr = false,
): Dispatch {
  return { work, manifest: sign('execute', permissions(target, work, scope, at, allowCreatePr), key) }
}

export function workspaceScope({
  allowCreatePr,
  targetBranch,
  ...scope
}: PermissionManifest['git']): GitScope {
  return scope
}
export function verifyDispatch(
  input: unknown,
  expected: Target,
  now: number,
  key: KeyObject,
): PermissionManifest {
  const packet = input as Dispatch
  if (!packet || !validSignature('execute', packet.manifest, key)) throw new Error('清单验签失败')
  const { signature, ...data } = packet.manifest
  const at = Date.parse(data.issuedAt)
  if (!Number.isFinite(at) || !Number.isFinite(now) || now < at - 5000 || now >= at + validityMs)
    throw new Error('超出清单有效期')
  const required = permissions(
    expected,
    packet.work,
    workspaceScope(data.git),
    at,
    data.git.allowCreatePr,
  )
  if (!isDeepStrictEqual(required, data)) throw new Error('执行许可与任务不符')
  return packet.manifest
}
