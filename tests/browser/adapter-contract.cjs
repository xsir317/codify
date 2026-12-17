const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const baseURL = process.env.CODIFY_URL || 'http://127.0.0.1:4381'

async function checkEdit(page, thread, button) {
  const task = {
    id: 'edit',
    revisionId: 'rev',
    version: 2,
    title: '修改标题',
    status: 'QUEUED',
    baseCommitSha: 'abc1234',
    events: [],
    advice: [],
    reviews: [],
    history: [],
  }
  const turn = thread.turns[0]
  turn.runId = task.id
  turn.text = task.title
  thread.runs = [task]
  thread.closeReason = '处理中'
  // Both snapshots have a queued task. Only the first has an active agent request.
  for (const isActive of [true, false]) {
    turn.agent.isActive = isActive
    await page.reload()
    await button('停止本轮').waitFor()
    const canQueue = await button('安排到下一轮').isVisible()
    const response = page.waitForResponse((res) => res.request().method() === 'POST')
    await button('停止本轮').click()
    const request = (await response).request()
    const body = request.postDataJSON()
    if (isActive) {
      assert.equal(request.url(), baseURL + '/api/threads/sample/agent-actions')
      assert.equal(body.action, 'stop')
      assert.equal(body.requestId, turn.agent.requestId)
    } else {
      assert.equal(request.url(), baseURL + '/api/tasks/edit/cancel')
      assert.deepEqual(body, { revisionId: task.revisionId, version: task.version })
    }
    assert.equal(canQueue, isActive)
  }
}

async function check(browser, external) {
  const page = await browser.newPage({ baseURL, serviceWorkers: 'block' })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const capabilities = { queue: external, steer: !external }
  const workbench = {
    projects: external ? ['activity', 'brand'] : ['activity'],
    singleLine: !external,
    mainEnvironment: external,
    maxChars: external ? 90 : 24,
    examples: ['核对标题'],
    placeholder: '描述本轮工作',
    steerHint: '请补充核对范围',
  }
  const agent = {
    engine: external ? 'test-remote' : 'test-local',
    label: '样例引擎',
    external: external ? { destination: 'sample/remote', online: true } : undefined,
    settingsVersion: 17,
    workbench,
    capabilities,
    modelId: 'sample',
    models: [{ id: 'sample', label: '样例模型', efforts: [], capabilities }],
  }
  const me = { actorId: 'demo', name: '测试', project: { name: '样例' }, scope: {}, write: [] }
  const data = {
    '/api/demo': { current: me.actorId, members: [] },
    '/api/me': me,
    '/api/threads': [],
    '/api/agent-options': agent,
  }
  const posted = []
  // Fetch only the static application. All API calls, including sends, stay inside this page.
  await page.route('**/*', (route) => {
    const req = route.request()
    const { origin, pathname } = new URL(req.url())
    if (origin !== baseURL) return route.abort()
    if (req.method() === 'GET' && !pathname.startsWith('/api/')) return route.continue()
    if (req.method() === 'GET' && data[pathname]) return route.fulfill({ json: data[pathname] })
    if (req.method() === 'POST' && pathname === '/api/tasks/edit/cancel')
      return route.fulfill({ json: {} })
    if (
      req.method() === 'POST' &&
      ['/api/threads', '/api/threads/sample/agent-actions'].includes(pathname)
    ) {
      const body = req.postDataJSON()
      posted.push(body)
      if (pathname === '/api/threads') {
        const turn = {
          requestId: 'test',
          modelId: agent.modelId,
          status: 'running',
          external,
          isActive: true,
        }
        data['/api/threads/sample'] = {
          id: 'sample',
          project: body.project,
          title: '核对标题',
          status: 'OPEN',
          version: '1',
          agent,
          runs: [],
          candidates: [],
          turns: [{ ...body, answer: '', at: new Date().toISOString(), agent: turn }],
        }
      }
      return route.fulfill({ json: data['/api/threads/sample'] })
    }
    errors.push(req.method() + ' ' + pathname)
    return route.abort()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('消息', { exact: true })
  const multiline = '先看标题\n再看按钮'
  await page.goto('/#new')
  await page.locator('.agent-controls').waitFor({ state: 'attached' })
  if (external) {
    await page.getByText(agent.external.destination).first().waitFor()
    await page.getByLabel('选择项目').selectOption('brand')
  }
  await input.fill('先看标题')
  assert.ok(await button('发送').isEnabled(), '已登记的项目允许单行消息')
  await input.fill(multiline)
  if ((await input.inputValue()).includes('\n'))
    assert.equal(await button('发送').isEnabled(), external, '换行限制由项目配置决定')
  assert.equal(await input.getAttribute('placeholder'), workbench.placeholder)
  assert.equal(await input.getAttribute('maxlength'), String(workbench.maxChars))
  if (!external) await button(workbench.examples[0]).click()
  await button('发送').click()
  await button('停止本轮').waitFor()
  assert.equal(posted[0].text, external ? multiline : workbench.examples[0])
  assert.equal(posted[0].project, external ? 'brand' : 'activity')
  if (external) assert.equal(posted[0].settingsVersion, agent.settingsVersion)
  assert.equal(await button('主干与环境').isVisible(), external)
  assert.equal(await button('安排到下一轮').isVisible(), capabilities.queue)
  assert.equal(await button('追加到本轮').isVisible(), capabilities.steer)
  if (!external) await page.getByText(workbench.steerHint).waitFor()
  const action = button(external ? '安排到下一轮' : '追加到本轮')
  await input.fill(multiline)
  assert.equal(await action.isEnabled(), external, '运行中的输入仍应遵循单行限制')
  if (!external) await input.fill('核对颜色')
  const sent = page.waitForResponse((res) => res.url().endsWith('/agent-actions'))
  await action.click()
  await sent
  assert.equal(posted[1].action, external ? 'queue' : 'steer')
  assert.equal(posted[1].requestId, 'test')
  assert.equal(posted[1].text, external ? multiline : '核对颜色')
  assert.equal(posted.length, 2)
  if (external) await checkEdit(page, data['/api/threads/sample'], button)
  assert.deepEqual(errors, [])
  await page.close()
}

async function main() {
  assert.match(baseURL, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/)
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined })
  try {
    await check(browser, true)
    await check(browser, false)
    console.log('未知引擎的项目范围、输入限制、环境入口、排队与追加、分阶段停止均通过')
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
