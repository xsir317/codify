import { useEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, FlaskConical, Globe, Undo2 } from 'lucide-react'
import type {
  MockAction,
  ReleaseAction,
  ReleasePointer,
  ReleaseRecord,
  ReleaseView,
} from '../../../packages/shared/src/releases.ts'
import type { ThreadView } from '../../../packages/shared/src/threads.ts'
import { date, message, Modal, request } from './ui.tsx'
import './releases.css'

const commands: Record<ReleaseAction, string> = {
  DEPLOY_TEST: '提交测试',
  PUBLISH: '发布上线',
  ROLLBACK: '回滚线上',
  REQUEST_BRAND: '请求品牌验收',
  CHECK: '核对实际结果',
}
type Prompt = { action: MockAction; plan: ReleaseView; binding: string }
const tasks: Record<MockAction, string> = { DEPLOY_TEST: '提测', PUBLISH: '发布', ROLLBACK: '回滚' }
const tested = (p: ReleasePointer) => (p.other ? '其他任务' : p.number ? 'V' + p.number : '暂无')
const fingerprint = (p: ReleasePointer) =>
  tested(p) + (p.generation ? ' · 第 ' + p.generation + ' 次部署' : '')
const checkpoint = { PENDING: '等待验收', PASS: '已通过', REVISE: '已退回' }
const testUrl = (thread: string, id: string) => '#test/' + thread + '/' + id

