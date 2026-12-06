# OpenCanon

A canon brain anyone can run. Live: https://opencanon.dawnstudio.app/
Founding brief (goal, name decision, first-slice spec, roadmap): [BRIEF.md](BRIEF.md)

Status: step 2 live — the read-only canon store reads two public Dawn sources; the page's own status comes from the product registry, not hard-coded text.

## Files
- `canon.js` — the read-only store: a registry of canon sources and `read(id)`. No build, no dependencies.
  Source #1: the Dawn Progress Journal (`https://dawnstudio.app/changelog.md`).
  Source #2: the Dawn product registry (`https://dawnstudio.app/products.json`) — `read('registry')`, `product(value, slug)`. OpenCanon owns no copy of either.
- `index.html` — the page (EN / 繁中). The hero status and the Status card read OpenCanon's own registry entry on every load; the "Live from the canon" card reads the journal.
- `test.js` — `node test.js` (offline seams) · `node test.js --live` (also reads the real source). CI runs `--live` on every push and daily.

## Rules the tests enforce
- `read()` never rejects and never invents: a failure is `{ ok:false, error }` and the page shows it, with no stale value.
- Each parser throws when its source format changes (registry: not JSON, missing field, unknown status, duplicate slug), so the live CI run goes red instead of a card going blank.
- The live run also fails if the registry loses OpenCanon's own entry.
- The store exposes no write API in this slice.
- Every page string exists in EN and 繁中; static text matches EN; STATUS links the brief.
