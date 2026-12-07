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
const EXPORTS = ['version', 'SOURCES', 'PARSERS', 'parseJournal', 'parseRegistry', 'parseLedger', 'parseInbox', 'inboxEntry', 'ledgerIndex', 'product', 'read'];
// Step 5 fixture: a fake event ledger (shape of a private JSONL ledger; no real private content in this repo).
const LEDGER = '{"ts":"2026-11-19T16:00:00-07:00","rule_id":"r-one","event":"stated","note":"fixture"}\n\n' +
  '{"ts":"2026-11-21T09:00:00+08:00","rule_id":"r-two","event":"verified","note":"fixture"}\n{"ts":"2026-11-20T00:00:00Z","rule_id":"r-one","event":"verified"}\n';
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
  const cli = (args, mode, cliEnv) => spawnSync(process.execPath, ['--require', stub, path.join(__dirname, 'bin/opencanon.js')].concat(args),
    { encoding: 'utf8', env: Object.assign({}, process.env, { OC_STUB: mode || 'ok', OPENCANON_TIMEOUT_MS: '300', OPENCANON_CONFIG: path.join(sdir, 'none.json') }, cliEnv || {}), timeout: 20000 });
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

  // --- step 5: private sources on the owner's machine (read-only, offline) -------------
  // The ledger parser (one client, one parser per format)
  const lv = C.parseLedger(LEDGER);
  ok(lv.count === 3 && lv.rules === 2 && lv.events.verified === 2 && lv.latest.rule_id === 'r-two' && lv.latest.ts === '2026-11-21T09:00:00+08:00', 'ledger parser: count, distinct rules, events, latest = max ts (not last line)');
  ok(!JSON.stringify(lv).includes('fixture'), 'ledger parser returns no free-text fields (notes stay in the file)');
  for (const [name, body] of Object.entries({ 'not JSON': '{"ts":"2026-11-19","rule_id":"a","event":"x"}\n<html>', 'missing field': '{"ts":"2026-11-19","event":"x"}', 'bad ts': '{"ts":"soon","rule_id":"a","event":"x"}', 'empty': '\n\n' })) {
    let t = false; try { C.parseLedger(body); } catch (e) { t = /^ledger:/.test(e.message); }
    ok(t, 'ledger parser throws on format change — ' + name);
  }
  ok(Object.keys(C.PARSERS).sort().join() === 'inbox,journal,ledger,registry' && C.PARSERS.journal === C.parseJournal, 'PARSERS names every format the client parses');
  ok(Object.values(C.SOURCES).every(s => s.kind !== 'file' && /^https:\/\//.test(s.url)), 'public SOURCES hold no private (file) source');
  // read() of a file source: offline, never rejects, never invents
  const pdir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-private-'));
  const pfile = path.join(pdir, 'ledger.jsonl'); fs.writeFileSync(pfile, LEDGER);
  const psrc = (p, format) => ({ led: { id: 'led', kind: 'file', path: p, url: 'file://' + p, format: format || 'ledger' } });
  const rf = p => fs.promises.readFile(p, 'utf8');
  const noNet = () => { throw new Error('network used'); };
  let pr = await C.read('led', { sources: psrc(pfile), readFile: rf, fetch: noNet });
  ok(pr.ok && pr.private === true && pr.value.count === 3 && pr.url === 'file://' + pfile, 'read(private id) → parsed value from the local file, marked private, no network');
  fs.writeFileSync(path.join(pdir, 'bad.jsonl'), '<html>moved</html>');
  fs.mkdirSync(path.join(pdir, 'adir'));
  for (const [name, o] of Object.entries({
    'file missing': { sources: psrc(path.join(pdir, 'gone.jsonl')), readFile: rf },
    'unreadable (a directory)': { sources: psrc(path.join(pdir, 'adir')), readFile: rf },
    'format changed': { sources: psrc(path.join(pdir, 'bad.jsonl')), readFile: rf },
    'unknown format': { sources: psrc(pfile, 'yaml'), readFile: rf },
    'no file reader (browser / public /mcp)': { sources: psrc(pfile) },
    'reader hangs': { sources: psrc(pfile), readFile: () => new Promise(() => {}), timeoutMs: 50 }
  })) {
    const r = await C.read('led', o);
    ok(r && r.ok === false && typeof r.error === 'string' && r.error.length > 0 && !('value' in r), 'read(private) failure surfaces as ok:false — ' + name + ' (' + (r && r.error) + ')');
  }
  ok((await C.read('led')).ok === false && (await C.read('constructor')).error === 'unknown source', 'private id without its local opts is unknown; prototype keys are not sources');
  const shadow = await C.read('registry', { sources: { registry: { id: 'registry', kind: 'file', path: pfile, format: 'ledger' } }, readFile: rf, fetch: async () => res(200, REGISTRY) });
  ok(shadow.ok && shadow.value.count === 2 && !shadow.private, 'a private source can never shadow a public id');

  // the local config: where the private list lives, and every way it can be wrong
  const L = require('./surfaces/local.js');
  ok(L.configPath({ HOME: '/h' }) === '/h/.config/opencanon/sources.json' && L.configPath({ HOME: '/h', XDG_CONFIG_HOME: '/x' }) === '/x/opencanon/sources.json' && L.configPath({ HOME: '/h', OPENCANON_CONFIG: '~/oc.json' }) === '/h/oc.json', 'config path: OPENCANON_CONFIG > XDG_CONFIG_HOME > ~/.config/opencanon/sources.json');
  const cfg = path.join(pdir, 'sources.json');
  fs.writeFileSync(cfg, JSON.stringify({ sources: { 'dawn-ledger': { path: 'ledger.jsonl', format: 'ledger', owner: 'fixture' } } }));
  let lc5 = L.loadLocal({ HOME: pdir, OPENCANON_CONFIG: cfg });
  ok(!lc5.error && lc5.sources['dawn-ledger'].path === pfile && lc5.sources['dawn-ledger'].kind === 'file', 'config loads; a relative path resolves against the config file');
  ok(!L.loadLocal({ HOME: pdir, OPENCANON_CONFIG: path.join(pdir, 'none.json') }).error, 'no config file = no private sources (not an error)');
  for (const [name, body] of Object.entries({
    'not JSON': '{oops', 'no sources': '{}', 'public id collision': JSON.stringify({ sources: { journal: { path: 'x', format: 'journal' } } }),
    'unknown format': JSON.stringify({ sources: { a: { path: 'x', format: 'yaml' } } }), 'no path': JSON.stringify({ sources: { a: { format: 'ledger' } } }),
    'bad id': JSON.stringify({ sources: { 'A B': { path: 'x', format: 'ledger' } } })
  })) {
    const f = path.join(pdir, 'c.json'); fs.writeFileSync(f, body);
    const r = L.loadLocal({ HOME: pdir, OPENCANON_CONFIG: f });
    ok(r.error && Object.keys(r.sources).length === 0, 'broken config is an error, never a silently partial list — ' + name);
  }

  // CLI: the real binary reads the private source through the fixture config — with the network stubbed to throw
  const penv = { OPENCANON_CONFIG: cfg };
  c = cli(['read', 'dawn-ledger'], 'throw', penv);
  ok(c.status === 0 && cj(c).ok && cj(c).private === true && cj(c).value.count === 3, 'CLI read <private id> → exit 0 + value, offline (fetch throws)');
  c = cli(['sources'], 'ok', penv);
  ok(c.status === 0 && cj(c).some(s => s.id === 'dawn-ledger' && s.private === true) && cj(c).filter(s => !s.private).length === Object.keys(C.SOURCES).length, 'CLI sources lists public + this machine\'s private sources, marked');
  fs.renameSync(pfile, pfile + '.moved');
  c = cli(['read', 'dawn-ledger'], 'ok', penv);
  ok(c.status === 1 && cj(c).ok === false && !('value' in cj(c)) && /ENOENT/.test(c.stderr), 'CLI read <private id>, file missing → exit 1 + error');
  fs.renameSync(pfile + '.moved', pfile);
  fs.writeFileSync(path.join(pdir, 'broken.json'), '{oops');
  c = cli(['read', 'dawn-ledger'], 'ok', { OPENCANON_CONFIG: path.join(pdir, 'broken.json') });
  ok(c.status === 1 && /not JSON/.test(c.stderr), 'CLI read with a broken private config → exit 1 + the config error (not a silent "unknown")');
  ok(cli(['read', 'dawn-ledger']).status === 2, 'CLI without the private config: the private id is unknown (exit 2)');

  // local stdio MCP: the real binary, `opencanon mcp`, newline-delimited JSON-RPC
  const stdio = (msgs, env) => {
    const r = spawnSync(process.execPath, ['--require', stub, path.join(__dirname, 'bin/opencanon.js'), 'mcp'],
      { input: msgs.map(m => typeof m === 'string' ? m : JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 20000,
        env: Object.assign({}, process.env, { OC_STUB: 'throw', OPENCANON_TIMEOUT_MS: '300', OPENCANON_CONFIG: path.join(sdir, 'none.json') }, env || {}) });
    return { status: r.status, stderr: r.stderr, out: r.stdout.split('\n').filter(Boolean).map(x => JSON.parse(x)) };
  };
  const callP = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  let sm = stdio([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' }, callP(3, 'read_source', { id: 'dawn-ledger' }), callP(4, 'read_source', { id: 'registry' }), '{oops'], penv);
  const byId = id => sm.out.find(x => x.id === id);
  ok(sm.status === 0 && byId(1).result.serverInfo.name === 'opencanon' && /local/.test(byId(1).result.serverInfo.title), 'stdio MCP initialize → local server info, exits 0 on stdin end');
  ok(sm.out.length === 5 && sm.out[4].error.code === -32700, 'stdio MCP: no reply to a notification; bad JSON → -32700');
  ok(JSON.stringify(byId(2).result.tools[0].inputSchema.properties.id.enum) === JSON.stringify(Object.keys(C.SOURCES).concat('dawn-ledger')), 'stdio MCP tools/list → read_source ids = public + private');
  ok(byId(3).result.isError === false && byId(3).result.structuredContent.private === true && byId(3).result.structuredContent.value.count === 3, 'stdio MCP read_source <private id> → the value, offline (fetch throws)');
  ok(byId(4).result.isError === true && /offline/.test(byId(4).result.structuredContent.error), 'stdio MCP: a public read with no network → isError (never a stale value)');
  fs.renameSync(pfile, pfile + '.moved');
  sm = stdio([callP(5, 'read_source', { id: 'dawn-ledger' })], penv);
  ok(byId(5).result.isError === true && /ENOENT/.test(byId(5).result.structuredContent.error) && !('value' in byId(5).result.structuredContent), 'stdio MCP read_source <private id>, file missing → isError + error');
  fs.renameSync(pfile + '.moved', pfile);

  // the public /mcp can neither list nor read a private source — even with the private config in its env
  const prevCfg = process.env.OPENCANON_CONFIG; process.env.OPENCANON_CONFIG = cfg;
  const ptl = await rpc('tools/list');
  ok(!JSON.stringify(ptl.result).includes('dawn-ledger') && JSON.stringify(ptl.result.tools[0].inputSchema.properties.id.enum) === JSON.stringify(Object.keys(C.SOURCES)), 'public /mcp tools/list never names a private id');
  t = await call('read_source', { id: 'dawn-ledger' });
  ok(t.isError && /unknown source/.test(t.structuredContent.error) && !('value' in t.structuredContent), 'public /mcp read_source <private id> → isError "unknown source"');
  t = (await M.mcpOne(callP(9, 'read_source', { id: 'registry' }), { sources: psrc(pfile), fetch: stubFetch() })).result; // even handed a source, no reader = no read
  ok(!t.isError, 'mcpOne without a file reader still reads public sources');
  t = (await M.mcpOne(callP(9, 'read_source', { id: 'led' }), { sources: psrc(pfile) })).result;
  ok(t.isError && /owner's machine/.test(t.structuredContent.error), 'without a file reader a private source cannot be read at all');
  if (prevCfg === undefined) delete process.env.OPENCANON_CONFIG; else process.env.OPENCANON_CONFIG = prevCfg;
  const NOFS = /require\(['"](fs|node:fs|\.\/local\.js|\.\.\/surfaces\/local\.js)['"]\)|from ['"](fs|node:fs)/;
  ok(!NOFS.test(read('surfaces/mcp.js')) && !NOFS.test(read('functions/mcp.js')) && !NOFS.test(read('v1/canon.js')), 'the public /mcp path and the client never load fs or the local config (boundary)');
  ok(/require\('\.\.\/surfaces\/local\.js'\)/.test(read('bin/opencanon.js')) && !/function parse|JSON\.parse\(text\)/.test(read('surfaces/local.js')), 'only the local CLI loads private sources; local.js holds no parser');
  ok(!fs.readdirSync(__dirname).some(f => /^sources\.json$/.test(f)), 'no private source list committed in the repo');
  // --- step 6: the one gated write (capture → distill → enrich → dedupe → gate), local only ---------
  // inbox parser (one client, one parser per format)
  const H1 = 'sha256:' + 'a'.repeat(64), H2 = 'sha256:' + 'b'.repeat(64);
  const INBOX = JSON.stringify({ at: '2026-12-07T09:00:00Z', hash: H1, text: 'fixture one', tags: ['x'] }) + '\n\n' +
    JSON.stringify({ at: '2026-12-06T09:00:00Z', hash: H2, text: 'fixture two', tags: ['x', 'y'] }) + '\n';
  const iv = C.parseInbox(INBOX);
  ok(iv.count === 2 && iv.hashes.join() === H1 + ',' + H2 && iv.tags.x === 2 && iv.latest.hash === H1, 'inbox parser: count, hashes, tags, latest = max at (not last line)');
  ok(!JSON.stringify(iv).includes('fixture'), 'inbox parser returns no captured text (it stays in the file)');
  ok(C.parseInbox('').count === 0 && C.parseInbox('\n\n').latest === null, 'inbox parser: an empty inbox is valid (count 0), not a format change');
  for (const [name, body] of Object.entries({
    'not JSON': INBOX + '<html>', 'no hash': JSON.stringify({ at: '2026-12-07', text: 'a' }), 'bad hash': JSON.stringify({ at: '2026-12-07', hash: 'md5:1', text: 'a' }),
    'bad at': JSON.stringify({ at: 'soon', hash: H1, text: 'a' }), 'no text': JSON.stringify({ at: '2026-12-07', hash: H1 }),
    'repeated hash (dedupe broken)': INBOX + JSON.stringify({ at: '2026-12-08T00:00:00Z', hash: H1, text: 'again' })
  })) {
    let t6 = false; try { C.parseInbox(body); } catch (e) { t6 = /^inbox:/.test(e.message); }
    ok(t6, 'inbox parser throws on format change — ' + name);
  }

  // distill + enrich + dedupe key: deterministic, visible, case/space-blind for dedupe
  const W = require('./surfaces/write.js');
  ok(W.distill('  a  \r\n\r\n\r\n\r\nb\t \n') === 'a\n\nb', 'distill: CRLF → LF, trailing spaces cut, blank runs collapsed, trimmed');
  for (const [name, raw] of Object.entries({ 'empty': '  \n\t', 'not text': undefined, 'too long': 'x'.repeat(W.MAX_CHARS + 1) })) {
    let t6 = false; try { W.distill(raw); } catch (e) { t6 = true; }
    ok(t6, 'distill refuses — ' + name);
  }
  ok(W.dedupeKey('Hello  World') === W.dedupeKey('hello world') && W.dedupeKey('hello world') !== W.dedupeKey('world hello'), 'dedupe key: same words in order = same capture, case/spacing ignored');
  const en = W.enrich('Read #Canon later https://a.example/x #canon and #墨\nsecond line');
  ok(en.title === 'Read #Canon later https://a.example/x #canon and #墨' && en.tags.join() === 'canon,墨' && en.urls.join() === 'https://a.example/x' && en.via === 'opencanon-cli' && /^sha256:[0-9a-f]{64}$/.test(en.hash), 'enrich: title = first line, tags (deduped, lower-case, CJK), urls, hash, via');
  ok(W.enrich('y'.repeat(200)).title.length === 80, 'enrich: a long first line is cut to 80 chars');

  // the capture target in the local config
  const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-write-'));
  const wcfg = path.join(wdir, 'sources.json'), inbox = path.join(wdir, 'box', 'inbox.jsonl');
  fs.mkdirSync(path.join(wdir, 'repo', '.git'), { recursive: true });
  fs.writeFileSync(path.join(wdir, 'ledger.jsonl'), LEDGER);
  fs.writeFileSync(wcfg, JSON.stringify({ sources: {
    inbox: { path: 'box/inbox.jsonl', format: 'inbox', capture: true, owner: 'fixture' },
    'ro-inbox': { path: 'box/inbox.jsonl', format: 'inbox' },
    'dawn-ledger': { path: 'ledger.jsonl', format: 'ledger' },
    'in-repo': { path: 'repo/inbox.jsonl', format: 'inbox', capture: true } } }));
  ok(L.loadLocal({ HOME: wdir, OPENCANON_CONFIG: wcfg }).sources.inbox.capture === true && L.loadLocal({ HOME: wdir, OPENCANON_CONFIG: wcfg }).sources['dawn-ledger'].capture === false, 'config: "capture": true marks the target; every other source is read-only');
  for (const [name, body] of Object.entries({
    'capture on a ledger': JSON.stringify({ sources: { a: { path: 'x', format: 'ledger', capture: true } } }),
    'capture not a boolean': JSON.stringify({ sources: { a: { path: 'x', format: 'inbox', capture: 'yes' } } })
  })) {
    const f = path.join(wdir, 'bad.json'); fs.writeFileSync(f, body);
    const r = L.loadLocal({ HOME: wdir, OPENCANON_CONFIG: f });
    ok(r.error && Object.keys(r.sources).length === 0, 'broken capture config is an error — ' + name);
  }

  // end to end through the REAL binary, offline (fetch stubbed to throw)
  const wenv = { OPENCANON_CONFIG: wcfg };
  const cap = (args, input) => input === undefined ? cli(['capture'].concat(args), 'throw', wenv)
    : spawnSync(process.execPath, ['--require', stub, path.join(__dirname, 'bin/opencanon.js'), 'capture'].concat(args),
      { input, encoding: 'utf8', timeout: 20000, env: Object.assign({}, process.env, { OC_STUB: 'throw', OPENCANON_TIMEOUT_MS: '300' }, wenv) });
  const lines = () => fs.existsSync(inbox) ? fs.readFileSync(inbox, 'utf8').split('\n').filter(Boolean) : [];
  const TXT = 'Gate first, then write #opencanon https://opencanon.dawnstudio.app/';
  c = cap(['inbox', TXT]);
  const prop = cj(c);
  ok(c.status === 0 && prop.ok && prop.verdict === 'new' && prop.applied === false && /^[0-9a-f]{16}$/.test(prop.approve) && /^\+ /.test(prop.diff) && prop.entry.tags.join() === 'opencanon', 'capture (dry run) → exit 0 + the proposal: enriched entry, diff, approval token');
  ok(!fs.existsSync(inbox), 'dry run writes nothing (the inbox does not even exist yet)');
  c = cap(['inbox', '--apply', 'deadbeefdeadbeef', TXT]);
  ok(c.status === 1 && cj(c).ok === false && /gate: approval/.test(c.stderr) && !fs.existsSync(inbox), 'gate refuses a wrong approval → exit 1, nothing written');
  c = cap(['inbox', '--apply', prop.approve, TXT + ' (edited)']);
  ok(c.status === 1 && !fs.existsSync(inbox), 'gate refuses an approval for different text → exit 1, nothing written');
  ok(cap(['inbox', '--apply']).status === 2 && cap(['inbox', '--apply', prop.approve]).status === 2 && cap(['inbox']).status === 2, 'capture usage errors (no token / no text) → exit 2');
  c = cap(['inbox', '--apply', prop.approve, TXT]);
  ok(c.status === 0 && cj(c).applied === true && lines().length === 1 && JSON.parse(lines()[0]).hash === prop.entry.hash && !isNaN(Date.parse(JSON.parse(lines()[0]).at)), 'capture --apply <token> → exit 0, one line appended, stamped');
  ok((fs.statSync(inbox).mode & 0o077) === 0, 'the inbox is created owner-only (0600)');
  const once = md5(fs.readFileSync(inbox));
  c = cap(['inbox', '--apply', prop.approve, TXT]);
  ok(c.status === 0 && cj(c).verdict === 'duplicate' && cj(c).applied === false && md5(fs.readFileSync(inbox)) === once, 'same capture applied twice = one entry (duplicate, file unchanged)');
  c = cap(['inbox', '  GATE first,   then write #opencanon https://opencanon.dawnstudio.app/ ']);
  ok(c.status === 0 && cj(c).verdict === 'duplicate' && !('approve' in cj(c)), 'case/spacing variant of a held capture → duplicate, no token offered');
  c = cap(['inbox', '-'], 'piped #note\r\n');
  const p2 = cj(c);
  ok(c.status === 0 && p2.verdict === 'new' && p2.entry.text === 'piped #note', 'capture - reads the raw item from stdin');
  const p3 = cj(cap(['inbox', 'a third item']));
  ok(cap(['inbox', '--apply', p2.approve, '-'], 'piped #note\r\n').status === 0 && lines().length === 2, 'stdin capture applies with its token');
  c = cap(['inbox', '--apply', p3.approve, 'a third item']);
  ok(c.status === 1 && /changed since/.test(c.stderr) && lines().length === 2, 'a token is stale once the inbox changed underneath it → exit 1, nothing written');
  c = cli(['read', 'inbox'], 'throw', wenv);
  ok(c.status === 0 && cj(c).value.count === 2 && cj(c).value.tags.note === 1 && !c.stdout.includes('Gate first'), 'read <inbox> → counts + ids through the one client, never the captured text');
  // every refusal exits 1 and writes nothing
  const before = md5(fs.readFileSync(inbox));
  for (const [name, args, re] of [
    ['public source', ['journal', 'x'], /public source/],
    ['read-only private source (a canon ledger)', ['dawn-ledger', 'x'], /read-only/],
    ['inbox without "capture": true', ['ro-inbox', 'x'], /read-only/],
    ['unknown target', ['nope', 'x'], /no capture target/],
    ['target inside a git repository', ['in-repo', 'x'], /inside the git repository/],
    ['empty capture', ['inbox', '   '], /nothing to capture/],
    ['too long', ['inbox', 'z'.repeat(W.MAX_CHARS + 1)], /too long/]
  ]) {
    c = cap(args);
    ok(c.status === 1 && cj(c) && cj(c).ok === false && re.test(c.stderr), 'capture refused → exit 1 — ' + name + ' (' + c.stderr.trim() + ')');
  }
  ok(!fs.existsSync(path.join(wdir, 'repo', 'inbox.jsonl')) && md5(fs.readFileSync(inbox)) === before && md5(fs.readFileSync(path.join(wdir, 'ledger.jsonl'))) === md5(LEDGER), 'no refusal wrote anything (inbox, ledger, repo untouched)');
  fs.appendFileSync(inbox, '<html>moved</html>\n');
  c = cap(['inbox', 'after the break']);
  ok(c.status === 1 && /cannot read the inbox/.test(c.stderr), 'broken inbox → exit 1 (never treated as empty)');
  c = cli(['capture', 'inbox', 'x'], 'throw', { OPENCANON_CONFIG: path.join(pdir, 'broken.json') });
  ok(c.status === 1 && /not JSON/.test(c.stderr), 'capture with a broken config → exit 1 + the config error');

  // the boundary: only the CLI loads the write surface; no MCP server has a write tool
  ok(/require\('\.\.\/v1\/canon\.js'\)/.test(read('surfaces/write.js')) && !/function parse|JSON\.parse\(/.test(read('surfaces/write.js')), 'write surface dedupes through v1/canon.js, holds no parser');
  const code = f => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // comments may name write.js; code may not load it
  ok(/require\('\.\.\/surfaces\/write\.js'\)/.test(read('bin/opencanon.js')) && /require\('\.\/write\.js'\)/.test(read('surfaces/local.js')) && !/write\.js/.test(['surfaces/mcp.js', 'functions/mcp.js', 'v1/canon.js'].map(code).join('\n')), 'write.js is loaded by the CLI and the local stdio server only (never the public /mcp path, never the client)');
  ok(/W\.propose\(/.test(code('surfaces/local.js')) && !/W\.capture|\.capture\(|writeLine|--apply/.test(code('surfaces/local.js')) && !/W\.|capture\(|writeLine/.test(code('surfaces/mcp.js')), 'the local stdio server calls propose() only — capture() (the write) is reachable from the CLI alone');
  ok(!/writeFile|appendFile|openSync|require\(/.test(code('v1/canon.js')), 'the client v1/canon.js never writes');
  sm = stdio([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, callP(2, 'capture', { target: 'inbox', text: 'x' }), callP(3, 'read_source', { id: 'inbox' })], wenv);
  ok(JSON.stringify(byId(1).result.tools.map(x => x.name)) === '["read_source","get_product","propose_capture"]' && byId(1).result.tools.every(x => x.annotations.readOnlyHint && !x.annotations.destructiveHint), 'local stdio MCP with a capture target: read tools + propose_capture, all read-only (no write tool)');
  ok(byId(2).error && byId(2).error.code === -32602 && lines().length === 3, 'local stdio MCP: a write call is "Unknown tool" and writes nothing');
  ok(byId(3).result.isError === true, 'local stdio MCP read_source <broken inbox> → isError (never a partial value)');
  t = await rpc('tools/call', { name: 'capture', arguments: { target: 'inbox', text: 'x' } });
  ok(t.error && t.error.code === -32602, 'public /mcp: a write call is "Unknown tool"');

  // --- step 7: agent proposes, owner applies (propose_capture on the local stdio MCP only) ----------
  const zdir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-propose-'));
  const zcfg = path.join(zdir, 'sources.json'), zbox = path.join(zdir, 'box', 'inbox.jsonl'), zro = path.join(zdir, 'ro.json');
  fs.writeFileSync(zcfg, JSON.stringify({ sources: {
    inbox: { path: 'box/inbox.jsonl', format: 'inbox', capture: true },
    'ro-inbox': { path: 'box/inbox.jsonl', format: 'inbox' } } }));
  fs.writeFileSync(zro, JSON.stringify({ sources: { 'ro-inbox': { path: 'box/inbox.jsonl', format: 'inbox' } } }));
  const zenv = { OPENCANON_CONFIG: zcfg };
  const zmd5 = () => fs.existsSync(zbox) ? md5(fs.readFileSync(zbox)) : 'absent';
  // no capture target (none / read-only only / broken config) → no propose tool, and calling it is "Unknown tool"
  for (const [name, env] of [['no config', {}], ['read-only inbox only', { OPENCANON_CONFIG: zro }], ['broken config', { OPENCANON_CONFIG: path.join(pdir, 'broken.json') }]]) {
    sm = stdio([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, callP(2, 'propose_capture', { target: 'inbox', text: 'x' })], env);
    ok(!byId(1).result.tools.some(x => x.name === 'propose_capture') && byId(2).error && byId(2).error.code === -32602, 'stdio MCP without a capture target lists no propose_capture; calling it → -32602 — ' + name);
  }
  ok(zmd5() === 'absent', 'no propose call without a target wrote anything');
  ok(JSON.stringify(M.TOOLS) === JSON.stringify(M.tools()) && !M.tools(['a']).some(x => x.name === 'propose_capture') && M.tools([], ['inbox']).some(x => x.name === 'propose_capture'), 'tools(): propose_capture only when capture ids are passed (the public list never passes them)');
  // with a target: listed, read-only annotated, the target enum = the capture ids only
  const QT = "Agent's note:\n  keep the gate #opencanon https://opencanon.dawnstudio.app/";
  sm = stdio([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    callP(3, 'propose_capture', { target: 'inbox', text: QT }), callP(4, 'propose_capture', { target: 'inbox', text: QT })], zenv);
  const zpt = byId(2).result.tools.find(x => x.name === 'propose_capture');
  ok(zpt && zpt.annotations.readOnlyHint === true && zpt.annotations.destructiveHint === false && JSON.stringify(zpt.inputSchema.properties.target.enum) === '["inbox"]' && JSON.stringify(zpt.inputSchema.required) === '["target","text"]', 'stdio MCP tools/list → propose_capture: readOnlyHint, target enum = capture targets only');
  ok(/propose_capture/.test(byId(1).result.instructions) && /no approval token/.test(byId(1).result.instructions), 'local initialize instructions tell the agent it gets no token and must hand the owner the line');
  const zpr = byId(3).result, ps = zpr.structuredContent;
  ok(zpr.isError === false && ps.ok && ps.verdict === 'new' && ps.applied === false && /^\+ /.test(ps.diff) && ps.entry.tags.join() === 'opencanon' && /^opencanon capture inbox '/.test(ps.owner), 'propose_capture → { verdict:new, applied:false, entry, diff, owner } (isError false)');
  ok(!('approve' in ps) && !('next' in ps) && !('line' in ps) && JSON.stringify(byId(4).result) === JSON.stringify(zpr), 'propose_capture result carries no approval token; the same call twice gives the same proposal');
  ok(zmd5() === 'absent', 'propose_capture called twice wrote nothing (the inbox does not even exist)');
  // the owner line, run as-is by a POSIX shell → the CLI shows the same proposal WITH the token; the agent's output never contained it
  const ownerRun = (line, extra) => spawnSync('/bin/sh', ['-c', line.replace(/^opencanon /, '"$OC_NODE" --require "$OC_REQ" "$OC_BIN" ') + (extra || '')],
    { encoding: 'utf8', timeout: 20000, env: Object.assign({}, process.env, { OC_NODE: process.execPath, OC_REQ: stub, OC_BIN: path.join(__dirname, 'bin/opencanon.js'), OC_STUB: 'throw', OPENCANON_TIMEOUT_MS: '300' }, zenv) });
  c = ownerRun(ps.owner);
  const od = cj(c);
  ok(c.status === 0 && od && od.entry.hash === ps.entry.hash && od.entry.text === ps.entry.text && od.diff === ps.diff && /^[0-9a-f]{16}$/.test(od.approve), 'the owner line (shell-quoted: quote + newline) → the CLI shows the identical diff plus the approval token');
  ok(!sm.out.map(x => JSON.stringify(x)).join('\n').includes(od.approve), 'the token never appears anywhere in the agent\'s stdio MCP output');
  ok(zmd5() === 'absent', 'the owner\'s dry run wrote nothing');
  c = ownerRun(ps.owner.replace(/^opencanon capture inbox /, 'opencanon capture inbox --apply ' + od.approve + ' '));
  ok(c.status === 0 && cj(c).applied === true && fs.readFileSync(zbox, 'utf8').split('\n').filter(Boolean).length === 1 && JSON.parse(fs.readFileSync(zbox, 'utf8')).hash === ps.entry.hash, 'owner applies with --apply <token> → exactly the proposed entry lands (one line)');
  const zonce = zmd5();
  // after the apply: the same proposal is a duplicate (no owner line), and nothing more is written
  sm = stdio([callP(5, 'propose_capture', { target: 'inbox', text: '  ' + QT.toUpperCase() + '  ' })], zenv);
  ok(byId(5).result.isError === false && byId(5).result.structuredContent.verdict === 'duplicate' && !('owner' in byId(5).result.structuredContent) && !('diff' in byId(5).result.structuredContent) && zmd5() === zonce, 'propose_capture of a held item → verdict duplicate, no owner line, file unchanged');
  // every failure path is isError, writes nothing
  const zbad = [['read-only target', { target: 'ro-inbox', text: 'x' }, /read-only/], ['public source', { target: 'journal', text: 'x' }, /public source/],
    ['unknown target', { target: 'nope', text: 'x' }, /no capture target/], ['empty text', { target: 'inbox', text: '  \n ' }, /nothing to capture/],
    ['missing text', { target: 'inbox' }, /nothing to capture/], ['too long', { target: 'inbox', text: 'z'.repeat(W.MAX_CHARS + 1) }, /too long/]];
  sm = stdio(zbad.map((b, i) => callP(10 + i, 'propose_capture', b[1])), zenv);
  zbad.forEach((b, i) => { const r = byId(10 + i).result; ok(r.isError === true && r.structuredContent.ok === false && b[2].test(r.structuredContent.error) && !('approve' in r.structuredContent), 'propose_capture refused → isError — ' + b[0] + ' (' + r.structuredContent.error + ')'); });
  fs.appendFileSync(zbox, '<html>moved</html>\n');
  const zbroken = zmd5();
  sm = stdio([callP(20, 'propose_capture', { target: 'inbox', text: 'after the break' })], zenv);
  ok(byId(20).result.isError === true && /cannot read the inbox/.test(byId(20).result.structuredContent.error) && zmd5() === zbroken, 'propose_capture on a broken inbox → isError (never treated as empty), nothing written');
  // the public /mcp: no propose tool, even when handed sources; calling it is "Unknown tool"
  t = await rpc('tools/list');
  ok(JSON.stringify(t.result.tools.map(x => x.name)) === '["read_source","get_product"]', 'public /mcp tools/list unchanged: read_source + get_product (no propose_capture)');
  t = await rpc('tools/call', { name: 'propose_capture', arguments: { target: 'inbox', text: 'x' } });
  ok(t.error && t.error.code === -32602, 'public /mcp: propose_capture → "Unknown tool"');
  t = await M.mcpOne(callP(9, 'propose_capture', { target: 'inbox', text: 'x' }), { sources: L.loadLocal({ HOME: zdir, OPENCANON_CONFIG: zcfg }).sources, captureTargets: ['inbox'] });
  ok(t.error && t.error.code === -32602, 'mcpOne without a propose function (the public path) → propose_capture does not exist, even given a capture source');
  // --- step 8: promote — prepare one inbox item's change for a canon file + that repo's own gate ----------
  const P = require('./surfaces/promote.js');
  ok(C.inboxEntry && C.ledgerIndex && typeof C.inboxEntry === 'function', 'client exports inboxEntry + ledgerIndex (pure parsers; read() unchanged)');
  ok(P.zonedIso('2026-12-07T18:00:00.000Z', 'America/Edmonton') === '2026-12-07T11:00:00-07:00' && P.zonedIso('2026-07-01T18:00:30Z', 'America/Edmonton') === '2026-07-01T12:00:30-06:00', 'ledger ts: ISO with the America/Edmonton offset, DST-aware (-07:00 / -06:00)');
  ok(P.slug('Gate first, then write #opencanon https://x.example/a') === 'gate-first-then-write' && P.slug('完全中文') === '' && P.slug('a '.repeat(50)).length <= 60, 'rule_id slug: kebab-case, links + #tags dropped, CJK-only → empty (needs --rule-id), <= 60 chars');
  ok(P.ledgerLine({ ts: 't', rule_id: 'r', note: '中' }) === '{"ts": "t", "rule_id": "r", "note": "中"}', 'ledger line uses the target\'s own separators (", " + ": ", raw UTF-8)');
  const qdir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencanon-promote-'));
  const qrepo = path.join(qdir, 'dawn-ai'), qledger = path.join(qrepo, 'ledger', 'rule-ledger.jsonl'), qbox = path.join(qdir, 'box', 'inbox.jsonl'), qcfg = path.join(qdir, 'sources.json');
  fs.mkdirSync(path.join(qrepo, '.git'), { recursive: true }); fs.mkdirSync(path.dirname(qledger), { recursive: true }); fs.mkdirSync(path.dirname(qbox), { recursive: true });
  fs.writeFileSync(path.join(qrepo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(qledger, LEDGER);
  fs.writeFileSync(path.join(qdir, 'loose-ledger.jsonl'), LEDGER);
  const QE = (text, at) => { const e = W.enrich(text); return JSON.stringify(Object.assign({ at }, e)); };
  const QA = "Seams fail loudly #canon\nA broken seam turns CI red, it's never silent.", QB = 'R one', QC = '完全中文的規則';
  fs.writeFileSync(qbox, [QE(QA, '2026-12-07T18:00:00.000Z'), QE(QB, '2026-12-07T18:01:00.000Z'), QE(QC, '2026-12-07T18:02:00.000Z')].join('\n') + '\n');
  fs.writeFileSync(path.join(qdir, 'broken-inbox.jsonl'), '{oops\n');
  fs.writeFileSync(path.join(qrepo, 'ledger', 'broken.jsonl'), '{"ts":"x"}\n');
  fs.writeFileSync(qcfg, JSON.stringify({ sources: {
    inbox: { path: 'box/inbox.jsonl', format: 'inbox', capture: true },
    'dawn-ledger': { path: 'dawn-ai/ledger/rule-ledger.jsonl', format: 'ledger' },
    'loose-ledger': { path: 'loose-ledger.jsonl', format: 'ledger' },
    'broken-ledger': { path: 'dawn-ai/ledger/broken.jsonl', format: 'ledger' },
    'broken-inbox': { path: 'broken-inbox.jsonl', format: 'inbox' },
    'missing-inbox': { path: 'nope.jsonl', format: 'inbox' } } }));
  const qenv = { OPENCANON_CONFIG: qcfg };
  const qh = { a: W.enrich(QA).hash, b: W.enrich(QB).hash, c: W.enrich(QC).hash };
  // a byte snapshot of every file under the fixture root (the repo, its .git, the inbox, the config)
  const snap = dir => { const o = {}; const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(x => { const p = path.join(d, x.name); if (x.isDirectory()) walk(p); else o[path.relative(qdir, p)] = md5(fs.readFileSync(p)); }); walk(dir); return JSON.stringify(o); };
  const pro = args => cli(['promote'].concat(args), 'throw', qenv);
  let qsnap = snap(qdir);
  c = pro(['inbox', qh.a.slice(7, 15), '--to', 'dawn-ledger']);
  let pj = cj(c);
  ok(c.status === 0 && pj && pj.ok && pj.verdict === 'new' && pj.applied === false && pj.entry.hash === qh.a && pj.repo === qrepo && pj.file === path.join('ledger', 'rule-ledger.jsonl'), 'promote <inbox> <8-hex prefix> --to dawn-ledger → exit 0, verdict new, the target repo + file named');
  const qev = pj && pj.change.event;
  ok(qev && qev.ts === '2026-12-07T11:00:00-07:00' && qev.rule_id === 'seams-fail-loudly' && qev.event === 'stated' && /opencanon:sha256:[0-9a-f]{64}/.test(qev.note) && qev.note.includes(QA) && Object.keys(qev).join() === 'ts,rule_id,event,scope,note', 'change = a ledger "stated" event in the target\'s format: Edmonton ts, slug rule_id, scope, note quoting the item + citing opencanon:<hash>');
  ok(pj && pj.change.diff === '+ ' + pj.change.line && C.parseLedger(LEDGER + pj.change.line + '\n').count === C.parseLedger(LEDGER).count + 1, 'the prepared line parses through the client\'s own ledger parser (count +1)');
  const qsteps = pj ? pj.gate.steps.map(x => x.cmd) : [];
  ok(qsteps[0] === 'git pull --ff-only' && /^printf '%s\\n' '.*' >> 'ledger\/rule-ledger\.jsonl'$/s.test(qsteps[1]) && / read 'dawn-ledger'$/.test(qsteps[2]) && /^git commit -m '.*' -- 'ledger\/rule-ledger\.jsonl'$/.test(qsteps[3]) && qsteps[4] === 'git push' && pj.gate.cwd === qrepo && pj.gate.script.indexOf("cd '" + qrepo + "'") !== -1, 'gate = the repo\'s own steps: pull → append one line → read back via the client → commit that file only → push (DONE == PUSHED)');
  ok(snap(qdir) === qsnap, 'promote wrote nothing: every file under the fixture (repo, .git, ledger, inbox, config) byte-identical');
  c = pro(['inbox', qh.a, '--to', 'dawn-ledger']);
  ok(c.status === 0 && cj(c).change.line === pj.change.line && JSON.stringify(cj(c).gate) === JSON.stringify(pj.gate), 'promote by the full sha256:<hex> → the identical change (deterministic: no clock)');
  // the owner runs the append step in the repo → exactly one event lands; the client reads it back; promoting again → already-promoted
  c = spawnSync('/bin/sh', ['-c', qsteps[1]], { cwd: qrepo, encoding: 'utf8' });
  ok(c.status === 0 && fs.readFileSync(qledger, 'utf8') === LEDGER + pj.change.line + '\n', 'the gate\'s append step, run by the owner in the repo, adds exactly the prepared line (shell quoting holds: quote + newline + CJK)');
  const qr = await C.read('dawn-ledger', L.localOpts(L.loadLocal({ HOME: qdir, OPENCANON_CONFIG: qcfg }), {}));
  ok(qr.ok && qr.value.count === C.parseLedger(LEDGER).count + 1 && qr.value.latest.rule_id === 'seams-fail-loudly' && qr.value.latest.event === 'stated', 'read-back through the one client: count +1, latest = the promoted event');
  qsnap = snap(qdir);
  c = pro(['inbox', qh.a.slice(7, 20), '--to', 'dawn-ledger']);
  ok(c.status === 0 && cj(c).verdict === 'already-promoted' && !('change' in cj(c)) && !('gate' in cj(c)) && snap(qdir) === qsnap, 'promote the same item again → already-promoted (read from the target file), no change, nothing written');
  // rule ids are never reused; a CJK-only title needs --rule-id
  c = pro(['inbox', qh.b, '--to', 'dawn-ledger']);
  ok(c.status === 1 && /already in the ledger/.test(c.stderr) && snap(qdir) === qsnap, 'a slug equal to an existing rule_id → exit 1 (ids are never reused), nothing written');
  c = pro(['inbox', qh.c, '--to', 'dawn-ledger']);
  ok(c.status === 1 && /--rule-id/.test(c.stderr), 'a CJK-only title cannot be slugged → exit 1 asking for --rule-id');
  c = pro(['inbox', qh.c, '--to', 'dawn-ledger', '--rule-id', 'all-chinese-rule', '--scope', 'all Dawn products']);
  ok(c.status === 0 && cj(c).change.event.rule_id === 'all-chinese-rule' && cj(c).change.event.scope === 'all Dawn products' && cj(c).change.event.note.includes(QC) && snap(qdir) === qsnap, '--rule-id + --scope → used as given; still nothing written');
  // refusals: exit 1, nothing written
  for (const [name, args, re] of [
    ['unknown hash', ['inbox', 'deadbeefdeadbeef', '--to', 'dawn-ledger'], /no inbox item/],
    ['hash too short', ['inbox', 'abc', '--to', 'dawn-ledger'], /at least 8 hex/],
    ['public target (read-only)', ['inbox', qh.a, '--to', 'journal'], /public source — read-only/],
    ['unknown target', ['inbox', qh.a, '--to', 'nope'], /no canon target/],
    ['an inbox as the target (no promotion format)', ['inbox', qh.a, '--to', 'inbox'], /not a promotion target/],
    ['target outside any git repo', ['inbox', qh.a, '--to', 'loose-ledger'], /not inside a git repository/],
    ['broken target ledger', ['inbox', qh.a, '--to', 'broken-ledger'], /cannot read "broken-ledger"/],
    ['broken inbox', ['broken-inbox', qh.a, '--to', 'dawn-ledger'], /cannot read "broken-inbox"/],
    ['missing inbox file', ['missing-inbox', qh.a, '--to', 'dawn-ledger'], /cannot read "missing-inbox"/],
    ['a ledger as the inbox', ['dawn-ledger', qh.a, '--to', 'dawn-ledger'], /not an inbox/],
    ['unknown inbox', ['nobox', qh.a, '--to', 'dawn-ledger'], /no inbox "nobox"/],
    ['public id as the inbox', ['journal', qh.a, '--to', 'dawn-ledger'], /public source, not an inbox/],
    ['bad --rule-id', ['inbox', qh.c, '--to', 'dawn-ledger', '--rule-id', 'Not A Slug'], /not a kebab-case slug/]
  ]) {
    c = pro(args);
    ok(c.status === 1 && cj(c) && cj(c).ok === false && re.test(cj(c).error) && snap(qdir) === qsnap, 'promote refused → exit 1, nothing written — ' + name + ' (' + (cj(c) && cj(c).error) + ')');
  }
  c = cli(['promote', 'inbox', qh.a, '--to', 'dawn-ledger'], 'throw', { OPENCANON_CONFIG: path.join(pdir, 'broken.json') });
  ok(c.status === 1 && /not JSON/.test(c.stderr) && snap(qdir) === qsnap, 'promote with a broken config → exit 1 + the config error, nothing written');
  ok(pro(['inbox', qh.a]).status === 2 && pro(['inbox', '--to', 'dawn-ledger']).status === 2 && pro(['inbox', qh.a, '--to']).status === 2, 'promote usage errors (no --to, no hash, --to without a value) → exit 2');
  // boundary: promote reads only, and no MCP surface can reach it
  const qsrc = read('surfaces/promote.js') + read('surfaces/repo.js');
  ok(!/writeFile|appendFile|openSync|writeSync|mkdir|rename|unlink|rmSync|rmdir|copyFile|truncate|createWriteStream|child_process|require\(['"]\.\/write/.test(qsrc), 'promote.js + repo.js call no write API, spawn nothing and never load the write surface');
  ok(!/promote/.test(read('surfaces/local.js').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')) && !/promote/.test(read('surfaces/mcp.js').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')) && !/promote/.test(read('functions/mcp.js')) && !/promote/.test(read('v1/canon.js').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'only the CLI loads promote.js: neither MCP surface nor the browser client references it');
  sm = stdio([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, callP(2, 'promote', { inbox: 'inbox', hash: qh.a, to: 'dawn-ledger' })], qenv);
  ok(!byId(1).result.tools.some(x => /promot/.test(x.name)) && byId(2).error && byId(2).error.code === -32602 && snap(qdir) === qsnap, 'local stdio MCP (with inbox + ledger configured) lists no promote tool; calling one → "Unknown tool", nothing written');
  t = await rpc('tools/call', { name: 'promote', arguments: { inbox: 'inbox', hash: 'x', to: 'dawn-ledger' } });
  ok(t.error && t.error.code === -32602, 'public /mcp: promote → "Unknown tool"');
  fs.rmSync(qdir, { recursive: true, force: true });

  fs.rmSync(zdir, { recursive: true, force: true });
  fs.rmSync(wdir, { recursive: true, force: true });
  fs.rmSync(pdir, { recursive: true, force: true });
  fs.rmSync(sdir, { recursive: true, force: true });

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
  ok(/Step 5 \(2026-12-07\)/.test(i18n.statusBody.en) && /opencanon mcp/.test(i18n.statusBody.en) && /shipped 2026-12-07/.test(i18n.r5.en), 'STATUS + roadmap: step 5 (private sources, local) shipped');
  ok(/Step 6 \(2026-12-07\)/.test(i18n.statusBody.en) && /opencanon capture/.test(i18n.statusBody.en) && /--apply/.test(i18n.statusBody.en) && /gated writes[^]*shipped 2026-12-07/i.test(i18n.r6.en), 'STATUS + roadmap: step 6 (gated writes, local) shipped');
  ok(/Step 7 \(2026-12-07\)/.test(i18n.statusBody.en) && /propose_capture/.test(i18n.statusBody.en) && /never the approval token/.test(i18n.statusBody.en) && /propose_capture[^]*shipped 2026-12-07/.test(i18n.r7.en), 'STATUS + roadmap: step 7 (agent proposes, owner applies) shipped');
  ok(/^Step 8 shipped 2026-12-07/.test(i18n.statusBody.en) && /opencanon promote inbox HASH --to dawn-ledger/.test(i18n.statusBody.en) && /OpenCanon writes nothing/.test(i18n.statusBody.en) && /^第八步/.test(i18n.statusBody.zh) && /Promote[^]*shipped 2026-12-07/.test(i18n.r8.en) && /Journal/.test(i18n.r9.en) && /data-i18n="r9"/.test(html), 'STATUS + roadmap: step 8 (promote through the repo\'s own gate) shipped, step 9 (journal draft) next');
  ok(/^Not built yet: a second promotion target/.test(i18n.statusNot.en) && /only propose/.test(i18n.statusNot.en) && /own gate/.test(i18n.statusNot.en), 'STATUS: promotion no longer "not built" — step 9 (journal) is; agents still only propose');
  ok([4, 5, 6, 7, 8].every(n => new RegExp('^' + n + '\\. [^\\n]*\\*\\*shipped 2026-12-07\\*\\*', 'm').test(read('BRIEF.md'))) && /^9\. Second promotion target/m.test(read('BRIEF.md')), 'BRIEF roadmap: steps 4–8 shipped, step 9 (journal draft) next');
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
    // step 5: the deployed /mcp can neither list nor read a private source (the id the owner's machine registers)
    ok(lt.j && JSON.stringify(lt.j.result.tools[0].inputSchema.properties.id.enum) === JSON.stringify(Object.keys(C.SOURCES)) && !/dawn-ledger|private source/.test(JSON.stringify(lt.j.result)), 'LIVE: /mcp tools/list names only the public sources (no private id)');
    const lpv = await live({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'read_source', arguments: { id: 'dawn-ledger' } } });
    ok(lpv.j && lpv.j.result.isError === true && /unknown source/.test(lpv.j.result.structuredContent.error) && !('value' in lpv.j.result.structuredContent), 'LIVE: /mcp read_source <private id> → isError "unknown source" (private sources never reachable publicly)');
    // step 6: the deployed /mcp has no write tool — every tool read-only, a write call is "Unknown tool"
    ok(lt.j && lt.j.result.tools.every(x => x.annotations && x.annotations.readOnlyHint === true && x.annotations.destructiveHint === false), 'LIVE: /mcp tools are all read-only (no write tool)');
    const lw = await live({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'capture', arguments: { target: 'inbox', text: 'x' } } });
    ok(lw.j && lw.j.error && lw.j.error.code === -32602 && !lw.j.result, 'LIVE: /mcp tools/call capture → "Unknown tool" (writes never reachable publicly)');
    // step 7: the propose-only tool lives on the local stdio server only — never on the deployed /mcp
    const lpc = await live({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'propose_capture', arguments: { target: 'inbox', text: 'x' } } });
    ok(lpc.j && lpc.j.error && lpc.j.error.code === -32602 && !lpc.j.result && lt.j && !lt.j.result.tools.some(x => x.name === 'propose_capture'), 'LIVE: /mcp has no propose_capture (not listed; a call is "Unknown tool")');
    // step 8: promotion is CLI-only — the deployed /mcp lists no promote tool and a call is "Unknown tool"
    const lpr = await live({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'promote', arguments: { inbox: 'inbox', hash: 'x', to: 'dawn-ledger' } } });
    ok(lpr.j && lpr.j.error && lpr.j.error.code === -32602 && !lpr.j.result && lt.j && !lt.j.result.tools.some(x => /promot/.test(x.name)), 'LIVE: /mcp has no promote tool (not listed; a call is "Unknown tool")');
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
