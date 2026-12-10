// P0 #2 URL 脱敏 — node 纯函数测试
// 运行: node --test test/core-redact.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { redactUrl } = require('../core.js');

test('query 整体替换(内含 token/签名不外泄)', () => {
  assert.equal(
    redactUrl('https://cdn.example.com/a/b.m3u8?token=SECRET123456&sig=abcd'),
    'https://cdn.example.com/a/b.m3u8?‹已脱敏›');
});

test('无 query 的 URL 保持原样(短路径段)', () => {
  assert.equal(
    redactUrl('https://test-streams.mux.dev/x36xhzz/url_2/ld_7.m3u8'),
    'https://test-streams.mux.dev/x36xhzz/url_2/ld_7.m3u8');
});

test('路径中 32 位 hex token 段被打码, 后续路径保留', () => {
  assert.equal(
    redactUrl('https://h.example.com/0123456789abcdef0123456789abcdef/seg_0.ts'),
    'https://h.example.com/‹token›/seg_0.ts');
});

test('路径中 16 位 base64 样 token 段被打码(边界=16)', () => {
  assert.equal(
    redactUrl('https://h.com/abcdefghij123456/file.ts'),
    'https://h.com/‹token›/file.ts');
});

test('15 位段不打码(边界之下)', () => {
  assert.equal(
    redactUrl('https://h.com/abcdefghij12345/file.ts'),
    'https://h.com/abcdefghij12345/file.ts');
});

test('长文件名(≥16 位)会被打码——有意的过脱敏, host 与结构保留', () => {
  assert.equal(
    redactUrl('https://h.com/193039199_mp4_h264_aac_ld_7.ts'),
    'https://h.com/‹token›.ts');
});

test('非法 URL 与空值', () => {
  assert.equal(redactUrl('not a url'), '(invalid-url)');
  assert.equal(redactUrl(null), '');
  assert.equal(redactUrl(undefined), '');
});

test('末段为长 token(无扩展名)也打码', () => {
  assert.equal(
    redactUrl('https://h.com/keys/0123456789abcdef0123456789abcdef'),
    'https://h.com/keys/‹token›');
});
