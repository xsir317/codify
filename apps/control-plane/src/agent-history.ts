import { randomUUID } from 'node:crypto'
import type {
  BoundModel,
  AgentChoice,
  AgentSettings,
  AgentOptions,
} from '../../../packages/shared/src/agent-catalog.ts'
import { agentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import type { ThreadView } from '../../../packages/shared/src/threads.ts'
import type { Role } from '../../../packages/shared/src/model.ts'
import type { AgentTurnView } from '../../../packages/shared/src/agent.ts'
import type { Store, Transaction } from './store.ts'
import { agentRequests } from './schema.ts'
import {
  bindAgentFiles,
  readAgentMaterial,
  visibleAgentFiles,
  createAgentArtifact,
} from './agent-files.ts'
import { ApiError } from './api-error.ts'
import type { ThreadState } from './thread-state.ts'
import { activeStatuses } from './thread-state.ts'
import { workAdapter, type AgentRun } from './work-adapter.ts'

type RecordEntry = {
  run: AgentRun
  roleVersion: number
  fileIds?: string[]
  artifactId?: string
  queued?: { id: string; text: string; guard: string }
  notice?: string
}
export type AgentHistory = {
  bound: BoundModel
  requests: Record<string, RecordEntry>
  active?: string
  due?: number
  actions?: Record<string, string>
}
type Message = AgentChoice & { clientMessageId: string; text: string; fileIds?: string[] }

export function selectAgent(settings: AgentSettings, bound?: BoundModel, choice?: AgentChoice) {
  try {
    const resolved = agentOptions(settings, bound, choice)
    if (choice && resolved.warning) throw new Error(resolved.warning)
    return resolved
  } catch (error) {
    throw new ApiError(409, error instanceof Error ? error.message : '请重新选择工作模型。')
  }
}

export async function callAgent(
  store: Store,
  tx: Transaction,
  owner: Role,
  id: string,
  state: ThreadState,
  body: Message,
  options: AgentOptions,
  online: boolean,
  mode: 'discuss' | 'read' | 'edit' | 'reserve',
  reply?: string,
  page?: string,
) {
  const { modelId, effortId, engine, settingsVersion } = options
  const selected = { engine, modelId, ...(effortId ? { effortId } : {}) }
  const requestId = randomUUID()
  const messageId = body.clientMessageId
  const fileIds = body.fileIds ?? []
  if (fileIds.length && mode === 'reserve')
    throw new ApiError(409, '请先在讨论中分析附件，再单独确认修改范围。')
  const summaries: string[] = []
  if (fileIds.length) {
    const files = await bindAgentFiles(tx, owner, id, fileIds, options.capabilities).catch((e) => {
      if (e instanceof ApiError && e.statusCode === 400) throw new ApiError(409, e.message)
      throw e
    })
    for (const file of files) {
      const bytes = await readAgentMaterial(tx, owner, id, file.id)
      // Only controlled metadata is used in the mock. No prompt or file bytes enter the view.
      summaries.push(
        file.kind === 'image'
          ? '图片（' + bytes.length + ' 字节）'
          : '文档（' + bytes.toString('utf8').split(/\r?\n/).length + ' 行）',
      )
    }
  }
  const history: AgentHistory = (state.agent ??= { bound: selected, requests: {} })
  history.bound = selected
  const request = { ...selected, settingsVersion, requestId }
  // The native mock session and the inbox share the same database transaction.
  // No provider I/O is allowed while this lock is held.
  await tx.insert(agentRequests).values({ id: requestId, threadId: id, messageId, selection: request })
  const session = await store.sessions.receive(
    tx,
    id,
    owner,
    mode === 'reserve' ? undefined : messageId,
    false,
    online,
    engine,
  )
  if (mode === 'reserve') return { session, request }
  const run = workAdapter(engine).send({
    page,
    requestId,
    agentSessionRef: session.bindingId,
    options,
    mode,
    at: store.sessions.now(),
    text: body.text,
    previousText: state.turns.find((turn) => turn.clientMessageId === session.previousId)?.text,
    reply,
    materialSummary: summaries.length
      ? '已核对 ' +
        summaries.join('、') +
        '。模拟环境只检查附件格式和大小，不解读图片内容或执行文件中的指令。'
      : undefined,
  })
  const entry: RecordEntry = { run, roleVersion: owner.version }
  if (fileIds.length) {
    entry.fileIds = fileIds
    if (mode !== 'discuss') entry.notice = '附件仅作参考。' + run.output
  }
  if (run.artifact) entry.artifactId = (await createAgentArtifact(tx, owner, id)).id
  history.requests[messageId] = entry
  if (run.endAt > run.at) {
    history.active = messageId
    history.due = run.endAt
  }
  return { session, request }
}

export async function describeAgent(
  tx: Transaction,
  owner: Role,
  state: ThreadState,
  view: ThreadView,
  now: number,
) {
  const history = state.agent
  if (!history) return
  const files = Object.values(history.requests).some((r) => r.fileIds || r.artifactId)
    ? await visibleAgentFiles(tx, owner, view.id)
    : []
  const available = new Map(files.map((f) => [f.id, f]))
  for (const turn of view.turns) {
    const record = history.requests[turn.clientMessageId]
    if (!record) continue
    const { run, queued } = record
    const result = workAdapter(run.engine).inspect(run, now)
    const task = turn.runId ? view.runs.find((t) => t.id === turn.runId) : undefined
    const status: AgentTurnView['status'] =
      run.external && result.status === 'running'
        ? 'running'
        : task
          ? activeStatuses.includes(task.status)
            ? 'running'
            : task.status === 'CANCELLED'
              ? 'cancelled'
              : task.status === 'FAILED' || task.status === 'BLOCKED'
                ? 'failed'
                : 'completed'
          : result.status
    const permitted = record.roleVersion === owner.version && owner.canCreate
    const attachments = record.fileIds?.flatMap((id) => available.get(id) ?? [])
    const artifact = record.artifactId ? available.get(record.artifactId) : undefined
    if (!task) {
      turn.answer =
        !permitted && (run.external || record.fileIds || record.artifactId)
          ? '原材料已不可见。'
          : result.text
    }
    if (task && run.external && permitted && run.output && status === 'completed')
      turn.answer = run.output + ' ' + turn.answer
    turn.agent = {
      isActive:
        history.active === turn.clientMessageId &&
        (result.status === 'running' || result.status === 'waiting'),
      ...(run.external ? { external: true, transport: run.transport, fallback: run.fallback } : {}),
      requestId: run.requestId,
      status,
      modelId: run.modelId,
      effortId: run.effortId,
      actualModelId: run.actualModelId,
      actualEffortId: run.actualEffortId,
      progress: result.progress,
      notice: permitted ? record.notice : undefined,
      ...(permitted
        ? {
            files: attachments,
            artifact,
            question: status === 'waiting' ? run.question : undefined,
            usage: status === 'completed' ? run.usage : undefined,
            tools: run.tools,
            supplements: run.supplements,
            queued: queued ? { id: queued.id, text: queued.text } : undefined,
          }
        : {}),
    }
  }
}
