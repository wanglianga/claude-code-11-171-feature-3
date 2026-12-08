/**
 * 私信附件预览的安全内核（无框架依赖）。
 *
 * 设计目标（与题目 171-3 对应）：
 * - 只构建白名单声明式标记：段落 <p>、加粗 <strong>、可展开简介 <details>/<summary>、
 *   附页链接 <a>（仅限本次附件清单登记的站内路径）。
 * - 绝不使用 innerHTML 渲染不可信正文；解析在惰性文档中进行，再逐节点重建，
 *   未登记的元素（form/iframe/script/img/...）连同子树一起丢弃，其属性一律不继承。
 * - 任何未登记的浏览上下文与表单都不会进入活动文档。
 * - 每次打开附件递增代次；只有当前代次的响应可以写入预览。
 *   晚到的旧响应会被记录为 stale 并丢弃，不会覆盖新打开的附件。
 * - 未开放的附件只清空旧预览并显示“未开放”，不发出任何请求。
 * - 提供逐次可观测的准备时间、可操作时间与插入节点数（window.__attachmentPreviewMetrics）。
 */

export const ALLOWED_TAGS = ['p', 'strong', 'details', 'summary', 'a'] as const
export type AllowedTag = (typeof ALLOWED_TAGS)[number]

export interface AttachmentEntry {
  id: string
  title: string
  /** 清单声明是否开放；未开放条目不得发起请求 */
  open: boolean
  /**
   * 本次附件清单为该条目声明的登记站内路径（路径名，例如 /attachments/document.txt）。
   * 只从这里取登记白名单，绝不信任正文载荷自报的路径。
   */
  registeredPages?: string[]
}

export interface PreviewDocument {
  html: string
}

export interface SanitizePolicy {
  baseUrl: string
  registeredPages: readonly string[]
}

export interface SanitizeStats {
  elements: number
  textNodes: number
  nodesInserted: number
  dropped: Record<string, number>
  links: number
  rejectedLinks: number
}

export interface SanitizeResult {
  fragment: DocumentFragment
  stats: SanitizeStats
}

const ALLOWED = new Set<string>(ALLOWED_TAGS)

function sameOrigin(a: URL, b: URL): boolean {
  return a.origin === b.origin
}

/**
 * 判断 href 是否指向本次清单登记的站内路径。
 * 要求：可解析、与页面同源、路径（含 query）与登记项精确匹配。
 */
export function registeredPageFor(href: string, policy: SanitizePolicy): string | null {
  if (!href) return null
  let url: URL
  let base: URL
  try {
    base = new URL(policy.baseUrl)
    url = new URL(href, base)
  } catch {
    return null
  }
  if (!sameOrigin(url, base)) return null
  // 明确拒绝脚本协议与页内控制字符
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const candidate = url.pathname + (url.search || '')
  for (const entry of policy.registeredPages) {
    if (entry === candidate) return candidate
  }
  return null
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1
}

/** 纯文本节点：只复制文本，不复制任何属性/事件。 */
function walkNodes(nodes: ArrayLike<Node>, out: Node[], stats: SanitizeStats,
                   policy: SanitizePolicy): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? ''
      if (text.length > 0) {
        out.push(document.createTextNode(text))
        stats.textNodes += 1
        stats.nodesInserted += 1
      }
      continue
    }
    // 注释、处理指令等一律丢弃
    if (node.nodeType !== Node.ELEMENT_NODE) continue

    const el = node as Element
    const tag = el.tagName.toLowerCase()
    if (!ALLOWED.has(tag)) {
      // 未登记标签：整棵子树丢弃，文字与属性都不进入活动文档
      bump(stats.dropped, tag)
      continue
    }

    let target: Element
    if (tag === 'a') {
      const href = el.getAttribute('href') ?? ''
      const page = registeredPageFor(href, policy)
      if (page) {
        target = document.createElement('a')
        target.setAttribute('href', page)
        target.setAttribute('rel', 'noopener noreferrer')
        target.setAttribute('data-registered-page', page)
        stats.links += 1
        stats.elements += 1
        stats.nodesInserted += 1
        // 链接内只保留纯文本，不嵌套任何元素或互动内容
        const label = el.textContent ?? ''
        if (label.length > 0) {
          target.appendChild(document.createTextNode(label))
          stats.textNodes += 1
          stats.nodesInserted += 1
        }
        out.push(target)
        continue
      }
      // 未登记的路径不继承为可点击链接，只保留其文字
      target = document.createElement('span')
      stats.rejectedLinks += 1
    } else {
      // 全新元素：不继承 style/class/id/on*/target 等任何属性
      target = document.createElement(tag)
    }
    stats.elements += 1
    stats.nodesInserted += 1

    const children: Node[] = []
    walkNodes(el.childNodes, children, stats, policy)
    for (const child of children) target.appendChild(child)
    out.push(target)
  }
}

