import type { AgentSessionView } from '../../../packages/shared/src/threads.ts'

const sleepAfter = 30 * 60_000
const warnAfter = 7 * 86_400_000
export const expireAfter = 14 * 86_400_000

export function sessionView(
  lastUsedAt: Date,
  now: number,
  busy: boolean,
  unavailable: boolean,
): AgentSessionView {
  const idle = busy ? 0 : now - lastUsedAt.getTime()
  const expired = unavailable || idle >= expireAfter
  return {
    status: expired ? 'EXPIRED' : idle >= sleepAfter ? 'DORMANT' : 'ACTIVE',
    expiring: !expired && idle >= warnAfter,
    expiresAt: new Date(lastUsedAt.getTime() + expireAfter).toISOString(),
  }
}
