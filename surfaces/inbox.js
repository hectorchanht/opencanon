/* OpenCanon inbox review (step 10) — every captured item with its promotion state, per registered target.
 *
 *   opencanon inbox <inbox-id> [--unpromoted] [--to <target-id>]
 *
 * The state is DERIVED on every run from the targets themselves, through the ONE client — there is no queue,
 * no stored state and no mark in the inbox (the same level-triggered rule as `promote`):
 *   ledger         an item is promoted when an event's note cites it as opencanon:sha256:<hex>   (C.ledgerIndex)
 *   journal-cards  an item is promoted when a card's "ref" cites it as opencanon:sha256:<hex>    (C.journalIndex)
 * The targets in play are every registered local source whose format is a promotion target (promote.js
 * ADAPTERS), or only the one named with --to. If the inbox or any target in play cannot be read, the whole
 * review fails (exit 1) — a broken target is never shown as "unpromoted".
 *
 * Read-only: it requires no write API and spawns nothing (test.js asserts that and a byte snapshot), and only
 * the CLI loads it — no MCP surface, local or public, lists it.
 *
 * Contract: review() never rejects;
 *   { ok:true, inbox, filter:{unpromoted,to}, count, shown, targets:[{id,format,path,cites}], items:[{at,hash,ref,title,tags,promoted:{id:bool},unpromoted}] }
 *   { ok:false, inbox, error }
 */
'use strict';
var C = require('../v1/canon.js');
var P = require('./promote.js'); // the promotion targets (ADAPTERS) + the one raw reader; nothing here writes

var has = function (o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); };

// format → the client's index of the item hashes that target cites. One entry per promotion adapter
// (test.js fails if a new adapter is added to promote.js without a review index here).
var CITES = {
  ledger: function (raw) { return C.ledgerIndex(raw).refs; },
  'journal-cards': function (raw) { return C.journalIndex(raw).refs; }
};

function targetsInPlay(local, to) {
  var ids = Object.keys(local.sources).filter(function (id) { return has(P.ADAPTERS, local.sources[id].format); });
  if (to === undefined) return ids;
  if (has(C.SOURCES, to)) throw new Error('"' + to + '" is a public source, not a promotion target');
  if (!has(local.sources, to)) throw new Error('no target "' + to + '" — register the canon file in ' + local.config);
  if (!has(P.ADAPTERS, local.sources[to].format)) throw new Error('"' + to + '" (format ' + local.sources[to].format + ') is not a promotion target — targets are: ' + Object.keys(P.ADAPTERS).join(', '));
  return [to];
}

// review(inboxId, { local, opts, to, unpromoted }) → Promise<result>. Reads only.
function review(inboxId, o) {
  o = o || {};
  return Promise.resolve().then(function () {
    P.inboxOf(inboxId, o.local);
    var ids = targetsInPlay(o.local, o.to);
    // one source after another (inbox first, then targets in config order): the first broken one is always the one named
    var all = [inboxId].concat(ids);
    return all.reduce(function (acc, id) { return acc.then(function (rs) { return P.readRaw(id, o.opts).then(function (r) { return rs.concat([r]); }); }); }, Promise.resolve([])).then(function (raws) {
      var items = C.inboxItems(raws[0]);
      var targets = ids.map(function (id, i) {
        var s = o.local.sources[id], cites;
        try { cites = CITES[s.format](raws[i + 1]); } catch (e) { throw new Error('cannot index "' + id + '": ' + (e && e.message || e)); }
        return { id: id, format: s.format, path: s.path, cites: cites };
      });
      var rows = items.map(function (it, n) {
        var promoted = {};
        targets.forEach(function (t) { promoted[t.id] = t.cites.indexOf(it.hash) !== -1; });
        var un = !targets.some(function (t) { return promoted[t.id]; });
        return { n: n, at: it.at, hash: it.hash, ref: it.hash.slice(7, 19), title: it.title, tags: it.tags, promoted: promoted, unpromoted: un };
      });
      // newest first (file order breaks ties); the review shows the backlog, the inbox stays as written
      rows.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at) || b.n - a.n; });
      var shown = rows.filter(function (r) { return !o.unpromoted || r.unpromoted; }).map(function (r) { delete r.n; return r; });
      return {
        ok: true, inbox: inboxId, filter: { unpromoted: !!o.unpromoted, to: o.to === undefined ? null : o.to },
        count: items.length, shown: shown.length,
        targets: targets.map(function (t) { return { id: t.id, format: t.format, path: t.path, cites: items.filter(function (it) { return t.cites.indexOf(it.hash) !== -1; }).length }; }),
        items: shown,
        note: 'derived now from ' + (targets.length ? targets.map(function (t) { return t.id; }).join(', ') : 'no registered target') + ' through the one client — nothing stored, nothing marked. Promote one: opencanon promote ' + inboxId + ' <ref> --to <target-id>'
      };
    });
  }).catch(function (e) { return { ok: false, inbox: inboxId, error: String(e && e.message || e) }; });
}

module.exports = { review: review, CITES: CITES };
