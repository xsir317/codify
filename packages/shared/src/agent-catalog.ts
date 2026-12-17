import { agentFileAccept, agentFileMime, maxAgentFileBytes, maxAgentFiles } from './agent-files.ts'
import { openCodeModel } from './opencode.ts'
import type { ProjectMode } from './threads.ts'

const features = [
  'images',
  'files',
  'progress',
  'textDelta',
  'toolSummary',
  'artifacts',
  'usage',
  'questions',
  'steer',
  'queue',
  'forceStop',
] as const

export type AgentCapabilities = Record<(typeof features)[number], boolean>
type Option = { id: string; label: string }
export type AgentModel = Option & {
  efforts: Option[]
  defaultEffortId?: string
  inputLimits?: { maxFiles: number; maxFileBytes: number; formats: string[] }
  capabilities: AgentCapabilities
}
export interface AgentWorkbench {
  projects?: ProjectMode[]
  projectHint?: string
  mainEnvironment?: boolean
  freshMain?: boolean
  singleLine?: boolean
  maxChars?: number
  welcome?: string
  placeholder?: string
  examples?: string[]
  steerHint?: string
  dataNotice?: string
}
export interface AgentProbe {
  workbench?: AgentWorkbench
  transports?: Array<Option & { description?: string }>
  external?: {
    destination: string
    online: boolean
    description?: string
    onlineHint?: string
    offlineHint?: string
  }
  engine: string
  label: string
  contractVersion: number
  adapterVersion: string
  engineVersion: string
  canSwitchModelInSession: boolean
  canChangeEffortPerTurn: boolean
  models: AgentModel[]
}
type ProbeInput = Omit<AgentProbe, 'models'> & {
  models: (Omit<AgentModel, 'capabilities'> & { capabilities: Partial<AgentCapabilities> })[]
}
export type AgentChoice = { modelId?: string; effortId?: string }
export type BoundModel = { engine: string; modelId: string; effortId?: string }
export type AgentOptions = BoundModel & {
  workbench?: AgentWorkbench
  external?: AgentProbe['external'] & Pick<AgentPolicy, 'transport'>
  label: string
  settingsVersion: number
  models: AgentModel[]
  allowModel: boolean
  allowEffort: boolean
  capabilities: AgentCapabilities
  warning?: string
}
export interface AgentPolicy {
  engine: string
  transport?: string
  defaultModelId: string
  allowModel: boolean
  allowEffort: boolean
  models: Array<{ id: string; efforts: string[]; defaultEffortId?: string }>
}
export interface AgentSettings {
  version: number
  engine: string
  policies: AgentPolicy[]
  updatedBy?: string
}

function capabilities(input: Partial<AgentCapabilities>) {
  return Object.fromEntries(features.map((key) => [key, input[key] === true])) as AgentCapabilities
}

function uniqueOptions(options: Option[]) {
  if (
    new Set(options.map((o) => o.id)).size !== options.length ||
    options.some((o) => !o.id || !o.label)
  )
    throw new Error('模型或档位缺少标识或有重复。')
}

export function agentRegistry(adapters: { probe(): ProbeInput }[]) {
  const registered = new Map<string, AgentProbe>()
  for (const adapter of adapters) {
    const raw = adapter.probe()
    if (raw.contractVersion !== 1) throw new Error('不支持此工作 AI 契约版本。')
    if (!raw.engine || registered.has(raw.engine)) throw new Error('工作引擎未命名或重复登记。')
    if (!raw.models.length) throw new Error('工作引擎没有可用模型。')
    if (raw.transports) uniqueOptions(raw.transports)
    const limit = raw.workbench?.maxChars
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000))
      throw new Error('工作 AI 的消息长度限制无效。')
    uniqueOptions(raw.models)
    const models = raw.models.map((model) => {
      uniqueOptions(model.efforts)
      if (
        model.defaultEffortId !== undefined &&
        !model.efforts.some((e) => e.id === model.defaultEffortId)
      )
        throw new Error('默认强度未登记。')
      return { ...model, capabilities: capabilities(model.capabilities) }
    })
    registered.set(raw.engine, structuredClone({ ...raw, models }))
  }
  return {
    probe(engine: string) {
      const details = registered.get(engine)
      if (!details) throw new Error('工作引擎未登记。')
      return structuredClone(details)
    },
    list: () => structuredClone([...registered.values()]),
  }
}

