import { useEffect, useState } from 'react'
import {
  descriptions,
  quantityText,
  slots,
  type ProfileView,
} from '../../../packages/shared/src/context.ts'
import { date, message, request } from './ui.tsx'

export function ProjectProfile({ id }: { id: string }) {
  const url = 'admin/projects/' + id + '/context'
  const [current, set] = useState<ProfileView>()
  const [note, notify] = useState('')
  const [error, fail] = useState('')
  const [renew, confirm] = useState(false)
  const [busy, wait] = useState(false)
  useEffect(() => {
    request<ProfileView>(url)
      .then(set)
      .catch((e) => fail(message(e)))
  }, [url])
  async function save() {
    if (!current) return
    wait(true)
    notify('')
    fail('')
    try {
      const { profile, version } = current
      set(await request<ProfileView>(url, { version, profile, renew }))
      confirm(false)
      notify('已保存。新的评审将使用更新后的项目画像。')
    } catch (e) {
      fail(
        message(e).includes('请求内容无效')
          ? '请检查数值与区间上下界。'
          : '画像或权限已变化，请刷新后重试。',
      )
    } finally {
      wait(false)
    }
  }
  const profile = current?.profile
  return (
    <section className="panel profile">
      <div className="section-title">
        <h2>项目画像</h2>
        <span className="count">v{current?.version ?? '…'}</span>
      </div>
      <p className="subtext">
        合成生产环境 · 仅供独立技术评审。可填单值或区间，如 80-120。留空表示未知。
      </p>
      {current && profile && (
        <fieldset disabled={busy}>
          {(['description', 'constraint'] as const).map((name) => (
            <label key={name}>
              {name === 'description' ? '业务与服务负责人' : '关键约束'}
              <textarea
                rows={2}
                maxLength={500}
                value={profile[name]}
                onChange={(e) => set({ ...current, profile: { ...profile, [name]: e.target.value } })}
              />
            </label>
          ))}
          <div className="metric-grid">
            {slots.map((slot) => {
              const metrics = current.metrics.filter((m) => m.slot === slot)
              return (
                <label key={slot}>
                  {descriptions[slot]}
                  <span>
                    {slot === 'turnover' ? '元' : slot === 'peak' || slot === 'capacity' ? 'QPS' : '人'}
                  </span>
                  <input
                    aria-label={descriptions[slot]}
                    value={profile.values[slot]}
                    maxLength={48}
                    placeholder="未知"
                    onChange={(e) =>
                      set({
                        ...current,
                        profile: { ...profile, values: { ...profile.values, [slot]: e.target.value } },
                      })
                    }
                  />
                  {metrics.map((m) => (
                    <small key={m.source} className={m.quality === 'USABLE' ? '' : 'amber'}>
                      {m.source === 'PUSH' ? '注入 ' + (quantityText(m.value) || '未知') + ' · ' : ''}
                      {m.qualityReason}
                      {m.quality === 'USABLE' ? ' · 至 ' + date(m.validUntil) : ''}
                    </small>
                  ))}
                </label>
              )
            })}
          </div>
          <p className="subtext">
            小范围指新西兰与葡萄牙。峰值并发为估算值，已有峰值与上限按同一请求组合实测。流水按支付成功金额统计，未扣退款。
          </p>
          <label>
            <input
              type="checkbox"
              checked={!!profile.mcp}
              onChange={(e) => set({ ...current, profile: { ...profile, mcp: e.target.checked } })}
            />{' '}
            允许评审在缺少并发或容量时查询模拟 MCP 汇总数据
          </label>
          <div className="actions">
            <label>
              <input type="checkbox" checked={renew} onChange={(e) => confirm(e.target.checked)} />{' '}
              已重新核对全部手工指标，更新有效期
            </label>
            <button className="primary" onClick={save} disabled={busy}>
              保存画像
            </button>
          </div>
        </fieldset>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="green">
          {note}
        </p>
      )}
    </section>
  )
}
