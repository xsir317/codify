import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createFixture } from '../../packages/sample/src/fixture.ts'
import { prepare } from '../../apps/runner/src/prepare.ts'
import { compileScope } from '../../packages/shared/src/scope.ts'
import { verifyDiagnosis } from '../../apps/runner/src/diagnosis.ts'

test('隔离容器在无网络、无远端且只读时可定位回归', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-docker-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const expected = createFixture(repo)
  for (const grant of [
    { read: ['**'], write: [], history: true },
    { read: ['**'], write: [], history: false },
    { read: ['activity/**'], write: [], history: true },
  ]) {
    const scope = compileScope(grant, { read: ['**'], write: [] })
    const work = join(root, scope.historyMode + '-' + grant.history)
    prepare(repo, work, expected.head, scope)
    const output = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '--network=none',
        '--cap-drop=ALL',
        '--user=1000:1000',
        '--security-opt=no-new-privileges',
        '--read-only',
        '--memory=256m',
        '--cpus=1',
        '--pids-limit=48',
        '--mount',
        'type=bind,src=' + work + ',dst=/work,readonly',
        '--mount',
        'type=bind,src=' + resolve('apps/runner/sandbox/diagnose.ts') + ',dst=/diagnose.ts,readonly',
        '-w',
        '/work',
        process.env.CODIFY_TEST_IMAGE || 'mcr.microsoft.com/playwright:v1.64.1-noble',
        'node',
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict'
      import { execFileSync } from 'node:child_process'
      import { writeFileSync, existsSync } from 'node:fs'
      import { diagnose } from '/diagnose.ts'
      assert.throws(()=>writeFileSync('activity/stock.mjs','invalid'))
      assert.equal(existsSync('/var/run/docker.sock'), false)
      assert.equal(existsSync('.git'),${scope.historyMode === 'full'})
      assert.equal(existsSync('pricing'),${grant.read[0] === '**'})
      if(existsSync('.git'))assert.equal(execFileSync('git',['-c','safe.directory=/work','remote'],{encoding:'utf8'}),'')
      console.log(JSON.stringify(diagnose('/work')))
    `,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 90000 },
    )
    const verified = verifyDiagnosis(JSON.parse(output), expected, scope.historyMode)
    assert.equal(verified.commit, scope.historyMode === 'full' ? expected.regression : null)
    t.diagnostic('模拟 OpenCode · 宿主已核对 ' + JSON.stringify(verified))
  }
})
