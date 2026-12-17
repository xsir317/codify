import { DeliveryPanel } from './delivery.tsx'
import { Proposal } from './handoffs.tsx'
import { Respond, Previous } from './revise.tsx'
import { Reviews } from './review.tsx'
import { terminal } from '../../../packages/shared/src/model.ts'
import { request, message } from './ui.tsx'
import { PatchPanel, Share } from './patch.tsx'
import { useState } from 'react'
import {
  ArrowLeft,
  CheckCheck,
  ChevronDown,
  Clock3,
  FileCode2,
  GitCommitHorizontal,
  History,
  Info,
  Layers3,
  Terminal,
} from 'lucide-react'
import type { TaskView } from '../../../packages/shared/src/views.ts'
import { Status, date, time } from './ui.tsx'

const sources = { agent: '模拟 Agent', runner: 'Runner', control: '平台', human: '人工', review: '评审' }
export function Timeline({ task }: { task: TaskView }) {
  const [all, setAll] = useState(false)
  const events = all
    ? task.events
    : task.events
        .filter(
          (e) =>
            ['CREATED', 'RUNNING', 'CHECKING', 'COMPLETED', 'BLOCKED', 'FAILED'].includes(e.status) ||
            e.source === 'human' ||
            e.source === 'review' ||
            e.seq === task.version,
        )
        .slice(-7)
  return (
    <section className="panel timeline">
      <div className="section-title">
        <h3>执行记录</h3>
        <span className="count">{task.events.length}</span>
      </div>
      <ol>
        {events.map((event) => (
          <li key={event.seq}>
            <div>
              <span>{sources[event.source]}</span>
              <time>{time(event.at)}</time>
            </div>
            <p>{event.message}</p>
          </li>
        ))}
      </ol>
      {(all || task.events.length > events.length) && (
        <button className="quiet toggle" onClick={() => setAll(!all)}>
          {all ? '收起记录' : '查看完整记录'}
          <ChevronDown size={15} className={all ? 'rotate' : ''} />
        </button>
      )}
    </section>
  )
}

