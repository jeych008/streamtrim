# 变更日志

按版本倒序。只记录技术变更与影响面；设计决策的完整追溯见 git 历史。

## v1.10.3

- 修复 `EXT-X-KEY` / `EXT-X-MAP` 的绝对 URI 被冒号截断：`parseAttrs` 误用 `split(':', 2)[1]`（第二参数是数组长度上限，不是取第几段），`URI="https://…"` 被切成 `URI="https` 后去引号得到 `http`，密钥请求打到 `…/http` 返回 404。改为 `indexOf(':') + slice()`，同步修正 `EXT-X-MEDIA-SEQUENCE` / `EXT-X-BYTERANGE` / `EXTINF` 三处相同写法。
- 内容脚本模块根由 `self` 改为 `globalThis`：Firefox 程序化注入的 content script 中 `self === window` 但 `globalThis` 才挂扩展 API，原写法导致 `i18n` 恒为 `null`、页内按钮显示占位键。
- 新增 `devtools/preflight.sh`：一条命令完成单测、manifest 合法性、`_locales` 命名、未替换占位符、三语键一致性、历史 bug 静态回归点、产物指纹检查。
- 新增测试：`test/parse-m3u8.test.js`、`test/global-root.test.js`、`test/content-label.test.js`。

## v1.10.2

- 页内按钮文案改由后台注入，消除界面上的 `⟨btn_inpage⟩` 占位键泄漏。

## v1.10.1

- `_locales` 目录名与 `default_locale` 改用下划线（`en_US` / `zh_CN`），连字符形式无法通过 Chromium / Edge 清单校验。
- 中文展示名改为「StreamTrim · M3U8 视频截取下载器」。

## v1.10.0

- 界面文案双语化：引入 `_locales`（`en_US` / `zh_CN` / `zh`）与 `STi18n` 基础层，HTML 静态串、JS 动态串、错误文案统一走键目录。
- manifest 改用 `__MSG_extName__` / `__MSG_extDesc__`，`default_locale: en_US`；权限无变动。

## v1.9.0

- 下载韧性：统一网络重试与超时模块、结构化错误对象、一键生成脱敏诊断信息。
- 修复下载与 hls.js 预览争抢同域连接导致的假死（下载前暂停预览并停止加载）。
- 保存流程等待磁盘写入完成，回报真实（去重后）文件名。
- 构建治理：产物统一进 `dist/` 并强制带版本号；新增 `docs/WORKFLOW.md`。

## v1.8.0

- 多段合并时长错误的根因修复：ffmpeg.wasm 归一化路径恢复——`load()` 只传 `coreURL` / `wasmURL`，不传 `classWorkerURL`，避免以 module worker 方式创建导致 UMD core 加载失败。
- 引擎诊断不再静默：记录 wasm 加载错误，结果面板显示实际使用的处理引擎。
- 跨浏览器：单一代码库 + 双清单打包（Firefox 事件页版 / Chromium service worker 版）。
- 页面内下载按钮取代侦测后自动弹窗；多区间选择；浅色主题界面。
