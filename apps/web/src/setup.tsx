import { useEffect, useState } from 'react'
import { CheckCircle2, History, RotateCcw } from 'lucide-react'
import {
  activeSetup,
  setupImages,
  setupImpact,
  setupInitializers,
  setupTests,
  type ProjectSetupView,
  type SetupConfig,
} from '../../../packages/shared/src/project-setup.ts'
import { date, message, request } from './ui.tsx'

const fields = {
  image: '开发镜像',
  initialize: '初始化命令',
  test: '必过检查',
  guide: '操作指引',
  brand: '普通活动页流程',
}
const names = Object.keys(fields) as (keyof SetupConfig)[]
function display(value: string | boolean) {
  if (typeof value === 'string') return value
  return value ? '提测 → 品牌验收 → 发布' : '提测 → 发布'
}

type Action = 'DRAFT' | 'VALIDATE' | 'ACTIVATE' | 'DISCARD'
export function ProjectSetup({ id }: { id: string }) {
  const path = 'admin/projects/' + id + '/setup'
  const [data, setData] = useState<ProjectSetupView>()
  const [edit, setEdit] = useState<{ config: SetupConfig; reason: string }>()
  const [pending, wait] = useState(false)
  const [notice, tell] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    request<ProjectSetupView>(path, undefined, controller.signal)
      .then(setData)
      .catch((err) => {
        if (!controller.signal.aborted) fail(message(err))
      })
    return () => controller.abort()
  }, [path])
  if (!data) return <section className="panel">{error || '正在读取项目接入配置…'}</section>
  const state = data
  const { draft } = state
  const active = activeSetup({ setup: state })
  const config = edit?.config ?? draft?.config ?? active.config
  const reason = edit?.reason ?? draft?.reason ?? ''
  const changed = names.filter((key) => active.config[key] !== config[key])
  const impact = setupImpact(active.config, config)
  const dirty = !!edit
  function change(update: Partial<SetupConfig>) {
    setEdit({ config: { ...config, ...update }, reason })
    tell('')
  }
  async function save(action: Action) {
    wait(true)
    fail('')
    tell('')
    try {
      const next = await request<ProjectSetupView>(path, {
        revision: state.revision,
        action,
        ...(action === 'DRAFT' ? { config, reason } : {}),
      })
      setData(next)
      setEdit(undefined)
      if (action === 'ACTIVATE')
        tell('已启用配置 v' + activeSetup({ setup: next }).version + '，原有记录已保留。')
      if (action === 'DRAFT') tell('草稿已保存，验证通过后可确认启用。')
      if (action === 'DISCARD') tell('已放弃草稿，生效配置保持不变。')
    } catch (err) {
      fail(message(err))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="panel profile setup-panel">
      <div className="section-title">
        <h2>项目接入配置</h2>
        <span className="count">v{active.version} 生效中</span>
        {(dirty || draft) && <small className="amber">{dirty ? '尚未保存' : '有草稿'}</small>}
      </div>
      <p className="subtext">
        环境 v{active.environmentVersion} · 活动页流程 v{active.workflowVersion} ·
        仅用模拟环境校验配置，不拉取镜像或执行所填命令。
      </p>
      <fieldset disabled={pending}>
        <div className="metric-grid">
          <label>
            {fields.image}
            <select value={config.image} onChange={(e) => change({ image: e.target.value })}>
              {[...setupImages, 'demo/missing:1'].map((image) => (
                <option key={image} value={image}>
                  {image.startsWith('demo/missing') ? '不可用镜像 · 验证失败示例' : image}
                </option>
              ))}
            </select>
          </label>
          <label>
            {fields.initialize}
            <select
              value={config.initialize}
              onChange={(e) => change({ initialize: e.target.value as SetupConfig['initialize'] })}
            >
              {setupInitializers.map((command) => (
                <option key={command}>{command}</option>
              ))}
            </select>
          </label>
          <label>
            {fields.test}
            <select
              value={config.test}
              onChange={(e) => change({ test: e.target.value as SetupConfig['test'] })}
            >
              {setupTests.map((command) => (
                <option key={command}>{command}</option>
              ))}
            </select>
            <small>test:ci 额外核对页面结构与 JSON。</small>
          </label>
        </div>
        <label>
          操作指引 · 项目成员可见，请勿填写凭据
          <textarea
            rows={3}
            maxLength={1500}
            value={config.guide}
            onChange={(e) => change({ guide: e.target.value })}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={config.brand}
            onChange={(e) => change({ brand: e.target.checked })}
          />{' '}
          普通活动页在发布前需由 Carol 品牌验收
        </label>
        <small>品牌项目原有验收与仅收 PR 的项目流程保持不变。</small>
        {(dirty || draft) && (
          <>
            <label className="setup-reason">
              变更原因
              <input
                maxLength={200}
                value={reason}
                placeholder="说明调整的原因，供后续回看"
                onChange={(e) => {
                  setEdit({ config, reason: e.target.value })
                  tell('')
                }}
              />
            </label>
            {changed.length > 0 && (
              <div className="setup-impact">
                <b>启用后的影响</b>
                {impact.environment && (
                  <p>
                    项目有 {state.openTasks}{' '}
                    个打开的任务。已有候选需按新环境重新检查，进行中的工作保留原环境记录。
                  </p>
                )}
                {impact.workflow && (
                  <p>
                    有 {state.activityTasks} 个打开的普通活动页任务。旧提测不能用于新流程，需要重新提测。
                  </p>
                )}
                {impact.guide && <p>成员续聊时可查看新指引。单独修订指引不影响提测。</p>}
                <dl>
                  {changed.map((key) => (
                    <div key={key}>
                      <dt>{fields[key]}</dt>
                      <dd>
                        <del>{display(active.config[key])}</del>
                        <ins>{display(config[key])}</ins>
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {!dirty &&
              draft?.errors &&
              (draft.errors.length ? (
                <p className="error" role="alert">
                  {draft.errors.join(' ')}
                </p>
              ) : (
                <p className="green">
                  <CheckCircle2 size={15} /> 镜像、命令与模拟项目检查均通过，尚未启用。
                </p>
              ))}
            <div className="actions">
              {dirty && (
                <button
                  className="quiet"
                  onClick={() => {
                    setEdit(undefined)
                    fail('')
                    tell('')
                  }}
                >
                  取消编辑
                </button>
              )}
              {!dirty && draft && (
                <button className="quiet" onClick={() => save('DISCARD')}>
                  放弃草稿
                </button>
              )}
              {dirty ? (
                <button
                  className="primary"
                  disabled={!reason.trim() || !config.guide.trim() || !changed.length}
                  onClick={() => save('DRAFT')}
                >
                  保存配置草稿
                </button>
              ) : draft?.errors?.length === 0 ? (
                <button className="primary" onClick={() => save('ACTIVATE')}>
                  确认启用 v{active.version + 1}
                </button>
              ) : (
                <button className="primary" onClick={() => save('VALIDATE')}>
                  验证配置
                </button>
              )}
            </div>
          </>
        )}
        {notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
            <button className="quiet" onClick={() => window.location.reload()}>
              重新载入
            </button>
          </p>
        )}
        <details className="setup-history">
          <summary>
            <History size={14} /> 配置历史 · {state.history.length}
          </summary>
          {state.history
            .slice()
            .reverse()
            .map((item) => (
              <div key={item.version}>
                <b>
                  v{item.version} · {item.reason}
                </b>
                <small>
                  {item.actor}
                  {item.at ? ' · ' + date(item.at) : ''} · 环境 v{item.environmentVersion} · 流程 v
                  {item.workflowVersion}
                </small>
                <p>
                  {item.config.image} · {item.config.initialize} · {item.config.test} ·{' '}
                  {display(item.config.brand)}
                </p>
                <p>{item.config.guide}</p>
                {item !== active && (
                  <button
                    className="secondary"
                    disabled={
                      dirty || !Object.values(setupImpact(active.config, item.config)).some(Boolean)
                    }
                    onClick={() => {
                      setEdit({ config: item.config, reason: '恢复 v' + item.version + ' 的配置' })
                      tell('已填入历史配置，保存草稿后需重新验证。')
                    }}
                  >
                    <RotateCcw size={14} /> 以 v{item.version} 起草
                  </button>
                )}
              </div>
            ))}
        </details>
      </fieldset>
    </section>
  )
}
