import { useState, type ReactNode } from 'react'
import { ArrowRight, ChevronRight, Download, GitCompareArrows } from 'lucide-react'
import type { CandidateView, ThreadView } from '../../../packages/shared/src/threads.ts'
import type { TaskView } from '../../../packages/shared/src/views.ts'
import { Modal, date } from './ui.tsx'
import { Changes, Checks, Preview } from './patch.tsx'
import './versions.css'

export function VersionDialog({
  candidate,
  run,
  close,
}: {
  candidate: CandidateView
  run: TaskView
  close: () => void
}) {
  const [delta, toggle] = useState(candidate.number > 1)
  const { patch, number, preview } = candidate
  if (!patch) return null
  return (
    <Modal title={'V' + number + ' · 变更与检查'} close={close}>
      <div className="version-detail">
        <div className="section-title">
          <small>
            {date(candidate.at)} · 基线 {run.baseCommitSha.slice(0, 7)} · 内容{' '}
            {candidate.digest.slice(0, 8)}
          </small>
          {run.canDownload && run.revisionId === candidate.revisionId && (
            <a
              className="patch-link"
              download
              href={'/api/tasks/' + run.id + '/patch/' + run.revisionId}
            >
              <Download size={15} />
              下载补丁
            </a>
          )}
        </div>
        {preview && <Preview page={preview} />}
        <Checks patch={patch} />
        <div className="filter">
          {number > 1 && (
            <button aria-pressed={delta} onClick={() => toggle(true)}>
              相对 V{number - 1}
            </button>
          )}
          <button aria-pressed={!delta} onClick={() => toggle(false)}>
            相对基线
          </button>
          <small>{(delta ? candidate.delta : patch.changes).length} 个文件</small>
        </div>
        <Changes patch={delta ? { ...patch, changes: candidate.delta } : patch} checks={false} />
      </div>
    </Modal>
  )
}

export type Inspect = (id: string) => void
export function Versions({
  thread,
  inspect,
  children,
}: {
  thread: ThreadView
  inspect: Inspect
  children?: ReactNode
}) {
  const current = thread.candidates.at(-1)!
  const history = thread.candidates.slice(0, -1).reverse()
  const run = thread.runs.find((r) => r.id === current.runId)!
  return (
    <>
      <div className="version-head">
        <h3>
          <GitCompareArrows size={17} />
          当前草稿
        </h3>
        <b>V{current.number}</b>
      </div>
      <p>{run.title}</p>
      {current.patch ? (
        <>
          <small>
            {current.patch.changes.length} 个文件 ·{' '}
            {current.patch.exitCode === 0
              ? '自动检查通过'
              : current.patch.exitCode === null
                ? '未完成自动检查'
                : '自动检查失败'}
          </small>
          {current.preview && <Preview page={current.preview} />}
          <button className="secondary" onClick={() => inspect(current.id)}>
            查看差异与检查
            <ArrowRight size={15} />
          </button>
        </>
      ) : (
        <small>当前权限无法查看代码差异。</small>
      )}
      {children}
      {!!history.length && (
        <section className="versions">
          <h3>过往版本</h3>
          {history.map((item) => (
            <button
              className="version"
              key={item.id}
              disabled={!item.patch}
              onClick={() => inspect(item.id)}
            >
              <b>V{item.number}</b>
              <small>{date(item.at)}</small>
              <ChevronRight size={16} />
            </button>
          ))}
        </section>
      )}
    </>
  )
}
