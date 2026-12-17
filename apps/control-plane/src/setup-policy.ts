import { z } from 'zod'
import { ApiError } from './api-error.ts'
import {
  activeSetup,
  setupImpact,
  setupImages,
  setupInitializers,
  setupTests,
  type SetupConfig,
  type ProjectSetupState,
} from '../../../packages/shared/src/project-setup.ts'

const revision = z.number().int().nonnegative()
export const setupInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('DRAFT'),
    revision,
    config: z.strictObject({
      image: z
        .string()
        .trim()
        .regex(/^[a-z0-9][a-z0-9._/-]*:[a-z0-9][a-z0-9.-]*$/)
        .max(96),
      initialize: z.enum(setupInitializers),
      test: z.enum(setupTests),
      guide: z.string().trim().min(1).max(1500),
      brand: z.boolean(),
    }),
    reason: z.string().trim().min(1).max(200),
  }),
  z.strictObject({ action: z.enum(['VALIDATE', 'ACTIVATE', 'DISCARD']), revision }),
])

export function validateSetup(config: SetupConfig): string[] {
  const errors: string[] = []
  if (!setupImages.some((name) => name === config.image))
    errors.push('当前演示环境没有该镜像，请选择已登记的开发镜像。')
  if (config.initialize.split(' ')[0] !== config.test.split(' ')[0])
    errors.push('初始化和测试请使用同一种包管理器。')
  return errors
}

export function changeSetup(
  state: ProjectSetupState,
  input: z.infer<typeof setupInput>,
  actor: string,
): ProjectSetupState {
  if (input.revision !== state.revision) throw new ApiError(409, '配置或草稿已变化，请重新载入。')
  const revision = state.revision + 1
  const { draft, history } = state
  const current = activeSetup({ setup: state })
  if (input.action === 'DRAFT') {
    const { config, reason } = input
    if (!Object.values(setupImpact(current.config, config)).some(Boolean))
      throw new ApiError(400, '配置没有变更。')
    return { revision, history, draft: { config, reason, actor } }
  }
  if (!draft) throw new ApiError(409, '当前没有草稿。')
  if (input.action === 'DISCARD') return { revision, history }
  const errors = validateSetup(draft.config)
  if (input.action === 'VALIDATE') return { revision, history, draft: { ...draft, errors } }
  if (draft.errors?.length !== 0 || errors.length)
    throw new ApiError(409, '请先验证当前草稿并排除错误。')
  const impact = setupImpact(current.config, draft.config)
  const version = {
    version: current.version + 1,
    environmentVersion: current.environmentVersion + Number(impact.environment),
    workflowVersion: current.workflowVersion + Number(impact.workflow),
    config: draft.config,
    reason: draft.reason,
    actor,
    at: new Date().toISOString(),
  }
  return { revision, history: [...history, version] }
}
