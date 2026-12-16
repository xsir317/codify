import { readAssets } from './assets.ts'
import type { Fixture } from '../../../packages/sample/src/fixture.ts'
import { verifyDispatch, workspaceScope } from '../../../packages/shared/src/dispatch.ts'
import { beginOnce } from './ledger.ts'
import type { Link } from './channel.ts'
import { validateScope } from './prepare.ts'
import { runSandbox } from './sandbox.ts'

export interface Runner {
  repo: string
  fixture: Fixture
  state: string
  projectId: string
  exchange: string
}

export async function runNext(runner: Runner, link: Link) {
  const request = await link.send({ type: 'next' })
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
      { ...target, runnerId: 'local', projectId: runner.projectId, baseCommitSha: runner.fixture.head },
      Date.now(),
      link.publicKey,
    )
    validateScope(workspaceScope(manifest.git))
  }
  try {
    verify()
  } catch {
    await link.send({ type: 'decline', target })
    return false
  }
  const answer = await link.send({ type: 'accept', target })
  if (answer.type !== 'start' || answer.until <= Date.now()) return false
  verify()
  if (!beginOnce(runner.state, target.attemptId)) {
    await link.send({ type: 'decline', target })
    return false
  }
  if ((await link.send({ type: 'started', target })).type !== 'ok') return false
  let seq = 0
  const result = await runSandbox({
    ...runner,
    packet,
    until: answer.until,
    progress: async (step) => {
      const ok = await link.send({ type: 'progress', target, step, seq: ++seq })
      if (ok.type !== 'ok') throw new Error('节点被要求停止')
    },
  })
  await link.send({ type: 'result', target, result })
  if (!result.cleaned) throw new Error('工作区清理失败')
  return true
}
