// P0 #1 网络重试与超时 — node 纯逻辑测试(mock fetch / 注入 sleep, 无 .jxa)
// 运行: node --test test/  (仓库根目录)

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { DEFAULT_NET_OPTS, isRetryable, parseRetryAfterMs, backoffDelay, makeNet, setErrTemplates } =
  require('../core.js');

// ---------- 工具: 可编程 fake fetch(真 Response / 真 ReadableStream) ----------

// 按调用次序回放脚本; 每项: {status, headers, body(Uint8Array|ReadableStream)} 或 {hang:true} 或 {reject:Error}
function scriptedFetch(script) {
  let calls = 0;
  const fn = async (url, init) => {
    const step = script[Math.min(calls, script.length - 1)];
    calls++;
    if (step.reject) throw step.reject;
    if (step.hang) {
      // 模拟真实 fetch 对 abort 的行为(挂起直至 signal abort)
      return new Promise((resolve, reject) => {
        const rej = () => {
          const e = new Error('The operation was aborted');
          e.name = 'AbortError';
          reject(e);
        };
        if (init.signal.aborted) return rej();
        init.signal.addEventListener('abort', rej);
      });
    }
    return new Response(step.body || null, { status: step.status || 200, headers: step.headers || {} });
  };
  fn.calls = () => calls;
  return fn;
}

// 流式 body: 先吐一块再永久挂起(触发读取空闲超时)
function stallingStream(firstChunk) {
  return new ReadableStream({
    start(c) { c.enqueue(firstChunk); }
  });
}

function recordingSleep(log) {
  return async (ms) => { log.push(ms); };
}

const OPTS = { attempts: 3, connectTimeoutMs: 60, idleTimeoutMs: 60, jitterMs: 0 };

// ---------- 纯函数 ----------

test('isRetryable: 网络/超时/429/5xx 可重试, 403/404/取消/未知不可重试', () => {
  const yes = (e) => assert.equal(isRetryable(e), true, JSON.stringify(e));
  const no = (e) => assert.equal(isRetryable(e), false, JSON.stringify(e));
  yes({ kind: 'network' });
  yes({ kind: 'timeout' });
  yes({ kind: 'http', status: 429 });
  yes({ kind: 'http', status: 500 });
  yes({ kind: 'http', status: 503 });
  no({ kind: 'http', status: 403 });
  no({ kind: 'http', status: 404 });
  no({ kind: 'abort' });
  no(null);
  no(undefined);
  no(new Error('plain'));
  no({ kind: 'decrypt' });
});

test('parseRetryAfterMs: 秒数/HTTP-date/无效', () => {
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs(3), 3000);
  const future = new Date(Date.now() + 30000).toUTCString();
  const got = parseRetryAfterMs(future);
  assert.ok(got > 25000 && got <= 30000, 'future date: ' + got);
  const past = new Date(Date.now() - 60000).toUTCString();
  assert.equal(parseRetryAfterMs(past), 0);
  assert.equal(parseRetryAfterMs(null), 0);
  assert.equal(parseRetryAfterMs(''), 0);
  assert.equal(parseRetryAfterMs('garbage'), 0);
});

test('backoffDelay: 指数退避+封顶, Retry-After 优先且封顶', () => {
  const o = { baseBackoffMs: 500, maxBackoffMs: 8000, jitterMs: 0 };
  assert.equal(backoffDelay(1, null, o), 500);
  assert.equal(backoffDelay(2, null, o), 1000);
  assert.equal(backoffDelay(3, null, o), 2000);
  assert.equal(backoffDelay(5, null, o), 8000);
  assert.equal(backoffDelay(9, null, o), 8000);
  assert.equal(backoffDelay(1, { retryAfterMs: 2000 }, o), 2000);
  assert.equal(backoffDelay(1, { retryAfterMs: 15000 }, o), 10000); // 封顶
  assert.equal(backoffDelay(1, { retryAfterMs: 15000 }), 10000);    // 默认参数同封顶
});

test('backoffDelay: 抖动落在 [0, jitterMs)', () => {
  const o = { baseBackoffMs: 500, maxBackoffMs: 8000, jitterMs: 200 };
  for (let i = 0; i < 30; i++) {
    const d = backoffDelay(1, null, o);
    assert.ok(d >= 500 && d < 700, 'delay=' + d);
  }
});

// ---------- fetchWithRetry: 基础路径 ----------

test('成功: 首次即返回字节(as=arraybuffer 默认)', async () => {
  const f = scriptedFetch([{ body: new Uint8Array([1, 2, 3, 4]) }]);
  const net = makeNet({ fetch: f });
  const out = await net.fetchWithRetry('https://x/s/1.ts', {}, OPTS);
  assert.ok(out instanceof Uint8Array);
  assert.deepEqual(Array.from(out), [1, 2, 3, 4]);
  assert.equal(f.calls(), 1);
});

