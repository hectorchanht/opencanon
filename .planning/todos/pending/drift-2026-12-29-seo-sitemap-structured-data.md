---
created: 2026-12-29
class: drift
severity: low
source: .planning/audits/drift-2026-12-29.md
---

# No sitemap entry and no structured data

`/sitemap.xml` answers 404 and the sitemap on dawnstudio.app has no OpenCanon entry. `index.html` has a canonical URL and social tags but no JSON-LD.

Fix idea: Look for a shared Dawn way to do both first. A new `/sitemap.xml` must go on the `_routes.json` allowlist.

## Done when
- The page is listed in a sitemap that answers 200.
- Its JSON-LD parses.
