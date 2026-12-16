import { Changes } from './patch.tsx'
import { useEffect, useState } from 'react'
import { ArrowLeft, ChevronRight, ShieldAlert, Inbox } from 'lucide-react'
import type {
  AlertItem,
  AlertDetail,
  Choice,
  PastDecision,
} from '../../../packages/shared/src/review.ts'
import { descriptions, quantityText } from '../../../packages/shared/src/context.ts'
import { date, Modal, message, request, Status } from './ui.tsx'

const labels = { APPROVE: '批准本次', REJECT: '拒绝方案', REVISE: '退回修改' }
const confirmLabels = { APPROVE: '确认批准', REJECT: '确认拒绝', REVISE: '确认退回' }
const outcomes = {
  APPROVE: '本次批准已记录，未推送分支',
  REJECT: '已拒绝本版方案',
  REVISE: '已退回，等待发起人处理',
}
const binding = ({ taskId, version, reviewId }: AlertItem) => ({ taskId, version, reviewId })
const action = (item: AlertItem) => (item.action === 'EXECUTE' ? '执行' : '交付')
function DecisionForm({ item, done }: { item: AlertDetail; done: (note: string) => void }) {
  const [choice, set] = useState<Choice>()
  const [reason, write] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function decide() {
    if (!reason.trim() || !choice || busy) return
    wait(true)
    try {
      await request('holds/' + item.id + '/decisions', {
        ...binding(item),
        binding: item.binding,
        receipt: item.receipt,
        decision: choice,
        reason,
      })
      done(outcomes[choice])
    } catch (e) {
      set(undefined)
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      <section className="panel review-panel">
        <div className="section-title">
          <h2>{item.title}</h2>
          <span className="count">第 {item.revision} 版</span>
          <span className="amber">暂停{action(item)}</span>
        </div>
        <p className="subtext">
          发起人 {item.requester} · 库存服务 · 预警 v{item.version} · 任务 #{item.taskId.slice(0, 8)}
        </p>
        <p>{item.instruction}</p>
        {item.appeal && <p className="notice">发起人补充说明 · {item.appeal}</p>}
        <div className="review-alert">
          <b>{item.summary}</b>
          {item.history.length > 0 && <p>同一预警下的新待办，需要你重新确认。</p>}
          <p>{item.inference}</p>
        </div>
        {item.required.map((text) => (
          <p className="amber" key={text}>
            {text}
          </p>
        ))}
        {!!item.metrics.length && (
          <div className="alert-metrics">
            {item.metrics.map((m) => (
              <div key={m.slot}>
                <small>{descriptions[m.slot]}</small>
                <strong>
                  {quantityText(m.value)} {m.unit}
                </strong>
                <small>
                  {
                    { MANUAL: '手工', PUSH: '注入', MCP: 'MCP', REQUEST: '自述', EVIDENCE: '补证' }[
                      m.source
                    ]
                  }{' '}
                  · {m.basis === 'MEASURED' ? '实测' : '估算'}
                </small>
                <small>有效至 {date(m.validUntil)}</small>
              </div>
            ))}
          </div>
        )}
        <small>
          评审快照 {date(item.capturedAt)} · 对象 {item.subject.slice(0, 12)} · 模拟评审
        </small>
      </section>
      <section className="panel review-form">
        <h3>人工裁决</h3>
        {item.patch && <Changes patch={item.patch} />}
        {item.previousPatch && (
          <details>
            <summary>上一版差异</summary>
            <Changes patch={item.previousPatch} />
          </details>
        )}
        {item.history.map((h) => (
          <p key={h.at}>
            {h.actorId} · {labels[h.choice]} · {h.reason}
          </p>
        ))}
        {item.own && <p className="notice">这是你发起的任务，将记录本次本人裁决特授。</p>}
        <label>
          裁决理由或修订建议
          <textarea
            placeholder="这段话会展示给发起人，请勿填写受限指标或凭据。"
            value={reason}
            onChange={(e) => write(e.target.value)}
            maxLength={500}
          />
        </label>
        <small>退回后由发起人决定如何调整。工作 Agent 不会收到这段意见。</small>
        <div className="actions">
          {(['REJECT', 'REVISE', 'APPROVE'] as const).map((c) => (
            <button
              key={c}
              className={c === 'REVISE' ? 'primary' : 'secondary'}
              disabled={!reason.trim() || busy || (c === 'APPROVE' && !item.canApprove)}
              onClick={() => set(c)}
            >
              {labels[c]}
            </button>
          ))}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
      {choice && (
        <Modal title={labels[choice]} close={() => set(undefined)}>
          <p>
            第 {item.revision} 版 · {item.title} · {action(item)}
          </p>
          <p>
            {choice === 'APPROVE'
              ? '仅解除本次暂停，仍须核对权限及其他限制。批准不会触发推送。'
              : choice === 'REVISE'
                ? '将技术意见交给发起人，本次限制保留，不自动派单。'
                : '终止本次任务，保留受阻版本及历史记录。'}
          </p>
          <div className="actions">
            <button disabled={busy} className="secondary" onClick={() => set(undefined)}>
              返回
            </button>
            <button disabled={busy} className="primary" onClick={decide}>
              {confirmLabels[choice]}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function PastDecisions() {
  const [rows, save] = useState<PastDecision[]>()
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request<PastDecision[]>('holds/history', undefined, controller.signal)
      .then(save)
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [])
  if (error)
    return (
      <p role="alert" className="error">
        {error}
      </p>
    )
  if (!rows) return <p className="loading">正在读取历史决定…</p>
  if (!rows.length)
    return (
      <div className="empty">
        <Inbox size={20} />
        暂无本人已处理的预警
      </div>
    )
  return (
    <div className="stack">
      {rows.map((row) => (
        <details key={row.reviewId} className="panel past-decision">
          <summary>
            <span>
              {row.title} · 第 {row.revision} 版
            </span>
            <small>
              #{row.taskId.slice(0, 8)} · {row.requester} · {date(row.decidedAt)}
            </small>
            <b
              className={row.choice === 'APPROVE' ? 'green' : row.choice === 'REJECT' ? 'red' : 'amber'}
            >
              {labels[row.choice]}
            </b>
          </summary>
          <p className="subtext">
            库存服务 · {action(row)} · 预警 #{row.id.slice(0, 8)} v{row.version}
          </p>
          <p>{row.summary}</p>
          <p>{row.inference ?? '当前无权查看历史估算。'}</p>
          <h3>
            {row.actor} 的决定{row.own ? ' · 本人特授' : ''}
          </h3>
          <p>{row.reason}</p>
          <div className="facts">
            裁决后的状态 <Status value={row.result} />
          </div>
          <div className="facts">
            {row.noticedAt && <span>送达 {date(row.noticedAt)}</span>}
            {row.viewedAt && <span>查看 {date(row.viewedAt)}</span>}
            <span>裁决 {date(row.decidedAt)}</span>
          </div>
        </details>
      ))}
    </div>
  )
}
export function Alerts({ items, refresh }: { items: AlertItem[]; refresh: () => void }) {
  const [item, select] = useState<AlertDetail>()
  const [past, history] = useState(false)
  const [version, refetch] = useState(0)
  const [note, notify] = useState('')
  const [error, fail] = useState('')
  async function read(row: AlertItem) {
    notify('')
    fail('')
    try {
      select(await request<AlertDetail>('holds/' + row.id + '/view', binding(row)))
    } catch (e) {
      fail(message(e))
      refresh()
    }
  }
  function done(note: string) {
    select(undefined)
    notify(note)
    refresh()
  }
  if (item)
    return (
      <>
        <button className="quiet back" onClick={() => done('')}>
          <ArrowLeft size={16} />
          返回预警列表
        </button>
        <DecisionForm item={item} done={done} />
      </>
    )
  return (
    <>
      <div className="section-title">
        <h1>技术裁决</h1>
        {!past && <span className="count">{items.length}</span>}
        <button className="quiet more" onClick={() => (past ? refetch((v) => v + 1) : refresh())}>
          刷新
        </button>
      </div>
      <div className="filter alert-tabs">
        <button aria-pressed={!past} onClick={() => history(false)}>
          待我处理
        </button>
        <button aria-pressed={past} onClick={() => history(true)}>
          我已处理
        </button>
      </div>
      {past ? (
        <>
          <p className="subtext">按裁决时间回看当时的依据和处理结果。历史决定仅供查看。</p>
          <PastDecisions key={version} />
        </>
      ) : (
        <>
          <p className="subtext">以下操作均已暂停。逐项查看当前版本的技术依据，再决定如何处理。</p>
          {note && (
            <p role="status" className="green">
              {note}
            </p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="rows">
            {!items.length && (
              <p className="empty">
                <Inbox size={20} />
                暂无待处理的技术预警
              </p>
            )}
            {items.map((row) => (
              <button
                className="task-row"
                aria-label={'查看预警 ' + row.taskId.slice(0, 8)}
                key={row.id}
                onClick={() => read(row)}
              >
                <span className="row-icon">
                  <ShieldAlert size={17} />
                </span>
                <span className="row-label">
                  <b>{row.title}</b>
                  <code>
                    #{row.taskId.slice(0, 8)} · {row.requester}
                    {row.own ? ' · 本人特授' : ''}
                  </code>
                </span>
                <span className="amber">暂停{action(row)}</span>
                <time>{date(row.openedAt)}</time>
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
        </>
      )}
    </>
  )
}
