import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type {
  OpenCodeJob,
  OpenCodeProgress,
  OpenCodeResult,
} from '../../../packages/shared/src/opencode.ts'
import { openCodeInitialPage, openCodePagePath } from '../../../packages/shared/src/opencode-page.ts'
import { sampleHead } from '../../../packages/shared/src/assets.ts'
import { readable } from '../../../packages/shared/src/scope.ts'
import type { Task } from '../../../packages/shared/src/model.ts'
import { agentSessions, threads, openCodeNodes } from './schema.ts'
import { diagnosisScope } from './roles.ts'
import type { Store, Transaction } from './store.ts'
import { authorizePage, checkedReply } from './opencode-policy.ts'
import { note, requireCurrent, transition } from './tasks.ts'
import { readAgentSettings } from './agent-settings.ts'
import { validGate } from './workflow.ts'
import { ApiError } from './api-error.ts'

type Lock = NonNullable<Awaited<ReturnType<typeof locked>>>
async function locked(tx: Transaction, projectId: string, id: string) {
  const [thread] = await tx
    .select()
    .from(threads)
    .where(and(eq(threads.projectId, projectId), eq(threads.id, id)))
    .for('update')
  const history = thread?.data.agent
  if (!thread || !history?.active || history.bound.engine !== 'opencode') return
  const item = history.requests[history.active]
  const turn = thread.data.turns.find((t) => t.clientMessageId === history.active)
  if (!turn || !item?.run.external || item.run.external.phase === 'settled') return
  const run = item.run
  return { history, thread, item, turn, run, work: item.run.external }
}
async function persist(tx: Transaction, { thread }: Lock) {
  await tx
    .update(threads)
    .set({ data: thread.data, updatedAt: new Date() })
    .where(eq(threads.id, thread.id))
}

function matchesTransport(expected: OpenCodeJob['transport'], result: OpenCodeResult) {
  const { transport, fallback } = result
  if (fallback !== undefined && typeof fallback !== 'boolean') return false
  // Legacy CLI replies lack this evidence. Never accept them for a pinned route.
  if (transport === undefined) return !fallback && (!result.ok || expected === 'auto')
  if (transport !== 'cli' && transport !== 'acp') return false
  return expected === 'auto' || (!fallback && transport === expected)
}

