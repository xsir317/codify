import type { AgentCapabilities, AgentWorkbench } from './agent-catalog.ts'
import type { ProjectMode } from './threads.ts'

export function supportsAction(
  capabilities: AgentCapabilities | undefined,
  action: 'stop' | 'forceStop' | 'answer' | 'steer' | 'queue' | 'withdraw',
) {
  // Stopping a request or withdrawing an existing item needs no new model ability.
  if (action === 'stop' || action === 'withdraw') return true
  return capabilities?.[action === 'answer' ? 'questions' : action] === true
}

export function workbenchIssue(
  rules: AgentWorkbench | undefined,
  project: ProjectMode,
  needsFreshMain: boolean,
  text: string,
) {
  if (needsFreshMain && !rules?.freshMain)
    return '关联过期任务需要最新主干。当前工作 AI 暂不支持此操作。'
  if (rules?.projects && !rules.projects.includes(project))
    return rules.projectHint ?? '当前工作 AI 不支持所选项目。'
  if (rules?.singleLine && /[\r\n]/u.test(text)) return '当前工作 AI 仅支持单行消息，请移除换行。'
  const limit = rules?.maxChars ?? 1000
  if (text.length > limit) return '每条消息最多输入 ' + limit + ' 个字符。'
}
