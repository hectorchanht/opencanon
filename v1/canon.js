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
 *   Node / bundlers npm i github:hectorchanht/opencanon#v1.0.0    -> require('opencanon') / import
 * /v1/ only ever gets contract-compatible changes (same never-reject / never-invent
 * contract, same names); a breaking change ships as /v2/ beside it. Do not copy this
 * file into another site — import it, so every site reads through one client.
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

  // read(id) → Promise<{ ok:true, source, url, fetchedAt, value } | { ok:false, source, url, error }>
  // Never rejects: a failure is a value the caller has to render.
  function read(id, opts) {
    opts = opts || {};
    var src = SOURCES[id];
    if (!src) return Promise.resolve({ ok: false, source: id, url: null, error: 'unknown source' });
    var fetchImpl = opts.fetch || (typeof fetch === 'function' ? fetch : null);
    var timeoutMs = opts.timeoutMs || 8000;
    if (!fetchImpl) return Promise.resolve({ ok: false, source: id, url: src.url, error: 'no fetch available' });
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error('timed out after ' + timeoutMs + ' ms')); }, timeoutMs);
    });
    var work = Promise.resolve()
      .then(function () { return fetchImpl(src.url, { cache: 'no-store' }); })
      .then(function (res) {
        if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
        return res.text();
      })
      .then(function (text) {
        return { ok: true, source: id, url: src.url, fetchedAt: new Date().toISOString(), value: src.parse(text) };
      });
    return Promise.race([work, timeout])
      .catch(function (e) { return { ok: false, source: id, url: src.url, error: String(e && e.message || e) }; })
      .then(function (r) { clearTimeout(timer); return r; });
  }

  var api = { version: '1.0.0', SOURCES: SOURCES, parseJournal: parseJournal, parseRegistry: parseRegistry, product: product, read: read };
  if (root) root.OpenCanon = api;
  if (typeof module !== 'undefined' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : this);