function mockInputLimits(images: boolean) {
  return {
    maxFiles: maxAgentFiles,
    maxFileBytes: maxAgentFileBytes,
    formats: agentFileAccept
      .split(',')
      .filter((ext) => images || !agentFileMime('file' + ext)?.startsWith('image/')),
  }
}

const full = capabilities(Object.fromEntries(features.map((key) => [key, true])))
const mockExamples = [
  '分析活动页面',
  '规划活动结束页',
  '库存为什么慢，先查别改',
  '只加上次更新时间，别改频率',
  '修改按钮样式',
  '检查开发环境',
  '排查测试账号活动资格',
  '导出多工作表 Excel',
]
const mockWorkbench: AgentWorkbench = {
  mainEnvironment: true,
  freshMain: true,
  singleLine: false,
  welcome: '直接提问或描述改动。工作 AI 仅模拟活动页开发。',
  placeholder: '例如，活动页的库存为什么更新得慢？',
  examples: mockExamples,
}
const registry = agentRegistry([
  {
    probe: () => ({
      engine: 'mock-opencode',
      label: '模拟 OpenCode',
      workbench: {
        ...mockWorkbench,
        examples: [...mockExamples, '生成活动报表'],
        steerHint: '可补充「只调移动端」或「保留顶部导航」。',
      },
      contractVersion: 1,
      adapterVersion: '1.0',
      engineVersion: 'mock-1',
      canSwitchModelInSession: true,
      canChangeEffortPerTurn: true,
      models: [
        {
          id: 'demo-vision',
          label: '图文模型',
          efforts: [
            { id: 'standard', label: '标准' },
            { id: 'deep', label: '深入' },
          ],
          defaultEffortId: 'standard',
          inputLimits: mockInputLimits(true),
          capabilities: full,
        },
        {
          id: 'demo-text',
          label: '文本模型',
          efforts: [],
          inputLimits: mockInputLimits(false),
          capabilities: { ...full, images: false },
        },
      ],
    }),
  },
  {
    probe: () => ({
      engine: 'mock-text',
      label: '模拟纯文本',
      workbench: mockWorkbench,
      contractVersion: 1,
      adapterVersion: '1.0',
      engineVersion: 'mock-1',
      canSwitchModelInSession: false,
      canChangeEffortPerTurn: false,
      models: [{ id: 'demo-basic', label: '基础模型', efforts: [], capabilities: {} }],
    }),
  },
  {
    probe: () => ({
      engine: 'opencode',
      label: 'OpenCode · 本机',
      transports: [
        {
          id: 'auto',
          label: '自动（推荐）',
          description: '优先 ACP。仅在握手通信失败且确认请求尚未发出时，尝试一次备用方式 CLI。',
        },
        { id: 'acp', label: '固定 ACP', description: '固定方式不可用时，本轮停止，不会自动切换。' },
        { id: 'cli', label: '固定 CLI', description: '固定方式不可用时，本轮停止，不会自动切换。' },
      ],
      workbench: {
        projects: ['activity'],
        projectHint: '当前工作 AI 仅接入普通活动页。请选择普通活动页，或请项目负责人切换工作引擎。',
        freshMain: false,
        mainEnvironment: false,
        singleLine: true,
        welcome: '在普通活动页里讨论方案，或直接指定新的标题或按钮文案。提测、上线和回滚均为模拟。',
        placeholder: '例如，把活动页标题改为「暖冬特惠」',
        examples: [
          '活动页的标题和按钮文案是什么？先不修改。',
          '把活动页标题改为「暖冬特惠」',
          '把按钮文案改为「查询库存」',
        ],
        dataNotice: '消息和示例页面将发往',
      },
      external: {
        destination: openCodeModel,
        online: false,
        onlineHint: '本机桥接已连接',
        offlineHint: '本机桥接未连接，请启动后刷新',
        description:
          '成员的消息和活动页样本会发送到此服务，可能产生费用。只开放普通活动页的讨论、标题和按钮文案修改。请仅使用合成内容，提测、上线和回滚仍为模拟。',
      },
      contractVersion: 1,
      adapterVersion: '1.0',
      engineVersion: '待连接',
      canSwitchModelInSession: false,
      canChangeEffortPerTurn: false,
      models: [
        {
          id: openCodeModel,
          label: 'Kimi K3.1 Pro',
          efforts: [],
          capabilities: { progress: true, toolSummary: true },
        },
      ],
    }),
  },
])
export const probeAgent = registry.probe
export const agentProbes = registry.list
export const initialAgentSettings: AgentSettings = {
  version: 1,
  engine: 'mock-opencode',
  policies: agentProbes().map(({ engine, models, transports }) => ({
    engine,
    ...(transports?.[0] && { transport: transports[0].id }),
    allowModel: models.length > 1,
    allowEffort: models.some((m) => m.efforts.length > 1),
    defaultModelId: models[0]!.id,
    models: models.map(({ id, efforts, defaultEffortId }) => ({
      id,
      efforts: efforts.map((e) => e.id),
      ...(defaultEffortId ? { defaultEffortId } : {}),
    })),
  })),
}

