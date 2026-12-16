import { titles, type TaskSummary, type TaskView } from '../../../packages/shared/src/views.ts'
import type { Role, Task } from '../../../packages/shared/src/model.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import { diagnosisScope } from './roles.ts'
import { current, latest } from './tasks.ts'

export function taskSummary(task: Task): TaskSummary {
  const { id, actorId, status, createdAt } = task
  const { kind } = current(task).request
  return { id, actorId, status, createdAt, version: task.events.length, title: titles[kind], kind }
}
export function projectTask(task: Task, viewer: Role): TaskView {
  if (!viewer.active || task.projectId !== viewer.projectId || task.actorId !== viewer.actorId)
    throw new Error('任务不可见')
  const rev = current(task)
  const attempt = latest(task)
  const result = attempt?.result
  const now = diagnosisScope(viewer)
  const initial = attempt?.packet.manifest.git ?? now
  const full = now.historyMode === 'full' && initial.historyMode === 'full'
  const evidence = result?.ok ? result.diagnosis : null
  const diagnosis =
    evidence && readable(now, evidence.file)
      ? { ...evidence, commit: full ? evidence.commit : null }
      : null
  let conclusion = ''
  if (diagnosis) {
    conclusion = diagnosis.commit
      ? '库存页每秒请求一次。Git 历史确认了首次引入轮询的提交。'
      : '库存页每秒请求一次。当前权限范围不含完整历史，无法确认引入轮询的提交。'
  } else if (evidence) conclusion = '排障完成，当前权限无法查看代码依据。'
  return {
    ...taskSummary(task),
    instruction: rev.request.instruction,
    access: rev.access,
    advice: (task.workflow.holds ?? [])
      .flatMap((h) =>
        h.versions.flatMap((v) =>
          v.decision
            ? [
                {
                  name: v.decision.actorId,
                  choice: v.decision.choice,
                  reason: v.decision.reason,
                  own: v.decision.own,
                  at: v.decision.at,
                  revisionId: v.revisionId,
                },
              ]
            : [],
        ),
      )
      .sort((a, b) => a.at.localeCompare(b.at)),
    reviews: (task.workflow.reviews ?? []).map(({ id, target, result, createdAt }) => ({
      id,
      revisionId: target.revisionId,
      stage: target.stage,
      action: target.action,
      decision: result?.decision ?? null,
      summary: result?.summary ?? '未取得有效评审结果，已停止推进。',
      required: result?.required ?? [],
      createdAt,
    })),
    handoff: task.workflow.handoff,
    historyMode: full ? 'full' : 'snapshot',
    workspaceMode: initial.workspaceMode,
    conclusion,
    diagnosis,
    patch:
      ['READY', 'COMPLETED', 'PAUSED', 'WAITING_EVIDENCE', 'AWAITING_REVISION'].includes(task.status) &&
      result?.ok &&
      result.patch &&
      result.patch.changes.every((c) => readable(now, c.path))
        ? result.patch
        : null,
    events: task.events,
    elapsedMs: result?.elapsedMs ?? null,
    cleaned: result?.cleaned ?? null,
    stopping: !!attempt?.stop && !attempt.finishedAt,
    revisionId: rev.id,
    history: task.revisions
      .slice(0, -1)
      .map((r) => ({
        id: r.id,
        title: titles[r.request.kind],
        instruction: r.request.instruction,
        createdAt: r.createdAt,
        attemptCount: task.attempts.filter((a) => a.revisionId === r.id && a.startedAt).length,
      })),
    revisionCount: task.revisions.length,
    attemptCount: task.attempts.filter((a) => a.revisionId === rev.id && a.startedAt).length,
  }
}

// A complete, freshly authorized snapshot also covers gaps after reconnect.
export function eventFrame(view: TaskView) {
  return 'id: ' + view.version + '\nevent: task\ndata: ' + JSON.stringify(view) + '\n\n'
}
