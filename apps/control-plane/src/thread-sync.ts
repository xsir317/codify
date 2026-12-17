import type { MainSyncRequest, MainSyncResult } from '../../../packages/shared/src/main-sync.ts'
import type { Role, Task, Workflow } from '../../../packages/shared/src/model.ts'
import type { ThreadView } from '../../../packages/shared/src/threads.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { validateParent, type Work } from '../../../packages/shared/src/dispatch.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { diagnosisScope, scopeFor } from './roles.ts'
import { ApiError } from './api-error.ts'
import type { ThreadState } from './thread-state.ts'
import type { threadContext } from './threads.ts'
import { prepareDependencies } from './dependency-flow.ts'
import type { Transaction } from './store.ts'
import type { interpret } from './chat-input.ts'
import { canInspectDependency } from '../../../packages/shared/src/main-sync.ts'

export type SyncMain = (request: MainSyncRequest) => Promise<MainSyncResult>
type Context = Awaited<ReturnType<typeof threadContext>>
type SyncPlan =
  | { reply: string; intent?: never }
  | {
      kind: Work['kind']
      parent: NonNullable<Workflow['chat']>['parent']
      syncFrom: string
      unchanged: boolean
    }

// A failed or stopped validation must not strand the next turn on a new
// baseline with a patch still relative to the previous one.
export function settleBaseline(state: ThreadState, tasks: Task[], view: Pick<ThreadView, 'candidates'>) {
  const pending = state.pendingBaseline
  if (!pending) return
  const task = tasks.find((t) => t.id === pending.runId)
  if (view.candidates.some((c) => c.runId === task?.id)) {
    delete state.pendingBaseline
  } else if (task && ['BLOCKED', 'FAILED', 'CANCELLED', 'COMPLETED'].includes(task.status)) {
    if (pending.previous) state.baseline = pending.previous
    else delete state.baseline
    if (pending.dependency) state.dependency = pending.dependency
    else delete state.dependency
    if (pending.previousConflict) state.conflict = pending.previousConflict
    delete state.pendingBaseline
  }
}

export function describeMain(
  state: ThreadState,
  view: ThreadView,
  role: Role,
  allCandidates: ThreadView['candidates'],
) {
  if (!state.mainUpdates) return
  const scope = diagnosisScope(role)
  for (const turn of view.turns) {
    const update = state.mainUpdates[turn.clientMessageId]
    if (!update) continue
    const paths = (update.conflicts.length ? update.conflicts : update.paths).filter((p) =>
      readable(scope, p),
    )
    if (turn.runId) {
      const version = allCandidates.find((v) => v.runId === turn.runId)
      const run = view.runs.find((r) => r.id === turn.runId)
      if (!version?.patch) {
        if (['FAILED', 'CANCELLED', 'BLOCKED'].includes(run?.status ?? ''))
          turn.answer += ' 原工作版本已保留。'
        continue
      }
      turn.answer = '已同步主干并保留本任务改动。当前为 V' + version.number + '。'
    }
    if (paths.length)
      turn.answer +=
        (update.conflicts.length ? ' 冲突文件：' : ' 主干更新：') +
        paths.slice(0, 8).join('、') +
        (paths.length > 8 ? ' 等。' : '。')
    const resolved = update.automatic?.filter((path) => readable(scope, path))
    if (resolved?.length)
      turn.answer += ' 工作 Agent 已自动合并独立改动（模拟）：' + resolved.join('、') + '。'
    if (update.options && paths.includes(update.options.path)) {
      turn.answer += ' 本任务：' + update.options.ours + ' 主干：' + update.options.main
    }
    if (
      state.conflict?.messageId === turn.clientMessageId &&
      !state.conflict.deferred &&
      view.status === 'OPEN' &&
      view.session?.status !== 'EXPIRED'
    ) {
      view.conflict = {
        messageId: turn.clientMessageId,
        selectable: !!(
          !state.conflict.stale &&
          update.options &&
          paths.includes(update.options.path) &&
          view.candidates.at(-1)?.patch
        ),
      }
    }
    if (update.installation && canInspectDependency(scope)) turn.answer += ' ' + update.installation
  }
}

