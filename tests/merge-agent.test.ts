import assert from 'node:assert/strict'
import test from 'node:test'
import { describeConflict, resolveSimple } from '../apps/runner/src/merge-agent.ts'

test('人工选择只决定冲突的属性，其他独立属性全部保留', () => {
  const args = [
    'activity/page/style.css',
    'button { color: black; }',
    'button { color: white; padding: 8px; }',
    'button { color: red; margin: 9px; }',
  ] as const
  assert.equal(resolveSimple(...args), undefined)
  assert.equal(resolveSimple(...args, 'main'), 'button { color: red; padding: 8px; margin: 9px; }')
  assert.equal(resolveSimple(...args, 'ours'), 'button { color: white; padding: 8px; margin: 9px; }')
})

const html = 'activity/page/index.html'
const css = 'activity/page/style.css'
const page = '<main><h1>冬日活动</h1><button>查看库存</button></main>\n'
const time = '<p>上次更新时间 <time data-stock-time>--:--</time></p>'
const timed = page.replace('</main>', time + '</main>')
const style = 'button { color: #334155; }\n'
const styled =
  'button { color: white; background: #5046df; border: 0; border-radius: 8px; padding: 10px 16px; }\n'
const stock = 'activity/stock.mjs'
const audience = 'activity/audience.json'
const price = 'pricing/discount.mjs'

test('SYNC-03 同一行的独立子元素、按钮属性和样例时间可合并，保留双方改动', () => {
  const title = page.replace('冬日活动', '迎春活动')
  assert.equal(resolveSimple(html, page, timed, title), timed.replace('冬日活动', '迎春活动'))
  const button = page.replace('<button>', '<button class="primary">')
  assert.equal(resolveSimple(html, page, title, button), button.replace('冬日活动', '迎春活动'))
  const modified = timed.replace('上次更新时间', '上次获取库存')
  assert.equal(
    resolveSimple(html, timed, timed.replace('冬日活动', '迎春活动'), modified),
    modified.replace('冬日活动', '迎春活动'),
  )
})

test('SYNC-03 合并同一选择器中独立的样式属性，保留移动端规则', () => {
  const compact = '@media (max-width: 420px) { main { padding: 8px; } button { width: 100%; } }\n'
  const main = style.replace(' }', ' font-size: 16px; }')
  assert.equal(resolveSimple(css, style, styled, main), styled.replace(' }', ' font-size: 16px; }'))
  assert.equal(
    resolveSimple(css, style + compact, styled + compact, main + compact),
    styled.replace(' }', ' font-size: 16px; }') + compact,
  )
})

test('SYNC-04 不裁决同一元素、同一属性、业务规则或不认识的结构', () => {
  const title = page.replace('冬日活动', '迎春活动')
  assert.equal(resolveSimple(html, page, title, page.replace('冬日活动', '冬日限时特惠')), undefined)
  assert.equal(
    resolveSimple(html, page, title, page.replace('<button>', '<button onclick="unsafe()">')),
    undefined,
  )
  assert.equal(
    resolveSimple(html, page, title, page.replace('</main>', '<script></script></main>')),
    undefined,
  )
  for (const value of ['color: red;', 'color: red; color: blue;', 'padding-left: 3px;', 'all: unset;'])
    assert.equal(resolveSimple(css, style, styled, style.replace(' }', ' ' + value + ' }')), undefined)
  assert.equal(resolveSimple(css, style, styled, 'button { color: red; }\n'), undefined)
  for (const path of [stock, price, audience, 'another/index.html'])
    assert.equal(resolveSimple(path, page, title, timed), undefined)
})

test('SYNC-04 双方业务选择同时展示可信数值和含义', () => {
  const requests =
    'export function showStock(request, schedule) {\n  request()\n  schedule(request, 15000)\n}\n'
  const cache =
    'export function showStock(request, schedule) {\n  let cached\n  const refresh = () => { cached = request() }\n  refresh()\n  schedule(refresh, 60000)\n  return () => cached\n}\n'
  const local = 'export function showStock(current, schedule) {\n  schedule(() => current, 1000)\n}\n'
  const changes = describeConflict(stock, '', cache, requests)
  assert.match(changes.ours, /60 秒.*缓存/)
  assert.match(changes.main, /15 秒.*请求/)
  assert.match(describeConflict(stock, '', local, requests).ours, /本地/)
  const regions = describeConflict(audience, '', '{"regions":["*"]}', '{"regions":["NZ","PT"]}')
  assert.match(regions.ours, /全球/)
  assert.match(regions.main, /新西兰.*葡萄牙/)
  const prices = describeConflict(
    price,
    '',
    'export const discount = 0.75\n',
    'export const discount = 0.85\n',
  )
  assert.match(prices.ours, /75%/)
  assert.match(prices.main, /85%/)
  const colors = describeConflict(css, style, styled, 'button { color: red; }\n')
  assert.match(colors.ours, /白色/)
  assert.match(colors.main, /红色/)
})

test('冲突描述只输出样本允许的内容，不能把代码、日志、未知文字带进对话', () => {
  for (const [path, source] of [
    [stock, '// schedule(request, 3000)\nsecret'],
    [audience, '{"regions":["secret"]}'],
    [price, 'export const discount = 0.75\nsecret'],
    [css, 'button { color: secret; }'],
    [html, page.replace('冬日活动', 'secret')],
    ['unknown', 'secret'],
  ] as const) {
    const summary = describeConflict(path, '', source, source)
    assert.match(summary.ours, /核对/)
    assert.doesNotMatch(JSON.stringify(summary), /secret|3000|75%|button|schedule|discount/i)
  }
})
