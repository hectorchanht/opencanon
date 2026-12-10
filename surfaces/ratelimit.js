/*
 * OpenCanon rate limit for every Pages Function (today: /mcp), applied by functions/_middleware.js.
 *
 * Shape: the Dawn fixed-window limiter (clipbin functions/_lib.js `rateLimit(env, key, max, windowMs)`,
 * dawn-admin `rateLimit`): one key per client IP, `max` requests per `windowMs`, the N+1th answers 429
 * with a JSON body and Retry-After. Difference, on purpose: the store is in memory, not D1.
 *   - /mcp is read-only and stateless; its only cost is invocations. A D1 row per request would add a
 *     billable write to every read and a binding this project does not have.
 *   - Limit, stated plainly: a Workers isolate holds the counts, so the cap is per isolate (per colo),
 *     not global. It stops one client hammering one edge; it is not a global quota. The global guard is a
 *     Cloudflare zone rate-limiting rule in front of the function (dashboard, owner's account).
 * Pure apart from the clock (now() is injectable for tests).
 */
'use strict';

var MAX = 60;            // requests per client per window
var WINDOW_MS = 60000;   // 1 minute
var KEEP = 10000;        // keys kept before expired windows are swept (bounded memory)

function limiter(opts) {
  opts = opts || {};
  var max = opts.max || MAX, windowMs = opts.windowMs || WINDOW_MS;
  var now = opts.now || Date.now;
  var hits = new Map();
  // rateLimit(key) → { ok, remaining, retryAfter (s) }. Fixed window: the first request opens it.
  function rateLimit(key) {
    var t = now(), w = hits.get(key);
    if (!w || t - w.start >= windowMs) {
      if (hits.size >= KEEP) hits.forEach(function (v, k) { if (t - v.start >= windowMs) hits.delete(k); });
      if (hits.size >= KEEP) hits.clear(); // still full of live windows: fail open, never grow unbounded
      w = { start: t, count: 0 };
      hits.set(key, w);
    }
    w.count++;
    return { ok: w.count <= max, remaining: Math.max(0, max - w.count), retryAfter: Math.max(1, Math.ceil((w.start + windowMs - t) / 1000)) };
  }
  return { rateLimit: rateLimit, max: max, windowMs: windowMs, size: function () { return hits.size; } };
}

// The client key: Cloudflare's connecting IP; without it (local dev) every caller shares one bucket.
function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'anon';
}

// 429 — a clean JSON body (JSON-RPC error shape, so an MCP client shows the message), Retry-After, CORS-open.
function tooMany(r, max, windowMs) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32029,
    message: 'Too many requests: ' + max + ' per ' + Math.round(windowMs / 1000) + ' s per client. Retry after ' + r.retryAfter + ' s.',
    data: { status: 429, retryAfter: r.retryAfter, limit: max, windowSeconds: Math.round(windowMs / 1000) } } }), {
    status: 429,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': String(r.retryAfter),
      'access-control-allow-origin': '*', 'access-control-expose-headers': 'retry-after, x-ratelimit-limit, x-ratelimit-remaining',
      'x-ratelimit-limit': String(max), 'x-ratelimit-remaining': '0' }
  });
}

// Pages middleware: (ctx) → Response. OPTIONS preflights pass uncounted (they never reach a source).
function middleware(opts) {
  var L = limiter(opts);
  var fn = function (ctx) {
    if (ctx.request.method === 'OPTIONS') return ctx.next();
    var r = L.rateLimit(clientKey(ctx.request));
    if (!r.ok) return tooMany(r, L.max, L.windowMs);
    return Promise.resolve(ctx.next()).then(function (res) {
      try { res.headers.set('x-ratelimit-limit', String(L.max)); res.headers.set('x-ratelimit-remaining', String(r.remaining)); } catch (e) { /* immutable headers: leave as is */ }
      return res;
    });
  };
  fn.limiter = L;
  return fn;
}

module.exports = { MAX: MAX, WINDOW_MS: WINDOW_MS, KEEP: KEEP, limiter: limiter, clientKey: clientKey, tooMany: tooMany, middleware: middleware };
