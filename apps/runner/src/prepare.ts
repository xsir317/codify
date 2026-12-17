import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { compileScope, readable, safePath, type GitScope } from '../../../packages/shared/src/scope.ts'
import { git, requireCommit, textGit } from './git.ts'

import { collect } from './files.ts'
import { validateParent, type Dispatch } from '../../../packages/shared/src/dispatch.ts'
import type { ProjectFile } from '../../../packages/shared/src/artifacts.ts'

export function validateScope(scope: GitScope) {
  const {
    readableGlobs: read,
    writableGlobs: write,
    deniedReadGlobs: denyRead,
    deniedWriteGlobs: denyWrite,
  } = scope
  const normalized = compileScope(
    { read, write, denyRead, denyWrite, history: scope.historyMode === 'full' },
    { read, write },
  )
  if (!read.length || !isDeepStrictEqual(scope, normalized))
    throw new Error('工作区授权或历史模式不匹配')
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export function readBaseline(repo: string, sha: string, scope: GitScope): ProjectFile[] {
  requireCommit(sha)
  validateScope(scope)
  const files: ProjectFile[] = []
  const paths = new Set<string>()
  const entries = utf8
    .decode(git(repo, ['ls-tree', '-r', '-z', sha]))
    .split('\0')
    .filter(Boolean)
  for (const item of entries) {
    const [info, path] = item.split('\t')
    if (
      !info ||
      !path ||
      !safePath(path) ||
      item.split('\t').length !== 2 ||
      paths.has(path.toLowerCase())
    )
      throw new Error('异常项目路径')
    paths.add(path.toLowerCase())
    if (!readable(scope, path)) continue
    const [mode, type, id] = info.split(' ')
    if (!id || type !== 'blob' || (mode !== '100644' && mode !== '100755'))
      throw new Error('样本仅支持普通文件')
    const text = utf8.decode(git(repo, ['cat-file', 'blob', id]))
    if (text.includes('\0')) throw new Error('样本仅支持文本')
    files.push({ path, mode, text })
  }
  if (!files.length) throw new Error('无授权内文件')
  return files
}

export function prepare(repo: string, directory: string, sha: string, scope: GitScope) {
  return prepareWorkspace(repo, directory, sha, scope).baseline
}

export function prepareWorkspace(
  repo: string,
  directory: string,
  sha: string,
  scope: GitScope,
  packet?: Dispatch,
) {
  const baseline = readBaseline(repo, sha, scope)
  const files = new Map(baseline.map((f) => [f.path, f]))
  if (packet) {
    const { manifest, work, parentChanges } = packet
    if (manifest.baseCommitSha !== sha) throw new Error('基线与本轮授权不符')
    validateParent(manifest, work, scope, parentChanges)
    for (const { path, before, after } of parentChanges ?? []) {
      const file = files.get(path)
      if (!isDeepStrictEqual(before, file ? { mode: file.mode, text: file.text } : null))
        throw new Error('父版原文与基线不匹配')
      if (after) files.set(path, { path, mode: after.mode, text: after.text })
      else files.delete(path)
    }
  }
  mkdirSync(directory)
  try {
    if (scope.historyMode === 'full') {
      git(directory, ['init', '-q', '--object-format=sha1', '--template='])
      git(directory, ['fetch', '--no-tags', '--no-write-fetch-head', resolve(repo), sha])
      if (textGit(directory, 'rev-parse', '--is-shallow-repository') !== 'false')
        throw new Error('历史不完整')
      git(directory, ['update-ref', '--no-deref', 'HEAD', sha])
      git(directory, ['read-tree', sha])
    }
    // Write the same authorized bytes in both modes, without checkout filters.
    for (const file of files.values()) {
      const dest = join(directory, file.path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, file.text, { flag: 'wx', mode: file.mode === '100755' ? 0o755 : 0o644 })
    }
    const prior = packet?.parentChanges ? collect(directory) : baseline
    if (packet?.parentChanges) {
      if (prior.length !== files.size || prior.some((f) => !isDeepStrictEqual(f, files.get(f.path))))
        throw new Error('工作区与父候选不符')
    }
    return { baseline, prior }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}
