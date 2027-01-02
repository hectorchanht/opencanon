---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# No CLAUDE.md or AGENTS.md

The working rules live in README, BRIEF and file headers, so an agent session does not load them.

Fix idea: Write a short `CLAUDE.md` per `~/.claude/claude-md-standard.md`: commands, the one-client rule, the write boundary, vendored files, how to publish a file, and that a reported bug gets a todo.

## Done when
- The file exists, and each rule in it points to the code or test that enforces it.
