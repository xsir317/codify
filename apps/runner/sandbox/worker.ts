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
  (['diagnose', 'style', 'copy', 'price'].includes(work.kind) && canWrite('activity/stock.mjs')) ||
  existsSync('/var/run/docker.sock') ||
  Object.values(networkInterfaces())
    .flat()
    .some((net) => net && !net.internal)
)
  throw new Error('隔离条件不满足')
if (work.kind === 'diagnose') {
  if (canWrite('activity/page/style.css')) throw new Error('只读任务不得修改页面')
  console.log(JSON.stringify(diagnose(process.cwd())))
} else if (work.kind === 'style') {
  writeFileSync(
    'activity/page/style.css',
    'button { color: white; background: #5046df; border: 0; border-radius: 8px; padding: 10px 16px; }\n',
  )
} else if (work.kind === 'copy') {
  const file = 'activity/page/index.html'
  writeFileSync(file, readFileSync(file, 'utf8').replace('冬日活动', '冬日限时特惠'))
} else if (work.kind === 'price') {
  if (canWrite('activity/page/index.html')) throw new Error('计价任务不得修改页面')
  writeFileSync('pricing/discount.mjs', 'export const discount = 0.75\n')
} else if (work.kind === 'compat') {
  writeFileSync('activity/stock-label.mjs', 'export const label = response => response.available\n')
} else if (['global', 'regional', 'poll', 'realtime', 'local', 'cache'].includes(work.kind)) {
  if (work.kind !== 'regional') writeFileSync('activity/audience.json', '{"regions":["*"]}\n')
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
