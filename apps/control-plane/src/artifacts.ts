import { filesFor, matchesTemplate, workFamily } from '../../../packages/shared/src/dispatch.ts'
import { safePath, readable, writable } from '../../../packages/shared/src/scope.ts'
import type { Change, Patch, PagePreview } from '../../../packages/shared/src/artifacts.ts'
import type { Role, Task } from '../../../packages/shared/src/model.ts'
import { current, latest } from './tasks.ts'
import { diagnosisScope, scopeFor } from './roles.ts'
import { allowedByReview } from './authority.ts'

function split(text: string | undefined) {
  if (!text) return []
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}
function chunk(sign: string, lines: string[]) {
  return lines
    .map((l) => sign + l + (l.endsWith('\n') ? '' : '\n\\ No newline at end of file\n'))
    .join('')
}
// Full-file hunks for small, checked UTF-8 sample files. A move is represented
// by a deletion and an addition, just like the runner's independent inspection.
export function unified(changes: Change[]) {
  return changes
    .map(({ path, before, after }) => {
      if (!safePath(path) || !/^[a-zA-Z0-9._/-]+$/.test(path) || (!before && !after))
        throw new Error('不支持的补丁路径')
      const old = 'a/' + path,
        next = 'b/' + path
      let text = 'diff --git ' + old + ' ' + next + '\n'
      if (!before) text += 'new file mode ' + after!.mode + '\n'
      else if (!after) text += 'deleted file mode ' + before.mode + '\n'
      else if (before.mode !== after.mode)
        text += 'old mode ' + before.mode + '\nnew mode ' + after.mode + '\n'
      if ((before?.text ?? '') === (after?.text ?? '')) return text
      const left = split(before?.text),
        right = split(after?.text)
      const range = (n: number) => (n ? '1,' + n : '0,0')
      text += '--- ' + (before ? old : '/dev/null') + '\n+++ ' + (after ? next : '/dev/null') + '\n'
      return (
        text +
        '@@ -' +
        range(left.length) +
        ' +' +
        range(right.length) +
        ' @@\n' +
        chunk('-', left) +
        chunk('+', right)
      )
    })
    .join('')
}

export function preview(changes: Change[]): PagePreview | null {
  if (!changes.length || new Set(changes.map((c) => c.path)).size !== changes.length) return null
  if (!matchesTemplate(new Map(changes.map((c) => [c.path, c])))) return null
  const view: PagePreview = { title: '冬日活动', accent: false }
  for (const { path, after } of changes) {
    if (!after) return null
    if (path === 'activity/page/index.template.html') continue
    const text = after.text.trim()
    if (path === 'activity/page/index.html') {
      const match =
        /^<main><h1>(冬日活动|冬日限时特惠)<\/h1><button>查看库存<\/button>(?:<p>(上次更新时间|上次获取库存) <time data-stock-time>--:--<\/time><\/p>)?<\/main>$/.exec(
          text,
        )
      if (!match) return null
      view.title = match[1]!
      if (match[2]) view.timestampLabel = match[2]
    } else if (path === 'activity/page/style.css') {
      const [base, small, ...extra] = text.split('\n')
      if (extra.length) return null
      if (
        base ===
        'button { color: white; background: #5046df; border: 0; border-radius: 8px; padding: 10px 16px; }'
      )
        view.accent = true
      else if (base !== 'button { color: #334155; }') return null
      if (small) {
        if (small !== '@media (max-width: 420px) { main { padding: 8px; } button { width: 100%; } }')
          return null
        view.compact = true
      }
    } else if (
      path === 'activity/page/click.mjs' &&
      text ===
        `export function stockClick(request) {
  let pending
  return () => pending ??= request().finally(() => { pending = undefined })
}`
    )
      view.dedupe = true
    else return null
  }
  return view
}
export function draft(
  task: Task,
  viewer: Role,
  revisionId = current(task).id,
  reviewer = false,
): Patch | null {
  if (!viewer.active || viewer.projectId !== task.projectId) return null
  const revision = task.revisions.find((r) => r.id === revisionId)
  if (!revision) return null
  const failedCheck =
    task.workflow.chat && task.status === 'FAILED' && !reviewer && revisionId === current(task).id
  if (
    !failedCheck &&
    !(task.workflow.chat && ['CANCELLED', 'BLOCKED'].includes(task.status)) &&
    revisionId === current(task).id &&
    !['READY', 'COMPLETED', 'PAUSED', 'WAITING_EVIDENCE', 'AWAITING_REVISION', 'DELIVERING'].includes(
      task.status,
    )
  )
    return null
  const attempt = task.attempts.findLast((a) => a.revisionId === revisionId)
  const result = attempt?.result
  if (
    !attempt ||
    !result?.ok ||
    !result.patch ||
    (failedCheck
      ? result.patch.exitCode === 0
      : result.patch.exitCode !== 0 ||
        !result.patch.changes.length ||
        (result.patch.incremental?.length === 0 && !attempt.packet.manifest.syncFrom))
  )
    return null
  const scope = reviewer ? diagnosisScope(viewer) : scopeFor(viewer, attempt.packet.work)
  if (!reviewer && viewer.actorId !== task.actorId) return null
  if (
    ![...result.patch.changes, ...(result.patch.incremental ?? [])].every(
      (c) => readable(scope, c.path) && (reviewer || writable(scope, c.path)),
    )
  )
    return null
  return result.patch
}
export function downloadable(task: Task, owner: Role) {
  const review = task.workflow.reviews?.at(-1)
  return !!(
    review &&
    review.target.stage === 'CHANGE' &&
    ['READY', 'COMPLETED'].includes(task.status) &&
    allowedByReview(task, review) &&
    current(task).policyVersion.endsWith('.' + owner.version) &&
    draft(task, owner)
  )
}
export function canShare(task: Task, owner: Role) {
  const rev = current(task)
  const kind = rev.request.kind
  if (
    !owner.active ||
    task.actorId !== owner.actorId ||
    task.projectId !== owner.projectId ||
    kind === 'mixed' ||
    kind === 'dependency' ||
    kind === 'production' ||
    workFamily(kind) !== 'page' ||
    !rev.policyVersion.endsWith('.' + owner.version)
  )
    return false
  const scope = scopeFor(owner, { kind })
  return (
    filesFor(kind).every((path) => writable(scope, path)) &&
    (task.workflow.chat?.parent?.changes ?? []).every((c) => writable(scope, c.path))
  )
}
export function publicPreview(task: Task, viewer: Role) {
  if (!viewer.active || !viewer.observe || task.projectId !== viewer.projectId) return null
  const scope = diagnosisScope(viewer)
  const result = latest(task)?.result
  if (
    !result?.ok ||
    result.patch?.exitCode !== 0 ||
    !['READY', 'COMPLETED', 'DELIVERING'].includes(task.status)
  )
    return null
  return result.patch.changes.every((c) => readable(scope, c.path))
    ? preview(result.patch.changes)
    : null
}