test('成功: as=text 返回字符串', async () => {
  const f = scriptedFetch([{ body: new TextEncoder().encode('#EXTM3U\n') }]);
  const net = makeNet({ fetch: f });
  const out = await net.fetchWithRetry('https://x/a.m3u8', {}, Object.assign({ as: 'text' }, OPTS));
  assert.equal(out, '#EXTM3U\n');
});

test('成功: 206 (Range 分片) 按 ok 处理', async () => {
  const f = scriptedFetch([{ status: 206, body: new Uint8Array([9, 9]) }]);
  const net = makeNet({ fetch: f });
  const out = await net.fetchWithRetry('https://x/s/0.ts', {}, OPTS);
  assert.deepEqual(Array.from(out), [9, 9]);
});

test('网络错误重试后成功: 2 次调用 + 1 次退避', async () => {
  const f = scriptedFetch([
    { reject: new TypeError('fail to fetch') },
    { body: new Uint8Array([7]) }
  ]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  const out = await net.fetchWithRetry('https://x/s', {}, OPTS);
  assert.deepEqual(Array.from(out), [7]);
  assert.equal(f.calls(), 2);
  assert.deepEqual(sleeps, [500]); // attempt1 → 500ms(jitter=0)
});

test('500 重试后成功', async () => {
  const f = scriptedFetch([{ status: 500 }, { body: new Uint8Array([1]) }]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  await net.fetchWithRetry('https://x/s', {}, OPTS);
  assert.equal(f.calls(), 2);
  assert.deepEqual(sleeps, [500]);
});

test('429 尊重 Retry-After(秒), 封顶 10s', async () => {
  const f = scriptedFetch([
    { status: 429, headers: { 'Retry-After': '1' } },
    { body: new Uint8Array([1]) }
  ]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  await net.fetchWithRetry('https://x/s', {}, Object.assign({}, OPTS, { retryAfterCapMs: 10000 }));
  assert.deepEqual(sleeps, [1000]);
});

test('404 不重试: 抛 {kind:http, status:404, attempt:1}, 仅 1 次调用', async () => {
  const f = scriptedFetch([{ status: 404 }]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  await assert.rejects(
    net.fetchWithRetry('https://x/gone.ts', {}, OPTS),
    (e) => e.kind === 'http' && e.status === 404 && e.attempt === 1 && e.url === 'https://x/gone.ts'
  );
  assert.equal(f.calls(), 1);
  assert.deepEqual(sleeps, []);
});

test('403 不重试', async () => {
  const f = scriptedFetch([{ status: 403 }]);
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  await assert.rejects(net.fetchWithRetry('https://x/s', {}, OPTS), (e) => e.kind === 'http' && e.status === 403);
});

test('重试耗尽: 抛最后错误, attempt=attempts, 调用数=attempts', async () => {
  const f = scriptedFetch([{ reject: new TypeError('down') }]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  await assert.rejects(
    net.fetchWithRetry('https://x/s', {}, OPTS),
    (e) => e.kind === 'network' && e.attempt === 3
  );
  assert.equal(f.calls(), 3);
  assert.deepEqual(sleeps, [500, 1000]); // 两次退避
});

// ---------- 超时: 连接 vs 读取空闲 ----------

test('连接超时: 响应头不来 → abort → 归类 timeout(connect) → 重试后成功', async () => {
  const f = scriptedFetch([{ hang: true }, { body: new Uint8Array([5]) }]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  const out = await net.fetchWithRetry('https://x/slow-headers', {}, OPTS);
  assert.deepEqual(Array.from(out), [5]);
  assert.equal(f.calls(), 2);
});

test('连接超时(单次): 错误含 phase=connect 与 timeoutMs', async () => {
  const f = scriptedFetch([{ hang: true }]);
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  await assert.rejects(
    net.fetchWithRetry('https://x/hang', {}, Object.assign({}, OPTS, { attempts: 1 })),
    (e) => e.kind === 'timeout' && e.phase === 'connect' && e.timeoutMs === 60 && e.attempt === 1
  );
});

test('读取空闲超时: body 流停滞 → phase=idle → 重试后成功', async () => {
  const f = scriptedFetch([
    { body: stallingStream(new Uint8Array([1, 2, 3])) },  // 吐一块后挂起
    { body: new Uint8Array([8, 8]) }
  ]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  const out = await net.fetchWithRetry('https://x/stall', {}, OPTS);
  assert.deepEqual(Array.from(out), [8, 8]);
  assert.equal(f.calls(), 2);
});

test('读取空闲超时(单次): 错误含 phase=idle', async () => {
  const f = scriptedFetch([{ body: stallingStream(new Uint8Array([1])) }]);
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  await assert.rejects(
    net.fetchWithRetry('https://x/stall', {}, Object.assign({}, OPTS, { attempts: 1 })),
    (e) => e.kind === 'timeout' && e.phase === 'idle' && e.attempt === 1
  );
});

// ---------- 外部取消(P0 #4 预留) ----------

test('外部 signal 已取消: 归类 abort, 不重试', async () => {
  const f = scriptedFetch([{ hang: true }]);
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(
    net.fetchWithRetry('https://x/cancel', {}, Object.assign({}, OPTS, { signal: ctl.signal })),
    (e) => e.kind === 'abort'
  );
  assert.equal(f.calls(), 1);
  assert.deepEqual(sleeps, []);
});

// ---------- 默认参数 ----------

test('DEFAULT_NET_OPTS: 合理默认值', () => {
  assert.equal(DEFAULT_NET_OPTS.attempts, 3);
  assert.equal(DEFAULT_NET_OPTS.connectTimeoutMs, 15000);
  assert.equal(DEFAULT_NET_OPTS.idleTimeoutMs, 30000);
  assert.equal(DEFAULT_NET_OPTS.retryAfterCapMs, 10000);
  assert.equal(DEFAULT_NET_OPTS.cookieFallback, false);
});

// ---------- 403 凭据回退(P0 #3) ----------

test('403 → cookie 回退一次: 第二次调用 credentials=include, 成功', async () => {
  const creds = [];
  const f = async (url, init) => {
    creds.push(init.credentials);
    if (creds.length === 1) return new Response(null, { status: 403 });
    return new Response(new Uint8Array([4, 5]));
  };
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  const out = await net.fetchWithRetry('https://x/s', { credentials: 'omit' },
    Object.assign({}, OPTS, { cookieFallback: true }));
  assert.deepEqual(Array.from(out), [4, 5]);
  assert.deepEqual(creds, ['omit', 'include']);
});

test('403 无 cookieFallback: 直接致命, 仅 1 次调用(不重试)', async () => {
  let calls = 0;
  const f = async () => { calls++; return new Response(null, { status: 403 }); };
  const sleeps = [];
  const net = makeNet({ fetch: f, sleep: recordingSleep(sleeps) });
  await assert.rejects(net.fetchWithRetry('https://x/s', { credentials: 'omit' }, OPTS),
    (e) => e.kind === 'http' && e.status === 403 && e.attempt === 1);
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test('403 + 回退仍 403: 共 2 次调用后致命, 错误为 403', async () => {
  const creds = [];
  let calls = 0;
  const f = async (url, init) => { calls++; creds.push(init.credentials); return new Response(null, { status: 403 }); };
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  await assert.rejects(
    net.fetchWithRetry('https://x/s', { credentials: 'omit' }, Object.assign({}, OPTS, { cookieFallback: true })),
    (e) => e.kind === 'http' && e.status === 403);
  assert.equal(calls, 2);
  assert.deepEqual(creds, ['omit', 'include']);
});

test('404 不触发 cookie 回退(仅 403)', async () => {
  const creds = [];
  const f = async (url, init) => { creds.push(init.credentials); return new Response(null, { status: 404 }); };
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  await assert.rejects(
    net.fetchWithRetry('https://x/s', { credentials: 'omit' }, Object.assign({}, OPTS, { cookieFallback: true })),
    (e) => e.kind === 'http' && e.status === 404);
  assert.deepEqual(creds, ['omit']);   // 无第二次调用
});

test('回退不消耗重试预算: 403→include 成功后 attempt 计数不受影响(成功路径)', async () => {
  const f = async (url, init) => (init.credentials === 'include')
    ? new Response(new Uint8Array([9]))
    : new Response(null, { status: 403 });
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  const out = await net.fetchWithRetry('https://x/s', { credentials: 'omit' },
    Object.assign({}, OPTS, { attempts: 1, cookieFallback: true }));  // 仅 1 次预算也允许回退
  assert.deepEqual(Array.from(out), [9]);
});

// ---------- 错误文案模板注入(浏览器页注入本地化, Node 默认中文) ----------

test('setErrTemplates: 注入模板生效且 $1/$2 替换正确, 还原后回到默认', async () => {
  const f = async () => { throw new TypeError('boom'); };
  const net = makeNet({ fetch: f, sleep: recordingSleep([]) });
  try {
    setErrTemplates({ networkError: 'NETERR[$1]@[$2]' });
    await assert.rejects(
      net.fetchWithRetry('https://x/s', {}, Object.assign({}, OPTS, { attempts: 1 })),
      (e) => e.message === 'NETERR[boom]@[https://x/s]' && e.kind === 'network'
    );
  } finally {
    setErrTemplates({ networkError: '网络错误: $1 : $2' });   // 还原默认, 不污染其他测试
  }
  await assert.rejects(
    net.fetchWithRetry('https://x/s', {}, Object.assign({}, OPTS, { attempts: 1 })),
    (e) => e.message.startsWith('网络错误: boom : ')
  );
});
