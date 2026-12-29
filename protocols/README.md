# CDE Platform Compatibility Protocols (`protocols/*.json`)

Declarative **Capability Matrix** for single-source multi-platform publishing. Instead of writing hardcoded per-platform renderers, each platform declares its real sanitizer boundaries and graceful degradation rules here; `public/protocol-compiler.js` compiles the canonical Markdown AST accordingly, and `npm test` verifies every protocol against `fixtures/kitchen-sink.md`.

## Schema

```json
{
  "id": "unique-platform-id",
  "name": "平台显示名",
  "group": "media | blog | social",
  "coseId": "matching-doocs-cose-id-or-null",
  "format": "html | markdown | cards | thread",
  "delivery": ["clipboard", "cose"],
  "verified": false,
  "verifiedAt": "2026-12-29",
  "capabilities": {
    "dropLeadingH1": true,
    "allowSection": false,
    "allowFigure": false,
    "styleMode": "inline-rich | minimal | none",
    "linkMode": "keep | footnote | plain",
    "tableMode": "keep | flatten",
    "codeMode": "pre | fenced | plain",
    "maxCardChars": 210,
    "maxWeightedChars": 280
  },
  "quirks": ["实测或参考 doocs/cose 记录的平台约束"]
}
```

## Verification Workflow

1. Load the built-in Acid Test (`Ctrl+K` → `打开排版基准测试稿`) or use `fixtures/kitchen-sink.md`.
2. Sync or paste into the target platform (via `doocs/cose` or clipboard).
3. Record any stripped tags/styles in `protocols/<id>.json`, flip `"verified": true`, and update `"verifiedAt"`.
4. Run `npm test` — the conformance suite automatically compiles `fixtures/kitchen-sink.md` against every `protocols/*.json` and enforces zero contract regressions.
