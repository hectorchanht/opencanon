---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# README does not describe the publish allowlist

`functions/_middleware.js:30` runs `publish` before the rate limiter: a path not on the list in `_routes.json` answers 404. README line 102 mentions the limiter only, and "Files" omits `test-units.js`, `_routes.json`, `dawn-publish.json`, `dawn-chrome.json`, `scripts/dawn-chrome.mjs`, `404.html` and `.smoke/`.

Fix idea: Update both READMEs, including how to publish a new file or a future `/v2/`.

## Done when
- Both READMEs name the allowlist and the missing files, and still match each other in structure.
