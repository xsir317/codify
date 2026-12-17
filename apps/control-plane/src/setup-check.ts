import type { Project, Task } from '../../../packages/shared/src/model.ts'
import { parseSamplePage } from '../../../packages/shared/src/opencode-page.ts'
import type { Patch } from '../../../packages/shared/src/artifacts.ts'
import { activeSetup, type SetupConfig } from '../../../packages/shared/src/project-setup.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { validateSetup } from './setup-policy.ts'

// Offline adapter. Recheck only the approved candidate bytes; never execute
// a project-supplied command inside the control plane.
export function checkSetupPatch(config: SetupConfig, patch: Patch): string | undefined {
  const failure = validateSetup(config)[0]
  if (failure) return failure
  if (patch.exitCode !== 0 || !patch.changes.length) return '候选缺少成功的隔离检查。'
  for (const { path, after } of patch.changes) {
    if (!after) continue
    if (/^(?:<{7}|>{7}|={7})(?: |$)/m.test(after.text)) return '检查发现未处理的冲突标记。'
    if (!config.test.endsWith(':ci')) continue
    if (path === 'activity/page/index.html' && !parseSamplePage(after.text.trim()))
      return '页面检查失败，请核对标题和库存按钮。'
    if (path.endsWith('.json')) {
      try {
        JSON.parse(after.text)
      } catch {
        return 'JSON 检查失败，请核对改动的配置文件。'
      }
    }
  }
}
export function environmentCurrent(task: Task, project: Project) {
  const setup = activeSetup(project)
  const attempt = task.attempts.at(-1)
  const patch = attempt?.result?.ok && attempt.result.patch
  if (!patch || !attempt) return true
  if (checkSetupPatch(setup.config, patch)) return false
  if ((task.workflow.chat?.environmentVersion ?? 1) === setup.environmentVersion) return true
  const checked = task.workflow.setupCheck
  return (
    checked?.environmentVersion === setup.environmentVersion &&
    checked.candidateId === attempt.id &&
    checked.digest === digest(patch.changes)
  )
}
