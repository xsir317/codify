import { useState } from 'react'
import {
  ChevronDown,
  Clock3,
  Download,
  FileText,
  Image,
  ListPlus,
  LoaderCircle,
  Square,
} from 'lucide-react'
import type { AgentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import type { AgentTurnView } from '../../../packages/shared/src/agent.ts'
import type { AgentFile } from '../../../packages/shared/src/agent-files.ts'
import type { ThreadView } from '../../../packages/shared/src/threads.ts'
import { usageLabel, type AgentOperation } from './agent-editor.ts'
import { Modal } from './ui.tsx'

export type AgentAction = (agent: AgentTurnView, operation: AgentOperation) => void

export function currentAgent(thread?: ThreadView) {
  return thread?.turns.findLast(
    (turn) => !turn.runId && (turn.agent?.status === 'waiting' || turn.agent?.status === 'running'),
  )?.agent
}

export function AgentFiles({ files }: { files: AgentFile[] }) {
  return (
    <div className="agent-files">
      {files.map((file) => (
        <a
          key={file.id}
          href={'/api/agent-files/' + encodeURIComponent(file.id) + '?download=1'}
          download={file.name}
          aria-label={'下载 ' + file.name}
        >
          {file.kind === 'image' ? <Image size={16} /> : <FileText size={16} />}
          <span>{file.name}</span>
          <Download size={14} />
        </a>
      ))}
    </div>
  )
}

export function AgentDetails({
  agent,
  options,
  onAnswer,
}: {
  agent: AgentTurnView
  options?: AgentOptions
  onAnswer?: AgentAction
}) {
  const question = agent.question
  const busy = agent.status === 'running' || agent.status === 'waiting'
  const model = options?.models.find((item) => item.id === agent.actualModelId)
  const effort = model?.efforts.find((item) => item.id === agent.actualEffortId)
  return (
    <>
      {busy && agent.progress && (
        <div className="agent-progress" role="status">
          {agent.status === 'running' && <LoaderCircle size={14} className="spin" />}
          {agent.progress}
        </div>
      )}
      {question && options?.capabilities.questions && agent.status === 'waiting' && (
        <div role="group" className="agent-question" aria-label={question.text}>
          <strong>{question.text}</strong>
          <div>
            {question.options.map((answer) => (
              <button
                key={answer}
                className="secondary"
                type="button"
                disabled={!onAnswer}
                onClick={() =>
                  onAnswer?.(agent, { action: 'answer', questionId: question.id, text: answer })
                }
              >
                {answer}
              </button>
            ))}
          </div>
        </div>
      )}
      {!!agent.supplements?.length && (
        <ul className="agent-supplements">
          {agent.supplements.map((text, index) => (
            <li key={index}>你补充了「{text}」</li>
          ))}
        </ul>
      )}
      {agent.notice && (
        <div className="agent-notice" role="status">
          {agent.notice}
        </div>
      )}
      {agent.artifact && <AgentFiles files={[agent.artifact]} />}
      <details className="agent-details">
        <summary>
          本轮记录
          <ChevronDown size={13} />
        </summary>
        <div>
          {!!agent.tools?.length && (
            <ul>
              {agent.tools.map((tool, index) => (
                <li key={index}>{tool}</li>
              ))}
            </ul>
          )}
          {agent.external && <span>请求模型 {agent.modelId}</span>}
          <span>实际模型 {model?.label ?? agent.actualModelId ?? '未知'}</span>
          {agent.transport && (
            <span>
              实际接入 {agent.transport.toUpperCase()}
              {agent.fallback && '（备用）'}
            </span>
          )}
          {(agent.effortId || agent.actualEffortId) && (
            <span>思考强度 {effort?.label ?? agent.actualEffortId ?? '未知'}</span>
          )}
          <span>{usageLabel(agent)}</span>
        </div>
      </details>
    </>
  )
}

interface InteractionProps {
  agent: AgentTurnView
  options: AgentOptions
  disabled: boolean
  act: AgentAction
}

export function AgentActivity({ agent, options, disabled, act }: InteractionProps) {
  const [confirm, ask] = useState(false)
  const { queued } = agent
  return (
    <>
      {queued && (
        <div className="agent-queue">
          <Clock3 size={15} />
          <span>
            下一轮 · 尚未发送
            <br />
            {queued.text}
          </span>
          <button
            className="quiet"
            disabled={disabled}
            type="button"
            onClick={() => act(agent, { action: 'withdraw', queueId: queued.id })}
          >
            撤回排队
          </button>
        </div>
      )}
      <div className="thread-action agent-active">
        <small>
          {agent.status === 'waiting' && options.capabilities.questions
            ? '请先回答工作 AI 的问题。'
            : options.capabilities.steer
              ? (options.workbench?.steerHint ?? '可以追加本轮要求。')
              : options.capabilities.queue && !queued
                ? '可以安排下一轮消息，本轮结束后发送。'
                : '本轮结束后可以继续发送。'}
        </small>
        <div>
          <button
            className="secondary"
            type="button"
            disabled={disabled}
            onClick={() => act(agent, { action: 'stop' })}
          >
            <Square size={12} fill="currentColor" />
            停止本轮
          </button>
          {options.capabilities.forceStop && (
            <button className="quiet" type="button" disabled={disabled} onClick={() => ask(true)}>
              强制停止
            </button>
          )}
        </div>
      </div>
      {confirm && (
        <Modal title="强制停止本轮？" close={() => ask(false)}>
          <p>未完成的工作可能丢失。已有版本和对话将保留。</p>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => ask(false)}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={disabled}
              onClick={() => {
                ask(false)
                act(agent, { action: 'forceStop' })
              }}
            >
              确认强制停止
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

export function AgentDuringRun({
  agent,
  options,
  act,
  disabled,
  text,
}: InteractionProps & { text: string }) {
  return (
    <div className="agent-during">
      {options.capabilities.steer && (
        <button
          type="button"
          className="primary"
          disabled={disabled || !text}
          onClick={() => act(agent, { action: 'steer', text })}
        >
          追加到本轮
        </button>
      )}
      {options.capabilities.queue && !agent.queued && (
        <button
          type="button"
          className="secondary"
          disabled={disabled || !text}
          onClick={() => act(agent, { action: 'queue', text })}
        >
          <ListPlus size={15} />
          安排到下一轮
        </button>
      )}
    </div>
  )
}
