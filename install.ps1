# Prompt Spark (agy-prompt-spark) — Windows 一键安装 / 更新脚本
# 用法: irm https://raw.githubusercontent.com/Cheng1933/agy-prompt-spark/main/install.ps1 | iex
$ErrorActionPreference = 'Stop'

$RepoUrl    = 'https://github.com/Cheng1933/agy-prompt-spark.git'
$ZipUrl     = 'https://github.com/Cheng1933/agy-prompt-spark/archive/refs/heads/main.zip'
$GeminiRoot = if ($env:AGY_CONFIG_HOME) { $env:AGY_CONFIG_HOME } else { Join-Path $env:USERPROFILE '.gemini\config' }
$PluginsDir = Join-Path $GeminiRoot 'plugins'
$TargetDir  = Join-Path $PluginsDir 'agy-prompt-spark'
$ConfigJson = Join-Path $GeminiRoot 'config.json'

Write-Host ''
Write-Host '=== Prompt Spark (agy-prompt-spark) 一键部署 ===' -ForegroundColor Cyan

# 1. 检查 Node.js >= 22
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw '未检测到 Node.js，请先安装 Node.js 22+（https://nodejs.org/）后重试。'
}
$nodeVerRaw = (& node -v).Trim()
$nodeMajor = if ($nodeVerRaw -match '^v(\d+)') { [int]$Matches[1] } else { 0 }
if ($nodeMajor -lt 22) {
    throw "当前 Node.js 版本为 $nodeVerRaw，需要 Node.js 22+（内置 WebSocket 与 node:test）。"
}
Write-Host "[1/4] Node.js 校验通过 ($nodeVerRaw)" -ForegroundColor Green

# 2. 克隆或更新源码（绝不覆盖已有 config.json）
New-Item -ItemType Directory -Force -Path $PluginsDir | Out-Null
$gitCmd = Get-Command git -ErrorAction SilentlyContinue

if ($gitCmd -and (Test-Path (Join-Path $TargetDir '.git'))) {
    Write-Host '[2/4] 检测到已有安装，正在拉取最新版本...' -ForegroundColor Cyan
    & git -C $TargetDir pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw 'git pull 失败，请检查本地改动或网络后重试。' }
} elseif ($gitCmd -and -not (Test-Path $TargetDir)) {
    Write-Host '[2/4] 正在克隆仓库到 Antigravity 插件目录...' -ForegroundColor Cyan
    & git clone --depth 1 $RepoUrl $TargetDir
    if ($LASTEXITCODE -ne 0) { throw 'git clone 失败，请检查网络连接。' }
} else {
    Write-Host '[2/4] 正在下载源码包并部署（保留现有本地配置）...' -ForegroundColor Cyan
    $tmpRoot = Join-Path $env:TEMP ("agy-prompt-spark-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $zipFile = Join-Path $tmpRoot 'main.zip'
    try {
        New-Item -ItemType Directory -Force -Path $tmpRoot, $TargetDir | Out-Null
        Invoke-WebRequest -Uri $ZipUrl -OutFile $zipFile -UseBasicParsing
        Expand-Archive -Path $zipFile -DestinationPath $tmpRoot -Force
        $extracted = Get-ChildItem -Path $tmpRoot -Directory | Select-Object -First 1
        if (-not $extracted) { throw '解压源码包失败。' }
        Get-ChildItem -Path $extracted.FullName -Force | ForEach-Object {
            if ($_.Name -eq 'config.json') { return }
            $dst = Join-Path $TargetDir $_.Name
            Copy-Item -LiteralPath $_.FullName -Destination $dst -Recurse -Force
        }
    } finally {
        Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
Write-Host "[2/4] 插件源码已就位: $TargetDir" -ForegroundColor Green

# 3. 安全合并写入 ~/.gemini/config/config.json 自动启用插件
$env:AGY_TARGET_CFG = $ConfigJson
& node -e @"
const fs = require('node:fs');
const path = require('node:path');
const p = process.env.AGY_TARGET_CFG;
let cfg = {};
if (fs.existsSync(p)) {
  try { cfg = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { cfg = {}; }
}
if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
if (!cfg.plugins || typeof cfg.plugins !== 'object' || Array.isArray(cfg.plugins)) cfg.plugins = {};
cfg.plugins['agy-prompt-spark'] = { ...(cfg.plugins['agy-prompt-spark'] || {}), enabled: true };
fs.mkdirSync(path.dirname(p), { recursive: true });
const tmp = p + '.tmp.' + process.pid;
fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, p);
"@
if ($LASTEXITCODE -ne 0) { throw '更新 Antigravity 插件配置失败。' }
Write-Host "[3/4] 已在 Antigravity 配置中启用 agy-prompt-spark" -ForegroundColor Green

# 4. 运行核心单元测试自检
Write-Host '[4/4] 正在运行核心自检测试...' -ForegroundColor Cyan
& node --test (Join-Path $TargetDir 'tests\core.test.mjs')
if ($LASTEXITCODE -ne 0) { throw '核心自检测试未通过，请查看上方报错。' }

Write-Host ''
Write-Host '部署完成！接下来只需 3 步：' -ForegroundColor Green
Write-Host '  1. 重启 Antigravity IDE（或在窗口内按 Ctrl+R 刷新）'
Write-Host '  2. 右键点击聊天输入框里的双星图标打开设置面板'
Write-Host '  3. 粘贴免费的 Google AI Studio API Key（https://aistudio.google.com/apikey）即可使用'
Write-Host ''
