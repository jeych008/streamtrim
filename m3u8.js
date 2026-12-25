// 分段下载器 — 主页面引擎
// 解析播放列表 → hls.js 预览 → 多区间时间轴 → 并发下载分片 → AES解密 → 合并 → MP4

'use strict';

// 静态文案按 UI 语言渲染(applyDom 会同步 document lang)
STi18n.applyDom();
// core.js 错误文案模板本地化(无参调用 t() 取原始模板, $1/$2 由 core 替换)
STCore.setErrTemplates({
  connectTimeout: STi18n.t('m_connect_timeout'),
  idleTimeout: STi18n.t('m_idle_timeout'),
  networkError: STi18n.t('m_network_error'),
  readInterrupt: STi18n.t('m_read_interrupt'),
  aborted: STi18n.t('m_aborted')
});

const qs = new URLSearchParams(location.search);
let m3u8Url = qs.get('url') || '';
let pageTitle = qs.get('title') || '';
let referer = qs.get('referer') || '';

let variants = [];      // [{url, attrs}] 多画质(可能为空=单画质)
let mediaSegs = [];     // 当前画质分片
let mediaBase = '';     // 当前媒体播放列表 URL(KEY/MAP 相对路径的解析基准)
let totalDur = 0;
let ranges = [];        // 多区间 [{s, e}]
let activeRange = 0;    // 当前操作的区间
let hls = null;
let previewMode = false;
let downloading = false;
let lastDownloadId = null;
let dlWasPlaying = false;  // 下载前用户是否在播放(结束后按需恢复) — P0 #2.5
// P0 #4: 下载任务控制(暂停/停止/续传/重试合成)
let dlCtrl = null;         // 任务级 AbortController(暂停/停止共用, 网络层已预留 signal 钩子)
let dlPaused = false;      // 暂停请求: 保留任务与分片缓存, 可从断点继续
let dlAbort = false;       // 停止请求: 终止任务并清缓存
let dlJob = null;          // 进行中任务: {valid, chosen, results, next, doneCount, bytes, threads, initBuf, initDone, assembling}
const segCache = new Map(); // 分片会话缓存: key=url(|range) → 已解密数据(暂停/重试合成不重下, 停止清空)

// 区间配色(最多 12 段, 每段独立颜色: [主色, 亮色])
const RANGE_COLORS = [
  ['#2f6bff', '#5a8bff'], ['#8b5cf6', '#a78bfa'], ['#0d9488', '#14b8a6'],
  ['#16a34a', '#22c55e'], ['#d97706', '#f59e0b'], ['#db2777', '#ec4899'],
  ['#4f46e5', '#6366f1'], ['#0891b2', '#06b6d4'], ['#ea580c', '#f97316'],
  ['#c026d3', '#d946ef'], ['#92400e', '#b45309'], ['#dc2626', '#ef4444']
];
function rangeColor(i) { return RANGE_COLORS[i % RANGE_COLORS.length]; }

const $ = (id) => document.getElementById(id);
const video = $('video');

// ---------- 工具 ----------

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtHMS(t) {
  if (!isFinite(t)) return '--:--:--';
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return (h ? String(h).padStart(2, '0') + ':' : '') +
    String(m).padStart(2, '0') + ':' + (s < 10 ? '0' : '') + s.toFixed(1);
}

function fmtCompact(t) {
  t = Math.max(0, t);
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  if (h) return `${h}:${String(m % 60).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function parseTimeStr(s) {
  const parts = String(s).trim().split(':').map(Number);
  if (!parts.length || parts.some((p) => isNaN(p) || p < 0)) return null;
  if (parts.length > 3) return null;
  while (parts.length < 3) parts.unshift(0);
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function fmtSize(n) {
  if (n > 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n > 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function absUrl(u, base) { return new URL(u, base).href; }

function sanitizeFilename(name) {
  return String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/^\.+|\.+$/g, '').trim();
}

const GENERIC_NAMES = /^(main|index|playlist|playlists|master|media|prog_index|video|chunklist|manifest|v\d+)$/i;

function defaultFilename() {
  const fromTitle = sanitizeFilename(pageTitle);
  if (fromTitle && fromTitle.length > 1) return fromTitle.slice(0, 80);
  try {
    let base = new URL(m3u8Url).pathname.split('/').pop() || '';
    base = base.replace(/\.m3u8.*$/i, '');
    if (base && !GENERIC_NAMES.test(base)) return base;
  } catch (e) {}
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `video_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

// 分段控件(保存方式/多段处理)
function setSeg(id, v) {
  for (const b of $(id).querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v);
}

function segVal(id) {
  const b = $(id).querySelector('button.on');
  return b ? b.dataset.v : null;
}

// ---------- 网络请求(扩展有 host 权限,走浏览器网络栈) ----------
// P0 #1: 分片 / AES key / EXT-X-MAP init / 播放列表统一走 core.js 的重试与超时层
// (连接超时与读取空闲超时分开; 5xx/429/超时/网络错误重试, 403/404/取消不重试)
const net = STCore.makeNet();

// 会话网络参数(settings 可覆盖: retries / connectTimeoutMs / idleTimeoutMs)
let netOpts = {};

function clampInt(v, lo, hi, dflt) {
  const n = parseInt(v, 10);
  return isNaN(n) ? dflt : Math.max(lo, Math.min(hi, n));
}

function netOptsFrom(s, adv) {
  s = s || {};
  const o = {
    attempts: clampInt(s.retries, 1, 10, 3),
    connectTimeoutMs: clampInt(s.connectTimeoutMs, 3000, 120000, 15000),
    idleTimeoutMs: clampInt(s.idleTimeoutMs, 3000, 300000, 30000)
  };
  // 高级选项(下载页, P0 #3)覆盖 settings
  adv = adv || {};
  if (adv.retries != null) o.attempts = clampInt(adv.retries, 1, 10, 3);
  if (adv.connectTimeoutMs != null) o.connectTimeoutMs = clampInt(adv.connectTimeoutMs, 3000, 120000, 15000);
  if (adv.idleTimeoutMs != null) o.idleTimeoutMs = clampInt(adv.idleTimeoutMs, 3000, 300000, 30000);
  o.cookieFallback = adv.cookie403 !== false;   // 403 凭据回退默认开(仅 403 时改变请求, 高级项可关)
  return o;
}

async function loadNetOpts() {
  try {
    const r = await browser.storage.local.get(['settings', 'dlPrefs']);
    netOpts = netOptsFrom(r.settings, r.dlPrefs && r.dlPrefs.adv);
  } catch (e) { netOpts = netOptsFrom(null, null); }
}

async function fetchText(url) {
  return net.fetchWithRetry(url,
    { credentials: 'omit', referrer: referer || undefined },
    Object.assign({ as: 'text' }, netOpts));
}

async function fetchBuf(url, range, opts) {
  const init = { credentials: 'omit', referrer: referer || undefined };
  if (range) init.headers = { 'Range': range };
  return net.fetchWithRetry(url, init, Object.assign({}, netOpts, opts || {}));
}

// ---------- 保存偏好 ----------

async function loadPrefs() {
  let p = { saveMode: 'default', subfolder: '', multiMode: 'split', adv: null };
  try {
    const r = await browser.storage.local.get('dlPrefs');
    if (r.dlPrefs) p = Object.assign(p, r.dlPrefs);
  } catch (e) {}
  setSeg('save-mode', p.saveMode);
  setSeg('multi-mode', p.multiMode);
  $('subfolder-input').value = p.subfolder || '';
  $('ask-note').style.display = p.saveMode === 'ask' ? '' : 'none';
  applyAdvUI(p.adv);
}

// 高级选项(P0 #3): 缺片允许 / 403 凭据回退 / 重试与超时参数
function readAdvUI() {
  return {
    partial: $('adv-partial').checked,
    cookie403: $('adv-cookie').checked,
    retries: clampInt($('adv-retries').value, 1, 10, 3),
    connectTimeoutMs: clampInt($('adv-connect').value, 3, 120, 15) * 1000,
    idleTimeoutMs: clampInt($('adv-idle').value, 3, 300, 30) * 1000
  };
}

function applyAdvUI(a) {
  a = a || {};
  $('adv-partial').checked = !!a.partial;
  $('adv-cookie').checked = a.cookie403 !== false;
  $('adv-retries').value = a.retries != null ? a.retries : 3;
  $('adv-connect').value = a.connectTimeoutMs != null ? Math.round(a.connectTimeoutMs / 1000) : 15;
  $('adv-idle').value = a.idleTimeoutMs != null ? Math.round(a.idleTimeoutMs / 1000) : 30;
}

function savePrefsNow() {
  browser.storage.local.set({
    dlPrefs: {
      saveMode: segVal('save-mode'),
      subfolder: $('subfolder-input').value.trim(),
      multiMode: segVal('multi-mode'),
      adv: readAdvUI()
    }
  });
  $('ask-note').style.display = segVal('save-mode') === 'ask' ? '' : 'none';
}

// ---------- 播放列表解析(移植自 m3u8-cut.py) ----------

function parseAttrs(line) {
  // 不能用 split(':', 2): 第二参数是"数组长度上限", 会把 URI="https://…" 截成 URI="https
  const ci = line.indexOf(':');
  const body = ci < 0 ? '' : line.slice(ci + 1);
  const attrs = {};
  const re = /([A-Za-z0-9-]+)=("(?:[^"\\]|\\.)*"|[^,]*)/g;
  let m;
  while ((m = re.exec(body))) {
    let v = m[2];
    if (v.startsWith('"')) v = v.slice(1, -1);
    attrs[m[1]] = v;
  }
  return attrs;
}

