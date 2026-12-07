/* OpenCanon MCP read surface (step 4) — a remote, read-only MCP server
 * (Streamable HTTP, stateless, JSON responses; no SSE stream).
 *
 * Thin wrapper over the ONE shared client (v1/canon.js): no second reader, no copy
 * of the parsers. Same contract as the client: a tool call never throws and never
 * invents — a failed read is an MCP result with isError:true carrying the error,
 * and a missing product is "no entry", never a made-up one.
 *
 * Served by Cloudflare Pages Functions at https://opencanon.dawnstudio.app/mcp
 * (functions/mcp.js). Pattern reused from OpenVehicle (hectorchanht/openvehicle,
 * answer.js + functions/mcp.js).
 */
'use strict';
var C = require('../v1/canon.js');

var PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
var SOURCE_IDS = Object.keys(C.SOURCES);
var RO = { readOnlyHint: true, openWorldHint: true, idempotentHint: true, destructiveHint: false };
var has = function (o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); };

// The tool list for a set of source ids. The public /mcp only ever builds it from C.SOURCES;
// the local stdio server (surfaces/local.js) adds the owner's private ids and, when the owner has a
// capture target, the propose-only tool (step 7). The public /mcp never passes captureIds.
var PROPOSE = { readOnlyHint: true, openWorldHint: false, idempotentHint: true, destructiveHint: false };
function tools(privateIds, captureIds) {
  privateIds = privateIds || []; captureIds = captureIds || [];
  var ids = SOURCE_IDS.concat(privateIds);
  var priv = privateIds.length ? ' On this machine also the owner\'s private sources: ' + privateIds.map(function (i) { return '"' + i + '"'; }).join(', ') +
    ' (read from local files, offline; private: true in the result).' : '';
  return [
    { name: 'read_source',
      title: 'Read a Dawn canon source',
      description: 'Read one public Dawn canon source live and return its parsed value: "journal" (the Dawn Progress ' +
        'Journal, the canon of what shipped: entry count + latest entry) or "registry" (the Dawn product registry, the ' +
        'canon of what Dawn has: every product with status and description).' + priv + ' Returns { ok, source, url, fetchedAt, value } ' +
        'or, when the source is unreachable or its format changed, isError with { ok:false, error } — never a cached or ' +
        'invented value.',
      inputSchema: { type: 'object', properties: {
        id: { type: 'string', enum: ids, description: 'Source id: ' + ids.join(' or ') + '.' } },
        required: ['id'], additionalProperties: false },
      annotations: RO },
    { name: 'get_product',
      title: 'Get one Dawn product from the registry',
      description: 'Read the Dawn product registry live and return one product by slug (e.g. "opencanon", ' +
        '"openvehicle"): name, status, what that status means, url, English + Chinese description. A slug the registry ' +
        'does not hold is isError "no entry" (never invented); an unreachable registry is isError with the error.',
      inputSchema: { type: 'object', properties: {
        slug: { type: 'string', description: 'Product slug as written in https://dawnstudio.app/products.json.' } },
        required: ['slug'], additionalProperties: false },
      annotations: RO }
  ].concat(captureIds.length ? [
    { name: 'propose_capture',
      title: 'Propose a capture into the owner\'s inbox (writes nothing)',
      description: 'Propose one item for the owner\'s local capture inbox. Runs the same pipeline as the CLI ' +
        '(distill → enrich → dedupe against what the inbox holds) and returns { ok, target, verdict: "new"|"duplicate", ' +
        'applied:false, entry, diff, owner, note }. It NEVER writes and never returns an approval token: only the owner ' +
        'can apply, by running the "owner" CLI line (which shows the same diff with a token) and then --apply <token>. ' +
        'Hand the owner that line; do not claim the item was saved. A refused target, empty or oversized text is isError.',
      inputSchema: { type: 'object', properties: {
        target: { type: 'string', enum: captureIds, description: 'Capture target (an inbox the owner marked "capture": true): ' + captureIds.join(' or ') + '.' },
        text: { type: 'string', description: 'The raw item: a note, a decision, a pointer (≤ 8000 chars). #tags and links are picked out and shown.' } },
        required: ['target', 'text'], additionalProperties: false },
      annotations: PROPOSE }
  ] : []);
}
var TOOLS = tools();
var INSTRUCTIONS = 'OpenCanon reads the public Dawn canon live through one shared read client. Use read_source for a ' +
  'whole source (journal = what shipped, registry = what Dawn has) and get_product for one product. Every result names ' +
  'its source URL and read time; isError means the canon could not be read or has no entry — say so, do not guess.';

function rpcError(id, code, message) { return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: code, message: message } }; }
function result(payload, isError) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload, isError: !!isError };
}

// The one product answer both surfaces give (CLI + MCP): { ok, slug, url, fetchedAt, product, statusMeaning }
// or { ok:false, slug, url, error }. Built on the shared client's read() + product(); never rejects.
function getProduct(slug, o) {
  if (typeof slug !== 'string' || !slug)
    return Promise.resolve({ ok: false, slug: null, url: C.SOURCES.registry.url, error: 'slug is required' });
  return C.read('registry', o).then(function (r) {
    if (!r.ok) return { ok: false, slug: slug, url: r.url, error: r.error };
    var p = C.product(r.value, slug);
    if (!p) return { ok: false, slug: slug, url: r.url, fetchedAt: r.fetchedAt, error: 'no entry: the registry has no product "' + slug + '"' };
    return { ok: true, slug: slug, url: r.url, fetchedAt: r.fetchedAt, product: p, statusMeaning: r.value.statuses[p.status] };
  });
}

