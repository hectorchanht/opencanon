---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# Local main is ahead of origin/main

Six commits (`e20d014` … `d473461`: tests and audits only) are on local `main` but not on GitHub, so CI does not run them. Pushing `main` deploys the site; no published file differs in these commits.

Fix idea: Push `main` and watch the test, smoke and dawn-publish runs.

## Done when
- `git rev-list --count origin/main..main` is 0.
- The three workflows pass on that commit.