function isMaster(text) { return text.includes('#EXT-X-STREAM-INF'); }

function parseMaster(text, base) {
  const out = [];
  let pending = null;
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      pending = parseAttrs(line);
    } else if (pending !== null && !line.startsWith('#')) {
      out.push({ url: absUrl(line, base), attrs: pending });
      pending = null;
    }
  }
  return out;
}

function parseMedia(text, base) {
  const segs = [];
  let mediaSeq = 0, endlist = false;
  let curKey = null, curMap = null, curBr = null, inf = null;
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#EXTM3U')) continue;
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSeq = parseInt(line.slice(line.indexOf(':') + 1), 10) || 0;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endlist = true;
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(line);
      curKey = (a.METHOD && a.METHOD !== 'NONE') ? a : null;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      curMap = parseAttrs(line);
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      curBr = line.slice(line.indexOf(':') + 1).trim();
    } else if (line.startsWith('#EXTINF:')) {
      inf = parseFloat(line.slice(line.indexOf(':') + 1).split(',')[0]) || 0;
    } else if (!line.startsWith('#')) {
      segs.push({
        url: absUrl(line, base), dur: inf || 0,
        key: curKey, map: curMap, br: curBr
      });
      inf = null; curBr = null;
    }
  }
  segs.forEach((s, i) => { s.seq = mediaSeq + i; });
  return { segs, endlist, mediaSeq };
}

function selectByTime(segs, start, end) {
  const chosen = [];
  let t = 0;
  for (const seg of segs) {
    const s0 = t, s1 = t + seg.dur;
    if (s1 > start + 1e-9 && s0 < end - 1e-9) {
      seg.t0 = s0; seg.t1 = s1;
      chosen.push(seg);
    }
    t = s1;
  }
  return { chosen, total: t };
}

// 多区间并集(按播放列表原顺序, 命中任一区间即选中)
function selectUnion(segs, rs) {
  const chosen = [];
  let t = 0;
  for (const seg of segs) {
    const s0 = t, s1 = t + seg.dur;
    if (rs.some((r) => s1 > r.s + 1e-9 && s0 < r.e - 1e-9)) {
      seg.t0 = s0; seg.t1 = s1;
      chosen.push(seg);
    }
    t = s1;
  }
  return chosen;
}

function segmentsForRange(chosen, r) {
  return chosen.filter((s) => s.t1 > r.s + 1e-9 && s.t0 < r.e - 1e-9);
}

function resolveByteranges(chosen) {
  const offsets = {};
  for (const seg of chosen) {
    seg.range = null;
    if (!seg.br) continue;
    const m = /^(\d+)(?:@(\d+))?$/.exec(seg.br);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    let o = m[2] !== undefined ? parseInt(m[2], 10) : (offsets[seg.url] || 0);
    offsets[seg.url] = o + n;
    seg.range = `bytes=${o}-${o + n - 1}`;
  }
}

function byterangeHeader(br, defaultOffset) {
  const m = /^(\d+)(?:@(\d+))?$/.exec(br || '');
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const o = m[2] !== undefined ? parseInt(m[2], 10) : defaultOffset;
  return `bytes=${o}-${o + n - 1}`;
}

function pickVariantIdx(vs) {
  let best = 0, bestScore = -1;
  vs.forEach((v, i) => {
    const rm = /^(\d+)x(\d+)$/.exec(v.attrs.RESOLUTION || '');
    const area = rm ? parseInt(rm[1], 10) * parseInt(rm[2], 10) : 0;
    const bw = parseInt(v.attrs.BANDWIDTH || '0', 10) || 0;
    const score = area * 1000 + bw;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

// ---------- AES-128 (WebCrypto) ----------

const keyCache = new Map();
async function getKeyBytes(keyUri) {
  if (!keyCache.has(keyUri)) {
    // 缓存 Promise(并发去重); 失败不缓存(P0 #1: 密钥失败下次重新获取)
    const p = fetchBuf(keyUri).catch((e) => { keyCache.delete(keyUri); throw e; });
    keyCache.set(keyUri, p);
  }
  return keyCache.get(keyUri);
}

function hexToBytes(hex) {
  hex = String(hex).toLowerCase().replace(/^0x/, '');
  if (hex.length < 32) hex = hex.padStart(32, '0');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function seqToIv(seq) {
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setUint32(12, seq >>> 0);
  return iv;
}

async function aesDecrypt(data, keyBytes, ivBytes) {
  try {
    const ck = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, ck, data));
  } catch (e) {
    // 无填充流兜底: 原样返回
    return data;
  }
}

// ---------- TS → MP4 (mux.js) ----------

function concatBytes(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

function transmuxToMp4(segments) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish(null), 90000);
    try {
      const transmuxer = new muxjs.mp2t.Transmuxer();
      let init = null;
      const datas = [];
      transmuxer.on('data', (seg) => {
        if (seg.initSegment && !init) init = new Uint8Array(seg.initSegment);
        if (seg.data) datas.push(new Uint8Array(seg.data));
      });
      transmuxer.on('done', () => finish(init && datas.length ? concatBytes([init].concat(datas)) : null));
      for (const b of segments) transmuxer.push(b);
      transmuxer.flush();
    } catch (e) {
      finish(null);
    }
  });
}

// ---------- UI 状态 ----------

// ---------- 错误呈现(P0 #2: 结构化 + 一键复制诊断) ----------

// 结构化错误: {stage: parse|download|merge|save, segIndex, url, attempt, kind, status, message}
let lastError = null;

function showError(msg) {
  const el = $('error');
  if (msg && typeof msg === 'object') {
    lastError = msg;
    const parts = [];
    if (msg.stage) parts.push(STi18n.t('err_part_stage', msg.stage));
    if (msg.segIndex != null && msg.segIndex >= 0) parts.push(STi18n.t('err_part_seg', msg.segIndex + 1));
    if (msg.attempt) parts.push(STi18n.t('err_part_attempt', msg.attempt));
    if (msg.status) parts.push('HTTP ' + msg.status);
    if (msg.kind && msg.kind !== msg.stage) parts.push(msg.kind);
    el.textContent = msg.message + (parts.length ? '\n[' + parts.join(' · ') + ']' : '');
  } else {
    lastError = msg;
    el.textContent = String(msg);
  }
  $('diag-btn').style.display = '';   // 出错即提供一键复制诊断(本地生成, 不上报)
  el.classList.add('show');
}
function hideError() {
  $('error').classList.remove('show');
  $('diag-btn').style.display = 'none';
}

// 统一错误出口: 补 stage, 加前缀
function tagErr(e, stage, extra) {
  if (e && typeof e === 'object') {
    if (!e.stage) e.stage = stage;
    if (extra) {
      if (extra.segIndex != null && e.segIndex == null) e.segIndex = extra.segIndex;
      if (extra.url && !e.url) e.url = extra.url;
    }
  }
  return e;
}

function fail(prefix, e) {
  const err = (e && typeof e === 'object') ? e : { message: String(e) };
  err.message = prefix + STi18n.SEP.colon + (err.message || String(e));
  showError(err);
}

