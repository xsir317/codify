import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { debugClicks } from './mock-developer.ts'
import { developmentTerminal, type Terminal } from './terminal.ts'

const base = '/exchange'

function execute(terminal: Terminal, entry: 'worker' | 'check' | 'double-click', work: unknown) {
  const executable = fileURLToPath(new URL('./' + entry + '.ts', import.meta.url))
  return terminal.node(executable, JSON.stringify(work))
}

async function probe(terminal: Terminal) {
  const { exitCode, stdout } = await execute(terminal, 'double-click', {})
  // An exception also exits 1. Only the completed probe reports a request count.
  const requests = stdout === 'requests=2\n' ? 2 : stdout === 'requests=1\n' ? 1 : undefined
  return { exitCode, requests }
}

async function perform(dir: string, work: { kind: string }, terminal: Terminal) {
  if (work.kind === 'diagnose') {
    const agent = await execute(terminal, 'worker', work)
    return agent.exitCode === 0 ? agent.stdout : 'null'
  }
  async function edit() {
    const agent = await execute(terminal, 'worker', work)
    if (agent.exitCode !== 0) return false
    writeFileSync(join(dir, 'cache', 'checking'), '1', { flag: 'wx' })
    return true
  }
  const reproduce = work.kind === 'dedupe' && !existsSync(join(dir, 'work/activity/page/click.mjs'))
  const red = reproduce ? await probe(terminal) : undefined
  if (red && (red.exitCode !== 1 || red.requests !== 2)) return JSON.stringify({ red, exitCode: null })
  const agentTest = reproduce ? await debugClicks(terminal, edit) : undefined
  if (agentTest && !agentTest.regression) return JSON.stringify({ red, agentTest, exitCode: null })
  if (!agentTest && !(await edit())) return 'null'
  // Never use the developer's own result as a substitute for project checks.
  const green = reproduce ? await probe(terminal) : undefined
  if (green && (green.exitCode !== 0 || green.requests !== 1))
    return JSON.stringify({ red, green, agentTest, exitCode: null })
  const check = await execute(terminal, 'check', work)
  return JSON.stringify({ red, green, agentTest, exitCode: check.exitCode })
}

async function run(dir: string) {
  const request = join(dir, 'job.json')
  const cache = join(dir, 'cache')
  const output = join(cache, 'result.json')
  if (!existsSync(request) || existsSync(output)) return
  const { work, until, checkOnly } = JSON.parse(readFileSync(request, 'utf8'))
  if (existsSync(join(dir, 'stop'))) {
    writeFileSync(output, 'null', { flag: 'wx' })
    return
  }
  // A main update rechecks the merged tree without asking the worker to re-edit it.
  const terminal = developmentTerminal(dir, until)
  const result = checkOnly
    ? JSON.stringify({ exitCode: (await execute(terminal, 'check', work)).exitCode })
    : await perform(dir, work, terminal)
  if (!existsSync(request)) return
  writeFileSync(output + '.tmp', result, { flag: 'wx' })
  renameSync(output + '.tmp', output)
}

for (;;) {
  for (const id of readdirSync(base)) {
    if (!/^[a-f0-9-]{36}$/.test(id)) continue
    try {
      await run(join(base, id))
    } catch {
      // A cancelled attempt can disappear while the worker is exiting.
      if (existsSync(join(base, id, 'job.json'))) console.error('Sandbox result unavailable')
    }
  }
  await delay(50)
}
