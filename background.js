// 分段下载器 — 后台嗅探 (MV3 事件页 / Chromium service worker)
// 监听 http(s) 请求, 发现 .m3u8 后自动分类:
//   master(多画质主列表) → 作为视频条目, 自动弹出下载页
//   media(子画质列表)   → 归并到所属 master, 不单独弹窗
//   独立 media(直链)    → 延迟复核后作为视频条目
// MV3 后台会被空闲卸载 → 状态落盘 storage.local

'use strict';

// 双浏览器兼容: Firefox 由 manifest 的 background.scripts 数组预载垫片;
// Chromium 后台是 service worker, 无法用 scripts 数组 → 用 importScripts 引入
// (Firefox 事件页没有 importScripts, guard 跳过)
if (typeof importScripts === 'function' && typeof browser === 'undefined') {
  importScripts('browser-polyfill.min.js');
}

const actionApi = browser.action || browser.browserAction;
const DEFAULTS = { autoOpen: true, threads: 6 };
const MAX_SEEN = 500, MAX_PER_TAB = 50, MAX_VARIANTS = 2000;

let state = null;       // { captured:{tabId:[item]}, seen:[url], variantUrls:[url] }
let saveTimer = null;

async function hydrate() {
  if (state) return;
  try {
    const r = await browser.storage.local.get('sniffState');
    state = r.sniffState || {};
    if (!state.captured) state.captured = {};
    if (!state.seen) state.seen = [];
    if (!state.variantUrls) state.variantUrls = [];
    // 2026-12-15 移除「最近侦测」历史功能(用户要求): 清掉旧版本落盘的 recent 数组
    if (state.recent) { delete state.recent; persist(); }
  } catch (e) {
    state = { captured: {}, seen: [], variantUrls: [] };
  }
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { browser.storage.local.set({ sniffState: state }); } catch (e) {}
  }, 300);
}

async function getSettings() {
  try {
    const stored = await browser.storage.local.get('settings');
    return Object.assign({}, DEFAULTS, stored.settings || {});
  } catch (e) {
    return Object.assign({}, DEFAULTS);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 解析 master 里的画质列表
function parseVariants(text, baseUrl) {
  const out = [];
  let pending = null;
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = line.slice('#EXT-X-STREAM-INF:'.length);
    } else if (pending !== null && !line.startsWith('#')) {
      const resM = /RESOLUTION=(\d+x\d+)/.exec(pending);
      const bwM = /BANDWIDTH=(\d+)/.exec(pending);
      let u;
      try { u = new URL(line, baseUrl).href; } catch (e) { u = line; }
      out.push({ url: u, res: resM ? resM[1] : '', bw: bwM ? parseInt(bwM[1], 10) : 0 });
      pending = null;
    }
  }
  return out;
}

// 顶层同步注册, 保证事件页唤醒时监听器就位
browser.webRequest.onBeforeRequest.addListener(
  (details) => {
      if (!/\.m3u8(\?|$)/i.test(details.url.split('#')[0])) return;
      if (details.tabId < 0) return;
      // Firefox: originUrl/documentUrl(完整 URL); Chromium: initiator(源站 origin)
      handleCapture(details.tabId, details.url,
        details.originUrl || details.documentUrl || details.initiator || '');
  },
  { urls: ['http://*/*', 'https://*/*'] }
);

