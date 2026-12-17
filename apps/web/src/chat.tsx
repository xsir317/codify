import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  FileSearch,
  FolderGit2,
  History,
  Terminal,
  GitCompareArrows,
  GitBranch,
  ChevronDown,
  Clock3,
} from 'lucide-react'
import {
  projectModes,
  type ProjectMode,
  type ThreadSummary,
  type ThreadView,
} from '../../../packages/shared/src/threads.ts'
import type { SessionInfo, TaskView } from '../../../packages/shared/src/views.ts'
import { supportsAction } from '../../../packages/shared/src/agent-workbench.ts'
import { TaskReview, Timeline } from './detail.tsx'
import { DeliveryPanel } from './delivery.tsx'
import { Share, PatchPanel } from './patch.tsx'
import { Versions, VersionDialog, type Inspect } from './versions.tsx'
import { Environment, NextStep, Receipt, useRelease } from './releases.tsx'
import type { ReleaseRecord } from '../../../packages/shared/src/releases.ts'
import { answerLabel, draftAfterAction, editorDelivery, retryId } from './agent-editor.ts'
import { AgentControls, DraftMaterials, useAgentInput } from './agent-composer.tsx'
import {
  AgentActivity,
  AgentDuringRun,
  AgentDetails,
  AgentFiles,
  currentAgent,
  type AgentAction,
} from './agent-feedback.tsx'
import { Mark, Status, Modal, date, message, request } from './ui.tsx'
import './chat.css'
import './agent-chat.css'

export const projects: Record<ProjectMode, string> = {
  activity: '普通活动页',
  brand: '联名活动页',
  pr: '活动页 · 仅交 PR',
}
export function SessionNotice({ thread }: { thread: ThreadSummary }) {
  const { session } = thread
  if (!session || thread.status !== 'OPEN') return null
  if (session.status === 'EXPIRED') return <small className="amber">工作会话已过期</small>
  if (!session.expiring) return null
  const expiry = new Date(session.expiresAt).toLocaleString('zh-CN', {
    dateStyle: 'long',
    timeStyle: 'short',
  })
  return <small className="amber">工作会话预计 {expiry} 过期</small>
}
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
  const review = (
    <TaskReview task={run} readOnly={readOnly} sessionExpired={thread.session?.status === 'EXPIRED'} />
  )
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
            {!reply && review}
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
      {reply && <div className="stack">{review}</div>}
      {run.status === 'FAILED' && run.patch && <PatchPanel task={run} patch={run.patch} />}
      {run.delivery && <DeliveryPanel task={run} readOnly={readOnly} />}
    </div>
  )
}

