import { Collaboration } from './handoffs.tsx'
import { followTask } from '../../../packages/shared/src/views.ts'
import { Observations } from './patch.tsx'
import { Alerts } from './holds.tsx'
import type { AlertItem } from '../../../packages/shared/src/review.ts'
import { TestQueue } from './review.tsx'
import { TestSite, Checkpoints } from './test-page.tsx'
import { Settings } from './settings.tsx'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  MessagesSquare,
  MessageCircle,
  Archive,
  Eye,
  Box,
  ClipboardCheck,
  Bell,
  ChevronDown,
  ChevronsUpDown,
  ChevronRight,
  FileSearch,
  FolderGit2,
  Settings2,
  History,
  Inbox,
  Layers3,
  ListChecks,
  PanelLeft,
  Plus,
  FlaskConical,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { Member, SessionInfo, TaskSummary, TaskView } from '../../../packages/shared/src/views.ts'
import { terminal } from '../../../packages/shared/src/model.ts'
import { Avatar, Mark, Modal, Status, Tick, date, message, request } from './ui.tsx'
import { Compose } from './compose.tsx'
import { Detail } from './detail.tsx'
import './styles.css'
import { Chat, projects, SessionNotice } from './chat.tsx'
import type { ThreadSummary } from '../../../packages/shared/src/threads.ts'

type Dialog = 'member' | 'permission' | 'project' | null

