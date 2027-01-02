// Multiplexed relay pool: one client socket fans out to many relays, deduping frames by string extraction.

import { getEventHash, schnorr, ipv6Blocked, ipv6NetKey, cacheRateTake, cacheRateKnownOver, earlyHoldTake, earlyHoldGive, sha256, hostNeedsDnsCheck, hostAddressScope, shouldCheckRelayDns } from './_shared.js';
import { archiveChannelKey } from './_channel-key.js';
import { isEncryptedBlobChannelEvent } from './_encrypted-blob.js';
import { isBridgeBlockedEvent, isBridgeBlockedFrame } from './_bridge-block.js';
import { isNymchatClient, clientOriginAllowed } from './_client.js';
import { closestRelayUrls, loadGeoDirectory } from './_georelays.js';
import { filterSet, frameHit, eventHit, noteReport, packHit, reportEventIds, reportIdsCheckable, reportTargetsArchived } from './_filters.js';
import { spamEngine, ioReserve, reviewSpamReport, hiddenEventIds, badgeGateRefuses, badgeTierFor, noteBadgedSender, nymOnlyKind, nymOnlyRefused, nymbotPubkeys, nymbotWhoHereReply } from './_spam.js';
import { outboundGate } from './_outbound.js';
import { parse as parseBitchatReaction } from './_bitchat-react.js';

function bytesHex(b) {
  let out = '';
  for (let i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
  return out;
}


// Reject private/loopback/link-local relay hosts so the proxy can't reach internal services (SSRF).
function isPrivateRelayHost(hostname) {
  let host = (hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  let h6 = host;
  if (h6.startsWith('[') && h6.endsWith(']')) h6 = h6.slice(1, -1);
  const pct = h6.indexOf('%');
  if (pct !== -1) h6 = h6.slice(0, pct);
  if (host.includes(':') || h6.includes(':')) {
    if (h6 === '::1' || h6 === '::' || h6 === '0:0:0:0:0:0:0:1') return true;
    if (ipv6Blocked(h6)) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(h6)) return true;     // fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(h6)) return true;     // fe80::/10
    const m = h6.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (m) {
      host = m[1];
    } else {
      const mh = h6.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (mh) {
        const hi = parseInt(mh[1], 16), lo = parseInt(mh[2], 16);
        host = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      } else {
        return false;
      }
    }
  }
  const parts = host.split('.');
  if (parts.length <= 4 && parts.every((p) => p !== '' && (/^0x[0-9a-f]+$/i.test(p) || /^0[0-7]+$/.test(p) || /^[0-9]+$/.test(p)))) {
    if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
    const a = +parts[0], b = +parts[1], c = +parts[2], d = +parts[3];
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
  }
  return false;
}

const POOL_MAX_UPSTREAMS = 64;

function canonicalRelayUrl(url) {
  if (typeof url !== 'string' || url.length > 512) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'wss:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.port && parsed.port !== '443') return null;
  if (isPrivateRelayHost(parsed.hostname)) return null;
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return 'wss://' + parsed.hostname + path;
}

class TokenBucket {
  constructor(capacity, perMinute, now) {
    this.capacity = capacity;
    this.rate = perMinute / 60000;
    this.tokens = capacity;
    this.at = typeof now === 'number' ? now : Date.now();
  }

  take(n, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const units = typeof n === 'number' ? n : 1;
    this.tokens = Math.min(this.capacity, this.tokens + Math.max(0, t - this.at) * this.rate);
    this.at = t;
    if (this.tokens < units - 1e-9) return false;
    this.tokens -= units;
    return true;
  }
}

const COVER_WAITING_MAX = 40;
const MAX_COVER_FRAME = 64 * 1024;

function coverFrame(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.max(1, Math.ceil((length - 12) / 2))));
  let pad = '';
  for (const b of bytes) pad += (b < 16 ? '0' : '') + b.toString(16);
  return '["COVER","' + pad + '"]';
}

const EVENT_FRAME_KEYS = ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'];
const RX_EVENT_KEY = /"(id|pubkey|created_at|kind|tags|content|sig)"(\s*):(\s*)/g;

function eventFrameCanonical(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('["EVENT","')) return false;
  const n = raw.length;
  if (raw.charCodeAt(n - 1) !== 93 || raw.charCodeAt(n - 2) !== 125) return false;
  let i = 10;
  while (i < n) {
    const c = raw.charCodeAt(i);
    if (c === 34) break;
    if (c === 92 || c === 123) return false;
    i++;
  }
  if (raw.charCodeAt(i + 1) !== 44 || raw.charCodeAt(i + 2) !== 123) return false;
  const seen = new Set();
  RX_EVENT_KEY.lastIndex = i + 2;
  let m;
  while ((m = RX_EVENT_KEY.exec(raw)) !== null) {
    if (m[2] || m[3] || seen.has(m[1])) return false;
    seen.add(m[1]);
  }
  return seen.size === EVENT_FRAME_KEYS.length;
}

function canonicalEventFrame(raw) {
  if (eventFrameCanonical(raw)) return raw;
  let msg;
  try { msg = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(msg) || msg.length !== 3 || msg[0] !== 'EVENT' || typeof msg[1] !== 'string') return null;
  const ev = msg[2];
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
  const out = JSON.stringify(['EVENT', msg[1], ev]);
  return eventFrameCanonical(out) ? out : null;
}

const RELAY_MESSAGE_TYPES = new Set(['EVENT', 'OK', 'EOSE', 'NOTICE', 'CLOSED', 'AUTH']);

function reframeRelayMessage(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(msg) || typeof msg[0] !== 'string' || !RELAY_MESSAGE_TYPES.has(msg[0])) return null;
  return JSON.stringify(msg);
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
const VERIFIED_SIG_MAX = 20000;
const verifiedSigs = new Map();

function wellFormedEvent(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  if (typeof ev.id !== 'string' || !HEX64.test(ev.id)) return false;
  if (typeof ev.pubkey !== 'string' || !HEX64.test(ev.pubkey)) return false;
  if (typeof ev.sig !== 'string' || !HEX128.test(ev.sig)) return false;
  if (!Number.isSafeInteger(ev.kind) || ev.kind < 0) return false;
  if (!Number.isSafeInteger(ev.created_at) || ev.created_at < 0) return false;
  if (typeof ev.content !== 'string' || !Array.isArray(ev.tags)) return false;
  for (const t of ev.tags) {
    if (!Array.isArray(t)) return false;
    for (const v of t) if (typeof v !== 'string') return false;
  }
  return true;
}

function verifySignedEvent(ev) {
  if (!wellFormedEvent(ev)) return false;
  try {
    if (getEventHash(ev) !== ev.id) return false;
    if (verifiedSigs.get(ev.id) === ev.sig) return true;
    if (!schnorr.verify(ev.sig, ev.id, ev.pubkey)) return false;
  } catch { return false; }
  verifiedSigs.set(ev.id, ev.sig);
  if (verifiedSigs.size > VERIFIED_SIG_MAX) verifiedSigs.delete(verifiedSigs.keys().next().value);
  return true;
}

function verifiedEventJson(objJson, expectId) {
  if (typeof objJson !== 'string') return null;
  let ev;
  try { ev = JSON.parse(objJson); } catch { return null; }
  if (expectId && (!ev || ev.id !== expectId)) return null;
  return verifySignedEvent(ev) ? ev : null;
}

function eventExpired(ev, nowSec) {
  if (!ev || !Array.isArray(ev.tags)) return false;
  return ev.tags.some((t) => Array.isArray(t) && t[0] === 'expiration' && typeof t[1] === 'string' && /^\d+$/.test(t[1]) && Number(t[1]) <= nowSec);
}

function validatedPowBits(ev) {
  if (!ev || typeof ev.id !== 'string' || !Array.isArray(ev.tags)) return 0;
  const nonce = ev.tags.find((t) => Array.isArray(t) && t[0] === 'nonce');
  if (!nonce || typeof nonce[2] !== 'string' || !/^\d{1,3}$/.test(nonce[2])) return 0;
  const target = parseInt(nonce[2], 10);
  if (target <= 0 || target > 64) return 0;
  let bits = 0;
  for (let i = 0; i < ev.id.length; i++) {
    const v = parseInt(ev.id[i], 16);
    if (v === 0) { bits += 4; continue; }
    bits += Math.clz32(v) - 28;
    break;
  }
  return bits >= target ? target : 0;
}

const ARCHIVE_DELETED_MAX = 2000;
const archiveDeleted = new Set();

function noteArchiveDeletion(ids, pubkey) {
  const fresh = [];
  if (typeof pubkey !== 'string' || !pubkey) return fresh;
  for (const id of ids) {
    const key = id + pubkey;
    if (!archiveDeleted.delete(key)) fresh.push(id);
    archiveDeleted.add(key);
  }
  while (archiveDeleted.size > ARCHIVE_DELETED_MAX) archiveDeleted.delete(archiveDeleted.values().next().value);
  return fresh;
}

function deletedByAuthor(id, pubkey) {
  return typeof id === 'string' && typeof pubkey === 'string' && !!pubkey && archiveDeleted.has(id + pubkey);
}

const ARCHIVE_RATE_WINDOW_MS = 60000;
const ARCHIVE_RATE_MAX_KEYS = 5000;
const ARCHIVE_RATE_LIMITS = { channel: 30, reaction: 60, record: 20, emoji: 6 };
const archiveRates = new Map();
let archiveRateEntries = 0;

function archiveRateClass(kind) {
  if (kind === 20000 || kind === 23333) return 'channel';
  if (kind === 7) return 'reaction';
  if (kind === 30030 || kind === 10030) return 'emoji';
  return 'record';
}

function archiveRateTag(eventId) {
  let tag = 0x811c9dc5;
  for (let i = 0; i < eventId.length; i++) {
    tag ^= eventId.charCodeAt(i);
    tag = Math.imul(tag, 0x01000193);
  }
  return tag;
}

function archiveRateSweep(t) {
  for (const [key, log] of archiveRates) {
    if (archiveRates.size <= ARCHIVE_RATE_MAX_KEYS && log.length && log[log.length - 1][0] > t - ARCHIVE_RATE_WINDOW_MS) break;
    archiveRateEntries -= log.length;
    archiveRates.delete(key);
  }
}

function archiveRateOk(pubkey, kind, eventId, now) {
  if (typeof pubkey !== 'string' || !pubkey || typeof eventId !== 'string' || eventId.length < 8) return false;
  const cls = archiveRateClass(kind);
  const t = typeof now === 'number' ? now : Date.now();
  const key = cls + ':' + pubkey;
  const tag = archiveRateTag(eventId);
  const had = archiveRates.get(key);
  const log = had ? had.filter((e) => e[0] > t - ARCHIVE_RATE_WINDOW_MS) : [];
  if (had) {
    archiveRateEntries += log.length - had.length;
    archiveRates.set(key, log);
  }
  if (log.some((e) => e[1] === tag)) return true;
  if (log.length >= ARCHIVE_RATE_LIMITS[cls]) return false;
  log.push([t, tag]);
  archiveRateEntries++;
  archiveRates.delete(key);
  archiveRates.set(key, log);
  archiveRateSweep(t);
  return true;
}

function archiveRateStats() {
  return { keys: archiveRates.size, entries: archiveRateEntries, maxKeys: ARCHIVE_RATE_MAX_KEYS };
}

const ARCHIVE_JSON_MAX = { 20000: 32768, 23333: 32768, 7: 4096, 30078: 32768, 30030: 65536, 10030: 65536 };
const VOUCH_JSON_MAX = 65536;
const ARCHIVE_FUTURE_SKEW_S = 600;

function clientIpKey(request) {
  let ip = '';
  try { ip = (request && request.headers && request.headers.get('CF-Connecting-IP')) || ''; } catch { ip = ''; }
  ip = String(ip).trim().slice(0, 64);
  if (!ip) return '';
  if (ip.includes(':')) return ipv6NetKey(ip) || ip;
  return ip;
}

function sanitizeChannelKey(name) {
  if (typeof name !== 'string') return '';
  if (/\s/.test(name)) return '';
  const clean = name.toLowerCase().replace(/[^\p{L}\p{N}_\-.]/gu, '');
  return clean.length <= 80 ? clean : archiveChannelKey(clean);
}

const RX_GEOHASH_KEY = /^[0-9bcdefghjkmnpqrstuvwxyz]{1,12}$/;
const CHANNEL_POLL_TOPICS = new Set(['nym-poll', 'nym-poll-vote']);
const RECORD_CHANNEL_KEYS = new Set(['nym-vouches', 'nym-pq']);

function channelKeyFor(kind, getTag) {
  if (kind === 20000) {
    const key = sanitizeChannelKey(getTag('g'));
    return RX_GEOHASH_KEY.test(key) ? key : '';
  }
  if (kind === 23333) {
    const key = sanitizeChannelKey(getTag('d'));
    return key && !RX_GEOHASH_KEY.test(key) ? key : '';
  }
  const g = getTag('g');
  if (g) {
    const key = sanitizeChannelKey(g);
    if (RX_GEOHASH_KEY.test(key)) return key;
    return kind === 30078 && CHANNEL_POLL_TOPICS.has(getTag('t')) && !RECORD_CHANNEL_KEYS.has(key) ? key : '';
  }
  return sanitizeChannelKey(getTag('d'));
}

function evTagReader(ev) {
  const tags = ev && Array.isArray(ev.tags) ? ev.tags : [];
  return (n) => {
    const t = tags.find((x) => Array.isArray(x) && x[0] === n && typeof x[1] === 'string');
    return t ? t[1] : null;
  };
}

function spamEngineJob(ev, kind, sig) {
  const getTag = evTagReader(ev);
  const nymTag = getTag('n');
  let mentions = 0;
  for (const t of ev.tags) if (t[0] === 'p' && mentions < 64) mentions++;
  return {
    id: ev.id,
    kind,
    pubkey: ev.pubkey,
    content: ev.content,
    verified: true,
    pow: validatedPowBits(ev),
    nym: nymTag ? nymTag.replace(/#[a-fA-F0-9]{4}$/, '') : '',
    badgeTag: getTag('nymattest') || '',
    reply: ev.tags.some((t) => t[0] === 'e'),
    quote: ev.tags.some((t) => t[0] === 'nymquote'),
    mentions,
    channel: channelKeyFor(kind, getTag),
    createdAt: ev.created_at * 1000,
    localScore: sig.score,
    copies: sig.copies,
    event: ev
  };
}

const POOL_CONNECTS_PER_IP_MIN = 120;
const POOL_EVENTS_PER_IP_MIN = 1200;
const POOL_IP_CHARGE_BATCH = 20;
const POOL_RATE_CHECK_WAIT_MS = 5000;
const POOL_EARLY_FRAMES_MAX = 1000;
const POOL_EARLY_CHARS_MAX = 2 * 1024 * 1024;
const RX_RELAYS_FRAME = /^\[\s*"RELAYS"/;
const CONNECT_LIMIT_CODE = 1013;
const CONNECT_LIMIT_REASON = 'rate-limited: too many connections';

function connectLimiter(bucket) {
  const inFlight = new Map();
  return {
    knownOver(ipKey) {
      return !!ipKey && cacheRateKnownOver(bucket, ipKey, 1 + (inFlight.get(ipKey) || 0), POOL_CONNECTS_PER_IP_MIN, 60000);
    },
    allowed(ipKey) {
      if (!ipKey) return Promise.resolve(true);
      inFlight.set(ipKey, (inFlight.get(ipKey) || 0) + 1);
      let timer = null;
      const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(true), POOL_RATE_CHECK_WAIT_MS); });
      const checked = cacheRateTake(bucket, ipKey, 1, POOL_CONNECTS_PER_IP_MIN, 60000).catch(() => true);
      return Promise.race([checked, waited]).finally(() => {
        if (timer) clearTimeout(timer);
        const left = (inFlight.get(ipKey) || 1) - 1;
        if (left > 0) inFlight.set(ipKey, left);
        else inFlight.delete(ipKey);
      });
    }
  };
}

