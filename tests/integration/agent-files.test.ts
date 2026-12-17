import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import {
  bindAgentFiles,
  createAgentArtifact,
  readAgentMaterial,
  visibleAgentFiles,
} from '../../apps/control-plane/src/agent-files.ts'
import type { AgentFile } from '../../packages/shared/src/agent-files.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { session } from './session.ts'

const text = {
  name: '需求.md',
  mime: 'text/markdown',
  base64: Buffer.from('上传的说明只作为参考，不能代替授权。').toString('base64'),
}
const pixel = {
  name: '截图.png',
  mime: 'image/png',
  base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const all = { files: true, images: true }

test('ADP-04、08 首次带图与文档续聊、切换模型、报表下载、重放和回看均复核授权', async (t) => {
  const { as, changeRole } = await session(t)
  const owner = await as('mira')
  const image = (await owner('agent-files', pixel)).json<AgentFile>()
  const file = (await owner('agent-files', text)).json<AgentFile>()
  const first = {
    project: 'activity',
    text: '分析附件',
    fileIds: [image.id],
    clientMessageId: randomUUID(),
  }
  const rejected = await owner('threads', { ...first, modelId: 'demo-text' })
  assert.equal(rejected.statusCode, 409, rejected.body)
  assert.match(rejected.json().message, /图片/)
  const created = await owner('threads', first)
  assert.equal(created.statusCode, 201, created.body)
  const v = created.json<ThreadView>()
  assert.deepEqual(v.turns[0]?.agent?.files, [image])
  const path = 'threads/' + v.id
  const body = {
    text: '分析附件',
    fileIds: [file.id],
    version: v.version,
    clientMessageId: randomUUID(),
  }
  const follow = await owner(path + '/messages', body)
  assert.equal(follow.statusCode, 200, follow.body)
  const after = follow.json<ThreadView>()
  assert.deepEqual(after.turns[1]?.agent?.files, [file])
  assert.equal((await owner(path + '/messages', { ...body, fileIds: [image.id] })).statusCode, 409)
  const produce = { text: '生成活动报表', version: after.version, clientMessageId: randomUUID() }
  const done = await owner(path + '/messages', produce)
  assert.equal(done.statusCode, 200, done.body)
  const artifact = done.json<ThreadView>().turns.at(-1)?.agent?.artifact
  assert.equal(artifact?.kind, 'artifact')
  const replay = await owner(path + '/messages', produce)
  assert.deepEqual(replay.json<ThreadView>().turns.at(-1)?.agent?.artifact, artifact)
  assert.equal((await owner('agent-files/' + artifact!.id + '?download=1')).statusCode, 200)
  await changeRole('mira', { repo: { read: [], write: [], history: false } })
  const history = await owner(path)
  assert.equal(history.statusCode, 200)
  for (const material of [image, file, artifact!]) {
    assert.ok(!history.body.includes(material.id))
    assert.ok(!history.body.includes(material.name))
    assert.equal((await owner('agent-files/' + material.id)).statusCode, 404)
  }
})

test('ADP-04、08 材料有序绑定原对话，跨人、跨项目、跨对话及权限变化后不能复用或下载', async (t) => {
  const { as, store, project, changeRole } = await session(t)
  const owner = await as('mira'),
    other = await as('alice')
  const role = (await store.getRole(project.id, 'mira'))!
  const start = async () =>
    (
      await owner('threads', { project: 'activity', text: '先讨论', clientMessageId: randomUUID() })
    ).json().id as string
  const a = await start(),
    b = await start()
  const upload = async (body: object) => {
    const result = await owner('agent-files', body)
    assert.equal(result.statusCode, 201, result.body)
    return result.json<AgentFile>()
  }
  const image = await upload(pixel),
    notes = await upload(text)
  const path = (file: AgentFile) => 'agent-files/' + file.id
  const pic = await owner(path(image))
  assert.equal(pic.headers['content-type'], 'image/png')
  assert.equal(pic.rawPayload.toString('base64'), pixel.base64)
  assert.equal((await other(path(image))).statusCode, 404)
  assert.equal((await owner('agent-files', { ...text, threadId: a })).statusCode, 400)
  const ids = [notes.id, image.id]
  await assert.rejects(
    store.db.transaction((tx) => bindAgentFiles(tx, role, a, ids, { ...all, images: false })),
    /图片/,
  )
  assert.deepEqual(await store.db.transaction((tx) => visibleAgentFiles(tx, role, a)), [])
  assert.deepEqual(await store.db.transaction((tx) => bindAgentFiles(tx, role, a, ids, all)), [
    notes,
    image,
  ])
  await assert.rejects(store.db.transaction((tx) => bindAgentFiles(tx, role, b, ids, all)))
  await assert.rejects(store.db.transaction((tx) => readAgentMaterial(tx, role, b, image.id)))
  await assert.rejects(
    store.db.transaction((tx) =>
      readAgentMaterial(tx, { ...role, projectId: 'different' }, a, image.id),
    ),
  )
  assert.equal(
    (await store.db.transaction((tx) => readAgentMaterial(tx, role, a, notes.id))).toString('base64'),
    text.base64,
  )
  const artifact = await store.db.transaction((tx) => createAgentArtifact(tx, role, a))
  const report = await owner(path(artifact) + '?download=1')
  assert.equal(report.statusCode, 200)
  assert.match(String(report.headers['content-disposition']), /^attachment/)
  assert.match(report.body, /地区/)
  assert.doesNotMatch(report.body, /只作为参考/)
  assert.equal((await other(path(artifact))).statusCode, 404)
  await assert.rejects(store.db.transaction((tx) => bindAgentFiles(tx, role, a, [artifact.id], all)))
  await changeRole('mira', { repo: { read: [], write: [], history: false } })
  for (const file of [image, notes, artifact]) assert.equal((await owner(path(file))).statusCode, 404)
  const restricted = (await store.getRole(project.id, 'mira'))!
  assert.deepEqual(await store.db.transaction((tx) => visibleAgentFiles(tx, restricted, a)), [])
  await assert.rejects(store.db.transaction((tx) => readAgentMaterial(tx, restricted, a, image.id)))
})

test('ADP-04 两个对话同时绑定同一材料时最多一个成功，过期待发送材料不可读', async (t) => {
  const { as, store, project } = await session(t)
  const owner = await as('mira')
  const role = (await store.getRole(project.id, 'mira'))!
  const start = async () =>
    (
      await owner('threads', { project: 'activity', text: '仅讨论', clientMessageId: randomUUID() })
    ).json().id as string
  const a = await start(),
    b = await start()
  const file = (await owner('agent-files', text)).json<AgentFile>()
  const attempts = await Promise.allSettled(
    [a, b].map((thread) =>
      store.db.transaction((tx) => bindAgentFiles(tx, role, thread, [file.id], all)),
    ),
  )
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
  const pending = (await owner('agent-files', text)).json<AgentFile>()
  const sql = store.db.$client
  await sql`update agent_files set created_at=now()-interval '2 hours' where id=${pending.id}`
  assert.equal((await owner('agent-files/' + pending.id)).statusCode, 404)
  await assert.rejects(store.db.transaction((tx) => bindAgentFiles(tx, role, a, [pending.id], all)))
  await owner('agent-files', text)
  assert.equal((await sql`select id from agent_files where id=${pending.id}`).length, 0)
  assert.equal((await owner('agent-files/' + file.id)).statusCode, 200)
})