export async function planSync(
  tx: Transaction,
  ctx: Context,
  request: SyncMain | undefined,
  intent: NonNullable<ReturnType<typeof interpret>['main']>,
  messageId: string,
): Promise<SyncPlan> {
  const { project, owner, state, view } = ctx
  if (intent !== 'inspect' && ctx.executionBarrier) return { reply: ctx.executionBarrier }
  if (intent === 'defer') {
    if (!state.conflict) return { reply: '没有待处理的合并冲突。' }
    state.conflict = { ...state.conflict, stale: true, deferred: true }
    return { reply: '已暂缓合并，保留原版本。交付仍暂停，需要继续时请重新同步主干。' }
  }
  if (state.baseline && state.baseline.registeredBase !== project.baseCommitSha)
    throw new ApiError(409, '项目登记的基线已变化，请重新核对。')
  const base = state.baseline?.sha ?? project.baseCommitSha
  const candidate = view.integrated ? undefined : view.candidates.at(-1)
  const prior = view.runs.find((r) => r.id === candidate?.runId)
  const work = prior?.access?.work
  if (candidate && (!work || !candidate.patch || prior?.baseCommitSha !== base))
    return { reply: '无法核对原改动或访问范围，已保留当前版本。' }
  const scope = work ? scopeFor(owner, work) : diagnosisScope(owner)
  if (!scope.readableGlobs.length) return { reply: '没有可读取的代码范围。' }
  const changes = candidate?.patch?.changes ?? []
  const binding = digest({
    base,
    candidate: candidate?.id ?? null,
    changes,
    role: owner.version,
    policy: project.policyVersion,
    scope,
  })
  let decision: MainSyncRequest['decision']
  if (intent === 'ours' || intent === 'main') {
    const conflict = state.conflict
    const options = conflict && state.mainUpdates?.[conflict.messageId]?.options
    if (!conflict || conflict.stale || !options || conflict.binding !== binding)
      return { reply: '没有匹配当前版本和权限的待选方案，请先重新同步主干。' }
    decision = { path: options.path, sha: conflict.sha, choice: intent }
  }
  const result = await request?.({
    projectId: owner.projectId,
    scope,
    base,
    changes,
    ...(decision ? { decision } : {}),
  }).catch(() => undefined)
  if (!result || !/^[0-9a-f]{40}$/.test(result.sha))
    throw new ApiError(503, '暂时无法核对主干，请稍后重试。')
  const { sha, conflicts, paths } = result
  if (decision && sha !== decision.sha) {
    if (state.conflict) state.conflict.stale = true
    return { reply: '主干发生变化，未应用之前的选择。请重新同步主干查看最新差异。' }
  }
  const update = {
    paths,
    conflicts,
    installation: '',
    ...(intent !== 'inspect' && result.automatic ? { automatic: result.automatic } : {}),
    ...(result.options ? { options: result.options } : {}),
  }
  ;(state.mainUpdates ??= {})[messageId] = update
  if (intent === 'inspect') {
    if (sha === base) return { reply: '当前已是最新主干，工作版本未改变。' }
    return {
      reply: conflicts.length
        ? '主干有更新，与当前改动存在冲突，尚未同步。'
        : '主干有更新，尚未同步，当前版本不变。',
    }
  }
  if (conflicts.length) {
    state.conflict = { sha, messageId, binding }
    return {
      reply: result.options
        ? '双方意图有冲突，已暂停同步。请决定冲突处采用哪种方案，其他改动会保留。'
        : '无法确定双方意图，已暂停同步并保留原版本。请调整需求或请技术人员核对，再重新同步。',
    }
  }
  const previousConflict = state.conflict
  delete state.conflict
  const previous = state.baseline
  const dependency = state.dependency
  state.baseline = { registeredBase: project.baseCommitSha, sha }
  update.installation = await prepareDependencies(
    tx,
    owner.projectId,
    view.id,
    state,
    result.dependency,
    owner,
  )
  if (sha === base) return { reply: '当前已是最新主干，无需重复同步。' }
  if (!candidate || !work)
    return { reply: '已同步最新主干，后续工作将基于 ' + sha.slice(0, 7) + ' 继续。' }
  if (!result.changes.length) {
    state.integratedCandidate = candidate.id
    return {
      reply:
        decision?.choice === 'main'
          ? '冲突处已采用主干方案，当前没有待交付的改动。原版本可回看，可在此继续开发。'
          : '已同步主干。主干已包含本任务的全部改动，无需重复交付。原版本可回看，可在此继续开发。',
    }
  }

  const parent = { id: candidate.id, digest: digest(result.changes), changes: result.changes }
  validateParent(
    { threadId: view.id, parentCandidate: { id: parent.id, digest: parent.digest } },
    work,
    scope,
    parent.changes,
  )
  state.pendingBaseline = {
    runId: '',
    ...(previous ? { previous } : {}),
    ...(previousConflict ? { previousConflict: { ...previousConflict, stale: true } } : {}),
    ...(dependency ? { dependency } : {}),
  }
  return { kind: work.kind, parent, syncFrom: base, unchanged: !result.contentChanged }
}
