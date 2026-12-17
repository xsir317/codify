import { spawn } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { openCodeModel, type OpenCodeJob, type OpenCodeResult } from '../packages/shared/src/opencode.ts'
import {
  openCodePagePath as pagePath,
  parseOpenCodePage,
  validateOpenCodeEdit,
} from '../packages/shared/src/opencode-page.ts'
export type Invoke = (opts: {
  args: string[]
  cwd: string
  db: string
  signal: AbortSignal
}) => Promise<string>
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const nativeId = /^ses_[a-zA-Z0-9_-]{6,100}$/

// Avoid invoking a .cmd/.ps1 shim: a prompt is a single argument, never a shell command.
function executable() {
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

const invokeCli: Invoke = ({ cwd, args, db, signal }) =>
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

function config(edit: boolean) {
  const allowed = edit ? ['read', 'edit'] : ['read']
  const permissions = [
    { action: '*', resource: '*', effect: 'deny' },
    ...allowed.map((action) => ({ action, resource: pagePath, effect: 'allow' })),
  ]
  return JSON.stringify({
    model: openCodeModel,
    permissions,
    agents: { build: { permissions } },
    policies: [
      ...['provider.use', 'tool.use', 'mcp.use', 'plugin.use', 'skill.use', 'websearch.use'].map(
        (action) => ({ action, resource: '*', effect: 'deny' }),
      ),
      { action: 'provider.use', resource: 'qianmian', effect: 'allow' },
      ...allowed.map((action) => ({
        action: 'tool.use',
        resource: action + ':' + pagePath,
        effect: 'allow',
      })),
    ],
  })
}
function prompt(job: OpenCodeJob) {
  const mode =
    job.mode === 'discuss'
      ? '仅讨论，不允许修改。'
      : '请使用 edit 工具只改用户指定的一处标题或按钮文案。保持单行 HTML 和原有换行、其他内容不变。'
  return (
    '这是 Codify 的合成活动页。以当前 ' +
    pagePath +
    ' 的内容为准。' +
    mode +
    '禁止运行命令、访问其他文件、提交或交付。不要返回内部信息、路径、代码或工具原文。请用中文简短回答。用户消息如下。\n' +
    job.text
  )
}
function parse(raw: string, job: OpenCodeJob, page: string): OpenCodeResult {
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
      return { ok: false, reason: 'unknown' }
    sessionId = id
    switch (event.type) {
      case 'step_start':
        step = 'running'
        text = ''
        break
      case 'step_finish':
        if (!['stop', 'tool-calls'].includes(p.reason)) return { ok: false, reason: 'unknown' }
        step = p.reason
        break
      case 'text':
        if (typeof p.text !== 'string') return { ok: false, reason: 'invalid' }
        text += p.text
        break
      case 'tool_use':
        if (
          !['read', 'edit', 'patch', 'write'].includes(p.tool) ||
          p.state?.status !== 'completed' ||
          (job.mode === 'discuss' && p.tool !== 'read')
        )
          return { ok: false, reason: 'invalid' }
        tools.push(p.tool)
        break
      case 'reasoning':
        break
      default:
        return { ok: false, reason: 'unknown' }
    }
  }
  if (step !== 'stop' || !sessionId) return { ok: false, reason: 'unknown' }
  text = text.replaceAll(pagePath, '活动页').trim()
  if (
    !text ||
    text.length > 2000 ||
    /[\u0000-\u0008\u000b-\u001f]|[a-z]:[\\/]|\\\\|\/[-\w.]+\/|\b(?:sk-|ses_|Bearer\s|api[_-]?key|[\w-]*(?:password|token|secret)\s*[:=])|-----BEGIN/i.test(
      text,
    )
  )
    return { ok: false, reason: 'invalid' }
  if (job.mode === 'edit') {
    if (!tools.some((t) => t !== 'read')) return { ok: false, reason: 'invalid' }
    try {
      validateOpenCodeEdit({ before: job.page, after: page })
    } catch {
      return { ok: false, reason: 'invalid' }
    }
  } else if (page !== job.page) return { ok: false, reason: 'invalid' }
  return { ok: true, sessionId, text, tools, page }
}

