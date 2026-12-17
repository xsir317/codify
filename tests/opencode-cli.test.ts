import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openCodeClient } from '../scripts/opencode-client.ts'
import type { Invoke } from '../scripts/opencode-cli.ts'
import type { OpenCodeJob } from '../packages/shared/src/opencode.ts'

const model = 'qianmian/kimi-k3.1-pro'
const sessionId = 'ses_abcdef0123456789'
const file = 'activity/page/index.html'
const page = '<main><h1>冬日活动</h1><button>查看库存</button></main>\n'
const message = (mode: OpenCodeJob['mode'] = 'discuss'): OpenCodeJob => ({
  bindingId: randomUUID(),
  requestId: randomUUID(),
  text: '现在的按钮是什么？',
  deadline: Date.now() + 30000,
  mode,
  page,
})
function events(text: string, tools = ['read'], sessionID = sessionId) {
  return [
    { type: 'step_start' },
    ...tools.map((tool) => ({
      type: 'tool_use',
      part: { tool, state: { status: 'completed', output: '隐藏工具原文' } },
    })),
    { type: 'reasoning', part: { text: '内部思考' } },
    { type: 'text', part: { text } },
    { type: 'step_finish', part: { reason: 'stop' } },
  ]
    .map((event) => JSON.stringify({ ...event, sessionID }))
    .join('\n')
}
function setup(t: TestContext, invoke: Invoke) {
  const dir = mkdtempSync(join(tmpdir(), 'codify-cli-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { run, dispose, probe } = openCodeClient(dir, invoke)
  const abort = new AbortController()
  return { dir, abort, run: (job: OpenCodeJob) => run(job, abort.signal), dispose, probe }
}

const user = { type: 'user', text: '原文不进入结果' }
const assistant = { type: 'assistant', model: { providerID: 'qianmian', id: 'kimi-k3.1-pro' } }
const otherModel = { type: 'assistant', model: { providerID: 'qianmian', id: 'other' } }
const missing = { type: 'assistant' }
const exported = (...messages: unknown[]) => JSON.stringify({ info: { id: sessionId }, messages })

test('ADP-09 只核对原会话最近一次用户请求后的助手消息，读取模型强制脱敏且不重复调用', async (t) => {
  const calls: string[][] = []
  const databases = new Set<string>()
  const { run } = setup(t, async ({ db, args }) => {
    calls.push(args)
    databases.add(db)
    if (args.includes('export'))
      return exported(user, otherModel, user, assistant, assistant, { type: 'idle' })
    writeFileSync(db, 'db')
    return events('查看库存')
  })
  assert.deepEqual(await run(message()), {
    ok: true,
    sessionId,
    text: '查看库存',
    tools: ['read'],
    page,
    actualModelId: model,
  })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], ['session', 'export', sessionId, '--standalone', '--sanitize'])
  assert.equal(databases.size, 1)
})

test('ADP-09 任一助手记录显示不同模型、供应商或会话时拒绝结果', async (t) => {
  let data = ''
  const { run } = setup(t, async ({ db, args }) => {
    if (args.includes('export')) return data
    writeFileSync(db, 'db')
    return events('查看库存')
  })
  for (data of [
    exported(user, otherModel, assistant),
    exported(user, assistant, missing, otherModel),
    exported(user, { type: 'assistant', model: { providerID: 'other', id: 'kimi-k3.1-pro' } }),
    exported(user, assistant).replace(sessionId, 'ses_other12345'),
  ])
    assert.deepEqual(await run(message()), { ok: false, reason: 'invalid' })
})

test('ADP-09 导出失败或元数据不完整时保留结果且不猜测模型，不返回历史消息', async (t) => {
  let data = ''
  const { run } = setup(t, async ({ db, args }) => {
    if (args.includes('export')) {
      if (!data) throw new Error('无导出权限')
      return data
    }
    writeFileSync(db, 'db')
    return events('查看库存')
  })
  for (data of [
    '',
    'not json',
    '{}',
    exported(assistant),
    exported(user, assistant, user, { type: 'idle' }),
    exported(user, assistant, missing),
    exported(user, { type: 'assistant', model: { id: 'kimi-k3.1-pro' } }),
  ]) {
    assert.deepEqual(await run(message()), {
      ok: true,
      sessionId,
      text: '查看库存',
      tools: ['read'],
      page,
    })
  }
})

test('ADP-09 只探测指定模型和版本，缺少指定模型不能启用', async (t) => {
  let configured = false
  const { probe } = setup(t, async ({ args }) => {
    if (args.includes('--version')) return 'opencode v2.5.1\n'
    assert.ok(args.includes('models'))
    assert.ok(args.includes('--standalone'))
    return configured ? model + '\r\n' : model + '-other\n'
  })
  await assert.rejects(probe())
  configured = true
  assert.equal(await probe(), '2.5.1')
})

