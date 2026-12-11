import { getEventHash, schnorr } from './_shared.js';
import { hasD1, replica, edgeCacheGet, edgeCachePut, edgeCacheDelete } from './_d1.js';
import { nymbotPubkeys } from './_spam.js';

const REFRESH_MS = 60000;
const NOPE_CACHE_KEY = "nope";
const NOPE_SNAP_KEY = "nope-snap";
const NOPE_DELTA_KEY = "nope-delta/";
const SNAP_MS = 15 * 60000;
const LOG_PAGE = 5000;
const NOW_MS_SQL = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const LOG_TRIGGERS = ["nope_log_ins", "nope_log_upd", "nope_log_del"];
const HEX64 = /^[0-9a-f]{64}$/;
const REPORT_TARGET_JSON_MAX = 16384;
const EMOJI_PACK_COORD = /^30030:[0-9a-f]{64}:[^\u0000-\u001f\u007f]{0,1024}$/;
const EMOJI_CODE = /^[a-zA-Z0-9_]{1,64}$/;
const EMOJI_URL = /^https?:\/\//i;
const PACK_URL_MAX = 500;
const PACK_URLS_MAX = 3000;
const PACK_URL_CHUNK = 50;
const PACK_URLS_TTL_S = 600;
const NICK_SUFFIX = /#[0-9a-f]{4}$/i;
const NICK_MAX = 4096;
const RX_NICK_TAG = /\[\s*"n"\s*,\s*"/g;

export const NOPE_DDL = [
  "CREATE TABLE IF NOT EXISTS nope (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, value TEXT NOT NULL, " +
  "mode TEXT NOT NULL DEFAULT 'shadow', reason TEXT, note TEXT, created_at INTEGER NOT NULL, created_by TEXT, " +
  "expires_at INTEGER NOT NULL DEFAULT 0, report_id TEXT, UNIQUE (kind, value))",
  "CREATE INDEX IF NOT EXISTS nope_kind ON nope (kind)"
];

export const NOPE_LOG_DDL = [
  "CREATE TABLE IF NOT EXISTS nope_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, value TEXT NOT NULL, mode TEXT, " +
  "expires_at INTEGER, gone INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS nope_log_at ON nope_log (at)",
  "CREATE INDEX IF NOT EXISTS nope_expires ON nope (expires_at, kind)",
  "CREATE TRIGGER IF NOT EXISTS nope_log_ins AFTER INSERT ON nope BEGIN " +
  "INSERT INTO nope_log (kind, value, mode, expires_at, gone, at) VALUES (NEW.kind, NEW.value, NEW.mode, NEW.expires_at, 0, " + NOW_MS_SQL + "); END",
  "CREATE TRIGGER IF NOT EXISTS nope_log_upd AFTER UPDATE ON nope BEGIN " +
  "INSERT INTO nope_log (kind, value, mode, expires_at, gone, at) SELECT OLD.kind, OLD.value, NULL, NULL, 1, " + NOW_MS_SQL + " WHERE OLD.kind IS NOT NEW.kind OR OLD.value IS NOT NEW.value; " +
  "INSERT INTO nope_log (kind, value, mode, expires_at, gone, at) VALUES (NEW.kind, NEW.value, NEW.mode, NEW.expires_at, 0, " + NOW_MS_SQL + "); END",
  "CREATE TRIGGER IF NOT EXISTS nope_log_del AFTER DELETE ON nope WHEN OLD.expires_at = 0 OR OLD.expires_at > " + NOW_MS_SQL + " BEGIN " +
  "INSERT INTO nope_log (kind, value, mode, expires_at, gone, at) VALUES (OLD.kind, OLD.value, NULL, NULL, 1, " + NOW_MS_SQL + "); END"
];

const REPORT_DDL = [
  "CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, reporter TEXT NOT NULL, target_pubkey TEXT, target_event TEXT, " +
  "report_type TEXT, content TEXT, created_at INTEGER NOT NULL, received_at INTEGER NOT NULL, source TEXT, " +
  "channel TEXT, target_kind INTEGER, target_json TEXT, status TEXT NOT NULL DEFAULT 'open', attempts INTEGER NOT NULL DEFAULT 0, " +
  "handled_at INTEGER NOT NULL DEFAULT 0, handled_by TEXT, verdict TEXT, notified_at INTEGER NOT NULL DEFAULT 0, " +
  "group_key TEXT, raw TEXT)",
  "CREATE INDEX IF NOT EXISTS reports_status ON reports (status, received_at)",
  "CREATE INDEX IF NOT EXISTS reports_target ON reports (target_pubkey)",
  "CREATE INDEX IF NOT EXISTS reports_reporter ON reports (reporter, received_at)",
  "ALTER TABLE reports ADD COLUMN target_coord TEXT",
  "CREATE INDEX IF NOT EXISTS reports_reporter_group ON reports (reporter, group_key, received_at, id)"
];

function emptySet() {
  return { p: new Map(), e: new Map(), m: [], d: [], t: [], dd: [], dt: [], dp: new Set(), k: new Set(), kp: new Set(), bots: new Set(), n: 0, at: 0, ok: false };
}

const PM_MAX = 2000;
const DP_MAX = 20000;
const CHANNEL_LIST_MAX = 2000;

function channelList(arr) {
  return Array.isArray(arr) ? Array.from(new Set(arr.filter((v) => typeof v === "string" && v))).sort().slice(0, CHANNEL_LIST_MAX) : [];
}
const PM_SCAN = 65536;
const PM_ODD = /[^\x20-\x7e]/;
const PM_INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const PM_FULLWIDTH = /[\uff01-\uff5e]/g;
const PM_DOTS = /[\u3002\uff61\ufe52]/g;
const PM_SPACES = /[\t\n\u000b\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
const PM_DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

function pmFold(v) {
  let s = typeof v === "string" ? v : "";
  if (!s) return "";
  if (s.length > PM_SCAN) s = s.slice(0, PM_SCAN);
  if (PM_ODD.test(s)) {
    s = s.replace(PM_INVISIBLE, "").replace(PM_FULLWIDTH, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(PM_DOTS, ".");
  }
  return s.replace(PM_SPACES, " ").toLowerCase().trim();
}

export function pmDomain(v) {
  let s = pmFold(v);
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?# ].*$/, "");
  const at = s.lastIndexOf("@");
  if (at !== -1) s = s.slice(at + 1);
  s = s.replace(/:\d*$/, "").replace(/^\.+|\.+$/g, "");
  if (s.startsWith("www.")) s = s.slice(4);
  return s && s.length <= 253 && PM_DOMAIN.test(s) ? s : "";
}

export function pmTerm(v) {
  const s = pmFold(v);
  return s.length >= 3 && s.length <= 200 ? s : "";
}

function pmList(values) {
  return Array.from(new Set(values.filter(Boolean))).sort().slice(0, PM_MAX);
}

let cache = emptySet();
let previous = null;
let loading = null;
let loadingAt = 0;
let reading = null;
let snapSeq = -1;
let logTried = false;
const forgotten = new Map();
const FORGOTTEN_MS = REFRESH_MS * 2;
const FORGOTTEN_MAX = 5000;
const LOAD_TIMEOUT_MS = 4000;
const READ_ABANDON_MS = 120000;

function withTimeout(p, ms) {
  let timer = null;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("filter read timed out")), ms); });
  return Promise.race([Promise.resolve(p).finally(() => { if (timer) clearTimeout(timer); }), limit]);
}

