import assert from 'node:assert/strict'
import test from 'node:test'
import {
  editorSelection,
  attachmentWarning,
  retryId,
  fileWarning,
  draftAfterAction,
} from '../apps/web/src/agent-editor.ts'
import { maxAgentFiles, maxAgentFileBytes } from '../packages/shared/src/agent-files.ts'

const vision = {
  id: 'vision',
  label: '视觉模型',
  efforts: [
    { id: 'normal', label: '标准' },
    { id: 'deep', label: '深入' },
  ],
  defaultEffortId: 'normal',
  capabilities: { images: true, files: true },
}
const text = {
  id: 'text',
  label: '文本模型',
  efforts: [],
  capabilities: { images: false, files: true },
}
const options = {
  models: [vision, text],
  modelId: 'vision',
  effortId: 'deep',
  allowModel: true,
  allowEffort: true,
}

test('项目默认无需选模型，主动切换后仅提供对应档位和附件能力', () => {
  const initial = editorSelection(options)
  assert.equal(initial.effortId, 'deep')
  assert.deepEqual(initial.payload, {})
  const switched = editorSelection(options, { modelId: 'text' })
  assert.equal(switched.model.capabilities.images, false)
  assert.equal(switched.effortId, undefined)
  assert.deepEqual(switched.payload, { modelId: 'text' })
  const restored = editorSelection(options, { modelId: 'vision', effortId: 'normal' })
  assert.equal(restored.effortId, 'normal')
  assert.equal(restored.blocked, false)
})

test('项目收回模型或档位时保留草稿并要求再次确认，不能悄悄切换', () => {
  const removed = editorSelection({ ...options, models: [vision] }, { modelId: 'text' })
  assert.equal(removed.blocked, true)
  const disallowed = editorSelection(
    { ...options, allowEffort: false },
    { modelId: 'vision', effortId: 'normal' },
  )
  assert.equal(disallowed.blocked, true)
  assert.equal(editorSelection(options, { modelId: 'text', effortId: 'deep' }).blocked, true)
  const warn = { ...options, warning: '先核对模型' }
  assert.equal(editorSelection(warn).blocked, true)
  assert.equal(editorSelection(warn, { modelId: 'vision', effortId: 'deep' }).blocked, false)
})

test('不能将切换模型后的图片草稿当成纯文本发送', () => {
  const files = [{ mime: 'text/plain' }, { mime: 'image/jpeg' }]
  assert.equal(attachmentWarning(files, vision.capabilities), undefined)
  assert.match(attachmentWarning(files, text.capabilities)!, /图片/)
  assert.match(attachmentWarning(files, { images: true, files: false })!, /文件/)
})

test('放入、选取与粘贴的材料在发送前统一检查格式、总数和体积', () => {
  const png = { name: '设计稿.PNG', size: maxAgentFileBytes }
  assert.equal(fileWarning([png], maxAgentFiles - 1), undefined)
  assert.match(fileWarning([png], maxAgentFiles)!, /最多/)
  assert.match(fileWarning([{ ...png, size: maxAgentFileBytes + 1 }], 0)!, /过大/)
  assert.match(fileWarning([{ ...png, name: '恶意.html' }], 0)!, /格式/)
  assert.match(fileWarning([{ ...png, size: 0 }], 0)!, /空文件/)
})

test('切换后重新按模型声明的格式和大小复核草稿', () => {
  const limits = { maxFiles: 1, maxFileBytes: 1024, formats: ['.md'] }
  const file = { name: '说明.MD', size: 1024 }
  assert.equal(fileWarning([file], 0, limits), undefined)
  assert.match(fileWarning([file], 1, limits)!, /最多/)
  assert.match(fileWarning([{ ...file, size: 1025 }], 0, limits)!, /过大/)
  assert.match(fileWarning([{ ...file, name: '说明.csv' }], 0, limits)!, /格式/)
})

test('重发同一意图沿用标识，改变附件、模型或目标请求都视为新意图', () => {
  const payload = { text: '查看', fileIds: ['a'], modelId: 'vision' }
  const first = retryId(undefined, payload)
  assert.equal(retryId(first, payload).id, first.id)
  for (const input of [{ fileIds: ['b'] }, { modelId: 'text' }, { requestId: 'different' }])
    assert.notEqual(retryId(first, { ...payload, ...input }).id, first.id)
})

test('撤回或停止时保留未发文字，不能覆盖新草稿', () => {
  for (const action of ['withdraw', 'stop', 'forceStop'] as const) {
    assert.equal(draftAfterAction(action, '', '下一条'), '下一条')
    assert.equal(draftAfterAction(action, '新草稿', '下一条'), '新草稿')
  }
  assert.equal(draftAfterAction('answer', '正在写', undefined), '正在写')
  assert.equal(draftAfterAction('steer', '补充', '下一条'), '')
  assert.equal(draftAfterAction('queue', '下一条', undefined), '')
})
