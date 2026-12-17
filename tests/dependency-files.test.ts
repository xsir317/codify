import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectChanges } from '../apps/runner/src/changes.ts'
import { compileScope } from '../packages/shared/src/scope.ts'
import { inspectDependency } from '../packages/shared/src/dependencies.ts'

const grant = { read: ['activity/**'], write: ['activity/page/**'], history: false }
const scope = compileScope(grant, grant)
const page = { path: 'activity/page/index.html', text: 'old', mode: '100644' } as const
const changed = { ...page, text: 'new' }

test('CFG-08 模拟安装读取主干中实际锁定的库，不执行安装脚本或补猜版本', () => {
  const manifest = JSON.stringify({ dependencies: { exceljs: '^4.4.0' } })
  const lock = (version: string) => JSON.stringify({ packages: { 'node_modules/exceljs': { version } } })
  assert.equal(inspectDependency(undefined, undefined), 'missing')
  assert.equal(inspectDependency('{}', lock('4.4.0')), 'missing')
  assert.equal(inspectDependency(manifest, '{'), 'invalid')
  assert.equal(inspectDependency(manifest, undefined), 'invalid')
  assert.equal(inspectDependency(manifest, lock('4.3.0')), 'invalid')
  assert.equal(inspectDependency(manifest, lock('4.4.0')), 'ready')
  assert.equal(inspectDependency(manifest, lock('4.4.1')), 'unavailable')
})

test('CFG-07 可写目录里的依赖清单、锁文件和环境定义禁止增删改名，包含越权项的整份差异隔离', () => {
  for (const name of [
    'package.json',
    'PACKAGE-lock.json',
    'nested/pnpm-lock.yaml',
    'yarn.lock',
    'pom.xml',
    'composer.json',
    'composer.lock',
    'Dockerfile',
    'Dockerfile.dev',
    'compose.yml',
    '.npmrc',
  ]) {
    const file = { ...page, path: 'activity/page/' + name }
    const blocked = { safe: false, changes: [], blockedCount: 1 }
    assert.deepEqual(inspectChanges([page], [changed, file], scope), blocked, name)
    assert.deepEqual(inspectChanges([page, file], [changed], scope), blocked)
    assert.deepEqual(inspectChanges([file], [{ ...file, text: 'new' }], scope), blocked)
    assert.deepEqual(inspectChanges([file], [page], scope), blocked)
    assert.deepEqual(inspectChanges([page], [file], scope), blocked)
    assert.equal(inspectChanges([file, page], [file, changed], scope).safe, true)
  }
})
