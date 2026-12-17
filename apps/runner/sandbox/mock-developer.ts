import type { Terminal } from './terminal.ts'

// The sample developer writes a separate test for three concurrent clicks and
// a failed request. The project's two-click probe and regression remain mandatory.
export async function debugClicks(terminal: Terminal, edit: () => Promise<boolean>) {
  const result = { red: false, green: false, regression: false }
  const inventory = new URL('./test-inventory.ts', import.meta.url).href
  const test = terminal.writeTest(`import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withTestInventory } from ${JSON.stringify(inventory)}

assert.match(readFileSync('activity/page/index.html', 'utf8'), /<button>查看库存<\\/button>/)
const handler = resolve('activity/page/click.mjs')
const bind = existsSync(handler) ? (await import(pathToFileURL(handler))).stockClick : request => request
await withTestInventory(async inventory => {
  if (process.argv[2] === 'retry') {
    const click = bind(async () => {
      const calls = inventory.request()
      if (calls === 1) throw new Error('temporary')
      return calls
    })
    await assert.rejects(click(), /temporary/)
    assert.equal(await click(), 2)
    console.log('retry=ok')
  } else {
    const click = bind(async () => inventory.request())
    const results = await Promise.all([click(), click(), click()])
    console.log('requests=' + inventory.count())
    assert.deepEqual(results, [1, 1, 1])
  }
})
`)
  if (!test) return result
  const red = await terminal.node(test)
  result.red = red.exitCode === 1 && red.stdout === 'requests=3\n'
  if (!result.red || !(await edit())) return result
  const syntax = await terminal.node('--check', 'activity/page/click.mjs')
  if (syntax.exitCode !== 0) return result
  const green = await terminal.node(test)
  result.green = green.exitCode === 0 && green.stdout === 'requests=1\n'
  if (!result.green) return result
  const retry = await terminal.node(test, 'retry')
  result.regression = retry.exitCode === 0 && retry.stdout === 'retry=ok\n'
  return result
}
