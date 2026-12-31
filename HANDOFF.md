# CDE AI Handoff (`HANDOFF.md`)

> **Read this file first.** Designed for any AI agent (Antigravity, Claude, Codex, Gemini, OpenCode) or human maintainer to orient in one read without scanning the repository. Hard cap: **≤ 180 lines**. No fragile line numbers.

---

## 1. SBAR Snapshot

- **Situation**: `v0.3.3` is releasing on `main` (pure Obsidian Vault flat `*.md` + `./assets/` storage, Obsidian compact single-line file tree, unified multi-tab workspace + Orca-style `+` Omni Tab Launcher, centered writing paper + collapsible Properties, lightweight right AI sidebar, and creator-friendly Chinese `CHANGELOG.md` updater notes). All test suites pass (`npm test`).
- **Background**: CDE is a zero-dependency Node.js ESM microkernel (`server.mjs`, `127.0.0.1:8820`) wrapped in a thin Electron 35 shell (`desktop/`). Core pillars shipped in `v0.3.0`: Obsidian-style Vault + YAML Frontmatter, CodeMirror 6 Live Preview, 10-platform Protocol Compiler + Acid Test, 9-platform zero-image-host Desktop Publisher, shared-session `WebContentsView` Embedded Browser, and Orca-style zero-config local CLI Agent split canvas (`agy`, `claude`, `codex`, `gemini`, `opencode`).
- **Assessment**:
  - Local CLI agents currently spawn per turn (reliable & zero-dep, but cold-starts take 10–30s when user CLIs reconnect MCP servers).
  - Native `WebContentsView` renders above HTML DOM — any new modal/overlay in `public/app.js` MUST call `syncBrowserViewportBounds()` on open and close.
  - Packaged Electron apps copy `server.mjs` and `agent-runner.mjs` via `desktop/package.json` `extraResources`; any new root `.mjs` imported by `server.mjs` MUST be added there or desktop startup will crash.
- **Recommendation (Next Milestone — `v0.4.0`)**:
  1. Persistent ACP / App-Server agent sessions (`agy acp`, `codex app-server`, `claude stream-json`) for sub-second streaming, collapsible Thinking/Tool-call cards, and inline Diff accept/reject.
  2. Desktop Protocol DOM Inspector to audit live platform editor selectors against `protocols/*.json`.

---

## 2. Task → File Router (`llms.txt` Style)

| If you need to… | Open these files first |
| :--- | :--- |
| Change HTTP routes, Vault FS, image upload, SSE chat | `server.mjs` |
| Add/fix CLI agents, model discovery, effort flags, Windows spawn | `agent-runner.mjs` |
| Modify UI layout, AI composer, Vault tree, browser pane, modals | `public/index.html`, `public/app.js`, `public/styles.css` |
| Fix YAML Frontmatter parsing, status, or distribution ledger | `public/frontmatter.js` |
| Fix Markdown AST, platform formatting, or Acid Test rules | `public/publish.js`, `public/protocol-compiler.js`, `protocols/*.json`, `fixtures/kitchen-sink.md` |
| Edit CodeMirror 6 or curated OSS kit (`js-yaml`, `marked`, `highlight.js`, `diff`) | `editor-bundle/src/index.js`, `editor-bundle/src/oss-kit.js` → `public/vendor/cm6-editor.js`, `public/vendor/oss-kit.js` |
| Change Electron window, IPC, Vault switcher, or packaging | `desktop/main.mjs`, `desktop/preload.cjs`, `desktop/package.json` |
| Fix 9-platform native publishing or loopback/URL security | `desktop/publisher-core.mjs`, `desktop/publisher.mjs` |
| Fix embedded `WebContentsView` browser tabs/bounds/launchpad | `desktop/browser-core.mjs`, `desktop/browser.mjs` |
| Fix in-app auto-updater or mascot splash/recovery screens | `desktop/updater-core.mjs`, `desktop/updater.mjs`, `desktop/splash.mjs` |
| Add tests or check CI/release pipelines | `tests/cde.test.mjs`, `.github/workflows/ci.yml`, `.github/workflows/release.yml` |
| Check architecture decisions or workspace red lines | `ARCHITECTURE.md`, `AGENTS.md` |

---

## 3. Verified Commands (Windows PowerShell 5.1)

- Run test gate: `npm test` (runs `node --test tests/cde.test.mjs`, ~4s; **must pass before any commit**).
- Start local kernel: `node server.mjs` (serves `http://127.0.0.1:8820`, respects `CDE_WORKSPACE`).
- Rebuild vendor bundles (`cm6-editor.js` + `oss-kit.js`): `cd editor-bundle; npm run build`.
- Chain commands in PowerShell 5.1 with `;` and `$LASTEXITCODE` (never `&&` or `||`).

---

## 4. Non-Obvious Gotchas (Do Not Re-Introduce)

1. **Windows `.cmd` spawning**: `claude`, `codex`, `gemini`, `opencode` are `.cmd` shims on Windows; always spawn via `cmd.exe /d /s /c` with `windowsVerbatimArguments: true` and terminate via `taskkill /pid <pid> /t /f`.
2. **Verified CLI flags (tested live)**:
   - `agy`: native `.exe`; requires `--print <prompt>` in argv (not stdin); `--output-format text --mode accept-edits --model <id>`.
   - `codex`: `exec --skip-git-repo-check -s workspace-write -m <slug> -c model_reasoning_effort=<level> -` (no `--full-auto`, no quotes around effort).
   - `claude`: `-p --output-format text --permission-mode acceptEdits --model <alias> --effort <level>`.
3. **Never hardcode model versions**: Read real catalogs (`agy models`, `~/.codex/models_cache.json`, `opencode models`, `~/.claude/settings.json`).
4. **Node 24 SSE abort**: Listen on `res.on('close')` with `!res.writableEnded`, NOT `req.on('close')`.
5. **Loopback / SSRF guard**: `isLoopbackHostname()` in `desktop/publisher-core.mjs` must block `localhost.`, `[::]`, `[::1]`, and IPv4-mapped IPv6 (`::ffff:7f00:1`, `::ffff:0:0`).
6. **Pure Obsidian Vault (zero legacy)**: Selected folder IS the Vault root (`ARTICLES_DIR = WORKSPACE_ROOT`); never inject `articles/`, never create `<slug>/article.md` bundles or `article.json`; uploaded images go into `./assets/` next to the `.md` file.
7. **Windows Node 24 `fs.rmSync` non-ASCII crash**: `fs.rmSync(path, { recursive: true, force: true })` can fastfail (`0xC0000409`) on Chinese directory paths in Node 24 on Windows; use `removeDirTree()` (`readdirSync` + `unlinkSync` + `rmdirSync`) in `server.mjs`.
8. **Zero-Chrome UI restraint**: Never add unrequested prompt chips, welcome banners, decorative badges, or fake sliders.

---

## 5. Standard Maintenance Protocol (For Every AI)

When completing a feature PR, adding/renaming/removing files, or cutting a release:
1. Update **Section 1 (SBAR Snapshot)** with the new release/milestone state and any newly discovered gotchas in **Section 4**.
2. Update **Section 2 (Task → File Router)** and `ARCHITECTURE.md` if any file path changed.
3. Keep `HANDOFF.md` **≤ 180 lines**, plain factual prose, **zero line numbers**.
4. Run `npm test` — the built-in **Doc-Drift Gate** verifies every repo file path referenced in `HANDOFF.md` and `ARCHITECTURE.md` exists on disk.