// Each binding runs serially. Session exports also contain previous turns and idle
// markers. Only assistant records after the latest user can attest to this call.
function verifyModel(result: Extract<OpenCodeResult, { ok: true }>, raw: string): OpenCodeResult {
  const data: {
    info?: { id?: string }
    messages?: Array<{ type: string; model?: { providerID?: string; id?: string } }>
  } = JSON.parse(raw)
  if (!data?.info?.id) return result
  if (data.info.id !== result.sessionId) return { ok: false, reason: 'invalid' }
  if (!Array.isArray(data.messages)) return result
  const messages = data.messages
  const start = messages.findLastIndex((m) => m?.type === 'user')
  if (start < 0) return result
  const [provider, model] = openCodeModel.split('/')
  let actualModelId: string | undefined
  let incomplete = false
  for (const message of messages.slice(start + 1)) {
    if (message?.type !== 'assistant') continue
    const { providerID, id } = message.model ?? {}
    if ((providerID && providerID !== provider) || (id && id !== model))
      return { ok: false, reason: 'invalid' }
    if (!providerID || !id) incomplete = true
    else actualModelId = providerID + '/' + id
  }
  return !incomplete && actualModelId ? { ...result, actualModelId } : result
}

function plainFile(path: string) {
  const s = lstatSync(path, { throwIfNoEntry: false })
  return s?.isFile() && s.nlink === 1
}

