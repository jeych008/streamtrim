# StreamTrim — HLS/M3U8 Video Cutter & Downloader

跨浏览器扩展（Firefox / Chrome / Edge）：嗅探网页中的 M3U8 (HLS) 视频流，在预览播放器
的进度条上拖选起止时段（支持多区间），并发下载分片、标准 AES-128 解密、本地无损合并输出 MP4。

## 功能亮点

- **流探测**：自动识别 `.m3u8` 请求，区分多画质主列表与子画质列表，按视频归并条目。
- **时段裁剪**：拖动时间轴手柄选择起止点；最多 32 个独立区间；支持精确时间输入。
- **并发下载**：线程数 1–16 可调，分片进度实时可见。
- **标准解密**：处理 HLS 播放列表定义的 AES-128 普通加密；不支持的加密方式直接拒绝，不做绕过。
- **无损转封装**：优先 mux.js 转封装，失败时 ffmpeg.wasm 归一化兜底；多段 concat 校正时间戳。
- **隐私优先**：无遥测、无统计、无第三方服务器；设置与记录仅存本机。

## 安装

| 浏览器 | 包 | 方式 |
|---|---|---|
| Firefox | `m3u8-time-cutter.xpi` | about:debugging 临时载入；正式使用经 AMO 签名后安装 |
| Chrome / Edge | `m3u8-ext-chromium/` 目录 | chrome://extensions → 开发者模式 → 加载已解压的扩展程序 |
| Chrome / Edge 分发 | `m3u8-time-cutter-chromium.zip` | 解压后按上行方式加载；上架 Chrome Web Store / Edge Add-ons 用同一包 |

两种包共享同一份源码，仅 manifest 的 `background` 与 `browser_specific_settings`
不同（Firefox 用事件页，Chromium 用 service worker）；跨浏览器 API 差异由内置的
webextension-polyfill 垫平。

## 工作原理

- **background.js**：用 `webRequest`（仅观察，不修改请求）嗅探 `.m3u8` 请求，
  自动区分多画质主列表与子画质列表，把每个视频归并为一个条目（含页面标题），
  按用户设置自动显示下载按钮。
- **m3u8.html / m3u8.js**：hls.js 预览播放（走浏览器自身网络栈）；下载引擎
  解析播放列表、按时间轴映射分片、并发下载、WebCrypto AES-128-CBC 解密、
  合并；TS→MP4 优先 mux.js 转封装，失败时用内置 ffmpeg.wasm（-c copy 无损
  重包装并归一化时间戳），多段合并采用"逐段归一化 + concat"链路保证时长正确。
- **不包含**常驻 content script，不向任何第三方服务器发送数据；所有网络请求
  均由用户正在访问的视频派生（播放列表、分片、密钥）。

## 权限说明（最小化）

| 权限 | 用途 |
|---|---|
| webRequest + `<all_urls>` | 观察任意站点的 .m3u8 请求（核心嗅探功能，非阻塞） |
| tabs | 读取侦测到视频的标签页标题，用作默认文件名 |
| scripting | **仅在侦测到视频后**向该页面按需注入下载按钮（未侦测到视频的页面零注入） |
| downloads | 保存下载的视频文件、在下载列表中定位 |
| storage | 本地保存设置与嗅探记录（不上传） |

## 隐私声明

本扩展不收集、不上传任何用户数据；无遥测、无统计、无外部回传。
页面标题与嗅探记录仅保存在本机 `browser.storage.local`。
内容脚本（页面内下载按钮）只在该标签页侦测到 m3u8 视频后才注入，且不读取页面内容。

## 免责声明

请仅下载、保存你本人有权留存的内容（个人录制、开放授权的公开课与教程、CC 许可作品、
自有直播回放等）。你须对所下载内容的合法性及后续使用自行承担全部责任。本扩展不绕过
商业 DRM 或付费墙。第三方组件归属见 `THIRD-PARTY-NOTICES.txt`。

## Screenshot credits

商店截图与宣传图中的视频画面来自 Blender Foundation 的开源电影
*Big Buck Bunny* (© Blender Foundation, www.blender.org, CC-BY 3.0)，
经由 mux.dev 官方 HLS 测试流呈现；另有画面为本地生成的测试图卡。
依据 CC-BY 3.0 使用并署名：https://creativecommons.org/licenses/by/3.0/
