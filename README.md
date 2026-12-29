<p align="center">
  <img src="assets/banner.svg" alt="CDE — Creator Development Environment" width="100%" />
</p>

<p align="center">
  <a href="README_ZH.md"><strong>简体中文</strong></a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#plugins">Plugins</a> ·
  <a href="#keys">Keys</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="LICENSE">MIT</a>
</p>

<br/>

Programmers got Zed, Cursor, and terminals.
Writers got five browser tabs, broken paste formatting, and screenshots dragged into a chat box.

**CDE** is a local-first workbench that wires the whole content loop onto one desk — **trends → voice → draft → publish → real analytics** — without copying a single repo, taking your passwords, or shipping your drafts to a cloud.

It doesn't replace the tools you already like. It hosts them.

```text
  01 RADAR      TrendRadar / RSSHub / any MCP
       │
  02 STYLE      plain Markdown voice cards in profiles/
       │
  03 WRITE      live-highlighted MD, real local images, phone preview
       │
  04 PUBLISH    doocs/md · doocs/cose · Ghost · your own script
       │
  05 REVIEW     c7s (WeChat & X deltas, long-tail reads, MCP)
       └─────────────────────────────────────── feeds back into 01
```

---

## Quick Start

```bash
git clone https://github.com/elysianx138/cde.git
cd cde
npm start
```

Open `http://127.0.0.1:8820`. **Zero npm dependencies. Node.js ≥ 20.**

Point it at any folder of drafts with `CDE_WORKSPACE=/path/to/workspace`.
Companion tools are optional — run what you want, leave the rest off:

| Service | Default port | Role |
| :--- | :--- | :--- |
| [TrendRadar](https://github.com/sansan0/TrendRadar) | `:8080` | Multi-platform trending radar + MCP |
| [doocs/md](https://github.com/doocs/md) | `:8800` | Mobile typesetting & handoff |
| [c7s](https://github.com/elysianx138/c7s) | `:8810` | Local WeChat & X analytics + MCP |

---

## Keys

| Key | Action |
| :--- | :--- |
| `Ctrl / Cmd + K` | Command palette — jump anywhere, open any draft |
| `Ctrl / Cmd + J` | Toggle AI drawer (Gemini / Antigravity) |
| `Ctrl / Cmd + P` | Toggle mobile preview with real local images |
| `Ctrl / Cmd + B` | Collapse manuscript list |
| `Ctrl / Cmd + S` | Save |
| `1` – `5` | Switch views (outside editor focus) |

---

## Plugins

Nothing is hardcoded into the kernel. Drop a manifest in `plugins/`:

```json
{
  "id": "c7s-analytics",
  "name": "c7s Creator Analytics",
  "slot": "analytics",
  "transport": "mcp",
  "mcp": { "command": "npx", "args": ["-y", "@elysianx/c7s"] },
  "ui": { "tabTitle": "Review", "url": "http://127.0.0.1:8810" },
  "hooks": { "before_topic": ["get_account_overview", "get_recent_movers"] }
}
```

Valid slots: `radar` · `style` · `agent` · `publish` · `analytics`.
Run `npm test` to verify all plugin contracts, path-safety invariants, and assets.

---

## Roadmap

- **`v0.1` (now)** — Zero-dependency kernel, 52px icon rail, hairline grid, live Markdown highlighting, real local image previews, `Ctrl+K` palette, `TrendRadar` slot, CI & ruleset.
- **`v0.2`** — Stream local CLI agents (**Gemini / Antigravity** first) directly inside the drawer with auto-mounted MCP servers.
- **`v0.3`** — Unified `project.json` for **articles + video** cross-posting (taking the best ideas from [mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)).
- **`v1.0`** — Optional Tauri/Electron shell with embedded Webviews for non-CLI creators.

---

## Credits

Built alongside and inspired by [TrendRadar](https://github.com/sansan0/TrendRadar), [doocs/md](https://github.com/doocs/md), [doocs/cose](https://github.com/doocs/cose), [mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian), [Zed](https://zed.dev), and [Ulysses](https://ulysses.app).

MIT © [elysianx138](LICENSE)
