import { verifyBadge, authorityPubkey } from './_attest.js';
import { nymbotPubkeys } from './_spam.js';

const GATED_KINDS = new Set([20000, 23333]);
const SENDS_PER_MIN = { attested: 40, other: 20 };
const SEND_WINDOW_MS = 60000;
const SEND_KEYS_MAX = 5000;
const SEND_IDS_MAX = 200;
const SEND_CACHE_URL = 'https://nymchat-rate.invalid/sends/';
const sendKeys = new Map();
const sendSyncs = new Map();

function outboundBadgeMode(env) {
  const raw = env && typeof env.NYMCHAT_POOL_BADGE_MODE === 'string' ? env.NYMCHAT_POOL_BADGE_MODE.trim().toLowerCase() : '';
  return raw === 'off' || raw === 'log' ? raw : 'enforce';
}

function sendsPerMin(env, cls) {
  const name = cls === 'attested' ? 'NYMCHAT_POOL_ATTESTED_SENDS_PER_MIN' : 'NYMCHAT_POOL_CHANNEL_SENDS_PER_MIN';
  const raw = env && env[name];
  const n = raw === undefined || raw === null || raw === '' ? NaN : parseInt(String(raw), 10);
  return Number.isFinite(n) && n >= 0 ? n : SENDS_PER_MIN[cls];
}

function sentIds(key, now) {
  let ids = sendKeys.get(key);
  if (ids) sendKeys.delete(key);
  else ids = new Map();
  sendKeys.set(key, ids);
  if (sendKeys.size > SEND_KEYS_MAX) sendKeys.delete(sendKeys.keys().next().value);
  for (const [id, at] of ids) if (at + SEND_WINDOW_MS <= now) ids.delete(id);
  return ids;
}

function parseSentIds(text, now) {
  const out = new Map();
  let obj = null;
  try { obj = JSON.parse(text); } catch { return out; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const id of Object.keys(obj)) {
    if (out.size >= SEND_IDS_MAX) break;
    const at = obj[id];
    if (/^[0-9a-f]{64}$/.test(id) && Number.isFinite(at) && at + SEND_WINDOW_MS > now) out.set(id, Math.min(at, now));
  }
  return out;
}

async function syncSentIds(key) {
  const req = new Request(SEND_CACHE_URL + encodeURIComponent(key), { method: 'GET' });
  let shared = null;
  try {
    const hit = await caches.default.match(req);
    if (hit) shared = parseSentIds(await hit.text(), Date.now());
  } catch { }
  const now = Date.now();
  const ids = sentIds(key, now);
  if (shared) for (const [id, at] of shared) if (!ids.has(id) && ids.size < SEND_IDS_MAX) ids.set(id, at);
  let changed = !shared;
  const body = {};
  for (const [id, at] of ids) {
    body[id] = at;
    if (shared && !shared.has(id)) changed = true;
  }
  if (!changed || ids.size === 0) return;
  try {
    await caches.default.put(req, new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + Math.ceil(SEND_WINDOW_MS / 1000) }
    }));
  } catch { }
}

function shareSentIds(key) {
  if (typeof caches === 'undefined' || !caches || !caches.default) return Promise.resolve();
  const running = sendSyncs.get(key);
  if (running && running.waiting) return running.done;
  const next = { waiting: true, done: null };
  next.done = (running ? running.done : Promise.resolve())
    .then(() => { next.waiting = false; return syncSentIds(key); })
    .catch(() => null)
    .then(() => { if (sendSyncs.get(key) === next) sendSyncs.delete(key); });
  sendSyncs.set(key, next);
  return next.done;
}

function sendLimitRefuses(env, ev, tier, now, verify, keep) {
  const cls = tier === 'attested' ? 'attested' : 'other';
  const perMin = sendsPerMin(env, cls);
  if (perMin <= 0) return null;
  if (!verify(ev)) return 'invalid: bad signature';
  const key = cls + ':' + ev.pubkey.toLowerCase();
  const ids = sentIds(key, now);
  if (ids.has(ev.id)) return null;
  if (ids.size >= perMin) return `restricted: channel message limit reached (${perMin} a minute)`;
  ids.set(ev.id, now);
  keep(shareSentIds(key));
  return null;
}

function outboundGate(env, opts) {
  const o = opts || {};
  const mode = outboundBadgeMode(env);
  const authority = mode === 'off' ? null : authorityPubkey(env);
  const verify = typeof o.verify === 'function' ? o.verify : () => false;
  const keep = typeof o.keep === 'function' ? o.keep : () => { };
  const log = o.log || console;
  const label = o.label || 'Pool';
  return {
    mode,
    check(ev, nowMs) {
      if (!ev || typeof ev !== 'object' || !GATED_KINDS.has(ev.kind) || typeof ev.pubkey !== 'string') return null;
      if (nymbotPubkeys(env).has(ev.pubkey) && verify(ev)) return null;
      const now = typeof nowMs === 'number' ? nowMs : Date.now();
      const tags = Array.isArray(ev.tags) ? ev.tags : [];
      const tag = tags.find((t) => Array.isArray(t) && t[0] === 'nymattest' && typeof t[1] === 'string');
      const verified = tag && authority ? verifyBadge(tag[1], ev.pubkey, authority, now) : null;
      if (authority && !verified) {
        const why = tag ? 'invalid badge' : 'no badge';
        log.log(`${label} ${mode === 'enforce' ? 'refused' : 'would refuse'} event ${ev.id || '-'} (${why}) kind=${ev.kind} pubkey=${ev.pubkey || '-'}`);
        if (mode === 'enforce') return `restricted: attestation badge required (${why})`;
      }
      return sendLimitRefuses(env, ev, verified ? verified.tier : '', now, verify, keep);
    }
  };
}

function _resetSendLimits() { sendKeys.clear(); sendSyncs.clear(); }

export { GATED_KINDS, SENDS_PER_MIN, outboundBadgeMode, outboundGate, _resetSendLimits };
