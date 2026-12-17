const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { strict: assert } = require('node:assert')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4317'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
mkdirSync(output, { recursive: true })
const modes = process.argv.slice(2)
const scenario = (name) => !modes.length || modes.includes(name)
async function run(browser, width) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width, height: width < 600 ? 844 : 940 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  const page = await context.newPage()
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
  if (scenario('sync')) {
    await button('检查开发环境').click({ timeout: 2000 })
    await button('发送').click()
    await page.locator('.answer').filter({ hasText: '上报建议' }).waitFor()
    await input.fill('我的草稿')
    await button('主干与环境').click()
    await button('查看主干变化').click()
    await page
      .locator('.answer')
      .filter({ hasText: /主干有更新|当前已是最新主干/ })
      .waitFor()
    assert.equal(await input.inputValue(), '我的草稿')
    await button('主干与环境').click()
    await shot('main-menu')
    await button('同步主干').click()
    await page.locator('.question').getByText('同步主干', { exact: true }).waitFor()
    await page
      .locator('.answer')
      .filter({ hasText: /已同步最新主干|无需重复同步/ })
      .waitFor()
    assert.equal(await input.inputValue(), '我的草稿')
    await input.fill('')
    await shot('main-result')
    await close()
    await page.goto('/#new')
  }
  if (scenario('closed') || scenario('readonly') || scenario('redirect')) {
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
    if (scenario('redirect')) {
      const { runs } = await (await page.request.get('/api/threads/' + url.split('/').at(-1))).json()
      await page.goto('/#task/' + runs[0].id)
      await page.waitForURL(url, { timeout: 5000 })
      await page
        .locator('.answer')
        .filter({ hasText: /运行时/ })
        .waitFor()
      assert.deepEqual(await page.locator('.question p').allTextContents(), [first, follow])
    }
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
      assert.equal(await input.inputValue(), '')
      assert.doesNotMatch(await page.locator('.welcome').innerText(), /最新的 main/)
      const creation = page.waitForRequest(
        (req) => req.method() === 'POST' && req.url().endsWith('/api/threads'),
      )
      await send('下单时是否校验？')
      const { clientMessageId, ...body } = (await creation).postDataJSON()
      assert.ok(clientMessageId)
      assert.deepEqual(body, { project: 'activity', sourceId: id, text: '下单时是否校验？' })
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
  // Only vary the time projection of the thread just created by this test.
  // Creation, history, review, delivery and closing use the real sample API.
  const expired = { status: 'EXPIRED', expiring: false, expiresAt: '2025-01-02T08:00:00Z' }
  const expiredTitle = '此工作会话已过期'
  const sessionSnapshot = async (tab, session) => {
    const endpoint = '**/api/threads/' + page.url().split('/').at(-1)
    await tab.route(endpoint, async (route) => {
      const response = await route.fetch()
      const thread = await response.json()
      await route.fulfill({ response, json: { ...thread, session: session() } })
    })
  }
  const expiredForm = async (action) => {
    await button(action).waitFor()
    const tab = await context.newPage()
    try {
      await sessionSnapshot(tab, () => expired)
      await tab.goto(page.url())
      await tab.getByText(expiredTitle, { exact: true }).waitFor({ timeout: 5000 })
      assert.equal(await tab.getByRole('button', { name: action }).count(), 0)
      assert.ok(await tab.getByRole('button', { name: '放弃本轮' }).isVisible())
      if (action === '提交修订')
        assert.ok(await tab.getByRole('button', { name: '提交复核申请' }).isVisible())
    } finally {
      await tab.unrouteAll({ behavior: 'wait' })
      await tab.close()
    }
  }
  if (scenario('session')) {
    await start('activity', timestamp)
    await version(1).waitFor()
    await button('提交测试').waitFor()
    let session = { status: 'DORMANT', expiring: true, expiresAt: '2031-01-02T08:00:00Z' }
    await sessionSnapshot(page, () => session)
    const composer = page.locator('.composer')
    const warning = composer.getByText(/预计.*2031年1月2日.*过期/)
    await warning.waitFor({ timeout: 6000 })
    await shot('expiring')
    session = { status: 'ACTIVE', expiring: false, expiresAt: '2031-01-09T08:00:00Z' }
    await send(follow)
    await warning.waitFor({ state: 'hidden' })
    await input.fill('未发送的旧草稿')
    const atEnd = () =>
      page.getByRole('log').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2)
    assert.ok(await atEnd(), '发出追问后应能看到完整答复')
    session = expired
    await composer.getByText(expiredTitle, { exact: true }).waitFor()
    assert.ok(await atEnd(), '过期提示不能遮挡最新答复')
    assert.equal(await input.count(), 0)
    assert.equal(await button('发送').count(), 0)
    assert.match(await composer.innerText(), /最新的 main.*未合并/)
    assert.equal(await page.locator('.chat-header .badge').innerText(), '打开')
    assert.deepEqual(await page.locator('.question p').allTextContents(), [timestamp, follow])
    await shot('expired')
    await version(1).click()
    await page.keyboard.press('Escape')
    await button('提交测试').click()
    await button('确认提测 V1').waitFor()
    await button('取消').click()
    const posts = []
    const recordPost = (req) => {
      if (req.method() === 'POST') posts.push(req.url())
    }
    page.on('request', recordPost)
    await button('新开关联对话').click()
    assert.equal(await input.inputValue(), '')
    assert.match(await page.locator('.welcome').innerText(), /最新的 main/)
    assert.ok(await button('发送').isDisabled())
    assert.equal(await page.locator('.question').count(), 0)
    await input.fill('新需求')
    await shot('linked')
    const source = page.getByRole('link', { name: '查看原任务' })
    assert.equal(await source.getAttribute('href'), new URL(page.url()).hash)
    assert.equal(await source.getAttribute('target'), '_blank')
    await button('取消关联').click()
    page.off('request', recordPost)
    assert.equal(await input.count(), 0)
    assert.deepEqual(posts, [])
    const id = page.url().split('/').at(-1)
    await page.route('**/api/threads', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const rows = await response.json()
      await route.fulfill({
        response,
        json: rows.map((row) => (row.id === id ? { ...row, session } : row)),
      })
    })
    await navigate('我的任务')
    const row = page.locator('.task-row').filter({ hasText: id.slice(0, 8) })
    await row.getByText('工作会话已过期').waitFor()
    await row.click()
    await button('新开关联对话').waitFor()
    await page.reload()
    await button('新开关联对话').waitFor()
    await close()
    assert.equal(await button('新开关联对话').count(), 0)
    await page.unrouteAll({ behavior: 'wait' })
  }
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
    for (const stage of ['修复前失败', '修复后通过', '回归通过'])
      await dialog.getByText(stage, { exact: true }).waitFor()
    await shot('checks')
    await page.keyboard.press('Escape')
    await close()
  }
  if (scenario('scope')) {
    await start('pr', first)
    await send('改按钮和计价')
    await expiredForm('只改样式，两项独立')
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
  if (scenario('cancel')) {
    await start('pr', '全球每秒回源')
    await page.getByText('执行已暂停', { exact: true }).waitFor()
    const path = '/api/threads/' + page.url().split('/').at(-1)
    const { runs } = await (await page.request.get(path)).json()
    const run = runs[0]
    const request = page.waitForRequest('**/api/tasks/' + run.id + '/cancel')
    await button('放弃本轮').click()
    assert.deepEqual((await request).postDataJSON(), {
      version: run.version,
      revisionId: run.revisionId,
    })
    await page.locator('.run').getByText('已取消', { exact: true }).waitFor()
    await send('改成 15 秒会怎样？')
    await close()
  }
  const results = async (expand = true) => {
    const toggle = page.locator('.result-toggle')
    if (width < 1121 && (await toggle.getAttribute('aria-expanded')) !== String(expand))
      await toggle.click()
  }
  const progress = (n, state) =>
    page
      .locator('.release-state')
      .filter({ hasText: 'V' + n + ' · ' + state })
      .waitFor()
  const currentTest = page.locator('.next-step').getByRole('link', { name: '打开模拟测试页' })
  const deploy = async (n, byMessage = false) => {
    if (byMessage) await send('帮我提测')
    else await button('提交测试').click()
    await button('确认提测 V' + n).click()
    await progress(n, '测试中')
  }
  const publish = async (n, byMessage = false) => {
    if (byMessage) await send('这版上线')
    else await button('发布上线').click()
    await button('确认效果并发布 V' + n).waitFor()
    assert.match(await dialog.innerText(), /模拟/)
    await shot('publish')
    await button('确认效果并发布 V' + n).click()
    await progress(n, '已上线')
  }
  if (scenario('release')) {
    await start('activity', first)
    await send(timestamp)
    await version(1).waitFor()
    await progress(1, '开发中 · 未测试')
    assert.equal(await currentTest.count(), 0)
    assert.equal(await button('发布上线').count(), 0)
    await deploy(1, true)
    await page
      .locator('.next-step')
      .getByText(/全部改动.*测试环境/)
      .waitFor()
    assert.ok(await currentTest.isVisible(), '应能从测试中状态直接查看本版效果')
    const firstTestUrl = await currentTest.getAttribute('href')
    await shot('testing')
    const test = page.waitForEvent('popup')
    await currentTest.click()
    const preview = await test
    await preview.getByRole('heading', { name: '模拟测试环境 · V1' }).waitFor()
    await preview
      .locator('.sample-page')
      .getByText(/上次更新时间/)
      .waitFor()
    await preview.close()
    await results()
    const link = page.getByRole('link', { name: '打开测试页' })
    assert.equal(await link.getAttribute('href'), firstTestUrl)
    await results(false)
    await send('测试问为什么切到后台再回来，时间没变？')
    await button('发布上线').waitFor()
    await progress(1, '测试中')
    await send(label)
    await version(2).waitFor()
    await progress(2, '开发中 · 未测试')
    assert.equal(await currentTest.count(), 0)
    await page
      .locator('.next-step')
      .getByText(/测试环境仍是 V1.*V2.*未测试.*不能上线/)
      .waitFor()
    await shot('untested')
    await send('这版上线')
    await page
      .locator('.next-step')
      .getByText(/V1.*V2.*不能上线/)
      .waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(await button('发布上线').count(), 0)
    await deploy(2)
    assert.notEqual(await currentTest.getAttribute('href'), firstTestUrl)
    await publish(2, true)
    assert.equal(await currentTest.count(), 0)
    await results()
    assert.equal(await button('回滚线上').count(), 0)
    await results(false)
    await send(compact)
    await version(3).waitFor()
    await progress(3, '开发中 · 未测试')
    await deploy(3)
    await publish(3)
    await send('撤回')
    await page
      .locator('.answer')
      .filter({ hasText: /撤销本轮修改/ })
      .waitFor()
    assert.equal(await dialog.count(), 0)
    await results()
    await button('回滚线上').click()
    assert.match(await dialog.innerText(), /V3/)
    await button('确认回滚至 V2').click()
    await page
      .locator('.environment')
      .filter({ hasText: /已模拟回滚/ })
      .waitFor()
    await page.reload()
    await results()
    await page
      .locator('.environment')
      .filter({ hasText: /已模拟回滚/ })
      .waitFor()
    assert.match(await page.locator('.environment').innerText(), /测试\s*V3/)
    assert.match(await page.locator('.environment').innerText(), /线上\s*V2/)
    assert.equal(await page.locator('.release-entry').count(), 6)
    await shot('rollback')
    await results(false)
    await send('那上次取数是什么时候？')
    await close()
    await page.reload()
    await button('关联新对话').waitFor()
    assert.equal(await button('发布上线').count(), 0)
  }
  if (scenario('overwrite') && width === 1440) {
    await start('activity', timestamp)
    await version(1).waitFor()
    await deploy(1)
    const old = await page.getByRole('link', { name: '打开测试页' }).getAttribute('href')
    await button('发布上线').click()
    await button('确认效果并发布 V1').waitFor()
    const second = await browser.newPage({ baseURL, locale: 'zh-CN' })
    try {
      assert.ok((await second.request.post('/api/session', { data: { actorId: 'lin' } })).ok())
      await second.goto('/#new')
      await second.getByLabel('消息', { exact: true }).fill('修改按钮样式')
      await second.getByRole('button', { name: '发送', exact: true }).click()
      await second.getByRole('button', { name: '提交测试', exact: true }).click()
      assert.match(await second.getByRole('dialog').innerText(), /其他任务/)
      await second.getByRole('button', { name: '确认提测 V1' }).click()
      await second.getByText(/没有模拟发布权/).waitFor()
      await dialog.getByText(/条件已变化/).waitFor()
      assert.equal(await button('确认效果并发布 V1').isDisabled(), true)
      await button('取消').click()
      await page
        .locator('.composer')
        .getByText(/共享测试环境已更新/)
        .waitFor()
      await progress(1, '开发中 · 未测试')
      assert.equal(await currentTest.count(), 0)
      const original = page.url()
      await page.goto('/' + old)
      await page.getByText(/共享测试环境已变化/).waitFor()
      assert.equal(await page.locator('.sample-page').count(), 0)
      assert.doesNotMatch(await page.locator('main').innerText(), /林夏|修改按钮样式/)
      await page.goto(original)
      await deploy(1)
      assert.notEqual(await page.getByRole('link', { name: '打开测试页' }).getAttribute('href'), old)
      await close()
    } finally {
      await second.close()
    }
  }
  if (scenario('recovery') && width === 1440) {
    await start('activity', timestamp)
    await version(1).waitFor()
    await button('提交测试').waitFor()
    const endpoint = '/api/threads/' + page.url().split('/').at(-1)
    const thread = await (await page.request.get(endpoint)).json()
    const api = endpoint + '/releases'
    const original = await (await page.request.get(api)).json()
    const binding = 'b'.repeat(64)
    const calls = []
    // Inject a lost receipt while the last thread snapshot still allows closing.
    let plan = {
      ...original,
      progress: '待核对',
      next: 'CHECK',
      hint: '交付结果未知',
      actions: { ...original.actions, CHECK: { binding } },
    }
    await page.route('**' + api, async (route) => {
      if (route.request().method() === 'POST') {
        calls.push(route.request().postDataJSON())
        plan = {
          ...original,
          live: { number: 1, generation: 1 },
          actions: { ...original.actions, ROLLBACK: { recheckCandidateId: thread.candidates[0].id } },
        }
      }
      await route.fulfill({ json: plan })
    })
    await page.route('**' + endpoint + '/recheck', async (route) => {
      calls.push(route.request().postDataJSON())
      await route.fulfill({ json: thread })
    })
    await page.reload()
    await button('核对实际结果').waitFor()
    assert.equal(await button('关闭任务').isDisabled(), true)
    assert.equal(await button('提交测试').count(), 0)
    await button('核对实际结果').click()
    await button('重新评审回滚版本').click()
    await page.waitForResponse('**' + api)
    assert.deepEqual(calls, [
      { action: 'CHECK', binding },
      { version: thread.version, candidateId: thread.candidates[0].id },
    ])
    await page.unroute('**' + api)
    await close()
  }
  if (scenario('risk')) {
    await start('activity', '开放全球活动')
    await page.getByText('交付已暂停', { exact: true }).waitFor()
    await version(1).waitFor()
    assert.equal(await button('提交测试').count(), 0)
    const url = '/api/threads/' + page.url().split('/').at(-1)
    const thread = await (await page.request.get(url)).json()
    const run = thread.runs[0]
    const dave = await browser.newPage({ baseURL, viewport: { width, height: 844 }, locale: 'zh-CN' })
    try {
      assert.ok((await dave.request.post('/api/session', { data: { actorId: 'dave' } })).ok())
      await dave.goto('/#alerts')
      const decide = async (reason, action, yes) => {
        const control = (name) => dave.getByRole('button', { name, exact: true })
        await control('刷新').click()
        await control('查看预警 ' + run.id.slice(0, 8)).click()
        await dave.getByLabel('裁决理由或修订建议').fill(reason)
        await control(action).click()
        await control(yes).click()
        await dave.getByRole('status').first().waitFor()
      }
      await decide('建议缓存 60 秒后再复核。', '退回修改', '确认退回')
      await page.getByLabel('修订方案').waitFor()
      await expiredForm('提交修订')
      await send('改成 15 秒会怎样？')
      assert.equal(await version(2).count(), 0)
      assert.equal(await page.getByLabel('我的修订说明').inputValue(), '')
      await page.getByLabel('修订方案').selectOption('cache')
      await page.getByLabel('我的修订说明').fill('库存结果在页面内缓存 60 秒，重新检查。')
      await button('提交修订').click()
      await version(2).waitFor()
      await page.getByText('交付已暂停', { exact: true }).waitFor()
      assert.equal(await button('提交测试').count(), 0)
      await decide('新版风险已核对，可以按授权继续。', '批准本次', '确认批准')
      await button('提交测试').waitFor()
      assert.equal(await page.locator('.release-entry').count(), 0)
      await deploy(2)
      await publish(2)
      await close()
    } finally {
      await dave.close()
    }
  }
  if (scenario('brand')) {
    await start('brand', timestamp)
    await version(1).waitFor()
    await deploy(1)
    await button('请求品牌验收').click()
    await page.locator('.composer').getByText(/等待/).first().waitFor()
    assert.equal(await button('发布上线').count(), 0)
    const id = page.url().split('/').at(-1)
    const carol = await browser.newPage({ baseURL, viewport: { width, height: 844 }, locale: 'zh-CN' })
    try {
      assert.ok((await carol.request.post('/api/session', { data: { actorId: 'carol' } })).ok())
      await carol.goto('/#checkpoints')
      const approval = carol.locator('.brand-request').filter({ hasText: id.slice(0, 8) })
      await approval.getByRole('button', { name: '验收通过' }).click()
      await carol.getByText('已记录品牌验收结果').waitFor()
    } finally {
      await carol.close()
    }
    await publish(1)
    await close()
  }

  assert.deepEqual(failures, [])
  await context.close()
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
