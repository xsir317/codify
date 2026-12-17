import { agentFileAccept, agentFileMime, maxAgentFileBytes, maxAgentFiles } from './agent-files.ts'
import { openCodeModel, type OpenCodeTransport } from './opencode.ts'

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
export interface AgentProbe {
  external?: { destination: string; online: boolean }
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
  transport?: 'auto' | OpenCodeTransport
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
const registry = agentRegistry([
  {
    probe: () => ({
      engine: 'mock-opencode',
      label: '模拟 OpenCode',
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
      external: { destination: openCodeModel, online: false },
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
  policies: agentProbes().map(({ engine, models }) => ({
    engine,
    ...(engine === 'opencode' ? { transport: 'auto' as const } : {}),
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
  return {
    settingsVersion: settings.version,
    engine,
    label: probe.label,
    ...(probe.external
      ? { external: { ...probe.external, transport: policy.transport ?? 'auto' } }
      : {}),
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
