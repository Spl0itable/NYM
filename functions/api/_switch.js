import { CLIENT_CORS_HEADERS, AUTH_PAYLOAD_REQUIRED, enforceAuthReplay, cacheRateTake, getEventHash, schnorr } from "./_shared.js";
import { ledgerCall } from "./_ledger.js";
import { hasD1 } from "./_d1.js";
import { SCHEDULE_LIMITS, ensureScheduleTables, scheduleDb, validateScheduleItem } from "./_schedule.js";
import { purgeChatData } from "./_inactive.js";
import { filterSet, pubkeyHit } from "./_filters.js";

const DAY = 86400;

export const SWITCH_LIMITS = Object.freeze({
  periods: Object.freeze([7, 14, 30, 60, 90, 180]),
  slackSec: 600,
  noteMax: 24000,
  remindMax: 400,
  keepFiredSec: 90 * DAY,
  leaseSec: 300,
  gapSec: 3 * 3600,
  holdSec: DAY,
  writesPerMinute: 20,
  batch: 20
});

export const SWITCH_DDL = [
  "CREATE TABLE IF NOT EXISTS deadman (pubkey TEXT PRIMARY KEY, status TEXT NOT NULL, period INTEGER NOT NULL, due_at INTEGER NOT NULL, " +
  "signed_at INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL, fired_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0, " +
  "rev INTEGER NOT NULL DEFAULT 1, wipe_data INTEGER NOT NULL DEFAULT 0, mark TEXT NOT NULL DEFAULT '', fire_id TEXT NOT NULL DEFAULT '', " +
  "events TEXT NOT NULL DEFAULT '[]', relays TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', " +
  "remind TEXT NOT NULL DEFAULT '', remind_lead INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS deadman_due ON deadman (status, due_at)",
  "CREATE TABLE IF NOT EXISTS deadman_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL)"
];

const PANIC_DDL = "CREATE TABLE IF NOT EXISTS panic_marks (pubkey TEXT PRIMARY KEY, created_at INTEGER NOT NULL, event_id TEXT NOT NULL, sig TEXT NOT NULL)";
const DELETE_TAG = "nym-account-deleted";
const ready = new WeakSet();
const localSwitchReplay = new Set();

async function checkSwitchReplay(env, auth) {
  const authId = auth && typeof auth.id === "string" ? auth.id : "";
  if (!authId) return { ok: false, status: 401, error: "Authentication failed" };
  if (env && env.NYM_LEDGER) {
    return await enforceAuthReplay(ledgerCall, env, authId);
  }
  if (localSwitchReplay.has(authId)) {
    return { ok: false, status: 401, error: "This authorization was already used. Please retry." };
  }
  localSwitchReplay.add(authId);
  if (localSwitchReplay.size > 4096) {
    localSwitchReplay.delete(localSwitchReplay.values().next().value);
  }
  return { ok: true };
}

async function ensure(db) {
  if (ready.has(db)) return;
  await db.batch(SWITCH_DDL.map((s) => db.prepare(s)));
  ready.add(db);
}

const changes = (r) => (r && r.meta && r.meta.changes) || 0;
const nowSec = () => Math.floor(Date.now() / 1000);

function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS } });
}

export function reminderLead(periodDays) {
  if (periodDays >= 60) return 7 * DAY;
  return Math.min(3 * DAY, Math.floor(periodDays * DAY / 3));
}

function view(row) {
  if (!row) return null;
  return {
    status: row.status === "firing" ? "fired" : row.status,
    period: Number(row.period), due: Number(row.due_at), signedAt: Number(row.signed_at), checkedAt: Number(row.checked_at),
    firedAt: Number(row.fired_at) || (row.status === "firing" ? Number(row.due_at) : 0), rev: Number(row.rev),
    data: !!Number(row.wipe_data), devices: !!row.mark, count: Number(row.count), note: row.note || ""
  };
}

