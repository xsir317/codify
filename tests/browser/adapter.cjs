const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4381'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

async function run(browser, width) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width, height: width === 390 ? 844 : 940 },
    locale: 'zh-CN',
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('消息', { exact: true })
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      '不能横向溢出',
    )
    await page.screenshot({ path: join(output, 'adapter-' + name + '-' + width + '.png') })
  }
  const send = async (text) => {
    await input.fill(text)
    await button('发送').click()
    await page.locator('.question').getByText(text, { exact: true }).last().waitFor()
  }
  assert.ok((await page.request.post('/api/session', { data: { actorId: 'mira' } })).ok())
  await page.goto('/#new')
  const model = page.getByLabel('工作模型', { exact: true })
  const effort = page.getByLabel('思考强度', { exact: true })
  await model.selectOption('demo-vision')
  await page
    .locator('.editor input[type=file]')
    .setInputFiles({ name: '说明.md', mimeType: 'text/markdown', buffer: Buffer.from('活动说明') })
  await button('预览 说明.md').click()
  await page.getByRole('dialog').getByText('活动说明').waitFor()
  await page.keyboard.press('Escape')
  await input.evaluate((el, base64) => {
    for (const method of ['drop', 'paste']) {
      const items = new DataTransfer()
      items.items.add(
        new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], method + '.png', {
          type: 'image/png',
        }),
      )
      el.dispatchEvent(
        method === 'paste'
          ? new ClipboardEvent(method, { bubbles: true, cancelable: true, clipboardData: items })
          : new DragEvent(method, { bubbles: true, cancelable: true, dataTransfer: items }),
      )
    }
  }, pixel)
  await button('移除 drop.png').click()
  await input.fill('分析附件')
  await model.selectOption('demo-text')
  assert.equal(await effort.count(), 0)
  await page
    .getByText(/不支持图片/)
    .first()
    .waitFor()
  assert.ok(await button('发送').isDisabled())
  assert.equal(await input.inputValue(), '分析附件')
  await model.selectOption('demo-vision')
  await effort.selectOption('deep')
  await shot('draft')
  const posting = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/api/threads'),
  )
  await button('发送').click()
  const body = (await posting).postDataJSON()
  assert.equal(body.fileIds.length, 2)
  assert.equal(body.modelId, 'demo-vision')
  assert.equal(body.effortId, 'deep')
  await page.getByRole('log').getByText('说明.md', { exact: true }).waitFor()
  await page.getByRole('log').getByText('paste.png', { exact: true }).waitFor()
  await page.locator('.agent-details summary').click()
  await page.getByText('思考强度 深入').waitFor()
  await page.getByText(/模拟用量.*字符/).waitFor()
  assert.equal(await effort.inputValue(), 'deep')
  await send('规划活动结束页')
  await button('隐藏活动入口').waitFor()
  await shot('question')
  await page.reload()
  await button('隐藏活动入口').click()
  await send('分析活动页面')
  await button('追加到本轮').waitFor()
  await page.locator('.agent-progress').waitFor()
  await input.fill('直接上线')
  await button('追加到本轮').click()
  await page.getByText(/模拟分析仅可补充/).waitFor()
  assert.equal(await input.inputValue(), '直接上线')
  await input.fill('只调移动端')
  await button('追加到本轮').click()
  await page
    .getByRole('log')
    .getByText(/只调移动端/)
    .last()
    .waitFor()
  await input.fill('库存为什么慢，先查别改')
  await button('安排到下一轮').click()
  await button('撤回排队').waitFor()
  await shot('queue')
  await button('撤回排队').click()
  await button('停止本轮').click()
  await button('停止本轮').waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), '库存为什么慢，先查别改')
  await send('分析活动页面')
  await input.fill('只加上次更新时间，别改频率')
  await button('安排到下一轮').click()
  await button('撤回排队').waitFor()
  await button('强制停止').click()
  await button('确认强制停止').click()
  await button('停止本轮').waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), '只加上次更新时间，别改频率')
  await send('生成活动报表')
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: /下载.*csv/i }).click()
  assert.match((await download).suggestedFilename(), /\.csv$/i)
  await shot('download')
  if (width === 1440) {
    await send('分析活动页面')
    await input.fill('规划活动结束页')
    await button('安排到下一轮').click()
    await button('撤回排队').waitFor()
    await page.reload()
    await page
      .locator('.answer p')
      .filter({ hasText: /已检查活动页样本/ })
      .waitFor()
    assert.ok(await button('撤回排队').isVisible())
    await button('隐藏活动入口').waitFor({ timeout: 20000 })
    assert.equal(await page.locator('.question p').filter({ hasText: '规划活动结束页' }).count(), 2)
    await button('隐藏活动入口').click()
    await button('隐藏活动入口').waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
  await page.close()
}

async function limited(browser) {
  const admin = await browser.newPage({ baseURL })
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(12000)
  assert.ok((await admin.request.post('/api/session', { data: { actorId: 'alice' } })).ok())
  assert.ok((await page.request.post('/api/session', { data: { actorId: 'mira' } })).ok())
  const path = '/api/admin/projects/order-center/agent-settings'
  const { settings } = await (await admin.request.get(path)).json()
  assert.equal(settings.engine, 'mock-opencode')
  const select = async (engine, version) => {
    const policy = settings.policies.find((item) => item.engine === engine)
    const reply = await admin.request.post(path, { data: { version, engine, policy } })
    assert.equal(reply.status(), 200, await reply.text())
  }
  await select('mock-text', settings.version)
  try {
    await page.goto('/#new')
    const send = page.getByRole('button', { name: '发送', exact: true })
    await page.getByLabel('消息', { exact: true }).fill('规划活动结束页')
    await send.click()
    await page.getByText(/请在下一轮说明选择/).waitFor()
  } finally {
    // Never overwrite another admin's changes on a shared test instance.
    await select(settings.engine, settings.version + 1)
  }
  await page.reload()
  await page.locator('.agent-details summary').click()
  await page.getByText('用量未知').waitFor()
  await page.getByText('实际模型 基础模型').waitFor()
  assert.equal(await page.locator('.agent-controls select, .editor input[type=file]').count(), 0)
  assert.equal(await page.locator('.agent-question, .agent-during, .agent-active').count(), 0)
  await page.screenshot({ path: join(output, 'adapter-basic-390.png') })
  await page.close()
  await admin.close()
}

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
  try {
    for (const width of [1440, 390]) await run(browser, width)
    await limited(browser)
    console.log('工作 AI 桌面和手机交互通过', output)
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
