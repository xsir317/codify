import assert from 'node:assert/strict'
import type { setup } from './api.ts'
export type Caller = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['as']>>
export async function openHold(call: Caller, taskId: string) {
  const queue = await call('holds')
  assert.equal(queue.statusCode, 200)
  const item = queue.json().find((h: { taskId: string }) => h.taskId === taskId)
  assert.ok(item)
  const base = 'holds/' + item.id
  const bind = { taskId, version: item.version, reviewId: item.reviewId }
  const res = await call(base + '/view', bind)
  assert.equal(res.statusCode, 200, res.body)
  const view = res.json()
  const body = {
    ...bind,
    receipt: view.receipt,
    binding: view.binding,
    reason: '本次技术意见已明确记录',
  }
  const route = base + '/decisions'
  const decide = (decision: string, reason = body.reason) => call(route, { ...body, decision, reason })
  return { item, body, base, view, route, decide }
}
