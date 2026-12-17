import type { FastifyInstance, FastifyRequest } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { pgTable, text, integer, uuid, timestamp } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import {
  type DependencyInstallation,
  type DependencyLock,
} from '../../../packages/shared/src/dependencies.ts'
import { canInspectDependency } from '../../../packages/shared/src/main-sync.ts'
import type { Handoff, Role, Task } from '../../../packages/shared/src/model.ts'
import { activeSetup } from '../../../packages/shared/src/project-setup.ts'
import { issues, type Issue, type Suggestion } from '../../../packages/shared/src/suggestions.ts'
import { ApiError } from './api-error.ts'
import { diagnosisScope } from './roles.ts'
import { projects } from './schema.ts'
import type { Store, Transaction } from './store.ts'
import type { ThreadState } from './thread-state.ts'

const reports = pgTable('environment_reports', {
  projectId: text('project_id').notNull(),
  environmentVersion: integer('environment_version').notNull(),
  issue: text().$type<Issue>().notNull(),
  threadId: uuid('thread_id').notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).defaultNow().notNull(),
  disposition: text().$type<Suggestion['disposition']>().default('open').notNull(),
  actor: text(),
  handledAt: timestamp('handled_at', { withTimezone: true }),
})

async function environment(tx: Transaction, projectId: string) {
  const [project] = await tx.select().from(projects).where(eq(projects.id, projectId)).for('share')
  if (!project) throw new ApiError(409, '项目配置不可用')
  return activeSetup(project.data)
}

async function report(
  tx: Transaction,
  projectId: string,
  threadId: string,
  environmentVersion: number,
  issue: Issue,
) {
  await tx
    .insert(reports)
    .values({ projectId, threadId, issue, environmentVersion })
    .onConflictDoUpdate({
      target: [reports.projectId, reports.environmentVersion, reports.issue, reports.threadId],
      set: { seenAt: new Date() },
    })
}

export async function prepareDependencies(
  tx: Transaction,
  projectId: string,
  id: string,
  state: ThreadState,
  lock: DependencyLock | undefined,
  owner: Role,
) {
  if (!lock || !state.baseline || !canRead(owner)) return ''
  delete state.dependency
  if (lock === 'missing') return ''
  const { environmentVersion, config } = await environment(tx, projectId)
  // The demo input is an npm lock. A different installer needs a new check.
  const status = config.initialize !== 'npm ci' ? 'invalid' : lock
  state.dependency = { sha: state.baseline.sha, status, environmentVersion }
  if (status === 'ready') return ' 模拟安装已验证 ExcelJS 4.4.0，导出依赖可用。'
  await report(tx, projectId, id, environmentVersion, status)
  return ' ' + issues[status].title + '。导出检查未完成，已上报环境建议。'
}

export function dependencyIntent(text: string) {
  const line = text
    .trim()
    .replace(/[\s，,。！!、]/gu, '')
    .replace(/^(?:请)?(?:帮我|帮忙)?/, '')
  if (/^(?:检查|排查|核对)(?:一下)?开发环境$/.test(line)) return 'guide'
  if (
    /^(?:新增|实现|添加|支持|继续开发)?(?:导出(?:一个)?(?:带有?)?(?:多(?:个)?工作表(?:的)?)?Excel(?:文件)?|(?:多工作表)?Excel导出(?:功能)?)$/i.test(
      line,
    )
  )
    return 'excel'
}

export function dependencyOutcome(
  status: Handoff['status'] | undefined,
  installation: DependencyInstallation | undefined,
  sha: string | undefined,
  environmentVersion: number,
) {
  if (installation && installation.sha === sha && installation.environmentVersion === environmentVersion)
    return installation.status === 'ready'
      ? '当前项目已核实导出依赖可用，可以继续开发。模拟样本只验证依赖准备，没有生成导出文件。'
      : issues[installation.status].title +
          '。' +
          issues[installation.status].detail +
          '请等待项目修复后再同步主干。'
  if (installation) return '环境或基线已改变，请先同步主干并重新验证依赖。'
  if (status === 'DRAFT') return '已准备新增依赖的协作草稿，请核对后发送给 Alice。'
  if (status === 'SENT') return '已提交协作请求，请等待技术负责人决定。'
  if (status === 'ACCEPTED' || status === 'DONE')
    return '已同意引入，等待项目更新。请同步主干并核实安装结果。'
}

