const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

// This scenario publishes and restores sample configuration. Use a disposable
// local demo, separate from the developer's normal workbench.
const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4381'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
const endpoint = '/api/admin/projects/order-center/setup'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const desktop = { width: 1440, height: 940 }
const mobile = { width: 390, height: 844 }

async function main() {
  assert.ok(
    /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL) && !baseURL.endsWith(':4317'),
    '请指定独立的本机演示环境',
  )
  mkdirSync(output, { recursive: true })
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.BROWSER_CHANNEL || undefined,
  })
  const errors = []
  async function actor(actorId) {
    const page = await browser.newPage({ baseURL, viewport: desktop, locale: 'zh-CN' })
    page.setDefaultTimeout(14000)
    page.on('pageerror', (error) => errors.push(error.message))
    assert.ok((await page.request.post('/api/session', { data: { actorId } })).ok())
    return page
  }
  async function shot(page, name) {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      '页面横向溢出',
    )
    await page.screenshot({ path: join(output, 'setup-' + name + '.png') })
  }
  try {
    const dev = await actor('mira')
    const admin = await actor('alice')
    const read = async () => (await admin.request.get(endpoint)).json()
    const first = await read()
    assert.equal(first.draft, undefined, '保留已有配置草稿，请使用独立样本')
    const original = first.history.at(-1)
    const { version, config, environmentVersion } = original
    assert.equal((await dev.request.get(endpoint)).status(), 403)
    await dev.goto('/#new')
    const send = async (text) => {
      await dev.getByRole('textbox', { name: '消息' }).fill(text)
      await button(dev, '发送').click()
      await dev.locator('.question').getByText(text, { exact: true }).last().waitFor()
    }
    await send('检查开发环境')
    await dev.locator('.answer').filter({ hasText: '上报建议' }).waitFor()
    await send('修改按钮样式')
    await button(dev, '提交测试').waitFor()
    await admin.goto('/#settings')
    const panel = admin.locator('.setup-panel')
    const image = panel.getByLabel('开发镜像')
    await image.waitFor()
    await image.selectOption('demo/missing:1')
    await panel.getByLabel('变更原因').fill('验证失败时保留线上配置')
    await button(panel, '保存配置草稿').click()
    await button(panel, '验证配置').click()
    await panel.getByRole('alert').filter({ hasText: '没有该镜像' }).waitFor()
    assert.equal(await panel.getByRole('button', { name: /确认启用/ }).count(), 0)
    await button(panel, '放弃草稿').click()
    await panel.getByText(/已放弃草稿/).waitFor()
    assert.deepEqual((await read()).history, first.history)
    const suggestion = admin
      .locator('article')
      .filter({ hasText: '样本手册中的检查命令已过时' })
      .filter({ hasText: '环境 V' + environmentVersion + ' ·' })
    await button(suggestion, '标记已处理').click()
    await suggestion.getByText('已处理', { exact: true }).waitFor()
    assert.deepEqual((await read()).history, first.history)
    await admin.setViewportSize(mobile)
    await image.selectOption(config.image === 'demo/node:22' ? 'demo/node:24' : 'demo/node:22')
    await panel.getByLabel('变更原因').fill('在保留现有草稿时升级开发环境')
    await button(panel, '保存配置草稿').click()
    await button(panel, '验证配置').click()
    await button(panel, '确认启用 v' + (version + 1)).waitFor()
    await shot(admin, 'mobile')
    await button(panel, '确认启用 v' + (version + 1)).click()
    await panel.getByText(/已启用配置/).waitFor()
    assert.equal((await read()).history.at(-1).environmentVersion, environmentVersion + 1)
    const check = button(dev, '重新检查环境（模拟）')
    await check.waitFor()
    await dev.locator('.next-step').filter({ hasText: '重新运行环境检查' }).waitFor()
    await shot(dev, 'recheck')
    await check.click()
    await button(dev, '提交测试').waitFor()
    assert.equal(await button(dev, '发布上线').count(), 0)
    await admin.setViewportSize(desktop)
    await panel.locator('summary').click()
    await button(panel, '以 v' + version + ' 起草').click()
    await button(panel, '保存配置草稿').click()
    await button(panel, '验证配置').click()
    await button(panel, '确认启用 v' + (version + 2)).click()
    await panel.getByText(/已启用配置/).waitFor()
    const restored = (await read()).history.at(-1)
    assert.deepEqual(restored.config, config)
    assert.equal(restored.environmentVersion, environmentVersion + 2)
    await image.scrollIntoViewIfNeeded()
    await shot(admin, 'desktop')
    await check.click()
    await button(dev, '提交测试').click()
    await button(dev, '确认提测 V1').click()
    await dev.locator('.release-state').filter({ hasText: 'V1 · 测试中' }).waitFor()

    const answer = (hasText) => dev.locator('.answer').filter({ hasText })
    await send('核对测试账号活动资格')
    const denied = answer('没有测试数据只读权限')
    await denied.waitFor()
    await admin.locator('#test-reader').selectOption('mira')
    await button(admin, '授予查询权限').click()
    await admin.getByRole('status').filter({ hasText: '已授予米娅只读查询权限' }).waitFor()
    try {
      await send('排查测试账号活动资格')
      await answer(/当前提测版本为 V1.*活动开放地区为NZ、PT.*测试账号地区为 JP/).waitFor()
      await shot(dev, 'test-data')
    } finally {
      await button(admin, '撤销查询权限').click()
      await admin.getByRole('status').filter({ hasText: '已撤销米娅的查询权限' }).waitFor()
    }
    const hidden = answer('原结果已隐藏')
    await hidden.waitFor()
    assert.doesNotMatch(await dev.getByRole('log').innerText(), /NZ、PT|测试账号地区为 JP/)
    await dev.reload()
    await hidden.waitFor()
    await send('请排查测试账号活动资格')
    await denied.nth(1).waitFor()
    assert.doesNotMatch(await dev.getByRole('log').innerText(), /NZ、PT|测试账号地区为 JP/)
    await shot(dev, 'revoked')
    await button(dev, '关闭任务').click()
    await button(dev, '确认关闭').click()
    await button(dev, '关联新对话').waitFor()
    assert.deepEqual(errors, [])
    console.log('项目设置、草稿失败保护、建议、环境重检、恢复版本及测试数据授权与撤销通过', output)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
