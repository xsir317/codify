import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const work = JSON.parse(process.argv[2]!)
const html = readFileSync('activity/page/index.html', 'utf8')
const style = readFileSync('activity/page/style.css', 'utf8')
assert.match(html, /<button>查看库存<\/button>/)
assert.match(html, /<h1>.+<\/h1>/)
assert.match(style, /button\s*\{[^}]*color:/)
if (work.kind === 'style') assert.match(style, /background: #5046df/)
if (work.kind === 'copy') assert.match(html, /冬日限时特惠/)
if (work.kind === 'price')
  assert.equal(readFileSync('pricing/discount.mjs', 'utf8').trim(), 'export const discount = 0.75')
// An actual temporary output, deliberately outside the checked tree.
writeFileSync(join(process.env.TMPDIR!, 'test-cache'), 'ok')
