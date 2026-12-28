import { hasD1 } from "./_d1.js";

export const INACTIVE = Object.freeze({
  keepDays: 365,
  graceDays: 90,
  enrolPage: 500,
  purgeBatch: 20,
  chunk: 2000,
  chunksPerRun: 20,
  everySec: 1800
});

const DAY = 86400;
const HEX64 = /^[0-9a-f]{64}$/;
const OWN_ACTIONS = new Set(["settings-get", "settings-set", "settings-delete", "settings-fs-get", "settings-fs-set", "profile-set", "pm-put", "pm-keep", "pm-forget", "pm-deposit", "pm-delete",
  "panic-check", "panic-clear", "schedule-add", "schedule-list", "schedule-cancel", "switch-get", "switch-set", "switch-checkin", "switch-off"]);
const BOT_TABLES = ["botpm_thread", "botpm_wraps", "botpm_turns", "botpm_runs", "botpm_results", "botpm_steer", "botpm_locks", "botpm_summary"];

export const INACTIVE_DDL = [
  "CREATE TABLE IF NOT EXISTS identity_seen (pubkey TEXT PRIMARY KEY, day INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS identity_seen_day ON identity_seen (day)",
  "CREATE TABLE IF NOT EXISTS identity_seen_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
];

const ready = new WeakSet();
const seenToday = new Map();
let seenDay = 0;

export function resetSeen() {
  seenToday.clear();
  seenDay = 0;
}

async function ensure(db) {
  if (ready.has(db)) return;
  await db.batch(INACTIVE_DDL.map((s) => db.prepare(s)));
  ready.add(db);
}

const changes = (r) => (r && r.meta && r.meta.changes) || 0;
const dayOf = (sec) => Math.floor(sec / DAY);

export function countsAsSeen(body, status) {
  if (status !== 200 || !body || typeof body.pubkey !== "string" || !HEX64.test(body.pubkey.toLowerCase())) return false;
  if (body.action === "pm-get") return !Array.isArray(body.pubkeys);
  return OWN_ACTIONS.has(body.action);
}

export async function noteSeen(env, pubkey, nowSec) {
  if (!env || !hasD1(env.DB_SETTINGS)) return false;
  const pk = String(pubkey).toLowerCase();
  const today = dayOf(nowSec || Date.now() / 1000);
  if (seenDay !== today || seenToday.size > 20000) { seenToday.clear(); seenDay = today; }
  if (seenToday.has(pk)) return false;
  seenToday.set(pk, 1);
  try {
    await ensure(env.DB_SETTINGS);
    await env.DB_SETTINGS.prepare("INSERT INTO identity_seen (pubkey, day) VALUES (?, ?) ON CONFLICT(pubkey) DO UPDATE SET day = excluded.day WHERE excluded.day > identity_seen.day")
      .bind(pk, today).run();
    return true;
  } catch (e) {
    seenToday.delete(pk);
    return false;
  }
}

async function dropChunked(db, table, pubkey, budget) {
  if (!hasD1(db)) return { removed: 0, done: true };
  let removed = 0;
  while (budget.left > 0) {
    budget.left--;
    const n = changes(await db.prepare("DELETE FROM " + table + " WHERE pubkey = ? AND id IN (SELECT id FROM " + table + " WHERE pubkey = ? LIMIT ?)").bind(pubkey, pubkey, INACTIVE.chunk).run());
    removed += n;
    if (n < INACTIVE.chunk) return { removed, done: true };
  }
  return { removed, done: false };
}

const missingTable = (e) => /no such table/i.test(String((e && e.message) || e));

export async function purgeChatData(env, pubkey, budget) {
  const b = budget || { left: INACTIVE.chunksPerRun };
  const out = { settings: 0, profile: 0, pm: 0, bot: 0, done: true };
  const drop = async (db, sql) => {
    if (!hasD1(db)) return 0;
    try { return changes(await db.prepare(sql).bind(pubkey).run()); } catch (e) {
      if (!missingTable(e)) out.done = false;
      return 0;
    }
  };
  try {
    for (const who of [pubkey, "a:" + pubkey]) {
      const pm = await dropChunked(env.DB_PM, "pm", who, b);
      out.pm += pm.removed;
      if (!pm.done) out.done = false;
    }
  } catch (e) { if (!missingTable(e)) out.done = false; }
  out.settings = await drop(env.DB_SETTINGS, "DELETE FROM settings WHERE pubkey = ? AND category NOT LIKE 'nymbot-%'");
  out.profile = await drop(env.DB_PROFILES, "DELETE FROM profiles WHERE pubkey = ?");
  for (const t of BOT_TABLES) out.bot += await drop(env.DB_BOT, "DELETE FROM " + t + " WHERE pubkey = ?");
  return out;
}

