import assert from 'node:assert/strict'
import test from 'node:test'
import { checkedDelta, validateParent, type Target } from '../packages/shared/src/dispatch.ts'
import type { Change } from '../packages/shared/src/artifacts.ts'
import { digest } from '../packages/shared/src/sign.ts'
import { preview } from '../apps/control-plane/src/artifacts.ts'
import { demoRoles, scopeFor } from '../apps/control-plane/src/roles.ts'

const work = { kind: 'copy' } as const
const scope = scopeFor(demoRoles.mira, work)
const content = (title: string, template = false) => ({
  mode: '100644' as const,
  text:
    '<main><h1>' +
    title +
    '</h1>' +
    (template ? '{{stockButton}}' : '<button>查看库存</button>') +
    '</main>\n',
})
const page: Change = {
  path: 'activity/page/index.html',
  before: content('冬日活动'),
  after: content('冬日限时特惠'),
}
const source: Change = {
  path: 'activity/page/index.template.html',
  before: content('冬日活动', true),
  after: content('冬日限时特惠', true),
}
const target = { threadId: 't', baseCommitSha: 'b'.repeat(40) } as Target
const parent = (changes: Change[]) => ({
  ...target,
  parentCandidate: { id: 'parent', digest: digest(changes) },
})
test('CFG-01 直接页面保留单文件授权，模板页只能按现有模板和生成结果一起变更', () => {
  assert.deepEqual(checkedDelta(target, work, scope, [page]), [page])
  assert.deepEqual(checkedDelta(target, work, scope, [page, source]), [page, source])
  validateParent(parent([page, source]), work, scope, [page, source])
  assert.throws(() => checkedDelta(target, work, scope, [source]))
  assert.throws(() => checkedDelta(target, work, scope, [page, { ...source, before: null }]))
  assert.throws(() =>
    checkedDelta(target, work, scope, [page, { ...source, after: content('其他内容', true) }]),
  )
  assert.throws(() => checkedDelta(target, { kind: 'style' }, scope, [page, source]))
})
test('CFG-01 匹配的模板按实际生成页面预览，模板单独出现时不展示', () => {
  const previewPage = { ...page, after: content('冬日限时特惠') }
  assert.equal(preview([previewPage, source])?.title, '冬日限时特惠')
  assert.equal(preview([source]), null)
  assert.equal(preview([page, { ...source, after: content('不同的标题', true) }]), null)
})
test('CFG-01 同步和续改时生成结果与父版模板不符要拒绝，即使摘要匹配', () => {
  const current = [source, page]
  const stale = [source, { ...page, after: content('冲突内容') }]
  const syncFrom = 'a'.repeat(40)
  assert.deepEqual(checkedDelta({ ...parent(current), syncFrom }, work, scope, current, current), [])
  assert.throws(() => checkedDelta({ ...parent(stale), syncFrom }, work, scope, stale, stale))
  assert.throws(() => checkedDelta(parent(current), work, scope, [page], current))
})
