import { deliver } from './deliver.ts'
import { existsSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { NodeAction } from '../../../packages/shared/src/protocol.ts'
import type { Step } from '../../../packages/shared/src/model.ts'
import { readPlain } from './files.ts'
import { lease } from './lease.ts'
import { readAssets } from './assets.ts'
import type { Fixture } from '../../../packages/sample/src/fixture.ts'
import { verifyDispatch, workspaceScope } from '../../../packages/shared/src/dispatch.ts'
import { beginOnce } from './ledger.ts'
import type { Link } from './channel.ts'
import { validateScope } from './prepare.ts'
import { baselineRepository } from './sample-remote.ts'
import { runSandbox } from './sandbox.ts'

export interface Runner {
  repo: string
  fixture: Fixture
  state: string
  projectId: string
  exchange: string
}

export async function runNext(runner: Runner, link: Link) {
  const pending = join(runner.state, 'pending.json')
  if (!link.online()) return false
  if (existsSync(pending)) {
    const saved = JSON.parse(readPlain(pending, 262144))
    const answer = await link.send({ ...saved, type: 'reconcile' })
    if (answer.type === 'ok' || answer.type === 'stop') unlinkSync(pending)
    return true
  }
  const request = await link.send({ type: 'next' })
  if (request.type === 'delivery' || request.type === 'delivery:probe')
    return deliver(runner, link, request)
  if (request.type === 'reconcile') {
    // We have no running worker and no receipt. The previous process never
    // reached a durable finish. Never re-launch this attempt.
    await link.send({ type: 'orphan', target: request.target })
    return true
  }
  if (request.type === 'import') {
    let metadata = null
    try {
      metadata = readAssets(runner, request.job)
    } catch {}
    await link.send({ type: 'metadata', job: request.job, metadata })
    return true
  }
  if (request.type !== 'dispatch') return false
  const { target, packet } = request
  function verify() {
    const manifest = verifyDispatch(
      packet,
      { ...target, runnerId: 'local', projectId: runner.projectId },
      Date.now(),
      link.publicKey,
    )
    validateScope(workspaceScope(manifest.git))
    return baselineRepository(runner, manifest)
  }
  try {
    verify()
  } catch {
    await link.send({ type: 'decline', target })
    return false
  }
  const answer = await link.send({ type: 'accept', target })
  if (answer.type !== 'start' || answer.until <= Date.now()) return false
  const repo = verify()
  if (!beginOnce(runner.state, target.attemptId)) {
    await link.send({ type: 'decline', target })
    return false
  }
  if ((await link.send({ type: 'started', target })).type !== 'ok') return false
  const steps: Step[] = []
  const until = Date.now() + packet.manifest.sandbox.timeoutSec * 1000
  const timer = lease(until, Date.parse(packet.manifest.expiresAt), answer.until)
  const stop = new AbortController()
  function watch() {
    if (!link.online()) timer.disconnect(Date.now())
    return timer.limit()
  }
  let busy = false
  async function exchange(action: NodeAction) {
    watch()
    if (!timer.canBegin(Date.now()) || stop.signal.aborted) return
    try {
      const reply = await link.send(action)
      if (reply.type === 'lease') timer.renew(reply.until, Date.now())
      else if (reply.type !== 'ok') stop.abort()
    } catch {
      timer.disconnect(Date.now())
    }
  }
  const heartbeat = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      await exchange({ type: 'heartbeat', target })
    } finally {
      busy = false
    }
  }, 500)
  const result = await runSandbox({
    ...runner,
    repo,
    packet,
    until,
    signal: stop.signal,
    limit: watch,
    online: () => link.online() && timer.canBegin(Date.now()),
    progress: async (step) => {
      steps.push(step)
      await exchange({ type: 'progress', target, step, seq: steps.length })
    },
  }).finally(() => clearInterval(heartbeat))
  // Acknowledge a receipt only after the control transaction has committed.
  // Persist locally first so a dropped acknowledgement can be reconciled.
  writeFileSync(pending + '.tmp', JSON.stringify({ target, steps, result }), {
    mode: 0o600,
    flush: true,
  })
  renameSync(pending + '.tmp', pending)
  if (link.online()) {
    try {
      const accepted = await link.send({ type: 'result', target, result })
      if (accepted.type === 'ok' || accepted.type === 'stop') unlinkSync(pending)
    } catch {
      // Keep pending on disk. Reconnection must reconcile it before polling.
    }
  }
  if (!result.cleaned) throw new Error('工作区清理失败')
  return true
}