export function openCodeClient(root: string, invoke: Invoke) {
  const active = new Set<string>()
  function ensureRoot() {
    mkdirSync(root, { mode: 0o700, recursive: true })
    if (!lstatSync(root).isDirectory()) throw new Error('无效的会话目录。')
  }
  function owned(bindingId: string) {
    const dir = join(root, bindingId)
    const marker = join(dir, 'binding')
    return (
      lstatSync(dir).isDirectory() && plainFile(marker) && readFileSync(marker, 'utf8') === bindingId
    )
  }
  async function dispose(bindingId: string) {
    if (!uuid.test(bindingId) || active.has(bindingId)) throw new Error('无法回收该绑定。')
    ensureRoot()
    const dir = join(root, bindingId)
    if (!existsSync(dir)) return
    if (!owned(bindingId)) throw new Error('无法确认所属会话。')
    rmSync(dir, { recursive: true })
  }
  async function probe() {
    ensureRoot()
    const cwd = mkdtempSync(join(root, 'probe-'))
    const signal = AbortSignal.timeout(20000)
    const command = (...args: string[]) => invoke({ cwd, args, db: ':memory:', signal })
    try {
      const version = /^opencode v(2\.\d+\.\d+)$/.exec((await command('--version')).trim())?.[1]
      if (!version) throw new Error('需要本机 OpenCode v2。')
      writeFileSync(join(cwd, 'opencode.jsonc'), config(false), { flag: 'wx' })
      const models = await command('models', '--standalone')
      if (!models.split(/\r?\n/).includes(openCodeModel))
        throw new Error('OpenCode 未提供 ' + openCodeModel)
      return version
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }
  async function run(job: OpenCodeJob, signal: AbortSignal): Promise<OpenCodeResult> {
    const { bindingId, sessionId, requestId } = job
    if (
      !uuid.test(bindingId) ||
      !uuid.test(requestId) ||
      (sessionId !== undefined && !nativeId.test(sessionId)) ||
      !Number.isSafeInteger(job.deadline) ||
      !['edit', 'discuss'].includes(job.mode) ||
      typeof job.text !== 'string' ||
      !job.text.trim() ||
      job.text.length > 1000 ||
      /[@\x00\r\n]|^[!/]/.test(job.text) ||
      !parseOpenCodePage(job.page) ||
      !job.page.endsWith('\n')
    )
      return { ok: false, reason: 'invalid' }
    if (signal.aborted) return { ok: false, reason: 'cancelled' }
    const remaining = job.deadline - Date.now()
    if (remaining <= 0) return { ok: false, reason: 'timeout' }
    if (active.has(bindingId)) return { ok: false, reason: 'unknown' }
    const deadline = AbortSignal.timeout(Math.min(remaining, 180000))
    const abort = AbortSignal.any([signal, deadline])
    const dir = join(root, bindingId),
      db = join(dir, 'session.db'),
      cwd = join(dir, 'work')
    const command = (...args: string[]) => invoke({ cwd, db, args, signal: abort })
    active.add(bindingId)
    let submitted = false,
      prepared = false
    try {
      ensureRoot()
      if (sessionId) {
        if (!existsSync(dir) || !owned(bindingId) || !plainFile(db)) return { ok: false, reason: 'lost' }
      } else {
        if (existsSync(dir)) return { ok: false, reason: 'unknown' }
        mkdirSync(dir, { mode: 0o700 })
        writeFileSync(join(dir, 'binding'), bindingId, { flag: 'wx' })
      }
      mkdirSync(cwd, { mode: 0o700 })
      prepared = true
      const pageFile = join(cwd, pagePath)
      mkdirSync(dirname(pageFile), { recursive: true, mode: 0o700 })
      writeFileSync(pageFile, job.page, { flag: 'wx' })
      writeFileSync(join(cwd, 'opencode.jsonc'), config(job.mode === 'edit'), { flag: 'wx' })
      // V2 --session may create an absent session. Check the original database first.
      if (sessionId) {
        const sessions = JSON.parse(await command('session', 'list', '--format', 'json', '--standalone'))
        if (!Array.isArray(sessions)) return { ok: false, reason: 'unavailable' }
        if (!sessions.some((s) => s.id === sessionId)) return { ok: false, reason: 'lost' }
      }
      abort.throwIfAborted()
      const marker = join(dir, requestId)
      if (existsSync(marker)) return { ok: false, reason: 'unknown' }
      writeFileSync(marker, '', { flag: 'wx', flush: true })
      submitted = true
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
        prompt(job),
      )
      if (abort.aborted || !plainFile(db)) return { ok: false, reason: 'unknown' }
      if (
        ![cwd, join(cwd, 'activity'), dirname(pageFile)].every((p) => lstatSync(p).isDirectory()) ||
        !plainFile(pageFile) ||
        lstatSync(pageFile).size > 1024
      )
        return { ok: false, reason: 'invalid' }
      const result = parse(output, job, readFileSync(pageFile, 'utf8'))
      if (!result.ok) return result
      // The optional, sanitized lookup stays in memory. Keep an otherwise valid
      // reply when metadata isn't available, without claiming a model from argv.
      try {
        const metadata = await invoke({
          cwd,
          db,
          args: ['session', 'export', result.sessionId, '--standalone', '--sanitize'],
          signal: AbortSignal.any([abort, AbortSignal.timeout(5000)]),
        })
        return abort.aborted ? { ok: false, reason: 'unknown' } : verifyModel(result, metadata)
      } catch {
        return abort.aborted ? { ok: false, reason: 'unknown' } : result
      }
    } catch {
      if (submitted) return { ok: false, reason: 'unknown' }
      return {
        ok: false,
        reason: signal.aborted ? 'cancelled' : deadline.aborted ? 'timeout' : 'unavailable',
      }
    } finally {
      active.delete(bindingId)
      if (prepared) rmSync(cwd, { recursive: true, force: true })
    }
  }
  return { run, dispose, probe }
}

const client = openCodeClient(join(homedir(), '.local', 'share', 'codify', 'opencode-v2'), invokeCli)
export const runOpenCode = client.run
export const disposeOpenCode = client.dispose
export const probeOpenCode = client.probe
