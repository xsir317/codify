import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { Role } from '../../../packages/shared/src/model.ts'
import { digest } from '../../../packages/shared/src/sign.ts'
import { ApiError } from './api-error.ts'
import type { Store } from './store.ts'
import { latest, requireCurrent, transition } from './tasks.ts'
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
      const { view, writeBlock } = await threadContext(store, tx, actor, id, true)
      const current = view.candidates.at(-1)
      if (
        writeBlock ||
        view.project === 'pr' ||
        version !== view.version ||
        current?.id !== candidateId ||
        current.patch?.exitCode !== 0
      )
        throw new ApiError(409, writeBlock ?? '请核对当前项目、候选及权限。')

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
