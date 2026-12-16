import type { Change, ProjectFile, Content, Inspection } from '../../../packages/shared/src/artifacts.ts'
import { writable, type GitScope } from '../../../packages/shared/src/scope.ts'

function entries(files: ProjectFile[]) {
  const map = new Map<string, Content>()
  for (const { path, mode, text } of files) {
    if (map.has(path)) throw new Error('重复路径')
    map.set(path, { mode, text })
  }
  return map
}

// A rename is a deletion plus an addition. Checking both endpoints also
// covers copies and moves that modify the contents along the way.
export function inspectChanges(
  before: ProjectFile[],
  after: ProjectFile[],
  scope: GitScope,
): Inspection {
  const old = entries(before)
  const next = entries(after)
  const changes: Change[] = []
  let blockedCount = 0
  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(path)
    const b = next.get(path)
    if (a?.text === b?.text && a?.mode === b?.mode) continue
    if (!writable(scope, path)) blockedCount++
    changes.push({ path, before: a ?? null, after: b ?? null })
  }
  if (blockedCount) return { safe: false, blockedCount, changes: [] }
  return { safe: true, changes }
}
