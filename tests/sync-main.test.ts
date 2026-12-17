import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { demoRoles, scopeFor } from '../apps/control-plane/src/roles.ts'
import { textGit } from '../apps/runner/src/git.ts'
import { initializeRemote, readMain } from '../apps/runner/src/sample-remote.ts'
import { syncMain } from '../apps/runner/src/sync-main.ts'
import { createFixture } from '../packages/sample/src/fixture.ts'
import type { Change, Content } from '../packages/shared/src/artifacts.ts'
import { checkSyncResult, type MainSyncRequest } from '../packages/shared/src/main-sync.ts'
import { compileScope } from '../packages/shared/src/scope.ts'

const style = 'activity/page/style.css'
const index = 'activity/page/index.html'
const lock = 'activity/page/package-lock.json'
const content = (text: string): Content => ({ text, mode: '100644' })
const edit = (before: string, after: string): Change => ({
  path: style,
  before: content(before),
  after: content(after),
})

function setup(t: TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'codify-sync-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const repo = join(state, 'repo')
  const fixture = createFixture(repo)
  const runner = { state, repo, fixture, projectId: 'order-center', exchange: join(state, 'no-work') }
  const remote = initializeRemote(runner)
  const writer = join(state, 'maintainer')
  textGit(state, 'clone', '--no-local', remote, writer)
  function advance(files: Record<string, string | null>) {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) rmSync(join(writer, path))
      else writeFileSync(join(writer, path), text)
    }
    textGit(writer, 'add', '-A')
    textGit(writer, 'commit', '--allow-empty', '-qm', 'advance main')
    textGit(writer, 'push', 'origin', 'main')
    return readMain(remote)
  }
  function compare(base: string, changes: Change[], overrides?: Partial<MainSyncRequest>) {
    return syncMain(runner, {
      projectId: runner.projectId,
      base,
      changes,
      scope: scopeFor(demoRoles.lin, { kind: 'style' }),
      ...overrides,
    })
  }
  return { remote, compare, advance, head: fixture.head }
}

test('SYNC-01 同一文件不相交的改动三方合并，主干、受限内容和已有分支不进入任务补丁', (t) => {
  const { remote, compare, advance } = setup(t)
  const base = advance({ [style]: 'A\nB\nC\n' })
  const branch = 'refs/heads/codify/old'
  textGit(remote, 'update-ref', branch, base)
  const patch = [edit('A\nB\nC\n', 'A\nB\n任务\n')]
  const sha = advance({
    [style]: '主干\nB\nC\n',
    [lock]: 'not-a-valid-lock',
    'pricing/private.txt': '不可读的内部文件',
  })
  const refs = textGit(remote, 'show-ref')
  const result = compare(base, patch)
  assert.equal(result.sha, sha)
  assert.deepEqual(result.paths, [lock, style])
  assert.deepEqual(result.conflicts, [])
  assert.equal(result.contentChanged, true)
  assert.deepEqual(result.changes, [edit('主干\nB\nC\n', '主干\nB\n任务\n')])
  assert.doesNotMatch(JSON.stringify(result), /private|pricing|不可读|not-a-valid-lock/)
  assert.deepEqual(compare(base, patch), result)
  assert.equal(textGit(remote, 'show-ref'), refs)
  assert.equal(textGit(remote, 'rev-parse', branch), base)
})

test('上游已吸收任务改动、空提交均不改变实际内容，受限目录更新只改变整体判断', (t) => {
  const { compare, advance } = setup(t)
  const base = advance({ [style]: 'before\n' })
  const patch = [edit('before\n', 'both\n')]
  const empty = advance({})
  const unchanged = compare(base, patch)
  assert.equal(unchanged.sha, empty)
  assert.deepEqual(unchanged.changes, patch)
  assert.equal(unchanged.contentChanged, false)
  const absorbed = advance({ [style]: 'both\n' })
  const matched = compare(base, patch)
  assert.deepEqual(matched.changes, [])
  assert.equal(matched.contentChanged, false)
  advance({ 'pricing/discount.mjs': 'secret\n' })
  const hidden = compare(absorbed, [])
  assert.deepEqual(hidden.paths, [])
  assert.equal(hidden.contentChanged, true)
  assert.equal(hidden.dependency, 'missing')
})

test('SYNC-02 冲突或删除不返回部分合并结果，失权、无效原文、受保护文件不可重放', (t) => {
  const { compare, advance, head } = setup(t)
  const base = advance({ [style]: 'old\n', [index]: 'old page\n' })
  const patch = [edit('old\n', 'ours\n'), { path: index, before: content('old page\n'), after: null }]
  advance({ [style]: 'theirs\n' })
  const conflict = compare(base, patch)
  assert.deepEqual(conflict.conflicts, [style])
  assert.deepEqual(conflict.changes, [])
  advance({ [style]: null, [index]: 'changed page\n' })
  assert.deepEqual(compare(base, patch).conflicts.sort(), [index, style])
  assert.throws(() => compare(base, patch, { scope: scopeFor(demoRoles.bob, { kind: 'diagnose' }) }))
  assert.throws(() => compare(base, patch, { projectId: 'other' }))
  assert.throws(() => compare(base, [edit('wrong\n', 'ours\n')]))
  assert.throws(() => compare(base, [...patch, ...patch]))
  assert.throws(() => compare(head, [{ path: lock, before: null, after: content('updated') }]))
  assert.throws(() => compare('main', []))
  assert.throws(() => compare('a'.repeat(40), []))
})

test('主干新增路径不能覆盖大小写冲突的任务文件，受限用户看不到依赖检查结果', (t) => {
  const { compare, advance, head } = setup(t)
  advance({
    'activity/page/Click.mjs': 'main\n',
    'activity/page/package.json': '{"dependencies":{"exceljs":"4.4.0"}}',
    [lock]: '{"packages":{"node_modules/exceljs":{"version":"4.4.0"}}}',
  })
  const path = 'activity/page/click.mjs'
  const result = compare(head, [{ path, before: null, after: content('task\n') }])
  assert.deepEqual(result.conflicts, [path])
  assert.deepEqual(result.changes, [])
  assert.equal(result.dependency, 'ready')
  const access = { read: ['pricing/**'], write: [], history: false }
  const scope = compileScope(access, access)
  const restricted = compare(head, [], { scope })
  assert.deepEqual(restricted.paths, [])
  assert.equal(restricted.dependency, 'missing')
  assert.throws(() =>
    checkSyncResult(
      { projectId: 'order-center', scope, base: head, changes: [] },
      { ...restricted, dependency: 'ready' },
    ),
  )
})
