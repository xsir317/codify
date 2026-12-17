import { execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Terminal = ReturnType<typeof developmentTerminal>

// Only the sandbox's own adapter chooses argv. No web request or job field is
// interpreted as a terminal command. Every command spends the same job budget.
export function developmentTerminal(dir: string, until: number) {
  const cache = join(dir, 'cache')
  const deadline = Math.min(Date.now() + 30000, until)
  const active = () =>
    Number.isFinite(deadline) &&
    Date.now() < deadline &&
    existsSync(join(dir, 'job.json')) &&
    !existsSync(join(dir, 'stop'))

  function writeTest(source: string) {
    if (!active()) return
    const path = join(cache, 'agent.test.mjs')
    writeFileSync(path, source, { flag: 'wx', mode: 0o600 })
    return path
  }
  async function node(...args: string[]): Promise<{ exitCode: number | null; stdout: string }> {
    const stopped = { exitCode: null, stdout: '' }
    if (!active()) return stopped
    // Node 22.14 needs the explicit TypeScript flag to load the fixture helper.
    // Never forward the parent's other flags or NODE_OPTIONS.
    if (process.execArgv.includes('--experimental-strip-types'))
      args.unshift('--experimental-strip-types')
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        args,
        {
          cwd: join(dir, 'work'),
          encoding: 'utf8',
          maxBuffer: 65536,
          timeout: Math.max(1, deadline - Date.now()),
          killSignal: 'SIGKILL',
          windowsHide: true,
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
          if (!active() || (error && typeof error.code !== 'number')) resolve(stopped)
          else resolve({ exitCode: error ? Number(error.code) : 0, stdout })
        },
      )
      const monitor = setInterval(() => {
        if (!active()) child.kill('SIGKILL')
      }, 50)
    })
  }
  return { node, writeTest }
}
