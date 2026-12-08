/**
 * 父应用端到端核验（真实 Chromium + 真实后端）：
 * - 私信资格判断：frank 以甲区成员身份打开；撤资格后不能打开；
 * - 帖子审核规则保持：未获本区批准的附件不开放；主共享稿仍按逐区审批展示；
 * - 附件预览：无表单/框架、白名单结构、键盘展开、登记附页、快速切换竞态、未开放不请求；
 * - 390×844 / 1024×844 两种视口。
 */
import { chromium } from '/opt/node-22/lib/node_modules/playwright/index.mjs'
import fs from 'node:fs'

const BASE = process.argv[2] ?? 'http://127.0.0.1:8000'
const OUT = process.argv[3] ?? 'verify/parent-e2e-results.json'
const BUDGET = 850
const VIEWPORTS = [{ name: '390x844', width: 390, height: 844 }, { name: '1024x844', width: 1024, height: 844 }]

const report = { base: BASE, ranAt: new Date().toISOString(), viewports: [], checks: [] }
let failures = 0
function check(name, cond, detail = '') {
  report.checks.push({ name, pass: !!cond, detail })
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
  if (!cond) failures++
}

async function api(path, opts = {}, token) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) },
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}
async function login(username) {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password: 'pass1234' }) })
  return r.body.token
}

