const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')
const { mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4381'
const output = process.env.CODIFY_SCREENSHOTS || join(tmpdir(), 'codify-browser')
const endpoint = '/api/admin/projects/order-center/agent-settings'

// The registry and settings write are entirely local to this page.
async function verifyRegisteredEngine(page) {
  const engine = 'lab-worker'
  const model = { id: 'lab', label: '实验模型', efforts: [], capabilities: { queue: true } }
  const probe = {
    engine,
    label: '实验引擎',
    contractVersion: 1,
    adapterVersion: '2',
    engineVersion: '3',
    models: [model],
    transports: [
      { id: 'direct', label: '直连', description: '连接项目节点' },
      { id: 'sdk', label: '项目客户端', description: '由客户端管理连接' },
    ],
    external: {
      destination: 'lab/model',
      online: true,
      description: '仅限实验文档',
      onlineHint: '项目节点可用',
      offlineHint: '请联系实验室',
    },
  }
  let policy = {
    engine,
    defaultModelId: model.id,
    models: [{ id: model.id, efforts: [] }],
    allowModel: false,
    allowEffort: false,
  }
  let version = 1
  await page.route('**' + endpoint, (route) => {
    if (route.request().method() === 'POST') {
      policy = route.request().postDataJSON().policy
      probe.external.online = false
      version++
    }
    const settings = { version, engine, policies: [policy] }
    return route.fulfill({ json: { settings, probes: [probe] } })
  })
  await page.reload()
  const panel = page.locator('.agent-settings')
  const mode = panel.getByLabel('接入方式', { exact: true })
  assert.equal(await mode.inputValue(), 'direct')
  assert.match(await panel.innerText(), /连接项目节点/)
  assert.match(await panel.innerText(), /下轮排队/)
  assert.doesNotMatch(await panel.innerText(), /本轮追加|普通活动页|本机桥接/)
  await panel.getByText('项目节点可用').waitFor()
  await panel.getByText('仅限实验文档').waitFor()
  await mode.selectOption({ label: '项目客户端' })
  await panel.getByText('由客户端管理连接').waitFor()
  await panel.getByRole('button', { name: '保存工作 AI 配置' }).click()
  await panel.getByText('请联系实验室').waitFor()
  assert.equal(policy.transport, 'sdk')
  assert.equal(await mode.inputValue(), 'sdk')
}

async function main() {
  assert.ok(
    /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(baseURL) && !baseURL.endsWith(':4317'),
    '本测试会调整工作 AI，请使用独立的本机演示实例',
  )
  mkdirSync(output, { recursive: true })
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.BROWSER_CHANNEL || undefined,
  })
  const errors = []
  try {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1440, height: 940 },
      locale: 'zh-CN',
    })
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(12000)
    assert.ok((await page.request.post('/api/session', { data: { actorId: 'alice' } })).ok())
    const read = async () => (await (await page.request.get(endpoint)).json()).settings
    const options = async () => (await page.request.get('/api/agent-options')).json()
    const first = await read()
    const original = first.policies.find((item) => item.engine === first.engine)
    assert.equal(first.engine, 'mock-opencode', '请使用默认演示配置')
    assert.equal(original.defaultModelId, 'demo-vision')
    assert.ok(original.allowModel && original.allowEffort)
    let version = first.version
    await page.goto('/#settings')
    const panel = page.locator('.agent-settings')
    const label = (name) => panel.getByLabel(name, { exact: true })
    const button = (name) => panel.getByRole('button', { name, exact: true })
    const shot = async (name) => {
      await panel.scrollIntoViewIfNeeded()
      assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '工作 AI 设置溢出')
      await page.screenshot({ path: join(output, 'agent-settings-' + name + '.png') })
    }
    const save = async () => {
      const posted = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith(endpoint),
      )
      await button('保存工作 AI 配置').click()
      const result = await posted
      assert.equal(result.status(), 200, await result.text())
      version++
      await panel
        .getByRole('status')
        .filter({ hasText: 'v' + version })
        .waitFor()
    }
    try {
      // Exercise the OpenCode controls without enabling a live provider.
      const transport = label('接入方式')
      const native = first.policies.find((p) => p.engine === 'opencode')
      await label('默认工作引擎').selectOption('opencode')
      assert.equal(await transport.inputValue(), native.transport ?? 'auto')
      for (const mode of ['cli', 'acp', 'auto']) {
        await transport.selectOption(mode)
        assert.equal(await transport.inputValue(), mode)
      }
      await button('撤销未保存的更改').click()
      assert.equal(await transport.count(), 0)
      assert.equal(await label('默认工作引擎').inputValue(), first.engine)
      await label('图文模型默认思考强度').selectOption('deep')
      await label('允许员工调整思考强度').uncheck()
      await label('允许使用文本模型').uncheck()
      await shot('desktop')
      await save()
      const fixed = await options()
      assert.equal(fixed.modelId, 'demo-vision')
      assert.equal(fixed.effortId, 'deep')
      assert.equal(fixed.allowModel, false)
      assert.equal(fixed.allowEffort, false)
      await page.setViewportSize({ width: 390, height: 844 })
      await label('默认工作引擎').selectOption('mock-text')
      await shot('mobile')
      await save()
      const simple = await options()
      assert.equal(simple.engine, 'mock-text')
      assert.equal(simple.capabilities.images, false)
      assert.equal(simple.capabilities.steer, false)
      await page.reload()
      assert.equal(await label('默认工作引擎').inputValue(), 'mock-text')
      assert.deepEqual(errors, [])
    } finally {
      // Restore only if the sample settings have not been changed concurrently.
      if (version !== first.version) {
        const restore = await page.request.post(endpoint, {
          data: { version, engine: first.engine, policy: original },
        })
        assert.equal(restore.status(), 200, '配置恢复失败，请核对独立测试实例')
        assert.deepEqual((await read()).policies, first.policies)
      }
    }
    await verifyRegisteredEngine(page)
    assert.deepEqual(errors, [])
    console.log('工作 AI 配置、固定组合、切换引擎、还原与新引擎登记通过', output)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
