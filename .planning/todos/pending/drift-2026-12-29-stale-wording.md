---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# Wording left over from the first slice

`BRIEF.md:37` calls the store `canon.js` (now `v1/canon.js`). `v1/canon.js:1,10` and `README.en.md:114` (same line in `README.md`) still speak of the first or current "slice".

Fix idea: Correct the words only. Any edit to `v1/canon.js` changes the published file's MD5, so ship it together with another client change.

## Done when
- The three files describe the store as it is at step 10.
