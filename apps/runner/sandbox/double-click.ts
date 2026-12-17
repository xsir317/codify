import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// The synthetic page's default binding forwards every click. The optional
// project handler runs in this isolated test process, never on the host.
assert.match(readFileSync('activity/page/index.html', 'utf8'), /<button>查看库存<\/button>/)
const file = join(process.cwd(), 'activity/page/click.mjs')
let calls = 0
const request = async () => ++calls
const click = existsSync(file) ? (await import(pathToFileURL(file).href)).stockClick(request) : request
await Promise.all([click(), click()])
console.log('requests=' + calls)
if (calls !== 1) process.exitCode = 1