export function _resetFilterCache() { cache = emptySet(); previous = null; loading = null; loadingAt = 0; reading = null; snapSeq = -1; logTried = false; forgotten.clear(); }

const LIVE_SQL = "SELECT kind, value, mode, expires_at FROM nope WHERE expires_at = 0 OR expires_at > ?";

function rowOf(r) {
  return { kind: r.kind, value: r.value, mode: r.mode, expires_at: r.expires_at };
}

async function readAllRows(db) {
  const hit = await edgeCacheGet(NOPE_CACHE_KEY);
  if (Array.isArray(hit)) return hit;
  let rs;
  try {
    rs = await replica(db).prepare(LIVE_SQL).bind(Date.now()).all();
  } catch (e) {
    for (const ddl of NOPE_DDL) { try { await db.prepare(ddl).run(); } catch (_) { } }
    rs = await db.prepare(LIVE_SQL).bind(Date.now()).all();
  }
  const rows = ((rs && rs.results) || []).map(rowOf);
  await edgeCachePut(NOPE_CACHE_KEY, rows, REFRESH_MS / 1000);
  return rows;
}

async function ensureLog(db) {
  if (logTried) return;
  logTried = true;
  for (const ddl of NOPE_LOG_DDL) { try { await db.prepare(ddl).run(); } catch (_) { } }
}

