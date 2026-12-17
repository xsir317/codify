import type { DeliveryRecord } from './delivery.ts'
import type { Hold, Review } from './review.ts'
import type { ProjectMode } from './threads.ts'
import type { Patch, Change } from './artifacts.ts'
import type { Dispatch, Work } from './dispatch.ts'
import type { RepoGrant } from './scope.ts'

export interface Project {
  setup?: import('./project-setup.ts').ProjectSetupState
  id: string
  name: string
  baseCommitSha: string
  policyVersion: number
}

export interface Role {
  actorId: string
  projectId: string
  name: string
  title: string
  active: boolean
  version: number
  repo: RepoGrant
  mock?: { deploy: boolean; publish: boolean; rollback: boolean; checkpoint?: boolean }
  manage?: boolean
  testEvidence?: boolean
  demoTestRead?: boolean
  demoTestRevision?: number
  decide?: string[]
  decideOwn?: string[]
  contextRead?: string[]
  createPr?: boolean
  canCreate: boolean
  observe: boolean
}

export type TaskStatus =
  | 'CREATED'
  | 'REVIEWING'
  | 'QUEUED'
  | 'DISPATCHED'
  | 'RUNNING'
  | 'CHECKING'
  | 'AWAITING_SCOPE'
  | 'AWAITING_REVISION'
  | 'WAITING_EVIDENCE'
  | 'ESCALATED'
  | 'PAUSED'
  | 'READY'
  | 'DELIVERING'
  | 'COMPLETED'
  | 'FAILED'
  | 'BLOCKED'
  | 'CANCELLED'
export type CreateRequest = {
  kind: Work['kind'] | 'production' | 'mixed' | 'dependency'
  instruction: string
}
export type Access = {
  decision: 'ALLOW' | 'PARTIAL_ALLOW' | 'ESCALATE_COLLAB' | 'DENY'
  work: Work | null
  reason: string
}
export type ScopeChoice = 'INDEPENDENT' | 'RESOLVED'
export interface Handoff {
  topic?: 'dependency'
  approval?: string
  id: string
  version: number
  recipient: 'alice'
  proposal: string
  status: 'DRAFT' | 'SENT' | 'ACCEPTED' | 'DECLINED' | 'DONE' | 'WITHDRAWN'
  sentAt?: string
  childId?: string
  feedback?: string
  reference?: string
}
export interface Workflow {
  setupCheck?: { environmentVersion: number; candidateId: string; digest: string; at: string }
  archived?: boolean
  chat?: {
    setupVersion?: number
    environmentVersion?: number
    syncFrom?: string
    unchanged?: boolean
    threadId: string
    agentSessionRef?: string
    openCodePage?: import('./opencode-page.ts').OpenCodeEdit
    agentRequest?: import('./dispatch.ts').AgentTarget
    registeredBase?: string
    project: ProjectMode
    parent?: { id: string; digest: string; changes: Change[] }
  }
  delivery?: DeliveryRecord
  origin?: { taskId: string; handoffId: string }
  observation?: { revisionId: string; publishedAt: string }
  appeals?: { holdId: string; revisionId: string; actorId: string; evidence: string; at: string }[]
  evidence?: {
    revisionId: string
    reviewId: string
    subjectDigest: string
    actorId: string
    roleVersion: number
    outcome: 'PASS' | 'FAIL'
    detail: string
    createdAt: string
  }[]
  reviews?: Review[]
  holds?: Hold[]
  scope?: { choice: ScopeChoice; revisionId: string; at: string; actorId: string }
  handoff?: Handoff
}
export interface Revision {
  parentId?: string
  holdId?: string
  id: string
  createdAt: string
  request: CreateRequest
  access?: Access
  baseCommitSha: string
  policyVersion: string
}
export interface Diagnosis {
  file: string
  intervalMs: number
  line: number
  commit: string | null
}
export type Failure =
  | 'scope'
  | 'cleanup'
  | 'sandbox'
  | 'invalid'
  | 'timeout'
  | 'cancelled'
  | 'interrupted'
export type RunResult = (
  | { ok: true; diagnosis: Diagnosis; patch?: never; cleaned: true }
  | { ok: true; diagnosis: null; patch: Patch; cleaned: true }
  | { ok: false; reason: Failure; cleaned: boolean }
) & { elapsedMs: number }
export interface Attempt {
  id: string
  revisionId: string
  packet: Dispatch
  acceptedAt: string | null
  startedAt: string | null
  finishedAt: string | null
  localSeq: number
  result: RunResult | null
  leaseUntil?: number
  stop?: { reason: 'cancelled' | 'revoked'; askedAt: number; latencyMs: number | null }
}
export interface TaskEvent {
  seq: number
  at: string
  revisionId: string
  attemptId: string | null
  status: TaskStatus
  source: 'control' | 'runner' | 'agent' | 'review' | 'human'
  message: string
}
export interface Task {
  id: string
  projectId: string
  actorId: string
  status: TaskStatus
  createdAt: string
  workflow: Workflow
  revisions: Revision[]
  attempts: Attempt[]
  events: TaskEvent[]
}
export const progressLabels = {
  prepared: '已准备授权工作区，宿主保留了独立基线',
  diagnosing: '正在核对库存请求的频率和可用历史',
  editing: '正在修改已获准的项目文件',
  testing: '正在隔离环境运行样本检查',
  checking: '工作已结束，正在核对结果和实际文件',
}
export type Step = keyof typeof progressLabels
export const terminal = (status: TaskStatus) =>
  ['COMPLETED', 'ESCALATED', 'FAILED', 'BLOCKED', 'CANCELLED'].includes(status)
