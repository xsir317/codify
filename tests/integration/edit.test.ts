import { sampleReview } from '../gate.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync, accessSync, constants, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { demoProject, demoRoles } from '../../apps/control-plane/src/roles.ts'
import { createTask, dispatch, ackStart, report } from '../../apps/control-plane/src/tasks.ts'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { runSandbox } from '../../apps/runner/src/sandbox.ts'

test('隔离页面修改仅开放 page，不允许改库存查询，确认真实检查退出及工作区回收', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-edit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const project = demoProject(fixture.head)
  const key = generateKeyPairSync('ed25519').privateKey
  for (const actor of [demoRoles.lin, demoRoles.dave]) {
    const task = createTask(project, actor, { kind: 'style', instruction: '修改按钮颜色' })
    await sampleReview(task, actor)
    const a = dispatch(task, project, actor, key)
    ackStart(task, a.id)
    const files = join('/exchange', a.id, 'work')
    const seen: string[] = []
    const result = await runSandbox({
      repo,
      fixture,
      packet: a.packet,
      exchange: '/exchange',
      until: Date.now() + 10000,
      progress: async (step) => {
        seen.push(step)
        if (step === 'prepared') {
          assert.equal(statSync(join(files, 'activity/page/style.css')).uid, 1000)
          assert.equal(statSync(join(files, 'activity/stock.mjs')).uid, 0)
          accessSync(join(files, 'activity/page'), constants.R_OK)
        }
      },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.patch?.exitCode, 0)
    assert.ok(result.patch?.untested.length)
    assert.deepEqual(
      result.patch?.changes.map((c) => c.path),
      ['activity/page/style.css'],
    )
    assert.match(result.patch!.changes[0]!.after!.text, /background/)
    assert.ok(seen.includes('testing'))
    report(task, a.id, result)
    await sampleReview(task, actor)
    assert.equal(task.status, 'READY')
    assert.doesNotMatch(readFileSync(join(repo, 'activity/page/style.css'), 'utf8'), /background/)
    assert.deepEqual(readdirSync('/exchange'), [])
  }
})
test('计价修改必须由 Alice 另起授权任务，沙箱只写计价目录', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-price-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'sample')
  const fixture = createFixture(repo)
  const project = demoProject(fixture.head)
  const task = createTask(project, demoRoles.alice, { kind: 'price', instruction: '计价样本' })
  await sampleReview(task, demoRoles.alice)
  const { packet } = dispatch(task, project, demoRoles.alice, generateKeyPairSync('ed25519').privateKey)
  assert.deepEqual(packet.manifest.git.writableGlobs, ['pricing/**'])
  const result = await runSandbox({
    repo,
    fixture,
    packet,
    exchange: '/exchange',
    until: Date.now() + 10000,
    progress: async () => {},
  })
  assert.equal(result.ok, true)
  assert.equal(result.patch?.exitCode, 0)
  assert.deepEqual(
    result.patch?.changes.map((c) => c.path),
    ['pricing/discount.mjs'],
  )
})
