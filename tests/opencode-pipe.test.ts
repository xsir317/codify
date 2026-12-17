import assert from 'node:assert/strict'
import test from 'node:test'
import { bridgeSession } from '../apps/control-plane/src/opencode-channel.ts'
import type { OpenCodeJob, OpenCodeProgress } from '../packages/shared/src/opencode.ts'

test('ADP-09 一个连接只领取一次，并拒绝串单和迟到回执', async () => {
  let taken = 0,
    done = 0
  const job: OpenCodeJob = {
    requestId: 'a',
    bindingId: 'c',
    mode: 'discuss',
    page: 'sample',
    deadline: Date.now() + 60000,
    text: '检查',
  }
  const updates: [string, OpenCodeProgress | undefined][] = []
  const handle = bridgeSession({
    heartbeat: async () => {},
    cleanup: async () => undefined,
    cleaned: async () => {},
    claim: async () => {
      taken++
      return done ? undefined : job
    },
    valid: async (current, progress) => {
      updates.push([current.requestId, progress])
      return false
    },
    finish: async () => {
      done++
    },
  })
  await assert.rejects(handle({ type: 'poll' }))
  await handle({ type: 'start', version: '2.5.1' })
  assert.deepEqual((await handle({ type: 'poll', progress: 'editing' })).job, job)
  assert.equal((await handle({ type: 'poll', progress: 'reading' })).abort, true)
  assert.equal(taken, 1)
  const result = {
    type: 'finish',
    requestId: job.requestId,
    result: { ok: false, reason: 'unknown' },
  } as const
  await assert.rejects(handle({ ...result, requestId: 'b' }))
  await handle(result)
  await assert.rejects(handle(result))
  assert.equal(done, 1)
  await handle({ type: 'poll', progress: 'responding' })
  assert.deepEqual(updates, [['a', 'reading']])
})
