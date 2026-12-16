import { execFileSync } from 'node:child_process'

// Only the registered synthetic repository and fresh private copies are used.
// Never import a caller's Git configuration, SSH agent or credential helpers.
export function git(directory: string, args: string[], input?: string, commitDate?: string) {
  return execFileSync('git', args, {
    cwd: directory,
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024,
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_AUTHOR_DATE: commitDate,
      GIT_COMMITTER_DATE: commitDate,
      GIT_AUTHOR_NAME: 'Codify Runner',
      GIT_AUTHOR_EMAIL: 'runner@example.invalid',
      GIT_COMMITTER_NAME: 'Codify Runner',
      GIT_COMMITTER_EMAIL: 'runner@example.invalid',
    },
  })
}
export function textGit(directory: string, ...args: string[]) {
  return git(directory, args).toString('utf8').trim()
}
export function requireCommit(sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('需要固定的提交号')
}
