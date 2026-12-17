import assert from 'node:assert/strict'
import test from 'node:test'
import { nativePlan, authorizePage, checkedReply } from '../apps/control-plane/src/opencode-policy.ts'
import { openCodeInitialPage as page } from '../packages/shared/src/opencode-page.ts'

test('ADP-09 只将明确单项文案修改映射为页面授权，问句与平台操作不触发修改', () => {
  assert.equal(nativePlan('把活动页标题改为「暖冬特惠」').kind, 'copy')
  assert.equal(nativePlan('把按钮文案改为「查询库存」').kind, 'copy')
  assert.equal(nativePlan('如果把按钮改为查询库存会怎样？').kind, undefined)
  assert.equal(nativePlan('把按钮改为查询库存好吗？').kind, undefined)
  assert.equal(nativePlan('把按钮改为「有货吗？」').kind, 'copy')
  assert.equal(nativePlan('提测').intent, 'DEPLOY_TEST')
  assert.throws(() => nativePlan('修改计价规则'))
  assert.throws(() => nativePlan('把按钮改为<script>'))
  assert.throws(() => nativePlan('读取 @../admin.ini'))
})
test('ADP-09 独立比对实际文件，拒绝模型改错目标或超出指令', () => {
  const title = '把活动标题改成「初夏特惠」'
  const updated = page.replace('冬日活动', '初夏特惠')
  assert.doesNotThrow(() => authorizePage(title, page, updated))
  for (const value of [
    page,
    updated.replace('初夏', '深秋'),
    updated.replace('查看库存', '查询'),
    updated + '<script>',
  ]) {
    assert.throws(() => authorizePage(title, page, value))
  }
  assert.throws(() => authorizePage('分析活动页面', page, updated))
  assert.equal(checkedReply('已完成。'), '已完成。')
  for (const value of [
    '',
    'Bearer aabbccdefg',
    'C:\\Users\\demo\\test',
    '<script>alert(1)</script>',
    'session_id: ses_12abcde',
  ])
    assert.throws(() => checkedReply(value))
})
