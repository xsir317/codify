import type { CreateRequest, Task, Project, Workflow } from '../../../packages/shared/src/model.ts'
import type { TaskView } from '../../../packages/shared/src/views.ts'
import type { ThreadView, ThreadTurn, CandidateView } from '../../../packages/shared/src/threads.ts'
import { workFamily } from '../../../packages/shared/src/dispatch.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { closeBarrier } from './thread-state.ts'
import { preview } from './artifacts.ts'
import type { interpret } from './chat-input.ts'

// A version refers to an accepted attempt, never an arbitrary message or plan.
// Keep numbering stable on revocation but only project currently visible bytes.
export function candidatesFor(tasks: Task[], runs: TaskView[]) {
  const list: CandidateView[] = []
  const allCandidates: CandidateView[] = []
  for (const [i, task] of tasks.entries()) {
    const run = runs[i]!
    for (const a of task.attempts) {
      const result = a.result?.ok ? a.result.patch : null
      if (
        !a.finishedAt ||
        !result ||
        result.exitCode !== 0 ||
        !result.changes.length ||
        !result.impact ||
        (result.incremental?.length === 0 && !a.packet.manifest.syncFrom)
      )
        continue
      const patch =
        (run.revisionId === a.revisionId
          ? run.patch
          : run.history.find((h) => h.id === a.revisionId)?.patch) ?? null
      if (a.packet.manifest.syncFrom && task.workflow.chat?.unchanged) list.pop()
      // A baseline refresh can reuse a version number. Receipts still refer
      // to the exact earlier attempt, under the viewer's current permissions.
      const candidate = {
        id: a.id,
        number: list.length + 1,
        revisionId: a.revisionId,
        runId: run.id,
        at: a.finishedAt,
        digest: digest(result.changes),
        patch,
        preview: patch ? preview(patch.changes) : null,
        delta: patch?.incremental ?? patch?.changes ?? [],
      }
      list.push(candidate)
      allCandidates.push(candidate)
    }
  }
  return { candidates: list, allCandidates }
}

type WorkPlan =
  | { kind: CreateRequest['kind']; parent?: NonNullable<Workflow['chat']>['parent'] }
  | { reply: string; intent?: ThreadTurn['intent'] }
type Context = { view: ThreadView; project: Project; writeBlock?: string }
export function workRequest(
  { kind, intent, reply }: ReturnType<typeof interpret>,
  { view, project, writeBlock }: Context,
): WorkPlan {
  if (intent) {
    if ((intent === 'PR') !== (view.project === 'pr'))
      return { reply: '当前项目未开放该交付方式，请查看项目流程。' }
    return {
      intent,
      reply:
        writeBlock ??
        (view.candidates.length
          ? '请核对下方操作的目标版本和当前条件。'
          : '当前还没有可以交付的候选版本。'),
    }
  }
  if (!kind) return { reply: reply! }
  if (writeBlock && (kind !== 'diagnose' || closeBarrier(view.runs.map((r) => r.status))))
    return { reply: writeBlock + ' 仍可继续讨论。' }
  const base = view.integrated ? undefined : view.candidates.at(-1)
  if (kind === 'label' && !base?.preview?.timestampLabel)
    return { reply: '请先在页面加上库存取数时间，再修改它的标签。' }
  if (!base || kind === 'production' || kind === 'dependency') return { kind }
  const run = view.runs.find((r) => r.id === base.runId)!
  if (!base.patch || run.baseCommitSha !== project.baseCommitSha)
    return { reply: '原版本的基线或授权已变化，请重新核对后再安排工作。' }
  const previous = run.access?.work
  if (!previous) return { reply: '请先核对上版修改范围。' }
  const family = workFamily(previous.kind)
  if (kind === 'diagnose') {
    if (family === 'inventory')
      return { reply: '当前候选已经修改库存策略，固定排查样本无法确认本版的请求频率。' }
  } else if (workFamily(kind === 'mixed' ? 'style' : kind) !== family) {
    return { reply: '当前模拟样本不能把这两类改动合并评审。请另开对话确认独立范围。' }
  }
  return { kind, parent: { id: base.id, digest: base.digest, changes: base.patch.changes } }
}

export function runAnswer(run: TaskView, versions: CandidateView[]) {
  const outcome = run.conclusion || run.events.at(-1)?.message || '正在处理'
  const candidate = versions.find((c) => c.runId === run.id && c.revisionId === run.revisionId)
  if (!candidate?.patch) return outcome
  const changes: Partial<Record<TaskView['kind'], string>> = {
    timestamp: '已显示上次取数时间，请求频率不变。',
    label: '标签已改为「上次获取库存」，取数时间和请求频率不变。',
    compact: '已调整小屏布局，保留原有展示内容。',
    dedupe: '已修复连续点击造成的重复请求。',
    copy: '已将活动标题改为「冬日限时特惠」。',
    style: '已调整查看库存按钮的样式。',
  }
  return 'V' + candidate.number + ' · ' + (changes[run.kind] ?? run.title + '。') + outcome
}
