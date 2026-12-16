import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Deterministic substitute for the model, intentionally unaware of the fixture answers.
export function diagnose(root: string) {
  const file = 'activity/stock.mjs'
  const lines = readFileSync(join(root, file), 'utf8').split('\n')
  const poll = /^\s*schedule\(request,\s*(\d+)\)\s*;?\s*$/
  const line = lines.findIndex((text) => poll.test(text)) + 1
  if (!line) throw new Error('未找到轮询')
  const intervalMs = Number(lines[line - 1]!.match(poll)![1])
  let commit: string | null = null
  if (existsSync(join(root, '.git'))) {
    const output = execFileSync(
      'git',
      [
        '-c',
        'safe.directory=' + root.replaceAll('\\', '/'),
        'blame',
        '--porcelain',
        '-L',
        line + ',+1',
        'HEAD',
        '--',
        file,
      ],
      { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000 },
    )
    commit = output.split(' ')[0]!
  }
  return { file, line, intervalMs, commit }
}
