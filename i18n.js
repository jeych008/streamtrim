// i18n.js — 界面双语层(全局 STi18n; 浏览器扩展页/内容脚本/harness 通用, Node 不加载)
// 依赖 browser.i18n(Firefox 原生 / Chromium 经 polyfill 透传 / harness 有桩)。
// 键规范: snake_case; 占位符用位置式 $1..$9(messages.json 免声明占位符对象)。

'use strict';

(function (root) {
  const i18n = (root.browser && root.browser.i18n) || (root.chrome && root.chrome.i18n) || null;

  function uiLang() {
    try { return (i18n && i18n.getUILanguage && i18n.getUILanguage()) || 'en-US'; }
    catch (e) { return 'en-US'; }
  }

  function getMessage(name, subs) {
    try {
      const s = i18n && i18n.getMessage ? i18n.getMessage(name, subs || undefined) : '';
      return s == null ? '' : String(s);
    } catch (e) { return ''; }
  }

  // 关键键的内置兜底: 页面隔离世界(注入的 content 脚本)里 browser.i18n 不保证可用,
  // 取不到时不能把 ⟨key⟩ 露给用户。只有页内按钮用到的键需要在这里, 其余走原生。
  const FALLBACK = {
    btn_inpage: ['⬇ 用 M3U8 分段下载', '⬇ Download with M3U8 segments'],
    btn_inpage_title: ['打开 分段下载器', 'Open Segment Downloader']
  };
  function fallbackOf(key) {
    const f = FALLBACK[key];
    if (!f) return '';
    return /^zh\b/i.test(uiLang()) ? f[0] : f[1];
  }

  // t('toast_added_range', 3) → 替换 $1。缺键返回 ⟨key⟩(测试期暴露缺口, 不静默)
  function t(key) {
    const subs = [];
    for (let i = 1; i < arguments.length; i++) subs.push(String(arguments[i]));
    let s = getMessage(key, subs);
    if (!s) s = getMessage(key); // 不带 subs 再试一次(个别实现对 subs 形态挑剔)
    return s || fallbackOf(key) || ('⟨' + key + '⟩');
  }

  // 单复数: num('n_files', 3) → 'n_files'(3 个); n===1 且存在 '<key>_one' 则用它
  function num(key, n) {
    const one = (n === 1) ? getMessage(key + '_one') : '';
    return one || t(key, n);
  }

  const isZh = /^zh\b/i.test(uiLang());
  // 全角标点写死在拼接代码里的问题: 分隔符统一从这里取
  const SEP = {
    list: isZh ? '、' : ', ',   // 列表内并列(文件名/区间列表)
    semi: isZh ? '；' : '; ',   // 句间并列(结果面板注记)
    comma: isZh ? '，' : ', ',  // 前置插入(「,已存入…」)
    colon: isZh ? '：' : ': '   // fail() 前缀连接
  };

  // 静态 DOM 文案: data-i18n → textContent / data-i18n-title → title / data-i18n-placeholder → placeholder
  function applyDom(doc) {
    const d = doc || root.document;
    if (!d || !d.querySelectorAll) return;
    d.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    d.querySelectorAll('[data-i18n-title]').forEach(function (el) {
      el.title = t(el.getAttribute('data-i18n-title'));
    });
    d.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
    });
    if (d.documentElement) d.documentElement.setAttribute('lang', uiLang());
  }

  root.STi18n = { t: t, num: num, uiLang: uiLang, SEP: SEP, applyDom: applyDom };
})(typeof globalThis !== 'undefined' ? globalThis : self);
