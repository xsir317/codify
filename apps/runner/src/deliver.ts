import type { DeliveryOrder } from '../../../packages/shared/src/protocol.ts'
import type { Finding } from '../../../packages/shared/src/delivery.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { localFacts, prepareLocal } from './local-delivery.ts'
import type { Runner } from './run.ts'
import type { Link } from './channel.ts'

// Every call is one operation or one read-only reconciliation. Losing a
// response leaves an issued command on the control plane, never a new job.
export async function deliver(runner: Runner, link: Link, order: DeliveryOrder) {
  if (!link.online()) return false
  const { step } = order
  const spec = order.type === 'delivery' ? order.job.spec : order.spec
  const binding = { step, taskId: spec.target.taskId, deliveryId: spec.deliveryId }
  async function report(commandId: string, commit: string, finding: Finding) {
    if (!link.online()) return false
    await link.send({ type: 'delivery:receipt', ...binding, commandId, commit, finding })
    return true
  }
  if (order.type === 'delivery:probe') {
    const facts = localFacts(runner, spec, order.commit)
    return report(order.commandId, order.commit, facts.inspect(step))
  }
  async function blocked() {
    if (link.online()) await link.send({ type: 'delivery:blocked', ...binding })
    return false
  }
  let local: ReturnType<typeof prepareLocal>
  try {
    local = prepareLocal(runner, order.job)
  } catch {
    return blocked()
  }
  try {
    if (local.inspect(step) !== 'ABSENT') return blocked()
    if (!link.online()) return false
    const answer = await link.send({
      type: 'delivery:authorize',
      ...binding,
      commit: local.commit,
      specDigest: digest(spec),
    })
    if (answer.type !== 'delivery:approved' || !link.online()) return false
    try {
      local.apply(step, answer.approval, link)
    } catch {
      /* A failed write may have reached the sample remote. Read back below. */
    }
    if (!link.online()) return false
    return report(answer.approval.commandId, local.commit, local.inspect(step))
  } finally {
    local.close()
  }
}