async function readSnapshot(db, fresh) {
  if (typeof db.batch !== "function") return null;
  if (!fresh) {
    const hit = await edgeCacheGet(NOPE_SNAP_KEY);
    if (hit && hit.none) return null;
    if (hit && Array.isArray(hit.rows) && Number.isFinite(hit.seq)) return hit;
  }
  const r = replica(db);
  let res;
  try {
    res = await r.batch([
      r.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name IN (?, ?, ?)").bind(...LOG_TRIGGERS),
      r.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM nope_log"),
      r.prepare(LIVE_SQL).bind(Date.now())
    ]);
  } catch (_) { res = null; }
  const n = res && res[0] && res[0].results && res[0].results[0] ? Number(res[0].results[0].n) : 0;
  if (n !== LOG_TRIGGERS.length) {
    if (logTried) await edgeCachePut(NOPE_SNAP_KEY, { none: true }, SNAP_MS / 1000);
    await ensureLog(db);
    return null;
  }
  const snap = { seq: Number(res[1].results[0].seq) || 0, rows: ((res[2] && res[2].results) || []).map(rowOf) };
  await edgeCachePut(NOPE_SNAP_KEY, snap, SNAP_MS / 1000);
  return snap;
}

async function readDelta(db, seq) {
  const key = NOPE_DELTA_KEY + seq;
  const hit = await edgeCacheGet(key);
  if (Array.isArray(hit)) return hit;
  const rs = await replica(db).prepare("SELECT seq, kind, value, mode, expires_at, gone FROM nope_log WHERE seq > ? ORDER BY seq LIMIT " + LOG_PAGE).bind(seq).all();
  const rows = ((rs && rs.results) || []).map((r) => ({ kind: r.kind, value: r.value, mode: r.mode, expires_at: r.expires_at, gone: r.gone ? 1 : 0 }));
  await edgeCachePut(key, rows, REFRESH_MS / 1000);
  return rows;
}

async function readRows(db) {
  let snap = await readSnapshot(db, false);
  if (!snap) { snapSeq = -1; return readAllRows(db); }
  let delta;
  try { delta = await readDelta(db, snap.seq); } catch (_) { snapSeq = -1; return readAllRows(db); }
  if (delta.length >= LOG_PAGE) {
    snap = await readSnapshot(db, true);
    if (!snap) { snapSeq = -1; return readAllRows(db); }
    delta = [];
  }
  snapSeq = snap.seq;
  if (!delta.length) return snap.rows;
  const rows = new Map();
  for (const r of snap.rows) rows.set(r.kind + "\u0000" + r.value, r);
  for (const r of delta) {
    const k = r.kind + "\u0000" + r.value;
    if (r.gone) rows.delete(k);
    else rows.set(k, r);
  }
  return Array.from(rows.values());
}

async function readSet(env) {
  const db = env && env.DB_NOPE;
  const out = emptySet();
  out.at = Date.now();
  out.bots = nymbotPubkeys(env);
  if (!hasD1(db)) { out.ok = true; return out; }
  let rows;
  try { rows = await readRows(db); } catch (e) { return out; }
  out.ok = true;
  const now = Date.now();
  for (const r of rows) {
    if (r.expires_at && r.expires_at > 0 && r.expires_at < now) continue;
    if (r.kind === "emoji_pack") {
      const c = packValue(r.value);
      if (c) { out.k.add(c); out.kp.add(c.slice(6, 70)); }
      continue;
    }
    if (r.kind === "dm_domain") { out.dd.push(pmDomain(r.value)); continue; }
    if (r.kind === "dm_term") { out.dt.push(pmTerm(r.value)); continue; }
    const v = String(r.value || "").trim().toLowerCase();
    if (!v) continue;
    const mode = r.mode === "reject" ? "reject" : "shadow";
    if (r.kind === "pubkey" && HEX64.test(v)) {
      if (!((forgotten.get(v) || 0) > now)) {
        out.p.set(v, mode);
        if (!(r.expires_at > 0)) out.dp.add(v);
      }
    }
    else if (r.kind === "event" && HEX64.test(v)) out.e.set(v, mode);
    else if (r.kind === "media") out.m.push(v);
    else if (r.kind === "domain") { const h = v.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, ""); if (h) out.d.push(h); }
    else if (r.kind === "term" && v.length >= 3) out.t.push(v);
  }
  out.dd = pmList(out.dd);
  out.dt = pmList(out.dt);
  out.n = out.p.size + out.e.size + out.m.length + out.d.length + out.t.length + out.k.size;
  return out;
}