function Messages({
  thread,
  inspect,
  receipts,
  choose,
  act,
  disabled,
}: {
  thread: ThreadView
  inspect: Inspect
  receipts?: ReleaseRecord[]
  choose: (label: string) => void
  act?: AgentAction
  disabled: boolean
}) {
  const log = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const last = thread.turns.at(-1)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [last?.clientMessageId, receipts?.length])
  // Expiry changes the composer height. Keep the last reply visible unless
  // the reader has scrolled back to an earlier message.
  useLayoutEffect(() => {
    if (atEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [
    last?.answer,
    last?.agent?.status,
    last?.agent?.progress,
    last?.agent?.queued?.id,
    last?.agent?.supplements?.length,
    thread.session?.expiring,
    thread.session?.status,
  ])
  return (
    <div
      className="messages"
      ref={log}
      role="log"
      aria-label="对话记录"
      tabIndex={0}
      onScroll={({ currentTarget: box }) => {
        atEnd.current = box.scrollHeight - box.clientHeight - box.scrollTop < 2
      }}
    >
      {thread.turns.map((turn, index) => {
        const run = thread.runs.find((r) => r.id === turn.runId)
        const [author, mode] = answerLabel(turn.agent, !!run)
        const until = thread.turns[index + 1]?.at
        return (
          <article className="exchange" key={turn.clientMessageId}>
            <div className="question">
              <small>你 · {date(turn.at)}</small>
              {!!turn.agent?.files?.length && <AgentFiles files={turn.agent.files} />}
              <p>{turn.text}</p>
            </div>
            <div className="answer">
              <b>
                <Mark />
                {author} <small>{mode}</small>
              </b>
              {turn.answer && turn.answer !== turn.agent?.question?.text && <p>{turn.answer}</p>}
              {turn.agent && <AgentDetails agent={turn.agent} options={thread.agent} onAnswer={act} />}
              {thread.conflict?.messageId === turn.clientMessageId && (
                <div className="merge-options" role="group" aria-label="处理合并冲突">
                  {thread.conflict.selectable ? (
                    ['冲突处保留本任务方案', '冲突处采用主干方案'].map((label) => (
                      <button
                        key={label}
                        type="button"
                        className="secondary"
                        disabled={disabled}
                        onClick={() => choose(label)}
                      >
                        {label}
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      onClick={() => choose('同步主干')}
                    >
                      重新核对主干
                    </button>
                  )}
                  <button
                    type="button"
                    className="quiet"
                    disabled={disabled}
                    onClick={() => choose('暂缓合并')}
                  >
                    暂缓合并
                  </button>
                </div>
              )}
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
  const [snapshot, setThread] = useState<ThreadView>()
  const [project, select] = useState<ProjectMode>('activity')
  const [text, write] = useState('')
  const [busy, wait] = useState(false)
  const [confirm, ask] = useState<string>()
  const [linking, link] = useState(false)
  const [selected, inspect] = useState<string>()
  const [expanded, expand] = useState(false)
  const [showMain, setShowMain] = useState(false)
  const [prIntent, confirmPR] = useState<string>()
  const [error, fail] = useState('')
  const [offline, disconnect] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef<ReturnType<typeof retryId>>(undefined)
  const operation = useRef<ReturnType<typeof retryId>>(undefined)
  const path = 'threads/' + encodeURIComponent(id ?? '')
  const thread = linking ? undefined : snapshot
  const active = thread?.runs.find(running)
  const working = currentAgent(thread)
  const inProgress = !!active || !!working
  const materials = useAgentInput(!id || linking, thread?.agent, fail)
  const [draftFor, setDraftFor] = useState<string>()
  const delivery = editorDelivery(
    materials.options,
    snapshot?.project ?? project,
    draftFor,
    linking && snapshot?.session?.status === 'EXPIRED',
    text,
  )
  const external = materials.options?.external
  const workbench = materials.options?.workbench
  const examples = workbench?.examples ?? []
  const capabilities = thread?.agent?.capabilities
  const duringRun =
    working?.status === 'running' && (capabilities?.steer || (capabilities?.queue && !working.queued))
  const sendBlocked = materials.blocked || !!delivery.reason || delivery.confirm
  useEffect(() => {
    if (!text.trim()) setDraftFor(undefined)
    else if (draftFor === undefined) setDraftFor(delivery.destination)
  }, [text, draftFor, delivery.destination])
  const closed = thread?.status === 'CLOSED'
  const expired = !closed && thread?.session?.status === 'EXPIRED'
  const candidate = thread?.integrated ? undefined : thread?.candidates.at(-1)
  const version = thread?.candidates.find((c) => c.id === selected)
  const draft = thread?.runs.find((r) => r.id === candidate?.runId)
  const waiting = thread?.runs.findLast(needsResponse)
  const flow = useRelease(thread, busy)
  const locked = busy || !!flow.busy
  const canClose = !locked && !!thread?.canClose && flow.view?.progress !== '待核对'
  function toggleLink() {
    if (locked) return
    pending.current = undefined
    materials.clear()
    write('')
    fail('')
    link(!linking)
  }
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
        materials.clear()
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
        if (currentAgent(item)?.status === 'running') delay = 450
        else if (item.runs.some(running)) delay = 650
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
  async function send(action?: string) {
    const value = action ?? text.trim()
    if (locked || !value || inProgress || closed || expired || (!action && sendBlocked)) return
    wait(true)
    fail('')
    try {
      // Controls such as main synchronization must not submit the user's draft.
      const extras = action ? {} : { ...delivery.payload, ...(await materials.prepare()) }
      const intent = retryId(pending.current, {
        project: snapshot?.project ?? project,
        source: snapshot?.id,
        action,
        text: value,
        ...extras,
      })
      pending.current = intent
      const clientMessageId = intent.id
      const body = { clientMessageId, text: value, ...extras }
      const result = thread
        ? await request<ThreadView>(path + '/messages', { ...body, version: thread.version })
        : await request<ThreadView>('threads', {
            ...body,
            project: snapshot?.project ?? project,
            sourceId: snapshot?.id,
          })
      pending.current = undefined
      if (!action) {
        write('')
        materials.clear()
      }
      if (thread) {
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
  const act: AgentAction = async (agent, action) => {
    if (!thread || !working || working.requestId !== agent.requestId || locked || expired || closed)
      return
    if (!supportsAction(capabilities, action.action)) return
    if (
      (action.action === 'steer' || action.action === 'queue') &&
      (sendBlocked || materials.files.length)
    )
      return
    const body = { requestId: agent.requestId, ...action }
    const retry = retryId(operation.current, body)
    operation.current = retry
    wait(true)
    fail('')
    try {
      const updated = await request<ThreadView>(path + '/agent-actions', {
        ...body,
        operationId: retry.id,
        version: thread.version,
      })
      operation.current = undefined
      setThread(updated)
      write(draftAfterAction(action.action, text, agent.queued?.text))
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  if (id && !snapshot)
    return <p className={offline ? 'error' : 'loading'}>{offline || '正在读取对话…'}</p>
  const closeButton = thread && !closed && (
    <button
      className={expired ? 'secondary' : 'quiet'}
      title={thread.closeReason}
      disabled={!canClose}
      onClick={() => ask(thread.version)}
    >
      关闭任务
    </button>
  )
  return (
    <section className={thread ? (candidate ? 'chat has-results' : 'chat') : 'new-chat'}>
      {linking && snapshot ? (
        <div className="welcome">
          <div className="thread-action">
            <small>
              {projects[snapshot.project]} ·{' '}
              <a href={'#thread/' + snapshot.id} target="_blank" rel="noopener">
                查看原任务
              </a>
            </small>
            <button className="quiet" disabled={busy} onClick={toggleLink}>
              取消关联
            </button>
          </div>
          <h1>新开关联对话</h1>
          <p className="subtext">
            请重新说明需求。发送首条消息后，系统会创建新任务，重新核对权限、基线和原有限制。
            {workbench?.freshMain &&
              snapshot.session?.status === 'EXPIRED' &&
              '开发将从最新的 main 开始。'}
          </p>
        </div>
      ) : !thread ? (
        <div className="welcome">
          <h1>今天想解决什么问题？</h1>
          <p className="subtext">
            {!materials.options
              ? '正在读取工作 AI 配置…'
              : (workbench?.welcome ?? '直接提问或描述改动。')}
          </p>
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
            {!expired && !closed && (
              <div className="work-controls">
                {workbench?.mainEnvironment && (
                  <button
                    type="button"
                    className="quiet main-action"
                    onClick={() => setShowMain(true)}
                    aria-label="主干与环境"
                    title="主干与环境"
                    disabled={locked}
                  >
                    <GitBranch size={16} /> <span>主干与环境</span>
                  </button>
                )}
                {closeButton}
              </div>
            )}
            {workbench?.mainEnvironment && showMain && !closed && !expired && (
              <Modal title="主干与环境" close={() => setShowMain(false)}>
                <div className="main-info">
                  <small>
                    当前基线 <code>{thread.baseline?.slice(0, 8)}</code> · 项目配置 v
                    {thread.setup?.version} · 开发环境 v{thread.setup?.environmentVersion}
                  </small>
                  <h3>项目操作指引</h3>
                  <p>{thread.setup?.guide}</p>
                  <h3>同步到当前任务</h3>
                  <p>
                    同步会保留你的改动，并按项目配置验证依赖。发现冲突时保留原版本。交付内容发生变化后需要重新提测。
                  </p>
                  <small>{thread.closeReason || '本机 Git 仓库 · 依赖安装使用模拟环境'}</small>
                  <div className="actions">
                    {['查看主干变化', '同步主干'].map((label, i) => (
                      <button
                        key={label}
                        className={i ? 'primary' : 'secondary'}
                        disabled={locked || inProgress || (!!i && !!(waiting || thread.closeReason))}
                        onClick={() => {
                          setShowMain(false)
                          void send(label)
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </Modal>
            )}
            {confirm && !closed && (
              <Modal title="关闭任务" close={() => ask(undefined)}>
                <p>
                  关闭「{thread.title}」后，这段对话只能回看。已生效的交付、交接记录和技术限制都会保留。
                </p>
                {(!!text.trim() || !!materials.files.length) && <p>未发送的草稿会丢失。</p>}
                <div className="actions">
                  <button className="secondary" onClick={() => ask(undefined)}>
                    {expired ? '保持打开' : '继续讨论'}
                  </button>
                  <button className="primary" disabled={!canClose} onClick={() => finish()}>
                    确认关闭
                  </button>
                </div>
              </Modal>
            )}
          </header>
          <Messages
            thread={thread}
            inspect={inspect}
            receipts={flow.view?.history}
            choose={send}
            act={working && !locked && !closed && !expired ? act : undefined}
            disabled={locked || inProgress}
          />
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
        {!closed && thread && candidate && thread.project !== 'pr' && !inProgress && (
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
        {!closed && !working && thread?.project === 'pr' && candidate && draft?.deliveryPlan && (
          <DeliveryPanel
            key={candidate.id}
            task={draft}
            candidate={candidate.number}
            intent={prIntent}
          />
        )}
        {closed && (
          <div className="thread-action">
            <small>任务已关闭。需要继续时，可以关联新对话。</small>
            <button className="secondary" disabled={locked} onClick={toggleLink}>
              关联新对话
            </button>
          </div>
        )}
        {expired && (
          <section className="expired-session">
            <h3 role="status">
              <Clock3 size={17} />
              此工作会话已过期
            </h3>
            <p>
              你仍可查看历史记录。需要继续开发时，请新开对话，重新说明需求。新任务会从最新的 main
              开始，未合并的改动不会自动带入。
            </p>
            <div className="actions">
              <button className="primary" disabled={locked} onClick={toggleLink}>
                新开关联对话
              </button>
              {closeButton}
            </div>
          </section>
        )}
        {!closed && !expired && working && thread?.agent && (
          <AgentActivity
            key={working.requestId}
            agent={working}
            options={thread.agent}
            disabled={locked}
            act={act}
          />
        )}
        {!closed && !working && thread?.closeReason && (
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
        {!closed && !expired && thread?.session?.expiring && (
          <div className="session-warning" role="status">
            <Clock3 size={15} />
            <SessionNotice thread={thread} />
            <small>查看记录不会延长有效期。</small>
          </div>
        )}
        {!closed && !expired && (
          <form
            className="editor"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) event.preventDefault()
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.files.length) return
              event.preventDefault()
              if (!locked && !working) materials.add(event.dataTransfer.files)
            }}
            onPaste={(event) => {
              if (!event.clipboardData.files.length) return
              event.preventDefault()
              if (!locked && !working) materials.add(event.clipboardData.files)
            }}
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            {external && (
              <div className="external-destination">
                {workbench?.dataNotice ?? '消息和获准内容将发往'} <b>{delivery.destination}</b>
                。请只使用合成内容。
              </div>
            )}
            {delivery.reason && (!inProgress || duringRun) && (
              <div className="agent-block" role="status">
                {delivery.reason}
              </div>
            )}
            {delivery.confirm && !delivery.reason && (
              <div className="agent-block" role="alert">
                工作 AI 已变更。请核对草稿和接收方。
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => setDraftFor(delivery.destination)}
                >
                  确认使用 {delivery.destination}
                </button>
              </div>
            )}
            <DraftMaterials draft={materials} disabled={locked} />
            <textarea
              aria-label="消息"
              autoFocus={linking}
              ref={input}
              value={text}
              maxLength={workbench?.maxChars ?? 1000}
              onChange={(e) => write(e.target.value)}
              readOnly={busy}
              placeholder={
                linking
                  ? '说明这次希望解决的问题…'
                  : duringRun
                    ? '输入要补充的消息…'
                    : inProgress
                      ? '可以先写草稿，本轮结束后再发送…'
                      : thread
                        ? '继续讨论或安排下一步…'
                        : (workbench?.placeholder ?? '输入消息…')
              }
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
            <div className="editor-bottom agent-bottom">
              <div className="engine">
                <Terminal size={16} />
                <b>工作 AI</b>
                {materials.selected && (
                  <span>{external ? '真实模型 · ' + materials.selected.model.label : '模拟'}</span>
                )}
              </div>
              {duringRun && working && thread?.agent ? (
                <AgentDuringRun
                  agent={working}
                  options={thread.agent}
                  text={text.trim()}
                  act={act}
                  disabled={locked || sendBlocked || !!materials.files.length}
                />
              ) : (
                <>
                  {!working && <AgentControls draft={materials} disabled={locked || inProgress} />}
                  <small>
                    {inProgress
                      ? '本轮结束后可以发送'
                      : workbench?.singleLine
                        ? '仅支持单行消息'
                        : 'Shift + Enter 换行'}
                  </small>
                  <button
                    className="primary"
                    aria-label="发送"
                    disabled={inProgress || locked || !text.trim() || sendBlocked}
                  >
                    {busy && !working ? '发送中' : '发送'}
                    <ArrowUp size={16} />
                  </button>
                </>
              )}
            </div>
          </form>
        )}
        {!snapshot && (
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
            {examples.length > 0 && (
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
            )}
          </>
        )}
      </div>
    </section>
  )
}
