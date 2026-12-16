import { useEffect, useRef, type ReactNode } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CircleDashed,
  Clock3,
  LoaderCircle,
  PauseCircle,
  X,
} from 'lucide-react'
import type { TaskStatus } from '../../../packages/shared/src/model.ts'

export async function request<T>(
  url: string,
  body?: unknown,
  signal?: AbortSignal,
  method: 'POST' | 'PATCH' = 'POST',
): Promise<T> {
  const res = await fetch('/api/' + url, {
    signal,
    ...(body === undefined
      ? {}
      : {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.message || '请求失败，请稍后重试')
  return data
}
export const message = (err: unknown) => (err instanceof Error ? err.message : '暂时无法连接')
export const date = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const time = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour12: false })
export function Mark() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M16 2L29 9.5 22 13.6 16 10.1 6.8 15.4 2.5 13V9.7Z" fill="#8679FF" />
      <path d="M2.5 13 9.6 17.1V19.7L16 23.4 29 15.9V23L16 30 2.5 22.4Z" fill="#5146DE" />
      <path d="M16 11.8L22 15.3V18L16 21.4 10.8 18.4V14.7Z" fill="#6957ED" />
    </svg>
  )
}
const statuses: Record<TaskStatus, string> = {
  CREATED: '已创建',
  REVIEWING: '核验中',
  QUEUED: '排队中',
  DISPATCHED: '已派单',
  RUNNING: '执行中',
  CHECKING: '检查中',
  PAUSED: '已暂停',
  ESCALATED: '原任务未派单',
  AWAITING_SCOPE: '等待范围确认',
  WAITING_EVIDENCE: '等待补证',
  AWAITING_REVISION: '等待发起人修订',
  READY: '已就绪',
  DELIVERING: '交付中',
  COMPLETED: '已完成',
  FAILED: '执行失败',
  BLOCKED: '已阻止',
  CANCELLED: '已取消',
}
export function Status({ value, compact = false }: { value: TaskStatus; compact?: boolean }) {
  const tone =
    value === 'COMPLETED'
      ? 'green'
      : ['FAILED', 'BLOCKED'].includes(value)
        ? 'red'
        : value === 'CANCELLED'
          ? 'muted'
          : value.startsWith('AWAITING') || value.startsWith('WAITING') || value.startsWith('PAUS')
            ? 'amber'
            : 'purple'
  const Icon = {
    green: CheckCircle2,
    red: AlertCircle,
    muted: CircleDashed,
    amber: PauseCircle,
    purple:
      value === 'READY'
        ? CheckCircle2
        : value === 'ESCALATED'
          ? CircleDashed
          : value === 'QUEUED'
            ? Clock3
            : LoaderCircle,
  }[tone]
  return (
    <span className={(compact ? 'status-icon ' : 'badge ') + tone} aria-label={statuses[value]}>
      <Icon size={compact ? 15 : 14} className={Icon === LoaderCircle ? 'spin' : ''} />
      {!compact && statuses[value]}
    </span>
  )
}
export function Modal({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="modal-inner">
        <header>
          <h2>{title}</h2>
          <button type="button" onClick={close} className="icon-button" aria-label="关闭">
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}
export function Avatar({ id, name }: { id: string; name: string }) {
  return <span className={'avatar user-' + id}>{name[0]}</span>
}
export function Tick() {
  return <Check size={17} className="ink" />
}
