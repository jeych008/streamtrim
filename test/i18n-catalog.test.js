// i18n 目录完整性 — 三目录键集合/占位符/manifest 引用一致(约束: 改文案必须双语同步)
// 运行: node --test test/i18n-catalog.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LOCALES = ['en-US', 'zh-CN', 'zh'];

function load(lang) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', lang, 'messages.json'), 'utf8'));
}

function placeholders(msg) {
  return (String(msg).match(/\$\d+/g) || []).sort();
}

test('三目录均可解析, 每条 message 非空字符串', () => {
  for (const lang of LOCALES) {
    const cat = load(lang);
    const keys = Object.keys(cat);
    assert.ok(keys.length > 0, lang + ' 目录非空');
    for (const k of keys) {
      assert.equal(typeof cat[k].message, 'string', lang + '/' + k + ' 缺 message');
      assert.ok(cat[k].message.length > 0, lang + '/' + k + ' message 为空');
    }
  }
});

test('zh 目录是 zh-CN 的深拷贝(zh-TW/zh-HK 兜底)', () => {
  assert.deepEqual(load('zh'), load('zh-CN'));
});

test('en-US 与 zh-CN 键集合一致(改文案必须双语同步)', () => {
  const en = Object.keys(load('en-US')).sort();
  const zh = Object.keys(load('zh-CN')).sort();
  assert.deepEqual(en, zh, '键差异: ' + JSON.stringify({
    onlyEn: en.filter((k) => !zh.includes(k)),
    onlyZh: zh.filter((k) => !en.includes(k))
  }));
});

test('占位符 $N 两语言逐键一致', () => {
  const en = load('en-US'), zh = load('zh-CN');
  for (const k of Object.keys(en)) {
    assert.deepEqual(placeholders(en[k].message), placeholders(zh[k].message), '占位符差异: ' + k);
  }
});

test('manifest __MSG_*__ 引用的键在所有目录存在', () => {
  const mf = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  const refs = [...new Set((mf.match(/__MSG_([A-Za-z0-9_]+)__/g) || [])
    .map((s) => s.slice(6, -2)))];
  assert.ok(refs.length > 0, 'manifest 至少引用一个 __MSG_ 键');
  for (const lang of LOCALES) {
    const cat = load(lang);
    for (const r of refs) {
      assert.ok(cat[r] && cat[r].message, lang + ' 缺 manifest 引用键 ' + r);
    }
  }
});

test('manifest 声明的 default_locale 目录存在', () => {
  const mf = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const dl = mf.default_locale;
  assert.ok(dl, '有 _locales 时 default_locale 必填');
  assert.ok(fs.existsSync(path.join(ROOT, '_locales', dl, 'messages.json')), 'default_locale 目录缺 messages.json');
});

test('HTML data-i18n* 标注的键在目录中存在(标注漏配即报)', () => {
  const pages = ['m3u8.html', 'popup.html'];
  const cat = load('en-US');
  const missing = [];
  for (const p of pages) {
    const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
    const attrs = html.match(/data-i18n(?:-title|-placeholder)?="([^"]+)"/g) || [];
    for (const a of attrs) {
      const key = a.replace(/^data-i18n(?:-title|-placeholder)?="/, '').replace(/"$/, '');
      if (!cat[key]) missing.push(p + ' → ' + key);
    }
  }
  assert.deepEqual(missing, [], 'HTML 标注键未配目录: ' + missing.join(', '));
});
