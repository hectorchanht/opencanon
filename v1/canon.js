/* OpenCanon — first slice: a READ-ONLY personal canon store.
 *
 * What it is: one module that knows the canon's public sources, reads them, and
 * returns parsed values. It never writes, never caches a private copy, never
 * invents a value. A read either returns what the source says right now, or an
 * explicit failure the page must show (no silent breakage, no stale fallback).
 *
 * Backing store: the existing Dawn canon. Its private root (the Dawn vault and
 * the dawn-ai repo) stays on Hector's own machines and is NOT reachable from a
 * public page by design. The first slice reads the canon's PUBLIC face that
 * Dawn already publishes on dawnstudio.app — one owner per fact; OpenCanon only
 * reads it.
 *
 * Source #1: the Dawn Progress Journal (https://dawnstudio.app/changelog.md),
 * the canon of "what shipped" ("if it is not in the journal, it did not ship").
 * Source #2: the Dawn product registry (https://dawnstudio.app/products.json),
 * "the one canon of what Dawn has" — every product's name, status and blurb.
 *
 * ONE client for every Dawn site (step 3), served at a stable, versioned URL:
 *   classic script  https://opencanon.dawnstudio.app/v1/canon.js   -> globalThis.OpenCanon
 *   ES module       https://opencanon.dawnstudio.app/v1/canon.mjs  -> import { read, product } ...
 *   Node / bundlers npm i github:hectorchanht/opencanon#v1.6.0    -> require('opencanon') / import
 * /v1/ only ever gets contract-compatible changes (same never-reject / never-invent
 * contract, same names); a breaking change ships as /v2/ beside it. Do not copy this
 * file into another site — import it, so every site reads through one client.
 *
 * Private sources (step 5): a source of kind "file" lives on the owner's own machine.
 * It is NEVER in SOURCES (public) — the local surfaces (CLI, stdio MCP) pass it per call
 * as opts.sources[id] = { id, kind:'file', path, url, format } together with
 * opts.readFile(path) → Promise<string>. It is parsed by the same PARSERS, under the same
 * never-reject / never-invent contract, with no network. Without opts.readFile (a browser,
 * the public /mcp) a private source cannot be read at all.
 *
 * Writes (step 6): this client never writes. The one write path (a gated capture into the owner's
 * local inbox) lives in surfaces/write.js, Node-only; it reads and dedupes through read() + parseInbox here.
 *
 * Plain script, no build, no dependencies. Sets globalThis.OpenCanon everywhere
 * (canon.mjs re-exports it) and module.exports under CommonJS.
 */
