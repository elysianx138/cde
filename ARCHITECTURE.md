# CDE Architecture (`v0.3.4`)

> **Bird's-Eye View**: CDE (Creator Development Environment) is a zero-dependency Node.js ESM microkernel wrapped in a thin Electron desktop shell. It connects local Markdown vaults, multi-engine CLI AI agents, a 10-platform protocol compiler, a native zero-image-host publisher, and an embedded shared-session browser without hard-merging external tools.

---

## 1. System Topology

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  Electron Desktop Shell (`desktop/main.mjs` + `desktop/preload.cjs`)     │
│  ├─ Mascot Splash & Error Recovery (`desktop/splash.mjs`)                │
│  ├─ Native 9-Platform Publisher (`desktop/publisher.mjs`, `*-core.mjs`)  │
│  ├─ Embedded Multi-Tab Browser (`desktop/browser.mjs`, `*-core.mjs`)     │
│  └─ SHA-256 Verified In-App Updater (`desktop/updater.mjs`, `*-core.mjs`)│
│         ▲  Trusted loopback IPC (`127.0.0.1` + `persist:cde-platforms`)  │
└─────────┼─────────────────────────────────────────────────────────────────┘
          ▼
┌───────────────────────────────────────────────────────────────────────────┐
│  Zero-Dependency Local Kernel (`server.mjs`, `127.0.0.1:8820`)            │
│  ├─ Vault FS & Frontmatter CRUD (`public/frontmatter.js`, `safeJoin()`)  │
│  ├─ Local CLI Agent Runner (`agent-runner.mjs` → agy/claude/codex/...)   │
│  ├─ Plugin Health & Protocol Loader (`plugins/*.json`, `protocols/*.json`)│
│  └─ Static Native Frontend (`public/index.html`, `app.js`, `styles.css`) │
└───────────────────────────────────────────────────────────────────────────┘
          │  Optional external engines (never forked or hard-merged)
          ▼
   TrendRadar (:8080) · doocs/md (:8800) · doocs/cose (ext)
