import { randomUUID } from 'node:crypto'
import {
  consume,
  newStream,
  normalizeReply,
  type AgentStatus,
  type AgentTurnView,
} from '../../../packages/shared/src/agent.ts'
import {
  probeAgent,
  type AgentOptions,
  type AgentProbe,
} from '../../../packages/shared/src/agent-catalog.ts'
import type { OpenCodeJob, OpenCodeProgress } from '../../../packages/shared/src/opencode.ts'
import { interpret } from './chat-input.ts'
import { nativePlan, resolveOpenCodePage } from './opencode-policy.ts'
import { ApiError } from './api-error.ts'
import { startMockSession, resumeMockSession, disposeMockSession } from './mock-session.ts'

// The offline clocks keep a demonstration resumable after a process restart.
export const mockDuration = 16000
const questionLimit = 5 * 60_000
interface AdapterInput {
  page?: string
  requestId: string
  agentSessionRef: string
  at: number
  mode: 'discuss' | 'read' | 'edit'
  text: string
  previousText?: string
  options: AgentOptions
  reply?: string
  materialSummary?: string
}
export interface AgentRun {
  external?: {
    phase: 'pending' | 'claimed' | 'stopping' | 'settled'
    mode: 'discuss' | 'edit'
    page: string
    transport?: OpenCodeJob['transport']
    progress?: OpenCodeProgress
  }
  transport?: AgentTurnView['transport']
  fallback?: boolean
  requestId: string
  agentSessionRef: string
  engine: string
  modelId: string
  effortId?: string
  actualModelId?: string
  actualEffortId?: string
  settingsVersion: number
  at: number
  endAt: number
  output: string
  usage?: AgentTurnView['usage']
  tools?: string[]
  question?: AgentTurnView['question']
  supplements?: string[]
  stopped?: boolean
  failed?: boolean
  artifact?: boolean
}
export interface WorkAdapter {
  probe(): AgentProbe
  prepare: typeof startMockSession
  resume: typeof resumeMockSession
  disposeSession: typeof disposeMockSession
  plan: typeof interpret
  resolvePage?: typeof resolveOpenCodePage
  send(input: AdapterInput): AgentRun
  inspect(run: AgentRun, now: number): { text: string; status: AgentStatus; progress?: string }
  stop(run: AgentRun, force: boolean, now: number): void
  steer(run: AgentRun, text: string, now: number): void
  answer(run: AgentRun, id: string, text: string, now: number): void
}
const reject = (message: string): never => {
  throw new ApiError(409, message)
}
function accepted(input: AdapterInput, output: string): AgentRun {
  const { options, requestId, agentSessionRef, at } = input
  const { engine, modelId, effortId, settingsVersion } = options
  return {
    requestId,
    agentSessionRef,
    engine,
    modelId,
    effortId,
    settingsVersion,
    at,
    endAt: at,
    output,
    actualModelId: modelId,
    actualEffortId: effortId,
  }
}

function summary(text: string) {
  return /^分析活动页(?:面)?[。！]?$/.test(text)
}
const introduction = '已检查活动页样本的布局。移动端需优先核对按钮宽度和时间提示。'
const conclusion = '建议用窄屏预览核对换行，并保留现有导航。本轮只分析，未修改文件。'
const planText = '活动结束后，希望如何处理活动入口？'
const planChoices = ['隐藏活动入口', '保留页面并显示已结束']
const chosen = (text: string) => '已选择「' + text + '」。本轮只确认方案，未修改或发布。'
function plain(input: AdapterInput) {
  if (/^我上一条说了什么[？?]?$/.test(input.text))
    return accepted(
      input,
      input.previousText
        ? '你上一条发给我的消息是「' + input.previousText + '」。'
        : '这段工作会话里还没有更早的消息。',
    )
  if (
    !input.options.capabilities.questions &&
    input.previousText === '规划活动结束页' &&
    planChoices.includes(input.text)
  )
    return accepted(input, chosen(input.text))
  const reply = summary(input.text)
    ? introduction + conclusion
    : input.text === '规划活动结束页'
      ? planText + '可以回复「' + planChoices.join('」或「') + '」，请在下一轮说明选择。'
      : input.text === '生成活动报表'
        ? '当前工作 AI 不支持生成文件，可继续文字讨论。'
        : input.reply
  return accepted(input, reply ?? '已受理工作请求。')
}
function interactive(input: AdapterInput) {
  const run = plain(input)
  if (input.materialSummary) run.output = input.materialSummary
  if (input.mode === 'discuss') {
    if (input.materialSummary) run.tools = ['核对随消息提供的参考材料']
    else if (input.text === '规划活动结束页') {
      run.question = {
        id: randomUUID(),
        text: planText,
        options: [...planChoices],
      }
      run.endAt += questionLimit
      run.output = planText
    } else if (summary(input.text)) {
      run.endAt += mockDuration
      run.tools = ['核对活动页样本的布局说明']
    } else if (input.text === '生成活动报表') {
      run.artifact = true
      run.tools = ['整理合成活动数据', '生成 CSV']
      run.output = '已生成活动报表。文件仅含本机合成样本。'
    }
  }
  // Reproducible fixture counts, never reported as provider billing data.
  run.usage = { input: Array.from(input.text).length, output: Array.from(run.output).length }
  return run
}