// A confirmation retains the exact authorization from the page the user saw.
// Refreshes may invalidate that snapshot. They never replace its target.
export function useRelease(thread: ThreadView | undefined, sending: boolean) {
  const [snapshot, setSnapshot] = useState<{ version: string; plan: ReleaseView }>()
  const [busy, wait] = useState<ReleaseAction>()
  const [error, fail] = useState('')
  const [prompt, ask] = useState<Prompt>()
  const [notice, notify] = useState('')
  const [intent, queue] = useState<{ version: string; action: MockAction }>()
  const draft = thread?.candidates.at(-1)
  const path =
    thread && draft && thread.project !== 'pr' ? 'threads/' + thread.id + '/releases' : undefined
  const version = thread?.version
  const view =
    version && snapshot?.version === version && snapshot.plan.draft === draft?.number
      ? snapshot.plan
      : undefined
  const pending = useRef(false)
  useEffect(() => {
    if (!path || !version || busy || sending) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load(endpoint: string, revision: string) {
      try {
        const plan = await request<ReleaseView>(endpoint, undefined, abort.signal)
        if (abort.signal.aborted) return
        setSnapshot({ version: revision, plan })
        fail('')
      } catch (e) {
        if (abort.signal.aborted) return
        setSnapshot(undefined)
        fail('环境暂不可核对。' + message(e))
      }
      timer = setTimeout(() => load(endpoint, revision), 3000)
    }
    void load(path, version)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [path, version, busy, sending])

  async function act(action: ReleaseAction, binding: string) {
    if (!path || !version || pending.current) return
    pending.current = true
    wait(action)
    notify('')
    try {
      const plan = await request<ReleaseView>(path, {
        action,
        binding,
        ...(['PUBLISH', 'ROLLBACK'].includes(action) ? { confirmed: true } : {}),
      })
      setSnapshot({ version, plan })
    } catch (e) {
      setSnapshot(undefined)
      notify(message(e))
    } finally {
      pending.current = false
      wait(undefined)
      ask(undefined)
    }
  }
  function propose(action: ReleaseAction) {
    if (!view || busy || sending || thread?.status !== 'OPEN') return
    const option = view.actions[action]
    if (!option.binding) {
      notify(option.reason ?? view.hint)
      return
    }
    notify('')
    if (action === 'REQUEST_BRAND' || action === 'CHECK') void act(action, option.binding)
    else ask({ action, plan: view, binding: option.binding })
  }
  useEffect(() => {
    if (!intent || sending) return
    if (intent.version !== version || !path || error) {
      queue(undefined)
      return
    }
    if (!view) return
    propose(intent.action)
    queue(undefined)
  }, [view, intent, version, error, sending, path])
  function onMessage(result: ThreadView, clientMessageId: string) {
    notify('')
    const last = result.turns.at(-1)
    if (!last?.intent || last.intent === 'PR' || !draft) return
    if (last.clientMessageId !== clientMessageId || result.candidates.at(-1)?.id !== draft.id) {
      notify('候选版本已更新，请重新核对目标。')
      return
    }
    queue({ action: last.intent, version: result.version })
  }
  return { view, busy, error, notice, prompt, ask, act, propose, onMessage }
}

type Flow = ReturnType<typeof useRelease>
type Props = { flow: Flow; thread: ThreadView }
function Confirmation({ flow, thread, project }: { project: string } & Props) {
  const { prompt, busy, view } = flow
  if (!prompt) return null
  const { action, plan, binding } = prompt
  const number = plan.actions[action].target
  const target = thread.candidates.find((item) => item.number === number)
  const test = plan.history.find((d) => d.id === plan.test.deliveryId)
  const changed =
    !view || view.actions[action].binding !== binding || !target || thread.status !== 'OPEN'
  const close = () => {
    if (!busy) flow.ask(undefined)
  }
  return (
    <Modal title={'确认模拟' + tasks[action]} close={close}>
      <b>
        {project} · {thread.title}
      </b>
      <dl className="release-preview">
        {action === 'DEPLOY_TEST' ? (
          <>
            <dt>共享测试</dt>
            <dd>
              {fingerprint(plan.test)} → V{number}
            </dd>
          </>
        ) : (
          <>
            {action === 'PUBLISH' && (
              <>
                <dt>测试环境</dt>
                <dd>
                  {fingerprint(plan.test)} {test && ' · ' + date(test.at)}
                </dd>
              </>
            )}
            <dt>当前线上</dt>
            <dd>{fingerprint(plan.live)}</dd>
            <dt>{action === 'PUBLISH' ? '发布版本' : '恢复目标'}</dt>
            <dd>
              V{number} {action === 'ROLLBACK' && ' · 上一次成功发布'}
            </dd>
          </>
        )}
        <dt>内容摘要</dt>
        <dd>{target?.digest.slice(0, 12)}</dd>
        <dt>必要检查</dt>
        <dd>{target?.patch?.exitCode === 0 ? '通过' : '请重新核对检查记录'}</dd>
        {!!target?.patch?.untested.length && (
          <>
            <dt>未验证</dt>
            <dd>{target.patch.untested.join('、')}</dd>
          </>
        )}
      </dl>
      <p>
        {action === 'DEPLOY_TEST'
          ? (plan.test.generation ? '将覆盖共享测试环境的当前内容。' : '') +
            '仅更新模拟测试环境，线上保持不变。'
          : action === 'PUBLISH'
            ? '由你确认已查看测试效果。本次只更新本机模拟线上版本。'
            : '仅恢复模拟线上版本，保留草稿、测试环境、业务数据及发布记录。'}
      </p>
      {changed && (
        <p role="alert" className="error">
          条件已变化，请返回核对最新版本、权限和环境。
        </p>
      )}
      <div className="actions">
        <button className="secondary" disabled={!!busy} onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={!!busy || changed}
          onClick={() => flow.act(action, binding)}
        >
          {action === 'PUBLISH' ? '确认效果并发布' : action === 'ROLLBACK' ? '确认回滚至' : '确认提测'} V
          {number}
        </button>
      </div>
    </Modal>
  )
}

export function NextStep({
  flow,
  thread,
  project,
  recheck,
  disabled,
}: { project: string; recheck?: () => void; disabled: boolean } & Props) {
  const { view, busy, error, notice } = flow
  const next = view?.next
  const available = next && view.actions[next].binding
  return (
    <>
      {(error || (notice && notice !== view?.hint)) && (
        <p role="alert" className="error">
          {error || notice}
        </p>
      )}
      {view && (
        <div className="thread-action next-step">
          <div role="status">
            <b className="release-state" data-progress={view.progress}>
              V{view.draft} · {view.progress}
            </b>
            {view.progress === '测试中' && view.test.deliveryId ? (
              <TestPageLink href={testUrl(thread.id, view.test.deliveryId)} label="打开模拟测试页" />
            ) : (
              <span className="demo">模拟</span>
            )}
            <small>{busy ? '正在处理' + commands[busy] + '…' : view.hint}</small>
          </div>
          {next && available ? (
            <button className="primary" disabled={!!busy || disabled} onClick={() => flow.propose(next)}>
              {commands[next]}
            </button>
          ) : (
            recheck && (
              <button className="secondary" disabled={!!busy || disabled} onClick={recheck}>
                重新评审
              </button>
            )
          )}
        </div>
      )}
      <Confirmation project={project} flow={flow} thread={thread} />
    </>
  )
}

function TestPageLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="test-page-link" target="_blank" rel="noopener" href={href}>
      {label}
      <ExternalLink size={14} />
    </a>
  )
}

