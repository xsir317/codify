import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { Fixture } from '../../../packages/sample/src/fixture.ts'
import { workspaceScope, type Dispatch } from '../../../packages/shared/src/dispatch.ts'
import type { Step, RunResult, Failure } from '../../../packages/shared/src/model.ts'
import { prepare } from './prepare.ts'
import { verifyDiagnosis } from './diagnosis.ts'
import { readPlain, collect } from './files.ts'
import { attemptKey } from './ledger.ts'

export interface SandboxJob {
  repo: string
  fixture: Fixture
  exchange: string
  packet: Dispatch
  until: number
  progress: (step: Step) => Promise<void>
  signal?: AbortSignal
}

export async function runSandbox(job: SandboxJob): Promise<RunResult> {
  const start = Date.now()
  const { manifest: m, work } = job.packet
  const scope = workspaceScope(m.git)
  const dir = join(job.exchange, attemptKey(m.attemptId))
  const root = join(dir, 'work')
  const output = join(dir, 'cache', 'result.json')
  const until = Math.min(job.until, Date.parse(m.expiresAt), start + m.sandbox.timeoutSec * 1000)
  let created = false
  let result: RunResult
  let failure: Failure = 'sandbox'
  function check() {
    if (job.signal?.aborted) {
      failure = 'cancelled'
      throw new Error('已取消')
    }
    if (!Number.isFinite(until) || Date.now() >= until) {
      failure = 'timeout'
      throw new Error('执行期限已到')
    }
  }
  try {
    check()
    if (readdirSync(job.exchange).length !== 0) {
      return { ok: false, reason: 'cleanup', elapsedMs: 0, cleaned: false }
    }
    mkdirSync(dir, { mode: 0o700 })
    created = true
    const baseline = prepare(job.repo, root, m.baseCommitSha, scope)
    const cache = join(dir, 'cache')
    mkdirSync(cache, { mode: 0o700 })
    chownSync(cache, 1000, 1000)
    await job.progress('prepared')
    check()
    await job.progress('diagnosing')
    check()
    // No actor, manifest, repository address, host path or secret is sent.
    writeFileSync(join(dir, 'job.json'), JSON.stringify({ work, until }), { flag: 'wx' })
    chmodSync(dir, 0o755)
    while (!existsSync(output)) {
      check()
      await delay(50)
    }
    check()
    await job.progress('checking')
    const raw = JSON.parse(readPlain(output, m.sandbox.maxOutputBytes))
    failure = 'invalid'
    if (!isDeepStrictEqual(baseline, collect(root))) throw new Error('只读工作区发生变更')
    const diagnosis = verifyDiagnosis(raw, job.fixture, scope.historyMode)
    check()
    result = { ok: true, diagnosis, elapsedMs: 0, cleaned: true }
  } catch {
    result = { ok: false, reason: failure, elapsedMs: 0, cleaned: true }
  } finally {
    if (created) {
      try {
        chmodSync(dir, 0o700)
        rmSync(dir, { force: true, recursive: true })
      } catch {
        result = { ok: false, reason: 'cleanup', cleaned: false, elapsedMs: 0 }
      }
    }
  }
  result.elapsedMs = Date.now() - start
  return result
}
