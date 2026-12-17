import type { AgentChoice, AgentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import {
  maxAgentFiles,
  maxAgentFileBytes,
  agentFileMime,
} from '../../../packages/shared/src/agent-files.ts'

export function fileWarning(input: Pick<File, 'name' | 'size'>[], existing: number): string | undefined {
  if (input.length + existing > maxAgentFiles) return '每条消息最多添加 ' + maxAgentFiles + ' 个附件。'
  for (const { name, size } of input) {
    if (!agentFileMime(name)) return '不支持此格式，请添加 TXT、MD、CSV、JSON、PNG 或 JPG 文件。'
    if (size > maxAgentFileBytes)
      return '文件过大，单个文件不能超过 ' + maxAgentFileBytes / 1024 / 1024 + ' MB。'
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
