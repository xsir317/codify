import assert from 'node:assert/strict'
import test from 'node:test'
import {
  dependencyIntent,
  dependencyOutcome,
  aggregateSuggestions,
  prepareDependencies,
} from '../apps/control-plane/src/dependency-flow.ts'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import { startThread } from '../apps/control-plane/src/thread-state.ts'
import type { Transaction } from '../apps/control-plane/src/store.ts'

test('模拟依赖请求按整句识别，不从讨论或复合指令生成交接', () => {
  assert.equal(dependencyIntent('请帮我导出多工作表 Excel。'), 'excel')
  assert.equal(dependencyIntent('检查开发环境'), 'guide')
  assert.equal(dependencyIntent('他说要检查开发环境'), undefined)
  assert.equal(dependencyIntent('导出多工作表 Excel，然后发布'), undefined)
})

test('撤回锁文件读权后，空结果不能清除安装失败记录', async () => {
  const state = startThread('activity')
  state.baseline = { registeredBase: 'A', sha: 'B' }
  state.dependency = { sha: 'B', environmentVersion: 1, status: 'unavailable' }
  const owner = { ...demoRoles.lin, repo: { read: ['pricing/**'], write: [], history: false } }
  await prepareDependencies({} as Transaction, owner.projectId, 'id', state, 'missing', owner)
  assert.equal(state.dependency?.status, 'unavailable')
})

test('CFG-06 同一环境按问题汇总不同任务，不输出原始任务标识，其他环境分开', () => {
  const row = {
    issue: 'guide' as const,
    environmentVersion: 1,
    seenAt: new Date('2026-12-16T00:00:00Z'),
    disposition: 'open' as const,
  }
  const out = aggregateSuggestions([
    { ...row, threadId: 'private-one' },
    { ...row, threadId: 'private-two' },
    { ...row, threadId: 'private-one', environmentVersion: 2, disposition: 'dismissed' },
  ])
  assert.equal(out.length, 2)
  assert.equal(out.find((x) => x.environmentVersion === 1)?.count, 2)
  assert.equal(out.find((x) => x.environmentVersion === 2)?.disposition, 'dismissed')
  assert.doesNotMatch(JSON.stringify(out), /private/)
})

test('CFG-08 技术同意或外部维护登记不代表可用，安装只对实测版本和环境生效', () => {
  for (const status of ['ACCEPTED', 'DONE'] as const) {
    assert.match(dependencyOutcome(status, undefined, 'B', 1) ?? '', /同步主干/)
  }
  const dependency = { status: 'ready' as const, sha: 'B', environmentVersion: 1 }
  assert.match(dependencyOutcome('DONE', dependency, 'B', 1) ?? '', /可用/)
  assert.match(dependencyOutcome('DONE', dependency, 'A', 1) ?? '', /同步主干/)
  assert.match(dependencyOutcome('DONE', dependency, 'B', 2) ?? '', /同步主干/)
  assert.match(
    dependencyOutcome('DONE', { ...dependency, status: 'unavailable' }, 'B', 1) ?? '',
    /安装失败/,
  )
  assert.match(dependencyOutcome('DONE', { ...dependency, status: 'invalid' }, 'B', 1) ?? '', /锁文件/)
})
