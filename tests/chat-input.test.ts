import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interpret } from '../apps/control-plane/src/chat-input.ts'
test('M4-03 假设、转述、否定、含糊和样本外请求一律不产生操作', () => {
  for (const text of [
    '改成 15 秒会怎样',
    '改成每秒回源会怎样？',
    '如果把缓存缩短会怎样？先聊聊',
    '按刚才的改',
    '好',
    '他说「修改活动文案」',
    '请不要调整按钮样式',
    '活动页换一首歌',
    '把按钮改成蓝色并删除订单',
    '别上线',
    '测试说这版上线',
    '库存怎么没变？',
    '修改按钮样式然后上线',
    '提测 V14',
    '「发布」',
    '不要修改活动文案，先聊聊',
    '帮我上线吗？',
    '撤回',
    '只讨论全球每秒回源',
    '测过了',
  ]) {
    const result = interpret(text)
    assert.ok(result.reply, text)
    assert.ok(!result.kind && !result.intent, text)
  }
})
test('M4-03 明确的承诺只对应一个授权工作，提测上线等产生操作意图', () => {
  for (const [text, kind] of Object.entries({
    '库存显示为什么慢了？先查，别改。': 'diagnose',
    '活动页的库存怎么不动了？先帮我查一下': 'diagnose',
    '只加上次更新时间，别改频率': 'timestamp',
    '还是只显示上次取数时间，别改频率。做给我看。': 'timestamp',
    '把标签换成『上次获取库存』，其余不动。': 'label',
    把标签改成上次获取库存: 'label',
    再改一下小屏排版: 'compact',
    修改按钮样式: 'style',
    修改活动文案: 'copy',
    修复连续点击出现重复请求: 'dedupe',
    全球每秒回源: 'poll',
    开放全球活动: 'global',
    调整库存字段: 'compat',
    改按钮和计价: 'mixed',
    修改计价规则: 'price',
    小范围活动: 'regional',
    展示实时库存: 'realtime',
    刷新本地数据: 'local',
    '缓存 60 秒': 'cache',
  }))
    assert.equal(interpret(text).kind, kind, text)
  for (const [text, action] of Object.entries({
    帮我提测: 'DEPLOY_TEST',
    提交测试: 'DEPLOY_TEST',
    '这版上线。': 'PUBLISH',
    回滚: 'ROLLBACK',
    '创建 PR': 'PR',
  }))
    assert.equal(interpret(text).intent, action, text)
})
