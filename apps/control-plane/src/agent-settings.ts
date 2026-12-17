import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  agentOptions,
  agentProbes,
  initialAgentSettings,
  type AgentSettings,
  type AgentOptions,
} from '../../../packages/shared/src/agent-catalog.ts'
import type { Role } from '../../../packages/shared/src/model.ts'
import { ApiError } from './api-error.ts'
import { agentSettings, projects, openCodeNodes } from './schema.ts'
import type { Store, Transaction } from './store.ts'

const id = z.string().min(1).max(128)
const update = z.strictObject({
  version: z.number().int().positive(),
  engine: id,
  policy: z.strictObject({
    engine: id,
    transport: z.enum(['auto', 'acp', 'cli']).optional(),
    allowModel: z.boolean(),
    allowEffort: z.boolean(),
    defaultModelId: id,
    models: z
      .array(
        z.strictObject({
          id,
          efforts: z.array(id).max(64),
          defaultEffortId: id.optional(),
        }),
      )
      .min(1)
      .max(128),
  }),
})

export function changeAgentSettings(
  current: AgentSettings,
  body: unknown,
  actor: string,
): AgentSettings {
  const { version, engine, policy } = update.parse(body)
  if (version !== current.version) throw new ApiError(409, '工作 AI 配置已变化，请重新载入。')
  const probe = agentProbes().find((item) => item.engine === engine)
  if (!probe || engine !== policy.engine) throw new ApiError(400, '请选择已登记的工作引擎。')
  if (policy.transport !== undefined && engine !== 'opencode')
    throw new ApiError(400, '仅 OpenCode 可以选择接入方式。')
  const ids = new Set(policy.models.map((m) => m.id))
  if (ids.size !== policy.models.length || !ids.has(policy.defaultModelId))
    throw new ApiError(400, '模型列表重复或缺少默认模型。')
  for (const config of policy.models) {
    const model = probe.models.find((item) => item.id === config.id)
    if (!model) throw new ApiError(400, '当前引擎未提供所选模型。')
    const efforts = new Set(config.efforts)
    const validDefault =
      model.efforts.length === 0
        ? config.defaultEffortId === undefined
        : config.defaultEffortId !== undefined && efforts.has(config.defaultEffortId)
    if (
      !validDefault ||
      config.efforts.length !== efforts.size ||
      config.efforts.some((e) => !model.efforts.some((item) => item.id === e))
    )
      throw new ApiError(400, '请核对模型支持的思考强度及其默认档位。')
  }
  return {
    version: version + 1,
    updatedBy: actor,
    engine,
    policies: current.policies.map((previous) => (previous.engine === engine ? policy : previous)),
  }
}

export async function readAgentSettings(tx: Transaction, projectId: string): Promise<AgentSettings> {
  const [row] = await tx.select().from(agentSettings).where(eq(agentSettings.projectId, projectId))
  if (!row) return initialAgentSettings
  const added = initialAgentSettings.policies.filter(
    (p) => !row.data.policies.some((existing) => existing.engine === p.engine),
  )
  return { ...row.data, policies: [...row.data.policies, ...added] }
}

async function bridgeVersion(tx: Transaction, projectId: string) {
  const [node] = await tx.select().from(openCodeNodes).where(eq(openCodeNodes.projectId, projectId))
  if (node && Date.now() - node.seenAt.getTime() < 10000) return node.version
}
export async function liveOptions(tx: Transaction, projectId: string, options: AgentOptions) {
  if (options.external) options.external.online = !!(await bridgeVersion(tx, projectId))
  return options
}

export function registerAgentSettings(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  app.get('/api/agent-options', async (req) => {
    const user = await member(req)
    return store.db.transaction(async (tx) =>
      liveOptions(tx, user.projectId, agentOptions(await readAgentSettings(tx, user.projectId))),
    )
  })
  const path = '/api/admin/projects/:project/agent-settings'
  async function settings(req: FastifyRequest, save: boolean) {
    const user = await member(req)
    const { project } = z.object({ project: id }).parse(req.params)
    if (user.projectId !== project || !user.manage) throw new ApiError(403, '需要项目管理权。')
    return store.db.transaction(async (tx) => {
      // Serialize even the first write with project authorization and active dispatch.
      const [row] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, project))
        .for(save ? 'update' : 'share')
      const manager = await store.getRole(project, user.actorId, tx)
      if (!row || !manager?.active || !manager.manage) throw new ApiError(403, '需要项目管理权。')
      const current = await readAgentSettings(tx, project)
      const version = await bridgeVersion(tx, project)
      const probes = agentProbes()
      for (const p of probes)
        if (p.external && version) {
          p.external.online = true
          p.engineVersion = version
        }
      if (!save) return { settings: current, probes }
      const settings = changeAgentSettings(current, req.body, manager.actorId)
      if (settings.engine === 'opencode' && !version)
        throw new ApiError(409, '本机 OpenCode 未连接，请先启动 pnpm opencode。')
      await tx
        .insert(agentSettings)
        .values({ projectId: project, data: settings })
        .onConflictDoUpdate({ target: agentSettings.projectId, set: { data: settings } })
      return { settings, probes }
    })
  }
  app.get(path, (req) => settings(req, false))
  app.post(path, (req) => settings(req, true))
}
