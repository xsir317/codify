import type { Impact } from './review.ts'
export interface Content {
  mode: '100644' | '100755'
  text: string
}
export interface ProjectFile extends Content {
  path: string
}

export interface Change {
  path: string
  before: Content | null
  after: Content | null
}

export type Inspection =
  | { safe: true; changes: Change[] }
  | { safe: false; changes: []; blockedCount: number }

export interface Verification {
  phase: 'red' | 'green' | 'regression'
  exitCode: number | null
  requests?: number
  detail: string
}
export interface Patch {
  verification?: Verification[]
  changes: Change[]
  /** Host-observed delta against the previous candidate, including reversions. */
  incremental?: Change[]
  impact?: Impact
  exitCode: number | null
  untested: string[]
}
export interface PagePreview {
  title: string
  buttonLabel?: string
  accent: boolean
  timestampLabel?: string
  compact?: boolean
  dedupe?: boolean
}