// 诊断文本(复制前 URL 脱敏; 无任何自动上报)
function buildDiagText() {
  const L = [];
  let ver = '';
  try { ver = browser.runtime.getManifest().version || ''; } catch (e) {}
  L.push('StreamTrim 诊断' + (ver ? ' v' + ver : ''));
  L.push('平台: ' + (navigator.platform || '?') + ' · UA: ' + (navigator.userAgent || '').slice(0, 90));
  L.push('流地址: ' + STCore.redactUrl(m3u8Url));
  L.push('结构: ' + (variants.length || 1) + ' 档画质 · ' + mediaSegs.length + ' 分片 · 时长 ' + fmtHMS(totalDur));
  L.push('网络: 重试 ' + (netOpts.attempts || '?') + ' 次 · 连接超时 ' + (netOpts.connectTimeoutMs || '?') +
    'ms · 空闲超时 ' + (netOpts.idleTimeoutMs || '?') + 'ms');
  if (dlJob) {
    L.push('任务: ' + dlJob.doneCount + '/' + dlJob.chosen.length + ' 分片 · 线程 ' + dlJob.threads +
      (dlJob.skipped ? ' · 缺片 ' + dlJob.skipped.length : '') +
      (dlPaused ? ' · 已暂停' : '') + (dlAbort ? ' · 已停止' : ''));
  }
  if (lastError && typeof lastError === 'object') {
    L.push('错误: [' + [
      lastError.stage,
      (lastError.kind && lastError.kind !== lastError.stage) ? lastError.kind : '',
      lastError.status ? 'HTTP ' + lastError.status : '',
      lastError.attempt ? '尝试 ' + lastError.attempt : '',
      (lastError.segIndex != null && lastError.segIndex >= 0) ? '分片 #' + (lastError.segIndex + 1) : ''
    ].filter(Boolean).join(' · ') + ']');
    L.push('  ' + (lastError.message || ''));
    if (lastError.url) L.push('  URL: ' + STCore.redactUrl(lastError.url));
  } else if (lastError) {
    L.push('错误: ' + String(lastError));
  }
  if (previewLastError) {
    L.push('预览: ' + previewLastError.details +
      (previewLastError.status ? ' · HTTP ' + previewLastError.status : '') +
      (previewLastError.url ? ' · ' + hostOf(previewLastError.url) : ''));
  }
  return L.join('\n');
}

function setPhase(name, done, total, bytes) {
  $('progress-box').classList.add('show');
  $('phase').textContent = name;
  const pct = total ? Math.round(done / total * 100) : 0;
  $('bar-fill').style.width = pct + '%';
  let detail = total ? `${done}/${total} · ${pct}%` : '';
  if (bytes) detail += ` · ${fmtSize(bytes)}`;
  $('bar-detail').textContent = detail;
}

function setDone(files, chosen, note, sub) {
  $('phase').textContent = STi18n.t('phase_done');
  $('bar-fill').style.width = '100%';
  $('result').classList.add('show');
  $('result-name').textContent = files.length === 1 ? files[0] : STi18n.num('n_files', files.length);
  $('result-note').textContent =
    (files.length > 1 ? files.join(STi18n.SEP.list) + ' · ' : '') +
    STi18n.t('seg_hit', chosen.length, mediaSegs.length) +
    (sub ? STi18n.t('saved_to_sub', sub) : '') +
    (note ? STi18n.t('note_lead', note) : '');
}

// ---------- 时间轴(多区间) ----------

function clampRange(idx, which, t) {
  const r = ranges[idx];
  if (!r) return;
  if (which === 's') r.s = Math.max(0, Math.min(t, r.e - 0.5));
  else r.e = Math.min(totalDur, Math.max(t, r.s + 0.5));
}

// 按钮设置边界用: 越过另一端时推挤它(区间延伸), 而不是钳制导致"看起来没反应"
function setRangeBoundary(idx, which, t) {
  const r = ranges[idx];
  if (!r) return;
  if (which === 's') {
    r.s = Math.max(0, Math.min(t, totalDur));
    if (r.e - r.s < 0.5) r.e = Math.min(totalDur, r.s + 0.5);
  } else {
    r.e = Math.min(totalDur, Math.max(t, 0));
    if (r.e - r.s < 0.5) r.s = Math.max(0, r.e - 0.5);
  }
}

// 跳转预览(带边界保护)
function seekPreview(t) {
  const max = Math.max(0, ((isFinite(video.duration) && video.duration) ? video.duration : totalDur) - 0.1);
  const nt = Math.min(Math.max(0, t), max);
  try { video.currentTime = nt; } catch (e) {}
  previewMode = false;
}

// 播放进度与选择区间共用同一条带(同宽度同位置, 便于对比)
function renderPlayhead() {
  const d = totalDur || 1;
  const t = Math.max(0, video.currentTime || 0);
  const pct = Math.min(100, (t / d) * 100);
  const played = $('tl-played');
  if (played) played.style.width = pct + '%';
  const ph = $('tl-playhead');
  if (ph) ph.style.left = `calc(${pct}% - 2px)`;
}

function updateRangeLabel() {
  const total = ranges.reduce((a, r) => a + (r.e - r.s), 0);
  $('tl-selected').textContent = ranges.length <= 1
    ? (ranges[0]
      ? STi18n.t('range_label_one', fmtHMS(ranges[0].s), fmtHMS(ranges[0].e), (ranges[0].e - ranges[0].s).toFixed(1))
      : STi18n.t('tl_hint'))
    : STi18n.t('ranges_label', ranges.length, total.toFixed(1));
  $('tl-total-end').textContent = fmtHMS(totalDur);
}

// 全量重建(区间增删/画质切换/激活态变化时)
function renderTimeline() {
  const d = totalDur || 1;
  const track = $('tl-track');
  for (const el of track.querySelectorAll('.tl-range, .tl-handle')) el.remove();
  ranges.forEach((r, i) => {
    const [c1, c2] = rangeColor(i);
    const band = document.createElement('div');
    band.className = 'tl-band tl-range' + (i === activeRange ? ' active' : '');
    band.dataset.r = i;
    band.style.left = (r.s / d * 100) + '%';
    band.style.width = Math.max(0.5, (r.e - r.s) / d * 100) + '%';
    band.style.background = `linear-gradient(90deg, ${c1}, ${c2})`;
    track.appendChild(band);
    for (const which of ['s', 'e']) {
      const h = document.createElement('div');
      h.className = 'tl-handle' + (i === activeRange ? ' active' : '');
      h.dataset.r = i; h.dataset.w = which;
      h.title = STi18n.t('handle_title', i + 1, which === 's' ? STi18n.t('word_start') : STi18n.t('word_end'));
      h.style.left = `calc(${(which === 's' ? r.s : r.e) / d * 100}% - 4.5px)`;
      h.style.background = `linear-gradient(180deg, ${c2}, ${c1})`;
      track.appendChild(h);
    }
  });
  updateRangeLabel();
  renderPlayhead();
  renderRangeList();
}

// 拖动中轻量更新(不重建 DOM, 保持指针捕获)
function updateTimelinePositions() {
  const d = totalDur || 1;
  const track = $('tl-track');
  ranges.forEach((r, i) => {
    const band = track.querySelector(`.tl-range[data-r="${i}"]`);
    if (band) {
      band.style.left = (r.s / d * 100) + '%';
      band.style.width = Math.max(0.5, (r.e - r.s) / d * 100) + '%';
    }
    for (const which of ['s', 'e']) {
      const h = track.querySelector(`.tl-handle[data-r="${i}"][data-w="${which}"]`);
      if (h) h.style.left = `calc(${(which === 's' ? r.s : r.e) / d * 100}% - 4.5px)`;
    }
  });
  updateRangeLabel();
}

function trackTime(e) {
  const rect = $('tl-track').getBoundingClientRect();
  const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  return pct * totalDur;
}

// 手柄拖动(事件委托 + 节流跳转: 连续 seek 会造成分片请求风暴)
$('tl-track').addEventListener('pointerdown', (e) => {
  const target = e.target.closest ? e.target.closest('.tl-handle') : null;
  if (!target) return;
  e.preventDefault();
  const idx = parseInt(target.dataset.r, 10);
  const which = target.dataset.w;
  if (isNaN(idx) || !ranges[idx]) return;
  activeRange = idx;
  previewMode = false;
  renderTimeline();
  const handle = $('tl-track').querySelector(`.tl-handle[data-r="${idx}"][data-w="${which}"]`);
  handle.setPointerCapture(e.pointerId);
  let lastSeek = 0;
  const move = (ev) => {
    const t = trackTime(ev);
    clampRange(idx, which, t);
    updateTimelinePositions();
    const now = Date.now();
    if (now - lastSeek > 400) { lastSeek = now; seekPreview(t); }
  };
  const up = () => {
    seekPreview(which === 's' ? ranges[idx].s : ranges[idx].e);
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    renderRangeList();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
});

$('tl-track').addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('.tl-handle')) return;
  seekPreview(trackTime(e));
});

