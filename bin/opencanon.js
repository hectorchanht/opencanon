#!/usr/bin/env node
/* opencanon — the CLI read surface (step 4). Thin wrapper over the ONE shared client
 * (v1/canon.js): no second reader, no copy of the parsers.
 *
 *   npx github:hectorchanht/opencanon read registry
 *   npx github:hectorchanht/opencanon read journal
 *   npx github:hectorchanht/opencanon product opencanon
 *   opencanon read <private-id>   (step 5: a private source on this machine, from ~/.config/opencanon/sources.json)
 *   opencanon mcp                 (step 5: local stdio MCP server — public + private sources)
 *   opencanon capture <target> <text|-> [--apply <token>]   (step 6: the one gated write, local only)
 *   opencanon promote <inbox> <hash> --to <canon-id> [--rule-id <slug>] [--scope <text>]
 *                                 (step 8: prepare one item's promotion — prints the change + the target repo's gate; writes nothing)
 *   opencanon promote <inbox> <hash> --to <journal-id> --cat … --img … --url …
 *                                 (step 9: the same, into the Dawn Progress Journal — one entry → card + feed item + md section)
 *   opencanon inbox <inbox> [--unpromoted] [--to <target-id>]
 *                                 (step 10: every captured item + its promotion state, derived from each registered target; reads only)
 *
 * Prints the result as JSON on stdout. Same contract as the client: never a stale or
 * invented value. Exit codes: 0 = read ok; 1 = read failed or no such product (the
 * failure is printed, and repeated on stderr); 2 = usage error. `capture`: 0 = proposal shown, entry
 * written, or already held (duplicate); 1 = refused or failed (nothing written). `promote`: 0 = change prepared
 * (or already promoted); 1 = refused or failed. promote never writes, on any path. `inbox`: 0 = review listed;
 * 1 = the inbox or a target in play is broken (never shown as "unpromoted").
 */
'use strict';
const C = require('../v1/canon.js');
const { getProduct } = require('../surfaces/mcp.js'); // the same product answer the MCP tool gives
const L = require('../surfaces/local.js'); // the owner's private sources (local config, never public)
const W = require('../surfaces/write.js'); // step 6: the one gated write (local inbox only)
const P = require('../surfaces/promote.js'); // step 8/9: prepare a promotion (reads only; the repo's gate lands it)
const I = require('../surfaces/inbox.js'); // step 10: inbox review — promotion state derived from the targets (reads only)

// step 9: the journal target's fields, flag → card field (Playbook "Entry format"). The inbox item gives the date,
// the English title and body by default; everything else comes from these flags or the promotion is refused.
const JOURNAL_FLAGS = { '--cat': 'cat', '--tag': 'tag', '--title-en': 'tEn', '--title-zh': 'tZh', '--text-en': 'xEn', '--text-zh': 'xZh',
  '--img': 'img', '--fit': 'fit', '--url': 'url', '--link-en': 'lEn', '--link-zh': 'lZh', '--slug': 'slug', '--date': 'date' };

function usage(local) {
  const priv = Object.keys(local.sources);
  return [
    'opencanon ' + C.version + ' — read the Dawn canon through the shared OpenCanon client',
    '',
    'usage:',
    '  opencanon read <' + Object.keys(C.SOURCES).concat(priv).join('|') + '>   read one source: { ok, source, url, fetchedAt, value }',
    '  opencanon product <slug>          one registry product: { ok, slug, url, fetchedAt, product, statusMeaning }',
    '  opencanon sources                 list the sources (public, and this machine\'s private ones)',
    '  opencanon mcp                     local MCP server on stdio (public + private sources, read-only)',
    '  opencanon capture <target> <text|->              propose a capture into a local inbox (dry run, writes nothing)',
    '  opencanon capture <target> --apply <token> <text|->   write it — only with the token the proposal printed',
    '  opencanon promote <inbox> <hash> --to <canon-id> [--rule-id <slug>] [--scope <text>]',
    '                                    prepare one inbox item\'s change for a canon file + that repo\'s gate commands (writes nothing)',
    '  opencanon promote <inbox> <hash> --to <journal-id> --cat <games|apps|infra> --tag <label> --title-zh <t> --text-zh <t>',
    '                    --img <https 200> --fit <cover|contain> --url <https 200> --link-en <t> --link-zh <t>',
    '                    [--title-en <t>] [--text-en <t>] [--slug <kebab>] [--date YYYY-MM-DD]',
    '                                    prepare one Progress Journal entry: card + feed item + md section from one entry (writes nothing)',
    '  opencanon inbox <inbox> [--unpromoted] [--to <target-id>]',
    '                                    every captured item + its promotion state per registered target, derived now (reads only)',
    '  opencanon --version | --help',
    '',
    'exit: 0 ok · 1 read failed / no such product / broken private config / capture refused (never a stale or invented value; nothing written) · 2 usage error',
    'env:  OPENCANON_TIMEOUT_MS (default 8000) · OPENCANON_CONFIG (private source list; default ' + L.configPath() + ')'
  ].join('\n');
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let b = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { b += d; }).on('end', () => resolve(b)).on('error', reject);
  });
}
const out = obj => process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
function answer(r) {
  out(r);
  if (r.ok) return 0;
  process.stderr.write('opencanon: ' + r.error + '\n');
  return 1;
}

