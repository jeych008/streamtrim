// test/parse-m3u8.test.js — m3u8 播放列表解析回归测试
// m3u8.js 是浏览器脚本(顶层有 DOM), 无法 require; 这里按函数名抽取纯解析段在 vm 中执行,
// 测的是仓库里的真实源码, 不是复刻实现。

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'm3u8.js'), 'utf8');

function grab(name) {
  const re = new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}', 'm');
  const m = SRC.match(re);
  if (!m) throw new Error('未在 m3u8.js 中找到函数 ' + name);
  return m[0];
}

function ctx() {
  const c = { URL };
  vm.createContext(c);
  vm.runInContext(
    [grab('absUrl'), grab('parseAttrs'), grab('parseMedia'), grab('parseMaster')].join('\n'),
    c
  );
  return c;
}

function parse(text, base) {
  const c = ctx();
  return vm.runInContext(
    'parseMedia(' + JSON.stringify(text) + ',' + JSON.stringify(base) + ')',
    c
  );
}

const BASE = 'https://site.example/20261213/abc/index.m3u8';

test('#EXT-X-KEY 的绝对 URI 不被冒号截断', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example/20261213/abc/key_v1",IV=0x00000000000000000000000000000000',
    '#EXTINF:10.000000,',
    'https://cdn.example/20261213/abc/seg_00000.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const r = parse(text, BASE);
  assert.strictEqual(r.segs.length, 1);
  assert.strictEqual(r.segs[0].key.METHOD, 'AES-128');
  assert.strictEqual(r.segs[0].key.URI, 'https://cdn.example/20261213/abc/key_v1');
  assert.strictEqual(r.segs[0].key.IV, '0x00000000000000000000000000000000');
});

test('#EXT-X-MAP 的绝对 URI 不被冒号截断', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-MAP:URI="https://cdn.example/init.mp4",BYTERANGE="720@0"',
    '#EXTINF:4.0,',
    'https://cdn.example/seg_00000.m4s',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const r = parse(text, BASE);
  assert.strictEqual(r.segs[0].map.URI, 'https://cdn.example/init.mp4');
  assert.strictEqual(r.segs[0].map.BYTERANGE, '720@0');
});

test('相对路径分片按基础 URL 解析', () => {
  const text = [
    '#EXTM3U',
    '#EXTINF:5.0,',
    'seg_00000.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const r = parse(text, BASE);
  assert.strictEqual(r.segs[0].url, 'https://site.example/20261213/abc/seg_00000.ts');
});

test('EXTINF 时长 / 媒体序列 / 字节范围', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-MEDIA-SEQUENCE:7',
    '#EXT-X-BYTERANGE:1024@0',
    '#EXTINF:6.5,',
    'seg.ts',
    '#EXT-X-ENDLIST'
  ].join('\n');
  const r = parse(text, BASE);
  assert.strictEqual(r.segs[0].dur, 6.5);
  assert.strictEqual(r.segs[0].br, '1024@0');
  assert.strictEqual(r.segs[0].seq, 7);
  assert.strictEqual(r.endlist, true);
});

test('master 列表变体地址解析（含分辨率带宽属性）', () => {
  const c = ctx();
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
    'v720/index.m3u8',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="https://cdn.example/iframe.m3u8"'
  ].join('\n');
  const r = vm.runInContext(
    'parseMaster(' + JSON.stringify(text) + ',' + JSON.stringify(BASE) + ')',
    c
  );
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].url, 'https://site.example/20261213/abc/v720/index.m3u8');
  assert.strictEqual(r[0].attrs.RESOLUTION, '1280x720');
});
