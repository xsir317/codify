import assert from 'node:assert/strict'
import test from 'node:test'
import { preview } from '../apps/control-plane/src/artifacts.ts'
import { checkSetupPatch } from '../apps/control-plane/src/setup-check.ts'
import { activeSetup } from '../packages/shared/src/project-setup.ts'
import type { Change } from '../packages/shared/src/artifacts.ts'
import {
  openCodeInitialPage,
  openCodePagePath,
  parseOpenCodePage,
  validateOpenCodeEdit,
} from '../packages/shared/src/opencode-page.ts'

const original = '<main><h1>冬日活动</h1><button>查看库存</button></main>\n'
const next = original.replace('查看库存', '查询现货')
const revised = next.replace('冬日活动', '新年活动 2027')
const path = 'activity/page/index.html'
const content = (text: string) => ({ mode: '100644' as const, text })
const change = (text: string): Change => ({ path, before: content(original), after: content(text) })

test('ADP-09 静态活动页预览和环境复查使用实际标题与按钮，不接受脚本、模板、属性或实体', () => {
  const ci = { ...activeSetup({}).config, test: 'npm run test:ci' as const }
  const verify = (text: string) =>
    checkSetupPatch(ci, { changes: [change(text)], exitCode: 0, untested: [] })
  assert.deepEqual(preview([change(revised)]), {
    title: '新年活动 2027',
    buttonLabel: '查询现货',
    accent: false,
  })
  assert.equal(verify(revised), undefined)
  assert.equal(verify(original), undefined)
  for (const html of [
    original.replace('查看库存', ''),
    original.replace('查看库存', '{{stockButton}}'),
    original.replace('查看库存', '库存&nbsp;数量'),
    original.replace('button>', 'button onclick="run()">'),
    original.replace('冬日活动', '<img src="x">'),
    original.replace('冬日活动', 'a'.repeat(41)),
    original.replace('冬日活动', '\u202e新年活动'),
    original.replace('冬日活动', '   '),
    original + '<script>alert(1)</script>',
  ]) {
    assert.equal(preview([change(html)]), null)
    assert.match(verify(html)!, /页面/)
  }
})

test('ADP-09 每轮仅允许在原页面标题、按钮中更改一项，逐版保留原结构与结尾', () => {
  assert.equal(openCodeInitialPage, original)
  assert.equal(openCodePagePath, path)
  assert.deepEqual(parseOpenCodePage(revised), { title: '新年活动 2027', buttonLabel: '查询现货' })
  validateOpenCodeEdit({ before: original, after: next })
  validateOpenCodeEdit({ before: next, after: revised })
  for (const after of [
    revised,
    original,
    next.trim(),
    next + '\n',
    next.replace('查询现货', '查询现货 '),
    next.replace('查询现货', '字'.repeat(25)),
  ]) {
    assert.throws(() => validateOpenCodeEdit({ before: original, after }))
  }
  const extra = { before: original, after: next, path: 'elsewhere' }
  assert.throws(() => validateOpenCodeEdit(extra))
})