// A binding pins the engine. Re-read its transport and model rules for each turn.
export function agentOptions(
  settings: AgentSettings,
  bound?: BoundModel,
  choice: AgentChoice = {},
): AgentOptions {
  const engine = bound?.engine ?? settings.engine
  const probe = probeAgent(engine)
  const policy = settings.policies.find((p) => p.engine === engine)
  if (!policy) throw new Error('当前工作引擎缺少项目配置。')
  const transport = policy.transport ?? probe.transports?.[0]?.id
  if (transport !== undefined && !probe.transports?.some((option) => option.id === transport))
    throw new Error('接入方式未登记。')
  const models = probe.models.flatMap((model) => {
    const allowed = policy.models.find((m) => m.id === model.id)
    return allowed
      ? [
          {
            ...model,
            efforts: model.efforts.filter((e) => allowed.efforts.includes(e.id)),
            defaultEffortId: allowed.defaultEffortId,
          },
        ]
      : []
  })
  const allowModel = policy.allowModel && models.length > 1 && (!bound || probe.canSwitchModelInSession)
  const allowEffort =
    policy.allowEffort &&
    models.some((m) => m.efforts.length > 1) &&
    (!bound || probe.canChangeEffortPerTurn)
  const previous = models.find((m) => m.id === bound?.modelId)
  const baseline = previous?.id ?? policy.defaultModelId
  const model = models.find((m) => m.id === (choice.modelId ?? baseline))
  if (!model || (!allowModel && model.id !== baseline)) throw new Error('当前任务不能使用所选模型。')
  const original = previous?.id === model.id ? bound?.effortId : undefined
  const priorEffort = model.efforts.find((e) => e.id === original)?.id
  const fallback = priorEffort ?? model.defaultEffortId
  const effortId = choice.effortId ?? fallback
  if (
    effortId !== undefined &&
    (!model.efforts.some((e) => e.id === effortId) || (!allowEffort && effortId !== fallback))
  )
    throw new Error('当前模型不能使用所选强度。')
  const changed = bound && (!previous || (previous.id === model.id && original !== priorEffort))
  // The registry returns a snapshot. Keep starter prompts out of conversation history.
  if (bound && probe.workbench) {
    delete probe.workbench.examples
    delete probe.workbench.welcome
    delete probe.workbench.placeholder
  }
  return {
    settingsVersion: settings.version,
    engine,
    label: probe.label,
    workbench: probe.workbench,
    ...(probe.external ? { external: { ...probe.external, transport } } : {}),
    models,
    allowModel,
    allowEffort,
    modelId: model.id,
    ...(effortId ? { effortId } : {}),
    capabilities: model.capabilities,
    ...(changed && choice.modelId === undefined
      ? { warning: '项目已调整工作 AI 的可用范围，请确认模型和思考强度后再发送。' }
      : {}),
  }
}
