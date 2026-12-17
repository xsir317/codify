import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  FileSearch,
  FolderGit2,
  History,
  Terminal,
  GitCompareArrows,
  ChevronDown,
} from 'lucide-react'
import { projectModes, type ProjectMode, type ThreadView } from '../../../packages/shared/src/threads.ts'
import type { SessionInfo, TaskView } from '../../../packages/shared/src/views.ts'
import { TaskReview, Timeline } from './detail.tsx'
import { DeliveryPanel } from './delivery.tsx'
import { Share, PatchPanel } from './patch.tsx'
import { Versions, VersionDialog, type Inspect } from './versions.tsx'
import { Environment, NextStep, Receipt, useRelease } from './releases.tsx'
import type { ReleaseRecord } from '../../../packages/shared/src/releases.ts'
import { Mark, Status, Modal, date, message, request } from './ui.tsx'
import './chat.css'

export const projects: Record<ProjectMode, string> = {
  activity: '普通活动页',
  brand: '联名活动页',
  pr: '活动页 · 仅交 PR',
}
const examples = ['库存为什么慢，先查别改', '只加上次更新时间，别改频率', '修改按钮样式']
const running = (run: TaskView) =>
  ['CREATED', 'REVIEWING', 'QUEUED', 'DISPATCHED', 'RUNNING', 'CHECKING', 'DELIVERING'].includes(
    run.status,
  )

function needsResponse(run: TaskView) {
  return ['PAUSED', 'AWAITING_REVISION', 'WAITING_EVIDENCE', 'AWAITING_SCOPE'].includes(run.status)
}
function Run({ run, thread, inspect }: { run: TaskView; thread: ThreadView; inspect: Inspect }) {
  const versions = thread.candidates.filter((c) => c.runId === run.id)
  const readOnly = thread.status === 'CLOSED'
  const reply = needsResponse(run) || !!run.handoff || !!run.advice.length
  return (
    <div className="run-card" id={'run-' + run.id}>
      <div className="run-strip">
        <details className="run">
          <summary>
            <FileSearch size={16} />
            {run.title}
            <Status value={run.status} />
          </summary>
          <div className="stack">
            <div className="meta">
              <code>#{run.id.slice(0, 8)}</code>
              <span>{run.workspaceMode === 'readonly' ? '只读' : '隔离修改'}</span>
              <span>{run.historyMode === 'full' ? '完整 Git 历史' : '授权快照 · 无历史'}</span>
              <span>
                基线 <code>{run.baseCommitSha.slice(0, 7)}</code>
              </span>
              <span>执行 {run.attemptCount} 次</span>
            </div>
            {run.access && <p>{run.access.reason}</p>}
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
            {!readOnly && (run.canObserve || run.observing) && <Share task={run} />}
            {!reply && <TaskReview task={run} readOnly={readOnly} />}
            <Timeline task={run} />
          </div>
        </details>
        {versions.map((v) => (
          <button className="inspect" disabled={!v.patch} key={v.id} onClick={() => inspect(v.id)}>
            <GitCompareArrows size={16} />
            查看 V{v.number} 差异
          </button>
        ))}
      </div>
      {reply && (
        <div className="stack">
          <TaskReview task={run} readOnly={readOnly} />
        </div>
      )}
      {run.status === 'FAILED' && run.patch && <PatchPanel task={run} patch={run.patch} />}
      {run.delivery && <DeliveryPanel task={run} readOnly={readOnly} />}
    </div>
  )
}

