# OpenCanon

A canon brain anyone can run. Live: https://opencanon.dawnstudio.app/
Founding brief (goal, name decision, first-slice spec, roadmap): [BRIEF.md](BRIEF.md)

Status: step 3 live — the read client is one versioned package any Dawn site imports (OpenVehicle is the first sibling reading through it); it reads two public Dawn sources, and the page's own status comes from the product registry, not hard-coded text.

## Use the client (one client — import it, never copy it)
```html
<script src="https://opencanon.dawnstudio.app/v1/canon.js"></script>   <!-- window.OpenCanon -->
<script type="module">
  import { read, product } from 'https://opencanon.dawnstudio.app/v1/canon.mjs';
  const r = await read('registry');                        // never rejects
  if (r.ok) console.log(product(r.value, 'opencanon'));    // null if no entry — never invented
  else console.log('unreachable:', r.error);               // show the failure, no stale value
</script>
```
Node / bundlers: `npm i github:hectorchanht/opencanon#v1.0.0` → `require('opencanon')` or `import { read } from 'opencanon'`.

Why this distribution: the client has no dependencies and no build, so the cheapest single source is the URL this site already serves (Cloudflare Pages, CORS-open, deployed on every push); a git-tag install covers Node without a registry account. `/v1/` only gets contract-compatible changes; a break ships as `/v2/` beside it. Consumers are listed in `test.js` (`CONSUMERS`); the live run fails if one stops importing the shared URL.

Consumers today: OpenCanon's own page (`/v1/canon.js`), and OpenVehicle (https://openvehicle.dawnstudio.app/, STATUS card — its registry status line imports `/v1/canon.mjs`; live since 2026-12-07, hectorchanht/openvehicle `0039a1e`).

## Files
- `v1/canon.js` — the read-only store (the ONE client): a registry of canon sources and `read(id)`. No build, no dependencies. Classic script → `globalThis.OpenCanon`; CommonJS → `module.exports`.
- `v1/canon.mjs` — ES module face: imports `./canon.js` and re-exports it (no second copy of the logic).
- `package.json` — `exports` map for `require` / `import` of `opencanon` (installed from GitHub; `private`, never published to the npm registry).
- `_redirects` — old `/canon.js` → `/v1/canon.js` (301).
  Source #1: the Dawn Progress Journal (`https://dawnstudio.app/changelog.md`).
  Source #2: the Dawn product registry (`https://dawnstudio.app/products.json`) — `read('registry')`, `product(value, slug)`. OpenCanon owns no copy of either.
- `index.html` — the page (EN / 繁中). The hero status and the Status card read OpenCanon's own registry entry on every load; the "Live from the canon" card reads the journal.
- `test.js` — `node test.js` (offline seams) · `node test.js --live` (also reads the real source). CI runs `--live --wait-deploy` on every push and daily: it waits for the push to be live, checks the published `/v1/` files == the repo, imports them (script + ES module) and reads the registry through them, and checks each sibling consumer still imports the shared URL.

## Rules the tests enforce
- `read()` never rejects and never invents: a failure is `{ ok:false, error }` and the page shows it, with no stale value.
- Each parser throws when its source format changes (registry: not JSON, missing field, unknown status, duplicate slug), so the live CI run goes red instead of a card going blank.
- The live run also fails if the registry loses OpenCanon's own entry.
- The store exposes no write API in this slice.
- Every page string exists in EN and 繁中; static text matches EN; STATUS links the brief.