// Only the authenticated local Docker exec channel drives this worker. No HTTP endpoint
// accepts model outputs or a browser-supplied session, directory or provider.
export function openCodeWorker(store: Store, projectId: string) {
  const db = store.db
  async function heartbeat(version: string) {
    if (!/^2\.\d+\.\d+$/.test(version)) throw new Error('OpenCode 版本无效')
    const seenAt = new Date()
    await db
      .insert(openCodeNodes)
      .values({ projectId, version, seenAt })
      .onConflictDoUpdate({ target: openCodeNodes.projectId, set: { version, seenAt } })
  }
  async function authorize(tx: Transaction, c: Lock, task?: Task) {
    const { thread, turn, run, item, work } = c
    if (
      thread.data.status !== 'OPEN' ||
      thread.data.project !== 'activity' ||
      run.endAt <= store.sessions.now()
    )
      return false
    const project = await store.getProject(projectId, tx)
    const owner = await store.getRole(projectId, thread.actorId, tx)
    if (
      !project ||
      project.baseCommitSha !== sampleHead ||
      !owner?.active ||
      !owner.canCreate ||
      owner.version !== item.roleVersion ||
      !readable(diagnosisScope(owner), openCodePagePath)
    )
      return false
    const settings = await readAgentSettings(tx, projectId)
    if (settings.version !== run.settingsVersion) return false
    if (work.mode === 'edit') {
      if (
        !task ||
        task.id !== turn.runId ||
        task.actorId !== thread.actorId ||
        task.status !== 'QUEUED' ||
        task.workflow.chat?.agentRequest?.requestId !== run.requestId ||
        task.workflow.chat.agentSessionRef !== run.agentSessionRef ||
        task.workflow.chat.openCodePage ||
        task.workflow.chat.threadId !== thread.id ||
        task.revisions.at(-1)?.baseCommitSha !== sampleHead
      )
        return false
      try {
        requireCurrent(task, project, owner)
      } catch {
        return false
      }
      if (!(await validGate(store, tx, task, owner, 'PLAN'))) return false
    } else if (task || turn.runId) return false
    try {
      await store.sessions.verify(
        tx,
        {
          threadId: thread.id,
          project: 'activity',
          agentSessionRef: run.agentSessionRef,
          agentRequest: {
            requestId: run.requestId,
            settingsVersion: run.settingsVersion,
            engine: run.engine,
            modelId: run.modelId,
          },
        },
        owner,
        true,
      )
      return true
    } catch (e) {
      if (e instanceof ApiError) return false
      throw e
    }
  }
  async function binding(tx: Transaction, c: Lock) {
    const [row] = await tx
      .select()
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.bindingId, c.run.agentSessionRef),
          eq(agentSessions.threadId, c.thread.id),
          eq(agentSessions.engine, 'opencode'),
          isNull(agentSessions.endedAt),
        ),
      )
      .for('update')
    return row
  }
  async function settle(tx: Transaction, c: Lock, result: OpenCodeResult) {
    const { work, history, run, turn } = c
    const apply = async (task?: Task) => {
      const cancelled = work.phase === 'stopping' || task?.status === 'CANCELLED'
      const allowed = await authorize(tx, c, task)
      const ref = await binding(tx, c)
      const dispatched = work.phase !== 'pending'
      const routeMatches = matchesTransport(work.transport ?? 'auto', result)
      const { transport, fallback } = result
      if (transport === 'cli' || transport === 'acp') {
        run.transport = transport
        if (typeof fallback === 'boolean') run.fallback = fallback
      }
      let message = '工作授权或项目选项已变化，未采用本轮结果。'
      let accepted = false
      if (!routeMatches) {
        message = '本轮接入方式与项目设置不符，未采用结果。'
      } else if (!result.ok) {
        message = {
          unavailable: 'OpenCode 暂不可用。本轮未完成，请检查本机连接。',
          lost: '原生会话已丢失，请新开关联对话。',
          invalid: '实际文件或回复未通过核验，未采用本轮结果。',
          unknown: '无法确认 OpenCode 的执行结果，已停用原会话，不会自动重试。',
          cancelled: '本轮工作已停止。',
          timeout: '本轮等待超时，未自动重试。',
        }[result.reason]
      } else if (!cancelled && allowed && ref) {
        try {
          if (
            !/^ses_[A-Za-z0-9_-]{6,120}$/.test(result.sessionId) ||
            (ref.providerSession && ref.providerSession !== result.sessionId)
          )
            throw new Error('原生会话不匹配')
          if (result.actualModelId !== undefined && result.actualModelId !== run.modelId)
            throw new Error('实际执行模型不匹配')
          if (task) {
            authorizePage(turn.text, work.page, result.page)
            if (result.page === openCodeInitialPage) throw new Error('已回到初始页面')
          } else if (result.page !== work.page) throw new Error('讨论不能改动文件')
          const summaries = new Set<string>()
          for (const tool of result.tools) {
            if (tool === 'read') summaries.add('读取活动页 HTML')
            else if (task && ['edit', 'write', 'patch', 'apply_patch'].includes(tool))
              summaries.add('修改活动页 HTML')
            else throw new Error('无效工具')
          }
          run.output = checkedReply(result.text)
          run.actualModelId = result.actualModelId
          run.tools = [...summaries]
          accepted = true
        } catch {
          message = '原会话、答复或实际文件不符合本轮要求，未采用结果。'
        }
        if (accepted) {
          await tx
            .update(agentSessions)
            .set({ providerSession: result.sessionId })
            .where(eq(agentSessions.bindingId, run.agentSessionRef))
          if (task) {
            task.workflow.chat!.openCodePage = { before: work.page, after: result.page }
            note(task, '已收到 OpenCode 修改，等待隔离检查')
          }
        }
      }
      if (!accepted) {
        const unknown =
          dispatched &&
          ((!result.ok && result.reason === 'unknown') || (!result.ok && result.reason === 'timeout'))
        run.stopped = cancelled && !unknown
        run.failed = !run.stopped
        run.output = run.stopped ? '本轮已停止，未采用改动。' : message
        c.item.notice = run.output
        if (task && task.status === 'QUEUED')
          transition(task, run.stopped ? 'CANCELLED' : 'FAILED', run.output)
        // Only the host can confirm a clean ACP cancellation on an existing session.
        const confirmedStop =
          allowed &&
          work.phase === 'stopping' &&
          transport === 'acp' &&
          !result.ok &&
          result.reason === 'cancelled' &&
          result.confirmedSessionId === ref?.providerSession
        const reusable =
          routeMatches &&
          !!ref?.providerSession &&
          (confirmedStop || (!result.ok && result.reason === 'unavailable'))
        if (ref && dispatched && !reusable) {
          await tx
            .update(agentSessions)
            .set({ endedAt: new Date(), endReason: 'lost' })
            .where(eq(agentSessions.bindingId, ref.bindingId))
        }
      }
      work.phase = 'settled'
      run.endAt = store.sessions.now()
      delete history.active
      delete history.due
      await store.sessions.finish(tx, run.agentSessionRef)
      await persist(tx, c)
    }
    if (turn.runId) await store.changeIn(tx, turn.runId, apply)
    else await apply()
  }
  async function claim(): Promise<OpenCodeJob | undefined> {
    return db.transaction(async (tx) => {
      const agent = sql`${threads.data}->'agent'`
      const [row] = await tx
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            eq(threads.projectId, projectId),
            sql`${agent}->'bound'->>'engine' = 'opencode' and ${agent}->>'active' is not null and
       ${agent}->'requests'->(${agent}->>'active')->'run'->'external'->>'phase'='pending'`,
          ),
        )
        .orderBy(threads.updatedAt)
        .limit(1)
        .for('update', { skipLocked: true })
      if (!row) return
      const c = await locked(tx, projectId, row.id)
      if (!c || c.work.phase !== 'pending') return
      const task = c.turn.runId ? await store.load(tx, c.turn.runId, true) : undefined
      if (!(await authorize(tx, c, task))) {
        await settle(tx, c, { ok: false, reason: 'invalid' })
        return
      }
      const ref = await binding(tx, c)
      if (!ref) return
      c.work.phase = 'claimed'
      await persist(tx, c)
      return {
        requestId: c.run.requestId,
        transport: c.work.transport ?? 'auto',
        bindingId: ref.bindingId,
        sessionId: ref.providerSession ?? undefined,
        text: c.turn.text,
        mode: c.work.mode,
        page: c.work.page,
        deadline: c.run.endAt,
      }
    })
  }
  async function withJob<T>(job: OpenCodeJob, fn: (tx: Transaction, c: Lock) => Promise<T>) {
    return db.transaction(async (tx) => {
      const [ref] = await tx
        .select({ id: agentSessions.threadId })
        .from(agentSessions)
        .where(eq(agentSessions.bindingId, job.bindingId))
      if (!ref) return
      const c = await locked(tx, projectId, ref.id)
      if (
        c &&
        c.run.agentSessionRef === job.bindingId &&
        c.run.requestId === job.requestId &&
        c.work.phase !== 'pending'
      )
        return fn(tx, c)
    })
  }
  async function valid(job: OpenCodeJob, progress?: OpenCodeProgress) {
    return (
      (await withJob(job, async (tx, c) => {
        if (c.work.phase === 'stopping') return false
        const task = c.turn.runId ? await store.load(tx, c.turn.runId, true) : undefined
        if (!(await authorize(tx, c, task))) return false
        if (
          progress !== c.work.progress &&
          (progress === 'reading' ||
            progress === 'responding' ||
            (progress === 'editing' && c.work.mode === 'edit'))
        ) {
          c.work.progress = progress
          await persist(tx, c)
        }
        return true
      })) ?? false
    )
  }
  async function expire(tx: Transaction, id: string) {
    const c = await locked(tx, projectId, id)
    if (c && c.run.endAt <= store.sessions.now()) await settle(tx, c, { ok: false, reason: 'timeout' })
  }
  async function cleanup() {
    const [row] = await db
      .select({ id: agentSessions.bindingId })
      .from(agentSessions)
      .innerJoin(threads, eq(threads.id, agentSessions.threadId))
      .where(
        and(
          eq(threads.projectId, projectId),
          eq(agentSessions.engine, 'opencode'),
          isNotNull(agentSessions.endedAt),
          isNull(agentSessions.cleanedAt),
        ),
      )
      .limit(1)
    return row?.id
  }
  async function cleaned(id: string) {
    await db
      .update(agentSessions)
      .set({ cleanedAt: new Date(), providerSession: null })
      .where(
        and(
          eq(agentSessions.bindingId, id),
          eq(agentSessions.engine, 'opencode'),
          isNotNull(agentSessions.endedAt),
        ),
      )
  }
  return {
    heartbeat,
    claim,
    valid,
    expire,
    cleanup,
    cleaned,
    finish: (job: OpenCodeJob, result: OpenCodeResult) => withJob(job, (tx, c) => settle(tx, c, result)),
  }
}
