// HTTP proxy for media, translation, unfurl, Blossom, geo-relays, JSON and zap-verify so user IPs stay hidden.

import { validateZapReceipt, nwcInvoicePaid, ipv6Blocked, ipv6NetKey, cacheRateTakeAll } from './_shared.js';
import { clientOriginAllowed } from './_client.js';
import { translateText, translateUiText, MAX_CHARS, PUBLIC_CACHE_TTL } from './_translate.js';

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const ALLOWED_MEDIA_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm',
]);

const AVIF_TYPES = new Set(['image/avif', 'image/avif-sequence']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

function isAvifPath(url) {
  try {
    return /\.avifs?$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function isAvifHead(b) {
  if (!b || b.length < 12) return false;
  const at = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  if (at(4) !== 'ftyp') return false;
  if (AVIF_BRANDS.has(at(8))) return true;
  const size = ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
  const end = Math.min(b.length, size >= 16 ? size : b.length);
  for (let i = 16; i + 4 <= end; i += 4) if (AVIF_BRANDS.has(at(i))) return true;
  return false;
}

async function peekHead(body, n) {
  if (!body) return { head: new Uint8Array(0), body };
  const reader = body.getReader();
  const chunks = [];
  let got = 0;
  while (got < n) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
  }
  const head = new Uint8Array(Math.min(got, n));
  let off = 0;
  for (const c of chunks) {
    if (off >= head.length) break;
    const part = c.subarray(0, head.length - off);
    head.set(part, off);
    off += part.length;
  }
  const rest = new ReadableStream({
    start(ctrl) { for (const c of chunks) ctrl.enqueue(c); },
    async pull(ctrl) {
      const { done, value } = await reader.read();
      if (done) ctrl.close();
      else ctrl.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return { head, body: rest };
}

function avifRefused() {
  return jsonResponse({ error: 'Content type not allowed: image/avif' }, 415);
}

// No hard size limit; rely on Cloudflare streaming and Range support.

// Custom emoji images are effectively immutable, so cache them for 30 days.
const EMOJI_CACHE_TTL = 2592000;

// 512 KB
const MAX_UNFURL_SIZE = 512 * 1024;

// 512 KB
const MAX_JSON_SIZE = 512 * 1024;

// 100 MB; caps bandwidth/memory amplification.
const MAX_MEDIA_SIZE = 100 * 1024 * 1024;

// The two geo-relay directories bitchat's own clients read.
const GEO_RELAYS_URL = 'https://raw.githubusercontent.com/permissionlesstech/georelays/refs/heads/main/nostr_relays.csv';
const GEO_RELAYS_VETTED_URL = 'https://raw.githubusercontent.com/permissionlesstech/bitchat/refs/heads/main/relays/online_relays_gps.csv';
const GEO_RELAYS_CACHE_TTL = 300;
const GEO_RELAYS_RETRY_TTL = 30;
let lastGoodVettedRelays = null;

const TRANSLATE_CACHE_TTL = 86400;
const TRANSLATE_IP_RATE = 600;
const TRANSLATE_RATE_WINDOW_MS = 60000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization',
  'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
};


export { isPrivateUrl, ipv6IsPrivate, hostNeedsDnsCheck, hostResolvesPrivate, handleJsonProxy, handleMediaProxy, handleTranslate, translateIpKey, ssrfSafeFetch, readBounded };

function errorRef() {
  const b = new Uint8Array(3);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function onRequest(context) {
  const { request } = context;

  const reqUrl = new URL(request.url);
  const reqAction = reqUrl.searchParams.get('action');

  if (!clientOriginAllowed(request, context.env)) {
    return jsonResponse({ error: 'Origin not allowed' }, 403);
  }

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = reqUrl;
  const action = reqAction;

  try {
    if (action === 'translate') {
      return await handleTranslate(request, context);
    } else if (action === 'unfurl') {
      return await handleUnfurl(url.searchParams.get('url'), context);
    } else if (action === 'upload') {
      return await handleBlossomUpload(request, url.searchParams.get('server'));
    } else if (action === 'mirror') {
      return await handleBlossomMirror(request, url.searchParams.get('server'));
    } else if (action === 'geo-relays') {
      return await handleGeoRelays(context);
    } else if (action === 'geocode') {
      return await handleGeocode(url.searchParams, context);
    } else if (action === 'giphy') {
      return await handleGiphy(url.searchParams, context);
    } else if (action === 'json') {
      return await handleJsonProxy(url.searchParams.get('url'), request);
    } else if (action === 'zap-verify') {
      return await handleZapVerify(request, context);
    } else {
      return await handleMediaProxy(url.searchParams.get('url'), request, url.searchParams.get('emoji') === '1');
    }
  } catch (err) {
    const ref = errorRef();
    console.error('[proxy] ' + (action || 'media') + ' failed ref ' + ref, err);
    return jsonResponse({ error: 'Internal error (ref ' + ref + ')' }, 500);
  }
}

const CACHE_HOST = 'https://nymchat-edge-cache.invalid';

async function readEdgeCache(path) {
  const cached = await caches.default.match(new Request(`${CACHE_HOST}${path}`, { method: 'GET' }));
  if (!cached) return null;
  const headers = new Headers(cached.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  headers.set('X-Edge-Cache', 'HIT');
  return new Response(cached.body, { status: cached.status, headers });
}

function writeEdgeCache(context, path, body, contentType, ttl) {
  const headers = new Headers(CORS_HEADERS);
  headers.set('Content-Type', contentType);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', `public, max-age=${ttl}, s-maxage=${ttl}`);
  headers.set('X-Edge-Cache', 'MISS');
  const resp = new Response(body, { status: 200, headers });
  const op = caches.default.put(new Request(`${CACHE_HOST}${path}`, { method: 'GET' }), resp.clone());
  if (context && context.waitUntil) context.waitUntil(op);
  return resp;
}

// Parsed server-side into compact JSON so the cached payload stays small.
async function handleGeoRelays(context) {
  const cacheKey = new Request(GEO_RELAYS_URL + '#json', { method: 'GET' });
  const cache = caches.default;

  let cached = await cache.match(cacheKey);
  if (cached) {
    const headers = new Headers(cached.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
    headers.set('X-Edge-Cache', 'HIT');
    return new Response(cached.body, { status: cached.status, headers });
  }

  const headersFor = { 'User-Agent': BROWSER_USER_AGENT, 'Accept': 'text/csv, text/plain' };
  const [upstream, vetted] = await Promise.all([
    fetch(GEO_RELAYS_URL, { headers: headersFor }),
    // Best-effort: a failure here must not take down the primary list.
    fetch(GEO_RELAYS_VETTED_URL, { headers: headersFor }).catch(() => null),
  ]);
  if (!upstream.ok) {
    return jsonResponse({ error: `Upstream returned ${upstream.status}` }, 502);
  }

  const csv = await upstream.text();
  const relays = parseGeoRelaysCsv(csv);

  // `relays` keeps its meaning for older clients; `vetted` is additive.
  let vettedRelays = [];
  if (vetted && vetted.ok) {
    try { vettedRelays = parseGeoRelaysCsv(await vetted.text()); } catch (_) {}
  }
  if (vettedRelays.length) lastGoodVettedRelays = vettedRelays;
  else if (lastGoodVettedRelays) vettedRelays = lastGoodVettedRelays;
  const complete = vettedRelays.length > 0;
  const ttl = complete ? GEO_RELAYS_CACHE_TTL : GEO_RELAYS_RETRY_TTL;

  const headers = new Headers(CORS_HEADERS);
  headers.set('Content-Type', 'application/json');
  headers.set('Cache-Control', `public, max-age=${ttl}, s-maxage=${ttl}`);
  headers.set('X-Edge-Cache', 'MISS');

  const resp = new Response(JSON.stringify({ relays, vetted: vettedRelays }), { status: 200, headers });
  if (!complete) return resp;
  if (context && context.waitUntil) {
    context.waitUntil(cache.put(cacheKey, resp.clone()));
  } else {
    await cache.put(cacheKey, resp.clone());
  }
  return resp;
}

function parseGeoRelaysCsv(csv) {
  const parsed = [];
  const lines = csv.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === 0 && line.toLowerCase().includes('relay url')) continue;
    const parts = line.split(',');
    if (parts.length < 3) continue;
    const host = parts[0].trim()
      .replace('https://', '').replace('http://', '')
      .replace('wss://', '').replace('ws://', '')
      .replace(/\/+$/, '');
    const lat = parseFloat(parts[1]);
    const lng = parseFloat(parts[2]);
    if (!host || isNaN(lat) || isNaN(lng)) continue;
    // Emit only plausible host[:port] values so no attacker-chosen endpoint reaches clients' relay sets.
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) continue;
    parsed.push({ url: `wss://${host}`, lat, lng });
  }
  return parsed;
}

async function handleJsonProxy(targetUrl, request) {
  if (!targetUrl) {
    return jsonResponse({ error: 'Missing url parameter' }, 400);
  }

  try {
    new URL(targetUrl);
  } catch {
    return jsonResponse({ error: 'Invalid URL' }, 400);
  }

  if (isPrivateUrl(targetUrl)) {
    return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
  }

  const method = request.method === 'POST' ? 'POST' : 'GET';
  const upstreamHeaders = new Headers({
    'User-Agent': BROWSER_USER_AGENT,
    'Accept': 'application/json, text/plain, */*',
  });

  let body;
  if (method === 'POST') {
    const ct = request.headers.get('Content-Type');
    if (ct) upstreamHeaders.set('Content-Type', ct);
    body = await request.text();
  }

  let resp;
  try {
    resp = await ssrfSafeFetch(targetUrl, { method, headers: upstreamHeaders, body });
  } catch (err) {
    if (err.ssrfBlocked) return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
    throw err;
  }

  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  const essence = ct.split(';')[0].trim();
  const plain = essence === 'text/plain';
  const allowed = plain || essence === '' || essence === 'application/json' || /^application\/[a-z0-9.+-]+\+json$/.test(essence);
  if (!allowed) {
    return jsonResponse({ error: 'Upstream content-type not allowed: ' + ct }, 415);
  }

  const text = await readBounded(resp, MAX_JSON_SIZE);
  if (text === null) {
    return jsonResponse({ error: 'Upstream response too large' }, 502);
  }

  const headers = new Headers(CORS_HEADERS);
  headers.set('Content-Type', plain ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  headers.set('Content-Disposition', 'attachment');
  return new Response(text, { status: resp.status, headers });
}

async function handleZapVerify(request, context) {
  if (request.method !== 'POST') return jsonResponse({ error: 'POST required' }, 405);
  let body;
  try { body = await request.json(); } catch { return jsonResponse({ error: 'Invalid body' }, 400); }

  const pr = typeof body.pr === 'string' ? body.pr : '';
  const providerPubkey = typeof body.providerPubkey === 'string' ? body.providerPubkey.toLowerCase() : '';

  // NIP-57 receipt: pure crypto, no outbound request.
  if (body.receipt && pr && /^[0-9a-f]{64}$/.test(providerPubkey)) {
    try {
      if (!validateZapReceipt(body.receipt, { providerPubkey, pr })) return jsonResponse({ paid: true });
    } catch { /* Fall through to the verify URL. */ }
  }

  // LUD-21 verify URL, polled through the redirect-revalidating SSRF guard.
  const verifyUrl = typeof body.verifyUrl === 'string' ? body.verifyUrl : '';
  if (verifyUrl && /^https:\/\//i.test(verifyUrl) && !isPrivateUrl(verifyUrl)) {
    try {
      const resp = await ssrfSafeFetch(verifyUrl, { headers: { Accept: 'application/json' } });
      const text = await readBounded(resp, MAX_JSON_SIZE);
      if (text) {
        const data = JSON.parse(text);
        if (data && (data.settled || data.paid)) return jsonResponse({ paid: true });
      }
    } catch (err) {
      if (err && err.ssrfBlocked) return jsonResponse({ error: 'Blocked URL' }, 403);
    }
  }

  const nwcUri = context && context.env && context.env.BOT_NWC_URI;
  if (nwcUri && pr) {
    try {
      if (await nwcInvoicePaid(nwcUri, pr, 6000)) return jsonResponse({ paid: true });
    } catch { /* Fall through to unpaid. */ }
  }

  return jsonResponse({ paid: false });
}

const ALLOWED_BLOSSOM_HOSTS = new Set([
  'blossom.band',
  'blossom.primal.net',
  'nostr.download',
]);
const DEFAULT_BLOSSOM_HOST = 'https://blossom.band';
const ALLOWED_UPLOAD_PREFIXES = ['image/', 'video/', 'audio/'];
const UPLOAD_OCTET_STREAM = 'application/octet-stream';

function resolveBlossomBase(serverParam) {
  if (!serverParam) return DEFAULT_BLOSSOM_HOST;
  try {
    const u = new URL(serverParam);
    // HTTPS only: the client's Nostr auth header is forwarded upstream.
    if (u.protocol !== 'https:') return null;
    if (!ALLOWED_BLOSSOM_HOSTS.has(u.hostname)) return null;
    return `https://${u.hostname}`;
  } catch {
    return null;
  }
}

function blossomResponseHeaders(resp) {
  const headers = new Headers(CORS_HEADERS);
  const essence = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  headers.set('Content-Type', essence === 'application/json' ? 'application/json' : 'text/plain; charset=utf-8');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  const reason = (resp.headers.get('x-reason') || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
  if (reason) {
    headers.set('X-Reason', reason);
    headers.set('Access-Control-Expose-Headers', 'X-Reason');
  }
  return headers;
}

async function handleBlossomUpload(request, serverParam) {
  if (request.method !== 'PUT' && request.method !== 'POST') {
    return jsonResponse({ error: 'PUT required' }, 405);
  }

  const base = resolveBlossomBase(serverParam);
  if (!base) {
    return jsonResponse({ error: 'Unknown Blossom server' }, 400);
  }

  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Nostr ')) {
    return jsonResponse({ error: 'Missing Nostr auth' }, 401);
  }

  const contentType = (request.headers.get('Content-Type') || UPLOAD_OCTET_STREAM).split(';')[0].trim().toLowerCase();
  if (AVIF_TYPES.has(contentType)) return avifRefused();
  const allowed = contentType === UPLOAD_OCTET_STREAM ||
    ALLOWED_UPLOAD_PREFIXES.some(p => contentType.startsWith(p));
  if (!allowed) {
    return jsonResponse({ error: 'Content type not allowed: ' + contentType }, 415);
  }

  const upstreamHeaders = new Headers({
    'Authorization': auth,
    'Content-Type': contentType,
    'User-Agent': BROWSER_USER_AGENT,
    'Accept': 'application/json',
  });
  const contentLength = request.headers.get('Content-Length');
  if (contentLength) upstreamHeaders.set('Content-Length', contentLength);

  const resp = await fetch(`${base}/upload`, {
    method: 'PUT',
    headers: upstreamHeaders,
    body: request.body,
  });

  return new Response(resp.body, { status: resp.status, headers: blossomResponseHeaders(resp) });
}

async function handleBlossomMirror(request, serverParam) {
  if (request.method !== 'PUT' && request.method !== 'POST') {
    return jsonResponse({ error: 'PUT required' }, 405);
  }

  const base = resolveBlossomBase(serverParam);
  if (!base) {
    return jsonResponse({ error: 'Unknown Blossom server' }, 400);
  }

  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Nostr ')) {
    return jsonResponse({ error: 'Missing Nostr auth' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (!body || typeof body.url !== 'string' || !body.url) {
    return jsonResponse({ error: 'Missing source url' }, 400);
  }
  if (isPrivateUrl(body.url)) {
    return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
  }
  if (hostNeedsDnsCheck(body.url) && await hostResolvesPrivate(new URL(body.url).hostname)) {
    return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
  }
  if (isAvifPath(body.url)) return avifRefused();

  const resp = await fetch(`${base}/mirror`, {
    method: 'PUT',
    headers: {
      'Authorization': auth,
      'Content-Type': 'application/json',
      'User-Agent': BROWSER_USER_AGENT,
      'Accept': 'application/json',
    },
    body: JSON.stringify({ url: body.url }),
  });

  return new Response(resp.body, { status: resp.status, headers: blossomResponseHeaders(resp) });
}

// Supports Range requests for video/audio streaming.
async function handleMediaProxy(targetUrl, request, isEmoji = false) {
  if (!targetUrl) {
    return jsonResponse({ error: 'Missing url parameter' }, 400);
  }

  try {
    new URL(targetUrl);
  } catch {
    return jsonResponse({ error: 'Invalid URL' }, 400);
  }

  if (isPrivateUrl(targetUrl)) {
    return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
  }

  if (isAvifPath(targetUrl)) return avifRefused();

  if (isOwnMediaHost(targetUrl, request)) {
    const headers = new Headers(CORS_HEADERS);
    headers.set('Location', targetUrl);
    headers.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    return new Response(null, { status: 302, headers });
  }

  const upstreamHeaders = {
    'User-Agent': BROWSER_USER_AGENT,
    'Accept': 'image/*, video/*, audio/*',
  };
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    upstreamHeaders['Range'] = rangeHeader;
  }

  // Edge-cache full bodies for cross-user reuse; Range requests skip the cache.
  const fetchInit = {
    headers: upstreamHeaders,
  };
  if (!rangeHeader) {
    if (isEmoji) {
      // cacheTtlByStatus keeps failed fetches uncached so a missing image is retried.
      fetchInit.cf = {
        cacheEverything: true,
        cacheTtlByStatus: { '200-299': EMOJI_CACHE_TTL, '300-399': 0, '400-599': 0 },
      };
    } else {
      fetchInit.cf = { cacheTtl: 604800, cacheEverything: true };
    }
  }
  // Follow redirects manually so a public URL can't redirect into a private address after isPrivateUrl.
  let resp;
  try {
    resp = await ssrfSafeFetch(targetUrl, fetchInit);
  } catch (err) {
    if (err.ssrfBlocked) return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
    throw err;
  }

  if (!resp.ok && resp.status !== 206) {
    return jsonResponse({ error: `Upstream returned ${resp.status}` }, 502);
  }

  const contentType = (resp.headers.get('content-type') || '').split(/[;,]/)[0].trim().toLowerCase();
  const contentRange = resp.headers.get('content-range');

  const declaredLen = parseInt(resp.headers.get('content-length') || '', 10);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_MEDIA_SIZE) {
    return jsonResponse({ error: 'Upstream media too large' }, 413);
  }

  const isAllowed = ALLOWED_MEDIA_TYPES.has(contentType) ||
    contentType.startsWith('image/') ||
    contentType.startsWith('video/') ||
    contentType.startsWith('audio/') ||
    contentType === 'application/octet-stream';

  if (!isAllowed) {
    return jsonResponse({ error: 'Content type not allowed: ' + contentType }, 403);
  }

  if (AVIF_TYPES.has(contentType)) {
    try { await resp.body?.cancel(); } catch { }
    return avifRefused();
  }

  let body = resp.body;
  const fromStart = resp.status === 200 || /^bytes 0-/i.test(contentRange || '');
  if (fromStart && (!contentType || contentType.startsWith('image/') || contentType === 'application/octet-stream')) {
    const peeked = await peekHead(body, 64);
    if (isAvifHead(peeked.head)) {
      try { await peeked.body.cancel(); } catch { }
      return avifRefused();
    }
    body = peeked.body;
  }

  const headers = new Headers(CORS_HEADERS);
  headers.set('Content-Type', contentType || 'application/octet-stream');
  // Served from our own origin, so neutralize proxied bodies that could execute (SVG/HTML, MIME sniffing).
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  if (contentType === 'image/svg+xml') {
    // SVG can carry inline script; force download semantics on direct navigation.
    headers.set('Content-Disposition', 'inline; filename="image.svg"');
  }
  if (isEmoji) {
    headers.set('Cache-Control', `public, max-age=${EMOJI_CACHE_TTL}, s-maxage=${EMOJI_CACHE_TTL}, immutable`);
  } else {
    headers.set('Cache-Control', 'public, max-age=86400, s-maxage=604800');
  }
  headers.set('Accept-Ranges', 'bytes');

  if (resp.headers.has('content-length')) {
    headers.set('Content-Length', resp.headers.get('content-length'));
  }

  if (resp.status === 206) {
    if (contentRange) {
      headers.set('Content-Range', contentRange);
    }
    return new Response(body, { status: 206, headers });
  }

  return new Response(body, { status: 200, headers });
}

// Google endpoint with a retry and a day of edge cache (it rate-limits per colo IP); every failure logs why.
function translateIpKey(request) {
  let ip = '';
  try { ip = (request && request.headers && request.headers.get('CF-Connecting-IP')) || ''; } catch { ip = ''; }
  ip = String(ip).trim().slice(0, 64);
  if (!ip) return '';
  if (ip.includes(':')) return ipv6NetKey(ip) || ip;
  return ip;
}

function translateBuildTokenOk(request, env) {
  const expected = env && typeof env.NYM_BUILD_TOKEN === 'string' ? env.NYM_BUILD_TOKEN.trim() : '';
  if (expected.length < 16) return false;
  const got = ((request.headers && request.headers.get('X-Nym-Build')) || '').trim();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function translateRateWaitMs(request, context, units) {
  if (units <= 0) return 0;
  if (translateBuildTokenOk(request, context && context.env)) return 0;
  const gate = await cacheRateTakeAll([{ bucket: 'translate-ip', who: translateIpKey(request), units,
    limit: TRANSLATE_IP_RATE, windowMs: TRANSLATE_RATE_WINDOW_MS }]);
  return gate.ok ? 0 : Math.max(1, gate.retryAfterMs || TRANSLATE_RATE_WINDOW_MS);
}

function translateRateLimited(waitMs) {
  return new Response(JSON.stringify({ error: 'Too many translation requests. Try again in a minute.' }), {
    status: 429,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      'Retry-After': String(Math.max(1, Math.ceil(waitMs / 1000))),
    },
  });
}

async function handleTranslate(request, context) {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'POST required' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const { text, texts, source, target, contexts, glossary } = body;
  if (!target) {
    return jsonResponse({ error: 'Missing target language' }, 400);
  }
  // Batching saves round trips for the build-time sync; each string is still its own inference call.
  if (Array.isArray(texts)) {
    return await handleTranslateBatch(texts, source || 'auto', target, context, request, { contexts, glossary });
  }
  if (!text) {
    return jsonResponse({ error: 'Missing text or target language' }, 400);
  }

  const q = String(text).slice(0, MAX_CHARS);
  const sl = source || 'auto';

  // Keyed by a hash so the path stays short and can't be steered by the text.
  const cachePath = `/translate?k=${await sha256Hex(`${sl}\u0000${target}\u0000${q}`)}`;
  const cached = await readEdgeCache(cachePath);
  if (cached) return cached;
  const translateWait = await translateRateWaitMs(request, context, 1);
  if (translateWait) return translateRateLimited(translateWait);

  let result;
  try {
    result = await translateText(context.env && context.env.AI, {
      text: q, source: sl, target,
    }, { gateway: context.env && context.env.AI_GATEWAY_NAME });
  } catch (err) {
    // Details go to the log only; user-facing text never names the infrastructure vendor.
    console.error(`[translate] failed (tl=${target}, len=${q.length}): ${err.message}`);
    return jsonResponse({ error: 'Translation is unavailable for this language right now', target }, 502);
  }

  return writeEdgeCache(
    context,
    cachePath,
    JSON.stringify({
      translatedText: result.translatedText,
      detectedLanguage: result.detectedLanguage || sl,
      engine: result.engine,
    }),
    'application/json',
    TRANSLATE_CACHE_TTL,
  );
}

// Bounded in count and size with limited concurrency; a null result marks a failed string rather than failing the batch.
const TRANSLATE_BATCH_MAX = 25;
const TRANSLATE_BATCH_BYTES = 20000;
const TRANSLATE_BATCH_CONCURRENCY = 4;

async function handleTranslateBatch(texts, source, target, context, request, ui = {}) {
  if (texts.length === 0) return jsonResponse({ translations: [] });
  if (texts.length > TRANSLATE_BATCH_MAX) {
    return jsonResponse({ error: `Too many strings (max ${TRANSLATE_BATCH_MAX})` }, 400);
  }
  const items = texts.map((t) => String(t == null ? '' : t).slice(0, MAX_CHARS));
  const total = items.reduce((n, t) => n + t.length, 0);
  if (total > TRANSLATE_BATCH_BYTES) {
    return jsonResponse({ error: `Batch too large (max ${TRANSLATE_BATCH_BYTES} chars)` }, 400);
  }
  const units = items.reduce((n, t) => n + (t.trim() ? 1 : 0), 0);
  const translateWait = await translateRateWaitMs(request, context, units);
  if (translateWait) return translateRateLimited(translateWait);

  const ai = context.env && context.env.AI;
  const gatewayOpts = {
    gateway: context.env && context.env.AI_GATEWAY_NAME,
    cacheTtl: translateBuildTokenOk(request, context.env) ? PUBLIC_CACHE_TTL : 0,
  };
  const out = new Array(items.length).fill(null);
  const failures = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const q = items[i];
      if (!q.trim()) continue;
      try {
        const r = Array.isArray(ui.contexts)
          ? await translateUiText(ai, { text: q, target, context: ui.contexts[i], glossary: ui.glossary }, gatewayOpts)
          : await translateText(ai, { text: q, source, target }, gatewayOpts);
        out[i] = r.translatedText;
      } catch (err) {
        failures.push(`[${i}] ${err.message}`);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(TRANSLATE_BATCH_CONCURRENCY, items.length) }, worker),
  );

  if (failures.length) {
    console.error(`[translate] batch tl=${target}: ${failures.length}/${items.length} failed: ${failures.slice(0, 3).join('; ')}`);
  }
  // Not edge-cached: batches never repeat, so only the single-string path caches.
  return jsonResponse({ translations: out, failed: failures.length });
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// URL unfurling (Open Graph), edge-cached for 1 hour.
async function handleUnfurl(targetUrl, context) {
  if (!targetUrl) {
    return jsonResponse({ error: 'Missing url parameter' }, 400);
  }

  try {
    new URL(targetUrl);
  } catch {
    return jsonResponse({ error: 'Invalid URL' }, 400);
  }

  if (isPrivateUrl(targetUrl)) {
    return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
  }

  const cachePath = `/unfurl?url=${encodeURIComponent(targetUrl)}`;
  const cached = await readEdgeCache(cachePath);
  if (cached) return cached;

  let resp;
  try {
    resp = await ssrfSafeFetch(targetUrl, {
      headers: {
        'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        'Accept': 'text/html,application/xhtml+xml',
      },
    });
  } catch (err) {
    if (err.ssrfBlocked) return jsonResponse({ error: 'Blocked: private/local addresses not allowed' }, 403);
    throw err;
  }

  if (!resp.ok) {
    return jsonResponse({ error: `Upstream returned ${resp.status}` }, 502);
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html')) {
    return jsonResponse({ error: 'Not an HTML page' }, 422);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let html = '';
  let bytesRead = 0;

  while (bytesRead < MAX_UNFURL_SIZE) {
    const { done, value } = await reader.read();
    if (done) break;
    bytesRead += value.length;
    html += decoder.decode(value, { stream: true });
    if (html.includes('</head>')) break;
  }
  reader.cancel();

  const meta = extractOpenGraph(html, targetUrl);
  return writeEdgeCache(context, cachePath, JSON.stringify(meta), 'application/json', 3600);
}

// Requested in English so address fields stay consistent; edge-cached for 1 day.
async function handleGeocode(searchParams, context) {
  const lat = parseFloat(searchParams.get('lat'));
  const lng = parseFloat(searchParams.get('lng'));
  const zoomRaw = parseInt(searchParams.get('zoom') || '10', 10);
  const zoom = Number.isFinite(zoomRaw) ? Math.min(18, Math.max(0, zoomRaw)) : 10;
  const langRaw = (searchParams.get('lang') || 'en').toLowerCase();
  const lang = /^[a-z]{2}(-[a-z]{2})?$/.test(langRaw) ? langRaw : 'en';
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return jsonResponse({ error: 'Invalid lat/lng' }, 400);
  }

  const latKey = lat.toFixed(4);
  const lngKey = lng.toFixed(4);
  const cachePath = `/geocode?lat=${latKey}&lng=${lngKey}&zoom=${zoom}&lang=${lang}`;
  const cached = await readEdgeCache(cachePath);
  if (cached) return cached;

  const upstreamUrl = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latKey}&lon=${lngKey}&zoom=${zoom}&accept-language=${lang}`;
  const upstream = await fetch(upstreamUrl, {
    headers: {
      'User-Agent': 'NymchatProxy/1.0',
      'Accept': 'application/json',
      'Accept-Language': lang,
    },
  });
  if (!upstream.ok) {
    return jsonResponse({ error: `Upstream returned ${upstream.status}` }, 502);
  }
  const text = await upstream.text();
  return writeEdgeCache(context, cachePath, text, 'application/json', 86400);
}

// Edge-cached for 60s.
async function handleGiphy(searchParams, context) {
  const apiKey = searchParams.get('api_key');
  const q = searchParams.get('q') || '';
  const trending = searchParams.get('trending') === '1';
  if (!apiKey) {
    return jsonResponse({ error: 'Missing api_key' }, 400);
  }

  const cachePath = trending
    ? '/giphy?trending=1'
    : `/giphy?q=${encodeURIComponent(q.toLowerCase().trim())}`;
  const cached = await readEdgeCache(cachePath);
  if (cached) return cached;

  const upstreamUrl = trending
    ? `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(apiKey)}&limit=20&rating=g`
    : `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(q)}&limit=20&rating=g`;

  const upstream = await fetch(upstreamUrl, {
    headers: { 'User-Agent': BROWSER_USER_AGENT, 'Accept': 'application/json' },
  });
  if (!upstream.ok) {
    return jsonResponse({ error: `Upstream returned ${upstream.status}` }, 502);
  }
  const text = await upstream.text();
  return writeEdgeCache(context, cachePath, text, 'application/json', 60);
}

function extractOpenGraph(html, pageUrl) {
  const get = (property) => {
    const ogMatch = html.match(new RegExp(`<meta[^>]+property=["']og:${property}["'][^>]+content=["']([^"']+)["']`, 'i'))
      || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:${property}["']`, 'i'));
    if (ogMatch) return ogMatch[1];

    const twMatch = html.match(new RegExp(`<meta[^>]+name=["']twitter:${property}["'][^>]+content=["']([^"']+)["']`, 'i'))
      || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:${property}["']`, 'i'));
    if (twMatch) return twMatch[1];

    return null;
  };

  const title = get('title')
    || (html.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1]
    || '';

  const description = get('description')
    || (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) || [])[1]
    || '';

  const image = get('image') || '';
  const siteName = get('site_name') || '';
  const type = get('type') || '';

  // Page-controlled, so re-checked: only http(s) survives.
  const resolvedImage = resolveHttpUrl(image, pageUrl);

  const faviconMatch = html.match(/<link[^>]+rel=["'](?:icon|shortcut icon)["'][^>]+href=["']([^"']+)["']/i)
    || html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["'](?:icon|shortcut icon)["']/i);
  const favicon = faviconMatch ? resolveHttpUrl(faviconMatch[1], pageUrl) : '';

  return {
    url: pageUrl,
    title: decodeEntities(title).slice(0, 300),
    description: decodeEntities(description).slice(0, 500),
    image: resolvedImage,
    siteName: decodeEntities(siteName),
    type,
    favicon,
  };
}

// Keeps the resolved URL only if it is http(s).
function resolveHttpUrl(raw, pageUrl) {
  if (!raw) return '';
  try {
    const u = new URL(raw, pageUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '';
  } catch { return ''; }
}

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

// Parses dotted/decimal/octal/hex IPv4 (inet_aton semantics) into a 32-bit integer, or null.
function ipv4ToInt(host) {
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums = [];
  for (const p of parts) {
    if (p === '') return null;
    let n;
    if (/^0x[0-9a-f]+$/i.test(p)) n = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) n = parseInt(p, 8);
    else if (/^[0-9]+$/.test(p)) n = parseInt(p, 10);
    else return null; // Not an IPv4 literal.
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(n);
  }
  // inet_aton: the final part absorbs the remaining bytes.
  const n = nums.length;
  if (nums.slice(0, n - 1).some(x => x > 255)) return null;
  const last = nums[n - 1];
  const maxLast = Math.pow(256, 4 - (n - 1));
  if (last >= maxLast) return null;
  let value = last;
  for (let i = 0; i < n - 1; i++) value += nums[i] * Math.pow(256, 3 - i);
  return value >>> 0;
}

function ipv4IntIsPrivate(v) {
  const a = (v >>> 24) & 0xff, b = (v >>> 16) & 0xff;
  if (a === 0) return true;                       // 0.0.0.0/8
  if (a === 10) return true;                       // 10.0.0.0/8
  if (a === 127) return true;                      // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;         // 169.254.0.0/16 link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true;         // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && ((v >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true;                       // 224.0.0.0/4 multicast + 240/4 reserved
  return false;
}

function ipv6IsPrivate(host) {
  let h = host.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const pct = h.indexOf('%');
  if (pct !== -1) h = h.slice(0, pct);
  if (h === '::1' || h === '::' || h === '0:0:0:0:0:0:0:1') return true;
  if (ipv6Blocked(h)) return true;
  // IPv4-mapped/compat ::ffff:a.b.c.d or ::a.b.c.d (or expanded 0:0:0:0:0:ffff:a.b.c.d)
  const mapped = h.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) {
    const v = ipv4ToInt(mapped[1]);
    if (v !== null && ipv4IntIsPrivate(v)) return true;
  }
  // WHATWG URL hex-normalized IPv4-mapped/compat ::ffff:xxxx:yyyy or ::xxxx:yyyy
  const mappedHex = h.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const v = ((parseInt(mappedHex[1], 16) << 16) | parseInt(mappedHex[2], 16)) >>> 0;
    if (ipv4IntIsPrivate(v)) return true;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true; // fe80::/10 link-local
  return false;
}

const OWN_MEDIA_APEX = 'nymchat.app';

function isOwnMediaHost(urlStr, request) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/\.$/, '');
    if (host === OWN_MEDIA_APEX || host.endsWith('.' + OWN_MEDIA_APEX)) return true;
    const self = request && request.url ? new URL(request.url).hostname.toLowerCase() : '';
    return !!self && host === self;
  } catch {
    return false;
  }
}

function isPrivateUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    // Reject embedded credentials (userinfo@host smuggling).
    if (parsed.username || parsed.password) return true;
    let host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host) return true;
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    if (host.endsWith('.local') || host.endsWith('.internal')) return true;
    if (host.includes(':')) return ipv6IsPrivate(parsed.hostname.toLowerCase());
    const v = ipv4ToInt(host);
    if (v !== null) return ipv4IntIsPrivate(v);
    return false;
  } catch {
    return true;
  }
}

