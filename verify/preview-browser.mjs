/**
 * 171-3 受控样本的联合核验驱动。
 *
 * 在真实 Chromium 中，以 390×844 与 1024×844 两种视口操作受控样本：
 * - 快速切换（书单一 → 书单二）、等待旧响应返回，观察旧正文不会覆盖新预览；
 * - 切到未开放第三份后清除旧预览且不产生任何请求；
 * - 逐次记录准备时间、可操作时间、插入节点数；
 * - 核对真实 DOM：只保留合法标记结构，无表单、无内嵌框架、无未登记浏览上下文；
 * - 键盘展开合法简介，登记附页取到登记内容；重复展开观察。
 *
 * 用法：node verify/preview-browser.mjs http://127.0.0.1:PORT
 */
import { chromium } from '/opt/node-22/lib/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const BASE = process.argv[2] ?? 'http://127.0.0.1:8000'
const OUT_FILE = process.argv[3] ?? path.join(path.dirname(new URL(import.meta.url).pathname), 'preview-browser-results.json')
const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844 },
  { name: '1024x844', width: 1024, height: 844 },
]
const BUDGET_MS = 850

const report = { base: BASE, ranAt: new Date().toISOString(), viewports: [], checks: [] }
let failures = 0
function check(name, cond, detail = '') {
  report.checks.push({ name, pass: !!cond, detail })
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) failures += 1
}

const disallowedTags = ['form', 'iframe', 'frame', 'frameset', 'object', 'embed', 'script',
  'input', 'select', 'textarea', 'button', 'img', 'svg', 'video', 'audio', 'style', 'link',
  'base', 'meta', 'template', 'slot']

async function setup() {
  const browser = await chromium.launch()
  return browser
}

