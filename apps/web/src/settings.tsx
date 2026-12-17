import { ProjectProfile } from './profile.tsx'
import { ProjectSetup } from './setup.tsx'
import { AgentSettingsPanel } from './agent-settings.tsx'
import { TestData } from './test-data.tsx'
import { Suggestions } from './suggestions.tsx'
import { useEffect, useState } from 'react'
import { CheckCircle2, Folder, Import, Info } from 'lucide-react'
import type { Member, SessionInfo } from '../../../packages/shared/src/views.ts'
import type { Draft, ImportState } from '../../../packages/shared/src/assets.ts'
import { message, request } from './ui.tsx'
import './settings.css'

type Props = { me: SessionInfo; members: Member[] }
const issues = { conflict: '多个归属', unmapped: '未匹配成员', missing: '缺少归属' }

function Assets({ me, members }: Props) {
  const base = 'admin/projects/' + me.project.id + '/asset-imports'
  const [state, setState] = useState<ImportState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<Record<string, string>>({})
  const draft = state?.draft
  const pending = draft?.state === 'pending'
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function read() {
      try {
        const current = await request<ImportState>(
          pending ? base + '/' + draft.id : base,
          undefined,
          controller.signal,
        )
        setState(current)
        if (current.draft?.state === 'preview') {
          setChoices(Object.fromEntries(current.draft.rows.map((r) => [r.path, r.owner ?? ''])))
        }
        if (current.draft?.state === 'pending' && !controller.signal.aborted)
          timer = window.setTimeout(read, 600)
      } catch (e) {
        if (!controller.signal.aborted) setError(message(e))
      }
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [pending, base])
  async function start() {
    setBusy(true)
    setError('')
    try {
      const draft = await request<Draft>(base, {})
      setState({ rules: state?.rules ?? [], version: state?.version ?? 0, draft })
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const selected = Object.entries(choices)
    .filter(([, name]) => name)
    .map(([path, owner]) => ({ path, owner }))
  async function confirm() {
    if (!draft) return
    setBusy(true)
    setError('')
    try {
      setState(
        await request<ImportState>(base + '/' + draft.id + '/confirm', {
          revision: draft.version,
          selected,
        }),
      )
    } catch {
      setError('无法确认这份草稿，请重新导入并核对项目权限。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <section className="panel">
        <div className="section-title">
          <h2>目录归属</h2>
          <span className="count">v{state?.version ?? 0}</span>
          <button className="secondary more" disabled={pending || busy} onClick={start}>
            <Import size={16} />
            导入目录
          </button>
        </div>
        <p className="subtext">
          从登记的仓库读取一级目录和 CODEOWNERS。负责人信息供协作参考，成员权限需单独配置。
        </p>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {pending && <div className="notice">等待 Runner 读取指定版本的归属信息…</div>}
        {draft?.state === 'confirmed' && (
          <p className="green">
            <CheckCircle2 size={15} /> 归属已确认
          </p>
        )}
        {draft?.state === 'failed' && <p className="error">{draft.warnings.join(' ')}</p>}
        {state?.rules.map((r) => (
          <div className="owner-row" key={r.path}>
            <Folder size={16} />
            <code>{r.path}/</code>
            <b>{members.find((m) => m.actorId === r.owner)?.name}</b>
          </div>
        ))}
        {!state?.rules.length && !pending && <div className="empty">还没有已确认的目录归属</div>}
      </section>
      {draft?.state === 'preview' && (
        <section className="panel">
          <h2>确认目录归属</h2>
          <p className="subtext">
            基线 {draft.baseCommitSha.slice(0, 7)} · 未选择负责人的目录保留原设置。
          </p>
          {draft.warnings.map((text) => (
            <p key={text} className="notice">
              <Info size={16} />
              {text}
            </p>
          ))}
          {draft.rows.map((row) => (
            <div className="owner-row" key={row.path}>
              <Folder size={16} />
              <code>{row.path}/</code>
              <small className={row.issue ? 'amber' : ''}>
                {row.issue ? issues[row.issue] : '来自 CODEOWNERS'}
              </small>
              <select
                aria-label={'设置 ' + row.path + ' 负责人'}
                value={choices[row.path] ?? ''}
                onChange={(e) => setChoices({ ...choices, [row.path]: e.target.value })}
              >
                <option value="">跳过此项</option>
                {members.map((m) => (
                  <option key={m.actorId} value={m.actorId}>
                    {m.name} · {m.title}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <div className="actions">
            <small>将更新 {selected.length} 个目录</small>
            <button className="primary" disabled={busy || !selected.length} onClick={confirm}>
              确认选中归属
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
function Training({ me }: Props) {
  const url = 'admin/projects/' + me.project.id + '/training'
  const [rows, setRows] = useState<{ actorId: string; name: string; enabled: boolean }[]>([])
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  async function refresh() {
    setRows(await request<typeof rows>(url))
  }
  useEffect(() => {
    void refresh().catch((e) => setNote(message(e)))
  }, [])
  async function change(actorId: string, enabled: boolean) {
    setBusy(true)
    try {
      await request(url, { actorId, enabled })
      await refresh()
      setNote('权限已更新。变更前的任务不会获得新增权限。')
    } catch (e) {
      setNote(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel">
      <h2>页面开发与本地 PR 权限</h2>
      <p className="subtext">可在活动页目录中修改 HTML 和样式。收回权限后，尚未完成的操作会重新核验。</p>
      {rows.map((row) => (
        <div className="owner-row" key={row.actorId}>
          <b className="user-name">{row.name}</b>
          <small>{row.enabled ? '页面开发' : '只读'}</small>
          <button
            className="secondary more"
            disabled={busy}
            onClick={() => change(row.actorId, !row.enabled)}
            aria-label={row.name + (row.enabled ? ' 收回权限' : ' 授予权限')}
          >
            {row.enabled ? '收回权限' : '授予权限'}
          </button>
        </div>
      ))}
      {note && (
        <div className="notice" role="status">
          {note}
        </div>
      )}
    </section>
  )
}
export function Settings(props: Props) {
  return (
    <>
      <h1>项目设置</h1>
      <p className="subtext">
        {props.me.project.name} · {props.me.project.id}
      </p>
      <div className="stack">
        <ProjectSetup id={props.me.project.id} />
        {props.me.manage && (
          <AgentSettingsPanel key={props.me.project.id} project={props.me.project.id} />
        )}
        {props.me.manage && <TestData project={props.me.project.id} />}
        {props.me.manage && <Suggestions />}
        <Assets {...props} />
        <Training {...props} />
        <ProjectProfile id={props.me.project.id} />
      </div>
    </>
  )
}
