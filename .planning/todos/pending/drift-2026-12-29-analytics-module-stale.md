---
created: 2026-12-29
class: drift
severity: medium
source: .planning/audits/drift-2026-12-29.md
---

# Inlined Dawn Analytics is v1.3.0, canonical is v1.5.0

`index.html:167-169` requires a byte-for-byte copy of `hectorchanht/dawn-analytics` `browser/dawn-analytics.js`. The copy is two minor versions behind and no check here notices.

Fix idea: Re-inline the canonical file, then run its `scripts/check-inline.mjs` in this repo's CI. Reuse that script; do not write another.

## Done when
- The inline block equals the canonical file.
- CI fails when it does not.