```

---

## 2. Code Map

See [plugin migration](PLUGIN_ARCHITECTURE.md) for the baseline audit, implemented contracts and remaining boundaries.
- `plugin-host.mjs` validates local packages and persists per-Vault policy. `server.mjs` filters connector probes and gates routes. `desktop/main.mjs` acknowledges policy changes and owns native resources. `style-plugin.mjs` reads writing profiles on demand.
- `public/plugin-catalog.js` maps official IDs to views, shortcuts and connectors. `public/plugin-runtime.js` owns activation, cancellation and teardown. `public/plugin-center.js` manages discovery and switches. `public/local-plugin.js` displays data-only templates such as `examples/brief.cde.json`.
- `public/profile-plugin.js`, `public/calendar-plugin.js` and `public/radar-plugin.js` own optional views. `public/files-plugin.js` renders the tree and `public/editor-plugin.js` owns CodeMirror.
- `public/assistant-plugin.js` owns streamed turns and uses the scoped services of `public/review-plugin.js`. `public/browser-plugin.js` owns browser controls and `public/distribution-plugin.js` owns publication UI and queue orchestration.

### Kernel & Agent Harness (Zero External Dependencies)
- `server.mjs` — HTTP + SSE server (`127.0.0.1:8820`), Vault CRUD, local images, protocols and plugins. Stores chats, preferences and attachments under `~/.cde/chats/<workspace hash>/`. Converts delimited Markdown replies into review proposals and checks the original body again on acceptance.
- `agent-runner.mjs` — Zero-config local CLI discovery (`agy`, `claude`, `codex`, `gemini`, `opencode`), real local model catalog probing (`agy models`, `~/.codex/models_cache.json`, `opencode models`, `settings.json`), model-family grouping, effort flag mapping, Windows `.cmd` verbatim-arg spawning, and `taskkill /t /f` process-tree cleanup.
- `tests/cde.test.mjs` — Single-command verification gate (`npm test`) covering zero-dep invariant, syntax checks, HTTP path-traversal/SVG sandbox, AST/protocol Acid Test, frontmatter, agent runner, desktop core modules, and Doc-Drift link verification.

### Native Frontend (`public/`)
- `public/index.html` — 8-view application shell (Write, Radar, Calendar, Review, Plugins, Agents, Browser, Profile), docked swappable AI split canvas, and modals.
- `public/styles.css` — Swiss hairline grid design system, resizable split-pane layout, custom minimal scrollbars, and Zero-Chrome component styles.
- `public/app.js` — Host bindings, workspace state, shared AI sidebar/tab, searchable conversations, local preference detection, attachments, structured quotes, message queue, quota cache, browser bounds and update controller. It restores pending edits by article and submits accepted changes with the original body for conflict detection.
- `public/frontmatter.js` — YAML Frontmatter parser/serializer powered by `js-yaml` (`public/vendor/oss-kit.js`), shared by `server.mjs` and browser code (preserves arbitrary nested Obsidian properties and distribution ledger).
- `public/publish.js` — Semantic Markdown AST parser, HTML/plain-text normalizers, and relative `./image.png` asset resolver.
- `public/protocol-compiler.js` — Deterministic per-platform compiler and Acid Test conformance checker driven by `protocols/*.json`.
- `public/cose-bridge.js` — Browser-mode `window.postMessage` bridge for `doocs/cose` extension fallback + safe external URL guards.
- `public/live-editor.js` — Pure Markdown block-splitting and safe Live Preview helper.
- `public/vendor/cm6-editor.js` — Pre-built CodeMirror 6 ESM from `editor-bundle/src/index.js`. A separate read-only editor state displays draft text, deleted blocks and inline controls without triggering autosave.
- `public/vendor/oss-kit.js` — Pre-built self-contained ESM bundle of curated open-source core libraries (`js-yaml`, `marked`, `highlight.js`, `diff`; built via `editor-bundle/src/oss-kit.js`) powering YAML Frontmatter, safe AI Markdown/code rendering, and line-level AI edit diffs.
- `public/assets/agent-icons/antigravity.png` & `public/assets/agent-icons/gemini.png` — Official offline provider marks adapted from `stablyai/orca` (MIT).

### Electron Desktop Shell (`desktop/`)
> Every desktop subsystem splits pure logic (`*-core.mjs`, tested directly under Node in `tests/cde.test.mjs`) from Electron runtime bindings (`*.mjs`).

- `desktop/main.mjs` — Bootstraps mascot splash immediately, spawns bundled `server.mjs`, validates trusted IPC senders, manages Vault switching, menus, and clean shutdown.
- `editor-bundle/build-c7s.mjs` packages the external c7s web dashboard with `editor-bundle/src/c7s-source.js` as `public/vendor/review.js` with `editor-bundle/src/review.css` and `editor-bundle/src/review-actions.js`. Rebuild with `node editor-bundle/build-c7s.mjs <c7s checkout>`. The scoped view hands selected metrics to chat. `public/review-query.js` implements read-only agent queries. `desktop/wechat-report.mjs` combines batch stats with the c7s parsers in `desktop/wechat-parsers.mjs`.
- `desktop/analytics.mjs` and `desktop/analytics-core.mjs` — native WeChat batch reports registered via `plugins/analytics-native.json`. Trusted IPC reads the last workspace snapshot in Electron userData. Explicit @公众号 messages attach metrics to the selected agent.
- `desktop/preload.cjs` — Minimal `contextBridge` API (`window.cdeDesktop`) exposing publisher, browser, updater, and workspace chooser.
- `desktop/publisher-core.mjs` & `desktop/publisher.mjs` — 9-platform native publishing engine sharing `persist:cde-platforms`, loopback/scheme guards (`isLoopbackHostname`, `isSafePlatformNavUrl`), and segmented OS clipboard image pasting.
- `desktop/browser-core.mjs` & `desktop/browser.mjs` — Multi-tab `WebContentsView` embedded browser sharing `persist:cde-platforms`, iframe/redirect navigation guards, and 9-platform Launchpad.
- `desktop/updater-core.mjs` & `desktop/updater.mjs` — SemVer comparison, pinned GitHub Release download allowlist, SHA-256 digest verification, and OS installer launcher.
- `desktop/splash.mjs` — Zero-blank-screen mascot splash and crash/load-failure recovery screens.
- `desktop/package.json` — Electron 35 + `electron-builder` packaging manifest (`extraResources` bundles `server.mjs`, `plugin-host.mjs`, `style-plugin.mjs`, `agent-runner.mjs`, `public/`, `plugins/`, `protocols/`, `fixtures/`, `assets/`).

### Protocols, Plugins & Fixtures
- `protocols/README.md` & `protocols/*.json` — Declarative formatting & desktop publishing protocols for 10 platforms (`wechat`, `zhihu`, `toutiao`, `juejin`, `csdn`, `baijiahao`, `sohu`, `wangyihao`, `xiaohongshu`, `x`).
- `plugins/*.json` — Built-in and external integration manifests declaring `id`, `name`, `slot`, and `transport`. The kernel currently detects availability; individual features still own their wiring.
- `fixtures/kitchen-sink.md` — Built-in Acid Test manuscript exercising every Markdown construct and local image path.

---

## 3. Architecture Decision Records (ADRs)

### ADR-01: Zero External Dependencies in the Kernel
- **Context**: Creators want a fast, inspectable, future-proof local tool that runs on Node ≥ 20 without `node_modules` supply-chain churn.
- **Decision**: Keep root `package.json`, `server.mjs`, `agent-runner.mjs`, `public/*`, and `tests/*` strictly zero-dependency. Isolate Electron (`desktop/`) and the offline CM6 bundler (`editor-bundle/`) in sub-packages.
- **Consequences**: Instant `npm start` / `npm test` (< 5s); pure `*-core.mjs` helpers stay unit-testable without booting Electron.

### ADR-02: Thin Electron Shell Over Tauri (for `v0.2–v0.3`)
- **Context**: Native 9-platform publishing and embedded post-publish tweaking require a unified Chromium session (`persist:cde-platforms`), native clipboard image paste, and `WebContentsView` layering across Windows & macOS.
- **Decision**: Wrap the Node microkernel in a minimal Electron 35 shell (`desktop/`).
- **Consequences**: Larger installer binary than Tauri, but consistent Chromium DOM/clipboard behavior across all 9 Chinese creator platforms and zero Rust toolchain friction.

### ADR-03: Pure Obsidian Vault Storage (Flat `*.md` + YAML Frontmatter + `./assets/`)
- **Context**: Injecting an `articles/` wrapper or `<slug>/article.md` page bundles breaks Obsidian vault interoperability and pollutes the user's folder structure.
- **Decision**: The selected workspace folder IS the Vault root directly (`ARTICLES_DIR = WORKSPACE_ROOT`). Every article is a flat `<title>.md` file in its folder with YAML Frontmatter (`public/frontmatter.js`) for status and distribution ledger; uploaded/pasted images live in `<articleDir>/assets/` and are referenced via portable `./assets/<file>` relative links. Zero legacy `articles/` or `article.json` bundle fallback.
- **Consequences**: Any folder of Markdown files is immediately a 100% native Obsidian / Git Vault with zero CDE-specific folder clutter.

### ADR-04: Declarative Platform Protocols + Zero-Image-Host Native Paste
- **Context**: Hardcoding per-platform formatting hacks or forcing creators to maintain cloud image hosts causes recurring breakage and friction.
- **Decision**: Compile a single Markdown AST against declarative `protocols/*.json` rules verified by `fixtures/kitchen-sink.md`; in Desktop mode, split local images into segments and paste them via Electron's native `clipboard.writeImage` + `webContents.paste()`.
- **Consequences**: New platform quirks become small JSON rule updates verified by `npm test`, and local images publish cleanly without external image hosts.

### ADR-05: Zero-Config Local CLI Agents Over Built-in API-Key Billing
- **Context**: Power creators already pay for and authenticate Antigravity (`agy`), Claude Code, Codex, Gemini CLI, or OpenCode locally.
- **Decision**: Use one local Codex app-server for chat, steering and quota queries. Other agents use per-turn CLI processes. Request the linked article as a Markdown proposal for the author to review.
- **Consequences**: CDE handles saving proposed edits even in read-only agent sessions. Native tools retain their CLI permissions.