// 区间列表(精确时间输入/预览/删除)
function renderRangeList() {
  const box = $('range-list');
  if (!box) return;
  box.innerHTML = '';
  ranges.forEach((r, i) => {
    const [c1] = rangeColor(i);
    const row = document.createElement('div');
    row.className = 'range-row' + (i === activeRange ? ' active' : '');
    row.style.borderLeft = `3px solid ${c1}`;
    row.innerHTML =
      `<span class="idx" style="color:${c1}">#${i + 1}</span>` +
      `<input class="rt" data-i="${i}" data-w="s" value="${fmtCompact(r.s)}">` +
      `<span class="arrow">→</span>` +
      `<input class="rt" data-i="${i}" data-w="e" value="${fmtCompact(r.e)}">` +
      `<span class="dur">${(r.e - r.s).toFixed(1)}s</span>` +
      `<button class="rp" data-i="${i}" title="${STi18n.t('preview_this')}">▶</button>` +
      `<button class="rx" data-i="${i}" title="${STi18n.t('delete_this')}">✕</button>`;
    row.addEventListener('click', (ev) => {
      if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'BUTTON') return;
      activeRange = i;
      renderTimeline();
    });
    box.appendChild(row);
  });
  for (const inp of box.querySelectorAll('input.rt')) {
    inp.addEventListener('change', () => {
      const i = parseInt(inp.dataset.i, 10);
      const t = parseTimeStr(inp.value);
      if (t == null) {
        showToast(STi18n.t('toast_time_format'));
        renderRangeList();
        return;
      }
      setRangeBoundary(i, inp.dataset.w, t);
      renderTimeline();
    });
  }
  for (const b of box.querySelectorAll('button.rp')) {
    b.addEventListener('click', () => previewRange(parseInt(b.dataset.i, 10)));
  }
  for (const b of box.querySelectorAll('button.rx')) {
    b.addEventListener('click', () => {
      const i = parseInt(b.dataset.i, 10);
      ranges.splice(i, 1);
      if (!ranges.length) ranges.push({ s: 0, e: totalDur });
      activeRange = Math.min(activeRange, ranges.length - 1);
      renderTimeline();
    });
  }
}

function previewRange(i) {
  if (!ranges[i]) return;
  activeRange = i;
  previewMode = true;
  video.currentTime = ranges[i].s;
  video.play().catch(() => {});
}

video.addEventListener('timeupdate', () => {
  renderPlayhead();
  const r = ranges[activeRange];
  if (previewMode && r && video.currentTime >= r.e - 0.05) {
    video.pause();
    video.currentTime = r.s;
    previewMode = false;
  }
});
video.addEventListener('pause', () => { previewMode = false; });

// ---------- 播放器控制条(常驻显示, 位于视频下方不遮挡画面) ----------

const vcPlay = $('vc-play');
const vcSeek = $('vc-seek');
const vcVol = $('vc-vol');
const vcMute = $('vc-mute');
const vcFull = $('vc-full');
const vcTime = $('vc-time');

function togglePlay() {
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}

function syncPlayUI() {
  vcPlay.textContent = video.paused ? '▶' : '⏸';
}

function syncTimeUI() {
  const cur = Math.max(0, video.currentTime || 0);
  vcTime.textContent = fmtCompact(cur) + ' / ' + fmtCompact(totalDur);
  if (!seekDragging) {
    vcSeek.value = String(Math.round(Math.min(1000, cur / (totalDur || 1) * 1000)));
  }
}

function syncVolUI() {
  const v = video.muted ? 0 : (video.volume || 0);
  vcVol.value = String(Math.round(v * 100));
  vcMute.textContent = v === 0 ? '🔇' : '🔊';
}

let seekDragging = false;
let lastSeekAt = 0;

vcPlay.addEventListener('click', togglePlay);
video.addEventListener('click', togglePlay);      // 原生控制条已移除, 点画面即播放/暂停
video.addEventListener('play', syncPlayUI);
video.addEventListener('pause', syncPlayUI);
video.addEventListener('timeupdate', syncTimeUI);
video.addEventListener('volumechange', syncVolUI);

// 进度条拖动(节流防 seek 请求风暴, 松手精确定位)
vcSeek.addEventListener('input', () => {
  seekDragging = true;
  const t = vcSeek.value / 1000 * totalDur;
  const now = Date.now();
  if (now - lastSeekAt > 250) { lastSeekAt = now; seekPreview(t); }
});
vcSeek.addEventListener('change', () => {
  seekPreview(vcSeek.value / 1000 * totalDur);
  seekDragging = false;
});

vcVol.addEventListener('input', () => {
  video.muted = false;
  video.volume = vcVol.value / 100;
});
vcMute.addEventListener('click', () => { video.muted = !video.muted; });
vcFull.addEventListener('click', () => {
  const box = $('player-box');
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else if (box && box.requestFullscreen) {
    box.requestFullscreen().catch(() => {});
  }
});

syncPlayUI();
syncTimeUI();
syncVolUI();

// ---------- 加载流程 ----------

async function loadAll() {
  hideError();
  $('urlbox').style.display = 'none';
  $('loading').style.display = 'block';
  $('main').style.display = 'none';
  try {
    let text = await fetchText(m3u8Url);
    let base = m3u8Url;
    variants = [];
    let depth = 0;
    while (isMaster(text)) {
      const vs = parseMaster(text, base);
      if (!vs.length) throw new Error(STi18n.t('err_no_variants'));
      variants = vs;
      const sel = pickVariantIdx(vs);
      text = await fetchText(vs[sel].url);
      base = vs[sel].url;
      depth++;
      if (depth > 3) throw new Error(STi18n.t('err_nested_too_deep'));
      await setupUI(text, base, sel);
      return;
    }
    await setupUI(text, base, -1);
  } catch (e) {
    $('loading').style.display = 'none';
    $('urlbox').style.display = 'flex';
    fail(STi18n.t('err_load_playlist'), tagErr(e, 'parse', {}));
  }
}

async function setupUI(mediaText, base, masterSel) {
  mediaBase = base;
  const media = parseMedia(mediaText, mediaBase);
  if (!media.segs.length) throw new Error(STi18n.t('err_no_media_segments'));
  for (const s of media.segs) {
    if (s.key && s.key.METHOD && s.key.METHOD !== 'AES-128') {
      throw new Error(STi18n.t('err_enc_method', s.key.METHOD));
    }
  }
  mediaSegs = media.segs;
  totalDur = media.segs.reduce((a, s) => a + s.dur, 0);
  ranges = [{ s: 0, e: totalDur }];
  activeRange = 0;

  $('loading').style.display = 'none';
  $('main').style.display = 'block';
  $('total-dur').textContent = fmtHMS(totalDur);
  $('seg-count').textContent = STi18n.t('n_segments', mediaSegs.length);
  const hasAES = media.segs.some((s) => s.key);
  const enc = $('enc-badge');
  enc.style.display = hasAES ? '' : 'none';
  enc.textContent = hasAES ? STi18n.t('enc_stream_badge') : '';
  if (!media.endlist) {
    $('hint').textContent = STi18n.t('hint_live');
  }
  if (!$('filename').value) $('filename').value = defaultFilename();
  renderTimeline();
  syncTimeUI();

  // 画质选择
  const q = $('quality');
  q.innerHTML = '';
  if (variants.length > 1) {
    variants.forEach((v, i) => {
      const a = v.attrs;
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `${a.RESOLUTION || '?'} · ${((parseInt(a.BANDWIDTH || '0', 10) || 0) / 1000000).toFixed(1)}Mbps` +
        (i === masterSel ? STi18n.t('default_quality') : '');
      q.appendChild(opt);
    });
    if (masterSel >= 0) q.value = String(masterSel);
    q.onchange = switchVariant;
  } else {
    const opt = document.createElement('option');
    opt.textContent = STi18n.t('single_quality');
    q.appendChild(opt);
    q.disabled = true;
  }

  attachPreview();
}

async function switchVariant() {
  const idx = parseInt($('quality').value, 10);
  if (!(idx >= 0 && idx < variants.length)) return;
  try {
    hideError();
    const text = await fetchText(variants[idx].url);
    mediaBase = variants[idx].url;
    const media = parseMedia(text, mediaBase);
    if (!media.segs.length) throw new Error(STi18n.t('err_variant_no_segments'));
    mediaSegs = media.segs;
    totalDur = media.segs.reduce((a, s) => a + s.dur, 0);
    for (const r of ranges) {
      r.s = Math.min(r.s, Math.max(0, totalDur - 0.5));
      r.e = Math.min(r.e, totalDur);
      if (r.e - r.s < 0.5) { r.s = 0; r.e = totalDur; }
    }
    $('total-dur').textContent = fmtHMS(totalDur);
    $('seg-count').textContent = STi18n.t('n_segments', mediaSegs.length);
    renderTimeline();
    syncTimeUI();
    if (hls && hls.levels) {
      // hls.js 1.7 的 level.url 是数组(冗余流支持), 须取首元素比较;
      // 旧写法字符串恒不匹配 → currentLevel 从未设置 → 预览画质从不切换
      const lv = hls.levels.findIndex((l) =>
        (Array.isArray(l.url) ? l.url[0] : l.url) === variants[idx].url);
      if (lv >= 0) hls.currentLevel = lv;
    }
  } catch (e) {
    fail(STi18n.t('err_switch_quality'), tagErr(e, 'parse', {}));
  }
}

// ---------- hls.js 预览 ----------

