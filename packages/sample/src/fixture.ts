import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Fixture {
  before: string
  regression: string
  head: string
  file: string
  line: number
}

// Always use a new directory. Neither the user's Git configuration nor the clock
// should affect the three commits. Keep the answer outside the repository.
export function createFixture(directory: string): Fixture {
  mkdirSync(directory)
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Codify Sample',
    GIT_AUTHOR_EMAIL: 'sample@example.invalid',
    GIT_COMMITTER_NAME: 'Codify Sample',
    GIT_COMMITTER_EMAIL: 'sample@example.invalid',
  }
  const git = (args: string[], date?: string) =>
    execFileSync('git', args, {
      cwd: directory,
      env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
  function commit(message: string, date: string) {
    git(['add', '-A'])
    git(['commit', '-qm', message], date)
    return git(['rev-parse', 'HEAD'])
  }
  function write(path: string, text: string) {
    writeFileSync(join(directory, path), text + '\n')
  }

  git(['init', '-q', '-b', 'main', '--object-format=sha1', '--template='])
  for (const dir of ['activity', 'pricing', '.github']) mkdirSync(join(directory, dir))
  write('.github/CODEOWNERS', '/activity/ @design\n/pricing/ @pricing')
  write('pricing/retired.txt', 'SAMPLE-HISTORY-ONLY')
  write('pricing/discount.mjs', 'export const discount = 0.8')
  write('activity/index.html', '<main><h1>限时活动</h1><button>查看库存</button></main>')
  write('activity/style.css', 'button { color: #334155; }')
  write('activity/audience.json', '{"regions":["NZ","PT"]}')
  const file = 'activity/stock.mjs'
  const start = 'export function showStock(request, schedule) {\n  request()'
  write(file, start + '\n}')
  const before = commit('Show stock when the activity opens', '2026-01-01T00:00:00Z')

  write(file, start + '\n  schedule(request, 1000)\n}')
  const regression = commit('Refresh stock in the background', '2026-01-02T00:00:00Z')

  unlinkSync(join(directory, 'pricing/retired.txt'))
  mkdirSync(join(directory, 'activity/page'))
  renameSync(join(directory, 'activity/style.css'), join(directory, 'activity/page/style.css'))
  unlinkSync(join(directory, 'activity/index.html'))
  write('activity/page/index.html', '<main><h1>冬日活动</h1><button>查看库存</button></main>')
  const head = commit('Update winter campaign copy and retire legacy note', '2026-01-03T00:00:00Z')
  return { before, regression, head, file, line: 3 }
}
