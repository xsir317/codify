import { useEffect, useRef, useState } from 'react'
import { Brain, ChevronDown, FileText, Paperclip, X } from 'lucide-react'
import type { AgentChoice, AgentOptions } from '../../../packages/shared/src/agent-catalog.ts'
import {
  type AgentFile,
  agentFileAccept,
  agentFileMime,
  maxAgentFileBytes,
  maxAgentFiles,
} from '../../../packages/shared/src/agent-files.ts'
import { attachmentWarning, editorSelection, fileWarning } from './agent-editor.ts'
import { Modal, message, request } from './ui.tsx'

// New conversations use the current project defaults. A thread always carries
// its own options so a project change cannot silently replace its binding.
function useDefaults(enabled: boolean) {
  const [options, setOptions] = useState<AgentOptions>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!enabled) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const current = await request<AgentOptions>('agent-options', undefined, abort.signal)
        if (abort.signal.aborted) return
        setOptions(current)
        fail('')
      } catch (e) {
        if (abort.signal.aborted) return
        fail(message(e))
      }
      timer = setTimeout(load, 5000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [enabled])
  return { options, error }
}

interface LocalFile {
  key: string
  file: File
  mime: string
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve((reader.result as string).split(',')[1]!)
    reader.onerror = () => reject(new Error('无法读取附件，请重新选择。'))
    reader.readAsDataURL(file)
  })
}

export function useAgentInput(
  initial: boolean,
  bound: AgentOptions | undefined,
  fail: (msg: string) => void,
) {
  const defaults = useDefaults(initial)
  const options = initial ? defaults.options : bound
  const [choice, choose] = useState<AgentChoice>()
  const [files, setFiles] = useState<LocalFile[]>([])
  const uploaded = useRef(new WeakMap<File, string>())
  const selected = options && editorSelection(options, choice)
  const problem =
    selected &&
    (attachmentWarning(files, selected.model.capabilities) ??
      fileWarning(
        files.map((item) => item.file),
        0,
        selected.model.inputLimits,
      ))
  function add(input: FileList) {
    const values = Array.from(input)
    if (!values.length) return
    const warning = fileWarning(values, files.length)
    if (warning) return fail(warning)
    const added = values.map((file) => ({
      key: crypto.randomUUID(),
      file,
      mime: agentFileMime(file.name)!,
    }))
    setFiles((old) => [...old, ...added])
    fail('')
  }
  function clear() {
    choose(undefined)
    setFiles([])
  }
  // Defer uploads until send. Keep successful IDs across a dropped receipt,
  // including when another file from the same batch needs to be retried.
  async function prepare() {
    if (!selected || selected.blocked || problem) throw new Error(problem ?? '请核对模型和思考强度。')
    const fileIds: string[] = []
    for (const { file, mime } of files) {
      let id = uploaded.current.get(file)
      if (!id) {
        const base64 = await readBase64(file)
        const result = await request<AgentFile>('agent-files', { name: file.name, mime, base64 })
        id = result.id
        uploaded.current.set(file, id)
      }
      fileIds.push(id)
    }
    return { ...selected.payload, ...(fileIds.length ? { fileIds } : {}) }
  }
  const remove = (key: string) => {
    setFiles((old) => old.filter((item) => item.key !== key))
    fail('')
  }
  return {
    options,
    selected,
    choose,
    files,
    problem,
    add,
    clear,
    prepare,
    remove,
    blocked: !selected || selected.blocked || !!problem || (initial && !!defaults.error),
    loadingError: initial && defaults.error,
  }
}

type Draft = ReturnType<typeof useAgentInput>

