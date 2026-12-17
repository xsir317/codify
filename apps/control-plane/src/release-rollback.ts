import type { Delivery } from './release-store.ts'

// Walk actual effects, never a sorted list of drafts. A pointer outside this
// conversation breaks the chain instead of silently skipping a private version.
export function rollbackTarget(history: Delivery[], live?: Delivery): Delivery | undefined {
  if (!live || live.status !== 'SUCCEEDED' || live.data.action === 'DEPLOY_TEST') return
  const available = new Map(
    history
      .filter(
        (row) =>
          row.projectId === live.projectId &&
          row.mode === live.mode &&
          row.threadId === live.threadId &&
          row.status === 'SUCCEEDED' &&
          row.data.action !== 'DEPLOY_TEST' &&
          row.generation,
      )
      .map((row) => [row.id, row]),
  )
  let current = available.get(live.id)
  while (current) {
    const nextId: string | undefined =
      current.data.action === 'ROLLBACK' ? current.data.rollbackTargetId : current.data.previousLiveId
    const previous: Delivery | undefined = nextId ? available.get(nextId) : undefined
    if (!previous || previous.seq >= current.seq) return
    if (
      previous.data.action === 'PUBLISH' &&
      previous.data.candidate.digest !== live.data.candidate.digest
    )
      return previous
    current = previous
  }
}
