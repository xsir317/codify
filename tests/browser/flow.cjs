const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { strict: assert } = require('node:assert')
const { mkdirSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

async function run(modes) {
  const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4317'
  const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
  mkdirSync(output, { recursive: true })
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || undefined,
    headless: true,
  })
  try {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1440, height: 940 },
      locale: 'zh-CN',
    })
    const failures = []
    page.on('pageerror', (error) => failures.push(error.message))
    page.setDefaultTimeout(10000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    const shot = (name) => page.screenshot({ path: join(output, name + '.png'), fullPage: true })
    const visible = async (text) => page.getByText(text, { exact: true }).first().waitFor()
    await page.goto('/')
    const switchTo = async (name) => {
      await button('切换演示身份').click()
      await button('切换为 ' + name).click()
      await page.locator('.account b').filter({ hasText: name }).waitFor()
      await button('发起任务').waitFor()
    }
    const start = async (name) => {
      await button(name).click()
      await button('发起任务').click()
      await page.waitForURL('**/#task/*')
    }
    if (modes.includes('recheck')) {
      await switchTo('林夏')
      await start('修改活动文案')
      await button('创建本地 PR').waitFor()
      const id = page.url().split('/').at(-1)
      const admin = await browser.newContext({ baseURL })
      try {
        const login = await admin.request.post('/api/session', { data: { actorId: 'alice' } })
        assert.equal(login.status(), 200)
        const endpoint = '/api/admin/projects/order-center/context'
        const { version, profile } = await (await admin.request.get(endpoint)).json()
        const result = await admin.request.post(endpoint, { data: { version, profile } })
        assert.equal(result.status(), 200)
      } finally {
        await admin.close()
      }
      await button('重新核对交付依据').waitFor()
      assert.equal(await button('创建本地 PR').count(), 0)
      assert.equal(await page.getByRole('link', { name: '下载补丁' }).count(), 0)
      await button('重新核对交付依据').click()
      await button('创建本地 PR').waitFor()
      const view = await (await page.request.get('/api/tasks/' + id)).json()
      assert.equal(view.status, 'READY')
      assert.equal(view.delivery, undefined)
      assert.equal(view.reviews.length, 3)
      assert.deepEqual(failures, [])
      console.log('项目依据变化时实时隐藏交付按钮，重新核对未创建分支')
      return
    }
    if (modes.includes('recovery')) {
      await switchTo('林夏')
      await start('调整按钮样式')
      await visible('改动差异')
      const id = page.url().split('/').at(-1)
      const view = await (await page.request.get('/api/tasks/' + id)).json()
      const seen = []
      const d = { ...view.deliveryPlan, id: 'local-recovery', commit: 'a'.repeat(40) }
      const url = '/api/tasks/' + id + '/deliveries/' + d.id + '/recover'
      await page.route('**' + url, async (route) => {
        seen.push(route.request().postDataJSON())
        await route.fulfill({ status: 202, json: { deliveryId: d.id } })
      })
      for (const [phase, buttonName, action] of [
        ['UNKNOWN', '核对实际结果', 'CHECK'],
        ['RETRY', '只重试创建 PR', 'RETRY'],
      ]) {
        const events = '**/api/tasks/' + id + '/events'
        const display = {
          ...view,
          status: 'DELIVERING',
          deliveryPlan: undefined,
          canDeliver: false,
          delivery: { ...d, phase },
        }
        await page.route(events, (route) =>
          route.fulfill({
            contentType: 'text/event-stream',
            body: 'event: task\ndata: ' + JSON.stringify(display) + '\n\n',
          }),
        )
        await page.reload()
        await button(buttonName).waitFor()
        assert.equal(await button('创建本地 PR').count(), 0)
        if (phase === 'UNKNOWN') assert.equal(await button('只重试创建 PR').count(), 0)
        const response = page.waitForResponse('**' + url)
        await button(buttonName).click()
        await response
        assert.deepEqual(seen.at(-1), { action, version: view.version })
        await page.unroute(events)
      }
      assert.deepEqual(failures, [])
      console.log('模拟未知与缺失回执的两种浏览器恢复操作通过')
      return
    }
    if (modes.includes('delivery')) {
      await switchTo('林夏')
      await start('修改活动文案')
      await visible('改动差异')
      const id = page.url().split('/').at(-1)
      await button('创建本地 PR').click()
      const modal = page.getByRole('dialog')
      assert.match(await modal.innerText(), new RegExp('codify/' + id + '/'))
      await shot('delivery-confirm')
      await button('确认创建').click()
      await visible('已创建模拟 PR')
      await page.reload()
      await visible('已创建模拟 PR')
      const result = await page.locator('main').innerText()
      assert.match(result, /local-pr\//)
      assert.match(result, /未合并、未发布/)
      assert.equal(await button('创建本地 PR').count(), 0)
      await shot('delivery-result')
      await page.setViewportSize({ width: 390, height: 844 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      await shot('delivery-small')
      assert.deepEqual(failures, [])
      console.log('浏览器逐版确认、实际分支与模拟 PR、刷新和手机布局通过')
      return
    }
    if (modes.includes('handoffs')) {
      await switchTo('Carol')
      await start('修改计价规则')
      const source = page.url().split('/').at(-1)
      const proposal = '请核对本次七五折变更 ' + source.slice(0, 8)
      await page.getByLabel('交接说明').fill(proposal)
      await button('保存草稿').click()
      await button('核对并发送').click()
      await button('确认发送').click()
      await visible('计价需求 · 等待 Alice 接手')
      await shot('sent')
      await switchTo('Alice')
      await button('协作请求').click()
      const card = page.locator('section.panel').filter({ hasText: proposal })
      await card.getByRole('button', { name: '接手', exact: true }).click()
      await page.getByLabel('我的执行目标').fill('我确认仅修改样本计价为七五折')
      await button('新建关联任务').click()
      await visible('改动差异')
      const child = page.url().split('/').at(-1)
      assert.notEqual(child, source)
      await button('协作请求').click()
      await card.getByRole('button', { name: '反馈结果' }).click()
      await page.getByLabel('反馈给发起人').fill('草稿已经检查，会单独走交付流程')
      await button('确认反馈').click()
      await card.getByText('交接完成', { exact: true }).waitFor()
      await switchTo('Carol')
      await page.goto('/#task/' + source)
      await visible('草稿已经检查，会单独走交付流程')
      await visible('原任务未派单')
      assert.doesNotMatch(await page.locator('main').innerText(), /我确认仅修改|pricing\//)
      await page.setViewportSize({ width: 390, height: 844 })
      await shot('handoff-result')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      assert.deepEqual(failures, [])
      console.log('交接草稿、明确发送、接手新任务与结果反馈通过')
      return
    }
    if (modes.includes('artifacts')) {
      await switchTo('林夏')
      await start('调整按钮样式')
      await visible('改动差异')
      await visible('活动页预览')
      await visible('查看库存')
      const pending = page.waitForEvent('download')
      await page.getByRole('link', { name: '下载补丁' }).click()
      const download = await pending
      assert.ok(download.suggestedFilename().endsWith('.patch'))
      assert.equal(await download.failure(), null)
      await button('开放观摩').click()
      await button('停止观摩').waitFor()
      await shot('author')
      const id = page.url().split('/').at(-1)
      await switchTo('Bob')
      await button('任务观摩').click()
      const item = page
        .locator('section')
        .filter({ hasText: id.slice(0, 8) })
        .last()
      await item.getByText('查看库存', { exact: true }).waitFor()
      assert.doesNotMatch(await item.innerText(), /下载补丁|style.css|background|修改前/)
      await page.setViewportSize({ width: 390, height: 844 })
      await shot('observe')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      assert.deepEqual(failures, [])
      console.log('本机下载、开放观摩与手机预览通过')
      return
    }
    if (modes.includes('reject')) {
      await switchTo('米娅')
      await start('写入线上数据')
      await visible('已阻止')
      await visible('第 1 版 · 执行 0 次')
      assert.equal(await button('创建本地 PR').count(), 0)
      await button('返回工作台').click()
      await start('全球每秒回源')
      await visible('执行已暂停')
      const id = page.url().split('/').at(-1)
      await switchTo('Dave')
      await button('技术裁决').click()
      await button('查看预警 ' + id.slice(0, 8)).click()
      await page.getByLabel('裁决理由或修订建议').fill('全球逐秒回源超过承载范围，拒绝本版。')
      await button('拒绝方案').click()
      await button('确认拒绝').click()
      await visible('已拒绝本版方案')
      await switchTo('米娅')
      await page.goto('/#task/' + id)
      await page.locator('main').getByText('已阻止', { exact: true }).waitFor()
      await visible('第 1 版 · 执行 0 次')
      assert.equal(await button('提交修订').count(), 0)
      assert.equal(await button('创建本地 PR').count(), 0)
      await shot('rejected')
      assert.deepEqual(failures, [])
      console.log('直接线上写入被拒绝，人工否决后执行次数仍为零')
      return
    }
    if (modes.includes('decisions') || modes.includes('revision')) {
      await switchTo('米娅')
      await start('开放全球活动')
      await visible('交付已暂停')
      const id = page.url().split('/').at(-1)
      await switchTo('Dave')
      await button('技术裁决').click()
      await button('查看预警 ' + id.slice(0, 8)).click()
      await page
        .getByText(/12000 QPS/)
        .first()
        .waitFor()
      await page.getByLabel('裁决理由或修订建议').fill('建议把每秒轮询改为缓存 60 秒。')
      await shot('decision')
      await button('退回修改').click()
      await button('确认退回').click()
      await visible('已退回，等待发起人处理')
      await switchTo('米娅')
      await page.goto('/#task/' + id)
      await visible('等待发起人修订')
      await visible('建议把每秒轮询改为缓存 60 秒。')
      await visible('第 1 版 · 执行 1 次')
      await shot('advice')
      if (modes.includes('revision')) {
        await page.getByLabel('修订方案').selectOption('cache')
        const input = page.getByLabel('我的修订说明')
        assert.equal(await input.inputValue(), '')
        await input.fill('将全球活动的库存结果在页面内缓存 60 秒，按新的方式验证。')
        await button('提交修订').click()
        await visible('第 2 版 · 执行 1 次')
        await visible('交付已暂停')
        await shot('revised')
        await switchTo('Dave')
        await button('技术裁决').click()
        await button('查看预警 ' + id.slice(0, 8)).click()
        await page.getByText(/2167 QPS/).waitFor()
        await page.getByLabel('裁决理由或修订建议').fill('新版风险已核对，可以提交特性分支。')
        await button('批准本次').click()
        await button('确认批准').click()
        await visible('本次批准已记录，未推送分支')
        await button('我已处理').click()
        const archive = page.locator('.past-decision').filter({ hasText: id.slice(0, 8) })
        await archive.first().waitFor()
        assert.equal(await archive.count(), 2)
        await archive.first().locator('summary').click()
        await archive
          .first()
          .getByText(/2167 QPS/)
          .waitFor()
        assert.equal(await archive.getByRole('button').count(), 0)
        await shot('past-decisions')
        await switchTo('米娅')
        await page.goto('/#task/' + id)
        await page.locator('main').getByText('已就绪', { exact: true }).first().waitFor()
        await shot('ready')
        if (modes.includes('finish')) {
          const prior = page.locator('details.prior')
          await prior.locator('summary').first().click()
          await prior.getByText('activity/audience.json', { exact: true }).waitFor()
          await prior.locator('summary').first().click()
          await button('创建本地 PR').click()
          await button('确认创建').click()
          await visible('已创建模拟 PR')
          await shot('revised-pr')
          const final = await (await page.request.get('/api/tasks/' + id)).json()
          assert.equal(final.revisionCount, 2)
          assert.equal(final.delivery.branch, 'codify/' + id + '/' + final.revisionId)
          console.log('获批后由发起人确认交付，第 2 版 PR 已记录', final.delivery.pr)
        }
        console.log('同一预警下修订后人工批准通过')
      }
      assert.deepEqual(failures, [])
      console.log('人工查看与退回通过')
      return
    }
    if (modes.includes('review')) {
      await switchTo('米娅')
      await start('全球每秒回源')
      await visible('执行已暂停')
      await visible('第 1 版 · 执行 0 次')
      await button('返回工作台').click()
      await start('开放全球活动')
      await visible('交付已暂停')
      await visible('检查通过')
      assert.doesNotMatch(await page.locator('main').innerText(), /12000|5000|QPS/)
      await shot('review')
      await button('返回工作台').click()
      await start('调整库存字段')
      await visible('等待补证')
      const id = page.url().split('/').at(-1)
      await switchTo('Carol')
      await button('测试补证').click()
      const form = page.locator('form').filter({ hasText: id.slice(0, 8) })
      await form.getByLabel('验证说明').fill('v1 客户端库存展示及按钮均正常')
      await form.getByRole('button', { name: '确认兼容' }).click()
      await visible('已登记验证结果')
      await switchTo('米娅')
      await page.goto('/#task/' + id)
      await visible('已就绪')
      await shot('evidence')
      assert.deepEqual(failures, [])
      console.log('方案叫停、交付暂停、验证补证通过')
      return
    }
    if (modes.includes('scope')) {
      await button('切换演示身份').click()
      await button('切换为 林夏').click()
      await button('改按钮和计价').click()
      await button('发起任务').click()
      await visible('等待范围确认')
      await visible('第 1 版 · 执行 0 次')
      await shot('scope')
      await button('只改样式，两项独立').click()
      await visible('改动差异')
      await visible('activity/page/style.css')
      await visible('计价需求 · 草稿未发送')
      assert.deepEqual(failures, [])
      console.log('独立范围确认通过')
      return
    }
    if (modes.includes('profile')) {
      await button('项目设置').click()
      const field = page.getByLabel('全球峰值并发', { exact: true })
      await field.waitFor()
      const value = await field.inputValue()
      await field.fill('6-4')
      await button('保存画像').click()
      await visible('请检查数值与区间上下界。')
      await field.fill(value)
      await button('保存画像').click()
      await visible('已保存。新的评审将使用更新后的项目画像。')
      await shot('profile')
      assert.deepEqual(failures, [])
      console.log('项目画像验证通过')
      return
    }
    if (modes.includes('stop')) {
      await button('发起任务').click()
      await button('取消任务').click()
      await visible('已取消')
      await shot('cancelled')
      assert.deepEqual(failures, [])
      console.log('主动取消通过')
      return
    }
    if (modes.includes('assets')) {
      await button('项目设置').click()
      await button('导入目录').click()
      await visible('确认目录归属')
      await page.getByLabel('设置 .github 负责人').selectOption('alice')
      await shot('preview')
      await button('确认选中归属').click()
      await visible('归属已确认')
      assert.deepEqual(failures, [])
      console.log('目录预览和确认通过', output)
      return
    }
    await button('发起任务').waitFor()
    await shot('home')
    await button('我的权限').click()
    await page.getByRole('dialog').getByText('完整 Git 历史', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await button('发起任务').click()
    await visible('排障结论')
    await visible('99707ba')
    await shot('full')
    await button('切换演示身份').click()
    await button('切换为 Bob').click()
    await button('发起任务').click()
    await visible('排障结论')
    assert.ok((await page.locator('main').innerText()).includes('无法确认'))
    assert.equal(await page.getByText('99707ba', { exact: true }).count(), 0)
    await page.reload()
    await visible('排障结论')
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('snapshot-mobile')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    await page.setViewportSize({ width: 1440, height: 940 })
    await button('切换演示身份').click()
    await button('切换为 林夏').click()
    await button('调整按钮样式').click()
    await button('发起任务').click()
    await visible('改动差异')
    await visible('activity/page/style.css')
    await visible('检查通过')
    await shot('style')
    assert.deepEqual(failures, [])
    console.log('已核对双身份排障、刷新与移动视图', output)
  } finally {
    await browser.close()
  }
}
async function main() {
  const modes = process.argv.slice(2)
  if (!modes.includes('demo')) return run(modes)
  for (const scenario of [
    [],
    ['artifacts'],
    ['scope'],
    ['handoffs'],
    ['reject'],
    ['review'],
    ['revision', 'finish'],
    ['delivery'],
  ]) {
    await run(scenario)
  }
  console.log('Codify 本机演示流程全部通过')
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