function packValue(value) {
  let c = String(value || "");
  if (/^30030:[0-9a-fA-F]{64}:/.test(c)) c = "30030:" + c.slice(6, 70).toLowerCase() + c.slice(70);
  return EMOJI_PACK_COORD.test(c) ? c : "";
}

export function packCoordOf(ev) {
  if (!ev || typeof ev !== "object" || ev.kind !== 30030 || typeof ev.pubkey !== "string") return "";
  let d = "";
  if (Array.isArray(ev.tags)) {
    for (const t of ev.tags) if (Array.isArray(t) && t[0] === "d") { d = typeof t[1] === "string" ? t[1] : ""; break; }
  }
  const c = "30030:" + ev.pubkey.toLowerCase() + ":" + d;
  return EMOJI_PACK_COORD.test(c) ? c : "";
}

export function packHit(set, ev) {
  if (!set || !set.k || !set.k.size || !ev || ev.kind !== 30030) return false;
  const c = packCoordOf(ev);
  return !!c && set.k.has(c);
}

export function packJsonHit(set, json) {
  if (!set || !set.k || !set.k.size || typeof json !== "string") return false;
  const pk = rawField(json, "pubkey", 80);
  if (!pk || !(set.kp ? set.kp.has(pk.toLowerCase()) : true)) return false;
  const b = afterBrace(json);
  const end = json.lastIndexOf("}");
  if (b === -1 || end < b) return false;
  let ev;
  try { ev = JSON.parse(json.slice(b, end + 1)); } catch (e) { return false; }
  return packHit(set, ev);
}

export function filterSet(env, reserve) {
  const now = Date.now();
  if (now - cache.at < REFRESH_MS) return Promise.resolve(cache);
  if (loading && now - loadingAt > LOAD_TIMEOUT_MS + 1000) loading = null;
  if (!loading && (!reading || now - reading.at >= READ_ABANDON_MS)) {
    const release = typeof reserve === "function" ? reserve() : () => { };
    if (release) {
      const run = { at: now };
      reading = run;
      const read = readSet(env);
      read.then(() => { if (reading === run) reading = null; release(); }, () => { if (reading === run) reading = null; release(); });
      const p = withTimeout(read, LOAD_TIMEOUT_MS).then((s) => { if (loading === p) { previous = cache; cache = s; loading = null; } return cache; }, () => { if (loading === p) { loading = null; cache.at = now; } return cache; });
      loading = p;
      loadingAt = now;
    }
  }
  return cache.at || !loading ? Promise.resolve(cache) : loading;
}

export function filterSetSync() {
  return cache;
}

export function forgetBlockedPubkey(pubkey) {
  const pk = String(pubkey || "").toLowerCase();
  forgotten.set(pk, Date.now() + FORGOTTEN_MS);
  if (forgotten.size > FORGOTTEN_MAX) forgotten.delete(forgotten.keys().next().value);
  for (const set of [cache, previous]) {
    if (set && set.dp) set.dp.delete(pk);
    if (set && set.p.delete(pk)) set.n = Math.max(0, set.n - 1);
  }
  const seq = snapSeq;
  return Promise.resolve().then(() => Promise.all([edgeCacheDelete(NOPE_CACHE_KEY), seq >= 0 ? edgeCacheDelete(NOPE_DELTA_KEY + seq) : null])).catch(() => { });
}

export function reblockPubkey(pubkey) {
  forgotten.delete(String(pubkey || "").toLowerCase());
}

function afterBrace(raw) {
  const i = raw.indexOf("{");
  return i === -1 ? -1 : i;
}

export function rawField(raw, name, max) {
  const b = afterBrace(raw);
  if (b === -1) return null;
  const key = '"' + name + '":"';
  const idx = raw.indexOf(key, b);
  if (idx === -1) return null;
  return rawString(raw, idx + key.length, max);
}

function rawString(raw, i, max) {
  let out = "";
  const lim = Math.min(raw.length, i + (max || 4096));
  while (i < lim) {
    const c = raw.charCodeAt(i);
    if (c === 92) {
      const n = raw.charCodeAt(i + 1);
      if (n === 110) out += "\n";
      else if (n === 116) out += "\t";
      else if (n === 114) out += "\r";
      else if (n === 117) { out += String.fromCharCode(parseInt(raw.substring(i + 2, i + 6), 16) || 0); i += 6; continue; }
      else out += raw[i + 1];
      i += 2; continue;
    }
    if (c === 34) return out;
    out += raw[i];
    i++;
  }
  return out;
}

