/* OpenCanon promote surface (step 8) — prepare ONE inbox item's promotion into a Dawn canon file.
 *
 * OpenCanon never writes the target repo's file: it prints the exact change in the target's own format plus
 * the target repo's own gate commands (append → read-back → commit that file → push), and the OWNER runs
 * them. This module reads only — it requires no write API (test.js asserts that, and that a promote run
 * leaves every file byte-identical) — and it is loaded by the CLI alone: no MCP surface, local or public,
 * can promote.
 *
 * Target format 1 (step 8): `ledger` — the Dawn rule-catch ledger (dawn-ai `ledger/rule-ledger.jsonl`,
 * format spec: dawn-ai `canon/shared-docs-manifest.md` § "The catch ledger"). Why this target first: its gate
 * is documented and mechanical (append-only JSONL, one event per line, a correction is a new event, the repo's
 * own rule DONE == PUSHED), and an owner's captured principle maps exactly onto its first event, `stated`
 * ("Hector stated the principle").
 *
 * Target format 2 (step 9): `journal-cards` — the Dawn Progress Journal (dawn-studio `changelog.html`; format:
 * dawn-ai `canon/Dawn-App-Playbook.md` § "Entry format"). ONE entry generates all three faces: the card at the
 * TOP of `ENTRIES` in changelog.html, one item at the top of `changelog/feed.xml`, one section at the top of
 * `changelog.md` — never hand-drifted apart (a target whose three faces already disagree is refused). Fields an
 * inbox item does not hold (cat, tag, tZh, xZh, img, fit, url, lEn, lZh) come from flags or the promotion is
 * refused — never invented. img and url must answer HTTP 200 (img: an image/* body) before they are written into
 * the prepared change. The card cites the item as `"ref": "opencanon:sha256:<hex>"`. No draft PR: dawn-studio's
 * rules define none for the journal and the owner has not approved one — print only.
 *
 * "Already promoted" is read from the TARGET, not recorded anywhere: the event's note cites the item as
 * `opencanon:sha256:<hex>`, the client's ledgerIndex() returns those refs, and a cited item is
 * `verdict: "already-promoted"`. No promotion queue, no inbox mark — the file is the truth (level-triggered,
 * the same way dawn-ai's drift sweep re-derives state from files).
 *
 * Network: only the journal adapter's 200-checks (GET img + url); opts.fetch replaces global fetch in tests.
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

// ---- journal (step 9) ------------------------------------------------------------------------------------
var CJK = /[㐀-鿿豈-﫿]/;
// A headline is never a commit hash or a version number (Playbook "Entry format").
var HEADLINE_BAD = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b|\bv?\d+\.\d+\.\d+\b|\bv\d+(?:\.\d+)*\b/i;
var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// feed.xml's own pubDate convention: the entry's date at 16:00:00 -0000.
function feedDate(d) { var t = new Date(d + 'T16:00:00Z'); return DAYS[t.getUTCDay()] + ', ' + pad(t.getUTCDate()) + ' ' + MONTHS[t.getUTCMonth()] + ' ' + t.getUTCFullYear() + ' 16:00:00 -0000'; }
function xml(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// The three faces of one entry, each in its file's own layout (JSON with indent 1 inside the array, the feed's
// 4/6-space item, the markdown section) — the layout the existing entries use.
function journalFaces(card) {
  return {
    card: ' ' + JSON.stringify(card, null, 1).replace(/\n/g, '\n ') + ',\n',
    item: '    <item>\n      <title>' + xml(card.tag.trim().split(/\s+/)[0] + ': ' + card.tEn) + '</title>\n      <link>' + xml(card.url) + '</link>\n' +
      '      <guid isPermaLink="false">dawn-changelog-' + card.d + '-' + card.slug + '</guid>\n      <pubDate>' + feedDate(card.d) + '</pubDate>\n' +
      '      <description>' + xml(card.xEn) + '</description>\n    </item>\n',
    section: '## ' + card.d + ' — ' + card.tEn + '\n\n![' + card.tEn + '](' + card.img + ')\n\n' + card.xEn + '\n\n[' + card.lEn + '](' + card.url + ')\n\n'
  };
}
var CARDS_ANCHOR = /\b(?:var|let|const)\s+ENTRIES\s*=\s*\[\n/;
// Insert ops: put `text` right after (or before) the FIRST occurrence of `anchor`. Pure; the gate's apply step
// runs the same ops in the owner's repo.
function applyOp(src, op) {
  var i = src.indexOf(op.anchor);
  if (i === -1) throw new Error(op.file + ': anchor not found — the file changed shape');
  var at = op.where === 'after' ? i + op.anchor.length : i;
  return src.slice(0, at) + op.text + src.slice(at);
}
function siblings(htmlPath) {
  var dir = path.dirname(htmlPath);
  return { feed: path.join(dir, 'changelog', 'feed.xml'), md: path.join(dir, 'changelog.md') };
}
function fileSrc(id, p, format) { return { id: id, kind: 'file', path: p, url: 'file://' + p, format: format }; }

// One GET; ok only on HTTP 200 (img: also an image/* content-type). → Promise<null | reason>.
function check200(u, kind, fetchImpl, timeoutMs) {
  var url;
  try { url = new URL(u); } catch (e) { return Promise.resolve(kind + ' "' + u + '" is not a URL'); }
  if (url.protocol !== 'https:') return Promise.resolve(kind + ' ' + u + ' is not https');
  if (typeof fetchImpl !== 'function') return Promise.resolve('no fetch available to check ' + kind + ' ' + u);
  var ctl = typeof AbortController === 'function' ? new AbortController() : null, timer;
  var late = new Promise(function (_, rej) { timer = setTimeout(function () { if (ctl) ctl.abort(); rej(new Error('timed out after ' + timeoutMs + ' ms')); }, timeoutMs); });
  return Promise.race([Promise.resolve().then(function () { return fetchImpl(u, { method: 'GET', redirect: 'follow', cache: 'no-store', signal: ctl ? ctl.signal : undefined }); }), late])
    .then(function (res) {
      if (!res || res.status !== 200) return kind + ' ' + u + ' answered HTTP ' + (res && res.status) + ', not 200';
      var ct = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') || '' : '';
      try { var c = res.body && res.body.cancel && res.body.cancel(); if (c && c.catch) c.catch(function () {}); } catch (e) { /* body already gone */ }
      if (kind === 'img' && !/^image\//i.test(ct)) return 'img ' + u + ' answered 200 but is not an image (content-type "' + ct + '")';
      return null;
    }, function (e) { return kind + ' ' + u + ' unreachable: ' + (e && e.message || e); })
    .then(function (r) { clearTimeout(timer); return r; });
}

