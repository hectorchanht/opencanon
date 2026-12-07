/* OpenCanon local surface (step 5) — the owner's private sources, on the owner's machine only.
 *
 * Node-only (uses fs). Loaded by the CLI (bin/opencanon.js) and the stdio MCP server
 * (`opencanon mcp`); NEVER by the public /mcp (functions/mcp.js → surfaces/mcp.js handle()),
 * so a private id is not even known there. test.js enforces that boundary.
 *
 * Where the private source list lives: one JSON file on the owner's machine, outside any repo —
 *   $OPENCANON_CONFIG, else $XDG_CONFIG_HOME/opencanon/sources.json, else ~/.config/opencanon/sources.json
 *   { "sources": { "<id>": { "path": "~/repos/dawn-ai/ledger/rule-ledger.jsonl", "format": "ledger", "owner": "…" } } }
 * Step 6: a source with "format": "inbox", "capture": true is also the target of the gated write
 * (surfaces/write.js, CLI `opencanon capture`). Every other source stays read-only.
 * Why a file, not env vars: a source is structured (id, path, format, owner) and persists across shells
 * and MCP launches; one env var only says WHERE the file is (tests, a second profile).
 *
 * This file loads and validates the list; it holds no parser. Reading goes through the ONE client
 * (v1/canon.js read(id, { sources, readFile })), which parses with its own PARSERS.
 */
'use strict';
var fs = require('fs');
var os = require('os');
var path = require('path');
var C = require('../v1/canon.js');
var M = require('./mcp.js');
var W = require('./write.js'); // step 7: propose() only — the stdio MCP never calls capture()

function configPath(env) {
  env = env || process.env;
  if (env.OPENCANON_CONFIG) return path.resolve(expand(env.OPENCANON_CONFIG, env));
  var base = env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : path.join(home(env), '.config');
  return path.join(base, 'opencanon', 'sources.json');
}
function home(env) { return (env && env.HOME) || os.homedir(); }
function expand(p, env) { return p === '~' || p.indexOf('~/') === 0 ? path.join(home(env), p.slice(1)) : p; }

// → { config, exists, sources: { id: {id, kind:'file', path, url, format, owner} }, error }
// A missing config file = no private sources (not an error). A broken one is an error the
// surfaces print — never a silently empty list.
function loadLocal(env) {
  env = env || process.env;
  var cfg = configPath(env), out = { config: cfg, exists: false, sources: {}, error: null };
  var body;
  try { body = fs.readFileSync(cfg, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return out;
    out.exists = true; out.error = 'config ' + cfg + ': ' + e.message; return out;
  }
  out.exists = true;
  var d;
  try { d = JSON.parse(body); } catch (e) { out.error = 'config ' + cfg + ': not JSON'; return out; }
  if (!d || typeof d.sources !== 'object' || Array.isArray(d.sources) || !d.sources) { out.error = 'config ' + cfg + ': no "sources" object'; return out; }
  var errs = [];
  Object.keys(d.sources).forEach(function (id) {
    var s = d.sources[id];
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) return errs.push('"' + id + '": id must be lower-case letters, digits, . _ -');
    if (Object.prototype.hasOwnProperty.call(C.SOURCES, id)) return errs.push('"' + id + '": collides with a public source id');
    if (!s || typeof s.path !== 'string' || !s.path) return errs.push('"' + id + '": no path');
    if (!Object.prototype.hasOwnProperty.call(C.PARSERS, s.format)) return errs.push('"' + id + '": unknown format "' + s.format + '" (one of: ' + Object.keys(C.PARSERS).join(', ') + ')');
    if (s.capture !== undefined && typeof s.capture !== 'boolean') return errs.push('"' + id + '": "capture" must be true or false');
    if (s.capture && s.format !== 'inbox') return errs.push('"' + id + '": only an "inbox" can be a capture target (format "' + s.format + '" is read-only)');
    var p = path.resolve(path.dirname(cfg), expand(s.path, env));
    out.sources[id] = { id: id, kind: 'file', path: p, url: 'file://' + p, format: s.format, owner: typeof s.owner === 'string' ? s.owner : null, capture: s.capture === true };
  });
  if (errs.length) { out.sources = {}; out.error = 'config ' + cfg + ': ' + errs.join('; '); }
  return out;
}

function readFile(p) { return fs.promises.readFile(p, 'utf8'); }

// The opts every local read passes to the client: private sources + an offline file reader.
function localOpts(local, extra) {
  var o = { sources: local.sources, readFile: readFile };
  for (var k in extra || {}) o[k] = extra[k];
  return o;
}

// stdio MCP server: newline-delimited JSON-RPC on stdin → stdout (logs only on stderr).
// Same protocol core as the public /mcp (surfaces/mcp.js mcpOne), plus the private sources.
// Why stdio, not the HTTP handler on a local port: no socket to bind or guard (nothing else on the
// machine or network can reach it), the MCP client launches and ends it, and it needs no network.
function serveStdio(input, output, local, extra) {
  var opts = localOpts(local, extra);
  opts.local = true;
  // Step 7: the propose-only tool exists only when the owner has a capture target (and the config is sound).
  var targets = local.error ? [] : Object.keys(local.sources).filter(function (id) { return local.sources[id].capture; });
  if (targets.length) {
    var readOpts = localOpts(local, extra);
    opts.captureTargets = targets;
    opts.propose = function (target, text) { return W.propose(target, text, { local: local, opts: readOpts }); };
  }
  var buf = '', chain = Promise.resolve(), ended = false;
  var send = function (obj) { if (obj !== null) output.write(JSON.stringify(obj) + '\n'); };
  function line(txt) {
    if (!txt.trim()) return;
    var msg;
    try { msg = JSON.parse(txt); } catch (e) { msg = undefined; }
    if (msg === undefined) { chain = chain.then(function () { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }); return; } // in order
    var batch = Array.isArray(msg);
    var work = batch
      ? Promise.all(msg.map(function (m) { return M.mcpOne(m, opts); })).then(function (rs) { rs = rs.filter(function (x) { return x !== null; }); return rs.length ? rs : null; })
      : M.mcpOne(msg, opts);
    chain = chain.then(function () { return work; }).then(send);
  }
  return new Promise(function (resolve) {
    input.setEncoding && input.setEncoding('utf8');
    input.on('data', function (d) {
      buf += d;
      var i;
      while ((i = buf.indexOf('\n')) !== -1) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    input.on('end', function () { if (ended) return; ended = true; if (buf) line(buf); chain.then(resolve); });
  });
}

module.exports = { configPath: configPath, loadLocal: loadLocal, localOpts: localOpts, serveStdio: serveStdio };
