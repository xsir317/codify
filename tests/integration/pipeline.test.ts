import assert from 'node:assert/strict'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import test from 'node:test'
import { demoProject } from '../../apps/control-plane/src/roles.ts'
import { connect } from '../../apps/control-plane/src/store.ts'
import { createApi } from '../../apps/control-plane/src/api.ts'
import { broker } from '../../apps/control-plane/src/broker.ts'
import { verifyDispatch } from '../../packages/shared/src/dispatch.ts'

test('Fastify 只从演示会话取身份，节点接单、获准启动和回报分开', async (t) => {
  const store = connect(process.env.DATABASE_URL!)
  const project = { ...demoProject('a'.repeat(40)), id: randomUUID() }
  const keys = generateKeyPairSync('ed25519')
  await store.init(project)
  const api = createApi(store, project, () => true)
  t.after(async () => {
    await api.close()
    await store.close()
  })
  const missing = await api.inject({ method: 'GET', url: '/api/me' })
  assert.equal(missing.statusCode, 401)
  const login = await api.inject({ method: 'POST', url: '/api/session', payload: { actorId: 'bob' } })
  const cookie = String(login.headers['set-cookie']).split(';')[0]!
  const send = (url: string, payload?: Record<string, unknown>) =>
    api.inject({ method: payload ? 'POST' : 'GET', url, headers: { cookie }, payload })
  assert.equal((await send('/api/me')).json().actorId, 'bob')
  const body = { projectId: project.id, kind: 'diagnose', instruction: '排查轮询' }
  assert.equal((await send('/api/tasks', { ...body, actorId: 'alice' })).statusCode, 400)
  assert.equal((await send('/api/tasks', { ...body, projectId: 'other' })).statusCode, 403)
  const create = await send('/api/tasks', body)
  assert.equal(create.statusCode, 201)
  const taskId = create.json().id
  const node = broker(store, project, keys.privateKey)
  const response = await node.next()
  if (response.type !== 'dispatch') return assert.fail('需要待执行任务')
  assert.equal(response.target.taskId, taskId)
  assert.equal(response.target.actorId, 'bob')
  verifyDispatch(response.packet, response.target, Date.now(), keys.publicKey)
  const target = response.target
  await assert.rejects(node.handle({ type: 'started', target }))
  assert.equal((await node.handle({ type: 'accept', target })).type, 'start')
  assert.equal((await store.get(taskId))?.status, 'DISPATCHED')
  await node.handle({ type: 'started', target })
  assert.equal((await store.get(taskId))?.status, 'RUNNING')
  await assert.rejects(node.handle({ type: 'started', target: { ...target, attemptId: randomUUID() } }))
  const finish = {
    type: 'result',
    target,
    result: {
      ok: true,
      cleaned: true,
      elapsedMs: 42,
      diagnosis: { file: 'activity/stock.mjs', intervalMs: 1000, line: 3, commit: null },
    },
  } as const
  await node.handle(finish)
  await node.handle(finish)
  const detail = (await send('/api/tasks/' + taskId)).json()
  assert.equal(detail.historyMode, 'snapshot')
  assert.equal(detail.diagnosis.commit, null)
  const stream = await send('/api/tasks/' + taskId + '/events')
  assert.match(stream.body, /event: task/)
  assert.doesNotMatch(stream.body, /signature|node.token/)
  assert.equal((await send('/api/tasks')).json()[0].id, taskId)
  const next = await send('/api/tasks', body)
  const cancel = await send('/api/tasks/' + next.json().id + '/cancel', {})
  assert.equal(cancel.statusCode, 200)
  assert.equal(cancel.json().status, 'CANCELLED')
  const access = '/api/admin/projects/' + project.id + '/training'
  assert.equal((await send(access, { actorId: 'bob', enabled: true })).statusCode, 403)
  const admin = await api.inject({ method: 'POST', url: '/api/session', payload: { actorId: 'alice' } })
  const adminCookie = String(admin.headers['set-cookie']).split(';')[0]!
  assert.equal(
    (
      await api.inject({
        method: 'POST',
        url: access,
        headers: { cookie: adminCookie },
        payload: { actorId: 'bob', enabled: true },
      })
    ).statusCode,
    200,
  )
  assert.ok((await send('/api/me')).json().allowed.includes('style'))
  assert.equal((await store.get(taskId))?.attempts[0]?.packet.manifest.git.workspaceMode, 'readonly')
  const task = await store.get(taskId)
  assert.equal(task?.attempts.length, 1)
  assert.equal(task?.status, 'COMPLETED')
  assert.equal(task?.events.filter((e) => e.status === 'COMPLETED').length, 1)
})