function TaskList({
  legacy = false,
  tasks,
  compact,
  open,
  more,
}: {
  legacy?: boolean
  tasks: TaskSummary[] | ThreadSummary[]
  compact: boolean
  open: (id: string) => void
  more: () => void
}) {
  const [filter, setFilter] = useState('')
  const [active, setActive] = useState(false)
  const [project, select] = useState('')
  const shown = compact
    ? tasks.slice(0, 4)
    : tasks.filter(
        (item) =>
          ('project' in item
            ? (!project || item.project === project) && item.status === (active ? 'CLOSED' : 'OPEN')
            : !active || !terminal(item.status)) &&
          (item.title + ' ' + item.id).toLowerCase().includes(filter.toLowerCase()),
      )
  return (
    <section className="task-list">
      <div className="section-title">
        {compact ? <h2>最近执行</h2> : <h1>{legacy ? '演示记录' : '我的任务'}</h1>}
        {!compact && <span className="count">{shown.length}</span>}
        {!compact && (
          <button className="quiet more" onClick={more}>
            {legacy ? '我的对话' : '演示记录'}
            <ChevronRight size={14} />
          </button>
        )}
        {compact && tasks.length > 0 && (
          <button className="quiet more" onClick={more}>
            查看全部
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      {!compact && (
        <div className="filter">
          <label>
            <Search size={16} />
            <input
              value={filter}
              placeholder="查找任务或编号"
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          {legacy ? (
            <button aria-pressed={active} onClick={() => setActive(!active)}>
              仅未完成
            </button>
          ) : (
            <>
              <select aria-label="筛选项目" value={project} onChange={(e) => select(e.target.value)}>
                <option value="">所有项目</option>
                {Object.entries(projects).map(([key, title]) => (
                  <option value={key} key={key}>
                    {title}
                  </option>
                ))}
              </select>
              <button aria-pressed={!active} onClick={() => setActive(false)}>
                打开
              </button>
              <button aria-pressed={active} onClick={() => setActive(true)}>
                已关闭
              </button>
            </>
          )}
        </div>
      )}
      {shown.length === 0 ? (
        <div className="empty">
          <Inbox size={22} />
          {tasks.length ? '没有匹配的任务' : '发起第一项任务后，可在这里查看进展。'}
        </div>
      ) : (
        <div className="rows">
          {shown.map((task) => (
            <button className="task-row" key={task.id} onClick={() => open(task.id)}>
              <span className="row-icon">
                {'project' in task ? <MessageCircle size={18} /> : <FileSearch size={18} />}
              </span>
              <span className="row-label">
                <b>{task.title}</b>
                <small>
                  {'project' in task && projects[task.project] + ' · '}
                  <code>#{task.id.slice(0, 8)}</code>
                </small>
                {'project' in task && <SessionNotice thread={task} />}
              </span>
              {'project' in task ? (
                <span className={'badge ' + (task.status === 'CLOSED' ? 'muted' : 'purple')}>
                  {task.status === 'CLOSED' ? '已关闭' : '打开'}
                </span>
              ) : (
                <Status value={task.status} />
              )}
              <time>{date('project' in task ? task.updatedAt : task.createdAt)}</time>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

function Workspace({
  me,
  members,
  changeUser,
}: {
  me: SessionInfo
  members: Member[]
  changeUser: (id: string) => Promise<void>
}) {
  const [route, setRoute] = useState(location.hash.slice(1) || 'new')
  const [modal, setModal] = useState<Dialog>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  const [task, setTask] = useState<TaskView | null>(null)
  const [online, setOnline] = useState(me.online)
  const [error, setError] = useState('')
  const [alerts, setAlerts] = useState<AlertItem[]>([])
  function checkAlerts() {
    if (me.canDecide)
      void request<AlertItem[]>('holds')
        .then(setAlerts)
        .catch((e) => setError(message(e)))
  }
  const detail = route.startsWith('task/') ? route.slice(5) : null
  const thread = route.startsWith('thread/') ? route.slice(7) : undefined
  const open = (path: string) => {
    setDrawer(false)
    setModal(null)
    location.hash = path
  }
  const openTask = (id: string) => open('task/' + id)
  useEffect(() => {
    const navigate = () => {
      setRoute(location.hash.slice(1) || 'new')
      setError('')
      setTask(null)
      window.scrollTo(0, 0)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(false)
      if (
        !modal &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.key === 'n' &&
        !(e.target as HTMLElement)?.matches('input,textarea,select')
      )
        open('new')
    }
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('keydown', key)
    }
  }, [modal])

  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    const refresh = async () => {
      try {
        const rows = await request<ThreadSummary[]>('threads', undefined, signal)
        if (signal.aborted) return
        setThreads(rows)
        if (route === 'demo' || route === 'history' || detail)
          setTasks(await request<TaskSummary[]>('tasks', undefined, signal))
      } catch (e) {
        if (!signal.aborted) {
          setThreads([])
          setTasks([])
          setError(message(e))
        }
      }
    }
    const health = async () => {
      try {
        const profile = await request<SessionInfo>('me', undefined, signal)
        if (profile.actorId !== me.actorId || profile.roleVersion !== me.roleVersion) location.reload()
        setOnline(profile.online)
      } catch {
        setOnline(false)
      }
    }
    void refresh()
    checkAlerts()
    const interval = setInterval(() => {
      void health()
      checkAlerts()
      if (!detail) void refresh()
    }, 10000)
    let source: EventSource | undefined
    if (detail) {
      source = new EventSource('/api/tasks/' + encodeURIComponent(detail) + '/events')
      source.addEventListener('task', (event) => {
        const item: TaskView & { threadId?: string } = JSON.parse(event.data)
        if (signal.aborted) return
        if (item.threadId) {
          source?.close()
          location.replace('#thread/' + item.threadId)
          return
        }
        setTask(item)
        setTasks((rows) =>
          rows.map((row) =>
            row.id === item.id
              ? {
                  ...row,
                  title: item.title,
                  status: item.status,
                  version: item.version,
                  kind: item.kind,
                }
              : row,
          ),
        )
        setError('')
        if (!followTask(item)) {
          source?.close()
          void refresh()
        }
      })
      source.addEventListener('revoked', () => {
        setTask(null)
        source?.close()
        setError('此任务已不可见')
      })
      source.onerror = () => {
        if (!signal.aborted)
          setError(
            source?.readyState === EventSource.CLOSED
              ? '任务暂不可见或身份已变化'
              : '连接中断，正在重新连接…',
          )
      }
    }
    return () => {
      clearInterval(interval)
      source?.close()
      abort.abort()
    }
  }, [route, me.actorId])

  const permission = () => setModal('permission')
  return (
    <div className={'layout' + (collapsed ? ' compact-nav' : '') + (drawer ? ' drawer' : '')}>
      {drawer && <button className="scrim" aria-label="关闭侧栏" onClick={() => setDrawer(false)} />}
      <aside>
        <div className="brand">
          <Mark />
          Codify
          <button
            className="icon-button close-drawer"
            onClick={() => setDrawer(false)}
            aria-label="关闭菜单"
          >
            <X size={18} />
          </button>
        </div>
        <div className="nav">
          <button className="primary new-task" aria-label="新对话" onClick={() => open('new')}>
            <Plus size={18} />
            新对话<kbd>N</kbd>
          </button>
          <button className={route === 'tasks' ? 'selected' : ''} onClick={() => open('tasks')}>
            <ListChecks size={18} />
            我的任务
          </button>
          <button
            className={route === 'observations' ? 'selected' : ''}
            onClick={() => open('observations')}
          >
            <Eye size={18} />
            任务观摩
          </button>
          <button className={route === 'handoffs' ? 'selected' : ''} onClick={() => open('handoffs')}>
            <MessagesSquare size={18} />
            协作请求
          </button>
          <button onClick={() => setModal('project')}>
            <FolderGit2 size={18} />
            项目概览
          </button>
          {me.canDecide && (
            <button
              className={route === 'alerts' ? 'selected' : ''}
              aria-label="技术裁决"
              onClick={() => open('alerts')}
            >
              <Bell size={18} />
              技术裁决{alerts.length > 0 && <span className="count">{alerts.length}</span>}
            </button>
          )}
          {me.testEvidence && (
            <button className={route === 'evidence' ? 'selected' : ''} onClick={() => open('evidence')}>
              <ClipboardCheck size={18} />
              测试补证
            </button>
          )}
          {me.mock?.checkpoint && (
            <button
              className={route === 'checkpoints' ? 'selected' : ''}
              onClick={() => open('checkpoints')}
            >
              <ClipboardCheck size={18} />
              品牌验收
            </button>
          )}
          {me.manage && (
            <button className={route === 'settings' ? 'selected' : ''} onClick={() => open('settings')}>
              <Settings2 size={18} />
              项目设置
            </button>
          )}
          <button className={route === 'demo' ? 'selected' : ''} onClick={() => open('demo')}>
            <FlaskConical size={18} />
            演示与测试
          </button>
        </div>
        <section className="recents">
          <h4>最近任务</h4>
          {threads.slice(0, 7).map((item) => (
            <button
              className={item.id === thread ? 'selected' : ''}
              onClick={() => open('thread/' + item.id)}
              title={projects[item.project] + ' · ' + item.title}
              key={item.id}
            >
              {item.status === 'OPEN' ? (
                <MessageCircle size={15} />
              ) : (
                <Archive size={15} aria-label="已关闭" />
              )}
              <span>{item.title}</span>
              <code>{item.id.slice(0, 4)}</code>
            </button>
          ))}
          {!threads.length && <small>还没有对话</small>}
        </section>
        <button className="account" aria-label="切换演示身份" onClick={() => setModal('member')}>
          <Avatar id={me.actorId} name={me.name} />
          <span>
            <b>{me.name}</b>
            <small>{me.title}</small>
          </span>
          <ChevronsUpDown size={15} />
        </button>
      </aside>
      <div className="surface">
        <header className="toolbar">
          <button
            className="icon-button"
            aria-label="切换侧栏"
            onClick={() =>
              window.matchMedia('(max-width: 800px)').matches
                ? setDrawer(!drawer)
                : setCollapsed(!collapsed)
            }
          >
            <PanelLeft size={18} />
          </button>
          <span className="divider" />
          <button className="project" onClick={() => setModal('project')}>
            <Box size={17} />
            {me.project.name}
            <ChevronDown size={14} />
          </button>
          <span className="crumb">
            <ChevronRight size={13} />
            研发工作台
          </span>
          <span className={'connection' + (online ? '' : ' offline')}>
            <i />
            {online ? 'Runner 在线' : 'Runner 离线'}
          </span>
          <button className="permission" onClick={permission} aria-label="我的权限">
            <ShieldCheck size={16} />
            我的权限
          </button>
          <button className="mobile-profile" aria-label="更换身份" onClick={() => setModal('member')}>
            <Avatar id={me.actorId} name={me.name} />
          </button>
        </header>
        <main className={detail ? 'wide' : thread ? 'workbench' : ''}>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {route.startsWith('test/') ? (
            <TestSite route={route} key={route} />
          ) : route === 'checkpoints' && me.mock?.checkpoint ? (
            <Checkpoints />
          ) : route === 'handoffs' ? (
            <Collaboration open={openTask} />
          ) : route === 'observations' ? (
            <Observations />
          ) : route === 'alerts' && me.canDecide ? (
            <Alerts items={alerts} refresh={checkAlerts} />
          ) : route === 'evidence' && me.testEvidence ? (
            <TestQueue />
          ) : route === 'settings' && me.manage ? (
            <Settings me={me} members={members} />
          ) : detail ? (
            task ? (
              <Detail task={task} back={() => open('demo')} />
            ) : (
              !error && <p className="loading">正在读取任务…</p>
            )
          ) : route === 'tasks' ? (
            <TaskList
              compact={false}
              tasks={threads}
              open={(id) => open('thread/' + id)}
              more={() => open('history')}
            />
          ) : route === 'demo' || route === 'history' ? (
            <>
              {route === 'demo' && <Compose me={me} onCreate={openTask} permissions={permission} />}
              <TaskList
                legacy
                compact={route === 'demo'}
                tasks={tasks}
                open={openTask}
                more={() => open(route === 'demo' ? 'history' : 'tasks')}
              />
            </>
          ) : (
            <Chat key={thread} id={thread} me={me} open={open} />
          )}
        </main>
      </div>
      {modal && (
        <Modal
          title={{ member: '切换演示身份', permission: '我的权限', project: '项目概览' }[modal]}
          close={() => setModal(null)}
        >
          {modal === 'member' ? (
            <>
              <p className="subtext">本地演示使用预设身份。切换后会重新读取任务和项目授权。</p>
              {members.map((member) => (
                <button
                  key={member.actorId}
                  aria-label={'切换为 ' + member.name}
                  className="member"
                  onClick={() => {
                    if (me.actorId !== member.actorId) void changeUser(member.actorId)
                    setModal(null)
                  }}
                >
                  <Avatar id={member.actorId} name={member.name} />
                  <b>{member.name}</b>
                  <small>{member.title}</small>
                  {member.actorId === me.actorId && <Tick />}
                </button>
              ))}
            </>
          ) : modal === 'permission' ? (
            <>
              <p className="subtext">
                {me.project.name} · {me.name} · {me.title}
              </p>
              <div className="setting">
                <History size={18} />
                <div>
                  <b>{me.scope.historyMode === 'full' ? '完整 Git 历史' : '授权快照'}</b>
                  <p>
                    {me.scope.historyMode === 'full'
                      ? '远程工作区可读取整仓与可达提交历史。'
                      : '只读取授权目录的当前文件，不含原仓库历史。'}
                  </p>
                </div>
              </div>
              <div className="setting">
                <Layers3 size={18} />
                <div>
                  <b>可读范围</b>
                  <p>{me.scope.readableGlobs.join('、') || '无'}</p>
                </div>
              </div>
              {me.canDecide && (
                <div className="setting">
                  <Bell size={18} />
                  <div>
                    <b>库存服务技术裁决</b>
                    <p>
                      {me.decideOwn ? '有明确的本人任务裁决特授。' : '仅可处理他人的任务。'}
                      需本人查看预警后操作。
                    </p>
                  </div>
                </div>
              )}
              <div className="setting">
                <ShieldCheck size={18} />
                <div>
                  <b>草稿写入范围</b>
                  <p>{me.write.join('、') || '只读，不能修改项目文件'}</p>
                  <p>
                    {me.allowed.includes('style')
                      ? '可查看获准页面改动及检查报告。'
                      : '可查看排障报告。'}
                    {me.createPr
                      ? '可对获准的新任务申请创建本地特性分支和模拟 PR。'
                      : '无权申请创建 PR。'}
                  </p>
                </div>
              </div>
              {me.mock && (
                <div className="setting">
                  <FlaskConical size={18} />
                  <div>
                    <b>模拟环境权限</b>
                    <p>
                      {[
                        me.mock.deploy && '提测',
                        me.mock.publish && '发布',
                        me.mock.rollback && '回滚',
                        me.mock.checkpoint && '品牌验收',
                      ]
                        .filter(Boolean)
                        .join('、') || '无'}
                      。仅限本机样本，具体操作以当前项目条件为准。
                    </p>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <h3 className="project-title">
                <Box size={19} />
                {me.project.name}
              </h3>
              <p className="subtext">{me.project.id} · 本地 Git 样本</p>
              <p>
                样本含冬日活动页、库存刷新逻辑与计价模块。工作 AI 由项目配置，发送前可在输入区确认。
                Docker 容器独立检查改动。提测和上线仅更新本机模拟记录。
              </p>
              <button className="secondary" onClick={permission}>
                查看我的权限
              </button>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}

function App() {
  const [members, setMembers] = useState<Member[]>([])
  const [me, setMe] = useState<SessionInfo | null>(null)
  const [error, setError] = useState('')
  async function login(actorId?: string) {
    try {
      const demo = await request<{ current: string | null; members: Member[] }>('demo')
      setMembers(demo.members)
      if (actorId || !demo.current) {
        await request('session', { actorId: actorId || 'alice' })
        if (actorId) location.hash = 'new'
      }
      setMe(await request<SessionInfo>('me'))
    } catch (e) {
      setError(message(e))
    }
  }
  useEffect(() => {
    void login()
  }, [])
  if (error)
    return (
      <div className="loading">
        {error}
        <button className="quiet" onClick={() => location.reload()}>
          重新连接
        </button>
      </div>
    )
  return me ? (
    <Workspace key={me.actorId} me={me} members={members} changeUser={login} />
  ) : (
    <div className="loading">正在连接 Codify…</div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
