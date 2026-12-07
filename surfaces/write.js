/* OpenCanon write surface (step 6) — the ONE write path: a gated capture into the owner's local inbox.
 *
 * Node-only (fs, crypto). Loaded by the CLI (bin/opencanon.js `capture`) and, since step 7, by the local
 * stdio MCP (surfaces/local.js) for propose() ONLY: never by the browser client (v1/canon.js stays
 * read-only), never by the public /mcp. capture() (which can write) is reachable from the CLI alone.
 *
 * Pipeline: capture (raw text) → distill (normalise) → enrich (title, tags, urls — shown, never hidden)
 *           → merge/dedupe (against what the inbox already holds, read through the ONE client)
 *           → gate (a dry-run proposal; nothing lands without `--apply <token>` naming that proposal).
 *
 * Gate shape: dry-run + explicit apply with an approval token. The token is a hash of the exact entry
 * (minus its timestamp) AND the inbox state it was proposed against (count + latest hash), so an approval
 * covers that one change only: a different text, a different target, or anything appended in between
 * makes it stale and the apply is refused. Why not a pending-queue file: it is a second store that can
 * drift from the inbox (two canons = no canon); the token carries the same "the owner saw this diff"
 * guarantee with no extra state.
 *
 * Where it may write: only a source the owner registered with "capture": true and format "inbox", whose
 * file is outside every git repository. A repo's canon (dawn-ai's ledger, a journal) is never a target:
 * OpenCanon proposes, the repo's own gate promotes.
 *
 * Contract: capture() and propose() never reject and never write on a failure path; capture resolves to
 *   { ok:true, target, path, verdict:'new'|'duplicate', applied, entry, line?, approve? , next? }
 *   { ok:false, target, error }
 */
'use strict';
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var C = require('../v1/canon.js');

var MAX_CHARS = 8000;
var sha256 = function (s) { return crypto.createHash('sha256').update(s, 'utf8').digest('hex'); };
var uniq = function (xs) { var o = []; xs.forEach(function (x) { if (o.indexOf(x) === -1) o.push(x); }); return o; };

// distill: one canonical form of the raw text. Line endings → \n, trailing spaces cut, 3+ blank lines → 1, trimmed.
function distill(raw) {
  if (typeof raw !== 'string') throw new Error('nothing to capture');
  var t = raw.replace(/\r\n?/g, '\n').split('\n').map(function (l) { return l.replace(/[ \t]+$/, ''); }).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!t) throw new Error('nothing to capture (empty after distilling)');
  if (t.length > MAX_CHARS) throw new Error('capture too long: ' + t.length + ' chars (max ' + MAX_CHARS + ') — capture a pointer, not the document');
  return t;
}

// The dedupe key: the same words in the same order are the same capture, whatever the case or spacing.
function dedupeKey(text) { return 'sha256:' + sha256(text.toLowerCase().split(/\s+/).filter(Boolean).join(' ')); }

