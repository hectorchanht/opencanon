---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# A quoted citation marks another item as promoted

`ledgerIndex` counts every `opencanon:sha256:…` in a note (`v1/canon.js:200`), including one quoted inside the captured text. The other item then leaves `inbox --unpromoted` and `promote` refuses to prepare it.

Fix idea: Count only the citation in the note's own prefix, before `「`. Check that existing ledger notes still match.

## Done when
- `test-units.js:468` reports FIXED and is moved into `ok`.
