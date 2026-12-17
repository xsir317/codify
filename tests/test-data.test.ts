import assert from 'node:assert/strict'
import test from 'node:test'
import { demoRoles } from '../apps/control-plane/src/roles.ts'
import {
  changeTestRead,
  queryIntent,
  testAnswer,
  testRef,
} from '../apps/control-plane/src/mock-test-environment.ts'

const { alice, lin } = demoRoles
const pointer = { generation: 3, number: 1, deliveryId: 'sample-a' }
const project = { ...lin, projectId: 'other' }
const enabled = changeTestRead(alice, lin, true, 0)

test('DEV-02 单独授权当前项目的合成数据，不能附带开发、提测或确认权限', () => {
  assert.equal(testRef(lin, pointer), undefined)
  assert.throws(() => changeTestRead(lin, lin, true, 0))
  assert.throws(() => changeTestRead(alice, project, true, 0))
  assert.throws(() => changeTestRead(alice, enabled, false, 0))
  assert.equal(enabled.demoTestRead, true)
  assert.deepEqual(enabled.repo, lin.repo)
  assert.equal(enabled.version, lin.version)
  assert.equal(enabled.createPr, lin.createPr)
  assert.equal(enabled.testEvidence, undefined)
  assert.equal(queryIntent('排查测试账号活动资格'), true)
  assert.equal(queryIntent('请帮我查一下测试账号的活动资格。'), true)
  for (const text of [
    '他说排查测试账号活动资格',
    '排查测试账号活动资格和邮箱',
    '排查测试账号活动资格然后修改地区',
    'SELECT * FROM users',
  ])
    assert.equal(queryIntent(text), false)
})

test('DEV-02 只保存引用，撤销后即使再授权也不能复用此前的查询', () => {
  const ref = testRef(enabled, pointer)!
  const secret = /JP|NZ|PT/
  assert.doesNotMatch(JSON.stringify(ref), secret)
  assert.match(testAnswer(enabled, ref, pointer), /V1.*活动开放地区为NZ、PT.*测试账号地区为 JP.*不在/)
  const revoked = changeTestRead(alice, enabled, false, 1)
  const restored = changeTestRead(alice, revoked, true, 2)
  for (const role of [
    revoked,
    restored,
    { ...enabled, active: false },
    { ...enabled, actorId: 'bob' },
    { ...enabled, projectId: 'other' },
  ])
    assert.doesNotMatch(testAnswer(role, ref, pointer), secret)
  assert.match(testAnswer(restored, testRef(restored, pointer)!, pointer), secret)
})

test('DEV-03 重新提测同一版本、环境被覆盖或结果不明后隐藏过期结论', () => {
  const ref = testRef(enabled, pointer)!
  const next = { generation: 4, number: 1 }
  const other = { generation: 5, other: true }
  for (const changed of [
    next,
    other,
    { generation: 6 },
    { generation: 0 },
    { ...pointer, deliveryId: 'sample-b' },
  ])
    assert.doesNotMatch(testAnswer(enabled, ref, changed), /JP|NZ|PT/)
  assert.match(testAnswer(enabled, testRef(enabled, next)!, next), /V1/)
  assert.equal(testRef(enabled, { generation: 6 }), undefined)
  assert.equal(testRef(enabled, other), undefined)
  assert.match(
    testAnswer(enabled, testRef(enabled, { generation: 0 })!, { generation: 0 }),
    /尚未提测.*JP/,
  )
})
