# OpenCanon — Founding Brief

Filed 2026-12-06. Live home: https://opencanon.dawnstudio.app/ (its STATUS section links here).
Source of the goal: the founding page (END GOAL / ROADMAP / STATUS, live since 2026-11-24) and the OpenCanon seed (2026-11-21).

## 1. End goal

AI infrastructure for the People: a Canon-grade personal canon brain anyone can run — the canonical store every surface reads from, with no single platform holding the kill switch, and a free base forever.

## 2. The problem, from first principles

- **Base fact.** Everyone who works with AI ends up with knowledge scattered across notes apps, chats, docs and repos. Each copy drifts. Nobody can say which copy is true. Two canons = no canon.
- **Real cost.** Every surface (a site, an agent, a CLI) that keeps its own copy pays to keep it in sync, and still goes stale. One store that every surface *reads* removes that cost.
- **Hard constraints.** The private canon (Hector's Dawn vault, the `dawn-ai` repo) lives on his own machines. It must stay there (assets live on the owner's machines). A public page is static and has no server, so it can never read private data, and it must not try.
- **Incentive.** The store is useful only if it is trusted, and it is trusted only if every value it shows can be traced to its one owner, and failure is shown as failure.

## 3. Name — through the Name Canon process

Method (Dawn Name Canon, 正名錄): many candidates, scored on (1) understood on sight, (2) short, (3) survives being said aloud, (4) no collision with a big existing brand or product. Non-winners become the SEO alias set.

| Candidate | On sight | Short | Spoken | Collision | Notes |
|---|---|---|---|---|---|
| **OpenCanon** | ✅ "the open canon" | ✅ 9 | ✅ | ✅ none found (web search 2026-12-06: no software project of that name; nearest is openCanvas, a paint app) | Fits the Open* family; domain, registry entry and page already live |
| OpenBrain | ✅ | ✅ | ✅ | ⚠️ generic, crowded "second brain" space | loses the "one true copy" meaning |
| OpenVault | ✅ | ✅ | ✅ | ⚠️ collides with HashiCorp Vault / OpenBao space | reads as a secrets store |
| CanonBase | ⚠️ | ✅ | ✅ | ✅ | breaks the Open* family pattern |
| OpenLedger | ✅ | ✅ | ✅ | ❌ existing crypto brands | wrong meaning (money) |
| Canonry | ❌ | ✅ | ⚠️ | ✅ | obscure word |

**Decision: OpenCanon** — confirmed (canonisation confirms more often than it replaces). The working name becomes the formal name; no rename, no new domain.
**SEO aliases:** open canon, personal canon brain, canon store, canonical database for everyone, 正史腦, OpenBrain, OpenVault.

## 4. First slice (shipped 2026-12-06)

**Spec:** a read-only personal canon store backed by the existing Dawn canon, proven by one surface (the OpenCanon page) reading a live value from it.

- **Store:** `canon.js` — one module, a registry of sources, `read(id)` → `{ ok, value, url, fetchedAt }` or `{ ok:false, error }`. It never writes, never caches a private copy, never invents a value, never rejects (failure is a value the surface must render).
- **Backing source #1:** the Dawn Progress Journal, `https://dawnstudio.app/changelog.md` — the canon of what shipped (owner: `hectorchanht/dawn-studio`). It is the public face of the Dawn canon, served with `access-control-allow-origin: *`, so a browser can read it directly. OpenCanon owns no copy of it.
- **Why not the vault directly:** the vault and `dawn-ai` are private and on the owner's machines; a public page reading them would either leak them or need a server that copies them. Both break the rules above. Private sources come later, on the owner's own machine (roadmap step 5).
- **Surface:** the page's "Live from the canon" card fetches the journal on every load and shows the latest entry, the entry count, the source URL and the read time. States: loading (skeleton), live, unreachable (shows the error and a "Read again" button; no stale or invented value).
- **Tests (`node test.js`, CI on push + daily):** parser, every failure path of `read` (HTTP error, timeout, fetch throws, source format changed), page wiring (store loaded before use, every i18n key in EN + 繁中, STATUS links this brief), and a **live seam test** (`node test.js --live`) that reads the real journal and fails if it cannot be parsed — so a format change upstream turns CI red instead of silently blanking the card.

## 5. Roadmap

