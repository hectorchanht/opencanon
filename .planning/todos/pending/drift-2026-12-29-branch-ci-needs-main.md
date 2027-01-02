---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# Branch and PR CI depends on the commit already being on main

`test.yml` runs `--live --wait-deploy` on every push and PR. `test.js:956` wants production `/mcp` to serve `GITHUB_SHA`, and `test.js:997` wants npx (default branch) to install it. A branch waits up to 10 minutes, then fails (run 50921343777).

Fix idea: Run the live deployment checks only on `main`, the schedule and manual runs. Run offline `node test.js` on other branches and PRs.

## Done when
- A branch push passes without its commit being on `main`.
- `main` still runs every live check.
