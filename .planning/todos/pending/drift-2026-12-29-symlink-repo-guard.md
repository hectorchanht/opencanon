---
created: 2026-12-29
class: drift
severity: high
source: .planning/audits/drift-2026-12-29.md
---

# Repo guard is bypassed by a symlink

`targetOf` calls `gitRoot(path.dirname(s.path))` on the unresolved path (`surfaces/write.js:76`). A capture target that is, or sits under, a symlink into a git repo gets written. It needs the owner's own config to point there, plus `--apply`.

Fix idea: Resolve the file, or its nearest existing parent, with `fs.realpathSync` before `gitRoot`.

## Done when
- `test-units.js:465` reports FIXED and is moved into `ok`.
- A dangling symlink into a repo is refused too.