function FilePreview({
  item,
  remove,
  disabled,
}: {
  item: LocalFile
  remove: () => void
  disabled: boolean
}) {
  const [open, show] = useState(false)
  const [image, load] = useState('')
  const [text, read] = useState('')
  const [error, fail] = useState('')
  const { file, mime } = item
  const picture = mime.startsWith('image/')
  useEffect(() => {
    if (picture)
      void readBase64(file)
        .then((value) => load('data:' + mime + ';base64,' + value))
        .catch((e) => fail(message(e)))
    else if (open)
      void file
        .slice(0, 8192)
        .text()
        .then(read)
        .catch((e) => fail(message(e)))
  }, [picture, file, mime, open])
  return (
    <div className="draft-file">
      <button type="button" aria-label={'预览 ' + file.name} onClick={() => show(true)}>
        {image ? <img alt="" src={image} /> : <FileText size={17} />}
        <span>{file.name}</span>
      </button>
      <button type="button" aria-label={'移除 ' + file.name} disabled={disabled} onClick={remove}>
        <X size={15} />
      </button>
      {open && (
        <Modal title="附件预览" close={() => show(false)}>
          <div className="agent-preview">
            <h3>{file.name}</h3>
            {error ? (
              <p role="alert" className="error">
                {error}
              </p>
            ) : picture ? (
              image && (
                <img
                  alt={file.name}
                  src={image}
                  onError={() => fail('无法显示图片，请核对文件内容。')}
                />
              )
            ) : (
              <pre>{text}</pre>
            )}
            <small>
              {file.size.toLocaleString('zh-CN')} 字节
              {!picture && file.size > 8192 && ' · 仅预览前 8 KB'}
            </small>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function DraftMaterials({ draft, disabled }: { draft: Draft; disabled: boolean }) {
  const { options, selected, files, problem, loadingError } = draft
  return (
    <>
      {!!files.length && (
        <div className="draft-files">
          {files.map((item) => (
            <FilePreview
              key={item.key}
              item={item}
              remove={() => draft.remove(item.key)}
              disabled={disabled}
            />
          ))}
        </div>
      )}
      {problem && (
        <div className="agent-block" role="alert">
          {problem}
        </div>
      )}
      {loadingError && (
        <div className="agent-block" role="alert">
          暂时无法核对工作 AI 配置，正在重试。{loadingError}
        </div>
      )}
      {selected?.blocked && (
        <div className="agent-block" role="alert">
          {options?.warning ?? '项目配置已更新，请重新确认工作模型。'}
          <button type="button" disabled={disabled} onClick={() => draft.choose(selected.explicit)}>
            确认使用{selected.model.label}
            {selected.effortId &&
              ' · ' + selected.model.efforts.find((e) => e.id === selected.effortId)?.label}
          </button>
        </div>
      )}
    </>
  )
}

export function AgentControls({ draft, disabled }: { draft: Draft; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const { options, selected, choose, add } = draft
  if (!options || !selected) return <small>正在读取工作 AI 配置…</small>
  const { model, effortId } = selected
  const { images, files } = model.capabilities
  const accept = model.inputLimits?.formats.join(',') ?? agentFileAccept
  return (
    <div className="agent-controls">
      {(files || images) && (
        <>
          <input
            hidden
            type="file"
            ref={input}
            multiple
            accept={accept}
            onChange={(event) => {
              if (event.target.files) add(event.target.files)
              event.target.value = ''
            }}
          />
          <button
            className="attach-file"
            type="button"
            aria-label="添加附件"
            title={
              '可拖放' +
              (images ? '或粘贴图片' : '文件') +
              '，最多 ' +
              (model.inputLimits?.maxFiles ?? maxAgentFiles) +
              ' 个，每个 ' +
              (model.inputLimits?.maxFileBytes ?? maxAgentFileBytes) / 1024 / 1024 +
              ' MB'
            }
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <Paperclip size={17} />
          </button>
        </>
      )}
      {options.allowModel && options.models.length > 1 && (
        <label className="agent-select">
          <select
            aria-label="工作模型"
            title="工作模型"
            disabled={disabled}
            value={model.id}
            onChange={(event) => {
              const item = options.models.find((entry) => entry.id === event.target.value)!
              choose({ modelId: item.id, effortId: item.defaultEffortId })
            }}
          >
            {options.models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
      )}
      {options.allowEffort && model.efforts.length > 1 && (
        <label className="agent-select">
          <Brain size={15} />
          <select
            aria-label="思考强度"
            title="思考强度"
            disabled={disabled}
            value={effortId}
            onChange={(event) => choose({ modelId: model.id, effortId: event.target.value })}
          >
            {model.efforts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
      )}
    </div>
  )
}
