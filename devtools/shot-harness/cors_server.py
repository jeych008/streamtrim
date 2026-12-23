#!/usr/bin/env python3
# 提交辅助: CORS 开放的静态服务器 (给 partner.microsoft.com 页面内 fetch 用)
import http.server
import os
import socketserver
import urllib.parse

DIRS = ['/Users/Jason/Doubao/StreamTrim/store-assets', '/Users/Jason/Doubao/StreamTrim']
PORT = 8890


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        p = urllib.parse.urlparse(self.path).path
        for base in DIRS:
            f = os.path.join(base, p.lstrip('/'))
            if os.path.isfile(f):
                import mimetypes
                ctype = mimetypes.guess_type(f)[0] or 'application/octet-stream'
                with open(f, 'rb') as fh:
                    data = fh.read()
                self.send_response(200)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                self.wfile.write(data)
                return
        self.send_response(404)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()


class TS(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


if __name__ == '__main__':
    with TS(('127.0.0.1', PORT), Handler) as httpd:
        print(f'CORS server on {PORT}')
        httpd.serve_forever()
