// test/global-root.test.js — 模块全局挂载点回归
// 背景: i18n.js / core.js 原来用 `typeof self !== 'undefined' ? self : globalThis` 取根。
// 在 Firefox 的 content script 里 self === 页面 window 而 globalThis 是脚本 sandbox,
// 扩展 API 只挂在 globalThis 上 —— 取 self 会拿不到 browser, i18n 静默失效。
// 用 `self` 与 `globalThis` 不是一个对象的 vm 上下文精确复现该差异。

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const I18N = fs.readFileSync(path.join(__dirname, '..', 'i18n.js'), 'utf8');
const CORE = fs.readFileSync(path.join(__dirname, '..', 'core.js'), 'utf8');

// 构造 Firefox content script 的形态: self 指向"页面 window"(无扩展 API)
function firefoxLikeContext(extra) {
  const pageWindow = { notAnExtensionApi: true };
  const c = Object.assign({
    browser: {
      i18n: {
        getMessage: (k) => (k === 'btn_inpage' ? 'ZH-LABEL' : ''),
        getUILanguage: () => 'zh-CN'
      }
    }
  }, extra || {});
  c.self = pageWindow;
  c.window = pageWindow;
  vm.createContext(c);
  return { ctx: c, pageWindow };
}

test('i18n.js 挂在 globalThis 而不是页面 window 上', () => {
  const { ctx, pageWindow } = firefoxLikeContext();
  vm.runInContext(I18N, ctx);
  assert.ok(ctx.STi18n, 'STi18n 应挂在 globalThis 上');
  assert.strictEqual(pageWindow.STi18n, undefined, '不得把 STi18n 泄漏到页面 window');
});

test('self 上没有扩展 API 时 i18n 仍能取到文案', () => {
  const { ctx } = firefoxLikeContext();
  vm.runInContext(I18N, ctx);
  assert.strictEqual(ctx.STi18n.t('btn_inpage'), 'ZH-LABEL');
  assert.strictEqual(ctx.STi18n.uiLang(), 'zh-CN');
});

test('core.js 同样挂在 globalThis 上', () => {
  const { ctx, pageWindow } = firefoxLikeContext();
  vm.runInContext(CORE, ctx);
  assert.ok(ctx.STCore, 'STCore 应挂在 globalThis 上');
  assert.strictEqual(pageWindow.STCore, undefined, '不得把 STCore 泄漏到页面 window');
  assert.strictEqual(typeof ctx.STCore.redactUrl, 'function');
});
