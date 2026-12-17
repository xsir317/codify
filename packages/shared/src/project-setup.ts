// These names identify the demo adapter's built-in recipes. They are never shell input.
export const setupImages = ['demo/node:22', 'demo/node:24'] as const
export const setupInitializers = ['npm ci', 'pnpm install --frozen-lockfile'] as const
export const setupTests = ['npm test', 'npm run test:ci', 'pnpm test', 'pnpm test:ci'] as const

export interface SetupConfig {
  image: string
  initialize: (typeof setupInitializers)[number]
  test: (typeof setupTests)[number]
  guide: string
  brand: boolean
}
export interface SetupVersion {
  version: number
  environmentVersion: number
  workflowVersion: number
  config: SetupConfig
  actor: string
  reason: string
  at?: string
}
export interface ProjectSetupState {
  revision: number
  history: SetupVersion[]
  draft?: {
    config: SetupConfig
    reason: string
    errors?: string[]
    actor: string
  }
}
export interface ProjectSetupView extends ProjectSetupState {
  openTasks: number
  activityTasks: number
}
export const initialSetup: ProjectSetupState = {
  revision: 0,
  history: [
    {
      version: 1,
      environmentVersion: 1,
      workflowVersion: 1,
      actor: 'sample',
      reason: '演示项目初始配置',
      config: {
        image: setupImages[0],
        initialize: setupInitializers[0],
        test: setupTests[0],
        guide:
          '活动页如有 index.template.html，修改模板并重新生成页面，否则直接维护 HTML。页面改动需要检查按钮交互和小屏显示。',
        brand: false,
      },
    },
  ],
}

export function activeSetup({ setup = initialSetup }: { setup?: ProjectSetupState }) {
  return setup.history.at(-1)!
}

export function setupImpact(from: SetupConfig, to: SetupConfig) {
  return {
    guide: from.guide !== to.guide,
    environment: from.image !== to.image || from.initialize !== to.initialize || from.test !== to.test,
    workflow: from.brand !== to.brand,
  }
}
