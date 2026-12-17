import assert from 'node:assert/strict'
import test from 'node:test'
import { editorDelivery, answerLabel } from '../apps/web/src/agent-editor.ts'

const external = { destination: 'qianmian', online: true }
const real = { settingsVersion: 7, external }

test('ADP-09 工作台只对真实引擎提交用户看到的配置版本，模拟请求不变', () => {
  const local = editorDelivery({ settingsVersion: 1 }, 'activity')
  assert.deepEqual(local.payload, {})
  const current = editorDelivery(real, 'activity')
  assert.deepEqual(current.payload, { settingsVersion: 7 })
  assert.equal(current.reason, undefined)
  assert.equal(current.confirm, false)
  assert.equal(editorDelivery(real, 'activity', local.destination).confirm, true)
  assert.equal(editorDelivery(real, 'activity', current.destination).confirm, false)
  assert.equal(editorDelivery(real, 'activity', '另一家提供方').confirm, true)
})

test('ADP-09 桥接离线和非活动页不发出模型请求，保留草稿', () => {
  assert.match(
    editorDelivery({ ...real, external: { ...external, online: false } }, 'activity').reason!,
    /离线|未连接/,
  )
  for (const project of ['pr', 'brand'] as const) {
    assert.match(editorDelivery(real, project).reason!, /普通活动页/)
    assert.equal(editorDelivery({ settingsVersion: 4 }, project).reason, undefined)
  }
})

test('ADP-09 关联过期任务需要新主干，真实页面示例只开放已核准的固定样本', () => {
  assert.match(editorDelivery(real, 'activity', undefined, true).reason!, /主干/)
  assert.equal(editorDelivery({ settingsVersion: 1 }, 'activity', undefined, true).reason, undefined)
})

test('ADP-09 按本轮回执区分真实工作 AI、模拟工作 AI 和平台动作', () => {
  assert.deepEqual(answerLabel({ external: true }, true), ['工作 AI', '真实模型'])
  assert.deepEqual(answerLabel({}, false), ['工作 AI', '模拟'])
  assert.deepEqual(answerLabel(undefined, true), ['工作 AI', '模拟'])
  assert.deepEqual(answerLabel(undefined, false), ['Codify', '平台'])
})
