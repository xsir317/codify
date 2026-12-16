import type { Diagnosis, TaskEvent, TaskStatus } from './model.ts'
import type { GitScope } from './scope.ts'
import type { Work } from './dispatch.ts'

export const titles: Record<Work['kind'], string> = {
  diagnose: '排查库存轮询',
}
export type Member = { actorId: string; name: string; title: string }
export interface SessionInfo extends Member {
  project: { id: string; name: string }
  scope: GitScope
  online: boolean
}

export interface TaskSummary {
  id: string
  title: string
  kind: Work['kind']
  actorId: string
  status: TaskStatus
  createdAt: string
  version: number
}

export interface TaskView extends TaskSummary {
  instruction: string
  historyMode: GitScope['historyMode']
  workspaceMode: GitScope['workspaceMode']
  conclusion: string
  diagnosis: Diagnosis | null
  events: TaskEvent[]
  elapsedMs: number | null
  cleaned: boolean | null
  revisionCount: number
  attemptCount: number
}
