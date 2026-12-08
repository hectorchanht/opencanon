#!/usr/bin/env node
// OpenCanon unit tests for code paths test.js reaches only end to end (or not at all). `node test-units.js` (offline).
// Added by the 2026-12-07 coverage burn: inboxEntry / ledgerIndex (the promote lookups), the capture gate's
// target refusals + stale-token refusal + append-without-trailing-newline, shq / gitRoot, check200.
// 2026-12-08 burn: MCP protocol edges (mcpOne / handle), serveStdio framing + order + batches, propose_capture gating, loadLocal shapes.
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

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
