import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createFixture } from '../packages/sample/src/fixture.ts'
import { unified, preview } from '../apps/control-plane/src/artifacts.ts'
const path = 'activity/page/style.css'
const before = { mode: '100644', text: 'button { color: #334155; }\n' } as const
const after = { mode: '100644', text: 'button { background: #5046df; }\n' } as const
test('逐文件补丁能在原基线用 git apply 应用，处理增删、无尾换行和模式变化，非法路径不能导出', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codify-diff-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  createFixture(repo)
  const patch = unified([
    { path, before, after },
    { path: 'activity/new.txt', before: null, after: { mode: '100644', text: '中文\nno newline' } },
    {
      path: 'activity/audience.json',
      before: { mode: '100644', text: '{"regions":["NZ","PT"]}\n' },
      after: null,
    },
    {
      path: 'pricing/discount.mjs',
      before: { mode: '100644', text: 'export const discount = 0.8\n' },
      after: { mode: '100755', text: 'export const discount = 0.8\n' },
    },
  ])
  assert.match(patch, /old mode 100644\nnew mode 100755/)
  execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '--check', '-'], {
    cwd: repo,
    input: patch,
    windowsHide: true,
  })
  execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '-'], {
    cwd: repo,
    input: patch,
    windowsHide: true,
  })
  assert.equal(readFileSync(join(repo, path), 'utf8'), after.text)
  assert.equal(readFileSync(join(repo, 'activity/new.txt'), 'utf8'), '中文\nno newline')
  assert.throws(() => unified([{ path: '../a', before, after }]))
  assert.throws(() => unified([{ path: 'a\ndiff --git', before, after }]))
})
test('预览只返回样本允许的静态字段，不执行或返回任意 HTML 和 CSS', () => {
  const page = 'activity/page/index.html'
  const change = {
    path: page,
    before,
    after: { ...after, text: '<main><h1>冬日限时特惠</h1><button>查看库存</button></main>\n' },
  }
  assert.deepEqual(preview([change]), { title: '冬日限时特惠', accent: false })
  assert.equal(preview([{ ...change, after: { ...after, text: '<script>hello</script>' } }]), null)
  assert.equal(
    preview([
      {
        path,
        before,
        after: { ...after, text: 'button { background: url(https://example.invalid); }' },
      },
    ]),
    null,
  )
})