const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const DNS_CACHE_TTL = 300000;
const dnsPrivateCache = new Map(); // host -> { isPrivate, exp }

async function hostResolvesPrivate(rawHost) {
  const host = String(rawHost || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  const now = Date.now();
  const cached = dnsPrivateCache.get(host);
  if (cached && cached.exp > now) return cached.isPrivate;
  let isPrivate = false;
  let failed = false;
  try {
    const answers = await Promise.all(['A', 'AAAA'].map(async (type) => {
      const resp = await fetch(`${DOH_URL}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { Accept: 'application/dns-json' },
        cf: { cacheTtl: 300 },
      });
      if (!resp.ok) throw new Error('DoH ' + resp.status);
      const data = await resp.json();
      return Array.isArray(data.Answer) ? data.Answer : [];
    }));
    for (const ans of [...answers[0], ...answers[1]]) {
      if (!ans || typeof ans.data !== 'string') continue;
      const record = ans.data.trim();
      if (ans.type === 1) {
        const v = ipv4ToInt(record);
        if (v !== null && ipv4IntIsPrivate(v)) isPrivate = true;
      } else if (ans.type === 28) {
        if (ipv6IsPrivate(record)) isPrivate = true;
      }
    }
  } catch {
    failed = true;
  }
  if (failed) return true;
  dnsPrivateCache.set(host, { isPrivate, exp: now + DNS_CACHE_TTL });
  if (dnsPrivateCache.size > 5000) {
    for (const [k, v] of dnsPrivateCache) {
      if (v.exp <= now) dnsPrivateCache.delete(k);
    }
  }
  return isPrivate;
}

function hostNeedsDnsCheck(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host.includes(':')) return false; // IPv6 literal: string-checked.
    return ipv4ToInt(host) === null; // IPv4 literal: string-checked.
  } catch {
    return false;
  }
}

async function ssrfSafeFetch(targetUrl, init = {}, maxRedirects = 4) {
  let current = targetUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    if (isPrivateUrl(current)) {
      const e = new Error('Blocked: private/local address in redirect chain');
      e.ssrfBlocked = true;
      throw e;
    }
    if (hostNeedsDnsCheck(current) && await hostResolvesPrivate(new URL(current).hostname)) {
      const e = new Error('Blocked: hostname resolves to a private/local address');
      e.ssrfBlocked = true;
      throw e;
    }
    const resp = await fetch(current, { ...init, redirect: 'manual' });
    const status = resp.status;
    if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
      const loc = resp.headers.get('location');
      if (!loc) return resp;
      try {
        current = new URL(loc, current).toString();
      } catch {
        const e = new Error('Invalid redirect location');
        e.ssrfBlocked = true;
        throw e;
      }
      continue;
    }
    return resp;
  }
  const e = new Error('Too many redirects');
  e.ssrfBlocked = true;
  throw e;
}

// Aborts once maxBytes is exceeded instead of buffering the whole body.
async function readBounded(resp, maxBytes) {
  const cl = parseInt(resp.headers.get('content-length') || '', 10);
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try { reader.cancel(); } catch {}
      return null;
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      ...CORS_HEADERS,
    },
  });
}
