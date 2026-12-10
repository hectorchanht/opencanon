/*
 * OpenCanon rate limit for every Pages Function (today: /mcp), applied by functions/_middleware.js.
 *
 * Shape: the Dawn fixed-window limiter (clipbin functions/_lib.js `rateLimit(env, key, max, windowMs)`,
 * dawn-admin `rateLimit`): one key per client IP, `max` requests per `windowMs`, the N+1th answers 429
 * with a JSON body and Retry-After. Difference, on purpose: the store is not D1.
 *   - /mcp is read-only and stateless; a D1 row per request would add a billable write to every read and
 *     a binding this project does not have.
 *   - Two layers. (1) In memory, per Workers isolate. (2) Shared per Cloudflare colo through the Cache API
 *     (caches.default, free, no binding): a count per client per clock-aligned window, read then written.
 *     Live, one edge runs several isolates, so (1) alone let a client through ~isolates × max (seen
 *     2026-12-10: 72 calls, no 429); (2) makes the cap hold across them. A request is refused if either
 *     layer is over. A cache error falls back to (1) alone, never to "unlimited".
 *   - Limit, stated plainly: (2) is read-then-write, so concurrent bursts can under-count a little, and it
 *     is per colo, not global. The blocked call is still a Function invocation: the global quota guard is a
 *     Cloudflare zone rate-limiting rule in front of the function (owner's dashboard).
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

// Layer (2): the shared count for this client in the current clock-aligned window, +1, through a Cache API
// store (caches.default live; any { match, put } in tests). → { count, retryAfter }. Rejects on a cache error.
function sharedHit(cache, request, key, windowMs, t) {
  var win = Math.floor(t / windowMs), left = (win + 1) * windowMs - t;
  var url = new URL('/__ratelimit/' + encodeURIComponent(key) + '/' + win, request.url).toString();
  return Promise.resolve(cache.match(url)).then(function (hit) { return hit ? hit.text() : '0'; }).then(function (txt) {
    var count = (parseInt(txt, 10) || 0) + 1;
    return Promise.resolve(cache.put(url, new Response(String(count), { headers: { 'cache-control': 'max-age=' + Math.max(1, Math.ceil(left / 1000)) } })))
      .then(function () { return { count: count, retryAfter: Math.max(1, Math.ceil(left / 1000)) }; });
  });
}

// Pages middleware: (ctx) → Response. OPTIONS preflights pass uncounted (they never reach a source).
// opts.cache: the shared store; default caches.default when the runtime has it (Workers), else none.
function middleware(opts) {
  opts = opts || {};
  var L = limiter(opts), now = opts.now || Date.now;
  var fn = function (ctx) {
    if (ctx.request.method === 'OPTIONS') return ctx.next();
    var key = clientKey(ctx.request), t = now();
    var r = L.rateLimit(key);
    var cache = has(opts, 'cache') ? opts.cache : (typeof caches !== 'undefined' && caches.default) || null;
    var shared = !cache ? Promise.resolve(null) : sharedHit(cache, ctx.request, key, L.windowMs, t).catch(function (e) {
      console.error('ratelimit: shared count unavailable, in-memory only — ' + (e && e.message));
      return null;
    });
    return shared.then(function (s) {
      if (s && s.count > L.max) r = { ok: false, remaining: 0, retryAfter: s.retryAfter };
      else if (s) r.remaining = Math.min(r.remaining, L.max - s.count);
      if (!r.ok) return tooMany(r, L.max, L.windowMs);
      return next(ctx, r, L.max);
    });
  };
  fn.limiter = L;
  return fn;
}
var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

function next(ctx, r, max) {
  return Promise.resolve(ctx.next()).then(function (res) {
    try { res.headers.set('x-ratelimit-limit', String(max)); res.headers.set('x-ratelimit-remaining', String(Math.max(0, r.remaining))); } catch (e) { /* immutable headers: leave as is */ }
    return res;
  });
}

module.exports = { sharedHit: sharedHit, MAX: MAX, WINDOW_MS: WINDOW_MS, KEEP: KEEP, limiter: limiter, clientKey: clientKey, tooMany: tooMany, middleware: middleware };
