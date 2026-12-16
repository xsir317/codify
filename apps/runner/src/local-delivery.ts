import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  checkJob,
  localPrRef,
  verifyApproval,
  type DeliverySpec,
  type DeliveryJob,
  type DeliveryStep,
  type Finding,
} from '../../../packages/shared/src/delivery.ts'
import { workspaceScope, featureBranch } from '../../../packages/shared/src/dispatch.ts'
import { compileScope } from '../../../packages/shared/src/scope.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { git, textGit, requireCommit } from './git.ts'
import { readBaseline, validateScope } from './prepare.ts'
import { readPlain } from './files.ts'
import { inspectChanges } from './changes.ts'
import { beginOnce, attemptKey } from './ledger.ts'
import type { Runner } from './run.ts'
import type { Link } from './channel.ts'

// Only the runner owns this local, bare sample remote. Neither the sandbox
// nor a request supplies a destination, credentials, refspec or Git command.
export function sampleRemote(runner: Runner) {
  return join(runner.state, 'sample-' + digest(runner.projectId) + '.git')
}
function initializeRemote(runner: Runner) {
  const remote = sampleRemote(runner)
  if (!existsSync(remote)) {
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
  return remote
}

// Build only from trusted objects. No checkout, checkout filters, worktree
// hooks, Git metadata or commits from the working Agent are reused.
function rebuild(runner: Runner, dir: string, job: DeliveryJob) {
  const { spec, changes } = job
  const base = spec.target.baseCommitSha
  const all = compileScope({ read: ['**'], write: [], history: true }, { read: ['**'], write: [] })
  const baseline = readBaseline(runner.repo, base, all)
  git(dir, ['init', '--object-format=sha1', '--template='])
  git(dir, ['fetch', '--no-tags', '--no-write-fetch-head', runner.repo, base])
  git(dir, ['read-tree', base])
  for (const { path, before, after } of changes) {
    const file = baseline.find((f) => f.path === path)
    if (!isDeepStrictEqual(before, file ? { mode: file.mode, text: file.text } : null))
      throw new Error('补丁原文与基线不符')
    if (after) {
      const blob = git(dir, ['hash-object', '-w', '--stdin'], after.text).toString().trim()
      git(dir, ['update-index', '--add', '--cacheinfo', after.mode, blob, path])
    } else git(dir, ['update-index', '--force-remove', '--', path])
  }
  const tree = textGit(dir, 'write-tree')
  const commit = git(
    dir,
    ['commit-tree', tree, '-p', base],
    spec.title + '\n\n' + spec.deliveryId + '\n',
    new Date(spec.createdAt).toISOString(),
  )
    .toString()
    .trim()
  const actual = inspectChanges(baseline, readBaseline(dir, commit, all), spec.git)
  if (!actual.safe || !isDeepStrictEqual(actual.changes, changes))
    throw new Error('重建提交与已核定补丁不符')
  return commit
}
export function prepareLocal(runner: Runner, input: DeliveryJob) {
  const job = structuredClone(input)
  checkJob(job)
  const { spec } = job
  validateScope(workspaceScope(spec.git))
  if (spec.target.projectId !== runner.projectId || spec.target.baseCommitSha !== runner.fixture.head)
    throw new Error('不是当前项目基线')
  const dir = mkdtempSync(join(tmpdir(), 'codify-stage-'))
  const close = () => rmSync(dir, { recursive: true, force: true })
  try {
    const commit = rebuild(runner, dir, job)
    const remote = initializeRemote(runner)
    const { ref, prs, receipt, record, inspect } = localFacts(runner, spec, commit)
    function apply(step: DeliveryStep, token: unknown, link: Pick<Link, 'online' | 'publicKey'>) {
      const verify = () => verifyApproval(token, job, step, commit, Date.now(), link.publicKey)
      const command = verify()
      if (!link.online() || inspect(step) !== 'ABSENT') throw new Error('需在线核对确实未完成的步骤')
      if (!beginOnce(runner.state, command.commandId)) throw new Error('指令已使用')
      if (step === 'PUSH') {
        // Transfer objects first. An atomic ref transaction checks main and
        // creates exactly one new ref. No fast-forward or overwrite is allowed.
        git(remote, ['fetch', '--no-write-fetch-head', '--no-tags', dir, commit])
        verify()
        if (!link.online()) throw new Error('节点离线')
        git(
          remote,
          ['update-ref', '--stdin'],
          'verify refs/heads/main ' +
            spec.target.baseCommitSha +
            '\ncreate ' +
            ref +
            ' ' +
            commit +
            '\n',
        )
      } else {
        mkdirSync(prs, { recursive: true })
        verify()
        if (!link.online()) throw new Error('节点离线')
        writeFileSync(receipt, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true })
      }
    }
    return { commit, inspect, apply, close }
  } catch (e) {
    close()
    throw e
  }
}
export function localFacts(runner: Runner, spec: DeliverySpec, commit: string) {
  if (
    spec.target.projectId !== runner.projectId ||
    spec.target.baseCommitSha !== runner.fixture.head ||
    spec.git.targetBranch !== featureBranch(spec.target)
  )
    throw new Error('核对目标不符')
  attemptKey(spec.deliveryId)
  attemptKey(spec.target.taskId)
  attemptKey(spec.target.revisionId)
  requireCommit(commit)
  const remote = sampleRemote(runner)
  const ref = 'refs/heads/' + spec.git.targetBranch
  const prs = join(runner.state, 'prs')
  const receipt = join(prs, spec.deliveryId + '.json')
  const record = {
    id: localPrRef(spec.deliveryId),
    projectId: runner.projectId,
    branch: spec.git.targetBranch,
    commit,
    base: spec.baseBranch,
    baseCommit: spec.target.baseCommitSha,
    title: spec.title,
    body: spec.body,
    specDigest: digest(spec),
  }
  function inspect(step: DeliveryStep): Finding {
    try {
      const head = textGit(remote, 'rev-parse', 'refs/heads/main')
      const entry = textGit(remote, 'for-each-ref', '--format=%(objectname) %(refname)', ref)
      const matches = entry === commit + ' ' + ref
      if (step === 'PR' && existsSync(receipt)) {
        return isDeepStrictEqual(JSON.parse(readPlain(receipt)), record) ? 'CONFIRMED' : 'CONFLICT'
      }
      if (step === 'PUSH' && matches) return 'CONFIRMED'
      if (head !== spec.target.baseCommitSha) return 'CONFLICT'
      if (step === 'PUSH') return !entry && !existsSync(receipt) ? 'ABSENT' : 'CONFLICT'
      return matches ? 'ABSENT' : 'CONFLICT'
    } catch {
      return 'UNKNOWN'
    }
  }

  return { ref, prs, receipt, record, inspect }
}
