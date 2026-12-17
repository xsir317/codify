import test from 'node:test'
import assert from 'node:assert/strict'
import { acpTurn, type AcpConnect } from '../scripts/opencode-acp.ts'
import { openCodeModel } from '../packages/shared/src/opencode.ts'

const id = 'ses_abcdef123456'
const init = {
  protocolVersion: 1,
  agentInfo: { name: 'OpenCode', version: '2.5.1' },
  agentCapabilities: { sessionCapabilities: { resume: {}, list: {} } },
}
const settings = {
  configOptions: [
    { id: 'model', currentValue: openCodeModel },
    { id: 'mode', currentValue: 'build' },
  ],
}
type Emit = (update: Record<string, unknown>, session?: string) => void
function fixture(handle: (method: string, emit: Emit) => unknown) {
  const calls: string[] = []
  const progress: string[] = []
  const abort = new AbortController()
  const connect: AcpConnect = ({ onNotification }) => ({
    async request(method, params) {
      calls.push(method)
      if (method === 'session/resume')
        assert.deepEqual(params, { sessionId: id, cwd: 'work', mcpServers: [] })
      const value = handle(method, (update, sessionId = id) =>
        onNotification('session/update', { sessionId, update }),
      )
      if (value !== undefined) return value
      if (method === 'initialize') return init
      if (method === 'session/list') return { sessions: [{ sessionId: id }] }
      if (method === 'session/new') return { ...settings, sessionId: id }
      if (method === 'session/resume') return settings
      return { stopReason: 'end_turn' }
    },
    notify(method, params) {
      calls.push(method)
      assert.deepEqual(params, { sessionId: id })
    },
    async close() {
      calls.push('close')
    },
  })
  return {
    calls,
    progress,
    abort,
    run: (sessionId?: string, mode: 'discuss' | 'edit' = 'discuss') =>
      acpTurn({
        connect,
        cwd: 'work',
        db: 'db',
        executable: 'opencode',
        sessionId,
        mode,
        text: '合成问题',
        signal: abort.signal,
        beforePrompt() {
          calls.push('marker')
        },
        onProgress(p) {
          progress.push(p)
        },
      }),
  }
}
const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已核对' } }
const tool = {
  sessionUpdate: 'tool_call',
  kind: 'read',
  name: 'read',
  toolCallId: 'a',
  status: 'pending',
}
const done = { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' }
test('ADP-12 精确恢复，增量工具和回复按会话收集，历史、推理和原始工具内容不外发', async () => {
  const f = fixture((method, emit) => {
    if (method === 'session/prompt') {
      emit({ sessionUpdate: 'agent_thought_chunk', content: { text: '不外发' } })
      emit({ ...tool, rawInput: '不外发' })
      emit({ ...done, rawOutput: '不外发' })
      emit(chunk)
      emit({ ...chunk, content: { type: 'text', text: '。' } })
    }
  })
  assert.deepEqual(await f.run(id), {
    state: 'complete',
    sessionId: id,
    tools: ['read'],
    text: '已核对。',
  })
  assert.deepEqual(f.calls, [
    'initialize',
    'session/list',
    'session/resume',
    'marker',
    'session/prompt',
    'close',
  ])
  assert.deepEqual(f.progress, ['reading', 'responding'])
})
test('ADP-12 创建绑定可编辑，一次性请求只在配置和会话核对后发送', async () => {
  const f = fixture((method, emit) => {
    if (method === 'session/prompt') {
      emit({ ...tool, kind: 'edit', name: 'edit' })
      emit(done)
      emit(chunk)
    }
  })
  assert.deepEqual(await f.run(undefined, 'edit'), {
    state: 'complete',
    sessionId: id,
    tools: ['edit'],
    text: '已核对',
  })
  assert.deepEqual(f.calls, ['initialize', 'session/new', 'marker', 'session/prompt', 'close'])
})
test('ADP-12 原生会话、模型或恢复能力异常时不发送请求，不偷偷新建', async () => {
  for (const [fail, response] of [
    ['session/resume', { ...settings, sessionId: 'ses_wrong123' }],
    ['session/resume', { configOptions: [] }],
    ['initialize', { ...init, agentCapabilities: {} }],
  ] as const) {
    const f = fixture((method) => (method === fail ? response : undefined))
    assert.notEqual((await f.run(id)).state, 'complete')
    assert.ok(!f.calls.includes('marker') && !f.calls.includes('session/new'))
    assert.equal(f.calls.at(-1), 'close')
  }
})
test('ADP-13 ACP 续接在自己的绑定目录核对原会话，丢失不创建', async () => {
  const f = fixture((method) => (method === 'session/list' ? { sessions: [] } : undefined))
  assert.equal((await f.run(id)).state, 'lost')
  assert.deepEqual(f.calls, ['initialize', 'session/list', 'close'])
})
test('ADP-12 可区分握手离线、拒绝和已发送后结果未知', async () => {
  for (const [fail, err, expected] of [
    ['initialize', Error(), 'offline'],
    ['initialize', Object.assign(Error(), { code: -32000 }), 'invalid'],
    ['session/resume', Error(), 'invalid'],
    ['session/prompt', Error(), 'unknown'],
  ] as const) {
    const f = fixture((method) => {
      if (method === fail) throw err
    })
    assert.equal((await f.run(id)).state, expected)
  }
})
test('ADP-12 拒绝串会话、讨论写入、失败工具和缺失终态', async () => {
  for (const events of [
    (e: Emit) => e(chunk, 'ses_wrong123'),
    (e: Emit) => e({ ...tool, name: 'edit', kind: 'edit' }),
    (e: Emit) => {
      e(tool)
      e({ ...done, status: 'failed' })
    },
    (e: Emit) => e(tool),
    (e: Emit) => e({ ...tool, name: 'bash', kind: 'execute' }),
    (e: Emit) => e(done),
  ]) {
    const f = fixture((method, emit) => {
      if (method === 'session/prompt') {
        events(emit)
        emit(chunk)
      }
    })
    assert.notEqual((await f.run(id)).state, 'complete')
  }
})
test('ADP-12 只有原会话得到明确取消回执才区分于未知，未确认不采信迟到回复', async () => {
  for (const stopReason of ['cancelled', 'end_turn']) {
    const f = fixture((method, emit) => {
      if (method === 'session/prompt') {
        f.abort.abort()
        emit(chunk)
        return { stopReason }
      }
    })
    assert.equal((await f.run(id)).state, stopReason === 'cancelled' ? 'cancelled' : 'unknown')
    assert.deepEqual(f.calls.slice(-2), ['session/cancel', 'close'])
  }
})
