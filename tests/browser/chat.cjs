const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { strict: assert } = require('node:assert')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:14317'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
mkdirSync(output, { recursive: true })
const modes = process.argv.slice(2)
const scenario = (name) => !modes.length || modes.includes(name)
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
  const navigate = async (name) => {
    if (width < 801) await button('切换侧栏').click()
    await button(name).click()
  }
  const close = async () => {
    await button('关闭任务').click()
    await button('确认关闭').click()
    await button('关联新对话').waitFor()
    assert.equal(await input.count(), 0)
  }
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
  if (scenario('closed') || scenario('readonly')) {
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
    if (scenario('closed')) {
      const id = url.split('/').at(-1)
      await navigate('我的任务')
      await page
        .locator('main .task-row')
        .filter({ hasText: id.slice(0, 8) })
        .click()
      await page.waitForURL(url)
      await send('这会影响实际下单吗？')
      await page.locator('.answer').filter({ hasText: /后端/ }).waitFor()
      await close()
      await navigate('我的任务')
      await button('已关闭').click()
      await page
        .locator('main .task-row')
        .filter({ hasText: id.slice(0, 8) })
        .click()
      await button('关联新对话').click()
      await send('下单时是否校验？')
      await page.getByRole('link', { name: '查看原任务' }).waitFor()
      assert.notEqual(page.url(), url)
      await close()
      await shot('closed')
    }
  }
  const start = async (project, text) => {
    await page.goto('/#new')
    await page.getByLabel('选择项目').selectOption(project)
    await send(text)
    await page.waitForURL('**/#thread/*')
  }
  const timestamp = '只加上次更新时间，别改频率'
  const label = '把标签改成上次获取库存'
  const compact = '再改一下小屏排版'
  const version = (n) => button('查看 V' + n + ' 差异')
  const dialog = page.getByRole('dialog')
  if (scenario('pr')) {
    await start('pr', '改成 15 秒会怎样？')
    await send('按刚才的改')
    assert.equal(await page.locator('.run').count(), 0)
    await send(timestamp)
    await version(1).click()
    await dialog
      .getByText(/上次更新时间/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    await send(label)
    await version(2).click()
    await button('相对 V1').click()
    assert.match(await dialog.locator('.old').first().innerText(), /上次更新时间/)
    assert.match(await dialog.locator('.added').first().innerText(), /上次获取库存/)
    await button('相对基线').click()
    assert.doesNotMatch(await dialog.locator('.old').first().innerText(), /上次更新时间/)
    await shot('compare')
    await page.keyboard.press('Escape')
    assert.equal(await button('提交测试').count(), 0)
    await button('创建本地 PR').click()
    assert.match(await dialog.innerText(), /V2/)
    await button('确认创建').click()
    await page.getByText('已创建模拟 PR', { exact: true }).first().waitFor()
    await send('测试问为什么切到后台再回来，时间没变？')
    await send(compact)
    await version(3).waitFor()
    await page.reload()
    await version(3).waitFor()
    await page.getByText('已创建模拟 PR', { exact: true }).first().waitFor()
    await shot('pr')
    await close()
    assert.equal(await button('创建本地 PR').count(), 0)
  }
  if (scenario('checks')) {
    await start('pr', '修复连续点击出现重复请求')
    await version(1).click()
    for (const stage of ['复现失败', '修复后通过', '回归通过'])
      await dialog.getByText(stage, { exact: true }).waitFor()
    await shot('checks')
    await page.keyboard.press('Escape')
    await close()
  }
  if (scenario('scope')) {
    await start('pr', '改按钮和计价')
    await button('只改样式，两项独立').click()
    await version(1).waitFor()
    await page.getByText('计价需求 · 草稿未发送', { exact: true }).waitFor()
    await close()
    assert.equal(await button('核对并发送').count(), 0)
  }
  if (scenario('pause')) {
    await start('pr', '全球每秒回源')
    await page.getByText('执行已暂停', { exact: true }).waitFor()
    await send('改成 15 秒会怎样？')
    await page
      .locator('.answer')
      .filter({ hasText: /本轮仅讨论/ })
      .waitFor()
    await shot('pause')
    await close()
    assert.equal(await button('停止本轮').count(), 0)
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
