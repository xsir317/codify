import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { debugClicks } from '../apps/runner/sandbox/mock-developer.ts'
import { developmentTerminal } from '../apps/runner/sandbox/terminal.ts'

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'codify-terminal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const page = join(dir, 'work/activity/page')
  mkdirSync(page, { recursive: true })
  mkdirSync(join(dir, 'cache'))
  writeFileSync(join(dir, 'job.json'), '{}')
  writeFileSync(join(page, 'index.html'), '<button>查看库存</button>')
  const terminal = developmentTerminal(dir, Date.now() + 10000)
  return { dir, page, terminal, handler: join(page, 'click.mjs') }
}

test('DEV-01 模拟开发 Agent 先写临时用例、实测三次并发，再检查语法、重跑原用例和失败重试', async (t) => {
  const { dir, page, terminal, handler } = setup(t)
  const commands: string[][] = []
  const result = await debugClicks(
    {
      ...terminal,
      node: async (...args) => {
        commands.push(args)
        return terminal.node(...args)
      },
    },
    async () => {
      assert.equal(commands.length, 1)
      assert.match(readFileSync(commands[0]![0]!, 'utf8'), /Promise\.all/)
      assert.deepEqual(readdirSync(page), ['index.html'])
      writeFileSync(
        handler,
        'export function stockClick(request) { let p; return () => p ??= request().finally(() => { p = undefined }) }',
      )
      return true
    },
  )
  assert.deepEqual(result, { red: true, green: true, regression: true })
  assert.deepEqual(commands[1], ['--check', 'activity/page/click.mjs'])
  assert.deepEqual(commands[0], commands[2])
  assert.equal(commands[3]?.[1], 'retry')
  assert.deepEqual(readdirSync(page).sort(), ['click.mjs', 'index.html'])
  assert.equal(readdirSync(join(dir, 'cache')).length, 1)
})

test('DEV-01 页面错误不能当作复现，未修复失败重试时回归失败', async (t) => {
  const broken = setup(t)
  writeFileSync(join(broken.page, 'index.html'), '<main></main>')
  const missing = await debugClicks(broken.terminal, async () => assert.fail('不得执行修复'))
  assert.deepEqual(missing, { red: false, green: false, regression: false })
  const { terminal, handler } = setup(t)
  const partial = await debugClicks(terminal, async () => {
    writeFileSync(handler, 'export function stockClick(request) { let p; return () => p ??= request() }')
    return true
  })
  assert.deepEqual(partial, { red: true, green: true, regression: false })
})

test('开发终端只继承必要环境，不能超时、超量输出或在撤销后继续执行', async (t) => {
  const { dir, terminal } = setup(t)
  process.env.CODIFY_TEST_PRIVATE = 'test-only'
  t.after(() => {
    delete process.env.CODIFY_TEST_PRIVATE
  })
  const info = await terminal.node(
    '-p',
    'JSON.stringify([process.cwd(),process.env.CODIFY_TEST_PRIVATE,process.env.HOME])',
  )
  assert.deepEqual(JSON.parse(info.stdout), [join(dir, 'work'), null, join(dir, 'cache')])
  assert.equal((await terminal.node('-e', 'process.stdout.write("X".repeat(75000))')).exitCode, null)
  const late = developmentTerminal(dir, Date.now() + 100)
  assert.equal((await late.node('-e', 'setTimeout(() => {},10000)')).exitCode, null)
  const pending = terminal.node('-e', 'setTimeout(() => {},10000)')
  writeFileSync(join(dir, 'stop'), 'stop')
  assert.equal((await pending).exitCode, null)
  assert.equal((await terminal.node('--version')).exitCode, null)
})
