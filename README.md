# OpenCanon

A canon brain anyone can run. Live: https://opencanon.dawnstudio.app/
Founding brief (goal, name decision, first-slice spec, roadmap): [BRIEF.md](BRIEF.md)

Status: step 4 live — the same read client now has a CLI (`npx github:hectorchanht/opencanon`) and a remote read-only MCP server (`https://opencanon.dawnstudio.app/mcp`). Step 3 made the client one versioned package any Dawn site imports (OpenVehicle is the first sibling reading through it); it reads two public Dawn sources, and the page's own status comes from the product registry, not hard-coded text.

## CLI
```sh
npx github:hectorchanht/opencanon read registry      # every Dawn product, live
npx github:hectorchanht/opencanon read journal       # entry count + latest entry of the Progress Journal
npx github:hectorchanht/opencanon product opencanon  # one product + what its status means
npx github:hectorchanht/opencanon sources            # the sources and their URLs
```
Prints JSON. Exit 0 = read ok · 1 = read failed or no such product (the error is printed; never a stale or invented value) · 2 = usage. `OPENCANON_TIMEOUT_MS` sets the read timeout (default 8000).

## MCP (remote, read-only)
`https://opencanon.dawnstudio.app/mcp` — Streamable HTTP, stateless, JSON responses (POST only, no SSE). Tools:
- `read_source({ id: "journal" | "registry" })` → the client's `read(id)` result.
- `get_product({ slug })` → `{ ok, slug, url, fetchedAt, product, statusMeaning }`.
A failed read or an unknown slug is `isError: true` with the error — never a guess. Add it to Claude Code: `claude mcp add --transport http opencanon https://opencanon.dawnstudio.app/mcp`.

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
- `bin/opencanon.js` — the CLI (`package.json` `bin`), a thin wrapper over `v1/canon.js`.
- `surfaces/mcp.js` — the MCP server logic (JSON-RPC, tools, HTTP handler), a thin wrapper over `v1/canon.js`; `getProduct` here is the one product answer both CLI and MCP give.
- `functions/mcp.js` — Cloudflare Pages Function serving `/mcp` from `surfaces/mcp.js` (same deploy as the page).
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
- The store exposes no write API in this slice; the MCP server has no write tool.
- The CLI exits 1 with the error on every failure path (HTTP error, fetch throws, format change, timeout, no such product); the MCP tools answer `isError` on the same paths. Both read through `v1/canon.js` and hold no parser.
- Live (CI, push + daily): the deployed `/mcp` serves the pushed commit and answers `tools/list` + `tools/call`; the CLI and `npx github:hectorchanht/opencanon` (clean cache, must install the pushed commit) read the real registry.
- Every page string exists in EN and 繁中; static text matches EN; STATUS links the brief.