/**
 * 把附件正文重建为安全片段。解析发生在 DOMParser 的惰性文档中，
 * 不会加载图片/框架，也不会执行脚本；随后只拷贝白名单节点与纯文本。
 */
export function sanitizePreview(rawHtml: string, policy: SanitizePolicy): SanitizeResult {
  const stats: SanitizeStats = {
    elements: 0, textNodes: 0, nodesInserted: 0,
    dropped: {}, links: 0, rejectedLinks: 0,
  }
  const fragment = document.createDocumentFragment()
  if (typeof rawHtml !== 'string' || rawHtml.length === 0) return { fragment, stats }

  const parsed = new DOMParser().parseFromString(rawHtml, 'text/html')
  const roots: Node[] = []
  walkNodes(parsed.body.childNodes, roots, stats, policy)
  for (const root of roots) fragment.appendChild(root)
  return { fragment, stats }
}

/** 统计活动文档中某个容器的节点数（元素 + 非空文本），用于核对插入节点数。 */
export function countLiveNodes(container: Node): { elements: number; textNodes: number; total: number } {
  let elements = 0
  let textNodes = 0
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) elements += 1
    else if ((node.textContent ?? '').length > 0) textNodes += 1
    node = walker.nextNode()
  }
  return { elements, textNodes, total: elements + textNodes }
}

export type PreviewResult = 'pending' | 'rendered' | 'locked' | 'stale' | 'error' | 'empty'

export interface PreviewEvent {
  id: string
  generation: number
  requested: boolean
  clickAt: number
  renderedAt?: number
  prepMs?: number
  actionableMs?: number
  result: PreviewResult
  nodesInserted: number
  elements?: number
  textNodes?: number
  dropped?: Record<string, number>
  links?: number
  rejectedLinks?: number
  error?: string
}

export interface PreviewMetrics {
  events: PreviewEvent[]
  staleDiscarded: number
  page: { url: string; clickAt: number; loadedAt: number; ms: number; chars: number }[]
}

export interface PreviewLoaders {
  loadDocument: (attachment: AttachmentEntry) => Promise<PreviewDocument>
  /** 打开已登记的站内附页（返回页面文本），不创建任何浏览上下文 */
  loadPage?: (url: string) => Promise<string>
}

export interface PreviewControllerOptions {
  host: HTMLElement
  entries: AttachmentEntry[]
  /** 清单顶层声明的登记站内路径 */
  registeredPages?: readonly string[]
  loaders: PreviewLoaders
}

declare global {
  interface Window {
    __attachmentPreviewMetrics?: PreviewMetrics
    previewBefore?: number
    previewAfter?: number
  }
}

let globalMetrics: PreviewMetrics = { events: [], staleDiscarded: 0, page: [] }

export function resetPreviewMetrics(): void {
  globalMetrics = { events: [], staleDiscarded: 0, page: [] }
  if (typeof window !== 'undefined') window.__attachmentPreviewMetrics = globalMetrics
}

export class AttachmentPreviewController {
  private readonly host: HTMLElement
  private readonly content: HTMLElement
  private readonly status: HTMLElement
  private readonly page: HTMLElement
  private readonly entries: Map<string, AttachmentEntry>
  private readonly manifestPages: string[]
  private readonly loaders: PreviewLoaders
  private generation = 0
  private destroyed = false
  readonly metrics: PreviewMetrics = globalMetrics
  /** 最近一次成功打开并成为当前预览的附件 id（供界面与核验读取） */
  currentId: string | null = null

  constructor(opts: PreviewControllerOptions) {
    this.host = opts.host
    this.entries = new Map(opts.entries.map((e) => [e.id, e]))
    this.manifestPages = [...(opts.registeredPages ?? [])]
    this.loaders = opts.loaders

    this.host.classList.add('attachment-preview')
    this.status = this.element('div', 'attachment-preview__status')
    this.status.setAttribute('role', 'status')
    this.status.setAttribute('aria-live', 'polite')
    this.content = this.element('div', 'attachment-preview__content')
    this.page = this.element('div', 'attachment-preview__page')
    this.page.hidden = true
    this.host.appendChild(this.status)
    this.host.appendChild(this.content)
    this.host.appendChild(this.page)

    this.content.addEventListener('click', (ev) => this.onAnchorClick(ev))
    if (typeof window !== 'undefined') window.__attachmentPreviewMetrics = this.metrics
  }

  private element(tag: string, className: string): HTMLElement {
    const el = document.createElement(tag)
    el.className = className
    return el
  }

  private setStatus(text: string): void {
    this.status.textContent = text
    if (text) this.status.dataset.state = 'busy'
    else delete this.status.dataset.state
  }

