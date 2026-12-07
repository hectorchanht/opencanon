#!/usr/bin/env node
// OpenCanon seam tests. `node test.js` (offline) · `node test.js --live` (also reads the real canon source).
// Every test fails if its seam breaks: parser, read() failure paths, CLI exit codes, MCP protocol, page wiring,
// and live: the source, the published client, the deployed /mcp endpoint, the CLI and npx from GitHub.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const C = require('./v1/canon.js');
const PUBLIC = 'https://opencanon.dawnstudio.app';
// Sibling surfaces that read through the shared client. Each must import the published URL,
// never carry its own copy — the live run fails if one stops doing so.
const CONSUMERS = [{ name: 'OpenVehicle', page: 'https://openvehicle.dawnstudio.app/', uses: PUBLIC + '/v1/canon.mjs' }];
const EXPORTS = ['version', 'SOURCES', 'parseJournal', 'parseRegistry', 'product', 'read'];
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));

let failed = 0, passed = 0;
// In CI each failure is also a workflow annotation, readable from the public API without log access.
const ANNOTATE = !!process.env.GITHUB_ACTIONS;
function ok(cond, name) {
  if (cond) { passed++; return; }
  failed++; console.error('FAIL ' + name);
  if (ANNOTATE) console.log('::error title=FAIL::' + String(name).replace(/%/g, '%25').replace(/\r?\n/g, '%0A'));
}
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

const REGISTRY = JSON.stringify({
  about: 'test', statuses: { live: 'shipped', building: 'public home up' },
  products: [
    { slug: 'dawn', name: 'Dawn Studio', status: 'live', url: 'https://dawnstudio.app/', descEn: 'hub', descZh: '總部' },
    { slug: 'opencanon', name: 'OpenCanon', status: 'building', url: 'https://opencanon.dawnstudio.app/', descEn: 'A canon brain', descZh: '正史腦' }
  ]
});
const JOURNAL = '# Journal\n\n## 2026-11-29 — Older\ntext\n\n## 2026-11-30 — Newest thing\ntext\n## not a date — skip\n';

