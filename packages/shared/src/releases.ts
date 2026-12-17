import type { PagePreview, Verification } from './artifacts.ts'

export type MockAction = 'DEPLOY_TEST' | 'PUBLISH' | 'ROLLBACK'
export type ReleaseAction = MockAction | 'REQUEST_BRAND' | 'CHECK'
export type ReleaseCommand = {
  action: ReleaseAction
  binding: string
  confirmed?: true
}
export interface ReleaseOption {
  binding?: string
  reason?: string
  target?: number
  recheckCandidateId?: string
}
export interface ReleasePointer {
  generation: number
  // 其他任务仅显示共享环境已被占用。未核对的回执不算成功。
  other?: boolean
  number?: number
  deliveryId?: string
  action?: MockAction
}
export interface ReleaseRecord {
  id: string
  action: MockAction
  status: 'SUCCEEDED' | 'UNKNOWN' | 'FAILED'
  number: number
  actor: string
  at: string
  generation?: number
  previous?: number
  testId?: string
}
export type BrandStatus = 'PENDING' | 'PASS' | 'REVISE'
export interface ReleaseView {
  simulated: true
  workflowVersion: number
  draft?: number
  progress: '无改动' | '开发中 · 未测试' | '测试中' | '已上线' | '待核对'
  test: ReleasePointer
  live: ReleasePointer
  next?: ReleaseAction
  hint: string
  actions: Record<ReleaseAction, ReleaseOption>
  history: ReleaseRecord[]
  brand?: { reviewer: string; status?: BrandStatus }
}
export interface TestPage {
  simulated: true
  number: number
  generation: number
  preview: PagePreview | null
  verification: Verification[]
  untested: string[]
}
export interface BrandRequest extends TestPage {
  threadId: string
  binding: string
}
