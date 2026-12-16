import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const base = '/exchange'
const executable = fileURLToPath(new URL('./worker.ts', import.meta.url))

async function run(dir: string) {
  const request = join(dir, 'job.json')
  const cache = join(dir, 'cache')
  const output = join(cache, 'result.json')
  if (!existsSync(request) || existsSync(output)) return
  const { work, until } = JSON.parse(readFileSync(request, 'utf8'))
  const timeout = Math.min(30_000, until - Date.now())
  if (!Number.isFinite(timeout) || timeout <= 0) return
  const result = await new Promise<string>((resolve) => {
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
        resolve(error ? 'null' : stdout)
      },
    )
    const monitor = setInterval(() => {
      if (!existsSync(request)) child.kill('SIGKILL')
    }, 50)
  })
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
