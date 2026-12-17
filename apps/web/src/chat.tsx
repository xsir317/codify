import { useEffect, useRef, useState } from 'react'
import { ArrowUp, FileSearch, FolderGit2, History, Terminal } from 'lucide-react'
import { projectModes, type ProjectMode, type ThreadView } from '../../../packages/shared/src/threads.ts'
import type { SessionInfo, TaskView } from '../../../packages/shared/src/views.ts'
import { Timeline } from './detail.tsx'
import { Mark, Status, Modal, date, message, request } from './ui.tsx'
import './chat.css'

export const projects: Record<ProjectMode, string> = {
  activity: '普通活动页',
  brand: '联名活动页',
  pr: '活动页 · 仅交 PR',
}
const examples = ['库存为什么慢，先查别改']
const running = (run: TaskView) =>
  ['CREATED', 'REVIEWING', 'QUEUED', 'DISPATCHED', 'RUNNING', 'CHECKING', 'DELIVERING'].includes(
    run.status,
  )

function Run({ run }: { run: TaskView }) {
  return (
    <details className="run">
      <summary>
        <FileSearch size={16} />
        {run.title}
        <Status value={run.status} />
      </summary>
      <div className="stack">
        <div className="meta">
          <span>{run.workspaceMode === 'readonly' ? '只读' : '隔离修改'}</span>
          <span>{run.historyMode === 'full' ? '完整 Git 历史' : '授权快照 · 无历史'}</span>
          <span>
            基线 <code>{run.baseCommitSha.slice(0, 7)}</code>
          </span>
          <span>执行 {run.attemptCount} 次</span>
        </div>
        {run.diagnosis && (
          <div className="code">
            <div>
              {run.diagnosis.file} · 第 {run.diagnosis.line} 行
            </div>
            <pre>
              schedule(request, <b>{run.diagnosis.intervalMs}</b>)
              {run.diagnosis.commit && ' · ' + run.diagnosis.commit.slice(0, 7)}
            </pre>
          </div>
        )}
        <Timeline task={run} />
      </div>
    </details>
  )
}

function Messages({ thread }: { thread: ThreadView }) {
  const log = useRef<HTMLDivElement>(null)
  const last = thread.turns.at(-1)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [last?.clientMessageId, last?.answer])
  return (
    <div className="messages" ref={log} role="log" aria-label="对话记录" tabIndex={0}>
      {thread.turns.map((turn) => {
        const run = thread.runs.find((r) => r.id === turn.runId)
        return (
          <article className="exchange" key={turn.clientMessageId}>
            <div className="question">
              <small>你 · {date(turn.at)}</small>
              <p>{turn.text}</p>
            </div>
            <div className="answer">
              <b>
                <Mark />
                工作 Agent <small>模拟 OpenCode</small>
              </b>
              <p>{turn.answer}</p>
              {run && <Run run={run} />}
            </div>
          </article>
        )
      })}
    </div>
  )
}

