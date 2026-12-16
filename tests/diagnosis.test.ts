import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'
import { diagnose } from '../apps/runner/sandbox/diagnose.ts'
import { verifyDiagnosis } from '../apps/runner/src/diagnosis.ts'

test('模拟适配器从文件和 Git 取证，宿主拒绝错误提交、错行和额外输出', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-diagnose-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const expected = createFixture(repo)
  const result = diagnose(repo)
  const evidence = {
    file: expected.file,
    line: expected.line,
    intervalMs: 1000,
    commit: expected.regression,
  }
  assert.deepEqual(result, evidence)
  assert.deepEqual(verifyDiagnosis(result, expected, 'full'), evidence)
  for (const bad of [
    null,
    {},
    { commit: expected.head },
    { line: 2 },
    { file: 'pricing/discount.mjs' },
    { intervalMs: 1 },
    { raw: 'do not display' },
  ]) {
    assert.throws(() =>
      verifyDiagnosis(bad && Object.keys(bad).length ? { ...result, ...bad } : bad, expected, 'full'),
    )
  }
  assert.throws(() => verifyDiagnosis(result, expected, 'snapshot'))
  cpSync(join(repo, 'activity'), join(root, 'activity'), { recursive: true })
  const limited = diagnose(root)
  assert.deepEqual(limited, { ...evidence, commit: null })
  assert.deepEqual(verifyDiagnosis(limited, expected, 'snapshot'), limited)
  assert.throws(() => verifyDiagnosis(limited, expected, 'full'))
  writeFileSync(join(root, expected.file), 'function update(){\n  schedule(request, 5000)\n}')
  assert.equal(diagnose(root).intervalMs, 5000)
  assert.equal(diagnose(root).line, 2)
  writeFileSync(join(root, expected.file), 'function update(){ request() }')
  assert.throws(() => diagnose(root), /未找到轮询/)
})
