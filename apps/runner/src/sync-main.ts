import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Change, Content } from '../../../packages/shared/src/artifacts.ts'
import {
  dependencyLockfile,
  dependencyManifest,
  inspectDependency,
} from '../../../packages/shared/src/dependencies.ts'
import { checkedFiles } from '../../../packages/shared/src/dispatch.ts'
import {
  canInspectDependency,
  overlappingPaths,
  type MainSyncRequest,
  type MainSyncResult,
} from '../../../packages/shared/src/main-sync.ts'
import { readable, writable, type GitScope } from '../../../packages/shared/src/scope.ts'
import { git, requireCommit, textGit } from './git.ts'
import { readBaseline, validateScope } from './prepare.ts'
import type { Runner } from './run.ts'
import { initializeRemote, readMain } from './sample-remote.ts'
import { describeConflict, resolveSimple } from './merge-agent.ts'

function files(repo: string, sha: string, scope: GitScope) {
  return new Map(readBaseline(repo, sha, scope).map(({ path, ...content }) => [path, content]))
}

// Only the three authorized texts enter a private scratch directory. No checkout,
// repository-supplied merge driver, branch update or conflict marker is needed.
function mergeText(base: string, ours: string, main: string) {
  if (ours === main || base === main) return ours
  if (base === ours) return main
  const dir = mkdtempSync(join(tmpdir(), 'codify-merge-'))
  try {
    writeFileSync(join(dir, 'ours'), ours)
    writeFileSync(join(dir, 'base'), base)
    writeFileSync(join(dir, 'main'), main)
    return git(dir, ['merge-file', '-p', 'ours', 'base', 'main']).toString('utf8')
  } catch (error) {
    // merge-file returns the number of conflicts, capped at 127.
    const status = (error as { status?: number }).status
    if (status && status > 0 && status <= 127) return undefined
    throw error
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function merge(
  { path, before, after }: Change,
  main: Content | null,
  automatic: string[],
  decision?: MainSyncRequest['decision'],
): Content | null | undefined {
  if (isDeepStrictEqual(before, main) || isDeepStrictEqual(after, main)) return after
  // Both sides added different files, or one side removed a modified file.
  if (!before || !after || !main) return undefined
  // Different lines of a single business rule can still disagree. The
  // offline adapter never infers intent from a clean textual merge there.
  const rule = [
    'pricing/discount.mjs',
    'activity/stock.mjs',
    'activity/audience.json',
    'activity/stock-label.mjs',
  ].includes(path)
  let text = rule ? undefined : mergeText(before.text, after.text, main.text)
  if (text === undefined) {
    const choice = decision?.path === path ? decision.choice : undefined
    if (rule) {
      if (!choice) return
      text = choice === 'ours' ? after.text : main.text
    } else {
      text = resolveSimple(path, before.text, after.text, main.text, choice)
      if (text !== undefined && !choice) automatic.push(path)
    }
  }
  if (text === undefined) return undefined
  return { mode: before.mode === after.mode ? main.mode : after.mode, text }
}

export function syncMain(runner: Runner, request: MainSyncRequest): MainSyncResult {
  const { base, scope } = request
  if (request.projectId !== runner.projectId) throw new Error('不是当前项目')
  requireCommit(base)
  validateScope(scope)
  const patch = checkedFiles(request.changes, (path) => writable(scope, path))
  const repo = initializeRemote(runner)
  const sha = readMain(repo)
  if (textGit(repo, 'cat-file', '-t', base) !== 'commit') throw new Error('任务基线必须是提交')
  git(repo, ['merge-base', '--is-ancestor', runner.fixture.head, base])
  git(repo, ['merge-base', '--is-ancestor', base, sha])
  const main = files(repo, sha, scope)
  const original = base === sha || !patch.size ? main : files(repo, base, scope)
  const upstream = git(repo, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--name-only',
    '--no-renames',
    '-z',
    base,
    sha,
    '--',
  ])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
  // Hidden upstream edits affect the tree comparison, never the disclosed paths.
  let contentChanged = upstream.some((path) => !patch.has(path))
  const conflicts: string[] = []
  const automatic: string[] = []
  let options: MainSyncResult['options']
  const changes: Change[] = []
  for (const path of new Set([...main.keys(), ...Array.from(patch.keys()).sort()])) {
    const local = patch.get(path)
    if (!local) continue
    if (!isDeepStrictEqual(local.before, original.get(path) ?? null))
      throw new Error('任务改动与原基线不匹配')
    const before = main.get(path) ?? null
    if (
      !before &&
      local.after &&
      upstream.some((other) => main.has(other) && overlappingPaths(path, other))
    ) {
      conflicts.push(path)
      continue
    }
    const decision = request.decision?.sha === sha ? request.decision : undefined
    const after = merge(local, before, automatic, decision)
    if (after === undefined) {
      conflicts.push(path)
      if (before && local.before && local.after) {
        const description = describeConflict(path, local.before.text, local.after.text, before.text)
        if (
          description.ours !== description.main &&
          !Object.values(description).some((text) => text.includes('核对')) &&
          merge(local, before, [], { path, sha, choice: 'ours' }) !== undefined
        )
          options = { path, ...description }
      }
      continue
    }
    if (!isDeepStrictEqual(local.after, after)) contentChanged = true
    if (!isDeepStrictEqual(before, after)) changes.push({ path, before, after })
  }
  checkedFiles(changes, (path) => writable(scope, path))
  if (readMain(repo) !== sha) throw new Error('主干已变化，请重新核对')
  return {
    sha,
    ...(conflicts.length === 1 && options ? { options } : {}),
    ...(!conflicts.length && automatic.length ? { automatic } : {}),
    paths: upstream.filter((path) => readable(scope, path)),
    conflicts,
    changes: conflicts.length ? [] : changes,
    contentChanged: !conflicts.length && contentChanged,
    dependency: canInspectDependency(scope)
      ? inspectDependency(main.get(dependencyManifest)?.text, main.get(dependencyLockfile)?.text)
      : 'missing',
  }
}
