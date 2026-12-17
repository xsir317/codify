import type { Patch, Change, PagePreview } from './artifacts.ts'
import type { TaskView } from './views.ts'

export const projectModes = ['activity', 'brand', 'pr'] as const
export type ProjectMode = (typeof projectModes)[number]
export interface ThreadSummary {
  id: string
  project: ProjectMode
  title: string
  status: 'OPEN' | 'CLOSED'
  updatedAt: string
  sourceId?: string
}
export interface ThreadTurn {
  clientMessageId: string
  text: string
  answer: string
  at: string
  runId?: string
  intent?: 'DEPLOY_TEST' | 'PUBLISH' | 'ROLLBACK' | 'PR'
}
export interface CandidateView {
  id: string
  number: number
  runId: string
  revisionId: string
  digest: string
  patch: Patch | null
  preview: PagePreview | null
  delta: Change[]
  at: string
}
export interface ThreadView extends ThreadSummary {
  version: string
  turns: ThreadTurn[]
  runs: TaskView[]
  candidates: CandidateView[]
  canClose: boolean
  closeReason?: string
}