function canRead(role: Role) {
  return role.active && canInspectDependency(diagnosisScope(role))
}

export async function dependencyMessage(
  tx: Transaction,
  context: {
    id: string
    state: ThreadState
    owner: Role
    tasks: Task[]
    text: string
    writeBlock?: string
  },
): Promise<{ kind: 'dependency'; parent?: never } | { reply: string; intent?: never } | undefined> {
  const { id, state, owner, tasks, text, writeBlock } = context
  const intent = dependencyIntent(text)
  if (!intent) return
  if (writeBlock) return { reply: writeBlock }
  if (!canRead(owner)) return { reply: '当前授权无法核实开发环境中的导出依赖。' }
  const { environmentVersion } = await environment(tx, owner.projectId)
  if (intent === 'guide') {
    await report(tx, owner.projectId, id, environmentVersion, 'guide')
    return {
      reply:
        '模拟检查发现旧手册中的命令已过时，已使用项目登记的入口完成检查并上报建议。此检查不计作提测。',
    }
  }
  const handoff = tasks.findLast((t) => t.workflow.handoff?.topic === 'dependency')?.workflow.handoff
  const reply = dependencyOutcome(
    handoff?.status,
    state.dependency,
    state.baseline?.sha,
    environmentVersion,
  )
  return reply ? { reply } : { kind: 'dependency' }
}

// A unique key in the database already collapsed retries for each thread.
type Report = Pick<
  typeof reports.$inferSelect,
  'environmentVersion' | 'issue' | 'seenAt' | 'disposition' | 'threadId'
>
export function aggregateSuggestions(rows: Report[]) {
  const groups = new Map<string, Suggestion>()
  for (const { issue, environmentVersion, seenAt, disposition } of rows) {
    const key = environmentVersion + '/' + issue
    const group = groups.get(key)
    const at = seenAt.toISOString()
    if (!group) groups.set(key, { issue, environmentVersion, seenAt: at, count: 1, disposition })
    else {
      group.count++
      if (at > group.seenAt) group.seenAt = at
      if (disposition === 'open') group.disposition = disposition
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.seenAt.localeCompare(a.seenAt))
}

const decision = z.strictObject({
  issue: z.enum(['guide', 'invalid', 'unavailable']),
  environmentVersion: z.number().int().positive(),
  disposition: z.enum(['resolved', 'dismissed']),
  count: z.number().int().positive(),
  seenAt: z.iso.datetime(),
})

export function registerSuggestions(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  async function summaries(req: FastifyRequest, update?: z.infer<typeof decision>) {
    const { projectId, actorId } = await member(req)
    return store.db.transaction(
      async (tx) => {
        const role = await store.getRole(projectId, actorId, tx)
        if (!role?.active || !role.manage || !canRead(role))
          throw new ApiError(403, '无权处理该项目的开发环境建议')
        const query = tx.select().from(reports).where(eq(reports.projectId, projectId))
        const rows = await (update ? query.for('update') : query)
        const summaries = aggregateSuggestions(rows)
        if (update) {
          const { issue, environmentVersion, disposition, count, seenAt } = update
          const summary = summaries.find(
            (s) => s.issue === issue && s.environmentVersion === environmentVersion,
          )
          if (
            !summary ||
            summary.disposition !== 'open' ||
            summary.count !== count ||
            summary.seenAt !== seenAt
          )
            throw new ApiError(409, '建议已更新，请刷新后重试')
          await tx
            .update(reports)
            .set({ disposition, actor: actorId, handledAt: new Date() })
            .where(
              and(
                eq(reports.projectId, projectId),
                eq(reports.issue, issue),
                eq(reports.environmentVersion, environmentVersion),
              ),
            )
          summary.disposition = disposition
        }
        return summaries
      },
      { isolationLevel: 'repeatable read' },
    )
  }
  app.get('/api/admin/environment-suggestions', async (req) => summaries(req))
  app.post('/api/admin/environment-suggestions', async (req) => summaries(req, decision.parse(req.body)))
}
