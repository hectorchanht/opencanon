# OpenCanon

**[繁體中文](README.md) | [English](README.en.md)**

A canon brain anyone can run. Live: https://opencanon.dawnstudio.app/
Founding brief (goal, name decision, first-slice spec, roadmap): [BRIEF.md](BRIEF.md)

Status: step 10 live — inbox review: `opencanon inbox <inbox> [--unpromoted] [--to <target-id>]` lists every captured item (at, 12-hex ref, title, tags) with its promotion state per registered target — the ledger (cited by an event note) and the journal (cited by a card `ref`) — derived on every run from the targets through the one client: no queue, no stored state, no inbox mark. A broken inbox or target exits 1, never shown as "unpromoted". Earlier: step 9 live — promote into the Dawn Progress Journal: `opencanon promote <inbox> <hash> --to <journal-id> --cat … --img … --url …` prepares one journal entry and prints its three faces (card in dawn-studio `changelog.html`, feed item, `changelog.md` section) from that one entry, image and link checked 200 first, plus dawn-studio's own gate; OpenCanon writes nothing. Step 8 — promote: `opencanon promote <inbox> <hash> --to <canon-id>` prepares one inbox item's change for a Dawn canon file (first target: the dawn-ai rule ledger, as a `stated` event in its own format) and prints that repo's own gate commands; OpenCanon writes nothing, the owner lands it. Step 7 — an AI agent can propose a capture but never land it: the local stdio MCP server (`opencanon mcp`) has `propose_capture`, which returns the diff and the exact CLI line for the owner, never the approval token; the owner applies from the CLI. Step 6 — the first write, gated and local only: `opencanon capture <inbox> "text"` proposes (dry run, nothing written), `--apply <token>` writes one deduped line into the owner's inbox; the public page and `/mcp` have no write path. Step 5 — on the owner's machine the CLI and a local stdio MCP server (`opencanon mcp`) also read a private source (the Dawn rule ledger, offline, from a local file) through the same client; the public page and `/mcp` cannot reach it. Step 4: the same read client now has a CLI (`npx github:hectorchanht/opencanon`) and a remote read-only MCP server (`https://opencanon.dawnstudio.app/mcp`). Step 3 made the client one versioned package any Dawn site imports (OpenVehicle is the first sibling reading through it); it reads two public Dawn sources, and the page's own status comes from the product registry, not hard-coded text.

## CLI
```sh
npx github:hectorchanht/opencanon read registry      # every Dawn product, live
npx github:hectorchanht/opencanon read journal       # entry count + latest entry of the Progress Journal
npx github:hectorchanht/opencanon product opencanon  # one product + what its status means
npx github:hectorchanht/opencanon sources            # the sources and their URLs
```
Prints JSON. Exit 0 = read ok · 1 = read failed or no such product (the error is printed; never a stale or invented value) · 2 = usage. `OPENCANON_TIMEOUT_MS` sets the read timeout (default 8000).

## Private sources (local only, read-only, offline)
Register them in `~/.config/opencanon/sources.json` on your own machine (never in this repo; `OPENCANON_CONFIG` points elsewhere):
```json
{ "sources": { "dawn-ledger": { "path": "~/repos/dawn-ai/ledger/rule-ledger.jsonl", "format": "ledger", "owner": "hectorchanht/dawn-ai" } } }
```
Formats: `journal`, `registry`, `ledger` (JSONL events with `ts`, `rule_id`, `event` → counts + latest event ids; notes are never returned), `inbox` (step 6 captures → count, hashes, tags, latest ids; text never returned). Then `opencanon read dawn-ledger` (result carries `private: true`) and `opencanon sources` list it. Missing file, unreadable file, changed format or a broken config → exit 1 with the error. A local MCP server on stdio serves public + private sources: `claude mcp add opencanon-local -- node <path-to>/opencanon/bin/opencanon.js mcp`. The public `/mcp` never loads this config — a private id there is "unknown source" (CI checks it live).

