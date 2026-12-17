import { extractImpact } from './impact.ts'
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { prefix } from '../../../packages/shared/src/scope.ts'
import { inspectChanges } from './changes.ts'
import type { Fixture } from '../../../packages/sample/src/fixture.ts'
import type { Verification } from '../../../packages/shared/src/artifacts.ts'
import { workFamily, workspaceScope, type Dispatch } from '../../../packages/shared/src/dispatch.ts'
import { openCodePagePath, validateOpenCodeEdit } from '../../../packages/shared/src/opencode-page.ts'
import type { Step, RunResult, Failure } from '../../../packages/shared/src/model.ts'
import { prepareWorkspace } from './prepare.ts'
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
  online?: () => boolean
  limit?: () => number
}

function clickEvidence(
  phase: 'red' | 'green',
  probe?: { exitCode: number | null; requests?: number },
  agentTest?: boolean,
): Verification {
  if (!probe) return { phase, exitCode: null, detail: '前置检查未满足，未运行' }
  const { exitCode, requests } = probe
  if (exitCode !== null && !Number.isInteger(exitCode)) throw new Error('检查结果格式无效')
  if (requests !== 1 && requests !== 2) return { phase, exitCode, detail: '检查异常，无法确认请求次数' }
  const observed = '独立检查连续点击两次，发出 ' + requests + ' 次模拟库存请求'
  const extra =
    agentTest === true
      ? '。Agent 自编用例连续点击三次，发出 ' + (phase === 'red' ? 3 : 1) + ' 次请求'
      : ''
  return { phase, exitCode, requests, detail: observed + extra }
}

// Called after verifyDispatch and before giving the sandbox access to the workspace.
// Materialize only the signed bytes against the restored, verified parent.
export function stagePageCheck(root: string, { manifest, work }: Dispatch) {
  const edit = manifest.openCodePage
  if (!edit && manifest.engine !== 'opencode') return
  if (!edit || manifest.engine !== 'opencode' || work.kind !== 'copy')
    throw new Error('工作引擎缺少对应的页面变更')
  const page = validateOpenCodeEdit(edit)
  const target = join(root, openCodePagePath)
  if (existsSync(join(root, 'activity/page/index.template.html')) || readPlain(target) !== edit.before)
    throw new Error('静态活动页与核验工作区不符')
  writeFileSync(target, edit.after)
  return { kind: work.kind, openCode: page }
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
    if (!Number.isFinite(until) || Date.now() >= Math.min(until, job.limit?.() ?? Infinity)) {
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
    const { baseline, prior } = prepareWorkspace(job.repo, root, m.baseCommitSha, scope, job.packet)
    const pageCheck = stagePageCheck(root, job.packet)
    // The fresh tree contains only checked regular files and directories.
    // The parent and all siblings remain owned by the supervisor.
    for (const glob of scope.writableGlobs) {
      const allowed = join(root, prefix(glob))
      for (const path of readdirSync(allowed, { recursive: true, encoding: 'utf8' }))
        chownSync(join(allowed, path), 1000, 1000)
      chownSync(allowed, 1000, 1000)
    }
    const cache = join(dir, 'cache')
    mkdirSync(cache, { mode: 0o700 })
    chownSync(cache, 1000, 1000)
    await job.progress('prepared')
    check()
    await job.progress(pageCheck ? 'testing' : work.kind === 'diagnose' ? 'diagnosing' : 'editing')
    check()
    if (job.online && !job.online()) {
      failure = 'interrupted'
      throw new Error('离线不启动新工作')
    }
    // No actor, manifest, repository address, host path or secret is sent.
    writeFileSync(
      join(dir, 'job.json'),
      JSON.stringify({ work: pageCheck ?? work, until, checkOnly: !!m.syncFrom || !!pageCheck }),
      {
        flag: 'wx',
      },
    )
    chmodSync(dir, 0o755)
    let testing = !!pageCheck
    while (!existsSync(output)) {
      if (!testing && existsSync(join(cache, 'checking'))) {
        testing = true
        await job.progress('testing')
      }
      check()
      await delay(50)
    }
    check()
    if (!testing && existsSync(join(cache, 'checking'))) await job.progress('testing')
    await job.progress('checking')
    const raw = JSON.parse(readPlain(output, m.sandbox.maxOutputBytes))
    failure = 'scope'
    const files = collect(root)
    const delta = inspectChanges(prior, files, scope)
    const inspection =
      work.kind === 'diagnose' || prior === baseline ? delta : inspectChanges(baseline, files, scope)
    if (!inspection.safe || !delta.safe) throw new Error('越界修改')
    failure = 'invalid'
    check()
    if (work.kind === 'diagnose') {
      const diagnosis = verifyDiagnosis(raw, job.fixture, scope.historyMode)
      result = { ok: true, diagnosis, elapsedMs: 0, cleaned: true }
    } else {
      if (!raw || (!Number.isInteger(raw.exitCode) && raw.exitCode !== null))
        throw new Error('工作进程未正常完成')
      const verification: Verification[] = []
      const clickFile = 'activity/page/click.mjs'
      const reproduce = work.kind === 'dedupe' && !prior.some((f) => f.path === clickFile)
      if (reproduce)
        verification.push(
          clickEvidence('red', raw.red, raw.agentTest?.red),
          clickEvidence('green', raw.green, raw.agentTest?.green),
        )
      const page = workFamily(work.kind) === 'page'
      const detail = pageCheck
        ? '静态页面结构、样式及标题、按钮文案与已核准修改的一致性'
        : files.some((f) => f.path === clickFile)
          ? '页面结构、连续点击去重、请求结束后再次点击及失败重试'
          : page
            ? '页面标题、按钮、样式与本轮模板断言'
            : '页面结构与本轮样本断言'
      verification.push({
        phase: 'regression',
        exitCode: raw.exitCode,
        detail:
          raw.exitCode === null
            ? '未运行或无法取得退出结果'
            : reproduce && raw.agentTest?.regression === true
              ? 'Agent 自测回归通过。项目检查覆盖' + detail
              : detail,
      })
      result = {
        ok: true,
        diagnosis: null,
        patch: {
          changes: inspection.changes,
          ...(m.threadId ? { incremental: delta.changes } : {}),
          impact: extractImpact(files, inspection.changes),
          exitCode: raw.exitCode,
          verification,
          untested: ['真实接口', '浏览器兼容性', ...(page ? ['视觉效果需人工确认'] : [])],
        },
        elapsedMs: 0,
        cleaned: true,
      }
    }
  } catch {
    result = { ok: false, reason: failure, elapsedMs: 0, cleaned: true }
  } finally {
    if (created) {
      try {
        if (existsSync(join(dir, 'job.json')) && !existsSync(output)) {
          writeFileSync(join(dir, 'stop'), 'stop')
          const grace = Date.now() + 1500
          while (!existsSync(output) && Date.now() < grace) await delay(20)
          if (!existsSync(output)) throw new Error('停止未确认')
        }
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
