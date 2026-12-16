import type { ContextSnapshot, Slot } from './context.ts'

export type Impact =
  | { type: 'NONE' | 'LOCAL' | 'EXPLORE' }
  | { type: 'READ' | 'WRITE'; audience: 'regional' | 'global'; seconds: number }
  | { type: 'CONTRACT'; evidence: 'PASS' | 'FAIL' | null }

export interface ReviewTarget {
  projectId: string
  taskId: string
  revisionId: string
  stage: 'PLAN' | 'CHANGE'
  action: 'EXECUTE' | 'DELIVER'
  subjectDigest: string
  scopeHash: string
  environment: 'production'
  impact: Impact
  service: 'inventory' | 'pricing' | 'page'
}
export interface ReviewCase {
  target: ReviewTarget
  snapshot: ContextSnapshot
  coverage: string[]
}
export type Risk = 'PROCEED' | 'VERIFY' | 'PAUSE'
export interface Finding {
  decision: Risk
  summary: string
  inference: string
  required: string[]
  facts: { slot: Slot; id: string }[]
}
export type FailureCode = 'INVALID' | 'UNAVAILABLE' | 'TIMEOUT'
export interface Review {
  id: string
  target: ReviewTarget
  createdAt: string
  snapshotId: string
  snapshotDigest: string
  profileVersion: number
  validUntil: string | null
  policyVersion: string
  reviewerVersion: string
  coverage: string[]
  binding: string
  previous?: string
  result: Finding | null
  failure: FailureCode | null
}
export interface HoldVersion {
  version: number
  reviewId: string
  revisionId: string
  openedAt: string
  notices?: { actorId: string; at: string }[]
  views?: { actorId: string; at: string; proof: string; roleVersion: number }[]
  decision?: Decision
}
export interface Hold {
  id: string
  action: ReviewTarget['action']
  service: ReviewTarget['service']
  versions: HoldVersion[]
}
export interface PublicReview {
  id: string
  revisionId: string
  stage: ReviewTarget['stage']
  action: ReviewTarget['action']
  decision: Risk | null
  summary: string
  required: string[]
  createdAt: string
}
export type Choice = 'APPROVE' | 'REVISE' | 'REJECT'
export interface Decision {
  actorId: string
  roleVersion: number
  own: boolean
  binding: string
  requestDigest: string
  at: string
  expiresAt: string
  choice: Choice
  reason: string
  status: import('./model.ts').TaskStatus
}
export interface AlertItem {
  id: string
  taskId: string
  version: number
  reviewId: string
  action: ReviewTarget['action']
  service: ReviewTarget['service']
  title: string
  requester: string
  own: boolean
  openedAt: string
}
export interface AlertDetail extends AlertItem {
  patch: import('./artifacts.ts').Patch | null
  previousPatch: import('./artifacts.ts').Patch | null
  binding: string
  receipt: string
  summary: string
  inference: string
  required: string[]
  metrics: Pick<
    import('./context.ts').Rated,
    'slot' | 'unit' | 'definition' | 'value' | 'observedAt' | 'source' | 'basis' | 'validUntil'
  >[]
  subject: string
  revision: number
  capturedAt: string
  instruction: string
  appeal: string | null
  canApprove: boolean
  history: { choice: Choice; reason: string; at: string; actorId: string }[]
}
export interface PastDecision extends AlertItem {
  revision: number
  choice: Choice
  result: Decision['status']
  reason: string
  actor: string
  noticedAt: string | null
  viewedAt: string | null
  decidedAt: string
  summary: string
  inference: string | null
}
