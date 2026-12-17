// Explicit maintainer simulation. No API, shell input or arbitrary repo path.
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createFixture } from '../../../packages/sample/src/fixture.ts'
import { dependencyManifest, dependencyLockfile } from '../../../packages/shared/src/dependencies.ts'
import { git, textGit } from './git.ts'
import { initializeRemote, sampleRemote, readMain } from './sample-remote.ts'
import type { Runner } from './run.ts'

function files(version: string) {
  const dependencies = { exceljs: version }
  return new Map([
    [dependencyManifest, JSON.stringify({ dependencies })],
    [
      dependencyLockfile,
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': { dependencies }, 'node_modules/exceljs': { version } },
      }),
    ],
  ])
}

export function updateDemoDependency(runner: Runner, apply: boolean, unavailable: boolean) {
  const version = unavailable ? '4.3.0' : '4.4.0'
  const remote = apply ? initializeRemote(runner) : sampleRemote(runner)
  const head = existsSync(remote) ? readMain(remote) : runner.fixture.head
  const target = files(version)
  if (existsSync(remote)) {
    textGit(remote, 'merge-base', '--is-ancestor', runner.fixture.head, head)
    const present = textGit(remote, 'ls-tree', '--name-only', head, '--', ...target.keys())
    if (present) {
      const matches = (values: Map<string, string>) =>
        Array.from(values).every(([path, bytes]) => textGit(remote, 'show', head + ':' + path) === bytes)
      if (matches(target)) return '演示主干已锁定 ExcelJS ' + version + '，无需更新。'
      if (!matches(files(unavailable ? '4.4.0' : '4.3.0')))
        throw new Error('依赖文件并非演示命令创建，已停止。')
    }
  }
  if (!apply) return '预览 · 演示主干 ' + head.slice(0, 7) + ' 将锁定 ExcelJS ' + version + '，未写入。'
  const work = mkdtempSync(join(tmpdir(), 'codify-maintenance-'))
  try {
    textGit(work, 'init', '-q', '--template=', '--object-format=sha1')
    textGit(work, 'fetch', '--no-tags', '--no-write-fetch-head', remote, head)
    textGit(work, 'read-tree', head)
    for (const [path, bytes] of target) {
      const blob = git(work, ['hash-object', '-w', '--stdin'], bytes + '\n')
        .toString()
        .trim()
      textGit(work, 'update-index', '--add', '--cacheinfo', '100644', blob, path)
    }
    const tree = textGit(work, 'write-tree')
    const commit = textGit(
      work,
      'commit-tree',
      tree,
      '-p',
      head,
      '-m',
      '演示维护人员锁定 ExcelJS ' + version,
    )
    textGit(work, 'push', remote, commit + ':refs/heads/main')
    return '演示主干已更新至 ' + commit.slice(0, 7) + '。回到对话发送「同步主干」。'
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, mode, ...rest] = process.argv.slice(2)
  if (
    !['--dry-run', '--apply'].includes(command ?? '') ||
    (mode && mode !== '--unavailable') ||
    rest.length
  )
    throw new Error('用法：demo-dependency.ts --dry-run|--apply [--unavailable]')
  const work = mkdtempSync(join(tmpdir(), 'codify-sample-'))
  try {
    const repo = join(work, 'fixture')
    const runner = {
      repo,
      fixture: createFixture(repo),
      state: '/state',
      exchange: '/exchange',
      projectId: 'order-center',
    }
    console.log(updateDemoDependency(runner, command === '--apply', mode === '--unavailable'))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
