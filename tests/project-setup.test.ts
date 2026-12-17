import assert from 'node:assert/strict'
import test from 'node:test'
import { activeSetup, initialSetup, type SetupConfig } from '../packages/shared/src/project-setup.ts'
import { changeSetup, setupInput } from '../apps/control-plane/src/setup-policy.ts'

const admin = 'alice'
const initial = activeSetup({})
const draft = (config: SetupConfig, revision = 0) =>
  setupInput.parse({ action: 'DRAFT', config, revision, reason: '更新样本配置' })
const next = (action: 'VALIDATE' | 'ACTIVATE' | 'DISCARD', revision: number) =>
  setupInput.parse({ action, revision })
function publish(config: SetupConfig, setup = initialSetup) {
  const staged = changeSetup(setup, draft(config, setup.revision), admin)
  const checked = changeSetup(staged, next('VALIDATE', staged.revision), admin)
  return changeSetup(checked, next('ACTIVATE', checked.revision), admin)
}

test('CFG-02 不可运行的镜像验证失败，不能启用、注入入口或覆盖有效配置', () => {
  const broken = { ...initial.config, image: 'demo/missing:1' }
  const staged = changeSetup(initialSetup, draft(broken), admin)
  assert.throws(() => changeSetup(staged, next('ACTIVATE', 1), admin), /验证/)
  const checked = changeSetup(staged, next('VALIDATE', 1), admin)
  assert.match(checked.draft!.errors!.join(), /镜像/)
  assert.throws(() => changeSetup(checked, next('ACTIVATE', 2), admin), /验证/)
  assert.deepEqual(activeSetup({ setup: checked }), initial)
  assert.throws(() => changeSetup(checked, next('DISCARD', 1), admin), /变化/)
  const discarded = changeSetup(checked, next('DISCARD', 2), admin)
  assert.equal(discarded.draft, undefined)
  assert.throws(() =>
    setupInput.parse({
      ...draft(initial.config),
      config: { ...initial.config, test: 'npm test && other' },
    }),
  )
  assert.throws(() => setupInput.parse({ action: 'ACTIVATE', revision: 2, enabled: true }))
})

test('CFG-02、03 手册修订不影响提测。新流程与恢复记录分别生效，原版本不变', () => {
  const guide = publish({ ...initial.config, guide: '旧页面从模板生成。' })
  const revision = activeSetup({ setup: guide })
  assert.equal(revision.version, 2)
  assert.equal(revision.workflowVersion, initial.workflowVersion)
  assert.equal(revision.environmentVersion, initial.environmentVersion)
  const brand = publish({ ...revision.config, brand: true }, guide)
  assert.equal(activeSetup({ setup: brand }).workflowVersion, 2)
  const restored = publish(revision.config, brand)
  assert.equal(activeSetup({ setup: restored }).workflowVersion, 3)
  assert.equal(activeSetup({ setup: restored }).version, 4)
  assert.equal(activeSetup({ setup: restored }).actor, admin)
  assert.deepEqual(
    restored.history.map((v) => v.config.brand),
    [false, false, true, false],
  )
  assert.equal(initialSetup.history.length, 1)
})

test('CFG-05 编辑已验证的草稿使旧验证失效，环境变化单独计数', () => {
  const config = { ...initial.config, image: 'demo/node:24' }
  const checked = changeSetup(
    changeSetup(initialSetup, draft(config), admin),
    next('VALIDATE', 1),
    admin,
  )
  const edited = changeSetup(checked, draft({ ...config, guide: '改动过的手册' }, 2), admin)
  assert.throws(() => changeSetup(edited, next('ACTIVATE', 2), admin), /变化/)
  assert.throws(() => changeSetup(edited, next('ACTIVATE', 3), admin), /验证/)
  const applied = activeSetup({ setup: publish(config) })
  assert.equal(applied.environmentVersion, 2)
  assert.equal(applied.workflowVersion, 1)
  assert.throws(() => publish(initial.config), /变更/)
})
