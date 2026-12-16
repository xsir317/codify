import { mountWeb } from './static.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFixture } from '../../../packages/sample/src/fixture.ts'
import { demoProject } from './roles.ts'
import { createApi } from './api.ts'
import { broker } from './broker.ts'
import { openChannel, credentials } from './channel.ts'
import { connect } from './store.ts'

const root = mkdtempSync(join(tmpdir(), 'codify-control-'))
const project = demoProject(createFixture(join(root, 'sample')).head)
rmSync(root, { recursive: true, force: true })
const store = connect(process.env.DATABASE_URL!)
await store.init(project)
const registered = await store.getProject(project.id)
if (registered?.baseCommitSha !== project.baseCommitSha)
  throw new Error('演示基线发生变化，需先核对已有项目')
const keys = credentials('/state', '/pair')
const channel = await openChannel(keys, broker(store, project, keys.privateKey).handle, 3443)
const app = createApi(store, project, channel.online)
mountWeb(app)
await app.listen({ host: '0.0.0.0', port: 3000 })
console.info('Codify · 本地样本控制面已启动')
process.on('SIGTERM', async () => {
  await channel.close()
  await app.close()
  await store.close()
})
