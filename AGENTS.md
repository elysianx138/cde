---
description: CDE (Creator Development Environment) workspace guardrails for zero-dependency architecture, plugin slot contracts, path safety, UI craft, and release discipline.
---

# CDE Workspace Rules

## 1. 架构边界与插件契约
- **微内核零依赖**：`server.mjs`、`public/*`、`tests/*` 保持 **零外部 npm 依赖**（纯 Node.js ESM + 原生前端）。
- **绝不硬合并上游仓库**：`TrendRadar`、`doocs/md`、`doocs/cose`、`c7s`、`mdldm-maitian` 一律作为独立外部引擎/插件，通过 `plugins/*.json`、MCP 或本地 HTTP 接入。
- **插件清单契约**：`plugins/*.json` 必须声明 `id`、`name`、`slot`（`radar` | `style` | `agent` | `publish` | `analytics`）与 `transport`（`mcp` | `local-cli` | `local-http` | `filesystem`）。

## 2. 安全与数据底线
- **路径遍历防护**：任何涉及 `articles/` 或本地资源文件的读写（含 `/api/articles/:slug/asset/:file`）必须通过 `safeJoin()` 限制在工作区根目录内，并仅允许白名单图片后缀。
- **隐私零上传**：`data/`、`local-logs/`、私人稿件与 `.env*` 永不入库；仅监听 `127.0.0.1`（除非用户显式覆盖 `CDE_HOST`）。
- **真实数据诚实原则**：离线服务显示清晰的空状态提示，严禁伪造虚假热榜、虚假阅读量或虚假状态灯。

## 3. UI 工艺与改动克制
- **严格按需改动**：未经用户明确要求，禁止擅自往界面里添加多余标签、状态灯、宣传口号或卡片汤。
- **Swiss 细线网格**：保持高数据墨水比，优先用对齐、间距、`1px` 细线和真实图形锚点（缩略图/图标/图表）建立层级。
- **SVG 横轴防碰撞**：任何图表若强制保留末位标签，必须跳过近末位标签避免重叠。

## 4. 环境命令、测试与分支纪律
- **PowerShell 5.1 语法**：命令串联使用 `;` 并检查 `$LASTEXITCODE`，禁止使用 `&&` 或 `||`。
- **测试门禁**：任何提交前必须运行且全量通过 `npm test`（`node --test tests/cde.test.mjs`）。
- **Atomic PR 与短分支**：一个分支、一个 PR 只解决一件事；使用 Conventional Commits（`feat:` / `fix:` / `chore:` / `docs:`）；未经用户明确确认不执行 `git commit` / `git push`；不擅自使用 `--admin` 绕过分支保护。
- **PR 与 Issue 模板**：开 PR 按 `.github/pull_request_template.md` 填写（Ship/Show/Ask + Context Map）；提单按 `.github/ISSUE_TEMPLATE/` 分节填写。
