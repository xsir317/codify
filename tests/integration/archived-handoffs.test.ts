import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { HandoffItem } from '../../packages/shared/src/views.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { session } from './session.ts'

async function proposal(t: test.TestContext) {
  const env = await session(t)
  const sender = await env.as('lin'),
    recipient = await env.as('alice')
  const response = await sender('threads', {
    project: 'activity',
    text: '修改计价规则',
    clientMessageId: randomUUID(),
  })
  assert.equal(response.statusCode, 201, response.body)
  const thread = response.json<ThreadView>()
  const id = thread.runs[0]!.handoff!.id
  const path = 'threads/' + thread.id
  const actions = 'handoffs/' + id + '/actions'
  assert.equal((await sender(actions, { action: 'SEND', version: 1 })).statusCode, 200)
  const close = async () => {
    const { version } = (await sender(path)).json<ThreadView>()
    const result = await sender(path + '/close', { version })
    assert.equal(result.statusCode, 200, result.body)
    assert.equal(result.json<ThreadView>().status, 'CLOSED')
  }
  const accept = () => recipient(actions, { action: 'ACCEPT', version: 2, instruction: '核对定价样本' })
  const list = async (call: typeof sender) => (await call('handoffs')).json<HandoffItem[]>()[0]!
  return { ...env, sender, recipient, actions, path, list, close, accept, thread }
}

test('已发待接手的提案随对话转为只读，迟到的确认不会创建子任务', async (t) => {
  const { sender, recipient, close, accept, actions, list, node, store, project, thread } =
    await proposal(t)
  assert.ok(!(await list(recipient)).archived)
  await close()
  const item = await list(recipient)
  assert.equal(item.archived, true)
  assert.equal(item.status, 'SENT')
  assert.equal(item.threadId, undefined)
  assert.equal((await list(sender)).threadId, thread.id)
  assert.equal((await accept()).statusCode, 409)
  assert.equal(
    (
      await recipient(actions, {
        action: 'EXTERNAL',
        feedback: '迟到反馈',
        reference: 'OPS-355',
        version: 2,
      })
    ).statusCode,
    409,
  )
  assert.equal((await sender(actions, { action: 'WITHDRAW', version: 2 })).statusCode, 409)
  assert.equal((await store.list(project.id)).length, 1)
  assert.equal((await node.next()).type, 'idle')
})
test('关闭对话不会停止已被接手的独立工作，也不允许在只读交接产生新反馈或再次派单', async (t) => {
  const { sender, recipient, accept, close, actions, list, get, run, node, thread } = await proposal(t)
  const accepted = await accept()
  assert.equal(accepted.statusCode, 200, accepted.body)
  const childId = accepted.json().childId
  await close()
  assert.equal((await list(recipient)).childId, childId)
  assert.equal((await list(recipient)).archived, true)
  assert.equal((await get(childId)).status, 'QUEUED')
  await run()
  assert.equal((await get(childId)).status, 'READY')
  const own = await list(sender)
  assert.equal(own.status, 'ACCEPTED')
  assert.equal(own.progress, 'READY')
  assert.equal(own.childId, undefined)
  assert.equal((await sender('tasks/' + childId)).statusCode, 404)
  assert.equal(
    (await recipient(actions, { action: 'FINISH', feedback: '确认', version: 3 })).statusCode,
    409,
  )
  assert.equal((await get(thread.runs[0]!.id)).workflow.handoff?.status, 'ACCEPTED')
  assert.equal((await node.next()).type, 'idle')
})
