import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { createApi } from '../../apps/control-plane/src/api.ts'
import { demoProject } from '../../apps/control-plane/src/roles.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import { sampleHead } from '../../packages/shared/src/assets.ts'

export async function setup(t: TestContext, resolveMain?: (projectId: string) => Promise<string>) {
  const store = connect(process.env.DATABASE_URL!)
  const project = { ...demoProject(sampleHead), id: randomUUID() }
  const app = createApi(store, project, () => true, resolveMain)
  t.after(async () => {
    await app.close()
    await store.close()
  })
  await store.init(project)
  async function as(actorId: string) {
    const session = await app.inject({ method: 'POST', url: '/api/session', payload: { actorId } })
    const cookie = String(session.headers['set-cookie']).split(';')[0]!
    return async (url: string, payload?: object, method?: 'PATCH') =>
      app.inject({
        url: '/api/' + url,
        method: method ?? (payload ? 'POST' : 'GET'),
        headers: { cookie },
        ...(payload ? { payload } : {}),
      })
  }
  return { app, project, store, as }
}
