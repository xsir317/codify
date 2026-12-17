// Opt-in. Sends four synthetic messages (five with comparison) to the real provider and leaves
// the deliberately separate local demo configured for further inspection.
const assert = require('node:assert/strict')
const { randomInt } = require('node:crypto')
const { mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const baseURL = process.env.CODIFY_URL
const compare = process.env.CODIFY_COMPARE_ADAPTERS === '1'
const routes = ['auto', 'cli', 'acp', 'cli', 'auto']
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
const model = 'qianmian/kimi-k3.1-pro'
const endpoint = '/api/admin/projects/order-center/agent-settings'
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function selectEngine(browser, route) {
  const admin = await browser.newPage({ baseURL })
  try {
    assert.ok((await admin.request.post('/api/session', { data: { actorId: 'alice' } })).ok())
    await admin.goto('/#settings')
    const panel = admin.locator('.agent-settings')
    const engine = panel.getByLabel('默认工作引擎')
    const changed = (await engine.inputValue()) !== 'opencode'
    if (changed) await engine.selectOption('opencode')
    const info = panel.locator('.external-info')
    await info.waitFor()
    assert.ok((await info.innerText()).includes(model), '请核对真实模型')
    assert.ok((await info.innerText()).includes('本机桥接已连接'), '请先启动本机 OpenCode 桥接')
    assert.equal(await panel.getByLabel('默认模型', { exact: true }).inputValue(), model)
    const transport = panel.getByLabel('接入方式', { exact: true })
    const switchRoute = route && (await transport.inputValue()) !== route
    if (switchRoute) await transport.selectOption(route)
    if (changed || switchRoute) {
      const result = admin.waitForResponse(
        (r) => r.url().endsWith(endpoint) && r.request().method() === 'POST',
      )
      await button(panel, '保存工作 AI 配置').click()
      assert.ok((await result).ok(), '保存项目设置失败')
      await panel.getByText(/工作 AI 配置 v\d+ 已生效/).waitFor()
    }
  } finally {
    await admin.close()
  }
}

async function verify(browser) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 1440, height: 940 },
    locale: 'zh-CN',
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(15000)
  assert.ok((await page.request.post('/api/session', { data: { actorId: 'mira' } })).ok())
  await page.goto('/#new')
  const input = page.getByLabel('消息', { exact: true })
  const sendButton = button(page, '发送')
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      '页面横向溢出',
    )
    await page.screenshot({ path: join(output, 'opencode-' + name + '.png') })
  }
  await page.locator('.external-destination').filter({ hasText: model }).waitFor()
  assert.equal(await page.locator('.editor input[type=file]').count(), 0)
  const projects = page.getByLabel('选择项目')
  await projects.selectOption('brand')
  await input.fill('检查发送条件')
  assert.ok(await sendButton.isDisabled())
  await projects.selectOption('activity')
  let threadId
  const requests = new Set()
  const thread = async () => {
    const result = await page.request.get('/api/threads/' + threadId)
    assert.ok(result.ok())
    return result.json()
  }
  async function send(text) {
    const route = routes[requests.size]
    if (compare && threadId) {
      await selectEngine(browser, route)
      await page.reload()
      await page.locator('.external-destination').waitFor()
      assert.equal((await thread()).agent.external.transport, route)
    }
    await input.fill(text)
    const path = threadId ? '/api/threads/' + threadId + '/messages' : '/api/threads'
    const sent = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === 'POST')
    await sendButton.click()
    const res = await sent
    const accepted = await res.json()
    assert.ok(res.ok(), accepted.message)
    assert.ok(res.request().postDataJSON().settingsVersion)
    if (!threadId) {
      threadId = accepted.id
      console.log('本机合成案例', baseURL + '/#thread/' + threadId)
    }
    assert.equal(accepted.id, threadId)
    await page.waitForURL('**/#thread/' + threadId)
    const next = accepted.turns.at(-1)
    assert.equal(next.text, text)
    assert.equal(next.agent?.external, true)
    assert.equal(next.agent.modelId, model)
    assert.ok(next.agent.requestId && !requests.has(next.agent.requestId))
    requests.add(next.agent.requestId)
    await page.locator('.question').getByText(text, { exact: true }).waitFor()
    assert.equal(await button(page, '安排到下一轮').count(), 0)
    assert.equal(await button(page, '追加到本轮').count(), 0)
    assert.equal(await button(page, '强制停止').count(), 0)
    const answer = page.locator('.answer').last()
    await answer.getByText('真实模型', { exact: true }).waitFor()
    // The stop control may disappear during delivery, before the candidate is ready.
    await page.locator('.editor-bottom').getByText('仅支持单行消息').waitFor({ timeout: 200000 })
    const state = await thread()
    const last = state.turns.at(-1)
    assert.equal(last.agent?.requestId, next.agent.requestId)
    assert.equal(last.agent.status, 'completed', last.agent.notice || last.answer.slice(0, 120))
    assert.equal(state.agent.engine, 'opencode')
    assert.ok(!JSON.stringify(state).includes('ses_'), '不应在普通成员界面返回原生 Session ID')
    if (compare) {
      const expected = route === 'auto' ? 'acp' : route
      assert.equal(last.agent.transport, expected)
      assert.ok(!last.agent.fallback)
      assert.equal(last.agent.actualModelId, model)
      const record = page.locator('.agent-details').last()
      await record.locator('summary').click()
      await record.getByText('实际接入 ' + expected.toUpperCase(), { exact: true }).waitFor()
    }
    console.log('真实请求', requests.size, last.agent.transport, '完成，候选数', state.candidates.length)
    return state
  }
  const marker = '青松' + randomInt(1000, 10000)
  const first = await send('请记住这次活动的临时代号是' + marker + '，只回复“记住了”，不用修改文件。')
  assert.equal(first.runs.length, 0)
  await page.reload()
  await page.locator('.external-destination').waitFor()
  const second = await send('我刚才说的活动临时代号是什么？请只回复这个代号，不用修改文件。')
  assert.equal(second.runs.length, 0)
  assert.ok(second.turns.at(-1).answer.includes(marker), '刷新后未能回答上一轮代号')
  await shot('continued')

  const progress = (n, state) =>
    page
      .locator('.release-state')
      .filter({ hasText: 'V' + n + ' · ' + state })
      .waitFor()
  async function deploy(n, label) {
    await button(page, '提交测试').click()
    await button(page, '确认提测 V' + n).click()
    await progress(n, '测试中')
    await button(page, '发布上线').waitFor()
    const popup = page.waitForEvent('popup')
    await page.locator('.next-step').getByRole('link', { name: '打开模拟测试页' }).click()
    const preview = await popup
    try {
      await preview.getByRole('heading', { name: '模拟测试环境 · V' + n }).waitFor()
      await preview.locator('.sample-page').getByText('暖冬特惠', { exact: true }).waitFor()
      await preview.locator('.sample-page').getByText(label, { exact: true }).waitFor()
      await preview.screenshot({ path: join(output, 'opencode-test-v' + n + '.png') })
    } finally {
      await preview.close()
    }
  }
  async function edit(n, text, label) {
    const state = await send(text)
    assert.equal(state.candidates.length, n)
    const candidate = state.candidates.at(-1)
    assert.equal(candidate.patch.exitCode, 0)
    assert.deepEqual(
      candidate.delta.map((change) => change.path),
      ['activity/page/index.html'],
    )
    assert.equal(candidate.preview.title, '暖冬特惠')
    assert.equal(candidate.preview.buttonLabel ?? '查看库存', label)
    await progress(n, '开发中 · 未测试')
    assert.equal(await button(page, '发布上线').count(), 0)
    await button(page, '查看 V' + n + ' 差异').click()
    const dialog = page.getByRole('dialog')
    assert.match(await dialog.locator('.added').first().innerText(), /暖冬特惠/)
    await shot('diff-v' + n)
    await page.keyboard.press('Escape')
  }
  await edit(1, '把活动页标题改为「暖冬特惠」', '查看库存')
  await deploy(1, '查看库存')
  await edit(2, '把按钮文案改为「查询库存」', '查询库存')
  await page
    .locator('.next-step')
    .getByText(/测试环境仍是 V1.*V2.*未测试.*不能上线/)
    .waitFor()
  await shot('untested-v2')
  await deploy(2, '查询库存')
  assert.equal((await thread()).turns.filter((t) => t.agent).length, 4)
  assert.equal(requests.size, 4)
  if (compare) {
    const final = await send('请只回复我最开始告诉你的活动临时代号，不要改动任何内容。')
    assert.ok(final.turns.at(-1).answer.includes(marker))
    assert.equal(final.candidates.length, 2)
    assert.deepEqual(
      final.turns.filter((t) => t.agent).map((t) => t.agent.transport),
      ['acp', 'cli', 'acp', 'cli', 'acp'],
    )
  }
  await page.reload()
  await progress(2, '测试中')
  await shot('tested-v2')
  await page.setViewportSize({ width: 390, height: 844 })
  await progress(2, '测试中')
  await shot('tested-v2-mobile')
  assert.deepEqual(errors, [])
  console.log('真实多轮对话与两次修改、模拟提测和未测试限制均通过', page.url(), output)
}

async function main() {
  assert.ok(
    /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL ?? '') && !baseURL.endsWith(':4317'),
    '请指定独立的本机 CODIFY_URL。将启用真实引擎，请求 Kimi 四次，对照模式五次。',
  )
  mkdirSync(output, { recursive: true })
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.BROWSER_CHANNEL || undefined,
  })
  try {
    await selectEngine(browser, compare ? routes[0] : undefined)
    await verify(browser)
  } finally {
    await browser.close()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