function finalText(run: AgentRun) {
  return (
    run.output +
    (run.supplements?.length ? ' 已纳入补充要求「' + run.supplements.join('、') + '」。' : '')
  )
}
function updateUsage(run: AgentRun, text: string) {
  if (!run.usage) return
  run.usage.input += Array.from(text).length
  run.usage.output = Array.from(finalText(run)).length
}

function adapter(engine: string, send: WorkAdapter['send']): WorkAdapter {
  const probe = () => probeAgent(engine)
  const feature = (run: AgentRun) => probe().models.find((m) => m.id === run.modelId)?.capabilities
  function inspect(run: AgentRun, now: number): ReturnType<WorkAdapter['inspect']> {
    if (run.stopped) return { status: 'cancelled', text: run.output }
    if (run.failed) return { status: 'failed', text: run.output }
    if (run.question)
      return now >= run.endAt
        ? { status: 'failed', text: '问题等待超时，本轮已结束。' }
        : { status: 'waiting', text: run.output }
    const stream = newStream(run.agentSessionRef, run.requestId)
    const events = normalizeReply(
      run.agentSessionRef,
      run.requestId,
      run.output,
      !!feature(run)?.textDelta,
    )
    // A supplement can extend the final reply but never rewrite an emitted delta.
    events[events.length - 1]!.text = finalText(run)
    const fraction = (now - run.at) / Math.max(1, run.endAt - run.at)
    const count =
      now >= run.endAt
        ? events.length
        : Math.min(events.length - 1, 1 + Number(fraction >= 0.2) + Number(fraction >= 0.72))
    for (const e of events.slice(0, count)) consume(stream, e)
    return {
      status: stream.status,
      text: stream.text,
      progress:
        stream.status === 'running'
          ? fraction < 0.2
            ? '正在查看活动页面…'
            : fraction < 0.72
              ? '正在核对移动端布局…'
              : '正在整理检查结果…'
          : undefined,
    }
  }
  return {
    probe,
    plan: interpret,
    prepare: startMockSession,
    resume: resumeMockSession,
    disposeSession: disposeMockSession,
    send(input) {
      if (input.options.engine !== engine) reject('执行者与绑定不符。')
      return send(input)
    },
    inspect,
    stop(run, force, now) {
      if (!['running', 'waiting'].includes(inspect(run, now).status)) reject('本轮已结束。')
      if (force && !feature(run)?.forceStop) reject('本轮无法强制停止。')
      delete run.question
      run.stopped = true
      run.endAt = now
      run.output = force ? '已强制停止本轮模拟工作。' : '已停止本轮工作。'
    },
    steer(run, text, now) {
      if (inspect(run, now).status !== 'running' || !feature(run)?.steer) reject('当前不支持追加。')
      if (!/^(?:只调移动端|优先移动端|保留顶部导航)[。！]?$/.test(text))
        reject('本轮模拟分析仅可补充「只调移动端」「优先移动端」或「保留顶部导航」。新需求请另行提交。')
      ;(run.supplements ??= []).push(text)
      updateUsage(run, text)
    },
    answer(run, id, text, now) {
      const q = run.question
      if (inspect(run, now).status !== 'waiting' || !q || q.id !== id || !q.options.includes(text))
        reject('请核对当前问题及可选答案。')
      delete run.question
      run.endAt = now
      run.output = chosen(text)
      updateUsage(run, text)
    },
  }
}

const progressText: Record<OpenCodeProgress, string> = {
  reading: '正在读取活动页…',
  editing: '正在修改活动页…',
  responding: '正在整理答复…',
}

// The committed inbox is the handoff. Only the local worker may start an external call.
const native: WorkAdapter = {
  probe: () => probeAgent('opencode'),
  plan: nativePlan,
  resolvePage: resolveOpenCodePage,
  prepare: async () => randomUUID(),
  resume: async () => undefined,
  disposeSession: async () => false, // retired resources are removed by the host, then acknowledged
  send(input) {
    const { mode, options, at, requestId, agentSessionRef, page } = input
    if (!page || mode === 'read' || options.engine !== 'opencode') return reject('未授权的工作范围。')
    const transport = options.external?.transport ?? 'auto'
    if (transport !== 'auto' && transport !== 'cli' && transport !== 'acp')
      return reject('接入方式未登记。')
    return {
      requestId,
      agentSessionRef,
      at,
      endAt: at + 180000,
      output: '',
      modelId: options.modelId,
      engine: options.engine,
      settingsVersion: options.settingsVersion,
      external: { phase: 'pending', mode, page, transport },
    }
  },
  inspect(run) {
    const { phase, progress } = run.external!
    if (phase !== 'settled')
      return {
        status: 'running',
        text: '',
        progress:
          phase === 'stopping'
            ? '正在核对停止结果…'
            : phase === 'pending'
              ? '等待本机执行节点…'
              : progress
                ? progressText[progress]
                : '工作 AI 正在处理…',
      }
    return { status: run.stopped ? 'cancelled' : run.failed ? 'failed' : 'completed', text: run.output }
  },
  answer() {
    reject('当前模型请在下一轮回答。')
  },
  steer() {
    reject('当前模型不支持本轮追加。')
  },
  stop(run, force) {
    if (force || run.external?.phase === 'settled') reject('无法强停或本轮已结束。')
    run.external!.phase = 'stopping'
  },
}
const adapters = new Map(
  [adapter('mock-opencode', interactive), adapter('mock-text', plain), native].map((a) => [
    a.probe().engine,
    a,
  ]),
)
export function workAdapter(engine: string) {
  return adapters.get(engine) ?? reject('该工作 AI 未登记。')
}