// 自定义 hls.js 加载器: fetch 实现, 携带来源页 Referer + credentials:'omit'。
// 原因: XHR 无法设置 Referer(浏览器禁止头), 防盗链 CDN 会拒绝扩展页来源的
// 预览请求, 造成"原站能播、扩展页预览 403"的错位; 下载通道(fetchBuf 显式
// referrer)不带此问题。此处让预览与下载的请求指纹一致。
// 重试/超时/缓存策略仍由 hls.js 自身负责, 此加载器只做单次请求 + 超时上报。
function createHlsLoader(ref) {
  function emptyStats() {
    return {
      aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
      loading: { start: 0, first: 0, end: 0 },
      parsing: { start: 0, end: 0 },
      buffering: { start: 0, end: 0 }
    };
  }
  function resetStats(s) {
    // 原位重置(不替换引用): hls.js 在调用 load() 前已把 frag.stats 指到本对象;
    // retry 计数由 hls.js 维护(重试时回填), 重置时保留
    s.aborted = false; s.loaded = 0; s.total = 0; s.chunkCount = 0; s.bwEstimate = 0;
    s.loading.start = 0; s.loading.first = 0; s.loading.end = 0;
    s.parsing.start = 0; s.parsing.end = 0;
    s.buffering.start = 0; s.buffering.end = 0;
    return s;
  }
  function HlsFetchLoader(config) {
    this.config = config;
    this.stats = emptyStats();   // hls.js 构造后立即访问 stats(转移 retry), 必须就位
    this.ctrl = null;
  }
  HlsFetchLoader.prototype.destroy = function () { this.abort(); };
  HlsFetchLoader.prototype.abort = function () {
    if (this.ctrl) { try { this.ctrl.abort(); } catch (e) {} }
    this.stats.aborted = true;
  };
  HlsFetchLoader.prototype.load = function (context, config, callbacks) {
    const self = this;
    const stats = resetStats(this.stats);
    stats.loading.start = performance.now();
    this.ctrl = new AbortController();
    const headers = {};
    // Range 语义与 hls.js XhrLoader/FetchLoader 严格一致:
    // rangeEnd 为真(非 0)才发头。hls.js 对普通分片恒传 rangeStart:0/rangeEnd:0,
    // 之前用 "!= null" 判定会发出畸形 "bytes=0--1" → 严格 CDN 返回 416(fragLoadError)
    if (context.rangeEnd) {
      headers['Range'] = 'bytes=' + context.rangeStart + '-' + (context.rangeEnd - 1);
    }
    const timeout = (config && config.timeout) || 20000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { self.ctrl.abort(); } catch (e) {}
      callbacks.onTimeout(stats, context, null);
    }, timeout);
    fetch(context.url, {
      method: 'GET',
      credentials: 'omit',
      referrer: ref || undefined,
      headers: headers,
      signal: this.ctrl.signal
    }).then((resp) => {
      clearTimeout(timer);
      if (timedOut) return;
      stats.loading.first = performance.now();
      if (!resp.ok) {
        callbacks.onError(
          { code: resp.status, text: resp.statusText || ('HTTP ' + resp.status) },
          context, resp, stats);
        return;
      }
      const p = (context.responseType === 'arraybuffer') ? resp.arrayBuffer() : resp.text();
      return p.then((data) => {
        stats.loading.end = performance.now();
        stats.loaded = stats.total =
          (data && (data.byteLength != null ? data.byteLength : data.length)) || 0;
        // response.url 用真实地址(重定向后), 相对分片路径按它解析
        callbacks.onSuccess(
          { url: resp.url || context.url, data: data }, stats, context, resp);
      });
    }).catch((e) => {
      clearTimeout(timer);
      if (timedOut || stats.aborted) return;
      callbacks.onError(
        { code: 0, text: 'network error: ' + (e && e.message ? e.message : String(e)) },
        context, null, stats);
    });
  };
  return HlsFetchLoader;
}

// 最近一次 hls.js 致命错误(预览失败的真实原因, 不再吞掉; 将并入 P0 #2 复制诊断)
let previewLastError = null;

function hostOf(u) {
  try { return new URL(u).host; } catch (e) { return String(u); }
}

function renderPreviewErr() {
  const det = $('preview-err-detail');
  if (det) {
    det.textContent = previewLastError
      ? STi18n.t('reason_line', previewLastError.details +
        (previewLastError.status ? ' · HTTP ' + previewLastError.status : '') +
        (previewLastError.url ? ' · ' + hostOf(previewLastError.url) : ''))
      : '';
  }
  $('preview-err').style.display = 'block';
}

function attachPreview() {
  if (!window.Hls || !Hls.isSupported()) {
    renderPreviewErr();
    return;
  }
  try {
    // 大缓冲: 拖回看过的区间即时播放
    hls = new Hls({
      loader: createHlsLoader(referer),
      maxBufferLength: 60,
      maxMaxBufferLength: 120,
      backBufferLength: 90,
      maxBufferSize: 90 * 1000 * 1000,
      nudgeMaxRetry: 10
    });
    hls.loadSource(m3u8Url);
    hls.attachMedia(video);
    hls.on(Hls.Events.ERROR, (evt, data) => {
      if (data && data.fatal) {
        previewLastError = {
          details: data.details || String(data.type),
          status: (data.response && data.response.code) || null,
          url: data.url || (data.frag && data.frag.url) || '',
          text: (data.error && data.error.message) || ''
        };
        renderPreviewErr();
      }
    });
  } catch (e) {
    renderPreviewErr();
  }
}

// ---------- 下载(多区间) ----------

// ffmpeg.wasm 兜底引擎(打包在扩展内, 分发不依赖用户本地环境)
// 仅当 mux.js 转封装失败时才按需加载(32MB wasm, 同一会话内缓存)
let ffmpegWasmInst = null;
let ffmpegScriptLoaded = false;
let wasmLoadTries = 0;    // 引擎加载尝试次数(每页面会话最多 2 次, 失败原因随警告显示)
let wasmLoadError = null; // 最近一次引擎加载失败原因(诊断用, 不再静默降级)

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(STi18n.t('err_script_load', src)));
    document.head.appendChild(s);
  });
}

async function getFfmpegWasm() {
  if (ffmpegWasmInst) return ffmpegWasmInst;
  if (wasmLoadTries >= 2) throw new Error(wasmLoadError);
  wasmLoadTries++;
  setPhase(STi18n.t('phase_load_wasm'));
  try {
    if (!ffmpegScriptLoaded) {
      await loadScriptOnce(browser.runtime.getURL('ffmpeg/ffmpeg.js'));
      ffmpegScriptLoaded = true;
    }
    const ns = window.FFmpegWASM;
    const FFClass = ns ? (ns.FFmpeg || ns) : null;
    if (!FFClass) throw new Error(STi18n.t('err_ffmpeg_global'));
    const inst = new FFClass();
    // 关键: 不传 classWorkerURL。传了会让 wrapper 以 module 类型创建 worker,
    // 与内置的 UMD worker/core 不匹配(实测报 "failed to import ffmpeg-core.js",
    // 导致时长归一化长期静默失败)。不传时 wrapper 自动创建经典 worker,
    // 814.ffmpeg.js 按 ffmpeg.js 自身所在目录解析(已按扩展目录布局实测通过)。
    await inst.load({
      coreURL: browser.runtime.getURL('ffmpeg/core/ffmpeg-core.js'),
      wasmURL: browser.runtime.getURL('ffmpeg/core/ffmpeg-core.wasm')
    });
    ffmpegWasmInst = inst;
    return inst;
  } catch (e) {
    wasmLoadError = STi18n.t('err_wasm_load', (e && e.message ? e.message : String(e)));
    throw new Error(wasmLoadError);
  }
}

async function wasmTsToMp4(buffers, initBuf, isFMP4) {
  const ff = await getFfmpegWasm();
  const inName = isFMP4 ? 'in.mp4' : 'in.ts';
  const data = (isFMP4 && initBuf)
    ? concatBytes([initBuf].concat(buffers))
    : concatBytes(buffers);
  await ff.writeFile(inName, data);
  try {
    await ff.exec(['-i', inName, '-c', 'copy', '-movflags', '+faststart', 'out.mp4']);
  } finally {
    try { await ff.deleteFile(inName); } catch (e) {}
  }
  const out = await ff.readFile('out.mp4');
  try { await ff.deleteFile('out.mp4'); } catch (e) {}
  if (!out || !out.length) throw new Error(STi18n.t('err_wasm_empty'));
  return new Uint8Array(out);
}

