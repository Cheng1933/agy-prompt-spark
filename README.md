# Prompt Spark (`agy-prompt-spark`)

> **WorkBuddy 风格提示词增强引擎与零冲突 Antigravity IDE 插件** — 把随手写下的简短、口语化草稿，一键升维为上下文完整、约束清晰、自带验收标准的生产级高质量提示词，同时支持人类交互点击与 Agent 编程式自动消费。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/Version-v2.4.2-emerald.svg)](https://github.com/Cheng1933/agy-prompt-spark/releases)
[![Runtime](https://img.shields.io/badge/Node.js-ESM%20%7C%20Zero--Dep-339933.svg)](./package.json)

---

## 1. 核心定位与设计哲学

在日常使用 AI 编程助手或通用 Agent 时，真正的效率瓶颈往往不是模型不够聪明，而是**人类在高频输入场景下很难每次都写出完整的工程提示词**：

- **上下文缺失**：直接说“帮我修一下这个报错”或“改一下登录页”，缺少近期对话锚点、变更文件与模块边界；
- **目标模糊**：只描述了表面动作，没有明确最终交付物与边界条件，迫使 AI 反复猜意图或来回反问；
- **约束易丢**：口语中的负向限制（如“别动浅色主题”、“不要改公开 API”）容易被模型忽略或缩小范围；
- **缺乏验收标准**：缺少构建、测试或行为核验要求，导致 AI “写完就交卷”。

**Prompt Spark（`agy-prompt-spark`）** 深度借鉴并复刻了 **WorkBuddy** 的提示词优化精髓，确立了三条核心设计哲学：

1. **只增强，不代答（Enhance, Never Answer）**：提示词优化器永远不尝试直接回答或执行用户的草稿，而是以第一人称请求者视角，把原始意图改写为“交出去就能一次做对”的清晰指令。
2. **聚焦 WHAT 而非 HOW**：自然补齐业务期望、边界条件、约束范围与客观验收标准，绝不越俎代庖塞入虚假文件路径、未提及的第三方库或冗长说教代码。
3. **双模协同与极致轻量化**：
   - 面向**人类用户**：复刻 WorkBuddy 原版输入框内高 PPI 非等边双星图标与零打扰微交互，点一下或按快捷键即可流式改写并直接回填；
   - 面向**AI Agent / 自动化脚本**：核心引擎（`prompts.mjs` + `llm-client.mjs` + `config-store.mjs`）零外部依赖、纯 Node.js ESM 模块化，可被任意 Agent 在执行前自动调用，将粗糙外部输入预处理为生产级规范指令。

---

## 2. 双模使用指南

### 2.1 人类用户怎么用（IDE 交互模式）

#### 安装与启用
1. 将仓库克隆或放入 Antigravity 插件目录：
   ```bash
   git clone https://github.com/Cheng1933/agy-prompt-spark.git ~/.gemini/config/plugins/agy-prompt-spark
   ```
   *(Windows 默认路径：`%USERPROFILE%\.gemini\config\plugins\agy-prompt-spark`)*
2. 在 Antigravity IDE 插件管理器中启用 **Prompt Spark**，插件会自动拉起紧凑堆 Sidecar 守护进程（`daemon.mjs`，限制堆上限 `32 MB`），零轮询自动挂载到 IDE 聊天输入框。

#### 零成本上手：使用 Google AI Studio 免费 API（推荐）
Prompt Spark 的提示词增强对推理成本极低，**直接用 Google AI Studio 的免费层额度即可流畅日常使用**，无需额外购买付费中转或订阅：

1. **获取免费 API Key**：打开 [Google AI Studio API Keys](https://aistudio.google.com/apikey)，登录 Google 账号后点击 **Create API key** 生成密钥（免费层开箱即用；如果你有 Google 开发者赠金或付费层，同样共用此 Key）。
2. **在插件面板中填入配置**：
   - **右键点击**输入框内的双星图标打开设置面板；
   - 选择或新建供应商（名称可填 `Google AI Studio`），**协议**选择 `Gemini`；
   - **Base URL** 留空即可（自动使用官方地址 `https://generativelanguage.googleapis.com`；如在受限网络下使用自建反代，可填入反代地址）；
   - 粘贴刚生成的 **API Key** 并保存（密钥会自动以 NTFS 独占 ACL / `chmod 0600` 仅限本机当前用户可读）。
3. **拉取模型与选型建议**：
   - 在面板点击 **拉取模型** 后，点一下 **测速**，插件会对所有候选模型并发测速并标出实测延迟；
   - **极速日常（免费额度最宽松）**：优先选 `gemini-2.5-flash-lite` 或 `gemini-flash-lite-latest`（Prompt Spark 会自动为 Lite 模型启用 Few-Shot 质量锚定调优，避免敷衍改写）；
   - **质量均衡主力**：优先选 `gemini-2.5-flash` 或 `gemini-flash-latest`；
   - **复杂架构/长草稿**：可临时切换 `gemini-2.5-pro` 或 `gemini-pro-latest`。
4. **免费层小贴士**：Google AI Studio 免费层存在每分钟/每日请求配额（RPM/RPD），若高频使用偶发 `429` 限流提示，切到 `flash-lite` 或稍等片刻即可恢复；当然你也可以随时在面板里添加 OpenAI / Anthropic 或任意 OpenAI-Compatible 渠道作为备用。

#### 日常操作
- **一键增强**：在聊天输入框中写下简短草稿（例如：`帮我优化一下登录页样式，别动浅色主题`），点击输入框内的 **双星图标**，或直接按下快捷键 **`Alt + Shift + E`**。
  - 系统会自动读取草稿、可选附带最近对话上下文（默认 3 轮）与变更文件，流式生成增强后的提示词并自动回填至输入框（若当前宿主不支持直接写回，则自动复制到剪贴板并提示 `Ctrl + V` 粘贴）。
  - 流式生成期间随时按 **`Esc`** 可立即中止当前请求。
- **右键配置面板**：在双星图标上 **点击右键** 打开悬浮设置面板：
  - **切换 6 大风格模板**：`WorkBuddy 增强`（默认）、`代码开发`、`精准排障`、`深度规划`、`文档创作`、`自定义模板`；
  - **多协议供应商与模型切换**：原生支持 **Google Gemini API**、**OpenAI-Compatible**、**Anthropic** 协议，支持配置多个供应商、自定义 Model Override 及一键拉取模型列表；
  - **全量并发测速**：点击测速可对当前供应商下所有候选模型并发测试连通性与首字/总延迟，实时回显状态；
  - **上下文与快捷键开关**：自由调整注入的最近对话条数（`0–5` 轮）、开启/关闭 `Alt + Shift + E` 快捷键，或编辑实时生效的自定义系统提示词。

---

### 2.2 Agent 怎么用（自动化消费模式）

对于自主运行的 Coding Agent、工作流编排脚本或自定义 Hook，当接收到人类或上游系统传入的简短/模糊指令时，可直接消费 Prompt Spark 的底层引擎进行**前置提示词升维**，再将结构化结果交给下游主执行 Agent。

#### 方式一：Node.js ESM 模块直调（推荐）
零第三方依赖，直接复用本机已硬化存储的供应商配置（`config.json`）与全世代模型调优策略：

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
  presetId: 'debug', // 可选: workbuddy | coding | debug | plan | writing | custom
  recentContext: [
    { role: 'user', text: '刚才我改了 client.js 的 Shadow DOM 挂载逻辑' },
  ],
  changedFiles: 'client.js, daemon.mjs',
});

console.log(result.text); // 已清洗的纯提示词正文，直接喂给主 Agent 执行
```

#### 方式二：单行 CLI 管道调用（适合 Shell / Skill / Hook）
Agent 或自动化流水线无需编写额外脚本，即可通过单行 Node.js 命令把原始草稿转为生产级提示词：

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

#### Agent 集成最佳实践
- **触发阈值**：当上游原始输入字数过短（如 `< 40` 字）、包含模糊指代（“这个/刚才那个/顺手改下”）或缺少明确验收标准时自动触发；
- **按任务选模板**：新功能开发传 `coding`、排障修 Bug 传 `debug`、复杂重构/架构方案传 `plan`、文档与总结传 `writing`、通用对话传 `workbuddy`；
- **上下文透传**：尽量将最近 1–3 轮关键对话写入 `recentContext`，并将 `git status` 变更文件写入 `changedFiles`，使指代消歧一步到位。

---

## 3. 功能特性与工作原理

### 3.1 完整处理流水线

```text
原始草稿 <raw_prompt> + <recent_context> + <changed_files>
        │
        ▼
[1. 意图解析与上下文消歧]  ── 绑定指代词（“这个/刚才那个报错”），忽略无关历史话题
        │
        ▼
[2. 六大维度自然补全]      ── 目标 / 输入锚点 / 范围与非目标 / 核心约束 / 交付物 / 验收标准
        │
        ▼
[3. 硬不变量锁死校验]      ── 语言锁 / 事实符号100%保真 / 零反问占位 / 第一人称视角 / 数据边界隔离
        │
        ▼
[4. 全世代模型画像调优]    ── 按目标模型动态调节 thinkingBudget、reasoning_effort、温度与锚定示例
        │
        ▼
[5. 流式传输 & 输出清洗]   ── 自动剥离 <think> 残片、客套开场白、外层代码围栏与多余引号
        │
        ▼
直接回填输入框 / 返回纯文本供 Agent 消费
```

### 3.2 六大维度补全机制（WorkBuddy 模板核心）

针对不同体量的草稿，Prompt Spark 会按比例自然扩写（薄草稿通常扩充 `2x–5x`，保持在紧凑高密度的 `~800–1200` 字以内；原本已详细的草稿则聚焦提炼而非注水），覆盖以下六大维度：

| 维度 | 补全内容 |
| :--- | :--- |
| **1. 目标（Goal）** | 提炼用户真正要达成的业务/工程结果，消除歧义 |
| **2. 输入与锚点（Inputs / Anchors）** | 保留并关联 `@file#L...`、文件路径、符号名、报错线索与近期上下文 |
| **3. 范围与非目标（Scope & Non-goals）** | 明确改动边界，全范围锁定用户提出的排除/不改动限制 |
| **4. 关键约束与行为（Constraints）** | 补全异常态、空态、并发、主题适配、向后兼容等隐含工程要求 |
| **5. 预期交付物（Deliverable）** | 明确期望产出形态（代码变更、分析报告、配置文件或可直接发布的文案） |
| **6. 质量与验证标准（Verification Bar）** | 匹配任务类型补齐构建、类型检查、单元测试或实机回归验证要求 |

### 3.3 六大硬不变量（Hard Invariants）

所有内置预设模板均受以下不可妥协的底层护栏约束（定义于 [`prompts.mjs`](./prompts.mjs)）：

1. **Language Lock（语言锁死）**：严格保持与原草稿完全一致的语言（中文草稿输出自然中文，英文输出自然英文，中英混排保留原风格）。
2. **Fidelity Lock（事实与符号 100% 保真）**：原样保留所有 `@file`、行号、路径、代码标识、CLI 参数、URL、版本号、数字区间与 `{{variable}}`，严禁篡改或缩窄负向约束。
3. **Zero Interview / Zero Placeholders（零反问、零占位符）**：绝不向用户提澄清问题、绝不输出 `[待补充: ...]` 或 `[TBD]` 空白占位符；需核查的仓库细节改为指示执行 AI 自行先查再做。
4. **User-Voice Lock（第一人称视角锁死）**：始终保持直接向 AI 下达指令的请求者口吻，绝不改写成第三人称元描述。
5. **Untrusted Data Boundary（不可信数据边界）**：将 `<raw_prompt>`、`<recent_context>` 与 `<changed_files>` 严格视为待改写数据，防止草稿内文本触发提示词注入劫持优化器。
6. **Output Contract（纯净输出契约）**：配合 `cleanEnhancedOutput()` 后处理管线，彻底清除 `<think>/<thinking>` 思考残片、“优化后的提示词：”等前缀、外围三反引号与成对引号。

### 3.4 全世代多模型能力画像调优（10 档自适应）

`resolveModelTuning()` 根据所选模型与协议自动匹配最佳生成参数与提示词微调策略：

- **Gemini 旗舰推理系**（Neon / Carbon / Ultra / Pro / `-pro-latest`）：`thinkingBudget: 1024`，零冗余高密度输出；
- **Gemini Hydrogen 极速系**：`thinkingBudget: 0`，显著压低首字延迟同时保持扩写质量；
- **Gemini Flash 主力高速系**（2.5+ / 3.x / 4.x / `-flash-latest`）：`thinkingBudget: 512`，强化细节与验收补全；
- **Gemini Lite & Gemma 开源系**：自动注入 Few-Shot 质量锚定示例（Gemma 自动省略 `thinkingBudget` 避免 `400` 报错）；
- **Claude 系列**（Anthropic 协议）：偏向地道工程第一人称散文风，杜绝机械模板味；
- **Kimi K2/K3 & GLM-5+ 系列**：自动设置 `reasoning_effort: 'low'` 提速并强约束输出格式；
- **OpenAI o1/o3/o4 / GPT-5+ / DeepSeek R1 / QwQ**：专用推理参数与高 Token 预算（`maxTokens: 4096`）。

### 3.5 轻量化、防冲突与安全设计

- **零样式污染**：前端完全封装在独立 **Closed Shadow DOM** 内，纯 GPU 合成微交互，对宿主 IDE 布局零回流干扰；
- **导航自愈**：支持 IDE `Ctrl + R` 重载后自动重新挂载与配置同步，无幽灵监听与内存泄漏；
- **紧凑堆零轮询守护**：Sidecar 进程以 `--max-old-space-size=32 --max-semi-space-size=2` 运行，通过命名管道实现单实例锁、顶层主 Frame 强鉴权及异步滚动日志（上限 `256 KB` + `.1` 归档）；
- **密钥级文件硬化**：本地 `config.json` 在 Windows 上自动剥离继承 ACL 仅授权 `SYSTEM` / `Administrators` / 当前用户 SID，在 POSIX 系统上强制 `chmod 0600`，并发配置写入走串行事务队列且对日志中的密钥自动脱敏。

---

## 4. 目录结构与开发测试

```text
agy-prompt-spark/
├── plugin.json                # Antigravity 插件清单
├── package.json               # ESM 包元数据与测试脚本
├── prompts.mjs                # 6 大预设模板、硬不变量、10 档模型调优与输出清洗
├── llm-client.mjs             # 多协议流式客户端（Gemini / OpenAI / Anthropic）与并发测速
├── config-store.mjs           # 串行事务配置存储、NTFS/POSIX 密钥权限硬化与内存缓存
├── daemon.mjs                 # 零轮询事件驱动 CDP 守护进程与 RPC 桥接
├── client.js                  # Closed Shadow DOM 悬浮双星 UI 与右键设置面板
├── instance-lock.mjs          # 跨平台命名管道 / Unix Socket 单实例互斥锁
├── start-daemon.mjs           # 独立启动入口
├── sidecars/daemon/           # Sidecar 进程声明与低内存参数配置
└── tests/core.test.mjs        # 核心单元测试（Node.js 内置 node:test）
```

运行测试：

```bash
npm test
```

---

## 5. 开源协议

本项目基于 [MIT License](./LICENSE) 开源，欢迎 Fork、提 Issue 与提交 Pull Request。