export function rawKind(raw) {
  const b = afterBrace(raw);
  if (b === -1) return -1;
  const idx = raw.indexOf('"kind":', b);
  if (idx === -1) return -1;
  let i = idx + 7;
  while (raw.charCodeAt(i) === 32) i++;
  let n = 0, saw = false;
  while (i < raw.length) {
    const c = raw.charCodeAt(i);
    if (c < 48 || c > 57) break;
    n = n * 10 + (c - 48); saw = true; i++;
  }
  return saw ? n : -1;
}

function hostAt(text, i, len) {
  const before = i >= 3 ? text.substring(i - 3, i) : "";
  const prev = i > 0 ? text.charCodeAt(i - 1) : 0;
  const next = i + len < text.length ? text.charCodeAt(i + len) : 0;
  const boundaryBefore = before === "://" || prev === 46 || prev === 0 || prev === 32 || prev === 64;
  const boundaryAfter = next === 0 || next === 47 || next === 58 || next === 34 || next === 32 || next === 63 || next === 35 || next === 41 || next === 10;
  return boundaryBefore && boundaryAfter;
}

function hostHit(text, host) {
  if (!host) return false;
  let from = 0;
  while (true) {
    const i = text.indexOf(host, from);
    if (i === -1) return false;
    if (hostAt(text, i, host.length)) return true;
    from = i + 1;
  }
}

const PERCENT_BYTE = /%([0-9a-f]{2})/g;

export function percentDecodeOnce(low) {
  return low.replace(PERCENT_BYTE, (m, h) => {
    const c = parseInt(h, 16);
    return c >= 0x20 && c <= 0x7e ? String.fromCharCode(c).toLowerCase() : m;
  });
}

export function textHit(set, text) {
  if (!text || (set.m.length === 0 && set.d.length === 0 && set.t.length === 0)) return false;
  const low = text.toLowerCase();
  for (let i = 0; i < set.m.length; i++) if (low.indexOf(set.m[i]) !== -1) return true;
  for (let i = 0; i < set.d.length; i++) if (hostHit(low, set.d[i])) return true;
  for (let i = 0; i < set.t.length; i++) if (low.indexOf(set.t[i]) !== -1) return true;
  if (set.d.length && low.indexOf("%") !== -1) {
    const dec = percentDecodeOnce(low);
    if (dec !== low) for (let i = 0; i < set.d.length; i++) if (hostHit(dec, set.d[i])) return true;
  }
  return false;
}

function lowerMap(text) {
  const whole = text.toLowerCase();
  if (whole.length === text.length) return { low: whole, at: null };
  let low = "";
  const at = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    const n = cp > 0xffff ? 2 : 1;
    const l = text.substr(i, n).toLowerCase();
    for (let j = 0; j < l.length; j++) at.push([i, n]);
    low += l;
    i += n;
  }
  return { low, at };
}

export function textMask(set, text) {
  if (typeof text !== "string" || !set || !textHit(set, text)) return text;
  const { low, at } = lowerMap(text);
  const hide = new Uint8Array(text.length);
  const mark = (s, len) => {
    for (let k = s; k < s + len; k++) {
      if (!at) { hide[k] = 1; continue; }
      const [o, n] = at[k];
      for (let q = o; q < o + n; q++) hide[q] = 1;
    }
  };
  const every = (needle, host) => {
    if (!needle) return;
    let from = 0;
    while (true) {
      const i = low.indexOf(needle, from);
      if (i === -1) return;
      if (!host || hostAt(low, i, needle.length)) mark(i, needle.length);
      from = i + 1;
    }
  };
  for (let i = 0; i < set.m.length; i++) every(set.m[i], false);
  for (let i = 0; i < set.d.length; i++) every(set.d[i], true);
  for (let i = 0; i < set.t.length; i++) every(set.t[i], false);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (!hide[i]) { out += text[i]; continue; }
    const c = text.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff && i > 0 && hide[i - 1]) {
      const p = text.charCodeAt(i - 1);
      if (p >= 0xd800 && p <= 0xdbff) continue;
    }
    out += "*";
  }
  return out;
}

function nickHit(set, nick) {
  if (typeof nick !== "string" || !nick) return false;
  const low = nick.replace(NICK_SUFFIX, "").toLowerCase();
  if (!low) return false;
  for (let i = 0; i < set.t.length; i++) if (low.indexOf(set.t[i]) !== -1) return true;
  return false;
}

