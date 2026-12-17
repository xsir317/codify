import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openCodeClient } from '../scripts/opencode-client.ts'
import type { Invoke } from '../scripts/opencode-cli.ts'
import { openCodeModel, type OpenCodeJob } from '../packages/shared/src/opencode.ts'
import { openCodeInitialPage as page, openCodePagePath } from '../packages/shared/src/opencode-page.ts'
import type { AcpConnect } from '../scripts/opencode-acp.ts'

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'codify-dual-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = 'ses_abcdef123456',
    bindingId = randomUUID()
  const configOptions = [
    { id: 'model', currentValue: openCodeModel },
    { id: 'mode', currentValue: 'build' },
  ]
  const abort = new AbortController()
  const calls: string[] = []
  const state = { failure: '', cancel: false, changed: false, missing: false }
  const invoke: Invoke = async ({ args, db }) => {
    assert.equal(db, join(dir, bindingId, 'session.db'))
    if (args.includes('list')) {
      if (state.failure === 'cli-list') throw new Error()
      return JSON.stringify(state.missing ? [] : [{ id }])
    }
    if (args.includes('export')) return '{}'
    calls.push('cli')
    writeFileSync(db, 'x')
    return [
      { type: 'step_start' },
      { type: 'text', part: { text: '回复' } },
      { type: 'step_finish', part: { reason: 'stop' } },
    ]
      .map((e) => JSON.stringify({ ...e, sessionID: id }))
      .join('\n')
  }
  const connect: AcpConnect = ({ onNotification, db, cwd }) => ({
    async request(method, params) {
      assert.equal(db, join(dir, bindingId, 'session.db'))
      calls.push(method)
      if (method === state.failure) throw Error()
      if (method === 'initialize')
        return {
          agentInfo: { name: 'OpenCode' },
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {}, list: {} } },
        }
      if (method === 'session/new') writeFileSync(db, 'x')
      if (method === 'session/list') return { sessions: state.missing ? [] : [{ sessionId: id }] }
      if (method === 'session/resume') assert.deepEqual(params, { sessionId: id, cwd, mcpServers: [] })
      if (method !== 'session/prompt') return { sessionId: id, configOptions }
      if (state.cancel) abort.abort()
      if (state.changed) writeFileSync(join(cwd, openCodePagePath), page.replace('冬日', '其他'))
      assert.ok(readFileSync(join(cwd, 'opencode.jsonc'), 'utf8').includes('deny'))
      onNotification('session/update', {
        sessionId: id,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '回复' } },
      })
      return { stopReason: state.cancel ? 'cancelled' : 'end_turn' }
    },
    notify(method) {
      calls.push(method)
    },
    async close() {},
  })
  const client = openCodeClient(dir, invoke, connect)
  const run = (transport: OpenCodeJob['transport'], resume = false, requestId = randomUUID()) =>
    client.run(
      {
        requestId,
        bindingId,
        transport,
        sessionId: resume ? id : undefined,
        mode: 'discuss',
        page,
        text: '只读',
        deadline: Date.now() + 30000,
      },
      abort.signal,
    )
  return { id, calls, run, state }
}

test('ADP-13 同一绑定按自动 ACP、手动 CLI、手动 ACP 续接，切换协议不绕过防重标记', async (t) => {
  const { run, calls } = setup(t)
  assert.equal((await run('auto')).transport, 'acp')
  assert.equal((await run('cli', true)).transport, 'cli')
  const requestId = randomUUID()
  assert.ok((await run('acp', true, requestId)).ok)
  assert.equal((await run('cli', true, requestId)).ok, false)
  assert.deepEqual(calls, [
    'initialize',
    'session/new',
    'session/prompt',
    'cli',
    'initialize',
    'session/list',
    'session/resume',
    'session/prompt',
  ])
})
test('ADP-13 ACP 独立恢复，无需 CLI 列表查询，备用 CLI 仍需自行验证原生 ID', async (t) => {
  const { run, state, calls } = setup(t)
  await run('cli')
  state.failure = 'cli-list'
  assert.ok((await run('acp', true)).ok)
  state.failure = 'initialize'
  state.missing = true
  const fallback = await run('auto', true)
  assert.ok(!fallback.ok && fallback.reason === 'lost')
  assert.equal(calls.filter((c) => c === 'cli').length, 1)
})
test('ADP-13 只能在自动且握手离线时转 CLI，拒绝、会话缺失或已提交不重发', async (t) => {
  const { run, calls, state } = setup(t)
  state.failure = 'initialize'
  const result = await run('auto')
  assert.ok(result.ok && result.transport === 'cli' && result.fallback)
  assert.equal((await run('acp', true)).ok, false)
  state.failure = 'session/resume'
  assert.equal((await run('auto', true)).ok, false)
  state.failure = 'session/prompt'
  assert.equal((await run('auto', true)).ok, false)
  state.missing = true
  assert.equal((await run('auto', true)).ok, false)
  assert.equal(calls.filter((c) => c === 'cli').length, 1)
  assert.equal(calls.filter((c) => c === 'session/prompt').length, 1)
})
test('ADP-13 ACP 讨论收到未经批准的改动，禁止展示或换用 CLI', async (t) => {
  const { run, calls, state } = setup(t)
  state.changed = true
  assert.equal((await run('auto')).ok, false)
  assert.ok(!calls.includes('cli'))
})
test('ADP-13 只有明确停止、文件未变、已有绑定的 ACP 请求可恢复原会话', async (t) => {
  for (const changed of [false, true]) {
    const { run, state, id } = setup(t)
    await run('cli')
    state.changed = changed
    state.cancel = true
    const result = await run('auto', true)
    assert.ok(!result.ok)
    assert.equal(result.confirmedSessionId, changed ? undefined : id)
    assert.equal(result.reason, changed ? 'unknown' : 'cancelled')
  }
})
