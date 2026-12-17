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
    delete state.pendingBaseline
  }
}

export function describeMain(state: ThreadState, view: ThreadView, role: Role) {
  if (!state.mainUpdates) return
  const scope = diagnosisScope(role)
  for (const turn of view.turns) {
    const update = state.mainUpdates[turn.clientMessageId]
    if (!update) continue
    const paths = (update.conflicts.length ? update.conflicts : update.paths).filter((p) =>
      readable(scope, p),
    )
    if (turn.runId) {
      const version = view.candidates.find((v) => v.runId === turn.runId)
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
    if (
      update.installation &&
      readable(scope, 'activity/page/package.json') &&
      readable(scope, 'activity/page/package-lock.json')
    )
      turn.answer += ' ' + update.installation
  }
}

export async function planSync(
  tx: Transaction,
  ctx: Context,
  request: SyncMain | undefined,
  intent: 'inspect' | 'sync',
  messageId: string,
): Promise<SyncPlan> {
  const { project, owner, state, view } = ctx
  if (intent === 'sync' && ctx.executionBarrier) return { reply: ctx.executionBarrier }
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
  const result = await request?.({ projectId: owner.projectId, scope, base, changes }).catch(
    () => undefined,
  )
  if (!result || !/^[0-9a-f]{40}$/.test(result.sha))
    throw new ApiError(503, '暂时无法核对主干，请稍后重试。')
  const { sha, conflicts, paths } = result
  const update = { paths, conflicts, installation: '' }
  ;(state.mainUpdates ??= {})[messageId] = update
  if (intent === 'inspect') {
    if (sha === base) return { reply: '当前已是最新主干，工作版本未改变。' }
    return {
      reply: conflicts.length
        ? '主干有更新，与当前改动存在冲突，尚未同步。'
        : '主干有更新，尚未同步，当前版本不变。',
    }
  }
  if (conflicts.length)
    return { reply: '同步发生冲突，已保留原版本。请先核对冲突或联系项目技术负责人。' }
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
      reply: '已同步主干。主干已包含本任务的全部改动，无需重复交付。原版本可回看，可在此继续开发。',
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
    ...(dependency ? { dependency } : {}),
  }
  return { kind: work.kind, parent, syncFrom: base, unchanged: !result.contentChanged }
}
