import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createFixture } from '../../../packages/sample/src/fixture.ts'
import { connectNode, type Link } from './channel.ts'
import { runNext } from './run.ts'
import { resolveMain } from './sample-remote.ts'
import { syncMain } from './sync-main.ts'

const repo = join(mkdtempSync(join(tmpdir(), 'codify-runner-')), 'sample')
const runner = {
  repo,
  fixture: createFixture(repo),
  state: '/state',
  exchange: '/exchange',
  projectId: 'order-center',
}
let closing = false
process.on('SIGTERM', () => {
  closing = true
})
while (!closing) {
  let link: Link | undefined
  if (readdirSync(runner.exchange).length > 0) throw new Error('待核对工作区，已停接新任务')
  try {
    link = await connectNode(
      'wss://control:3443/ws/runner',
      '/pair',
      (id) => resolveMain(runner, id),
      (request) => syncMain(runner, request),
    )
    console.info('Codify · 节点已连接，使用模拟 OpenCode')
    while (!closing && link.online()) {
      if (!(await runNext(runner, link))) await delay(500)
    }
  } catch {
    console.warn('节点会话中断，等待重新连接')
  } finally {
    await link?.close().catch(() => {})
  }
  if (!closing) await delay(1000)
}
