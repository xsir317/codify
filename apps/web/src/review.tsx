import { useState, useEffect } from 'react'
import { ShieldCheck, CheckCircle2, PauseCircle, HelpCircle, AlertCircle } from 'lucide-react'
import type { EvidenceRequest, TaskView } from '../../../packages/shared/src/views.ts'
import { message, request } from './ui.tsx'
import './review.css'

const outcomes = {
  PROCEED: { label: '可继续', tone: 'green', icon: CheckCircle2 },
  VERIFY: { label: '需要补证', tone: 'amber', icon: HelpCircle },
  PAUSE: { label: '需人工裁决', tone: 'red', icon: PauseCircle },
  FAILED: { label: '评审故障', tone: 'red', icon: AlertCircle },
}
export function Reviews({ task, readOnly = false }: { task: TaskView; readOnly?: boolean }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const last = task.reviews.at(-1)
  if (!last) return null
  async function confirm() {
    wait(true)
    try {
      await request('tasks/' + task.id + '/evidence', { version: task.version, reviewId: last?.id })
    } catch {
      fail('请先由项目管理员更新相关资料，再请求复核。')
    } finally {
      wait(false)
    }
  }
  return (
    <section className="panel review-panel">
      <div className="section-title">
        <h3>
          <ShieldCheck size={18} />
          独立技术评审
        </h3>
        <span className="demo">模拟</span>
      </div>
      {task.reviews
        .filter((r) => r.revisionId === last.revisionId)
        .map((r) => {
          const { tone, icon: Icon, label } = outcomes[r.decision ?? 'FAILED']
          return (
            <div className="review-row" key={r.id}>
              <Icon size={17} className={tone} />
              <div>
                <strong>{r.stage === 'PLAN' ? '方案评审' : '变更评审'}</strong>{' '}
                <small className={tone}>{label}</small>
                <p>{r.summary}</p>
                {r.required.length > 0 && <small>待验证 · {r.required.join('、')}</small>}
              </div>
            </div>
          )
        })}
      {task.status === 'PAUSED' && (
        <div className="review-alert">
          <b>{last.action === 'DELIVER' ? '交付已暂停' : '执行已暂停'}</b>
          <p>
            {last.decision === 'PROCEED'
              ? '新版已通过模拟评审，原预警仍需技术负责人确认。'
              : '等待库存服务的技术负责人裁决。'}
            {last.action === 'DELIVER' ? '可以审阅改动，当前版本不能推送。' : '工作 Agent 尚未启动。'}
          </p>
        </div>
      )}
      {!readOnly && task.status === 'WAITING_EVIDENCE' && task.kind !== 'compat' && (
        <div className="actions">
          <small>由项目管理员补齐资料后，使用同一版本复核。</small>
          <button className="secondary" disabled={busy} onClick={confirm}>
            使用最新画像复核
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  )
}

function TestForm({ item, done }: { item: EvidenceRequest; done: () => void }) {
  const [detail, set] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function save(outcome: 'PASS' | 'FAIL') {
    wait(true)
    try {
      await request('evidence/' + item.taskId, {
        version: item.version,
        reviewId: item.reviewId,
        outcome,
        detail,
      })
      done()
    } catch (e) {
      fail(message(e))
      wait(false)
    }
  }
  return (
    <form className="panel review-form" onSubmit={(e) => e.preventDefault()}>
      <div className="section-title">
        <h3>{item.title}</h3>
        <code>#{item.taskId.slice(0, 8)}</code>
      </div>
      <p>{item.required.join('、')}</p>
      <small>变更指纹 {item.subject}</small>
      <label>
        验证说明
        <textarea
          aria-label="验证说明"
          placeholder="记录测试版本、步骤和观察到的结果"
          value={detail}
          onChange={(e) => set(e.target.value)}
          maxLength={500}
        />
      </label>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={busy || !detail.trim()}
          onClick={() => save('FAIL')}
        >
          发现问题
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !detail.trim()}
          onClick={() => save('PASS')}
        >
          确认兼容
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  )
}
export function TestQueue() {
  const [queue, set] = useState<EvidenceRequest[]>([])
  const [note, notify] = useState('')
  const [error, fail] = useState('')
  const refresh = () =>
    request<EvidenceRequest[]>('evidence')
      .then(set)
      .catch((e) => fail(message(e)))
  useEffect(() => {
    void refresh()
  }, [])
  return (
    <>
      <h1>测试补证</h1>
      <p className="subtext">请核对当前版本。登记结果后会重新评审，不会再次运行工作 Agent。</p>
      {error && <p className="error">{error}</p>}
      {note && (
        <p role="status" className="green">
          {note}
        </p>
      )}
      <div className="stack">
        {!queue.length && <p className="empty">暂无待验证的改动</p>}
        {queue.map((item) => (
          <TestForm
            key={item.reviewId}
            item={item}
            done={() => {
              notify('已登记验证结果')
              void refresh()
            }}
          />
        ))}
      </div>
    </>
  )
}
