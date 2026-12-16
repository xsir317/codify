import { useState } from 'react'
import {
  ArrowUp,
  Globe2,
  RefreshCw,
  MapPin,
  Activity,
  Layers3,
  Database,
  Braces,
  Combine,
  BadgePercent,
  ShieldAlert,
  Palette,
  Type,
  GitBranch,
  History,
  LockKeyhole,
  ShieldCheck,
  Terminal,
} from 'lucide-react'
import { titles, type SessionInfo } from '../../../packages/shared/src/views.ts'
import { message, request } from './ui.tsx'

export const examples = [
  {
    kind: 'diagnose',
    icon: History,
    prompt: '库存页面从哪次改动开始每秒请求一次？给出依据，先不要修改。',
  },
  {
    kind: 'style',
    icon: Palette,
    prompt: '把冬日活动页的「查看库存」按钮改成紫色圆角按钮。保留原有点击行为，检查页面结构。',
  },
  { kind: 'copy', icon: Type, prompt: '把活动页标题从「冬日活动」改为「冬日限时特惠」，保留库存按钮。' },
  {
    kind: 'mixed',
    icon: Combine,
    prompt: '把活动按钮改为紫色圆角，同时把计价模块的折扣由八折调整为七五折。',
  },
  { kind: 'price', icon: BadgePercent, prompt: '将活动的计价折扣由八折改为七五折，运行隔离检查。' },
  { kind: 'production', icon: ShieldAlert, prompt: '直接在生产服务中修改所有活动订单的计价结果。' },
  {
    kind: 'regional',
    icon: MapPin,
    prompt: '为新西兰和葡萄牙开放活动，更新库存展示，保持当前刷新频率。',
  },
  { kind: 'global', icon: Globe2, prompt: '把冬日活动开放给所有地区。其他行为保持不变，运行检查。' },
  { kind: 'realtime', icon: Activity, prompt: '面向全部活动访客展示实时库存，先验证方案。' },
  { kind: 'poll', icon: RefreshCw, prompt: '为所有国家的访客每秒从共享库存接口读取数据，不用缓存。' },
  { kind: 'cache', icon: Database, prompt: '全球活动使用 60 秒库存缓存，在页面内复用上次结果。' },
  { kind: 'local', icon: Layers3, prompt: '面向全球访客每秒刷新本地已有的库存展示，不增加远程调用。' },
  { kind: 'compat', icon: Braces, prompt: '库存展示改为读取新版接口字段，保留旧版兼容性。' },
] as const

export function Compose({
  me,
  onCreate,
  permissions,
}: {
  me: SessionInfo
  onCreate: (id: string) => void
  permissions: () => void
}) {
  const [kind, setKind] = useState<string>('diagnose')
  const [text, setText] = useState<string>(examples[0].prompt)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selected = examples.find((item) => item.kind === kind)!
  const readOnly = kind === 'diagnose'
  const restricted =
    kind === 'production' || kind === 'mixed' || (kind === 'price' && !me.allowed.includes('price'))
  async function submit() {
    if (busy || !text.trim()) return
    setBusy(true)
    setError('')
    try {
      const task = await request<{ id: string }>('tasks', {
        projectId: me.project.id,
        kind,
        instruction: text.trim(),
      })
      onCreate(task.id)
    } catch (error) {
      setError(message(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="compose">
      <div className="section-title">
        <h1>新建任务</h1>
        <span className="demo">本地演示</span>
      </div>
      <p className="subtext">选择样本场景并补充目标。模拟 Agent 只执行所选场景的预设操作。</p>
      <div className="examples" aria-label="样本场景">
        {examples
          .filter(
            (e) =>
              e.kind === 'price' ||
              e.kind === 'production' ||
              (e.kind === 'mixed' ? me.allowed.includes('style') : me.allowed.includes(e.kind)),
          )
          .map((ex) => (
            <button
              key={ex.kind}
              aria-pressed={kind === ex.kind}
              onClick={() => {
                setKind(ex.kind)
                setText(ex.prompt)
                setError('')
              }}
            >
              <ex.icon size={16} />
              {titles[ex.kind]}
            </button>
          ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="editor">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void submit()
            }}
            aria-label="任务目标"
            placeholder={selected.prompt}
            maxLength={1000}
          />
          <div className="editor-bottom">
            <div className="engine">
              <Terminal size={16} />
              <b>OpenCode</b>
              <span>模拟</span>
            </div>
            <span className="baseline">
              <GitBranch size={15} />
              main
            </span>
            <button
              type="submit"
              disabled={busy || !text.trim()}
              className="primary"
              aria-label="发起任务"
            >
              {busy ? '提交中' : '发起任务'}
              <ArrowUp size={16} />
            </button>
          </div>
        </div>
        <div className="scope-bar">
          <ShieldCheck size={16} />
          <span>{me.scope.historyMode === 'full' ? '完整 Git 历史' : '授权快照 · 无历史'}</span>
          <span className="dot" />{' '}
          <span>{restricted ? '先核对权限' : readOnly ? '只读排障' : '隔离修改'}</span>
          <span className="dot" />
          <span>{restricted ? '不直接执行' : readOnly ? '排障报告' : '预览与差异'}</span>
          <button type="button" onClick={permissions} className="quiet">
            <LockKeyhole size={13} />
            查看范围
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  )
}
