import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  parseAgentUpload,
  checkFileBindings,
  verifiedContent,
} from '../apps/control-plane/src/agent-files.ts'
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

function upload(name: string, text: string | Buffer) {
  return { name, mime: agentFileMime(name)!, base64: Buffer.from(text).toString('base64') }
}
const pixel = {
  name: '截图.png',
  mime: 'image/png',
  base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}

test('ADP-04 上传后的材料只返回服务端生成的引用、元数据与内容摘要', () => {
  const text = '给产品的说明\n'
  const file = parseAgentUpload(upload('文档.md', text))
  assert.deepEqual(file, {
    id: file.id,
    name: '文档.md',
    mime: 'text/markdown',
    kind: 'file',
    bytes: Buffer.byteLength(text),
    digest: createHash('sha256').update(text).digest('hex'),
  })
  assert.notEqual(file.id, parseAgentUpload(upload('文档.md', text)).id)
  assert.equal(parseAgentUpload(pixel).kind, 'image')
  assert.equal(parseAgentUpload(upload('例子.json', '{"name":"a"}')).kind, 'file')
  assert.equal(
    parseAgentUpload(upload('最多.txt', Buffer.alloc(maxAgentFileBytes, 97))).bytes,
    maxAgentFileBytes,
  )
})

test('ADP-04 危险文件名、无效编码、过大文件、伪造图片和越权附加字段在入库前拒绝', () => {
  for (const bad of [
    upload('..\\a.txt', '1'),
    upload('/tmp/a.txt', '1'),
    upload('file:stream.txt', '1'),
    upload('a\r\nb.txt', '1'),
    upload('a\u202eb.txt', '1'),
    upload('刺\ud800.txt', '1'),
    upload('空.txt', ''),
    upload('binary.txt', Buffer.from([1, 2, 0])),
    upload('数据.txt', Buffer.from([255])),
    upload('假.json', '不是 JSON'),
    upload('过大.txt', Buffer.alloc(maxAgentFileBytes + 1, 65)),
    upload('假.jpg', 'text'),
    upload('假.png', 'text'),
    { ...pixel, name: '假.txt' },
    { ...pixel, mime: 'image/svg+xml' },
    { ...pixel, actorId: 'alice' },
    { ...pixel, base64: pixel.base64 + '!' },
    { ...pixel, base64: pixel.base64.slice(0, 20) },
  ])
    assert.throws(() => parseAgentUpload(bad))
})

test('ADP-04 材料逐个匹配文件和图片能力，防止重复、超限和误传生成产物', () => {
  const file = parseAgentUpload(upload('说明.txt', '一行文字'))
  const image = parseAgentUpload(pixel)
  const all = { files: true, images: true }
  assert.doesNotThrow(() => checkFileBindings([file, image], all))
  assert.throws(() => checkFileBindings([file, image], { ...all, images: false }), {
    statusCode: 409,
    message: /图片/,
  })
  assert.throws(() => checkFileBindings([file, image], { ...all, files: false }), {
    statusCode: 409,
    message: /文件/,
  })
  assert.throws(() => checkFileBindings([file, file], all))
  assert.throws(() =>
    checkFileBindings(
      Array.from({ length: maxAgentFiles + 1 }, () => parseAgentUpload(pixel)),
      all,
    ),
  )
  assert.throws(() => checkFileBindings([{ ...file, kind: 'artifact' }], all))
})

test('ADP-04、08 下载和模型读取时再次核验实际内容，拒绝摘要或大小不匹配的文件', () => {
  const file = parseAgentUpload(pixel)
  assert.equal(verifiedContent(file, pixel.base64).toString('base64'), pixel.base64)
  assert.throws(() => verifiedContent({ ...file, bytes: 1 }, pixel.base64), /核验/)
  assert.throws(() => verifiedContent(file, Buffer.alloc(file.bytes).toString('base64')), /核验/)
})
