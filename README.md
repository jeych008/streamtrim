# StreamTrim 流裁

网页视频，哪段想要，就下哪段。

网页里的视频不是一个文件，是一堆分片。现在，把一切交给 StreamTrim，自动获取、解密、按需分段、解码、拼接，一次搞定，
你只需要点点鼠标。

## 我们要干什么


1. 告别全量下载与本地剪辑，灵活截取多段视频，一键合并，一个插件就能搞定，无需复杂软件。

2. 不必下载整条长视频，自选任意片段一键合并；免去本地软件安装，仅靠插件轻松实现。

## 三步，搞定

点视频上的下载按钮。

直接在进度条上选择你的最爱，选出要的段落。最多可选 32 段。

支持按需分段下载，或是合并为单个视频导出。

## 亮点

**自动嗅探。** 视频播放后，插件自动侦测到视频源。如果存在多个画质版本，支持自主选择。

**拖选时段。** 按需自由选择每一段的起止时间，每个分段用不同的颜色表示。

**并发下载。** 支持 1 到 16 线程下载，速度和资源占用自由选择。

**信息安全。** 在浏览器中完成解析、解密、合并。不收集、上传用户数据，不用第三方服务器。

**多浏览器适配。** 目前支持 Firefox、Chrome、Edge。

## 隐私

所有数据，仅在本地浏览器处理。

| 权限 | 用途 |
|---|---|
| webRequest + `<all_urls>` | 只读监听 m3u8 地址，不拦截和修改 |
| tabs | 取页面标题当文件名 |
| scripting | 侦测到视频后在视频右上角显示下载按钮 |
| downloads | 保存 MP4 |
| storage | 本地保存设置 |

## 合法使用

请注意，请确保保存你有权留存的内容。自己的录制，开放授权的课程，CC 作品，自有回放。
商业 DRM 不支持，也不尝试绕过。第三方组件许可见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。

## 安装

| 浏览器 | 包 | 方式 |
|---|---|---|
| Firefox | `m3u8-time-cutter.xpi` | about:debugging 临时载入，商店过审后直接安装 |
| Chrome / Edge | `m3u8-ext-chromium/` 目录 | 开发者模式 → 加载已解压的扩展程序 |
| Chrome / Edge 分发 | `m3u8-time-cutter-chromium.zip` | 解压后按上行方式加载，上架用同一包 |

Firefox 用事件页，Chromium 用 service worker，差异由打包脚本处理，源码一份。
构建：`bash build.sh`。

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
