# StreamTrim 流裁

网页视频，哪段想要，就下哪段。

网页里的视频不是一个文件，是一堆分片。StreamTrim 负责抓齐、解密、拼好，
你只管拖进度条。

## 通常的麻烦

想存下视频，右键另存，拿到的是几 KB 的播放列表。

两小时的公开课，只想要十分钟，却得先下满两小时，再用剪辑软件等一遍。

命令行工具能搞定，先装环境。在线解析站能搞定，把链接交出去。

## 三步，搞定

点视频上的下载按钮。

拖进度条，选出要的段落。一段不够，再加。最多 32 段。

等它跑完。MP4 已在下载列表，文件名就是页面标题。

## 亮点

**自动嗅探。** 视频一播，m3u8 现身。多档画质归成一列，点哪档，下哪档。

**拖选时段。** 起止拖出来，精确到小数秒。段段配色，一眼分清。

**并发下载。** 1 到 16 线程同时跑，分片进度实时可看。

**时长很准。** 合并前先做时间戳归一，播放器显示多久，内容就有多久。不少工具在这里翻车，这部不翻。

**全程本地。** 解析、解密、合并都在浏览器里完成。不收集，不上传，没有第三方服务器。

**三浏览器通用。** Firefox、Chrome、Edge，同一套代码。

## 隐私

你的视频地址，不出浏览器。
解析在本地，下载走你自己的网络，链接不用交给任何解析网站。

| 权限 | 用途 |
|---|---|
| webRequest + `<all_urls>` | 只读监听 m3u8 地址，不拦截不修改 |
| tabs | 取页面标题当文件名 |
| scripting | 侦测到视频后才注入下载按钮 |
| downloads | 保存 MP4 |
| storage | 本地记住设置 |

## 合法使用

只保存你有权留存的内容。自己的录制，开放授权的课程，CC 作品，自有回放。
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
