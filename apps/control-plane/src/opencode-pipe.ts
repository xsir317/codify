import { createInterface } from 'node:readline'
import { connect } from './store.ts'
import { openCodeWorker } from './opencode-worker.ts'
import { bridgeSession } from './opencode-channel.ts'
import { demoProject } from './roles.ts'
import { sampleHead } from '../../../packages/shared/src/assets.ts'

const store = connect(process.env.DATABASE_URL!)
const handle = bridgeSession(openCodeWorker(store, demoProject(sampleHead).id))
try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (line.length > 32768) throw new Error('节点回执超限')
    const reply = await handle(JSON.parse(line))
    process.stdout.write(JSON.stringify(reply) + '\n')
  }
} catch {
  console.error('本机工作节点与控制面通信失败。请检查容器、权限与迁移状态。')
  process.exitCode = 1
} finally {
  await store.close()
}