function isBot(set, pubkey) {
  return !!(set && set.bots && typeof pubkey === "string" && set.bots.has(pubkey.toLowerCase()));
}

function tagsNickHit(set, tags) {
  if (!set || !set.t || !set.t.length || !Array.isArray(tags)) return false;
  for (const t of tags) if (Array.isArray(t) && t[0] === "n" && nickHit(set, t[1])) return true;
  return false;
}

function rawNickHit(set, raw) {
  if (!set || !set.t || !set.t.length || typeof raw !== "string") return false;
  if (set.bots && set.bots.size && isBot(set, rawField(raw, "pubkey", 80))) return false;
  const b = afterBrace(raw);
  if (b === -1) return false;
  const tagsAt = raw.indexOf('"tags":', b);
  if (tagsAt === -1) return false;
  RX_NICK_TAG.lastIndex = tagsAt;
  let m;
  while ((m = RX_NICK_TAG.exec(raw)) !== null) {
    if (nickHit(set, rawString(raw, m.index + m[0].length, NICK_MAX))) return true;
  }
  return false;
}

export function frameHit(set, raw) {
  if (!set || !set.n) return false;
  if (set.p.size) {
    const pk = rawField(raw, "pubkey", 80);
    if (pk && set.p.has(pk.toLowerCase())) return true;
  }
  if (set.e.size) {
    const id = rawField(raw, "id", 80);
    if (id && set.e.has(id.toLowerCase())) return true;
  }
  if (set.k && set.k.size && rawKind(raw) === 30030 && packJsonHit(set, raw)) return true;
  if (set.m.length || set.d.length || set.t.length) {
    const k = rawKind(raw);
    if (k === 1059 || k === 1060 || k === 13) return false;
    if (textHit(set, rawField(raw, "content", 16384))) return true;
    if (rawNickHit(set, raw)) return true;
  }
  return false;
}

export function eventHit(set, ev) {
  if (!set || !set.n || !ev || typeof ev !== "object") return null;
  const pk = typeof ev.pubkey === "string" ? ev.pubkey.toLowerCase() : "";
  if (pk && set.p.has(pk)) return set.p.get(pk);
  const id = typeof ev.id === "string" ? ev.id.toLowerCase() : "";
  if (id && set.e.has(id)) return set.e.get(id);
  if (ev.kind === 30030 && packHit(set, ev)) return "shadow";
  if (ev.kind !== 1059 && ev.kind !== 1060 && ev.kind !== 13) {
    if (typeof ev.content === "string" && textHit(set, ev.content)) return "shadow";
    if (!isBot(set, ev.pubkey) && tagsNickHit(set, ev.tags)) return "shadow";
  }
  return null;
}

export function pubkeyHit(set, pk) {
  if (!set || !set.p.size || typeof pk !== "string") return null;
  return set.p.get(pk.toLowerCase()) || null;
}

export function rowHit(set, row) {
  if (!set || !set.n || !row) return false;
  if (row.pubkey && set.p.has(String(row.pubkey).toLowerCase())) return true;
  if (row.id && set.e.has(String(row.id).toLowerCase())) return true;
  if (typeof row.json === "string" && (set.m.length || set.d.length || set.t.length)) {
    return textHit(set, rawField(row.json, "content", 16384)) || rawNickHit(set, row.json);
  }
  return false;
}