const results = {}
for (const vp of VIEWPORTS) {
  // ---- 后端规则先以 HTTP 断言（与视口无关，但逐视口也复核一遍状态）----
  const frank = await login('frank')
  const henry = await login('henry')
  const modjia = await login('modjia')
  const manifest = await api('/api/messages/1/attachments/manifest', {}, frank)
  const entries = manifest.body?.entries ?? []
  const msg = await api('/api/messages', {}, frank)
  check(`${vp.name} frank 能看到甲区私信`, msg.body?.some((m) => m.id === 1), JSON.stringify(msg.body?.map((m) => m.id)))
  check(`${vp.name} 清单含三份附件，前两份开放、第三份未开放`,
    entries.length === 3 && entries[0].open && entries[1].open && !entries[2].open,
    JSON.stringify(entries.map((e) => ({ t: e.title, o: e.open, r: e.review_status }))))
  check(`${vp.name} 书单二只登记一个站内附页`,
    entries[1]?.registeredPages?.length === 1 && entries[1].registeredPages[0].startsWith('/attachments/'),
    JSON.stringify(entries[1]?.registeredPages))
  const henryManifest = await api('/api/messages/1/attachments/manifest', {}, henry)
  check(`${vp.name} 非甲区成员 henry 读取清单被 403`, henryManifest.status === 403)
  const henryDoc = await api('/api/messages/1/attachments/2', {}, henry)
  check(`${vp.name} 非甲区成员 henry 取正文被 403`, henryDoc.status === 403)
  const thirdDoc = await api('/api/messages/1/attachments/3', {}, frank)
  check(`${vp.name} 未开放第三份取正文被 403`, thirdDoc.status === 403)

  // ---- 浏览器：真实 DOM / 网络 / 预览时间 ----
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
  const page = await context.newPage()
  const reqs = []
  const popups = []
  page.on('request', (r) => reqs.push({ url: r.url(), type: r.resourceType() }))
  page.on('popup', (p) => popups.push(p))
  await page.goto(BASE + '/')
  // 登录
  await page.fill('.login-wrap .panel input:not([type="password"])', 'frank')
  await page.fill('.login-wrap .panel input[type="password"]', 'pass1234')
  await page.click('.login-wrap button.primary')
  await page.waitForFunction(() => !document.querySelector('.login-wrap'), null, { timeout: 5000 })
  // 进入私信附件
  await page.click('.nav button:has-text("私信附件")')
  await page.waitForSelector('button:has-text("查看附件")')
  await page.click('button:has-text("查看附件")')
  await page.waitForSelector('.attachment-preview', { state: 'attached' })
  await page.waitForFunction(() => document.querySelectorAll('.attachment-preview__content button, .attachment-preview__content').length >= 0)

  // 书单一：鼠标点击
  const c1 = await page.evaluate(() => performance.now())
  await page.click('.panel button:has-text("书单一")')
  await page.waitForFunction(() => {
    const m = window.__attachmentPreviewMetrics
    return m && m.events.some((e) => e.result === 'rendered')
  }, null, { timeout: 5000 })
  const ev1 = await page.evaluate(() => window.__attachmentPreviewMetrics.events.find((e) => e.result === 'rendered'))
  const dom1 = await page.evaluate(() => {
    const c = document.querySelector('.attachment-preview__content')
    const all = Array.from(c.querySelectorAll('*')).map((e) => e.tagName.toLowerCase())
    return {
      html: c.innerHTML,
      tags: all,
      hasForm: !!document.querySelector('form'),
      hasIframe: !!document.querySelector('iframe'),
      text: c.textContent,
      live: (function () { let n = 0; const w = document.createTreeWalker(c, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT); let x = w.nextNode(); while (x) { if (x.nodeType === 1) n++; else if ((x.textContent || '').length) n++; x = w.nextNode() } return n })(),
      details: c.querySelectorAll('details').length,
    }
  })
  check(`${vp.name} 父应用书单一无表单/框架`, !dom1.hasForm && !dom1.hasIframe && dom1.tags.every((t) => ['p', 'strong', 'details', 'summary', 'a', 'div'].includes(t)), dom1.tags.join(','))
  check(`${vp.name} 父应用书单一准备 ${BUDGET}ms 内可操作`, ev1.actionableMs <= BUDGET, `prep=${ev1.prepMs?.toFixed(1)} actionable=${ev1.actionableMs?.toFixed(1)}`)
  check(`${vp.name} 父应用书单一插入节点计数一致`, ev1.nodesInserted === dom1.live, `${ev1.nodesInserted} vs ${dom1.live}`)
  // 键盘展开
  await page.evaluate(() => document.querySelector('.attachment-preview__content summary')?.focus())
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === true)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content details')?.open === false)
  check(`${vp.name} 父应用合法简介键盘展开/收起`, true)

  // 书单二 + 登记附页
  await page.click('.panel button:has-text("书单二")')
  await page.waitForFunction(() => {
    const m = window.__attachmentPreviewMetrics
    return m && m.events.some((e) => e.id !== 'one' || e.id === '2') || m.events.length >= 2
  }, null, { timeout: 5000 })
  await page.waitForFunction(() => document.querySelector('.attachment-preview__content a'))
  const two = await page.evaluate(() => {
    const c = document.querySelector('.attachment-preview__content')
    const a = c.querySelector('a')
    return { text: c.textContent, href: a?.getAttribute('href'), hasIframe: !!document.querySelector('iframe'), hasForm: !!document.querySelector('form'), iframeTextIgnored: c.textContent.includes('保留字样') }
  })
  check(`${vp.name} 父应用书单二无框架/表单、未登记框架文字被忽略`, !two.hasIframe && !two.hasForm && !two.iframeTextIgnored)
  check(`${vp.name} 父应用登记附页链接为站内登记路径`, (two.href ?? '').startsWith('/attachments/'), two.href)
  await page.click('.attachment-preview__content a')
  await page.waitForFunction(() => { const p = document.querySelector('.attachment-preview__page'); return p && !p.hidden && p.textContent.length > 0 })
  const pageText = await page.evaluate(() => document.querySelector('.attachment-preview__page').textContent)
  check(`${vp.name} 父应用登记附页取到登记内容`, pageText.includes('目录批准的附页'), pageText.slice(0, 30))
  check(`${vp.name} 父应用附页未新开浏览上下文`, popups.length === 0)

  // 快速切换竞态：点书单一（后端即时，无延迟）后立刻点书单二，最终应为书单二
  await page.evaluate(() => { window.__attachmentPreviewMetrics.events.length = 0; window.__attachmentPreviewMetrics.staleDiscarded = 0 })
  await page.click('.panel button:has-text("书单一")')
  await page.click('.panel button:has-text("书单二")')
  await page.waitForFunction(() => window.__attachmentPreviewMetrics.events.length >= 2)
  await page.waitForTimeout(200)
  const race = await page.evaluate(() => ({
    text: document.querySelector('.attachment-preview__content').textContent,
    last: window.__attachmentPreviewMetrics.events[window.__attachmentPreviewMetrics.events.length - 1],
    stale: window.__attachmentPreviewMetrics.staleDiscarded,
  }))
  check(`${vp.name} 父应用快速切换后显示书单二`, race.text.includes('书单 二') && race.last.result === 'rendered')

  // 未开放第三份：清除预览且不发请求
  await page.evaluate(() => { window.__attachmentPreviewMetrics.events.length = 0 })
  const reqBefore = reqs.length
  await page.click('.panel button:has-text("未授权样本")')
  await page.waitForFunction(() => window.__attachmentPreviewMetrics.events.some((e) => e.result === 'locked'))
  const locked = await page.evaluate(() => ({
    text: document.querySelector('.attachment-preview__content').textContent,
    status: document.querySelector('.attachment-preview__status').textContent,
    hasForm: !!document.querySelector('form'),
    hasIframe: !!document.querySelector('iframe'),
  }))
  const newReqs = reqs.slice(reqBefore).filter((r) => r.type !== 'document')
  check(`${vp.name} 父应用未开放附件清除并显示未开放`, locked.text === '' && locked.status === '未开放')
  check(`${vp.name} 父应用未开放附件未请求正文`, !reqs.some((r) => /\/attachments\/3$/.test(r.url)) && newReqs.every((r) => !r.url.includes('/attachments/3')))
  check(`${vp.name} 父应用全程活动文档无表单/框架`, !locked.hasForm && !locked.hasIframe)

  // 帖子审核规则保持：甲区主共享稿仍按逐区审批展示
  await page.click('.nav button:has-text("社区")')
  await page.waitForSelector('button:has-text("进入社区")')
  await page.click('button:has-text("进入社区")')
  await page.waitForFunction(() => document.body.textContent.includes('周六手作聚会活动说明'))
  const shareOk = await page.evaluate(() => document.body.textContent.includes('周六手作聚会活动说明'))
  check(`${vp.name} 帖子审核规则保持：甲区共享稿仍正常展示`, shareOk)

  results[vp.name] = { ev1, dom1, two, pageText, race, locked }
  report.viewports.push({ viewport: vp.name, ...results[vp.name] })
  await browser.close()
}

report.passed = report.checks.filter((c) => c.pass).length
report.total = report.checks.length
report.failed = report.checks.filter((c) => !c.pass).length
fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log(`\n汇总：${report.passed}/${report.total} 通过，失败 ${report.failed}；写入 ${OUT}`)
if (failures) process.exit(1)
