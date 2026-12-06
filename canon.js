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
 *
 * Plain script, no build, no dependencies. window.OpenCanon in the browser,
 * module.exports for node test.js.
 */
(function (root) {
  'use strict';

  var SOURCES = {
    journal: {
      id: 'journal',
      url: 'https://dawnstudio.app/changelog.md',
      owner: 'dawn-studio (hectorchanht/dawn-studio, changelog.md)',
      parse: parseJournal
    }
  };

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

  var api = { SOURCES: SOURCES, parseJournal: parseJournal, read: read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OpenCanon = api;
})(typeof window !== 'undefined' ? window : this);
