---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# JSONL loop written five times in the client

`v1/canon.js:111,135,164,182,196` each split the text, skip blank lines and parse JSON. dup-sweep counts one clone (5 lines, 111 ≡ 135).

Fix idea: Add one private line reader in `v1/canon.js` and use it in all five places. Keep the error texts, which name the line number. Do this with the `prototype-key-maps` todo, which edits the same parsers.

## Done when
- `sweep.js repo .` reports 0 clones.
- `npm test` passes with no changed error text.
