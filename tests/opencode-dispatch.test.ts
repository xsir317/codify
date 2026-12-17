import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { stagePageCheck } from '../apps/runner/src/sandbox.ts'
import { demoRoles, scopeFor } from '../apps/control-plane/src/roles.ts'
import { sampleHead } from '../packages/shared/src/assets.ts'
import {
  checkedDelta,
  makeDispatch,
  verifyDispatch,
  type Target,
} from '../packages/shared/src/dispatch.ts'
import {
  openCodeInitialPage as base,
  openCodePagePath as path,
} from '../packages/shared/src/opencode-page.ts'
import { openCodeModel } from '../packages/shared/src/opencode.ts'
import { digest, sign } from '../packages/shared/src/sign.ts'
import type { Change } from '../packages/shared/src/artifacts.ts'

const keys = generateKeyPairSync('ed25519')
const now = Date.now()
const work = { kind: 'copy' } as const
const scope = scopeFor(demoRoles.mira, work)
const v1 = base.replace('查看库存', '查询库存')
const v2 = v1.replace('冬日活动', '元旦活动')
const change = (before: string, after: string): Change => ({
  path,
  before: { text: before, mode: '100644' },
  after: { text: after, mode: '100644' },
})
const initial: Target = {
  taskId: randomUUID(),
  actorId: 'mira',
  projectId: 'order-center',
  runnerId: 'local',
  baseCommitSha: sampleHead,
  threadId: randomUUID(),
  revisionId: randomUUID(),
  attemptId: randomUUID(),
  policyVersion: '1.1',
  agentSessionRef: randomUUID(),
  chatProject: 'activity',
  agentRequest: {
    requestId: randomUUID(),
    settingsVersion: 1,
    engine: 'opencode',
    modelId: openCodeModel,
  },
  openCodePage: { before: base, after: v1 },
}
const parent = [change(base, v1)]
const linked = (parent: Change[]): Target => ({
  ...initial,
  openCodePage: { before: v1, after: v2 },
  parentCandidate: { id: randomUUID(), digest: digest(parent) },
})
const issue = (target: Target, prior?: Change[]) =>
  makeDispatch(target, work, scope, now, keys.privateKey, true, prior)
test('ADP-09 只签发绑定本轮、静态页面、匹配父版的真实编辑，不得交给模拟引擎或回退固定样本', () => {
  const { openCodePage, ...missing } = initial
  assert.throws(() => issue(missing), /OpenCode/)
  for (const variant of [
    { agentRequest: undefined },
    { agentRequest: { ...initial.agentRequest!, engine: 'mock-text', modelId: 'demo-basic' } },
    { chatProject: 'pr' as const },
    { syncFrom: 'c'.repeat(40) },
    { baseCommitSha: 'a'.repeat(40) },
    { openCodePage: { before: v1, after: v2 } },
    { openCodePage: { before: base, after: base + '<script>bad</script>' } },
  ])
    assert.throws(() => issue({ ...initial, ...variant }))
  assert.throws(() => makeDispatch(initial, { kind: 'style' }, scope, now, keys.privateKey))
  for (const bad of [
    [change(base, base.replace('冬日活动', '错版'))],
    [change('错误原文', v1)],
    [{ ...change(base, v1), after: { mode: '100755' as const, text: v1 } }],
    [...parent, { ...change('a', 'b'), path: 'activity/page/style.css' }],
  ])
    assert.throws(() => issue(linked(bad), bad))
})

test('ADP-09 Runner 复核签名和内容，即使签名有效也拒绝越界编辑', () => {
  const expected = linked(parent)
  const packet = issue(expected, parent)
  assert.equal(verifyDispatch(packet, expected, now, keys.publicKey).git.allowCreatePr, false)
  const { signature, ...manifest } = packet.manifest
  const changed = { openCodePage: { before: v1, after: v1.replace('查询库存', '确定') } }
  assert.throws(
    () =>
      verifyDispatch(
        { ...packet, manifest: { ...packet.manifest, ...changed } },
        expected,
        now,
        keys.publicKey,
      ),
    /验签/,
  )
  const invalid = { openCodePage: { before: v1, after: '<script></script>' } }
  const forged = sign('execute', { ...manifest, ...invalid }, keys.privateKey)
  assert.throws(() =>
    verifyDispatch({ ...packet, manifest: forged }, { ...expected, ...invalid }, now, keys.publicKey),
  )
})

test('ADP-09 存档时累计与增量必须对应已签发的真实修改，拒绝替换为模拟结果或另一份合法内容', () => {
  const target = linked(parent)
  assert.deepEqual(checkedDelta(initial, work, scope, parent), parent)
  assert.deepEqual(checkedDelta(target, work, scope, [change(base, v2)], parent), [change(v1, v2)])
  for (const changes of [
    parent,
    [change(base, v1.replace('冬日活动', '冬日限时特惠'))],
    [change(base, v2.replace('活动', '促销'))],
    [{ ...change(base, v2), after: { mode: '100755' as const, text: v2 } }],
  ])
    assert.throws(() => checkedDelta(target, work, scope, changes, parent))
})

test('ADP-09 临时工作区用真实修改运行项目检查，父版不匹配、检查前替换内容或存在模板均拒绝', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'codify-page-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'activity/page'), { recursive: true })
  const file = join(dir, path)
  writeFileSync(file, base)
  writeFileSync(join(dir, 'activity/page/style.css'), 'button { color: #334155; }\n')
  const packet = issue(linked(parent), parent)
  assert.throws(() => stagePageCheck(dir, packet))
  assert.equal(readFileSync(file, 'utf8'), base)
  writeFileSync(file, v1)
  const job = stagePageCheck(dir, packet)
  assert.deepEqual(job, { kind: 'copy', openCode: { title: '元旦活动', buttonLabel: '查询库存' } })
  assert.equal(readFileSync(file, 'utf8'), v2)
  const check = () =>
    spawnSync(
      process.execPath,
      ['--experimental-strip-types', resolve('apps/runner/sandbox/check.ts'), JSON.stringify(job)],
      {
        cwd: dir,
        env: { TMPDIR: dir, SystemRoot: process.env.SystemRoot },
        encoding: 'utf8',
        windowsHide: true,
      },
    )
  const pass = check()
  assert.equal(pass.status, 0, pass.stderr)
  writeFileSync(file, v1)
  assert.equal(check().status, 1)
  writeFileSync(join(dir, 'activity/page/index.template.html'), '{{stockButton}}')
  assert.throws(() => stagePageCheck(dir, packet))
  assert.equal(readFileSync(file, 'utf8'), v1)
})
