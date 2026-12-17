import { isDeepStrictEqual } from 'node:util'
import type { Change } from './artifacts.ts'
import { dependencyLockfile, dependencyManifest, type DependencyLock } from './dependencies.ts'
import { checkedFiles } from './dispatch.ts'
import { readable, writable, type GitScope } from './scope.ts'

export interface MainSyncRequest {
  decision?: { sha: string; path: string; choice: 'ours' | 'main' }
  projectId: string
  base: string
  changes: Change[]
  scope: GitScope
}

export interface MainSyncResult {
  automatic?: string[]
  options?: { path: string; ours: string; main: string }
  sha: string
  /** Upstream changes in the caller's current read scope only. */
  paths: string[]
  conflicts: string[]
  /** Remaining task changes relative to sha. Empty on conflict. */
  changes: Change[]
  /** The whole tree, including paths the caller may not inspect. */
  contentChanged: boolean
  dependency?: DependencyLock
}

export function canInspectDependency(scope: GitScope) {
  return readable(scope, dependencyManifest) && readable(scope, dependencyLockfile)
}

// Match the workspace's case-insensitive path checks. A file and a
// subdirectory at the same path cannot coexist either.
export function overlappingPaths(left: string, right: string) {
  const a = left.toLowerCase()
  const b = right.toLowerCase()
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
}

export function checkSyncResult(request: MainSyncRequest, result: MainSyncResult) {
  const { scope } = request
  const { sha, paths, changes, conflicts, contentChanged, dependency } = result
  const task = checkedFiles(request.changes, (path) => writable(scope, path))
  if (
    typeof sha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(sha) ||
    typeof contentChanged !== 'boolean' ||
    !Array.isArray(paths) ||
    paths.some((path) => !readable(scope, path)) ||
    !Array.isArray(conflicts) ||
    conflicts.some((path) => !task.has(path) || !paths.some((other) => overlappingPaths(path, other))) ||
    !Array.isArray(changes) ||
    (conflicts.length && changes.length) ||
    (sha === request.base && (paths.length || contentChanged)) ||
    (dependency !== undefined &&
      dependency !== 'missing' &&
      (!canInspectDependency(scope) || !['invalid', 'ready', 'unavailable'].includes(dependency)))
  )
    throw new Error('无效的主干比较结果')
  const next = checkedFiles(changes, (path) => task.has(path))
  if (result.automatic?.some((path) => !task.has(path) || !paths.includes(path)))
    throw new Error('自动处理路径无效')
  if (result.options) {
    const { path, ours, main } = result.options
    if (
      conflicts.length !== 1 ||
      conflicts[0] !== path ||
      ![ours, main].every(
        (value) => typeof value === 'string' && value.length > 0 && value.length <= 120,
      )
    )
      throw new Error('冲突选项与授权范围不符')
  }
  for (const [path, prior] of task) {
    if (!conflicts.length && !paths.includes(path) && !isDeepStrictEqual(next.get(path), prior))
      throw new Error('主干比较改变了无关改动')
  }
}
