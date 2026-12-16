import { strict as assert } from 'node:assert'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { verifyDispatch, makeDispatch } from '../packages/shared/src/dispatch.ts'
import { demoRoles, scopeFor, demoProject } from '../apps/control-plane/src/roles.ts'
import { createTask, dispatch } from '../apps/control-plane/src/tasks.ts'
import { sampleReview } from './gate.ts'
import { digest, sign } from '../packages/shared/src/sign.ts'
import {
  prepareDelivery,
  verifyApproval,
  approve,
  checkJob,
  approvalTTL,
} from '../packages/shared/src/delivery.ts'

const keys = generateKeyPairSync('ed25519')
const project = demoProject('c'.repeat(40))
const at = Date.now()
const work = { kind: 'style' } as const
const scope = scopeFor(demoRoles.lin, work)
const target = {
  projectId: project.id,
  baseCommitSha: project.baseCommitSha,
  taskId: randomUUID(),
  attemptId: randomUUID(),
  revisionId: randomUUID(),
  actorId: 'lin',
  runnerId: 'local',
  policyVersion: '1.1',
}
const changes = [
  {
    path: 'activity/page/style.css',
    before: { mode: '100644' as const, text: 'old' },
    after: { mode: '100644' as const, text: 'new' },
  },
]
function setup() {
  const packet = makeDispatch(target, work, scope, at, keys.privateKey, true)
  const job = prepareDelivery(
    target,
    packet,
    changes,
    randomUUID(),
    digest('reviewed'),
    randomUUID(),
    at,
  )
  return { job, packet, commit: 'f'.repeat(40) }
}
test('样本修改权与申请本地 PR 分离。只读没有分支，指定目标只绑定本任务本版', async () => {
  for (const createPr of [true, false]) {
    const role = { ...demoRoles.lin, createPr }
    const task = createTask(project, role, { ...work, instruction: '改样式' })
    await sampleReview(task, role)
    const a = dispatch(task, project, role, keys.privateKey)
    const grant = verifyDispatch(
      a.packet,
      { ...target, taskId: task.id, revisionId: a.revisionId, attemptId: a.id },
      Date.now(),
      keys.publicKey,
    )
    assert.equal(grant.git.allowCreatePr, createPr)
    assert.equal(grant.git.targetBranch, createPr ? 'codify/' + task.id + '/' + a.revisionId : null)
  }
  const read = makeDispatch(
    target,
    { kind: 'diagnose' },
    scopeFor(demoRoles.alice, { kind: 'diagnose' }),
    at,
    keys.privateKey,
    true,
  )
  assert.equal(read.manifest.git.allowCreatePr, false)
  assert.equal(read.manifest.git.targetBranch, null)
  assert.throws(() =>
    prepareDelivery(target, read, changes, randomUUID(), digest('x'), randomUUID(), at),
  )
})
test('交付指令按步骤单独签名，绑定仓库、基线、权限、审核摘要、改动、PR 标题正文与预期提交', () => {
  const { job, commit, packet } = setup()
  const proof = approve(job, 'PUSH', commit, at, keys.privateKey)
  const check = (token: unknown, source = job, time = at) =>
    verifyApproval(token, source, 'PUSH', commit, time, keys.publicKey)
  assert.equal(check(proof).commandId, proof.commandId)
  assert.throws(() => check(packet.manifest))
  assert.throws(() => check(proof, job, at + approvalTTL))
  assert.throws(() => check(proof, job, Number.NaN))
  assert.throws(() => check(proof, job, at - 6000))
  assert.throws(() => verifyApproval(proof, job, 'PR', commit, at, keys.publicKey))
  assert.throws(() => verifyApproval(proof, job, 'PUSH', project.baseCommitSha, at, keys.publicKey))
  const { signature, ...body } = proof
  assert.throws(() => check(sign('execute', body, keys.privateKey)))
  for (const [k, v] of Object.entries(job.spec)) {
    const bad = structuredClone(job)
    Object.assign(bad.spec, { [k]: typeof v === 'string' ? v + 'x' : {} })
    assert.throws(() => check(proof, bad), k)
  }
  const bad = structuredClone(job)
  bad.changes[0]!.after!.text = 'unexpected'
  assert.throws(() => check(proof, bad))
  assert.throws(() => check({ ...proof, step: 'PR' }))
  assert.throws(() => check(sign('deliver', { ...body, extra: 'x' }, keys.privateKey)))
  assert.throws(() => check(sign('deliver', { ...body, expiresAt: at + 999999 }, keys.privateKey)))
})
test('即使重新计算摘要，路径越权、目录外写入、重复文件、主干或非样本目标也不能申请交付', () => {
  const { job } = setup()
  checkJob(job)
  for (const path of [
    '../app',
    'pricing/discount.mjs',
    'activity/page/hidden.js',
    'activity/page/.git/config',
  ]) {
    const bad = structuredClone(job)
    bad.changes[0]!.path = path
    bad.spec.patchDigest = digest(bad.changes)
    assert.throws(() => checkJob(bad), path)
  }
  for (const list of [[], [...job.changes, ...job.changes]]) {
    assert.throws(() =>
      checkJob({ ...job, changes: list, spec: { ...job.spec, patchDigest: digest(list) } }),
    )
  }
  const branch = structuredClone(job)
  branch.spec.git.targetBranch = 'main'
  assert.throws(() => checkJob(branch))
  const disabled = structuredClone(job)
  disabled.spec.git.allowCreatePr = false
  assert.throws(() => checkJob(disabled))
})
