import assert from 'node:assert/strict'
import test from 'node:test'
import { interpret } from '../apps/control-plane/src/chat-input.ts'
import { demoRoles, scopeFor } from '../apps/control-plane/src/roles.ts'
import { checkedDelta, type Target } from '../packages/shared/src/dispatch.ts'
import { digest } from '../packages/shared/src/sign.ts'

test('明确同步与只读查看分开，转述和复合指令不执行同步', () => {
  for (const text of [
    '查看主干变化',
    '看看 main 最近有什么变化。',
    'main 最近改了什么，导出依赖加好了吗？',
  ])
    assert.equal(interpret(text).main, 'inspect', text)
  for (const text of [
    '同步主干',
    '同步最新 main，保留我改的页面',
    '帮我 rebase 一下 main。',
    '拉一下最新代码，继续开发',
  ])
    assert.equal(interpret(text).main, 'sync', text)
  for (const text of ['他说同步主干', '同步主干会怎样？', '先不要 rebase', '同步主干然后上线', '改主干'])
    assert.equal(interpret(text).main, undefined, text)
})

test('同步检查只能原样验证合并结果，不能捎带本轮额外改动', () => {
  const work = { kind: 'style' } as const
  const scope = scopeFor(demoRoles.mira, work)
  const file = (text: string) => ({ mode: '100644' as const, text })
  const changes = [{ path: 'activity/page/style.css', before: file('old'), after: file('merged') }]
  const target = {
    threadId: 't',
    syncFrom: 'a'.repeat(40),
    baseCommitSha: 'b'.repeat(40),
    parentCandidate: { id: 'v1', digest: digest(changes) },
  } as Target
  assert.deepEqual(checkedDelta(target, work, scope, changes, changes), [])
  assert.throws(() =>
    checkedDelta(target, work, scope, [{ ...changes[0]!, after: file('other') }], changes),
  )
  assert.throws(() =>
    checkedDelta({ ...target, syncFrom: target.baseCommitSha }, work, scope, changes, changes),
  )
  assert.throws(() => checkedDelta({ ...target, parentCandidate: undefined }, work, scope, changes))
})