function coordSetKey(list) {
  let h = 0x811c9dc5;
  for (const c of list) {
    for (let i = 0; i < c.length; i++) { h ^= c.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= 10; h = Math.imul(h, 0x01000193) >>> 0;
  }
  return "nope-epu-" + h.toString(16) + "-" + list.length;
}

function packEmojiUrls(json, coord) {
  let ev;
  try { ev = JSON.parse(json); } catch (e) { return []; }
  if (packCoordOf(ev) !== coord || !Array.isArray(ev.tags)) return [];
  const out = [];
  for (const t of ev.tags) {
    if (out.length >= PACK_URL_MAX) break;
    if (!Array.isArray(t) || t[0] !== "emoji" || typeof t[1] !== "string" || !EMOJI_CODE.test(t[1])) continue;
    if (typeof t[2] !== "string" || !EMOJI_URL.test(t[2]) || t[2].length > 1024) continue;
    out.push(t[2]);
  }
  return out;
}

async function readPackUrls(env, coords) {
  const db = env && env.DB_CHANNELS;
  if (!coords.length || !hasD1(db)) return [];
  const key = coordSetKey(coords);
  const hit = await edgeCacheGet(key);
  if (Array.isArray(hit)) return hit;
  const rows = new Map();
  for (let i = 0; i < coords.length; i += PACK_URL_CHUNK) {
    const part = coords.slice(i, i + PACK_URL_CHUNK);
    const rs = await replica(db).prepare("SELECT coord, json FROM emoji_packs WHERE coord IN (" + part.map(() => "?").join(", ") + ")").bind(...part).all();
    for (const r of (rs && rs.results) || []) if (r && typeof r.json === "string") rows.set(r.coord, r.json);
  }
  const seen = new Set();
  for (const c of coords) {
    if (seen.size >= PACK_URLS_MAX) break;
    const json = rows.get(c);
    if (!json) continue;
    for (const u of packEmojiUrls(json, c)) {
      if (seen.size >= PACK_URLS_MAX) break;
      seen.add(u);
    }
  }
  const out = Array.from(seen).sort();
  await edgeCachePut(key, out, PACK_URLS_TTL_S);
  return out;
}

export function packUrls(env, set) {
  if (!set || !set.k || !set.k.size) return Promise.resolve([]);
  if (!set.urls) {
    const p = withTimeout(readPackUrls(env, Array.from(set.k).sort()), LOAD_TIMEOUT_MS).catch(() => { if (set.urls === p) set.urls = null; return null; });
    set.urls = p;
  }
  return set.urls;
}

export function listPayload(set) {
  const out = { p: Array.from(set.p.keys()), e: Array.from(set.e.keys()), ep: set.k ? Array.from(set.k).sort() : [], at: set.at };
  if (set.ok === true) {
    out.dd = Array.isArray(set.dd) ? set.dd.slice() : [];
    out.dt = Array.isArray(set.dt) ? set.dt.slice() : [];
    out.dp = set.dp ? Array.from(set.dp).sort().slice(0, DP_MAX) : [];
    out.cd = channelList(set.d);
    out.ct = channelList(set.t);
  }
  return out;
}

const REPORT_E_TAGS_MAX = 10;

export function reportEventIds(ev) {
  if (!ev || ev.kind !== 1984 || !Array.isArray(ev.tags)) return null;
  let ids = null;
  for (const t of ev.tags) {
    if (!Array.isArray(t) || t[0] !== "e") continue;
    if (!ids) ids = new Set();
    ids.add(typeof t[1] === "string" ? t[1].toLowerCase() : "");
  }
  return ids;
}

export function reportIdsCheckable(ids) {
  if (!(ids instanceof Set) || ids.size === 0 || ids.size > REPORT_E_TAGS_MAX) return false;
  for (const id of ids) if (!HEX64.test(id)) return false;
  return true;
}

export async function reportTargetsArchived(env, ids) {
  try {
    const db = env && env.DB_CHANNELS;
    if (!reportIdsCheckable(ids) || !hasD1(db)) return false;
    const list = Array.from(ids);
    const rs = await db.prepare("SELECT id FROM events WHERE id IN (" + list.map(() => "?").join(", ") + ")").bind(...list).all();
    const found = new Set(((rs && rs.results) || []).map((r) => r && r.id));
    return list.every((id) => found.has(id));
  } catch (e) {
    return false;
  }
}

function tagVals(tags, name) {
  const out = [];
  for (const t of tags) {
    if (Array.isArray(t) && t[0] === name && typeof t[1] === "string") out.push(t);
  }
  return out;
}

let reportSchemaReady = false;
async function ensureReports(db) {
  if (reportSchemaReady) return;
  for (const ddl of REPORT_DDL) { try { await db.prepare(ddl).run(); } catch (_) { } }
  reportSchemaReady = true;
}

export async function forgetReports(env, pubkey) {
  const db = env && env.DB_REPORT;
  if (!hasD1(db) || typeof pubkey !== "string" || !pubkey) return 0;
  try {
    const r = await db.prepare("DELETE FROM reports WHERE reporter = ?").bind(pubkey.toLowerCase()).run();
    return r && r.meta && typeof r.meta.changes === "number" ? r.meta.changes : 0;
  } catch (_) {
    return 0;
  }
}

export async function noteReport(env, ev, source, details) {
  try {
    const db = env && env.DB_REPORT;
    if (!hasD1(db) || !ev || ev.kind !== 1984) return false;
    if (typeof ev.id !== "string" || typeof ev.sig !== "string" || typeof ev.pubkey !== "string" || !Array.isArray(ev.tags)) return false;
    if (getEventHash(ev) !== ev.id || !schnorr.verify(ev.sig, ev.id, ev.pubkey)) return false;
    const reporter = ev.pubkey.toLowerCase();
    const ps = tagVals(ev.tags, "p");
    const es = tagVals(ev.tags, "e");
    const packTags = tagVals(ev.tags, "a").filter((t) => t[1].startsWith("30030:"));
    let targetCoord = null;
    if (packTags.length) {
      targetCoord = packTags[0][1];
      if (!EMOJI_PACK_COORD.test(targetCoord)) return false;
      if (ps.length && ps[0][1].toLowerCase() !== targetCoord.slice(6, 70)) return false;
    }
    const targetPubkey = targetCoord ? targetCoord.slice(6, 70)
      : (ps.length && HEX64.test(ps[0][1].toLowerCase()) ? ps[0][1].toLowerCase() : null);
    const targetEvent = !targetCoord && es.length && HEX64.test(es[0][1].toLowerCase()) ? es[0][1].toLowerCase() : null;
    if (!targetPubkey && !targetEvent) return false;
    const type = String((targetCoord && packTags[0][2]) || (es[0] && es[0][2]) || (ps[0] && ps[0][2]) || "other").slice(0, 32);
    const content = typeof ev.content === "string" ? ev.content.slice(0, 4000) : "";
    const typed = typeof details === "string" && details.trim() ? details.slice(0, 4000) : "";
    const now = Date.now();
    await ensureReports(db);
    const fill = async () => {
      if (!typed) return;
      try {
        await db.prepare("UPDATE reports SET content = ? WHERE id = ? AND reporter = ? AND (content IS NULL OR content = '')")
          .bind(typed, ev.id.toLowerCase(), reporter).run();
      } catch (_) { }
    };
    try {
      const recent = await replica(db).prepare("SELECT COUNT(*) AS n FROM reports WHERE reporter = ? AND received_at > ?")
        .bind(reporter, now - 3600000).first();
      if (recent && Number(recent.n) >= 30) { await fill(); return false; }
    } catch (_) { }
    let channel = null, targetKind = null, targetJson = null, resolvedPubkey = targetPubkey;
    if (targetEvent && hasD1(env.DB_CHANNELS)) {
      try {
        const row = await replica(env.DB_CHANNELS).prepare("SELECT channel, kind, pubkey, json FROM events WHERE id = ?").bind(targetEvent).first();
        if (row) {
          channel = row.channel || null;
          targetKind = typeof row.kind === "number" ? row.kind : null;
          targetJson = typeof row.json === "string" && row.json.length <= REPORT_TARGET_JSON_MAX ? row.json : null;
          if (!resolvedPubkey && typeof row.pubkey === "string") resolvedPubkey = row.pubkey.toLowerCase();
        }
      } catch (_) { }
    }
    if (targetCoord) {
      targetKind = 30030;
      if (hasD1(env.DB_CHANNELS)) {
        try {
          const row = await replica(env.DB_CHANNELS).prepare("SELECT json FROM emoji_packs WHERE coord = ?").bind(targetCoord).first();
          if (row && typeof row.json === "string" && row.json.length <= REPORT_TARGET_JSON_MAX) targetJson = row.json;
        } catch (_) { }
      }
    }
    const groupKey = targetCoord ? "a:" + targetCoord : (targetEvent ? "e:" + targetEvent : "p:" + resolvedPubkey);
    let raw = null;
    try { raw = JSON.stringify(ev); if (raw.length > 16384) raw = null; } catch (_) { raw = null; }
    const res = await db.prepare(
      "INSERT OR IGNORE INTO reports (id, reporter, target_pubkey, target_event, report_type, content, created_at, received_at, source, " +
      "channel, target_kind, target_json, status, group_key, raw, target_coord) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ? " +
      "WHERE NOT EXISTS (SELECT 1 FROM reports WHERE reporter = ? AND group_key = ?)"
    ).bind(ev.id.toLowerCase(), reporter, resolvedPubkey, targetEvent, type, typed || content, ev.created_at || 0, now, source || null,
      channel, targetKind, targetJson, groupKey, raw, targetCoord, reporter, groupKey).run();
    const changes = res && res.meta && typeof res.meta.changes === "number" ? res.meta.changes : 1;
    if (changes > 0) return true;
    await fill();
    return false;
  } catch (e) {
    return false;
  }
}
