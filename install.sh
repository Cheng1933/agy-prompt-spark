#!/usr/bin/env bash
# Prompt Spark (agy-prompt-spark) — macOS / Linux 一键安装 / 更新脚本
# 用法: curl -fsSL https://raw.githubusercontent.com/Cheng1933/agy-prompt-spark/main/install.sh | bash
set -euo pipefail

REPO_URL="https://github.com/Cheng1933/agy-prompt-spark.git"
TAR_URL="https://github.com/Cheng1933/agy-prompt-spark/archive/refs/heads/main.tar.gz"
GEMINI_ROOT="${AGY_CONFIG_HOME:-$HOME/.gemini/config}"
PLUGINS_DIR="$GEMINI_ROOT/plugins"
TARGET_DIR="$PLUGINS_DIR/agy-prompt-spark"
CONFIG_JSON="$GEMINI_ROOT/config.json"

echo ""
echo "=== Prompt Spark (agy-prompt-spark) 一键部署 ==="

# 1. 检查 Node.js >= 22
if ! command -v node >/dev/null 2>&1; then
  echo "错误：未检测到 Node.js，请先安装 Node.js 22+（https://nodejs.org/）后重试。" >&2
  exit 1
fi
NODE_VER="$(node -v | tr -d '[:space:]')"
NODE_MAJOR="$(echo "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo "错误：当前 Node.js 版本为 $NODE_VER，需要 Node.js 22+。" >&2
  exit 1
fi
echo "[1/4] Node.js 校验通过 ($NODE_VER)"

# 2. 克隆或更新源码（绝不覆盖已有 config.json）
mkdir -p "$PLUGINS_DIR"
if command -v git >/dev/null 2>&1 && [ -d "$TARGET_DIR/.git" ]; then
  echo "[2/4] 检测到已有安装，正在拉取最新版本..."
  git -C "$TARGET_DIR" pull --ff-only
elif command -v git >/dev/null 2>&1 && [ ! -e "$TARGET_DIR" ]; then
  echo "[2/4] 正在克隆仓库到 Antigravity 插件目录..."
  git clone --depth 1 "$REPO_URL" "$TARGET_DIR"
else
  echo "[2/4] 正在下载源码包并部署（保留现有本地配置）..."
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  mkdir -p "$TARGET_DIR"
  curl -fsSL "$TAR_URL" | tar -xz -C "$TMP_DIR"
  SRC_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  for item in "$SRC_DIR"/* "$SRC_DIR"/.gitignore; do
    [ -e "$item" ] || continue
    base="$(basename "$item")"
    [ "$base" = "config.json" ] && continue
    cp -R "$item" "$TARGET_DIR/"
  done
fi
echo "[2/4] 插件源码已就位: $TARGET_DIR"

# 3. 安全合并写入 ~/.gemini/config/config.json 自动启用插件
AGY_TARGET_CFG="$CONFIG_JSON" node -e '
const fs = require("node:fs");
const path = require("node:path");
const p = process.env.AGY_TARGET_CFG;
let cfg = {};
if (fs.existsSync(p)) {
  try { cfg = JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { cfg = {}; }
}
if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) cfg = {};
if (!cfg.plugins || typeof cfg.plugins !== "object" || Array.isArray(cfg.plugins)) cfg.plugins = {};
cfg.plugins["agy-prompt-spark"] = { ...(cfg.plugins["agy-prompt-spark"] || {}), enabled: true };
fs.mkdirSync(path.dirname(p), { recursive: true });
const tmp = p + ".tmp." + process.pid;
fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
fs.renameSync(tmp, p);
'
echo "[3/4] 已在 Antigravity 配置中启用 agy-prompt-spark"

# 4. 运行核心单元测试自检
echo "[4/4] 正在运行核心自检测试..."
node --test "$TARGET_DIR/tests/core.test.mjs"

echo ""
echo "部署完成！接下来只需 3 步："
echo "  1. 重启 Antigravity IDE（或在窗口内按 Ctrl+R / Cmd+R 刷新）"
echo "  2. 右键点击聊天输入框里的双星图标打开设置面板"
echo "  3. 粘贴免费的 Google AI Studio API Key（https://aistudio.google.com/apikey）即可使用"
echo ""
