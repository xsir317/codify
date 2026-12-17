import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { openCodeModel, type OpenCodeJob } from '../packages/shared/src/opencode.ts'
export type Invoke = (opts: {
  args: string[]
  cwd: string
  db: string
  signal: AbortSignal
}) => Promise<string>
export const nativeId = /^ses_[a-zA-Z0-9_-]{6,100}$/

// Avoid invoking a .cmd/.ps1 shim: a prompt is a single argument, never a shell command.
export function executable() {
  const override = process.env.CODIFY_OPENCODE_BIN
  if (override) {
    if (!isAbsolute(override) || (process.platform === 'win32' && !/\.exe$/i.test(override)))
      throw new Error('请指定 OpenCode 可执行文件的绝对路径。')
    return override
  }
  if (process.platform !== 'win32') return 'opencode'
  const bin = join(
    process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'),
    'npm',
    'node_modules',
    '@opencode',
    'cli',
    'bin',
    'opencode.exe',
  )
  return existsSync(bin) ? bin : 'opencode.exe'
}

export const invokeCli: Invoke = ({ cwd, args, db, signal }) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const child = spawn(executable(), args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, OPENCODE_DB: db },
    })
    const chunks: Buffer[] = []
    let length = 0
    const stop = () => {
      child.kill('SIGKILL')
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > 512 * 1024) stop()
      else chunks.push(chunk)
    })
    child.on('error', () => reject(new Error('OpenCode 未能启动。')))
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code === 0 && !signal.aborted && length <= 512 * 1024)
        resolve(Buffer.concat(chunks).toString('utf8'))
      else reject(new Error('未能确认 OpenCode 的完整回执。'))
    })
  })

export type TurnOutput = { state: 'complete'; sessionId: string; text: string; tools: string[] }
type CliOutcome = TurnOutput | { state: 'invalid' | 'unknown' | 'lost' | 'unavailable' }
export async function cliTurn(
  job: OpenCodeJob,
  text: string,
  command: (...args: string[]) => Promise<string>,
  beforePrompt: () => void,
): Promise<CliOutcome> {
  const { sessionId } = job
  // V2 --session may create an absent session. Always verify before CLI, even on fallback.
  if (sessionId) {
    const sessions = JSON.parse(await command('session', 'list', '--format', 'json', '--standalone'))
    if (!Array.isArray(sessions)) return { state: 'unavailable' }
    if (!sessions.some((s) => s.id === sessionId)) return { state: 'lost' }
  }
  beforePrompt()
  const output = await command(
    'run',
    '--standalone',
    '--model',
    openCodeModel,
    '--agent',
    'build',
    '--format',
    'json',
    ...(sessionId ? ['--session', sessionId] : ['--title', 'Codify 合成活动页']),
    text,
  )
  return parse(output, job)
}
function parse(raw: string, job: OpenCodeJob): CliOutcome {
  let sessionId = '',
    step = '',
    text = ''
  const tools: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    const p = event.part
    const id = event.sessionID ?? p?.sessionID
    if (
      step === 'stop' ||
      typeof id !== 'string' ||
      !nativeId.test(id) ||
      (p?.sessionID !== undefined && p.sessionID !== id) ||
      (sessionId && sessionId !== id) ||
      (job.sessionId && job.sessionId !== id) ||
      (step === 'running' ? event.type === 'step_start' : event.type !== 'step_start')
    )
      return { state: 'unknown' }
    sessionId = id
    switch (event.type) {
      case 'step_start':
        step = 'running'
        text = ''
        break
      case 'step_finish':
        if (!['stop', 'tool-calls'].includes(p.reason)) return { state: 'unknown' }
        step = p.reason
        break
      case 'text':
        if (typeof p.text !== 'string') return { state: 'invalid' }
        text += p.text
        break
      case 'tool_use':
        if (
          !['read', 'edit', 'patch', 'write'].includes(p.tool) ||
          p.state?.status !== 'completed' ||
          (job.mode === 'discuss' && p.tool !== 'read')
        )
          return { state: 'invalid' }
        tools.push(p.tool)
        break
      case 'reasoning':
        break
      default:
        return { state: 'unknown' }
    }
  }
  if (step !== 'stop' || !sessionId) return { state: 'unknown' }
  return { state: 'complete', sessionId, text, tools }
}
