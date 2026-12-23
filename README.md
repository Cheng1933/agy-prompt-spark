# ✨ Prompt Spark (`agy-prompt-spark`)

> **WorkBuddy 风格提示词一键增强插件（Antigravity IDE + AI Agent 双模引擎）**  
> 在输入框写几个字，点一下双星图标（或按 `Alt + Shift + E`），1 秒把口语化草稿升维为**上下文完整、约束锁死、自带验收标准**的生产级高质量提示词。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/Version-v2.4.2-emerald.svg)](https://github.com/Cheng1933/agy-prompt-spark/releases)
[![Runtime](https://img.shields.io/badge/Node.js-22%2B%20%7C%20Zero--Dep-339933.svg)](./package.json)

<p align="center">
  <img src="./assets/demo.gif" alt="Prompt Spark 一键提示词增强与多模型并发测速演示" width="760" />
</p>

---

## 🎯 3 秒看懂：它能把草稿变成什么样？

| ✍️ 你的原始草稿（随手一句话） | ✨ 点击双星 1 秒增强后（直接回填输入框） |
| :--- | :--- |
| `帮我优化一下登录页样式，别动浅色主题` | `请先查看当前项目中的登录页组件与样式规范，在不破坏现有登录逻辑且严格保持浅色主题完全不动的前提下，全面优化深色主题下登录页的视觉层级、表单间距、输入框聚焦态、按钮反馈以及移动端/窄屏响应式布局；保持与项目现有配色和设计变量一致。完成后验证构建通过并说明主要视觉改动点。` |
| `查下刚才那个刷新后按钮不见的bug` | `请结合最近对话与当前改动文件，定位并修复页面刷新（Ctrl+R）后底部按钮消失的问题。先排查初始化挂载时序与 DOM 就绪条件，给出根因后再做最小安全修复，确保不影响正常首次加载与其他插件共存；完成后补充回归测试并验证全部测试通过。` |

**为什么好用？**
- **只增强，不代答**：绝不啰嗦解释或反问，直接输出第一人称可执行指令；
- **零成本可用**：直接用 **Google AI Studio 免费 API** 即可流畅运行，也支持 OpenAI / Anthropic / 任意中转；
- **极致轻量无感**：零第三方依赖、`32 MB` 紧凑堆守护、Closed Shadow DOM 零样式污染、支持一键全量模型并发测速。

---

## ⚡ 一行命令极速部署（支持自动安装与更新）

> 前置条件：已安装 **Node.js 22+**（内置 `WebSocket` 与 `node:test`）。脚本会自动拉取源码、**自动启用插件（不破坏已有配置）** 并运行核心自检测试，已安装时重复运行即可无损更新（保留本地 `config.json`）。

### Windows (PowerShell)
```powershell
irm https://raw.githubusercontent.com/Cheng1933/agy-prompt-spark/main/install.ps1 | iex
```

### macOS / Linux (Bash / Zsh)
```bash
curl -fsSL https://raw.githubusercontent.com/Cheng1933/agy-prompt-spark/main/install.sh | bash
```

<details>
<summary>手动安装（可选）</summary>

```bash
git clone https://github.com/Cheng1933/agy-prompt-spark.git ~/.gemini/config/plugins/agy-prompt-spark
cd ~/.gemini/config/plugins/agy-prompt-spark && npm test
```
然后在 Antigravity IDE 插件管理器中启用 **Prompt Spark**（或重启 IDE）即可。
</details>

---

## 🆓 30 秒上手：使用 Google AI Studio 免费 API（推荐）

Prompt Spark 的提示词增强消耗极低，**直接用 Google AI Studio 免费层额度即可日常丝滑使用**，无需额外购买付费中转或订阅：

1. **领免费 Key**：打开 [Google AI Studio API Keys](https://aistudio.google.com/apikey)，登录 Google 账号后点击 **Create API key**（免费层开箱即用；若有 Google 开发者赠金或付费层同样共用此 Key）。
2. **右键双星填 Key**：
   - 重启（或 `Ctrl+R` 刷新）Antigravity IDE，在聊天输入框右侧找到 **双星图标** 并 **点击右键**；
   - 选择默认的 `Google 官方`（或新建渠道，协议选 `Gemini`，Base URL 留空自动走官方地址）；
   - 粘贴 **API Key** 并保存（本机自动通过 NTFS 独占 ACL / `chmod 0600` 锁死仅当前用户可读）。
3. **一键拉取并全量测速**：
   - 点击面板中的 **刷新模型** → 点击 **测速**，插件会对所有候选模型并发测速并直接标出延迟与最快模型；
   - **日常极速首选（免费额度最宽松）**：`gemini-2.5-flash-lite` / `gemini-flash-lite-latest`（内置 Few-Shot 质量锚定调优，快且不敷衍）；
   - **质量均衡主力**：`gemini-2.5-flash` / `gemini-flash-latest`；
   - **复杂架构草稿**：`gemini-2.5-pro` / `gemini-pro-latest`。
   - *小贴士*：免费层有每分钟/每日配额限制，偶发 `429` 时切到 `flash-lite` 或添加备用 OpenAI 兼容渠道即可。

---

## 🧩 双模使用指南

### 1. 人类用户（IDE 交互模式）
- **左键双星图标** 或按 **`Alt + Shift + E`**：流式增强当前输入框草稿并自动回填（再次点击可一键撤销恢复原草稿，生成中按 **`Esc`** 立即中止）。
- **右键双星图标**：打开极简悬浮设置面板：
  - **6 大场景模板**：`WorkBuddy 增强`（默认）、`代码开发`、`精准排障`、`深度规划`、`文档创作`、`自定义模板`；
  - **多协议多渠道管理**：原生支持 `Gemini`、`OpenAI 兼容 (/v1)`、`Anthropic`，支持自定义模型 ID 与全量并发测速；
  - **上下文与快捷键**：可调近期对话注入轮数（`0–5` 轮）、随时开关 `Alt + Shift + E` 快捷键或实时编辑自定义系统提示词。

### 2. AI Agent / 自动化脚本（编程消费模式）

底层引擎（`prompts.mjs` + `llm-client.mjs` + `config-store.mjs`）零外部依赖、纯 Node.js ESM 模块化。当 Agent 接收到粗糙的外部需求时，可在执行前自动调用升维：

#### 方式一：Node.js ESM 模块直调
```js
import { loadConfig } from './config-store.mjs';
import { enhancePrompt } from './llm-client.mjs';

const cfg = loadConfig();
const provider = cfg.providers.find((p) => p.id === cfg.activeProviderId);
const model = cfg.modelOverride || provider?.defaultModel;

const result = await enhancePrompt({
  provider,
  model,
  prompt: '帮我查下为什么刷新页面后按钮不见了',
  presetId: 'debug', // workbuddy | coding | debug | plan | writing | custom
  recentContext: [
    { role: 'user', text: '刚才我改了 client.js 的 Shadow DOM 挂载逻辑' },
  ],
  changedFiles: 'client.js, daemon.mjs',
});

console.log(result.text); // 已剥离 <think> 与客套语的纯提示词正文
```

#### 方式二：单行 CLI 管道调用（适合 Shell / Skill / Hook）
```bash
node --input-type=module -e "
import { loadConfig } from './config-store.mjs';
import { enhancePrompt } from './llm-client.mjs';
const cfg = loadConfig();
const provider = cfg.providers.find(p => p.id === cfg.activeProviderId);
const res = await enhancePrompt({
  provider,
  model: cfg.modelOverride || provider.defaultModel,
  prompt: process.argv[1],
  presetId: process.argv[2] || 'workbuddy'
});
process.stdout.write(res.text);
" "给登录接口加个限流" "coding"
```

---

## ⚙️ 核心原理与设计哲学

Prompt Spark 借鉴 **WorkBuddy** 的提示词增强精髓，坚持 **「只增强不代答」「聚焦 WHAT 而非 HOW」** 原则，通过五阶段流水线输出稳定高质量的指令：

```text
原始草稿 <raw_prompt> + <recent_context> + <changed_files>
  └─▶ 1. 意图推导与上下文指代消歧（绑定“这个/刚才那个报错”）
  └─▶ 2. 六大维度自然补全（目标 / 输入锚点 / 范围与非目标 / 核心约束 / 交付物 / 验收标准）
  └─▶ 3. 六大硬不变量校验（语言锁 / 符号路径100%保真 / 零反问占位 / 第一人称 / 数据边界隔离 / 纯正文契约）
  └─▶ 4. 10 档全世代模型能力画像调优（动态适配 thinkingBudget、reasoning_effort、温度与质量锚定示例）
  └─▶ 5. 流式输出 & cleanEnhancedOutput() 清洗（剥离 <think> 残片、开场白与多余代码围栏）
```

### 全世代多模型能力画像（`resolveModelTuning`）
- **Gemini 旗舰推理系**（Neon / Carbon / Ultra / Pro）：`thinkingBudget: 1024`，零冗余高密度输出；
- **Gemini Hydrogen 极速系**：`thinkingBudget: 0`，压低首字延迟同时保质；
- **Gemini Flash 主力系**（2.5+ / 3.x / 4.x）：`thinkingBudget: 512`，强化细节与验收补全；
- **Gemini Lite & Gemma 开源系**：自动注入 Few-Shot 质量锚定示例（Gemma 自动省略 `thinkingBudget` 避免 `400`）；
- **Claude / Kimi K2–K3 / GLM-5+ / OpenAI o1–o4 & GPT-5+ / DeepSeek R1 / QwQ**：分别针对性调优 `reasoning_effort`、温度、Token 上限与防客套护栏。

### 轻量化、防冲突与安全架构
- **零样式污染**：全量 UI 封装于独立 **Closed Shadow DOM**，顶层透明穿透宿主（`z-index: 2147483000`），静态像素定位无高 DPI 悬停闪烁，支持 `Ctrl + R` 导航自愈；
- **紧凑堆零轮询守护**：Sidecar 进程以 `--max-old-space-size=32 --max-semi-space-size=2` 运行，命名管道单实例互斥、顶层主 Frame 强鉴权、异步滚动日志（`256 KB` 上限 + `.1` 归档）；
- **本地密钥硬化**：`config.json` 仅存本机，Windows 自动剥离继承 ACL 仅限当前用户/管理员/SYSTEM 可读，POSIX 自动 `chmod 0600`，日志自动脱敏。

---

## 📁 目录结构与测试

```text
agy-prompt-spark/
├── install.ps1 / install.sh   # Windows / macOS / Linux 一键安装与无损更新脚本
├── plugin.json                # Antigravity 插件清单
├── prompts.mjs                # 6 大预设模板、硬不变量、10 档模型调优与输出清洗
├── llm-client.mjs             # 多协议流式客户端（Gemini / OpenAI / Anthropic）与全量并发测速
├── config-store.mjs           # 串行事务配置存储、NTFS/POSIX 密钥权限硬化与缓存
├── daemon.mjs                 # 零轮询事件驱动 CDP 守护进程与 RPC 桥接
├── client.js                  # Closed Shadow DOM 悬浮双星 UI 与右键设置面板
├── instance-lock.mjs          # 跨平台命名管道 / Unix Socket 单实例锁
├── sidecars/daemon/           # Sidecar 低内存启动配置
└── tests/core.test.mjs        # 核心单元测试（npm test）
```

---

## 📄 开源协议

基于 [MIT License](./LICENSE) 开源，欢迎 Star、提 Issue 或提交 Pull Request。