function markError(mark, owner, now, due) {
  if (!mark || typeof mark !== "object") return "Invalid marker.";
  if (!Number.isSafeInteger(mark.at) || mark.at < now - SWITCH_LIMITS.slackSec || mark.at > due + SWITCH_LIMITS.slackSec) return "Marker time is out of range.";
  if (typeof mark.id !== "string" || !/^[0-9a-f]{64}$/.test(mark.id) || typeof mark.sig !== "string" || !/^[0-9a-f]{128}$/.test(mark.sig)) return "Invalid marker.";
  const ev = { kind: 30078, pubkey: owner, created_at: mark.at, tags: [["d", DELETE_TAG]], content: "" };
  try {
    if (getEventHash(ev) !== mark.id || !schnorr.verify(mark.sig, mark.id, owner)) return "Marker signature is invalid.";
  } catch (e) { return "Marker signature is invalid."; }
  return "";
}

function readPayload(body, owner, now, due) {
  const out = { events: [], relays: [], mark: "", signedAt: Number(body.at) || 0 };
  const events = Array.isArray(body.events) ? body.events : [];
  if (events.length) {
    if (events.some((x) => !x || !x.e || x.e.kind !== 1059)) return { error: "Only private messages can be sent by the switch.", status: 400 };
    if (!Number.isSafeInteger(body.at) || body.at > due + SWITCH_LIMITS.slackSec) return { error: "Invalid time.", status: 400 };
    const v = validateScheduleItem({ id: "0".repeat(32), at: body.at, events, relays: body.relays, note: "" }, owner, now, { maxAheadSec: due - now + SWITCH_LIMITS.slackSec });
    if (v.error) return v;
    out.events = v.events;
    out.relays = v.relays;
  }
  if (body.mark) {
    const err = markError(body.mark, owner, now, due);
    if (err) return { error: err, status: 400 };
    out.mark = JSON.stringify({ at: body.mark.at, id: body.mark.id, sig: body.mark.sig });
  }
  return out;
}

const textOf = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

