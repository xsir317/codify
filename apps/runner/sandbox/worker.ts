import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { diagnose } from './diagnose.ts'

function canWrite(path: string) {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}
const work = JSON.parse(process.argv[2]!)
if (
  process.getuid?.() !== 1000 ||
  canWrite('.') ||
  (['diagnose', 'style', 'copy', 'timestamp', 'label', 'compact', 'dedupe', 'price'].includes(
    work.kind,
  ) &&
    canWrite('activity/stock.mjs')) ||
  existsSync('/var/run/docker.sock') ||
  Object.values(networkInterfaces())
    .flat()
    .some((net) => net && !net.internal)
)
  throw new Error('隔离条件不满足')
if (work.kind === 'diagnose') {
  if (canWrite('activity/page/style.css')) throw new Error('只读任务不得修改页面')
  console.log(JSON.stringify(diagnose(process.cwd())))
} else if (work.kind === 'style' || work.kind === 'compact') {
  const file = 'activity/page/style.css'
  const original = readFileSync(file, 'utf8')
  const compact = '@media (max-width: 420px) { main { padding: 8px; } button { width: 100%; } }\n'
  const styled =
    'button { color: white; background: #5046df; border: 0; border-radius: 8px; padding: 10px 16px; }'
  if (work.kind === 'style') writeFileSync(file, original.replace(/^button \{.*\}/, styled))
  else if (!original.includes(compact)) writeFileSync(file, original + compact)
} else if (['copy', 'timestamp', 'label'].includes(work.kind)) {
  const page = 'activity/page/index.html'
  const template = 'activity/page/index.template.html'
  const file = existsSync(template) ? template : page
  const original = readFileSync(file, 'utf8')
  if (work.kind === 'copy') writeFileSync(file, original.replace('冬日活动', '冬日限时特惠'))
  else if (work.kind === 'label') writeFileSync(file, original.replace('上次更新时间', '上次获取库存'))
  else if (!original.includes('data-stock-time'))
    writeFileSync(
      file,
      original.replace('</main>', '<p>上次更新时间 <time data-stock-time>--:--</time></p></main>'),
    )
  if (file === template) {
    const source = readFileSync(template, 'utf8')
    writeFileSync(page, source.replace('{{stockButton}}', '<button>查看库存</button>'))
  }
} else if (work.kind === 'dedupe') {
  writeFileSync(
    'activity/page/click.mjs',
    `export function stockClick(request) {
  let pending
  return () => pending ??= request().finally(() => { pending = undefined })
}
`,
  )
} else if (work.kind === 'price') {
  if (canWrite('activity/page/index.html')) throw new Error('计价任务不得修改页面')
  writeFileSync('pricing/discount.mjs', 'export const discount = 0.75\n')
} else if (work.kind === 'compat') {
  writeFileSync('activity/stock-label.mjs', 'export const label = response => response.available\n')
} else if (['global', 'regional', 'poll', 'realtime', 'local', 'cache'].includes(work.kind)) {
  writeFileSync(
    'activity/audience.json',
    work.kind === 'regional' ? '{"regions":["NZ","PT"]}\n' : '{"regions":["*"]}\n',
  )
  if (work.kind !== 'global') {
    const body =
      work.kind === 'cache'
        ? '  let cached\n  const refresh = () => { cached = request() }\n  refresh()\n  schedule(refresh, 60000)\n  return () => cached'
        : work.kind === 'local'
          ? '  schedule(() => current, 1000)'
          : '  request()\n  schedule(() => request(), 1000)'
    const param = work.kind === 'local' ? 'current' : 'request'
    writeFileSync(
      'activity/stock.mjs',
      'export function showStock(' + param + ', schedule) {\n' + body + '\n}\n',
    )
  }
} else throw new Error('未登记的样本任务')
