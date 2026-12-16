import { strict as assert } from 'node:assert'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { textGit } from '../../apps/runner/src/git.ts'
import { sampleRemote } from '../../apps/runner/src/local-delivery.ts'
import { session } from './session.ts'
import { openHold } from './hold.ts'

test('同一活动先小范围交付。扩大地区时暂停，保留首个 PR，只有发起人提交且负责人认可的缓存版可以再次交付', async (t) => {
  const { as, create, run, node, runner, project } = await session(t)
  const mira = await as('mira'),
    dave = await as('dave')
  const remote = sampleRemote(runner),
    prs = join(runner.state, 'prs')
  const view = async (id: string) => (await mira('tasks/' + id)).json()
  const deliver = async (id: string) => {
    const { revisionId, version, canDeliver } = await view(id)
    assert.equal(canDeliver, true)
    const response = await mira('tasks/' + id + '/deliveries', { revisionId, version })
    assert.equal(response.statusCode, 202, response.body)
    await run()
    await run()
    const result = await view(id)
    assert.equal(result.status, 'COMPLETED')
    assert.ok(result.delivery.pr)
    return result.delivery
  }
  const small = await create('regional')
  await run()
  const first = await deliver(small)
  const record = join(prs, first.id + '.json')
  const expected = readFileSync(record, 'utf8')
  const id = await create('global')
  await run()
  const paused = await view(id)
  assert.equal(paused.status, 'PAUSED')
  assert.equal(paused.patch.exitCode, 0)
  assert.equal(paused.canDeliver, false)
  const hold = await openHold(dave, id)
  assert.match(hold.view.inference, /12000/)
  const suggestion = '建议考虑 60 秒缓存，仅作评审意见'
  assert.equal((await hold.decide('REVISE', suggestion)).statusCode, 200)
  const returned = await view(id)
  assert.equal(returned.status, 'AWAITING_REVISION')
  assert.equal(returned.attemptCount, 1)
  assert.equal((await node.next()).type, 'idle')
  assert.equal(
    (
      await mira('tasks/' + id + '/revisions', {
        version: returned.version,
        parentRevisionId: paused.revisionId,
        kind: 'cache',
        instruction: '由我确认，改用页面内缓存 60 秒',
      })
    ).statusCode,
    200,
  )
  await run()
  const revised = await view(id)
  assert.equal(revised.status, 'PAUSED')
  assert.equal(revised.reviews.at(-1).decision, 'PROCEED')
  assert.equal(revised.history[0].patch.changes.length, 1)
  const second = await openHold(dave, id)
  assert.equal(second.item.id, hold.item.id)
  assert.equal(second.view.previousPatch.changes[0].path, 'activity/audience.json')
  assert.equal(second.view.patch.changes.length, 2)
  assert.match(second.view.inference, /2167/)
  assert.equal((await second.decide('APPROVE', '已复核新版本')).statusCode, 200)
  assert.equal((await node.next()).type, 'idle')
  assert.equal(readdirSync(prs).length, 1)
  assert.equal(
    (
      await mira('tasks/' + id + '/deliveries', {
        version: (await view(id)).version,
        revisionId: paused.revisionId,
      })
    ).statusCode,
    409,
  )
  const current = await deliver(id)
  assert.equal(current.branch, 'codify/' + id + '/' + revised.revisionId)
  assert.equal(readFileSync(record, 'utf8'), expected)
  assert.equal(textGit(remote, 'rev-parse', first.branch), first.commit)
  assert.equal(textGit(remote, 'rev-parse', 'main'), project.baseCommitSha)
  assert.equal(
    textGit(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/codify').split('\n').length,
    2,
  )
  assert.equal(readdirSync(prs).length, 2)
  assert.match(textGit(remote, 'show', current.branch + ':activity/stock.mjs'), /60000/)
  assert.doesNotMatch(readFileSync(join(prs, current.id + '.json'), 'utf8'), /仅作评审意见|12000|2167/)
})
