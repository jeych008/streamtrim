// 截图环境专用: 模拟 browser.* 扩展 API, 让 m3u8.html / popup.html 在普通页面跑真实 UI
(function () {
  if (window.browser) return;

  const listeners = [];

  // 预置嗅探数据 (popup 列表截图用; 仿真实条目, 测试流为 CC 授权的 Big Buck Bunny)
  // 2026-12-15 起后台不再返回 recent(历史功能已移除)
  const CANNED = {
    items: [
      { url: 'https://test-streams.mux.dev/x36xhzz/x36hzz.m3u8', title: 'Big Buck Bunny (CC-BY) — HLS Demo', pageUrl: 'https://example.com/hls-demo', tabId: 7, time: Date.now() - 60000, kind: 'master', vcount: 5 },
      { url: 'https://test-streams.mux.dev/x36xhzz/url_8/193039199_mp4_h264_aac_fhd_7.m3u8', title: 'Big Buck Bunny (CC-BY) — HLS Demo', pageUrl: 'https://example.com/hls-demo', tabId: 7, time: Date.now() - 58000, kind: 'media', vcount: 0 }
    ]
  };

  // i18n 桩: 同步 XHR 读真实 _locales/<lang>/messages.json(与扩展内 browser.i18n 行为一致);
  // 语言优先级: ?lang= 查询参数 > window.__MOCK_LANG__ > 'zh-CN'(截图/测试默认中文)
  const MOCK_LANG = (function () {
    let l = window.__MOCK_LANG__;
    try { l = l || new URLSearchParams(location.search).get('lang'); } catch (e) {}
    return String(l || 'zh-CN');
  })();
  function loadCatalog(lang) {
    try {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/_locales/' + encodeURIComponent(lang) + '/messages.json', false);
      xhr.send(null);
      if (xhr.status === 200) return JSON.parse(xhr.responseText);
    } catch (e) {}
    return {};
  }
  const CATALOG = loadCatalog(MOCK_LANG);
  function mockGetMessage(name, subs) {
    const m = CATALOG[name];
    if (!m || typeof m.message !== 'string') return '';
    let out = m.message;
    if (subs != null) {
      const arr = Array.isArray(subs) ? subs : [subs];
      for (let i = 0; i < arr.length && i < 9; i++) {
        out = out.split('$' + (i + 1)).join(String(arr[i]));
      }
    }
    return out;
  }

  const store = {
    get: (k) => {
      const out = {};
      for (const key of [].concat(k)) {
        try {
          const v = localStorage.getItem('mock:' + key);
          if (v != null) out[key] = JSON.parse(v);
        } catch (e) {}
      }
      return Promise.resolve(out);
    },
    set: (obj) => {
      for (const k in obj) localStorage.setItem('mock:' + k, JSON.stringify(obj[k]));
      return Promise.resolve();
    }
  };

  // 模拟下载: 状态机 in_progress → complete(~150ms); 同名自动 uniquify(-1/-2, 内存注册表);
  // 文件名含 "FAIL" → 模拟 interrupted(FILE_FAILED) — 供保存失败路径测试
  const dlListeners = [];
  let dlSeq = 9000;
  const dlTaken = new Set();
  const dlItems = new Map();
  function uniqName(fn) {
    if (!dlTaken.has(fn)) { dlTaken.add(fn); return fn; }
    const m = /^(.*?)(\.[^.]*)?$/.exec(fn);
    const stem = m[1], ext = m[2] || '';
    for (let k = 1; k < 100; k++) {
      const cand = stem + '-' + k + ext;
      if (!dlTaken.has(cand)) { dlTaken.add(cand); return cand; }
    }
    return fn;
  }
  function dlChange(id, current) {
    const it = dlItems.get(id);
    const prev = it.state;
    it.state = current;
    dlListeners.forEach((fn) => { try { fn({ id: id, state: { current: current, previous: prev } }); } catch (e) {} });
  }

  window.browser = {
    runtime: {
      id: 'shot-harness',
      getManifest: () => ({ version: '1.10.0-mock' }),
      getURL: (p) => new URL(String(p).replace(/^\//, ''), location.origin + '/').href,
      sendMessage: (msg) => {
        if (msg && msg.type === 'getCaptured') return Promise.resolve(CANNED);
        return Promise.resolve(null);
      },
      onMessage: { addListener: (fn) => listeners.push(fn) }
    },
    storage: { local: store },
    i18n: {
      getUILanguage: () => MOCK_LANG,
      getMessage: mockGetMessage
    },
    tabs: {
      query: () => Promise.resolve([{ id: 7, title: 'Big Buck Bunny (CC-BY) — HLS Demo' }]),
      create: () => Promise.resolve()
    },
    downloads: {
      download: (opts) => new Promise((resolve, reject) => {
        const fn = (opts && opts.filename) || 'file';
        const id = ++dlSeq;
        if (/FAIL/i.test(fn)) {
          dlItems.set(id, { id: id, filename: fn, state: 'in_progress', error: 'FILE_FAILED' });
          setTimeout(() => dlChange(id, 'interrupted'), 120);
          return resolve(id);
        }
        const final = uniqName(fn);
        dlItems.set(id, { id: id, filename: '/mock/Downloads/' + final, state: 'in_progress' });
        setTimeout(() => dlChange(id, 'complete'), 150);
        resolve(id);
      }),
      search: (q) => Promise.resolve([...dlItems.values()].filter((it) => !q || q.id == null || it.id === q.id)),
      onChanged: {
        addListener: (fn) => dlListeners.push(fn),
        removeListener: (fn) => { const i = dlListeners.indexOf(fn); if (i >= 0) dlListeners.splice(i, 1); }
      },
      show: () => Promise.resolve()
    }
  };

  // 模拟后台向内容脚本推消息 (触发页面内下载按钮)
  window.__mockPush = (msg) => listeners.forEach((fn) => { try { fn(msg, { tab: { id: 7 } }); } catch (e) {} });
})();
