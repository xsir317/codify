import type { KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { digest, sign, validSignature, type Signed } from './sign.ts'
import type { GitScope } from './scope.ts'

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
export type Work = { kind: 'diagnose' }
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

function permissions(target: Target, work: Work, scope: GitScope, at: number) {
  if (work.kind !== 'diagnose' || Object.keys(work).length !== 1 || scope.workspaceMode !== 'readonly')
    throw new Error('不支持的执行请求')
  const git = { ...scope, allowCreatePr: false, targetBranch: null as string | null }
  return {
    ...target,
    version: '1.0',
    engine: 'mock-opencode',
    scopeHash: digest({ work, git }),
    issuedAt: new Date(at).toISOString(),
    expiresAt: new Date(at + validityMs).toISOString(),
    git,
    sandbox,
    tools: [] as string[],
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
): Dispatch {
  return { work, manifest: sign('execute', permissions(target, work, scope, at), key) }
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
  const required = permissions(expected, packet.work, workspaceScope(data.git), at)
  if (!isDeepStrictEqual(required, data)) throw new Error('执行许可与任务不符')
  return packet.manifest
}
