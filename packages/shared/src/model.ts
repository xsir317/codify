import type { Dispatch, Work } from './dispatch.ts'
import type { RepoGrant } from './scope.ts'

export interface Project {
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
  | 'READY'
  | 'DELIVERING'
  | 'COMPLETED'
  | 'FAILED'
  | 'BLOCKED'
  | 'CANCELLED'
export type CreateRequest = Work & { instruction: string }
export interface Revision {
  id: string
  createdAt: string
  request: CreateRequest
  baseCommitSha: string
  policyVersion: string
}
export interface Diagnosis {
  file: string
  intervalMs: number
  line: number
  commit: string | null
}
export type Failure = 'cleanup' | 'sandbox' | 'invalid' | 'timeout' | 'cancelled' | 'interrupted'
export type RunResult = (
  | { ok: true; diagnosis: Diagnosis; cleaned: true }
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
  revisions: Revision[]
  attempts: Attempt[]
  events: TaskEvent[]
}
export const progressLabels = {
  prepared: '已准备授权工作区，宿主保留了独立基线',
  diagnosing: '正在核对库存请求的频率和可用历史',
  checking: '工作已结束，正在核对结果和实际文件',
}
export type Step = keyof typeof progressLabels
export const terminal = (status: TaskStatus) =>
  ['COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED'].includes(status)