function TestLink({ thread, id }: { thread: string; id: string }) {
  const [result, set] = useState('')
  const href = testUrl(thread, id)
  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(href, location.href).href)
      set('已复制，查看者仍需访问权限。')
    } catch {
      set('请右击或长按测试页链接进行复制。')
    }
  }
  return (
    <div className="test-link">
      <TestPageLink href={href} label="打开测试页" />
      <button className="quiet" onClick={copy}>
        <Copy size={14} />
        复制链接
      </button>
      {result && <small role="status">{result}</small>}
    </div>
  )
}

export function Environment({ thread, flow, recheck }: Props & { recheck: (id: string) => void }) {
  const plan = flow.view
  if (!plan) return null
  const { live, test, brand } = plan
  const rollback = plan.actions.ROLLBACK
  const retry = rollback.recheckCandidateId
  const time = plan.history.find((d) => d.id === test.deliveryId)?.at
  return (
    <section className="environment">
      <h3>
        环境 <span className="demo">模拟</span>
      </h3>
      <div className="pointer">
        <FlaskConical size={16} />
        测试 <b>{tested(test)}</b>
      </div>
      {test.generation > 0 && (
        <small>
          第 {test.generation} 次部署 {time && ' · ' + date(time)}
        </small>
      )}
      {test.deliveryId && <TestLink key={test.deliveryId} thread={thread.id} id={test.deliveryId} />}
      {brand && (
        <p className="brand-status">
          品牌验收 · {brand.reviewer} · {brand.status ? checkpoint[brand.status] : '待申请'}
        </p>
      )}
      <div className="pointer">
        <Globe size={16} />
        线上 <b>{tested(live)}</b>
      </div>
      {live.generation > 0 && (
        <small>
          第 {live.generation} 次部署{live.action === 'ROLLBACK' && ' · 已模拟回滚'}
        </small>
      )}
      {live.number && thread.status === 'OPEN' && (
        <div>
          {rollback.binding ? (
            <button
              className="secondary"
              disabled={!!flow.busy}
              onClick={() => flow.propose('ROLLBACK')}
            >
              <Undo2 size={16} />
              回滚线上
            </button>
          ) : retry ? (
            <button className="secondary" disabled={!!flow.busy} onClick={() => recheck(retry)}>
              重新评审回滚版本
            </button>
          ) : (
            <small>{rollback.reason}</small>
          )}
        </div>
      )}
    </section>
  )
}

export function Receipt({ item }: { item: ReleaseRecord }) {
  const { status, action } = item
  return (
    <div className="release-entry">
      <b>
        模拟{tasks[action]} · V{item.number} ·{' '}
        {status === 'SUCCEEDED' ? '成功' : status === 'UNKNOWN' ? '待核对' : '失败'}
      </b>
      <small>
        {item.actor}
        {action === 'PUBLISH' ? ' · 本人确认效果' : ''} · {date(item.at)}
        {item.generation && ' · 第 ' + item.generation + ' 次部署'}
      </small>
    </div>
  )
}
