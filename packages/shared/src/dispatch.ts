import type { ProjectMode } from './threads.ts'
import type { Change } from './artifacts.ts'
import type { KeyObject } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { digest, sign, validSignature, type Signed } from './sign.ts'
import { writable, readable, type GitScope } from './scope.ts'
import { probeAgent, type BoundModel } from './agent-catalog.ts'
import { sampleHead } from './assets.ts'
import {
  openCodeInitialPage,
  openCodePagePath,
  validateOpenCodeEdit,
  type OpenCodeEdit,
} from './opencode-page.ts'

export type AgentTarget = BoundModel & {
  requestId: string
  settingsVersion: number
}
export interface Target {
  taskId: string
  threadId?: string
  chatProject?: ProjectMode
  agentSessionRef?: string
  agentRequest?: AgentTarget
  openCodePage?: OpenCodeEdit
  registeredBase?: string
  syncFrom?: string
  parentCandidate?: { id: string; digest: string }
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
const pageKinds = ['style', 'copy', 'timestamp', 'label', 'compact', 'dedupe'] as const
export const workKinds = ['diagnose', ...pageKinds, 'price', ...inventoryKinds] as const
export function workFamily(kind: Work['kind']) {
  if (kind === 'price') return 'pricing'
  if (kind === 'compat') return 'contract'
  if (kind === 'diagnose') return 'diagnose'
  return pageKinds.some((k) => k === kind) ? 'page' : 'inventory'
}
export type Work = { kind: (typeof workKinds)[number] }
export function filesFor(kind: Work['kind']) {
  return {
    diagnose: ['activity/stock.mjs'],
    style: ['activity/page/style.css'],
    copy: ['activity/page/index.html'],
    timestamp: ['activity/page/index.html'],
    label: ['activity/page/index.html'],
    compact: ['activity/page/style.css'],
    dedupe: ['activity/page/click.mjs'],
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

// Check the same selection against the local registry when signing and before execution.
function engineFor({ agentRequest: request, threadId, agentSessionRef }: Target) {
  if (request === undefined) return 'mock-opencode' // Legacy tasks have no model selection.
  if (
    !request ||
    ![threadId, agentSessionRef, request.requestId].every((id) => typeof id === 'string' && id.trim()) ||
    !Number.isSafeInteger(request.settingsVersion) ||
    request.settingsVersion < 1 ||
    Object.keys(request).some(
      (key) => !['requestId', 'settingsVersion', 'engine', 'modelId', 'effortId'].includes(key),
    )
  )
    throw new Error('工作请求的会话绑定、配置版本或参数不符合约定')
  const model = probeAgent(request.engine).models.find((m) => m.id === request.modelId)
  if (
    !model ||
    (model.efforts.length
      ? !model.efforts.some((e) => e.id === request.effortId)
      : request.effortId !== undefined)
  )
    throw new Error('工作引擎不支持本轮模型或思考强度')
  return request.engine
}

function permissions(target: Target, work: Work, scope: GitScope, at: number, allow: boolean) {
  if (Object.keys(work).length !== 1 || !supports(work, scope)) throw new Error('不支持的执行请求')
  const allowCreatePr =
    allow === true &&
    (!target.threadId || target.chatProject === 'pr') &&
    scope.workspaceMode === 'write_isolated' &&
    work.kind !== 'diagnose'
  const git = { ...scope, allowCreatePr, targetBranch: allowCreatePr ? featureBranch(target) : null }
  return {
    ...target,
    version: '1.0',
    engine: engineFor(target),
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
  parentChanges?: Change[]
}

export function checkedFiles(changes: Change[], allowed: (path: string) => boolean) {
  const byPath = new Map<string, Change>()
  for (const c of changes) {
    if (
      !allowed(c.path) ||
      byPath.has(c.path) ||
      isDeepStrictEqual(c.before, c.after) ||
      [c.before, c.after].some(
        (f) =>
          f !== null &&
          (!['100644', '100755'].includes(f.mode) ||
            typeof f.text !== 'string' ||
            f.text.includes('\0') ||
            Buffer.byteLength(f.text) > 65536),
      )
    )
      throw new Error('补丁不符合已批准的文件范围')
    byPath.set(c.path, c)
  }
  return byPath
}

// The template is optional in the project, never an independent write target.
// Both the original pair and the delivered pair must match the registered recipe.
const templatePath = 'activity/page/index.template.html'
const pagePath = openCodePagePath
export function matchesTemplate(changes: Map<string, Change>) {
  const template = changes.get(templatePath)
  if (!template) return true
  const page = changes.get(pagePath)
  for (const key of ['before', 'after'] as const) {
    const source = template[key]
    const output = page?.[key]
    if (
      !source ||
      !output ||
      source.mode !== '100644' ||
      output.mode !== '100644' ||
      source.text.split('{{stockButton}}').length !== 2 ||
      source.text.replace('{{stockButton}}', '<button>查看库存</button>') !== output.text
    )
      return false
  }
  return true
}
export function validateParent(
  target: Pick<Target, 'threadId' | 'parentCandidate'>,
  work: Work,
  scope: GitScope,
  changes?: Change[],
) {
  const parent = target.parentCandidate
  if (parent === undefined && changes === undefined) return
  if (!target.threadId || !parent?.id || !changes?.length || digest(changes) !== parent.digest)
    throw new Error('缺少匹配的父候选内容')
  const allowed = workKinds
    .filter((k) => work.kind === 'diagnose' || workFamily(k) === workFamily(work.kind))
    .flatMap(filesFor)
  if (allowed.includes(pagePath)) allowed.push(templatePath)
  const files = checkedFiles(
    changes,
    (path) =>
      allowed.includes(path) &&
      (work.kind === 'diagnose' ? readable(scope, path) : writable(scope, path)),
  )
  if (!matchesTemplate(files)) throw new Error('父版模板与生成结果不一致')
}

function pagePatch(text: string): Change[] {
  return [
    {
      path: pagePath,
      before: { mode: '100644', text: openCodeInitialPage },
      after: { mode: '100644', text },
    },
  ]
}

// External edits are already complete. The signature covers both input and output.
// They cannot authorize the sample generator or include a second file.
function checkInput(target: Target, work: Work, scope: GitScope, parent?: Change[]) {
  validateParent(target, work, scope, parent)
  const page = target.openCodePage
  const external = target.agentRequest?.engine === 'opencode'
  if (!external && page === undefined) return
  if (
    !external ||
    !page ||
    target.chatProject !== 'activity' ||
    work.kind !== 'copy' ||
    target.baseCommitSha !== sampleHead ||
    target.syncFrom !== undefined ||
    (parent
      ? !isDeepStrictEqual(parent, pagePatch(page.before))
      : page.before !== openCodeInitialPage) ||
    page.after === openCodeInitialPage
  )
    throw new Error('OpenCode 活动页面与示例基线、项目或父候选不符')
  validateOpenCodeEdit(page)
}
// Recompute the delta from both cumulative patches. A path absent from one
// side has its baseline content there, including null for a newly added file.
export function checkedDelta(
  target: Target,
  work: Work,
  scope: GitScope,
  changes: Change[],
  parent?: Change[],
) {
  checkInput(target, work, scope, parent)
  if (target.openCodePage && !isDeepStrictEqual(changes, pagePatch(target.openCodePage.after)))
    throw new Error('实际结果与 OpenCode 已签发的活动页面不符')
  if (target.syncFrom !== undefined) {
    if (
      !/^[0-9a-f]{40}$/.test(target.syncFrom) ||
      target.syncFrom === target.baseCommitSha ||
      !parent ||
      work.kind === 'diagnose' ||
      !isDeepStrictEqual(
        checkedFiles(changes, (p) => writable(scope, p)),
        checkedFiles(parent, (p) => writable(scope, p)),
      )
    )
      throw new Error('同步检查只能验证已核对的主干与原任务改动')
    return []
  }
  const old = new Map(parent?.map((c) => [c.path, c]))
  const next = checkedFiles(changes, (path) => writable(scope, path))
  if (!matchesTemplate(next)) throw new Error('活动页模板与生成结果不一致')
  if (old.has(templatePath) && !next.has(templatePath) && next.has(pagePath))
    throw new Error('不能只改动模板生成的页面')
  const paths = filesFor(work.kind)
  if (paths.includes(pagePath)) paths.push(templatePath)
  if (parent && work.kind === 'regional') paths.push('activity/audience.json')
  const delta: Change[] = []
  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(path),
      b = next.get(path)
    if (a && b && !isDeepStrictEqual(a.before, b.before)) throw new Error('父候选与当前补丁基线冲突')
    const before = a ? a.after : b!.before
    const after = b ? b.after : a!.before
    if (isDeepStrictEqual(before, after)) continue
    if (!paths.includes(path)) throw new Error('未授权改动父候选')
    delta.push({ path, before, after })
  }
  return delta
}
export function makeDispatch(
  target: Target,
  work: Work,
  scope: GitScope,
  at: number,
  key: KeyObject,
  allowCreatePr = false,
  parentChanges?: Change[],
): Dispatch {
  checkInput(target, work, scope, parentChanges)
  return {
    work,
    manifest: sign('execute', permissions(target, work, scope, at, allowCreatePr), key),
    ...(parentChanges ? { parentChanges: structuredClone(parentChanges) } : {}),
  }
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
  checkInput(expected, packet.work, data.git, packet.parentChanges)
  return packet.manifest
}
