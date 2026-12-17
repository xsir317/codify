import type { Approval, DeliveryJob, DeliverySpec, DeliveryStep, Finding } from './delivery.ts'
type Binding = { taskId: string; deliveryId: string; step: DeliveryStep }
export type DeliveryAction = Binding &
  (
    | { type: 'delivery:authorize'; specDigest: string; commit: string }
    | { type: 'delivery:blocked' }
    | { type: 'delivery:receipt'; commandId: string; commit: string; finding: Finding }
  )
export type DeliveryOrder =
  | { type: 'delivery'; job: DeliveryJob; step: DeliveryStep }
  | { type: 'delivery:probe'; spec: DeliverySpec; step: DeliveryStep; commandId: string; commit: string }
import type { ImportJob, Metadata } from './assets.ts'
import type { Dispatch, Target } from './dispatch.ts'
import type { MainSyncRequest, MainSyncResult } from './main-sync.ts'
import type { RunResult, Step } from './model.ts'

export type NodeAction =
  | DeliveryAction
  | { type: 'metadata'; job: ImportJob; metadata: Metadata | null }
  | { type: 'next' }
  | { type: 'heartbeat' | 'orphan'; target: Target }
  | { type: 'reconcile'; target: Target; steps: Step[]; result: RunResult }
  | { type: 'accept' | 'started'; target: Target }
  | { type: 'progress'; target: Target; seq: number; step: Step }
  | { type: 'result'; target: Target; result: RunResult }
  | { type: 'decline'; target: Target }
export type Reply =
  | DeliveryOrder
  | { type: 'delivery:approved'; approval: Approval }
  | { type: 'import'; job: ImportJob }
  | { type: 'idle' | 'ok' | 'stop' }
  | { type: 'reconcile'; target: Target }
  | { type: 'lease'; until: number }
  | { type: 'dispatch'; target: Target; packet: Dispatch }
  | { type: 'start'; until: number }

// Independent read-only requests over the paired socket. The caller may supply
// the pinned base but never a repository path, branch name or target SHA.
export type MainQuery =
  | { type: 'main:query'; projectId: string }
  | { type: 'main:sync'; request: MainSyncRequest }
export type MainAnswer =
  | { type: 'main:answer'; projectId: string; sha: string | null }
  | { type: 'main:sync-answer'; projectId: string; base: string; result: MainSyncResult | null }

export const maxChannelBytes = 262144

export interface Envelope<T> {
  version: 1
  sessionId: string
  id: string
  sentAt: number
  data: T
}
export function checkEnvelope(envelope: Envelope<unknown>, sessionId: string, now: number) {
  if (
    envelope.version !== 1 ||
    envelope.sessionId !== sessionId ||
    !Number.isFinite(envelope.sentAt) ||
    Math.abs(now - envelope.sentAt) > 15000 ||
    typeof envelope.id !== 'string' ||
    !envelope.id ||
    envelope.id.length > 64
  )
    throw new Error('执行会话或时效不匹配')
}
