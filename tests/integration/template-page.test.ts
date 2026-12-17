import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ThreadView } from '../../packages/shared/src/threads.ts'
import { textGit } from '../../apps/runner/src/git.ts'
import { resolveMain } from '../../apps/runner/src/sample-remote.ts'
import { session } from './session.ts'
import { mainWriter } from '../main-writer.ts'

test('CFG-01 同一项目直接修改 HTML、主干切换模板后从源文件重新生成、验证提测', async (t) => {
  const { run, as, runner, project } = await session(t)
  const call = await as('mira')
  const start = async (text: string) => {
    const response = await call('threads', { project: 'activity', text, clientMessageId: randomUUID() })
    assert.equal(response.statusCode, 201, response.body)
    return 'threads/' + response.json().id
  }
  const direct = await start('修改活动文案')
  await run()
  const html = 'activity/page/index.html'
  const source = 'activity/page/index.template.html'
  const plain = (await call(direct)).json<ThreadView>().candidates[0]!
  assert.deepEqual(
    plain.patch?.changes.map((c) => c.path),
    [html],
  )
  resolveMain(runner, project.id)
  const advance = mainWriter(runner)
  const writer = join(runner.state, 'maintainer')
  const original = readFileSync(join(writer, html), 'utf8')
  writeFileSync(join(writer, source), original.replace('<button>查看库存</button>', '{{stockButton}}'))
  textGit(writer, 'add', '--', source)
  const head = advance('button { color: #334155; }\n')
  const legacy = await start('同步主干')
  const current = (await call(legacy)).json<ThreadView>()
  const update = await call(legacy + '/messages', {
    text: '修改活动文案',
    clientMessageId: randomUUID(),
    version: current.version,
  })
  assert.equal(update.statusCode, 200, update.body)
  await run()
  const after = (await call(legacy)).json<ThreadView>()
  assert.equal(after.runs.at(-1)?.baseCommitSha, head)
  const draft = after.candidates.at(-1)
  assert.ok(draft?.patch, JSON.stringify(after.turns))
  assert.deepEqual(draft.patch.changes.map((c) => c.path).sort(), [html, source])
  assert.equal(draft.preview?.title, '冬日限时特惠')
  const plan = (await call(legacy + '/releases')).json()
  assert.ok(plan.actions.DEPLOY_TEST.binding)
})