// 多段合并(已本地实验验证的链路): 每段先独立归一化(时间戳归零+时长修正)
// → concat demuxer 顺序拼接。直接拼接会让播放器把跳跃区间/起始偏移计入总时长。
async function wasmConcatMerge(opts) {
  const ff = await getFfmpegWasm();
  const enc = new TextEncoder();
  const rawNames = [];
  const normNames = [];
  try {
    for (let gi = 0; gi < opts.groups.length; gi++) {
      const rawName = `part_${String(gi).padStart(3, '0')}.${opts.isFMP4 ? 'mp4' : 'ts'}`;
      const normName = `norm_${String(gi).padStart(3, '0')}.mp4`;
      const data = (opts.isFMP4 && opts.initBuf)
        ? concatBytes([opts.initBuf].concat(opts.groups[gi]))
        : concatBytes(opts.groups[gi]);
      await ff.writeFile(rawName, data);
      rawNames.push(rawName);
      await ff.exec(['-i', rawName, '-c', 'copy', '-movflags', '+faststart', normName]);
      normNames.push(normName);
    }
    const list = normNames.map((n) => `file '${n}'`).join('\n') + '\n';
    await ff.writeFile('list.txt', enc.encode(list));
    await ff.exec(['-f', 'concat', '-safe', '0', '-i', 'list.txt',
                   '-c', 'copy', '-movflags', '+faststart', 'out.mp4']);
    const out = await ff.readFile('out.mp4');
    if (!out || !out.length) throw new Error(STi18n.t('err_wasm_merge_empty'));
    return { blob: new Blob([new Uint8Array(out)], { type: 'video/mp4' }), ext: 'mp4' };
  } finally {
    for (const n of rawNames.concat(normNames, ['list.txt', 'out.mp4'])) {
      try { await ff.deleteFile(n); } catch (e) {}
    }
  }
}

// needsNormalize: 分片不连续(多段)或非从 0 开始 → 必须用 ffmpeg 归一化时间戳,
// 否则直接拼接会让播放器把跳跃区间计入总时长(显示错误)
// 返回值带 engine 字段, 结果面板会显示实际使用的合成引擎(不再静默降级)
async function assembleBlob(buffers, initBuf, isFMP4, needsNormalize) {
  if (isFMP4 && !needsNormalize) {
    return {
      blob: new Blob(initBuf ? [initBuf].concat(buffers) : buffers, { type: 'video/mp4' }),
      ext: 'mp4', warn: null, engine: STi18n.t('engine_fmp4')
    };
  }
  if (!isFMP4 && !needsNormalize) {
    // 一级: mux.js 秒级转封装(从零开始的连续 TS)
    const mp4 = await transmuxToMp4(buffers);
    if (mp4) return { blob: new Blob([mp4], { type: 'video/mp4' }), ext: 'mp4', warn: null, engine: STi18n.t('engine_mux') };
  }
  // 二级: ffmpeg.wasm 无损重包装 + 时间戳归一化(-c copy, 编解码无关, 扩展内置)
  let wasmErr = null;
  try {
    setPhase(STi18n.t('phase_remux'));
    const w = await wasmTsToMp4(buffers, initBuf, isFMP4);
    if (w && w.length) return { blob: new Blob([w], { type: 'video/mp4' }), ext: 'mp4', warn: null, engine: STi18n.t('engine_wasm') };
    wasmErr = STi18n.t('err_wasm_empty');
  } catch (e) {
    wasmErr = e && e.message ? e.message : String(e);
  }
  // 三级: 兜底(警告中带引擎失败原因, 便于诊断)
  if (isFMP4) {
    return {
      blob: new Blob(initBuf ? [initBuf].concat(buffers) : buffers, { type: 'video/mp4' }),
      ext: 'mp4',
      warn: STi18n.t('warn_unnorm', wasmErr),
      engine: STi18n.t('engine_fmp4_unnorm')
    };
  }
  return {
    blob: new Blob(buffers, { type: 'video/mp2t' }), ext: 'ts',
    warn: STi18n.t('warn_ts_saved', wasmErr),
    engine: STi18n.t('engine_ts_fallback')
  };
}

// ---------- P0 #4: 任务控制(暂停/停止/续传/重试合成) ----------

function dlCacheKey(seg) { return seg.url + (seg.range ? '|' + seg.range : ''); }

// ---------- 保存: 等待真正写盘完成 ----------
// 修复"显示成功但文件没写入": downloads.download() resolve 只代表下载项创建,
// 文件写盘是异步的(MDN: 须监听 downloads.onChanged; blob URL 也须完成后才 revoke)。
// 等待 state → complete; interrupted/超时则抛错(附 Firefox 的中断原因)。
// 返回真实落盘文件名(uniquify 后可能是 name-1.mp4, 结果面板如实显示)。
function baseNameOf(p) {
  return String(p || '').split(/[\\/]/).pop();
}

function waitForDownload(id, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (st) => {
      if (settled) return;
      settled = true;
      try { browser.downloads.onChanged.removeListener(listener); } catch (e) {}
      clearTimeout(timer);
      resolve(st);
    };
    const listener = (delta) => {
      if (!delta || delta.id !== id) return;
      if (delta.state && delta.state.current !== 'in_progress') finish(delta.state.current);
    };
    try { browser.downloads.onChanged.addListener(listener); } catch (e) {}
    const timer = setTimeout(() => finish('timeout'), timeoutMs || 600000);
    // 监听注册前可能已瞬间完成 → 先查一次当前状态
    browser.downloads.search({ id: id }).then((items) => {
      const st = items && items[0] && items[0].state;
      if (st && st !== 'in_progress') finish(st);
    }).catch(() => {});
  });
}

async function saveBlob(blob, proposedName, saveAs) {
  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = (delay) => {
    if (revoked) return;
    revoked = true;
    if (delay > 0) setTimeout(() => URL.revokeObjectURL(url), delay);
    else URL.revokeObjectURL(url);
  };
  try {
    let id;
    try {
      id = await browser.downloads.download({
        url,
        filename: proposedName,
        conflictAction: 'uniquify',
        saveAs
      });
    } catch (e) {
      throw Object.assign(new Error(STi18n.t('err_save', (e && e.message ? e.message : String(e)))), { kind: 'save' });
    }
    lastDownloadId = id;
    const state = await waitForDownload(id, 600000);
    if (state === 'timeout') {
      // 写盘超时(超大文件/慢盘): 不立刻 revoke(会杀死仍在进行的写入), 延后再释放
      revoke(600000);
      throw Object.assign(new Error(STi18n.t('err_save_timeout')), { kind: 'save' });
    }
    if (state !== 'complete') {
      let reason = state;
      try {
        const items = await browser.downloads.search({ id: id });
        if (items && items[0] && items[0].error) reason += '(' + items[0].error + ')';
      } catch (e) {}
      revoke(0);
      throw Object.assign(new Error(STi18n.t('err_save_incomplete', reason)), { kind: 'save' });
    }
    // 真实落盘文件名(uniquify 后可能带 -1, 结果面板显示它, 消除"找不到文件"的困惑)
    let finalPath = proposedName;
    try {
      const items = await browser.downloads.search({ id: id });
      if (items && items[0] && items[0].filename) finalPath = items[0].filename;
    } catch (e) {}
    revoke(0);
    return { id: id, finalPath: finalPath, finalName: baseNameOf(finalPath) };
  } catch (e) {
    if (!revoked) revoke(0);
    throw e;
  }
}

function renderDlControls() {
  const box = $('dl-ctrl');
  if (!box) return;
  const active = downloading && dlJob;
  box.style.display = active ? '' : 'none';
  const pb = $('dl-pause');
  if (pb) {
    pb.textContent = dlPaused ? STi18n.t('dl_resume') : STi18n.t('dl_pause');
    pb.style.display = (dlJob && dlJob.assembling) ? 'none' : '';  // 合成阶段不可暂停
  }
}

function dlStopped() {
  dlJob = null;
  segCache.clear();          // 停止即清缓存(取消后无残留)
  $('progress-box').classList.remove('show');
  showToast(STi18n.t('toast_stopped'));
}

function pauseDownload() {
  if (!downloading || dlPaused || !dlJob) return;
  if (dlJob.assembling) { showToast(STi18n.t('toast_merging_no_pause')); return; }
  dlPaused = true;
  if (dlCtrl) { try { dlCtrl.abort(); } catch (e) {} }
  $('phase').textContent = STi18n.t('phase_paused');
  renderDlControls();
  showToast(STi18n.t('toast_paused_resume'));
}

function resumeDownload() {
  if (!downloading || !dlPaused || !dlJob) return;
  dlPaused = false;
  dlCtrl = new AbortController();
  setPhase(STi18n.t('phase_downloading'), dlJob.doneCount, dlJob.chosen.length, dlJob.bytes);
  renderDlControls();
  runDownload();
}
function stopDownload() {
  if (!downloading) return;
  dlAbort = true;
  dlPaused = false;
  if (dlCtrl) { try { dlCtrl.abort(); } catch (e) {} }
}

// 合成/保存阶段失败且分片齐备 → 仅重跑合成, 分片全部走缓存不重下
function retryAssemble() {
  if (downloading || !dlJob || dlJob.doneCount < dlJob.chosen.length) return;
  downloading = true;
  dlPaused = false;
  dlAbort = false;
  $('dl-btn').disabled = true;
  $('dl-retry').style.display = 'none';
  hideError();
  dlCtrl = new AbortController();
  renderDlControls();
  runDownload();
}

