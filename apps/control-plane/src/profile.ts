import { supplement } from './metric-reader.ts'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  slots,
  type Profile,
  type ProfileView,
  type Metric,
  type Slot,
} from '../../../packages/shared/src/context.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { fact, freezeContext, parseQuantity, sampleProfile } from './context.ts'
import { metricEvents, profiles, snapshots } from './schema.ts'
import type { Store, Transaction } from './store.ts'

const quantity = z.string().trim().max(48)
function valid(text: string, slot: Slot) {
  try {
    parseQuantity(text, slot === 'turnover')
    return true
  } catch {
    return false
  }
}
export const profileInput = z.strictObject({
  version: z.number().int().positive(),
  profile: z.strictObject({
    description: z.string().trim().max(500),
    constraint: z.string().trim().max(500),
    mcp: z.boolean().optional(),
    values: z
      .record(z.enum(slots), quantity)
      .refine((values) => slots.every((k) => valid(values[k], k))),
  }),
  renew: z.boolean().optional(),
})
export const metricInput = z
  .strictObject({
    eventId: z.uuid(),
    slot: z.enum(slots),
    value: quantity,
    definitionVersion: z.literal('v1'),
    basis: z.enum(['MEASURED', 'ESTIMATED']),
    environment: z.enum(['production', 'staging']),
    observedAt: z.iso.datetime({ offset: true }),
    validUntil: z.iso.datetime({ offset: true }),
  })
  .refine(
    (m) =>
      valid(m.value, m.slot) &&
      Date.parse(m.validUntil) > Date.parse(m.observedAt) &&
      Date.parse(m.observedAt) <= Date.now(),
  )

function manual(
  projectId: string,
  profile: Profile,
  version: number,
  previous?: typeof profiles.$inferSelect,
) {
  const now = Date.now()
  return slots.flatMap((slot) => {
    const text = profile.values[slot]
    if (!text) return []
    const old = previous?.metrics.find((m) => m.slot === slot && m.source === 'MANUAL')
    if (old && previous?.profile.values[slot] === text) return [old]
    return [fact(projectId, 'MANUAL', 'profile:' + version, slot, text, now)]
  })
}
export async function seedProfile(tx: Transaction, projectId: string) {
  await tx
    .insert(profiles)
    .values({
      projectId,
      version: 1,
      profile: sampleProfile,
      metrics: manual(projectId, sampleProfile, 1),
      author: 'sample',
    })
    .onConflictDoNothing()
}
async function load(tx: Transaction, id: string, edit = false) {
  const query = tx.select().from(profiles).where(eq(profiles.projectId, id))
  const [data] = await query.for(edit ? 'update' : 'share')
  if (!data) throw new Error('未配置项目')
  return data
}
export async function capture(tx: Transaction, projectId: string, reviewId: string, required: Slot[]) {
  const row = await load(tx, projectId)
  const now = Date.now()
  const original = freezeContext({ ...row, reviewId, now, required })
  const { metrics, reads } = await supplement({
    projectId,
    reviewId,
    now,
    enabled: row.profile.mcp === true,
    required: original.missingKeys,
  })
  const data = reads.length
    ? freezeContext({ ...row, reviewId, now, required, reads, metrics: [...row.metrics, ...metrics] })
    : original
  await tx.insert(snapshots).values({ id: data.id, projectId, reviewId, data })
  return data
}
export async function readContext(store: Store, projectId: string, id: string) {
  const [row] = await store.db
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.projectId, projectId), eq(snapshots.id, id)))
  return row?.data
}
function visible(row: typeof profiles.$inferSelect): ProfileView {
  const rated = freezeContext({ ...row, reviewId: 'settings', now: Date.now(), required: [] })
  return {
    version: row.version,
    profile: row.profile,
    metrics: rated.metrics.map(
      ({ slot, source, quality, qualityReason, validUntil, basis, value, observedAt }) => ({
        slot,
        source,
        quality,
        qualityReason,
        validUntil,
        basis,
        value,
        observedAt,
      }),
    ),
  }
}
export function contextService(store: Store, projectId: string) {
  async function authorized(tx: Transaction, actorId: string, edit = true) {
    const actor = await store.getRole(projectId, actorId, tx)
    if (!actor?.active || !actor.manage) throw new Error('无画像管理权')
    return load(tx, projectId, edit)
  }
  function view(actor: string) {
    return store.db.transaction(async (tx) => visible(await authorized(tx, actor, false)))
  }
  function save(actor: string, { profile, version, renew }: z.infer<typeof profileInput>) {
    return store.db.transaction(async (tx) => {
      const row = await authorized(tx, actor)
      if (version !== row.version) throw new Error('画像已更新')
      const metrics = [
        ...manual(projectId, profile, version + 1, renew ? undefined : row),
        ...row.metrics.filter((m) => m.source === 'PUSH'),
      ]
      const update = { version: version + 1, profile, metrics, author: actor, updatedAt: new Date() }
      await tx.update(profiles).set(update).where(eq(profiles.projectId, projectId))
      return visible({ ...row, ...update })
    })
  }
  function push(actorId: string, body: z.infer<typeof metricInput>) {
    return store.db.transaction(async (tx) => {
      const row = await authorized(tx, actorId)
      const { eventId, slot, value, environment, basis, validUntil } = body
      const [existing] = await tx
        .select()
        .from(metricEvents)
        .where(and(eq(metricEvents.projectId, projectId), eq(metricEvents.eventId, eventId)))
      if (existing) {
        if (existing.digest !== digest(body)) throw new Error('相同来源事件内容冲突')
        return { id: existing.data.id }
      }
      const data: Metric = {
        ...fact(projectId, 'PUSH', eventId, slot, value, Date.parse(body.observedAt)),
        environment,
        basis,
        validUntil,
      }
      await tx.insert(metricEvents).values({ projectId, eventId, actorId, digest: digest(body), data })
      const same = (m: Metric) => m.slot === slot && m.source === 'PUSH'
      const previous = row.metrics.find(same)
      if (!previous || Date.parse(previous.observedAt) <= Date.parse(data.observedAt)) {
        const metrics = [...row.metrics.filter((m) => !same(m)), data]
        await tx
          .update(profiles)
          .set({ metrics, version: row.version + 1, updatedAt: new Date() })
          .where(eq(profiles.projectId, projectId))
      }
      return { id: data.id }
    })
  }
  return { view, save, push }
}
export async function profileVersion(tx: Transaction, projectId: string) {
  return (await load(tx, projectId)).version
}