// journalCheck(htmlPath, slug, ref) — the gate's read-back: reads the three faces through the ONE client and
// checks they agree (same count) and that each one's newest entry is this card (citing ref). Reads only.
function journalCheck(htmlPath, slug, ref) {
  var p = path.resolve(htmlPath), sib = siblings(p), raw = {};
  var sources = { cards: fileSrc('cards', p, 'journal-cards'), feed: fileSrc('feed', sib.feed, 'rss'), md: fileSrc('md', sib.md, 'journal') };
  var rf = function (f) { return require('fs').promises.readFile(f, 'utf8').then(function (t) { raw[f] = t; return t; }); };
  return Promise.all(['cards', 'feed', 'md'].map(function (id) { return C.read(id, { sources: sources, readFile: rf }); })).then(function (r) {
    var bad = r.filter(function (x) { return !x.ok; });
    if (bad.length) return { ok: false, error: bad.map(function (x) { return x.source + ': ' + x.error; }).join('; ') };
    var card = C.journalIndex(raw[p]), top = r[0].value.latest;
    var mine = JSON.parse(JSON.stringify(cardsOf(raw[p]))).filter(function (c) { return c.slug === slug; })[0];
    var want = { counts: r[0].value.count === r[1].value.count && r[1].value.count === r[2].value.count, card: top.slug === slug && !!mine && mine.ref === ref,
      feed: !!mine && r[1].value.latest.guid === 'dawn-changelog-' + mine.d + '-' + slug, md: !!mine && r[2].value.latest.date === mine.d && r[2].value.latest.title === mine.tEn };
    var ok = want.counts && want.card && want.feed && want.md && card.refs.indexOf(ref.replace(/^opencanon:/, '')) !== -1;
    return { ok: ok, counts: { cards: r[0].value.count, feed: r[1].value.count, md: r[2].value.count }, checks: want, error: ok ? undefined : 'the three faces do not all show this entry on top: ' + JSON.stringify(want) };
  });
}
// The raw ENTRIES list (validated by the client first).
function cardsOf(text) { C.parseJournalCards(text); var m = CARDS_ANCHOR.exec(text) || /\b(?:var|let|const)\s+ENTRIES\s*=\s*\[/.exec(text); var s = text.indexOf('[', m.index); return JSON.parse(text.slice(s, s + spanOf(text, s))); }
function spanOf(text, s) {
  for (var i = s, d = 0, q = false, e = false; i < text.length; i++) {
    var ch = text.charAt(i);
    if (q) { if (e) e = false; else if (ch === '\\') e = true; else if (ch === '"') q = false; continue; }
    if (ch === '"') q = true; else if (ch === '[' || ch === '{') d++; else if (ch === ']' || ch === '}') { d--; if (!d) return i - s + 1; }
  }
  return -1;
}

var JOURNAL_FLAGS = ['cat', 'tag', 'tEn', 'tZh', 'xEn', 'xZh', 'img', 'fit', 'url', 'lEn', 'lZh', 'slug', 'date'];
var JOURNAL_REQUIRED = { cat: '--cat', tag: '--tag', tZh: '--title-zh', xZh: '--text-zh', img: '--img', fit: '--fit', url: '--url', lEn: '--link-en', lZh: '--link-zh' };

var ADAPTERS = {
  ledger: {
    what: 'Dawn rule ledger (append-only JSONL; spec: dawn-ai canon/shared-docs-manifest.md)',
    index: function (raw) { return C.ledgerIndex(raw); },
    prepare: function (entry, inboxId, idx, o, t) {
      if (Object.keys(o.fields || {}).length) throw new Error('journal flags (' + Object.keys(o.fields).join(', ') + ') do not apply to a ledger target');
      var ruleId = o.ruleId !== undefined ? String(o.ruleId) : slug(entry.title);
      if (!RULE_ID.test(ruleId)) {
        throw new Error(o.ruleId !== undefined
          ? 'rule_id "' + ruleId + '" is not a kebab-case slug (a-z, 0-9, -)'
          : 'cannot derive a rule_id from the title "' + entry.title + '" — pass --rule-id <kebab-slug>');
      }
      if (idx.ruleIds.indexOf(ruleId) !== -1) throw new Error('rule_id "' + ruleId + '" is already in the ledger — ids are never reused; pass --rule-id <new-slug>');
      var scope = o.scope !== undefined ? String(o.scope).trim() : 'as captured by the owner (the widest true scope is set at promotion)';
      if (!scope) throw new Error('--scope is empty');
      var event = {
        ts: zonedIso(entry.at, LEDGER_TZ),
        rule_id: ruleId,
        event: 'stated',
        scope: scope,
        note: 'Owner capture ' + entry.at + ' from the OpenCanon inbox "' + inboxId + '" (opencanon:' + entry.hash + '): 「' + entry.text + '」 Prepared by opencanon promote; landed by the owner through this repo\'s own gate.'
      };
      var line = ledgerLine(event), rel = t.rel;
      // the target's raw text decides whether the append needs a leading newline (never glue two events)
      var lead = t.raw.length && t.raw.charAt(t.raw.length - 1) !== '\n';
      var commit = 'ledger: stated ' + ruleId + ' (promoted from OpenCanon inbox, ' + entry.hash.slice(7, 19) + ')';
      return Promise.resolve({
        change: { format: 'ledger', target: this.what, event: event, line: line, diff: '+ ' + line },
        steps: [
          { why: 'start from the pushed state', cmd: 'git pull --ff-only' },
          { why: 'append the event — append-only: one new line, never an edit', cmd: "printf '" + (lead ? '\\n' : '') + "%s\\n' " + R.shq(line) + ' >> ' + R.shq(rel) },
          { why: 'read back through the one client: count +1, latest = this event', cmd: 'node ' + R.shq(BIN) + ' read ' + R.shq(t.id) },
          { why: 'commit this one file only', cmd: 'git commit -m ' + R.shq(commit) + ' -- ' + R.shq(rel) },
          { why: 'DONE == PUSHED (the repo\'s own rule)', cmd: 'git push' }
        ]
      });
    }
  },
  'journal-cards': {
    what: 'Dawn Progress Journal (dawn-studio changelog.html ENTRIES + changelog/feed.xml + changelog.md; spec: dawn-ai canon/Dawn-App-Playbook.md "Entry format")',
    // the card index + the two sibling faces, all read through the one client (journal-cards, rss, journal)
    index: function (raw, t, o) {
      var sib = siblings(t.s.path), sources = { feed: fileSrc('feed', sib.feed, 'rss'), md: fileSrc('md', sib.md, 'journal') };
      var ro = { sources: sources, readFile: o.opts.readFile, timeoutMs: o.opts.timeoutMs };
      return Promise.all([readRaw('feed', ro), readRaw('md', ro)]).then(function (rs) {
        var idx = C.journalIndex(raw);
        idx.cards = C.parseJournalCards(raw); idx.feed = C.parseFeed(rs[0]); idx.md = C.parseJournal(rs[1]);
        idx.raw = { feed: rs[0], md: rs[1] }; idx.paths = sib;
        return idx;
      });
    },
    prepare: function (entry, inboxId, idx, o, t) {
      if (o.ruleId !== undefined || o.scope !== undefined) throw new Error('--rule-id / --scope apply to a ledger target, not the journal');
      var f = o.fields || {}, str = function (k) { return f[k] === undefined ? undefined : String(f[k]).trim(); };
      var missing = Object.keys(JOURNAL_REQUIRED).filter(function (k) { return !str(k); });
      if (missing.length) throw new Error('the inbox item holds no ' + missing.join(', ') + ' — pass ' + missing.map(function (k) { return JOURNAL_REQUIRED[k]; }).join(' ') + ' (never invented)');
      // the three faces must already agree, or a fourth hand-edit would only hide the drift
      var top = cardsOf(t.raw)[0];
      if (!(idx.cards.count === idx.feed.count && idx.feed.count === idx.md.count))
        throw new Error('the journal\'s three faces already disagree (cards ' + idx.cards.count + ', feed ' + idx.feed.count + ', md ' + idx.md.count + ') — fix the drift first');
      var lines = entry.text.split('\n'), body = lines.slice(1).join(' ').replace(/\s+/g, ' ').trim();
      var card = {
        d: str('date') || zonedIso(entry.at, LEDGER_TZ).slice(0, 10),
        cat: str('cat'), tag: str('tag'), slug: str('slug') || slug(str('tEn') || entry.title),
        tEn: str('tEn') || entry.title, tZh: str('tZh'), xEn: str('xEn') || body, xZh: str('xZh'),
        img: str('img'), fit: str('fit'), url: str('url'), lEn: str('lEn'), lZh: str('lZh'),
        ref: 'opencanon:' + entry.hash
      };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(card.d) || isNaN(Date.parse(card.d))) throw new Error('--date "' + card.d + '" is not YYYY-MM-DD');
      if (card.d < top.d) throw new Error('date ' + card.d + ' is older than the journal\'s newest entry (' + top.d + ') — the journal is newest first; pass --date');
      if (!card.xEn) throw new Error('the inbox item has no body after its title line — pass --text-en "<two or three sentences>"');
      if (['games', 'apps', 'infra'].indexOf(card.cat) === -1) throw new Error('--cat must be games, apps or infra (got "' + card.cat + '")');
      if (['cover', 'contain'].indexOf(card.fit) === -1) throw new Error('--fit must be cover (og lockups) or contain (square marks) (got "' + card.fit + '")');
      if (!RULE_ID.test(card.slug)) throw new Error(str('slug') ? '--slug "' + card.slug + '" is not a kebab-case slug' : 'cannot derive a slug from the title "' + card.tEn + '" — pass --slug <kebab-slug>');
      if (idx.slugs.indexOf(card.slug) !== -1) throw new Error('slug "' + card.slug + '" is already in the journal — pass --slug <new-slug>');
      ['tEn', 'tZh'].forEach(function (k) { if (HEADLINE_BAD.test(card[k])) throw new Error('title "' + card[k] + '" carries a commit hash or version number — a headline is human language (Playbook "Entry format")'); });
      ['tZh', 'xZh', 'lZh'].forEach(function (k) { if (!CJK.test(card[k])) throw new Error(JOURNAL_REQUIRED[k] + ' "' + card[k] + '" has no Chinese text'); });
      var fetchImpl = o.opts.fetch || (typeof fetch === 'function' ? fetch : null), ms = o.opts.timeoutMs || 8000;
      return Promise.all([check200(card.img, 'img', fetchImpl, ms), check200(card.url, 'url', fetchImpl, ms)]).then(function (why) {
        why = why.filter(Boolean);
        if (why.length) throw new Error(why.join('; ') + ' — nothing is written in until it answers 200');
        var faces = journalFaces(card), root = t.root;
        var am = CARDS_ANCHOR.exec(t.raw);
        if (!am) throw new Error('changelog.html: no "ENTRIES = [" line to insert at — the file changed shape');
        var rel = { cards: t.rel, feed: path.relative(root, idx.paths.feed), md: path.relative(root, idx.paths.md) };
        var mdAnchor = /^## /m.exec(idx.raw.md);
        var ops = [
          { file: rel.cards, where: 'after', anchor: am[0], text: faces.card },
          { file: rel.feed, where: 'before', anchor: '    <item>\n', text: faces.item },
          { file: rel.md, where: 'before', anchor: idx.raw.md.slice(mdAnchor.index, idx.raw.md.indexOf('\n', mdAnchor.index) + 1), text: faces.section }
        ];
        // self-check before printing: the three faces, with the change applied in memory, parse through the client
        // with count +1 each and this entry on top — or nothing is offered.
        var after = { cards: applyOp(t.raw, ops[0]), feed: applyOp(idx.raw.feed, ops[1]), md: applyOp(idx.raw.md, ops[2]) };
        var ac = C.parseJournalCards(after.cards), af = C.parseFeed(after.feed), am2 = C.parseJournal(after.md);
        if (!(ac.count === idx.cards.count + 1 && af.count === idx.feed.count + 1 && am2.count === idx.md.count + 1 && ac.latest.slug === card.slug && af.latest.guid === 'dawn-changelog-' + card.d + '-' + card.slug && am2.latest.title === card.tEn && C.journalIndex(after.cards).refs.indexOf(entry.hash) !== -1))
          throw new Error('internal: the prepared faces did not read back as one new top entry — nothing offered');
        var payload = Buffer.from(JSON.stringify({ ref: card.ref, ops: ops })).toString('base64');
        var commit = 'journal: ' + card.tEn + ' (promoted from OpenCanon inbox, ' + entry.hash.slice(7, 19) + ')';
        var files = [rel.cards, rel.feed, rel.md].map(R.shq).join(' ');
        var steps = [
          { why: 'land on the deploy branch (git-connected: main auto-deploys)', cmd: 'test "$(git branch --show-current)" = main' },
          { why: 'start from the pushed state', cmd: 'git pull --ff-only' },
          { why: 'insert the ONE entry into all three faces at once (refuses if this item is already cited or an anchor moved; writes nothing then)', cmd: "python3 -c " + R.shq(APPLY_PY) + ' ' + payload },
          { why: 'read back through the one client: three faces agree, this entry on top of each, citing the item', cmd: 'node -e ' + R.shq('require(process.argv[1]).journalCheck(process.argv[2],process.argv[3],process.argv[4]).then(function(r){console.log(JSON.stringify(r));process.exitCode=r.ok?0:1})') + ' ' + R.shq(__filename) + ' ' + R.shq(rel.cards) + ' ' + R.shq(card.slug) + ' ' + R.shq(card.ref) }
        ];
        if (t.gateCheck) steps.push({ why: 'the repo\'s own gate (same check its CI runs)', cmd: 'python3 .github/dawn-gate/check.py .' });
        steps.push(
          { why: 'commit these three files only', cmd: 'git commit -m ' + R.shq(commit) + ' -- ' + files },
          { why: 'DONE == PUSHED — the push is the deploy', cmd: 'git push' },
          { why: 'live-verify once the deploy lands (~1 min): the public journal\'s newest entry is this one', cmd: 'node ' + R.shq(BIN) + ' read journal | grep -F ' + R.shq('"title": ' + JSON.stringify(card.tEn)) }
        );
        return {
          change: { format: 'journal-cards', target: ADAPTERS['journal-cards'].what, entry: card, faces: faces, ops: ops,
            diff: [rel.cards, faces.card, rel.feed, faces.item, rel.md, faces.section].map(function (x, i) { return i % 2 ? x.replace(/\n$/, '').replace(/^/gm, '+ ') : '--- ' + x; }).join('\n') },
          steps: steps,
          checked: { img: card.img + ' → 200', url: card.url + ' → 200' }
        };
      });
    }
  }
};

