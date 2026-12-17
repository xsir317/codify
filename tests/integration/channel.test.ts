import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { openChannel, credentials } from '../../apps/control-plane/src/channel.ts'
import { connectNode } from '../../apps/runner/src/channel.ts'
import { checkEnvelope } from '../../packages/shared/src/protocol.ts'

test('反向 WSS 核实服务端和节点，单会话收发。密钥与时间戳不符时拒绝', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-channel-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pair = join(root, 'pair')
  mkdirSync(pair)
  const keys = credentials(root, pair, 'localhost')
  assert.deepEqual(readdirSync(pair).sort(), ['channel.crt', 'control.pub', 'node.token'])
  const server = await openChannel(
    keys,
    async (action) => ({ type: action.type === 'next' ? 'idle' : 'ok' }),
    0,
  )
  t.after(() => server.close())
  const url = 'wss://localhost:' + server.port + '/ws/runner'
  const first = await connectNode(url, pair)
  assert.equal(server.online(), true)
  assert.deepEqual(await first.send({ type: 'next' }), { type: 'idle' })
  await assert.rejects(connectNode(url, pair))
  await first.close()
  writeFileSync(join(pair, 'node.token'), 'wrong')
  await assert.rejects(connectNode(url, pair))
  const env = { id: '1', version: 1, sessionId: 'new', data: {}, sentAt: 1000 } as const
  assert.throws(() => checkEnvelope(env, 'stale', 1000))
  assert.throws(() => checkEnvelope(env, 'new', 21000))
})

test('仅通过当前配对的 Runner 查询主干，往返与普通派单互不混用，离线或无效结果不能复用上次提交', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-query-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pair = join(root, 'pair')
  mkdirSync(pair)
  const server = await openChannel(
    credentials(root, pair, 'localhost'),
    async () => ({ type: 'idle' }),
    0,
  )
  t.after(() => server.close())
  const project = 'sample'
  await assert.rejects(server.resolveMain(project))
  let head = 'a'.repeat(40)
  const url = 'wss://localhost:' + server.port + '/ws/runner'
  const link = await connectNode(url, pair, (id) => {
    if (id !== project) throw new Error('未知项目')
    return head
  })
  t.after(() => link.close())
  const first = await Promise.all([
    server.resolveMain(project),
    assert.rejects(server.resolveMain('other')),
    link.send({ type: 'next' }),
  ])
  assert.equal(first[0], head)
  assert.deepEqual(first[2], { type: 'idle' })
  head = 'main'
  await assert.rejects(server.resolveMain(project))
  head = 'b'.repeat(40)
  assert.equal(await server.resolveMain(project), head)
  await link.close()
  await assert.rejects(server.resolveMain(project))
})
