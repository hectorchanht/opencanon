#!/usr/bin/env node
// OpenCanon unit tests for code paths test.js reaches only end to end (or not at all). `node test-units.js` (offline).
// Added by the 2026-12-07 coverage burn: inboxEntry / ledgerIndex (the promote lookups), the capture gate's
// target refusals + stale-token refusal + append-without-trailing-newline, shq / gitRoot, check200.
// 2026-12-08 burn: MCP protocol edges (mcpOne / handle), serveStdio framing + order + batches, propose_capture gating, loadLocal shapes.
// 2027-01-01 burn: the offline list and install manifest, the inline theme script and both palettes, the language hop.
// 2026-12-28 burn: the publish allowlist and the deployed Pages chain (functions/), index.html's own script run on a small DOM.
// 2026-12-14 burn: ratelimit units (clientKey, tooMany, sharedHit, layer min, sweep), promote formatters, distill/dedupeKey/enrich.
// 2026-12-21 burn: strict-parser refusals, journalCheck, the python apply step, inbox review, the capture repo guard.
// 2026-12-21 second burn: scripts/dawn-chrome.mjs run offline (stubbed fetch), the journal prepare refusals.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const C = require('./v1/canon.js');
const W = require('./surfaces/write.js');
const R = require('./surfaces/repo.js');
const P = require('./surfaces/promote.js');

let failed = 0, passed = 0;
function ok(cond, name) {
  if (cond) { passed++; return; }
  failed++; console.error('FAIL ' + name);
  if (process.env.GITHUB_ACTIONS) console.log('::error title=FAIL::' + String(name).replace(/%/g, '%25').replace(/\r?\n/g, '%0A'));
}
const throwsLike = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const H = hex => 'sha256:' + hex.padEnd(64, '0');
const item = (hash, extra) => JSON.stringify(Object.assign({ at: '2026-12-01T00:00:00Z', hash, text: 'item ' + hash.slice(7, 15) }, extra || {}));

