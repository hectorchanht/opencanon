#!/usr/bin/env node
// OpenCanon seam tests. `node test.js` (offline) · `node test.js --live` (also reads the real canon source).
// Every test fails if its seam breaks: parser, read() failure paths, page wiring, and the live source.
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('./canon.js');

let failed = 0, passed = 0;
function ok(cond, name) { if (cond) passed++; else { failed++; console.error('FAIL ' + name); } }
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

const JOURNAL = '# Journal\n\n## 2026-11-29 — Older\ntext\n\n## 2026-11-30 — Newest thing\ntext\n## not a date — skip\n';

(async () => {
  // --- parser ---------------------------------------------------------------
  const v = C.parseJournal(JOURNAL);
  ok(v.count === 2, 'parser counts dated entries only');
  ok(v.latest.date === '2026-11-30' && v.latest.title === 'Newest thing', 'latest = max date, not first line');
  let threw = false; try { C.parseJournal('# nothing dated here'); } catch (e) { threw = /format changed/.test(e.message); }
  ok(threw, 'parser throws (never returns empty) when the source format changes');

  // --- read(): success + every failure path returns ok:false, never rejects ---
  const good = await C.read('journal', { fetch: async () => res(200, JOURNAL) });
  ok(good.ok && good.value.count === 2 && good.url === C.SOURCES.journal.url && !isNaN(Date.parse(good.fetchedAt)), 'read ok shape');
  const cases = {
    'HTTP 500': { fetch: async () => res(500, '') },
    'fetch throws': { fetch: async () => { throw new Error('offline'); } },
    'format changed': { fetch: async () => res(200, '<html>moved</html>') },
    'timeout': { fetch: () => new Promise(() => {}), timeoutMs: 50 }
  };
  for (const [name, opts] of Object.entries(cases)) {
    const r = await C.read('journal', opts);
    ok(r && r.ok === false && typeof r.error === 'string' && r.error.length > 0 && !('value' in r), 'read failure surfaces as ok:false — ' + name);
  }
  ok((await C.read('nope')).ok === false, 'unknown source is an explicit failure');
  ok(Object.keys(C).every(k => !/write|put|set|save|delete/i.test(k)), 'store exposes no write API (read-only slice)');

  // --- page wiring ----------------------------------------------------------
  const html = read('index.html');
  const i18n = JSON.parse(/const I18N=(\{.*?\});\n/.exec(html)[1]);
  const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]);
  const used = new Set(keys.concat(['pLoading', 'pLive', 'pError', 'liveVal', 'liveMeta', 'liveErr']));
  used.forEach(k => ok(i18n[k] && i18n[k].en && i18n[k].zh, 'i18n key has EN + 繁中: ' + k));
  for (const m of html.matchAll(/<(?:p|span|h2|li|a|button)\b[^>]*data-i18n="([^"]+)"[^>]*>([^<]*)</g))
    ok(m[2] === i18n[m[1]].en, 'static text matches EN (no stale copy): ' + m[1]);
  ok(html.indexOf('<script src="/canon.js"></script>') !== -1 && html.indexOf('/canon.js') < html.indexOf('OpenCanon.read('), 'store script loads before the page uses it');
  ok(/id="live-sk"/.test(html) && /prefers-reduced-motion/.test(html), 'loading skeleton present, reduced-motion respected');
  ok(/\[hidden\]\{display:none!important\}/.test(html), 'hidden beats .sk display:grid (skeleton disappears once live)');
  ok(/loadLive\(\);/.test(html), 'page reads the canon on load (no click needed)');
  ok(html.includes('https://github.com/hectorchanht/opencanon/blob/main/BRIEF.md'), 'STATUS links the founding brief');
  ok(fs.existsSync(path.join(__dirname, 'BRIEF.md')) && /Decision: OpenCanon/.test(read('BRIEF.md')), 'brief filed with the naming decision');
  ok(!/nothing is built or runnable yet/i.test(html), 'STATUS no longer claims nothing is built');
  ok(/<link rel="canonical" href="https:\/\/opencanon\.dawnstudio\.app\/">/.test(html) && /og:image/.test(html), 'canonical + media card intact');

  // --- live seam ------------------------------------------------------------
  if (process.argv.includes('--live')) {
    const r = await C.read('journal', { timeoutMs: 15000 });
    ok(r.ok, 'LIVE: canon source readable — ' + (r.error || ''));
    if (r.ok) {
      ok(r.value.count >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(r.value.latest.date), 'LIVE: journal parses to dated entries');
      console.log('live: ' + r.value.count + ' entries, latest ' + r.value.latest.date + ' — ' + r.value.latest.title);
    }
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
