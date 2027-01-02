---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# CI runs the tests on Node 20

`.github/workflows/test.yml:15` uses Node 20, past end of life since April 2026; `dawn-publish.yml:18` uses 24. GitHub warns that `actions/checkout@v4` and `actions/setup-node@v4` target Node 20.

Fix idea: Move the test job to 24 and both actions to a release that targets Node 24.

## Done when
- All workflows pass with no Node 20 warning.
