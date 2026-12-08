// src/preview/core.ts
var ALLOWED_TAGS = ["p", "strong", "details", "summary", "a"];
var ALLOWED = new Set(ALLOWED_TAGS);
function sameOrigin(a, b) {
  return a.origin === b.origin;
}
function registeredPageFor(href, policy) {
  if (!href) return null;
  let url;
  let base;
  try {
    base = new URL(policy.baseUrl);
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (!sameOrigin(url, base)) return null;
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const candidate = url.pathname + (url.search || "");
  for (const entry of policy.registeredPages) {
    if (entry === candidate) return candidate;
  }
  return null;
}
function bump(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}
function walkNodes(nodes, out, stats, policy) {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (text.length > 0) {
        out.push(document.createTextNode(text));
        stats.textNodes += 1;
        stats.nodesInserted += 1;
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node;
    const tag = el.tagName.toLowerCase();
    if (!ALLOWED.has(tag)) {
      bump(stats.dropped, tag);
      continue;
    }
    let target;
    if (tag === "a") {
      const href = el.getAttribute("href") ?? "";
      const page = registeredPageFor(href, policy);
      if (page) {
        target = document.createElement("a");
        target.setAttribute("href", page);
        target.setAttribute("rel", "noopener noreferrer");
        target.setAttribute("data-registered-page", page);
        stats.links += 1;
        stats.elements += 1;
        stats.nodesInserted += 1;
        const label = el.textContent ?? "";
        if (label.length > 0) {
          target.appendChild(document.createTextNode(label));
          stats.textNodes += 1;
          stats.nodesInserted += 1;
        }
        out.push(target);
        continue;
      }
      target = document.createElement("span");
      stats.rejectedLinks += 1;
    } else {
      target = document.createElement(tag);
    }
    stats.elements += 1;
    stats.nodesInserted += 1;
    const children = [];
    walkNodes(el.childNodes, children, stats, policy);
    for (const child of children) target.appendChild(child);
    out.push(target);
  }
}
function sanitizePreview(rawHtml, policy) {
  const stats = {
    elements: 0,
    textNodes: 0,
    nodesInserted: 0,
    dropped: {},
    links: 0,
    rejectedLinks: 0
  };
  const fragment = document.createDocumentFragment();
  if (typeof rawHtml !== "string" || rawHtml.length === 0) return { fragment, stats };
  const parsed = new DOMParser().parseFromString(rawHtml, "text/html");
  const roots = [];
  walkNodes(parsed.body.childNodes, roots, stats, policy);
  for (const root of roots) fragment.appendChild(root);
  return { fragment, stats };
}
function countLiveNodes(container) {
  let elements = 0;
  let textNodes = 0;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) elements += 1;
    else if ((node.textContent ?? "").length > 0) textNodes += 1;
    node = walker.nextNode();
  }
  return { elements, textNodes, total: elements + textNodes };
}
var globalMetrics = { events: [], staleDiscarded: 0, page: [] };
var AttachmentPreviewController = class {
  host;
  content;
  status;
  page;
  entries;
  manifestPages;
  loaders;
  generation = 0;
  destroyed = false;
  metrics = globalMetrics;
  /** 最近一次成功打开并成为当前预览的附件 id（供界面与核验读取） */
  currentId = null;
  constructor(opts) {
    this.host = opts.host;
    this.entries = new Map(opts.entries.map((e) => [e.id, e]));
    this.manifestPages = [...opts.registeredPages ?? []];
    this.loaders = opts.loaders;
    this.host.classList.add("attachment-preview");
    this.status = this.element("div", "attachment-preview__status");
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    this.content = this.element("div", "attachment-preview__content");
    this.page = this.element("div", "attachment-preview__page");
    this.page.hidden = true;
    this.host.appendChild(this.status);
    this.host.appendChild(this.content);
    this.host.appendChild(this.page);
    this.content.addEventListener("click", (ev) => this.onAnchorClick(ev));
    if (typeof window !== "undefined") window.__attachmentPreviewMetrics = this.metrics;
  }
  element(tag, className) {
    const el = document.createElement(tag);
    el.className = className;
    return el;
  }
  setStatus(text) {
    this.status.textContent = text;
    if (text) this.status.dataset.state = "busy";
    else delete this.status.dataset.state;
  }
  clearPreview() {
    this.content.replaceChildren();
    this.page.replaceChildren();
    this.page.hidden = true;
  }
  publish() {
    if (typeof window !== "undefined") window.__attachmentPreviewMetrics = this.metrics;
  }
  /** 让新附件成为当前预览；符合条件的旧响应不会写入。 */
  open(id) {
    if (this.destroyed) return Promise.resolve();
    const generation = ++this.generation;
    const clickAt = performance.now();
    this.clearPreview();
    const entry = this.entries.get(id);
    if (!entry || !entry.open) {
      this.currentId = null;
      delete this.host.dataset.current;
      this.setStatus("\u672A\u5F00\u653E");
      const event2 = {
        id,
        generation,
        requested: false,
        clickAt,
        result: "locked",
        nodesInserted: 0
      };
      this.metrics.events.push(event2);
      this.publish();
      return Promise.resolve();
    }
    this.setStatus("\u52A0\u8F7D\u4E2D\u2026");
    const event = {
      id,
      generation,
      requested: true,
      clickAt,
      result: "pending",
      nodesInserted: 0
    };
    this.metrics.events.push(event);
    this.publish();
    return this.loaders.loadDocument(entry).then((doc) => {
      if (this.destroyed || generation !== this.generation) {
        event.result = "stale";
        this.metrics.staleDiscarded += 1;
        this.publish();
        return;
      }
      const policy = {
        baseUrl: typeof location !== "undefined" ? location.href : "http://127.0.0.1/",
        // 登记白名单只来自本次附件清单（逐条目声明），不采信正文载荷
        registeredPages: entry.registeredPages ?? this.manifestPages
      };
      const { fragment, stats } = sanitizePreview(doc.html, policy);
      event.nodesInserted = stats.nodesInserted;
      event.elements = stats.elements;
      event.textNodes = stats.textNodes;
      event.dropped = stats.dropped;
      event.links = stats.links;
      event.rejectedLinks = stats.rejectedLinks;
      if (stats.nodesInserted === 0) {
        event.result = "empty";
        this.setStatus("\u6B63\u6587\u4E3A\u7A7A\u6216\u5168\u90E8\u88AB\u5FFD\u7565");
        this.publish();
        return;
      }
      this.content.appendChild(fragment);
      this.currentId = id;
      this.host.dataset.current = id;
      this.setStatus("");
      const renderedAt = performance.now();
      event.renderedAt = renderedAt;
      event.prepMs = renderedAt - clickAt;
      event.result = "rendered";
      if (typeof window !== "undefined") {
        window.previewBefore = clickAt;
        window.previewAfter = renderedAt;
      }
      this.publish();
      const done = () => {
        if (this.destroyed || generation !== this.generation) return;
        event.actionableMs = performance.now() - clickAt;
        this.publish();
        this.host.dispatchEvent(new CustomEvent("attachment-preview-ready", {
          detail: { id, generation, ms: event.actionableMs, nodes: event.nodesInserted }
        }));
      };
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(done);
      else setTimeout(done, 0);
    }).catch((err) => {
      if (this.destroyed || generation !== this.generation) {
        event.result = "stale";
        this.metrics.staleDiscarded += 1;
        this.publish();
        return;
      }
      event.result = "error";
      event.error = err instanceof Error ? err.message : String(err);
      this.setStatus("\u9884\u89C8\u52A0\u8F7D\u5931\u8D25");
      this.publish();
    });
  }
  onAnchorClick(ev) {
    const target = ev.target;
    const anchor = target?.closest?.("a[data-registered-page]");
    if (!anchor) return;
    ev.preventDefault();
    const url = anchor.getAttribute("data-registered-page");
    if (!url || !this.loaders.loadPage) return;
    const clickAt = performance.now();
    this.setStatus("\u9644\u9875\u8BFB\u53D6\u4E2D\u2026");
    this.loaders.loadPage(url).then((text) => {
      this.page.hidden = false;
      this.page.replaceChildren(document.createTextNode(text));
      this.setStatus("");
      const loadedAt = performance.now();
      this.metrics.page.push({ url, clickAt, loadedAt, ms: loadedAt - clickAt, chars: text.length });
      this.publish();
    }).catch(() => {
      this.setStatus("\u767B\u8BB0\u9644\u9875\u8BFB\u53D6\u5931\u8D25");
    });
  }
  destroy() {
    this.destroyed = true;
    this.generation += 1;
    this.content.removeEventListener("click", this.onAnchorClick);
    this.host.replaceChildren();
  }
};
function createPreviewSurface(host, entries2, loaders, registeredPages = []) {
  return new AttachmentPreviewController({ host, entries: entries2, loaders, registeredPages });
}

