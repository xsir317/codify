import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { createTask, dispatch, report, ackStart } from '../apps/control-plane/src/tasks.ts'
import { demoRoles, demoProject } from '../apps/control-plane/src/roles.ts'
import { sampleReview } from './gate.ts'
const p = demoProject('a'.repeat(40)),
  r = demoRoles.dave
const keys = generateKeyPairSync('ed25519')
test('独立评审不可跳过，缺失实际库存访问证据不能伪装成无风险', async () => {
  const task = createTask(p, r, { kind: 'global', instruction: '探索' })
  assert.equal(task.status, 'REVIEWING')
  assert.throws(() => dispatch(task, p, r, keys.privateKey))
  await sampleReview(task, r)
  const a = dispatch(task, p, r, keys.privateKey)
  ackStart(task, a.id)
  const changes = [
    {
      path: 'activity/audience.json',
      before: null,
      after: { mode: '100644', text: '{"regions":["*"]}' },
    },
  ] as const
  report(task, a.id, {
    ok: true,
    diagnosis: null,
    patch: { changes: [...changes], exitCode: 0, untested: [] },
    elapsedMs: 2,
    cleaned: true,
  })
  assert.equal(task.status, 'FAILED')
  assert.equal(task.events.filter((e) => e.status === 'READY').length, 0)
})
