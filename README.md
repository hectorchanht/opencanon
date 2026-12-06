# OpenCanon

A canon brain anyone can run. Live: https://opencanon.dawnstudio.app/
Founding brief (goal, name decision, first-slice spec, roadmap): [BRIEF.md](BRIEF.md)

Status: first slice live — a read-only canon store, proven by the page reading a live value.

## Files
- `canon.js` — the read-only store: a registry of canon sources and `read(id)`. No build, no dependencies.
  Source #1: the Dawn Progress Journal (`https://dawnstudio.app/changelog.md`). OpenCanon owns no copy.
- `index.html` — the page (EN / 繁中). Its "Live from the canon" card reads the journal on every load.
- `test.js` — `node test.js` (offline seams) · `node test.js --live` (also reads the real source). CI runs `--live` on every push and daily.

## Rules the tests enforce
- `read()` never rejects and never invents: a failure is `{ ok:false, error }` and the page shows it, with no stale value.
- The parser throws when the source format changes, so the live CI run goes red instead of the card going blank.
- The store exposes no write API in this slice.
- Every page string exists in EN and 繁中; static text matches EN; STATUS links the brief.
