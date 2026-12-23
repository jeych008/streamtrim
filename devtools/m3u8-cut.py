#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
m3u8-cut — 按时间范围截取下载 M3U8(HLS) 视频

用法:
  python3 m3u8-cut.py <m3u8地址或本地.m3u8文件> --start 1:30 --end 3:00 -o 片段名
  python3 m3u8-cut.py <m3u8地址> --list          # 查看画质/时长信息

时间格式:  秒数(90) / 分:秒(1:30) / 时:分:秒(0:01:30.5)
--end 省略 = 截到结尾;  --start 0 = 从头开始

特性:
  · 时间 → 分片换算(基于 #EXTINF 累计时间轴)
  · AES-128 加密流自动解密(调用系统 openssl)
  · fMP4 流(init 分片 + .m4s)直接合并为 .mp4
  · 多线程下载;  自动路由(先直连,失败转本机代理 127.0.0.1:7897)
  · --referer 支持防盗链站点

依赖: 仅 Python 标准库 + 系统 openssl;  ffmpeg 可选(装了可把 .ts 转封装为 .mp4)
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
DEFAULT_PROXY = "http://127.0.0.1:7897"


# ---------- 基础工具 ----------

def parse_time(s):
    """'90' / '1:30' / '0:01:30.5' → 秒(float)"""
    s = s.strip()
    if not re.fullmatch(r'[\d:.]+', s):
        raise ValueError("时间格式应为 秒 / 分:秒 / 时:分:秒, 例如 90 或 1:30 或 0:01:30.5")
    parts = [float(p) for p in s.split(':')]
    if len(parts) > 3 or any(p < 0 for p in parts):
        raise ValueError("时间格式不合法: %r" % s)
    while len(parts) < 3:
        parts.insert(0, 0.0)
    h, m, sec = parts
    return h * 3600 + m * 60 + sec


def fmt_time(t):
    h = int(t // 3600)
    m = int(t % 3600 // 60)
    s = t % 60
    return "%02d:%02d:%06.3f" % (h, m, s)


def fmt_size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return "%.1f %s" % (n, unit)
        n /= 1024.0


def parse_attrs(line):
    """'#EXT-X-KEY:METHOD=AES-128,URI="k",IV=0x..' → {'METHOD':..,'URI':..}"""
    body = line.split(':', 1)[1] if ':' in line else ''
    attrs = {}
    for m in re.finditer(r'([A-Za-z0-9-]+)=("(?:[^"\\]|\\.)*"|[^,]*)', body):
        k, v = m.group(1), m.group(2)
        if v.startswith('"'):
            v = v[1:-1]
        attrs[k] = v
    return attrs


# ---------- 下载器(直连/代理自动切换) ----------

class Fetcher:
    def __init__(self, mode, proxy, headers):
        self.mode = mode          # 'direct' | 'proxy' | 'auto'
        self.proxy = proxy
        self.headers = headers    # 额外头,如 Referer
        self.route = None         # 一旦确定走哪条路,后续优先用它
        self._openers = {}

    def _opener(self, route):
        if route not in self._openers:
            if route == 'proxy':
                handler = urllib.request.ProxyHandler(
                    {'http': self.proxy, 'https': self.proxy})
            else:
                # 空字典 = 显式直连,忽略环境变量里的代理设置
                handler = urllib.request.ProxyHandler({})
            self._openers[route] = urllib.request.build_opener(handler)
        return self._openers[route]

    def get(self, url, timeout=30, rng=None):
        if self.route:
            routes = [self.route]
            if self.mode == 'auto':
                routes.append('proxy' if self.route == 'direct' else 'direct')
        elif self.mode == 'auto':
            routes = ['direct', 'proxy']
        else:
            routes = [self.mode]

        last = None
        for r in routes:
            for _ in range(2):  # 每条路重试一次
                try:
                    h = dict(self.headers)
                    h['User-Agent'] = UA
                    h['Accept'] = '*/*'
                    if rng:
                        h['Range'] = rng
                    req = urllib.request.Request(url, headers=h)
                    with self._opener(r).open(req, timeout=timeout) as resp:
                        data = resp.read()
                    self.route = r
                    return data
                except Exception as e:
                    last = e
                    time.sleep(0.4)
        raise RuntimeError("下载失败 %s\n  原因: %s" % (url, last))


# ---------- 播放列表解析 ----------

def load_text(src, fetcher):
    """返回 (播放列表文本, 基准URL)"""
    if os.path.exists(src):
        with open(src, 'r', encoding='utf-8', errors='replace') as f:
            return f.read(), 'file://' + os.path.abspath(src)
    data = fetcher.get(src, timeout=20)
    return data.decode('utf-8', errors='replace'), src


def parse_master(text, base):
    """母列表 → [(url, 属性dict), ...]"""
    variants = []
    pending = None
    for line in (l.strip() for l in text.splitlines()):
        if not line:
            continue
        if line.startswith('#EXT-X-STREAM-INF:'):
            pending = parse_attrs(line)
        elif pending is not None and not line.startswith('#'):
            variants.append((urllib.parse.urljoin(base, line), pending))
            pending = None
    return variants


def parse_media(text, base):
    """媒体列表 → 分片信息"""
    segs = []
    media_seq = 0
    endlist = False
    cur_key = None
    cur_map = None
    cur_br = None
    inf = None
    for line in (l.strip() for l in text.splitlines()):
        if not line or line.startswith('#EXTM3U'):
            continue
        if line.startswith('#EXT-X-MEDIA-SEQUENCE:'):
            media_seq = int(line.split(':', 1)[1].strip())
        elif line.startswith('#EXT-X-ENDLIST'):
            endlist = True
        elif line.startswith('#EXT-X-KEY:'):
            a = parse_attrs(line)
            cur_key = None if a.get('METHOD', 'NONE') == 'NONE' else a
        elif line.startswith('#EXT-X-MAP:'):
            cur_map = parse_attrs(line)
        elif line.startswith('#EXT-X-BYTERANGE:'):
            cur_br = line.split(':', 1)[1].strip()
        elif line.startswith('#EXTINF:'):
            try:
                inf = float(line.split(':', 1)[1].split(',')[0])
            except ValueError:
                inf = 0.0
        elif not line.startswith('#'):
            segs.append({
                'url': urllib.parse.urljoin(base, line),
                'duration': inf if inf is not None else 0.0,
                'key': cur_key,
                'map': cur_map,
                'br': cur_br,
            })
            inf = None
            cur_br = None
    for i, s in enumerate(segs):
        s['seq'] = media_seq + i
    return {'segs': segs, 'endlist': endlist, 'media_seq': media_seq}


def select_by_time(segs, start, end):
    """时间轴累计 → 命中 [start, end) 的分片; 返回 (选中列表, 总时长)"""
    chosen = []
    t = 0.0
    for seg in segs:
        s0, s1 = t, t + seg['duration']
        if s1 > start + 1e-9 and s0 < end - 1e-9:
            seg['t0'], seg['t1'] = s0, s1
            chosen.append(seg)
        t = s1
    return chosen, t


def resolve_key_iv(seg):
    key = seg['key']
    iv = key.get('IV')
    if iv:
        iv = iv.lower().replace('0x', '').rjust(32, '0')
    else:
        # 无显式 IV 时,按规范用分片序号的 16 字节大端表示
        iv = '%032x' % seg['seq']
    return iv


def resolve_byteranges(chosen):
    """把 '#EXT-X-BYTERANGE:n[@o]' 变成每个分片的 Range 头(处理偏移续接)"""
    offsets = {}
    for seg in chosen:
        if not seg['br']:
            seg['range'] = None
            continue
        m = re.fullmatch(r'(\d+)(?:@(\d+))?', seg['br'])
        if not m:
            seg['range'] = None
            continue
        n = int(m.group(1))
        o = m.group(2)
        if o is None:
            o = offsets.get(seg['url'], 0)
        else:
            o = int(o)
        offsets[seg['url']] = o + n
        seg['range'] = 'bytes=%d-%d' % (o, o + n - 1)


# ---------- 下载与合成 ----------

def download_segments(items, fetcher, workers, label):
    """items: [(url, range, 输出路径)] — 多线程下载,保持顺序"""
    def job(it):
        url, rng, path = it
        data = fetcher.get(url, rng=rng)
        with open(path, 'wb') as f:
            f.write(data)
        return len(data)

    done = 0
    total_bytes = 0
    n = len(items)
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for size in ex.map(job, items):
            done += 1
            total_bytes += size
            sys.stdout.write('\r  %s %d/%d (%s)' % (label, done, n, fmt_size(total_bytes)))
            sys.stdout.flush()
    sys.stdout.write('\n')
    return total_bytes


def aes_decrypt_file(path, key_hex, iv_hex):
    """用系统 openssl 做 AES-128-CBC 解密(原地替换); 兼容无填充流"""
    with open(path, 'rb') as f:
        data = f.read()
    p = subprocess.run(
        ['openssl', 'enc', '-d', '-aes-128-cbc', '-K', key_hex, '-iv', iv_hex],
        input=data, capture_output=True)
    if p.returncode != 0 or not p.stdout:
        # 个别流不按 PKCS7 填充 → 用 -nopad 原样解密(要求长度为16倍数)
        p = subprocess.run(
            ['openssl', 'enc', '-d', '-aes-128-cbc', '-nopad',
             '-K', key_hex, '-iv', iv_hex],
            input=data, capture_output=True)
    if p.returncode != 0 or not p.stdout:
        raise RuntimeError("AES 解密失败(分片 %s): %s"
                           % (path, p.stderr.decode(errors='replace')[:150]))
    with open(path, 'wb') as f:
        f.write(p.stdout)


def pick_variant(variants, args):
    if args.variant is not None:
        if not (1 <= args.variant <= len(variants)):
            raise SystemExit('错误: --variant 超出范围(共 %d 个画质)' % len(variants))
        return variants[args.variant - 1]
    # 默认: 分辨率最大 → 其次带宽最大
    def score(v):
        a = v[1]
        res = a.get('RESOLUTION', '')
        m = re.fullmatch(r'(\d+)x(\d+)', res) if res else None
        area = int(m.group(1)) * int(m.group(2)) if m else 0
        bw = int(a.get('BANDWIDTH', '0') or 0)
        return (area, bw)
    return max(variants, key=score)


def describe_media(media, chosen_note=None):
    segs = media['segs']
    total = sum(s['duration'] for s in segs)
    has_aes = any(s['key'] for s in segs)
    has_map = any(s['map'] for s in segs)
    print('  分片数: %d, 总时长: %s' % (len(segs), fmt_time(total)))
    print('  格式: %s, 加密: %s, 结束标记: %s'
          % ('fMP4' if has_map else 'TS',
             'AES-128' if has_aes else '无',
             '有(VOD)' if media['endlist'] else '无(直播流,截取结果可能不完整)'))
    if chosen_note:
        print(chosen_note)


# ---------- 主流程 ----------

def main():
    ap = argparse.ArgumentParser(
        prog='m3u8-cut', description='按时间范围截取下载 M3U8 视频',
        formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    ap.add_argument('src', help='M3U8 地址(或本地 .m3u8 文件路径)')
    ap.add_argument('--start', default='0', help='起始时间, 如 1:30 (默认 0)')
    ap.add_argument('--end', default=None, help='结束时间, 省略=到结尾')
    ap.add_argument('-o', '--output', default=None, help='输出文件名前缀(扩展名自动)')
    ap.add_argument('--variant', type=int, default=None, metavar='N',
                    help='多画质时选第 N 个(1 起, --list 可看编号; 默认最高画质)')
    ap.add_argument('--list', action='store_true', help='只查看信息,不下载')
    ap.add_argument('--proxy', default='auto',
                    help='auto(默认:直连失败转代理) / direct / proxy / 自定义地址')
    ap.add_argument('--referer', default=None, help='防盗链 Referer 头')
    ap.add_argument('--workers', type=int, default=6, help='并发下载数(默认 6)')
    ap.add_argument('--keep', action='store_true', help='保留临时分片文件')
    args = ap.parse_args()

    start = parse_time(args.start)
    end = parse_time(args.end) if args.end else float('inf')
    if end <= start:
        raise SystemExit('错误: --end 必须大于 --start')

    proxy = DEFAULT_PROXY if args.proxy in ('auto', 'proxy') else args.proxy
    mode = 'auto' if args.proxy == 'auto' else args.proxy
    headers = {'Referer': args.referer} if args.referer else {}
    fetcher = Fetcher(mode, proxy, headers)

    print('▶ 读取播放列表…')
    text, base = load_text(args.src, fetcher)

    # 母列表 → 选画质 → 读子列表
    depth = 0
    while '#EXT-X-STREAM-INF' in text:
        variants = parse_master(text, base)
        if not variants:
            raise SystemExit('错误: 母列表里没有可选画质')
        if args.list:
            print('母播放列表, %d 个画质:' % len(variants))
            for i, (u, a) in enumerate(variants, 1):
                print('  %d. %s 带宽:%s %s'
                      % (i, a.get('RESOLUTION', '?'), a.get('BANDWIDTH', '?'),
                         '(选中)' if pick_variant(variants, args) == (u, a) else ''))
            u, a = pick_variant(variants, args)
            text, base = load_text(u, fetcher)
            if '#EXT-X-STREAM-INF' in text:
                print('  (选中画质仍是嵌套列表,略过)')
                return
            media = parse_media(text, base)
            print('选中画质信息:')
            describe_media(media)
            return
        u, a = pick_variant(variants, args)
        print('  多画质播放列表: %d 个, 选中 %s(带宽 %s)'
              % (len(variants), a.get('RESOLUTION', ''), a.get('BANDWIDTH', '')))
        text, base = load_text(u, fetcher)
        depth += 1
        if depth > 3:
            raise SystemExit('错误: 播放列表嵌套过深')

    media = parse_media(text, base)
    if not media['segs']:
        raise SystemExit('错误: 播放列表里没有分片(可能是纯音频列表或解析失败)')

    for s in media['segs']:
        if s['key'] and s['key'].get('METHOD') not in (None, 'AES-128'):
            raise SystemExit('错误: 加密方式 %s 暂不支持(仅支持 AES-128)'
                             % s['key'].get('METHOD'))

    if args.list:
        describe_media(media)
        return

    chosen, total_dur = select_by_time(media['segs'], start, end)
    if not chosen:
        raise SystemExit('错误: 时间范围 [%s, %s] 内没有分片(总时长 %s)'
                         % (fmt_time(start),
                            fmt_time(end) if end != float('inf') else '结尾',
                            fmt_time(total_dur)))
    resolve_byteranges(chosen)

    cov = (chosen[0]['t0'], chosen[-1]['t1'])
    print('▶ 时间轴换算: 请求 [%s → %s], 实际命中分片 [%s → %s], 共 %d/%d 片'
          % (fmt_time(start),
             fmt_time(end) if end != float('inf') else fmt_time(total_dur),
             fmt_time(cov[0]), fmt_time(cov[1]), len(chosen), len(media['segs'])))

    is_fmp4 = any(s['map'] for s in chosen) or \
        all(re.search(r'\.(m4s|mp4)(\?|$)', s['url']) for s in chosen)
    has_aes = any(s['key'] for s in chosen)

    workdir = tempfile.mkdtemp(prefix='m3u8cut-')
    try:
        # init 分片(fMP4), 注意 MAP 自身可能带 BYTERANGE
        init_data = None
        if chosen[0].get('map'):
            map_uri = urllib.parse.urljoin(base, chosen[0]['map'].get('URI', ''))
            map_rng = None
            mbr = chosen[0]['map'].get('BYTERANGE')
            if mbr:
                m = re.fullmatch(r'(\d+)(?:@(\d+))?', mbr)
                if m:
                    n = int(m.group(1))
                    o = int(m.group(2)) if m.group(2) else 0
                    map_rng = 'bytes=%d-%d' % (o, o + n - 1)
            print('▶ 下载 init 分片%s…' % ('(字节范围 %s)' % mbr if mbr else ''))
            init_data = fetcher.get(map_uri, rng=map_rng)

        # 分片下载
        items = []
        for i, seg in enumerate(chosen):
            items.append((seg['url'], seg['range'],
                          os.path.join(workdir, 'seg_%05d.bin' % i)))
        print('▶ 下载分片(%s)…' % ('加密流' if has_aes else '明文流'))
        download_segments(items, fetcher, args.workers, '分片')

        # 解密(支持中途换钥: 按密钥URI缓存)
        if has_aes:
            print('▶ AES-128 解密…')
            key_cache = {}
            for i, seg in enumerate(chosen):
                if not seg['key']:
                    continue
                key_uri = urllib.parse.urljoin(base, seg['key'].get('URI', ''))
                if key_uri not in key_cache:
                    key_cache[key_uri] = fetcher.get(key_uri).hex()
                aes_decrypt_file(os.path.join(workdir, 'seg_%05d.bin' % i),
                                 key_cache[key_uri], resolve_key_iv(seg))

        # 合并
        ext = '.mp4' if is_fmp4 else '.ts'
        default_name = 'm3u8cut_%s-%s%s' % (
            args.start.replace(':', 'm'),
            (args.end or 'end').replace(':', 'm'), ext)
        out = args.output if args.output else default_name
        if not out.endswith(ext):
            out += ext
        print('▶ 合并 → %s' % out)
        with open(out, 'wb') as fout:
            if init_data:
                fout.write(init_data)
            for i in range(len(chosen)):
                with open(os.path.join(workdir, 'seg_%05d.bin' % i), 'rb') as f:
                    shutil.copyfileobj(f, fout, 1024 * 1024)

        size = os.path.getsize(out)
        print('✓ 完成: %s (%s), 片段实际时长约 %s'
              % (out, fmt_size(size), fmt_time(cov[1] - cov[0])))
        if ext == '.ts':
            print('  提示: TS 格式可直接播放(VLC/IINA); 装了 ffmpeg 可转 MP4:'
                  '\n     ffmpeg -i "%s" -c copy -movflags +faststart "%s.mp4"' % (out, out[:-3]))
    finally:
        if args.keep:
            print('  临时分片保留在: %s' % workdir)
        else:
            shutil.rmtree(workdir, ignore_errors=True)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        sys.exit('\n(已中断)')
