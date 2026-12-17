import { useEffect, useState } from 'react'
import { GitPullRequest } from 'lucide-react'
import type { TaskView } from '../../../packages/shared/src/views.ts'
import { request, message, Modal } from './ui.tsx'
import './delivery.css'

export function DeliveryPanel({
  task,
  candidate,
  intent,
  readOnly = false,
}: {
  task: TaskView
  candidate?: number
  intent?: string
  readOnly?: boolean
}) {
  const [confirm, show] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const d = task.delivery
  const plan = d ?? task.deliveryPlan
  useEffect(() => {
    if (intent && task.canDeliver && !readOnly) show(true)
  }, [intent])
  if (!plan) return null
  const title = !d
    ? '交付本版改动'
    : d.pr
      ? '已创建模拟 PR'
      : d.phase === 'UNKNOWN'
        ? '交付结果待核对'
        : d.phase === 'RETRY'
          ? '等待重试'
          : d.phase === 'STOPPED'
            ? '交付已停止'
            : d.commit
              ? '已创建特性分支'
              : '正在核对本地分支'
  async function recover(action: 'CHECK' | 'RETRY') {
    if (!d || busy) return
    wait(true)
    fail('')
    try {
      await request('tasks/' + task.id + '/deliveries/' + d.id + '/recover', {
        action,
        version: task.version,
      })
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  async function deliver(checkOnly = false) {
    wait(true)
    fail('')
    try {
      await request('tasks/' + task.id + '/deliveries', {
        ...(checkOnly ? { checkOnly: true } : {}),
        revisionId: task.revisionId,
        version: task.version,
      })
      show(false)
    } catch (e) {
      fail(message(e))
      show(false)
    } finally {
      wait(false)
    }
  }
  const summary = (
    <div className="delivery-summary">
      <div>
        <span>目标</span>
        <code>
          {plan.branch} → {plan.base}
        </code>
      </div>
      <div>
        <span>基线</span>
        <code>{task.baseCommitSha}</code>
      </div>
      {d?.commit && (
        <div>
          <span>提交</span>
          <code>{d.commit}</code>
        </div>
      )}
      {d?.pr && (
        <div>
          <span>PR</span>
          <code>{d.pr}</code>
        </div>
      )}
    </div>
  )
  return (
    <section className={candidate && !d ? 'delivery pr-action' : 'panel delivery'}>
      {(!candidate || d) && (
        <>
          <div className="section-title">
            <h3>
              <GitPullRequest size={18} />
              {title}
            </h3>
            <small>本机样本仓库</small>
          </div>
          {summary}
          <p>
            {d?.pr
              ? '未合并、未发布。后续测试、合并和发布请走公司原流程。'
              : d?.phase === 'STOPPED'
                ? task.events.at(-1)?.message
                : '特性分支保存在本机，PR 为模拟记录，主干保持不变。'}
          </p>
        </>
      )}
      {!readOnly && d?.phase === 'UNKNOWN' && (
        <div className="actions">
          <small>仅核对已发生的操作，暂不重试。</small>
          <button className="secondary" disabled={busy} onClick={() => recover('CHECK')}>
            核对实际结果
          </button>
        </div>
      )}
      {!readOnly && d?.phase === 'RETRY' && (
        <div className="actions">
          <small>{d.commit ? '分支已经创建，尚未找到模拟 PR。' : '已核对目标分支不存在。'}</small>
          <button className="primary" disabled={busy} onClick={() => recover('RETRY')}>
            {d.commit ? '只重试创建 PR' : '重试创建分支'}
          </button>
        </div>
      )}
      {!readOnly && task.recheckDelivery && (
        <div className="actions">
          <small>评审依据或裁决权限已变化，本次只复核，不创建分支。</small>
          <button className="secondary" disabled={busy} onClick={() => deliver(true)}>
            重新核对交付依据
          </button>
        </div>
      )}
      {!readOnly && task.canDeliver && (
        <div className="actions">
          <small>
            {candidate ? '交付 V' + candidate : '交付第 ' + task.revisionCount + ' 版'} ·{' '}
            {task.patch?.changes.length} 个文件
          </small>
          <button className="primary" disabled={busy} onClick={() => show(true)}>
            创建本地 PR
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirm && task.canDeliver && !readOnly && (
        <Modal
          title={candidate ? '确认交付 V' + candidate : '确认交付当前版本'}
          close={() => show(false)}
        >
          <p>
            <b>{plan.title}</b>
          </p>
          <p>{plan.body}</p>
          {summary}
          <p>确认后先创建本地特性分支，再独立核对创建模拟 PR 的权限。</p>
          <div className="actions">
            <button className="secondary" onClick={() => show(false)}>
              返回审阅
            </button>
            <button className="primary" disabled={busy} onClick={() => deliver()}>
              确认创建
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
