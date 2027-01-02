---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# Ten merged worktrees left behind

Everything under `.claude/worktrees/` dated 2026-12-07 to 2026-12-28 is clean, and each branch has no commit missing from `main`.

Fix idea: Confirm no live session uses them, then `git worktree remove` and `git branch -d` each one. Never use `--force`.

## Done when
- `git worktree list` shows only the main checkout and those in use.
