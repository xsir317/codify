import assert from 'node:assert/strict'
import test from 'node:test'
import {
  currentAgent,
  draftRecipient,
  editorDelivery,
  answerLabel,
  usageLabel,
} from '../apps/web/src/agent-editor.ts'
import { probeAgent, type AgentOptions } from '../packages/shared/src/agent-catalog.ts'

const external = { destination: 'qianmian', online: true }
const real = { settingsVersion: 7, external, workbench: probeAgent('opencode').workbench }

test('ADP-15 编辑时按本轮回执选择停止入口，交接给执行机后不能继续向工作 AI 发指令', () => {
  const agent = { modelId: 'sample', requestId: 'id', status: 'running' as const }
  const edit = { runId: 'task', agent: { ...agent, isActive: true } }
  assert.equal(currentAgent({ turns: [edit] })?.requestId, 'id')
  assert.equal(currentAgent({ turns: [{ ...edit, agent: { ...agent, isActive: false } }] }), undefined)
  assert.equal(
    currentAgent({ turns: [{ ...edit, agent: { ...edit.agent, status: 'completed' } }] }),
    undefined,
  )
  assert.equal(currentAgent({ turns: [{ agent }] }), agent)
  assert.equal(currentAgent({ turns: [{ runId: 'task', agent }] }), undefined)
})

test('ADP-15 只有附件的草稿也保留原接收方，清空后才跟随项目切换', () => {
  const original = draftRecipient(undefined, '', '', 1)
  assert.equal(original, '')
  assert.equal(draftRecipient(original, 'provider', ' ', 1), '')
  assert.equal(editorDelivery(real, 'activity', original).confirm, true)
  assert.equal(draftRecipient(original, 'provider', ' ', 0), undefined)
})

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
  assert.equal(
    editorDelivery({ settingsVersion: 1, workbench: { freshMain: true } }, 'activity', undefined, true)
      .reason,
    undefined,
  )
})

test('ADP-15 数据去向与项目、主干、输入能力分开，已有草稿必须满足新限制', () => {
  const remote: Pick<AgentOptions, 'external' | 'settingsVersion' | 'workbench'> = {
    ...real,
    workbench: { projects: ['brand'], freshMain: true, projectHint: '请选择品牌项目' },
  }
  assert.equal(editorDelivery(remote, 'brand', undefined, true, '第一行\n第二行').reason, undefined)
  assert.equal(editorDelivery(remote, 'activity').reason, '请选择品牌项目')
  const local = { settingsVersion: 3, workbench: { singleLine: true, maxChars: 4 } }
  assert.match(editorDelivery(local, 'brand', undefined, false, 'a\nb').reason!, /单行/)
  assert.match(editorDelivery(local, 'brand', undefined, false, '12345').reason!, /4/)
  assert.equal(editorDelivery(local, 'brand', undefined, false, '1234').reason, undefined)
  assert.match(editorDelivery(local, 'activity', undefined, true).reason!, /主干/)
  assert.match(editorDelivery(real, 'activity', undefined, false, 'a\rb').reason!, /单行/)
})

test('ADP-09 按本轮回执区分真实工作 AI、模拟工作 AI 和平台动作', () => {
  assert.deepEqual(answerLabel({ external: true }, true), ['工作 AI', '真实模型'])
  assert.deepEqual(answerLabel({}, false), ['工作 AI', '模拟'])
  assert.deepEqual(answerLabel(undefined, true), ['工作 AI', '模拟'])
  assert.deepEqual(answerLabel(undefined, false), ['Codify', '平台'])
})

test('ADP-15 真实用量按回执单位显示，未报告时不能拿字符数冒充 token', () => {
  const usage = { input: 8, output: 3 }
  assert.equal(
    usageLabel({ external: true, usage: { ...usage, unit: 'tokens' } }),
    '用量 · 输入 8 / 输出 3 tokens',
  )
  assert.equal(usageLabel({ external: true }), '用量未知')
  assert.equal(usageLabel({ external: true, usage }), '用量未知')
  assert.equal(usageLabel({ usage }), '模拟用量 · 输入 8 / 输出 3 字符')
})