(async () => {
  // --- parser ---------------------------------------------------------------
  const v = C.parseJournal(JOURNAL);
  ok(v.count === 2, 'parser counts dated entries only');
  ok(v.latest.date === '2026-11-30' && v.latest.title === 'Newest thing', 'latest = max date, not first line');
  let threw = false; try { C.parseJournal('# nothing dated here'); } catch (e) { threw = /format changed/.test(e.message); }
  ok(threw, 'parser throws (never returns empty) when the source format changes');

  // --- registry parser (source #2) -----------------------------------------
  const rv = C.parseRegistry(REGISTRY);
  ok(rv.count === 2 && rv.statuses.building === 'public home up', 'registry parses products + status meanings');
  const own = C.product(rv, 'opencanon');
  ok(own && own.status === 'building' && own.descEn === 'A canon brain' && own.descZh === '正史腦', 'product(slug) returns that entry');
  ok(C.product(rv, 'missing') === null && C.product(null, 'opencanon') === null, 'product() returns null, never invents an entry');
  const regBad = {
    'not JSON': '<html>404</html>',
    'no products[]': JSON.stringify({ statuses: {} }),
    'empty products[]': JSON.stringify({ statuses: { live: 'x' }, products: [] }),
    'missing field': JSON.stringify({ statuses: { live: 'x' }, products: [{ slug: 'a', name: 'A', status: 'live', descEn: 'e' }] }),
    'unknown status': JSON.stringify({ statuses: { live: 'x' }, products: [{ slug: 'a', name: 'A', status: 'beta', descEn: 'e', descZh: 'z' }] }),
    'duplicate slug': JSON.stringify({ statuses: { live: 'x' }, products: [1, 2].map(() => ({ slug: 'a', name: 'A', status: 'live', descEn: 'e', descZh: 'z' })) })
  };
  for (const [name, body] of Object.entries(regBad)) {
    let t = false; try { C.parseRegistry(body); } catch (e) { t = /^registry:/.test(e.message); }
    ok(t, 'registry parser throws on format change — ' + name);
  }
  const rg = await C.read('registry', { fetch: async () => res(200, REGISTRY) });
  ok(rg.ok && rg.value.count === 2 && rg.url === 'https://dawnstudio.app/products.json', 'read("registry") ok shape, reads the published registry URL');
  for (const [name, opts] of Object.entries({
    'HTTP 404': { fetch: async () => res(404, 'not found') },
    'fetch throws': { fetch: async () => { throw new Error('offline'); } },
    'format changed': { fetch: async () => res(200, '{"moved":true}') },
    'timeout': { fetch: () => new Promise(() => {}), timeoutMs: 50 }
  })) {
    const r = await C.read('registry', opts);
    ok(r && r.ok === false && typeof r.error === 'string' && r.error.length > 0 && !('value' in r), 'read("registry") failure surfaces as ok:false — ' + name);
  }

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

  // --- the package: one client, three import paths, same contract --------------
  const pkg = JSON.parse(read('package.json'));
  ok(C.version === pkg.version && /^1\.\d+\.\d+$/.test(C.version), 'client version == package version, major 1 == /v1/ path');
  ok(pkg.private === true, 'package is never published to the npm registry by accident (installed from GitHub)');
  ok(!fs.existsSync(path.join(__dirname, 'canon.js')), 'no second copy of the client at the old root path');
  ok(/^\/canon\.js\s+\/v1\/canon\.js\s+301$/m.test(read('_redirects')), 'old /canon.js URL redirects to /v1/canon.js (old links keep working)');
  ok(EXPORTS.every(k => k in C) && Object.keys(C).every(k => EXPORTS.includes(k)), 'CommonJS exports exactly the v1 API');
  // classic <script>: no module, no window — must land on the global
  const box = { setTimeout, clearTimeout, Promise };
  vm.runInNewContext(read('v1/canon.js'), box);
  ok(box.OpenCanon && EXPORTS.every(k => k in box.OpenCanon), 'classic script sets globalThis.OpenCanon');
  const sr = await box.OpenCanon.read('registry', { fetch: async () => res(200, REGISTRY) });
  ok(sr.ok && box.OpenCanon.product(sr.value, 'opencanon').status === 'building', 'classic script read("registry") works');
  // ES module + the package's own exports map (require and import of 'opencanon')
  delete globalThis.OpenCanon; delete require.cache[require.resolve('./v1/canon.js')]; // the .mjs must load canon.js itself
  const esm = await import(pathToFileURL(path.join(__dirname, 'v1/canon.mjs')).href);
  ok(EXPORTS.every(k => k in esm) && esm.default && esm.version === C.version, 'ES module exports the v1 API');
  const er = await esm.read('registry', { fetch: async () => res(200, REGISTRY) });
  ok(er.ok && esm.product(er.value, 'opencanon').descEn === 'A canon brain', 'ES module read("registry") works');
  const ef = await esm.read('registry', { fetch: async () => { throw new Error('offline'); } });
  ok(ef.ok === false && !('value' in ef), 'ES module keeps the never-reject / never-invent contract');
  ok(/^import '\.\/canon\.js';$/m.test(read('v1/canon.mjs')) && !/function parse|fetchImpl/.test(read('v1/canon.mjs')), 'ES module wraps canon.js, holds no second copy of the logic');
  ok(typeof require('opencanon').read === 'function' && (await import('opencanon')).read === esm.read, 'package exports map resolves for require + import');

  // --- step 4: CLI + MCP read surfaces over the SAME client ----------------------
  const NO_COPY = /function parse(Journal|Registry)|fetchImpl|JSON\.parse\(text\)|##\\s\+/;
  ok(!NO_COPY.test(read('bin/opencanon.js')) && /require\('\.\.\/v1\/canon\.js'\)/.test(read('bin/opencanon.js')), 'CLI reads through v1/canon.js, holds no copy of the parsers');
  ok(!NO_COPY.test(read('surfaces/mcp.js')) && /require\('\.\.\/v1\/canon\.js'\)/.test(read('surfaces/mcp.js')), 'MCP surface reads through v1/canon.js, holds no copy of the parsers');
  ok(/^import M from '\.\.\/surfaces\/mcp\.js';$/m.test(read('functions/mcp.js')) && /M\.handle\(ctx\.request, ctx\.env\)/.test(read('functions/mcp.js')), 'Pages Function /mcp is a thin wrapper over surfaces/mcp.js');
  ok(pkg.bin && pkg.bin.opencanon === 'bin/opencanon.js' && /^#!\/usr\/bin\/env node/.test(read('bin/opencanon.js')), 'package.json bin → bin/opencanon.js (npx github:hectorchanht/opencanon)');
  ok(['v1/', 'bin/', 'surfaces/'].every(f => pkg.files.includes(f)), 'package files ship the client, the CLI and the surface it needs');
  ok((fs.statSync(path.join(__dirname, 'bin/opencanon.js')).mode & 0o111) !== 0, 'CLI is executable');

  // CLI exit codes: run the REAL binary in a child process; a preload stubs fetch per mode.
  const { spawnSync } = require('child_process');
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-cli-'));
  const stub = path.join(sdir, 'stub.js');
  fs.writeFileSync(stub, 'const R=' + JSON.stringify(REGISTRY) + ',J=' + JSON.stringify(JOURNAL) + ';\n' +
    'const res=(s,b)=>({ok:s>=200&&s<300,status:s,text:async()=>b});\n' +
    'globalThis.fetch=async u=>{const m=process.env.OC_STUB;' +
    'if(m==="throw")throw new Error("offline");if(m==="500")return res(500,"");if(m==="format")return res(200,"<html>moved</html>");' +
    'if(m==="hang")return new Promise(()=>{});return res(200,/products/.test(u)?R:J);};\n');
  const cli = (args, mode) => spawnSync(process.execPath, ['--require', stub, path.join(__dirname, 'bin/opencanon.js')].concat(args),
    { encoding: 'utf8', env: Object.assign({}, process.env, { OC_STUB: mode || 'ok', OPENCANON_TIMEOUT_MS: '300' }), timeout: 20000 });
  const cj = r => { try { return JSON.parse(r.stdout); } catch (e) { return null; } };
  let c = cli(['read', 'registry']);
  ok(c.status === 0 && cj(c) && cj(c).ok && cj(c).value.count === 2, 'CLI read registry → exit 0 + the value');
  c = cli(['read', 'journal']);
  ok(c.status === 0 && cj(c).value.latest.date === '2026-11-30', 'CLI read journal → exit 0 + latest entry');
  c = cli(['product', 'opencanon']);
  ok(c.status === 0 && cj(c).product.status === 'building' && cj(c).statusMeaning === 'public home up', 'CLI product <slug> → exit 0 + entry + status meaning');
  c = cli(['product', 'missing']);
  ok(c.status === 1 && cj(c).ok === false && !('product' in cj(c)) && /no entry/.test(c.stderr), 'CLI product <unknown> → exit 1, "no entry", nothing invented');
  for (const mode of ['throw', '500', 'format', 'hang']) {
    for (const args of [['read', 'registry'], ['read', 'journal'], ['product', 'opencanon']]) {
      c = cli(args, mode);
      ok(c.status === 1 && cj(c) && cj(c).ok === false && !('value' in cj(c)) && !('product' in cj(c)) && c.stderr.length > 0,
        'CLI ' + args.join(' ') + ' with source ' + mode + ' → exit 1 + explicit failure, no value');
    }
  }
  for (const args of [[], ['read'], ['read', 'nope'], ['frobnicate'], ['product', 'a', 'b']])
    ok(cli(args).status === 2, 'CLI usage error → exit 2: ' + (args.join(' ') || '(no args)'));
  ok(cli(['--version']).stdout.trim() === C.version, 'CLI --version == client version');
  c = cli(['sources']);
  ok(c.status === 0 && JSON.stringify(cj(c).map(s => s.url)) === JSON.stringify(Object.values(C.SOURCES).map(s => s.url)), 'CLI sources → exit 0 + the client\'s source URLs');
  ok(cli(['--help']).status === 0, 'CLI --help → exit 0');
  fs.rmSync(sdir, { recursive: true, force: true });

  // MCP: protocol + tools, through the real HTTP handler, with a stubbed source.
  const M = require('./surfaces/mcp.js');
  const stubFetch = mode => async u => {
    if (mode === 'throw') throw new Error('offline');
    if (mode === 'hang') return new Promise(() => {});
    return res(200, /products/.test(u) ? REGISTRY : JOURNAL);
  };
  const post = (body, mode) => M.handle(new Request('https://x/mcp', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), { CF_PAGES_COMMIT_SHA: 'abc' }, stubFetch(mode));
  const rpc = async (method, params, mode) => (await (await post({ jsonrpc: '2.0', id: 7, method, params }, mode)).json());
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  ok(init.result.protocolVersion === '2025-06-18' && init.result.serverInfo.name === 'opencanon' && init.result.serverInfo.version === C.version && init.result.capabilities.tools, 'MCP initialize → server info + tools capability');
  const tl = await rpc('tools/list');
  ok(JSON.stringify(tl.result.tools.map(t => t.name)) === '["read_source","get_product"]' && tl.result.tools.every(t => t.annotations.readOnlyHint && t.inputSchema.required.length === 1), 'MCP tools/list → read_source + get_product, read-only');
  ok(JSON.stringify(tl.result.tools[0].inputSchema.properties.id.enum) === JSON.stringify(Object.keys(C.SOURCES)), 'MCP read_source ids come from the client\'s SOURCES (no second list)');
  const call = (name, args, mode) => rpc('tools/call', { name, arguments: args }, mode).then(j => j.result);
  let t = await call('read_source', { id: 'registry' });
  ok(!t.isError && t.structuredContent.ok && t.structuredContent.value.count === 2 && JSON.parse(t.content[0].text).value.count === 2, 'MCP read_source registry → the value (text + structuredContent)');
  t = await call('get_product', { slug: 'opencanon' });
  ok(!t.isError && t.structuredContent.product.descZh === '正史腦' && t.structuredContent.statusMeaning === 'public home up', 'MCP get_product → the entry');
  t = await call('get_product', { slug: 'missing' });
  ok(t.isError && /no entry/.test(t.structuredContent.error) && !('product' in t.structuredContent), 'MCP get_product <unknown> → isError "no entry", nothing invented');
  t = await call('read_source', { id: 'nope' });
  ok(t.isError && /unknown source/.test(t.structuredContent.error), 'MCP read_source <unknown id> → isError');
  for (const mode of ['throw', 'hang']) {
    if (mode === 'hang') { // the client's own 8 s timeout; drive mcpOne directly with a short one
      const r = await M.mcpOne({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_source', arguments: { id: 'journal' } } }, { fetch: stubFetch('hang'), timeoutMs: 50 });
      ok(r.result.isError && /timed out/.test(r.result.structuredContent.error) && !('value' in r.result.structuredContent), 'MCP read_source with source timeout → isError, no value');
      continue;
    }
    for (const [n, a] of [['read_source', { id: 'registry' }], ['read_source', { id: 'journal' }], ['get_product', { slug: 'opencanon' }]]) {
      t = await call(n, a, mode);
      ok(t.isError && t.structuredContent.ok === false && t.structuredContent.error && !('value' in t.structuredContent) && !('product' in t.structuredContent), 'MCP ' + n + ' with source ' + mode + ' → isError + error, no value');
    }
  }
  ok((await rpc('tools/call', { name: 'write_thing', arguments: {} })).error.code === -32602, 'MCP unknown tool → -32602 (no write tools)');
  ok((await rpc('nope/method')).error.code === -32601, 'MCP unknown method → -32601');
  let h = await post('{oops');
  ok(h.status === 400 && (await h.json()).error.code === -32700, 'MCP bad JSON → 400 / -32700');
  h = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  ok(h.status === 202, 'MCP notification → 202, no body');
  h = await M.handle(new Request('https://x/mcp'), {});
  ok(h.status === 405 && /POST/.test(h.headers.get('allow')), 'MCP GET → 405 (no SSE stream), Allow: POST');
  h = await post({ jsonrpc: '2.0', id: 1, method: 'ping' });
  ok(h.headers.get('access-control-allow-origin') === '*' && h.headers.get('x-opencanon-version') === 'abc', 'MCP is CORS-open and names its deployed commit');
  const bt = await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }])).json();
  ok(Array.isArray(bt) && bt.length === 2 && bt[1].result.tools.length === 2, 'MCP batch → array of responses');

  // --- page wiring ----------------------------------------------------------
  const html = read('index.html');
  const i18n = JSON.parse(/const I18N=(\{.*?\});\n/.exec(html)[1]);
  const keys = [...html.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]);
  const used = new Set(keys.concat(['pLoading', 'pLive', 'pError', 'liveVal', 'liveMeta', 'liveErr',
    'regPill', 'regHero', 'regHeroErr', 'regVal', 'regMeta', 'regMissing', 'regErr', 'st_live', 'st_trial', 'st_building', 'st_gelled']));
  used.forEach(k => ok(i18n[k] && i18n[k].en && i18n[k].zh, 'i18n key has EN + 繁中: ' + k));
  for (const m of html.matchAll(/<(?:p|span|h2|li|a|button)\b[^>]*data-i18n="([^"]+)"[^>]*>([^<]*)</g))
    ok(m[2] === i18n[m[1]].en, 'static text matches EN (no stale copy): ' + m[1]);
  ok(html.indexOf('<script src="/v1/canon.js"></script>') !== -1 && html.indexOf('/v1/canon.js"') < html.indexOf('OpenCanon.read('), 'page loads the shared /v1/ client before it uses it');
  ok(/id="live-sk"/.test(html) && /prefers-reduced-motion/.test(html), 'loading skeleton present, reduced-motion respected');
  ok(/\[hidden\]\{display:none!important\}/.test(html), 'hidden beats .sk display:grid (skeleton disappears once live)');
  ok(/loadLive\(\);/.test(html), 'page reads the canon on load (no click needed)');
  ok(/OpenCanon\.read\("registry"\)/.test(html) && /\nloadReg\(\);/.test(html), 'page reads its status from the registry on load');
  ok(/id="reg-sk"/.test(html) && /id="reg-hero-sk"/.test(html) && /id="reg-retry"/.test(html), 'registry status has skeleton (card + hero) and a retry for unreachable');
  ok(/OpenCanon\.product\(REG\.value,SELF\)/.test(html) && /const SELF="opencanon"/.test(html), 'status comes from OpenCanon\'s own registry entry');
  const hero = /<span class="status"[^>]*>([\s\S]*?)<\/span><\/span>/.exec(html);
  ok(hero && !/Founding|first slice|Building|building/i.test(hero[1].replace(/<[^>]+>/g, '')), 'hero status is not hard-coded text');
  ok(!('status' in i18n), 'old hard-coded status string removed');
  ok(html.includes('https://github.com/hectorchanht/opencanon/blob/main/BRIEF.md'), 'STATUS links the founding brief');
  ok(fs.existsSync(path.join(__dirname, 'BRIEF.md')) && /Decision: OpenCanon/.test(read('BRIEF.md')), 'brief filed with the naming decision');
  ok(!/nothing is built or runnable yet/i.test(html), 'STATUS no longer claims nothing is built');
  ok(/npx github:hectorchanht\/opencanon/.test(i18n.statusBody.en) && /opencanon\.dawnstudio\.app\/mcp/.test(i18n.statusBody.en) && /shipped 2026-12-07/.test(i18n.r4.en), 'STATUS + roadmap name the CLI and the /mcp endpoint (step 4 shipped)');
  ok(!/CLI|MCP server,/.test(i18n.statusNot.en.split('.')[0]), 'STATUS no longer lists the CLI / MCP as not built');
  ok(/^4\. CLI and MCP[^\n]*\*\*shipped 2026-12-07\*\*/m.test(read('BRIEF.md')) && /^5\. Private sources/m.test(read('BRIEF.md')), 'BRIEF roadmap: step 4 shipped, step 5 next');
  ok(/<link rel="canonical" href="https:\/\/opencanon\.dawnstudio\.app\/">/.test(html) && /og:image/.test(html), 'canonical + media card intact');

  // --- live seam ------------------------------------------------------------
  if (process.argv.includes('--live')) {
    const r = await C.read('journal', { timeoutMs: 15000 });
    ok(r.ok, 'LIVE: canon source readable — ' + (r.error || ''));
    if (r.ok) {
      ok(r.value.count >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(r.value.latest.date), 'LIVE: journal parses to dated entries');
      console.log('live: ' + r.value.count + ' entries, latest ' + r.value.latest.date + ' — ' + r.value.latest.title);
    }
    const g = await C.read('registry', { timeoutMs: 15000 });
    ok(g.ok, 'LIVE: product registry readable — ' + (g.error || ''));
    if (g.ok) {
      const me = C.product(g.value, 'opencanon');
      ok(!!me, 'LIVE: registry has OpenCanon\'s own entry (the page needs it)');
      if (me) console.log('live: registry ' + g.value.count + ' products, opencanon = ' + me.status + ' (' + g.value.statuses[me.status] + ')');
    }

    // --- LIVE import seam: the PUBLISHED client actually loads and reads -------
    // --wait-deploy (CI): Pages deploys after the push, so poll up to 10 min for these bytes.
    const want = { js: md5(read('v1/canon.js')), mjs: md5(read('v1/canon.mjs')) };
    const get = async u => { const r = await fetch(u, { cache: 'no-store' }); return { r, body: Buffer.from(await r.arrayBuffer()) }; };
    let js, mjs;
    for (let i = 0, wait = process.argv.includes('--wait-deploy'); ; i++) {
      js = await get(PUBLIC + '/v1/canon.js?t=' + Date.now()); mjs = await get(PUBLIC + '/v1/canon.mjs?t=' + Date.now());
      if ((md5(js.body) === want.js && md5(mjs.body) === want.mjs) || !wait || i >= 40) break;
      console.log('waiting for deploy of this commit … (' + (i + 1) + ')'); await sleep(15000);
    }
    for (const [n, f] of [['canon.js', js], ['canon.mjs', mjs]]) {
      ok(f.r.status === 200, 'LIVE: /v1/' + n + ' served (HTTP ' + f.r.status + ')');
      ok(/javascript/.test(f.r.headers.get('content-type') || ''), 'LIVE: /v1/' + n + ' has a JavaScript content-type (module scripts refuse others): ' + f.r.headers.get('content-type'));
      ok(f.r.headers.get('access-control-allow-origin') === '*', 'LIVE: /v1/' + n + ' is CORS-open (another origin can import it)');
    }
    ok(md5(js.body) === want.js && md5(mjs.body) === want.mjs, 'LIVE: published client == this repo (md5 ' + md5(js.body) + ' / ' + md5(mjs.body) + ')');
    const lbox = { setTimeout, clearTimeout, Promise, fetch };
    try { vm.runInNewContext(js.body.toString('utf8'), lbox); } catch (e) { console.error(e); }
    const lr = lbox.OpenCanon ? await lbox.OpenCanon.read('registry', { timeoutMs: 15000 }) : { ok: false, error: 'did not load' };
    ok(lr.ok && !!lbox.OpenCanon.product(lr.value, 'opencanon'), 'LIVE: published /v1/canon.js loads as a script and read("registry") works — ' + (lr.error || ''));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-live-'));
    fs.writeFileSync(path.join(dir, 'canon.js'), js.body); fs.writeFileSync(path.join(dir, 'canon.mjs'), mjs.body);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
    delete globalThis.OpenCanon;
    let lm = null; try { lm = await import(pathToFileURL(path.join(dir, 'canon.mjs')).href); } catch (e) { console.error(e); }
    const mr = lm ? await lm.read('registry', { timeoutMs: 15000 }) : { ok: false, error: 'did not import' };
    ok(mr.ok && !!lm.product(mr.value, 'opencanon'), 'LIVE: published /v1/canon.mjs imports as an ES module and read("registry") works — ' + (mr.error || ''));
    fs.rmSync(dir, { recursive: true, force: true });
    const old = await fetch(PUBLIC + '/canon.js', { cache: 'no-store' });
    ok(old.ok && new URL(old.url).pathname === '/v1/canon.js', 'LIVE: old /canon.js lands on /v1/canon.js (' + old.url + ')');
    // --- LIVE MCP seam: the DEPLOYED /mcp endpoint lists its tools and answers a call ---
    // --wait-deploy: wait until /mcp names this commit (x-opencanon-version = CF_PAGES_COMMIT_SHA).
    const sha = process.env.GITHUB_SHA || '';
    const live = async body => {
      try {
        const r = await fetch(PUBLIC + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
        return { r, j: await r.json().catch(() => null) };
      } catch (e) { return { r: null, j: null, e }; }
    };
    let lt;
    for (let i = 0, wait = process.argv.includes('--wait-deploy') && sha; ; i++) {
      lt = await live({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const at = lt.r && lt.r.headers.get('x-opencanon-version');
      if (!wait || at === sha || i >= 40) break;
      console.log('waiting for /mcp to serve ' + sha.slice(0, 7) + ' (now ' + (at || 'none') + ') … (' + (i + 1) + ')'); await sleep(15000);
    }
    if (sha) ok(lt.r && lt.r.headers.get('x-opencanon-version') === sha, 'LIVE: /mcp serves this commit (' + (lt.r && lt.r.headers.get('x-opencanon-version')) + ')');
    ok(lt.r && lt.r.status === 200 && lt.j && JSON.stringify(lt.j.result.tools.map(x => x.name)) === '["read_source","get_product"]', 'LIVE: /mcp tools/list → read_source + get_product (HTTP ' + (lt.r && lt.r.status) + ')');
    const lp = await live({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_product', arguments: { slug: 'opencanon' } } });
    const lps = lp.j && lp.j.result && lp.j.result.structuredContent;
    ok(lps && lp.j.result.isError === false && lps.product.slug === 'opencanon' && lps.url === C.SOURCES.registry.url, 'LIVE: /mcp tools/call get_product opencanon → the live registry entry — ' + JSON.stringify(lps && (lps.error || lps.product.status)));
    const ls = await live({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_source', arguments: { id: 'journal' } } });
    const lss = ls.j && ls.j.result && ls.j.result.structuredContent;
    ok(lss && lss.ok && lss.value.count >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(lss.value.latest.date), 'LIVE: /mcp tools/call read_source journal → parsed journal — ' + JSON.stringify(lss && (lss.error || lss.value.latest)));
    const lm2 = await live({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_product', arguments: { slug: 'no-such-product-xyz' } } });
    ok(lm2.j && lm2.j.result.isError === true && /no entry/.test(lm2.j.result.structuredContent.error), 'LIVE: /mcp get_product <unknown> → isError "no entry" (never invented)');
    if (lp.j) console.log('live: /mcp get_product opencanon = ' + (lps && lps.product ? lps.product.status : lps && lps.error));

    // --- LIVE CLI seam: the binary reads the real source; exit 0 only when it did ---
    const lc = spawnSync(process.execPath, [path.join(__dirname, 'bin/opencanon.js'), 'product', 'opencanon'], { encoding: 'utf8', env: Object.assign({}, process.env, { OPENCANON_TIMEOUT_MS: '15000' }), timeout: 30000 });
    let lcj = null; try { lcj = JSON.parse(lc.stdout); } catch (e) {}
    ok(lc.status === 0 && lcj && lcj.product.slug === 'opencanon', 'LIVE: CLI product opencanon → exit 0 + live entry — ' + lc.stderr.trim());
    // npx from GitHub: exactly what a stranger types (no ref = the default branch). Not pinned with
    // #<full sha>: npm 10 then takes its git-clone path and fails ("GitFetcher requires an Arborist
    // constructor") although the package is fine. In CI the npm log must show the tarball of this commit.
    const ncache = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-npx-')); // fresh cache: never a stale install
    const nx = spawnSync('npm', ['exec', '--yes', '--package=github:hectorchanht/opencanon', '--', 'opencanon', 'read', 'registry'],
      { encoding: 'utf8', timeout: 180000, cwd: ncache, env: Object.assign({}, process.env, { npm_config_cache: ncache, npm_config_loglevel: 'http', OPENCANON_TIMEOUT_MS: '15000' }) });
    const nlog = nx.stderr || '';
    fs.rmSync(ncache, { recursive: true, force: true });
    let nxj = null; try { nxj = JSON.parse(nx.stdout); } catch (e) {}
    ok(nx.status === 0 && nxj && nxj.ok && !!C.product(nxj.value, 'opencanon'), 'LIVE: npx github:hectorchanht/opencanon read registry → exit 0 + live registry — ' + nlog.trim().split('\n').slice(-2).join(' | '));
    if (sha) ok(nlog.includes('codeload.github.com/hectorchanht/opencanon/tar.gz/' + sha), 'LIVE: npx github:hectorchanht/opencanon installed this commit (' + sha.slice(0, 7) + ')');

    // --- LIVE sibling seam: each consumer still reads through the shared client ---
    for (const c of CONSUMERS) {
      let h = ''; try { const r = await fetch(c.page, { cache: 'no-store' }); h = r.ok ? await r.text() : ''; } catch (e) {}
      ok(h.includes(c.uses), 'LIVE: ' + c.name + ' imports the shared client (' + c.uses + ')');
      ok(!/function parseRegistry|parseRegistry\s*[:=]\s*function/.test(h), 'LIVE: ' + c.name + ' carries no copy of the client');
    }
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
