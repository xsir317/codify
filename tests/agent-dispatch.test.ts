import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { makeDispatch, verifyDispatch, type Target } from '../packages/shared/src/dispatch.ts'
import { compileScope } from '../packages/shared/src/scope.ts'
import { sign } from '../packages/shared/src/sign.ts'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const at = Date.now()
const legacy: Target = {
  taskId: randomUUID(),
  revisionId: randomUUID(),
  attemptId: randomUUID(),
  actorId: 'mira',
  projectId: 'order-center',
  runnerId: 'local',
  baseCommitSha: 'a'.repeat(40),
  policyVersion: 'v1',
}
const session = { ...legacy, threadId: randomUUID(), agentSessionRef: randomUUID() }
const request = {
  requestId: randomUUID(),
  settingsVersion: 2,
  engine: 'mock-opencode',
  modelId: 'demo-vision',
  effortId: 'deep',
}
const target = { ...session, agentRequest: request }
const scope = compileScope({ read: ['**'], write: [], history: true }, { read: ['**'], write: [] })
const issue = (to: Target) => makeDispatch(to, { kind: 'diagnose' }, scope, at, privateKey)

test('ADP-01 两个引擎按核准模型派单，旧任务不要求补造工作请求', () => {
  const { requestId, settingsVersion } = request
  for (const to of [
    legacy,
    session,
    target,
    {
      ...session,
      agentRequest: { requestId, settingsVersion, engine: 'mock-text', modelId: 'demo-basic' },
    },
  ]) {
    const manifest = verifyDispatch(issue(to), to, at, publicKey)
    assert.equal(manifest.engine, to.agentRequest?.engine ?? 'mock-opencode')
    assert.deepEqual(manifest.agentRequest, to.agentRequest)
  }
})

test('ADP-02 签名覆盖工作会话、请求、模型、强度与配置版本，执行许可不能挪作另一轮使用', () => {
  const packet = issue(target)
  for (const change of [
    { agentSessionRef: randomUUID() },
    { agentRequest: { ...request, requestId: randomUUID() } },
    { agentRequest: { ...request, effortId: 'standard' } },
    { agentRequest: { ...request, settingsVersion: 3 } },
    { agentRequest: { ...request, modelId: 'demo-text' } },
  ]) {
    const altered = { ...packet, manifest: { ...packet.manifest, ...change } }
    assert.throws(() => verifyDispatch(altered, target, at, publicKey), /验签/)
    assert.throws(() => verifyDispatch(packet, { ...target, ...change }, at, publicKey))
  }
})

test('ADP-02 有工作请求时必须绑定本轮及项目配置，不能携带任意模型参数', () => {
  assert.throws(() => issue({ ...legacy, agentRequest: request }))
  for (const change of [
    { threadId: '' },
    { agentSessionRef: '' },
    { agentRequest: { ...request, requestId: '' } },
    { agentRequest: { ...request, settingsVersion: 0 } },
    { agentRequest: { ...request, extra: 'undeclared' } },
  ]) {
    assert.throws(() => issue({ ...target, ...change }))
  }
})

test('ADP-01 派单和运行前均核对本机能力，即使签名正确也拒绝未知引擎、模型和错配档位', () => {
  const { work, manifest } = issue(target)
  const { signature, ...grant } = manifest
  const { effortId, ...noEffort } = request
  for (const agentRequest of [
    { ...request, engine: 'unregistered' },
    { ...request, modelId: 'other' },
    { ...request, effortId: 'other' },
    { ...request, modelId: 'demo-text' },
    noEffort,
  ]) {
    const expected = { ...session, agentRequest }
    const data = { ...grant, agentRequest, engine: agentRequest.engine }
    const packet = { work, manifest: sign('execute', data, privateKey) }
    assert.throws(() => verifyDispatch(packet, expected, at, publicKey))
    assert.throws(() => issue(expected))
  }
})
