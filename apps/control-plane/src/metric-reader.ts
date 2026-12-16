import { z } from 'zod'
import type { Metric, MetricRead, Slot } from '../../../packages/shared/src/context.ts'
import { fact, sampleProfile } from './context.ts'
interface Grant {
  projectId: string
  reviewId: string
  enabled: boolean
  required: readonly Slot[]
  now: number
}
const common = { projectId: z.string(), reviewId: z.string(), purpose: z.literal('risk') }
const tools = z.discriminatedUnion('tool', [
  z.strictObject({
    ...common,
    tool: z.literal('get_project_metric'),
    key: z.enum(['regional', 'global']),
    window: z.literal('rolling-day'),
  }),
  z.strictObject({
    ...common,
    tool: z.literal('get_service_capacity'),
    service: z.literal('inventory'),
    environment: z.literal('production'),
    operation: z.literal('read'),
  }),
])
// This local MCP substitute has no network transport, SQL input or user-facing
// endpoint. The caller's identity and project come from the control plane.
export function metricReader(
  identity: MetricRead['identity'],
  grant: Grant,
  read: (s: Slot) => string = (s) => sampleProfile.values[s],
) {
  const reads: MetricRead[] = []
  async function query(input: unknown): Promise<Metric[]> {
    const call = tools.safeParse(input).data
    const log: MetricRead = {
      identity,
      tool: call?.tool ?? 'unavailable',
      at: new Date(grant.now).toISOString(),
      purpose: 'risk',
      slots: [],
      result: 'DENIED',
    }
    reads.push(log)
    if (
      !grant.enabled ||
      identity !== 'independent-review' ||
      !call ||
      call.projectId !== grant.projectId ||
      call.reviewId !== grant.reviewId
    )
      return []
    if (reads.length > 2) {
      log.result = 'BUDGET'
      return []
    }
    const fields: Slot[] = call.tool === 'get_project_metric' ? [call.key] : ['peak', 'capacity']
    if (call.tool === 'get_project_metric' && !grant.required.includes(call.key)) return []
    log.slots = fields.filter((s) => grant.required.includes(s))
    if (!log.slots.length) return []
    try {
      const result = log.slots.map((s) =>
        fact(grant.projectId, 'MCP', 'sample-catalog:v1:' + grant.reviewId, s, read(s), grant.now),
      )
      log.result = 'OK'
      return result
    } catch {
      log.result = 'ERROR'
      return []
    }
  }
  return { reads, query }
}
export async function supplement(grant: Grant) {
  const reader = metricReader('independent-review', grant)
  const metrics: Metric[] = []
  if (grant.enabled) {
    const base = { projectId: grant.projectId, reviewId: grant.reviewId, purpose: 'risk' }
    const key = grant.required.find((s) => s === 'regional' || s === 'global')
    if (key)
      metrics.push(
        ...(await reader.query({ ...base, tool: 'get_project_metric', key, window: 'rolling-day' })),
      )
    if (grant.required.includes('peak') || grant.required.includes('capacity'))
      metrics.push(
        ...(await reader.query({
          ...base,
          tool: 'get_service_capacity',
          service: 'inventory',
          environment: 'production',
          operation: 'read',
        })),
      )
  }
  return { reads: reader.reads, metrics }
}