(async () => {
  // --- inboxEntry: the promote lookup (full hash, prefix, never a guess) ----------------------------
  const A = H('aaaaaaaa11'), B = H('aaaaaaaa22'), D = H('dddddddd');
  const INBOX = [item(A, { title: 'Title A', tags: ['x'], urls: ['https://a.example/'], via: 'opencanon-cli' }), item(B), '', item(D, { text: 'first line\nsecond line' })].join('\n') + '\n';
  const full = C.inboxEntry(INBOX, A);
  ok(full.hash === A && full.title === 'Title A' && full.tags.join() === 'x' && full.urls.join() === 'https://a.example/' && full.via === 'opencanon-cli', 'inboxEntry(full hash) → that item, its stored fields');
  ok(C.inboxEntry(INBOX, 'dddddddd').hash === D && C.inboxEntry(INBOX, 'sha256:dddddddd').hash === D && C.inboxEntry(INBOX, '  SHA256:DDDDDDDD  ').hash === D, 'inboxEntry: 8-hex prefix, with or without sha256:, case and spaces ignored');
  const dd = C.inboxEntry(INBOX, D);
  ok(dd.title === 'first line' && Array.isArray(dd.tags) && dd.tags.length === 0 && dd.urls.length === 0 && dd.via === null, 'inboxEntry: no stored title → first text line; missing tags/urls → [], via → null');
  ok(throwsLike(() => C.inboxEntry(INBOX, 'aaaaaaaa'), /ambiguous \(2 items\)/), 'inboxEntry: a prefix two items share → throws ambiguous (never picks one)');
  ok(C.inboxEntry(INBOX, 'aaaaaaaa1').hash === A, 'inboxEntry: a longer prefix resolves the ambiguity');
  for (const [name, ref] of [['7 hex', 'ddddddd'], ['not hex', 'zzzzzzzz'], ['empty', ''], ['not a string', 42], ['65 hex', 'd'.repeat(65)]]) {
    ok(throwsLike(() => C.inboxEntry(INBOX, ref), /^hash: give sha256/), 'inboxEntry: malformed ref throws — ' + name);
  }
  ok(throwsLike(() => C.inboxEntry(INBOX, 'eeeeeeee'), /no inbox item sha256:eeeeeeee…/), 'inboxEntry: no match → throws (no fallback to latest)');
  ok(throwsLike(() => C.inboxEntry(INBOX + item(A) + '\n', A), /^inbox: .* repeats/), 'inboxEntry: a broken inbox (repeated hash) throws before any lookup');
  ok(throwsLike(() => C.inboxEntry('{"at":"x"}\n', 'dddddddd'), /^inbox:/), 'inboxEntry: a format-changed inbox throws');

  // --- ledgerIndex: ids and cited inbox refs only (never note text) ---------------------------------
  const R1 = 'a'.repeat(64), R2 = 'b'.repeat(64);
  const LED = [
    { ts: '2026-12-01T00:00:00Z', rule_id: 'r-one', event: 'stated', note: 'secret words opencanon:sha256:' + R1 },
    { ts: '2026-12-02T00:00:00Z', rule_id: 'r-two', event: 'stated', note: 'cites opencanon:sha256:' + R1 + ' and opencanon:sha256:' + R2 },
    { ts: '2026-12-03T00:00:00Z', rule_id: 'r-one', event: 'verified', note: 'short opencanon:sha256:' + 'c'.repeat(63) + ' sha256:' + 'd'.repeat(64) },
    { ts: '2026-12-04T00:00:00Z', rule_id: 'r-three', event: 'stated' }
  ].map(e => JSON.stringify(e)).join('\n') + '\n';
  const li = C.ledgerIndex(LED);
  ok(JSON.stringify(li.ruleIds) === '["r-one","r-two","r-three"]', 'ledgerIndex: distinct rule ids in ledger order');
  ok(JSON.stringify(li.refs) === JSON.stringify(['sha256:' + R1, 'sha256:' + R2]), 'ledgerIndex: refs = cited opencanon:sha256:<64 hex>, deduped; 63-hex and un-prefixed hashes ignored');
  ok(!/secret|cites|short/.test(JSON.stringify(li)), 'ledgerIndex never returns note text');
  ok(throwsLike(() => C.ledgerIndex('{"ts":"2026-12-01T00:00:00Z","rule_id":"r"}\n'), /^ledger: line 1 has no event/), 'ledgerIndex throws on a broken ledger (via parseLedger)');

  // --- capture gate: target refusals, stale token, append to a file without a trailing newline -------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-units-'));
  fs.mkdirSync(path.join(dir, 'repo', '.git'), { recursive: true });
  const src = (id, p, extra) => Object.assign({ id, kind: 'file', path: p, url: 'file://' + p, format: 'inbox', owner: null, capture: true }, extra || {});
  const box = path.join(dir, 'box', 'inbox.jsonl');
  const local = { config: path.join(dir, 'sources.json'), sources: {
    inbox: src('inbox', box),
    ro: src('ro', box, { capture: false }),
    led: src('led', path.join(dir, 'l.jsonl'), { format: 'ledger', capture: false }),
    'in-repo': src('in-repo', path.join(dir, 'repo', 'sub', 'inbox.jsonl'))
  }, error: null };
  const opts = { sources: local.sources, readFile: p => fs.promises.readFile(p, 'utf8') };
  const cap = (id, raw, apply, l) => W.capture(id, raw, { local: l || local, opts, apply, now: new Date('2026-12-07T00:00:00Z') });
  for (const [name, id, re, l] of [
    ['public source id', 'registry', /public source — read-only/],
    ['unknown id', 'nope', /no capture target "nope"/],
    ['read-only inbox', 'ro', /read-only \(format inbox, no "capture": true\)/],
    ['ledger', 'led', /read-only \(format ledger/],
    ['inside a git repo (nested dir)', 'in-repo', /inside the git repository/],
    ['broken config', 'inbox', /config is broken/, Object.assign({}, local, { error: 'config is broken' })]
  ]) {
    const r = await cap(id, 'x', undefined, l);
    ok(r.ok === false && re.test(r.error) && !('approve' in r), 'capture refuses — ' + name + ' (' + r.error + ')');
  }
  ok(!fs.existsSync(path.join(dir, 'box')) && !fs.existsSync(path.join(dir, 'repo', 'sub')), 'refusals wrote nothing (no dir created)');

  const p1 = await cap('inbox', 'first #a');
  ok(p1.ok && p1.verdict === 'new' && /^[0-9a-f]{16}$/.test(p1.approve) && !fs.existsSync(box), 'capture dry run → token, nothing written');
  ok((await cap('inbox', 'first #a')).approve === p1.approve, 'same text + same inbox → same token (deterministic)');
  const p2 = await cap('inbox', 'second #b');
  ok((await cap('inbox', 'first #a', p1.approve)).applied === true, 'apply with its token → written');
  const stale = await cap('inbox', 'second #b', p2.approve);
  ok(stale.ok === false && /gate: approval/.test(stale.error), 'a token shown before the inbox changed is refused (stale proposal)');
  ok((fs.statSync(path.join(dir, 'box')).mode & 0o077) === 0, 'the inbox dir is created owner-only (0700)');
  // the owner edited the file by hand and left no trailing newline: the next apply must start a new line
  fs.writeFileSync(box, fs.readFileSync(box, 'utf8').replace(/\n$/, ''));
  const p3 = await cap('inbox', 'second #b');
  const w3 = await cap('inbox', 'second #b', p3.approve);
  const lines = fs.readFileSync(box, 'utf8').split('\n');
  ok(w3.applied === true && lines.length === 3 && lines[2] === '' && JSON.parse(lines[0]).text === 'first #a' && JSON.parse(lines[1]).text === 'second #b', 'append to an inbox without a trailing newline starts a new line (no glued JSON)');
  ok(C.parseInbox(fs.readFileSync(box, 'utf8')).count === 2, 'the inbox still parses after that append');
  ok(JSON.parse(lines[1]).at === '2026-12-07T00:00:00.000Z', 'apply stamps "at" from the clock it is given');
  // a broken inbox is a failure, never "empty"
  fs.appendFileSync(box, 'not json\n');
  const br = await cap('inbox', 'third');
  ok(br.ok === false && /cannot read the inbox/.test(br.error), 'capture on a broken inbox → refused (never treated as empty)');
  // propose mirrors the dry run but never carries the token and never writes
  fs.writeFileSync(box, lines.slice(0, 2).join('\n') + '\n');
  const before = fs.readFileSync(box, 'utf8');
  const pr = await W.propose('inbox', "it's #c", { local, opts });
  ok(pr.ok && pr.verdict === 'new' && !('approve' in pr) && pr.owner === "opencanon capture inbox 'it'\\''s #c'" && fs.readFileSync(box, 'utf8') === before, 'propose → owner line shell-quoted, no token, nothing written');

  // --- repo helpers ------------------------------------------------------------------------------
  for (const s of ["plain", "it's", "a'b'c", "line1\nline2", "$HOME `x` \"q\" \\ !"]) {
    const r = spawnSync('/bin/sh', ['-c', 'printf %s ' + R.shq(s)], { encoding: 'utf8' });
    ok(r.status === 0 && r.stdout === s, 'shq round-trips through /bin/sh — ' + JSON.stringify(s));
  }
  ok(R.gitRoot(path.join(dir, 'repo', 'a', 'b')) === path.join(dir, 'repo') && R.gitRoot(path.join(dir, 'box')) !== path.join(dir, 'repo'), 'gitRoot walks up to the nearest .git, and only above');

  // --- check200: the gate's URL check (https only, 200 only, img must be an image) ----------------
  const resp = (status, ct) => ({ status, headers: { get: k => (k === 'content-type' ? ct : null) }, body: { cancel: () => Promise.resolve() } });
  const f = r => async () => r;
  const c2 = (u, kind, fn, ms) => P.check200(u, kind, fn, ms || 500);
  ok((await c2('not a url', 'url', f(resp(200)))) === 'url "not a url" is not a URL', 'check200: not a URL → reason');
  ok(/is not https/.test(await c2('http://a.example/', 'url', f(resp(200)))), 'check200: http → refused');
  ok(/no fetch available/.test(await c2('https://a.example/', 'url', null)), 'check200: no fetch → reason, not a pass');
  ok(/answered HTTP 404, not 200/.test(await c2('https://a.example/', 'url', f(resp(404)))), 'check200: 404 → reason');
  ok(/answered HTTP 301/.test(await c2('https://a.example/', 'url', f(resp(301)))), 'check200: a non-followed redirect is not 200');
  ok((await c2('https://a.example/', 'url', f(resp(200, 'text/html')))) === null, 'check200: url 200 → null (pass)');
  ok(/not an image/.test(await c2('https://a.example/i.png', 'img', f(resp(200, 'text/html')))), 'check200: img answering 200 text/html → refused');
  ok((await c2('https://a.example/i.png', 'img', f(resp(200, 'IMAGE/PNG')))) === null, 'check200: img 200 image/* (any case) → pass');
  ok(/unreachable: offline/.test(await c2('https://a.example/', 'url', async () => { throw new Error('offline'); })), 'check200: fetch throws → unreachable reason');
  const t0 = Date.now();
  ok(/unreachable: timed out after 50 ms/.test(await c2('https://a.example/', 'url', () => new Promise(() => {}), 50)) && Date.now() - t0 < 2000, 'check200: a hanging fetch times out with a reason');

  // --- private file read obeys the same timeout as the network (why test.js flakes under load) -----
  // test.js runs the CLI with OPENCANON_TIMEOUT_MS=300; a loaded machine can take longer than that to read a
  // local inbox, and the read then fails as "timed out" (seen 2026-12-07: 2 FAIL + a crash at test.js:525).
  const slow = await C.read('inbox', { sources: local.sources, readFile: () => new Promise(r => setTimeout(() => r('late'), 200)), timeoutMs: 20 });
  ok(slow.ok === false && /timed out after 20 ms/.test(slow.error) && !('value' in slow), 'a private file read slower than timeoutMs → ok:false timed out (never a stale or partial value)');

  // --- 2026-12-08 burn: MCP protocol edges (mcpOne / handle) and the local stdio server's framing ----
  const M = require('./surfaces/mcp.js');
  const L = require('./surfaces/local.js');
  const { PassThrough } = require('stream');
  const noFetch = () => { throw new Error('network used'); };

  // mcpOne: malformed requests, protocol fallback, argument shapes, the defensive catch
  let m = await M.mcpOne({ id: 5, method: 'ping' });
  ok(m.error.code === -32600 && m.id === 5, 'mcpOne: no jsonrpc:"2.0" → -32600, id echoed');
  ok((await M.mcpOne(null)).error.code === -32600 && (await M.mcpOne(null)).id === null, 'mcpOne: null message → -32600, id null');
  ok((await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 7 })).error.code === -32600, 'mcpOne: non-string method → -32600');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  ok(m.result.protocolVersion === M.PROTOCOLS[0], 'mcpOne initialize: an unknown protocolVersion → the newest supported, not the echo');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  ok(m.result.protocolVersion === M.PROTOCOLS[0] && !/local/.test(m.result.serverInfo.title) && !/propose_capture/.test(m.result.instructions), 'mcpOne initialize: no params → defaults; public title/instructions name no local or write tool');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_source', arguments: 'journal' } }, { fetch: noFetch });
  ok(m.result.isError && m.result.structuredContent.source === null && /unknown source/.test(m.result.structuredContent.error), 'tools/call: non-object arguments → treated as {} → isError unknown source (no read)');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_source', arguments: { id: 42 } } }, { fetch: noFetch });
  ok(m.result.isError && m.result.structuredContent.source === 42, 'tools/call read_source: a non-string id → isError, no read');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_source', arguments: { id: 'constructor' } } }, { fetch: noFetch });
  ok(m.result.isError && /unknown source/.test(m.result.structuredContent.error), 'tools/call read_source: a prototype key is not a source');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_capture', arguments: { target: 'inbox', text: 'x' } } }, { fetch: noFetch });
  ok(m.error && m.error.code === -32602, 'public mcpOne: propose_capture is an unknown tool (no o.propose)');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_capture', arguments: { target: 'inbox', text: 'x' } } }, { propose: () => Promise.reject(new Error('boom')) });
  ok(m.result && m.result.isError && m.result.structuredContent.ok === false && m.result.structuredContent.error === 'boom', 'tools/call: a runner that rejects → isError result carrying the error (never a JSON-RPC crash)');
  m = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'toString', arguments: {} } });
  ok(m.error && m.error.code === -32602, 'tools/call: a prototype key is not a tool');
  const gp = await M.getProduct('', { fetch: noFetch });
  ok(gp.ok === false && gp.slug === null && gp.error === 'slug is required', 'getProduct(""): refused before any read');

  // handle(): the HTTP edges the public /mcp must answer
  const req = (method, body) => new Request('https://x/mcp', body === undefined ? { method } : { method, body: typeof body === 'string' ? body : JSON.stringify(body) });
  let hr = await M.handle(req('OPTIONS'), { CF_PAGES_COMMIT_SHA: 'v1' });
  ok(hr.status === 204 && (await hr.text()) === '' && hr.headers.get('access-control-allow-origin') === '*' && /POST/.test(hr.headers.get('access-control-allow-methods')) && hr.headers.get('x-opencanon-version') === 'v1', 'handle OPTIONS → 204, empty, CORS preflight headers');
  hr = await M.handle(req('POST', []), {}, noFetch);
  ok(hr.status === 400 && (await hr.json()).error.code === -32600, 'handle: empty batch → 400 / -32600');
  hr = await M.handle(req('POST', [{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 9, method: 'ping' }]), {}, noFetch);
  let hb = await hr.json();
  ok(hr.status === 200 && Array.isArray(hb) && hb.length === 1 && hb[0].id === 9, 'handle: batch with a notification → array without it');
  hr = await M.handle(req('POST', [{ jsonrpc: '2.0', method: 'notifications/initialized' }]), {}, noFetch);
  ok(hr.status === 202 && (await hr.text()) === '', 'handle: batch of notifications only → 202, no body');
  hr = await M.handle(req('POST', [{ id: 1 }, { jsonrpc: '2.0', id: 2, method: 'ping' }]), {}, noFetch);
  hb = await hr.json();
  ok(hr.status === 200 && hb[0].error.code === -32600 && hb[1].result, 'handle: one invalid member of a batch fails alone');
  hr = await M.handle(req('PUT', '{}'), {});
  ok(hr.status === 405 && hr.headers.get('x-opencanon-version') === null, 'handle PUT → 405; no version header without CF_PAGES_COMMIT_SHA');

  // the local stdio server: framing, order, batches, and when propose_capture exists
  const stdio = async (chunks, lcl, extra) => {
    const input = new PassThrough(), output = new PassThrough();
    let out = ''; output.on('data', d => { out += d; });
    const done = L.serveStdio(input, output, lcl, Object.assign({ fetch: noFetch, timeoutMs: 2000 }, extra || {}));
    for (const c of chunks) { input.write(c); await new Promise(r => setImmediate(r)); }
    input.end();
    await done;
    return out.split('\n').filter(Boolean).map(x => JSON.parse(x));
  };
  const ping = id => JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });
  const ping1 = ping(1);
  let so = await stdio([ping1.slice(0, 10), ping1.slice(10) + '\n', ping(2) + '\r\n', '\n  \n', ping(3)], { sources: {}, error: null });
  ok(so.length === 3 && so.map(x => x.id).join() === '1,2,3' && so.every(x => x.result), 'stdio: a message split across chunks, a CRLF line, blank lines and a last line without \\n all parse');
  const slowLocal = { sources: { led: { id: 'led', kind: 'file', path: '/nowhere/led.jsonl', url: 'file:///nowhere/led.jsonl', format: 'ledger', capture: false } }, error: null };
  const slowRead = () => new Promise(r => setTimeout(() => r('{"ts":"2026-11-19T00:00:00Z","rule_id":"a","event":"stated"}\n'), 80));
  so = await stdio([JSON.stringify({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'read_source', arguments: { id: 'led' } } }) + '\n' + ping('fast') + '\n{oops\n'], slowLocal, { readFile: slowRead });
  ok(so.map(x => x.id).join() === 'slow,fast,' && so[0].result.isError === false && so[0].result.structuredContent.value.count === 1 && so[2].error.code === -32700, 'stdio: replies keep request order (a slow read is not overtaken by a ping or a parse error)');
  so = await stdio([JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]) + '\n' + JSON.stringify([JSON.parse(ping(4)), { jsonrpc: '2.0', method: 'notifications/x' }]) + '\n'], { sources: {}, error: null });
  ok(so.length === 1 && Array.isArray(so[0]) && so[0].length === 1 && so[0][0].id === 4, 'stdio: a batch of notifications sends nothing; a mixed batch drops the notification');
  const capLocal = err => ({ sources: { inbox: { id: 'inbox', kind: 'file', path: path.join(dir, 'never.jsonl'), url: 'file://x', format: 'inbox', capture: true } }, error: err });
  const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), callProp = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'propose_capture', arguments: { target: 'inbox', text: 'x' } } });
  so = await stdio([list + '\n' + callProp + '\n'], capLocal('config broken'));
  ok(!so[0].result.tools.some(t => t.name === 'propose_capture') && so[1].error.code === -32602, 'stdio: a broken config → no propose_capture tool (listed or callable)');
  so = await stdio([list + '\n'], capLocal(null));
  const pt = so[0].result.tools.find(t => t.name === 'propose_capture');
  ok(pt && JSON.stringify(pt.inputSchema.properties.target.enum) === '["inbox"]' && pt.annotations.readOnlyHint && !pt.annotations.destructiveHint, 'stdio: a sound capture target → propose_capture listed, enum = the targets, read-only hint');
  so = await stdio([list + '\n'], { sources: { led: slowLocal.sources.led }, error: null });
  ok(!so[0].result.tools.some(t => t.name === 'propose_capture'), 'stdio: private sources but no capture target → no propose_capture');

  // loadLocal: the remaining config shapes
  const cdir = path.join(dir, 'cfg'); fs.mkdirSync(cdir);
  let lr = L.loadLocal({ HOME: dir, OPENCANON_CONFIG: cdir });
  ok(lr.exists === true && /^config .*: /.test(lr.error) && Object.keys(lr.sources).length === 0, 'loadLocal: config path is a directory → an error (exists), not "no config"');
  const cf = path.join(cdir, 's.json');
  fs.writeFileSync(cf, JSON.stringify({ sources: { a: { path: '~/x.jsonl', format: 'ledger', owner: 7 }, b: { path: 'rel/y.jsonl', format: 'inbox' } } }));
  lr = L.loadLocal({ HOME: '/home/fixture', OPENCANON_CONFIG: cf });
  ok(!lr.error && lr.sources.a.path === '/home/fixture/x.jsonl' && lr.sources.a.owner === null && lr.sources.b.path === path.join(cdir, 'rel/y.jsonl') && lr.sources.b.capture === false, 'loadLocal: ~ expands to HOME, a non-string owner → null, capture defaults to false');
  fs.writeFileSync(cf, JSON.stringify({ sources: [] }));
  ok(/no "sources" object/.test(L.loadLocal({ HOME: dir, OPENCANON_CONFIG: cf }).error), 'loadLocal: "sources" as an array → error');
  fs.writeFileSync(cf, 'null');
  ok(/no "sources" object/.test(L.loadLocal({ HOME: dir, OPENCANON_CONFIG: cf }).error), 'loadLocal: JSON null → error, no crash');
  fs.writeFileSync(cf, JSON.stringify({ sources: { a: { path: 'x', format: 'ledger' }, constructor: { path: 'y', format: 'ledger' } } }));
  lr = L.loadLocal({ HOME: dir, OPENCANON_CONFIG: cf });
  ok(lr.error === null && Object.keys(lr.sources).sort().join() === 'a,constructor', 'loadLocal: an id named like a prototype key is just an id (no collision with SOURCES)');
  ok(L.localOpts({ sources: { a: 1 } }, { timeoutMs: 5 }).timeoutMs === 5 && typeof L.localOpts({ sources: {} }).readFile === 'function', 'localOpts: carries the file reader and merges extra opts');

  // --- 2026-12-14 burn: rate-limit units, promote formatters, capture enrich/distill ---------------
  // Known bugs are asserted as they should be but reported, not counted as failures (product code is not
  // changed by a coverage burn). When one is fixed, its line flips to "FIXED" — then move it into ok().
  const known = (cond, name) => console.log((cond ? 'FIXED (move into ok): ' : 'KNOWN BUG: ') + name);
  const RL = require('./surfaces/ratelimit.js');
  const rq = h => new Request('https://x/mcp', { method: 'POST', headers: h || {} });
  ok(RL.clientKey(rq({ 'cf-connecting-ip': '1.1.1.1', 'x-real-ip': '2.2.2.2' })) === '1.1.1.1' && RL.clientKey(rq({ 'x-real-ip': '2.2.2.2' })) === '2.2.2.2' && RL.clientKey(rq()) === 'anon', 'ratelimit clientKey: cf-connecting-ip, then x-real-ip, then one shared "anon" bucket');
  let tm = RL.tooMany({ retryAfter: 7 }, 60, 60000), tmb = await tm.json();
  ok(tm.status === 429 && tm.headers.get('retry-after') === '7' && tm.headers.get('cache-control') === 'no-store' && tm.headers.get('x-ratelimit-remaining') === '0' && /retry-after/.test(tm.headers.get('access-control-expose-headers')) &&
    tmb.jsonrpc === '2.0' && tmb.id === null && tmb.error.code === -32029 && tmb.error.data.limit === 60 && tmb.error.data.windowSeconds === 60 && /Retry after 7 s/.test(tmb.error.message), 'ratelimit tooMany: 429, JSON-RPC error body (code -32029, limit, window), no-store, Retry-After exposed to browsers');
  // sharedHit: one Cache API key per client per aligned window, TTL = the seconds left in that window.
  const store = new Map(), puts = [];
  const sc = { match: async u => store.has(u) ? new Response(store.get(u)) : undefined, put: async (u, r) => { puts.push([u, r.headers.get('cache-control')]); store.set(u, await r.text()); } };
  let sh = await RL.sharedHit(sc, rq(), '::1', 60000, 6e6 + 15000);
  ok(sh.count === 1 && sh.retryAfter === 45 && puts[0][0] === 'https://x/__ratelimit/%3A%3A1/100' && puts[0][1] === 'max-age=45', 'ratelimit sharedHit: key URL-encodes the client (IPv6), names the aligned window, TTL = seconds left (45)');
  sh = await RL.sharedHit(sc, rq(), '::1', 60000, 6e6 + 59999);
  ok(sh.count === 2 && sh.retryAfter === 1 && puts[1][1] === 'max-age=1', 'ratelimit sharedHit: counts up in the same window; last ms → retryAfter / TTL floor at 1 s');
  ok((await RL.sharedHit(sc, rq(), '::1', 60000, 6e6 + 60000)).count === 1, 'ratelimit sharedHit: the next aligned window starts again at 1');
  store.set('https://x/__ratelimit/junk/100', 'not a number');
  ok((await RL.sharedHit(sc, rq(), 'junk', 60000, 6e6)).count === 1, 'ratelimit sharedHit: an unreadable cached count reads as 0 (no NaN, no crash)');
  // middleware: remaining is the lower of the two layers; a failing put still falls back to memory.
  const seeded = new Map([['https://x/__ratelimit/9.9.9.9/100', '50']]);
  const seededCache = { match: async u => seeded.has(u) ? new Response(seeded.get(u)) : undefined, put: async (u, r) => { seeded.set(u, await r.text()); } };
  const okNext = () => new Response('ok');
  let mres = await RL.middleware({ now: () => 6e6, cache: seededCache })({ request: rq({ 'cf-connecting-ip': '9.9.9.9' }), next: okNext });
  ok(mres.status === 200 && mres.headers.get('x-ratelimit-remaining') === '9', 'ratelimit middleware: x-ratelimit-remaining = the lower of in-memory (59) and shared (60-51=9)');
  const putFails = RL.middleware({ now: () => 6e6, cache: { match: async () => undefined, put: async () => { throw new Error('put down'); } } });
  const ce2 = console.error; console.error = () => {};
  const pst = [];
  for (let i = 0; i < 61; i++) pst.push((await putFails({ request: rq({ 'cf-connecting-ip': '8.8.8.8' }), next: okNext })).status);
  console.error = ce2;
  ok(pst.slice(0, 60).every(s => s === 200) && pst[60] === 429, 'ratelimit middleware: a failing cache.put falls back to the in-memory limit (429 at 61)');
  mres = await RL.middleware({ now: () => 6e6, cache: null })({ request: rq(), next: okNext });
  ok(mres.status === 200 && mres.headers.get('x-ratelimit-remaining') === '59', 'ratelimit middleware: cache: null → in-memory only, no shared lookup');
  mres = await RL.middleware({ now: () => 6e6, cache: null })({ request: rq(), next: () => Response.redirect('https://x/elsewhere', 302) });
  ok(mres.status === 302 && mres.headers.get('x-ratelimit-limit') === null, 'ratelimit middleware: a response with immutable headers passes through unchanged (no crash)');
  // limiter: exact window edge and the bounded store's sweep.
  let lt = 0;
  const lim = RL.limiter({ now: () => lt, max: 2, windowMs: 1000 });
  lim.rateLimit('a'); lim.rateLimit('a');
  const third = lim.rateLimit('a'); lt = 999; const atEdge = lim.rateLimit('a'); lt = 1000; const fresh = lim.rateLimit('a');
  ok(!third.ok && third.retryAfter === 1 && !atEdge.ok && fresh.ok && fresh.remaining === 1, 'ratelimit limiter: custom max/window; refused until exactly windowMs, then a fresh window');
  let st = 0;
  const sweep = RL.limiter({ now: () => st });
  for (let i = 0; i < RL.KEEP - 1; i++) sweep.rateLimit('old' + i);
  st = 30000; sweep.rateLimit('live');
  st = 60000; sweep.rateLimit('new');
  ok(sweep.size() === 2, 'ratelimit limiter: a full store sweeps only expired windows (keeps the live one, adds the new) — size ' + sweep.size());
  for (let i = 0; i < 60; i++) sweep.rateLimit('live');
  ok(!sweep.rateLimit('live').ok, 'ratelimit limiter: the client kept by the sweep keeps its count (still refused)');

  // promote formatters: ledger time, rule_id slug, ledger line, feed date, the three journal faces.
  for (const [iso, tz, want] of [
    ['2026-12-07T18:00:00Z', 'America/Edmonton', '2026-12-07T11:00:00-07:00'],
    ['2026-07-01T12:00:00Z', 'America/Edmonton', '2026-07-01T06:00:00-06:00'],
    ['2026-03-08T08:59:59Z', 'America/Edmonton', '2026-03-08T01:59:59-07:00'],
    ['2026-03-08T09:00:00Z', 'America/Edmonton', '2026-03-08T03:00:00-06:00'],
    ['2026-11-01T07:59:59Z', 'America/Edmonton', '2026-11-01T01:59:59-06:00'],
    ['2026-11-01T08:00:00Z', 'America/Edmonton', '2026-11-01T01:00:00-07:00'],
    ['2026-12-07T18:00:00.999Z', 'America/Edmonton', '2026-12-07T11:00:00-07:00'],
    ['2026-12-07T18:00:00Z', 'Asia/Kolkata', '2026-12-07T23:30:00+05:30'],
    ['2026-12-07T18:00:00Z', 'America/St_Johns', '2026-12-07T14:30:00-03:30'],
    ['2026-12-07T18:00:00Z', 'UTC', '2026-12-07T18:00:00+00:00'],
    ['2026-12-31T23:30:00Z', 'Asia/Hong_Kong', '2027-01-01T07:30:00+08:00']]) {
    ok(P.zonedIso(iso, tz) === want, 'promote zonedIso ' + iso + ' ' + tz + ' → ' + want + ' (got ' + P.zonedIso(iso, tz) + ')');
  }
  ok(throwsLike(() => P.zonedIso('not a time', 'UTC'), /unreadable time/), 'promote zonedIso: an unreadable time throws (never a guessed ts)');
  const RID = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
  ok(P.slug('Fix https://X.com/a #Tag the THING') === 'fix-the-thing' && P.slug('Café Déjà vu!') === 'cafe-deja-vu' && P.slug('  --Seams   fail_loudly--  ') === 'seams-fail-loudly', 'promote slug: lowercase kebab, links and #tags dropped, accents folded, punctuation collapsed');
  const longS = P.slug('word '.repeat(30));
  ok(longS.length <= 60 && RID.test(longS) && P.slug('a'.repeat(70)) === 'a'.repeat(60), 'promote slug: ≤ 60 chars, cut on a word boundary, never a trailing hyphen; one long word is cut at 60');
  ok(P.slug('正史腦') === '' && P.slug('#only #tags') === '', 'promote slug: a title with no latin letters or digits → "" (promote then refuses and asks for --slug / rule id)');
  ok(P.ledgerLine({ ts: 't', rule_id: 'r', note: '正史 "q"\n' }) === '{"ts": "t", "rule_id": "r", "note": "正史 \\"q\\"\\n"}', 'promote ledgerLine: Python json.dumps layout (", " / ": "), key order kept, non-ASCII kept raw, quotes and newlines escaped');
  { const py = spawnSync('python3', ['-c', 'import json,sys; print(json.dumps(json.loads(sys.stdin.read()), ensure_ascii=False))'], { input: JSON.stringify({ ts: '2026-12-07T11:00:00-07:00', note: 'tab\there 正史 \u001f "q" \\ end' }), encoding: 'utf8' });
    if (py.status === 0) ok(py.stdout.trim() === P.ledgerLine({ ts: '2026-12-07T11:00:00-07:00', note: 'tab\there 正史 \u001f "q" \\ end' }), 'promote ledgerLine == Python json.dumps(ensure_ascii=False) byte for byte (control chars, backslash, CJK)');
    else console.log('skip: python3 not available for the ledgerLine parity check'); }
  ok(P.feedDate('2026-12-14') === 'Mon, 14 Dec 2026 16:00:00 -0000' && P.feedDate('2024-02-29') === 'Thu, 29 Feb 2024 16:00:00 -0000' && P.feedDate('2027-01-01') === 'Fri, 01 Jan 2027 16:00:00 -0000', 'promote feedDate: RFC 822 day/month names, zero-padded day, 16:00:00 -0000');
  const jf = P.journalFaces({ d: '2026-12-14', slug: 'a-b', tag: 'Ship  extra', tEn: 'Fish & <chips>', xEn: 'x > y & z', url: 'https://e.example/?a=1&b=2', img: 'https://e.example/i.png', lEn: 'Read' });
  ok(/<title>Ship: Fish &amp; &lt;chips&gt;<\/title>/.test(jf.item) && /<link>https:\/\/e\.example\/\?a=1&amp;b=2<\/link>/.test(jf.item) && /<description>x &gt; y &amp; z<\/description>/.test(jf.item) &&
    /<guid isPermaLink="false">dawn-changelog-2026-12-14-a-b<\/guid>/.test(jf.item) && /<pubDate>Mon, 14 Dec 2026 16:00:00 -0000<\/pubDate>/.test(jf.item), 'promote journalFaces item: XML-escaped title/link/description, title = first tag word + headline, guid + pubDate');
  ok(jf.card.startsWith(' {\n  "d": "2026-12-14",') && jf.card.endsWith('\n },\n') && JSON.parse(jf.card.trim().replace(/,$/, '')).tEn === 'Fish & <chips>', 'promote journalFaces card: indent-1 JSON inside the array, trailing comma, values raw (JSON, not XML)');
  ok(jf.section === '## 2026-12-14 — Fish & <chips>\n\n![Fish & <chips>](https://e.example/i.png)\n\nx > y & z\n\n[Read](https://e.example/?a=1&b=2)\n\n', 'promote journalFaces section: the markdown face (heading, image, body, link)');
  // inboxOf / readRaw: the promote source lookups.
  const loc = { config: '/cfg.json', error: null, sources: { box: { format: 'inbox', path: '/b' }, led: { format: 'ledger', path: '/l' } } };
  ok(P.inboxOf('box', loc) === loc.sources.box && throwsLike(() => P.inboxOf('journal', loc), /public source, not an inbox/) && throwsLike(() => P.inboxOf('nope', loc), /no inbox "nope" — register one in \/cfg\.json/) &&
    throwsLike(() => P.inboxOf('led', loc), /not an inbox \(format ledger\)/) && throwsLike(() => P.inboxOf('box', Object.assign({}, loc, { error: 'config broken' })), /^config broken$/) && throwsLike(() => P.inboxOf('constructor', loc), /no inbox "constructor"/),
    'promote inboxOf: an inbox → its source; public id, unknown id, wrong format, broken config, prototype key → each refused with why');
  const rawSrc = { box: { id: 'box', kind: 'file', path: '/b', url: 'file:///b', format: 'inbox' } };
  ok(await P.readRaw('box', { sources: rawSrc, readFile: async () => INBOX }) === INBOX, 'promote readRaw: returns the raw text the client just validated');
  let rr = null; try { await P.readRaw('box', { sources: rawSrc, readFile: async () => '{oops\n' }); } catch (e) { rr = e.message; }
  ok(/^cannot read "box": /.test(rr || ''), 'promote readRaw: a source the client rejects → throws (never hands back unvalidated text): ' + rr);

  // capture pipeline units: distill / dedupeKey / enrich (the hash an item is cited by forever).
  ok(W.distill('  a  \r\nb\t\r\n\r\n\r\n\r\n c \n') === 'a\nb\n\n c' && W.distill(' \n  \t\n x') === 'x', 'write distill: CRLF/CR → LF, trailing spaces cut, 3+ newlines → one blank line, trimmed; inner indent kept');
  ok(throwsLike(() => W.distill(' \n\t '), /empty after distilling/) && throwsLike(() => W.distill(null), /nothing to capture/) && throwsLike(() => W.distill('x'.repeat(W.MAX_CHARS + 1)), /capture too long: 8001 chars/) && W.distill('x'.repeat(W.MAX_CHARS)).length === W.MAX_CHARS, 'write distill: empty, non-string and > MAX_CHARS refused; exactly MAX_CHARS passes');
  ok(W.dedupeKey('Hello   World\n') === W.dedupeKey('hello world') && W.dedupeKey('hello world') !== W.dedupeKey('world hello') && /^sha256:[0-9a-f]{64}$/.test(W.dedupeKey('x')), 'write dedupeKey: case and whitespace ignored, word order counts, sha256:<64 hex>');
  ok(W.dedupeKey('hello world') === 'sha256:b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9', 'write dedupeKey: pinned value (a change re-keys every stored inbox item and breaks every opencanon: citation)');
  const en = W.enrich('First line #Canon #canon #dawn-ai #長期\nsee https://a.example/x (and [https://b.example/y]) "https://c.example/z" #2026');
  ok(en.title === 'First line #Canon #canon #dawn-ai #長期' && JSON.stringify(en.tags) === '["canon","dawn-ai","長期","2026"]' && JSON.stringify(en.urls) === '["https://a.example/x","https://b.example/y","https://c.example/z"]' && en.via === 'opencanon-cli' && en.hash === W.dedupeKey(en.text),
    'write enrich: title = first line; tags lowercased, deduped, unicode + digits; urls stop at ) ] " ; hash = dedupeKey');
  ok(W.enrich('a'.repeat(81)).title === 'a'.repeat(79) + '…' && W.enrich('a'.repeat(80)).title === 'a'.repeat(80) && W.enrich('C# is not #a-tag? x#no').tags.join() === 'a-tag', 'write enrich: title cut to 79 + … only above 80 chars; "#" must start a word to be a tag');
  const surr = W.enrich('a'.repeat(78) + '😀 tail').title;
  known(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(surr), 'write enrich title cut splits a surrogate pair: an emoji at char 79 leaves a lone high surrogate before "…" (stored in the inbox, shown as �) — slice(0, 79) counts UTF-16 units');
  const pun = W.enrich('see https://a.example/x. and https://b.example/y, then https://c.example/z;').urls;
  known(JSON.stringify(pun) === '["https://a.example/x","https://b.example/y","https://c.example/z"]', 'write enrich urls keep sentence punctuation: "https://a.example/x." stored with the trailing . , ; (got ' + JSON.stringify(pun) + ')');

  // --- 2026-12-21 burn: strict-parser refusals, journalCheck, the gate's python apply step, inbox review, the repo guard ---
  {
  const HX = c => 'sha256:' + c.repeat(64);
  // parsers: each refusal branch that keeps a changed source from reading as a value
  ok(['parseJournal', 'parseLedger', 'parseInbox', 'parseJournalCards', 'parseFeed'].every(k => [null, undefined, 7, {}].every(v => throwsLike(() => C[k](v), /not text|not an RSS feed/))), 'parsers: a non-string source → throws, never an empty value');
  const cardOf = (slug, d, extra) => Object.assign({ d, cat: 'infra', tag: 'Infra', slug, tEn: 'Title ' + slug, tZh: '標題', xEn: 'Body', xZh: '內文', img: 'https://a.example/i.png', fit: 'cover', url: 'https://a.example/', lEn: 'Open', lZh: '開啟' }, extra || {});
  const page = cards => '<script>\nvar ENTRIES = [\n' + cards.map(c => JSON.stringify(c)).join(',\n') + '\n];\nvar after = ["]"];\n</script>\n';
  const tricky = 'a "quoted ]" and } and a trailing backslash \\';
  let pc = C.parseJournalCards(page([cardOf('one', '2026-12-01', { xEn: tricky }), cardOf('two', '2026-12-03'), cardOf('three', '2026-12-03')]));
  ok(pc.count === 3 && pc.latest.slug === 'two' && pc.cats.infra === 3, 'parseJournalCards: brackets, escaped quotes and a trailing backslash inside strings do not end the array; latest = max date, first wins a tie');
  ok(throwsLike(() => C.parseJournalCards('var ENTRIES = [{"d":"2026-12-01"'), /never closes/) && throwsLike(() => C.parseJournalCards('var ENTRIES = [];'), /ENTRIES is empty/) && throwsLike(() => C.parseJournalCards("var ENTRIES = [{d:'x'}];"), /ENTRIES is not JSON/), 'parseJournalCards: a truncated, empty or non-JSON array → throws');
  ok(throwsLike(() => C.parseJournalCards(page([cardOf('one', 'soon')])), /one has an unreadable date/) && throwsLike(() => C.parseJournalCards(page([cardOf('one', '2026-12-01'), cardOf('one', '2026-12-02')])), /duplicate slug one/), 'parseJournalCards: unreadable date, repeated slug → throws');
  const feedItem = (guid, title) => '    <item>\n      <title>' + title + '</title>\n      <guid isPermaLink="false">' + guid + '</guid>\n      <pubDate>Tue, 01 Dec 2026 16:00:00 -0000</pubDate>\n    </item>\n';
  const feedOf = items => '<rss version="2.0">\n  <channel>\n' + items.join('') + '  </channel>\n</rss>\n';
  ok(C.parseFeed(feedOf([feedItem('g1', 'A'), feedItem('g2', 'B')])).latest.guid === 'g1' && throwsLike(() => C.parseFeed(feedOf([feedItem('g1', 'A'), feedItem('g1', 'B')])), /duplicate guid g1/), 'parseFeed: first item wins a date tie; a repeated guid → throws');
  ok(C.parseJournal('## 2026-13-45 — Not a date\n\n## 2026-12-01 — Real\n').count === 1 && throwsLike(() => C.parseJournal('## 2026-13-45 — Not a date\n'), /no dated entries/), 'parseJournal: an impossible date is not an entry; nothing else → throws');
  const bare = C.inboxItems(JSON.stringify({ at: '2026-12-01T00:00:00Z', hash: HX('a'), text: 'line one\nsecret body', tags: ['x', 7, null] }) + '\n\n');
  ok(bare.length === 1 && bare[0].title === 'line one' && bare[0].tags.join() === 'x' && !JSON.stringify(bare).includes('secret body'), 'inboxItems: no stored title → first line only; non-string tags dropped; the body never comes back');

  // read(): the source shapes a surface could hand over wrongly
  const rd = (src, extra) => C.read('p', Object.assign({ sources: { p: src }, readFile: async () => { throw new Error('must not read'); } }, extra || {}));
  let rx = await rd({ id: 'p', kind: 'file', format: 'ledger' });
  ok(rx.ok === false && rx.error === 'private source has no path' && rx.url === null, 'read: a private source with no path → a failure value, the file reader is never called');
  rx = await rd({ id: 'p', kind: 'file', path: '/x', format: 'constructor' });
  ok(rx.ok === false && /unknown format "constructor"/.test(rx.error), 'read: a format named like a prototype key is unknown, never called');
  const keepFetch = globalThis.fetch;
  try { globalThis.fetch = undefined; rx = await C.read('registry'); } finally { globalThis.fetch = keepFetch; }
  ok(rx.ok === false && rx.error === 'no fetch available' && rx.url === C.SOURCES.registry.url, 'read: a runtime with no fetch → a failure value naming the source');

  // journalCheck: the gate's read-back. Its exit code is all that stands between a half-landed entry and the push.
  const jd = path.join(dir, 'journal'); fs.mkdirSync(path.join(jd, 'changelog'), { recursive: true });
  const jp = path.join(jd, 'changelog.html'), fp = path.join(jd, 'changelog', 'feed.xml'), mp = path.join(jd, 'changelog.md');
  const oldC = cardOf('old', '2026-12-01'), newC = cardOf('new', '2026-12-02', { ref: 'opencanon:' + HX('a') });
  const faces = cs => { const f = cs.map(P.journalFaces); fs.writeFileSync(jp, page(cs)); fs.writeFileSync(fp, feedOf(f.map(x => x.item))); fs.writeFileSync(mp, '# Journal\n\n' + f.map(x => x.section).join('')); };
  const jc = (slug, ref) => P.journalCheck(jp, slug || 'new', ref || newC.ref);
  faces([newC, oldC]);
  let jr = await jc();
  ok(jr.ok === true && jr.error === undefined && Object.values(jr.checks).every(Boolean) && JSON.stringify(jr.counts) === '{"cards":2,"feed":2,"md":2}', 'journalCheck: three faces agree, this entry on top, citing the item → ok');
  jr = await jc('new', 'opencanon:' + HX('b'));
  ok(jr.ok === false && jr.checks.card === false && jr.checks.feed && jr.checks.md, 'journalCheck: the card cites another item → not ok');
  ok((await jc('old')).ok === false && (await jc('missing')).ok === false, 'journalCheck: an entry that is not on top, or not there → not ok (no throw)');
  fs.writeFileSync(fp, feedOf([P.journalFaces(oldC).item]));
  jr = await jc();
  ok(jr.ok === false && jr.checks.counts === false && jr.checks.feed === false && jr.checks.card && jr.checks.md, 'journalCheck: the entry missing from the feed only → not ok, and the check that failed is named');
  faces([newC, oldC]); fs.writeFileSync(mp, fs.readFileSync(mp, 'utf8').replace('Title new\n', 'Retitled\n'));
  jr = await jc();
  ok(jr.ok === false && jr.checks.md === false && jr.checks.counts && jr.checks.feed, 'journalCheck: same counts but the md title drifted → not ok');
  faces([newC, oldC]); fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').replace('dawn-changelog-2026-12-02-new', 'dawn-changelog-2026-12-02-other'));
  jr = await jc();
  ok(jr.ok === false && jr.checks.feed === false && jr.checks.counts && jr.checks.md && jr.checks.card, 'journalCheck: same counts but the feed guid drifted → not ok');
  fs.rmSync(fp); fs.writeFileSync(mp, 'nothing dated\n');
  jr = await jc();
  ok(jr.ok === false && /feed: ENOENT/.test(jr.error) && /md: journal: no dated entries/.test(jr.error) && !jr.checks, 'journalCheck: unreadable faces → not ok, every broken one named');

  // APPLY_PY: the script the owner runs in the target repo. Later file refused → the earlier ones stay untouched.
  const pyRun = (ops, ref) => spawnSync('python3', ['-c', P.APPLY_PY, Buffer.from(JSON.stringify({ ref: ref || newC.ref, ops })).toString('base64')], { cwd: jd, encoding: 'utf8' });
  if (spawnSync('python3', ['--version']).status === 0) {
    const w = (n, s) => fs.writeFileSync(path.join(jd, n), s), g = n => fs.readFileSync(path.join(jd, n), 'utf8');
    const ops = [{ file: 'a.txt', where: 'after', anchor: 'TOP\r\n', text: '長 😀\r\n' }, { file: 'b.txt', where: 'before', anchor: 'OLD', text: 'NEW ' }];
    w('a.txt', 'TOP\r\nrest\r\nTOP\r\n'); w('b.txt', 'moved');
    let pr = pyRun(ops);
    ok(pr.status !== 0 && /anchor moved in b\.txt - nothing written/.test(pr.stderr) && g('a.txt') === 'TOP\r\nrest\r\nTOP\r\n' && g('b.txt') === 'moved', 'apply step: the second file\'s anchor moved → exit != 0 and the first file is untouched (no partial entry)');
    w('b.txt', 'OLD cites ' + newC.ref);
    pr = pyRun(ops);
    ok(pr.status !== 0 && /already cites .* in b\.txt/.test(pr.stderr) && g('a.txt') === 'TOP\r\nrest\r\nTOP\r\n', 'apply step: only the second file already cites the item → refused, the first file is untouched');
    w('b.txt', 'x OLD OLD');
    pr = pyRun(ops);
    ok(pr.status === 0 && g('a.txt') === 'TOP\r\n長 😀\r\nrest\r\nTOP\r\n' && g('b.txt') === 'x NEW OLD OLD', 'apply step: inserts at the FIRST anchor only; CRLF and non-ASCII text kept byte for byte');
  } else console.log('skip: no python3 — apply step not run');

  // promote: the refusals no run in test.js reaches
  const pdir = path.join(dir, 'prepo'); fs.mkdirSync(path.join(pdir, '.git'), { recursive: true });
  const put = (n, s) => { const p = path.join(pdir, n); fs.writeFileSync(p, s); return p; };
  const srcOf = (id, p, format, capture) => ({ id, kind: 'file', path: p, url: 'file://' + p, format, owner: null, capture: !!capture });
  const ev = (rule_id, note) => JSON.stringify({ ts: '2026-12-01T00:00:00Z', rule_id, event: 'stated', note });
  const boxP = path.join(dir, 'review-inbox.jsonl');
  const T0 = '2026-12-05T00:00:00Z';
  fs.writeFileSync(boxP, [['a', T0], ['b', T0], ['c', '2026-12-06T00:00:00Z']].map(([c, at]) => JSON.stringify({ at, hash: HX(c), title: 'Item ' + c, text: 'Item ' + c })).join('\n') + '\n');
  const pl = { config: 'cfg', error: null, sources: { box: srcOf('box', boxP, 'inbox'), led: srcOf('led', put('led.jsonl', ev('r1', 'x') + '\n'), 'ledger') } };
  const po = extra => Object.assign({ local: pl, opts: L.localOpts(pl) }, extra);
  let p1 = await P.promote('box', HX('a'), po({}));
  ok(p1.ok === false && p1.to === null && /--to <canon-id>/.test(p1.error), 'promote: no target → refused, never a default target');
  p1 = await P.promote('box', HX('a'), po({ to: 'led', scope: '  ' }));
  ok(p1.ok === false && p1.error === '--scope is empty', 'promote ledger: a blank --scope → refused');
  p1 = await P.promote('box', HX('a'), po({ to: 'led' }));
  const app = p1.ok && p1.gate.steps[1].cmd;
  ok(p1.ok && app.startsWith("printf '%s\\n' "), 'promote ledger: target ends in a newline → plain append');
  put('led.jsonl', ev('r1', 'x'));
  p1 = await P.promote('box', HX('a'), po({ to: 'led' }));
  const sh = p1.ok ? spawnSync('/bin/sh', ['-c', p1.gate.steps[1].cmd], { cwd: pdir, encoding: 'utf8' }) : { status: -1 };
  ok(sh.status === 0 && C.parseLedger(fs.readFileSync(path.join(pdir, 'led.jsonl'), 'utf8')).count === 2, 'promote ledger: target with no final newline → the printed append, run for real, still gives two parseable events');

  // inbox review
  const Inb = require('./surfaces/inbox.js');
  let rv = await Inb.review('box', po({}));
  ok(rv.ok && rv.items.map(i => i.title.slice(-1)).join('') === 'cba' && rv.items.every(i => !('n' in i)), 'inbox review: newest first; equal timestamps → the later line first');
  ok(rv.ok && rv.items.filter(i => !i.unpromoted).map(i => i.title).join() === 'Item a' && rv.targets[0].cites === 1, 'inbox review: the item just landed in the ledger reads as promoted, the others do not');
  const noT = { config: 'cfg', error: null, sources: { box: pl.sources.box } };
  rv = await Inb.review('box', { local: noT, opts: L.localOpts(noT) });
  ok(rv.ok && rv.targets.length === 0 && rv.items.every(i => i.unpromoted) && /no registered target/.test(rv.note), 'inbox review: no registered target → all unpromoted, and the note says why');
  put('led.jsonl', '{broken\n');
  rv = await Inb.review('box', po({}));
  ok(rv.ok === false && /cannot read "led"/.test(rv.error) && !rv.items, 'inbox review: a broken target fails the review — never shown as "unpromoted"');

  // CLI: a broken private config
  const badCfg = path.join(dir, 'broken.json'); fs.writeFileSync(badCfg, '{');
  const cs = spawnSync(process.execPath, [path.join(__dirname, 'bin/opencanon.js'), 'sources'], { encoding: 'utf8', env: Object.assign({}, process.env, { OPENCANON_CONFIG: badCfg }) });
  ok(cs.status === 1 && /not JSON/.test(cs.stderr) && JSON.parse(cs.stdout).map(s => s.id).join() === Object.keys(C.SOURCES).join(), 'CLI sources: broken private config → public ones listed, the error on stderr, exit 1');

  // the repo guard ("OpenCanon never writes a repo's files")
  const capOf = async (p, text) => {
    const loc = { config: 'cfg', error: null, sources: { cap: srcOf('cap', p, 'inbox', true) } }, o = { local: loc, opts: L.localOpts(loc) };
    const dry = await W.capture('cap', text, o);
    return dry.ok ? W.capture('cap', text, Object.assign({ apply: dry.approve }, o)) : dry;
  };
  const inRepo = put('inrepo.jsonl', '');
  let gr = await capOf(inRepo, 'direct');
  ok(gr.ok === false && /inside the git repository/.test(gr.error) && fs.readFileSync(inRepo, 'utf8') === '', 'capture: a target inside a git repo → refused, file unchanged');
  const fl = path.join(dir, 'file-link.jsonl'); fs.symlinkSync(inRepo, fl);
  fs.mkdirSync(path.join(pdir, 'sub')); fs.writeFileSync(path.join(pdir, 'sub', 'i.jsonl'), '');
  const dl = path.join(dir, 'dir-link'); fs.symlinkSync(path.join(pdir, 'sub'), dl);
  await capOf(fl, 'via file link'); await capOf(path.join(dl, 'i.jsonl'), 'via dir link');
  known(fs.readFileSync(inRepo, 'utf8') === '' && fs.readFileSync(path.join(pdir, 'sub', 'i.jsonl'), 'utf8') === '', 'write targetOf repo guard is bypassed by a symlink: a capture target that is (or sits under) a symlink into a git repo is written — gitRoot walks the unresolved path');

  const cited = C.ledgerIndex(ev('r1', 'Owner capture (opencanon:' + HX('a') + '): 「follow-up to opencanon:' + HX('b') + '」')).refs;
  known(cited.length === 1 && cited[0] === HX('a'), 'canon ledgerIndex counts a citation quoted inside the captured text: promoting an item that mentions opencanon:<other hash> marks the other item "already-promoted", so it can never be promoted');
  const tagN = C.parseInbox(JSON.stringify({ at: T0, hash: HX('a'), text: 'x', tags: ['constructor'] })).tags.constructor;
  known(tagN === 1, 'canon parseInbox/parseLedger tally on a plain {}: a tag or event named "constructor" gets the count ' + JSON.stringify(String(tagN)));
  let regErr = null; try { C.parseRegistry({ statuses: { live: 'x' }, products: [{ slug: 'constructor', name: 'n', status: 'live', url: 'https://a.example/', descEn: 'e', descZh: 'z' }] }); } catch (e) { regErr = e.message; }
  known(regErr === null, 'canon parseRegistry (same in parseJournalCards, parseFeed): one slug named "constructor" fails the whole source: ' + regErr);
  const dash = await W.propose('cap', '-', (() => { const loc = { config: 'cfg', error: null, sources: { cap: srcOf('cap', path.join(dir, 'absent.jsonl'), 'inbox', true) } }; return { local: loc, opts: L.localOpts(loc) }; })());
  known(dash.ok === false || !/ '-'$/.test(dash.owner), 'write propose: text "-" gives the owner line "' + dash.owner + '", which reads stdin instead of capturing "-"');
  }

  // --- 2026-12-21 second burn: scripts/dawn-chrome.mjs (a CI gate) offline, and the journal prepare refusals ---
  {
  // The gate must never pass silently. The real script runs in a scratch repo; only its fetch is stubbed.
  const chromeRepo = name => { const d = path.join(dir, name); fs.mkdirSync(path.join(d, 'scripts'), { recursive: true }); fs.copyFileSync(path.join(__dirname, 'scripts/dawn-chrome.mjs'), path.join(d, 'scripts/dawn-chrome.mjs')); return d; };
  const cstub = path.join(dir, 'chrome-stub.cjs'), ctmp = path.join(dir, 'chrome-tmp'); fs.mkdirSync(ctmp);
  fs.writeFileSync(cstub, 'if (process.env.CH_MODE) globalThis.fetch = async u => { if (process.env.CH_MODE === "throw") throw new Error("offline");' +
    ' const s = Number(process.env.CH_MODE); return { ok: s === 200, status: s, text: async () => process.env.CH_BODY.replace("@URL", String(u)) }; };\n');
  const chrome = (repo, body, args, mode) => spawnSync(process.execPath, ['--require', cstub, path.join(repo, 'scripts/dawn-chrome.mjs')].concat(args || []),
    { encoding: 'utf8', cwd: dir, timeout: 20000, env: Object.assign({}, process.env, { CH_MODE: mode || '200', CH_BODY: body, TMPDIR: ctmp }) });
  const says = (line, code) => 'delete process.env.CH_MODE; console.log("@URL"); console.log("ARGS " + JSON.stringify(process.argv.slice(2))); console.log(' + JSON.stringify(line) + '); process.exitCode = ' + (code || 0) + ';';
  const crepo = chromeRepo('chrome'), real = fs.realpathSync(crepo);
  const argsOf = r => { const m = /^ARGS (.*)$/m.exec(r.stdout); return m ? JSON.parse(m[1]) : []; };
  let cr = chrome(crepo, says('dawn-chrome: OK'));
  ok(cr.status === 0 && argsOf(cr)[0] === 'check' && fs.realpathSync(argsOf(cr)[1]) === real && cr.stdout.includes('https://dawnstudio.app/lib/dawn-chrome/v1/dawn-chrome.mjs'), 'dawn-chrome: no argument → fetches the shared component and runs `check` on this repo (not the cwd), exit 0');
  cr = chrome(crepo, says('synced'), ['sync']);
  ok(cr.status === 0 && argsOf(cr)[0] === 'sync', 'dawn-chrome sync: the command is passed on, exit 0');
  cr = chrome(crepo, 'console.error("header drifted"); process.exitCode = 3;');
  ok(cr.status === 3 && /header drifted/.test(cr.stderr), 'dawn-chrome check: the component fails → its exit code and stderr come through');
  cr = chrome(crepo, 'export const nothing = 1;');
  ok(cr.status === 1 && /component did not run/.test(cr.stderr), 'dawn-chrome check: the component exits 0 without saying OK → exit 1, never a silent pass');
  cr = chrome(crepo, '<!doctype html><title>moved</title>');
  ok(cr.status !== 0 && cr.status !== null, 'dawn-chrome check: the URL serves an HTML page with 200 → fails');
  cr = chrome(crepo, 'process.kill(process.pid, "SIGKILL");');
  ok(cr.status === 1, 'dawn-chrome check: the component is killed by a signal → exit 1 (no exit code is not 0)');
  cr = chrome(crepo, '', ['check'], '404');
  ok(cr.status === 1 && /cannot fetch .*HTTP 404/.test(cr.stderr), 'dawn-chrome check: the component URL answers 404 → exit 1, the URL and status named');
  ok(chrome(crepo, '', ['check'], 'throw').status === 1, 'dawn-chrome check: no network → exit 1');
  ok(fs.readdirSync(ctmp).filter(n => /^dawn-chrome-/.test(n)).length === 0, 'dawn-chrome: the fetched component is removed from the temp dir after every run');
  const spaced = chromeRepo('chrome with space');
  cr = chrome(spaced, says('dawn-chrome: OK'));
  known(argsOf(cr)[1] === fs.realpathSync(spaced), 'scripts/dawn-chrome.mjs passes a URL-encoded repo path when the checkout path has a space or non-ASCII character: ' + JSON.stringify(path.basename(argsOf(cr)[1] || '')));

  // promote --to a journal: what prepare refuses before anything is offered
  const HJ = 'sha256:' + 'e'.repeat(64), HK = 'sha256:' + 'f'.repeat(64);
  const jr2 = path.join(dir, 'jrepo'); fs.mkdirSync(path.join(jr2, '.git'), { recursive: true }); fs.mkdirSync(path.join(jr2, 'changelog'));
  const old = { d: '2026-01-10', cat: 'infra', tag: 'Infra', slug: 'old', tEn: 'Old entry', tZh: '舊', xEn: 'Body', xZh: '內文', img: 'https://a.example/i.png', fit: 'cover', url: 'https://a.example/', lEn: 'Open', lZh: '開啟' };
  const of = P.journalFaces(old);
  const F = { html: path.join(jr2, 'changelog.html'), feed: path.join(jr2, 'changelog', 'feed.xml'), md: path.join(jr2, 'changelog.md') };
  const good = { html: '<script>\nvar ENTRIES = [\n' + of.card.replace(/,\n$/, '\n') + '];\n</script>\n', feed: '<rss version="2.0">\n  <channel>\n' + of.item + '  </channel>\n</rss>\n', md: '# Journal\n\n' + of.section };
  const lay = over => { const g = Object.assign({}, good, over || {}); Object.keys(F).forEach(k => fs.writeFileSync(F[k], g[k])); };
  const jbox = path.join(dir, 'jbox.jsonl');
  fs.writeFileSync(jbox, [[HJ, 'A new entry\nThe body.'], [HK, '新功能\nThe body.']].map(([hash, text]) => JSON.stringify({ at: '2026-01-20T18:00:00Z', hash, title: text.split('\n')[0], text })).join('\n') + '\n');
  const fsrc = (id, p, format) => ({ id, kind: 'file', path: p, url: 'file://' + p, format, owner: null, capture: false });
  const jl = { config: 'cfg', error: null, sources: { box: fsrc('box', jbox, 'inbox'), jou: fsrc('jou', F.html, 'journal-cards') } };
  let fetched = 0;
  const img200 = async () => { fetched++; return { status: 200, headers: { get: () => 'image/png' } }; };
  const flags = { cat: 'infra', tag: 'Infra', tZh: '新條目', xZh: '內文', img: 'https://a.example/n.png', fit: 'cover', url: 'https://a.example/n', lEn: 'Open', lZh: '開啟' };
  const prep = (extra, hash) => P.promote('box', hash || HJ, { local: jl, to: 'jou', fields: Object.assign({}, flags, extra || {}), opts: Object.assign({}, L.localOpts(jl), { fetch: img200 }) });
  lay();
  let jp1 = await prep();
  ok(jp1.ok && jp1.verdict === 'new' && jp1.change.entry.d === '2026-01-20' && jp1.change.entry.slug === 'a-new-entry' && fetched === 2, 'promote journal: the fixture prepares (date + slug derived, img and url both checked)');
  fetched = 0;
  for (const d of ['2026-1-20', '20 Jan 2026', '2026-13-01', '2026-12-32']) {
    jp1 = await prep({ date: d });
    ok(jp1.ok === false && jp1.error === '--date "' + d + '" is not YYYY-MM-DD', 'promote journal: --date ' + d + ' → refused');
  }
  jp1 = await prep({ slug: 'Not A Slug' });
  ok(jp1.ok === false && jp1.error === '--slug "Not A Slug" is not a kebab-case slug', 'promote journal: a bad --slug → refused, the flag named');
  jp1 = await prep({}, HK);
  ok(jp1.ok === false && /cannot derive a slug from the title "新功能" — pass --slug/.test(jp1.error), 'promote journal: a title with no latin letters → asks for --slug, never an empty slug');
  ok(fetched === 0, 'promote journal: a refused field costs no network request');
  jp1 = await prep({ date: '2026-02-31' });
  known(jp1.ok === false, 'promote journal accepts --date 2026-02-31 (Date.parse rolls it over): card and guid say 2026-02-31, the feed pubDate says "' + (jp1.ok && /<pubDate>([^<]*)/.exec(jp1.change.faces.item)[1]) + '"');

  // the files changed shape but still parse: nothing may be offered
  const bytes = () => Object.values(F).map(p => fs.readFileSync(p, 'utf8')).join('\0');
  const none = async (over, extra, re, name) => { lay(over); const b = bytes(), r = await prep(extra); ok(r.ok === false && re.test(r.error) && !r.gate && !r.change && bytes() === b, name + (r.ok ? '' : ' — got: ' + r.error)); };
  await none({ html: good.html.replace('ENTRIES = [\n', 'ENTRIES = [') }, {}, /no "ENTRIES = \[" line to insert at/, 'promote journal: ENTRIES opens on the same line as its first card → refused, no gate offered');
  await none({ feed: good.feed.replace('    <item>', '\t<item>') }, {}, /feed\.xml: anchor not found/, 'promote journal: the feed is re-indented → refused, no gate offered');
  await none({}, { tEn: 'Two\nlines', slug: 'two-lines' }, /did not read back as one new top entry/, 'promote journal: a title that breaks one face → the in-memory read-back refuses it, no gate offered');
  }

  // === 2026-12-28 burn: the publish allowlist, the deployed request chain, the page's own script ===
  {
  // functions/*.js are ES modules bundled by Pages (JSON imports without attributes, which Node refuses), so the
  // real source is loaded with only its import lines rewritten. A changed import list fails here, never skips.
  const { pathToFileURL } = require('url');
  const mdir = path.join(dir, 'fn'); fs.mkdirSync(mdir);
  const repoFile = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
  let copies = 0;
  const loadFn = async f => {
    let left = 0;
    const src = repoFile(f).replace(/^import (\w+) from '(\.\.\/[^']+)';$/gm, (_, name, rel) => {
      const abs = path.resolve(__dirname, 'functions', rel);
      return /\.json$/.test(rel) ? 'const ' + name + ' = ' + fs.readFileSync(abs, 'utf8').trim() + ';' : 'import ' + name + ' from ' + JSON.stringify(pathToFileURL(abs).href) + ';';
    });
    for (const m of src.matchAll(/^import .* from (.*)$/gm)) if (!/^"file:/.test(m[1])) left++;
    ok(left === 0, f + ': every import is one this loader knows');
    const p = path.join(mdir, 'copy' + (++copies) + '.mjs'); fs.writeFileSync(p, src);
    return import(pathToFileURL(p).href); // a new file each time = a new isolate (its own in-memory limiter)
  };
  const mwMod = await loadFn('functions/_middleware.js');

  // isPublic: the site's files and the spellings Pages redirects to them, nothing else.
  for (const p of ['/', '/index.html', '/index', '/404', '/404.html', '/404/', '/og.png', '/favicon.svg', '/icon-192.png', '/dawn-chrome.json', '/v1/canon.js', '/v1/canon.mjs'])
    ok(mwMod.isPublic(p) === true, 'publish: ' + p + ' is public');
  for (const p of ['/v1x/canon.js', '/v10/canon.js', '/x/v1/canon.js', '/og.png.bak', '/og', '/favicon.svg.html.bak', '/README', '/README.html', '/README.md/', '/README.md/index.html', '/index.html.bak', '/V1/canon.js', '/.git/config', '/mcp'])
    ok(mwMod.isPublic(p) === false, 'publish: ' + p + ' is not on the static allowlist (no prefix or suffix slip)');
  const tracked = spawnSync('git', ['ls-files'], { cwd: __dirname, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const repoOnly = tracked.filter(f => /^(\.|_|bin\/|surfaces\/|functions\/|scripts\/)|\.md$|^test|^package\.json$|^dawn-publish\.json$/.test(f));
  ok(repoOnly.length > 20 && repoOnly.includes('README.en.md') && repoOnly.includes('_routes.json'), 'publish: the repo-only file list is real (' + repoOnly.length + ' files)');
  const leaked = repoOnly.filter(f => mwMod.isPublic('/' + f));
  ok(leaked.length === 0, 'publish: no tracked repo-only file is public — leaked: ' + leaked.join(', '));
  const refs = [];
  for (const f of ['index.html', '404.html']) for (const m of repoFile(f).matchAll(/\b(?:src|href|content)="(\/(?!\/)[^"#?]*|https:\/\/opencanon\.dawnstudio\.app\/[^"#?]*)/g)) refs.push(new URL(m[1], 'https://opencanon.dawnstudio.app').pathname);
  ok(refs.includes('/v1/canon.js') && refs.includes('/og.png') && refs.every(mwMod.isPublic), 'publish: every same-origin file the pages load is public — blocked: ' + refs.filter(p => !mwMod.isPublic(p)).join(', '));

  // The deployed chain as Pages runs it: onRequest[0] → onRequest[1] → functions/mcp.js (or the static file).
  const mcpFn = await loadFn('functions/mcp.js');
  const asked = [];
  const env = { CF_PAGES_COMMIT_SHA: 'abc123', ASSETS: { fetch: async u => { asked.push(String(u)); return new Response('<h1>not found page</h1>', { status: 200, headers: { 'x-asset': '1' } }); } } };
  const hits = [];
  const site = (mod, url, init) => {
    const request = new Request('https://opencanon.dawnstudio.app' + url, init);
    const last = ctx => { hits.push(url); return /^\/mcp\/?$/.test(new URL(url, 'https://x').pathname) ? mcpFn.onRequest(ctx) : new Response('STATIC ' + url); };
    const run = i => { const ctx = { request, env, next: () => run(i + 1) }; return i < mod.onRequest.length ? mod.onRequest[i](ctx) : last(ctx); };
    return Promise.resolve(run(0));
  };
  let pr = await site(mwMod, '/README.md?x=1');
  ok(pr.status === 404 && (await pr.text()) === '<h1>not found page</h1>' && hits.length === 0 && asked.join() === 'https://opencanon.dawnstudio.app/404', 'publish: a repo-only path → 404 with the site\'s own page (asked for /404, no query); the file is never reached');
  ok(pr.headers.get('cache-control') === 'no-store' && pr.headers.get('x-content-type-options') === 'nosniff' && /^text\/html/.test(pr.headers.get('content-type')) && pr.headers.get('x-asset') === null, 'publish: the 404 is uncached HTML with its own headers (none copied from the asset)');
  pr = await site(mwMod, '/surfaces/write.js', { method: 'HEAD' });
  ok(pr.status === 404 && (await pr.text()) === '' && hits.length === 0, 'publish: HEAD on a repo-only path → 404, no body');
  for (const [u, m] of [['/mcp/extra', 'POST'], ['/functions/mcp.js', 'POST'], ['/__ratelimit/1.2.3.4/1', 'GET'], ['/v1/../package.json', 'GET'], ['/v1/%2e%2e/package.json', 'GET']])
    ok((await site(mwMod, u, { method: m })).status === 404 && hits.length === 0, 'publish: ' + m + ' ' + u + ' → 404, no function and no file behind it');
  pr = await site(mwMod, '/v1/canon.js');
  ok(pr.status === 200 && (await pr.text()) === 'STATIC /v1/canon.js', 'publish: a public file passes through');
  ok((await site(mwMod, '/canon.js')).status === 200, 'publish: the old /canon.js link still reaches its redirect');

  // Production defaults: handle() on the platform fetch, the limiter on caches.default. Nothing injected.
  const swap = (k, v) => { const d = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); return () => d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]; };
  const realNow = Date.now, fcalls = [];
  const REGJ = JSON.stringify({ statuses: { building: 'public home up' }, products: [{ slug: 'opencanon', name: 'OpenCanon', status: 'building', descEn: 'Desc EN', descZh: '中文描述' }] });
  const cstore = new Map(), cacheStub = { match: async u => cstore.has(u) ? new Response(cstore.get(u)) : undefined, put: async (u, r) => { cstore.set(u, await r.text()); } };
  const undo = [swap('fetch', async function () { fcalls.push([].slice.call(arguments)); return new Response(REGJ); }), swap('caches', { default: cacheStub })];
  Date.now = () => 6e6; // a fixed clock: the shared window must not roll over mid-test
  try {
    const isoA = await loadFn('functions/_middleware.js'), isoB = await loadFn('functions/_middleware.js');
    const post = (mod, ip, msg) => site(mod, '/mcp', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(Object.assign({ jsonrpc: '2.0', id: 1 }, msg)) });
    pr = await post(isoA, '7.0.0.1', { method: 'tools/call', params: { name: 'get_product', arguments: { slug: 'opencanon' } } });
    const pb = await pr.json();
    ok(pr.status === 200 && pb.result.isError === false && pb.result.structuredContent.product.status === 'building' && pr.headers.get('x-opencanon-version') === 'abc123' && pr.headers.get('x-ratelimit-remaining') === '59', 'deployed chain: POST /mcp get_product → the live value, the commit and the remaining quota');
    ok(fcalls.length === 1 && fcalls[0].length === 1 && fcalls[0][0] === C.SOURCES.registry.url, 'deployed chain: the platform fetch gets the URL only (Workers can refuse { cache })');
    const ping0 = { method: 'ping' }, seen = [];
    for (let i = 0; i < 59; i++) seen.push((await post(i % 2 ? isoA : isoB, '7.0.0.1', ping0)).status);
    ok(seen.every(s => s === 200) && cstore.size === 1, 'deployed chain: 60 calls over two isolates pass, counted under one shared key');
    const over = await post(isoB, '7.0.0.1', ping0);
    ok(over.status === 429 && over.headers.get('retry-after') !== null, 'deployed chain: call 61 → 429 through caches.default, though neither isolate saw 60');
    ok((await post(isoB, '7.0.0.2', ping0)).status === 200, 'deployed chain: another client is not affected');
    const before = cstore.size;
    await site(isoA, '/README.md', { headers: { 'cf-connecting-ip': '7.0.0.3' } });
    ok(cstore.size === before, 'deployed chain: a 404 for an unpublished path does not spend a client\'s /mcp quota');
  } finally { Date.now = realNow; undo.forEach(f => f()); }

  // --- index.html's own script, run for real on a small DOM (test.js only greps its text) -----------------
  const vm = require('vm');
  const page = repoFile('index.html'), script = /<script src="\/v1\/canon\.js"><\/script>\s*<script>([\s\S]*?)<\/script>/.exec(page)[1];
  const JMD = '# J\n\n## 2026-11-30 — Newest <b>one</b>\n\n## 2026-11-29 — Older\n';
  const settle = () => new Promise(r => setTimeout(r, 20));
  const openPage = (replies, noClient) => {
    const el = attrs => ({ dataset: {}, hidden: false, disabled: false, textContent: '', attrs: Object.assign({}, attrs), on: {}, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(t, f) { this.on[t] = f; }, click() { this.on.click(); }, set innerHTML(v) { throw new Error('innerHTML used'); } });
    const ids = {}; for (const m of page.matchAll(/\bid="([^"]+)"/g)) ids[m[1]] = el();
    const all = {}; for (const a of ['data-i18n', 'data-lang']) all['[' + a + ']'] = [...page.matchAll(new RegExp('\\b' + a + '="([^"]+)"', 'g'))].map(m => el({ [a]: m[1] }));
    const box = { setTimeout, clearTimeout, Promise, URL, document: { documentElement: { lang: 'en' }, getElementById: id => ids[id] || null, querySelectorAll: s => all[s] } };
    box.window = box;
    box.fetch = async u => { const r = replies[/products/.test(u) ? 'reg' : 'jou']; if (r instanceof Error) throw r; return { ok: typeof r === 'string', status: typeof r === 'string' ? 200 : r, text: async () => r }; };
    vm.createContext(box);
    if (!noClient) vm.runInContext(repoFile('v1/canon.js'), box);
    vm.runInContext(script, box);
    return { ids, box, lang: l => all['[data-lang]'].find(b => b.attrs['data-lang'] === l), i18n: k => all['[data-i18n]'].find(e => e.attrs['data-i18n'] === k).textContent };
  };
  const card = (g, c) => ({ s: g.ids[c + '-pill'].dataset.s, busy: g.ids[c === 'live' ? 'live' : 'reg'].attrs['aria-busy'], sk: !g.ids[c + '-sk'].hidden, body: !g.ids[c + '-body'].hidden, retry: !g.ids[c + '-retry'].hidden, val: g.ids[c + '-val'].textContent, meta: g.ids[c + '-meta'].textContent });
  const shape = (x, s) => x.s === s && x.busy === String(s === 'loading') && x.sk === (s === 'loading') && x.body === (s !== 'loading') && x.retry === (s === 'error');
  const replies = { jou: JMD, reg: REGJ };
  let g = openPage(replies);
  ok(shape(card(g, 'live'), 'loading') && shape(card(g, 'reg'), 'loading') && g.ids['reg-hero-t'].textContent === '' && !g.ids['reg-hero-sk'].hidden, 'page: before the reads answer → both cards and the hero show skeletons, no value');
  await settle();
  let lc = card(g, 'live'), rc = card(g, 'reg');
  ok(shape(lc, 'live') && lc.val.includes('2026-11-30') && lc.val.includes('Newest <b>one</b>') && lc.meta.includes('dawnstudio.app/changelog.md'), 'page: the journal card shows the newest entry as plain text, and names its source');
  ok(shape(rc, 'live') && rc.val.includes('Desc EN') && rc.meta.includes('public home up') && g.ids['reg-hero'].dataset.s === 'live' && g.ids['reg-hero-t'].textContent.length > 0 && g.ids['reg-hero-sk'].hidden, 'page: the status card and the hero show OpenCanon\'s own registry entry');
  g.lang('zh').click();
  ok(g.box.document.documentElement.lang === 'zh-Hant' && g.lang('zh').attrs['aria-pressed'] === 'true' && g.lang('en').attrs['aria-pressed'] === 'false' && card(g, 'reg').val.includes('中文描述') && !card(g, 'reg').val.includes('Desc EN') && g.i18n('statusH') === '狀態', 'page: 繁中 → lang attribute, pressed state, static text and the live registry text all switch');
  g.lang('en').click();
  ok(g.box.document.documentElement.lang === 'en' && card(g, 'reg').val.includes('Desc EN') && g.i18n('statusH') === 'Status', 'page: EN switches back');
  // a value that was live must not survive a failed re-read
  replies.jou = 503; g.ids['live-retry'].click();
  ok(shape(card(g, 'live'), 'loading'), 'page: read again → back to the skeleton (no old value shown while reading)');
  await settle(); lc = card(g, 'live');
  ok(shape(lc, 'error') && lc.val.includes('HTTP 503') && !lc.val.includes('Newest') && lc.meta === '' && card(g, 'reg').s === 'live', 'page: a failed re-read → the error with a retry, no stale entry; the other card is untouched');
  replies.jou = JMD; g.ids['live-retry'].click(); await settle();
  ok(shape(card(g, 'live'), 'live'), 'page: the retry recovers once the source answers');
  g = openPage({ jou: new Error('offline'), reg: REGJ.replace('"slug":"opencanon"', '"slug":"other"') }); await settle();
  lc = card(g, 'live'); rc = card(g, 'reg');
  ok(shape(lc, 'error') && lc.val.includes('offline'), 'page: no network → the error is shown');
  ok(shape(rc, 'error') && !rc.val.includes('Desc EN') && rc.meta === '' && g.ids['reg-hero'].dataset.s === 'error', 'page: a registry without an OpenCanon entry → an error, never another product\'s status');
  g = openPage(replies, true); await settle();
  ok(['live', 'reg'].every(c => shape(card(g, c), 'error') && card(g, c).val.includes('canon.js did not load')), 'page: /v1/canon.js missing → both cards say so (no endless skeleton)');

  // === 2027-01-01 burn: offline list + install manifest, the theme switch, the language hop (all new on 2026-12-29+) ===
  const ORIGIN = 'https://opencanon.dawnstudio.app';
  const exists = f => tracked.includes(f);
  const fileOf = p => (p === '/' ? 'index.html' : p.slice(1));
  const png = f => { const b = fs.readFileSync(path.join(__dirname, f)); return { sig: b.toString('latin1', 1, 4), w: b.readUInt32BE(16), h: b.readUInt32BE(20), colour: b[25] }; };

  // sw.js, executed: one missing or blocked path in this list and the whole offline install can fail, silently.
  const runSw = () => { const self = {}, imported = []; vm.runInNewContext(repoFile('sw.js'), { self, importScripts: (...u) => imported.push({ u, list: self.DAWN_OFFLINE && self.DAWN_OFFLINE.length }) }); return { list: [...self.DAWN_OFFLINE], imported }; };
  const sw = runSw(), own = sw.list.filter(u => u.startsWith('/'));
  ok(sw.imported.length === 1 && sw.imported[0].u.join() === 'https://dawnstudio.app/lib/dawn-offline/v1/dawn-offline-sw.js' && sw.imported[0].list === sw.list.length, 'offline: sw.js sets its list before it imports the shared worker (the worker reads it on load)');
  ok(new Set(sw.list).size === sw.list.length && sw.list.every(u => u.startsWith('/') || u.startsWith('https://dawnstudio.app/lib/')), 'offline: no duplicate; every entry is ours or the shared Dawn lib');
  ok(own.length > 5 && own.every(u => exists(fileOf(u))), 'offline: every own entry is a tracked file — missing: ' + own.filter(u => !exists(fileOf(u))).join(', '));
  ok(own.every(mwMod.isPublic), 'offline: every own entry is published (a 404 would break the install) — blocked: ' + own.filter(u => !mwMod.isPublic(u)).join(', '));
  ok(mwMod.isPublic('/sw.js') && mwMod.isPublic('/site.webmanifest'), 'offline: sw.js and the manifest are published');
  const loads = [...page.matchAll(/<script[^>]*\bsrc="([^"]+)"/g), ...page.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest|stylesheet)"[^>]*\bhref="([^"]+)"/g), ...page.matchAll(/<img[^>]*\bsrc="([^"]+)"/g)].map(x => x[1]);
  const registers = 'https://dawnstudio.app/lib/dawn-offline/v1/dawn-offline.js';
  ok(loads.includes('/v1/canon.js') && loads.includes(registers), 'offline: the page loads the client and the script that registers sw.js');
  ok(sw.list.includes('/') && loads.every(u => sw.list.includes(u)), 'offline: the page and everything it loads is saved — not saved: ' + loads.filter(u => !sw.list.includes(u)).join(', '));
  ok(!sw.list.some(u => /mcp|products\.json|changelog/.test(u)), 'offline: no live canon source is on the saved list (a saved value would be shown as live)');

  // site.webmanifest: what the browser needs before it offers an install.
  const man = JSON.parse(repoFile('site.webmanifest'));
  ok(man.name === 'OpenCanon' && man.short_name && man.start_url === '/' && man.scope === '/' && man.id === '/' && man.display === 'standalone', 'manifest: name, start page, scope and standalone display');
  for (const i of man.icons) {
    const im = exists(i.src.slice(1)) ? png(i.src.slice(1)) : {};
    ok(im.sig === 'PNG' && im.w + 'x' + im.h === i.sizes && i.type === 'image/png' && mwMod.isPublic(i.src) && sw.list.includes(i.src), 'manifest: ' + i.src + ' is a real ' + i.sizes + ' PNG, published and saved offline');
  }
  const anyIcon = size => man.icons.some(i => i.sizes === size && !/maskable/.test(i.purpose || ''));
  ok(anyIcon('192x192') && anyIcon('512x512') && man.icons.some(i => i.purpose === 'maskable'), 'manifest: 192 and 512 plain icons (install needs both) and a maskable one');
  const metaColor = /<meta name="theme-color" content="([^"]+)"/.exec(page)[1];
  ok(man.theme_color === metaColor && man.background_color === metaColor, 'manifest: colours match the page\'s theme-color');

  // The inline theme script, run as the page runs it: first paint, then clicks.
  const themeJs = /<script data-dawn-theme="[^"]*">([\s\S]*?)<\/script>/.exec(page)[1];
  const openTheme = (saved, blocked) => {
    const store = new Map(saved === undefined ? [] : [['dawn-theme', saved]]), attrs = {}, meta = { content: metaColor }, on = {};
    const root = { style: {}, getAttribute: k => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = v; } };
    const deny = () => { throw new Error('storage blocked'); };
    const box = { localStorage: blocked ? { getItem: deny, setItem: deny } : { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
      document: { documentElement: root, querySelector: s => (/theme-color/.test(s) ? { setAttribute: (k, v) => { meta[k] = v; } } : null), addEventListener: (t, f) => { on[t] = f; } } };
    box.window = box;
    vm.runInNewContext(themeJs, box);
    return { now: () => [attrs['data-theme'], root.style.colorScheme, meta.content, store.get('dawn-theme')].join(), click: hit => on.click({ target: { closest: s => (hit && s === '[data-theme-toggle]' ? {} : null) } }), attrs };
  };
  const DARK = 'dark,dark,#0a0a0b', LIGHT = 'light,light,#f6f1e6';
  ok(openTheme().now() === DARK + ',' && openTheme('light').now() === LIGHT + ',light' && openTheme('dark').now() === DARK + ',dark', 'theme: first visit is dark; a saved choice is applied before paint (attribute, color-scheme, browser bar)');
  ok(openTheme('purple').now() === DARK + ',purple', 'theme: an unknown saved value → dark');
  let th = openTheme();
  th.click(false);
  ok(th.now() === DARK + ',', 'theme: a click elsewhere changes nothing');
  th.click(true); const lit = th.now(); th.click(true);
  ok(lit === LIGHT + ',light' && th.now() === DARK + ',dark', 'theme: the button switches to light and back, and saves each choice');
  th = openTheme(undefined, true); th.click(true);
  ok(th.attrs['data-theme'] === 'light', 'theme: with storage blocked the page still opens and the button still works');
  ok((page.match(/<button[^>]*\bdata-theme-toggle\b/g) || []).length === 1 && page.indexOf('data-dawn-theme') < page.indexOf('<style>'), 'theme: one toggle button; the script runs before the styles (no flash of the other theme)');

  // Both palettes, by WCAG contrast on the surfaces they are really used on.
  const css = /<style>([\s\S]*?)<\/style>/.exec(page)[1];
  const vars = re => Object.fromEntries([...css.matchAll(re)].flatMap(b => [...b[1].matchAll(/(--[\w-]+):(#[0-9a-f]{6})\b/gi)].map(v => [v[1], v[2]])));
  const darkVars = vars(/^:root\{([^}]*)\}/gm), palettes = { dark: darkVars, light: Object.assign({}, darkVars, vars(/^\[data-theme="light"\]\{([^}]*)\}/gm)) };
  const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  ok(palettes.light['--bg'] === '#f6f1e6' && palettes.dark['--bg'] === metaColor && Math.round(contrast('#000000', '#ffffff')) === 21, 'theme: both palettes are read from the page');
  const PAIRS = [['--text', '--bg'], ['--text', '--panel'], ['--text', '--panel2'], ['--muted', '--bg'], ['--muted', '--panel'], ['--accent-soft', '--bg'], ['--ink-gold', '--panel'], ['--ink-green', '--fill-green'], ['--ink-red', '--fill-red'], ['--ink-red', '--panel']];
  for (const [name, pal] of Object.entries(palettes)) {
    const low = PAIRS.filter(([a, b]) => !(pal[a] && pal[b] && contrast(pal[a], pal[b]) >= 4.5));
    ok(low.length === 0, 'theme: ' + name + ' text is readable (≥ 4.5:1) — too low: ' + low.map(([a, b]) => a + ' on ' + b).join(', '));
  }

  // The language hop: the shared dawn-lang.js presses the page's own button, so the tag and the buttons must agree.
  const langTag = /<script src="https:\/\/dawnstudio\.app\/lib\/dawn-lang\/v1\/dawn-lang\.js"([^>]*)><\/script>/.exec(page);
  const langAttr = k => (new RegExp('\\b' + k + '="([^"]*)"').exec(langTag[1]) || [])[1];
  ok(langTag && !/\b(defer|async)\b/.test(langTag[1]) && langTag.index < page.indexOf('<script src="/v1/canon.js">'), 'language: dawn-lang.js runs before the page\'s own script (no defer or async)');
  ok(langAttr('data-langs') === 'en,zh' && langAttr('data-click') === "button[data-lang='{lang}']", 'language: the tag lists en and zh and names the page\'s own buttons');
  const buttons = [...page.matchAll(/<button\b[^>]*\bdata-lang="([^"]+)"/g)].map(x => x[1]);
  ok(buttons.join() === langAttr('data-langs'), 'language: exactly one real button per listed language');
  const hop = openPage(replies);
  hop.lang('zh').click(); // dawn-lang presses it right after load, before the reads answer
  ok(hop.box.document.documentElement.lang === 'zh-Hant' && shape(card(hop, 'reg'), 'loading'), 'language: pressed while loading → zh-Hant (the code dawn-lang reads back), the skeleton stays');
  await settle();
  ok(card(hop, 'reg').val.includes('中文描述') && shape(card(hop, 'live'), 'live'), 'language: the reads that answer later are shown in the chosen language');
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