async function main(argv) {
  const [cmd, arg, extra] = argv;
  const local = L.loadLocal();
  const USAGE = usage(local);
  const opts = L.localOpts(local, { timeoutMs: Number(process.env.OPENCANON_TIMEOUT_MS) || 8000 });
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(C.version + '\n'); return 0; }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(USAGE + '\n'); return 0; }
  if (cmd === 'sources' && !arg) {
    out(Object.keys(C.SOURCES).map(id => ({ id, url: C.SOURCES[id].url, owner: C.SOURCES[id].owner }))
      .concat(Object.keys(local.sources).map(id => ({ id, url: local.sources[id].url, owner: local.sources[id].owner, format: local.sources[id].format, private: true, capture: local.sources[id].capture }))));
    if (local.error) { process.stderr.write('opencanon: ' + local.error + '\n'); return 1; }
    return 0;
  }
  if (cmd === 'mcp' && !arg) {
    if (local.error) process.stderr.write('opencanon mcp: ' + local.error + ' — serving public sources only\n');
    await L.serveStdio(process.stdin, process.stdout, local, { timeoutMs: opts.timeoutMs });
    return 0;
  }
  if (cmd === 'read' && arg && !extra) {
    if (!has(C.SOURCES, arg) && !has(local.sources, arg)) {
      // a broken private config is a failure, not a usage error: the id may well be in it
      if (local.error) return answer({ ok: false, source: arg, url: null, error: local.error });
      process.stderr.write('opencanon: unknown source "' + arg + '"\n\n' + USAGE + '\n'); return 2;
    }
    return answer(await C.read(arg, opts));
  }
  if (cmd === 'product' && arg && !extra) return answer(await getProduct(arg, opts));
  if (cmd === 'capture') {
    const rest = argv.slice(1), target = rest.shift();
    let apply;
    const ai = rest.indexOf('--apply');
    if (ai !== -1) {
      apply = rest[ai + 1];
      if (!apply || apply.indexOf('--') === 0) { process.stderr.write('opencanon: --apply needs the token the proposal printed\n\n' + USAGE + '\n'); return 2; }
      rest.splice(ai, 2);
    }
    if (!target || !rest.length) { process.stderr.write(USAGE + '\n'); return 2; }
    const raw = rest.length === 1 && rest[0] === '-' ? await readStdin() : rest.join(' ');
    return answer(await W.capture(target, raw, { local, opts, apply }));
  }
  if (cmd === 'promote') {
    const rest = argv.slice(1), flags = {};
    for (const f of ['--to', '--rule-id', '--scope'].concat(Object.keys(JOURNAL_FLAGS))) {
      const i = rest.indexOf(f);
      if (i === -1) continue;
      const v = rest[i + 1];
      if (v === undefined || v.indexOf('--') === 0) { process.stderr.write('opencanon: ' + f + ' needs a value\n\n' + USAGE + '\n'); return 2; }
      flags[f] = v; rest.splice(i, 2);
    }
    if (rest.length !== 2 || !flags['--to']) { process.stderr.write('opencanon: promote <inbox> <hash> --to <canon-id>\n\n' + USAGE + '\n'); return 2; }
    const fields = {};
    for (const f of Object.keys(JOURNAL_FLAGS)) if (has(flags, f)) fields[JOURNAL_FLAGS[f]] = flags[f];
    return answer(await P.promote(rest[0], rest[1], { local, opts, to: flags['--to'], ruleId: flags['--rule-id'], scope: flags['--scope'], fields }));
  }
  if (cmd === 'inbox') {
    const rest = argv.slice(1);
    let to, unpromoted = false;
    const ti = rest.indexOf('--to');
    if (ti !== -1) {
      to = rest[ti + 1];
      if (to === undefined || to.indexOf('--') === 0) { process.stderr.write('opencanon: --to needs a target id\n\n' + USAGE + '\n'); return 2; }
      rest.splice(ti, 2);
    }
    const ui = rest.indexOf('--unpromoted');
    if (ui !== -1) { unpromoted = true; rest.splice(ui, 1); }
    if (rest.length !== 1 || rest[0].indexOf('--') === 0) { process.stderr.write('opencanon: inbox <inbox-id> [--unpromoted] [--to <target-id>]\n\n' + USAGE + '\n'); return 2; }
    return answer(await I.review(rest[0], { local, opts, to, unpromoted }));
  }
  process.stderr.write(USAGE + '\n');
  return 2;
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
module.exports = { main };