(function (root) {
  'use strict';

  var SOURCES = {
    journal: {
      id: 'journal',
      url: 'https://dawnstudio.app/changelog.md',
      owner: 'dawn-studio (hectorchanht/dawn-studio, changelog.md)',
      parse: parseJournal
    },
    registry: {
      id: 'registry',
      url: 'https://dawnstudio.app/products.json',
      owner: 'dawn-studio (hectorchanht/dawn-studio, products.json, generated shelves via shelf.py)',
      parse: parseRegistry
    }
  };

  var REG_FIELDS = ['slug', 'name', 'status', 'descEn', 'descZh'];

  // products.json → { count, statuses, products:[{slug,name,status,url,descEn,descZh}] }.
  // Strict: any product missing a field, or carrying a status the registry itself
  // does not define, is a format change — throw so CI goes red, never guess.
  function parseRegistry(text) {
    var d;
    try { d = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error('registry: not JSON — source format changed?'); }
    if (!d || typeof d !== 'object' || !Array.isArray(d.products) || !d.statuses || typeof d.statuses !== 'object')
      throw new Error('registry: no products[] / statuses{} — source format changed?');
    if (!d.products.length) throw new Error('registry: products[] is empty — source format changed?');
    var seen = {};
    var products = d.products.map(function (p, i) {
      REG_FIELDS.forEach(function (f) {
        if (!p || typeof p[f] !== 'string' || !p[f]) throw new Error('registry: product #' + i + ' has no ' + f + ' — source format changed?');
      });
      if (!Object.prototype.hasOwnProperty.call(d.statuses, p.status)) throw new Error('registry: ' + p.slug + ' has unknown status "' + p.status + '"');
      if (seen[p.slug]) throw new Error('registry: duplicate slug ' + p.slug);
      seen[p.slug] = 1;
      return { slug: p.slug, name: p.name, status: p.status, url: p.url || null, descEn: p.descEn, descZh: p.descZh };
    });
    return { count: products.length, statuses: d.statuses, products: products };
  }

  // One product out of a parsed registry, or null (the caller must show "no entry", not invent one).
  function product(value, slug) {
    if (!value || !Array.isArray(value.products)) return null;
    for (var i = 0; i < value.products.length; i++) if (value.products[i].slug === slug) return value.products[i];
    return null;
  }

  // "## 2026-11-30 — Title" → { date, title }. Newest first, as the journal writes it.
  function parseJournal(md) {
    if (typeof md !== 'string') throw new Error('journal: not text');
    var re = /^##\s+(\d{4}-\d{2}-\d{2})\s+[—–-]\s+(.+?)\s*$/gm;
    var entries = [], m;
    while ((m = re.exec(md)) !== null) {
      if (isNaN(Date.parse(m[1]))) continue;
      entries.push({ date: m[1], title: m[2] });
    }
    if (!entries.length) throw new Error('journal: no dated entries found — source format changed?');
    // Never trust order blindly: latest = max date (first wins on ties, i.e. the journal's own top).
    var latest = entries[0];
    for (var i = 1; i < entries.length; i++) if (entries[i].date > latest.date) latest = entries[i];
    return { count: entries.length, latest: latest };
  }

  // A JSONL event ledger (e.g. dawn-ai ledger/rule-ledger.jsonl): one JSON object per line,
  // each with ts (a date), rule_id and event. → { count, rules, events:{event:n}, latest:{ts,rule_id,event} }.
  // Only counts + the latest event's ids are returned, never free-text fields (notes stay in the file).
  // Strict: a non-JSON line or a missing field is a format change — throw, never skip silently.
  function parseLedger(text) {
    if (typeof text !== 'string') throw new Error('ledger: not text');
    var lines = text.split(/\r?\n/), n = 0, rules = {}, events = {}, latest = null, latestT = -Infinity;
    for (var i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      var e;
      try { e = JSON.parse(lines[i]); } catch (x) { throw new Error('ledger: line ' + (i + 1) + ' is not JSON — source format changed?'); }
      ['ts', 'rule_id', 'event'].forEach(function (f) {
        if (!e || typeof e[f] !== 'string' || !e[f]) throw new Error('ledger: line ' + (i + 1) + ' has no ' + f + ' — source format changed?');
      });
      var t = Date.parse(e.ts);
      if (isNaN(t)) throw new Error('ledger: line ' + (i + 1) + ' has an unreadable ts — source format changed?');
      n++; rules[e.rule_id] = 1; events[e.event] = (events[e.event] || 0) + 1;
      if (t >= latestT) { latestT = t; latest = { ts: e.ts, rule_id: e.rule_id, event: e.event }; } // append-only: a later line wins a tie
    }
    if (!n) throw new Error('ledger: no entries — source format changed?');
    return { count: n, rules: Object.keys(rules).length, events: events, latest: latest };
  }

  // An OpenCanon capture inbox (step 6): JSONL, one captured item per line, append-only, written only by
  // the owner's local CLI (surfaces/write.js). Each line: { at, hash:"sha256:<hex>", text, title, tags[], urls[], via }.
  // → { count, hashes:[...], tags:{tag:n}, latest:{at,hash} }. An empty or blank file is a valid empty inbox.
  // Like the ledger, only ids and counts come back — the captured text stays in the file.
  // Strict: a non-JSON line, a missing field or a repeated hash (dedupe broken) is a format change — throw.
  function parseInbox(text) {
    if (typeof text !== 'string') throw new Error('inbox: not text');
    var lines = text.split(/\r?\n/), hashes = [], seen = {}, tags = {}, latest = null, latestT = -Infinity;
    for (var i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      var e;
      try { e = JSON.parse(lines[i]); } catch (x) { throw new Error('inbox: line ' + (i + 1) + ' is not JSON — source format changed?'); }
      if (!e || typeof e.at !== 'string' || isNaN(Date.parse(e.at))) throw new Error('inbox: line ' + (i + 1) + ' has no readable at — source format changed?');
      if (typeof e.hash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(e.hash)) throw new Error('inbox: line ' + (i + 1) + ' has no sha256 hash — source format changed?');
      if (typeof e.text !== 'string' || !e.text) throw new Error('inbox: line ' + (i + 1) + ' has no text — source format changed?');
      if (seen[e.hash]) throw new Error('inbox: line ' + (i + 1) + ' repeats ' + e.hash + ' — dedupe broken (append-only inbox holds each capture once)');
      seen[e.hash] = 1; hashes.push(e.hash);
      (Array.isArray(e.tags) ? e.tags : []).forEach(function (t) { if (typeof t === 'string') tags[t] = (tags[t] || 0) + 1; });
      var t = Date.parse(e.at);
      if (t >= latestT) { latestT = t; latest = { at: e.at, hash: e.hash }; }
    }
    return { count: hashes.length, hashes: hashes, tags: tags, latest: latest };
  }

  // Step 8 (promote) helpers — pure, Node and browser alike; read() itself is unchanged and still returns
  // no captured text. They exist so the owner's local `opencanon promote` can see ONE item and the target's
  // ids through this client's own parsers (no second parser in the surface). Both validate strictly first.
  //
  // inboxEntry(text, ref) → the one inbox item whose hash is `ref` (sha256:<64 hex>, or a unique prefix of
  // >= 8 hex chars, with or without "sha256:"): { at, hash, title, text, tags, urls, via }. Throws on a broken
  // inbox (parseInbox), a malformed ref, no match or an ambiguous prefix — never a guess.
  function inboxEntry(text, ref) {
    parseInbox(text);
    var h = typeof ref === 'string' ? ref.trim().toLowerCase().replace(/^sha256:/, '') : '';
    if (!/^[0-9a-f]{8,64}$/.test(h)) throw new Error('hash: give sha256:<hex> or at least 8 hex chars of it');
    var hit = [];
    text.split(/\r?\n/).forEach(function (l) {
      if (!l.trim()) return;
      var e = JSON.parse(l);
      if (e.hash.indexOf('sha256:' + h) === 0) hit.push(e);
    });
    if (!hit.length) throw new Error('no inbox item sha256:' + h + (h.length < 64 ? '…' : ''));
    if (hit.length > 1) throw new Error('hash prefix ' + h + ' is ambiguous (' + hit.length + ' items) — give more of it');
    var e = hit[0];
    return { at: e.at, hash: e.hash, title: typeof e.title === 'string' ? e.title : e.text.split('\n')[0], text: e.text,
      tags: Array.isArray(e.tags) ? e.tags : [], urls: Array.isArray(e.urls) ? e.urls : [], via: e.via || null };
  }

  // Step 10 (inbox review) — inboxItems(text) → every captured item, in file order: [{ at, hash, title, tags }].
  // Title and tags only, never the body text. Validates strictly first (parseInbox), so a broken inbox throws —
  // a review never lists a partial inbox. Pure; read() itself is unchanged.
  function inboxItems(text) {
    parseInbox(text);
    var out = [];
    text.split(/\r?\n/).forEach(function (l) {
      if (!l.trim()) return;
      var e = JSON.parse(l);
      out.push({ at: e.at, hash: e.hash, title: typeof e.title === 'string' ? e.title : e.text.split('\n')[0],
        tags: Array.isArray(e.tags) ? e.tags.filter(function (t) { return typeof t === 'string'; }) : [] });
    });
    return out;
  }

  // ledgerIndex(text) → { ruleIds:[...distinct], refs:[sha256:… of inbox items an event's note cites as
  // "opencanon:sha256:<hex>"] }. Ids and hashes only — note text never comes back. Throws if parseLedger does.
  function ledgerIndex(text) {
    parseLedger(text);
    var ids = [], refs = [];
    text.split(/\r?\n/).forEach(function (l) {
      if (!l.trim()) return;
      var e = JSON.parse(l);
      if (ids.indexOf(e.rule_id) === -1) ids.push(e.rule_id);
      (typeof e.note === 'string' ? e.note.match(/opencanon:sha256:[0-9a-f]{64}/g) || [] : []).forEach(function (m) {
        var x = m.slice('opencanon:'.length); if (refs.indexOf(x) === -1) refs.push(x);
      });
    });
    return { ruleIds: ids, refs: refs };
  }

  // Step 9 — the Dawn Progress Journal's CARD source: dawn-studio `changelog.html`, whose `var ENTRIES = [ … ]`
  // is the one entry list the page renders (Playbook "Entry format": one entry → the card here, one item in
  // changelog/feed.xml, one section in changelog.md). → { count, cats:{cat:n}, latest:{date,slug,title} }.
  // Strict: no ENTRIES array, non-JSON, a card missing a field, an unknown cat or a repeated slug is a format
  // change — throw, never skip.
  var CARD_FIELDS = ['d', 'cat', 'tag', 'slug', 'tEn', 'tZh', 'xEn', 'xZh', 'img', 'fit', 'url', 'lEn', 'lZh'];
  var CARD_CATS = ['games', 'apps', 'infra'];
  function cardsArray(text) {
    if (typeof text !== 'string') throw new Error('journal-cards: not text');
    var m = /\b(?:var|let|const)\s+ENTRIES\s*=\s*\[/.exec(text);
    if (!m) throw new Error('journal-cards: no ENTRIES array — source format changed?');
    var start = m.index + m[0].length - 1, depth = 0, inStr = false, esc = false, end = -1;
    for (var i = start; i < text.length; i++) {
      var ch = text.charAt(i);
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') { depth--; if (!depth) { end = i + 1; break; } }
    }
    if (end < 0) throw new Error('journal-cards: ENTRIES array never closes — source format changed?');
    var arr;
    try { arr = JSON.parse(text.slice(start, end)); } catch (e) { throw new Error('journal-cards: ENTRIES is not JSON — source format changed?'); }
    if (!Array.isArray(arr) || !arr.length) throw new Error('journal-cards: ENTRIES is empty — source format changed?');
    var seen = {};
    arr.forEach(function (c, i) {
      CARD_FIELDS.forEach(function (f) {
        if (!c || typeof c[f] !== 'string' || !c[f]) throw new Error('journal-cards: card #' + i + ' has no ' + f + ' — source format changed?');
      });
      if (CARD_CATS.indexOf(c.cat) === -1) throw new Error('journal-cards: ' + c.slug + ' has unknown cat "' + c.cat + '"');
      if (isNaN(Date.parse(c.d))) throw new Error('journal-cards: ' + c.slug + ' has an unreadable date');
      if (seen[c.slug]) throw new Error('journal-cards: duplicate slug ' + c.slug);
      seen[c.slug] = 1;
    });
    return { list: arr, start: start, end: end };
  }
  function parseJournalCards(text) {
    var a = cardsArray(text).list, cats = {}, latest = a[0];
    a.forEach(function (c) { cats[c.cat] = (cats[c.cat] || 0) + 1; if (c.d > latest.d) latest = c; });
    return { count: a.length, cats: cats, latest: { date: latest.d, slug: latest.slug, title: latest.tEn } };
  }
  // journalIndex(text) → { slugs:[...], refs:[sha256:… of inbox items a card cites in its "ref" field as
  // "opencanon:sha256:<hex>"] }. Ids only. Throws if parseJournalCards does.
  function journalIndex(text) {
    var a = cardsArray(text).list, refs = [];
    a.forEach(function (c) {
      var m = typeof c.ref === 'string' ? /^opencanon:(sha256:[0-9a-f]{64})$/.exec(c.ref) : null;
      if (m && refs.indexOf(m[1]) === -1) refs.push(m[1]);
    });
    return { slugs: a.map(function (c) { return c.slug; }), refs: refs };
  }

  // An RSS 2.0 feed (e.g. dawn-studio changelog/feed.xml, the journal's feed face): → { count, latest:{date,title,guid} }.
  // Strict: not RSS, no item, or an item without title / guid / a readable pubDate is a format change — throw.
  function parseFeed(text) {
    if (typeof text !== 'string' || !/<rss\b[^>]*>[\s\S]*<channel>/.test(text)) throw new Error('rss: not an RSS feed — source format changed?');
    var re = /<item>([\s\S]*?)<\/item>/g, m, n = 0, latest = null, latestT = -Infinity, guids = {};
    var tag = function (b, t) { var x = new RegExp('<' + t + '\\b[^>]*>([\\s\\S]*?)</' + t + '>').exec(b); return x ? x[1].trim() : ''; };
    while ((m = re.exec(text)) !== null) {
      n++;
      var title = tag(m[1], 'title'), guid = tag(m[1], 'guid'), t = Date.parse(tag(m[1], 'pubDate'));
      if (!title || !guid || isNaN(t)) throw new Error('rss: item ' + n + ' has no title / guid / readable pubDate — source format changed?');
      if (guids[guid]) throw new Error('rss: duplicate guid ' + guid);
      guids[guid] = 1;
      if (t > latestT) { latestT = t; latest = { date: new Date(t).toISOString(), title: title, guid: guid }; } // feed order: first wins a tie
    }
    if (!n) throw new Error('rss: no items — source format changed?');
    return { count: n, latest: latest };
  }

  // The formats a source can declare. Public sources name their parser directly; a private
  // source names a format, so the parsing always happens here, in the one client.
  var PARSERS = { journal: parseJournal, registry: parseRegistry, ledger: parseLedger, inbox: parseInbox, 'journal-cards': parseJournalCards, rss: parseFeed };
  var has = function (o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); };

  // read(id) → Promise<{ ok:true, source, url, fetchedAt, value } | { ok:false, source, url, error }>
  // Never rejects: a failure is a value the caller has to render.
  // opts: { fetch, timeoutMs } for public sources; { sources, readFile, timeoutMs } adds the owner's
  // private file sources (a public id always wins: a private source can never shadow a public one).
  function read(id, opts) {
    opts = opts || {};
    var src = has(SOURCES, id) ? SOURCES[id] : has(opts.sources, id) ? opts.sources[id] : null;
    if (!src) return Promise.resolve({ ok: false, source: id, url: null, error: 'unknown source' });
    var file = src.kind === 'file';
    var parse = file ? (has(PARSERS, src.format) ? PARSERS[src.format] : null) : src.parse;
    var url = file ? (src.url || null) : src.url;
    if (!parse) return Promise.resolve({ ok: false, source: id, url: url, error: 'unknown format "' + src.format + '"' });
    var timeoutMs = opts.timeoutMs || 8000;
    var load;
    if (file) {
      if (typeof opts.readFile !== 'function') return Promise.resolve({ ok: false, source: id, url: url, error: 'private source: readable only on its owner\'s machine (no file reader here)' });
      if (typeof src.path !== 'string' || !src.path) return Promise.resolve({ ok: false, source: id, url: url, error: 'private source has no path' });
      load = function () { return opts.readFile(src.path); }; // offline: no network on this path
    } else {
      var fetchImpl = opts.fetch || (typeof fetch === 'function' ? fetch : null);
      if (!fetchImpl) return Promise.resolve({ ok: false, source: id, url: url, error: 'no fetch available' });
      load = function () {
        return Promise.resolve(fetchImpl(src.url, { cache: 'no-store' })).then(function (res) {
          if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
          return res.text();
        });
      };
    }
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error('timed out after ' + timeoutMs + ' ms')); }, timeoutMs);
    });
    var work = Promise.resolve()
      .then(load)
      .then(function (text) {
        var r = { ok: true, source: id, url: url, fetchedAt: new Date().toISOString(), value: parse(text) };
        if (file) r.private = true;
        return r;
      });
    return Promise.race([work, timeout])
      .catch(function (e) { var f = { ok: false, source: id, url: url, error: String(e && e.message || e) }; if (file) f.private = true; return f; })
      .then(function (r) { clearTimeout(timer); return r; });
  }

  var api = { version: '1.6.0', SOURCES: SOURCES, PARSERS: PARSERS, parseJournal: parseJournal, parseRegistry: parseRegistry, parseLedger: parseLedger, parseInbox: parseInbox, parseJournalCards: parseJournalCards, parseFeed: parseFeed, inboxEntry: inboxEntry, inboxItems: inboxItems, ledgerIndex: ledgerIndex, journalIndex: journalIndex, product: product, read: read };
  if (root) root.OpenCanon = api;
  if (typeof module !== 'undefined' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : this);
