import type { ImportJob, Metadata } from './assets.ts'
import type { Dispatch, Target } from './dispatch.ts'
import type { RunResult, Step } from './model.ts'

export type NodeAction =
  | { type: 'metadata'; job: ImportJob; metadata: Metadata | null }
  | { type: 'next' }
  | { type: 'heartbeat' | 'orphan'; target: Target }
  | { type: 'reconcile'; target: Target; steps: Step[]; result: RunResult }
  | { type: 'accept' | 'started'; target: Target }
  | { type: 'progress'; target: Target; seq: number; step: Step }
  | { type: 'result'; target: Target; result: RunResult }
  | { type: 'decline'; target: Target }
export type Reply =
  | { type: 'import'; job: ImportJob }
  | { type: 'idle' | 'ok' | 'stop' }
  | { type: 'reconcile'; target: Target }
  | { type: 'lease'; until: number }
  | { type: 'dispatch'; target: Target; packet: Dispatch }
  | { type: 'start'; until: number }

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
