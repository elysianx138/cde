# CDE Architecture (`v0.1`)

## 1. Design Philosophy

> **Harness inside. Creator workbench outside. Everything is a plugin.**

`CDE` is a thin **microkernel** that turns independent open-source creator tools into one continuous flywheel:

```text
[radar] → [style] → [agent / writing] → [publish] → [analytics]
   ↑                                                      │
   └─────────────────── feedback loop ────────────────────┘
```

It intentionally does **not** fork or merge upstream tools (`TrendRadar`, `doocs/md`, `doocs/cose`, `c7s`). Each engine remains independent, upgradeable, and replaceable through standard manifests and MCP.

## 2. Microkernel Boundaries

The CDE kernel owns only **4 responsibilities**:

1. **Article Contexts & State Machine**: Manages isolated per-article folders (`articles/<slug>/`) with a single `article.json` manifest (the creator equivalent of a Git worktree).
2. **Local Agent Harness**: Launches and streams the user's already-authenticated local CLI agent (**Gemini CLI / Antigravity** primary; `codex`, `claude`, and optional BYOK adapters pluggable), passing the article folder as `cwd` and injecting style cards + MCP configs automatically.
3. **Plugin & MCP Registry**: Discovers `plugins/*.json` manifests, tracks health/connection status, and wires MCP servers into agent sessions so creators never have to hand-edit `mcp.json`.
4. **Doocs-Inspired Shell UI (Calm by Default, Harness on Demand)**:
   - **Top bar**: clean menu (`文件` · `视图` · `插件` · `样式` · `帮助`), compact plugin status dots (`Radar` · `Doocs` · `c7s` · `Gemini`), and primary actions (`复制` · `发布` · `样式` · raw terminal toggle).
   - **Left (narrow)**: single active tree switcher (`文章` · `热点` · `风格卡` · `复盘`) — never stacked into a noisy IDE sidebar.
   - **Center**: spacious, distraction-free Markdown editor.
   - **Right**: **multi-platform mobile preview** (`公众号 375px` · `小红书 3:4 卡片` · `𝕏 Thread`) with live style switching.
   - **Floating `✦` AI Drawer**: tucked on the editor/preview divider (matching Doocs's calm feel). Opens Gemini / Antigravity chat on demand (with a pin-to-dock toggle) where MCP tool calls stay **humanized & collapsed by default**.

> **Delivery Strategy**: **v0.1 starts as a local Web app (`127.0.0.1:8820`)** so the UI ships fast and stays 100% reusable. A thin Tauri / Electron desktop wrapper (for embedded Webview logins to web-based AI and creator platforms) is planned for **v1.0**.

## 3. Extension Slots & `plugin.json` Contract

Every plugin declares a single slot:

- `radar` — trend & topic discovery
- `style` — benchmark profiles & editorial rules
- `agent` — local CLI agent or LLM adapter
- `publish` — rendering, typesetting & multi-platform distribution
- `analytics` — post-publish metrics, deltas & attribution

### Minimal `plugin.json` Schema

```json
{
  "id": "unique-plugin-id",
  "name": "Human Readable Name",
  "slot": "radar | style | agent | publish | analytics",
  "transport": "mcp | local-cli | local-http | filesystem",
  "mcp": {
    "command": "npx",
    "args": ["-y", "@scope/server"],
    "env": {}
  },
  "ui": {
    "tabTitle": "Optional Center Tab Name",
    "url": "http://127.0.0.1:PORT"
  },
  "hooks": {
    "before_topic": [],
    "after_draft": [],
    "after_publish": []
  }
}
```

Default reference manifests live under [`./plugins/`](./plugins/).

## 4. Article State Machine (`article.json`)

Each article lives in its own context folder (`articles/<slug>/`):

```text
idea → benchmarked → drafting → ready → published → reviewed
```

```json
{
  "slug": "example-article",
  "title": "Example Title",
  "status": "drafting",
  "source": {
    "type": "radar | manual | review",
    "ref": "optional-topic-or-article-id"
  },
  "styleProfile": "profiles/default.md",
  "draft": "draft.md",
  "targets": ["wechat", "x"],
  "publishedAt": null,
  "analyticsRef": null,
  "updatedAt": "2026-12-29T14:47:00+08:00"
}
```

## 5. Primary Agent Adapter: Gemini / Antigravity

- **Default**: local Gemini CLI / Antigravity workflow session (`plugins/agent-gemini.json`).
- **Context injection on launch**:
  - Working directory set to `articles/<slug>/`
  - Selected `styleProfile` rules loaded as context
  - Enabled `radar` and `analytics` MCP servers auto-mounted
- **Presentation rule**: surface high-level status lines in chat (e.g., `✓ Fetched 7-day movers from c7s`); keep raw JSON payloads and terminal stdout collapsed behind a single click / builder mode toggle.

## 6. v0.1 Roadmap

1. **Step 1 — Contracts** *(done)*: standalone `cde/` folder, `README.md`, `ARCHITECTURE.md`, and 5 default plugin manifests.
2. **Step 2 — Minimal Local Web Kernel** (`127.0.0.1`): zero-bloat Node ESM server + three-pane UI reading `articles/`, checking plugin health (`TrendRadar` / `Doocs` / `c7s`), editing/previewing drafts, and triggering `doocs-md` handoff.
3. **Step 3 — Local Agent Streaming**: spawn Gemini / Antigravity sessions per article context with auto-mounted MCP servers and collapsible tool-call cards.
