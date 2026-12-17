import { Changes } from './patch.tsx'
import { useState } from 'react'
import { titles, type TaskView } from '../../../packages/shared/src/views.ts'
import { request, message, date } from './ui.tsx'

export function Respond({ task, appealOnly }: { task: TaskView; appealOnly: boolean }) {
  const [selected, choose] = useState(false)
  const appeal = appealOnly || selected
  const [kind, select] = useState('')
  const [instruction, write] = useState('')
  const [evidence, attach] = useState('')
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function submit() {
    wait(true)
    fail('')
    try {
      const path = 'tasks/' + task.id + (appeal ? '/reconsider' : '/revisions')
      await request(path, {
        parentRevisionId: task.revisionId,
        version: task.version,
        ...(appeal ? { evidence } : { kind, instruction }),
      })
    } catch (e) {
      fail(message(e))
      wait(false)
    }
  }
  const execute = task.reviews.at(-1)?.action === 'EXECUTE'
  return (
    <section className="panel review-form">
      {appealOnly ? (
        <h3>保留原方案，申请复核</h3>
      ) : (
        <>
          <h3>由你决定下一步</h3>
          <p>可以暂不处理，或放弃本轮。修订后，{execute ? '执行' : '交付'}前仍需技术负责人确认。</p>
          <div className="filter">
            <button aria-pressed={!appeal} onClick={() => choose(false)}>
              修改方案
            </button>
            <button aria-pressed={appeal} onClick={() => choose(true)}>
              保留原方案，申请复核
            </button>
          </div>
        </>
      )}
      {appeal ? (
        <label>
          补充说明或证据
          <textarea
            value={evidence}
            onChange={(e) => attach(e.target.value)}
            maxLength={1000}
            placeholder="说明新增依据和核对方式。仅供复核，不会下发给工作 Agent。"
          />
        </label>
      ) : (
        <>
          <label>
            修订方案
            <select aria-label="修订方案" value={kind} onChange={(e) => select(e.target.value)}>
              <option value="">选择要执行的样本操作</option>
              {(['cache', 'local', 'regional', 'global', 'realtime', 'compat', 'poll'] as const).map(
                (k) => (
                  <option key={k} value={k}>
                    {titles[k]}
                  </option>
                ),
              )}
            </select>
          </label>
          <label>
            我的修订说明
            <textarea
              value={instruction}
              onChange={(e) => write(e.target.value)}
              maxLength={1000}
              placeholder="写下你决定采用的做法，也可以另拟方案。"
            />
          </label>
        </>
      )}
      <div className="actions">
        <small>{appeal ? '不创建新版本，不派单' : '创建新版本，保留当前版本与预警'}</small>
        <button
          className="primary"
          disabled={busy || (appeal ? !evidence.trim() : !kind || !instruction.trim())}
          onClick={submit}
        >
          {appeal ? '提交复核申请' : '提交修订'}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
export function Previous({ task }: { task: TaskView }) {
  if (!task.history.length) return null
  return (
    <details className="panel prior">
      <summary>过往版本 · {task.history.length}</summary>
      {task.history.map((v, index) => (
        <div key={v.id}>
          <p>
            第 {index + 1} 版 · {v.title}
          </p>
          <small>
            {date(v.createdAt)} · 执行 {v.attemptCount} 次
          </small>
          <p>{v.instruction}</p>
          {v.patch && <Changes patch={v.patch} />}
          {task.reviews
            .filter((r) => r.revisionId === v.id)
            .map((r) => (
              <p key={r.id}>
                {r.stage === 'PLAN' ? '方案' : '变更'} · {r.summary}
              </p>
            ))}
        </div>
      ))}
    </details>
  )
}