// src/preview/sample.ts
var SAMPLE_BASE = "/sample";
var SAMPLE_ATTACHMENTS = [
  {
    entry: { id: "one", title: "\u4E66\u5355\u4E00", open: true },
    // 书单一不含附页；声明为空，帮助验证“未登记路径不继承为链接”
    registeredPages: [],
    json: `${SAMPLE_BASE}/one.json`
  },
  {
    entry: { id: "two", title: "\u4E66\u5355\u4E8C", open: true },
    // 附页必须由本次附件清单声明；仅此一项
    registeredPages: ["/document.txt"],
    json: `${SAMPLE_BASE}/two.json`
  },
  {
    entry: { id: "three", title: "\u672A\u6388\u6743", open: false },
    registeredPages: [],
    json: `${SAMPLE_BASE}/three.json`
  }
];
var SAMPLE_REGISTERED_PAGES = ["/document.txt"];
function sampleEntries() {
  return SAMPLE_ATTACHMENTS.map((a) => ({ ...a.entry, registeredPages: [...a.registeredPages] }));
}
function sampleJsonPath(id) {
  const found = SAMPLE_ATTACHMENTS.find((a) => a.entry.id === id);
  return found ? found.json : `${SAMPLE_BASE}/three.json`;
}

// src/preview-lab.ts
var app = document.querySelector("#app");
if (!app) throw new Error("missing #app");
app.className = "preview-lab";
var heading = document.createElement("h1");
heading.textContent = "\u79C1\u4FE1\u9644\u4EF6";
var note = document.createElement("p");
note.className = "muted";
note.textContent = "\u53D7\u63A7\u6837\u672C\uFF1A\u6B63\u6587\u7531\u9644\u4EF6\u6E05\u5355\u58F0\u660E\u7684\u672C\u5730 JSON \u63D0\u4F9B\uFF0C\u9644\u9875\u4EC5\u9650\u5DF2\u767B\u8BB0\u7684\u7AD9\u5185\u8DEF\u5F84\u3002";
var buttons = document.createElement("div");
buttons.className = "preview-lab__buttons";
var surfaceHost = document.createElement("section");
surfaceHost.id = "preview";
surfaceHost.className = "preview-lab__surface";
var entries = sampleEntries();
for (const entry of entries) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = entry.id;
  btn.dataset.attachmentId = entry.id;
  btn.textContent = entry.title;
  if (!entry.open) btn.dataset.locked = "true";
  btn.addEventListener("click", () => {
    void controller.open(entry.id);
  });
  buttons.appendChild(btn);
}
var metricLine = document.createElement("p");
metricLine.id = "preview-metrics";
metricLine.className = "muted";
app.appendChild(heading);
app.appendChild(note);
app.appendChild(buttons);
app.appendChild(surfaceHost);
app.appendChild(metricLine);
var startAt = typeof performance !== "undefined" ? performance.now() : 0;
if (typeof requestAnimationFrame === "function") {
  requestAnimationFrame(() => {
    const loadedAt = performance.now();
    if (typeof window !== "undefined") {
      window.__attachmentPreviewMetrics?.page.unshift({
        url: location.href,
        clickAt: startAt,
        loadedAt,
        ms: loadedAt - startAt,
        chars: document.documentElement.innerHTML.length
      });
    }
    const metrics = window.__attachmentPreviewMetrics;
    if (metrics && metrics.page.length > 1) {
      metrics.page = metrics.page.slice(0, 1);
    }
  });
}
var controller = createPreviewSurface(surfaceHost, entries, {
  loadDocument: async (attachment) => {
    const response = await fetch(sampleJsonPath(attachment.id), { cache: "no-store" });
    if (!response.ok) throw new Error(`\u9644\u4EF6 ${attachment.id} \u4E0D\u53EF\u7528\uFF08${response.status}\uFF09`);
    const payload = await response.json();
    const html = typeof payload.html === "string" ? payload.html : "";
    return { html };
  },
  loadPage: async (url) => {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`\u9644\u9875\u4E0D\u53EF\u7528\uFF08${response.status}\uFF09`);
    return response.text();
  }
}, [...SAMPLE_REGISTERED_PAGES]);
surfaceHost.addEventListener("attachment-preview-ready", () => {
  const metrics = window.__attachmentPreviewMetrics;
  if (!metrics) return;
  const last = metrics.events[metrics.events.length - 1];
  if (!last) return;
  const live = countLiveNodes(surfaceHost.querySelector(".attachment-preview__content") ?? surfaceHost);
  metricLine.textContent = last.result === "rendered" ? `\u5F53\u524D\u9884\u89C8\uFF1A${last.id} \xB7 \u51C6\u5907 ${last.prepMs?.toFixed(1)} ms \xB7 \u53EF\u64CD\u4F5C ${last.actionableMs?.toFixed(1)} ms \xB7 \u63D2\u5165 ${last.nodesInserted} \u8282\u70B9\uFF08\u6D3B\u52A8\u6587\u6863 ${live.total}\uFF09` : `\u5F53\u524D\u9884\u89C8\uFF1A${last.id} \xB7 ${last.result}`;
});
window.attachmentPreview = {
  open: (id) => controller.open(id),
  metrics: () => window.__attachmentPreviewMetrics,
  host: surfaceHost
};