1. Founding brief + read-only store, one surface reading a live value — **shipped 2026-12-06**.
2. Second public source: the Dawn product registry (`https://dawnstudio.app/products.json`, owner `hectorchanht/dawn-studio`, published there 2026-12-06), read the same way. The page shows its own status (OpenCanon's registry entry: status + description) instead of hard-coded text, with skeleton / live / unreachable states — **shipped 2026-12-06**.
3. JS API: the read client as a package any Dawn site can import (one client, not a copy per site) — **shipped 2026-12-07**. Served at `https://opencanon.dawnstudio.app/v1/canon.js` (script) and `/v1/canon.mjs` (ES module), installable as `npm i github:hectorchanht/opencanon#v1.0.0`. Why: zero-build, zero-dependency code is cheapest to serve from the URL the site already deploys (CORS-open, on every push), with no registry account; `/v1/` keeps the contract, a break ships as `/v2/`. First sibling: OpenVehicle reads its own registry status through it. CI imports the published files daily and fails if a consumer stops importing the shared URL.
4. CLI and MCP read surfaces over the same store — **shipped 2026-12-07**. Both are thin wrappers over the one client (`v1/canon.js`); neither holds a parser.
   - **CLI:** `npx github:hectorchanht/opencanon read registry` · `read journal` · `product <slug>` · `sources`. Prints JSON; exit 0 = read ok, 1 = read failed or no such product (error printed, never a stale or invented value), 2 = usage. Why `package.json` `bin` + a GitHub install: `npx github:…` runs the `bin` with no registry account and no build, from the same tagged source the JS API already ships from.
   - **MCP:** remote, read-only, stateless Streamable HTTP (JSON responses, no SSE) at `https://opencanon.dawnstudio.app/mcp`, tools `read_source(id)` and `get_product(slug)`; a failed read or a missing slug is `isError` with the error, never a guess. Why Pages Functions, not a separate Worker: the site already deploys on Cloudflare Pages on every push, so `functions/mcp.js` ships in the same deploy, on the same origin, with no second project, route or secret to keep in sync (the pattern OpenVehicle's `/mcp` already proves). A Worker would add a second deploy and a second place for the version to drift.
   - **Tests:** CLI exit codes on every failure path (the real binary, fetch stubbed), the MCP protocol and both tools on every failure path; live in CI on push + daily: `/mcp` serves the pushed commit, `tools/list`, `tools/call` against the deployed endpoint, the CLI reading the real registry, and `npx github:hectorchanht/opencanon` from a clean cache (it must install the pushed commit). Pin with a tag (`#v1.0.0`), not a full SHA: npm 10 fails a full-SHA `github:` spec on its clone path.
5. Private sources on the owner's own machine, read-only and offline — **shipped 2026-12-07**. The same client (`v1/canon.js`) gained a source kind `file`: `read(id, { sources, readFile })` reads a local file and parses it with the client's own `PARSERS` (new format `ledger`: a JSONL event ledger → count, distinct rules, events, latest event ids; free-text notes are never returned), under the same never-reject / never-invent contract (file missing, unreadable, format changed, unknown format, no file reader → `ok:false` + error). First private source: `dawn-ledger` = `dawn-ai/ledger/rule-ledger.jsonl` on Hector's machine.
   - **Where the list lives — a config file, not env:** `~/.config/opencanon/sources.json` (or `$XDG_CONFIG_HOME/opencanon/`, or the file `$OPENCANON_CONFIG` names). A source is structured (id, path, format, owner) and must persist across shells and MCP launches; env holds only the file's location (tests, a second profile). A missing file = no private sources; a broken one is an error the CLI prints and exits 1 on, never a silently partial list. Private ids may not shadow public ones.
   - **Local MCP — stdio, not the HTTP handler on a port:** `opencanon mcp` speaks newline-delimited JSON-RPC on stdin/stdout over the same protocol core (`surfaces/mcp.js` `mcpOne`) the public `/mcp` uses. No socket to bind or guard (nothing else on the machine or network can reach it), the MCP client starts and ends it, and it needs no network. Add it: `claude mcp add opencanon-local -- node ~/repos/opencanon/bin/opencanon.js mcp`.
   - **Boundary:** only `surfaces/local.js` (Node, `fs`) loads the private list; the CLI and `opencanon mcp` use it, `functions/mcp.js` → `surfaces/mcp.js` `handle()` never does, so on the public `/mcp` a private id is "unknown source" by construction. Tests: offline fixtures in CI (no private content in the repo), plus a live check that the deployed `/mcp` neither lists nor reads `dawn-ledger`.
6. Gated writes: capture → distill → enrich → merge/dedupe → gate (next).

## 6. Dawn Platform Sync check (doctrine 2026-11-19)

1. **Shared layer:** ✅ private sources go through the same one client and the same MCP protocol core (no second reader for the local side). ✅ reads Dawn's shared public canon on dawnstudio.app; page keeps the shared Dawn chrome and Dawn Analytics module. ✅ the read client is one shared, versioned package (step 3); sibling sites import it instead of copying it.
2. **No stale copies:** ✅ one owner per fact (the journal; the rule ledger stays in `dawn-ai`, read in place); OpenCanon only reads, never copies, and shows failure instead of a stale value.
3. **Bridges named:** dawn-studio (journal + product registry); OpenVehicle (citations) reads through the shared client since 2026-12-07, and its `/mcp` is the pattern OpenCanon's `/mcp` reuses (an agent can mount both: OpenVehicle for canon facts, OpenCanon for what shipped / what Dawn has); OpenOracle (public face) and DawnGlance (form) are next.
4. **Rebuildable:** ✅ plain script, no build, no dependencies; anyone can rebuild it from this repo. Dawn's edge is the canon behind it, not the reader.
