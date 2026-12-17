import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { ReleaseView } from '../../packages/shared/src/releases.ts'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { session } from './session.ts'

test('DEV-02、03 读权限按项目独立授予和撤销，重连、消息重放和共享测试环境替换均不保留旧结论', async (t) => {
  const { project, as, run } = await session(t)
  const manager = await as('alice')
  const member = await as('lin')
  const admin = 'admin/projects/' + project.id + '/test-data'
  const grant = { actorId: 'lin', enabled: true, revision: 0 }
  assert.equal((await member(admin, grant)).statusCode, 403)
  assert.equal((await manager('admin/projects/other/test-data', grant)).statusCode, 403)
  assert.equal((await manager(admin, { ...grant, write: true })).statusCode, 400)
  const text = '排查测试账号活动资格'
  const query = { project: 'activity', text, clientMessageId: randomUUID() }
  const first = (await member('threads', query)).json<ThreadView>()
  const path = 'threads/' + first.id
  const read = async () => (await member(path)).json<ThreadView>()
  const ask = async (text: string) => {
    const res = await member(path + '/messages', {
      text,
      clientMessageId: randomUUID(),
      version: (await read()).version,
    })
    assert.equal(res.statusCode, 200, res.body)
    return res.json<ThreadView>().turns.at(-1)!.answer
  }
  assert.match(first.turns[0]!.answer, /只读权限/)
  assert.equal((await manager(admin, grant)).statusCode, 200)
  assert.equal((await manager(admin, { ...grant, enabled: false })).statusCode, 409)
  assert.match(await ask(text), /尚未提测.*JP/)
  await ask('修改按钮样式')
  await run()
  const release = async () => {
    const url = path + '/releases'
    const state = (await member(url)).json<ReleaseView>()
    const res = await member(url, { action: 'DEPLOY_TEST', binding: state.actions.DEPLOY_TEST.binding })
    assert.equal(res.statusCode, 200, res.body)
  }
  await release()
  assert.doesNotMatch(JSON.stringify((await read()).turns), /JP/)
  assert.match(await ask(text), /V1.*JP/)
  await ask('修改活动文案')
  await run()
  assert.match(await ask(text), /V1.*JP/)
  await release()
  assert.doesNotMatch(JSON.stringify((await read()).turns), /JP/)
  assert.match(await ask(text), /V2.*JP/)
  assert.equal((await manager(admin, { ...grant, enabled: false, revision: 1 })).statusCode, 200)
  const reopened = await as('lin')
  assert.doesNotMatch((await reopened(path)).body, /JP/)
  assert.doesNotMatch((await reopened('threads', query)).body, /JP/)
  assert.match(await ask(text), /只读权限/)
  assert.equal((await manager(admin, { ...grant, revision: 2 })).statusCode, 200)
  assert.doesNotMatch(JSON.stringify((await read()).turns), /JP/)
  assert.match(await ask(text), /V2.*JP/)
})