test('ADP-09 只读与编辑采用独立权限，按绑定和原生 ID 恢复，返回实际文件而非模型声称的操作', async (t) => {
  const first = message(),
    changed = page.replace('查看', '查询')
  const paths = new Set<string>()
  const { run, dispose, dir } = setup(t, async ({ cwd, db, args }) => {
    assert.ok(args.includes('--standalone'))
    assert.ok(!args.includes('--auto'))
    paths.add(db)
    if (args.includes('list')) return JSON.stringify([{ id: sessionId }])
    if (args.includes('export')) return exported(user, missing)
    assert.ok(args.includes('run'))
    assert.equal(args[args.indexOf('--model') + 1], model)
    assert.equal(args[args.indexOf('--format') + 1], 'json')
    const rules = JSON.parse(readFileSync(join(cwd, 'opencode.jsonc'), 'utf8')).agents.build.permissions
    assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'deny' })
    assert.deepEqual(rules[1], { action: 'read', resource: file, effect: 'allow' })
    assert.equal(readFileSync(join(cwd, file), 'utf8'), page)
    if (args.includes('--session')) {
      assert.equal(args[args.indexOf('--session') + 1], sessionId)
      assert.equal(rules.length, 3)
      assert.deepEqual(rules[2], { action: 'edit', resource: file, effect: 'allow' })
      writeFileSync(join(cwd, file), changed)
      return events('已修改。', ['read', 'edit'])
    }
    assert.equal(rules.length, 2)
    writeFileSync(db, 'db')
    return events('查看库存')
  })
  assert.deepEqual(await run(first), { ok: true, sessionId, text: '查看库存', tools: ['read'], page })
  const second = { ...message('edit'), bindingId: first.bindingId, sessionId, text: '改成查询库存' }
  assert.deepEqual(await run(second), {
    ok: true,
    sessionId,
    text: '已修改。',
    tools: ['read', 'edit'],
    page: changed,
  })
  assert.equal(paths.size, 1)
  const another = message()
  assert.ok((await run(another)).ok)
  assert.equal(paths.size, 2)
  await dispose(first.bindingId)
  await dispose(first.bindingId)
  assert.deepEqual(await run(second), { ok: false, reason: 'lost' })
  assert.ok(existsSync(join(dir, another.bindingId)))
  await assert.rejects(dispose('../'))
})

test('ADP-09 原生会话不存在时绝不使用 --session 尝试创建，输入无效或超时不启动', async (t) => {
  let runs = 0
  const { run, abort } = setup(t, async ({ args, db }) => {
    if (args.includes('list')) return JSON.stringify([])
    if (args.includes('export')) return exported(user, missing)
    runs++
    writeFileSync(db, 'db')
    return events('查看库存')
  })
  const first = message()
  assert.ok((await run(first)).ok)
  assert.deepEqual(await run({ ...first, sessionId, requestId: randomUUID() }), {
    ok: false,
    reason: 'lost',
  })
  assert.deepEqual(await run({ ...message(), bindingId: '../other' }), { ok: false, reason: 'invalid' })
  assert.deepEqual(await run({ ...message(), text: '@C:/secret.txt' }), { ok: false, reason: 'invalid' })
  assert.deepEqual(await run({ ...message(), deadline: 0 }), { ok: false, reason: 'timeout' })
  abort.abort()
  assert.deepEqual(await run(message()), { ok: false, reason: 'cancelled' })
  assert.equal(runs, 1)
})

test('ADP-09 回执丢失、切换会话、失败和意外工具均不采信，不能回显原文或重发', async (t) => {
  let response = '',
    calls = 0
  const { run } = setup(t, async ({ db }) => {
    calls++
    if (!response) throw Error('private log')
    writeFileSync(db, 'db')
    return response
  })
  const uncertain = message()
  assert.deepEqual(await run(uncertain), { ok: false, reason: 'unknown' })
  assert.equal((await run(uncertain)).ok, false)
  assert.equal(calls, 1)
  for (response of [
    events('ok').split('\n').slice(0, -1).join('\n'),
    events('ok') + '\n' + events('bad', [], 'ses_different'),
    events('ok', ['shell']),
    events('ok') + '\n' + JSON.stringify({ type: 'error' }),
    events('C:\\Users\\someone\\secret.txt'),
    events('token sk-abcdef12345678'),
    events('ok').replace('"part":{"text":"ok"}', '"part":{"text":"ok","sessionID":"ses_other12345"}'),
    events('ok').replace('step_start', 'text'),
    events('ok').split('\n').slice(1).join('\n'),
    events('ok').replace('"text":"ok"', '"text":"password=private"'),
    events('ok').replace('"tool":"read"', '"tool":"read","sessionID":"ses_other12345"'),
  ]) {
    const result = await run(message())
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes('private'))
  }
})
test('ADP-09 可展示核准的页面相对路径，不能转发工具内容或原生标识', async (t) => {
  const { run } = setup(t, async ({ db }) => {
    writeFileSync(db, 'db')
    return events('我核对了 activity/page/index.html。')
  })
  const result = await run(message())
  assert.ok(result.ok)
  assert.equal(result.text, '我核对了 活动页。')
})

test('ADP-09 停止后已发送请求保留未知状态，绑定忙时不可复用或清理', async (t) => {
  const job = message()
  let attempts = 0
  const { run, abort, dispose } = setup(t, async ({ signal }) => {
    attempts++
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    return events('迟到结果')
  })
  const waiting = run(job)
  assert.deepEqual(await run(job), { ok: false, reason: 'unknown' })
  await assert.rejects(dispose(job.bindingId))
  abort.abort()
  assert.deepEqual(await waiting, { ok: false, reason: 'unknown' })
  assert.equal(attempts, 1)
  await dispose(job.bindingId)
})

test('ADP-09 讨论中的写入、编辑的文件与工具记录不一致时不采信结果', async (t) => {
  let writes = true
  const { run } = setup(t, async ({ db, cwd }) => {
    if (writes) writeFileSync(join(cwd, file), page.replace('库存', '其他'))
    writeFileSync(db, 'db')
    return events('已修改', ['read'])
  })
  assert.equal((await run(message())).ok, false)
  assert.equal((await run(message('edit'))).ok, false)
  writes = false
  assert.equal((await run(message('edit'))).ok, false)
})
