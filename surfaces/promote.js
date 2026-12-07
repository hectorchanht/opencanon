/* OpenCanon promote surface (step 8) — prepare ONE inbox item's promotion into a Dawn canon file.
 *
 * OpenCanon never writes the target repo's file: it prints the exact change in the target's own format plus
 * the target repo's own gate commands (append → read-back → commit that file → push), and the OWNER runs
 * them. This module reads only — it requires no write API (test.js asserts that, and that a promote run
 * leaves every file byte-identical) — and it is loaded by the CLI alone: no MCP surface, local or public,
 * can promote.
 *
 * First (and only) target format: `ledger` — the Dawn rule-catch ledger (dawn-ai `ledger/rule-ledger.jsonl`,
 * format spec: dawn-ai `canon/shared-docs-manifest.md` § "The catch ledger"). Why this target first: its gate
 * is documented and mechanical (append-only JSONL, one event per line, a correction is a new event, the repo's
 * own rule DONE == PUSHED), and an owner's captured principle maps exactly onto its first event, `stated`
 * ("Hector stated the principle"). The journal (dawn-studio changelog) needs a real image, a live URL and
 * three generated surfaces per entry — a later target.
 *
 * "Already promoted" is read from the TARGET, not recorded anywhere: the event's note cites the item as
 * `opencanon:sha256:<hex>`, the client's ledgerIndex() returns those refs, and a cited item is
 * `verdict: "already-promoted"`. No promotion queue, no inbox mark — the file is the truth (level-triggered,
 * the same way dawn-ai's drift sweep re-derives state from files).
 *
 * Contract: promote() never rejects and never writes;
 *   { ok:true, from, to, verdict:'new'|'already-promoted', applied:false, entry, repo, file, change?, gate?, note }
 *   { ok:false, from, to, error }
 */
'use strict';
var path = require('path');
var C = require('../v1/canon.js');
var R = require('./repo.js');

var BIN = path.join(__dirname, '..', 'bin', 'opencanon.js');
var has = function (o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); };

// ts in the ledger's convention: ISO 8601 with the America/Edmonton offset (DST-aware), whole seconds.
var LEDGER_TZ = 'America/Edmonton';
function pad(n) { return (n < 10 ? '0' : '') + n; }
function zonedIso(iso, tz) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) throw new Error('unreadable time ' + iso);
  var p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
  var wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  var off = Math.round((wall - Math.floor(d.getTime() / 1000) * 1000) / 60000), a = Math.abs(off);
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + (off < 0 ? '-' : '+') + pad(Math.floor(a / 60)) + ':' + pad(a % 60);
}

// rule_id: kebab-case slug of the item's title (links and #tags dropped), <= 60 chars on a word boundary.
var RULE_ID = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
function slug(title) {
  var s = String(title).toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/(^|\s)#\S+/g, ' ')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 60) s = s.slice(0, 60).replace(/-[^-]*$/, '');
  return s;
}

// The ledger's own line format: Python json.dumps(ensure_ascii=False) separators (", " and ": "),
// exactly as the existing lines are written. Values are strings.
function ledgerLine(ev) {
  return '{' + Object.keys(ev).map(function (k) { return JSON.stringify(k) + ': ' + JSON.stringify(ev[k]); }).join(', ') + '}';
}

// Read one source through the ONE client, keeping the raw text the client just validated.
function readRaw(id, opts) {
  var raw = null;
  var o = Object.assign({}, opts, { readFile: function (p) { return Promise.resolve(opts.readFile(p)).then(function (t) { raw = t; return t; }); } });
  return C.read(id, o).then(function (r) {
    if (!r.ok) throw new Error('cannot read "' + id + '": ' + r.error);
    return raw;
  });
}

var ADAPTERS = {
  ledger: {
    what: 'Dawn rule ledger (append-only JSONL; spec: dawn-ai canon/shared-docs-manifest.md)',
    build: function (entry, inboxId, idx, o) {
      var ruleId = o.ruleId !== undefined ? String(o.ruleId) : slug(entry.title);
      if (!RULE_ID.test(ruleId)) {
        throw new Error(o.ruleId !== undefined
          ? 'rule_id "' + ruleId + '" is not a kebab-case slug (a-z, 0-9, -)'
          : 'cannot derive a rule_id from the title "' + entry.title + '" — pass --rule-id <kebab-slug>');
      }
      if (idx.ruleIds.indexOf(ruleId) !== -1) throw new Error('rule_id "' + ruleId + '" is already in the ledger — ids are never reused; pass --rule-id <new-slug>');
      var scope = o.scope !== undefined ? String(o.scope).trim() : 'as captured by the owner (the widest true scope is set at promotion)';
      if (!scope) throw new Error('--scope is empty');
      return {
        ruleId: ruleId,
        event: {
          ts: zonedIso(entry.at, LEDGER_TZ),
          rule_id: ruleId,
          event: 'stated',
          scope: scope,
          note: 'Owner capture ' + entry.at + ' from the OpenCanon inbox "' + inboxId + '" (opencanon:' + entry.hash + '): 「' + entry.text + '」 Prepared by opencanon promote; landed by the owner through this repo\'s own gate.'
        },
        commit: 'ledger: stated ' + ruleId + ' (promoted from OpenCanon inbox, ' + entry.hash.slice(7, 19) + ')'
      };
    }
  }
};

