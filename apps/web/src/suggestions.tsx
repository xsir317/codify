import { useEffect, useState } from 'react'
import { issues, type Suggestion } from '../../../packages/shared/src/suggestions.ts'
import { date, message, request } from './ui.tsx'

const path = 'admin/environment-suggestions'
const labels = { open: '待处理', resolved: '已处理', dismissed: '暂不处理' }

export function Suggestions() {
  const [items, setItems] = useState<Suggestion[]>()
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError('')
    request<Suggestion[]>(path, undefined, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) setItems(rows)
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setItems(undefined)
          setError(message(e))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [revision])
  async function mark(item: Suggestion, disposition: 'dismissed' | 'resolved') {
    setBusy(true)
    setError('')
    try {
      setItems(await request<Suggestion[]>(path, { ...item, disposition }))
    } catch (e) {
      setItems(undefined)
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel stack">
      <div className="section-title">
        <h3>环境与依赖建议</h3>
        <button className="quiet more" disabled={busy} onClick={() => refresh((x) => x + 1)}>
          刷新建议
        </button>
      </div>
      <small>按环境版本汇总模拟 Agent 的反馈。处理标记不会修改项目或放行任务。</small>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {items?.length === 0 && <p className="subtext">暂无建议。可在对话中试试「检查开发环境」。</p>}
      {items?.map((item) => (
        <article className="stack" key={item.environmentVersion + '/' + item.issue}>
          <div className="section-title">
            <b>{issues[item.issue].title}</b>
            <span className="count">{labels[item.disposition]}</span>
          </div>
          <small>
            环境 V{item.environmentVersion} · {item.count} 个任务 · 最近上报 {date(item.seenAt)}
          </small>
          <p>{issues[item.issue].detail}</p>
          {item.disposition === 'open' && (
            <div className="actions">
              <button className="quiet" disabled={busy} onClick={() => mark(item, 'dismissed')}>
                暂不处理
              </button>
              <button className="secondary" disabled={busy} onClick={() => mark(item, 'resolved')}>
                标记已处理
              </button>
            </div>
          )}
        </article>
      ))}
    </section>
  )
}
