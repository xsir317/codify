import { CheckCircle2, FileCode2, GitCompareArrows } from 'lucide-react'
import type { Patch } from '../../../packages/shared/src/artifacts.ts'
import type { TaskView } from '../../../packages/shared/src/views.ts'
import './patch.css'

export function PatchPanel({ task, patch }: { task: TaskView; patch: Patch }) {
  return (
    <section className="panel diff">
      <h3>
        <GitCompareArrows size={18} />
        改动差异
      </h3>
      <p>
        {task.kind === 'style'
          ? '更新了库存按钮的背景色、圆角与内边距。'
          : '修改了活动页标题，保留了库存按钮。'}
        本次改动保存在隔离草稿中，未推送分支。
      </p>
      {patch.changes.map((change) => (
        <div key={change.path} className="patch-file">
          <div className="file-header">
            <FileCode2 size={15} />
            <code>{change.path}</code>
          </div>
          {change.before && (
            <pre className="old">
              <span>−</span>
              <code>{change.before.text.trimEnd()}</code>
            </pre>
          )}
          {change.after && (
            <pre className="added">
              <span>+</span>
              <code>{change.after.text.trimEnd()}</code>
            </pre>
          )}
        </div>
      ))}
      <div className="checks">
        <strong>
          <CheckCircle2 size={15} />
          检查通过
        </strong>
        <span>
          页面结构 · 退出码 {patch.exitCode} · {task.elapsedMs} ms
        </span>
      </div>
      <small>
        尚未验证{patch.untested.join('、')}。{task.cleaned && '工作区已回收。'}
      </small>
    </section>
  )
}
