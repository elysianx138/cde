# CDE — Creator Development Environment

> **IDE is for code. CDE is for content.**

`CDE` is a **local-first, plugin-driven AI workbench** for content creators.

- **Harness inside**: orchestrates your local AI agent (**Gemini / Antigravity** first, pluggable with `codex`, `claude`, etc.), isolates each article as its own context (like a Git worktree), and automatically wires MCP servers.
- **Creator workbench outside**: a calm, three-pane interface (`Pipeline` · `Editor / Preview / Data` · `AI Chat`) where tool calls stay cleanly collapsed by default—and raw terminal/MCP inspection stays one toggle away for builders.
- **Everything is a plugin**: no monolithic rewrites, no vendor lock-in. Every stage of the content flywheel is a swappable slot connected via MCP, local HTTP, or simple file contracts.

## The 5 Extension Slots

| Slot | Purpose | Default / Reference Plugin | Swappable With |
| :--- | :--- | :--- | :--- |
| `radar` | Hot topics & trend discovery | [TrendRadar](https://github.com/sansan0/TrendRadar) (MCP) | RSSHub, DailyHotApi, custom crawlers |
| `style` | Benchmark analysis & voice cards | Local Markdown `profiles/` | Obsidian, Notion, vector stores |
| `agent` | Conversation, drafting & review | **Gemini / Antigravity** | Codex, Claude Code, BYOK API |
| `publish` | Typesetting & multi-platform sync | [doocs/md](https://github.com/doocs/md) + [doocs/cose](https://github.com/doocs/cose) | Ghost, Hugo, Notion, custom APIs |
| `analytics` | Performance tracking & feedback loop | [c7s](https://github.com/elysianx138/c7s) (MCP) | GA4, Plausible, custom DBs |

## Status

`v0.1` architecture & plugin contracts locked. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the microkernel design, `plugin.json` specification, `article.json` state machine, and roadmap.