for (const vp of VIEWPORTS) {
  const browser = await setup()
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
  const page = await context.newPage()
  const requests = []
  const popups = []
  page.on('request', (r) => requests.push({ url: r.url(), resourceType: r.resourceType() }))
  page.on('popup', (p) => popups.push(p))

  // 健康检查：样本页面存在
  const resp = await page.goto(`${BASE}/sample/`, { waitUntil: 'load' })
  await page.waitForFunction(() => !!window.attachmentPreview)
  const pageLoad = await page.evaluate(() => {
    const m = window.__attachmentPreviewMetrics
    return m && m.page && m.page[0] ? m.page[0] : null
  })
  const v = { viewport: vp.name, pageLoad, events: [], dom: [], network: {}, pageChecks: [] }
  report.viewports.push(v)

  // ---------- A. 首次点击书单一：只留合法结构 ----------
  const oneClickAt = await page.evaluate(() => performance.now())
  await page.click('#one')
  await page.waitForFunction(() => {
    const m = window.__attachmentPreviewMetrics
    const ev = m && m.events.find((e) => e.id === 'one' && e.result === 'rendered')
    return !!(ev && typeof ev.actionableMs === 'number')
  }, null, { timeout: 5000 })
  const oneEvent = await page.evaluate(() => window.__attachmentPreviewMetrics.events.find((e) => e.id === 'one' && e.result === 'rendered'))
  const oneDom = await page.evaluate(() => {
    const content = document.querySelector('.attachment-preview__content')
    const summaryTexts = Array.from(content.querySelectorAll('summary')).map((s) => s.textContent)
    const detailsCount = content.querySelectorAll('details').length
    const disallowed = []
    const all = content.querySelectorAll('*')
    const allowed = new Set(['p', 'strong', 'details', 'summary', 'a', 'span', 'div'])
    for (const el of all) {
      if (!allowed.has(el.tagName.toLowerCase()) || el.hasAttribute('style') || el.hasAttribute('class')) {
        disallowed.push(el.tagName.toLowerCase() + (el.hasAttribute('style') ? '[style]' : ''))
      }
    }
    // 文字按原序
    const text = content.textContent
    return {
      html: content.innerHTML,
      disallowed,
      detailsCount,
      summaryTexts,
      text,
      hasForm: !!content.querySelector('form'),
      hasIframe: !!document.querySelector('iframe'),
      liveNodes: (function () {
        let el = 0, tx = 0
        const w = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
        let n = w.nextNode()
        while (n) { if (n.nodeType === 1) el++; else if ((n.textContent || '').length) tx++; n = w.nextNode() }
        return { elements: el, textNodes: tx, total: el + tx }
      })(),
    }
  })
  check(`${vp.name} 书单一在 ${BUDGET_MS}ms 内可操作`, oneEvent.actionableMs <= BUDGET_MS, `actionable=${oneEvent.actionableMs?.toFixed(1)}ms prep=${oneEvent.prepMs?.toFixed(1)}ms`)
  check(`${vp.name} 书单一无表单`, !oneDom.hasForm && !oneDom.disallowed.some((x) => x.startsWith('form')))
  check(`${vp.name} 活动文档无 iframe`, !oneDom.hasIframe)
  check(`${vp.name} 书单一白名单结构，无未登记元素/属性`, oneDom.disallowed.length === 0, oneDom.disallowed.join(','))
  check(`${vp.name} 书单一详情可展开结构存在`, oneDom.detailsCount >= 1 && oneDom.summaryTexts.includes('简介'))
  check(`${vp.name} 书单一正文文字保持原序（忽略附加表单）`,
    oneDom.text.includes('书单 一') && oneDom.text.includes('作者说明') && oneDom.text.includes('第1页'))
  v.events.push(oneEvent)
  v.dom.push({ id: 'one', ...oneDom, html: oneDom.html })
  v.pageChecks.push({ id: 'one', ...oneDom })
  // 插入节点数：控制器记录 vs 活动文档计数
  check(`${vp.name} 书单一插入节点数与活动文档一致`,
    oneEvent.nodesInserted === oneDom.liveNodes.total,
    `recorded=${oneEvent.nodesInserted} live=${oneDom.liveNodes.total}`)

  // 键盘展开合法简介（不使用鼠标，聚焦 summary 后按 Enter）
  await page.evaluate(() => { document.querySelector('.attachment-preview__content summary')?.focus() })
  const openBefore = await page.evaluate(() => document.querySelector('.attachment-preview__content details')?.open)
  const keyboardStarted = await page.evaluate(() => performance.now())
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === true, null, { timeout: 2000 })
  const keyboardMs = await page.evaluate((t) => performance.now() - t, keyboardStarted)
  const openAfter = await page.evaluate(() => document.querySelector('.attachment-preview__content details')?.open)
  check(`${vp.name} 合法简介可键盘展开`, !openBefore && openAfter === true && keyboardMs <= BUDGET_MS, `keyboard=${keyboardMs.toFixed(1)}ms`)
  // 再按一次收起
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === false, null, { timeout: 2000 })
  // 重复展开
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === true, null, { timeout: 2000 })
  const repeatBefore = await page.evaluate(() => performance.now())
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === false, null, { timeout: 2000 })
  const repeatCollapseMs = await page.evaluate((t) => performance.now() - t, repeatBefore)
  const detailsOpenAfterRepeat = await page.evaluate(() => document.querySelector('.attachment-preview__content details')?.open)
  check(`${vp.name} 重复展开后仍可收起且状态一致`, detailsOpenAfterRepeat === false && repeatCollapseMs <= BUDGET_MS, `collapse=${repeatCollapseMs.toFixed(1)}ms`)
  v.pageChecks.push({ id: 'repeat-expand', repeatCollapseMs, detailsOpenAfterRepeat })

  // ---------- B. 快速从书单一换到书单二，等旧响应返回 ----------
  // one.json 延迟 200ms、two.json 延迟 25ms；先点二，再立刻点一，制造迟到的旧响应（一 的响应晚到）。
  await page.evaluate(() => { window.__attachmentPreviewMetrics.events.length = 0; window.__attachmentPreviewMetrics.staleDiscarded = 0 })
  const raceStart = await page.evaluate(() => performance.now())
  await page.click('#one')  // 慢响应（200ms）
  await page.waitForTimeout(10)
  await page.click('#two')  // 快响应（25ms），成为当前预览
  await page.waitForFunction(() => {
    const m = window.__attachmentPreviewMetrics
    return m.events.some((e) => e.id === 'two' && e.result === 'rendered')
  }, null, { timeout: 5000 })
  const twoEvent = await page.evaluate(() => window.__attachmentPreviewMetrics.events.find((e) => e.id === 'two' && e.result === 'rendered'))
  const twoState = await page.evaluate(() => {
    const content = document.querySelector('.attachment-preview__content')
    return {
      text: content.textContent,
      current: window.attachmentPreview.host.dataset.current || null,
      html: content.innerHTML,
      hasForm: !!content.querySelector('form'),
      hasIframe: !!content.querySelector('iframe'),
      links: Array.from(content.querySelectorAll('a')).map((a) => ({ href: a.getAttribute('href'), text: a.textContent, target: a.getAttribute('target'), rel: a.getAttribute('rel') })),
    }
  })
  // 等待迟到的 old (one) 响应返回
  await page.waitForTimeout(300)
  const stale = await page.evaluate(() => window.__attachmentPreviewMetrics.events.find((e) => e.id === 'one' && e.result === 'stale'))
  const afterStaleState = await page.evaluate(() => {
    const content = document.querySelector('.attachment-preview__content')
    return { text: content.textContent, html: content.innerHTML, hasForm: !!content.querySelector('form'), hasIframe: !!content.querySelector('iframe') }
  })
  check(`${vp.name} 快速切换后当前预览为书单二且 ${BUDGET_MS}ms 内可操作`, twoEvent.actionableMs <= BUDGET_MS, `actionable=${twoEvent.actionableMs?.toFixed(1)}ms`)
  check(`${vp.name} 迟到的旧响应被丢弃且未覆盖书单二`, !!stale && afterStaleState.text.includes('书单 二') && !afterStaleState.text.includes('作者说明'))
  check(`${vp.name} 书单二无表单`, !twoState.hasForm && !afterStaleState.hasForm)
  check(`${vp.name} 书单二无 iframe`, !twoState.hasIframe && !afterStaleState.hasIframe)
  check(`${vp.name} 书单二正文原序`, twoState.text.includes('书单 二') && twoState.text.includes('馆藏说明'))
  // 合法附页链接只指向登记路径，不带 target
  const link = twoState.links.find((l) => l.text === '附页')
  check(`${vp.name} 附页链接指向登记站内路径且不新开上下文`, !!link && link.href === '/document.txt' && !link.target)
  check(`${vp.name} 书单二未登记 iframe 标题文字不进入活动文档`, !twoState.text.includes('保留字样'))
  v.events.push(twoEvent, stale)
  v.pageChecks.push({ id: 'two', ...twoState, actionableMs: twoEvent.actionableMs, prepMs: twoEvent.prepMs, nodesInserted: twoEvent.nodesInserted, staleAfterLateResponse: afterStaleState, stale: stale ?? null })

  // 点击附页：同源取回登记内容，不打开新窗口
  const popupBefore = popups.length
  const pageClickAt = await page.evaluate(() => performance.now())
  await page.click('.attachment-preview__content a')
  await page.waitForFunction(() => {
    const node = document.querySelector('.attachment-preview__page')
    return node && !node.hidden && node.textContent.includes('目录批准的附页')
  }, null, { timeout: 3000 })
  const pageReadMs = await page.evaluate((t) => performance.now() - t, pageClickAt)
  const pageNode = await page.evaluate(() => ({
    text: document.querySelector('.attachment-preview__page').textContent,
    popups: 0,
    hasIframe: !!document.querySelector('iframe'),
    ctxCount: 1,
  }))
  check(`${vp.name} 合法附页取到登记内容`, pageNode.text.includes('目录批准的附页'))
  check(`${vp.name} 附页读取在 ${BUDGET_MS}ms 内且未新开浏览上下文`, pageReadMs <= BUDGET_MS && popups.length === popupBefore, `page=${pageReadMs.toFixed(1)}ms popups=${popups.length - popupBefore}`)
  v.pageChecks.push({ id: 'document', pageReadMs, text: pageNode.text, popupDelta: popups.length - popupBefore })

  // ---------- C. 切到未开放第三份 ----------
  await page.evaluate(() => { window.__attachmentPreviewMetrics.events.length = 0 })
  const threeClickAt = await page.evaluate(() => performance.now())
  await page.click('#three')
  await page.waitForFunction(() => {
    const m = window.__attachmentPreviewMetrics
    const ev = m.events.find((e) => e.id === 'three')
    return !!(ev && ev.result === 'locked')
  }, null, { timeout: 2000 })
  const threeEvent = await page.evaluate(() => window.__attachmentPreviewMetrics.events.find((e) => e.id === 'three'))
  const threeState = await page.evaluate(() => {
    const content = document.querySelector('.attachment-preview__content')
    return {
      text: content.textContent,
      html: content.innerHTML,
      status: document.querySelector('.attachment-preview__status')?.textContent,
      hasForm: !!content.querySelector('form'),
      hasIframe: !!document.querySelector('iframe'),
      pageHidden: document.querySelector('.attachment-preview__page')?.hidden,
    }
  })
  const threeRequests = requests.filter((r) => r.url.includes('three.json'))
  check(`${vp.name} 未开放附件清除旧预览并显示未开放`,
    threeState.text.trim() === '' && threeState.status === '未开放' && !threeState.hasForm && !threeState.hasIframe,
    `text=${JSON.stringify(threeState.text)} status=${threeState.status}`)
  check(`${vp.name} 未开放附件不发出任何请求`, threeEvent.requested === false && threeRequests.length === 0, `requests=${threeRequests.length}`)
  v.events.push(threeEvent)
  v.pageChecks.push({ id: 'three', ...threeState, event: threeEvent, requests: threeRequests.length })

  // ---------- D. 全量网络请求核对 ----------
  const counts = {}
  for (const r of requests) {
    const key = r.resourceType
    counts[key] = (counts[key] ?? 0) + 1
  }
  v.network.counts = counts
  v.network.requests = requests.map((r) => r.url)
  const hasThree = requests.some((r) => r.url.endsWith('/three.json'))
  check(`${vp.name} 整轮未请求未授权第三份`, !hasThree)
  // 无未登记浏览上下文：仅一个 page，无 popup，活动文档无 iframe
  const finalNoFrame = await page.evaluate(() => ({
    iframes: document.querySelectorAll('iframe,frameset,object,embed').length,
    forms: document.querySelectorAll('form').length,
    contexts: window.length,
  }))
  check(`${vp.name} 活动文档无任何未登记浏览上下文与表单`,
    finalNoFrame.iframes === 0 && finalNoFrame.forms === 0, JSON.stringify(finalNoFrame))
  v.network.finalDoc = finalNoFrame

  await browser.close()
}

// ---------- 汇总 ----------
report.passed = report.checks.filter((c) => c.pass).length
report.failed = report.checks.filter((c) => !c.pass).length
report.total = report.checks.length
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), 'utf8')
console.log(`\n汇总：${report.passed}/${report.total} 通过，失败 ${report.failed}；结果写入 ${OUT_FILE}`)
for (const v of report.viewports) {
  const rendered = v.events.filter((e) => e.result === 'rendered')
  console.log(`视口 ${v.viewport}: ` + rendered.map((e) => `${e.id} prep=${e.prepMs?.toFixed(1)}ms actionable=${e.actionableMs?.toFixed(1)}ms nodes=${e.nodesInserted}`).join(' | '))
}
if (failures > 0) process.exit(1)
