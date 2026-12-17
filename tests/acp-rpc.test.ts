import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { acpRpc } from '../scripts/acp-rpc.ts'

// 用 Node 在工作目录执行临时脚本 acp，覆盖真实的进程通信，不访问模型。
const peer = `
const send = body => process.stdout.write(JSON.stringify({jsonrpc:'2.0', ...body}) + '\\n')
let first
let notification
const replies=[]
require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
  const msg=JSON.parse(line)
  const {id,method,params}=msg
  if (msg.jsonrpc!=='2.0')process.exit(2)
  if (!method){
    replies.push(msg)
    if(replies.length===2)send({id:first,result:replies})
  }
  if(method==='cancel')notification=msg
  if(method==='init')send({id,result:{db:process.env.OPENCODE_DB,params,notification,pid:process.pid}})
  if(method==='first')first=id
  if(method==='second'){
    const update=JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{text:'暖冬'}})+'\\r\\n'
    const bytes=Buffer.from(update), cut=bytes.indexOf('暖')+1
    process.stdout.write(bytes.subarray(0,cut))
    setTimeout(()=>{
      process.stdout.write(bytes.subarray(cut))
      send({id,result:'第二条'})
      send({id:first,result:'第一条'})
    },15)
  }
  if(method==='permission'){
    first=id
    send({id:1,method:'session/request_permission',params:{options:[{optionId:'allow'}]}})
    send({id:'server-read',method:'fs/read_text_file',params:{path:'private'}})
  }
  if(method==='failure')send({id,error:{code:-32000,message:'private data',data:{apiKey:'sensitive'}}})
  if(method==='updates'){
    send({method:'session/update',params:{text:'invalid'}})
    send({id,result:'late reply'})
  }
  if(method==='bad-id')send({id:String(id),result:'wrong'})
  if(method==='conflict')send({id,result:'a',error:{code:-1,message:'b'}})
  if(method==='garbage')process.stdout.write('private data\\n')
  if(method==='bytes')process.stdout.write(Buffer.from([0xff,0x0a]))
  if(method==='large')process.stdout.write('a'.repeat(1024*1024+1))
  if(method==='exit')process.exit(1)
})
`

function setup(t: TestContext, onNotification: (method: string, params: any) => void = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'codify acp test-'))
  writeFileSync(join(cwd, 'acp'), peer)
  const db = join(cwd, 'dedicated session.db')
  const rpc = acpRpc({ executable: process.execPath, db, cwd, onNotification })
  t.after(async () => {
    await rpc.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  return { rpc, db }
}

test('ACP 独立子进程接收绑定数据库，原样传递用户内容，通知不携带请求标识', async (t) => {
  const { rpc, db } = setup(t)
  const params = { text: '第一行\n第二行 " 你好 & 文字' }
  rpc.notify('cancel', { id: 'q' })
  const result = await rpc.request('init', params)
  assert.equal(result.db, db)
  assert.deepEqual(result.params, params)
  assert.deepEqual(result.notification, { jsonrpc: '2.0', method: 'cancel', params: { id: 'q' } })
})

test('ACP 跨字节分帧保留中文，乱序响应只完成对应请求', async (t) => {
  const seen: unknown[] = []
  const { rpc } = setup(t, (method, params) => seen.push([method, params]))
  const a = rpc.request('first', {})
  const b = rpc.request('second', {})
  assert.deepEqual(await Promise.all([a, b]), ['第一条', '第二条'])
  assert.deepEqual(seen, [['session/update', { text: '暖冬' }]])
})

test('ACP 权限申请只答取消，其他客户端工具均拒绝，双向同名 ID 不串线', async (t) => {
  const { rpc } = setup(t, () => assert.fail('服务端请求不能伪装成通知'))
  const replies = await rpc.request('permission', {})
  assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 1, result: { outcome: { outcome: 'cancelled' } } })
  assert.equal(replies[1].id, 'server-read')
  assert.equal(replies[1].error.code, -32601)
  assert.equal(replies[1].result, undefined)
})

test('ACP 错误只拒绝对应请求，不泄露原生回执正文', async (t) => {
  const { rpc } = setup(t)
  await assert.rejects(rpc.request('failure', {}), (e: Error & { code?: number }) => {
    assert.equal(e.code, -32000)
    assert.doesNotMatch(e.message + JSON.stringify(e), /private|sensitive/)
    return true
  })
  assert.ok((await rpc.request('init', {})).pid)
})

test('ACP 通知处理失败后丢弃同批迟到响应，停止客户端并拒绝其他未完成请求', async (t) => {
  const { rpc } = setup(t, () => {
    throw new Error('private data')
  })
  const pending = rpc.request('pending', {})
  const failures = await Promise.allSettled([pending, rpc.request('updates', {})])
  for (const failure of failures) {
    assert.equal(failure.status, 'rejected')
    assert.doesNotMatch(String(failure.reason), /private/)
  }
  await assert.rejects(rpc.request('init', {}))
})

test(
  'ACP 严格校验响应 ID、消息格式、UTF-8 和未换行消息大小，退出后不继续写入',
  { timeout: 20000 },
  async (t) => {
    for (const method of ['bad-id', 'conflict', 'garbage', 'bytes', 'large', 'exit']) {
      const { rpc } = setup(t)
      await assert.rejects(rpc.request(method, {}))
      assert.throws(() => rpc.notify('cancel', {}))
      await rpc.close()
    }
  },
)

test('ACP 主动关闭终止独立进程并结算等待者，多次关闭可以重入', { timeout: 5000 }, async (t) => {
  const { rpc } = setup(t)
  const pid = (await rpc.request('init', {})).pid
  const pending = assert.rejects(rpc.request('waiting', {}))
  await Promise.all([pending, rpc.close(), rpc.close()])
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('ACP 无法启动子进程时拒绝排队请求，不泄露路径且可正常关闭', { timeout: 5000 }, async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'codify acp missing-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const rpc = acpRpc({
    executable: join(cwd, 'missing.exe'),
    db: ':memory:',
    cwd,
    onNotification: () => {},
  })
  await assert.rejects(rpc.request('init', {}), (error: Error) => {
    assert.doesNotMatch(error.message, /codify acp missing|missing.exe/)
    return true
  })
  await rpc.close()
})
