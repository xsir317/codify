import { strict as assert } from 'node:assert'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { demoProject, demoRoles } from '../apps/control-plane/src/roles.ts'
import { ackStart, createTask, dispatch, report, targetFor } from '../apps/control-plane/src/tasks.ts'
import { preview } from '../apps/control-plane/src/artifacts.ts'
import type { Change, Patch } from '../packages/shared/src/artifacts.ts'
import { verifyDispatch, type Work } from '../packages/shared/src/dispatch.ts'
import { prepareDelivery, checkJob } from '../packages/shared/src/delivery.ts'
import { digest } from '../packages/shared/src/sign.ts'
import { sampleReview } from './gate.ts'

const keys = generateKeyPairSync('ed25519')
const project = demoProject('c'.repeat(40))
const actor = demoRoles.lin
const content = (text: string) => ({ mode: '100644' as const, text })
const page: Change = {
  path: 'activity/page/index.html',
  before: content('<main><h1>冬日活动</h1><button>查看库存</button></main>\n'),
  after: content('<main><h1>冬日限时特惠</h1><button>查看库存</button></main>\n'),
}
const style: Change = {
  path: 'activity/page/style.css',
  before: content('button { color: #334155; }\n'),
  after: content(
    'button { color: white; background: #5046df; border: 0; border-radius: 8px; padding: 10px 16px; }\n',
  ),
}
const passed: Patch = {
  impact: { type: 'NONE' },
  changes: [page, style],
  incremental: [style],
  exitCode: 0,
  untested: ['浏览器兼容性'],
}
async function start(kind: Work['kind'] = 'style', changes = [page]) {
  const task = createTask(project, actor, { kind, instruction: '在上版基础上继续' })
  task.workflow.chat = {
    threadId: randomUUID(),
    project: 'activity',
    parent: { id: randomUUID(), digest: digest(changes), changes },
  }
  if (kind !== 'diagnose') await sampleReview(task, actor)
  const { id, packet } = dispatch(task, project, actor, keys.privateKey)
  ackStart(task, id)
  const finish = (patch: Patch) =>
    report(task, id, { ok: true, diagnosis: null, patch, elapsedMs: 1, cleaned: true })
  return { task, packet, target: targetFor(task), finish }
}

test('对话与父版标识进入签名，换轮次、篡改、缺失及不可读写的父材料均拒绝', async () => {
  for (const kind of ['style', 'diagnose'] as const) {
    const { task, packet, target } = await start(kind)
    const parent = task.workflow.chat!.parent!
    const check = (input: unknown, expected = target) =>
      verifyDispatch(input, expected, Date.now(), keys.publicKey)
    assert.equal(check(packet).threadId, task.workflow.chat!.threadId)
    assert.equal(check(packet).chatProject, task.workflow.chat!.project)
    assert.deepEqual(packet.manifest.parentCandidate, { id: parent.id, digest: parent.digest })
    assert.deepEqual(packet.parentChanges, parent.changes)
    assert.throws(() => check(packet, { ...target, threadId: randomUUID() }))
    assert.throws(() =>
      check(packet, { ...target, parentCandidate: { id: randomUUID(), digest: parent.digest } }),
    )
    assert.throws(() => check({ ...packet, parentChanges: [style] }))
    assert.throws(() => check({ ...packet, parentChanges: undefined }))
    await assert.rejects(start(kind, [{ ...page, path: 'pricing/discount.mjs' }]))
    await assert.rejects(start(kind, [page, page]))
  }
  await assert.rejects(start('style', [{ ...page, path: 'activity/stock.mjs' }]))
})
test('累计补丁可跨页面文件，变更评审覆盖完整候选，交付重新核对父版和全部路径', async () => {
  const { task, packet, target, finish } = await start()
  finish(passed)
  assert.equal(task.status, 'CHECKING')
  await sampleReview(task, actor)
  assert.equal(task.status, 'READY')
  const review = task.workflow.reviews!.at(-1)!
  assert.equal(review.target.service, 'page')
  assert.deepEqual(review.coverage, passed.changes.map(digest))
  const job = prepareDelivery(
    target,
    structuredClone(packet),
    passed.changes,
    review.id,
    review.target.subjectDigest,
    randomUUID(),
    Date.now(),
  )
  checkJob(job)
  for (const bad of [[style], [{ ...page, after: content('篡改旧版') }, style], [page, style, style]]) {
    assert.throws(() =>
      checkJob({ ...job, changes: bad, spec: { ...job.spec, patchDigest: digest(bad) } }),
    )
  }
  assert.deepEqual(preview(passed.changes), { title: '冬日限时特惠', accent: true })
  assert.equal(preview([...passed.changes, { ...style, path: 'activity/page/unknown.js' }]), null)
})
test('控制面独立核对增量，拒绝篡改父版、遗漏累计文件、虚报无变化或重复路径', async () => {
  for (const patch of [
    { ...passed, changes: [style] },
    { ...passed, incremental: [] },
    { ...passed, incremental: undefined },
    { ...passed, incremental: [style, style] },
    { ...passed, changes: [{ ...page, before: content('伪造基线') }, style] },
    { ...passed, changes: [{ ...page, after: content('未授权改动') }, style] },
    { ...passed, changes: [page, style, style] },
  ]) {
    const { finish, task } = await start()
    finish(patch)
    assert.equal(task.status, 'BLOCKED')
    assert.equal(task.attempts[0]!.result?.ok, false)
  }
})
test('同文件续改必须相对父版，重复同一要求不产生可交付新版本', async () => {
  const replacement = { ...page, after: content('新标题') }
  const incorrect = await start('copy')
  incorrect.finish({ ...passed, changes: [replacement], incremental: [replacement] })
  assert.equal(incorrect.task.status, 'BLOCKED')
  const correct = await start('copy')
  correct.finish({
    ...passed,
    changes: [replacement],
    incremental: [{ ...replacement, before: page.after }],
  })
  assert.equal(correct.task.status, 'CHECKING')
  const same = await start('copy')
  same.finish({ ...passed, changes: [page], incremental: [] })
  assert.equal(same.task.status, 'COMPLETED')
  assert.equal(same.task.workflow.reviews?.length, 1)
  assert.match(same.task.events.at(-1)!.message, /无实际变化/)
})
