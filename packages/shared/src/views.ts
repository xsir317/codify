import type { DeliveryView } from './delivery.ts'
import { terminal } from './model.ts'
import type { PublicReview } from './review.ts'
import type { PagePreview, Patch } from './artifacts.ts'
import type { Role, CreateRequest, Handoff, Access, Diagnosis, TaskEvent, TaskStatus } from './model.ts'
import type { GitScope } from './scope.ts'
import type { Work } from './dispatch.ts'

export const titles: Record<CreateRequest['kind'], string> = {
  diagnose: '排查库存轮询',
  style: '调整按钮样式',
  copy: '修改活动文案',
  timestamp: '显示上次取数时间',
  label: '澄清库存时间标签',
  compact: '适配小屏排版',
  dedupe: '避免连续点击重复请求',
  mixed: '改按钮和计价',
  price: '修改计价规则',
  dependency: '新增导出依赖',
  regional: '小范围活动',
  global: '开放全球活动',
  realtime: '展示实时库存',
  poll: '全球每秒回源',
  local: '刷新本地数据',
  cache: '缓存 60 秒',
  compat: '调整库存字段',
  production: '写入线上数据',
}
export type Member = { actorId: string; name: string; title: string }
export interface SessionInfo extends Member {
  setup?: { version: number; environmentVersion: number; guide: string }
  project: { id: string; name: string }
  scope: GitScope
  allowed: Work['kind'][]
  write: string[]
  createPr: boolean
  mock?: Role['mock']
  roleVersion: number
  manage: boolean
  testEvidence: boolean
  canDecide: boolean
  decideOwn: boolean
  online: boolean
}

export interface TaskSummary {
  id: string
  title: string
  kind: CreateRequest['kind']
  actorId: string
  status: TaskStatus
  createdAt: string
  version: number
}

export interface Observed {
  id: string
  title: string
  requester: string
  status: TaskStatus
  preview: PagePreview | null
  at: string
  checksPassed: boolean
}
export interface HandoffItem extends Handoff {
  mine: boolean
  archived: boolean
  threadId?: string
  requester: string
  progress?: TaskStatus
  parentId?: string
}
export interface TaskView extends TaskSummary {
  baseCommitSha: string
  canDownload: boolean
  canDeliver: boolean
  recheckDelivery?: boolean
  deliveryPlan?: Pick<DeliveryView, 'title' | 'body' | 'branch' | 'base'>
  delivery?: DeliveryView
  canObserve: boolean
  observing: boolean
  preview: PagePreview | null
  omitted: boolean
  instruction: string
  reviews: PublicReview[]
  advice: {
    name: string
    choice: import('./review.ts').Choice
    reason: string
    own: boolean
    at: string
    revisionId: string
  }[]
  access?: Access
  handoff?: Omit<Handoff, 'childId'>
  historyMode: GitScope['historyMode']
  workspaceMode: GitScope['workspaceMode']
  conclusion: string
  diagnosis: Diagnosis | null
  patch: Patch | null
  events: TaskEvent[]
  elapsedMs: number | null
  cleaned: boolean | null
  revisionId: string
  history: {
    id: string
    title: string
    instruction: string
    createdAt: string
    attemptCount: number
    patch: Patch | null
  }[]
  revisionCount: number
  attemptCount: number
  stopping: boolean
}
export interface EvidenceRequest {
  taskId: string
  reviewId: string
  version: number
  title: string
  subject: string
  required: string[]
}
export function followTask(item: TaskView) {
  return (
    !terminal(item.status) ||
    !!(item.handoff && ['DRAFT', 'SENT', 'ACCEPTED'].includes(item.handoff.status))
  )
}