function ScopePanel({ task }: { task: TaskView }) {
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  async function confirm(choice: 'INDEPENDENT' | 'RESOLVED') {
    wait(true)
    try {
      await request('tasks/' + task.id + '/scope', { choice, version: task.version })
    } catch (e) {
      fail(message(e))
      wait(false)
    }
  }
  return (
    <section className="panel">
      <h3>确认可独立执行的范围</h3>
      <p>{task.access?.reason} 你可以先等待，也可以在确认后单独调整样式。</p>
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={() => confirm('RESOLVED')}>
          计价已落实，继续
        </button>
        <button className="primary" disabled={busy} onClick={() => confirm('INDEPENDENT')}>
          只改样式，两项独立
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
export function TaskReview({
  task,
  readOnly = false,
  sessionExpired = false,
}: {
  task: TaskView
  readOnly?: boolean
  sessionExpired?: boolean
}) {
  return (
    <>
      {!readOnly && !sessionExpired && task.status === 'AWAITING_SCOPE' && <ScopePanel task={task} />}
      {task.handoff && (
        <Proposal
          readOnly={readOnly}
          key={task.handoff.id + task.handoff.version}
          value={task.handoff}
        />
      )}
      <Reviews
        readOnly={readOnly || (sessionExpired && task.reviews.at(-1)?.action === 'EXECUTE')}
        task={task}
      />
      {task.advice.map((a) => (
        <section className="panel" key={a.at}>
          <div className="section-title">
            <h3>技术意见</h3>
            <span className="count">
              第{' '}
              {a.revisionId === task.revisionId
                ? task.revisionCount
                : task.history.findIndex((v) => v.id === a.revisionId) + 1}{' '}
              版
            </span>
            <small>
              {a.name} · {date(a.at)}
              {a.own ? ' · 本人特授' : ''}
            </small>
          </div>
          <p>{a.reason}</p>
          <small>
            {a.choice === 'REVISE'
              ? '退回修改 · 意见只交给发起人，未发送给工作 Agent'
              : a.choice === 'APPROVE'
                ? '已批准本次受阻动作'
                : '已拒绝本版方案'}
          </small>
        </section>
      ))}
      {!readOnly && task.status === 'AWAITING_REVISION' && (
        <Respond task={task} appealOnly={sessionExpired} />
      )}
      <Previous task={task} />
    </>
  )
}

export function Detail({
  task,
  back,
  children,
}: {
  task: TaskView
  back: () => void
  children?: React.ReactNode
}) {
  const [cancelError, setCancelError] = useState('')
  async function cancel() {
    try {
      await request('tasks/' + task.id + '/cancel', {})
    } catch (e) {
      setCancelError(message(e))
    }
  }
  const result = task.diagnosis
  return (
    <>
      <button onClick={back} className="quiet back">
        <ArrowLeft size={16} />
        返回工作台
      </button>
      <div className="detail-head">
        <div className="section-title">
          <h1>{task.title}</h1>
          <Status value={task.status} />
          {!terminal(task.status) && (
            <button className="quiet more" disabled={task.stopping} onClick={cancel}>
              {task.stopping ? '等待停止确认' : '取消任务'}
            </button>
          )}
          {cancelError && (
            <span role="alert" className="red">
              {cancelError}
            </span>
          )}
        </div>
        <div className="meta">
          <code>#{task.id.slice(0, 8)}</code>
          <span>{date(task.createdAt)}</span>
          <span>
            第 {task.revisionCount} 版 · 执行 {task.attemptCount} 次
          </span>
        </div>
      </div>
      <div className="columns">
        <div className="stack">
          <section className="panel task-goal">
            <h3>任务目标</h3>
            <p>{task.instruction}</p>
            <div className="facts">
              <span>
                <Terminal />
                OpenCode · 模拟
              </span>
              <span>
                <History />
                {task.historyMode === 'full' ? '完整 Git 历史' : '授权快照'}
              </span>
              <span>
                <Layers3 />
                {task.workspaceMode === 'readonly' ? '只读' : '隔离修改'}
              </span>
            </div>
            {(task.canObserve || task.observing) && <Share task={task} />}
          </section>
          <TaskReview task={task} />
          {children}
          {task.conclusion && (
            <section className="panel report">
              <h3>
                <CheckCheck size={19} />
                排障结论
              </h3>
              <p>{task.conclusion}</p>
              {result && (
                <>
                  {result.commit ? (
                    <div className="evidence">
                      <GitCommitHorizontal size={19} />
                      <span>引入提交</span>
                      <code title={result.commit}>{result.commit.slice(0, 7)}</code>
                      <small>宿主已核对</small>
                    </div>
                  ) : (
                    <div className="notice">
                      <Info size={17} />
                      授权快照只包含当前版本。需要历史依据时，请由有权读取整仓历史的成员排查。
                    </div>
                  )}
                  <div className="code">
                    <div>
                      <FileCode2 size={15} />
                      {result.file}
                    </div>
                    <pre>
                      <span>{result.line}</span> schedule(request, <b>{result.intervalMs}</b>)
                    </pre>
                  </div>
                </>
              )}
              <div className="facts">
                <span>
                  <Clock3 />
                  执行 {task.elapsedMs} ms
                </span>
                <span>项目文件未修改</span>
                {task.cleaned && <span>已回收工作区</span>}
              </div>
            </section>
          )}
          {task.patch && <PatchPanel task={task} patch={task.patch} />}
          {(task.delivery || task.deliveryPlan) && <DeliveryPanel task={task} />}
          {!task.conclusion && !task.patch && task.status !== 'ESCALATED' && (
            <section className="panel">
              <h3>当前进度</h3>
              <p>{task.events.at(-1)?.message}</p>
              {task.omitted && <small>当前状态或权限不允许查看此版本的代码差异。</small>}
            </section>
          )}
        </div>
        <Timeline task={task} />
      </div>
    </>
  )
}
