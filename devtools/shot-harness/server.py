#!/usr/bin/env python3
# 截图环境服务器: 合并提供 m3u8-ext 源码目录 + 本 harness 目录;
# 对 .html 响应在 <head> 后注入 mock-browser.js(先于页面所有脚本加载)
import http.server
import os
import socketserver
import urllib.parse

ROOT = os.environ.get('HARNESS_ROOT', '/Users/Jason/Doubao/StreamTrim')
HARNESS = '/Users/Jason/Doubao/StreamTrim/devtools/shot-harness'
PORT = int(os.environ.get('HARNESS_PORT', '8899'))


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # 安静模式

    def resolve(self, path):
        p = urllib.parse.urlparse(path).path
        for base in (HARNESS, ROOT):
            f = os.path.join(base, p.lstrip('/'))
            if os.path.exists(f) and not os.path.isdir(f):
                return f
        return None

    def do_GET(self):
        f = self.resolve(self.path)
        if f and f.endswith('.html'):
            with open(f, encoding='utf-8') as fh:
                text = fh.read()
            inject = '<script src="/mock-browser.js"></script>\n<script src="/i18n.js"></script>'
            if inject not in text:
                text = text.replace('<head>', '<head>\n' + inject, 1)
            body = text.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if f:
            self.path = '/' + os.path.relpath(f, os.path.dirname(f))  # 不用, 走下面
        # 普通文件: 直接按路径服务
        if f:
            import mimetypes
            ctype = mimetypes.guess_type(f)[0] or 'application/octet-stream'
            with open(f, 'rb') as fh:
                data = fh.read()
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_error(404)


class TS(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    with TS(('127.0.0.1', PORT), Handler) as httpd:
        print(f'serving {HARNESS} + {ROOT} on http://127.0.0.1:{PORT}')
        httpd.serve_forever()
