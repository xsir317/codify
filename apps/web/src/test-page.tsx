import { useEffect, useState } from 'react'
import type { BrandRequest, TestPage } from '../../../packages/shared/src/releases.ts'
import { Checks, Preview } from './patch.tsx'
import { message, request } from './ui.tsx'

function Sample({ item }: { item: TestPage }) {
  return (
    <>
      <p>本机共享测试环境 · 第 {item.generation} 次部署</p>
      {item.preview ? <Preview page={item.preview} /> : <p>当前样本不支持静态预览。</p>}
      <Checks patch={{ verification: item.verification, untested: item.untested }} />
    </>
  )
}
export function TestSite({ route }: { route: string }) {
  const [, id, delivery] = route.split('/')
  const [item, set] = useState<TestPage>()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!id || !delivery) {
      fail('测试链接无效。')
      return
    }
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const page = await request<TestPage>(
          'threads/' + encodeURIComponent(id!) + '/releases/' + encodeURIComponent(delivery!) + '/test',
          undefined,
          abort.signal,
        )
        if (abort.signal.aborted) return
        set(page)
        fail('')
      } catch (e) {
        if (abort.signal.aborted) return
        set(undefined)
        fail(message(e))
      }
      timer = setTimeout(load, 3000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [id, delivery])
  return (
    <div className="stack">
      <h1>模拟测试环境{item && ' · V' + item.number}</h1>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : item ? (
        <section className="panel">
          <Sample item={item} />
        </section>
      ) : (
        <p>正在核对测试环境…</p>
      )}
      {item && <a href={'#thread/' + id}>返回对话</a>}
    </div>
  )
}
export function Checkpoints() {
  const [items, set] = useState<BrandRequest[]>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [done, notify] = useState('')
  useEffect(() => {
    if (busy) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        set(await request<BrandRequest[]>('checkpoints', undefined, abort.signal))
      } catch (e) {
        if (abort.signal.aborted) return
        set(undefined)
        fail(message(e))
      }
      if (!abort.signal.aborted) timer = setTimeout(load, 5000)
    }
    void load()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [busy])
  async function submit(item: BrandRequest, decision: 'PASS' | 'REVISE') {
    wait(true)
    fail('')
    notify('')
    try {
      await request('threads/' + item.threadId + '/checkpoints/brand', {
        binding: item.binding,
        decision,
      })
      notify('已记录品牌验收结果')
      set(undefined)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="stack">
      <h1>品牌验收</h1>
      <p>请核对当前联名活动页的模拟版本。通过后仍需发布人确认。</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="green" role="status">
          {done}
        </p>
      )}
      {items?.length === 0 && <p className="empty">暂无待验收的版本</p>}
      {items?.map((item) => (
        <section className="panel brand-request" key={item.threadId}>
          <h3>
            联名活动页 · V{item.number} <code>#{item.threadId.slice(0, 8)}</code>
          </h3>
          <Sample item={item} />
          <div className="actions">
            <button className="secondary" disabled={busy} onClick={() => submit(item, 'REVISE')}>
              退回调整
            </button>
            <button className="primary" disabled={busy} onClick={() => submit(item, 'PASS')}>
              验收通过
            </button>
          </div>
        </section>
      ))}
    </div>
  )
}
