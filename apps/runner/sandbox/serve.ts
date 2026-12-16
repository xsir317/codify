import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const base = '/exchange'

async function execute(dir: string, entry: 'worker' | 'check', work: unknown, until: number) {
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
  const agent = await execute(dir, 'worker', work, until)
  if (!existsSync(request)) return
  let result = 'null'
  if (agent.exitCode === 0 && !existsSync(join(dir, 'stop'))) {
    if (work.kind === 'diagnose') result = agent.stdout
    else {
      writeFileSync(join(cache, 'checking'), '1', { flag: 'wx' })
      const check = await execute(dir, 'check', work, until)
      result = JSON.stringify({ exitCode: check.exitCode })
    }
  }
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