// enrich: derived fields, all shown in the proposal. Deterministic (no clock) so the token is stable.
function enrich(text) {
  var first = text.split('\n')[0].trim();
  return {
    hash: dedupeKey(text),
    title: first.length > 80 ? first.slice(0, 79) + '…' : first,
    tags: uniq((text.match(/(^|\s)#([\p{L}\p{N}_-]+)/gu) || []).map(function (m) { return m.trim().slice(1).toLowerCase(); })),
    urls: uniq(text.match(/https?:\/\/[^\s<>"')\]]+/g) || []),
    text: text,
    via: 'opencanon-cli'
  };
}

function approvalToken(target, entry, state) {
  return sha256(JSON.stringify([target, entry.hash, entry.title, entry.tags, entry.urls, entry.text, entry.via, state.count, state.latest])).slice(0, 16);
}

// The nearest enclosing git work tree of p (a dir), or null.
function gitRoot(dir) {
  for (var d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// Is `id` a capture target on this machine? → the source, or throws with why not.
function targetOf(id, local) {
  if (Object.prototype.hasOwnProperty.call(C.SOURCES, id)) throw new Error('"' + id + '" is a public source — read-only, never a capture target');
  if (local.error) throw new Error(local.error);
  var s = Object.prototype.hasOwnProperty.call(local.sources, id) ? local.sources[id] : null;
  if (!s) throw new Error('no capture target "' + id + '" — register one in ' + local.config + ' with "format": "inbox", "capture": true');
  if (!s.capture || s.format !== 'inbox') throw new Error('"' + id + '" is read-only (format ' + s.format + (s.capture ? '' : ', no "capture": true') + ') — OpenCanon writes only to an inbox the owner marked as a capture target');
  var root = gitRoot(path.dirname(s.path));
  if (root) throw new Error('refused: ' + s.path + ' is inside the git repository ' + root + ' — OpenCanon never writes a repo\'s files; propose there through that repo\'s own gate');
  return s;
}

// The inbox state through the ONE client (read + parseInbox). A missing file is an empty inbox
// (the first apply creates it); anything else that fails to read is a failure, never "empty".
function inboxState(id, s, opts) {
  if (!fs.existsSync(s.path)) return Promise.resolve({ count: 0, hashes: [], latest: null, exists: false });
  return C.read(id, opts).then(function (r) {
    if (!r.ok) throw new Error('cannot read the inbox ' + s.path + ': ' + r.error);
    return { count: r.value.count, hashes: r.value.hashes, latest: r.value.latest && r.value.latest.hash, exists: true };
  });
}

// plan(id, raw, o) → the pipeline up to the gate (target check → distill → enrich → dedupe against the inbox).
// The ONE pipeline: capture() (CLI) and propose() (local stdio MCP) both run it; neither has a copy.
function plan(id, raw, o) {
  var s = targetOf(id, o.local);
  var entry = enrich(distill(raw));
  return inboxState(id, s, o.opts).then(function (state) {
    var base = { ok: true, target: id, path: s.path, entry: entry };
    if (state.hashes.indexOf(entry.hash) !== -1) {
      base.verdict = 'duplicate'; base.applied = false;
      base.note = 'already in the inbox — nothing to write (same capture twice = one entry)';
      return { s: s, base: base, token: null };
    }
    base.verdict = 'new';
    base.diff = '+ ' + JSON.stringify(Object.assign({ at: '<stamped at apply>' }, entry));
    return { s: s, base: base, token: approvalToken(id, entry, state) };
  });
}

// capture(id, raw, { local, opts, apply, now }) → Promise<result>. `apply` = the approval token (or undefined = dry run).
function capture(id, raw, o) {
  o = o || {};
  return Promise.resolve().then(function () { return plan(id, raw, o); }).then(function (pl) {
    var base = pl.base;
    if (base.verdict === 'duplicate') return base;
    if (o.apply === undefined) {
      base.applied = false; base.approve = pl.token;
      base.next = 'opencanon capture ' + id + ' --apply ' + pl.token + ' <same text>';
      return base;
    }
    if (o.apply !== pl.token) throw new Error('gate: approval "' + o.apply + '" does not match this proposal (text, target or inbox changed since it was shown) — run without --apply to see the current proposal');
    delete base.diff;
    var line = JSON.stringify(Object.assign({ at: (o.now || new Date()).toISOString() }, base.entry));
    writeLine(pl.s.path, line);
    base.applied = true; base.line = line;
    return base;
  }).catch(function (e) { return { ok: false, target: id, error: String(e && e.message || e) }; });
}

// Single-quote a string for a POSIX shell, so the owner can paste the line as-is (newlines included).
function shq(t) { return "'" + t.replace(/'/g, "'\\''") + "'"; }

// propose(id, raw, { local, opts }) → Promise<{ ok, target, verdict, applied:false, entry, diff?, owner? , note? }>
// Step 7: what an AI agent gets through the local stdio MCP tool propose_capture. Same pipeline as the CLI
// dry run, but it never carries the approval token and never writes — there is no apply path here at all.
// The proposal is not stored anywhere (no pending queue to drift from the inbox): `owner` is the exact CLI
// line the owner runs to see the same proposal with its token, then applies with --apply.
function propose(id, raw, o) {
  o = o || {};
  return Promise.resolve().then(function () { return plan(id, raw, o); }).then(function (pl) {
    var b = pl.base, r = { ok: true, target: b.target, verdict: b.verdict, applied: false, entry: b.entry };
    if (b.verdict === 'duplicate') { r.note = b.note; return r; }
    r.diff = b.diff;
    r.owner = 'opencanon capture ' + id + ' ' + shq(b.entry.text);
    r.note = 'proposal only — nothing was written. The owner applies it: run the "owner" line (it shows this diff and an approval token), then the same line with --apply <token>.';
    return r;
  }).catch(function (e) { return { ok: false, target: id, error: String(e && e.message || e) }; });
}

// Append one line. Never rewrites: opens with O_APPEND, starts a new line if the file does not end in one.
function writeLine(p, line) {
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  var fd = fs.openSync(p, 'a+', 0o600);
  try {
    var size = fs.fstatSync(fd).size, lead = '';
    if (size > 0) { var b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, size - 1); if (b[0] !== 10) lead = '\n'; }
    fs.writeSync(fd, lead + line + '\n');
  } finally { fs.closeSync(fd); }
}

module.exports = { MAX_CHARS: MAX_CHARS, distill: distill, dedupeKey: dedupeKey, enrich: enrich, capture: capture, propose: propose };
