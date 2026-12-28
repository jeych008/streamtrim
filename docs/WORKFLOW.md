# StreamTrim 工作流规范

> 2026-12-08 制定。起因:三处同名 `m3u8-time-cutter.xpi`(根目录/store-assets/本目录)导致载错版本,
> 报障排查无法定位运行版本。本规范为唯一事实来源,与规则冲突的操作一律不做。

## 一、目录职责(谁放什么)

| 目录 | 职责 | 约束 |
|---|---|---|
| `~/Doubao/StreamTrim/` | **唯一源码 + 唯一构建入口**(git 仓库,推 GitHub) | 所有代码修改只发生在这里 |
| `dist/` | **唯一构建产物目录**(gitignored) | 文件名强制带版本,见下 |
| `test/` | node 测试 | `node --test test/<文件>` |
| `docs/` | 本规范、CHANGELOG、COPY-STYLE、填表速查 | 随仓库提交 |
| `store-assets/` | 商店材料(截图/宣传图)+ **已提交字节级存档** | gitignored(物料本地保存);只增不改;提交日把上传字节复制为 `m3u8-time-cutter-<版本>-<商店>.xpi` |
| `devtools/` | 开发辅助:shot-harness(截图/mock 环境)、m3u8-cut.py(CLI 引擎)、amo-submit.py(AMO 提交脚本) | 不进构建产物;`python3 devtools/shot-harness/server.py` |
| `legacy-*/` | 冻结归档(旧源码树/旧包/旧脚本) | gitignored;只读,不再改动 |
| `.amo-creds.json` | AMO API 凭据(issuer/secret) | **永不入库**;权限 600 |

以上路径均相对 `~/Doubao/StreamTrim/`。项目内**不放任何散落的构建产物**,一律进 `dist/`。
(2026-12-23 迁移:原 `~/tools/` 已整体删除,项目根由 `~/tools/streamtrim/` 迁至 `~/Doubao/StreamTrim/`,配套物收敛进项目内。)

## 二、版本管理

1. **版本号唯一来源**: `manifest.json` 三段语义版本。商店每提交一次递增;开发期 manifest 即当前 dev 版本。
2. **产物命名强制带版本**: `dist/m3u8-time-cutter-<版本>.xpi`、`dist/m3u8-time-cutter-chromium-<版本>.zip`(build.sh 自动读 manifest 命名)。**禁止任何无版本文件名的包存在**。
3. **git tag 每个发版点**: 提交商店当天打 `v<版本>` tag;回滚 = `git checkout v<版本>` → 重跑 build.sh。(v1.8.0 已补打于 9adef78)
4. **提交纪律**: 每完成一个 P0 项/逻辑单元 = 一个 commit(格式 `P0 #N: 摘要`);发版前工作树必须干净。
5. **报障版本指纹**(收到问题报告时,顺序固定):
   ① 报障引用的文案/版本号 grep 当前代码,确定运行版本归属 →
   ② `git diff <该版本tag>` 列改动面 →
   ③ 判定"回归 vs 既有问题" → ④ 才进入推因与修复。

## 三、加载与测试

1. **临时加载用目录,不用 xpi**: about:debugging → 载入临时附加组件 → 选**顶层** `~/Doubao/StreamTrim/manifest.json`(Firefox 事件页版)。改代码重载即生效,无需重新打包。xpi 只用于商店提交。**禁止载入 `.chromium-build/manifest.json`**——那是构建中间产物(service_worker 版,Chromium 专用),Firefox 会报 "background.service_worker is currently disabled";build.sh 打包后已自动清理该目录,Chromium 实机测试一律解包 `dist/…chromium-<版本>.zip` 后加载。
2. 重载后重开「在隐私浏览窗口中运行」权限(临时扩展重载会重置)。
3. node 测试: `node --test test/<文件>`(注意: `node --test test/` 目录形式在本机 node 25 报 MODULE_NOT_FOUND,须指定文件);商店提交前全绿。
4. 浏览器实测: harness + IAB(见上表)。
5. **界面文案双语纪律**(i18n 架构,1.10.0 起): 文案只存于 `_locales/{en_US,zh_CN,zh}/messages.json`(`zh`=zh_CN 副本,zh-TW 兜底),代码引用 `STi18n.t()`;**两目录必须同步改**,由 `test/i18n-catalog.test.js` 机械把关(键集合/占位符/manifest 引用一致);新增键须同时补 en_US 与 zh_CN。目录名与 `default_locale` 一律用**下划线**(Chromium/Edge 校验不接受连字符)。

## 四、构建与发布

0. **发布前预检**: `bash devtools/preflight.sh` —— 一条命令跑单测、manifest/版本、locales 命名、占位符、三语键一致性、两处历史 bug 的静态回归点、产物指纹，最后打印必须人工做的手动清单。任何一项 ✗ 不要提交商店。
1. **唯一构建脚本**: `bash build.sh`(仓库内)。旧 `~/tools/build.sh` 已随 `~/tools/` 删除,不再存在。
2. 构建前提: `ffmpeg/core/ffmpeg-core.wasm` 在位(32MB,gitignored,按 VENDORED-BINARIES.md 放回)。
3. **发布门禁**(全部满足才可提交商店,时机由项目负责人决定):
   0. Edge/AMO 至少一家过审 + 负责人明确放行
   1-7. 见 v1.9.0 计划发布门禁(播放中下载不假死 / 重试可恢复 / 取消无残留 / 合并失败可重试 / Chromium 实机全链路 / 四方文案一致 / v1.8.0 回滚就位)
4. 发版动作序列: 工作树干净 → 确认 manifest 版本 → `bash build.sh` → `bash devtools/preflight.sh` 全绿 → dist/ 产物提交至商店 → 上传字节复制入 store-assets/ → `git tag v<版本>` → push。
5. **商店展示名是两套,别只改一处**: AMO 后台本地化字段 `name_zh-cn` ≠ 包内 `_locales/*/messages.json` 的 `extName`。改 manifest 只换浏览器内显示名;商店页标题要在 AMO 后台单独改,改完公开页与 API 可能延迟刷新。
6. **Edge 在审期间换版本**: 直接点 Publish 会报错,须先 Cancel submission(5–10 分钟生效);草稿不受影响。已提交在审的包要改内容时同样先撤审再提。
