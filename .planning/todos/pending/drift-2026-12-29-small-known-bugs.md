---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# Four small known bugs

1. The title cut can split a surrogate pair (`surfaces/write.js:56`).
2. URLs keep sentence punctuation (`surfaces/write.js:58`).
3. `propose_capture` with text `-` returns an owner line that reads stdin (`surfaces/write.js:141`).
4. `scripts/dawn-chrome.mjs:18` passes a URL-encoded repo path.

Fix idea: Cut by code point; trim trailing `.,;`; refuse a lone `-`; use `fileURLToPath`.

## Done when
- `test-units.js:339`, `:341`, `:474` and `:507` report FIXED and are moved into `ok`.