const poolConnects = connectLimiter('pool-connect');

function eventBudget() {
  return new TokenBucket(200, 120);
}

export {
  isPrivateRelayHost, POOL_MAX_UPSTREAMS, canonicalRelayUrl, TokenBucket, eventFrameCanonical,
  canonicalEventFrame, reframeRelayMessage, verifySignedEvent, verifiedEventJson, validatedPowBits,
  archiveRateOk, archiveRateStats, clientIpKey, channelKeyFor, evTagReader, spamEngineJob,
  connectLimiter, CONNECT_LIMIT_CODE, CONNECT_LIMIT_REASON, eventBudget
};

export async function onRequest(context) {
  const { request, env } = context;

  const upgradeHeader = request.headers.get('Upgrade');
  if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }
  if (!clientOriginAllowed(request, env)) {
    return new Response('Forbidden', { status: 403 });
  }
  const ipKey = clientIpKey(request);
  if (poolConnects.knownOver(ipKey)) {
    return new Response('Too Many Requests', { status: 429 });
  }

  const clientIsNymchat = isNymchatClient(request, env);
  function proxyHost(req) {
    try { return new URL(req.url).hostname.toLowerCase().slice(0, 120); } catch { return ''; }
  }
  const proxySecret = env && env.NYMCHAT_PROXY_SECRET ? env.NYMCHAT_PROXY_SECRET : null;
  const filterReserve = () => ioReserve(context);
  const gateLoad = filterSet(env, filterReserve);
  let gate = null;
  const spam = spamEngine(env, context);
  let sockHeld = null;
  let sockHeldPubkey = '';
  const reviewedOk = new Set();

  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();

  const upstreams = new Map();       // relayUrl -> { ws, type, status, eventCount, handled }
  const activeSubscriptions = new Map(); // subId -> raw JSON string of the REQ message
  const subRelays = new Map();       // subId -> Set<relayUrl> the REQ was sent to
  const seenEvents = new Map();      // eventId -> 1
  const seenOKs = new Set();         // eventId (only forward first OK per event)
  const seenEOSE = new Set();        // subId (only forward first EOSE per subscription)
  const relayLatency = new Map();    // relayUrl -> latency ms
  let dmRelays = [];
  const relayRole = new Map();       // relayUrl -> 'critical' | 'geo'
  const subRole = new Map();         // subId -> 'critical' | 'geo' | 'all'
  const splitChildren = new Map();   // parentSubId -> [{ childSubId, rawChild, filters }, ...]
  const childToParent = new Map();   // childSubId -> parentSubId
  const kindBlacklist = new Map();
  const clientKindBlacklist = new Map();
  const writeRefused = new Map();
  const wroteKinds = new Map();
  const WROTE_KINDS_MAX = 2000;
  const closedKindRetries = new Map();   // relayUrl+'\n'+parentSubId -> resend count
  const subFilters = new Map();
  const refusedShapes = new Map();
  let serverOpen = true;

  const CLIENT_FRAME_MAX = 512 * 1024;
  const UPSTREAM_FRAME_MAX = 1024 * 1024;
  const MAX_ACTIVE_SUBS = 64;
  const MAX_REQ_FILTERS = 30;
  const MAX_SUB_ID = 128;
  const MAX_RELAY_LIST = 256;
  const MAX_KIND_BLACKLIST_RELAYS = 256;
  const MAX_KIND_BLACKLIST_KINDS = 64;
  const PENDING_GEO_PER_RELAY = 50;
  const HELD_EARLY_MAX = 16;
  const HELD_EARLY_MS = 20000;
  const MAX_PERMANENTLY_SKIPPED = 1000;
  const FORGED_FRAME_LIMIT = 10;
  const eventBucket = eventBudget();
  const reqBucket = new TokenBucket(200, 120);
  const coverBucket = new TokenBucket(48, 24);
  let coverWaiting = 0;
  const relaysBucket = new TokenBucket(10, 10);
  const connectBucket = new TokenBucket(128, 64);
  const subActivity = new Map();
  const forgedByRelay = new Map();
  let ipEventUnits = 0;
  let ipEventBlockedUntil = 0;

  const DEDUP_MAX = 50000;
  let dedupCounter = 0;

  const CHANNELS_DB = env && env.DB_CHANNELS;
  const archiveEnabled = !!(CHANNELS_DB && typeof CHANNELS_DB.prepare === 'function');
  const CHANNEL_EVENT_MAX = 64 * 1024;
  const ARCHIVE_FLUSH_MAX = 400;
  const ARCHIVE_BATCH = 100;
  const archiveBuf = new Map();   // eventId -> { id, channel, kind, pubkey, created_at, json }

  // NIP-30 emoji lists (kind 30030 packs, 10030 user lists).
  const EMOJI_EVENT_MAX = 64 * 1024;
  const emojiBuf = new Map();     // coord -> { coord, kind, pubkey, d, created_at, json }
  let emojiSchemaReady = false;
  const isArchivableEmojiKind = (k) => k === 30030 || k === 10030;

  function trimDedup() {
    if (++dedupCounter < 500) return;
    dedupCounter = 0;
    if (seenEvents.size > DEDUP_MAX) {
      const toDelete = seenEvents.size - DEDUP_MAX;
      let deleted = 0;
      for (const key of seenEvents.keys()) {
        if (deleted >= toDelete) break;
        seenEvents.delete(key);
        deleted++;
      }
    }
    if (seenOKs.size > 2000) {
      let deleted = 0;
      for (const key of seenOKs) {
        if (deleted >= 1000) break;
        seenOKs.delete(key);
        deleted++;
      }
    }
    if (seenEOSE.size > 500) {
      let deleted = 0;
      for (const key of seenEOSE) {
        if (deleted >= 250) break;
        seenEOSE.delete(key);
        deleted++;
      }
    }
  }

  // Periodic POOL:PING prevents the Cloudflare idle timeout.
  let keepaliveTimer = setInterval(() => {
    try {
      if (serverOpen && server.readyState === 1) {
        server.send(JSON.stringify(['POOL:PING', Date.now()]));
        try { spam.tick(); } catch {}
        filterSet(env, filterReserve).then((s) => { gate = s; }, () => { });
        runArchive(loadGeoDirectory().then((d) => { if (d) geoDirectory = d; }, () => null));
        runArchive(flushArchive());
        runArchive(flushEmojiArchive());
        probeQuietUpstreams();
      } else {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    } catch {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  }, 30000);

  // Relays that must never be banned, skipped, or backed off.
  const APP_RELAY = 'wss://relay.nymchat.app';
  const WRITE_ONLY_RELAYS = new Set(['wss://sendit.nosflare.com']);

  const failedRelays = new Map();      // relayUrl -> { failedAt, attempts }
  const FAILED_COOLDOWN = 60000;
  const MAX_BACKOFF = 180000;

  const reconnectAttempts = new Map();
  const everConnected = new Set();
  const STABLE_SESSION_MS = 15000;
  const RECONNECT_BASE_MS = 3000;
  const RECONNECT_CAP_MS = 120000;

  const pendingReconnect = new Set();
  const reconnectTimers = new Map();
  // Relays that returned auth-required / unsupported-query CLOSED; never reconnect.
  const permanentlySkipped = new Set();

  // Map<relayUrl, Array<geoMsg string>> of GEO_EVENTs waiting for geo relays to connect.
  const pendingGeoEvents = new Map();
  const heldEarly = [];

  // Cloudflare allows only 6 connections establishing at once, so queue the rest to avoid connect timeouts.
  let connectionTimer = null;
  let connectionQueue = [];
  const MAX_CONCURRENT_CONNECTS = 6;
  const MAX_UPSTREAMS = POOL_MAX_UPSTREAMS;
  let inFlightConnects = 0;
  const pendingConnect = new Set();

  let statusTimer = null;
  function schedulePoolStatus() {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      sendPoolStatus();
    }, 300);
  }

  function sendToClient(data) {
    try {
      if (serverOpen && server.readyState === 1) {
        server.send(typeof data === 'string' ? data : JSON.stringify(data));
      }
    } catch {
    }
  }

  function trySendToClient(data) {
    if (!serverOpen || server.readyState !== 1) return true;
    try {
      server.send(data);
      return true;
    } catch {
      return false;
    }
  }

  function answerCover(size) {
    const reply = (ms, length) => {
      if (coverWaiting >= COVER_WAITING_MAX) return;
      coverWaiting++;
      setTimeout(() => {
        coverWaiting--;
        sendToClient(coverFrame(length));
      }, ms);
    };
    reply(60 + Math.random() * 300, 96 + Math.floor(Math.random() * 24));
    if (Math.random() < 0.5) reply(1500 + Math.random() * 20000, size);
  }

  function sendPoolStatus() {
    const connected = [];
    const latency = {};
    upstreams.forEach((info, url) => {
      if (info.status === 'connected') connected.push(url);
    });
    // Latency only for connected relays; the client tracks its own post-dedup event counts.
    relayLatency.forEach((ms, url) => {
      if (connected.includes(url)) latency[url] = ms;
    });
    sendToClient(JSON.stringify(['POOL:STATUS', {
      connected,
      count: connected.length,
      latency,
      badgeGate: spam.badgeGate(),
      unbadged: droppedUnbadgedCount,
      droppedSpam: droppedSpamCount,
      droppedForged: droppedForgedCount
    }]));
  }

  function shouldSkipRelay(relayUrl) {
    if (relayUrl === APP_RELAY) return false;
    // Relays that rejected us (auth-required, unsupported filters) won't recover; don't retry.
    if (permanentlySkipped.has(relayUrl)) return true;
    const failure = failedRelays.get(relayUrl);
    if (failure) {
      const backoff = Math.min(FAILED_COOLDOWN * Math.pow(2, failure.attempts - 1), MAX_BACKOFF);
      if (Date.now() - failure.failedAt < backoff) return true;
      failedRelays.delete(relayUrl);
    }
    return false;
  }

  function isPermanentRejection(reason) {
    if (typeof reason !== 'string') return false;
    return /auth[\s\-_:]*required/i.test(reason)
      || /\bauthentic/i.test(reason)
      || /nip-?42/i.test(reason)
      || /\bblocked\b/i.test(reason)
      || /\bbanned\b/i.test(reason)
      || /\brestricted\b/i.test(reason)
      || /\bforbidden\b/i.test(reason)
      || /\bunauthorized\b/i.test(reason)
      || /\bunsupported\b/i.test(reason)
      || /payment[\s\-_:]*required/i.test(reason)
      || /\bpaid\b/i.test(reason)
      || /\bpow\b/i.test(reason)
      || /\bprotected\b/i.test(reason)
      || /must have ['"]?h['"]?,?\s*['"]?e['"]?\s*or\s*['"]?a['"]?\s*tag/i.test(reason)
      || /\binvalid query\b/i.test(reason)
      || /\bNIP[\s\-_:]*\d+\b/i.test(reason)
      || /\bnot\s+whitelisted\b/i.test(reason)
      || /\bauthor[\s\-_]+banned\b/i.test(reason)
      || /\bnot\s+allowed\b/i.test(reason)
      || /(does\s+not\s+have\s+permission|no\s+permission|permission\s+to\s+write)/i.test(reason)
      || /\bonly\s+members\b/i.test(reason)
      || /out\s+of\s+time\b/i.test(reason)
      || /\btop[\s\-]?up\b/i.test(reason)
      || /\baccepted\s+(repository|event)\b/i.test(reason)
      || /\bmust\s+reference\b/i.test(reason)
      || /\bweb\s+of\s+trust\b/i.test(reason)
      || /\bpolicy\s+violated\b/i.test(reason)
      || /\blow\s+trust\b/i.test(reason);
  }

  function isUnsupportedKind(reason) {
    if (typeof reason !== 'string') return false;
    return /kinds?\s*not\s*supported/i.test(reason)
      || /\bNIP[\s\-_:]*\d+\b/i.test(reason)
      || /\bkinds?[\s\-_:]*\d+\b/i.test(reason);
  }

  function extractRejectedKind(reason) {
    if (typeof reason !== 'string') return null;
    let m = reason.match(/\bNIP[\s\-_:]*(\d+)\b/i);
    if (m) return parseInt(m[1], 10);
    m = reason.match(/\bkinds?[\s\-_:]*(\d+)\b/i);
    if (m) return parseInt(m[1], 10);
    return null;
  }

  function stripKindsFromReq(rawReq, blockedKinds) {
    try {
      const reqMsg = JSON.parse(rawReq);
      if (!Array.isArray(reqMsg) || reqMsg[0] !== 'REQ') return null;
      const newFilters = [];
      let modified = false;
      for (let i = 2; i < reqMsg.length; i++) {
        const f = reqMsg[i];
        if (f && Array.isArray(f.kinds)) {
          const kept = f.kinds.filter(k => !blockedKinds.has(k));
          if (kept.length === f.kinds.length) {
            newFilters.push(f);
          } else if (kept.length > 0) {
            newFilters.push({ ...f, kinds: kept });
            modified = true;
          } else {
            modified = true;
          }
        } else {
          newFilters.push(f);
        }
      }
      if (!modified) return null;
      if (newFilters.length === 0) return '';
      return JSON.stringify(['REQ', reqMsg[1], ...newFilters]);
    } catch { return null; }
  }

  // Relays reject REQs with more than ~10 filters, so split into child subscriptions of <= MAX_FILTERS_PER_REQ.
  const MAX_FILTERS_PER_REQ = 10;

  function buildChildrenForParent(parentSubId, msg) {
    if (!Array.isArray(msg)) return null;
    const filters = msg.slice(2);
    if (filters.length <= MAX_FILTERS_PER_REQ) return null;
    const children = [];
    for (let i = 0; i < filters.length; i += MAX_FILTERS_PER_REQ) {
      const chunk = filters.slice(i, i + MAX_FILTERS_PER_REQ);
      const childSubId = `${parentSubId}~c${i / MAX_FILTERS_PER_REQ}`;
      const rawChild = JSON.stringify(['REQ', childSubId, ...chunk]);
      children.push({ childSubId, rawChild, filters: chunk });
    }
    return children;
  }

  function buildChildPayload(child, blockedKinds) {
    const filters = child.filters;
    if (!filters || filters.length === 0) return null;
    if (!blockedKinds || blockedKinds.size === 0) return child.rawChild;
    const newFilters = [];
    let modified = false;
    for (const f of filters) {
      if (f && Array.isArray(f.kinds)) {
        const kept = f.kinds.filter(k => !blockedKinds.has(k));
        if (kept.length === 0) { modified = true; continue; }
        if (kept.length < f.kinds.length) {
          newFilters.push({ ...f, kinds: kept });
          modified = true;
        } else {
          newFilters.push(f);
        }
      } else {
        newFilters.push(f);
      }
    }
    if (newFilters.length === 0) return null;
    if (!modified) return child.rawChild;
    return JSON.stringify(['REQ', child.childSubId, ...newFilters]);
  }

  function isAuthRejection(reason) {
    if (typeof reason !== 'string') return false;
    return /auth[\s\-_:]*required/i.test(reason) || /\bauthentic/i.test(reason) || /nip-?42/i.test(reason);
  }

  function isRateLimited(reason) {
    return typeof reason === 'string' && /rate[\s_-]?limit/i.test(reason);
  }

  function isScopedFilter(f) {
    return !!f && typeof f === 'object' && (Array.isArray(f['#p']) || Array.isArray(f.authors));
  }

  function reqShape(filters) {
    const masked = new Set(['authors', 'ids', '#p', '#e']);
    return (filters || []).map((f) => JSON.stringify(Object.keys(f || {})
      .filter((k) => k !== 'since' && k !== 'until' && k !== 'limit').sort()
      .map((k) => [k, masked.has(k) ? '*' : f[k]]))).sort().join('|');
  }

  function noteRefused(relayUrl, filters) {
    if (!filters || !filters.length) return;
    let set = refusedShapes.get(relayUrl);
    if (!set) {
      if (refusedShapes.size >= MAX_RELAY_LIST) refusedShapes.delete(refusedShapes.keys().next().value);
      set = new Set();
      refusedShapes.set(relayUrl, set);
    }
    if (set.size >= 32) set.delete(set.values().next().value);
    set.add(reqShape(filters));
  }

  const resplitChildFilters = new Map();
  const resplitByParent = new Map();
  const splittableRefused = new Set();

  function isSplittableRefusal(reason) {
    return typeof reason === 'string'
      && (/too many filters|max(imum)? (number of )?filters|filters? (limit|exceeded)/i.test(reason)
        || /auth-protected kinds/i.test(reason));
  }

  function noteSplittable(relayUrl, filters) {
    if (splittableRefused.size >= 4096) splittableRefused.delete(splittableRefused.values().next().value);
    splittableRefused.add(relayUrl + '\n' + reqShape(filters));
  }

  function refusedForSplit(relayUrl, filters) {
    return splittableRefused.has(relayUrl + '\n' + reqShape(filters));
  }

  function sendResplit(relayUrl, ws, parentSubId, filters, tag, blocked) {
    if (!filters || filters.length === 0) return false;
    if (relayRefuses(relayUrl, filters)) {
      if (filters.length < 2 || !refusedForSplit(relayUrl, filters)) return false;
      const mid = Math.ceil(filters.length / 2);
      const a = sendResplit(relayUrl, ws, parentSubId, filters.slice(0, mid), tag + 'a', blocked);
      const b = sendResplit(relayUrl, ws, parentSubId, filters.slice(mid), tag + 'b', blocked);
      return a || b;
    }
    const childSubId = `${parentSubId}~cr${tag}`;
    resplitChildFilters.set(childSubId, filters);
    childToParent.set(childSubId, parentSubId);
    let set = resplitByParent.get(parentSubId);
    if (!set) { set = new Set(); resplitByParent.set(parentSubId, set); }
    set.add(childSubId);
    const payload = buildChildPayload({ childSubId, filters, rawChild: JSON.stringify(['REQ', childSubId, ...filters]) }, blocked);
    if (payload === null) return false;
    try { ws.send(payload); return true; } catch { return false; }
  }

  function relayRefuses(relayUrl, filters) {
    const set = refusedShapes.get(relayUrl);
    return !!(set && set.size && filters && set.has(reqShape(filters)));
  }

  function isRelayWideRejection(reason) {
    if (typeof reason !== 'string') return false;
    return /auth[\s\-_:]*required/i.test(reason)
      || /\bauthentic/i.test(reason)
      || /nip-?42/i.test(reason)
      || /\bblocked\b/i.test(reason)
      || /\brestricted\b/i.test(reason)
      || /\bbanned\b/i.test(reason)
      || /\bforbidden\b/i.test(reason)
      || /\bunauthorized\b/i.test(reason)
      || /payment[\s\-_:]*required/i.test(reason)
      || /\bpaid\b/i.test(reason)
      || /must have ['"]?h['"]?,?\s*['"]?e['"]?\s*or\s*['"]?a['"]?\s*tag/i.test(reason)
      || /\binvalid query\b/i.test(reason)
      || /\bnot\s+whitelisted\b/i.test(reason)
      || /\bauthor[\s\-_]+banned\b/i.test(reason)
      || /\bnot\s+allowed\b/i.test(reason)
      || /(does\s+not\s+have\s+permission|no\s+permission|permission\s+to\s+write)/i.test(reason)
      || /\bonly\s+members\b/i.test(reason)
      || /out\s+of\s+time\b/i.test(reason)
      || /\btop[\s\-]?up\b/i.test(reason)
      || /\baccepted\s+(repository|event)\b/i.test(reason)
      || /\bmust\s+reference\b/i.test(reason)
      || /\bweb\s+of\s+trust\b/i.test(reason)
      || /\bpolicy\s+violated\b/i.test(reason)
      || /\bonly\s+(serves|accepts|supports)\b/i.test(reason)
      || /\blow\s+trust\b/i.test(reason);
  }

  function trackRelayFailure(relayUrl) {
    if (relayUrl === APP_RELAY) return;
    const existing = failedRelays.get(relayUrl);
    const attempts = existing ? existing.attempts + 1 : 1;
    failedRelays.set(relayUrl, { failedAt: Date.now(), attempts });
  }

  function retryAfterFailure(relayUrl, type) {
    if (isProtectedRelay(relayUrl) || everConnected.has(relayUrl) || relayRole.has(relayUrl)) {
      scheduleReconnect(relayUrl, type);
    }
  }

  function clearRelayFailure(relayUrl) {
    failedRelays.delete(relayUrl);
  }

  function blockedWriteKinds(url) {
    const learned = kindBlacklist.get(url);
    const reported = clientKindBlacklist.get(url);
    const refused = writeRefused.get(url);
    if (!reported && !refused) return learned;
    return { has: (k) => !!((learned && learned.has(k)) || (reported && reported.has(k)) || (refused && refused.has(k))) };
  }

  function noteWrite(ev) {
    if (!ev || typeof ev.id !== 'string' || typeof ev.kind !== 'number') return;
    wroteKinds.delete(ev.id);
    wroteKinds.set(ev.id, ev.kind);
    if (wroteKinds.size > WROTE_KINDS_MAX) wroteKinds.delete(wroteKinds.keys().next().value);
  }

  function refuseWritesAfter(relayUrl, eventId) {
    if (isProtectedRelay(relayUrl)) return;
    const kind = eventId ? wroteKinds.get(eventId) : undefined;
    if (typeof kind !== 'number') return;
    let kinds = writeRefused.get(relayUrl);
    if (!kinds) {
      if (writeRefused.size >= MAX_KIND_BLACKLIST_RELAYS) return;
      kinds = new Set();
      writeRefused.set(relayUrl, kinds);
    }
    if (kinds.size < MAX_KIND_BLACKLIST_KINDS) kinds.add(kind);
  }

  function validateRelayUrl(url) {
    return canonicalRelayUrl(url) === url;
  }

  // Searches after the first '{' to skip envelope fields; accepts only a 64-char id.
  function extractEventId(raw) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return null;
    const idx = raw.indexOf('"id":"', braceIdx);
    if (idx === -1) return null;
    const start = idx + 6;
    const end = raw.indexOf('"', start);
    if (end === -1 || end - start !== 64) return null;
    return raw.substring(start, end);
  }

  // Searches after the first '{' to skip envelope fields; decodes common \" / \\ / \n escapes, else null.
  function extractEventStringField(raw, fieldName) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return null;
    const key = '"' + fieldName + '":"';
    const idx = raw.indexOf(key, braceIdx);
    if (idx === -1) return null;
    let i = idx + key.length;
    let out = '';
    const max = Math.min(raw.length, i + 4096);
    while (i < max) {
      const c = raw.charCodeAt(i);
      if (c === 92) {
        const n = raw.charCodeAt(i + 1);
        if (n === 110) out += '\n';
        else if (n === 116) out += '\t';
        else if (n === 114) out += '\r';
        else if (n === 117) {
          out += String.fromCharCode(parseInt(raw.substring(i + 2, i + 6), 16) || 0);
          i += 6; continue;
        } else out += raw[i + 1];
        i += 2; continue;
      }
      if (c === 34) return out;
      out += raw[i];
      i++;
    }
    return out;
  }

  function extractEventKind(raw) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return -1;
    const idx = raw.indexOf('"kind":', braceIdx);
    if (idx === -1) return -1;
    let i = idx + 7;
    while (raw.charCodeAt(i) === 32) i++;
    let n = 0;
    let saw = false;
    while (i < raw.length) {
      const c = raw.charCodeAt(i);
      if (c < 48 || c > 57) break;
      n = n * 10 + (c - 48);
      saw = true;
      i++;
    }
    return saw ? n : -1;
  }

  // Conservative match on `["<tagName>","` in the raw tags, without JSON.parse.
  const syncPingTags = new Map();
  function isSyncPingWrap(raw) {
    const pTag = extractTagValue(raw, 'p');
    const dTag = extractTagValue(raw, 'd');
    if (!pTag || !dTag || !/^[0-9a-f]{64}$/.test(pTag)) return false;
    let want = syncPingTags.get(pTag);
    if (!want) {
      want = bytesHex(sha256(new TextEncoder().encode(pTag + ':nymchat-sync-ping')));
      if (syncPingTags.size > 64) syncPingTags.clear();
      syncPingTags.set(pTag, want);
    }
    return dTag === want;
  }

  function extractTagValue(raw, tagName) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return null;
    const tagsIdx = raw.indexOf('"tags":', braceIdx);
    if (tagsIdx === -1) return null;
    const needle = '["' + tagName + '","';
    const idx = raw.indexOf(needle, tagsIdx);
    if (idx === -1) return null;
    const start = idx + needle.length;
    const end = raw.indexOf('"', start);
    if (end === -1 || end - start > 256) return null;
    return raw.substring(start, end);
  }

  function tagNeedleIndex(raw, tagName) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return -1;
    const tagsIdx = raw.indexOf('"tags":', braceIdx);
    if (tagsIdx === -1) return -1;
    return raw.indexOf('["' + tagName + '","', tagsIdx);
  }

  function hasTag(raw, tagName) {
    return tagNeedleIndex(raw, tagName) !== -1;
  }

  function countTags(raw, tagName) {
    let idx = tagNeedleIndex(raw, tagName);
    if (idx === -1) return 0;
    const needle = '["' + tagName + '","';
    let n = 0;
    while (idx !== -1 && n < 64) {
      n++;
      idx = raw.indexOf(needle, idx + needle.length);
    }
    return n;
  }

  function extractEventCreatedAt(raw) {
    const braceIdx = raw.indexOf('{');
    if (braceIdx === -1) return 0;
    const idx = raw.indexOf('"created_at":', braceIdx);
    if (idx === -1) return 0;
    let i = idx + 13;
    while (raw.charCodeAt(i) === 32) i++;
    let n = 0, saw = false;
    while (i < raw.length) {
      const c = raw.charCodeAt(i);
      if (c < 48 || c > 57) break;
      n = n * 10 + (c - 48); saw = true; i++;
    }
    return saw ? n : 0;
  }

  // The event object is the last element of ["EVENT","subId",{...}].
  function extractEventObjectJson(raw) {
    const start = raw.indexOf('{');
    if (start === -1) return null;
    const end = raw.lastIndexOf('}');
    if (end <= start) return null;
    return raw.substring(start, end + 1);
  }

  const isArchivableChannelKind = (k) => k === 20000 || k === 23333 || k === 7 || k === 30078;
  const ARCHIVE_RECORD_TOPICS = new Set(['nym-poll', 'nym-poll-vote', 'nym-vouches', 'nym-pq']);

  // 'g' for geohash (20000), 'd' for named (23333), either for reactions (7) and polls (30078).
  function channelFromTags(getTag, kind) {
    if (kind === 20000) return getTag('g');
    if (kind === 23333) return getTag('d');
    return getTag('g') || getTag('d');
  }

  function archiveChannelOf(kind, getTag) {
    if (!isArchivableChannelKind(kind)) return '';
    if (kind === 30078 && !ARCHIVE_RECORD_TOPICS.has(getTag('t'))) return '';
    return channelKeyFor(kind, getTag);
  }

  function archiveJsonMax(kind, getTag) {
    if (kind === 30078 && getTag('t') === 'nym-vouches') return VOUCH_JSON_MAX;
    return ARCHIVE_JSON_MAX[kind] || CHANNEL_EVENT_MAX;
  }

  // Caps relay notes per event so a widely relayed event doesn't cost one frame per relay.
  const SEEN_REPORT_CAP = 8;
  // Only the kinds a person can open the details panel on.
  const isSeenReportKind = (k) => k === 20000 || k === 23333 || k === 7;

  const APP_RELAY_ONLY_CHANNEL = 'nymchat';
  // Every channel-scoped kind (messages, reactions, polls, typing, receipts) is gated, not just messages.
  const APP_RELAY_ONLY_KINDS = new Set([23333, 7, 30078, 24420, 24421]);

  function isAppChannelOnly(kind, getTag) {
    if (!APP_RELAY_ONLY_KINDS.has(kind)) return false;
    // Same derivation as channelFromTags: 'd' names a named channel; the others may carry either tag.
    const name = kind === 23333 ? getTag('d') : (getTag('g') || getTag('d'));
    return !!name && name.toLowerCase() === APP_RELAY_ONLY_CHANNEL;
  }

  function isForeignAppChannelEvent(raw, relayUrl) {
    if (relayUrl === APP_RELAY) return false;
    return isAppChannelOnly(extractEventKind(raw), (n) => extractTagValue(raw, n));
  }

  function isAppRelayOnlyEvent(ev) {
    if (!ev || typeof ev.kind !== 'number') return false;
    return isAppChannelOnly(ev.kind, evTagReader(ev));
  }

  const PENDING_APP_ARCHIVE_MAX = 200;
  const pendingAppArchive = new Map();
  const ARCHIVE_VETO_MAX = 2000;
  const archiveVetoed = new Set();
  const OUTBOUND_ARCHIVED_MAX = 500;
  const outboundArchived = new Map();

  function runArchive(work) {
    if (context && context.waitUntil) { try { context.waitUntil(work); } catch {} }
  }

  function bufferArchive(channel, eventId, kind, pubkey, createdAt, objJson) {
    if (!channel || !eventId || !objJson || objJson.length > CHANNEL_EVENT_MAX) return false;
    if (archiveBuf.has(eventId) || archiveVetoed.has(eventId)) return false;
    archiveBuf.set(eventId, { id: eventId, channel, kind, pubkey: pubkey || null, created_at: createdAt || 0, json: objJson });
    if (archiveBuf.size >= ARCHIVE_FLUSH_MAX) runArchive(flushArchive());
    return true;
  }

  function vetoArchive(eventId) {
    if (!eventId) return;
    archiveBuf.delete(eventId);
    archiveVetoed.add(eventId);
    if (archiveVetoed.size > ARCHIVE_VETO_MAX) archiveVetoed.delete(archiveVetoed.values().next().value);
    const pubkey = outboundArchived.get(eventId);
    if (pubkey === undefined) return;
    outboundArchived.delete(eventId);
    if (archiveEnabled) {
      runArchive(CHANNELS_DB.prepare('DELETE FROM events WHERE id = ? AND pubkey = ?').bind(eventId, pubkey).run().catch(() => null));
    }
  }

  // The relay directory, loaded once per isolate so archiving stays synchronous; null means admit everything.
  let geoDirectory = null;
  runArchive((async () => { geoDirectory = await loadGeoDirectory(); })());
  const GEO_ALLOW_CACHE_MAX = 512;
  let geoAllowCache = new Map();
  let geoAllowDirectory = null;

  function geoAllowSet(geohash) {
    if (geoAllowDirectory !== geoDirectory) {
      geoAllowCache = new Map();
      geoAllowDirectory = geoDirectory;
    }
    let allow = geoAllowCache.get(geohash);
    if (!allow) {
      allow = new Set(closestRelayUrls(geohash, geoDirectory));
      geoAllowCache.set(geohash, allow);
      if (geoAllowCache.size > GEO_ALLOW_CACHE_MAX) geoAllowCache.delete(geoAllowCache.keys().next().value);
    }
    return allow;
  }

  // Fails open on an unloaded directory or undecodable geohash.
  function geoOriginAllowsFrame(raw, kind, relayUrl) {
    if (kind !== 20000 && kind !== 20001) return true;
    if (relayUrl === APP_RELAY) return true;
    if (!geoDirectory || typeof relayUrl !== 'string' || !relayUrl) return true;
    const geohash = extractTagValue(raw, 'g');
    if (!geohash) return true;
    const allow = geoAllowSet(geohash.toLowerCase());
    if (!allow.size) return true;
    return allow.has(relayUrl);
  }

  function channelArchiveRateOk(pubkey, kind, eventId) {
    if ((kind === 20000 || kind === 23333) && typeof pubkey === 'string' && nymbotPubkeys(env).has(pubkey)) return true;
    return archiveRateOk(pubkey, kind, eventId);
  }

  function archiveInboundEvent(raw, kind, eventId) {
    if (!archiveEnabled || !eventId) return;
    const getTag = (n) => extractTagValue(raw, n);
    const channel = archiveChannelOf(kind, getTag);
    if (!channel) return;
    const objJson = extractEventObjectJson(raw);
    if (!objJson || objJson.length > archiveJsonMax(kind, getTag)) return;
    if (archiveBuf.has(eventId) || archiveVetoed.has(eventId)) return;
    const pubkey = extractEventStringField(raw, 'pubkey');
    if (deletedByAuthor(eventId, pubkey)) return;
    if (!channelArchiveRateOk(pubkey, kind, eventId)) return;
    bufferArchive(channel, eventId, kind, pubkey, extractEventCreatedAt(raw), objJson);
  }

  // NIP-09 kind 5 removes referenced events from the archive; verified and scoped to the deleter's own events.
  function deleteArchivedFromDeletion(raw) {
    if (!archiveEnabled) return;
    const objJson = extractEventObjectJson(raw);
    if (objJson) runArchive(applyArchiveDeletion(objJson));
  }

  async function applyArchiveDeletion(objJson) {
    try {
      const ev = verifiedEventJson(objJson);
      if (!ev || ev.kind !== 5) return;
      const targets = ev.tags
        .filter((t) => Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string')
        .map((t) => t[1].toLowerCase())
        .filter((t) => /^[0-9a-f]{64}$/.test(t))
        .slice(0, 100);
      if (!targets.length) return;
      const fresh = noteArchiveDeletion(targets, ev.pubkey);
      await CHANNELS_DB.prepare(
        'DELETE FROM events WHERE pubkey = ? AND id IN (SELECT value FROM json_each(?))'
      ).bind(ev.pubkey, JSON.stringify(targets)).run();
      if (fresh.length) {
        await CHANNELS_DB.prepare(
          'DELETE FROM events_pending WHERE pubkey = ? AND id IN (SELECT value FROM json_each(?))'
        ).bind(ev.pubkey, JSON.stringify(fresh)).run().catch(() => {});
      }
    } catch {}
  }

  function outboundBlobRefused(ev) {
    if (!isEncryptedBlobChannelEvent(ev)) return false;
    refuseEvent(ev, 'blocked: encrypted blob');
    return true;
  }

  function outboundBridgeRefused(ev) {
    if (!isBridgeBlockedEvent(ev)) return false;
    refuseEvent(ev, 'blocked: not accepted');
    return true;
  }

  function outboundChannelRefused(ev) {
    if (ev.kind !== 20000 && ev.kind !== 23333) return false;
    if (typeof ev.content !== 'string' || typeof ev.pubkey !== 'string') return true;
    if (spam.isHidden(ev.id) || spam.isMuted(ev.pubkey)) return true;
    const frame = JSON.stringify(['EVENT', '', ev]);
    if (hasBlockedContentPrefix(frame)) return true;
    return isSpamEventFrame(frame, false);
  }

  // Archived immediately so sends land in D1 without waiting for the relay echo.
  function archiveOutgoingEvent(ev) {
    if (!archiveEnabled || !ev || typeof ev.id !== 'string' || !isArchivableChannelKind(ev.kind)) return;
    if (typeof ev.pubkey !== 'string') return;
    const getTag = evTagReader(ev);
    const channel = archiveChannelOf(ev.kind, getTag);
    if (!channel) return;
    if (archiveBuf.has(ev.id) || archiveVetoed.has(ev.id)) return;
    const json = JSON.stringify(ev);
    if (json.length > archiveJsonMax(ev.kind, getTag)) return;
    if (outboundChannelRefused(ev)) return;
    if ((ev.kind === 20000 || ev.kind === 23333) && ev.content && spam.watching() && !spam.isExempt(ev.pubkey)) return;
    commitOutgoingArchive(ev, channel);
  }

  function commitOutgoingArchive(ev, channel) {
    if (!archiveEnabled || archiveBuf.has(ev.id) || archiveVetoed.has(ev.id)) return;
    if (isAppRelayOnlyEvent(ev)) {
      if (pendingAppArchive.size >= PENDING_APP_ARCHIVE_MAX) {
        pendingAppArchive.delete(pendingAppArchive.keys().next().value);
      }
      pendingAppArchive.set(ev.id, { channel, ev });
      return;
    }
    if (!channelArchiveRateOk(ev.pubkey, ev.kind, ev.id)) return;
    if (bufferArchive(channel, ev.id, ev.kind, ev.pubkey,
      typeof ev.created_at === 'number' ? ev.created_at : 0, JSON.stringify(ev))) {
      outboundArchived.set(ev.id, ev.pubkey);
      if (outboundArchived.size > OUTBOUND_ARCHIVED_MAX) outboundArchived.delete(outboundArchived.keys().next().value);
    }
  }

  function settleAppArchive(eventId, accepted) {
    const held = pendingAppArchive.get(eventId);
    if (!held) return false;
    pendingAppArchive.delete(eventId);
    if (!accepted) return false;
    const ev = held.ev;
    if (!channelArchiveRateOk(ev.pubkey, ev.kind, ev.id)) return false;
    return bufferArchive(held.channel, ev.id, ev.kind, typeof ev.pubkey === 'string' ? ev.pubkey : null,
      typeof ev.created_at === 'number' ? ev.created_at : 0, JSON.stringify(ev));
  }

  // Verify id hash and signature before persisting so forged events can't be archived.
  function archiveCheck(buffered) {
    const ev = verifiedEventJson(buffered.json, buffered.id);
    if (!ev || nymbotWhoHereReply(env, ev)) return null;
    const getTag = evTagReader(ev);
    const channel = archiveChannelOf(ev.kind, getTag);
    if (!channel || channel !== buffered.channel) return null;
    const json = JSON.stringify(ev);
    if (json.length > archiveJsonMax(ev.kind, getTag)) return null;
    return { ev, row: { id: ev.id, channel, kind: ev.kind, pubkey: ev.pubkey, created_at: ev.created_at, json } };
  }

  function archiveRowFrom(buffered, nowSec) {
    if (buffered.checked === undefined) buffered.checked = archiveCheck(buffered);
    const c = buffered.checked;
    if (!c || c.ev.created_at > nowSec + ARCHIVE_FUTURE_SKEW_S || eventExpired(c.ev, nowSec)) return null;
    return c.row;
  }

  function archiveRowReady(b, nowSec) {
    if (spam.isHidden(b.id) || archiveVetoed.has(b.id) || deletedByAuthor(b.id, b.pubkey) || (b.pubkey && spam.isMuted(b.pubkey))) return null;
    return archiveRowFrom(b, nowSec);
  }

  function reportTargetsKnown(ids) {
    const nowSec = Math.floor(Date.now() / 1000);
    const rest = new Set();
    for (const id of ids) {
      const b = archiveBuf.get(id);
      if (!b || !archiveRowReady(b, nowSec)) rest.add(id);
    }
    return rest.size ? reportTargetsArchived(env, rest) : Promise.resolve(true);
  }

  // The id primary key drops duplicates; an occasional failed flush is backfilled by relays.
  async function flushArchive() {
    if (!archiveEnabled || archiveBuf.size === 0) return;
    const buffered = Array.from(archiveBuf.values());
    archiveBuf.clear();

    const stmt = CHANNELS_DB.prepare(
      'INSERT OR IGNORE INTO events (id, channel, kind, pubkey, created_at, json, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    for (let i = 0; i < buffered.length; i += ARCHIVE_BATCH) {
      const slice = [];
      for (const b of buffered.slice(i, i + ARCHIVE_BATCH)) {
        const row = archiveRowReady(b, nowSec);
        if (row) slice.push(row);
      }
      if (slice.length === 0) continue;
      const hidden = await hiddenEventIds(env, slice.map((r) => r.id));
      const keep = hidden.size ? slice.filter((r) => !hidden.has(r.id)) : slice;
      if (keep.length === 0) continue;
      const chunk = keep.map(
        (r) => stmt.bind(r.id, r.channel, r.kind, r.pubkey, r.created_at, r.json, now)
      );
      try { await CHANNELS_DB.batch(chunk); } catch {}
    }
  }

  function bufferEmoji(coord, kind, pubkey, dTag, createdAt, objJson, eventId) {
    if (!coord || !objJson || objJson.length > EMOJI_EVENT_MAX) return;
    const existing = emojiBuf.get(coord);
    if (existing && existing.created_at >= createdAt) return;
    if (!archiveRateOk(pubkey, kind, eventId)) return;
    emojiBuf.set(coord, { coord, kind, pubkey, d: dTag || null, created_at: createdAt || 0, json: objJson });
    if (emojiBuf.size >= 200) runArchive(flushEmojiArchive());
  }

  function emojiCoord(kind, pubkey, dTag) {
    if (!pubkey) return null;
    if (kind === 30030 && typeof dTag === 'string' && (dTag.length > 1024 || /[\u0000-\u001f\u007f]/.test(dTag))) return null;
    return kind + ':' + pubkey + ':' + (kind === 30030 ? (dTag || '') : '');
  }

  function archiveInboundEmoji(raw, kind) {
    if (!archiveEnabled) return;
    const pubkey = extractEventStringField(raw, 'pubkey');
    const coord = emojiCoord(kind, pubkey, extractTagValue(raw, 'd'));
    if (!coord) return;
    const objJson = extractEventObjectJson(raw);
    if (!objJson) return;
    bufferEmoji(coord, kind, pubkey, extractTagValue(raw, 'd'), extractEventCreatedAt(raw), objJson, extractEventId(raw));
  }

  function archiveOutgoingEmoji(ev) {
    if (!archiveEnabled || !ev || !isArchivableEmojiKind(ev.kind) || typeof ev.pubkey !== 'string') return;
    const dTag = evTagReader(ev)('d');
    const coord = emojiCoord(ev.kind, ev.pubkey, dTag);
    if (!coord) return;
    bufferEmoji(coord, ev.kind, ev.pubkey, dTag, typeof ev.created_at === 'number' ? ev.created_at : 0, JSON.stringify(ev), ev.id);
  }

  async function ensureEmojiSchema() {
    if (emojiSchemaReady) return;
    await CHANNELS_DB.prepare(
      'CREATE TABLE IF NOT EXISTS emoji_packs (coord TEXT PRIMARY KEY, kind INTEGER NOT NULL, ' +
      'pubkey TEXT NOT NULL, d TEXT, created_at INTEGER NOT NULL, json TEXT NOT NULL, stored_at INTEGER NOT NULL)'
    ).run();
    try {
      await CHANNELS_DB.prepare(
        'CREATE INDEX IF NOT EXISTS emoji_packs_kind_created_coord ON emoji_packs (kind, created_at DESC, coord DESC)'
      ).run();
    } catch {}
    emojiSchemaReady = true;
  }

  function emojiRowFrom(buffered, nowSec) {
    const ev = verifiedEventJson(buffered.json);
    if (!ev || !isArchivableEmojiKind(ev.kind) || ev.created_at > nowSec + ARCHIVE_FUTURE_SKEW_S) return null;
    if (packHit(gate, ev)) return null;
    const dTag = evTagReader(ev)('d');
    const coord = emojiCoord(ev.kind, ev.pubkey, dTag);
    if (!coord || coord !== buffered.coord) return null;
    const json = JSON.stringify(ev);
    if (json.length > EMOJI_EVENT_MAX) return null;
    return { coord, kind: ev.kind, pubkey: ev.pubkey, d: dTag || null, created_at: ev.created_at, json };
  }

  // Newest-wins upsert keyed by replaceable-event coordinate.
  async function flushEmojiArchive() {
    if (!archiveEnabled || emojiBuf.size === 0) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = Array.from(emojiBuf.values()).map((b) => emojiRowFrom(b, nowSec)).filter(Boolean);
    emojiBuf.clear();
    if (rows.length === 0) return;
    try { await ensureEmojiSchema(); } catch { return; }
    const stmt = CHANNELS_DB.prepare(
      'INSERT INTO emoji_packs (coord, kind, pubkey, d, created_at, json, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(coord) DO UPDATE SET kind = excluded.kind, d = excluded.d, created_at = excluded.created_at, ' +
      'json = excluded.json, stored_at = excluded.stored_at WHERE emoji_packs.created_at < excluded.created_at'
    );
    const now = Date.now();
    for (let i = 0; i < rows.length; i += ARCHIVE_BATCH) {
      const chunk = rows.slice(i, i + ARCHIVE_BATCH).map(
        (r) => stmt.bind(r.coord, r.kind, r.pubkey, r.d, r.created_at, r.json, now)
      );
      try { await CHANNELS_DB.batch(chunk); } catch {}
    }
  }

  function looksLikeRandomToken(token) {
    if (!token || token.length < 8) return false;
    if (!/^[A-Za-z0-9]+$/.test(token)) return false;

    const half = Math.floor(Math.min(token.length, REPEAT_SCAN_MAX) / 2);
    for (let unit = 3; unit <= half; unit++) {
      const head = token.substring(0, unit);
      if (token.substring(unit, unit * 2) === head) {
        if (new Set(head).size >= 3) return true;
      }
    }

    const hasUpper = /[A-Z]/.test(token);
    const hasLower = /[a-z]/.test(token);

    if (hasUpper && hasLower) {
      let interiorUpper = 0;
      for (let i = 1; i < token.length; i++) {
        const c = token.charCodeAt(i);
        if (c >= 65 && c <= 90) interiorUpper++;
      }
      if (interiorUpper >= 3 && interiorUpper / (token.length - 1) >= 0.3) return true;
    }

    return false;
  }

  const REPEAT_SCAN_MAX = 256;
  const RX_ZERO_WIDTH = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
  const RARE_BIGRAMS = ['xw','xz','xj','xk','wx','wz','wj','wq','jq','jx','jz','kq','kx','kz','vq','vx','vz','zx','zk','zp','pq','pz','fq','fz','gq','gz','hq','hz'];

  function scoreSingleAlphanumWord(token) {
    if (!/^[A-Za-z0-9]{8,}$/.test(token)) return 0;
    let score = 1;
    const lower = token.toLowerCase();
    const hasDigit = /[0-9]/.test(token);
    if (hasDigit && /[A-Za-z]/.test(token)) score += 1;
    if (/[A-Z]/.test(token.substring(1))) score += 1;
    if (/[a-z][A-Z]/.test(token)) score += 1;
    const vowelCount = (lower.match(/[aeiou]/g) || []).length;
    if (vowelCount / token.length <= 0.2) score += 1;
    if (/q(?!u)/i.test(token)) score += 2;
    let rare = 0;
    for (const bg of RARE_BIGRAMS) {
      if (lower.includes(bg)) rare++;
    }
    if (rare > 0) score += Math.min(rare, 2);
    return score;
  }

  function hasMixedScriptToken(text) {
    for (const tok of text.split(/\s+/)) {
      if (tok.length < 4) continue;
      const hasLatin = /[A-Za-z]/.test(tok);
      const hasCyrillic = /[Ѐ-ӿ]/.test(tok);
      const hasGreek = /[Ͱ-Ͽ]/.test(tok);
      const scripts = (hasLatin ? 1 : 0) + (hasCyrillic ? 1 : 0) + (hasGreek ? 1 : 0);
      if (scripts < 2) continue;
      const letterCount = (tok.match(/[A-Za-zЀ-ӿͰ-Ͽ]/g) || []).length;
      if (letterCount / tok.length < 0.6) continue;
      return true;
    }
    return false;
  }

  function hasRepeatedTokenSpam(trimmed) {
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      const first = tokens[0];
      if (first.length >= 6 && /^[A-Za-z0-9]+$/.test(first) &&
          tokens.every(t => t === first)) {
        return true;
      }
      const baseLen = Math.min(...tokens.map(t => t.length));
      if (baseLen >= 6) {
        const base = tokens.find(t => t.length === baseLen);
        if (base && /^[A-Za-z0-9]+$/.test(base) && tokens.every(t => {
          if (t.length % baseLen !== 0) return false;
          for (let i = 0; i < t.length; i += baseLen) {
            if (t.substring(i, i + baseLen) !== base) return false;
          }
          return true;
        })) {
          return true;
        }
      }
    }
    if (tokens.length === 1 && tokens[0].length >= 12 && /^[A-Za-z0-9]+$/.test(tokens[0])) {
      const t = tokens[0];
      for (let unit = 4; unit <= Math.floor(Math.min(t.length, REPEAT_SCAN_MAX) / 2); unit++) {
        const head = t.substring(0, unit);
        if (t.substring(unit, unit * 2) === head && new Set(head).size >= 3) return true;
      }
    }
    return false;
  }

  function spamScore(trimmed) {
    let score = 0;

    trimmed = trimmed.replace(RX_ZERO_WIDTH, '');
    if (hasRepeatedTokenSpam(trimmed)) score += 3;
    if (hasMixedScriptToken(trimmed)) score += 2;

    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      if (looksLikeRandomToken(tokens[0])) score += 3;
      score += scoreSingleAlphanumWord(tokens[0]);
      if (tokens[0].length >= 12) {
        const alnum = (tokens[0].match(/[A-Za-z0-9]/g) || []).length;
        if (alnum / tokens[0].length >= 0.5) score += 1;
      }
    } else {
      let gibberish = 0, analyzable = 0;
      for (const tok of tokens) {
        if (tok.length < 6) continue;
        analyzable++;
        if (looksLikeRandomToken(tok)) gibberish++;
      }
      if (analyzable > 0 && gibberish / analyzable >= 0.5) score += 3;
    }

    const digitCount = (trimmed.match(/[0-9]/g) || []).length;
    const letterCount = (trimmed.match(/[A-Za-z]/g) || []).length;
    if (trimmed.length >= 8 && letterCount > 0 && digitCount / trimmed.length > 0.5) score += 1;

    const emojiMatches = trimmed.match(/\p{Extended_Pictographic}/gu) || [];
    if (emojiMatches.length >= 4 && letterCount > 0) score += 1;

    return score;
  }

  function contentSpamScore(content) {
    if (typeof content !== 'string') return 0;
    const trimmed = content.trim();
    if (trimmed.includes('["client","chorus"]')) return 99;
    if (trimmed.length < 6) return 0;
    if (trimmed.includes('://') || trimmed.startsWith('www.')) return 0;
    if (/^ln(bc|tb|ts)/i.test(trimmed)) return 0;
    if (/^(cashu|scash)/i.test(trimmed)) return 0;
    if (/^(npub|nsec|note|nevent|naddr|nprofile)1[a-z0-9]+$/i.test(trimmed)) return 0;
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return 0;
    if (trimmed.includes('```') || trimmed.includes('`')) return 0;
    if (trimmed.startsWith('data:image')) return 0;
    const scrubbed = trimmed
      .split('\n').filter(line => !line.trimStart().startsWith('>')).join('\n')
      .replace(/@\S+/g, ' ')
      .replace(/(nostr:)?(npub|nsec|note|nevent|naddr|nprofile)1[a-z0-9]+/gi, ' ')
      .replace(/\b[0-9a-fA-F]{64}\b/g, ' ')
      .trim();
    return spamScore(scrubbed);
  }

  // FNV-1a 32-bit
  function hashContent(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  const CONTENT_FLOOD_MAX_KEYS = 5000;

  const reactionCaps = new Map();
  const REACTION_CAP_PER_MIN = 30;

  function reactionCapTake(pubkey, now) {
    let bucket = reactionCaps.get(pubkey);
    if (!bucket) {
      bucket = new TokenBucket(REACTION_CAP_PER_MIN, REACTION_CAP_PER_MIN, now);
      reactionCaps.set(pubkey, bucket);
      if (reactionCaps.size > CONTENT_FLOOD_MAX_KEYS) reactionCaps.delete(reactionCaps.keys().next().value);
    }
    return bucket.take(1, now);
  }

  const CAMPAIGN_WINDOW_MS = 900000;
  const CAMPAIGN_ALLOWANCE = 3;
  const CAMPAIGN_MIN_LENGTH = 24;
  const CAMPAIGN_MIN_SHINGLES = 8;
  const CAMPAIGN_SIMILARITY = 0.6;
  const CAMPAIGN_MAX_CLUSTERS = 2000;
  const CAMPAIGN_MAX_HITS = 64;
  const campaignClusters = new Set();
  const campaignByKey = new Map();
  const campaignByShingle = new Map();

  function campaignTokens(content) {
    if (typeof content !== 'string') return [];
    const out = [];
    for (let w of content.toLowerCase().split(/\s+/)) {
      if (!w) continue;
      if (/^(https?:\/\/|www\.)/.test(w)) {
        w = w.replace(/[?#].*$/, '').replace(/[^\p{L}\p{N}\/]+$/u, '');
        if (w) out.push(w);
        continue;
      }
      w = w.replace(/^[^\p{L}\p{N}@#]+|[^\p{L}\p{N}]+$/gu, '');
      if (!w || w[0] === '@' || /\p{N}/u.test(w)) continue;
      out.push(w);
    }
    return out;
  }

  function campaignShingles(tokens) {
    const set = new Set();
    if (tokens.length === 1) { set.add(hashContent(tokens[0])); return set; }
    for (let i = 0; i + 1 < tokens.length; i++) set.add(hashContent(tokens[i] + ' ' + tokens[i + 1]));
    return set;
  }

  function campaignMatch(key, shingles) {
    const exact = campaignByKey.get(key);
    if (exact) return exact;
    if (shingles.size < CAMPAIGN_MIN_SHINGLES) return null;
    const votes = new Map();
    for (const s of shingles) {
      const owners = campaignByShingle.get(s);
      if (!owners) continue;
      for (const c of owners) votes.set(c, (votes.get(c) || 0) + 1);
    }
    let best = null, bestScore = 0;
    for (const [c, v] of votes) {
      if (c.shingles.size < CAMPAIGN_MIN_SHINGLES) continue;
      const score = v / (shingles.size + c.shingles.size - v);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return bestScore >= CAMPAIGN_SIMILARITY ? best : null;
  }

  function campaignDrop(cluster) {
    campaignClusters.delete(cluster);
    for (const k of cluster.keys) if (campaignByKey.get(k) === cluster) campaignByKey.delete(k);
    for (const s of cluster.shingles) {
      const owners = campaignByShingle.get(s);
      if (!owners) continue;
      owners.delete(cluster);
      if (owners.size === 0) campaignByShingle.delete(s);
    }
  }

  function campaignEvict(now) {
    for (const c of campaignClusters) if (now - c.last >= CAMPAIGN_WINDOW_MS * 2) campaignDrop(c);
    if (campaignClusters.size < CAMPAIGN_MAX_CLUSTERS) return;
    let oldest = null;
    for (const c of campaignClusters) if (!oldest || c.last < oldest.last) oldest = c;
    if (oldest) campaignDrop(oldest);
  }

  function checkCampaign(content, pubkey, createdAtMs, now) {
    if (pubkey && nymbotPubkeys(env).has(pubkey)) return { flood: false, copies: 0 };
    const tokens = campaignTokens(content);
    const text = tokens.join(' ');
    if (text.length < CAMPAIGN_MIN_LENGTH) return { flood: false, copies: 0 };
    const t = now;
    const created = createdAtMs > 0 ? createdAtMs : t;
    const key = hashContent(text);
    const shingles = campaignShingles(tokens);
    let cluster = campaignMatch(key, shingles);
    if (!cluster) {
      if (campaignClusters.size >= CAMPAIGN_MAX_CLUSTERS) campaignEvict(t);
      cluster = { keys: new Set(), shingles, hits: [], last: t };
      campaignClusters.add(cluster);
      for (const s of shingles) {
        let owners = campaignByShingle.get(s);
        if (!owners) { owners = new Set(); campaignByShingle.set(s, owners); }
        owners.add(cluster);
      }
    }
    if (!cluster.keys.has(key)) { cluster.keys.add(key); campaignByKey.set(key, cluster); }
    cluster.last = t;
    const hits = cluster.hits.filter((h) => t - h.at <= CAMPAIGN_WINDOW_MS);
    hits.push({ pubkey: pubkey || '', at: t, created });
    if (hits.length > CAMPAIGN_MAX_HITS) hits.splice(0, hits.length - CAMPAIGN_MAX_HITS);
    cluster.hits = hits;
    let copies = 0;
    for (const h of hits) {
      if (Math.abs(h.at - t) > CAMPAIGN_WINDOW_MS && Math.abs(h.created - created) > CAMPAIGN_WINDOW_MS) continue;
      copies++;
    }
    return { flood: copies > CAMPAIGN_ALLOWANCE, copies };
  }

  function extractCreatedAtMs(raw) {
    const m = /"created_at"\s*:\s*(\d+)/.exec(raw);
    return m ? parseInt(m[1], 10) * 1000 : 0;
  }

  const RX_BLOCKED_CONTENT_BLOB = /"content":"(?:(?:bitchat1|encmedia|enc):[A-Za-z0-9+\/=_-]{24,}|test_\d+_\d+)"/;
  function hasBlockedContentPrefix(raw) {
    return RX_BLOCKED_CONTENT_BLOB.test(raw);
  }

  let droppedSpamCount = 0;
  let droppedGeoOriginCount = 0;
  let droppedUnbadgedCount = 0;
  let droppedForgedCount = 0;
  const RX_MACHINE_OBJECT = /^\{\s*"[^"\n]{1,64}"\s*:/;
  const RX_MACHINE_ARRAY = /^\[\s*(?:\{\s*"[^"\n]{1,64}"\s*:|"[^"\n]*"\s*[,\]])/;
  function isMachinePayload(content) {
    if (typeof content !== 'string') return false;
    const t = content.trim();
    if (t.length < 8) return false;
    const last = t.charCodeAt(t.length - 1);
    if (t.charCodeAt(0) === 123 && last === 125) return RX_MACHINE_OBJECT.test(t);
    if (t.charCodeAt(0) === 91 && last === 93) return RX_MACHINE_ARRAY.test(t);
    return false;
  }

  let lastSignals = null;

  function isSpamEventFrame(raw, observe) {
    lastSignals = null;
    const kind = extractEventKind(raw);
    if (kind !== 20000 && kind !== 23333) return false;
    const content = extractEventStringField(raw, 'content');
    const pubkey = extractEventStringField(raw, 'pubkey');
    const now = Date.now();
    const signals = { pubkey, content, score: 0, copies: 0 };
    lastSignals = signals;
    if (content === null || !pubkey) return true;
    if (nymbotPubkeys(env).has(pubkey)) return false;
    if (content && isMachinePayload(content)) return true;
    if (kind === 20000) {
      if (content) {
        signals.score = contentSpamScore(content);
        if (content.includes('["client","chorus"]')) return true;
      }
      if (pubkey && content && parseBitchatReaction(content)) {
        if (observe !== false && !reactionCapTake(pubkey, now)) return true;
      }
    } else if (content) {
      signals.score = contentSpamScore(content);
    }
    if (pubkey && content && observe !== false) {
      const verdict = checkCampaign(content, pubkey, extractCreatedAtMs(raw), now);
      signals.copies = verdict.copies;
      if (verdict.flood) return true;
    }
    return false;
  }

  function badgeGateRefused(raw, kind) {
    if (kind !== 20000 && kind !== 23333) return false;
    const mode = spam.badgeGate();
    if (mode === 'off') return false;
    const pubkey = extractEventStringField(raw, 'pubkey');
    if (!pubkey || spam.isExempt(pubkey)) return false;
    if (!badgeGateRefuses(mode, badgeTierFor(env, pubkey, extractTagValue(raw, 'nymattest') || ''))) return false;
    droppedUnbadgedCount++;
    spam.noteUnbadged();
    return true;
  }

  function nymOnlyFrameRefused(raw, kind) {
    if (kind === 20000 || kind === 23333) {
      noteBadgedSender(env, extractEventStringField(raw, 'pubkey'), extractTagValue(raw, 'nymattest') || '');
      return false;
    }
    if (!nymOnlyKind(kind)) return false;
    const refused = nymOnlyRefused(env, {
      kind,
      pubkey: extractEventStringField(raw, 'pubkey'),
      topic: extractTagValue(raw, 't') || '',
      badge: extractTagValue(raw, 'nymattest') || '',
      createdAt: extractEventCreatedAt(raw) || 0
    }, (pk) => nymbotPubkeys(env).has(pk) || spam.isExempt(pk));
    if (refused) droppedUnbadgedCount++;
    return refused;
  }

  function lacksChannel(raw, kind) {
    if (kind !== 20000 && kind !== 23333) return false;
    return !channelKeyFor(kind, (n) => extractTagValue(raw, n));
  }

  function noteForgedFrame(relayUrl) {
    droppedForgedCount++;
    if (forgedByRelay.size > MAX_RELAY_LIST) forgedByRelay.clear();
    const n = (forgedByRelay.get(relayUrl) || 0) + 1;
    forgedByRelay.set(relayUrl, n);
    if (n >= FORGED_FRAME_LIMIT) markPermanentlySkipped(relayUrl, 'invalid: event signatures do not verify');
  }

  function touchSubscription(raw) {
    const end = raw.indexOf('"', 10);
    if (end < 0) return;
    const subId = raw.substring(10, end);
    const parent = childToParent.get(subId) || subId;
    if (subActivity.has(parent)) subActivity.set(parent, Date.now());
  }

  function spamEngineVerdict(raw, eventId, kind, relayTail, ev) {
    if ((kind !== 20000 && kind !== 23333) || !eventId || !spam.watching()) return 'pass';
    if (!ev || ev.id !== eventId || typeof ev.content !== 'string') return 'drop';
    if (!ev.content) return 'pass';
    const sig = lastSignals || { score: 0, copies: 0 };
    const job = Object.assign({
      release: () => {
        if (archiveEnabled && !spam.isPending(eventId) && !spam.isUnjudged(eventId) && !spam.archivedUnjudged(eventId)) archiveInboundEvent(raw, kind, eventId);
        return trySendToClient(raw.slice(0, -1) + relayTail);
      },
      persist: () => {
        if (!archiveEnabled || spam.isPending(eventId) || spam.isUnjudged(eventId)) return false;
        if (deletedByAuthor(eventId, extractEventStringField(raw, 'pubkey'))) return false;
        archiveInboundEvent(raw, kind, eventId);
        return true;
      },
      archiveUnjudged: () => {
        if (!archiveEnabled || spam.isHidden(eventId) || frameHit(gate, raw)) return false;
        if (deletedByAuthor(eventId, extractEventStringField(raw, 'pubkey'))) return false;
        archiveInboundEvent(raw, kind, eventId);
        return archiveBuf.has(eventId);
      },
      retract: () => {
        vetoArchive(eventId);
        return trySendToClient(JSON.stringify(['POOL:RETRACT', eventId, 'spam']));
      }
    }, spamEngineJob(ev, kind, sig));
    const verdict = spam.inspect(job);
    return verdict === 'pass' && job.unjudged ? 'unjudged' : verdict;
  }

  function queueConnection(relayUrl, type) {
    if (upstreams.has(relayUrl) || pendingConnect.has(relayUrl)) return;
    if (upstreams.size + pendingConnect.size >= MAX_UPSTREAMS) return;
    pendingConnect.add(relayUrl);
    connectionQueue.push({ relayUrl, type });
    pumpConnectQueue();
  }

  function pumpConnectQueue() {
    while (inFlightConnects < MAX_CONCURRENT_CONNECTS && connectionQueue.length > 0) {
      const { relayUrl, type } = connectionQueue[0];
      if (upstreams.has(relayUrl) || !validateRelayUrl(relayUrl)
        || relayUrl === 'wss://relay.nosflare.com' || shouldSkipRelay(relayUrl)) {
        connectionQueue.shift();
        pendingConnect.delete(relayUrl);
        continue;
      }
      if (relayUrl !== APP_RELAY && !connectBucket.take()) {
        if (!connectionTimer && serverOpen) {
          connectionTimer = setTimeout(() => {
            connectionTimer = null;
            if (serverOpen) pumpConnectQueue();
          }, 1000);
        }
        return;
      }
      connectionQueue.shift();
      pendingConnect.delete(relayUrl);
      inFlightConnects++;
      connectUpstream(relayUrl, type);
    }
  }

  // The app relay and the client's default relays (dmRelays) must never be permanently skipped.
  function isProtectedRelay(relayUrl) {
    return relayUrl === APP_RELAY || dmRelays.includes(relayUrl);
  }

  function markPermanentlySkipped(relayUrl, reason) {
    if (!relayUrl || permanentlySkipped.has(relayUrl)) return;
    if (isProtectedRelay(relayUrl)) return;
    if (permanentlySkipped.size >= MAX_PERMANENTLY_SKIPPED) {
      permanentlySkipped.delete(permanentlySkipped.values().next().value);
    }
    permanentlySkipped.add(relayUrl);
    pendingGeoEvents.delete(relayUrl);
    const pendingTimer = reconnectTimers.get(relayUrl);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      reconnectTimers.delete(relayUrl);
    }
    pendingReconnect.delete(relayUrl);
    const info = upstreams.get(relayUrl);
    upstreams.delete(relayUrl);
    if (info && info.ws) {
      try { info.ws.close(); } catch {}
    }
    for (const targets of subRelays.values()) targets.delete(relayUrl);
    sendToClient(JSON.stringify(['POOL:RELAY_BAN', relayUrl, reason]));
    schedulePoolStatus();
  }

  function scheduleReconnect(relayUrl, type) {
    if (!serverOpen) return;
    if (pendingReconnect.has(relayUrl)) return;
    if (permanentlySkipped.has(relayUrl)) return;

    const attempts = reconnectAttempts.get(relayUrl) || 0;
    reconnectAttempts.set(relayUrl, attempts + 1);
    pendingReconnect.add(relayUrl);

    const backoff = isProtectedRelay(relayUrl) || everConnected.has(relayUrl)
      ? Math.min(RECONNECT_BASE_MS * Math.pow(1.5, attempts), RECONNECT_CAP_MS)
      : Math.min(FAILED_COOLDOWN * Math.pow(2, attempts), MAX_BACKOFF);
    const delay = backoff + Math.random() * 2000;

    const timerId = setTimeout(() => {
      reconnectTimers.delete(relayUrl);
      pendingReconnect.delete(relayUrl);
      if (!serverOpen || upstreams.has(relayUrl) || permanentlySkipped.has(relayUrl)) return;
      failedRelays.delete(relayUrl);
      queueConnection(relayUrl, type);
    }, delay);
    reconnectTimers.set(relayUrl, timerId);
  }

  function sendSubscriptionToRelay(relayUrl, ws, parentSubId) {
    if (WRITE_ONLY_RELAYS.has(relayUrl)) return;
    const role = subRole.get(parentSubId);
    if (role && role !== 'all' && relayRole.get(relayUrl) !== role) return;
    const blocked = kindBlacklist.get(relayUrl);
    let anySent = false;
    const children = splitChildren.get(parentSubId);
    if (children) {
      for (let ci = 0; ci < children.length; ci++) {
        const child = children[ci];
        if (relayRefuses(relayUrl, child.filters)) {
          if (sendResplit(relayUrl, ws, parentSubId, child.filters, String(ci), blocked)) anySent = true;
          continue;
        }
        const payload = buildChildPayload(child, blocked);
        if (payload === null) continue;
        try { ws.send(payload); anySent = true; } catch {}
      }
    } else {
      const rawReq = activeSubscriptions.get(parentSubId);
      if (!rawReq) return;
      if (relayRefuses(relayUrl, subFilters.get(parentSubId))) {
        if (sendResplit(relayUrl, ws, parentSubId, subFilters.get(parentSubId), '', blocked)) {
          let targets = subRelays.get(parentSubId);
          if (!targets) { targets = new Set(); subRelays.set(parentSubId, targets); }
          targets.add(relayUrl);
        }
        return;
      }
      let payload = rawReq;
      if (blocked && blocked.size > 0) {
        const stripped = stripKindsFromReq(rawReq, blocked);
        if (stripped === '') return;
        if (stripped !== null) payload = stripped;
      }
      try { ws.send(payload); anySent = true; } catch {}
    }
    if (anySent) {
      let targets = subRelays.get(parentSubId);
      if (!targets) { targets = new Set(); subRelays.set(parentSubId, targets); }
      targets.add(relayUrl);
    }
  }

  function replaySubscriptions(relayUrl, ws) {
    for (const subId of activeSubscriptions.keys()) {
      sendSubscriptionToRelay(relayUrl, ws, subId);
    }
  }

  // Fan out in small batches; blasting ~150 relays at once destabilizes relays and the client socket.
  function staggerSubscribe(subId) {
    const targets = [];
    upstreams.forEach((info, url) => {
      if (info.status === 'connected' && info.ws && info.ws.readyState === 1) targets.push(url);
    });
    let i = 0;
    const BATCH = 20, DELAY = 60;
    const pump = () => {
      if (!serverOpen || !activeSubscriptions.has(subId)) return;
      const end = Math.min(i + BATCH, targets.length);
      for (; i < end; i++) {
        const info = upstreams.get(targets[i]);
        if (info && info.status === 'connected' && info.ws && info.ws.readyState === 1) {
          sendSubscriptionToRelay(targets[i], info.ws, subId);
        }
      }
      if (i < targets.length) setTimeout(pump, DELAY);
    };
    pump();
  }

  const PROBE_QUIET_MS = 5 * 60 * 1000;
  const PROBE_WAIT_MS = 15 * 1000;

  function probeHex(bytes) {
    const a = new Uint8Array(bytes);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function dropSilentUpstream(relayUrl, info) {
    if (upstreams.get(relayUrl) !== info || info.status !== 'connected') return;
    info.handled = true;
    info.status = 'closed';
    upstreams.delete(relayUrl);
    pendingGeoEvents.delete(relayUrl);
    for (const targets of subRelays.values()) targets.delete(relayUrl);
    for (const k of closedKindRetries.keys()) {
      if (k.startsWith(relayUrl + '\n')) closedKindRetries.delete(k);
    }
    try { info.ws.close(); } catch {}
    schedulePoolStatus();
    scheduleReconnect(relayUrl, info.type);
  }

  function probeQuietUpstreams() {
    const now = Date.now();
    for (const [relayUrl, info] of upstreams) {
      if (info.status !== 'connected' || !info.ws || info.ws.readyState !== 1 || info.probeSub) continue;
      if (now - (info.lastFrameAt || info.openedAt || now) < PROBE_QUIET_MS) continue;
      const sub = 'nym-up-' + probeHex(6);
      try { info.ws.send(JSON.stringify(['REQ', sub, { ids: [probeHex(32)], limit: 1 }])); } catch { continue; }
      info.probeSub = sub;
      info.probeAt = now;
      setTimeout(() => {
        if (info.probeSub !== sub) return;
        info.probeSub = null;
        if ((info.lastFrameAt || 0) > info.probeAt) return;
        dropSilentUpstream(relayUrl, info);
      }, PROBE_WAIT_MS);
    }
  }

  function answerProbe(info, ws, sub) {
    if (!info.probeSub || sub !== info.probeSub) return false;
    info.probeSub = null;
    try { ws.send(JSON.stringify(['CLOSE', sub])); } catch {}
    return true;
  }

  // The caller already took the establishment slot; release it exactly once.
  function connectUpstream(relayUrl, type) {
    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      inFlightConnects--;
      pumpConnectQueue();
    };

    if (upstreams.has(relayUrl)) { releaseSlot(); return; }

    const info = { ws: null, type, status: 'connecting', eventCount: 0, handled: false };
    upstreams.set(relayUrl, info);
    const current = () => upstreams.get(relayUrl) === info;

    const connectStartTime = Date.now();

    function openUpstream() {
      try {
        let upstreamUrl = relayUrl;
        if (relayUrl === APP_RELAY && clientIsNymchat && proxySecret) {
          const u = new URL(relayUrl);
          u.searchParams.set('nymchat_proxy', proxySecret);
          const host = proxyHost(request);
          if (host) u.searchParams.set('nymchat_proxy_host', host);
          if (ipKey) u.searchParams.set('nymchat_proxy_ip', ipKey);
          upstreamUrl = u.toString();
        }
        const ws = new WebSocket(upstreamUrl);
        info.ws = ws;

      const timeout = setTimeout(() => {
        if (info.status === 'connecting') {
          info.handled = true;
          info.status = 'failed';
          try { ws.close(); } catch {}
          releaseSlot();
          if (!current()) return;
          trackRelayFailure(relayUrl);
          upstreams.delete(relayUrl);
          pendingGeoEvents.delete(relayUrl);
          retryAfterFailure(relayUrl, type);
          schedulePoolStatus();
        }
      }, 8000);

      ws.addEventListener('open', () => {
        clearTimeout(timeout);
        releaseSlot();
        info.status = 'connected';
        info.openedAt = Date.now();
        info.lastFrameAt = info.openedAt;
        everConnected.add(relayUrl);
        clearRelayFailure(relayUrl);
        relayLatency.set(relayUrl, Date.now() - connectStartTime);
        replaySubscriptions(relayUrl, ws);
        const buffered = pendingGeoEvents.get(relayUrl);
        if (buffered && buffered.length > 0) {
          for (const geoMsg of buffered) {
            try { ws.send(geoMsg); } catch {}
          }
          pendingGeoEvents.delete(relayUrl);
        }
        sendHeldEarly(relayUrl, ws);
        schedulePoolStatus();
      });

      const fromUpstream = (event) => {
        try { spam.tick(); } catch {}
        let raw = event.data;
        if (typeof raw !== 'string' || raw.length < 10 || raw.length > UPSTREAM_FRAME_MAX) return;
        if (raw.charCodeAt(0) !== 91 || raw.charCodeAt(1) !== 34) {
          raw = reframeRelayMessage(raw);
          if (!raw) return;
        }

        if (raw.startsWith('["EVENT",')) {
          raw = canonicalEventFrame(raw);
          if (!raw) return;
          if (isForeignAppChannelEvent(raw, relayUrl)) return;
          const eventId = extractEventId(raw);
          if (!eventId) return;
          if (isBridgeBlockedFrame(raw)) return;
          const prior = seenEvents.get(eventId);
          if (prior !== undefined) {
            // Duplicates aren't forwarded, but a small note tells the client's details panel which relays carried it.
            const dupKind = extractEventKind(raw);
            if (prior < SEEN_REPORT_CAP && isSeenReportKind(dupKind) && geoOriginAllowsFrame(raw, dupKind, relayUrl)) {
              seenEvents.set(eventId, prior + 1);
              sendToClient(JSON.stringify(['POOL:SEEN', eventId, relayUrl]));
            }
            return;
          }
          if (!geoOriginAllowsFrame(raw, extractEventKind(raw), relayUrl)) {
            droppedGeoOriginCount++;
            return;
          }
          if (frameHit(gate, raw)) return;
          const evKind = extractEventKind(raw);
          if (lacksChannel(raw, evKind)) return;
          let verified = null;
          if (evKind === 20000 || evKind === 23333) {
            verified = verifiedEventJson(extractEventObjectJson(raw), eventId);
            if (!verified) {
              noteForgedFrame(relayUrl);
              return;
            }
          }
          seenEvents.set(eventId, 1);
          trimDedup();
          if ((verified && isEncryptedBlobChannelEvent(verified)) || hasBlockedContentPrefix(raw) || isSpamEventFrame(raw)) {
            droppedSpamCount++;
            vetoArchive(eventId);
            return;
          }
          if (badgeGateRefused(raw, evKind)) return;
          if (nymOnlyFrameRefused(raw, evKind)) return;
          const relayTail = ',' + JSON.stringify(relayUrl) + ']';
          const spamVerdict = spamEngineVerdict(raw, eventId, evKind, relayTail, verified);
          if (spamVerdict === 'drop') {
            droppedSpamCount++;
            vetoArchive(eventId);
            return;
          }
          // Drop settings wraps off the relay stream (loaded from D1).
          if (evKind === 1059) {
            const kTag = extractTagValue(raw, 'k');
            if (kTag === 'nym-sync') {
              if (!isSyncPingWrap(raw)) return;
            } else {
              const dTag = extractTagValue(raw, 'd');
              if (dTag && dTag.startsWith('nymchat-')) return;
            }
          }
          info.eventCount++;
          if (archiveEnabled) {
            if (isArchivableChannelKind(evKind)) { if (spamVerdict === 'pass') archiveInboundEvent(raw, evKind, eventId); }
            else if (isArchivableEmojiKind(evKind)) archiveInboundEmoji(raw, evKind);
            else if (evKind === 5) deleteArchivedFromDeletion(raw);
          }
          if (spamVerdict === 'hold') return;
          touchSubscription(raw);
          sendToClient(raw.slice(0, -1) + relayTail);

        // ["OK","eventId",bool,"msg"]
        } else if (raw.startsWith('["OK",')) {
          const okMatch = raw.match(/^\["OK",\s*(?:"([^"\\]{0,128})"|null),\s*(true|false)\s*(?:,\s*"((?:[^"\\]|\\.)*)")?/);
          if (!okMatch) return;
          const okId = okMatch[1] || null;
          const acceptedFlag = okMatch[2] === 'true';
          const reason = okMatch[3] || '';
          if (okId && relayUrl === APP_RELAY && pendingAppArchive.has(okId)) {
            if (settleAppArchive(okId, acceptedFlag)) runArchive(flushArchive());
          }
          if (!acceptedFlag && isRelayWideRejection(reason) && !isRateLimited(reason)) refuseWritesAfter(relayUrl, okId);
          if (okId) {
            if (relayUrl !== APP_RELAY && seenOKs.has(okId)) return;
            seenOKs.add(okId);
          }
          sendToClient(JSON.stringify(['OK', okId, acceptedFlag, reason, relayUrl]));

        } else if (raw.startsWith('["EOSE",')) {
          const eoseMatch = raw.match(/^\["EOSE",\s*"([^"\\]{1,128})"/);
          if (!eoseMatch) return;
          const eoseSubId = eoseMatch[1];
          if (answerProbe(info, ws, eoseSubId)) return;
          const parent = childToParent.get(eoseSubId) || eoseSubId;
          if (seenEOSE.has(parent)) return;
          seenEOSE.add(parent);
          if (subActivity.has(parent)) subActivity.set(parent, Date.now());
          sendToClient(JSON.stringify(['EOSE', parent]));

        } else if (raw.startsWith('["AUTH",')) {
          // NIP-42 challenge only; we don't authenticate, and a real auth wall arrives as a CLOSED/NOTICE rejection.
          return;

        } else if (raw.startsWith('["NOTICE",')) {
          const m = raw.match(/^\["NOTICE",\s*"((?:[^"\\]|\\.)*)"/);
          if (!m) return;
          const reason = m[1];
          if (/no such sub|unknown subscription/i.test(reason)) return;
          sendToClient(JSON.stringify(['NOTICE', reason, relayUrl]));

        } else if (raw.startsWith('["CLOSED",')) {
          const m = raw.match(/^\["CLOSED",\s*"([^"\\]{1,128})",\s*"((?:[^"\\]|\\.)*)"/);
          if (!m) return;
          const closedSubId = m[1];
          const reason = m[2];
          if (answerProbe(info, ws, closedSubId)) return;
          const parentSubId = childToParent.get(closedSubId) || closedSubId;
          if (!activeSubscriptions.has(parentSubId) && wroteKinds.has(closedSubId)) {
            if (isRelayWideRejection(reason) && !isRateLimited(reason)) refuseWritesAfter(relayUrl, closedSubId);
            sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
            return;
          }
          const splitList = splitChildren.get(parentSubId);
          const closedChild = splitList ? splitList.find((c) => c.childSubId === closedSubId) : null;
          const closedFilters = resplitChildFilters.get(closedSubId) || (closedChild ? closedChild.filters : (splitList ? null : subFilters.get(parentSubId)));
          if (isSplittableRefusal(reason) && closedFilters && closedFilters.length > 1
            && !closedFilters.some(isScopedFilter) && activeSubscriptions.has(parentSubId)) {
            noteRefused(relayUrl, closedFilters);
            noteSplittable(relayUrl, closedFilters);
            const tag = closedSubId.startsWith(parentSubId + '~cr') ? closedSubId.slice(parentSubId.length + 3)
              : (closedChild ? String(splitList.indexOf(closedChild)) : '');
            if (sendResplit(relayUrl, ws, parentSubId, closedFilters, tag, kindBlacklist.get(relayUrl))) return;
          }
          if (isRateLimited(reason)) {
            if (!splitList) {
              const targets = subRelays.get(parentSubId);
              if (targets) targets.delete(relayUrl);
            }
            sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
            return;
          }
          if (isAuthRejection(reason) || (isRelayWideRejection(reason) && !!closedFilters && closedFilters.some(isScopedFilter))) {
            noteRefused(relayUrl, closedFilters);
            if (!splitList) {
              const targets = subRelays.get(parentSubId);
              if (targets) targets.delete(relayUrl);
            }
            sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
            return;
          }
          if (isRelayWideRejection(reason)) {
            markPermanentlySkipped(relayUrl, reason);
            sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
            return;
          }
          if (isUnsupportedKind(reason)) {
            const rejectedKind = extractRejectedKind(reason);
            if (rejectedKind !== null) {
              let bl = kindBlacklist.get(relayUrl);
              if (!bl) { bl = new Set(); kindBlacklist.set(relayUrl, bl); }
              if (bl.size < MAX_KIND_BLACKLIST_KINDS) bl.add(rejectedKind);
            }
            const blockedSet = kindBlacklist.get(relayUrl);
            const children = splitChildren.get(parentSubId);
            const upstreamInfo = upstreams.get(relayUrl);
            const retryKey = relayUrl + '\n' + parentSubId;
            const retries = closedKindRetries.get(retryKey) || 0;
            const ready = upstreamInfo && upstreamInfo.ws && upstreamInfo.ws.readyState === 1;
            let resent = false;
            // Resend only if the request actually changed, capped, to avoid loops.
            if (ready && retries < 3) {
              if (children) {
                const child = children.find(c => c.childSubId === closedSubId);
                if (child) {
                  const newPayload = buildChildPayload(child, blockedSet);
                  if (newPayload && newPayload !== child.rawChild) {
                    try { upstreamInfo.ws.send(newPayload); resent = true; } catch {}
                  }
                }
              } else if (activeSubscriptions.has(parentSubId) && blockedSet && blockedSet.size > 0) {
                const rawReq = activeSubscriptions.get(parentSubId);
                const stripped = stripKindsFromReq(rawReq, blockedSet);
                if (stripped && stripped !== rawReq) {
                  try { upstreamInfo.ws.send(stripped); resent = true; } catch {}
                }
              }
            }
            if (resent) {
              if (closedKindRetries.size > 5000) closedKindRetries.clear();
              closedKindRetries.set(retryKey, retries + 1);
            } else {
              const targets = subRelays.get(parentSubId);
              if (targets) targets.delete(relayUrl);
            }
            sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
            return;
          }
          sendToClient(JSON.stringify(['CLOSED', parentSubId, reason, relayUrl]));
        }
      };

      ws.addEventListener('message', (event) => {
        info.lastFrameAt = Date.now();
        if (filtersReady) fromUpstream(event);
        else if (serverOpen) holdEarlyFrame(fromUpstream, event, false);
      });

      ws.addEventListener('close', () => {
        clearTimeout(timeout);
        releaseSlot();
        if (info.handled) return;
        info.handled = true;

        const wasConnected = info.status === 'connected';
        info.status = 'closed';
        if (!current()) return;
        upstreams.delete(relayUrl);
        pendingGeoEvents.delete(relayUrl);
        for (const targets of subRelays.values()) targets.delete(relayUrl);
        for (const k of closedKindRetries.keys()) {
          if (k.startsWith(relayUrl + '\n')) closedKindRetries.delete(k);
        }
        schedulePoolStatus();

        if (wasConnected) {
          if (Date.now() - (info.openedAt || 0) >= STABLE_SESSION_MS) {
            reconnectAttempts.delete(relayUrl);
          }
          scheduleReconnect(relayUrl, type);
        } else {
          trackRelayFailure(relayUrl);
          retryAfterFailure(relayUrl, type);
        }
      });

      ws.addEventListener('error', () => {
        clearTimeout(timeout);
        releaseSlot();
        if (info.handled) return;
        info.handled = true;

        info.status = 'failed';
        if (!current()) return;
        trackRelayFailure(relayUrl);
        upstreams.delete(relayUrl);
        pendingGeoEvents.delete(relayUrl);
        retryAfterFailure(relayUrl, type);
        schedulePoolStatus();
      });
      } catch {
        info.handled = true;
        info.status = 'failed';
        trackRelayFailure(relayUrl);
        upstreams.delete(relayUrl);
        pendingGeoEvents.delete(relayUrl);
        releaseSlot();
        retryAfterFailure(relayUrl, type);
        schedulePoolStatus();
      }
    }

    if (relayUrl !== APP_RELAY && shouldCheckRelayDns(env) && hostNeedsDnsCheck(relayUrl)) {
      let host = '';
      try { host = new URL(relayUrl).hostname; } catch { host = ''; }
      const dnsWork = hostAddressScope(host).catch(() => 'unknown').then((scope) => {
        if (!serverOpen || !current()) {
          releaseSlot();
          return;
        }
        if (scope === 'public') {
          openUpstream();
          return;
        }
        info.handled = true;
        info.status = 'failed';
        trackRelayFailure(relayUrl);
        upstreams.delete(relayUrl);
        pendingGeoEvents.delete(relayUrl);
        releaseSlot();
        if (scope === 'private') markPermanentlySkipped(relayUrl, 'blocked: private host');
        retryAfterFailure(relayUrl, type);
        schedulePoolStatus();
      });
      if (context && typeof context.waitUntil === 'function') {
        try { context.waitUntil(dnsWork); } catch {}
      }
      return;
    }

    openUpstream();
  }

  function reviewHeldMuted(ev, frame) {
    if (!ev || (ev.kind !== 20000 && ev.kind !== 23333) || typeof ev.pubkey !== 'string' || typeof ev.content !== 'string' || !ev.content || !Array.isArray(ev.tags) || typeof frame !== 'string') return;
    if (!gate.p.has(ev.pubkey.toLowerCase())) return;
    if (!verifySignedEvent(ev)) return;
    const job = Object.assign({
      release: () => {
        if (!serverOpen) return true;
        if (reviewedOk.size >= 200) reviewedOk.delete(reviewedOk.values().next().value);
        reviewedOk.add(ev.id);
        handleClientFrame({ data: frame });
        return true;
      },
      retract: () => true
    }, spamEngineJob(ev, ev.kind, { score: 0, copies: 0 }));
    try { spam.reviewMuted(job); } catch { }
  }

  function heldOutbound(ev, frame) {
    if (ev && ev.kind === 1984) runArchive(noteReport(env, ev, 'pool').then((ok) => (ok ? reviewSpamReport(env, ev, { context }) : null)).catch(() => null));
    if (ev && typeof ev.id === 'string' && reviewedOk.delete(ev.id)) return false;
    if (sockHeld && sockHeldPubkey && !gate.p.has(sockHeldPubkey) && !spam.isMuted(sockHeldPubkey)) { sockHeld = null; sockHeldPubkey = ''; }
    let mode = sockHeld;
    if (!mode) {
      mode = eventHit(gate, ev);
      if (mode && ev && typeof ev.pubkey === 'string' && gate.p.has(ev.pubkey.toLowerCase())) { sockHeld = mode; sockHeldPubkey = ev.pubkey.toLowerCase(); }
    }
    if (!mode) return false;
    reviewHeldMuted(ev, frame);
    if (ev && typeof ev.id === 'string') {
      sendToClient(JSON.stringify(mode === 'reject'
        ? ['OK', ev.id, false, 'blocked: not accepted']
        : ['OK', ev.id, true, '']));
    }
    return true;
  }

  function reportWaits(ev, forward) {
    const ids = reportEventIds(ev);
    if (!ids) return false;
    const checked = reportIdsCheckable(ids) && verifySignedEvent(ev) ? reportTargetsKnown(ids) : Promise.resolve(false);
    runArchive(checked.then((known) => {
      if (!serverOpen) return;
      if (known) forward();
      else if (typeof ev.id === 'string') sendToClient(JSON.stringify(['OK', ev.id, true, '']));
    }).catch(() => null));
    return true;
  }

  const outbound = outboundGate(env, { verify: verifySignedEvent, keep: runArchive, label: 'Pool' });

  function outboundRefused(ev) {
    const why = outbound.check(ev);
    if (!why) { noteWrite(ev); return false; }
    if (ev && typeof ev.id === 'string') sendToClient(JSON.stringify(['OK', ev.id, false, why]));
    return true;
  }

  function queuePendingGeo(url, msg) {
    let list = pendingGeoEvents.get(url);
    if (!list) { list = []; pendingGeoEvents.set(url, list); }
    if (list.length >= PENDING_GEO_PER_RELAY) list.shift();
    list.push(msg);
  }

  function sendAppRelayOnly(msg) {
    const info = upstreams.get(APP_RELAY);
    if (!info) return;
    if (info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN) {
      try { info.ws.send(msg); } catch {}
      return;
    }
    if (info.status === 'connecting') {
      queuePendingGeo(APP_RELAY, msg);
    }
  }

  function anyUpstreamOpen() {
    for (const info of upstreams.values()) {
      if (info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  function holdEarly(msg, kind) {
    if (heldEarly.length >= HELD_EARLY_MAX) heldEarly.shift();
    heldEarly.push({ msg, kind, at: Date.now() });
  }

  function sendHeldEarly(relayUrl, ws) {
    const now = Date.now();
    while (heldEarly.length && now - heldEarly[0].at > HELD_EARLY_MS) heldEarly.shift();
    const blocked = blockedWriteKinds(relayUrl);
    for (const h of heldEarly) {
      if (h.kind >= 0 && blocked && blocked.has(h.kind)) continue;
      try { ws.send(h.msg); } catch {}
    }
  }

  function sendWriteOnly(msg, blocked) {
    WRITE_ONLY_RELAYS.forEach((url) => {
      const info = upstreams.get(url);
      if (!info || (blocked && blocked(url, info))) return;
      if (info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN) {
        try { info.ws.send(msg); } catch {}
      } else if (info.status === 'connecting' && msg.startsWith('["EVENT"')) {
        queuePendingGeo(url, msg);
      }
    });
  }

  function sendToUpstreams(data, filter) {
    const msg = typeof data === 'string' ? data : JSON.stringify(data);
    sendWriteOnly(msg, filter ? (url, info) => !filter(url, info) : null);
    upstreams.forEach((info, url) => {
      if (WRITE_ONLY_RELAYS.has(url)) return;
      if (info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN) {
        if (!filter || filter(url, info)) {
          try { info.ws.send(msg); } catch {}
        }
      }
    });
  }

  function refuseEvent(ev, reason) {
    if (ev && typeof ev.id === 'string') sendToClient(JSON.stringify(['OK', ev.id, false, reason]));
  }

  function outboundRateOk(ev) {
    const now = Date.now();
    if (now < ipEventBlockedUntil || !eventBucket.take(1, now)) {
      refuseEvent(ev, 'rate-limited: slow down');
      return false;
    }
    if (ipKey && ++ipEventUnits >= POOL_IP_CHARGE_BATCH) {
      const units = ipEventUnits;
      ipEventUnits = 0;
      runArchive(cacheRateTake('pool-events', ipKey, units, POOL_EVENTS_PER_IP_MIN, 60000).then((ok) => {
        if (!ok) ipEventBlockedUntil = Date.now() + 60000;
      }, () => null));
    }
    return true;
  }

  function canonicalRelayList(list, max) {
    const out = [];
    if (!Array.isArray(list)) return out;
    const seen = new Set();
    for (const url of list.slice(0, MAX_RELAY_LIST)) {
      const c = canonicalRelayUrl(url);
      if (!c || seen.has(c)) continue;
      seen.add(c);
      out.push(c);
      if (out.length >= max) break;
    }
    return out;
  }

  function closeSubscription(subId) {
    const targets = subRelays.get(subId);
    const children = splitChildren.get(subId);
    if (children) {
      if (targets && targets.size > 0) {
        for (const child of children) {
          sendToUpstreams(JSON.stringify(['CLOSE', child.childSubId]), (url) => targets.has(url));
        }
      }
      for (const child of children) childToParent.delete(child.childSubId);
      splitChildren.delete(subId);
    } else if (targets && targets.size > 0) {
      sendToUpstreams(JSON.stringify(['CLOSE', subId]), (url) => targets.has(url));
    }
    const resplit = resplitByParent.get(subId);
    if (resplit) {
      for (const childSubId of resplit) {
        if (targets && targets.size > 0) sendToUpstreams(JSON.stringify(['CLOSE', childSubId]), (url) => targets.has(url));
        childToParent.delete(childSubId);
        resplitChildFilters.delete(childSubId);
      }
      resplitByParent.delete(subId);
    }
    activeSubscriptions.delete(subId);
    subFilters.delete(subId);
    subRole.delete(subId);
    subRelays.delete(subId);
    seenEOSE.delete(subId);
    subActivity.delete(subId);
  }

  function evictIdlestSubscription() {
    let victim = null;
    let oldest = Infinity;
    for (const [subId, at] of subActivity) {
      if (at < oldest) { oldest = at; victim = subId; }
    }
    if (victim === null) victim = activeSubscriptions.keys().next().value;
    if (victim === undefined || victim === null) return;
    closeSubscription(victim);
    sendToClient(JSON.stringify(['CLOSED', victim, 'closed: subscription limit reached']));
  }

  let pendingRelaysConfig = null;
  let relaysTimer = null;

  function applyRelaysConfig(config) {
    dmRelays = canonicalRelayList(config.dmRelays, MAX_RELAY_LIST);
    const criticalRelays = canonicalRelayList(config.critical || config.relays, MAX_RELAY_LIST);
    const geoRelays = canonicalRelayList(config.geo, MAX_RELAY_LIST);

    relayRole.clear();
    for (const url of criticalRelays) relayRole.set(url, 'critical');
    for (const url of geoRelays) if (!relayRole.has(url)) relayRole.set(url, 'geo');

    const requestedRelays = [...relayRole.keys()].slice(0, MAX_UPSTREAMS);
    const newRelaySet = new Set(requestedRelays);
    for (const url of [...relayRole.keys()]) if (!newRelaySet.has(url)) relayRole.delete(url);

    let removed = false;
    for (const [url, info] of [...upstreams]) {
      if (!newRelaySet.has(url)) {
        removed = true;
        upstreams.delete(url);
        for (const targets of subRelays.values()) targets.delete(url);
        for (const k of closedKindRetries.keys()) {
          if (k.startsWith(url + '\n')) closedKindRetries.delete(k);
        }
        try { if (info.ws) info.ws.close(); } catch {}
      }
    }
    if (removed) schedulePoolStatus();
    for (const url of [...pendingGeoEvents.keys()]) {
      if (!newRelaySet.has(url)) pendingGeoEvents.delete(url);
    }
    connectionQueue = connectionQueue.filter((entry) => {
      if (newRelaySet.has(entry.relayUrl)) return true;
      pendingConnect.delete(entry.relayUrl);
      return false;
    });

    for (const [url, timerId] of reconnectTimers) {
      if (newRelaySet.has(url)) continue;
      clearTimeout(timerId);
      reconnectTimers.delete(url);
      pendingReconnect.delete(url);
      reconnectAttempts.delete(url);
      everConnected.delete(url);
    }

    for (const url of requestedRelays) {
      if (!upstreams.has(url) && !pendingReconnect.has(url)) {
        queueConnection(url, 'read');
      }
    }
  }

  function handleClientFrame(event) {
    try {
      if (typeof event.data !== 'string' || event.data.length > CLIENT_FRAME_MAX) return;
      let msg = JSON.parse(event.data);
      if (!Array.isArray(msg)) return;

      // ["ROLE", role, <inner message...>] routes the inner message only to relays tagged with that role.
      let routedRole = null;
      if (msg[0] === 'ROLE') {
        routedRole = msg[1];
        if (routedRole !== 'critical' && routedRole !== 'geo' && routedRole !== 'all') return;
        msg = msg.slice(2);
        if (!Array.isArray(msg) || msg.length === 0) return;
      }
      const rawMsg = routedRole ? JSON.stringify(msg) : event.data;

      const msgType = msg[0];

          if (msgType === 'RELAYS') {
            const config = msg[1];
            if (!config || typeof config !== 'object') return;
            sendPoolStatus();
            if (!relaysBucket.take()) {
              pendingRelaysConfig = config;
              if (!relaysTimer) {
                relaysTimer = setTimeout(() => {
                  relaysTimer = null;
                  const next = pendingRelaysConfig;
                  pendingRelaysConfig = null;
                  if (next && serverOpen) applyRelaysConfig(next);
                }, 6000);
              }
              return;
            }
            pendingRelaysConfig = null;
            applyRelaysConfig(config);
          } else if (msgType === 'EVENT') {
            if (!msg[1] || typeof msg[1] !== 'object') return;
            if (!outboundRateOk(msg[1])) return;
            if (outboundBlobRefused(msg[1])) return;
            if (outboundBridgeRefused(msg[1])) return;
            if (heldOutbound(msg[1], event.data)) return;
            if (outboundRefused(msg[1])) return;
            const evtKind = msg[1] && typeof msg[1].kind === 'number' ? msg[1].kind : -1;
            if (archiveEnabled) { archiveOutgoingEvent(msg[1]); archiveOutgoingEmoji(msg[1]); }
            const sendEvent = () => {
              if (isAppRelayOnlyEvent(msg[1])) { sendAppRelayOnly(rawMsg); return; }
              if (!anyUpstreamOpen()) { holdEarly(rawMsg, evtKind); return; }
              sendToUpstreams(rawMsg, (url) => {
                if (evtKind < 0) return true;
                const blocked = blockedWriteKinds(url);
                return !(blocked && blocked.has(evtKind));
              });
            };
            if (!reportWaits(msg[1], sendEvent)) sendEvent();
          } else if (msgType === 'GEO_EVENT') {
            const geoEvt = msg[1];
            if (!geoEvt || typeof geoEvt !== 'object') return;
            if (!outboundRateOk(geoEvt)) return;
            if (outboundBlobRefused(geoEvt)) return;
            if (outboundBridgeRefused(geoEvt)) return;
            if (heldOutbound(geoEvt, event.data)) return;
            if (outboundRefused(geoEvt)) return;
            const evtKind = geoEvt && typeof geoEvt.kind === 'number' ? geoEvt.kind : -1;
            if (archiveEnabled) archiveOutgoingEvent(geoEvt);
            const sendGeo = () => {
              if (isAppRelayOnlyEvent(geoEvt)) { sendAppRelayOnly(JSON.stringify(['EVENT', geoEvt])); return; }
              const isBlockedFor = (url) => {
                if (evtKind < 0) return false;
                const blocked = blockedWriteKinds(url);
                return !!(blocked && blocked.has(evtKind));
              };
              const geoMsg = JSON.stringify(['EVENT', geoEvt]);
              const geoUrls = canonicalRelayList(msg[2], MAX_UPSTREAMS);
              const geoSet = new Set(geoUrls);
              const sentGeo = new Set();
              sendWriteOnly(geoMsg, isBlockedFor);
              upstreams.forEach((info, url) => {
                if (WRITE_ONLY_RELAYS.has(url)) return;
                if (geoSet.has(url) && info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN && !isBlockedFor(url)) {
                  try { info.ws.send(geoMsg); sentGeo.add(url); } catch {}
                }
              });
              // Connections are driven by the sharded RELAYS config, so a worker never reaches outside its assigned set.
              for (const url of geoUrls) {
                if (sentGeo.has(url)) continue;
                if (isBlockedFor(url)) continue;
                const info = upstreams.get(url);
                if (info && info.status === 'connecting') queuePendingGeo(url, geoMsg);
              }
              upstreams.forEach((info, url) => {
                if (WRITE_ONLY_RELAYS.has(url)) return;
                if (sentGeo.has(url)) return;
                if (!geoSet.has(url) && info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN && !isBlockedFor(url)) {
                  try { info.ws.send(geoMsg); } catch {}
                }
              });
            };
            if (!reportWaits(geoEvt, sendGeo)) sendGeo();
          } else if (msgType === 'DM_EVENT') {
            const dmEvt = msg[1];
            if (!dmEvt || typeof dmEvt !== 'object') return;
            if (!outboundRateOk(dmEvt)) return;
            if (outboundBlobRefused(dmEvt)) return;
            if (outboundBridgeRefused(dmEvt)) return;
            if (heldOutbound(dmEvt, event.data)) return;
            if (outboundRefused(dmEvt)) return;
            const sendDm = () => {
              if (isAppRelayOnlyEvent(dmEvt)) { sendAppRelayOnly(JSON.stringify(['EVENT', dmEvt])); return; }
              const evtKind = dmEvt && typeof dmEvt.kind === 'number' ? dmEvt.kind : -1;
              const isBlockedFor = (url) => {
                if (evtKind < 0) return false;
                const blocked = blockedWriteKinds(url);
                return !!(blocked && blocked.has(evtKind));
              };
              const dmMsg = JSON.stringify(['EVENT', dmEvt]);
              if (!anyUpstreamOpen()) { holdEarly(dmMsg, evtKind); return; }
              const dmSet = new Set(dmRelays);
              sendWriteOnly(dmMsg, isBlockedFor);
              upstreams.forEach((info, url) => {
                if (WRITE_ONLY_RELAYS.has(url)) return;
                if (dmSet.has(url) && info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN && !isBlockedFor(url)) {
                  try { info.ws.send(dmMsg); } catch {}
                }
              });
              upstreams.forEach((info, url) => {
                if (WRITE_ONLY_RELAYS.has(url)) return;
                if (dmSet.has(url)) return;
                if (info.status === 'connected' && info.ws && info.ws.readyState === WebSocket.OPEN && !isBlockedFor(url)) {
                  try { info.ws.send(dmMsg); } catch {}
                }
              });
            };
            if (!reportWaits(dmEvt, sendDm)) sendDm();
          } else if (msgType === 'COVER') {
            if (event.data.length <= MAX_COVER_FRAME && coverBucket.take()) answerCover(event.data.length);
          } else if (msgType === 'REQ') {
            const subId = msg[1];
            if (typeof subId !== 'string' || !subId || subId.length > MAX_SUB_ID) return;
            const filters = msg.slice(2);
            if (filters.length === 0 || filters.length > MAX_REQ_FILTERS
              || !filters.every((f) => f && typeof f === 'object' && !Array.isArray(f))) {
              sendToClient(JSON.stringify(['CLOSED', subId, 'closed: filter limit reached']));
              return;
            }
            if (!reqBucket.take()) {
              sendToClient(JSON.stringify(['CLOSED', subId, 'closed: request limit reached']));
              return;
            }
            if (activeSubscriptions.has(subId)) closeSubscription(subId);
            while (activeSubscriptions.size >= MAX_ACTIVE_SUBS) evictIdlestSubscription();
            activeSubscriptions.set(subId, rawMsg);
            subFilters.set(subId, filters);
            subActivity.set(subId, Date.now());
            subRole.set(subId, routedRole || 'all');
            subRelays.set(subId, new Set());
            const children = buildChildrenForParent(subId, msg);
            if (children) {
              splitChildren.set(subId, children);
              for (const child of children) childToParent.set(child.childSubId, subId);
            }
            staggerSubscribe(subId);
          } else if (msgType === 'KIND_BLACKLIST') {
            const config = msg[1];
            if (!config || typeof config !== 'object') return;
            clientKindBlacklist.clear();
            for (const relay of Object.keys(config).slice(0, MAX_KIND_BLACKLIST_RELAYS)) {
              const url = canonicalRelayUrl(relay);
              const kinds = config[relay];
              if (!url || !Array.isArray(kinds) || kinds.length === 0) continue;
              const set = new Set(kinds.filter(k => Number.isSafeInteger(k)).slice(0, MAX_KIND_BLACKLIST_KINDS));
              if (set.size > 0) clientKindBlacklist.set(url, set);
            }
          } else if (msgType === 'CLOSE') {
            const subId = msg[1];
            if (typeof subId !== 'string' || !subId) return;
            closeSubscription(subId);
          }
    } catch {
    }
  }

  let admitted = false;
  let filtersReady = false;
  const earlyFrames = [];
  let earlyChars = 0;

  function dropEarly() {
    earlyFrames.length = 0;
    earlyHoldGive(earlyChars);
    earlyChars = 0;
  }

  function refuseClient(code, reason) {
    dropEarly();
    if (!serverOpen) return;
    try { server.close(code, reason); } catch {}
    cleanupAll();
  }

  function holdEarlyFrame(handle, event, fromClient) {
    const data = event.data;
    if (typeof data !== 'string') return;
    if (fromClient ? data.length > CLIENT_FRAME_MAX : (data.length < 10 || data.length > UPSTREAM_FRAME_MAX)) return;
    if (earlyFrames.length >= POOL_EARLY_FRAMES_MAX || earlyChars + data.length > POOL_EARLY_CHARS_MAX) {
      if (fromClient) refuseClient(1008, 'too many frames before the pool was ready');
      return;
    }
    if (!earlyHoldTake(data.length)) {
      if (fromClient) refuseClient(1013, 'pool busy, reconnect shortly');
      return;
    }
    earlyFrames.push({ handle, event, size: data.length, relays: fromClient && RX_RELAYS_FRAME.test(data) });
    earlyChars += data.length;
  }

  function runEarly(pick) {
    const run = [];
    const keep = [];
    for (const f of earlyFrames.splice(0)) (pick(f) ? run : keep).push(f);
    earlyFrames.push(...keep);
    for (const f of run) {
      earlyChars -= f.size;
      earlyHoldGive(f.size);
    }
    for (const f of run) {
      if (!serverOpen) break;
      try { f.handle(f.event); } catch {}
    }
  }

  server.addEventListener('message', (event) => {
    if (filtersReady) { handleClientFrame(event); return; }
    if (!serverOpen) return;
    if (admitted && typeof event.data === 'string' && RX_RELAYS_FRAME.test(event.data)) { handleClientFrame(event); return; }
    holdEarlyFrame(handleClientFrame, event, true);
  });

  const opening = poolConnects.allowed(ipKey).then((ok) => {
    if (!serverOpen) return;
    if (!ok) { refuseClient(CONNECT_LIMIT_CODE, CONNECT_LIMIT_REASON); return; }
    admitted = true;
    runEarly((f) => f.relays);
    return gateLoad.then((set) => {
      if (!serverOpen) return;
      if (!gate) gate = set;
      filtersReady = true;
      runEarly(() => true);
    });
  }).catch(() => { refuseClient(1011, 'pool unavailable'); });
  if (context && typeof context.waitUntil === 'function') {
    try { context.waitUntil(opening); } catch {}
  }

  function cleanupAll() {
    serverOpen = false;
    try { const done = spam.flush(); if (done && context && context.waitUntil) context.waitUntil(done); } catch {}
    try { spam.close(); } catch {}
    if (archiveEnabled && archiveBuf.size > 0) {
      const finalFlush = flushArchive().catch(() => { });
      if (context && context.waitUntil) { try { context.waitUntil(finalFlush); } catch {} }
    }
    if (archiveEnabled && emojiBuf.size > 0) {
      const finalEmojiFlush = flushEmojiArchive().catch(() => { });
      if (context && context.waitUntil) { try { context.waitUntil(finalEmojiFlush); } catch {} }
    }
    if (connectionTimer) { clearTimeout(connectionTimer); connectionTimer = null; }
    connectionQueue = [];
    pendingConnect.clear();
    inFlightConnects = 0;
    for (const [, timerId] of reconnectTimers) clearTimeout(timerId);
    reconnectTimers.clear();
    pendingReconnect.clear();
    if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; }
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
    if (relaysTimer) { clearTimeout(relaysTimer); relaysTimer = null; }
    pendingRelaysConfig = null;
    pendingGeoEvents.clear();
    heldEarly.length = 0;
    dropEarly();
    pendingAppArchive.clear();
    activeSubscriptions.clear();
    subActivity.clear();
    subRelays.clear();
    upstreams.forEach((info) => {
      try { if (info.ws) info.ws.close(); } catch {}
    });
    upstreams.clear();
    relayRole.clear();
    subRole.clear();
    splitChildren.clear();
    childToParent.clear();
  }

  server.addEventListener('close', cleanupAll);
  server.addEventListener('error', cleanupAll);

  return new Response(null, {
    status: 101,
    webSocket: client,
  });
}
