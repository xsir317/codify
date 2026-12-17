import { z } from 'zod'
import type { Project, Role, TaskStatus } from '../../../packages/shared/src/model.ts'
import { activeSetup } from '../../../packages/shared/src/project-setup.ts'
import type { ProjectMode } from '../../../packages/shared/src/threads.ts'

export const workflows = {
  activity: { version: 1, steps: ['DEPLOY_TEST', 'PUBLISH'] },
  brand: { version: 1, steps: ['DEPLOY_TEST', 'REQUEST_BRAND', 'PUBLISH'], reviewer: 'carol' },
  pr: { version: 1, steps: ['PR'] },
} as const satisfies Record<
  ProjectMode,
  { version: number; steps: readonly string[]; reviewer?: string }
>

export function releaseWorkflow(mode: 'activity' | 'brand', project?: Project) {
  // The separate brand demo always requires its designated checkpoint.
  if (mode === 'brand') return { version: workflows.brand.version, brand: true }
  const setup = activeSetup(project ?? {})
  return { version: setup.workflowVersion, brand: setup.config.brand }
}

export function mockGrants(role: Role): NonNullable<Role['mock']> {
  const none = { deploy: false, publish: false, rollback: false }
  if (!role.active) return none
  if (role.mock) return role.mock
  // 迁移前的演示身份没有 mock 字段。显式撤权总是优先。
  if (role.actorId === 'mira') return { deploy: true, publish: true, rollback: true }
  if (role.actorId === 'lin') return { ...none, deploy: true }
  if (role.actorId === 'carol') return { ...none, checkpoint: true }
  return none
}

export const bindingInput = z.string().regex(/^[a-f0-9]{64}$/)
export const releaseInput = z.union([
  z.strictObject({ action: z.enum(['DEPLOY_TEST', 'REQUEST_BRAND', 'CHECK']), binding: bindingInput }),
  z.strictObject({
    action: z.enum(['PUBLISH', 'ROLLBACK']),
    binding: bindingInput,
    confirmed: z.literal(true),
  }),
])

export function executionBlock(status: 'OPEN' | 'CLOSED', runs: TaskStatus[]) {
  if (status === 'CLOSED') return '对话已关闭，仅可回看。'
  if (runs.includes('PAUSED')) return '技术评审已暂停交付，请查看依据并等待有权人员处理。'
  if (runs.includes('WAITING_EVIDENCE')) return '请先补证并申请复核。'
  if (runs.includes('AWAITING_REVISION')) return '请先回应技术意见并完成修订。'
  if (
    runs.some((s) =>
      [
        'CREATED',
        'REVIEWING',
        'QUEUED',
        'DISPATCHED',
        'RUNNING',
        'CHECKING',
        'DELIVERING',
        'AWAITING_SCOPE',
      ].includes(s),
    )
  )
    return '仍有工作进行中，请完成后再操作。'
}
