// test/content-label.test.js — 页内按钮文案取值优先级回归
// 背景: 1.10.1 在真实网页里按钮显示 ⟨btn_inpage⟩(页面隔离世界的 i18n 取不到值)。
// 期望优先级: 后台注入的 __ST_LABELS → STi18n(有效值) → 硬编码兜底。

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');

// 用最小 DOM 桩跑 content.js, 返回被挂到 documentElement 上的按钮元素
function run({ labels, sti18n } = {}) {
  const appended = [];
  const el = () => ({ style: {}, className: '', textContent: '', title: '',
    addEventListener() {}, setAttribute() {} });
  const doc = {
    head: { appendChild() {} },
    documentElement: { appendChild: (n) => appended.push(n) },
    createElement: el,
    querySelectorAll: () => [],
    contains: () => false
  };
  let onMsg = null;
  const c = {
    document: doc,
    window: { innerWidth: 1200, innerHeight: 800, addEventListener() {} },
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    browser: {
      runtime: {
        onMessage: { addListener: (fn) => { onMsg = fn; } },
        sendMessage: () => Promise.resolve({})
      }
    }
  };
  if (labels) c.__ST_LABELS = labels;
  if (sti18n) c.STi18n = sti18n;
  c.self = c;
  vm.createContext(c);
  vm.runInContext(SRC, c);
  assert.ok(onMsg, 'content.js 应注册 runtime.onMessage 监听');
  onMsg({ type: 'm3u8-found', item: { url: 'https://x/y.m3u8' } });
  assert.strictEqual(appended.length, 1, '应创建并挂载一个按钮');
  return appended[0];
}

test('有后台注入的文案时优先使用', () => {
  const btn = run({
    labels: { btn: '⬇ 用 M3U8 分段下载', title: '打开 分段下载器' },
    sti18n: { t: () => '⟨btn_inpage⟩', num: () => '', SEP: {} }
  });
  assert.strictEqual(btn.textContent, '⬇ 用 M3U8 分段下载');
  assert.strictEqual(btn.title, '打开 分段下载器');
});

test('无注入文案、STi18n 缺键时回退硬编码而不是暴露 ⟨key⟩', () => {
  const btn = run({ sti18n: { t: (k) => '⟨' + k + '⟩', num: () => '', SEP: {} } });
  assert.ok(!btn.textContent.includes('⟨'), '不应把缺键标记显示给用户');
  assert.strictEqual(btn.textContent, '⬇ 用 M3U8 分段下载');
});

test('STi18n 取到有效文案时使用本地化值', () => {
  const btn = run({
    sti18n: { t: (k) => (k === 'btn_inpage' ? '⬇ Download with M3U8 segments' : 'Open Segment Downloader'), num: () => '', SEP: {} }
  });
  assert.strictEqual(btn.textContent, '⬇ Download with M3U8 segments');
  assert.strictEqual(btn.title, 'Open Segment Downloader');
});
