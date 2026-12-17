// Opt-in. Uses three short real provider requests and a private synthetic session.
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { mkdtempSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openCodeClient } from '../../scripts/opencode-client.ts'
import { invokeCli } from '../../scripts/opencode-cli.ts'
import { acpRpc } from '../../scripts/acp-rpc.ts'
import { openCodeModel } from '../../packages/shared/src/opencode.ts'
import { openCodeInitialPage as page } from '../../packages/shared/src/opencode-page.ts'

if (process.env.CODIFY_COMPARE_ADAPTERS !== '1')
  throw Error('会调用真实模型，需显式设置 CODIFY_COMPARE_ADAPTERS=1。')
const root = mkdtempSync(join(tmpdir(), 'codify-acp-test-'))
const bindingId = randomUUID()
const marker = '云杉' + randomInt(1000, 10000)
const cancel = new AbortController()
let offline = true
let cancellation = false
let prompts = 0,
  cliRuns = 0
const client = openCodeClient(
  root,
  (opts) => {
    if (opts.args[0] === 'run') cliRuns++
    return invokeCli(opts)
  },
  (opts) => {
    if (offline) throw new Error('测试模拟 ACP 握手离线')
    const rpc = acpRpc(opts)
    return {
      ...rpc,
      async request(method, params) {
        if (method !== 'session/prompt') return rpc.request(method, params)
        prompts++
        if (cancellation) setTimeout(() => cancel.abort(), 500)
        return rpc.request(method, params)
      },
    }
  },
)
const job = (text: string, sessionId?: string) => ({
  requestId: randomUUID(),
  bindingId,
  sessionId,
  deadline: Date.now() + 90000,
  transport: 'auto' as const,
  mode: 'discuss' as const,
  page,
  text,
})
try {
  console.log('OpenCode', await client.probe(), openCodeModel)
  const first = await client.run(
    job('本轮代号为' + marker + '，请记住。只回复收到。'),
    AbortSignal.timeout(90000),
  )
  assert.ok(first.ok && first.fallback && first.transport === 'cli', '未走 CLI 备用')
  const id = first.sessionId
  console.log('模拟握手离线后，真实 CLI 受理一次')
  offline = false
  cancellation = true
  const stopped = await client.run(
    job('请简要介绍一下这个活动页的用途，不用读取文件。', id),
    cancel.signal,
  )
  assert.ok(
    !stopped.ok && stopped.reason === 'cancelled' && stopped.confirmedSessionId === id,
    '停止结果未经确认',
  )
  console.log('ACP 恢复同一会话并确认停止')
  cancellation = false
  const last = await client.run(
    job('我最初告诉你的代号是什么？请只回复代号。', id),
    AbortSignal.timeout(90000),
  )
  assert.ok(
    last.ok && last.transport === 'acp' && last.sessionId === id && last.text.includes(marker),
    '未能恢复原会话',
  )
  assert.equal(cliRuns, 1)
  assert.equal(prompts, 2)
  console.log('ACP 停止后恢复原生会话，答对随机代号，无重复发送')
} finally {
  await client.dispose(bindingId)
  rmdirSync(root)
}