async function handleCapture(tabId, url, pageUrl) {
  await hydrate();
  if (state.seen.includes(url)) return;   // 同一 URL 只处理一次
  state.seen.push(url);
  if (state.seen.length > MAX_SEEN) state.seen.splice(0, state.seen.length - MAX_SEEN);

  // ---- 分类 ----
  let kind = 'unknown';       // master | media | unknown(读取失败)
  let vcount = 0;
  try {
    const r = await fetch(url, { credentials: 'omit', referrer: pageUrl || undefined });
    if (r.ok) {
      const text = (await r.text()).trim();
      if (text.startsWith('#EXTM3U')) {
        if (text.includes('#EXT-X-STREAM-INF')) {
          kind = 'master';
          const variants = parseVariants(text, url);
          vcount = variants.length;
          state.variantUrls.push(...variants.map((v) => v.url));
          if (state.variantUrls.length > MAX_VARIANTS) {
            state.variantUrls.splice(0, state.variantUrls.length - MAX_VARIANTS);
          }
          persist();
        } else if (state.variantUrls.includes(url)) {
          persist();
          return;                       // 已知 master 的子画质 → 不算独立视频
        } else {
          kind = 'media';                // 暂按独立视频, 稍后复核
        }
      }
    }
  } catch (e) { /* 读取失败 → unknown */ }

  // 独立 media: 等 master 分类完成后复核(页面总是先请求 master 再请求子画质)
  if (kind === 'media') {
    await sleep(1500);
    if (state.variantUrls.includes(url)) {
      persist();
      return;                           // 复核确认是子画质
    }
  }

  let title = '';
  try {
    const tab = await browser.tabs.get(tabId);
    title = tab.title || '';
  } catch (e) { /* 标签页可能已关闭 */ }

  const item = { url, title, pageUrl, tabId, time: Date.now(), kind, vcount };
  if (!state.captured[tabId]) state.captured[tabId] = [];
  state.captured[tabId].unshift(item);
  if (state.captured[tabId].length > MAX_PER_TAB) state.captured[tabId].splice(MAX_PER_TAB);
  persist();
  updateBadge(tabId, state.captured[tabId].length);

  const settings = await getSettings();
  if (settings.autoOpen && kind !== 'unknown') {
    // 在视频播放区域显示「用 M3U8 分段下载」按钮(不再自动弹窗)
    showPageButton(tabId, item);
  }
}

// 向页面按需注入内容脚本并通知显示按钮
// (垫片先注入: Chromium 内容脚本里没有 browser 全局)
async function showPageButton(tabId, item) {
  // 文案先在扩展上下文取好再用 args 注入: 页面隔离世界里的 i18n 不保证可用,
  // 直接在里面调 STi18n.t 会漏出 ⟨btn_inpage⟩ 这类键名
  const labels = {
    btn: browser.i18n.getMessage('btn_inpage') || '⬇ 用 M3U8 分段下载',
    title: browser.i18n.getMessage('btn_inpage_title') || '打开 分段下载器'
  };
  try {
    await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (l) => { self.__ST_LABELS = l; },
      args: [labels]
    });
  } catch (e) { /* 受限页面连 func 注入也会失败 → 下面 files 注入同样失败, 由工具栏列表兜底 */ }
  try {
    await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['browser-polyfill.min.js', 'i18n.js', 'content.js']
    });
  } catch (e) { /* 受限页面(about:/商店等)注入失败 → 工具栏图标列表兜底 */ }
  try {
    await browser.tabs.sendMessage(tabId, { type: 'm3u8-found', item });
  } catch (e) { /* 内容脚本未就绪 → content-ready 握手兜底 */ }
}

function openDownloader(item) {
  const q = new URLSearchParams({
    url: item.url,
    title: item.title || '',
    referer: item.pageUrl || ''
  });
  // 小弹窗(无标签栏的独立窗口)
  browser.windows.create({
    url: browser.runtime.getURL('m3u8.html') + '?' + q.toString(),
    type: 'popup',
    width: 740,
    height: 900
  });
}

async function updateBadge(tabId, count) {
  try {
    await actionApi.setBadgeText({ text: count ? String(count) : '', tabId });
    await actionApi.setBadgeBackgroundColor({ color: '#f59e0b', tabId });
  } catch (e) { /* 标签页可能已关闭 */ }
}

// 弹窗/内容脚本请求数据
browser.runtime.onMessage.addListener(async (msg, sender) => {
  await hydrate();
  if (msg && msg.type === 'getCaptured') {
    const items = (state.captured[msg.tabId] || []).slice(0, 20);
    return { items };
  }
  if (msg && msg.type === 'openDownloader') {
    openDownloader(msg.item);
    return true;
  }
  // 内容脚本注入完成 → 回给它当前标签页最新侦测条目
  if (msg && msg.type === 'content-ready') {
    const tabId = sender && sender.tab ? sender.tab.id : -1;
    const items = (state.captured[tabId] || []);
    return { item: items.length ? items[0] : null };
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  if (!state) return;
  if (state.captured[tabId]) {
    delete state.captured[tabId];
    persist();
  }
});
