#!/usr/bin/env node
/* opencanon — the CLI read surface (step 4). Thin wrapper over the ONE shared client
 * (v1/canon.js): no second reader, no copy of the parsers.
 *
 *   npx github:hectorchanht/opencanon read registry
 *   npx github:hectorchanht/opencanon read journal
 *   npx github:hectorchanht/opencanon product opencanon
 *
 * Prints the result as JSON on stdout. Same contract as the client: never a stale or
 * invented value. Exit codes: 0 = read ok; 1 = read failed or no such product (the
 * failure is printed, and repeated on stderr); 2 = usage error.
 */
'use strict';
const C = require('../v1/canon.js');
const { getProduct } = require('../surfaces/mcp.js'); // the same product answer the MCP tool gives

const USAGE = [
  'opencanon ' + C.version + ' — read the public Dawn canon through the shared OpenCanon client',
  '',
  'usage:',
  '  opencanon read <' + Object.keys(C.SOURCES).join('|') + '>   read one source live: { ok, source, url, fetchedAt, value }',
  '  opencanon product <slug>          one registry product: { ok, slug, url, fetchedAt, product, statusMeaning }',
  '  opencanon sources                 list the sources and their URLs',
  '  opencanon --version | --help',
  '',
  'exit: 0 ok · 1 read failed / no such product (never a stale or invented value) · 2 usage error',
  'env:  OPENCANON_TIMEOUT_MS (default 8000)'
].join('\n');

const out = obj => process.stdout.write(JSON.stringify(obj, null, 2) + '\n');
function answer(r) {
  out(r);
  if (r.ok) return 0;
  process.stderr.write('opencanon: ' + r.error + '\n');
  return 1;
}

async function main(argv) {
  const [cmd, arg, extra] = argv;
  const opts = { timeoutMs: Number(process.env.OPENCANON_TIMEOUT_MS) || 8000 };
  if (cmd === '--version' || cmd === '-v') { process.stdout.write(C.version + '\n'); return 0; }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(USAGE + '\n'); return 0; }
  if (cmd === 'sources' && !arg) {
    out(Object.keys(C.SOURCES).map(id => ({ id, url: C.SOURCES[id].url, owner: C.SOURCES[id].owner })));
    return 0;
  }
  if (cmd === 'read' && arg && !extra) {
    if (!C.SOURCES[arg]) { process.stderr.write('opencanon: unknown source "' + arg + '"\n\n' + USAGE + '\n'); return 2; }
    return answer(await C.read(arg, opts));
  }
  if (cmd === 'product' && arg && !extra) return answer(await getProduct(arg, opts));
  process.stderr.write(USAGE + '\n');
  return 2;
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
module.exports = { main };
