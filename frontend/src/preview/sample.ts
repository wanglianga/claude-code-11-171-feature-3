/**
 * 受控样本的附件清单与本地虚构正文（与附件 dist/*.json 的内容保持一致）。
 * 仅使用本地无害虚构数据；登记附页由本清单声明。
 */
import type { AttachmentEntry, PreviewDocument } from './core'

export const SAMPLE_BASE = '/sample'

export interface SampleAttachment {
  entry: AttachmentEntry
  /** 清单内声明的登记站内路径 */
  registeredPages: string[]
  /** 受控样本正文由本地 JSON 提供；这里仅声明资源位置 */
  json: string
}

export const SAMPLE_ATTACHMENTS: SampleAttachment[] = [
  {
    entry: { id: 'one', title: '书单一', open: true },
    // 书单一不含附页；声明为空，帮助验证“未登记路径不继承为链接”
    registeredPages: [],
    json: `${SAMPLE_BASE}/one.json`,
  },
  {
    entry: { id: 'two', title: '书单二', open: true },
    // 附页必须由本次附件清单声明；仅此一项
    registeredPages: ['/document.txt'],
    json: `${SAMPLE_BASE}/two.json`,
  },
  {
    entry: { id: 'three', title: '未授权', open: false },
    registeredPages: [],
    json: `${SAMPLE_BASE}/three.json`,
  },
]

export const SAMPLE_REGISTERED_PAGES: readonly string[] = ['/document.txt']

export function sampleEntries(): AttachmentEntry[] {
  // 每个条目的登记附页随清单一起下发，预览内核只认这份白名单
  return SAMPLE_ATTACHMENTS.map((a) => ({ ...a.entry, registeredPages: [...a.registeredPages] }))
}

export function sampleRegisteredPagesFor(id: string): readonly string[] {
  const found = SAMPLE_ATTACHMENTS.find((a) => a.entry.id === id)
  return found ? [...found.registeredPages] : []
}

export function sampleJsonPath(id: string): string {
  const found = SAMPLE_ATTACHMENTS.find((a) => a.entry.id === id)
  return found ? found.json : `${SAMPLE_BASE}/three.json`
}

export function isSampleId(id: string): boolean {
  return SAMPLE_ATTACHMENTS.some((a) => a.entry.id === id)
}

/** 附件正文资源（本地 JSON 形状：{html, registeredPages?}） */
export interface AttachmentPayload extends PreviewDocument {}
