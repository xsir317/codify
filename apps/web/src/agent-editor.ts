import type { AgentChoice, AgentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import type { AgentTurnView } from '../../../packages/shared/src/agent.ts'
import type { ProjectMode } from '../../../packages/shared/src/threads.ts'
import {
  agentFileAccept,
  maxAgentFiles,
  maxAgentFileBytes,
  agentFileMime,
} from '../../../packages/shared/src/agent-files.ts'

export function fileWarning(
  input: Pick<File, 'name' | 'size'>[],
  existing: number,
  limits?: AgentOptions['models'][number]['inputLimits'],
): string | undefined {
  const count = Math.min(limits?.maxFiles ?? maxAgentFiles, maxAgentFiles)
  const bytes = Math.min(limits?.maxFileBytes ?? maxAgentFileBytes, maxAgentFileBytes)
  const formats = limits?.formats ?? agentFileAccept.split(',')
  if (input.length + existing > count) return '每条消息最多添加 ' + count + ' 个附件。'
  for (const { name, size } of input) {
    if (!agentFileMime(name) || !formats.some((ext) => name.toLowerCase().endsWith(ext)))
      return '不支持此格式，可用格式为 ' + formats.join('、') + '。'
    if (size > bytes)
      return '文件过大，单个文件不能超过 ' + (bytes / 1024).toLocaleString('zh-CN') + ' KB。'
    if (size === 0) return '请勿添加空文件。'
  }
}

type Policy = Pick<AgentOptions, 'allowModel' | 'allowEffort' | 'modelId' | 'effortId' | 'warning'>
type Model = Pick<AgentOptions['models'][number], 'id' | 'efforts' | 'defaultEffortId'>
export function editorSelection<T extends Model>(
  options: Policy & { models: T[] },
  choice?: AgentChoice,
) {
  const current = options.models.find((item) => item.id === options.modelId) ?? options.models[0]!
  const selected = options.models.find((item) => item.id === choice?.modelId)
  const model = (options.allowModel && selected) || current
  const defaultEffort = model === current ? options.effortId : model.defaultEffortId
  const effortId =
    options.allowEffort && model.efforts.some((item) => item.id === choice?.effortId)
      ? choice?.effortId
      : defaultEffort
  // Never silently send a fallback after a project change has invalidated a draft.
  const blocked = !!(
    (!choice?.modelId && options.warning) ||
    (choice?.modelId && choice.modelId !== model.id) ||
    (choice?.effortId && choice.effortId !== effortId)
  )
  const explicit = { modelId: model.id, ...(effortId && { effortId }) }
  return { model, effortId, blocked, explicit, payload: choice ? explicit : {} }
}

export function attachmentWarning(
  files: { mime: string }[],
  capabilities: { images: boolean; files: boolean },
) {
  if (files.some((file) => file.mime.startsWith('image/') && !capabilities.images))
    return '当前模型不支持图片。请更换模型或移除图片。'
  if (files.some((file) => !file.mime.startsWith('image/') && !capabilities.files))
    return '当前模型不支持文件。请更换模型或移除文件。'
}

export function retryId(previous: { id: string; key: string } | undefined, payload: object) {
  const key = JSON.stringify(payload)
  return previous?.key === key ? previous : { id: crypto.randomUUID(), key }
}

export type AgentOperation =
  | { action: 'answer'; questionId: string; text: string }
  | { action: 'steer' | 'queue'; text: string }
  | { action: 'withdraw'; queueId: string }
  | { action: 'stop' | 'forceStop' }

export function draftAfterAction(action: AgentOperation['action'], draft: string, queued?: string) {
  if (action === 'steer' || action === 'queue') return ''
  return action === 'answer' ? draft : draft || queued || ''
}

// A new chat can sit open while the project changes its destination.
// Require an explicit acknowledgement before sending a local draft to a provider.
export function editorDelivery(
  options: Pick<AgentOptions, 'external' | 'settingsVersion'> | undefined,
  project: ProjectMode,
  draftDestination?: string,
  needsFreshMain = false,
) {
  const provider = options?.external
  const destination = provider?.destination ?? ''
  let reason: string | undefined
  if (provider) {
    if (needsFreshMain) reason = '关联过期任务需要最新主干。当前工作 AI 仅开放固定样本，暂不支持此操作。'
    else if (project !== 'activity')
      reason = '当前工作 AI 仅接入普通活动页。请选择普通活动页，或请项目负责人切换工作引擎。'
    else if (!provider.online) reason = '工作 AI 桥接未连接。请启动本机桥接服务，连接恢复后可继续发送。'
  }
  return {
    destination,
    confirm: !!provider && draftDestination !== undefined && draftDestination !== destination,
    reason,
    payload: provider ? { settingsVersion: options.settingsVersion } : {},
  }
}

export function answerLabel(agent: Pick<AgentTurnView, 'external'> | undefined, hasRun: boolean) {
  if (agent?.external) return ['工作 AI', '真实模型'] as const
  return agent || hasRun ? (['工作 AI', '模拟'] as const) : (['Codify', '平台'] as const)
}