  private clearPreview(): void {
    this.content.replaceChildren()
    this.page.replaceChildren()
    this.page.hidden = true
  }

  private publish(): void {
    if (typeof window !== 'undefined') window.__attachmentPreviewMetrics = this.metrics
  }

  /** 让新附件成为当前预览；符合条件的旧响应不会写入。 */
  open(id: string): Promise<void> {
    if (this.destroyed) return Promise.resolve()
    const generation = ++this.generation
    const clickAt = performance.now()
    this.clearPreview()

    const entry = this.entries.get(id)
    if (!entry || !entry.open) {
      // 未开放：清除旧预览，显示提示，且绝不发起请求
      this.currentId = null
      delete this.host.dataset.current
      this.setStatus('未开放')
      const event: PreviewEvent = {
        id, generation, requested: false, clickAt,
        result: 'locked', nodesInserted: 0,
      }
      this.metrics.events.push(event)
      this.publish()
      return Promise.resolve()
    }

    this.setStatus('加载中…')
    const event: PreviewEvent = {
      id, generation, requested: true, clickAt,
      result: 'pending', nodesInserted: 0,
    }
    this.metrics.events.push(event)
    this.publish()

    return this.loaders.loadDocument(entry).then((doc) => {
      if (this.destroyed || generation !== this.generation) {
        event.result = 'stale'
        this.metrics.staleDiscarded += 1
        this.publish()
        return
      }
      const policy: SanitizePolicy = {
        baseUrl: typeof location !== 'undefined' ? location.href : 'http://127.0.0.1/',
        // 登记白名单只来自本次附件清单（逐条目声明），不采信正文载荷
        registeredPages: entry.registeredPages ?? this.manifestPages,
      }
      const { fragment, stats } = sanitizePreview(doc.html, policy)
      event.nodesInserted = stats.nodesInserted
      event.elements = stats.elements
      event.textNodes = stats.textNodes
      event.dropped = stats.dropped
      event.links = stats.links
      event.rejectedLinks = stats.rejectedLinks
      if (stats.nodesInserted === 0) {
        event.result = 'empty'
        this.setStatus('正文为空或全部被忽略')
        this.publish()
        return
      }
      this.content.appendChild(fragment)
      this.currentId = id
      this.host.dataset.current = id
      this.setStatus('')
      const renderedAt = performance.now()
      event.renderedAt = renderedAt
      event.prepMs = renderedAt - clickAt
      event.result = 'rendered'
      if (typeof window !== 'undefined') {
        window.previewBefore = clickAt
        window.previewAfter = renderedAt
      }
      this.publish()
      const done = (): void => {
        if (this.destroyed || generation !== this.generation) return
        event.actionableMs = performance.now() - clickAt
        this.publish()
        this.host.dispatchEvent(new CustomEvent('attachment-preview-ready', {
          detail: { id, generation, ms: event.actionableMs, nodes: event.nodesInserted },
        }))
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(done)
      else setTimeout(done, 0)
    }).catch((err: unknown) => {
      if (this.destroyed || generation !== this.generation) {
        event.result = 'stale'
        this.metrics.staleDiscarded += 1
        this.publish()
        return
      }
      event.result = 'error'
      event.error = err instanceof Error ? err.message : String(err)
      this.setStatus('预览加载失败')
      this.publish()
    })
  }

  private onAnchorClick(ev: Event): void {
    const target = ev.target as Element | null
    const anchor = target?.closest?.('a[data-registered-page]') as HTMLAnchorElement | null
    if (!anchor) return
    // 不导航、不新开窗口：改为同源取回登记附页内容并在当前预览中展示
    ev.preventDefault()
    const url = anchor.getAttribute('data-registered-page')
    if (!url || !this.loaders.loadPage) return
    const clickAt = performance.now()
    this.setStatus('附页读取中…')
    this.loaders.loadPage(url).then((text) => {
      this.page.hidden = false
      // 登记附页同样只以纯文本进入活动文档，绝不按标记解析
      this.page.replaceChildren(document.createTextNode(text))
      this.setStatus('')
      const loadedAt = performance.now()
      this.metrics.page.push({ url, clickAt, loadedAt, ms: loadedAt - clickAt, chars: text.length })
      this.publish()
    }).catch(() => {
      this.setStatus('登记附页读取失败')
    })
  }

  destroy(): void {
    this.destroyed = true
    this.generation += 1
    this.content.removeEventListener('click', this.onAnchorClick)
    this.host.replaceChildren()
  }
}

/** 便捷工厂：给定容器与清单即可工作。 */
export function createPreviewSurface(
  host: HTMLElement,
  entries: AttachmentEntry[],
  loaders: PreviewLoaders,
  registeredPages: readonly string[] = [],
): AttachmentPreviewController {
  return new AttachmentPreviewController({ host, entries, loaders, registeredPages })
}
