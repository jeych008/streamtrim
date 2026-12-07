# 二进制与发行产物说明 (供 AMO 源码审查)

本源码包与构建产物唯一不同的是: `ffmpeg/core/ffmpeg-core.wasm` (32MB)
因体积原因未随源码包分发, 为上游官方 npm 发行版原样收录, 未做任何修改。

构建时将其放回 `ffmpeg/core/` 即可 (其余全部文件已包含, 无需再下载):

| 文件 | 来源 (官方 npm 发行版, 原样收录) |
|---|---|
| ffmpeg/core/ffmpeg-core.wasm | https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm |
| ffmpeg/core/ffmpeg-core.js  | https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js |
| ffmpeg/ffmpeg.js, ffmpeg/814.ffmpeg.js | @ffmpeg/ffmpeg@0.12.10 UMD 官方发行版 (已含) |
| hls.min.js | hls.js 1.7.4 官方发行版 (已含) |
| mux.js | mux.js 7.0.3 官方发行版 (已含) |
| browser-polyfill.min.js | webextension-polyfill 0.12.0 官方发行版 (已含) |

复现构建: `bash build.sh` → 产出 m3u8-time-cutter.xpi (Firefox) 与
m3u8-time-cutter-chromium.zip (Chrome/Edge)。
自身代码 (background.js / content.js / m3u8.js / popup.js / m3u8.html / popup.html)
均为未压缩手写源码, 直接可读。
