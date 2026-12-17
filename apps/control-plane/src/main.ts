import { mountWeb } from './static.ts'
import { sampleHead } from '../../../packages/shared/src/assets.ts'
import { demoProject } from './roles.ts'
import { createApi } from './api.ts'
import { broker } from './broker.ts'
import { openChannel, credentials } from './channel.ts'
import { connect } from './store.ts'

const project = demoProject(sampleHead)
const store = connect(process.env.DATABASE_URL!)
await store.init(project)
const registered = await store.getProject(project.id)
if (registered?.baseCommitSha !== project.baseCommitSha)
  throw new Error('演示基线发生变化，需先核对已有项目')
const keys = credentials('/state', '/pair')
const channel = await openChannel(keys, broker(store, project, keys.privateKey).handle, 3443)
const app = createApi(store, project, channel.online, channel.resolveMain, channel.syncMain)
mountWeb(app)
await app.listen({ host: '0.0.0.0', port: 3000 })
let cleaning: Promise<void> | undefined
function sweep() {
  cleaning ??= store.sessions
    .sweep(project.id, channel.online())
    .catch(() => console.error('工作会话清理未完成，将在下一轮重试'))
    .finally(() => {
      cleaning = undefined
    })
}
sweep()
const timer = setInterval(sweep, 60_000)
timer.unref()
console.info('Codify · 本地样本控制面已启动')
process.on('SIGTERM', async () => {
  clearInterval(timer)
  await cleaning
  await channel.close()
  await app.close()
  await store.close()
})
