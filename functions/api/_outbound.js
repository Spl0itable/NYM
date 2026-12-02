import { verifyBadge, authorityPubkey } from './_attest.js';
import { nymbotPubkeys } from './_spam.js';
import { cacheRateTake, cacheRateKnownOver } from './_shared.js';

const GATED_KINDS = new Set([20000, 23333]);
const SENDS_PER_MIN = { attested: 40, other: 20 };
const SEND_WINDOW_MS = 60000;
const SEND_BUCKETS_MAX = 5000;
const sendBuckets = new Map();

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

function localTake(key, perMin, now) {
  let b = sendBuckets.get(key);
  if (b) sendBuckets.delete(key);
  else b = { tokens: perMin, at: now };
  b.tokens = Math.min(perMin, b.tokens + Math.max(0, now - b.at) * perMin / SEND_WINDOW_MS);
  b.at = now;
  sendBuckets.set(key, b);
  if (sendBuckets.size > SEND_BUCKETS_MAX) sendBuckets.delete(sendBuckets.keys().next().value);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

function sendLimitRefuses(env, ev, tier, now, verify, keep) {
  const cls = tier === 'attested' ? 'attested' : 'other';
  const perMin = sendsPerMin(env, cls);
  if (perMin <= 0) return null;
  if (!verify(ev)) return 'invalid: bad signature';
  const pk = ev.pubkey.toLowerCase();
  const why = `restricted: channel message limit reached (${perMin} a minute)`;
  if (!localTake(cls + ':' + pk, perMin, now)) return why;
  const bucket = 'pool-channel-' + cls;
  if (cacheRateKnownOver(bucket, pk, 1, perMin, SEND_WINDOW_MS)) return why;
  keep(Promise.resolve().then(() => cacheRateTake(bucket, pk, 1, perMin, SEND_WINDOW_MS)).catch(() => true));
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

function _resetSendLimits() { sendBuckets.clear(); }

export { GATED_KINDS, SENDS_PER_MIN, outboundBadgeMode, outboundGate, _resetSendLimits };
