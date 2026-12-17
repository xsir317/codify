import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const work = JSON.parse(process.argv[2]!)
const html = readFileSync('activity/page/index.html', 'utf8')
const template = 'activity/page/index.template.html'
if (existsSync(template)) {
  const source = readFileSync(template, 'utf8')
  assert.equal(source.split('{{stockButton}}').length, 2)
  assert.equal(html, source.replace('{{stockButton}}', '<button>查看库存</button>'))
}
const style = readFileSync('activity/page/style.css', 'utf8')
if (work.kind === 'copy' && work.openCode) {
  const { title, buttonLabel } = work.openCode
  assert.equal(existsSync(template), false)
  assert.match(title, /^[^<>&\r\n]{1,40}$/u)
  assert.match(buttonLabel, /^[^<>&\r\n]{1,24}$/u)
  assert.equal(html, '<main><h1>' + title + '</h1><button>' + buttonLabel + '</button></main>\n')
} else {
  assert.match(html, /<button>查看库存<\/button>/)
  if (work.kind === 'copy') assert.match(html, /冬日限时特惠/)
}
assert.match(html, /<h1>.+<\/h1>/)
assert.match(style, /button\s*\{[^}]*color:/)
if (work.kind === 'style') assert.match(style, /background: #5046df/)
if (work.kind === 'timestamp' || work.kind === 'label')
  assert.match(html, /(上次更新时间|上次获取库存) <time data-stock-time>--:--<\/time>/)
if (work.kind === 'label') assert.match(html, /上次获取库存/)
if (work.kind === 'compact')
  assert.match(style, /@media \(max-width: 420px\).*button \{ width: 100%; \}/)
if (work.kind === 'price')
  assert.equal(readFileSync('pricing/discount.mjs', 'utf8').trim(), 'export const discount = 0.75')
// Import only inside the unprivileged, networkless test process.
if (work.kind === 'dedupe' || existsSync('activity/page/click.mjs')) {
  const { stockClick } = await import(pathToFileURL(join(process.cwd(), 'activity/page/click.mjs')).href)
  let calls = 0
  const click = stockClick(async () => {
    if (++calls === 2) throw new Error('模拟请求失败')
    return calls
  })
  assert.deepEqual(await Promise.all([click(), click()]), [1, 1])
  await assert.rejects(click(), /模拟请求失败/)
  assert.equal(await click(), 3)
}
if (work.kind === 'compat') {
  const { label } = await import(pathToFileURL(join(process.cwd(), 'activity/stock-label.mjs')).href)
  assert.equal(label({ available: 13 }), 13)
}
if (['global', 'regional', 'poll', 'realtime', 'local', 'cache'].includes(work.kind)) {
  const { showStock } = await import(pathToFileURL(join(process.cwd(), 'activity/stock.mjs')).href)
  const regions = JSON.parse(readFileSync('activity/audience.json', 'utf8')).regions
  assert.deepEqual(regions, work.kind === 'regional' ? ['NZ', 'PT'] : ['*'])
  let calls = 0
  let tick: () => unknown = () => assert.fail('没有登记刷新')
  let interval = 0
  const read = showStock(work.kind === 'local' ? 42 : () => ++calls, (fn: () => unknown, ms: number) => {
    tick = fn
    interval = ms
  })
  assert.equal(interval, work.kind === 'cache' ? 60000 : 1000)
  if (work.kind === 'local') assert.equal(tick(), 42)
  else {
    assert.equal(calls, 1)
    if (work.kind === 'cache') {
      assert.equal(read(), 1)
      assert.equal(read(), 1)
      assert.equal(calls, 1)
    }
    tick()
    assert.equal(calls, 2)
  }
}
// An actual temporary output, deliberately outside the checked tree.
writeFileSync(join(process.env.TMPDIR!, 'test-cache'), 'ok')
