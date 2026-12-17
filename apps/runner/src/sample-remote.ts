import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Target } from '../../../packages/shared/src/dispatch.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { git, textGit, requireCommit } from './git.ts'
import type { Runner } from './run.ts'

// Only the runner owns this local, bare sample remote. Neither the sandbox
// nor a request supplies a destination, credentials, refspec or Git command.
export function sampleRemote(runner: Runner) {
  return join(runner.state, 'sample-' + digest(runner.projectId) + '.git')
}

export function initializeRemote(runner: Runner) {
  const remote = sampleRemote(runner)
  const initialized = remote + '.initialized'
  if (!existsSync(remote)) {
    if (existsSync(initialized)) throw new Error('样本仓库已丢失，不能重置主干')
    const stage = mkdtempSync(join(runner.state, 'initialize-'))
    try {
      git(stage, ['init', '--bare', '--initial-branch=main', '--object-format=sha1', '--template='])
      git(stage, [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        runner.repo,
        runner.fixture.head + ':refs/heads/main',
      ])
      renameSync(stage, remote)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  if (!existsSync(initialized)) writeFileSync(initialized, '', { mode: 0o600, flag: 'wx' })
  return remote
}

export function readMain(remote: string) {
  // Require the exact, direct branch pointing to an existing commit. Never
  // dereference a tag, HEAD or a symbolic alias for an old feature branch.
  const ref = textGit(
    remote,
    '--git-dir=.',
    'for-each-ref',
    '--format=%(refname) %(objecttype) %(objectname) %(symref)',
    'refs/heads/main',
  )
  const sha = /^refs\/heads\/main commit ([0-9a-f]{40})$/.exec(ref)?.[1]
  if (!sha) throw new Error('无法核实主干提交')
  return sha
}

export function resolveMain(runner: Runner, projectId: string) {
  if (projectId !== runner.projectId) throw new Error('不是当前项目')
  return readMain(initializeRemote(runner))
}

export function requireSampleTarget(runner: Runner, target: Target) {
  const { projectId, registeredBase, baseCommitSha, threadId } = target
  requireCommit(baseCommitSha)
  if (
    projectId !== runner.projectId ||
    (registeredBase === undefined
      ? baseCommitSha !== runner.fixture.head
      : !threadId || registeredBase !== runner.fixture.head)
  )
    throw new Error('不是当前项目基线')
}

// The signed revision pins the commit. A later main update must not switch
// an in-flight task to a different tree. Delivery checks the live ref again.
export function baselineRepository(runner: Runner, target: Target) {
  requireSampleTarget(runner, target)
  if (target.registeredBase === undefined) return runner.repo
  const remote = sampleRemote(runner)
  if (textGit(remote, '--git-dir=.', 'cat-file', '-t', target.baseCommitSha) !== 'commit')
    throw new Error('找不到已核定的主干提交')
  return remote
}
