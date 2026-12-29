---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# Plain {} used as a map in the client's parsers

`v1/canon.js:69,111,135,230,262`: a slug or guid named `constructor` is reported as a duplicate and fails the whole source; a tag or event of that name gets a garbage count.

Fix idea: Use `Object.create(null)` for the lookup maps. Check that returned `tags` / `events` objects still behave for callers.

## Done when
- `test-units.js:470` and `:472` report FIXED and are moved into `ok`.
- The feed and journal-cards parsers have the same test.