async function startDownload() {
  if (downloading || !mediaSegs.length) return;
  const valid = ranges.filter((r) => r.e - r.s >= 0.5);
  if (!valid.length) { showError(STi18n.t('err_range_too_short')); return; }
  downloading = true;
  dlPaused = false;
  dlAbort = false;
  $('dl-btn').disabled = true;
  $('result').classList.remove('show');
  hideError();
  $('dl-retry').style.display = 'none';

  // P0 #2.5: hls.js 预缓冲与下载分片并发会占满同域连接配额(实测导致下载假死)。
  // 先暂停预览并停止 hls 加载以释放连接; 记录原本是否在播放, 结束后按需恢复。
  dlWasPlaying = !video.paused;
  video.pause();
  if (hls) { try { hls.stopLoad(); } catch (e) {} }
  if (dlWasPlaying) showToast(STi18n.t('toast_paused_preview'));

  // 构建任务(所选区间在任务期内固定; 已缓存的分片会在引擎里命中, 不重下)
  const chosen = selectUnion(mediaSegs, valid);
  if (!chosen.length) {
    downloading = false;
    $('dl-btn').disabled = false;
    showError(STi18n.t('err_no_segments_in_range'));
    return;
  }
  resolveByteranges(chosen);
  const stored = await browser.storage.local.get('settings');
  const threads = Math.max(1, Math.min(16, (stored.settings && stored.settings.threads) || 6));
  const adv = readAdvUI();
  netOpts = netOptsFrom(stored.settings, adv);   // 每次下载前刷新网络参数(含高级选项)
  dlJob = {
    valid, chosen,
    results: new Array(chosen.length),
    next: 0, doneCount: 0, bytes: 0,
    inflight: new Set(),     // 在途分片索引(暂停打断的"已取未完成"靠回扫+此标记找回)
    partial: adv.partial === true,   // P0 #3: 允许缺片完成(高级选项, 默认关)
    skipped: null,           // 缺片清单 [{idx, err}]
    threads, initBuf: null, initDone: false, assembling: false
  };
  dlCtrl = new AbortController();
  renderDlControls();
  await runDownload();
}

// 可续传下载引擎(暂停/停止退出, 缓存命中跳过; 合成失败可重入)
async function runDownload() {
  const job = dlJob;
  let warning = null;
  try {
    // 1. init 分片 (fMP4; 续传/重试时已完成则跳过)
    if (!job.initDone && job.chosen[0].map && job.chosen[0].map.URI) {
      setPhase(STi18n.t('phase_init_seg'), 0, 0);
      const initUrl = absUrl(job.chosen[0].map.URI, mediaBase);
      try {
        job.initBuf = await fetchBuf(initUrl, byterangeHeader(job.chosen[0].map.BYTERANGE, 0), { signal: dlCtrl.signal });
      } catch (e) {
        if (dlPaused || dlAbort || (e && e.kind === 'abort')) throw e;
        throw tagErr(e, 'download', { url: initUrl });
      }
      job.initDone = true;
    }

    // 2. 并发下载并解密(P0 #4: 缓存命中跳过 → 暂停后继续不重下)
    setPhase(STi18n.t('phase_downloading'), job.doneCount, job.chosen.length, job.bytes);
    const worker = async () => {
      while (true) {
        if (dlPaused || dlAbort) return;             // 用户操作 → 静默退出
        let i = -1;
        if (job.next < job.chosen.length) {
          i = job.next++;
        } else {
          // 回扫: 找回被暂停打断的"已取走未完成"分片(next 指针已越过它们)。
          // 已跳过的缺片(skipSet)不算——否则回扫会无限重试永久失败的分片
          for (let k = 0; k < job.chosen.length; k++) {
            if (job.results[k] === undefined && !job.inflight.has(k) &&
                !(job.skipSet && job.skipSet.has(k))) { i = k; break; }
          }
          if (i < 0) return;                          // 全部完成/在途/已跳过
        }
        if (job.results[i] !== undefined) continue;   // 已完成(缓存回填)
        job.inflight.add(i);
        try {
          const seg = job.chosen[i];
          const ck = dlCacheKey(seg);
          let buf = segCache.get(ck);
          if (buf === undefined) {
            try {
              buf = await fetchBuf(seg.url, seg.range, { signal: dlCtrl.signal });
              if (seg.key && seg.key.URI) {
                const keyBytes = await getKeyBytes(absUrl(seg.key.URI, mediaBase));
                const iv = seg.key.IV ? hexToBytes(seg.key.IV) : seqToIv(seg.seq);
                buf = await aesDecrypt(buf, keyBytes, iv);
              }
            } catch (e) {
              // 暂停/停止(及其触发的 abort)不是错误
              if (dlPaused || dlAbort || (e && e.kind === 'abort')) return;
              if (job.partial) {
                // P0 #3: 允许缺片完成 —— 记入缺片清单, 继续其余分片
                tagErr(e, 'download', { segIndex: i, url: seg.url });
                (job.skipped = job.skipped || []).push({ idx: i, err: e });
                (job.skipSet = job.skipSet || new Set()).add(i);
                continue;
              }
              throw tagErr(e, 'download', { segIndex: i, url: seg.url });
            }
            segCache.set(ck, buf);
          }
          job.results[i] = buf;
          job.doneCount++;
          job.bytes += buf.length;
          setPhase(STi18n.t('phase_downloading'), job.doneCount, job.chosen.length, job.bytes);
        } finally {
          job.inflight.delete(i);   // 任何退出路径都清在途标记(暂停后可被回扫找回)
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(job.threads, job.chosen.length) }, worker));
    if (dlPaused) { renderDlControls(); return; }   // 暂停: 保持任务, 等待「继续」
    if (dlAbort) { dlStopped(); return; }

    // 缺片判定(P0 #3): 默认缺片即失败并精确报出缺失序号与时间段;
    // 高级选项开启时允许带缺片进入合成(走现有归一化分组, 不另写合并路径)
    const missingIdx = [];
    for (let k = 0; k < job.chosen.length; k++) {
      if (job.results[k] === undefined) missingIdx.push(k);
    }
    if (missingIdx.length && !job.partial) {
      const k0 = missingIdx[0];
      const sg0 = job.chosen[k0];
      throw tagErr(new Error(STi18n.t('err_segments_missing', missingIdx.length, k0 + 1,
        fmtHMS(sg0.t0), fmtHMS(sg0.t1))), 'download', { segIndex: k0, url: sg0.url });
    }
    let missingNote = null;
    if (missingIdx.length) {
      const shown = missingIdx.slice(0, 5).map((k) => {
        const sg = job.chosen[k];
        return STi18n.t('seg_miss_item', k + 1, fmtHMS(sg.t0), fmtHMS(sg.t1));
      });
      missingNote = STi18n.t('seg_miss_note', missingIdx.length, shown.join(STi18n.SEP.list)) +
        (missingIdx.length > 5 ? STi18n.t('seg_miss_more') : '');
    }

    // —— 以下为合成与保存(数据全部来自 job/缓存, 不访问网络) ——
    job.assembling = true;
    renderDlControls();                              // 合成阶段隐藏暂停按钮
    if (dlAbort) { dlStopped(); return; }
    const chosen = job.chosen;
    const results = job.results;
    const initBuf = job.initBuf;
    const valid = job.valid;
    const isFMP4 = !!initBuf || chosen.every((s) => /\.(m4s|mp4)(\?|$)/i.test(s.url));

    // 3. 保存选项
    const baseName = sanitizeFilename($('filename').value) || defaultFilename();
    let sub = $('subfolder-input').value.trim().replace(/^\/+|\/+$/g, '');
    if (sub) {
      const parts = sub.split('/').map((s) => sanitizeFilename(s)).filter(Boolean);
      sub = parts.length ? parts.join('/') + '/' : '';   // 全被过滤时不得拼出 '/'
    }
    const saveAs = segVal('save-mode') === 'ask';
    const multiMode = segVal('multi-mode') || 'split';

    // 4. 目标文件: 单区间/合并 → 一个; 分段 → 每区间一个(缺片过滤: 跳过的分片不进目标)
    const okIdx = (i) => job.results[i] !== undefined;
    const idxMap = new Map();
    chosen.forEach((s, i) => idxMap.set(s, i));
    const rangeIdxs = valid
      .map((r) => segmentsForRange(chosen, r).map((s) => idxMap.get(s)).filter(okIdx))
      .filter((idxs) => idxs.length);

    const targets = [];
    if (valid.length === 1 || multiMode === 'merge') {
      const all = chosen.map((s, i) => i).filter(okIdx);
      if (all.length) targets.push({ name: baseName, idxs: all });
    } else {
      rangeIdxs.forEach((idxs, ri) => {
        targets.push({ name: `${baseName}_${String(ri + 1).padStart(2, '0')}`, idxs });
      });
    }
    if (!targets.length) throw new Error(STi18n.t('err_nothing_to_save') +
      (missingNote ? STi18n.t('err_nothing_to_save_note', missingNote) : ''));

    // 5. 多段合并: 各段独立成文件 + concat demuxer 归一化时间轴
    if (multiMode === 'merge' && rangeIdxs.length > 1) {
      setPhase(STi18n.t('phase_merging'));
      try {
        const merged = await wasmConcatMerge({
          isFMP4,
          initBuf,
          groups: rangeIdxs.map((idxs) => idxs.map((i) => results[i]))
        });
        const saved = await saveBlob(merged.blob, (sub || '') + baseName + '.' + merged.ext, saveAs);
        setDone([saved.finalName], chosen,
          [STi18n.t('engine_wasm_merge'), missingNote].filter(Boolean).join(STi18n.SEP.semi), sub);
        dlJob = null;
        segCache.clear();
        return;
      } catch (e) {
        warning = STi18n.t('warn_merge_fallback', (e && e.message ? e.message : String(e)));
      }
    }

    // 6. 逐个合成并保存(目标间检查停止)
    const savedFiles = [];
    const engines = new Set();
    for (let ti = 0; ti < targets.length; ti++) {
      if (dlAbort) { dlStopped(); return; }
      const tg = targets[ti];
      const buffers = tg.idxs.map((i) => results[i]);
      // 时间戳归一化判定: 分片连续 且 从 0 开始 → 可直接拼接; 否则过 ffmpeg
      const contiguous = tg.idxs.every((v, k) => k === 0 || v === tg.idxs[k - 1] + 1);
      const fromZero = chosen[tg.idxs[0]] && chosen[tg.idxs[0]].t0 < 0.01;
      const needsNormalize = !(contiguous && fromZero);
      setPhase(STi18n.t('phase_assemble_file', ti + 1, targets.length), ti + 1, targets.length);
      const out = await assembleBlob(buffers, initBuf, isFMP4, needsNormalize);
      if (out.warn) warning = out.warn;
      if (out.engine) engines.add(out.engine);
      const saved = await saveBlob(out.blob, (sub || '') + tg.name + '.' + out.ext, saveAs);
      savedFiles.push(saved.finalName);
    }
    const engineNote = engines.size ? STi18n.t('engine_note', Array.from(engines).join(' + ')) : null;
    setDone(savedFiles, chosen, [warning, engineNote, missingNote].filter(Boolean).join(STi18n.SEP.semi), sub);
    dlJob = null;
    segCache.clear();     // 任务完成, 缓存使命结束
  } catch (e) {
    if (dlAbort) { dlStopped(); return; }
    if (dlPaused) { renderDlControls(); return; }
    const err = (e && typeof e === 'object') ? e : { message: String(e) };
    if (!err.stage) err.stage = (err.kind === 'save') ? 'save' : (job.assembling ? 'merge' : 'download');
    fail(STi18n.t('err_download'), err);
    $('phase').textContent = STi18n.t('phase_failed');
    // 分片已齐备时的失败(合成/保存阶段) → 提供「重试合成」(分片走缓存, 不重下)
    if (dlJob && dlJob.doneCount >= dlJob.chosen.length) {
      $('dl-retry').style.display = '';
    }
  } finally {
    if (!dlPaused) {
      downloading = false;
      $('dl-btn').disabled = false;
      renderDlControls();
      // 恢复预览: hls 重新可加载; 仅当下载前在播放时自动续播(P0 #2.5)
      const resume = dlWasPlaying;
      dlWasPlaying = false;
      if (hls) { try { hls.startLoad(); } catch (e) {} }
      if (resume) video.play().catch(() => {});
    }
  }
}

