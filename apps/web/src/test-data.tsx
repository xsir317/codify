import { useEffect, useState } from 'react'
import { message, request } from './ui.tsx'

type Reader = { actorId: string; name: string; enabled: boolean; revision: number }

export function TestData({ project }: { project: string }) {
  const path = 'admin/projects/' + project + '/test-data'
  const [rows, setRows] = useState<Reader[]>([])
  const [selected, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const subject = rows.find((row) => row.actorId === selected)
  useEffect(() => {
    const controller = new AbortController()
    request<Reader[]>(path, undefined, controller.signal)
      .then(setRows)
      .catch((error) => {
        if (!controller.signal.aborted) setNotice(message(error))
      })
    return () => controller.abort()
  }, [path])
  async function change({ actorId, enabled, revision, name }: Reader) {
    setBusy(true)
    setNotice('')
    try {
      setRows(await request<Reader[]>(path, { actorId, enabled: !enabled, revision }))
      setNotice(
        enabled
          ? '已撤销' + name + '的查询权限，原查询结果已隐藏。'
          : '已授予' + name + '只读查询权限。请在工作台重新发起排查。',
      )
    } catch (error) {
      setNotice(message(error))
      await request<Reader[]>(path)
        .then(setRows)
        .catch(() => setRows([]))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel">
      <h2>测试数据只读权限</h2>
      <p className="subtext">
        成员可在工作台发送「排查测试账号活动资格」，核对模拟测试账号地区、活动开放地区和实际提测版本。该权限不允许修改测试数据。
      </p>
      <div className="owner-row">
        <label htmlFor="test-reader">项目成员</label>
        <select
          id="test-reader"
          value={selected}
          disabled={busy}
          onChange={(e) => {
            select(e.target.value)
            setNotice('')
          }}
        >
          <option value="">选择成员</option>
          {rows.map((row) => (
            <option key={row.actorId} value={row.actorId}>
              {row.name} · {row.enabled ? '可查询' : '未授权'}
            </option>
          ))}
        </select>
        <button
          className="secondary more"
          disabled={busy || !subject}
          onClick={() => subject && change(subject)}
        >
          {subject?.enabled ? '撤销查询权限' : '授予查询权限'}
        </button>
      </div>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
    </section>
  )
}
