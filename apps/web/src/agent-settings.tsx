import { useEffect, useState } from 'react'
import type {
  AgentPolicy,
  AgentProbe,
  AgentSettings,
} from '../../../packages/shared/src/agent-catalog.ts'
import { message, request } from './ui.tsx'
import './agent-settings.css'

type Config = { settings: AgentSettings; probes: AgentProbe[] }
type Allowed = AgentPolicy['models'][number]
const transports = [
  { id: 'auto', label: '自动（推荐）' },
  { id: 'acp', label: '固定 ACP' },
  { id: 'cli', label: '固定 CLI' },
] as const

function ModelRules({
  probe,
  policy,
  change,
}: {
  probe: AgentProbe
  policy: AgentPolicy
  change: (next: Partial<AgentPolicy>) => void
}) {
  function replace(id: string, next?: Allowed) {
    const models = policy.models.filter((model) => model.id !== id)
    if (next) models.push(next)
    if (!models.length) return
    const defaultModelId = models.some((model) => model.id === policy.defaultModelId)
      ? policy.defaultModelId
      : models[0]!.id
    change({ models, defaultModelId })
  }
  return (
    <div className="agent-models">
      {probe.models.map((model) => {
        const allowed = policy.models.find((item) => item.id === model.id)
        const { capabilities: c } = model
        const enabledEfforts = model.efforts.filter((e) => allowed?.efforts.includes(e.id))
        const supported = [
          '文字',
          c.progress && '进度',
          c.toolSummary && '工具摘要',
          c.files && '文件',
          c.images && '图片',
          c.textDelta && '分段回复',
          c.questions && '提问',
          c.steer && '本轮追加',
          c.artifacts && '文件下载',
          c.usage && '用量',
          c.forceStop && '强制停止',
        ].filter(Boolean)
        return (
          <div key={model.id} className="agent-model">
            <div>
              <label>
                <input
                  type="checkbox"
                  aria-label={'允许使用' + model.label}
                  checked={!!allowed}
                  disabled={!!allowed && policy.models.length === 1}
                  onChange={(e) =>
                    replace(
                      model.id,
                      e.target.checked
                        ? {
                            id: model.id,
                            efforts: model.efforts.map((item) => item.id),
                            defaultEffortId: model.defaultEffortId ?? model.efforts[0]?.id,
                          }
                        : undefined,
                    )
                  }
                />{' '}
                <b>{model.label}</b> · {model.id}
              </label>
              <small>{supported.join('、')}</small>
            </div>
            {allowed && enabledEfforts.length > 0 && (
              <div>
                <div className="agent-levels">
                  <small>可用强度</small>
                  {model.efforts.map((effort) => {
                    const included = allowed.efforts.includes(effort.id)
                    return (
                      <label key={effort.id}>
                        <input
                          type="checkbox"
                          aria-label={model.label + '允许' + effort.label}
                          checked={included}
                          disabled={included && enabledEfforts.length === 1}
                          onChange={(e) => {
                            const efforts = e.target.checked
                              ? [...allowed.efforts, effort.id]
                              : allowed.efforts.filter((id) => id !== effort.id)
                            const defaultEffortId =
                              efforts.find((id) => id === allowed.defaultEffortId) ?? efforts[0]
                            replace(model.id, { ...allowed, efforts, defaultEffortId })
                          }}
                        />{' '}
                        {effort.label}
                      </label>
                    )
                  })}
                </div>
                <label>
                  默认思考强度
                  <select
                    aria-label={model.label + '默认思考强度'}
                    value={allowed.defaultEffortId}
                    onChange={(e) => replace(model.id, { ...allowed, defaultEffortId: e.target.value })}
                  >
                    {enabledEfforts.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function AgentSettingsPanel({ project }: { project: string }) {
  const path = 'admin/projects/' + project + '/agent-settings'
  const [data, setData] = useState<Config>()
  const [draft, setDraft] = useState<AgentPolicy>()
  const [busy, setBusy] = useState(false)
  const [notice, tell] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request<Config>(path, undefined, controller.signal)
      .then(setData)
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [path])
  if (!data) return <section className="panel">{error || '正在读取工作 AI 配置…'}</section>
  const { settings, probes } = data
  const existing = settings.policies.find((item) => item.engine === (draft?.engine ?? settings.engine))!
  const policy = draft ?? existing
  const probe = probes.find((item) => item.engine === policy.engine)!
  const enabled = probe.models.filter((m) => policy.models.some((item) => item.id === m.id))
  function change(update: Partial<AgentPolicy>) {
    setDraft({ ...policy, ...update })
    tell('')
  }
  function discard() {
    setDraft(undefined)
    tell('')
  }
  async function save() {
    setBusy(true)
    tell('')
    fail('')
    try {
      const next = await request<Config>(path, {
        version: settings.version,
        engine: policy.engine,
        policy,
      })
      setData(next)
      setDraft(undefined)
      tell('工作 AI 配置 v' + next.settings.version + ' 已生效。')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel profile agent-settings">
      <div className="section-title">
        <h2>工作 AI 与模型</h2>
        <span className="count">v{settings.version} 生效中</span>
        {draft && <small className="amber">尚未保存</small>}
      </div>
      <p className="subtext">
        新会话使用项目默认值。已有会话保留原引擎，每次发送前重新核对可用范围。独立评审配置不受影响。
      </p>
      <fieldset disabled={busy}>
        <div className="metric-grid">
          <label>
            默认工作引擎
            <select
              aria-label="默认工作引擎"
              value={policy.engine}
              disabled={existing !== policy}
              onChange={(e) => {
                const engine = e.target.value
                setDraft(
                  engine === settings.engine
                    ? undefined
                    : settings.policies.find((p) => p.engine === engine),
                )
                tell('')
              }}
            >
              {probes.map((p) => (
                <option key={p.engine} value={p.engine}>
                  {p.label}
                </option>
              ))}
            </select>
            <small>
              引擎 {probe.engineVersion} · 适配器 {probe.adapterVersion} · 契约 v{probe.contractVersion}
            </small>
          </label>
          <label>
            默认模型
            <select
              value={policy.defaultModelId}
              aria-label="默认模型"
              onChange={(e) => change({ defaultModelId: e.target.value })}
            >
              {enabled.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <small>
              {probe.canSwitchModelInSession ? '可在原会话切换模型' : '原会话固定模型'} ·{' '}
              {probe.canChangeEffortPerTurn ? '可逐轮调整强度' : '不可逐轮调整强度'}
            </small>
          </label>
          {policy.engine === 'opencode' && (
            <label>
              接入方式
              <select
                aria-label="接入方式"
                value={policy.transport ?? 'auto'}
                onChange={(e) =>
                  change({ transport: transports.find((t) => t.id === e.target.value)?.id })
                }
              >
                {transports.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <small>已有 OpenCode 会话从下一轮生效</small>
            </label>
          )}
        </div>
        {probe.external && (
          <div className="external-info">
            <b>真实工作 AI · {probe.external.destination}</b>
            <small className={probe.external.online ? 'green' : 'amber'}>
              {probe.external.online ? '本机桥接已连接' : '本机桥接未连接，请启动后刷新'}
            </small>
            <p>
              成员的消息和活动页样本会发送到此服务，可能产生费用。只开放普通活动页的讨论、标题和按钮文案修改。
              请仅使用合成内容，提测、上线和回滚仍为模拟。
            </p>
            {policy.engine === 'opencode' && (
              <p>
                {!policy.transport || policy.transport === 'auto'
                  ? '自动模式仅在确认请求尚未发出且权限与输入要求一致时，尝试一次备用方式。'
                  : '固定方式不可用时，本轮停止，不会自动切换。'}
              </p>
            )}
          </div>
        )}
        <ModelRules probe={probe} policy={policy} change={change} />
        <div className="agent-levels">
          <label>
            <input
              type="checkbox"
              checked={policy.allowModel}
              disabled={probe.models.length < 2}
              onChange={(e) => change({ allowModel: e.target.checked })}
            />{' '}
            允许员工切换模型
          </label>
          <label>
            <input
              type="checkbox"
              checked={policy.allowEffort}
              disabled={!probe.models.some((m) => m.efforts.length > 1)}
              onChange={(e) => change({ allowEffort: e.target.checked })}
            />{' '}
            允许员工调整思考强度
          </label>
        </div>
        <small>
          只有一个可用选项时，员工无需选择。移除原模型或档位后，相关会话下次发送时需要重新确认。
        </small>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="green">
            {notice}
          </p>
        )}
        <div className="actions">
          {draft && (
            <button className="quiet" onClick={discard}>
              撤销未保存的更改
            </button>
          )}
          <button className="primary" onClick={save} disabled={!draft}>
            保存工作 AI 配置
          </button>
        </div>
      </fieldset>
    </section>
  )
}
