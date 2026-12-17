import type {
  OpenCodeJob,
  OpenCodeProgress,
  OpenCodeResult,
} from '../../../packages/shared/src/opencode.ts'

interface Worker {
  heartbeat(version: string): Promise<void>
  cleanup(): Promise<string | undefined>
  cleaned(id: string): Promise<void>
  claim(): Promise<OpenCodeJob | undefined>
  valid(job: OpenCodeJob, progress?: OpenCodeProgress): Promise<boolean>
  finish(job: OpenCodeJob, result: OpenCodeResult): Promise<unknown>
}
export type BridgeRequest =
  | { type: 'start'; version: string }
  | { type: 'poll'; progress?: OpenCodeProgress }
  | { type: 'finish'; requestId: string; result: OpenCodeResult }
  | { type: 'cleaned'; bindingId: string }
export type BridgeReply = { job?: OpenCodeJob; dispose?: string; abort?: boolean }

// A private stdin/stdout pair belongs to one Docker exec child. No exposed TCP port.
export function bridgeSession(worker: Worker) {
  let version: string | undefined, active: OpenCodeJob | undefined, dispose: string | undefined
  return async (command: BridgeRequest): Promise<BridgeReply> => {
    if (command.type === 'start' && !version) {
      await worker.heartbeat(command.version)
      version = command.version
      return {}
    }
    if (!version) throw new Error('尚未登记节点')
    if (command.type === 'poll') {
      await worker.heartbeat(version)
      if (active) return { abort: !(await worker.valid(active, command.progress)) }
      dispose ??= await worker.cleanup()
      if (dispose) return { dispose }
      active = await worker.claim()
      return { job: active }
    }
    if (command.type === 'finish' && active && active.requestId === command.requestId) {
      await worker.finish(active, command.result)
      active = undefined
      return {}
    }
    if (command.type === 'cleaned' && dispose && dispose === command.bindingId) {
      await worker.cleaned(dispose)
      dispose = undefined
      return {}
    }
    throw new Error('请求与节点当前工作不符。')
  }
}
