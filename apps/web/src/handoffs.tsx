import { useEffect, useState } from 'react'
import { Inbox } from 'lucide-react'
import type { Handoff } from '../../../packages/shared/src/model.ts'
import type { HandoffItem } from '../../../packages/shared/src/views.ts'
import { request, message, Modal, date, Status } from './ui.tsx'

const labels = {
  DRAFT: '草稿未发送',
  SENT: '等待 Alice 接手',
  ACCEPTED: 'Alice 已接手',
  DECLINED: '已退回',
  WITHDRAWN: '已撤回',
  DONE: '交接完成',
}
function label(status: Handoff['status'], archived: boolean) {
  return archived && status === 'SENT' ? '已发送，未接手' : labels[status]
}
export function Proposal({
  value: h,
  readOnly = false,
}: {
  value: Omit<Handoff, 'childId'>
  readOnly?: boolean
}) {
  const [text, write] = useState(h.proposal)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [confirm, show] = useState<'SEND' | 'WITHDRAW'>()
  const changed = text.trim() !== h.proposal
  const draft = h.status === 'DRAFT'
  async function act(action: 'SEND' | 'WITHDRAW' | 'EDIT') {
    wait(true)
    fail('')
    try {
      const url = 'handoffs/' + h.id
      if (action === 'EDIT')
        await request(url, { proposal: text, version: h.version }, undefined, 'PATCH')
      else await request(url + '/actions', { action, version: h.version })
      show(undefined)
    } catch (e) {
      show(undefined)
      fail(message(e))
      wait(false)
    }
  }
  return (
    <section className="panel review-form">
      <h3>计价需求 · {label(h.status, readOnly)}</h3>
      {draft && !readOnly ? (
        <>
          <p>建议由 Alice 接手。确认页面范围不会发送计价需求。</p>
          <label>
            交接说明
            <textarea maxLength={500} value={text} onChange={(e) => write(e.target.value)} />
          </label>
          <small>仅发送保存后的说明和你的姓名。请勿填写受限代码、数据或凭据。</small>
        </>
      ) : (
        <>
          <p>{h.proposal}</p>
          {h.sentAt && <small>已于 {date(h.sentAt)} 发送给 Alice · 可在「协作请求」查看进度。</small>}
          {h.feedback && (
            <>
              <h4>Alice 的反馈</h4>
              <p>{h.feedback}</p>
            </>
          )}
          {h.reference && <small>外部处理记录 · {h.reference}（人工登记）</small>}
        </>
      )}
      {!readOnly && (draft || h.status === 'SENT') && (
        <div className="actions">
          <button className="quiet" disabled={busy} onClick={() => show('WITHDRAW')}>
            {draft ? '放弃草稿' : '撤回请求'}
          </button>
          {draft && (
            <>
              <button
                className="secondary"
                disabled={busy || !changed || !text.trim()}
                onClick={() => act('EDIT')}
              >
                保存草稿
              </button>
              <button className="primary" disabled={busy || changed} onClick={() => show('SEND')}>
                核对并发送
              </button>
            </>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!readOnly && confirm && (
        <Modal
          title={confirm === 'SEND' ? '发给 Alice · 计价模块' : '撤回交接'}
          close={() => show(undefined)}
        >
          <p>{h.proposal}</p>
          <small>
            {confirm === 'SEND'
              ? '对方将看到你的姓名和以上说明，接手前不会执行。'
              : '仅撤回本次交接，页面任务按原进度继续。'}
          </small>
          <div className="actions">
            <button className="secondary" onClick={() => show(undefined)}>
              返回
            </button>
            <button className="primary" disabled={busy} onClick={() => act(confirm)}>
              {confirm === 'SEND' ? '确认发送' : '确认撤回'}
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}

const responses = {
  ACCEPT: '新建关联任务',
  DECLINE: '确认退回',
  EXTERNAL: '登记外部结果',
  FINISH: '确认反馈',
}
function Card({
  item,
  open,
  refresh,
}: {
  item: HandoffItem
  open: (id: string) => void
  refresh: () => void
}) {
  const [action, select] = useState<keyof typeof responses>()
  const [text, write] = useState('')
  const [reference, record] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  function close() {
    select(undefined)
    write('')
    record('')
    fail('')
  }
  const accept = action === 'ACCEPT'
  const external = action === 'EXTERNAL'
  const respond = !item.mine && !item.archived
  async function submit() {
    wait(true)
    try {
      const answer = await request<Handoff>('handoffs/' + item.id + '/actions', {
        action,
        version: item.version,
        ...(accept ? { instruction: text } : { feedback: text }),
        ...(external ? { reference } : {}),
      })
      close()
      if (accept && answer.childId) open(answer.childId)
      else refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="panel review-form">
      <div className="section-title">
        <h3>计价需求</h3>
        <span className="count">{label(item.status, item.archived)}</span>
        <small>#{item.id.slice(0, 8)}</small>
      </div>
      <p>{item.proposal}</p>
      <small>
        {item.requester} → Alice · {item.sentAt ? date(item.sentAt) : '仅自己可见'}
      </small>
      {item.archived && (
        <p>
          原对话已关闭，交接记录仅供查看。
          {item.status === 'ACCEPTED' && '已接手的关联任务可继续处理。'}
        </p>
      )}
      {item.progress && (
        <div className="facts">
          关联任务 <Status value={item.progress} />
        </div>
      )}
      {item.feedback && <p>{item.feedback}</p>}
      {item.reference && <small>外部记录 · {item.reference}（人工登记）</small>}
      <div className="actions">
        {item.threadId ? (
          <a href={'#thread/' + item.threadId}>查看原对话</a>
        ) : (
          item.parentId && (
            <button className="secondary" onClick={() => open(item.parentId!)}>
              查看原任务
            </button>
          )
        )}
        {item.childId && (
          <button className="secondary" onClick={() => open(item.childId!)}>
            查看关联任务
          </button>
        )}
        {respond && item.status === 'SENT' && (
          <>
            <button className="quiet" onClick={() => select('DECLINE')}>
              退回
            </button>
            <button className="secondary" onClick={() => select('EXTERNAL')}>
              已有外部结果
            </button>
            <button className="primary" onClick={() => select('ACCEPT')}>
              接手
            </button>
          </>
        )}
        {respond && item.status === 'ACCEPTED' && (
          <button
            className="primary"
            disabled={
              !item.progress ||
              !['READY', 'COMPLETED', 'BLOCKED', 'FAILED', 'CANCELLED'].includes(item.progress)
            }
            onClick={() => select('FINISH')}
          >
            反馈结果
          </button>
        )}
      </div>
      {respond && action && (
        <Modal title={accept ? '接手计价需求' : responses[action]} close={close}>
          <p>{item.proposal}</p>
          <small>
            {accept
              ? '使用你自己的权限和目标创建新任务，模拟操作为八折改七五折。'
              : '反馈将展示给发起人，请勿填写受限信息。反馈不会改变原任务或交付代码。'}
          </small>
          {external && (
            <label>
              外部工单号
              <input
                maxLength={80}
                placeholder="例如 CHG-123"
                value={reference}
                onChange={(e) => record(e.target.value)}
              />
            </label>
          )}
          <label>
            {accept ? '我的执行目标' : '反馈给发起人'}
            <textarea
              maxLength={accept ? 1000 : 500}
              value={text}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button className="secondary" onClick={close}>
              返回
            </button>
            <button
              className="primary"
              onClick={submit}
              disabled={
                busy ||
                !text.trim() ||
                (external && !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{1,79}$/.test(reference.trim()))
              }
            >
              {responses[action]}
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
export function Collaboration({ open }: { open: (id: string) => void }) {
  const [items, show] = useState<HandoffItem[]>([])
  const [mine, select] = useState(false)
  const [error, fail] = useState('')
  const [tick, reload] = useState(0)
  const refresh = () => reload((n) => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        show(await request<HandoffItem[]>('handoffs', undefined, controller.signal))
        fail('')
      } catch (e) {
        if (!controller.signal.aborted) {
          show([])
          fail(message(e))
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(read, 4000)
    }
    void read()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [tick])
  const shown = items.filter((i) => i.mine === mine)
  return (
    <>
      <div className="section-title">
        <h1>协作请求</h1>
        <button className="quiet more" onClick={refresh}>
          刷新
        </button>
      </div>
      <p className="subtext">接手后以自己的身份处理。反馈结果与原任务各自独立。</p>
      <div className="filter">
        <button aria-pressed={!mine} onClick={() => select(false)}>
          我收到的 · {items.filter((i) => !i.mine).length}
        </button>
        <button aria-pressed={mine} onClick={() => select(true)}>
          我发起的 · {items.filter((i) => i.mine).length}
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!shown.length && (
        <div className="empty">
          <Inbox size={20} />
          暂无协作请求
        </div>
      )}
      <div className="stack">
        {shown.map((item) => (
          <Card key={item.id + item.version} item={item} open={open} refresh={refresh} />
        ))}
      </div>
    </>
  )
}
