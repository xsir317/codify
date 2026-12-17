import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role } from '../../../packages/shared/src/model.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { ApiError } from './api-error.ts'
import type { Store } from './store.ts'
import { latest, requireCurrent, transition } from './tasks.ts'
import { mockGrants, releaseWorkflow } from './release-policy.ts'
import { rollbackTarget } from './release-rollback.ts'
import { effectState, lockEnvironment } from './release-store.ts'
import { threadContext } from './threads.ts'
import { evaluateStep, reviewSubject, validGate } from './workflow.ts'

export function registerRecheck(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  app.post('/api/threads/:id/recheck', async (req) => {
    const actor = await member(req)
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { version, candidateId } = z
      .strictObject({ version: z.string(), candidateId: z.uuid() })
      .parse(req.body)
    return store.db.transaction(async (tx) => {
      const { view, allCandidates, writeBlock, owner, project } = await threadContext(
        store,
        tx,
        actor,
        id,
        true,
      )
      const current = allCandidates.find((c) => c.id === candidateId)
      if (
        writeBlock ||
        view.project === 'pr' ||
        version !== view.version ||
        current?.patch?.exitCode !== 0
      )
        throw new ApiError(409, writeBlock ?? '请核对当前项目、候选及权限。')

      // A rollback may depend on two earlier versions. Neither an arbitrary
      // historical draft nor a release belonging to another thread qualifies.
      if (current !== view.candidates.at(-1)) {
        const scope = { projectId: owner.projectId, mode: view.project }
        await lockEnvironment(tx, scope)
        const { history, live } = await effectState(tx, scope, id)
        const target = rollbackTarget(history, live)
        if (
          !mockGrants(owner).rollback ||
          !live ||
          !target ||
          ![live, target].some(
            (row) =>
              row.threadId === id &&
              row.data.workflowVersion === releaseWorkflow(scope.mode, project).version &&
              row.data.candidate.id === current.id &&
              row.data.candidate.digest === current.digest &&
              row.data.candidate.runId === current.runId &&
              row.data.candidate.revisionId === current.revisionId,
          )
        )
          throw new ApiError(409, '仅可复核当前草稿、线上版本和可回滚目标。')
      }
      await store.changeIn(tx, current.runId, async (task, project, owner) => {
        requireCurrent(task, project, owner)
        const last = task.workflow.reviews?.at(-1)
        // Refresh only the evidence for the same checked bytes. A different
        // subject needs its own execution, not approval under an old run.
        if (
          task.status !== 'READY' ||
          task.workflow.chat?.threadId !== id ||
          task.workflow.chat.project !== view.project ||
          latest(task)?.id !== candidateId ||
          last?.target.stage !== 'CHANGE' ||
          digest(reviewSubject(task, owner, 'CHANGE').target) !== digest(last.target) ||
          (await validGate(store, tx, task, owner, 'CHANGE'))
        )
          throw new ApiError(409, '候选已变化或无需重新评审。')
        transition(task, 'CHECKING', '发起人申请按最新依据重新评审当前版本', 'human')
        await evaluateStep(tx, task, owner)
      })
      return (await threadContext(store, tx, actor, id, false)).view
    })
  })
}