async function stateGet(db, key) {
  const row = await db.prepare("SELECT value FROM identity_seen_state WHERE key = ?").bind(key).first();
  return row ? String(row.value) : "";
}

async function statePut(db, key, value) {
  await db.prepare("INSERT INTO identity_seen_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value)).run();
}

async function enrol(db, source, name, today) {
  if (!hasD1(source)) return { added: 0, done: true };
  const key = "enrol:" + name;
  const cursor = await stateGet(db, key);
  if (cursor === "done") return { added: 0, done: true };
  let rows;
  try {
    rows = (await source.prepare("SELECT pubkey, MAX(updated_at) AS at FROM " + name + " WHERE pubkey > ? GROUP BY pubkey ORDER BY pubkey LIMIT ?").bind(cursor, INACTIVE.enrolPage).all()).results || [];
  } catch (e) {
    if (missingTable(e)) { await statePut(db, key, "done"); return { added: 0, done: true }; }
    throw e;
  }
  const floor = today - INACTIVE.keepDays + INACTIVE.graceDays;
  const stmt = db.prepare("INSERT INTO identity_seen (pubkey, day) VALUES (?, ?) ON CONFLICT(pubkey) DO UPDATE SET day = excluded.day WHERE excluded.day > identity_seen.day");
  const batch = rows.filter((r) => HEX64.test(String(r.pubkey)))
    .map((r) => stmt.bind(r.pubkey, Math.min(today, Math.max(floor, dayOf((Number(r.at) || 0) / 1000)))));
  if (batch.length) await db.batch(batch);
  const done = rows.length < INACTIVE.enrolPage;
  await statePut(db, key, done ? "done" : rows[rows.length - 1].pubkey);
  return { added: batch.length, done };
}

export async function runInactiveCleanup(env, opts) {
  const o = opts || {};
  const out = { enrolled: 0, identities: 0, rows: 0 };
  if (!env || !hasD1(env.DB_SETTINGS) || /^(off|0|false)$/i.test(String(env.INACTIVE_CLEANUP || ""))) return Object.assign(out, { skipped: true });
  const db = env.DB_SETTINGS;
  const now = Number.isSafeInteger(o.now) ? o.now : Math.floor(Date.now() / 1000);
  await ensure(db);
  const claimed = await db.prepare("INSERT INTO identity_seen_state (key, value) VALUES ('ran', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(identity_seen_state.value AS INTEGER) <= ?")
    .bind(String(now), now - INACTIVE.everySec).run();
  if (!changes(claimed)) return Object.assign(out, { skipped: true });
  const today = dayOf(now);
  const a = await enrol(db, env.DB_SETTINGS, "settings", today);
  const b = await enrol(db, env.DB_PROFILES, "profiles", today);
  out.enrolled = a.added + b.added;
  if (!a.done || !b.done) return out;
  const cutoff = today - INACTIVE.keepDays;
  const old = (await db.prepare("SELECT pubkey FROM identity_seen WHERE day < ? ORDER BY day LIMIT ?").bind(cutoff, INACTIVE.purgeBatch).all()).results || [];
  const budget = { left: INACTIVE.chunksPerRun };
  for (const { pubkey } of old) {
    if (budget.left <= 0) break;
    if (!(await db.prepare("SELECT 1 AS ok FROM identity_seen WHERE pubkey = ? AND day < ?").bind(pubkey, cutoff).first())) continue;
    const r = await purgeChatData(env, pubkey, budget);
    out.rows += r.settings + r.profile + r.pm + r.bot;
    if (!r.done) continue;
    await db.prepare("DELETE FROM identity_seen WHERE pubkey = ? AND day < ?").bind(pubkey, cutoff).run();
    out.identities++;
  }
  return out;
}