## Capture (local only, gated)
Mark one private source as a capture target — format `inbox`, `"capture": true`, outside any git repo:
```json
{ "sources": { "inbox": { "path": "~/.local/share/opencanon/inbox.jsonl", "format": "inbox", "capture": true } } }
```
```sh
opencanon capture inbox "Read the WAL paper #storage https://example.org/wal"   # dry run: proposal + approval token, writes nothing
opencanon capture inbox --apply <token> "Read the WAL paper #storage https://example.org/wal"   # appends one line
echo "a note" | opencanon capture inbox -                                       # raw item from stdin
```
capture → distill → enrich (title, #tags, links, dedupe hash — all shown) → dedupe against the inbox (same words = same capture: `verdict: "duplicate"`, nothing written) → gate (the token covers that exact entry and the inbox as it was; anything else is refused). Exit 0 = proposal shown, written, or already held · 1 = refused or failed, nothing written · 2 = usage. `opencanon read inbox` returns counts and ids, never the text. No MCP server has a write tool. Step 7: with a capture target configured, the local stdio MCP also lists `propose_capture({ target, text })` — same pipeline, returns `{ verdict, entry, diff, owner }` where `owner` is the shell-quoted CLI line (`opencanon capture inbox '…'`) the owner runs to see the same diff with its token; it never returns the token and never writes (no pending store either: the proposal is re-derived from the inbox). The public `/mcp` has no such tool.

## Promote (local only, prepares — never writes)
Register the canon file as a private source (it must sit inside its git repo — the repo's gate is what lands the change):
```json
{ "sources": { "dawn-ledger": { "path": "~/repos/dawn-ai/ledger/rule-ledger.jsonl", "format": "ledger", "owner": "hectorchanht/dawn-ai" } } }
```
```sh
opencanon promote inbox 3f9a1c2b --to dawn-ledger                           # 8+ hex chars of the item's hash, or the full sha256:<hex>
opencanon promote inbox 3f9a1c2b --to dawn-ledger --rule-id my-rule --scope "all Dawn products"
```
Prints `{ verdict, entry, repo, file, change: { event, line, diff }, gate: { cwd, steps, script } }`: the change in the target's own format (a ledger `stated` event — America/Edmonton `ts`, kebab `rule_id` from the title, `scope`, a `note` quoting the item and citing `opencanon:sha256:<hash>`) and the target repo's own gate — `git pull --ff-only` → append that one line → read it back through the client → `git commit` that file only → `git push` (dawn-ai: DONE == PUSHED). The owner runs `gate.script`; OpenCanon writes nothing, anywhere. Promoting the same item again reads the target and answers `verdict: "already-promoted"` — nothing is recorded outside the target (no queue, no inbox mark). Refused with exit 1 (nothing written): unknown or ambiguous hash, a public or unknown target, a source with no promotion format, a target outside any git repo, a broken inbox or ledger, a reused `rule_id`. No MCP surface can promote.

### Into the Dawn Progress Journal (step 9)
Register dawn-studio's `changelog.html` (its siblings `changelog/feed.xml` and `changelog.md` are read beside it):
```json
{ "sources": { "dawn-journal": { "path": "~/repos/dawn-studio/changelog.html", "format": "journal-cards", "owner": "hectorchanht/dawn-studio" } } }
```
```sh
opencanon promote inbox 3f9a1c2b --to dawn-journal --cat infra --tag "OpenCanon 正典" \
  --title-zh "…" --text-zh "…" --img https://opencanon.dawnstudio.app/og.png --fit cover \
  --url https://opencanon.dawnstudio.app/ --link-en "Open OpenCanon" --link-zh "開 OpenCanon"
  # optional: --title-en / --text-en (default: the item's first line / the rest) --slug --date YYYY-MM-DD
```
Prints `{ verdict, entry, repo, file, checked, change: { entry, faces: { card, item, section }, ops, diff }, gate }`. One entry (Playbook "Entry format", plus `"ref": "opencanon:sha256:<hash>"`) generates all three faces in the files' own layout. `img` (an `image/*`) and `url` must answer HTTP 200 first. The gate: on `main` → `git pull --ff-only` → one `python3` step inserts the entry into all three files (refuses if already cited) → read back through the client (three faces agree, this entry on top) → `python3 .github/dawn-gate/check.py .` → commit those three files → `git push` (= deploy) → `opencanon read journal` live. Refused with exit 1 (nothing written): a field the item lacks and no flag gives, img/url not 200, a hash/version headline, a Chinese field without Chinese, bad `--cat`/`--fit`, a reused slug, a date older than the newest entry, a journal whose three faces already disagree, a broken journal or inbox. No draft PR (dawn-studio ships by pushing `main`; not approved).

### Inbox review (step 10)
```sh
opencanon inbox inbox                         # every item × every registered target (ledger, journal-cards), newest first
opencanon inbox inbox --unpromoted            # the backlog: items no target cites yet
opencanon inbox inbox --to dawn-journal       # judge against one target only (combine with --unpromoted)
```
Prints `{ inbox, filter, count, shown, targets: [{ id, format, path, cites }], items: [{ at, hash, ref, title, tags, promoted: { <target>: bool }, unpromoted }] }`. `ref` is the first 12 hex of the hash — pass it straight to `opencanon promote`. The state is re-derived from the targets on every run (a ledger event's note or a journal card's `ref` citing `opencanon:sha256:<hash>`); nothing is stored or marked. Reads only; exit 1 if the inbox or any target in play is broken (a broken target is never reported as "unpromoted"), 2 on a usage error. CLI only: neither MCP server lists it.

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
Node / bundlers: `npm i github:hectorchanht/opencanon#v1.6.0` → `require('opencanon')` or `import { read } from 'opencanon'`.

Why this distribution: the client has no dependencies and no build, so the cheapest single source is the URL this site already serves (Cloudflare Pages, CORS-open, deployed on every push); a git-tag install covers Node without a registry account. `/v1/` only gets contract-compatible changes; a break ships as `/v2/` beside it. Consumers are listed in `test.js` (`CONSUMERS`); the live run fails if one stops importing the shared URL.

Consumers today: OpenCanon's own page (`/v1/canon.js`), and OpenVehicle (https://openvehicle.dawnstudio.app/, STATUS card — its registry status line imports `/v1/canon.mjs`; live since 2026-12-07, hectorchanht/openvehicle `0039a1e`).

## Files
- `v1/canon.js` — the read-only store (the ONE client): a registry of canon sources and `read(id)`. No build, no dependencies. Classic script → `globalThis.OpenCanon`; CommonJS → `module.exports`.
- `v1/canon.mjs` — ES module face: imports `./canon.js` and re-exports it (no second copy of the logic).
- `bin/opencanon.js` — the CLI (`package.json` `bin`), a thin wrapper over `v1/canon.js`.
- `surfaces/mcp.js` — the MCP server logic (JSON-RPC, tools, HTTP handler), a thin wrapper over `v1/canon.js`; `getProduct` here is the one product answer both CLI and MCP give.
- `surfaces/promote.js` — Node-only, read-only (steps 8–9): prepares a promotion — the target-format change + the repo's gate commands; adapters `ledger` and `journal-cards` (the latter's only network use: the img/url 200 checks). Loaded by the CLI alone.
- `surfaces/inbox.js` — Node-only, read-only (step 10): the inbox review — every item × every registered promotion target, cited-or-not derived on each run through the client (`inboxItems`, `ledgerIndex`, `journalIndex`); CLI only.
- `surfaces/repo.js` — `gitRoot` + shell quoting, shared by `write.js` and `promote.js`.
- `surfaces/local.js` — Node-only: loads the owner's private source list (local config) and serves the stdio MCP (`opencanon mcp`), including `propose_capture` (it calls `write.js` `propose()` only, never `capture()`); holds no parser. Never loaded by the public `/mcp`.
- `functions/mcp.js` — Cloudflare Pages Function serving `/mcp` from `surfaces/mcp.js` (same deploy as the page).
- `functions/_middleware.js` → `surfaces/ratelimit.js` — rate limit on every Pages Function (today `/mcp`): 60 requests per minute per client IP (`CF-Connecting-IP`), the 61st answers HTTP 429 with a JSON-RPC error body (`error.data.status: 429`, `retryAfter`) and `Retry-After`; passing responses carry `x-ratelimit-limit` / `x-ratelimit-remaining`. Same fixed-window shape as the Dawn limiter (clipbin `functions/_lib.js`), but not D1 (`/mcp` is read-only: a D1 write per call adds cost and state for nothing). Two layers: in memory per Workers isolate, plus a per-edge count shared across isolates through the Cache API (`caches.default`, no binding) — live, one edge runs several isolates, so memory alone let 72 calls through. A cache error falls back to memory, never to unlimited. Limit: the shared count is read-then-write (a concurrent burst can under-count a little) and per colo, not global; a blocked call is still a Function invocation, so the global quota guard is a Cloudflare zone rate-limiting rule (owner's dashboard).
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
- Private sources: every failure path of a file read is `ok:false`; a private read uses no network (fetch stubbed to throw); the public `/mcp` neither lists nor reads a private id, even with the config in its env, and the public path never loads `fs` or `surfaces/local.js`; live, the deployed `/mcp` answers `dawn-ledger` with "unknown source".
- The CLI exits 1 with the error on every failure path (HTTP error, fetch throws, format change, timeout, no such product); the MCP tools answer `isError` on the same paths. Both read through `v1/canon.js` and hold no parser.
- Rate limit (offline): through the middleware chained to the real `/mcp` handler — requests 1–60 pass, the 61st is 429 with JSON body + `Retry-After` + CORS, another IP has its own bucket, OPTIONS is uncounted, the window reopens after 60 s, 61 calls split over two isolates sharing one cache → 429, a cache error still limits in memory, no IP header still limits (shared bucket), the key store stays bounded; a new file under `functions/` fails the suite until it is covered.
- Live (CI, push + daily): the deployed `/mcp` carries `x-ratelimit-limit: 60` (runs behind the limiter), serves the pushed commit and answers `tools/list` + `tools/call`; the CLI and `npx github:hectorchanht/opencanon` (clean cache, must install the pushed commit) read the real registry.
- Inbox review (step 10): the items × targets matrix is exact on a fixture (ledger-only, journal-only, both, neither); a broken inbox or target in play → exit 1 and no items, never "unpromoted"; a byte snapshot of every fixture file is unchanged; a new promotion adapter without a review index fails the suite; no MCP surface lists it, and the public `/mcp` `tools/list` stays `read_source` + `get_product`.
- Every page string exists in EN and 繁中; static text matches EN; STATUS links the brief.