// ---------- 事件绑定 ----------

$('load-btn').addEventListener('click', () => {
  const u = $('url-input').value.trim();
  if (!/^https?:\/\//i.test(u)) { showError(STi18n.t('err_url_invalid')); return; }
  m3u8Url = u;
  loadAll();
});

$('btn-set-start').addEventListener('click', () => {
  setRangeBoundary(activeRange, 's', video.currentTime);
  renderTimeline();
  showToast(STi18n.t('toast_set_start', fmtHMS(ranges[activeRange].s)));
});
$('btn-set-end').addEventListener('click', () => {
  setRangeBoundary(activeRange, 'e', video.currentTime);
  renderTimeline();
  showToast(STi18n.t('toast_set_end', fmtHMS(ranges[activeRange].e)));
});
$('btn-add-range').addEventListener('click', () => {
  if (ranges.length >= 32) { showToast(STi18n.t('toast_max_ranges')); return; }
  const t = Math.min(Math.max(0, video.currentTime || 0), Math.max(0, totalDur - 10));
  ranges.splice(activeRange + 1, 0, { s: t, e: Math.min(t + 10, totalDur) });
  activeRange = Math.min(activeRange + 1, ranges.length - 1);
  renderTimeline();
  showToast(STi18n.t('toast_added_range', activeRange + 1));
});
$('btn-preview').addEventListener('click', () => previewRange(activeRange));
$('btn-all').addEventListener('click', () => {
  ranges = [{ s: 0, e: totalDur }];
  activeRange = 0;
  renderTimeline();
});
$('dl-btn').addEventListener('click', startDownload);
// P0 #4: 任务控制按钮
$('dl-pause').addEventListener('click', () => { if (dlPaused) resumeDownload(); else pauseDownload(); });
$('dl-stop').addEventListener('click', stopDownload);
$('dl-retry').addEventListener('click', retryAssemble);

// 一键复制诊断信息(P0 #2): 本地生成 + 脱敏, 无任何自动上报
$('diag-btn').addEventListener('click', async () => {
  const text = buildDiagText();
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {}
  if (!ok) {
    // 剪贴板 API 不可用时兜底
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }
  showToast(ok ? STi18n.t('toast_diag_copied') : STi18n.t('toast_copy_failed'));
});

$('btn-finder').addEventListener('click', async () => {
  if (lastDownloadId != null) {
    try { await browser.downloads.show(lastDownloadId); return; } catch (e) {}
  }
  browser.tabs.create({ url: 'about:downloads' });
});
$('btn-downloads').addEventListener('click', () => {
  browser.tabs.create({ url: 'about:downloads' });
});

// 分段控件
for (const segId of ['save-mode', 'multi-mode']) {
  for (const b of $(segId).querySelectorAll('button')) {
    b.addEventListener('click', () => { setSeg(segId, b.dataset.v); savePrefsNow(); });
  }
}
$('subfolder-input').addEventListener('change', savePrefsNow);
// 高级选项(P0 #3): 折叠区 + 参数即时保存
$('adv-btn').addEventListener('click', () => {
  const box = $('adv-box');
  const open = box.style.display !== 'none';
  box.style.display = open ? 'none' : '';
  $('adv-btn').textContent = open ? STi18n.t('adv_toggle_closed') : STi18n.t('adv_toggle_open');
});
for (const id of ['adv-partial', 'adv-cookie', 'adv-retries', 'adv-connect', 'adv-idle']) {
  $(id).addEventListener('change', savePrefsNow);
}
loadPrefs();
loadNetOpts();

// 键盘控制: ←/→ ±10 秒, ↑/↓ 音量
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  let handled = true;
  switch (e.key) {
    case ' ':
      togglePlay();
      showToast(video.paused ? STi18n.t('dl_pause') : STi18n.t('toast_playing'));
      break;
    case 'ArrowLeft':
      seekPreview((video.currentTime || 0) - 10);
      showToast(STi18n.t('toast_back10'));
      break;
    case 'ArrowRight':
      seekPreview((video.currentTime || 0) + 10);
      showToast(STi18n.t('toast_fwd10'));
      break;
    case 'ArrowUp':
      video.muted = false;
      video.volume = Math.min(1, Math.round((video.volume + 0.1) * 10) / 10);
      showToast(STi18n.t('toast_vol', Math.round(video.volume * 100)));
      break;
    case 'ArrowDown':
      video.volume = Math.max(0, Math.round((video.volume - 0.1) * 10) / 10);
      showToast(STi18n.t('toast_vol_low', Math.round(video.volume * 100)));
      break;
    default:
      handled = false;
  }
  if (handled) e.preventDefault();
});

// 轻提示
let toastTimer = null;
function showToast(text) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 900);
}

// ---------- 入口 ----------

if (m3u8Url) {
  $('src').innerHTML = pageTitle
    ? escapeHtml(STi18n.t('src_from_page', pageTitle))
    : escapeHtml(STi18n.t('src_from_url', m3u8Url));
  loadAll();
} else {
  $('urlbox').style.display = 'flex';
  $('url-input').focus();
}
