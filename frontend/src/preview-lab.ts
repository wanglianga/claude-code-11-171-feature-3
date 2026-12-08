/**
 * 受控样本的独立入口：在 /sample/ 下渲染三个附件入口，使用附件自带的本地 JSON。
 * 这一份构建用于按 171-3 的方式联合核验（真实 DOM / 网络请求 / 预览时间）。
 */
import { createPreviewSurface, countLiveNodes } from './preview/core'
import {
  SAMPLE_BASE, SAMPLE_REGISTERED_PAGES, sampleEntries, sampleJsonPath,
} from './preview/sample'

const app = document.querySelector<HTMLDivElement>('#app')
if (!app) throw new Error('missing #app')

app.className = 'preview-lab'

const heading = document.createElement('h1')
heading.textContent = '私信附件'
const note = document.createElement('p')
note.className = 'muted'
note.textContent = '受控样本：正文由附件清单声明的本地 JSON 提供，附页仅限已登记的站内路径。'

const buttons = document.createElement('div')
buttons.className = 'preview-lab__buttons'

const surfaceHost = document.createElement('section')
surfaceHost.id = 'preview'
surfaceHost.className = 'preview-lab__surface'

const entries = sampleEntries()
for (const entry of entries) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.id = entry.id
  btn.dataset.attachmentId = entry.id
  btn.textContent = entry.title
  if (!entry.open) btn.dataset.locked = 'true'
  btn.addEventListener('click', () => { void controller.open(entry.id) })
  buttons.appendChild(btn)
}

const metricLine = document.createElement('p')
metricLine.id = 'preview-metrics'
metricLine.className = 'muted'

app.appendChild(heading)
app.appendChild(note)
app.appendChild(buttons)
app.appendChild(surfaceHost)
app.appendChild(metricLine)

const startAt = typeof performance !== 'undefined' ? performance.now() : 0

// 首帧后登记页面加载耗时（真实页面时间）
if (typeof requestAnimationFrame === 'function') {
  requestAnimationFrame(() => {
    const loadedAt = performance.now()
    if (typeof window !== 'undefined') {
      window.__attachmentPreviewMetrics?.page.unshift({
        url: location.href, clickAt: startAt, loadedAt, ms: loadedAt - startAt,
        chars: document.documentElement.innerHTML.length,
      })
    }
    const metrics = window.__attachmentPreviewMetrics
    if (metrics && metrics.page.length > 1) {
      // 只保留最近一次页面时间，避免重复刷新时堆积
      metrics.page = metrics.page.slice(0, 1)
    }
  })
}

const controller = createPreviewSurface(surfaceHost, entries, {
  loadDocument: async (attachment) => {
    const response = await fetch(sampleJsonPath(attachment.id), { cache: 'no-store' })
    if (!response.ok) throw new Error(`附件 ${attachment.id} 不可用（${response.status}）`)
    const payload = await response.json() as { html?: unknown }
    const html = typeof payload.html === 'string' ? payload.html : ''
    return { html }
  },
  loadPage: async (url) => {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) throw new Error(`附页不可用（${response.status}）`)
    return response.text()
  },
}, [...SAMPLE_REGISTERED_PAGES])

surfaceHost.addEventListener('attachment-preview-ready', () => {
  const metrics = window.__attachmentPreviewMetrics
  if (!metrics) return
  const last = metrics.events[metrics.events.length - 1]
  if (!last) return
  const live = countLiveNodes(surfaceHost.querySelector('.attachment-preview__content') ?? surfaceHost)
  metricLine.textContent = last.result === 'rendered'
    ? `当前预览：${last.id} · 准备 ${last.prepMs?.toFixed(1)} ms · 可操作 ${last.actionableMs?.toFixed(1)} ms · 插入 ${
      last.nodesInserted} 节点（活动文档 ${live.total}）`
    : `当前预览：${last.id} · ${last.result}`
})

// 供外部观测：显式暴露控制器与最小渲染接口
declare global {
  interface Window {
    attachmentPreview?: {
      open: (id: string) => Promise<void>
      metrics: () => unknown
      host: HTMLElement
    }
  }
}
window.attachmentPreview = {
  open: (id: string) => controller.open(id),
  metrics: () => window.__attachmentPreviewMetrics,
  host: surfaceHost,
}
