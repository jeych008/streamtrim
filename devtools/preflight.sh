#!/usr/bin/env bash
# StreamTrim 发布前预检 — 一条命令跑完能自动化的部分
# 用法: bash devtools/preflight.sh
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

PASS=0; FAIL=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; PASS=$((PASS+1)); }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; FAIL=$((FAIL+1)); }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
sec()  { printf '\n\033[1m%s\033[0m\n' "$1"; }

sec "1. 单元测试"
TESTS=$(ls test/*.test.js 2>/dev/null)
if [ -z "$TESTS" ]; then
  bad "test/ 下没有测试文件"
else
  OUT=$(node --test $TESTS 2>&1)
  if echo "$OUT" | grep -qE '^# fail 0$'; then
    N=$(echo "$OUT" | grep -E '^# pass ' | awk '{print $3}')
    ok "全部通过（$N 项，$(echo "$TESTS" | wc -l | tr -d ' ') 个文件）"
  else
    bad "单测失败"
    echo "$OUT" | grep -E '^not ok|^# fail' | head -10 | sed 's/^/      /'
  fi
fi

sec "2. manifest 与版本"
if node -e "JSON.parse(require('fs').readFileSync('manifest.json'))" 2>/dev/null; then
  ok "manifest.json 是合法 JSON"
else
  bad "manifest.json 解析失败"; fi

VER=$(node -p "require('./manifest.json').version" 2>/dev/null)
MV=$(node -p "require('./manifest.json').manifest_version" 2>/dev/null)
[ "$MV" = "3" ] && ok "manifest_version = 3" || bad "manifest_version = $MV（预期 3）"
ok "版本号 = $VER"

DEFLOC=$(node -p "require('./manifest.json').default_locale || ''" 2>/dev/null)
if echo "$DEFLOC" | grep -q -- '-'; then
  bad "default_locale 含连字符（$DEFLOC），商店会拒收"
else
  ok "default_locale = $DEFLOC"
fi

BADLOC=$(ls _locales 2>/dev/null | grep -- '-')
if [ -n "$BADLOC" ]; then
  bad "_locales 下有连字符目录: $BADLOC"
else
  ok "_locales 目录命名全部为下划线 ($(ls _locales | tr '\n' ' '))"
fi

sec "3. 占位符残留"
PH=$(grep -rn "__REPO_URL__\|__PRIVACY_URL__\|__MSG_\|TODO_\|FIXME" \
      --include=*.js --include=*.html --include=*.json \
      manifest.json popup.html m3u8.html privacy.html *.js _locales 2>/dev/null \
      | grep -v "__MSG_" | head -5)
if [ -n "$PH" ]; then bad "发现未替换占位符:"; echo "$PH" | sed 's/^/      /'
else ok "无未替换占位符"; fi

sec "4. i18n 键一致性（三语必须同键集）"
node - <<'EOF'
const fs=require('fs');
const locs=['en_US','zh_CN','zh'];
const sets={};
for(const l of locs){
  try{ sets[l]=Object.keys(JSON.parse(fs.readFileSync(`_locales/${l}/messages.json`,'utf8'))).sort(); }
  catch(e){ sets[l]=null; }
}
const base=sets['en_US'];
if(!base){ console.log('  \033[31m✗\033[0m 读不到 en_US/messages.json'); process.exit(1); }
let bad=0;
for(const l of locs){
  if(!sets[l]){ console.log(`  \u001b[31m✗\u001b[0m ${l} 缺失`); bad++; continue; }
  const miss=base.filter(k=>!sets[l].includes(k));
  const extra=sets[l].filter(k=>!base.includes(k));
  if(miss.length||extra.length){
    console.log(`  \u001b[31m✗\u001b[0m ${l}: 缺 ${miss.length} 键, 多 ${extra.length} 键 ${miss.slice(0,3)}`);
    bad++;
  }
}
if(!bad) console.log(`  \u001b[32m✓\u001b[0m 三语键集一致（${base.length} 键）`);
EOF
[ $? -eq 0 ] && PASS=$((PASS+1)) || FAIL=$((FAIL+1))

sec "5. 关键回归点自检"
# Bug 1: split(':',2) 这种写法绝不能再出现
SPLIT=$(grep -rn "split(':', *2)\|split(\":\", *2)" --include=*.js . 2>/dev/null | grep -v node_modules | grep -v '^./test/' | grep -vE '^[^:]+:[0-9]+: *//')
if [ -n "$SPLIT" ]; then bad "又出现 split(sep, 2) 的误用:"; echo "$SPLIT" | sed 's/^/      /'
else ok "无 split(sep, 2) 误用"; fi

# Bug 2: 模块根绝不能再取 self
SELFROOT=$(grep -rn "typeof self !== 'undefined' ? self" --include=*.js . 2>/dev/null | grep -v node_modules | grep -v '^./test/' | grep -v polyfill)
if [ -n "$SELFROOT" ]; then bad "又用 self 取模块根（Firefox content script 会拿到页面 window）:"; echo "$SELFROOT" | sed 's/^/      /'
else ok "模块根取值未回退到 self"; fi

sec "6. 文档隐私扫描（公开仓库不留对话/协作痕迹）"
DOCLEAK=$(grep -rnE "用户(说|要求|原话|报告|反馈|嫌|定稿|口味|偏好)|我评估|我的修订|助手|智谱|记忆库|对话记录|AskUserQuestion" \
          --include=*.md --include=*.txt docs README.md README.en-US.md 2>/dev/null | head -10)
if [ -n "$DOCLEAK" ]; then bad "文档里出现对话/协作痕迹:"; echo "$DOCLEAK" | sed 's/^/      /'
else ok "文档无对话/协作痕迹"; fi

sec "7. 构建产物"
if [ -f "dist/m3u8-time-cutter-$VER.xpi" ]; then
  ok "$(basename dist/m3u8-time-cutter-$VER.xpi)  $(stat -f%z "dist/m3u8-time-cutter-$VER.xpi" 2>/dev/null || stat -c%s "dist/m3u8-time-cutter-$VER.xpi") bytes"
  printf '      md5 = %s\n' "$(md5 -q "dist/m3u8-time-cutter-$VER.xpi" 2>/dev/null || md5sum "dist/m3u8-time-cutter-$VER.xpi" | cut -d' ' -f1)"
else
  warn "dist 下没有 $VER 的包，先跑 bash build.sh"
fi

printf '\n\033[1m结果: %d 项通过, %d 项失败\033[0m\n' "$PASS" "$FAIL"
cat <<'MANUAL'

────────────────────────────────────────────
以下必须人工做（自动化代替不了）
────────────────────────────────────────────
[ ] 1. AES 真站冒烟：找一条「密钥 URI 是跨域绝对地址」的流，下完首片，
       确认进度条推进、输出文件 ffprobe 有时长
[ ] 2. 文案扫描：Firefox 与 Chromium 各开一次下载器页面 + 一条视频页，
       确认无 ⟨ 字符，按钮是中文
[ ] 3. 双内核加载：Firefox about:debugging 载目录；Chromium 解包
       dist/m3u8-time-cutter-chromium-<版本>.zip 后「加载已解压」
[ ] 4. 真机探针（怀疑 i18n/注入类问题时）：web-ext + 探针扩展 POST 回传
MANUAL

exit $([ "$FAIL" -eq 0 ] && echo 0 || echo 1)