export async function handleSwitchAction(context, body, authOk, refusal) {
  const env = context.env;
  const owner = typeof body.pubkey === "string" ? body.pubkey.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(owner)) return json({ error: "Invalid pubkey" }, 400);
  if (!authOk(context, body, owner)) return json({ error: "Authentication failed" }, 401);
  if (AUTH_PAYLOAD_REQUIRED[body.action] && !context._wsAuthedPubkey) {
    const rp = await checkSwitchReplay(env, body.auth);
    if (!rp.ok) return json({ error: rp.error }, rp.status);
  }
  const db = scheduleDb(env);
  if (!db) return json({ error: "The dead man's switch is not available.", code: "off" }, 503);
  await ensure(db);
  const now = nowSec();
  const read = () => db.prepare("SELECT * FROM deadman WHERE pubkey = ?").bind(owner).first();

  if (body.action === "switch-get") return json({ ok: true, now, switch: view(await read()) });

  if (body.action === "switch-off") {
    const r = await db.prepare("DELETE FROM deadman WHERE pubkey = ? AND status != 'firing'").bind(owner).run();
    const left = changes(r) ? null : await read();
    if (left) return json({ error: "The switch is going off right now.", code: "firing", switch: view(left) }, 409);
    return json({ ok: true, switch: null });
  }

  if (body.action !== "switch-set" && body.action !== "switch-checkin") return json({ error: "Unknown action" }, 400);
  if (refusal) {
    const gone = await refusal(env, owner, body.loginAt);
    if (gone) return gone;
  }
  if ((body.action === "switch-set" || body.events !== undefined) && pubkeyHit(await filterSet(env), owner)) return json({ error: "Not allowed." }, 403);
  if (!(await cacheRateTake("switch-write", owner, 1, SWITCH_LIMITS.writesPerMinute, 60000))) {
    return json({ error: "Too many requests. Try again in a minute.", code: "rate" }, 429);
  }
  const row = await read();

  if (body.action === "switch-checkin") {
    if (!row) return json({ ok: true, switch: null });
    if (row.status !== "armed") return json({ ok: true, now, switch: view(row) });
    const due = now + Number(row.period) * DAY;
    const fresh = body.events !== undefined || body.mark !== undefined;
    if (!fresh) {
      await db.prepare("UPDATE deadman SET due_at = ?, checked_at = ?, reminded = 0, remind = CASE WHEN ? != '' THEN ? ELSE remind END WHERE pubkey = ? AND status = 'armed'")
        .bind(due, now, textOf(body.remind, SWITCH_LIMITS.remindMax), textOf(body.remind, SWITCH_LIMITS.remindMax), owner).run();
      return json({ ok: true, now, switch: view(await read()) });
    }
    if (Number(body.rev) !== Number(row.rev)) return json({ error: "The switch was changed on another device.", code: "rev", switch: view(row) }, 409);
    const p = readPayload(body, owner, now, due);
    if (p.error) return json({ error: p.error, code: p.code || "" }, p.status);
    if (!!row.mark !== !!p.mark || (Number(row.count) > 0) !== (p.events.length > 0)) return json({ error: "The refreshed switch does not match.", code: "shape" }, 400);
    const r = await db.prepare("UPDATE deadman SET due_at = ?, checked_at = ?, signed_at = ?, events = ?, relays = ?, count = ?, mark = ?, reminded = 0, remind = ? WHERE pubkey = ? AND status = 'armed' AND rev = ?")
      .bind(due, now, p.signedAt, JSON.stringify(p.events), JSON.stringify(p.relays), p.events.length, p.mark, textOf(body.remind, SWITCH_LIMITS.remindMax), owner, Number(row.rev)).run();
    const after = await read();
    if (!changes(r)) return json({ error: "The switch was changed on another device.", code: "rev", switch: view(after) }, 409);
    return json({ ok: true, now, switch: view(after) });
  }

  if (row && row.status === "firing") return json({ error: "The switch is going off right now.", code: "firing", switch: view(row) }, 409);
  const armed = row && row.status === "armed" ? row : null;
  if (Number(body.rev || 0) !== (armed ? Number(armed.rev) : 0)) return json({ error: "The switch was changed on another device.", code: "rev", switch: view(row) }, 409);
  const period = Number(body.period);
  if (!SWITCH_LIMITS.periods.includes(period)) return json({ error: "Invalid period." }, 400);
  const due = now + period * DAY;
  const p = readPayload(body, owner, now, due);
  if (p.error) return json({ error: p.error, code: p.code || "" }, p.status);
  const wipe = body.data === true ? 1 : 0;
  if (!p.events.length && !p.mark && !wipe) return json({ error: "Choose what the switch should do.", code: "empty" }, 400);
  const note = typeof body.note === "string" ? body.note : "";
  if (note.length > SWITCH_LIMITS.noteMax) return json({ error: "Note too large.", code: "big" }, 413);
  const rev = (row ? Number(row.rev) : 0) + 1;
  await db.prepare("INSERT OR REPLACE INTO deadman (pubkey, status, period, due_at, signed_at, checked_at, rev, wipe_data, mark, fire_id, events, relays, count, note, remind, remind_lead, reminded) " +
    "VALUES (?, 'armed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)")
    .bind(owner, period, due, p.signedAt, now, rev, wipe, p.mark, newId(), JSON.stringify(p.events), JSON.stringify(p.relays), p.events.length, note, textOf(body.remind, SWITCH_LIMITS.remindMax), reminderLead(period)).run();
  return json({ ok: true, now, switch: view(await read()) });
}