function inboxOf(id, local) {
  if (has(C.SOURCES, id)) throw new Error('"' + id + '" is a public source, not an inbox');
  if (local.error) throw new Error(local.error);
  var s = has(local.sources, id) ? local.sources[id] : null;
  if (!s) throw new Error('no inbox "' + id + '" — register one in ' + local.config + ' with "format": "inbox"');
  if (s.format !== 'inbox') throw new Error('"' + id + '" is not an inbox (format ' + s.format + ')');
  return s;
}

function targetOf(id, local) {
  if (has(C.SOURCES, id)) throw new Error('"' + id + '" is a public source — read-only here; its own repo (' + C.SOURCES[id].owner + ') lands changes to it, not OpenCanon');
  var s = has(local.sources, id) ? local.sources[id] : null;
  if (!s) throw new Error('no canon target "' + id + '" — register the canon file in ' + local.config + ' (e.g. "format": "ledger")');
  if (!has(ADAPTERS, s.format)) throw new Error('"' + id + '" (format ' + s.format + ') is not a promotion target — OpenCanon prepares changes for: ' + Object.keys(ADAPTERS).join(', '));
  var root = R.gitRoot(path.dirname(s.path));
  if (!root) throw new Error('"' + id + '" (' + s.path + ') is not inside a git repository — there is no repo gate to hand the change to');
  return { s: s, root: root };
}

// promote(inboxId, ref, { local, opts, to, ruleId, scope }) → Promise<result>. Reads only.
function promote(inboxId, ref, o) {
  o = o || {};
  var to = o.to;
  return Promise.resolve().then(function () {
    if (!to) throw new Error('name the canon target: --to <canon-id>');
    inboxOf(inboxId, o.local);
    var t = targetOf(to, o.local);
    return Promise.all([readRaw(inboxId, o.opts), readRaw(to, o.opts)]).then(function (raws) {
      var entry = C.inboxEntry(raws[0], ref);
      var idx = C.ledgerIndex(raws[1]);
      var rel = path.relative(t.root, t.s.path);
      var base = { ok: true, from: inboxId, to: to, applied: false, entry: { at: entry.at, hash: entry.hash, title: entry.title, tags: entry.tags }, repo: t.root, file: rel };
      if (idx.refs.indexOf(entry.hash) !== -1) {
        base.verdict = 'already-promoted';
        base.note = 'the target already cites opencanon:' + entry.hash + ' — nothing to prepare (read from the target file, not from any record OpenCanon keeps)';
        return base;
      }
      var a = ADAPTERS[t.s.format], built = a.build(entry, inboxId, idx, o);
      var line = ledgerLine(built.event);
      // the target's raw text decides whether the append needs a leading newline (never glue two events)
      var lead = raws[1].length && raws[1].charAt(raws[1].length - 1) !== '\n';
      var steps = [
        { why: 'start from the pushed state', cmd: 'git pull --ff-only' },
        { why: 'append the event — append-only: one new line, never an edit', cmd: "printf '" + (lead ? '\\n' : '') + "%s\\n' " + R.shq(line) + ' >> ' + R.shq(rel) },
        { why: 'read back through the one client: count +1, latest = this event', cmd: 'node ' + R.shq(BIN) + ' read ' + R.shq(to) },
        { why: 'commit this one file only', cmd: 'git commit -m ' + R.shq(built.commit) + ' -- ' + R.shq(rel) },
        { why: 'DONE == PUSHED (the repo\'s own rule)', cmd: 'git push' }
      ];
      base.verdict = 'new';
      base.change = { format: t.s.format, target: a.what, event: built.event, line: line, diff: '+ ' + line };
      base.gate = { cwd: t.root, steps: steps, script: 'set -e\ncd ' + R.shq(t.root) + '\n' + steps.map(function (x) { return x.cmd; }).join('\n') };
      base.note = 'prepared only — OpenCanon wrote nothing. The owner lands it through the repo\'s own gate: run gate.script (or the steps, in ' + t.root + '). Promoting the same item again reads the target and answers "already-promoted".';
      return base;
    });
  }).catch(function (e) { return { ok: false, from: inboxId, to: to || null, error: String(e && e.message || e) }; });
}

module.exports = { promote: promote, slug: slug, zonedIso: zonedIso, ledgerLine: ledgerLine, ADAPTERS: ADAPTERS };