// The gate's apply step (python3, which dawn-studio's own checks already use). Reads the ops, refuses if the item
// is already cited or an anchor is gone, builds all three new texts first, then writes them — never a partial entry.
var APPLY_PY = [
  'import base64, json, sys',
  'p = json.loads(base64.b64decode(sys.argv[1]).decode("utf-8"))',
  'out = {}',
  'for o in p["ops"]:',
  '    s = out.get(o["file"]) or open(o["file"], encoding="utf-8", newline="").read()',
  '    if p["ref"] in s: sys.exit("already cites " + p["ref"] + " in " + o["file"] + " - nothing written")',
  '    i = s.find(o["anchor"])',
  '    if i < 0: sys.exit("anchor moved in " + o["file"] + " - nothing written; prepare again")',
  '    at = i + len(o["anchor"]) if o["where"] == "after" else i',
  '    out[o["file"]] = s[:at] + o["text"] + s[at:]',
  'for f, s in out.items(): open(f, "w", encoding="utf-8", newline="").write(s)',
  'print("inserted 1 entry into " + ", ".join(out))'
].join('\n');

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
  if (!s) throw new Error('no canon target "' + id + '" — register the canon file in ' + local.config + ' (e.g. "format": "ledger" or "journal-cards")');
  if (!has(ADAPTERS, s.format)) throw new Error('"' + id + '" (format ' + s.format + ') is not a promotion target — OpenCanon prepares changes for: ' + Object.keys(ADAPTERS).join(', '));
  var root = R.gitRoot(path.dirname(s.path));
  if (!root) throw new Error('"' + id + '" (' + s.path + ') is not inside a git repository — there is no repo gate to hand the change to');
  return { id: id, s: s, root: root, rel: path.relative(root, s.path), gateCheck: require('fs').existsSync(path.join(root, '.github', 'dawn-gate', 'check.py')) };
}

