<p align="center">
  <img src="assets/banner.svg" alt="CDE — Creator Development Environment" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/elysianx138/cde/releases/latest"><img src="https://img.shields.io/github/v/release/elysianx138/cde?style=flat-square&color=111111" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/内核零依赖-0%20npm%20deps-188038?style=flat-square" alt="零外部依赖" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-333336?style=flat-square" alt="Node.js >= 20" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555555?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="https://github.com/elysianx138/cde/releases/latest"><strong>下载桌面版</strong></a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#快捷键">快捷键</a> ·
  <a href="ARCHITECTURE.md">架构与代码地图</a> ·
  <a href="HANDOFF.md">AI 接手文档</a>
</p>

<br/>

程序员有 **Zed**、**Cursor** 和 **Orca**。
内容创作者手里却只有五个浏览器标签页、贴一次乱一次的排版、图床焦虑，以及截了图往对话框里拖的数据后台。

**CDE（Creator Development Environment）** 是面向创作者的本地优先 AI 开发环境：把 **本地仓库（Vault）→ 实时写稿与 AI 共创 → 协议编译防崩坏 → 零图床一键分发 → 内置浏览器微调 → 真实数据复盘** 收进一张安静的桌面。稿件永远留在你的硬盘，不传云端、不填 API Key、不绑死私有格式。

---

### 为什么用 CDE？

| 创作者痛点 | 传统拼凑工作流 | CDE（`v0.3.0`） |
| :--- | :--- | :--- |
| **稿件管理** | 散落在公众号草稿箱、飞书、本地零散文件 | **Obsidian 式本地仓库（Vault）**——自由新建/嵌套目录、拖拽归档、标准 YAML Frontmatter、智能视图（活跃 / 草稿 / 待发 / 归档） |
| **AI 共创改稿** | 复制粘贴进网页聊天框、手动配 API Key | **零配置双栏共创**——自动识别本机已登录的 **Antigravity (`agy`) / Claude / Codex / Gemini / OpenCode**，直读真实模型库与推理强度，支持 `@` 引用稿件、`/` 指令、**直接修改磁盘稿件 + 一键撤销** |
| **多平台排版崩坏** | 公众号正常，贴到知乎/头条/搜狐就乱 | **10 平台协议编译器（`protocols/*.json`）**——统一 Markdown AST 按各平台能力协议确定性编译，内置 Acid Test 基准稿校验 |
| **本地插图分发** | 折腾图床、外链防盗链、逐张重新上传 | **零图床原生贴图发布**——正文直接拖入/粘贴 `./pic.png`，桌面端通过系统剪贴板分段原生粘贴，发到各平台不裂图 |
| **发后微调与登录** | 发完在 9 个浏览器标签页之间来回切 | **原生内置浏览器（`WebContentsView`）**——与 9 平台发布器共享 `persist:cde-platforms` 登录态，发完直接微调封面与定时发布 |
| **底层架构** | 笨重 SaaS 或黑盒全家桶 | **零外部 npm 依赖的 Node.js ESM 微内核** + 轻量 Electron 桌面壳（内置 SHA-256 校验的应用内自动更新） |

---

## 快速开始

### 方式一：下载桌面版（推荐）

