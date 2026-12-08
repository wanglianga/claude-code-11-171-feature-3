/**
 * 私信附件预览页（React 外壳 + 无框架安全内核）。
 *
 * - 附件清单来自后端；只有清单声明 open 且本区审核已批准的附件可请求。
 * - 正文一律经 preview/core 的白名单重建，绝不 innerHTML。
 * - 快速切换附件时，迟到的旧响应由内核丢弃。
 * - 未开放/未获准附件：清除旧预览、显示原因，不发出正文请求。
 * - 登记附页由清单声明，点击时同源取回文本，不打开新窗口。
 */
import { useEffect, useRef, useState } from 'react'
import { endpoints } from '../api'
import { useAuth, useToast } from '../state'
import { AttachmentPreviewController, resetPreviewMetrics } from '../preview/core'
import type { AttachmentManifestEntry, AttachmentManifest, MyMessage } from '../types'

interface Props { messageId: number }

export default function MessageAttachmentsPage({ messageId }: Props) {
  const { user } = useAuth()
  const [manifest, setManifest] = useState<AttachmentManifest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [metricsLine, setMetricsLine] = useState('')
  const hostRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<AttachmentPreviewController | null>(null)

  useEffect(() => {
    let alive = true
    setManifest(null); setError(null); setActive(null); setMetricsLine('')
    resetPreviewMetrics()
    endpoints.attachmentManifest(messageId)
      .then((m) => { if (alive) setManifest(m) })
      .catch((e) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [messageId, user?.id])

  useEffect(() => {
    if (!manifest || !hostRef.current) return
    const entries: AttachmentManifestEntry[] = manifest.entries
    const controller = new AttachmentPreviewController({
      host: hostRef.current,
      entries: entries.map((e) => ({ id: e.id, title: e.title, open: e.open, registeredPages: e.registeredPages })),
      loaders: {
        loadDocument: async (attachment) => {
          const doc = await endpoints.attachmentDocument(messageId, attachment.id)
          return { html: doc.html }
        },
        loadPage: async (url) => {
          const text = await endpoints.attachmentPage(url)
          return text
        },
      },
    })
    controllerRef.current = controller
    const onReady = () => {
      const metrics = window.__attachmentPreviewMetrics
      const last = metrics?.events[metrics.events.length - 1]
      if (!last) return
      setMetricsLine(
        last.result === 'rendered'
          ? `准备 ${last.prepMs?.toFixed(1)} ms · 可操作 ${last.actionableMs?.toFixed(1)} ms · 插入 ${last.nodesInserted} 节点`
          : last.result === 'locked' ? '未开放（已清除旧预览，未发出请求）' : last.result,
      )
    }
    hostRef.current.addEventListener('attachment-preview-ready', onReady)
    return () => {
      hostRef.current?.removeEventListener('attachment-preview-ready', onReady)
      controller.destroy()
      controllerRef.current = null
    }
  }, [manifest, messageId])

  const open = (entry: AttachmentManifestEntry) => {
    setActive(entry.id)
    // 以清单声明为准：未开放条目只清除预览并显示原因，绝不调用加载器
    if (!entry.open || !manifest?.eligible) {
      controllerRef.current?.open('')  // 未知 id ⇒ locked 路径，不发请求
      return
    }
    void controllerRef.current?.open(entry.id)
  }

  if (error) return <div className="panel"><div className="notice danger">{error}</div></div>
  if (!manifest) return <p className="muted">加载中…</p>

  const hasOpen = manifest.entries.some((e) => e.open)
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>私信附件 · {manifest.subject}</h2>
      <p className="small-text muted">
        上下文社区：{manifest.context_community_name} · 资格实时判定：
        {manifest.eligible ? '当前仍具备本社区成员资格' : '当前不具备本社区成员资格'}
        · 仅可打开本区审核已批准的附件。
      </p>
      {!manifest.eligible && (
        <div className="notice danger">你已不再具备本社区资格，无法打开这些私信附件。</div>
      )}
      {!hasOpen && manifest.eligible && (
        <div className="notice info">没有已开放且本区审核通过的附件；未开放附件不会发起请求。</div>
      )}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, margin: '10px 0' }}>
        {manifest.entries.map((e) => (
          <button key={e.id}
            className={active === e.id ? 'primary small' : 'small'}
            title={e.open ? `打开：${e.title}` : (e.hint ?? '未开放')}
            onClick={() => open(e)}>
            {e.title}
            {!e.open && <span className="muted small-text">（未开放）</span>}
          </button>
        ))}
      </div>
      <div ref={hostRef} className="attachment-preview" data-message-id={messageId} />
      {metricsLine && <p className="small-text muted" id="attachment-metrics">{metricsLine}</p>}
      <p className="small-text muted">
        附页仅限本次附件清单登记的站内路径；未登记属性与互动元素不会继承到活动文档。
      </p>
    </div>
  )
}

/** 我的私信列表（仅本人参与且当前仍有上下文资格）。 */
export function MyMessagesPage({ onOpen }: { onOpen: (messageId: number) => void }) {
  const { user } = useAuth()
  const [rows, setRows] = useState<MyMessage[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    endpoints.myMessages()
      .then((r) => { if (alive) setRows(r) })
      .catch((e) => { if (alive) setError((e as Error).message) })
    return () => { alive = false }
  }, [user?.id])

  if (error) return <div className="panel"><div className="notice danger">{error}</div></div>
  if (!rows.length) return <div className="panel"><p className="muted">暂无与你有上下文资格的私信。</p></div>
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>我的私信（虚构数据）</h2>
      {rows.map((m) => (
        <div key={m.id} className="reply" style={{ opacity: m.eligible ? 1 : 0.6 }}>
          <div className="row">
            <strong>{m.from_me ? '我发出：' : '收到：'}{m.subject}</strong>
            <span className={`badge ${m.eligible ? 'green' : 'red'}`}>
              {m.eligible ? '本区资格有效' : '本区资格已失效'}
            </span>
            <span className="muted small-text">{m.context_community_name} · 第{m.created_day}日</span>
          </div>
          <p style={{ margin: '6px 0' }}>{m.body}</p>
          <div className="row">
            <span className="small-text muted">
              附件 {m.attachment_count} 份，已获本区批准 {m.approved_attachment_count} 份
            </span>
            {m.eligible && <button className="small" onClick={() => onOpen(m.id)}>查看附件</button>}
            {!m.eligible && <span className="small-text muted">需恢复本区资格后才能查看</span>}
          </div>
        </div>
      ))}
    </div>
  )
}