// promote(inboxId, ref, { local, opts, to, ruleId, scope, fields }) → Promise<result>. Reads only.
function promote(inboxId, ref, o) {
  o = o || {};
  var to = o.to;
  return Promise.resolve().then(function () {
    if (!to) throw new Error('name the canon target: --to <canon-id>');
    inboxOf(inboxId, o.local);
    var t = targetOf(to, o.local), a = ADAPTERS[t.s.format];
    // inbox first, then the target: when both are broken the error is always the inbox's (deterministic, no race)
    return readRaw(inboxId, o.opts).then(function (box) { return readRaw(to, o.opts).then(function (tgt) { return [box, tgt]; }); }).then(function (raws) {
      var entry = C.inboxEntry(raws[0], ref);
      t.raw = raws[1];
      return Promise.resolve(a.index(raws[1], t, o)).then(function (idx) {
        var base = { ok: true, from: inboxId, to: to, applied: false, entry: { at: entry.at, hash: entry.hash, title: entry.title, tags: entry.tags }, repo: t.root, file: t.rel };
        if (idx.refs.indexOf(entry.hash) !== -1) {
          base.verdict = 'already-promoted';
          base.note = 'the target already cites opencanon:' + entry.hash + ' — nothing to prepare (read from the target file, not from any record OpenCanon keeps)';
          return base;
        }
        return a.prepare(entry, inboxId, idx, o, t).then(function (built) {
          base.verdict = 'new';
          base.change = built.change;
          if (built.checked) base.checked = built.checked;
          base.gate = { cwd: t.root, steps: built.steps, script: 'set -e\ncd ' + R.shq(t.root) + '\n' + built.steps.map(function (x) { return x.cmd; }).join('\n') };
          base.note = 'prepared only — OpenCanon wrote nothing. The owner lands it through the repo\'s own gate: run gate.script (or the steps, in ' + t.root + '). Promoting the same item again reads the target and answers "already-promoted".';
          return base;
        });
      });
    });
  }).catch(function (e) { return { ok: false, from: inboxId, to: to || null, error: String(e && e.message || e) }; });
}

module.exports = { promote: promote, slug: slug, zonedIso: zonedIso, ledgerLine: ledgerLine, journalFaces: journalFaces, feedDate: feedDate, journalCheck: journalCheck, check200: check200, ADAPTERS: ADAPTERS, APPLY_PY: APPLY_PY, readRaw: readRaw, inboxOf: inboxOf };
