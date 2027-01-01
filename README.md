<p align="center">
  <img src="assets/banner.svg" alt="CDE — Creator Development Environment" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/elysianx138/cde/releases/latest"><img src="https://img.shields.io/github/v/release/elysianx138/cde?style=flat-square&color=111111" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/kernel%20deps-0-188038?style=flat-square" alt="Zero Kernel Dependencies" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-333336?style=flat-square" alt="Node.js >= 20" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555555?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README_ZH.md"><strong>简体中文</strong></a> ·
  <a href="https://github.com/elysianx138/cde/releases/latest"><strong>Download Desktop</strong></a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#keys">Keys</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="HANDOFF.md">AI Handoff</a>
</p>

<br/>

Programmers got **Zed**, **Cursor**, and **Orca**.
Creators got five browser tabs, broken paste formatting, image-host tax, and screenshots dragged into a chat box.

**CDE (Creator Development Environment)** is a local-first AI workbench that brings the entire content lifecycle onto one calm desk — **Vault → Write & AI Co-Create → Protocol-Compiled Publish → Embedded Browser → Real Analytics** — without shipping your drafts to a cloud, asking for API keys, or locking you into a proprietary format.

---

### Why CDE?

| Pain Point | Traditional Creator Stack | CDE (`v0.3.0`) |
| :--- | :--- | :--- |
| **Manuscript Storage** | Scattered across cloud editors & browser drafts | **Local Obsidian-style Vault** — arbitrary folders, drag-and-drop tree, portable YAML Frontmatter & relative `./image.png` |
| **AI Co-Creation** | Copy-paste drafts into web chatboxes, manage API keys | **Zero-Config Split Canvas** — auto-discovers local **Antigravity (`agy`) / Claude / Codex / Gemini / OpenCode** with real model catalogs, reasoning effort, `@` refs, `/` commands, direct file editing & 1-click undo |
| **Cross-Platform Formatting** | Breaks differently on WeChat, Zhihu, Toutiao, CSDN… | **Protocol Compiler (`protocols/*.json`)** — single Markdown AST compiled deterministically per platform, verified by a built-in Acid Test |
| **Local Images** | Pay for an image host or re-upload every image manually | **Zero-Image-Host Publishing** — drag/paste local images; Desktop engine uploads them natively via segmented OS clipboard paste |
| **Final Tweaks & Login** | Alt-Tab across 9 browser tabs after publishing | **Embedded `WebContentsView` Browser** — shares the `persist:cde-platforms` session with the 9-platform publisher |
| **Core Architecture** | Heavy SaaS / opaque monolith | **Zero-Dependency Node.js ESM Microkernel** + thin Electron desktop shell with in-app SHA-256 verified auto-update |

---

## Quick Start

### Option 1 — Desktop App (Recommended)

