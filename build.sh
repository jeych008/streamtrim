#!/bin/bash
# StreamTrim — 双浏览器打包 (仓库版)
#   产出: ./m3u8-time-cutter.xpi (Firefox) 与 ./m3u8-time-cutter-chromium.zip (Chrome/Edge)
# 用前先按 VENDORED-BINARIES.md 放回 ffmpeg/core/ffmpeg-core.wasm
set -e
cd "$(dirname "$0")"
FILES="manifest.json background.js content.js browser-polyfill.min.js \
popup.html popup.js m3u8.html m3u8.js hls.min.js mux.js \
icon.png icon-16.png icon-96.png icon-128.png ffmpeg THIRD-PARTY-NOTICES.txt README.md"
rm -f m3u8-time-cutter.xpi m3u8-time-cutter-chromium.zip
zip -r -X m3u8-time-cutter.xpi $FILES -x '*.DS_Store' > /dev/null
rm -rf .chromium-build && mkdir .chromium-build
(cd .chromium-build && cp -R ../$FILES .)
python3 - <<'PYEOF'
import json
p = '.chromium-build/manifest.json'
m = json.load(open(p))
m.pop('browser_specific_settings', None)
m['background'] = {'service_worker': 'background.js'}
json.dump(m, open(p, 'w'), ensure_ascii=False, indent=2)
open(p, 'a').write('\n')
PYEOF
(cd .chromium-build && zip -r -X ../m3u8-time-cutter-chromium.zip . -x '*.DS_Store' > /dev/null)
echo "OK Firefox: m3u8-time-cutter.xpi / Chromium: m3u8-time-cutter-chromium.zip"
