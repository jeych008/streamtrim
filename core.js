// core.js — StreamTrim 纯逻辑模块(浏览器 script 标签 / Node require 双端共用, 无 DOM 副作用)
// P0 #1: 统一网络重试与超时(分片 / AES key / EXT-X-MAP init / 播放列表共用)
// 依赖可注入(fetch/sleep), 便于 node 测试; 后续 P0 抽取的纯函数也放这里

'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api; // Node
  root.STCore = api;                                                          // 浏览器全局
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {

  // ---------- URL 脱敏(P0 #2: 复制诊断前) ----------
  // 保留 scheme+host+path 结构; query 整体替换(内含 token/签名);
  // 路径中 ≥16 位的 token 样段打码(宁过勿漏, 长"正常"文件名也会被码——诊断够用)

  function redactUrl(url) {
    if (url == null) return '';
    let u;
    try { u = new URL(String(url)); } catch (e) { return '(invalid-url)'; }
    let path = u.pathname;
    path = path.replace(/\/([A-Za-z0-9_-]{16,})(?=[\/.]|$)/g, '/‹token›');
    return u.protocol + '//' + u.host + path + (u.search ? '?‹已脱敏›' : '');
  }

  // ---------- 默认网络参数(P0 #1) ----------

  const DEFAULT_NET_OPTS = {
    attempts: 3,             // 总尝试次数(含首次)
    connectTimeoutMs: 15000, // 阶段一: 发起到响应头
    idleTimeoutMs: 30000,    // 阶段二: 读取无数据进展
    retryAfterCapMs: 10000,  // Retry-After 等待封顶
    baseBackoffMs: 500,
    maxBackoffMs: 8000,
    jitterMs: 200,
    cookieFallback: false    // 403 时带 credentials:'include' 重试一次(借浏览器 cookie 过 CDN 盾)
  };

  // 错误分类: kind = 'network' | 'timeout' | 'http' | 'abort'
  // 可重试: 网络错误 / 超时 / 429 / 5xx; 不可重试: 403/404 等 http、用户取消、未知
  function isRetryable(err) {
    if (!err || typeof err !== 'object') return false;
    if (err.kind === 'network' || err.kind === 'timeout') return true;
    if (err.kind === 'http') {
      return err.status === 429 || (err.status >= 500 && err.status <= 599);
    }
    return false;
  }

  // Retry-After 头: 秒数或 HTTP-date; 解析失败/过去时间 → 0
  function parseRetryAfterMs(headerVal) {
    if (headerVal == null) return 0;
    const s = String(headerVal).trim();
    let ms = 0;
    if (/^\d+$/.test(s)) ms = parseInt(s, 10) * 1000;
    else {
      const d = Date.parse(s);
      if (!isNaN(d)) ms = d - Date.now();
    }
    return ms > 0 ? ms : 0;
  }

  // 退避: 优先尊重 Retry-After(封顶), 否则指数退避 + 抖动
  function backoffDelay(attempt, err, opts) {
    const o = opts || {};
    if (err && err.retryAfterMs > 0) {
      return Math.min(err.retryAfterMs, o.retryAfterCapMs || 10000);
    }
    const base = o.baseBackoffMs != null ? o.baseBackoffMs : 500;
    const max = o.maxBackoffMs != null ? o.maxBackoffMs : 8000;
    const jitter = o.jitterMs != null ? o.jitterMs : 200;
    let d = base * Math.pow(2, Math.max(0, (attempt | 0) - 1));
    d = Math.min(d, max);
    d = Math.round(d);
    // 抖动取整后加(而非对总和取整): 保证落在 [0, jitterMs) 半开区间,
    // 否则 Math.round(base+抖动) 会把 699.6 进位成 700 破坏上界
    if (jitter > 0) d += Math.floor(Math.random() * jitter);
    return d;
  }

  function mkErr(kind, msg, extra) {
    const e = new Error(msg);
    e.kind = kind;
    if (extra) Object.assign(e, extra);
    return e;
  }

  // 错误文案模板(默认中文, 可注入本地化替换; $1/$2 由本模块自行替换——
  // core.js 无法直接调 browser.i18n, Node 测试也不依赖它)
  const ERR_TEMPLATES = {
    connectTimeout: '连接超时($1ms): $2',
    idleTimeout: '读取空闲超时($1ms): $2',
    networkError: '网络错误: $1 : $2',
    readInterrupt: '读取中断: $1 : $2',
    aborted: '已取消: $1'
  };

  function setErrTemplates(t) {
    if (t && typeof t === 'object') Object.assign(ERR_TEMPLATES, t);
  }

  function fmtT(tpl) {
    let s = String(tpl);
    for (let i = 1; i < arguments.length; i++) {
      s = s.split('$' + i).join(String(arguments[i]));
    }
    return s;
  }

  function concatU8(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.length; }
    return out;
  }

  // ---------- 网络实现(依赖可注入) ----------

  // makeNet({fetch, sleep}) → { fetchWithRetry }
  // fetchWithRetry(url, init, opts):
  //   init: 透传给 fetch(credentials/referrer/headers); init.signal 由内部接管
  //   opts: 覆盖 DEFAULT_NET_OPTS; as: 'arraybuffer'(默认) | 'text'; signal: 外部取消(P0 #4)
  //   抛错对象字段: kind, url, attempt, status?, phase?('connect'|'idle'), timeoutMs?, retryAfterMs?
  function makeNet(deps) {
    const d = deps || {};
    const doFetch = d.fetch || (typeof fetch === 'function' ? fetch : null);
    const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (!doFetch) throw new Error('makeNet: 无可用 fetch 实现');

    // 阶段一: 发起到响应头(连接超时; 外部取消优先归类为 abort)
    async function fetchHeaders(url, init, o, extSignal) {
      const ctrl = new AbortController();
      const onExt = () => ctrl.abort();
      if (extSignal) {
        if (extSignal.aborted) ctrl.abort();
        else extSignal.addEventListener('abort', onExt, { once: true });
      }
      const timer = setTimeout(() => ctrl.abort(), o.connectTimeoutMs);
      try {
        return await doFetch(url, Object.assign({}, init, { signal: ctrl.signal }));
      } catch (e) {
        if (extSignal && extSignal.aborted) {
          throw mkErr('abort', fmtT(ERR_TEMPLATES.aborted, url), { url });
        }
        if (ctrl.signal.aborted) {
          throw mkErr('timeout', fmtT(ERR_TEMPLATES.connectTimeout, o.connectTimeoutMs, url),
            { url, phase: 'connect', timeoutMs: o.connectTimeoutMs });
        }
        throw mkErr('network', fmtT(ERR_TEMPLATES.networkError,
          (e && e.message ? e.message : String(e)), url), { url });
      } finally {
        clearTimeout(timer);
        if (extSignal) extSignal.removeEventListener('abort', onExt);
      }
    }

    function classifyReadError(url, o, idleCtrl, e) {
      if (idleCtrl.signal.aborted) {
        return mkErr('timeout', fmtT(ERR_TEMPLATES.idleTimeout, o.idleTimeoutMs, url),
          { url, phase: 'idle', timeoutMs: o.idleTimeoutMs });
      }
      return mkErr('network', fmtT(ERR_TEMPLATES.readInterrupt,
        (e && e.message ? e.message : String(e)), url), { url });
    }

    // 阶段二: 读 body(空闲超时: 每收到一个 chunk 重置计时)
    async function readBody(url, resp, o, as) {
      const idleCtrl = new AbortController();
      let timer = null;
      const armIdle = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => idleCtrl.abort(), o.idleTimeoutMs);
      };
      // 单一 abort 绊线(拒绝即视为空闲超时, 由 classifyReadError 统一归类)
      const abortP = new Promise((_, reject) => {
        idleCtrl.signal.addEventListener('abort',
          () => reject(mkErr('timeout', 'idle-abort-trip', {})), { once: true });
      });
      armIdle();
      try {
        let data;
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          idleCtrl.signal.addEventListener('abort',
            () => { try { reader.cancel(); } catch (e) {} }, { once: true });
          const chunks = [];
          while (true) {
            let r;
            try {
              r = await Promise.race([reader.read(), abortP]);
            } catch (e) {
              throw classifyReadError(url, o, idleCtrl, e);
            }
            // 防竞态: cancel 后 read 可能先返回 done, 以 aborted 状态为准
            if (idleCtrl.signal.aborted) {
              throw classifyReadError(url, o, idleCtrl, null);
            }
            if (r.done) break;
            chunks.push(r.value);
            armIdle();
          }
          data = concatU8(chunks);
        } else {
          try {
            data = new Uint8Array(await Promise.race([resp.arrayBuffer(), abortP]));
          } catch (e) {
            throw classifyReadError(url, o, idleCtrl, e);
          }
          if (idleCtrl.signal.aborted) {
            throw classifyReadError(url, o, idleCtrl, null);
          }
        }
        if (as === 'text') return new TextDecoder().decode(data);
        return data;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function fetchWithRetry(url, init, opts) {
      const o = Object.assign({}, DEFAULT_NET_OPTS, opts || {});
      const as = o.as || 'arraybuffer';
      const attempts = Math.max(1, (o.attempts | 0) || 1);
      const extSignal = (opts && opts.signal) || (init && init.signal) || null;
      let initObj = init;
      let credFallbackTried = false;
      let lastErr = null;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          const resp = await fetchHeaders(url, initObj, o, extSignal);
          if (!resp.ok) {
            const err = mkErr('http', 'HTTP ' + resp.status + ' : ' + url, { url, status: resp.status });
            const ra = (resp.headers && typeof resp.headers.get === 'function')
              ? resp.headers.get('Retry-After') : null;
            const raMs = parseRetryAfterMs(ra);
            if (raMs > 0) err.retryAfterMs = raMs;
            throw err;
          }
          return await readBody(url, resp, o, as);
        } catch (e) {
          lastErr = (e && e.kind) ? e
            : mkErr('network', String((e && e.message) || e) + ' : ' + url, { url });
          lastErr.url = url;
          lastErr.attempt = attempt;
          // 403 凭据回退(P0 #3): 带 credentials:'include' 重试一次, 借浏览器 cookie
          // 过 CDN 盾(Cloudflare 等)。只触发一次, 不消耗重试预算, 对正常请求零影响。
          if (o.cookieFallback && lastErr.kind === 'http' && lastErr.status === 403 &&
              !credFallbackTried && initObj && initObj.credentials !== 'include') {
            credFallbackTried = true;
            initObj = Object.assign({}, initObj, { credentials: 'include' });
            attempt--;
            continue;
          }
          if (attempt >= attempts || !isRetryable(lastErr)) break;
          await sleep(backoffDelay(attempt, lastErr, o));
        }
      }
      throw lastErr;
    }

    return { fetchWithRetry };
  }

  return {
    DEFAULT_NET_OPTS,
    isRetryable,
    parseRetryAfterMs,
    backoffDelay,
    makeNet,
    redactUrl,
    setErrTemplates
  };
});
