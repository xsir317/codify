import { accessSync, constants, existsSync } from 'node:fs'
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
  canWrite('activity/stock.mjs') ||
  existsSync('/var/run/docker.sock') ||
  Object.values(networkInterfaces())
    .flat()
    .some((net) => net && !net.internal)
)
  throw new Error('隔离条件不满足')
if (work.kind !== 'diagnose') throw new Error('未登记的样本任务')
console.log(JSON.stringify(diagnose(process.cwd())))
