import {
  openCodeInitialPage,
  openCodePagePath,
  parseOpenCodePage,
  validateOpenCodeEdit,
} from '../../../packages/shared/src/opencode-page.ts'
import { sampleHead } from '../../../packages/shared/src/assets.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import type { ThreadView } from '../../../packages/shared/src/threads.ts'
import type { Role } from '../../../packages/shared/src/model.ts'
import { diagnosisScope } from './roles.ts'
import { ApiError } from './api-error.ts'
import { interpret } from './chat-input.ts'

export function resolveOpenCodePage(
  {
    view,
    owner,
    state,
    writeBlock,
  }: { view: ThreadView; owner: Role; state: { freshMain?: boolean }; writeBlock?: string },
  text: string,
  edit: boolean,
) {
  if (
    view.project !== 'activity' ||
    view.baseline !== sampleHead ||
    state.freshMain ||
    writeBlock ||
    !readable(diagnosisScope(owner), openCodePagePath)
  )
    throw new ApiError(409, '本机 OpenCode 仅开放授权的普通活动页静态样本。')
  const parent = view.candidates.at(-1)
  const page = parent
    ? parent.patch?.changes.find((c) => c.path === openCodePagePath)?.after?.text
    : openCodeInitialPage
  if (!page || !parseOpenCodePage(page))
    throw new ApiError(409, '无法核对当前活动页，请重新确认授权和版本。')
  if (edit) checkPageRequest(text, page)
  return page
}

// Only a complete, explicit instruction grants an edit. Other questions are read-only.
const editable =
  /^(?:请)?(?:帮我)?(?:把|将)?(?:这个|当前)?(?:活动页|活动|页面)?(?:的)?(标题|按钮(?:的)?(?:文案|文字|文本)?)(?:修改为|改为|改成|换成|设置为|修改成)\s*(.+)$/u
function replacement(text: string) {
  const match = editable.exec(text)
  if (!match || /[?？]$/u.test(text)) return
  const field = match[1] === '标题' ? 'title' : 'buttonLabel'
  const raw = match[2]!.trim()
  const value =
    /^[「『“"]([^「」『』“”"]+)[」』”"][。！!]?$/u.exec(raw)?.[1] ?? raw.replace(/[。]$/u, '')
  if (
    !/^[\p{Script=Han}A-Za-z0-9 ，。！？、：；（）【】·.,!?:()_-]+$/u.test(value) ||
    value.trim() !== value ||
    value.length > (field === 'title' ? 40 : 24)
  )
    throw new ApiError(409, '请明确给出一处简短的标题或按钮文案。')
  return { field, value } as const
}
export function nativePlan(text: string): ReturnType<typeof interpret> {
  if (/[@\u0000]|^[!/]|[\r\n]/u.test(text))
    throw new ApiError(409, '本机试用仅接受单行消息，不能引用本机文件或命令。')
  const plan = interpret(text)
  if (plan.intent) return plan
  if (replacement(text)) return { kind: 'copy' }
  if (plan.kind || plan.main)
    throw new ApiError(
      409,
      '本机工作 AI 当前仅开放活动页讨论以及标题和按钮文案修改。请明确要求，例如「把标题改为暖冬特惠」。',
    )
  return { reply: '正在等待工作 AI 的回复。' }
}

export function checkPageRequest(text: string, before: string) {
  const target = replacement(text)
  const original = parseOpenCodePage(before)
  if (!target || !original) throw new ApiError(409, '请核对页面和改动目标。')
  if (original[target.field] === target.value)
    throw new ApiError(409, '当前文案已是目标内容，无需重复修改。')
  return target
}

export function authorizePage(text: string, before: string, after: string) {
  const target = checkPageRequest(text, before)
  const page = validateOpenCodeEdit({ before, after })
  if (page[target.field] !== target.value) throw new Error('实际文案与本轮指令不一致。')
}
export function checkedReply(text: string) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.length > 4000 ||
    /[\u0000-\u0008\u000b-\u001f]|<script\b|[a-z]:[\\/]|\/(?:home|Users|root|var|etc)\/|\b(?:Bearer\s|sk-|ses_|[a-z_]*(?:api[_-]?key|password|token|secret)\s*[:=])/i.test(
      text,
    )
  )
    throw new Error('工作 AI 回复无法安全展示。')
  return text.trim()
}
