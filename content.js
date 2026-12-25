// 页面内下载按钮: 收到后台的 m3u8 通知后, 在视频区域右上角显示「用 M3U8 分段下载」
// 按需注入(后台 scripting.executeScript), 不含任何数据上报
(() => {
  'use strict';
  if (window.__m3u8dlInjected) return;   // 防重复注入: 二次注入时旧实例的监听器仍在
  window.__m3u8dlInjected = true;

  let latestItem = null;
  let button = null;
  let anchorVideo = null;
  let trackTimer = null;

  const CSS = `
    .m3u8dl-btn {
      position: fixed; z-index: 2147483647;
      display: none; align-items: center;
      background: linear-gradient(135deg, rgba(47,107,255,.72), rgba(90,139,255,.72));
      color: #fff; font: 600 13px/1 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      text-shadow: 0 1px 2px rgba(0,0,0,.4);
      padding: 8px 14px; border-radius: 9px; cursor: pointer;
      box-shadow: 0 2px 10px rgba(0,0,0,.35);
      opacity: .8; transition: transform .12s, opacity .12s;
      pointer-events: auto; user-select: none; white-space: nowrap;
    }
    .m3u8dl-btn:hover {
      transform: translateY(-1px) scale(1.04);
      opacity: 1;
      background: linear-gradient(135deg, #2f6bff, #5a8bff);
    }
    .m3u8dl-btn:active { transform: scale(.97); }
  `;

  // 文案来源优先级: 后台注入时带进来的 __ST_LABELS → 本世界 STi18n → 硬编码兜底。
  // 页面隔离世界里的 browser.i18n 可能取不到值(STi18n.t 会返回 ⟨key⟩), 必须挡住。
  function label(key, fallback) {
    const pre = (typeof self !== 'undefined' && self.__ST_LABELS) || null;
    const fromPre = pre && (key === 'btn_inpage_title' ? pre.title : pre.btn);
    if (fromPre) return fromPre;
    if (typeof STi18n !== 'undefined') {
      const s = STi18n.t(key);
      if (s && s.charCodeAt(0) !== 0x27E8) return s;   // 0x27E8 = '⟨' 缺键标记
    }
    return fallback;
  }

  function ensureButton() {
    if (button) return button;
    if (!document.head || !document.documentElement) return null;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    button = document.createElement('div');
    button.className = 'm3u8dl-btn';
    button.textContent = label('btn_inpage', '⬇ 用 M3U8 分段下载');
    button.title = label('btn_inpage_title', '打开 分段下载器');
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (latestItem) {
        browser.runtime.sendMessage({ type: 'openDownloader', item: latestItem });
      }
    });
    document.documentElement.appendChild(button);
    return button;
  }

  // 找页面上最合适的视频元素(可见且面积最大; 穿透 open shadow DOM)
  function findVideo() {
    let best = null;
    let bestArea = 0;
    const walk = (root) => {
      let videos = [];
      try { videos = root.querySelectorAll('video'); } catch (e) {}
      for (const v of videos) {
        let r = null;
        try { r = v.getBoundingClientRect(); } catch (e) {}
        if (!r) continue;
        const area = r.width * r.height;
        if (area > bestArea && r.width >= 100 && r.height >= 60) {
          bestArea = area;
          best = v;
        }
      }
      let all = [];
      try { all = root.querySelectorAll('*'); } catch (e) {}
      for (const el of all) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return best;
  }

  function positionButton() {
    if (!button || !anchorVideo) return;
    if (!document.contains(anchorVideo)) {
      button.style.display = 'none';
      return;
    }
    let r = null;
    try { r = anchorVideo.getBoundingClientRect(); } catch (e) {}
    if (!r || r.width < 100 || r.height < 60) {
      button.style.display = 'none';
      return;
    }
    button.style.display = 'inline-flex';
    // 视频右上角(留边距, 不越过视口)
    const w = button.offsetWidth || 150;
    const x = Math.min(Math.max(8, r.right - w - 10), window.innerWidth - w - 8);
    const y = Math.min(Math.max(8, r.top + 10), window.innerHeight - 44);
    button.style.left = x + 'px';
    button.style.top = y + 'px';
  }

  function startTracking() {
    if (trackTimer) return;
    trackTimer = setInterval(() => {
      if (!anchorVideo || !document.contains(anchorVideo)) {
        anchorVideo = findVideo();
      } else {
        let r = null;
        try { r = anchorVideo.getBoundingClientRect(); } catch (e) {}
        if (!r || r.width < 100) anchorVideo = findVideo() || anchorVideo;
      }
      positionButton();
    }, 500);
    window.addEventListener('scroll', positionButton, { passive: true, capture: true });
    window.addEventListener('resize', positionButton, { passive: true });
  }

  function show(item) {
    if (!item) return;
    latestItem = item;
    if (!ensureButton()) return;
    anchorVideo = findVideo();
    if (anchorVideo) {
      startTracking();
      positionButton();
      return;
    }
    // 没找到 video(SPA 延迟创建) → 限时轮询等它出现
    let tries = 0;
    const wait = setInterval(() => {
      anchorVideo = findVideo();
      if (anchorVideo) {
        clearInterval(wait);
        startTracking();
        positionButton();
      } else if (++tries > 40) {
        clearInterval(wait);
      }
    }, 800);
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'm3u8-found') {
      show(msg.item);
    }
  });

  // 注入完成时向后台要一次当前标签页最新条目(处理"注入晚于嗅探"的时序)
  try {
    browser.runtime.sendMessage({ type: 'content-ready' }).then((resp) => {
      if (resp && resp.item) show(resp.item);
    }).catch(() => {});
  } catch (e) {}
})();
