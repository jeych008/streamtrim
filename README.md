# StreamTrim

[English](README.en-US.md) | 中文

StreamTrim支持自主选择较长视频的单个或者多个片段，自动获取视频源地址、按需分段、解码、拼接，下载一次完成。
你只需要拖动进度条，选择你喜欢的片段。

## 三步完成

StreamTrim侦测到当前网页上的视频后，会在视频播放区域右上角显示下载按钮，点击下载弹出下载页面。

直接在进度条上选择想要下载的片段（最多可选 32 段）

点击分段下载，或是合并为单个视频下载。

## 亮点

**自动嗅探。** 视频播放后，插件自动侦测到视频源。如果存在多个画质版本，支持自主选择。

**拖选时段。** 按需自由选择每一段的起止时间，每个分段用不同的颜色表示。

**并发下载。** 支持 1 到 16 线程下载，速度和资源占用自由选择。

**可控下载。** 下载可暂停、停止、断点续传；出错时定位到分片与原因，一键复制脱敏诊断信息。

**信息安全。** 在浏览器中完成解析、解密、合并。不收集、上传用户数据，不用第三方服务器。

**多浏览器适配。** Firefox、Edge 已上架商店，Chrome 商店上架准备中；三者共用一份源码。

## 隐私

所有数据，仅在本地浏览器处理。

| 权限 | 用途 |
|---|---|
| webRequest + `<all_urls>` | 只读监听 m3u8 地址，不拦截和修改 |
| tabs | 取页面标题当文件名 |
| scripting | 侦测到视频后在视频右上角显示下载按钮 |
| downloads | 保存 MP4 |
| storage | 本地保存设置 |

## 合法使用与安全边界

请注意，请确保保存你有权留存的内容。例如开放授权的课程，CC 作品，自有回放等。
加密方面，仅支持 HLS 播放列表定义的 AES-128 标准分片加密（浏览器内解密）；不支持 Widevine / FairPlay / PlayReady 等商业 DRM，也不会尝试绕过。
第三方组件许可见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。

## 安装

| 浏览器 | 包 | 方式 |
|---|---|---|
| Firefox | [AMO 商店页](https://addons.mozilla.org/firefox/addon/streamtrim/) | 一键添加 |
| Edge | [Edge 加载项商店](https://microsoftedge.microsoft.com/addons/detail/streamtrim-hlsm3u8-cutt/jnplifcoklefgdkflncldbkblcofednf) | 一键添加 |
| Firefox（本地） | `dist/m3u8-time-cutter-<版本>.xpi` | about:debugging 临时载入 |
| Chrome / Edge（本地） | `dist/m3u8-time-cutter-chromium-<版本>.zip` | 解包后「加载已解压的扩展程序」 |

Firefox 用事件页，Chromium 用 service worker，差异由打包脚本处理，源码一份。
构建：`bash build.sh`（产物按版本号命名，统一存放于 `dist/`）。

## 技术说明

background.js 用 webRequest（只观察）嗅探 m3u8，区分主列表与子列表，按视频归并条目。
m3u8.js 做时间到分片的映射、并发下载、WebCrypto AES-128 解密。
TS 转 MP4 先走 mux.js，不行再用内置 ffmpeg.wasm 归一化时间戳，多段合并采用逐段归一化加 concat。
不含常驻 content script，所有请求派生自你正在看的视频。

## Screenshot credits

商店截图中的视频画面来自 Blender Foundation 的开源电影
*Big Buck Bunny* (© Blender Foundation, www.blender.org, CC-BY 3.0)，
经 mux.dev 官方 HLS 测试流呈现；另有画面为本地生成的测试图卡。
依据 CC-BY 3.0 使用并署名：https://creativecommons.org/licenses/by/3.0/
