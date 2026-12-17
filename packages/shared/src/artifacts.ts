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

export interface Patch {
  changes: Change[]
  /** Host-observed delta against the previous candidate, including reversions. */
  incremental?: Change[]
  impact?: Impact
  exitCode: number | null
  untested: string[]
}
export interface PagePreview {
  title: string
  accent: boolean
  timestampLabel?: string
  compact?: boolean
}
