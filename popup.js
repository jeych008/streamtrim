// 弹窗逻辑: 列出侦测到的 m3u8, 点击进入下载页; 设置持久化

const DEFAULTS = { autoOpen: true, threads: 6 };

async function init() {
  // 静态文案按 UI 语言渲染
  if (window.STi18n) STi18n.applyDom();

  // 设置
  const stored = await browser.storage.local.get('settings');
  const settings = Object.assign({}, DEFAULTS, stored.settings || {});
  const autoOpenEl = document.getElementById('autoOpen');
  const threadsEl = document.getElementById('threads');
  autoOpenEl.checked = !!settings.autoOpen;
  threadsEl.value = settings.threads || 6;

  function save() {
    const t = parseInt(threadsEl.value, 10);
    browser.storage.local.set({
      settings: {
        autoOpen: autoOpenEl.checked,
        threads: (t >= 1 && t <= 16) ? t : 6
      }
    });
  }
  autoOpenEl.addEventListener('change', save);
  threadsEl.addEventListener('change', save);

  // 列表
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const tabId = tabs.length ? tabs[0].id : -1;
  const resp = await browser.runtime.sendMessage({ type: 'getCaptured', tabId });
  renderList('cur-list', resp.items || [], true);
  renderList('recent-list', resp.recent || [], false);

  const curTitle = document.getElementById('cur-title');
  if (tabId >= 0 && tabs[0].title) {
    const short = tabs[0].title.length > 18 ? tabs[0].title.slice(0, 18) + '…' : tabs[0].title;
    curTitle.textContent = STi18n.t('popup_cur', short);
  }
}

function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderList(id, items, cur) {
  const box = document.getElementById(id);
  box.innerHTML = '';
  if (!items.length) {
    if (cur) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = STi18n.t('popup_empty');
      box.appendChild(empty);
    }
    return;
  }
  for (const it of items) {
    const b = document.createElement('button');
    b.className = 'item';
    let u;
    try { u = decodeURIComponent(it.url); } catch (e) { u = it.url; }
    const kindChip = it.kind === 'master'
      ? STi18n.t('popup_multi', it.vcount || '?')
      : (it.kind === 'media' ? STi18n.t('popup_single') : STi18n.t('popup_unknown'));
    const noTitle = STi18n.t('popup_no_title');
    b.innerHTML =
      `<span class="tm">${fmtTime(it.time)}</span>` +
      `<div class="t">${escapeHtml(it.title || noTitle)} <span class="kchip">${escapeHtml(kindChip)}</span></div>` +
      `<div class="u">${escapeHtml(u)}</div>`;
    b.addEventListener('click', () => {
      browser.runtime.sendMessage({ type: 'openDownloader', item: it });
      window.close();
    });
    box.appendChild(b);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

init();