前往 **[GitHub Releases](https://github.com/elysianx138/cde/releases/latest)** 下载安装包：

- **Windows**：`CDE-0.3.0-win-x64-Setup.exe`（安装版）或 `CDE-0.3.0-win-x64-Portable.exe`（免安装便携版）
- **macOS**：`CDE-0.3.0-mac-arm64.dmg`

桌面版完整解锁 **9 平台零图床原生发布**、**共享登录态内置浏览器**、**自由切换本地 Vault 仓库**与**应用内自动更新**。

### 方式二：30 秒本地内核启动（零 `npm install`）

```bash
git clone https://github.com/elysianx138/cde.git
cd cde
npm start
```

浏览器打开 `http://127.0.0.1:8820`。**零外部 npm 依赖，只需 Node.js ≥ 20。**

可通过环境变量 `CDE_WORKSPACE=/你的稿件目录` 指向任意本地稿件库。

---

## 核心链路

```text
  01 VAULT      递归本地文件夹 + YAML Frontmatter + 智能视图（活跃 / 草稿 / 待发 / 归档）
       │
  02 WRITE      CodeMirror 6 实时预览 + 可左右互换 AI 共创双栏（Antigravity / Claude / Codex / Gemini / OpenCode）
       │
  03 COMPILE    统一 Markdown AST → 10 平台协议编译（protocols/*.json）→ Acid Test 一致性校验
       │
  04 PUBLISH    桌面端 9 平台零图床原生分发 + 共享登录态内置浏览器
       │
  05 LOOP       按需接入外部开源搭档（MCP / HTTP）：TrendRadar (:8080) · doocs/md (:8800) · c7s (:8810)
```

CDE 绝不硬合并上游仓库，所有外部工具均通过 `plugins/*.json` 清单按需挂载（不开也能安心写稿）：

| 外部搭档 | 默认端口 | 插槽 | 作用 |
| :--- | :--- | :--- | :--- |
| [TrendRadar](https://github.com/sansan0/TrendRadar) | `:8080` | `radar` | 35+ 平台热点雷达 + MCP |
| [doocs/md](https://github.com/doocs/md) | `:8800` | `publish` | 可选排版与草稿交接 |
| [doocs/cose](https://github.com/doocs/cose) | 浏览器扩展 | `publish` | 网页预览模式下的多平台同步备选 |
| [c7s](https://github.com/elysianx138/c7s) | `:8810` | `analytics` | 本地公众号 & 𝕏 真实数据复盘 + MCP |

---

## 快捷键

| 按键 | 作用 |
| :--- | :--- |
| `Ctrl / Cmd + K` | 命令面板（切视图、找稿件、执行操作） |
| `Ctrl / Cmd + J` | 开关 AI 共创双栏 |
| `Ctrl / Cmd + E` | 切换 CodeMirror 6 实时预览 / Markdown 源码 |
| `Ctrl / Cmd + P` | 开关目标平台手机预览 |
| `Ctrl / Cmd + B` | 收起 / 展开 Vault 目录树 |
| `Ctrl / Cmd + S` | 保存当前稿件 |
| AI 输入框内 `@` / `/` | `@` 引用仓库稿件或风格规范；`/` 触发快捷指令（`/polish` `/titles` `/critique` `/lead` `/clear`） |
| `1` – `8` | 非输入态秒切视图（写作 · 热点 · 日历 · 复盘 · 插件 · Agent · 浏览器 · 我的） |

---

## 文档与 AI 协作体系

CDE 采用**人机双轨文档架构**（参考 [Diátaxis](https://diataxis.fr/) 与 matklad 的 `ARCHITECTURE.md`）：

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — 鸟瞰架构、代码地图（按任务秒级定位文件）与关键架构决策记录（ADR）。
- **[HANDOFF.md](HANDOFF.md)** — 面向任何 AI（Claude / Codex / Gemini / Antigravity）与维护者的精简交接文档（SBAR 当前态 + 强约束更新模板，拒绝扫爆上下文）。
- **[AGENTS.md](AGENTS.md)** — 工作区不可违背的架构不变量、安全红线与文档漂移门禁。
- **[protocols/README.md](protocols/README.md)** — 多平台排版协议规范与 Acid Test 基准测试说明。

执行 `npm test` 会运行全部 16 组自动化门禁测试（零依赖校验、路径遍历与 SVG 沙箱、10 平台协议一致性、Frontmatter、Agent 调度、桌面端核心与文档零死链检查）。

---

## 路线图

- **`v0.1` ✅** — 零依赖内核、Swiss 细线网格 UI、实时 Markdown 预览、`Ctrl+K` 命令面板、插件插槽与 CI。
- **`v0.2` ✅** — Electron 桌面壳、10 平台排版协议 + Acid Test、桌面端 9 平台原生发布引擎、吉祥物启动屏与恢复页、SHA-256 校验应用内自动更新。
- **`v0.3` ✅（当前）** — CodeMirror 6 实时编辑器、Obsidian 式 Vault 目录树 + YAML Frontmatter + 智能视图、零图床本地贴图发布、Orca 风格零配置多模型 AI 共创（Antigravity / Claude / Codex / Gemini / OpenCode 真实模型发现 + 推理强度 + 直接改稿热重载）以及共享登录态原生内置浏览器。
- **`v0.4`（规划中）** — 常驻 ACP / App-Server 长连接（秒级首字响应、思考过程与工具调用折叠卡片、行内 Diff 接受/拒绝）+ 桌面端平台协议 DOM 校验工具。

---

## 致谢

灵感与生态来自 [stablyai/orca](https://github.com/stablyai/orca)（MIT — 多模型交互范式与官方品牌图标素材）、[TrendRadar](https://github.com/sansan0/TrendRadar)、[doocs/md](https://github.com/doocs/md)、[doocs/cose](https://github.com/doocs/cose)、[mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)、[Zed](https://zed.dev) 与 [Obsidian](https://obsidian.md)。

MIT © [elysianx138](LICENSE)
