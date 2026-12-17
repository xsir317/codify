import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import type { Change } from '../../packages/shared/src/artifacts.ts'
import { verifyDispatch, type Work } from '../../packages/shared/src/dispatch.ts'
import { demoProject, demoRoles } from '../../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart, report, targetFor } from '../../apps/control-plane/src/tasks.ts'
import { preview } from '../../apps/control-plane/src/artifacts.ts'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { runSandbox } from '../../apps/runner/src/sandbox.ts'
import { digest } from '../../packages/shared/src/sign.ts'
import { sampleReview } from '../gate.ts'

function setup(t: test.TestContext, actor = demoRoles.mira) {
  const root = mkdtempSync(join(tmpdir(), 'codify-candidate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const project = demoProject(fixture.head)
  const keys = generateKeyPairSync('ed25519')
  const threadId = randomUUID()
  async function run(kind: Work['kind'], changes?: Change[]) {
    const task = createTask(project, actor, { kind, instruction: kind })
    task.workflow.chat = {
      threadId,
      project: 'activity',
      ...(changes ? { parent: { id: randomUUID(), digest: digest(changes), changes } } : {}),
    }
    if (kind !== 'diagnose') await sampleReview(task, actor)
    const attempt = dispatch(task, project, actor, keys.privateKey)
    verifyDispatch(attempt.packet, targetFor(task), Date.now(), keys.publicKey)
    ackStart(task, attempt.id)
    const steps: string[] = []
    const result = await runSandbox({
      repo,
      fixture,
      packet: attempt.packet,
      exchange: '/exchange',
      until: Date.now() + 10000,
      progress: async (step) => {
        steps.push(step)
        if (step === 'prepared')
          for (const c of changes ?? []) {
            assert.equal(
              readFileSync(join('/exchange', attempt.id, 'work', c.path), 'utf8'),
              c.after!.text,
            )
          }
      },
    })
    report(task, attempt.id, result)
    if (task.status === 'CHECKING') await sampleReview(task, actor)
    assert.deepEqual(readdirSync('/exchange'), [])
    return { task, result, steps }
  }
  async function edit(kind: Work['kind'], changes?: Change[]) {
    const { task, result } = await run(kind, changes)
    assert.ok(result.ok && result.patch, JSON.stringify(result))
    assert.equal(result.patch.exitCode, 0)
    assert.equal(
      task.status,
      result.patch.incremental?.length === 0 ? 'COMPLETED' : 'READY',
      JSON.stringify(task.events),
    )
    return result.patch
  }
  return { edit, run }
}

test('跨沙箱时间、标签、小屏样式逐版叠加。重复要求不升版，可只读复核固定轮询', async (t) => {
  for (const actor of [demoRoles.mira, demoRoles.dave]) {
    const { edit, run } = setup(t, actor)
    const v1 = await edit('timestamp')
    assert.deepEqual(v1.incremental, v1.changes)
    assert.deepEqual(
      v1.changes.map((c) => c.path),
      ['activity/page/index.html'],
    )
    assert.equal(preview(v1.changes)?.timestampLabel, '上次更新时间')
    const v2 = await edit('label', v1.changes)
    assert.equal(v2.incremental!.length, 1)
    assert.deepEqual(v2.incremental![0]!.before, v1.changes[0]!.after)
    assert.deepEqual(v2.changes[0]!.before, v1.changes[0]!.before)
    assert.equal(
      v2.changes[0]!.after!.text,
      v1.changes[0]!.after!.text.replace('上次更新时间', '上次获取库存'),
    )
    const v3 = await edit('compact', v2.changes)
    assert.deepEqual(
      v3.incremental!.map((c) => c.path),
      ['activity/page/style.css'],
    )
    assert.deepEqual(v3.changes[0], v2.changes[0])
    assert.deepEqual(preview(v3.changes), {
      title: '冬日活动',
      accent: false,
      timestampLabel: '上次获取库存',
      compact: true,
    })
    const same = await edit('label', v3.changes)
    assert.deepEqual(same.incremental, [])
    assert.deepEqual(same.changes, v3.changes)
    const diagnostic = await run('diagnose', v3.changes)
    assert.ok(diagnostic.result.ok && diagnostic.result.diagnosis?.intervalMs === 1000)
    const styled = await edit('style', v3.changes)
    const copy = await edit('copy', styled.changes)
    assert.deepEqual(preview(copy.changes), {
      title: '冬日限时特惠',
      accent: true,
      timestampLabel: '上次获取库存',
      compact: true,
    })
  }
})
test('父版与固定原文不匹配时，在写入、启动 Agent 前拒绝并清理', async (t) => {
  const { edit, run } = setup(t)
  const v1 = await edit('style')
  v1.changes[0]!.before!.text = '旧基线'
  const { result, steps } = await run('copy', v1.changes)
  assert.equal(result.ok, false)
  assert.deepEqual(steps, [])
})
