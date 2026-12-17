import { protectedConfiguration } from './dependencies.ts'

export interface RepoGrant {
  read: string[]
  write: string[]
  history: boolean
  denyRead?: string[]
  denyWrite?: string[]
}

export interface GitScope {
  historyMode: 'full' | 'snapshot'
  workspaceMode: 'readonly' | 'write_isolated'
  readableGlobs: string[]
  deniedReadGlobs: string[]
  writableGlobs: string[]
  deniedWriteGlobs: string[]
}

export function safePath(path: string) {
  return (
    path.length <= 1024 &&
    path.normalize('NFC') === path &&
    path
      .split('/')
      .every(
        (part) =>
          part.length > 0 &&
          part.length <= 255 &&
          !/[\x00-\x1f\x7f\\:*?"<>|]|[ .]$/.test(part) &&
          !/^(?:\.git|git~1|con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part),
      )
  )
}

// Only ** and explicit directories ending in /** are supported. Keep the slash
// when comparing prefixes so "activity/" cannot include "activity-legacy/".
export function prefix(glob: string) {
  if (glob === '**') return ''
  if (!glob.endsWith('/**') || !safePath(glob.slice(0, -3))) throw new Error('目录规则无效')
  return glob.slice(0, -2)
}
function covers(glob: string, other: string) {
  return prefix(other).startsWith(prefix(glob))
}
function intersect(left: string[], right: string[]) {
  return left.flatMap((l) => right.flatMap((r) => (covers(l, r) ? [r] : covers(r, l) ? [l] : [])))
}
function reduce(globs: string[], denied: string[]) {
  const unique = [...new Set(globs)].sort()
  return unique.filter(
    (g) => !denied.some((d) => covers(d, g)) && !unique.some((other) => other !== g && covers(other, g)),
  )
}

export function compileScope(grant: RepoGrant, request: Pick<RepoGrant, 'read' | 'write'>): GitScope {
  const deniedReadGlobs = reduce(grant.denyRead ?? [], [])
  const deniedWriteGlobs = reduce([...(grant.denyWrite ?? []), ...deniedReadGlobs], [])
  for (const rules of [
    grant.read,
    grant.write,
    request.read,
    request.write,
    deniedReadGlobs,
    deniedWriteGlobs,
  ])
    rules.forEach(prefix)
  const readableGlobs = reduce(intersect(grant.read, request.read), deniedReadGlobs)
  const writableGlobs = reduce(
    intersect(intersect(grant.write, request.write), readableGlobs),
    deniedWriteGlobs,
  )
  if (writableGlobs.some((w) => w === '**' || deniedWriteGlobs.some((d) => covers(w, d))))
    throw new Error('无法隔离写入目录')
  return {
    historyMode:
      grant.history && readableGlobs.includes('**') && !deniedReadGlobs.length ? 'full' : 'snapshot',
    workspaceMode: writableGlobs.length ? 'write_isolated' : 'readonly',
    readableGlobs,
    deniedReadGlobs,
    writableGlobs,
    deniedWriteGlobs,
  }
}
function matches(path: string, globs: string[]) {
  return globs.some((g) => path.startsWith(prefix(g)))
}
export function readable(scope: GitScope, path: string) {
  return safePath(path) && matches(path, scope.readableGlobs) && !matches(path, scope.deniedReadGlobs)
}
export function writable(scope: GitScope, path: string) {
  return (
    scope.workspaceMode === 'write_isolated' &&
    readable(scope, path) &&
    !protectedConfiguration(path) &&
    matches(path, scope.writableGlobs) &&
    !matches(path, scope.deniedWriteGlobs)
  )
}