// Tool runners: each resolves to an MCP CallToolResult, never rejects.
var RUN = {
  read_source: function (a, o) {
    if (typeof a.id !== 'string' || !(has(C.SOURCES, a.id) || has(o.sources, a.id)))
      return Promise.resolve(result({ ok: false, source: a.id === undefined ? null : a.id, url: null, error: 'unknown source — use one of: ' + SOURCE_IDS.concat(Object.keys(o.sources || {})).join(', ') }, true));
    return C.read(a.id, o).then(function (r) { return result(r, !r.ok); });
  },
  get_product: function (a, o) { return getProduct(a.slug, o).then(function (r) { return result(r, !r.ok); }); },
  // Step 7: only the local stdio server hands in o.propose (surfaces/write.js propose, bound to the owner's
  // config). This file never loads the write surface; without o.propose the tool does not exist.
  propose_capture: function (a, o) {
    return o.propose(a.target, a.text).then(function (r) { return result(r, !r.ok); });
  }
};

// One JSON-RPC message -> a response object, or null for a notification.
// opts: { fetch, timeoutMs } passed straight to the shared client's read(); the local stdio server
// adds { sources, readFile, local:true } (the public handle() below never does).
function mcpOne(msg, opts) {
  opts = opts || {};
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return Promise.resolve(rpcError(msg && msg.id, -32600, 'Invalid Request'));
  var id = msg.id, p = msg.params || {};
  if (id === undefined) return Promise.resolve(null); // notifications (initialized, cancelled) need no answer
  var ok = function (r) { return { jsonrpc: '2.0', id: id, result: r }; };
  switch (msg.method) {
    case 'initialize':
      return Promise.resolve(ok({
        protocolVersion: PROTOCOLS.indexOf(p.protocolVersion) !== -1 ? p.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'opencanon', title: 'OpenCanon — read the Dawn canon' + (opts.local ? ' (local, with private sources)' : ''), version: C.version },
        instructions: INSTRUCTIONS + (opts.local ? ' This is the local server: it can also read the owner\'s private sources (listed in read_source); their content stays on this machine.' : '') +
          (opts.propose ? ' propose_capture files a proposal for the owner\'s inbox: it writes nothing and returns no approval token — give the owner its "owner" CLI line; only they can apply.' : '') }));
    case 'ping': return Promise.resolve(ok({}));
    case 'tools/list': return Promise.resolve(ok({ tools: opts.sources ? tools(Object.keys(opts.sources), opts.propose ? opts.captureTargets : []) : TOOLS }));
    case 'tools/call':
      var run = has(RUN, p.name) && (p.name !== 'propose_capture' || typeof opts.propose === 'function') ? RUN[p.name] : null;
      if (!run) return Promise.resolve(rpcError(id, -32602, 'Unknown tool: ' + p.name));
      var args = p.arguments && typeof p.arguments === 'object' ? p.arguments : {};
      return run(args, opts).then(ok, function (e) { // defensive: the client never rejects
        return ok(result({ ok: false, error: String(e && e.message || e) }, true));
      });
    default: return Promise.resolve(rpcError(id, -32601, 'Method not found: ' + msg.method));
  }
}

var CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'x-opencanon-version' };

function json(body, status, version) {
  var h = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  for (var k in CORS) h[k] = CORS[k];
  if (version) h['x-opencanon-version'] = version;
  return new Response(body === null ? null : JSON.stringify(body), { status: status, headers: h });
}

// HTTP entry (Pages Functions). env.CF_PAGES_COMMIT_SHA names the deployed commit (CI waits for it).
// fetchFn defaults to the platform fetch called with the URL only: the client passes {cache:'no-store'},
// which the Workers runtime rejects on older compatibility dates (subrequests are not browser-cached anyway).
function handle(request, env, fetchFn) {
  env = env || {};
  var version = env.CF_PAGES_COMMIT_SHA || null;
  if (request.method === 'OPTIONS') return Promise.resolve(json(null, 204, version));
  if (request.method !== 'POST') {
    var r = json(rpcError(null, -32000, 'Method not allowed: POST JSON-RPC to /mcp (no SSE stream)'), 405, version);
    r.headers.set('allow', 'POST, OPTIONS');
    return Promise.resolve(r);
  }
  // Public: no private sources, no file reader — a private id is "unknown source" here by construction.
  var o = { fetch: fetchFn || function (u) { return fetch(u); } };
  return request.text().then(function (txt) {
    var msg; try { msg = JSON.parse(txt); } catch (e) { return json(rpcError(null, -32700, 'Parse error'), 400, version); }
    var batch = Array.isArray(msg);
    if (batch && !msg.length) return json(rpcError(null, -32600, 'Invalid Request'), 400, version);
    return Promise.all((batch ? msg : [msg]).map(function (m) { return mcpOne(m, o); })).then(function (rs) {
      rs = rs.filter(function (x) { return x !== null; });
      if (!rs.length) return json(null, 202, version);
      return json(batch ? rs : rs[0], 200, version);
    });
  });
}

module.exports = { PROTOCOLS: PROTOCOLS, TOOLS: TOOLS, tools: tools, INSTRUCTIONS: INSTRUCTIONS, getProduct: getProduct, mcpOne: mcpOne, handle: handle };
