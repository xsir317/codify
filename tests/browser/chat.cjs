const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { strict: assert } = require('node:assert')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:14317'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
mkdirSync(output, { recursive: true })
const modes = process.argv.slice(2)
async function run(browser, width) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width, height: width < 600 ? 844 : 940 },
    locale: 'zh-CN',
  })
  const failures = []
  page.on('pageerror', (error) => failures.push(error.message))
  page.setDefaultTimeout(15000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息' })
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      '页面不应横向溢出',
    )
    await page.screenshot({ path: join(output, name + '-' + width + '.png') })
  }
  const send = async (text) => {
    await input.fill(text)
    await button('发送').click()
    await page.locator('.question').getByText(text, { exact: true }).last().waitFor()
  }
  const first = '库存为什么慢，先查别改'
  const follow = '那上次取数是什么时候？'
  const login = await page.request.post('/api/session', { data: { actorId: 'mira' } })
  assert.ok(login.ok())
  await page.goto('/#new')
  await input.waitFor({ timeout: 5000 })
  assert.equal(await input.inputValue(), '')
  assert.equal(await button('发起任务').count(), 0)
  await button(first).click()
  assert.equal(await input.inputValue(), first)
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await input.press('Shift+Enter')
  assert.equal(await input.inputValue(), first + '\n')
  await input.fill('')
  await shot('new')
  if (!modes.includes('entry')) {
    await send(first)
    await page.waitForURL('**/#thread/*')
    const url = page.url()
    await page
      .locator('.answer')
      .filter({ hasText: /库存|请求|轮询/ })
      .waitFor()
    await send(follow)
    await page
      .locator('.answer')
      .filter({ hasText: /运行时/ })
      .waitFor()
    assert.equal(page.url(), url)
    await page.reload()
    await page
      .locator('.answer')
      .filter({ hasText: /运行时/ })
      .waitFor()
    assert.deepEqual(await page.locator('.question p').allTextContents(), [first, follow])
    assert.equal(await page.locator('.answer').count(), 2)
    assert.equal(await page.locator('.diff,.delivery').count(), 0)
    await shot('readonly')
  }
  assert.deepEqual(failures, [])
  await page.close()
  console.log(width + 'px 工作台对话通过')
}
async function main() {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || undefined,
    headless: true,
  })
  try {
    for (const width of [1440, 390]) await run(browser, width)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
