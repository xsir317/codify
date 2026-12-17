import { useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  FileCode2,
  GitCompareArrows,
  Download,
  Eye,
  Inbox,
} from 'lucide-react'
import type { Patch, PagePreview } from '../../../packages/shared/src/artifacts.ts'
import type { TaskView, Observed } from '../../../packages/shared/src/views.ts'
import { request, message, date, Status } from './ui.tsx'
import './patch.css'

export function Preview({ page }: { page: PagePreview }) {
  return (
    <div className="page-preview">
      <div className="file-header">
        <Eye size={15} />
        <b>活动页预览</b>
        <small>静态样本 · 未连接库存接口</small>
      </div>
      <div className={'sample-page' + (page.compact ? ' sample-compact' : '')}>
        <strong>{page.title}</strong>
        <span className={page.accent ? 'accent' : ''}>{page.buttonLabel ?? '查看库存'}</span>
        {page.timestampLabel && <small>{page.timestampLabel} 14:32（示例）</small>}
        {page.dedupe && <small>连续点击时复用未完成的请求，静态预览不发起请求。</small>}
      </div>
    </div>
  )
}

export function Checks({
  patch,
}: {
  patch: Pick<Patch, 'verification' | 'untested'> & Partial<Pick<Patch, 'exitCode'>>
}) {
  const ok = patch.exitCode === 0
  return (
    <div className="verification">
      {patch.exitCode !== undefined && (
        <div className="checks">
          {ok ? (
            <strong>
              <CheckCircle2 size={15} />
              检查通过
            </strong>
          ) : (
            <strong className="failed">
              <AlertCircle size={15} />
              {patch.exitCode === null ? '检查未运行' : '检查失败'}
            </strong>
          )}
          {patch.exitCode !== null && <span>隔离检查 · 退出码 {patch.exitCode}</span>}
        </div>
      )}
      {patch.verification?.map(({ phase, detail, exitCode }) => {
        const label = { red: '修复前', green: '修复后', regression: '回归' }[phase]
        return (
          <div key={phase} className="check-stage">
            <b className={exitCode === 0 ? 'green' : exitCode === null ? 'muted' : 'red'}>
              {label}
              {exitCode === null ? '未运行' : exitCode === 0 ? '通过' : '失败'}
            </b>
            <span>{detail}</span>
          </div>
        )
      })}
      {patch.untested.length > 0 && <small>尚未验证{patch.untested.join('、')}。</small>}
    </div>
  )
}
export function Changes({ patch, checks = true }: { patch: Patch; checks?: boolean }) {
  return (
    <>
      {patch.changes.map(({ path, before, after }) => (
        <details key={path} className="patch-file" open>
          <summary className="file-header">
            <FileCode2 size={15} />
            <code>{path}</code>
            <small>
              {!before ? '新增' : !after ? '删除' : '修改'}
              {before?.mode !== after?.mode &&
                ' · ' + [before?.mode, after?.mode].filter(Boolean).join(' → ')}
            </small>
          </summary>
          {before && (
            <pre className="old" aria-label="修改前">
              <span>−</span>
              <code>{before.text.replace(/\n$/, '')}</code>
            </pre>
          )}
          {after && (
            <pre className="added" aria-label="修改后">
              <span>+</span>
              <code>{after.text.replace(/\n$/, '')}</code>
            </pre>
          )}
        </details>
      ))}
      {checks && <Checks patch={patch} />}
    </>
  )
}
export function Share({ task }: { task: TaskView }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [updated, refresh] = useState<boolean>()
  const observing = updated ?? task.observing
  useEffect(() => refresh(undefined), [task.version])
  async function toggle() {
    wait(true)
    fail('')
    try {
      const path = 'tasks/' + task.id
      const current = await request<TaskView>(path)
      if (current.revisionId !== task.revisionId || current.observing !== observing)
        throw new Error('页面版本已变化，请重新确认')
      await request(path + '/observe', { version: current.version, visible: !observing })
      refresh(!observing)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="checks">
      <button className="quiet" disabled={busy} onClick={toggle}>
        <Eye size={15} />
        {observing ? '停止观摩' : '开放观摩'}
      </button>
      <small>仅分享本版进度与静态效果给有权成员</small>
      {error && (
        <span role="alert" className="red">
          {error}
        </span>
      )}
    </div>
  )
}
export function PatchPanel({ task, patch }: { task: TaskView; patch: Patch }) {
  return (
    <section className="panel diff">
      <div className="section-title">
        <h3>
          <GitCompareArrows size={18} />
          改动差异
        </h3>
        {task.canDownload && (
          <a
            className="patch-link"
            download
            href={'/api/tasks/' + task.id + '/patch/' + task.revisionId}
          >
            <Download size={15} />
            下载补丁
          </a>
        )}
      </div>
      <p>
        {patch.changes.length} 个文件 · 基线{' '}
        <code title={task.baseCommitSha}>{task.baseCommitSha.slice(0, 7)}</code> · 执行 {task.elapsedMs}{' '}
        ms{task.cleaned && ' · 工作区已回收'}
      </p>
      {task.preview && <Preview page={task.preview} />}
      <Changes patch={patch} />
    </section>
  )
}
export function Observations() {
  const [items, set] = useState<Observed[]>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const rows = await request<Observed[]>('observations', undefined, controller.signal)
        set(rows)
        fail('')
      } catch (e) {
        set(undefined)
        fail(message(e))
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 5000)
    }
    void refresh()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [])
  return (
    <>
      <div className="section-title">
        <h1>任务观摩</h1>
        <span className="count">{items?.length ?? 0}</span>
      </div>
      <p className="subtext">同事分享的活动页任务，仅展示已授权的进度和静态效果。</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {items?.length === 0 && (
        <p className="empty">
          <Inbox size={20} />
          还没有同事开放观摩
        </p>
      )}
      <div className="stack">
        {items?.map((item) => (
          <section key={item.id} className="panel">
            <div className="section-title">
              <h3>{item.title}</h3>
              <Status value={item.status} />
            </div>
            <p>
              {item.requester} · {date(item.at)} · <code>#{item.id.slice(0, 8)}</code>
            </p>
            {item.preview && <Preview page={item.preview} />}
            {item.checksPassed && (
              <div className="checks">
                <strong>
                  <CheckCircle2 size={15} />
                  样本检查通过
                </strong>
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  )
}
