import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const base = '/exchange'

async function execute(
  dir: string,
  entry: 'worker' | 'check' | 'double-click',
  work: unknown,
  until: number,
) {
  const request = join(dir, 'job.json')
  const cache = join(dir, 'cache')
  const executable = fileURLToPath(new URL('./' + entry + '.ts', import.meta.url))
  const timeout = Math.min(30000, until - Date.now())
  if (!Number.isFinite(timeout) || timeout <= 0) return { exitCode: null, stdout: '' }
  return new Promise<{ exitCode: number | null; stdout: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [executable, JSON.stringify(work)],
      {
        cwd: join(dir, 'work'),
        encoding: 'utf8',
        maxBuffer: 65536,
        timeout,
        killSignal: 'SIGKILL',
        env: {
          PATH: process.env.PATH,
          HOME: cache,
          TMPDIR: cache,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      },
      (error, stdout) => {
        clearInterval(monitor)
        resolve({ exitCode: !error ? 0 : typeof error.code === 'number' ? error.code : null, stdout })
      },
    )
    const monitor = setInterval(() => {
      if (!existsSync(request) || existsSync(join(dir, 'stop'))) child.kill('SIGKILL')
    }, 50)
  })
}

async function probe(dir: string, until: number) {
  const { exitCode, stdout } = await execute(dir, 'double-click', {}, until)
  // An exception also exits 1. Only the completed probe reports a request count.
  const requests = stdout === 'requests=2\n' ? 2 : stdout === 'requests=1\n' ? 1 : undefined
  return { exitCode, requests }
}

async function perform(dir: string, work: { kind: string }, until: number) {
  const reproduce = work.kind === 'dedupe' && !existsSync(join(dir, 'work/activity/page/click.mjs'))
  const red = reproduce ? await probe(dir, until) : undefined
  if (red && (red.exitCode !== 1 || red.requests !== 2)) return JSON.stringify({ red, exitCode: null })
  if (existsSync(join(dir, 'stop'))) return 'null'
  const agent = await execute(dir, 'worker', work, until)
  if (agent.exitCode !== 0 || existsSync(join(dir, 'stop'))) return 'null'
  if (work.kind === 'diagnose') return agent.stdout
  writeFileSync(join(dir, 'cache', 'checking'), '1', { flag: 'wx' })
  const green = reproduce ? await probe(dir, until) : undefined
  if (green && (green.exitCode !== 0 || green.requests !== 1))
    return JSON.stringify({ red, green, exitCode: null })
  if (existsSync(join(dir, 'stop'))) return 'null'
  const check = await execute(dir, 'check', work, until)
  return JSON.stringify({ red, green, exitCode: check.exitCode })
}

async function run(dir: string) {
  const request = join(dir, 'job.json')
  const cache = join(dir, 'cache')
  const output = join(cache, 'result.json')
  if (!existsSync(request) || existsSync(output)) return
  const { work, until } = JSON.parse(readFileSync(request, 'utf8'))
  if (existsSync(join(dir, 'stop'))) {
    writeFileSync(output, 'null', { flag: 'wx' })
    return
  }
  const result = await perform(dir, work, until)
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
