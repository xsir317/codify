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
