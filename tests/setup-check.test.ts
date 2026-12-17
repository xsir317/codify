import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from '../packages/shared/src/sign.ts'
import type { Task } from '../packages/shared/src/model.ts'
import type { Patch } from '../packages/shared/src/artifacts.ts'
import { activeSetup, initialSetup } from '../packages/shared/src/project-setup.ts'
import { checkSetupPatch, environmentCurrent } from '../apps/control-plane/src/setup-check.ts'
import { demoProject } from '../apps/control-plane/src/roles.ts'

const setup = activeSetup({})
const changes: Patch['changes'] = [
  {
    path: 'activity/page/index.html',
    before: null,
    after: { mode: '100644', text: '<main><h1>标题</h1><button>查看库存</button></main>' },
  },
]
const patch: Patch = { changes, exitCode: 0, untested: [] }
const ci = { ...setup.config, test: 'npm run test:ci' as const }

test('CFG-05 新环境重新验证现有候选，检查失败或错误配置不能用旧的运行结果放行', () => {
  assert.equal(checkSetupPatch(ci, patch), undefined)
  assert.match(checkSetupPatch(ci, { ...patch, exitCode: 1 })!, /检查/)
  assert.match(
    checkSetupPatch({ ...ci, initialize: 'pnpm install --frozen-lockfile' }, patch)!,
    /包管理器/,
  )
  const incomplete = [{ ...changes[0]!, after: { mode: '100644' as const, text: '<main>活动</main>' } }]
  assert.match(checkSetupPatch(ci, { ...patch, changes: incomplete })!, /页面/)
  assert.equal(checkSetupPatch(setup.config, { ...patch, changes: incomplete }), undefined)
})

test('CFG-05 新的环境检查仅适用于对应版本、候选及内容，旧候选不自动升级', () => {
  const task = {
    workflow: { chat: { environmentVersion: 1 } },
    attempts: [{ id: 'c1', result: { ok: true, patch } }],
  } as unknown as Task
  const project = demoProject('base')
  assert.equal(environmentCurrent(task, project), true)
  project.setup = {
    ...initialSetup,
    history: [setup, { ...setup, config: ci, version: 2, environmentVersion: 2 }],
  }
  assert.equal(environmentCurrent(task, project), false)
  task.workflow.setupCheck = {
    candidateId: 'c2',
    environmentVersion: 2,
    digest: digest(changes),
    at: 'now',
  }
  assert.equal(environmentCurrent(task, project), false)
  task.workflow.setupCheck.candidateId = 'c1'
  assert.equal(environmentCurrent(task, project), true)
  task.workflow.setupCheck.digest = 'old'
  assert.equal(environmentCurrent(task, project), false)
})
