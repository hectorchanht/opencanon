#!/usr/bin/env node
// OpenCanon unit tests for code paths test.js reaches only end to end (or not at all). `node test-units.js` (offline).
// Added by the 2026-12-07 coverage burn: inboxEntry / ledgerIndex (the promote lookups), the capture gate's
// target refusals + stale-token refusal + append-without-trailing-newline, shq / gitRoot, check200.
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

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