function Messages({
  thread,
  inspect,
  receipts,
}: {
  thread: ThreadView
  inspect: Inspect
  receipts?: ReleaseRecord[]
}) {
  const log = useRef<HTMLDivElement>(null)
  const last = thread.turns.at(-1)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [last?.clientMessageId, last?.answer, receipts?.length])
  return (
    <div className="messages" ref={log} role="log" aria-label="对话记录" tabIndex={0}>
      {thread.turns.map((turn, index) => {
        const run = thread.runs.find((r) => r.id === turn.runId)
        const until = thread.turns[index + 1]?.at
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
              {run && <Run run={run} thread={thread} inspect={inspect} />}
              {receipts
                ?.filter((item) => item.at >= turn.at && (!until || item.at < until))
                .map((item) => (
                  <Receipt item={item} key={item.id} />
                ))}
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
  const [selected, inspect] = useState<string>()
  const [expanded, expand] = useState(false)
  const [prIntent, confirmPR] = useState<string>()
  const [error, fail] = useState('')
  const [offline, disconnect] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<{ text: string; project: ProjectMode; clientMessageId: string }>(null)
  const path = 'threads/' + encodeURIComponent(id ?? '')
  const active = thread?.runs.find(running)
  const closed = thread?.status === 'CLOSED'
  const candidate = thread?.candidates.at(-1)
  const version = thread?.candidates.find((c) => c.id === selected)
  const draft = thread?.runs.find((r) => r.id === candidate?.runId)
  const waiting = thread?.runs.findLast(needsResponse)
  const flow = useRelease(thread, busy)
  const locked = busy || !!flow.busy
  const canClose = !locked && !!thread?.canClose && flow.view?.progress !== '待核对'
  async function recheck(candidateId: string) {
    if (!thread || locked) return
    wait(true)
    fail('')
    try {
      setThread(
        await request<ThreadView>(path + '/recheck', {
          version: thread.version,
          candidateId,
        }),
      )
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  async function finish(stop?: TaskView) {
    if (locked || (!stop && !canClose)) return
    wait(true)
    fail('')
    try {
      if (stop) {
        await request('tasks/' + stop.id + '/cancel', {
          revisionId: stop.revisionId,
          version: stop.version,
        })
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
    if (locked || !value || active) return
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
      if (thread && !linking) {
        setThread(result)
        expand(false)
        flow.onMessage(result, clientMessageId)
        const turn = result.turns.find((t) => t.clientMessageId === clientMessageId)
        confirmPR(
          turn?.intent === 'PR' && result.candidates.at(-1)?.id === candidate?.id
            ? clientMessageId
            : undefined,
        )
      } else open('thread/' + result.id)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  if (id && !thread) return <p className={offline ? 'error' : 'loading'}>{offline || '正在读取对话…'}</p>
  return (
    <section className={thread ? (candidate ? 'chat has-results' : 'chat') : 'new-chat'}>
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
                disabled={!canClose}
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
                  <button className="primary" disabled={!canClose} onClick={() => finish()}>
                    确认关闭
                  </button>
                </div>
              </Modal>
            )}
          </header>
          <Messages thread={thread} inspect={inspect} receipts={flow.view?.history} />
          {candidate && (
            <div className="results" data-expanded={expanded}>
              <button
                className="result-toggle"
                onClick={() => expand(!expanded)}
                aria-expanded={expanded}
              >
                <GitCompareArrows size={16} />
                <span>
                  草稿 V{candidate.number} ·{' '}
                  {thread.project === 'pr' ? (
                    '版本与检查'
                  ) : flow.view ? (
                    <>
                      测试{' '}
                      {flow.view.test.number
                        ? 'V' + flow.view.test.number
                        : flow.view.test.other
                          ? '已占用'
                          : '—'}{' '}
                      · 线上{' '}
                      {flow.view.live.number
                        ? 'V' + flow.view.live.number
                        : flow.view.live.other
                          ? '已占用'
                          : '—'}{' '}
                      · 模拟
                    </>
                  ) : (
                    '版本与环境 · 模拟'
                  )}
                </span>
                <ChevronDown size={16} />
              </button>
              <section className="result-body">
                <Versions thread={thread} inspect={inspect}>
                  <Environment flow={flow} thread={thread} recheck={recheck} />
                </Versions>
              </section>
            </div>
          )}
          {version && (
            <VersionDialog
              key={version.id}
              candidate={version}
              run={thread.runs.find((r) => r.id === version.runId)!}
              close={() => inspect(undefined)}
            />
          )}
        </>
      )}
      <div className="composer">
        {!closed && thread && candidate && thread.project !== 'pr' && !active && (
          <NextStep
            thread={thread}
            project={projects[thread.project]}
            flow={flow}
            disabled={locked}
            recheck={draft?.recheckDelivery ? () => recheck(candidate.id) : undefined}
          />
        )}
        {!closed && waiting && (
          <div className="thread-action pending">
            <button
              className="quiet"
              onClick={() =>
                document.getElementById('run-' + waiting.id)?.scrollIntoView({ block: 'start' })
              }
            >
              <Status value={waiting.status} /> 查看依据
            </button>
            <button
              className="quiet"
              disabled={busy || waiting.stopping}
              onClick={() => finish(waiting)}
            >
              放弃本轮
            </button>
          </div>
        )}
        {!closed && thread?.project === 'pr' && candidate && draft?.deliveryPlan && (
          <DeliveryPanel
            key={candidate.id}
            task={draft}
            candidate={candidate.number}
            intent={prIntent}
          />
        )}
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
              <button
                className="primary"
                aria-label="发送"
                disabled={!!active || locked || !text.trim()}
              >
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
              {project !== 'pr' && !me.mock?.publish && (
                <span>完整体验模拟提测、发布和回滚请切换为米娅。</span>
              )}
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