Download the latest installer from **[GitHub Releases](https://github.com/elysianx138/cde/releases/latest)**:

- **Windows**: `CDE-0.3.0-win-x64-Setup.exe` (installer) or `CDE-0.3.0-win-x64-Portable.exe` (portable)
- **macOS**: `CDE-0.3.0-mac-arm64.dmg`

Desktop builds unlock **native 9-platform zero-image-host publishing**, the **embedded shared-session browser**, **Vault folder switcher**, and **in-app auto-updates**.

### Option 2 — Local Web Kernel (30 Seconds, Zero `npm install`)

```bash
git clone https://github.com/elysianx138/cde.git
cd cde
npm start
```

Open `http://127.0.0.1:8820`. **Zero external npm dependencies. Requires Node.js ≥ 20.**

Point CDE at any local manuscript folder with `CDE_WORKSPACE=/path/to/vault`.

---

## Core Architecture

```text
  01 VAULT      Recursive local folders, YAML Frontmatter, Smart Views (Active / Draft / Ready / Archived)
       │
  02 WRITE      CodeMirror 6 Live Preview + Docked Swappable AI Split Canvas (Antigravity / Claude / Codex / Gemini / OpenCode)
       │
  03 COMPILE    Semantic Markdown AST → 10 Platform Protocols (protocols/*.json) → Acid Test Conformance
       │
  04 PUBLISH    Desktop Native 9-Platform Publisher (zero image host) + Embedded Shared-Session Browser
       │
  05 LOOP       Optional companion plugins via MCP / HTTP: TrendRadar (:8080) · doocs/md (:8800)
```

CDE never forks or hard-merges companion repos. External tools attach cleanly via manifests in `plugins/*.json`:

| Companion | Default Port | Slot | Role |
| :--- | :--- | :--- | :--- |
| [TrendRadar](https://github.com/sansan0/TrendRadar) | `:8080` | `radar` | Multi-platform trending radar + MCP |
| [doocs/md](https://github.com/doocs/md) | `:8800` | `publish` | Optional mobile typesetting handoff |
| [doocs/cose](https://github.com/doocs/cose) | browser ext | `publish` | Browser-mode multi-platform sync fallback |
| Native WeChat review | Desktop | `analytics` | Sync in Review. Compare articles and link drafts. Agents can request read-only reports by date range or title. Results go to the selected model. |

---

## Keys

| Key | Action |
| :--- | :--- |
| `Ctrl / Cmd + K` | Command palette — switch views, jump to any draft, run actions |
| `Ctrl / Cmd + J` | Toggle docked AI split canvas |
| `Ctrl / Cmd + E` | Toggle CodeMirror 6 Live Preview / raw Markdown source |
| `Ctrl / Cmd + P` | Toggle target-platform mobile preview |
| `Ctrl / Cmd + B` | Collapse / expand Vault tree |
| `Ctrl / Cmd + S` | Save current manuscript |
| `@` / `/` in AI input | Attach Vault articles or style guide / run slash commands (`/polish`, `/titles`, `/critique`, `/lead`, `/clear`) |
| `1` – `8` | Switch views (Write · Radar · Calendar · Review · Plugins · Agents · Browser · Profile) |

---

## Documentation & AI-Native Handoff

CDE separates **human showcase docs** from **AI context maps** (inspired by [Diátaxis](https://diataxis.fr/) and matklad's `ARCHITECTURE.md`):

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — Bird's-eye view, Code Map (locate any feature without scanning the repo), and Architecture Decision Records (ADRs).
- **[HANDOFF.md](HANDOFF.md)** — Compact SBAR snapshot + standardized cross-AI handoff protocol (for Claude, Codex, Gemini, Antigravity, or human maintainers).
- **[AGENTS.md](AGENTS.md)** — Non-negotiable workspace invariants, security boundaries, and doc-drift rules.
- **[protocols/README.md](protocols/README.md)** — Platform protocol specification & Acid Test conformance guide.

Run `npm test` to verify all 16 test suites (zero-dep boundary, path-traversal & SVG sandbox, protocol conformance, frontmatter, agent runner, desktop core, and doc-drift checks).

---

## Roadmap

- **`v0.1` ✅** — Zero-dependency kernel, Swiss hairline UI, live Markdown preview, `Ctrl+K` palette, plugin slots, CI.
- **`v0.2` ✅** — Electron desktop shell, 10 platform protocols + Acid Test, native 9-platform publisher, mascot splash & recovery, SHA-256 verified in-app updater.
- **`v0.3` ✅ (current)** — CodeMirror 6 Live Preview, Obsidian-style Vault + YAML Frontmatter + Smart Views, zero-image-host local image publishing, Orca-style zero-config multi-agent split canvas (Antigravity `agy` / Claude / Codex / Gemini / OpenCode with real model catalogs, reasoning effort & direct file editing), and embedded shared-session `WebContentsView` browser.
- **`v0.4` (next)** — Persistent ACP / App-Server agent sessions (sub-second first-token streaming, collapsible Thinking & tool-call cards, inline Diff accept/reject) + Desktop Protocol DOM Inspector.

---

## Credits

Built alongside and inspired by [stablyai/orca](https://github.com/stablyai/orca) (MIT — multi-agent UX & official provider icon assets), [TrendRadar](https://github.com/sansan0/TrendRadar), [doocs/md](https://github.com/doocs/md), [doocs/cose](https://github.com/doocs/cose), [mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian), [Zed](https://zed.dev), and [Obsidian](https://obsidian.md).

MIT © [elysianx138](LICENSE)
