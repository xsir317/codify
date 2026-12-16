export const sampleHead = '3242acf2e700813ddc5852a59a3432e89b11a72c'
export interface ImportJob {
  id: string
  projectId: string
  repository: string
  baseCommitSha: string
}
export interface Metadata {
  directories: string[]
  owners: string | null
}
export interface Ownership {
  path: string
  owner: string
}
export interface Proposal {
  path: string
  owner: string | null
  issue: 'missing' | 'conflict' | 'unmapped' | null
}
export interface Draft extends ImportJob {
  createdBy: string
  state: 'pending' | 'preview' | 'confirmed' | 'failed'
  version: number
  fromVersion: number
  rows: Proposal[]
  warnings: string[]
  confirmed?: Ownership[]
  confirmedBy?: string
}
export interface ImportState {
  rules: Ownership[]
  version: number
  draft: Draft | null
}
