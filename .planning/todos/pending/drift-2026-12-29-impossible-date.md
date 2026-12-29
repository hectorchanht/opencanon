---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# promote accepts an impossible --date

`surfaces/promote.js:235` relies on `Date.parse`, which rolls `2026-02-31` over to 3 March. Card, guid and feed then disagree in the change offered to the owner.

Fix idea: Also require `new Date(d).toISOString().slice(0, 10) === d`.

## Done when
- `test-units.js:539` reports FIXED and is moved into `ok`.
