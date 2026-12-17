import assert from 'node:assert/strict'
import test from 'node:test'
import {
  agentFileMime,
  agentFileAccept,
  maxAgentFileBytes,
  maxAgentFiles,
} from '../packages/shared/src/agent-files.ts'

test('ADP-04 上传与选择器使用相同的格式和限制，不以扩展名代替内容核验', () => {
  assert.equal(maxAgentFiles, 4)
  assert.equal(maxAgentFileBytes, 2 * 1024 * 1024)
  for (const ext of agentFileAccept.split(',')) assert.ok(agentFileMime('材料' + ext))
  assert.equal(agentFileMime('截图.PNG'), 'image/png')
  assert.equal(agentFileMime('说明.Md'), 'text/markdown')
  assert.equal(agentFileMime('表.csv'), 'text/csv')
  assert.equal(agentFileMime('记录.json'), 'application/json')
  for (const name of [
    '.txt',
    'txt',
    'secret',
    'report.html',
    'vector.svg',
    'script.png.js',
    'test.constructor',
  ]) {
    assert.equal(agentFileMime(name), undefined)
  }
})
