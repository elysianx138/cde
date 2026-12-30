---
description: CDE (Creator Development Environment) workspace guardrails for zero-dependency architecture, plugin slot contracts, path safety, UI craft, AI handoff hygiene, and release discipline.
---

# CDE Workspace Rules

## 1. 架构边界与插件契约
- **微内核零安装 + 精选开源打包**：根 `package.json` 保持零运行时安装依赖；底层成熟基础设施（`CodeMirror 6`、`js-yaml`、`marked`、`highlight.js`、`diff`）统一在 `editor-bundle/` 锁版本并用 `esbuild` 预打包成自包含 ESM 到 `public/vendor/`，避免手搓脆弱轮子同时保证桌面端与 `node server.mjs` 开箱即用。
- **绝不硬合并上游仓库**：`TrendRadar`、`doocs/md`、`doocs/cose`、`c7s`、`mdldm-maitian` 一律作为独立外部引擎/插件，通过 `plugins/*.json`、MCP 或本地 HTTP 接入。
- **插件清单契约**：`plugins/*.json` 必须声明 `id`、`name`、`slot`（`radar` | `style` | `agent` | `publish` | `analytics`）与 `transport`（`mcp` | `local-cli` | `local-http` | `filesystem`）。
- **桌面端打包同步**：任何被 `server.mjs` 直接导入的新根目录模块，必须同步登记到 `desktop/package.json` 的 `extraResources`。

## 2. 安全与数据底线
- **路径遍历防护**：任何涉及 `articles/` 或本地资源文件的读写（含 `/api/articles/:slug/asset/:file`）必须通过 `safeJoin()` 限制在工作区根目录内，并仅允许白名单图片后缀。
- **隐私零上传**：`data/`、`local-logs/`、私人稿件与 `.env*` 永不入库；仅监听 `127.0.0.1`（除非用户显式覆盖 `CDE_HOST`）。
- **真实数据诚实原则**：离线服务显示清晰的空状态提示，严禁伪造虚假热榜、虚假阅读量、虚假状态灯或硬编码过时模型版本号。

## 3. UI 工艺与改动克制
- **严格按需改动**：未经用户明确要求，禁止擅自往界面里添加多余标签、状态灯、宣传口号、引导卡片或无真实后端支撑的假滑块。
- **Swiss 细线网格**：保持高数据墨水比，优先用对齐、间距、`1px` 细线和真实图形锚点（缩略图/图标/图表）建立层级。
- **SVG 横轴防碰撞**：任何图表若强制保留末位标签，必须跳过近末位标签避免重叠。

## 4. 环境命令、测试与分支纪律
- **PowerShell 5.1 语法**：命令串联使用 `;` 并检查 `$LASTEXITCODE`，禁止使用 `&&` 或 `||`。
- **测试门禁**：任何提交前必须运行且全量通过 `npm test`（`node --test tests/cde.test.mjs`）。
- **Atomic PR 与短分支**：一个分支、一个 PR 只解决一件事；使用 Conventional Commits（`feat:` / `fix:` / `chore:` / `docs:`）；未经用户明确确认不执行 `git commit` / `git push`；不擅自使用 `--admin` 绕过分支保护。
- **PR 与 Issue 模板**：开 PR 按 `.github/pull_request_template.md` 填写（Ship/Show/Ask + Context Map）；提单按 `.github/ISSUE_TEMPLATE/` 分节填写。

## 5. AI 交接与文档漂移门禁（Progressive Disclosure）
- **会话启动先读索引**：新接手的 AI 应首先读取 `HANDOFF.md`（≤ 180 行），按其 Task → File Router 精准定位目标文件，**禁止盲目全仓扫库**；仅在涉及跨模块架构时再读 `ARCHITECTURE.md`。
- **统一交接标准**：任何新增/重命名/删除核心模块或发版时，必须按 `HANDOFF.md` 内置的 SBAR 模板同步更新 `HANDOFF.md`（保持 ≤ 180 行、禁写易过时行号）与 `ARCHITECTURE.md` 代码地图。
- **Doc-Drift 门禁**：`npm test` 自动校验 `HANDOFF.md` 与 `ARCHITECTURE.md` 中引用的所有仓库文件路径真实存在、无死链；校验不通过不得提交。
