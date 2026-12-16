import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { safePath } from '../../../packages/shared/src/scope.ts'
import type {
  Draft,
  ImportJob,
  ImportState,
  Metadata,
  Ownership,
  Proposal,
} from '../../../packages/shared/src/assets.ts'
import { imports, assetRules } from './schema.ts'
import type { Store } from './store.ts'

// Explicit aliases for this sample only. Matching a team suggests a contact,
// never an authorization. Unsupported patterns are reported to the admin.
const aliases = new Map([
  ['@design', 'lin'],
  ['@pricing', 'alice'],
])
export function propose(metadata: Metadata) {
  const { directories, owners } = metadata
  if (
    directories.some((p) => !safePath(p) || p.includes('/')) ||
    new Set(directories).size !== directories.length
  )
    throw new Error('无效目录')
  const warnings: string[] = []
  if (!owners) warnings.push('未找到可用的 CODEOWNERS，请手动补录归属。')
  const hints = new Map<string, Set<string>>()
  for (const line of (owners ?? '').split('\n')) {
    const rule = line.split('#')[0]!.trim()
    if (!rule) continue
    const [pattern, ...members] = rule.split(/\s+/)
    const path = pattern?.match(/^\/([^/]+)\/$/)?.[1]
    if (!path || !directories.includes(path) || !members.length) {
      warnings.push('有规则无法按一级目录匹配，请人工核对。')
      continue
    }
    const set = hints.get(path) ?? new Set<string>()
    members.forEach((member) => set.add(member))
    hints.set(path, set)
  }
  const rows = directories.map((path): Proposal => {
    const users = Array.from(hints.get(path) ?? [])
    const owner = users.length === 1 ? (aliases.get(users[0]!) ?? null) : null
    return {
      path,
      owner,
      issue: !users.length ? 'missing' : users.length > 1 ? 'conflict' : !owner ? 'unmapped' : null,
    }
  })
  return { rows, warnings: [...new Set(warnings)] }
}

type Tx = Parameters<Parameters<Store['db']['transaction']>[0]>[0]
const source = (d: Draft): ImportJob => ({
  id: d.id,
  repository: d.repository,
  projectId: d.projectId,
  baseCommitSha: d.baseCommitSha,
})

export function assetService(store: Store, projectId: string) {
  const db = store.db
  async function manager(tx: Tx, actorId: string) {
    const role = await store.getRole(projectId, actorId, tx)
    if (!role?.active || !role.manage) throw new Error('需要项目管理权')
  }
  async function state(tx: Tx) {
    return (
      (
        await tx.select().from(assetRules).where(eq(assetRules.projectId, projectId)).for('update')
      )[0] ?? { version: 0, rules: [] }
    )
  }
  async function lock(tx: Tx, id: string) {
    const [row] = await tx
      .select()
      .from(imports)
      .where(and(eq(imports.id, id), eq(imports.projectId, projectId)))
      .for('update')
    if (!row) throw new Error('找不到归属草稿')
    return row.data
  }
  function save(tx: Tx, data: Draft) {
    return tx.update(imports).set({ data, state: data.state }).where(eq(imports.id, data.id))
  }
  return {
    async start(actorId: string) {
      return db.transaction(async (tx) => {
        await manager(tx, actorId)
        const project = await store.getProject(projectId, tx)
        if (!project) throw new Error('缺少登记项目')
        await tx.insert(assetRules).values({ projectId, version: 0, rules: [] }).onConflictDoNothing()
        const data: Draft = {
          id: randomUUID(),
          projectId,
          createdBy: actorId,
          repository: 'registered-sample',
          baseCommitSha: project.baseCommitSha,
          state: 'pending',
          fromVersion: (await state(tx)).version,
          version: 0,
          rows: [],
          warnings: [],
        }
        await tx.insert(imports).values({ id: data.id, projectId, state: data.state, data })
        return data
      })
    },
    async next() {
      const [item] = await db
        .select()
        .from(imports)
        .where(and(eq(imports.projectId, projectId), eq(imports.state, 'pending')))
        .orderBy(asc(imports.createdAt))
        .limit(1)
      return item ? source(item.data) : null
    },
    async receive(job: ImportJob, metadata: Metadata | null) {
      await db.transaction(async (tx) => {
        const draft = await lock(tx, job.id)
        const project = await store.getProject(projectId, tx)
        if (!isDeepStrictEqual(source(draft), job) || project?.baseCommitSha !== job.baseCommitSha)
          throw new Error('导入来源不符')
        if (draft.state !== 'pending') return
        const parsed = z
          .strictObject({
            directories: z.array(z.string()).max(100),
            owners: z.string().max(16384).nullable(),
          })
          .safeParse(metadata)
        let proposal
        if (parsed.success) {
          try {
            proposal = propose(parsed.data)
          } catch {
            proposal = null
          }
        }
        if (!proposal) {
          await save(tx, { ...draft, state: 'failed', warnings: ['读取失败，已保留原有归属。'] })
          return
        }
        await save(tx, { ...draft, state: 'preview', version: 1, ...proposal })
      })
    },
    async get(actorId: string, id?: string): Promise<ImportState> {
      return db.transaction(async (tx) => {
        await manager(tx, actorId)
        const [row] = await tx
          .select()
          .from(imports)
          .where(and(eq(imports.projectId, projectId), id ? eq(imports.id, id) : undefined))
          .orderBy(desc(imports.createdAt))
          .limit(1)
        const { version, rules } = await state(tx)
        return { version, rules, draft: row?.data ?? null }
      })
    },
    async confirm(actorId: string, id: string, revision: number, selected: Ownership[]) {
      return db.transaction(async (tx) => {
        await manager(tx, actorId)
        const draft = await lock(tx, id)
        const project = await store.getProject(projectId, tx)
        if (draft.version !== revision || project?.baseCommitSha !== draft.baseCommitSha)
          throw new Error('草稿已失效')
        if (draft.state === 'confirmed' && isDeepStrictEqual(selected, draft.confirmed)) return
        const existing = await state(tx)
        if (draft.state !== 'preview' || draft.fromVersion !== existing.version)
          throw new Error('请重新预览归属')
        if (!selected.length || new Set(selected.map((r) => r.path)).size !== selected.length)
          throw new Error('需要唯一、明确的归属')
        const rules = new Map(existing.rules.map((rule) => [rule.path, rule]))
        for (const rule of selected) {
          if (
            !draft.rows.some((item) => item.path === rule.path) ||
            !(await store.getRole(projectId, rule.owner, tx))?.active
          )
            throw new Error('无效的目录或成员')
          rules.set(rule.path, rule)
        }
        await tx
          .update(assetRules)
          .set({ version: existing.version + 1, rules: [...rules.values()] })
          .where(eq(assetRules.projectId, projectId))
        await save(tx, { ...draft, state: 'confirmed', confirmed: selected, confirmedBy: actorId })
      })
    },
  }
}