type ChatProps = { id?: string; me: SessionInfo; open: (route: string) => void }
export function Chat({ id, me, open }: ChatProps) {
  const [thread, setThread] = useState<ThreadView>()
  const [project, select] = useState<ProjectMode>('activity')
  const [text, write] = useState('')
  const [busy, wait] = useState(false)
  const [confirm, ask] = useState<string>()
  const [linking, link] = useState(false)
  const [error, fail] = useState('')
  const [offline, disconnect] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<{ text: string; project: ProjectMode; clientMessageId: string }>(null)
  const path = 'threads/' + encodeURIComponent(id ?? '')
  const active = thread?.runs.find(running)
  const closed = thread?.status === 'CLOSED'
  async function finish(stop?: TaskView) {
    if (busy) return
    wait(true)
    fail('')
    try {
      if (stop) {
        await request('tasks/' + stop.id + '/cancel', {})
      } else if (confirm) {
        setThread(await request<ThreadView>(path + '/close', { version: confirm }))
        write('')
      }
    } catch (e) {
      fail(message(e))
    } finally {
      ask(undefined)
      wait(false)
    }
  }

  useEffect(() => {
    if (!id || busy) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      let delay = 2500
      try {
        const item = await request<ThreadView>(path, undefined, abort.signal)
        if (abort.signal.aborted) return
        setThread(item)
        disconnect('')
        if (item.runs.some(running)) delay = 650
      } catch (e) {
        if (abort.signal.aborted) return
        setThread(undefined)
        disconnect(message(e))
      }
      timer = setTimeout(load, delay)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [id, busy])
  async function send() {
    const value = text.trim()
    if (busy || !value || active) return
    const previous = pending.current
    const clientMessageId =
      previous && previous.text === value && previous.project === project
        ? previous.clientMessageId
        : crypto.randomUUID()
    pending.current = { clientMessageId, text: value, project }
    wait(true)
    fail('')
    try {
      const body = { clientMessageId, text: value }
      const result =
        thread && !linking
          ? await request<ThreadView>(path + '/messages', { ...body, version: thread.version })
          : await request<ThreadView>('threads', {
              ...body,
              project: thread?.project ?? project,
              sourceId: thread?.id,
            })
      pending.current = null
      write('')
      if (thread && !linking) setThread(result)
      else open('thread/' + result.id)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  if (id && !thread) return <p className={offline ? 'error' : 'loading'}>{offline || '正在读取对话…'}</p>
  return (
    <section className={thread ? 'chat' : 'new-chat'}>
      {!thread ? (
        <div className="welcome">
          <h1>今天想解决什么问题？</h1>
          <p className="subtext">直接提问或说明希望做的改动。模拟 OpenCode 仅支持活动页样本。</p>
          <label className="switch-project">
            <FolderGit2 size={16} />
            项目
            <select
              aria-label="选择项目"
              value={project}
              disabled={busy}
              onChange={(event) => select(event.target.value as ProjectMode)}
            >
              {projectModes.map((key) => (
                <option key={key} value={key}>
                  {projects[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <>
          <header className="chat-header">
            <div>
              <small>
                {projects[thread.project]} · #{thread.id.slice(0, 8)}
                {thread.sourceId && (
                  <>
                    {' '}
                    · <a href={'#thread/' + thread.sourceId}>查看原任务</a>
                  </>
                )}
              </small>
              <h1>
                <span title={thread.title}>{thread.title}</span>
                <span className={'badge ' + (closed ? 'muted' : 'purple')}>
                  {closed ? '已关闭' : '打开'}
                </span>
              </h1>
            </div>
            {!closed && (
              <button
                className="quiet"
                title={thread.closeReason}
                disabled={busy || !thread.canClose}
                onClick={() => ask(thread.version)}
              >
                关闭任务
              </button>
            )}
            {confirm && !closed && (
              <Modal title="关闭任务" close={() => ask(undefined)}>
                <p>
                  关闭「{thread.title}」后，这段对话只能回看。已生效的交付、交接记录和技术限制都会保留。
                </p>
                {text.trim() && <p>未发送的草稿会丢失。</p>}
                <div className="actions">
                  <button className="secondary" onClick={() => ask(undefined)}>
                    继续讨论
                  </button>
                  <button className="primary" disabled={busy} onClick={() => finish()}>
                    确认关闭
                  </button>
                </div>
              </Modal>
            )}
          </header>
          <Messages thread={thread} />
        </>
      )}
      <div className="composer">
        {closed && (
          <div className="thread-action">
            <small>
              {linking
                ? '首条消息将开启关联任务，重新核对权限与基线。'
                : '任务已关闭。需要继续时，可以关联新对话。'}
            </small>
            <button className="secondary" onClick={() => link(!linking)}>
              {linking ? '取消关联' : '关联新对话'}
            </button>
          </div>
        )}
        {!closed && thread?.closeReason && (
          <div className="thread-action">
            <small>{thread.closeReason}</small>
            {active && active.status !== 'DELIVERING' && (
              <button
                className="secondary"
                disabled={busy || active.stopping}
                onClick={() => finish(active)}
              >
                {active.stopping ? '正在停止' : '停止本轮'}
              </button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {(!closed || linking) && (
          <form
            className="editor"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <textarea
              aria-label="消息"
              ref={input}
              value={text}
              maxLength={1000}
              onChange={(e) => write(e.target.value)}
              readOnly={busy}
              placeholder={thread ? '继续讨论或安排下一步…' : '例如，活动页的库存为什么更新得慢？'}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229
                ) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <div className="editor-bottom">
              <div className="engine">
                <Terminal size={16} />
                <b>OpenCode</b>
                <span>模拟</span>
              </div>
              <small>{active ? '本轮结束后可以发送' : 'Shift + Enter 换行'}</small>
              <button className="primary" aria-label="发送" disabled={!!active || busy || !text.trim()}>
                {busy ? '发送中' : '发送'}
                <ArrowUp size={16} />
              </button>
            </div>
          </form>
        )}
        {!thread && (
          <>
            <div className="scope-bar">
              <History size={15} />
              {me.scope.historyMode === 'full' ? '完整 Git 历史' : '授权快照 · 不含原仓库历史'}
              <span className="dot" />
              {me.write.length ? '可在获准范围内修改' : '只读权限'}
            </div>
            <div className="examples">
              <small>试试这样问</small>
              {examples.map((example) => (
                <button
                  key={example}
                  disabled={busy}
                  onClick={() => {
                    write(example)
                    input.current?.focus()
                  }}
                >
                  {example}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  )
}
