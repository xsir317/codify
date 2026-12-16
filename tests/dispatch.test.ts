import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compileScope } from '../packages/shared/src/scope.ts'
import { makeDispatch, verifyDispatch } from '../packages/shared/src/dispatch.ts'
import { beginOnce } from '../apps/runner/src/ledger.ts'
import { sign, validSignature } from '../packages/shared/src/sign.ts'

const keys = generateKeyPairSync('ed25519')
const at = Date.parse('2026-01-02T11:00:00Z')
const target = {
  taskId: randomUUID(),
  revisionId: randomUUID(),
  attemptId: randomUUID(),
  actorId: 'dave',
  projectId: 'order-center',
  runnerId: 'local',
  baseCommitSha: 'c'.repeat(40),
  policyVersion: 'v1',
}
const scope = compileScope({ read: ['**'], write: [], history: true }, { read: ['**'], write: [] })
const work = { kind: 'diagnose' } as const

test('权限签名绑定用途、密钥标识及规范化内容，JSONB 改变键序后仍能验证', () => {
  const signed = sign('execute', { a: 2, b: { x: '中', z: 4 } }, keys.privateKey)
  const roundTrip = { b: { z: 4, x: '中' }, a: 2, signature: signed.signature }
  assert.ok(validSignature('execute', roundTrip, keys.publicKey))
  assert.equal(validSignature('deliver', roundTrip, keys.publicKey), false)
  assert.equal(
    validSignature(
      'execute',
      { ...signed, signature: { ...signed.signature, keyId: 'other' } },
      keys.publicKey,
    ),
    false,
  )
  assert.throws(() => sign('execute', { a: NaN }, keys.privateKey))
})

test('运行前验签并独立核对身份、版本、基线、任务和期限，清单不携带裁决能力', () => {
  const packet = makeDispatch(target, work, scope, at, keys.privateKey)
  const check = (data: unknown, now = at, expected = target) =>
    verifyDispatch(data, expected, now, keys.publicKey)
  const grant = check(packet)
  assert.equal(grant.git.historyMode, 'full')
  assert.equal(grant.git.allowCreatePr, false)
  assert.doesNotMatch(JSON.stringify(grant), /review:decide|tokenSecret|privateKey|context:read/)
  assert.throws(() => check(packet, at + 300_000))
  assert.throws(() => check(packet, at - 60_000))
  for (const field of Object.keys(target))
    assert.throws(() => check(packet, at, { ...target, [field]: 'wrong' }), field)
  for (const bad of [
    null,
    {},
    { ...packet, work: { kind: 'other' } },
    { ...packet, manifest: { ...packet.manifest, signature: undefined } },
    {
      ...packet,
      manifest: { ...packet.manifest, git: { ...packet.manifest.git, allowCreatePr: true } },
    },
    { ...packet, manifest: { ...packet.manifest, actorId: 'other' } },
    { ...packet, manifest: { ...packet.manifest, extra: 'x' } },
  ])
    assert.throws(() => check(bad))
  assert.throws(() => verifyDispatch(packet, target, at, generateKeyPairSync('ed25519').publicKey))
})

test('收到重复启动消息、重新打开本地记录后都不重复启动', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-ledger-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(beginOnce(root, target.attemptId), true)
  assert.equal(beginOnce(root, target.attemptId), false)
  assert.equal(beginOnce(root, randomUUID()), true)
  assert.throws(() => beginOnce(root, '../bad'))
})