async function fire(env, db, row, now, summary) {
  const wipe = !!Number(row.wipe_data);
  let events = [];
  let relays = [];
  try { events = JSON.parse(row.events); relays = JSON.parse(row.relays); } catch (e) { events = []; }
  if (wipe) events = events.filter((x) => x.r !== "self" && x.r !== "arch");
  if (events.length && pubkeyHit(await filterSet(env), row.pubkey)) events = [];
  if (events.length) {
    await ensureScheduleTables(db);
    const text = JSON.stringify(events);
    const r = await db.prepare("INSERT OR IGNORE INTO scheduled (pubkey, id, publish_at, events, relays, note, bytes, status, attempts, next_try, lease_until, error, created_at, sent_at) VALUES (?, ?, ?, ?, ?, '', ?, 'pending', 0, ?, 0, '', ?, 0)")
      .bind(row.pubkey, row.fire_id, now, text, JSON.stringify(relays), text.length, now, now).run();
    summary.messages += changes(r);
  }
  if (row.mark) {
    if (!hasD1(env.DB_SETTINGS)) throw new Error("no settings store");
    const m = JSON.parse(row.mark);
    await env.DB_SETTINGS.prepare(PANIC_DDL).run();
    await env.DB_SETTINGS.prepare("INSERT INTO panic_marks (pubkey, created_at, event_id, sig) VALUES (?, ?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET " +
      "created_at = excluded.created_at, event_id = excluded.event_id, sig = excluded.sig WHERE excluded.created_at > panic_marks.created_at")
      .bind(row.pubkey, m.at, m.id, m.sig).run();
  }
  if (wipe) {
    const gone = await purgeChatData(env, row.pubkey);
    if (!gone.done) return false;
  }
  await db.prepare("UPDATE deadman SET status = 'fired', fired_at = ?, lease_until = 0, events = '[]', relays = '[]', note = '', remind = '' WHERE pubkey = ? AND status = 'firing'")
    .bind(now, row.pubkey).run();
  return true;
}

export async function runSwitches(env, opts) {
  const o = opts || {};
  const L = SWITCH_LIMITS;
  const summary = { fired: 0, messages: 0, reminded: 0, held: false };
  const db = scheduleDb(env);
  if (!db) return summary;
  await ensure(db);
  const now = Number.isSafeInteger(o.now) ? o.now : nowSec();
  const st = {};
  for (const r of (await db.prepare("SELECT key, value FROM deadman_state").all()).results || []) st[r.key] = Number(r.value);
  let hold = st.hold || 0;
  const put = db.prepare("INSERT INTO deadman_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  if (!st.ran || now - st.ran > L.gapSec) {
    hold = now + L.holdSec;
    await put.bind("hold", hold).run();
  }
  await put.bind("ran", now).run();
  await db.prepare("DELETE FROM deadman WHERE status = 'fired' AND fired_at < ?").bind(now - L.keepFiredSec).run();

  if (o.remind) {
    const soon = (await db.prepare("SELECT pubkey, reminded, remind, due_at FROM deadman WHERE status = 'armed' AND due_at > ? AND remind != '' AND " +
      "((reminded = 0 AND due_at - remind_lead <= ?) OR (reminded = 1 AND due_at - 86400 <= ?)) LIMIT ?").bind(now, now, now, L.batch).all()).results || [];
    for (const r of soon) {
      const next = r.due_at - DAY <= now ? 2 : 1;
      const c = await db.prepare("UPDATE deadman SET reminded = ? WHERE pubkey = ? AND status = 'armed' AND reminded = ? AND due_at = ?").bind(next, r.pubkey, r.reminded, r.due_at).run();
      if (!changes(c)) continue;
      try { await o.remind(r.pubkey, r.remind); summary.reminded++; } catch (e) { }
    }
  }

  if (hold > now) { summary.held = true; return summary; }
  const due = (await db.prepare("SELECT pubkey FROM deadman WHERE (status = 'armed' AND due_at <= ?) OR (status = 'firing' AND lease_until < ?) ORDER BY lease_until, due_at LIMIT ?").bind(now, now, L.batch).all()).results || [];
  for (const { pubkey } of due) {
    const c = await db.prepare("UPDATE deadman SET status = 'firing', lease_until = ? WHERE pubkey = ? AND ((status = 'armed' AND due_at <= ?) OR (status = 'firing' AND lease_until < ?))").bind(now + L.leaseSec, pubkey, now, now).run();
    if (!changes(c)) continue;
    const row = await db.prepare("SELECT * FROM deadman WHERE pubkey = ?").bind(pubkey).first();
    try { if (row && await fire(env, db, row, now, summary)) summary.fired++; } catch (e) { console.error("switch error:", (e && e.message) || e); }
  }
  return summary;
}
