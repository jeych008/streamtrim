#!/bin/bash
# StreamTrim — 双浏览器打包 (仓库版, 唯一构建入口)
#   产物: dist/m3u8-time-cutter-<版本>.xpi (Firefox)
#         dist/m3u8-time-cutter-chromium-<版本>.zip (Chrome/Edge)
#   版本号自动读 manifest.json; 产物文件名强制带版本(规则见 docs/WORKFLOW.md)
# 用前先按 VENDORED-BINARIES.md 放回 ffmpeg/core/ffmpeg-core.wasm
set -e
cd "$(dirname "$0")"
VER=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
FILES="manifest.json background.js content.js browser-polyfill.min.js i18n.js \
popup.html popup.js m3u8.html m3u8.js core.js hls.min.js mux.js _locales \
icon.png icon-16.png icon-96.png icon-128.png ffmpeg THIRD-PARTY-NOTICES.txt README.md"
mkdir -p dist
rm -f "dist/m3u8-time-cutter-$VER.xpi" "dist/m3u8-time-cutter-chromium-$VER.zip"
zip -r -X "dist/m3u8-time-cutter-$VER.xpi" $FILES -x '*.DS_Store' > /dev/null
rm -rf .chromium-build && mkdir .chromium-build
# 注意: cp -R ../$FILES 的 ../ 只拼到展开后的第一个词上, 必须逐个复制
(cd .chromium-build && for f in $FILES; do cp -R "../$f" .; done)
python3 - <<'PYEOF'
import json
p = '.chromium-build/manifest.json'
m = json.load(open(p))
m.pop('browser_specific_settings', None)
m['background'] = {'service_worker': 'background.js'}
json.dump(m, open(p, 'w'), ensure_ascii=False, indent=2)
open(p, 'a').write('\n')
PYEOF
(cd .chromium-build && zip -r -X "../dist/m3u8-time-cutter-chromium-$VER.zip" . -x '*.DS_Store' > /dev/null)
# 打包后立即清掉构建工作目录: 它的 manifest 是 service_worker 版(Chromium 专用),
# 留在源码树里会被误当成"可加载的扩展目录"→ Firefox 临时加载直接报错(已发生一次)
rm -rf .chromium-build
echo "OK v$VER → dist/m3u8-time-cutter-$VER.xpi (Firefox) / dist/m3u8-time-cutter-chromium-$VER.zip (Chromium)"
