import { turnConfigured, turnServers, TURN_TTL_SEC, TURN_RING_TTL_SEC } from "./_turn.js";
import { ledgerCall } from "./_ledger.js";
export { NymLedger } from "./_ledger.js";
import {
  botPqSelfFromEnv,
  fetchPqAnnouncementKey,
  pqAnnouncementEventsFromD1,
  userPqRecordFromEvents,
  buildPqGiftWrappedDM
} from "./_pq.js";
import {
  hasD1,
  replica,
  shopGet,
  shopPutActive,
  shopGetActiveMany,
  invoiceGet,
  invoiceHas,
  invoicePut,
  invoicePrunePending,
  codeGet
} from "./_d1.js";
import {
  getPublicKey,
  getEventHash,
  signEvent,
  serializeEvent,
  nip44ConversationKey,
  nip44Encrypt,
  nip44Decrypt,
  botBase64Encode,
  botBase64Decode,
  hkdfExpand,
  nip44PaddedLen,
  randomTimestampNow,
  buildGiftWrappedDM,
  buildGiftWrappedDMPair,
  verifyClientAuth,
  AUTH_PAYLOAD_REQUIRED,
  enforceAuthReplay,
  cacheRateTake,
  cacheRateTakeAll,
  parseNwcUri,
  invoicePaymentStatus,
  isSafeExternalHttpsUrl,
  fetchNoRedirect,
  sanitizeInput,
  giftSenderLabel,
  bytesToHex,
  hexToBytes,
  utf8ToBytes,
  concatBytes,
  randomBytes,
  hmac,
  sha256,
  secp256k1,
  schnorr,
  BOT_LIGHTNING_ADDRESS,
  botLightningAddresses,
  CLIENT_CORS_HEADERS,
} from "./_shared.js";
import { isNymchatClient } from "./_client.js";
import { isPrivateUrl, ssrfSafeFetch, readBounded } from "./proxy.js";
import { filterSet, rowHit, pubkeyHit, listPayload, packJsonHit, packUrls, forgetReports, noteReport } from "./_filters.js";
import { hiddenAmong, hiddenSenders, spamEngine, badgeGateRefuses, badgeTierFor, readSpamSettings, reviewSpamReport } from "./_spam.js";
import { handleScheduleAction, relayPublisher } from "./_schedule.js";
import { handleSwitchAction } from "./_switch.js";
import { countsAsSeen, noteSeen } from "./_inactive.js";
import { archiveChannelKey, legacyArchiveChannelKey } from "./_channel-key.js";
import { isEncryptedBlobContent } from "./_encrypted-blob.js";
import { isBridgeBlockedFrame } from "./_bridge-block.js";
import { shopOwnedView, shopPackSource } from "./_shoprings.js";

function shopKnown(id) {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(SHOP_CATALOG, id);
}

var SHOP_CATALOG = {
  "style-satoshi": { price: 21420, type: "message-style", tier: "legendary" },
  "style-glitch": { price: 10101, type: "message-style" },
  "style-aurora": { price: 2424, type: "message-style" },
  "style-neon": { price: 1984, type: "message-style" },
  "style-ghost": { price: 666, type: "message-style" },
  "style-matrix": { price: 1337, type: "message-style", tier: "legendary" },
  "style-fire": { price: 911, type: "message-style" },
  "style-ice": { price: 777, type: "message-style" },
  "style-rainbow": { price: 2222, type: "message-style" },
  "style-ocean": { price: 1500, type: "message-style" },
  "style-sakura": { price: 3000, type: "message-style" },
  "style-galaxy": { price: 4444, type: "message-style" },
  "style-toxic": { price: 1300, type: "message-style" },
  "style-gold": { price: 8888, type: "message-style" },
  "style-vapor": { price: 1995, type: "message-style" },
  "style-blood": { price: 1313, type: "message-style" },
  "style-royal": { price: 6000, type: "message-style" },
  "style-circuit": { price: 2048, type: "message-style" },
  "flair-crown": { price: 5000, type: "nickname-flair" },
  "flair-diamond": { price: 10000, type: "nickname-flair", tier: "legendary" },
  "flair-skull": { price: 1666, type: "nickname-flair" },
  "flair-star": { price: 2500, type: "nickname-flair" },
  "flair-lightning": { price: 2100, type: "nickname-flair" },
  "flair-heart": { price: 1111, type: "nickname-flair" },
  "flair-mask": { price: 4200, type: "nickname-flair", tier: "legendary" },
  "flair-rocket": { price: 2300, type: "nickname-flair" },
  "flair-shield": { price: 1900, type: "nickname-flair" },
  "flair-flame": { price: 1200, type: "nickname-flair" },
  "flair-snowflake": { price: 1400, type: "nickname-flair" },
  "flair-moon": { price: 1600, type: "nickname-flair" },
  "flair-sun": { price: 1500, type: "nickname-flair" },
  "flair-leaf": { price: 900, type: "nickname-flair" },
  "flair-music": { price: 1100, type: "nickname-flair" },
  "flair-eye": { price: 1800, type: "nickname-flair" },
  "flair-anchor": { price: 1000, type: "nickname-flair" },
  "flair-gem": { price: 3300, type: "nickname-flair" },
  "ring-satoshi": { price: 21420, type: "avatar-ring", tier: "legendary" },
  "ring-glitch": { price: 10101, type: "avatar-ring" },
  "ring-aurora": { price: 2424, type: "avatar-ring" },
  "ring-neon": { price: 1984, type: "avatar-ring" },
  "ring-ghost": { price: 666, type: "avatar-ring" },
  "ring-matrix": { price: 1337, type: "avatar-ring", tier: "legendary" },
  "ring-fire": { price: 911, type: "avatar-ring" },
  "ring-ice": { price: 777, type: "avatar-ring" },
  "ring-ocean": { price: 1500, type: "avatar-ring" },
  "ring-sakura": { price: 3000, type: "avatar-ring" },
  "ring-galaxy": { price: 4444, type: "avatar-ring" },
  "ring-toxic": { price: 1300, type: "avatar-ring" },
  "ring-midas": { price: 8888, type: "avatar-ring" },
  "ring-vaporwave": { price: 1995, type: "avatar-ring" },
  "ring-blood": { price: 1313, type: "avatar-ring" },
  "ring-royal": { price: 6000, type: "avatar-ring" },
  "ring-circuit": { price: 2048, type: "avatar-ring" },
  "ring-prism": { price: 11111, type: "avatar-ring", tier: "legendary" },
  "supporter-badge": { price: 42069, type: "supporter" },
  "cosmetic-aura-gold": { price: 3500, type: "cosmetic" },
  "cosmetic-redacted": { price: 2800, type: "cosmetic" },
  "cosmetic-aura-neon": { price: 3200, type: "cosmetic" },
  "cosmetic-aura-rainbow": { price: 11000, type: "cosmetic", tier: "legendary" },
  "cosmetic-frost": { price: 2600, type: "cosmetic" },
  "cosmetic-aura-cosmic": { price: 5000, type: "cosmetic" },
  "cosmetic-aura-phoenix": { price: 12000, type: "cosmetic", tier: "legendary" },
  "cosmetic-bubble-hologram": { price: 13500, type: "cosmetic", tier: "legendary" },
  "flair-genesis": { price: 25000, type: "nickname-flair", tier: "legendary", maxSupply: 100 },
  "style-eclipse": { price: 9000, type: "message-style", maxSupply: 1000, startsAt: 1735689600000, endsAt: 1798761600000 },
  "style-crt": { price: 12000, type: "message-style", tier: "legendary", maxSupply: 250, startsAt: 1735689600000, endsAt: 1798761600000 },
  "bundle-starter": { price: 3000, type: "bundle", bundle: ["flair-flame", "style-ice", "cosmetic-frost"] },
  "bundle-legendary": { price: 30000, type: "bundle", bundle: ["cosmetic-aura-phoenix", "cosmetic-aura-rainbow", "cosmetic-bubble-hologram"] },
  "bundle-everything": { price: 149999, type: "bundle", bundle: [] }
};

// Derived from the catalog so the Everything Pack can never drift out of sync.
SHOP_CATALOG["bundle-everything"].bundle = Object.keys(SHOP_CATALOG).filter(function (id) {
  var c = SHOP_CATALOG[id];
  return c.type !== "bundle" && !c.maxSupply;
});

// Returns null when purchasable, else { error, status }.
function shopItemAvailability(cat, now) {
  if (!cat) return { error: "Unknown shop item.", status: 400 };
  if (typeof cat.startsAt === "number" && now < cat.startsAt) {
    return { error: "This item isn't available yet.", status: 409 };
  }
  if (typeof cat.endsAt === "number" && now > cat.endsAt) {
    return { error: "This limited drop has ended.", status: 409 };
  }
  return null;
}


function shopClaimVisibleTo(claim, userPubkey) {
  if (!claim || typeof claim !== "object") return false;
  var payer = String(claim.paidBy || "").toLowerCase();
  var owner = String(claim.pubkey || "").toLowerCase();
  return payer === userPubkey || owner === userPubkey;
}

function shopClaimReplay(claim, userPubkey) {
  var owner = String(claim.pubkey || "").toLowerCase();
  var own = owner === userPubkey;
  return { itemId: claim.itemId, code: own ? claim.code : null, gift: claim.gift, recipient: claim.pubkey, alreadyClaimed: true };
}

function shopGenerateCode() {
  return "NYM-" + bytesToHex(randomBytes(16)).toUpperCase();
}

// BOLT11 invoice from the bot's Lightning address (LUD-21).
async function botGenerateInvoice(env, sats, zapRequest, comment) {
  var addresses = botLightningAddresses(env);
  if (!addresses.length) return { error: "Bot Lightning address misconfigured.", status: 500 };
  var lastError = null;
  var best = null;
  var rank = { lud21: 0, nip57: 1, nwc: 2 };
  for (var ai = 0; ai < addresses.length; ai++) {
    var attempt = await botInvoiceFromAddress(env, addresses[ai], sats, zapRequest, comment);
    if (attempt.error) { lastError = attempt; continue; }
    if (attempt.verifyMethod === "lud21") return attempt;
    if (!best || rank[attempt.verifyMethod] < rank[best.verifyMethod]) best = attempt;
  }
  return best || lastError;
}

async function botInvoiceFromAddress(env, address, sats, zapRequest, comment) {
  var lnAddr = String(address).split("@");
  if (lnAddr.length !== 2) return { error: "Bot Lightning address misconfigured.", status: 500 };
  var wellKnownUrl = "https://" + lnAddr[1] + "/.well-known/lnurlp/" + encodeURIComponent(lnAddr[0]);
  if (!isSafeExternalHttpsUrl(wellKnownUrl)) return { error: "Bot Lightning address misconfigured.", status: 500 };
  var lnurlData;
  try {
    var lnRes = await fetchNoRedirect(wellKnownUrl, { headers: { "Accept": "application/json" } });
    lnurlData = await lnRes.json();
  } catch (e) {
    return { error: "Could not reach the bot's Lightning wallet.", status: 502 };
  }
  if (!lnurlData || !lnurlData.callback) return { error: "Bot Lightning wallet returned an invalid response.", status: 502 };
  var milli = sats * 1000;
  if (milli < (lnurlData.minSendable || 0) || milli > (lnurlData.maxSendable || Infinity)) {
    return { error: "Item price is outside the bot wallet's accepted range.", status: 400 };
  }
  var cbUrl;
  try {
    cbUrl = new URL(lnurlData.callback);
    if (!isSafeExternalHttpsUrl(cbUrl.toString())) {
      return { error: "Bot Lightning wallet callback is invalid.", status: 502 };
    }
    cbUrl.searchParams.set("amount", String(milli));
    if (zapRequest && lnurlData.allowsNostr && lnurlData.nostrPubkey) {
      cbUrl.searchParams.set("nostr", JSON.stringify(zapRequest));
    }
    if (comment && lnurlData.commentAllowed) {
      cbUrl.searchParams.set("comment", String(comment).slice(0, lnurlData.commentAllowed));
    }
  } catch (e) {
    return { error: "Bot Lightning wallet callback is invalid.", status: 502 };
  }
  var invData;
  try {
    var invRes = await fetchNoRedirect(cbUrl.toString(), { headers: { "Accept": "application/json" } });
    invData = await invRes.json();
  } catch (e) {
    return { error: "Could not generate a Lightning invoice.", status: 502 };
  }
  if (!invData || !invData.pr) return { error: (invData && invData.reason) || "Bot wallet did not return an invoice.", status: 502 };
  var hasVerify = invData.verify && isSafeExternalHttpsUrl(invData.verify);
  var canNip57 = zapRequest && lnurlData.allowsNostr &&
    typeof lnurlData.nostrPubkey === "string" && /^[0-9a-f]{64}$/i.test(lnurlData.nostrPubkey);
  var hasNwc = !!(env.BOT_NWC_URI && parseNwcUri(env.BOT_NWC_URI));
  if (!hasVerify && !canNip57 && !hasNwc) {
    return { error: "Bot Lightning wallet supports neither LUD-21 verification nor NIP-57 zap receipts.", status: 502 };
  }
  return {
    pr: invData.pr,
    verifyMethod: hasVerify ? "lud21" : (canNip57 ? "nip57" : "nwc"),
    verifyUrl: hasVerify ? invData.verify : null,
    providerPubkey: canNip57 ? lnurlData.nostrPubkey.toLowerCase() : null,
    serverVerify: hasNwc
  };
}

// The WebSocket authenticates once and pins context._wsAuthedPubkey; payload-bound and account-purge actions still require a per-request signature.
function clientAuthOk(context, body, userPubkey) {
  if (context && context._wsAuthedPubkey && (!body || (!AUTH_PAYLOAD_REQUIRED[body.action] && body.action !== "account-purge"))) {
    return context._wsAuthedPubkey === userPubkey;
  }
  return verifyClientAuth(body.auth, userPubkey, { url: context.request.url, action: body.action, body: body });
}

var STORAGE_PQ_RELAYS = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://offchain.pub"
];

// PQ-wrapped when the recipient announced an ML-KEM key, else plain NIP-17; never throws.
async function buildStoragePqDM(env, botPrivkey, botPubkey, recipient, msg, opts) {
  try {
    var botPq = botPqSelfFromEnv(env);
    var recipKem = null;
    if (botPq) {
      // D1 archive first, since the recipient's announcement may not be on any relay this worker polls.
      try {
        var db = hasD1(env.DB_CHANNELS) ? replica(env.DB_CHANNELS) : null;
        var d1Events = await pqAnnouncementEventsFromD1(db, recipient);
        if (d1Events) recipKem = userPqRecordFromEvents(d1Events, recipient);
      } catch (e) { recipKem = null; }
      if (!recipKem) {
        recipKem = await fetchPqAnnouncementKey(recipient, STORAGE_PQ_RELAYS, 2500);
      }
    }
    return buildPqGiftWrappedDM(msg, botPrivkey, botPubkey, recipient, recipKem, opts);
  } catch (e) {
    try {
      return buildPqGiftWrappedDM(msg, botPrivkey, botPubkey, recipient, null, opts);
    } catch (e2) {
      return null;
    }
  }
}

async function handleShopAction(context, body, botPrivkey, botPubkey) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!hasD1(env.DB_SHOP)) return json({ error: "Shop is not configured (missing DB_SHOP binding)." }, 503);

  // Public, unauthenticated: read-only and non-sensitive.
  if (body.action === "shop-status") {
    var rawPks = Array.isArray(body.pubkeys) ? body.pubkeys.slice(0, 100) : [];
    var pks = [];
    for (var i = 0; i < rawPks.length; i++) {
      var pk = rawPks[i];
      if (typeof pk === "string" && /^[0-9a-f]{64}$/i.test(pk)) pks.push(pk.toLowerCase());
    }
    var forceFresh = new Set();
    if (Array.isArray(body.fresh)) {
      body.fresh.forEach(function (pk) {
        if (typeof pk === "string" && /^[0-9a-f]{64}$/i.test(pk)) forceFresh.add(pk.toLowerCase());
      });
    }
    var statuses = {};
    var cacheLookups = await Promise.all(pks.map(async function (pk) {
      if (forceFresh.has(pk)) return [pk, null];
      return [pk, await readCacheGet("/shop-status/" + pk)];
    }));
    var misses = [];
    cacheLookups.forEach(function (pair) {
      if (pair[1] && pair[1].st) statuses[pair[0]] = pair[1].st;
      else misses.push(pair[0]);
    });
    if (misses.length) {
      var askedFresh = misses.filter(function (pk) { return forceFresh.has(pk); });
      var actives = Object.assign.apply(null, [{}].concat(await Promise.all([
        shopGetActiveMany(replica(env.DB_SHOP), misses.filter(function (pk) { return !forceFresh.has(pk); })),
        shopGetActiveMany(env.DB_SHOP, askedFresh)
      ])));
      misses.forEach(function (pk) {
        var st = { active: actives[pk].active, updatedAt: actives[pk].updatedAt };
        statuses[pk] = st;
        readCachePut(context, "/shop-status/" + pk, { st: st }, SHOP_READ_TTL);
      });
    }
    return json({ statuses: statuses });
  }

  // Public, unauthenticated: read-only and non-sensitive.
  if (body.action === "shop-supply") {
    var wantIds = Array.isArray(body.itemIds) ? body.itemIds.slice(0, 50) : [];
    var limitedIds = [];
    wantIds.forEach(function (id) {
      var c = SHOP_CATALOG[String(id)];
      if (c && c.maxSupply) limitedIds.push(String(id));
    });
    var supply = {};
    if (limitedIds.length) {
      var sup = await ledgerCall(env, { op: "shop-supply", itemIds: limitedIds });
      var counts = (sup && sup.counts) || {};
      limitedIds.forEach(function (id) {
        var max = SHOP_CATALOG[id].maxSupply;
        var c = counts[id] || { minted: 0, reserved: 0 };
        var used = (c.minted || 0) + (c.reserved || 0);
        supply[id] = {
          max: max,
          minted: c.minted || 0,
          remaining: Math.max(0, max - used)
        };
      });
    }
    return json({ supply: supply });
  }

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) {
    return json({ error: "Authentication failed" }, 401);
  }
  // WebSocket requests carry no per-request nonce unless AUTH_PAYLOAD_REQUIRED applies; the Ledger DO enforces double-spend safety.
  var SHOP_MONEY_ACTIONS = { "shop-buy-invoice": 1, "shop-claim": 1, "shop-transfer": 1, "shop-redeem": 1 };
  if ((!context._wsAuthedPubkey || AUTH_PAYLOAD_REQUIRED[body.action]) && SHOP_MONEY_ACTIONS[body.action]) {
    var rp = await enforceAuthReplay(ledgerCall, env, body.auth && body.auth.id);
    if (!rp.ok) return json({ error: rp.error }, rp.status);
  }

  if (body.action === "shop-get") {
    var rec;
    try { rec = await shopGet(env.DB_SHOP, userPubkey, true); }
    catch (e) { return json({ error: "Shop is temporarily unavailable." }, 503); }
    if (shopPackSource(rec.owned)) {
      var packed = null;
      try { packed = await ledgerCall(env, { op: "shop-pack-rings", pubkey: userPubkey }); } catch (e) { packed = null; }
      if (packed && !packed.error && packed.owned && typeof packed.owned === "object") {
        rec = { owned: packed.owned, active: packed.active || rec.active, updatedAt: packed.updatedAt || rec.updatedAt };
      }
    }
    return json({ owned: shopOwnedView(rec.owned), active: rec.active, updatedAt: rec.updatedAt });
  }

  if (body.action === "shop-set-active") {
    var rec;
    try { rec = await shopGet(env.DB_SHOP, userPubkey, true); }
    catch (e) { return json({ error: "Shop is temporarily unavailable." }, 503); }
    var want = (body.active && typeof body.active === "object") ? body.active : {};
    var owns = shopOwnedView(rec.owned);
    var ownsAs = function (id, type) {
      return typeof id === "string" && !!owns[id] && !!SHOP_CATALOG[id] && SHOP_CATALOG[id].type === type;
    };
    var nextStyle = null;
    if (ownsAs(want.style, "message-style")) {
      nextStyle = want.style;
    }
    var nextRing = Object.prototype.hasOwnProperty.call(want, "ring") ? want.ring : rec.active.ring;
    if (!ownsAs(nextRing, "avatar-ring")) nextRing = null;
    var nextFlair = Array.isArray(want.flair) ? want.flair.filter(function (id) {
      return ownsAs(id, "nickname-flair");
    }) : [];
    var nextCos = Array.isArray(want.cosmetics) ? want.cosmetics.filter(function (id) {
      return ownsAs(id, "cosmetic");
    }) : [];
    // Authoritative edition numbers from owned entries so other clients can render them.
    var nextEditions = {};
    [nextStyle].concat(nextFlair).forEach(function (id) {
      if (id && rec.owned[id] && rec.owned[id].edition) nextEditions[id] = rec.owned[id].edition;
    });
    rec.active = {
      style: nextStyle,
      ring: nextRing,
      flair: nextFlair,
      cosmetics: nextCos,
      supporter: !!want.supporter && !!owns["supporter-badge"],
      editions: nextEditions
    };
    await shopPutActive(env.DB_SHOP, userPubkey, rec);
    readCachePut(context, "/shop-status/" + userPubkey, { st: { active: rec.active, updatedAt: rec.updatedAt } }, SHOP_READ_TTL);
    return json({ active: rec.active, updatedAt: rec.updatedAt });
  }

  if (body.action === "shop-buy-invoice") {
    var shopInvGate = await cacheRateTakeAll([
      { bucket: "shop-invoice", who: userPubkey, units: 1, limit: 20, windowMs: STORAGE_RATE_WINDOW_MS },
      { bucket: "shop-invoice-ip", who: requestIp(context), units: 1, limit: 60, windowMs: STORAGE_RATE_WINDOW_MS }
    ]);
    if (!shopInvGate.ok) {
      return json({ error: "Too many invoice requests. Try again in a minute." }, 429);
    }
    var itemId = String(body.itemId || "");
    if (!shopKnown(itemId)) return json({ error: "Unknown shop item." }, 400);
    var cat = SHOP_CATALOG[itemId];
    var availErr = shopItemAvailability(cat, Date.now());
    if (availErr) return json({ error: availErr.error }, availErr.status);
    var giftTo = null;
    if (body.recipientPubkey && /^[0-9a-f]{64}$/i.test(body.recipientPubkey)) {
      giftTo = body.recipientPubkey.toLowerCase();
    }
    var inv = await botGenerateInvoice(env, cat.price, body.zapRequest, body.comment);
    if (inv.error) return json({ error: inv.error }, inv.status || 502);
    var invoiceId = bytesToHex(sha256(utf8ToBytes(inv.pr)));
    // Reserves a supply slot for this invoice; it expires if the invoice is never paid.
    if (cat.maxSupply) {
      var resv = await ledgerCall(env, { op: "shop-reserve", itemId: itemId, max: cat.maxSupply, invoiceId: invoiceId, user: userPubkey, ttl: 1800 });
      if (resv && resv._noLedger) return json({ error: "Service temporarily unavailable." }, 503);
      if (resv && resv.soldOut) return json({ error: "This limited edition is sold out." }, 409);
      if (!resv || resv.error) return json({ error: (resv && resv.error) || "Could not reserve this item." }, 400);
    }
    await invoicePut(env.DB_INVOICES, "shop", "pending", invoiceId, {
      pubkey: userPubkey,
      recipientPubkey: giftTo,
      itemId: itemId,
      amountSats: cat.price,
      pr: inv.pr,
      verifyMethod: inv.verifyMethod,
      verifyUrl: inv.verifyUrl,
      providerPubkey: inv.providerPubkey,
      createdAt: Date.now()
    });
    await invoicePrunePending(env.DB_INVOICES);
    return json({
      pr: inv.pr,
      verify: inv.verifyMethod === "lud21" ? inv.verifyUrl : null,
      serverVerify: !!inv.serverVerify,
      needsReceipt: inv.verifyMethod === "nip57" && !inv.serverVerify,
      invoiceId: invoiceId
    });
  }

  if (body.action === "shop-check") {
    var scId = String(body.invoiceId || "");
    if (!/^[0-9a-f]{64}$/i.test(scId)) return json({ error: "Invalid invoice reference." }, 400);
    if (await invoiceHas(env.DB_INVOICES, "shop", "claimed", scId)) return json({ paid: true, claimed: true });
    var scRec = await invoiceGet(env.DB_INVOICES, "shop", "pending", scId);
    if (!scRec) return json({ error: "Unknown or expired invoice." }, 404);
    if (scRec.pubkey !== userPubkey) return json({ error: "This invoice belongs to a different user." }, 403);
    var scPaid = await invoicePaymentStatus(env, scRec, body.receipt);
    if (scPaid === null) return json({ error: "Could not check the payment yet." }, 503);
    return json({ paid: scPaid });
  }

  if (body.action === "shop-claim") {
    var invoiceId = String(body.invoiceId || "");
    if (!/^[0-9a-f]{64}$/i.test(invoiceId)) return json({ error: "Invalid invoice reference." }, 400);
    var prevClaim = await invoiceGet(env.DB_INVOICES, "shop", "claimed", invoiceId);
    if (prevClaim) {
      if (!shopClaimVisibleTo(prevClaim, userPubkey)) return json({ error: "This invoice belongs to a different user." }, 403);
      return json(shopClaimReplay(prevClaim, userPubkey));
    }
    var pending = await invoiceGet(env.DB_INVOICES, "shop", "pending", invoiceId);
    if (!pending) return json({ error: "Unknown or expired invoice." }, 404);
    if (pending.pubkey !== userPubkey) return json({ error: "This invoice belongs to a different user." }, 403);
    var shopPaid = await invoicePaymentStatus(env, pending, body.receipt);
    if (shopPaid === null) return json({ error: "Could not check the payment yet." }, 503);
    if (!shopPaid) return json({ error: "Payment not confirmed yet." }, 402);
    if (!shopKnown(pending.itemId)) return json({ error: "Unknown shop item." }, 400);
    var claimCat = SHOP_CATALOG[pending.itemId];
    var recipient = userPubkey;
    var isGift = false;
    if (pending.recipientPubkey && /^[0-9a-f]{64}$/i.test(pending.recipientPubkey) &&
      pending.recipientPubkey !== userPubkey) {
      recipient = pending.recipientPubkey.toLowerCase();
      isGift = true;
    }
    var bundleItems = null;
    if (Array.isArray(claimCat.bundle) && claimCat.bundle.length) {
      bundleItems = claimCat.bundle
        .filter(function (bid) { return SHOP_CATALOG[bid]; })
        .map(function (bid) { return { itemId: bid, code: shopGenerateCode() }; });
    }
    var code = shopGenerateCode();
    // Atomic claim-and-grant via the ledger DO (single-use invoice gate).
    var claimRes = await ledgerCall(env, {
      op: "shop-claim", invoiceId: invoiceId, recipient: recipient, itemId: pending.itemId,
      code: code, amountSats: pending.amountSats, gift: isGift,
      bundle: bundleItems,
      edition: claimCat.maxSupply ? { max: claimCat.maxSupply } : null,
      claimData: { paidBy: userPubkey, gift: isGift }
    });
    if (claimRes && claimRes._noLedger) return json({ error: "Service temporarily unavailable." }, 503);
    if (claimRes && claimRes.alreadyClaimed) {
      var prev = claimRes.prev;
      if (prev && shopClaimVisibleTo(prev, userPubkey)) return json(shopClaimReplay(prev, userPubkey));
      return json({ error: "This payment was already claimed." }, 409);
    }
    if (claimRes && claimRes.soldOut) {
      return json({
        soldOut: true, refunded: claimRes.refunded, balance: claimRes.balance,
        error: "This limited edition sold out before your payment arrived, so it came back to you as " +
          claimRes.refunded + " standard Nymbot credit" + (claimRes.refunded === 1 ? "" : "s") + "."
      }, 409);
    }
    if (!claimRes || claimRes.error) return json({ error: (claimRes && claimRes.error) || "Claim failed." }, 400);
    var crec = { owned: shopOwnedView(claimRes.owned), active: claimRes.active };
    var giftEvent = null;
    if (isGift) {
      var gifterName = giftSenderLabel(body.gifterNym, userPubkey);
      var giftMsg = (gifterName ? gifterName + " gifted you " : "You've been gifted ") +
        "a Nymchat shop item. Open the Flair Shop to find it in your inventory.";
      giftEvent = await buildStoragePqDM(env, botPrivkey, botPubkey, recipient, giftMsg, gifterName ? { gifter: userPubkey } : null);
    }
    return json({
      itemId: pending.itemId, code: isGift ? null : code, gift: isGift, recipient: recipient, giftEvent: giftEvent,
      edition: claimRes.edition || null,
      bundle: bundleItems ? (isGift ? bundleItems.map(function (b) { return { itemId: b.itemId }; }) : bundleItems) : null,
      owned: isGift ? undefined : crec.owned, active: isGift ? undefined : crec.active
    });
  }

  if (body.action === "shop-transfer") {
    var itemId = String(body.itemId || "");
    var toPubkey = String(body.toPubkey || "").toLowerCase();
    if (!shopKnown(itemId)) return json({ error: "Unknown shop item." }, 400);
    if (!/^[0-9a-f]{64}$/.test(toPubkey)) return json({ error: "Invalid recipient pubkey." }, 400);
    if (toPubkey === userPubkey) return json({ error: "Cannot transfer to yourself." }, 400);
    var xfer = await ledgerCall(env, { op: "shop-transfer", from: userPubkey, to: toPubkey, itemId: itemId });
    if (xfer && xfer._noLedger) return json({ error: "Service temporarily unavailable." }, 503);
    if (!xfer || xfer.error) return json({ error: (xfer && xfer.error) || "Transfer failed." }, 403);
    var fromRec = { owned: shopOwnedView(xfer.owned), active: xfer.active };
    readCacheDelete(context, "/shop-status/" + userPubkey);
    var transferEvent = null;
    try {
      var tName = giftSenderLabel(body.gifterNym, userPubkey);
      var tMsg = (tName ? tName + " transferred you " : "You've been transferred ") +
        "a Nymchat shop item. Open the Flair Shop to find it in your inventory.";
      transferEvent = await buildStoragePqDM(env, botPrivkey, botPubkey, toPubkey, tMsg, tName ? { gifter: userPubkey } : null);
    } catch (e) {
      transferEvent = null;
    }
    return json({ ok: true, itemId: itemId, owned: fromRec.owned, active: fromRec.active, giftEvent: transferEvent });
  }

  if (body.action === "shop-redeem") {
    var redeemGate = await cacheRateTakeAll([
      { bucket: "shop-redeem", who: userPubkey, units: 1, limit: 20, windowMs: STORAGE_RATE_WINDOW_MS },
      { bucket: "shop-redeem-ip", who: requestIp(context), units: 1, limit: 40, windowMs: STORAGE_RATE_WINDOW_MS }
    ]);
    if (!redeemGate.ok) {
      return json({ error: "Too many redeem attempts. Try again in a minute." }, 429);
    }
    var code = String(body.code || "").trim().toUpperCase();
    if (!/^NYM-[0-9A-F]{32}$/.test(code)) return json({ error: "Invalid recovery code." }, 400);
    var codeData = await codeGet(env.DB_CODES, code);
    if (!codeData) return json({ error: "Unknown recovery code." }, 404);
    var redeemItem = codeData.itemId;
    if (!shopKnown(redeemItem)) return json({ error: "Unknown shop item." }, 400);
    var redeemRes = await ledgerCall(env, {
      op: "shop-redeem", code: code, itemId: redeemItem, user: userPubkey
    });
    if (redeemRes && redeemRes._noLedger) return json({ error: "Service temporarily unavailable." }, 503);
    if (redeemRes && redeemRes.unknown) return json({ error: "Unknown recovery code." }, 404);
    if (!redeemRes || redeemRes.error) return json({ error: (redeemRes && redeemRes.error) || "Redeem failed." }, 400);
    var prevOwner = String(redeemRes.prevOwner || "").toLowerCase();
    if (prevOwner && prevOwner !== userPubkey && /^[0-9a-f]{64}$/.test(prevOwner)) {
      readCacheDelete(context, "/shop-status/" + prevOwner);
    }
    if (redeemRes.alreadyOwner) {
      return json({ itemId: redeemItem, owned: shopOwnedView(redeemRes.owned), active: redeemRes.active, alreadyOwner: true });
    }
    return json({ itemId: redeemItem, owned: shopOwnedView(redeemRes.owned), active: redeemRes.active });
  }

  return json({ error: "Unknown action" }, 400);
}

// Settings are client-side NIP-44 ciphertext; categories are validated by prefix/charset to allow dynamic names.
var SETTINGS_CATEGORY_RE = /^nym(?:chat|bot)-[a-z0-9-]{1,120}$/i;
// Effectively unlimited since history accumulates per group per month; the ceiling is only an abuse backstop.
var SETTINGS_MAX_CATEGORIES = 50000;
var SETTINGS_MAX_BYTES = 256 * 1024 * 1024;
var SETTINGS_MAX_BLOB = 512 * 1024;
var FS_MAX_BLOB = 16 * 1024;
var FS_CATEGORY = "nymchat-fs";
function isValidSettingsCategory(cat) { return SETTINGS_CATEGORY_RE.test(cat) && String(cat).toLowerCase() !== FS_CATEGORY; }

var SETTINGS_HAVE_MAX = 5000;
var SETTINGS_CATEGORIES_MAX = 64;
var SETTINGS_BLOB_CHUNK = 99;

function settingsDeltaOpts(body) {
  var o = { since: null, have: null, categories: null, app: null };
  var any = false;
  var since = body.since;
  if (typeof since === "number" && Number.isFinite(since) && since >= 0) { o.since = Math.floor(since); any = true; }
  if (body.have && typeof body.have === "object" && !Array.isArray(body.have)) {
    o.have = {};
    var hk = Object.keys(body.have);
    for (var i = 0; i < hk.length && i < SETTINGS_HAVE_MAX; i++) {
      var hv = Number(body.have[hk[i]]);
      if (Number.isFinite(hv)) o.have[hk[i]] = hv;
    }
    any = true;
  }
  if (Array.isArray(body.categories)) {
    o.categories = [];
    var seen = {};
    for (var j = 0; j < body.categories.length && j < SETTINGS_CATEGORIES_MAX; j++) {
      var c = body.categories[j];
      if (typeof c === "string" && isValidSettingsCategory(c) && !seen[c]) { seen[c] = 1; o.categories.push(c); }
    }
    any = true;
  }
  if (body.app === "nymchat" || body.app === "nymbot") { o.app = body.app + "-"; any = true; }
  return any ? o : null;
}

async function settingsDeltaRead(db, userPubkey, o) {
  var out = { categories: {}, cursor: 0 };
  if (o.categories && !o.categories.length) return out;
  try {
    var headSql = "SELECT MAX(updated_at) AS m FROM settings WHERE pubkey = ?";
    var headBinds = [userPubkey];
    if (o.categories) {
      headSql += " AND category IN (" + o.categories.map(function () { return "?"; }).join(",") + ")";
      headBinds = headBinds.concat(o.categories);
    }
    var head = await db.prepare(headSql).bind(...headBinds).first();
    out.cursor = (head && Number(head.m)) || 0;
  } catch (e) { }
  var metaSql = "SELECT category, updated_at FROM settings WHERE pubkey = ?";
  var metaBinds = [userPubkey];
  if (o.categories) {
    metaSql += " AND category IN (" + o.categories.map(function () { return "?"; }).join(",") + ")";
    metaBinds = metaBinds.concat(o.categories);
  }
  if (o.since !== null) { metaSql += " AND updated_at > ?"; metaBinds.push(o.since); }
  var meta = [];
  try { meta = (await db.prepare(metaSql).bind(...metaBinds).all()).results || []; } catch (e) { meta = []; }
  var need = [];
  for (var i = 0; i < meta.length; i++) {
    var cat = meta[i].category;
    if (!isValidSettingsCategory(cat)) continue;
    if (o.app && cat.toLowerCase().indexOf(o.app) !== 0) continue;
    var at = meta[i].updated_at || 0;
    if (o.have && Object.prototype.hasOwnProperty.call(o.have, cat) && o.have[cat] === at) {
      out.categories[cat] = { updatedAt: at, same: 1 };
    } else {
      need.push(cat);
    }
  }
  for (var k = 0; k < need.length; k += SETTINGS_BLOB_CHUNK) {
    var chunk = need.slice(k, k + SETTINGS_BLOB_CHUNK);
    var rs = [];
    try {
      rs = (await db.prepare("SELECT category, blob, updated_at FROM settings WHERE pubkey = ? AND category IN (" +
        chunk.map(function () { return "?"; }).join(",") + ")").bind(userPubkey, ...chunk).all()).results || [];
    } catch (e) { rs = []; }
    rs.forEach(function (r) {
      if (typeof r.blob === "string") out.categories[r.category] = { blob: r.blob, updatedAt: r.updated_at || 0 };
    });
  }
  return out;
}

async function handleSettingsAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!hasD1(env.DB_SETTINGS)) return json({ error: "Settings storage is not configured (missing DB_SETTINGS binding)." }, 503);

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);

  if (body.action === "settings-get") {
    var delta = settingsDeltaOpts(body);
    if (delta) return json(await settingsDeltaRead(env.DB_SETTINGS, userPubkey, delta));
    var categories = {};
    try {
      var rs = await env.DB_SETTINGS.prepare("SELECT category, blob, updated_at FROM settings WHERE pubkey = ?").bind(userPubkey).all();
      (rs.results || []).forEach(function (r) {
        if (isValidSettingsCategory(r.category) && typeof r.blob === "string") {
          categories[r.category] = { blob: r.blob, updatedAt: r.updated_at || 0 };
        }
      });
    } catch (e) { }
    return json({ categories: categories });
  }

  if (body.action === "settings-fs-get" || body.action === "settings-fs-set") {
    var fsRow = async function () {
      var row = await env.DB_SETTINGS.prepare("SELECT blob, updated_at FROM settings WHERE pubkey = ? AND category = ?").bind(userPubkey, FS_CATEGORY).first();
      return { blob: (row && row.blob) || null, updatedAt: (row && Number(row.updated_at)) || 0, now: Date.now() };
    };
    if (body.action === "settings-fs-get") return json(await fsRow());
    if (typeof body.blob !== "string" || !body.blob || body.blob.length > FS_MAX_BLOB) return json({ error: "Invalid payload" }, 400);
    if (typeof cacheRateTake === "function" && !(await cacheRateTake("settings-write", userPubkey, 1, 120, 60000))) {
      return json({ error: "Too many settings updates. Try again in a minute." }, 429);
    }
    var fsGone = await deletionRefusal(env, userPubkey, body.loginAt);
    if (fsGone) return fsGone;
    var fsPrev = Math.max(0, Math.floor(Number(body.prev)) || 0);
    var fsAt = Math.max(Date.now(), fsPrev + 1);
    var fsDone = fsPrev
      ? await env.DB_SETTINGS.prepare("UPDATE settings SET blob = ?, updated_at = ? WHERE pubkey = ? AND category = ? AND updated_at = ?").bind(body.blob, fsAt, userPubkey, FS_CATEGORY, fsPrev).run()
      : await env.DB_SETTINGS.prepare("INSERT OR IGNORE INTO settings (pubkey, category, blob, content_hash, updated_at) VALUES (?, ?, ?, NULL, ?)").bind(userPubkey, FS_CATEGORY, body.blob, fsAt).run();
    if (fsDone && fsDone.meta && fsDone.meta.changes) return json({ ok: true, updatedAt: fsAt, now: Date.now() });
    return json(Object.assign({ conflict: true }, await fsRow()));
  }

  if (body.action === "settings-set") {
    var cat = String(body.category || "");
    if (!isValidSettingsCategory(cat)) return json({ error: "Unknown settings category." }, 400);
    if (typeof body.blob !== "string" || !body.blob) return json({ error: "Missing settings blob." }, 400);
    if (body.blob.length > SETTINGS_MAX_BLOB) return json({ error: "Settings payload too large." }, 413);
    if (typeof cacheRateTake === "function" && !(await cacheRateTake("settings-write", userPubkey, 1, 120, 60000))) {
      return json({ error: "Too many settings updates. Try again in a minute." }, 429);
    }
    var contentHash = (typeof body.contentHash === "string" && /^[0-9a-f]{64}$/i.test(body.contentHash))
      ? body.contentHash.toLowerCase() : null;
    if (cat.toLowerCase().indexOf("nymbot-") !== 0) {
      var setGone = await deletionRefusal(env, userPubkey, body.loginAt);
      if (setGone) return setGone;
    }
    var prevDoc = null;
    try {
      prevDoc = await env.DB_SETTINGS.prepare("SELECT content_hash, updated_at, LENGTH(blob) AS len FROM settings WHERE pubkey = ? AND category = ?").bind(userPubkey, cat).first();
    } catch (e) { }
    if (contentHash && prevDoc && prevDoc.content_hash === contentHash) {
      return json({ ok: true, category: cat, updatedAt: prevDoc.updated_at || 0, unchanged: true });
    }
    // Caps distinct categories per user to bound storage.
    var prevLen = prevDoc ? (Number(prevDoc.len) || 0) : 0;
    if (!prevDoc || body.blob.length > prevLen) {
      try {
        var cntRow = await env.DB_SETTINGS.prepare("SELECT COUNT(*) AS n, SUM(LENGTH(blob)) AS bytes FROM settings WHERE pubkey = ?").bind(userPubkey).first();
        if (!prevDoc && cntRow && (cntRow.n || 0) >= SETTINGS_MAX_CATEGORIES) {
          return json({ error: "Too many settings categories." }, 429);
        }
        if (cntRow && (Number(cntRow.bytes) || 0) - prevLen + body.blob.length > SETTINGS_MAX_BYTES) {
          return json({ error: "Settings storage is full." }, 413);
        }
      } catch (e) { }
    }
    var updatedAt = Date.now();
    var written = await env.DB_SETTINGS.prepare(
      "INSERT INTO settings (pubkey, category, blob, content_hash, updated_at) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT(pubkey, category) DO UPDATE SET blob = excluded.blob, content_hash = excluded.content_hash, " +
      "updated_at = MAX(excluded.updated_at, settings.updated_at + 1) RETURNING updated_at"
    ).bind(userPubkey, cat, body.blob, contentHash, updatedAt).first();
    if (written && Number.isFinite(Number(written.updated_at))) updatedAt = Number(written.updated_at);
    return json({ ok: true, category: cat, updatedAt: updatedAt });
  }

  if (body.action === "settings-delete") {
    var delCat = String(body.category || "");
    if (!isValidSettingsCategory(delCat)) return json({ error: "Unknown settings category." }, 400);
    var delRes = await env.DB_SETTINGS.prepare("DELETE FROM settings WHERE pubkey = ? AND category = ?").bind(userPubkey, delCat).run();
    return json({ ok: true, category: delCat, deleted: (delRes && delRes.meta && delRes.meta.changes) || 0 });
  }

  return json({ error: "Unknown action" }, 400);
}

async function handleAccountAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };

  if (body.action !== "account-purge") return json({ error: "Unknown action" }, 400);

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);

  var app = String(body.app || "nymchat").toLowerCase();
  if (app !== "nymchat" && app !== "nymbot") return json({ error: "Unknown app" }, 400);
  var purgeReplay = await enforceAuthReplay(ledgerCall, env, body.auth && body.auth.id);
  if (!purgeReplay.ok) return json({ error: purgeReplay.error }, purgeReplay.status);

  var removed = { settings: 0, profile: 0, pm: 0 };
  var changes = function (r) { return (r && r.meta && r.meta.changes) || 0; };

  if (hasD1(env.DB_SETTINGS)) {
    try {
      var sql = app === "nymbot"
        ? "DELETE FROM settings WHERE pubkey = ? AND category LIKE 'nymbot-%'"
        : "DELETE FROM settings WHERE pubkey = ? AND category NOT LIKE 'nymbot-%'";
      removed.settings = changes(await env.DB_SETTINGS.prepare(sql).bind(userPubkey).run());
    } catch (e) { }
  }

  if (app === "nymchat") {
    if (hasD1(env.DB_PROFILES)) {
      try {
        removed.profile = changes(await env.DB_PROFILES.prepare(
          "DELETE FROM profiles WHERE pubkey = ?").bind(userPubkey).run());
      } catch (e) { }
    }
    if (hasD1(env.DB_PM)) {
      try {
        removed.pm = changes(await env.DB_PM.prepare(
          "DELETE FROM pm WHERE pubkey = ?").bind(userPubkey).run());
        removed.pm += changes(await env.DB_PM.prepare(
          "DELETE FROM pm WHERE pubkey = ?").bind(pmKeptKey(userPubkey)).run());
      } catch (e) { }
    }
    var purgeRows = async function (db, table) {
      if (!hasD1(db)) return 0;
      try { return changes(await db.prepare("DELETE FROM " + table + " WHERE pubkey = ?").bind(userPubkey).run()); } catch (e) { return 0; }
    };
    removed.bot = 0;
    var botTables = ["botpm_thread", "botpm_wraps", "botpm_turns", "botpm_runs", "botpm_results", "botpm_steer", "botpm_locks", "botpm_summary"];
    for (var bi = 0; bi < botTables.length; bi++) removed.bot += await purgeRows(env.DB_BOT, botTables[bi]);
    removed.scheduled = await purgeRows(hasD1(env.DB_SCHEDULE) ? env.DB_SCHEDULE : env.DB_PM, "scheduled");
    removed.deadman = await purgeRows(hasD1(env.DB_SCHEDULE) ? env.DB_SCHEDULE : env.DB_PM, "deadman");
    removed.archive = await purgeRows(env.DB_CHANNELS, "events");
    removed.emoji = await purgeRows(env.DB_CHANNELS, "emoji_packs");
    removed.attestation = await purgeRows(env.DB_CHANNELS, "app_attestations");
    removed.reports = await forgetReports(env, userPubkey);
    var spamStore = hasD1(env.DB_SPAM) ? env.DB_SPAM : env.DB_NOPE;
    removed.spam = await purgeRows(spamStore, "spam_events") + await purgeRows(spamStore, "spam_pubkeys") + await purgeRows(spamStore, "spam_domains");
    removed.panicMark = 0;
    if (hasD1(env.DB_SETTINGS)) {
      try {
        removed.panicMark = changes(await env.DB_SETTINGS.prepare("DELETE FROM panic_marks WHERE pubkey = ? AND created_at < ?")
          .bind(userPubkey, Math.floor(Date.now() / 1000) - 600).run());
      } catch (e) { }
    }
  }

  var incomplete = [];
  var erased = null;
  try { erased = await ledgerCall(env, { op: "account-erase", pubkey: userPubkey, keyIds: [] }); } catch (e) { erased = null; }
  if (erased && erased.ok) removed.ledger = erased;
  else incomplete.push("credits");
  var dropWhere = async function (db, sql) {
    if (!hasD1(db)) return 0;
    try { return changes(await db.prepare(sql).bind(userPubkey).run()); } catch (e) { return 0; }
  };
  removed.vouchers = await dropWhere(env.DB_CREDITS, "DELETE FROM voucher_redeem WHERE pubkey = ?");
  removed.shop = await dropWhere(env.DB_SHOP, "DELETE FROM shop WHERE pubkey = ?");
  removed.codes = await dropWhere(env.DB_CODES, "DELETE FROM codes WHERE owner = ?");
  removed.invoices = await dropWhere(env.DB_INVOICES, "DELETE FROM invoices WHERE json_extract(data, '$.pubkey') = ?1");
  removed.zaps = await dropWhere(env.DB_CHANNELS, "DELETE FROM zaps WHERE pubkey = ?1 OR instr(json, ?1) > 0") +
    await dropWhere(env.DB_PM, "DELETE FROM zaps WHERE pubkey = ?1 OR instr(json, ?1) > 0");

  if (incomplete.length) return json({ ok: false, app: app, removed: removed, incomplete: incomplete, error: "Some account data could not be deleted. Try again." }, 503);
  return json({ ok: true, app: app, removed: removed });
}

var PANIC_TTL_S = 90 * 86400;
var PANIC_MARK_SKEW_S = 600;
var PANIC_CHECK_RATE = 30;
var zapsIndexSeen = new WeakMap();
var ZAPS_INDEX_RECHECK_MS = 60000;

async function zapsStoredIndexed(binding, db) {
  var key = binding && typeof binding === "object" ? binding : zapsIndexSeen;
  var known = zapsIndexSeen.get(key);
  var now = Date.now();
  if (known && (known.ok || now - known.at < ZAPS_INDEX_RECHECK_MS)) return known.ok;
  var ok = false;
  try {
    ok = !!(await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'zaps_stored_at'").first());
  } catch (e) { ok = false; }
  zapsIndexSeen.set(key, { ok: ok, at: now });
  return ok;
}

var PANIC_DDL = "CREATE TABLE IF NOT EXISTS panic_marks (pubkey TEXT PRIMARY KEY, created_at INTEGER NOT NULL, event_id TEXT NOT NULL, sig TEXT NOT NULL)";

var PANIC_MARK_TAGS = ["nym-panic", "nym-account-deleted"];

function panicMarkerTag(pubkey, at, id) {
  for (var i = 0; i < PANIC_MARK_TAGS.length; i++) {
    var ev = { kind: 30078, pubkey: pubkey, created_at: at, tags: [["d", PANIC_MARK_TAGS[i]]], content: "" };
    if (getEventHash(ev) === id) return PANIC_MARK_TAGS[i];
  }
  return null;
}

async function deletionRefusal(env, pubkey, loginAt) {
  if (!Number.isInteger(loginAt) || loginAt <= 0 || !hasD1(env.DB_SETTINGS)) return null;
  var row = null;
  try {
    row = await env.DB_SETTINGS.prepare("SELECT created_at, event_id FROM panic_marks WHERE pubkey = ?").bind(pubkey).first();
  } catch (e) { return null; }
  if (!row) return null;
  var at = Number(row.created_at);
  if (at < Math.floor(Date.now() / 1000) - PANIC_TTL_S) return null;
  if (loginAt >= at) return null;
  if (panicMarkerTag(pubkey, at, row.event_id) !== "nym-account-deleted") return null;
  return new Response(JSON.stringify({ error: "This identity was deleted.", code: "deleted" }), {
    status: 410, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
  });
}

function panicMarkerValid(pubkey, at, id, sig) {
  try {
    if (!Number.isInteger(at) || at <= 0) return false;
    if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return false;
    if (typeof sig !== "string" || !/^[0-9a-f]{128}$/.test(sig)) return false;
    var d = panicMarkerTag(pubkey, at, id);
    if (!d) return false;
    return schnorr.verify(sig, id, pubkey);
  } catch (e) {
    return false;
  }
}

async function handlePanicAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  var action = body.action;
  if (action !== "panic-mark" && action !== "panic-check" && action !== "panic-clear") return json({ error: "Unknown action" }, 400);
  if (!hasD1(env.DB_SETTINGS)) return json({ error: "Settings storage is not configured (missing DB_SETTINGS binding)." }, 503);

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);
  var nowSec = Math.floor(Date.now() / 1000);

  if (action === "panic-check") {
    if (!(await cacheRateTake("panic-check", userPubkey, 1, PANIC_CHECK_RATE, STORAGE_RATE_WINDOW_MS))) {
      return json({ error: "Too many requests." }, 429);
    }
    var row = null;
    try {
      row = await env.DB_SETTINGS.prepare("SELECT created_at, event_id, sig FROM panic_marks WHERE pubkey = ?").bind(userPubkey).first();
    } catch (e) { row = null; }
    if (row && Number(row.created_at) < nowSec - PANIC_TTL_S) {
      try { await env.DB_SETTINGS.prepare("DELETE FROM panic_marks WHERE pubkey = ?").bind(userPubkey).run(); } catch (e) { }
      row = null;
    }
    if (!row) return json({ mark: null });
    var mark = { at: Number(row.created_at), id: row.event_id, sig: row.sig };
    if (panicMarkerTag(userPubkey, mark.at, mark.id) === "nym-account-deleted") mark.d = "nym-account-deleted";
    return json({ mark: mark });
  }

  var replay = await enforceAuthReplay(ledgerCall, env, body.auth && body.auth.id);
  if (!replay.ok) return json({ error: replay.error }, replay.status);

  if (action === "panic-clear") {
    var cleared = 0;
    try {
      var cr = await env.DB_SETTINGS.prepare("DELETE FROM panic_marks WHERE pubkey = ?").bind(userPubkey).run();
      cleared = (cr && cr.meta && cr.meta.changes) || 0;
    } catch (e) { }
    return json({ ok: true, cleared: cleared });
  }

  var at = body.at;
  if (!Number.isInteger(at) || Math.abs(at - nowSec) > PANIC_MARK_SKEW_S) return json({ error: "Panic marker time is out of range." }, 400);
  if (!panicMarkerValid(userPubkey, at, body.id, body.sig)) return json({ error: "Panic marker signature is invalid." }, 400);
  await env.DB_SETTINGS.prepare(PANIC_DDL).run();
  await env.DB_SETTINGS.prepare(
    "INSERT INTO panic_marks (pubkey, created_at, event_id, sig) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(pubkey) DO UPDATE SET created_at = excluded.created_at, event_id = excluded.event_id, sig = excluded.sig " +
    "WHERE excluded.created_at > panic_marks.created_at"
  ).bind(userPubkey, at, body.id, body.sig).run();
  try { await env.DB_SETTINGS.prepare("DELETE FROM panic_marks WHERE created_at < ?").bind(nowSec - PANIC_TTL_S).run(); } catch (e) { }
  return json({ ok: true, at: at });
}

// Public Nostr kind 0 profile mirror, stored as the signed event so clients can verify and reconcile it.
var PROFILE_MAX_EVENT = 64 * 1024;

var PROFILE_FUTURE_SKEW_S = 600;

function profileIsValidEvent(ev, pubkey) {
  try {
    if (!ev || typeof ev !== "object") return false;
    if (ev.kind !== 0 || ev.pubkey !== pubkey) return false;
    if (typeof ev.content !== "string" || typeof ev.id !== "string" || typeof ev.sig !== "string") return false;
    if (getEventHash(ev) !== ev.id) return false;
    return schnorr.verify(ev.sig, ev.id, ev.pubkey);
  } catch (e) {
    return false;
  }
}

async function handleProfileAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!hasD1(env.DB_PROFILES)) return json({ error: "Profile storage is not configured (missing DB_PROFILES binding)." }, 503);

  // Per-pubkey edge cache: hits skip D1, misses read from a replica.
  if (body.action === "profile-get") {
    var rawPks = Array.isArray(body.pubkeys) ? body.pubkeys.slice(0, 100) : [];
    var pks = [];
    for (var i = 0; i < rawPks.length; i++) {
      var pk = rawPks[i];
      if (typeof pk === "string" && /^[0-9a-f]{64}$/i.test(pk)) pks.push(pk.toLowerCase());
    }
    var cacheLookups = await Promise.all(pks.map(async function (pk) {
      var cached = await readCacheGet("/profile/" + pk);
      return [pk, cached];
    }));
    var cachedRecs = {};
    var misses = [];
    cacheLookups.forEach(function (pair) {
      if (pair[1] !== null) cachedRecs[pair[0]] = pair[1].rec || null;
      else misses.push(pair[0]);
    });
    var freshRecs = {};
    if (misses.length) {
      try {
        var ph = misses.map(function () { return "?"; }).join(",");
        var rs = await replica(env.DB_PROFILES).prepare("SELECT pubkey, event, updated_at FROM profiles WHERE pubkey IN (" + ph + ")").bind(...misses).all();
        (rs.results || []).forEach(function (r) {
          var ev = null;
          try { ev = JSON.parse(r.event); } catch (e) { ev = null; }
          if (ev) freshRecs[r.pubkey] = { event: ev, updatedAt: r.updated_at || 0 };
        });
      } catch (e) { }
    }
    var profEncoder = new TextEncoder();
    var profStream = new ReadableStream({
      start(controller) {
        pks.forEach(function (pk) {
          var rec;
          if (Object.prototype.hasOwnProperty.call(cachedRecs, pk)) {
            rec = cachedRecs[pk];
          } else {
            rec = freshRecs[pk] || null;
            readCachePut(context, "/profile/" + pk, { rec: rec }, PROFILE_READ_TTL);
          }
          controller.enqueue(profEncoder.encode(JSON.stringify([pk, rec]) + "\n"));
        });
        try { controller.close(); } catch (_) { }
      }
    });
    return new Response(profStream, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson", ...CLIENT_CORS_HEADERS }
    });
  }

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);

  if (body.action === "profile-set") {
    var ev = body.event;
    if (!profileIsValidEvent(ev, userPubkey)) return json({ error: "Invalid profile event." }, 400);
    if (JSON.stringify(ev).length > PROFILE_MAX_EVENT) return json({ error: "Profile too large." }, 413);
    var profileNowS = Math.floor(Date.now() / 1000);
    if ((ev.created_at || 0) > profileNowS + PROFILE_FUTURE_SKEW_S) return json({ error: "Profile event is dated in the future." }, 400);
    var profileGone = await deletionRefusal(env, userPubkey, body.loginAt);
    if (profileGone) return profileGone;
    try {
      var prev = await env.DB_PROFILES.prepare("SELECT created_at, updated_at FROM profiles WHERE pubkey = ?").bind(userPubkey).first();
      if (prev && (prev.created_at || 0) >= (ev.created_at || 0) && (prev.created_at || 0) <= profileNowS + PROFILE_FUTURE_SKEW_S) {
        return json({ ok: true, updatedAt: prev.updated_at || 0, stale: true });
      }
    } catch (e) { }
    var updatedAt = Date.now();
    await env.DB_PROFILES.prepare(
      "INSERT INTO profiles (pubkey, created_at, updated_at, event) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(pubkey) DO UPDATE SET created_at = excluded.created_at, updated_at = excluded.updated_at, event = excluded.event"
    ).bind(userPubkey, ev.created_at || 0, updatedAt, JSON.stringify(ev)).run();
    readCachePut(context, "/profile/" + userPubkey, { rec: { event: ev, updatedAt: updatedAt } }, PROFILE_READ_TTL);
    return json({ ok: true, updatedAt: updatedAt });
  }

  return json({ error: "Unknown action" }, 400);
}

var PM_EVENT_MAX = 96 * 1024;
var CHANNEL_EVENT_MAX = 64 * 1024;
var CHANNEL_TTL_MS = 24 * 60 * 60 * 1000;
var CHANNEL_FUTURE_SKEW_S = 600;
var CATCHUP_ZAP_WALK = 64;
var LATEST_ZAP_WALK = 100;
var LATEST_STORED_WALK = 20;
var ZAP_EVENT_MAX = 32 * 1024;
var STORAGE_RATE_WINDOW_MS = 60000;
var PM_DEPOSIT_RATE = 600;
var PM_DEPOSIT_IP_RATE = 3000;
var ZAP_PUT_RATE = 300;
var CHANNEL_EDITS_RATE = 60;
var CHANNEL_EDITS_MAX = 50;

function requestIp(context) {
  try {
    var h = context && context.request && context.request.headers;
    return (h && typeof h.get === "function" && h.get("CF-Connecting-IP")) || "";
  } catch (e) { return ""; }
}

// Read-through per-colo edge cache for public reads.
var READ_CACHE_HOST = "https://nymchat-read.invalid";
var CHANNEL_READ_TTL = 45;
var HIDDEN_LOOKBACK_MS = 60 * 60 * 1000;
function archivedBadgeRefused(env, row, mode, engine) {
  if (row.kind !== 20000 && row.kind !== 23333) return false;
  if (typeof row.json !== "string") return false;
  var ev = null;
  try { ev = JSON.parse(row.json); } catch (e) { return false; }
  if (!ev || typeof ev.pubkey !== "string") return false;
  if (engine.isExempt(ev.pubkey)) return false;
  var tag = null;
  if (Array.isArray(ev.tags)) {
    for (var i = 0; i < ev.tags.length; i++) {
      var t = ev.tags[i];
      if (Array.isArray(t) && t[0] === "nymattest" && typeof t[1] === "string") { tag = t[1]; break; }
    }
  }
  return badgeGateRefuses(mode, badgeTierFor(env, ev.pubkey, tag || ""));
}

async function badgeGateMode(env) {
  var engine = spamEngine(env, null);
  var mode = engine.badgeGate();
  if (mode === "off" && !engine.settings()) {
    await engine.ready();
    mode = engine.badgeGate();
  }
  if (mode === "off" && !engine.settings()) {
    try { mode = (await readSpamSettings(env)).requireBadge || "off"; } catch (e) { mode = "off"; }
  }
  return mode === "challenged" || mode === "attested" ? mode : "off";
}

// A spam-hidden message may be archived before the verdict lands, so the read drops and deletes it.
function purgeHiddenRows(context, env, ids) {
  try {
    var stmts = [];
    for (var i = 0; i < ids.length; i += 50) {
      var chunk = ids.slice(i, i + 50);
      stmts.push(env.DB_CHANNELS.prepare("DELETE FROM events WHERE id IN (" + chunk.map(function () { return "?"; }).join(",") + ")").bind(...chunk));
    }
    var op = env.DB_CHANNELS.batch(stmts).catch(function () { });
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
}
var PROFILE_READ_TTL = 300;
var SHOP_READ_TTL = 300;
function readCacheRequest(path) {
  return new Request(READ_CACHE_HOST + path, { method: "GET" });
}
async function readCacheGet(path) {
  try {
    var hit = await caches.default.match(readCacheRequest(path));
    if (!hit) return null;
    return await hit.json();
  } catch (e) { return null; }
}
function readCachePut(context, path, obj, ttlSeconds) {
  try {
    var headers = new Headers();
    headers.set("Content-Type", "application/json");
    headers.set("Cache-Control", "public, max-age=" + (ttlSeconds || 60));
    var op = caches.default.put(readCacheRequest(path), new Response(JSON.stringify(obj), { headers: headers }));
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
}
async function readCacheGetRaw(path) {
  try {
    var hit = await caches.default.match(readCacheRequest(path));
    if (!hit) return null;
    return await hit.text();
  } catch (e) { return null; }
}
function readCachePutRaw(context, path, bodyText, contentType, ttlSeconds) {
  try {
    var headers = new Headers();
    headers.set("Content-Type", contentType || "text/plain");
    headers.set("Cache-Control", "public, max-age=" + (ttlSeconds || 60));
    var op = caches.default.put(readCacheRequest(path), new Response(bodyText, { headers: headers }));
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
}
function readCacheDelete(context, path) {
  try {
    var op = caches.default.delete(readCacheRequest(path));
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
}

// Channel names become D1 row keys; keep them to a safe, bounded charset.
function archiveSanitizeChannel(name) {
  return archiveChannelKey(archiveCleanChannel(name));
}
function archiveCleanChannel(name) {
  if (typeof name !== "string") return "";
  return name.trim().toLowerCase().replace(/[^\p{L}\p{N}_\-.]/gu, "");
}
function archiveRowName(row) {
  var ev = null;
  try { ev = JSON.parse(row.json); } catch (e) { return ""; }
  if (!ev || !Array.isArray(ev.tags)) return "";
  var tag = function (n) {
    for (var i = 0; i < ev.tags.length; i++) {
      var t = ev.tags[i];
      if (Array.isArray(t) && t[0] === n && typeof t[1] === "string") return t[1];
    }
    return "";
  };
  return archiveCleanChannel(ev.kind === 23333 ? tag("d") : (tag("g") || tag("d")));
}
const POLL_BACKFILL_MAX = 500;

function archiveRowTime(r) {
  if (typeof r.created_at === "number") return r.created_at;
  try { return Number(JSON.parse(r.json).created_at) || 0; } catch (e) { return 0; }
}

function archiveRowsMerged(rows, extra, limit) {
  if (!extra.length) return rows;
  var seen = new Set(rows.map(function (r) { return r.id; }));
  var all = rows.concat(extra.filter(function (r) { return !seen.has(r.id); }))
    .map(function (r) { return { r: r, t: archiveRowTime(r) }; });
  all.sort(function (a, b) { return b.t - a.t; });
  return all.slice(0, limit).map(function (x) { return x.r; });
}

var RX_ROW_CONTENT = /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/;

function archivedBlobRow(row) {
  if (!row || (row.kind !== 20000 && row.kind !== 23333) || typeof row.json !== "string") return false;
  var m = RX_ROW_CONTENT.exec(row.json);
  if (!m) return false;
  var content;
  try { content = JSON.parse('"' + m[1] + '"'); } catch (e) { return false; }
  return isEncryptedBlobContent(content);
}

function archivedBridgeRow(row) {
  return !!row && isBridgeBlockedFrame(row.json);
}

async function spamAwareActivityRows(db, innerWhere, binds, limit, flagged) {
  var lim = limit ? (" LIMIT " + limit) : "";
  var cut = activityFlaggedClause(flagged);
  var where = innerWhere + cut.sql + " AND json NOT LIKE '%\"content\":\"[react:%]\"%'";
  var allBinds = binds.concat(cut.binds);
  var spamSql = "SELECT channel, age, COUNT(*) AS c, MAX(mx) AS mx FROM (" +
    "SELECT channel, CAST((? - created_at) / 3600 AS INTEGER) AS age, created_at AS mx, " +
    "COUNT(*) OVER (PARTITION BY pubkey) AS pk FROM events WHERE " + where + ") " +
    "WHERE pk >= 2 GROUP BY channel, age" + lim;
  try {
    return (await db.prepare(spamSql).bind(...allBinds).all()).results || [];
  } catch (e) {
    var plainSql = "SELECT channel, CAST((? - created_at) / 3600 AS INTEGER) AS age, " +
      "COUNT(*) AS c, MAX(created_at) AS mx FROM events WHERE " + where +
      " GROUP BY channel, age" + lim;
    try {
      return (await db.prepare(plainSql).bind(...allBinds).all()).results || [];
    } catch (e2) { return []; }
  }
}

function activityFlaggedClause(flagged) {
  var f = flagged || {};
  var pubkeys = Array.isArray(f.pubkeys) ? f.pubkeys.filter(function (v) { return typeof v === "string" && v; }) : [];
  var ids = Array.isArray(f.ids) ? f.ids.filter(function (v) { return typeof v === "string" && v; }) : [];
  var sql = "";
  var binds = [];
  if (pubkeys.length) { sql += " AND pubkey NOT IN (SELECT value FROM json_each(?))"; binds.push(JSON.stringify(pubkeys)); }
  if (ids.length) { sql += " AND id NOT IN (SELECT value FROM json_each(?))"; binds.push(JSON.stringify(ids)); }
  return { sql: sql, binds: binds };
}

async function activityFlagged(env) {
  var pubkeys = new Set();
  var ids = new Set();
  try {
    var set = await filterSet(env);
    set.p.forEach(function (_, pk) { pubkeys.add(pk); });
    set.e.forEach(function (_, id) { ids.add(id); });
  } catch (e) { }
  try {
    var senders = await hiddenSenders(env, Date.now() - 24 * 3600 * 1000);
    senders.forEach(function (pk) { pubkeys.add(pk); });
  } catch (e) { }
  return { pubkeys: Array.from(pubkeys), ids: Array.from(ids) };
}

function buildActivityResult(rows) {
  var activity = {};
  var last = {};
  (rows || []).forEach(function (r) {
    if (r.mx && r.mx > (last[r.channel] || 0)) last[r.channel] = r.mx;
    var ageH = r.age;
    if (ageH < 0 || ageH >= 24) return;
    var b = activity[r.channel];
    if (!b) { b = new Array(24).fill(0); activity[r.channel] = b; }
    b[ageH] = r.c || 0;
  });
  return { activity: activity, last: last };
}

async function topChannelActivityRows(db, kind, now, minTs, channelLimit, flagged) {
  var rows = (await spamAwareActivityRows(db, "kind = ? AND created_at >= ?", [now, kind, minTs], 0, flagged))
    .filter(function (r) { return String(r.channel).indexOf(":") < 0; });
  var totals = new Map();
  rows.forEach(function (r) { totals.set(r.channel, (totals.get(r.channel) || 0) + (Number(r.c) || 0)); });
  var keep = new Set(Array.from(totals.keys()).sort(function (a, b) {
    var d = totals.get(b) - totals.get(a);
    if (d) return d;
    return a < b ? -1 : (a > b ? 1 : 0);
  }).slice(0, channelLimit));
  return rows.filter(function (r) { return keep.has(r.channel); });
}

var ACTIVITY_SNAPSHOT_TTL = 300;
var ACTIVITY_SNAPSHOT_LEASE = 120;
var activitySnapshotReady = false;

async function activitySnapshotTable(db) {
  if (activitySnapshotReady) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS activity_snapshot (key TEXT PRIMARY KEY, body TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL DEFAULT 0, lease INTEGER NOT NULL DEFAULT 0)").run();
  activitySnapshotReady = true;
}

async function activitySnapshot(context, env, key, compute) {
  var db = env && env.DB_CHANNELS;
  if (!db || typeof db.prepare !== "function") return await compute();
  var now = Math.floor(Date.now() / 1000);
  var parse = function (row) {
    if (!row || !row.body) return null;
    try { return { at: Number(row.at) || 0, value: JSON.parse(row.body) }; } catch (e) { return null; }
  };
  var held = null;
  try { held = parse(await replica(db).prepare("SELECT body, at FROM activity_snapshot WHERE key = ?").bind(key).first()); } catch (e) { held = null; }
  if (held && now - held.at < ACTIVITY_SNAPSHOT_TTL) return held.value;
  var won = false;
  try {
    await activitySnapshotTable(db);
    var res = await db.prepare("INSERT INTO activity_snapshot (key, lease) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET lease = excluded.lease " +
      "WHERE activity_snapshot.lease < ? AND activity_snapshot.at <= ?").bind(key, now + ACTIVITY_SNAPSHOT_LEASE, now, now - ACTIVITY_SNAPSHOT_TTL).run();
    won = !!(res && res.meta && res.meta.changes > 0);
  } catch (e) { won = !held; }
  if (!won) {
    if (held) return held.value;
    try {
      var primary = parse(await db.prepare("SELECT body, at FROM activity_snapshot WHERE key = ?").bind(key).first());
      if (primary) return primary.value;
    } catch (e) { }
  }
  var refresh = async function () {
    var value = await compute();
    var body = JSON.stringify(value);
    try {
      if (body.length <= 1800000) await db.prepare("UPDATE activity_snapshot SET body = ?, at = ?, lease = 0 WHERE key = ?").bind(body, Math.floor(Date.now() / 1000), key).run();
      else await db.prepare("UPDATE activity_snapshot SET lease = 0 WHERE key = ?").bind(key).run();
    } catch (e) { }
    return value;
  };
  if (held && context && typeof context.waitUntil === "function") {
    context.waitUntil(refresh().catch(function () { }));
    return held.value;
  }
  return await refresh();
}

// Storable only if it is a valid kind 1059/1060 event addressed to that user via a `p` tag.
function pmIsValidWrapForUser(ev, pubkey, kept) {
  try {
    if (!ev || typeof ev !== "object") return false;
    if (ev.kind !== 1059 && ev.kind !== 1060) return false;
    if (typeof ev.id !== "string" || typeof ev.sig !== "string" || typeof ev.pubkey !== "string") return false;
    if (typeof ev.content !== "string" || !Array.isArray(ev.tags)) return false;
    if (ev.tags.some(function (t) { return Array.isArray(t) && (t[0] === "d" || (!kept && t[0] === "o")); })) return false;
    var addressed = ev.tags.some(function (t) {
      return Array.isArray(t) && t[0] === "p" && typeof t[1] === "string" && t[1].toLowerCase() === pubkey;
    });
    if (!addressed) return false;
    if (getEventHash(ev) !== ev.id) return false;
    return schnorr.verify(ev.sig, ev.id, ev.pubkey);
  } catch (e) { return false; }
}

function pmKeptKey(pubkey) { return "a:" + pubkey; }

function pmWrapRecipient(ev) {
  if (!ev || !Array.isArray(ev.tags)) return null;
  var p = ev.tags.find(function (t) {
    return Array.isArray(t) && t[0] === "p" && typeof t[1] === "string" && /^[0-9a-f]{64}$/i.test(t[1]);
  });
  return p ? p[1].toLowerCase() : null;
}

var PM_PUT_SQL = "INSERT OR IGNORE INTO pm (pubkey, id, created_at, event, stored_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (SELECT 1 FROM pm WHERE pubkey = ?6 AND id = ?2)";

var PM_CURSOR_RE = /^\d{1,16}(:[0-9a-f]{64})?$/;
var PM_CURSOR_EXPOSE = "X-Has-More, X-Cursor, X-Cursor-Head";

function pmCursorParse(after) {
  if (typeof after !== "string" || !PM_CURSOR_RE.test(after)) return null;
  var at = after.indexOf(":");
  var s = Number(at < 0 ? after : after.slice(0, at));
  if (!Number.isSafeInteger(s)) return null;
  return { s: s, id: at < 0 ? "" : after.slice(at + 1), raw: after };
}

function pmNdjson(rows, headers) {
  var enc = new TextEncoder();
  var stream = new ReadableStream({
    start(controller) {
      for (var j = 0; j < rows.length; j++) controller.enqueue(enc.encode(rows[j].event + "\n"));
      try { controller.close(); } catch (_) { }
    }
  });
  return new Response(stream, {
    status: 200,
    headers: Object.assign({ "Content-Type": "application/x-ndjson" }, headers, { "Access-Control-Expose-Headers": PM_CURSOR_EXPOSE }, CLIENT_CORS_HEADERS)
  });
}

var PM_IN_MAX = 95;

function pmKeyGroups(pks) {
  var out = [];
  for (var i = 0; i < pks.length; i += PM_IN_MAX) out.push(pks.slice(i, i + PM_IN_MAX));
  return out;
}

async function pmCursorHead(db, pks) {
  var best = 0;
  try {
    var groups = pmKeyGroups(pks);
    for (var g = 0; g < groups.length; g++) {
      var ph = groups[g].map(function () { return "?"; }).join(",");
      var row = await db.prepare("SELECT MAX(stored_at) AS m FROM pm WHERE pubkey IN (" + ph + ")").bind(...groups[g]).first();
      var m = row && Number(row.m);
      if (Number.isFinite(m) && m > best) best = m;
    }
  } catch (e) { return null; }
  var now = Date.now();
  return String(best > now ? best : now);
}

async function pmCursorResponse(db, pks, cursor, rawLimit, exact) {
  var limit = Number(rawLimit);
  if (!Number.isFinite(limit) || limit <= 0) limit = 200;
  if (limit > 1000) limit = 1000;
  limit = Math.floor(limit);
  var rows = [];
  var failed = false;
  if (pks.length) {
    var groups = pmKeyGroups(pks);
    try {
      for (var g = 0; g < groups.length; g++) {
        var part;
        if (groups[g].length === 1 || exact) {
          var arms = groups[g].map(function () { return "SELECT id, event, stored_at FROM pm WHERE pubkey = ? AND stored_at = ? AND id > ? UNION ALL SELECT id, event, stored_at FROM pm WHERE pubkey = ? AND stored_at > ?"; });
          var armBinds = groups[g].reduce(function (a, k) { return a.concat([k, cursor.s, cursor.id, k, cursor.s]); }, []);
          part = (await replica(db).prepare(
            arms.join(" UNION ALL ") + " ORDER BY stored_at ASC, id ASC LIMIT ?"
          ).bind(...armBinds, limit).all()).results || [];
        } else {
          var ph = groups[g].map(function () { return "?"; }).join(",");
          part = (await replica(db).prepare(
            "SELECT id, event, stored_at FROM pm WHERE pubkey IN (" + ph + ") AND stored_at >= ? AND (stored_at > ? OR (stored_at = ? AND id > ?)) ORDER BY stored_at ASC, id ASC LIMIT ?"
          ).bind(...groups[g], cursor.s, cursor.s, cursor.s, cursor.id, limit).all()).results || [];
        }
        rows = rows.concat(part);
      }
      if (groups.length > 1) {
        rows.sort(function (a, b) { return (a.stored_at - b.stored_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
        rows = rows.slice(0, limit);
      }
    } catch (e) { rows = []; failed = true; }
  }
  var last = rows.length ? rows[rows.length - 1] : null;
  var more = rows.length >= limit;
  var next = last ? String(last.stored_at) + ":" + last.id : cursor.raw;
  var now = Date.now();
  if (!more && !failed && now > (last ? Number(last.stored_at) : cursor.s)) next = String(now);
  return pmNdjson(rows, {
    "X-Cursor": next,
    "X-Has-More": more ? "1" : "0"
  });
}

// Store-and-forward: keyed by the wrap's `p`-tag recipient, not the sender.
async function pmDeposit(context, body, json, userPubkey) {
  var env = context.env;
  var depEvents = Array.isArray(body.events) ? body.events.slice(0, 100)
    : (body.event ? [body.event] : []);
  if (userPubkey && pubkeyHit(await filterSet(env), userPubkey)) return json({ ok: true, added: depEvents.length });
  var depUnits = Math.max(1, depEvents.length);
  var depBuckets = [{ bucket: "pm-deposit-ip", who: requestIp(context), units: depUnits, limit: PM_DEPOSIT_IP_RATE, windowMs: STORAGE_RATE_WINDOW_MS }];
  if (userPubkey) depBuckets.unshift({ bucket: "pm-deposit", who: userPubkey, units: depUnits, limit: PM_DEPOSIT_RATE, windowMs: STORAGE_RATE_WINDOW_MS });
  var depGate = await cacheRateTakeAll(depBuckets);
  if (!depGate.ok) {
    var depRetry = Math.max(1, Math.ceil(depGate.retryAfterMs / 1000));
    return new Response(JSON.stringify({ error: "Too many messages deposited. Try again in a minute.", retryAfter: depRetry }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": String(depRetry), ...CLIENT_CORS_HEADERS }
    });
  }
  var depNow = Date.now();
  var depCeil = Math.floor(depNow / 1000);
  var depStmt = env.DB_PM.prepare(PM_PUT_SQL);
  var depBatch = [];
  for (var di = 0; di < depEvents.length; di++) {
    var dev = depEvents[di];
    var recipient = pmWrapRecipient(dev);
    if (!recipient || recipient === userPubkey) continue;
    if (JSON.stringify(dev).length > PM_EVENT_MAX) continue;
    if (!pmIsValidWrapForUser(dev, recipient)) continue;
    depBatch.push(depStmt.bind(recipient, dev.id, Math.min(Number(dev.created_at) || 0, depCeil), JSON.stringify(dev), depNow, pmKeptKey(recipient)));
  }
  var depAdded = 0;
  if (depBatch.length) {
    var depRes = await env.DB_PM.batch(depBatch);
    depRes.forEach(function (r) { depAdded += (r.meta && r.meta.changes) || 0; });
  }
  return json({ ok: true, added: depAdded });
}

async function handlePmAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (body.action === "pm-cover") return json({ ok: true, added: 1 });
  if (!hasD1(env.DB_PM)) return json({ error: "PM storage is not configured (missing DB_PM binding)." }, 503);

  // Public, unauthenticated: wraps are public-by-recipient on relays and payloads stay encrypted.
  if (body.action === "pm-get" && Array.isArray(body.pubkeys)) {
    var inboxPks = [];
    var seenInbox = {};
    for (var ipi = 0; ipi < body.pubkeys.length && inboxPks.length < 200; ipi++) {
      var ipk = body.pubkeys[ipi];
      if (typeof ipk === "string" && /^[0-9a-f]{64}$/i.test(ipk)) {
        var lipk = ipk.toLowerCase();
        if (!seenInbox[lipk]) { seenInbox[lipk] = 1; inboxPks.push(lipk); }
      }
    }
    var inboxCursor = pmCursorParse(body.after);
    if (inboxCursor) return pmCursorResponse(env.DB_PM, inboxPks, inboxCursor, body.limit);
    var inboxSince = Number(body.since) || 0;
    var inboxLimit = Number(body.limit);
    if (!Number.isFinite(inboxLimit) || inboxLimit <= 0) inboxLimit = 1000;
    if (inboxLimit > 1000) inboxLimit = 1000;
    var inboxRows = [];
    var inboxDb = replica(env.DB_PM);
    var inboxHead = await pmCursorHead(inboxDb, inboxPks);
    if (inboxPks.length) {
      var inboxAsc = body.asc === true;
      var inboxGroups = pmKeyGroups(inboxPks);
      try {
        for (var ig = 0; ig < inboxGroups.length; ig++) {
          var inboxPh = inboxGroups[ig].map(function () { return "?"; }).join(",");
          var inboxPart = (await inboxDb.prepare(
            "SELECT event" + (inboxGroups.length > 1 ? ", created_at" : "") + " FROM pm WHERE pubkey IN (" + inboxPh + ") AND created_at >= ? ORDER BY created_at " + (inboxAsc ? "ASC" : "DESC") + " LIMIT ?"
          ).bind(...inboxGroups[ig], inboxSince, inboxLimit).all()).results || [];
          inboxRows = inboxRows.concat(inboxPart);
        }
        if (inboxGroups.length > 1) {
          inboxRows.sort(function (a, b) { return inboxAsc ? (a.created_at - b.created_at) : (b.created_at - a.created_at); });
          inboxRows = inboxRows.slice(0, inboxLimit);
        }
      } catch (e) { inboxRows = []; inboxHead = null; }
    }
    var inboxHeaders = { "X-Has-More": inboxRows.length >= inboxLimit ? "1" : "0" };
    if (inboxHead !== null) inboxHeaders["X-Cursor-Head"] = inboxHead;
    return pmNdjson(inboxRows, inboxHeaders);
  }

  if (body.action === "pm-deposit" && !body.pubkey) return pmDeposit(context, body, json, "");

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);
  if (body.action === "pm-deposit") return pmDeposit(context, body, json, userPubkey);

  // The (pubkey, id) primary key makes re-uploads no-ops via INSERT OR IGNORE.
  if (body.action === "pm-put") {
    var putGone = await deletionRefusal(env, userPubkey, body.loginAt);
    if (putGone) return putGone;
    var events = Array.isArray(body.events) ? body.events.slice(0, 100)
      : (body.event ? [body.event] : []);
    var now = Date.now();
    var stmt = env.DB_PM.prepare(PM_PUT_SQL);
    var batch = [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (!pmIsValidWrapForUser(ev, userPubkey)) continue;
      if (JSON.stringify(ev).length > PM_EVENT_MAX) continue;
      batch.push(stmt.bind(userPubkey, ev.id, ev.created_at || 0, JSON.stringify(ev), now, pmKeptKey(userPubkey)));
    }
    var added = 0;
    if (batch.length) {
      var res = await env.DB_PM.batch(batch);
      res.forEach(function (r) { added += (r.meta && r.meta.changes) || 0; });
    }
    return json({ ok: true, added: added });
  }

  if (body.action === "pm-keep") {
    var keepGone = await deletionRefusal(env, userPubkey, body.loginAt);
    if (keepGone) return keepGone;
    var keepItems = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    var keepAs = pmKeptKey(userPubkey);
    var keepNow = Date.now();
    var keepIns = env.DB_PM.prepare("INSERT OR IGNORE INTO pm (pubkey, id, created_at, event, stored_at) VALUES (?1, ?2, ?3, ?4, COALESCE((SELECT stored_at FROM pm WHERE pubkey = ?5 AND id = ?2), ?6))");
    var keepDel = env.DB_PM.prepare("DELETE FROM pm WHERE pubkey = ? AND id = ?");
    var keepBatch = [];
    var kept = 0;
    for (var ki = 0; ki < keepItems.length; ki++) {
      var keepId = keepItems[ki] && keepItems[ki].id;
      var keepEv = keepItems[ki] && keepItems[ki].event;
      if (typeof keepId !== "string" || !/^[0-9a-f]{64}$/.test(keepId)) continue;
      if (pmWrapRecipient(keepEv) !== userPubkey || !pmIsValidWrapForUser(keepEv, userPubkey, true)) continue;
      var keepJson = JSON.stringify(keepEv);
      if (keepJson.length > PM_EVENT_MAX) continue;
      keepBatch.push(keepIns.bind(keepAs, keepId, Number(keepEv.created_at) || 0, keepJson, userPubkey, keepNow));
      keepBatch.push(keepDel.bind(userPubkey, keepId));
      kept++;
    }
    if (keepBatch.length) await env.DB_PM.batch(keepBatch);
    return json({ ok: true, kept: kept });
  }

  if (body.action === "pm-forget") {
    var forgetBefore = Math.min(Math.floor(Number(body.before)) || 0, Math.floor(Date.now() / 1000));
    var forgetN = 0;
    var forgetKept = await env.DB_PM.prepare("DELETE FROM pm WHERE pubkey = ? AND id IN (SELECT id FROM pm WHERE pubkey = ? LIMIT 2000)").bind(pmKeptKey(userPubkey), pmKeptKey(userPubkey)).run();
    forgetN += (forgetKept && forgetKept.meta && forgetKept.meta.changes) || 0;
    var forgetMore = forgetN >= 2000;
    if (forgetBefore > 0) {
      var forgetOld = await env.DB_PM.prepare("DELETE FROM pm WHERE pubkey = ? AND id IN (SELECT id FROM pm WHERE pubkey = ? AND created_at < ? LIMIT 2000)").bind(userPubkey, userPubkey, forgetBefore).run();
      var forgetOldN = (forgetOld && forgetOld.meta && forgetOld.meta.changes) || 0;
      forgetN += forgetOldN;
      if (forgetOldN >= 2000) forgetMore = true;
    }
    return json({ ok: true, removed: forgetN, more: forgetMore });
  }

  if (body.action === "pm-get") {
    var ownCursor = pmCursorParse(body.after);
    if (ownCursor) return pmCursorResponse(env.DB_PM, [userPubkey, pmKeptKey(userPubkey)], ownCursor, body.limit, true);
    var since = Number(body.since) || 0;
    var before = Number(body.before) || 0;
    var limit = Number(body.limit);
    if (!Number.isFinite(limit) || limit <= 0) limit = 1000;
    if (limit > 1000) limit = 1000;
    var ownAsc = body.asc === true;
    var sql = "SELECT event, created_at FROM pm WHERE pubkey = ? AND created_at >= ?" + (before ? " AND created_at < ?" : "") + " ORDER BY created_at " + (ownAsc ? "ASC" : "DESC") + " LIMIT ?";
    var ownDb = replica(env.DB_PM);
    var ownHead = before ? null : await pmCursorHead(ownDb, [userPubkey, pmKeptKey(userPubkey)]);
    var rows = [];
    try {
      var ownParts = await Promise.all([userPubkey, pmKeptKey(userPubkey)].map(function (who) {
        return ownDb.prepare(sql).bind(...(before ? [who, since, before, limit] : [who, since, limit])).all();
      }));
      rows = ownParts[0].results || [];
      if ((ownParts[1].results || []).length) {
        rows = rows.concat(ownParts[1].results);
        rows.sort(function (x, y) { return ownAsc ? (x.created_at - y.created_at) : (y.created_at - x.created_at); });
        rows = rows.slice(0, limit);
      }
    } catch (e) { rows = []; ownHead = null; }
    var ownHeaders = { "X-Has-More": rows.length >= limit ? "1" : "0" };
    if (ownHead !== null) ownHeaders["X-Cursor-Head"] = ownHead;
    return pmNdjson(rows, ownHeaders);
  }

  // Rows live under the authenticated user's pubkey, so ownership is implicit.
  if (body.action === "pm-delete") {
    var delIds = Array.isArray(body.ids) ? body.ids.slice(0, 200) : [];
    var clean = [];
    for (var k = 0; k < delIds.length; k++) {
      var did = delIds[k];
      if (typeof did === "string" && /^[0-9a-f]{64}$/i.test(did)) clean.push(did.toLowerCase());
    }
    var removed = 0;
    if (clean.length) {
      var idsJson = JSON.stringify(clean);
      try {
        var dr = await env.DB_PM.prepare("DELETE FROM pm WHERE pubkey = ? AND id IN (SELECT value FROM json_each(?))").bind(userPubkey, idsJson).run();
        removed = (dr.meta && dr.meta.changes) || 0;
        var dk = await env.DB_PM.prepare("DELETE FROM pm WHERE pubkey = ? AND id IN (SELECT value FROM json_each(?))").bind(pmKeptKey(userPubkey), idsJson).run();
        removed += (dk.meta && dk.meta.changes) || 0;
      } catch (e) { }
    }
    return json({ ok: true, removed: removed });
  }

  return json({ error: "Unknown action" }, 400);
}

async function handleChannelAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!hasD1(env.DB_CHANNELS)) return json({ error: "Channel storage is not configured (missing DB_CHANNELS binding)." }, 503);

  if (body.action === "event-get") {
    var wantIds = [];
    var seenId = {};
    var rawIds = Array.isArray(body.ids) ? body.ids : [body.id];
    for (var ii = 0; ii < rawIds.length && wantIds.length < 20; ii++) {
      var wid = rawIds[ii];
      if (typeof wid === "string" && /^[0-9a-f]{64}$/.test(wid) && !seenId[wid]) {
        seenId[wid] = 1;
        wantIds.push(wid);
      }
    }
    if (!wantIds.length) return json({ error: "Invalid id." }, 400);
    var idHoles = wantIds.map(function () { return "?"; }).join(",");
    var idRows = await env.DB_CHANNELS
      .prepare("SELECT id, channel, kind, pubkey, created_at, json, stored_at FROM events WHERE id IN (" + idHoles + ")")
      .bind(...wantIds).all().catch(function () { return null; });
    var outEvents = [];
    var idList = (idRows && idRows.results) || [];
    var gateE = await filterSet(env);
    var hiddenE = await hiddenAmong(env, [], 0, idList.map(function (r) { return r.id; }));
    if (!hiddenE.ok) return json({ error: "Spam check unavailable. Try again shortly." }, 503);
    var badgeE = await badgeGateMode(env);
    var engineE = badgeE !== "off" ? spamEngine(env, null) : null;
    for (var ri = 0; ri < idList.length; ri++) {
      var row = idList[ri];
      if (archivedBlobRow(row) || archivedBridgeRow(row)) continue;
      if (rowHit(gateE, row)) continue;
      if (hiddenE.hidden.has(row.id)) continue;
      if (engineE && archivedBadgeRefused(env, row, badgeE, engineE)) continue;
      var parsed = null;
      try { parsed = JSON.parse(row.json); } catch (e) { parsed = null; }
      if (!parsed || parsed.id !== row.id) continue;
      parsed.stored_at = Number(row.stored_at) || 0;
      parsed.archived_channel = row.channel;
      outEvents.push(parsed);
    }
    return json({ events: outEvents });
  }

  if (body.action === "channel-edits") {
    var editId = typeof body.id === "string" ? body.id : "";
    if (!/^[0-9a-f]{64}$/.test(editId)) return json({ error: "Invalid id." }, 400);
    if (!(await cacheRateTake("channel-edits", requestIp(context), 1, CHANNEL_EDITS_RATE, STORAGE_RATE_WINDOW_MS))) {
      return json({ error: "Too many requests. Try again in a minute." }, 429);
    }
    var editFloor = Math.floor((Date.now() - CHANNEL_TTL_MS) / 1000);
    var editCeil = Math.floor(Date.now() / 1000) + CHANNEL_FUTURE_SKEW_S;
    var editDb = replica(env.DB_CHANNELS);
    var origRow = await editDb.prepare(
      "SELECT id, channel, kind, pubkey, created_at, json, stored_at FROM events WHERE id = ? AND kind IN (20000, 23333) AND created_at >= ? AND created_at <= ?"
    ).bind(editId, editFloor, editCeil).first().catch(function () { return null; });
    if (!origRow || archivedBlobRow(origRow) || archivedBridgeRow(origRow)) return json({ events: [] });
    var editRows = [];
    try {
      editRows = (await editDb.prepare(
        "SELECT id, channel, kind, pubkey, created_at, json, stored_at FROM events WHERE channel = ? AND pubkey = ? AND kind = ?"
        + " AND created_at >= ? AND created_at <= ? AND instr(json, ?) > 0 ORDER BY created_at ASC LIMIT ?"
      ).bind(origRow.channel, origRow.pubkey, origRow.kind, origRow.created_at, editCeil,
        '["edit","' + editId + '"', CHANNEL_EDITS_MAX).all()).results || [];
    } catch (e) { editRows = []; }
    var editAll = [origRow].concat(editRows.filter(function (r) { return r.id !== origRow.id && !archivedBlobRow(r) && !archivedBridgeRow(r); }));
    var gateX = await filterSet(env);
    if (gateX.n) editAll = editAll.filter(function (r) { return !rowHit(gateX, r); });
    var hiddenX = await hiddenAmong(env, [origRow.channel], editFloor * 1000 - HIDDEN_LOOKBACK_MS, editAll.map(function (r) { return r.id; }));
    if (!hiddenX.ok) return json({ error: "Spam check unavailable. Try again shortly." }, 503);
    if (hiddenX.hidden.size) editAll = editAll.filter(function (r) { return !hiddenX.hidden.has(r.id); });
    var badgeX = await badgeGateMode(env);
    if (badgeX !== "off") {
      var engineX = spamEngine(env, null);
      editAll = editAll.filter(function (r) { return !archivedBadgeRefused(env, r, badgeX, engineX); });
    }
    var editEvents = [];
    for (var xi = 0; xi < editAll.length; xi++) {
      var xev = null;
      try { xev = JSON.parse(editAll[xi].json); } catch (e) { xev = null; }
      if (xev && xev.id === editAll[xi].id) editEvents.push(xev);
    }
    return json({ events: editEvents });
  }

  // Public, unauthenticated; the origin gate already limits this to Nymchat clients.
  if (body.action === "channel-get") {
    var reqChannels = [];
    var legacyKeys = [];
    var legacyNames = new Set();
    var noteLegacy = function (clean) {
      var lk = legacyArchiveChannelKey(clean);
      if (!lk) return;
      legacyNames.add(clean);
      if (legacyKeys.indexOf(lk) < 0) legacyKeys.push(lk);
    };
    if (Array.isArray(body.channels)) {
      var seenC = {};
      for (var ci = 0; ci < body.channels.length && reqChannels.length < 50; ci++) {
        var cleanC = archiveCleanChannel(body.channels[ci]);
        var cn = archiveChannelKey(cleanC);
        if (cn && !seenC[cn]) { seenC[cn] = 1; reqChannels.push(cn); noteLegacy(cleanC); }
      }
    } else {
      var cleanS = archiveCleanChannel(body.channel);
      var single = archiveChannelKey(cleanS);
      if (single) { reqChannels.push(single); noteLegacy(cleanS); }
    }
    if (!reqChannels.length) return json({ error: "Invalid channel." }, 400);
    var isSingle = reqChannels.length === 1;
    // Author filter, needed for nym-pq lookups since the newest-500 window may not include the author.
    var reqAuthors = [];
    if (Array.isArray(body.authors)) {
      var seenA = {};
      for (var ai = 0; ai < body.authors.length && reqAuthors.length < 50; ai++) {
        var au = body.authors[ai];
        if (typeof au === "string" && /^[0-9a-f]{64}$/.test(au) && !seenA[au]) {
          seenA[au] = 1; reqAuthors.push(au);
        }
      }
      if (!reqAuthors.length) return json({ error: "Invalid authors." }, 400);
    }
    // nym-pq announcements live seven days but republish daily, so the one-day floor would hide offline users.
    var ttlMs = (isSingle && reqChannels[0] === "nym-pq")
      ? 7 * 24 * 60 * 60 * 1000 : CHANNEL_TTL_MS;
    var minTsSec = Math.floor((Date.now() - ttlMs) / 1000);
    var since = Number(body.since) || 0;
    var floorSec = since > minTsSec ? since : minTsSec;
    var ndjsonHeaders = { "Content-Type": "application/x-ndjson", ...CLIENT_CORS_HEADERS };
    // Cache only the unfiltered case; the key is the channel alone.
    if (isSingle && !since && !reqAuthors.length) {
      var cachedBody = await readCacheGetRaw("/channel/" + reqChannels[0]);
      if (cachedBody !== null) {
        return new Response(cachedBody, { status: 200, headers: ndjsonHeaders });
      }
    }
    var rows = [];
    var archiveFailed = false;
    try {
      var cph = reqChannels.map(function () { return "?"; }).join(",");
      var authorClause = reqAuthors.length
        ? " AND pubkey IN (" + reqAuthors.map(function () { return "?"; }).join(",") + ")"
        : "";
      rows = (await replica(env.DB_CHANNELS).prepare(
        "SELECT id, kind, pubkey, json, stored_at FROM events WHERE channel IN (" + cph + ")"
        + authorClause + " AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?"
      ).bind(...reqChannels, ...reqAuthors, floorSec, Math.floor(Date.now() / 1000) + CHANNEL_FUTURE_SKEW_S, isSingle ? 500 : 1500).all()).results || [];
    } catch (e) { rows = []; archiveFailed = true; }
    var legacyIds = new Set();
    if (legacyKeys.length) {
      try {
        var legacyRows = (await replica(env.DB_CHANNELS).prepare(
          "SELECT id, kind, pubkey, json, stored_at, created_at FROM events WHERE channel IN (" + legacyKeys.map(function () { return "?"; }).join(",") + ")"
          + authorClause + " AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?"
        ).bind(...legacyKeys, ...reqAuthors, floorSec, Math.floor(Date.now() / 1000) + CHANNEL_FUTURE_SKEW_S, isSingle ? 500 : 1500).all()).results || [];
        var legacyOwn = legacyRows.filter(function (r) { return legacyNames.has(archiveRowName(r)); });
        for (var li = 0; li < legacyOwn.length; li++) legacyIds.add(legacyOwn[li].id);
        rows = archiveRowsMerged(rows, legacyOwn, isSingle ? 500 : 1500);
      } catch (e) { archiveFailed = true; }
    }
    if (rows.length >= (isSingle ? 500 : 1500) && !reqAuthors.length) {
      var pollKeys = reqChannels.filter(function (k) { return k !== "nym-vouches" && k !== "nym-pq"; });
      if (pollKeys.length) {
        try {
          var pollRows = (await replica(env.DB_CHANNELS).prepare(
            "SELECT id, kind, pubkey, json, stored_at FROM events WHERE channel IN (" + pollKeys.map(function () { return "?"; }).join(",") + ")"
            + " AND kind = 30078 AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT " + POLL_BACKFILL_MAX
          ).bind(...pollKeys, floorSec, archiveRowTime(rows[rows.length - 1])).all()).results || [];
          var heldIds = new Set(rows.map(function (r) { return r.id; }));
          rows = rows.concat(pollRows.filter(function (r) { return !heldIds.has(r.id); }));
        } catch (e) { archiveFailed = true; }
      }
    }
    rows = rows.filter(function (r) { return !archivedBlobRow(r) && !archivedBridgeRow(r); });
    var gateC = await filterSet(env);
    if (gateC.n) rows = rows.filter(function (r) { return !rowHit(gateC, r); });
    var hiddenFrom = floorSec * 1000 - HIDDEN_LOOKBACK_MS;
    var hiddenRowIds = rows.map(function (r) { return r.id; });
    var hiddenCheck;
    if (new Set(reqChannels.concat(legacyKeys)).size <= 50) {
      hiddenCheck = await hiddenAmong(env, legacyKeys.length ? reqChannels.concat(legacyKeys) : reqChannels, hiddenFrom, hiddenRowIds);
    } else {
      var hiddenNew = await hiddenAmong(env, reqChannels, hiddenFrom, hiddenRowIds);
      var hiddenLegacy = await hiddenAmong(env, legacyKeys, hiddenFrom, hiddenRowIds.filter(function (id) { return legacyIds.has(id); }));
      hiddenCheck = { ok: hiddenNew.ok && hiddenLegacy.ok, hidden: new Set([...hiddenNew.hidden, ...hiddenLegacy.hidden]) };
    }
    if (!hiddenCheck.ok) return json({ error: "Spam check unavailable. Try again shortly." }, 503);
    var hiddenIds = hiddenCheck.hidden;
    if (hiddenIds.size) {
      var leaked = [];
      rows = rows.filter(function (r) {
        if (hiddenIds.has(r.id)) { leaked.push(r.id); return false; }
        return true;
      });
      if (leaked.length) purgeHiddenRows(context, env, leaked);
    }
    var badgeMode = await badgeGateMode(env);
    if (badgeMode !== "off") {
      var badgeEngine = spamEngine(env, null);
      rows = rows.filter(function (r) { return !archivedBadgeRefused(env, r, badgeMode, badgeEngine); });
    }
    var zapRows = [];
    if (rows.length) {
      var targetIds = rows.filter(function (r) {
        return (r.kind === 20000 || r.kind === 23333) && typeof r.id === "string";
      }).map(function (r) { return r.id; });
      if (targetIds.length) {
        try {
          zapRows = (await replica(env.DB_CHANNELS).prepare(
            "SELECT id, json, stored_at FROM zaps WHERE target_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 1000"
          ).bind(JSON.stringify(targetIds)).all()).results || [];
        } catch (e) { zapRows = []; }
      }
    }
    if (since > 0) {
      try {
        var zcph = reqChannels.map(function () { return "?"; }).join(",");
        var zAuthorClause = reqAuthors.length
          ? " AND pubkey IN (" + reqAuthors.map(function () { return "?"; }).join(",") + ")"
          : "";
        var zDb = replica(env.DB_CHANNELS);
        var zCeil = Math.floor(Date.now() / 1000) + CHANNEL_FUTURE_SKEW_S;
        var zFull = true;
        var zByStored = false;
        var zTargets = null;
        var zProbe = (await zDb.prepare(
          "SELECT id FROM events WHERE channel IN (" + zcph + ")" + zAuthorClause
          + " AND kind IN (20000, 23333) AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT " + (CATCHUP_ZAP_WALK + 1)
        ).bind(...reqChannels, ...reqAuthors, minTsSec, zCeil).all()).results || [];
        if (zProbe.length <= CATCHUP_ZAP_WALK) {
          zTargets = zProbe.map(function (r) { return r.id; });
          zFull = false;
        }
        if (zTargets === null && since >= minTsSec - CHANNEL_FUTURE_SKEW_S && await zapsStoredIndexed(env.DB_CHANNELS, zDb)) {
          var zWalk = await zDb.prepare(
            "SELECT COUNT(*) AS walked, COUNT(events.id) AS hits FROM (SELECT target_id FROM zaps WHERE stored_at >= ? LIMIT " + CATCHUP_ZAP_WALK + ") AS z LEFT JOIN events ON events.id = z.target_id AND events.channel IN (" + zcph + ")"
            + (reqAuthors.length ? " AND events.pubkey IN (" + reqAuthors.map(function () { return "?"; }).join(",") + ")" : "")
            + " AND events.kind IN (20000, 23333) AND events.created_at >= ? AND events.created_at <= ?"
          ).bind(since * 1000, ...reqChannels, ...reqAuthors, minTsSec, zCeil).first();
          var zWalked = zWalk ? Number(zWalk.walked) : CATCHUP_ZAP_WALK;
          if (zWalked < CATCHUP_ZAP_WALK) {
            zByStored = Number(zWalk.hits) > 0;
            zFull = zByStored;
          }
        }
        var sinceZaps = zTargets && zTargets.length ? ((await zDb.prepare(
          "SELECT id, json, stored_at FROM zaps WHERE target_id IN (" + zTargets.map(function () { return "?"; }).join(",") + ") AND stored_at >= ? ORDER BY created_at DESC LIMIT 1000"
        ).bind(...zTargets, since * 1000).all()).results || []) : !zFull ? [] : ((await zDb.prepare(
          "SELECT id, json, stored_at FROM zaps WHERE stored_at >= ? AND " + (zByStored ? "+" : "") + "target_id IN (SELECT id FROM events WHERE channel IN (" + zcph + ")"
          + zAuthorClause + " AND kind IN (20000, 23333) AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT ?) ORDER BY created_at DESC LIMIT 1000"
        ).bind(since * 1000, ...reqChannels, ...reqAuthors, minTsSec, zCeil, isSingle ? 500 : 1500).all()).results || []);
        if (sinceZaps.length) {
          var zapSeen = new Set(zapRows.map(function (z) { return z.id; }));
          for (var sz = 0; sz < sinceZaps.length; sz++) {
            if (!zapSeen.has(sinceZaps[sz].id)) { zapSeen.add(sinceZaps[sz].id); zapRows.push(sinceZaps[sz]); }
          }
        }
      } catch (e) { }
    }
    var encoder = new TextEncoder();
    var cacheBuf = (isSingle && !since && !reqAuthors.length && !archiveFailed) ? [] : null;
    var stream = new ReadableStream({
      start(controller) {
        for (var i = 0; i < rows.length; i++) {
          var evJson = rows[i].json;
          var sa = rows[i].stored_at;
          if (typeof evJson === "string" && typeof sa === "number" && sa > 0 &&
              evJson.charCodeAt(0) === 123 && evJson.charCodeAt(1) !== 125) {
            evJson = '{"stored_at":' + sa + ',' + evJson.slice(1);
          }
          var line = evJson + "\n";
          controller.enqueue(encoder.encode(line));
          if (cacheBuf) cacheBuf.push(line);
        }
        for (var z = 0; z < zapRows.length; z++) {
          var zJson = zapRows[z].json;
          var zsa = zapRows[z].stored_at;
          if (typeof zJson === "string" && typeof zsa === "number" && zsa > 0 &&
              zJson.charCodeAt(0) === 123 && zJson.charCodeAt(1) !== 125) {
            zJson = '{"stored_at":' + zsa + ',' + zJson.slice(1);
          }
          var zline = zJson + "\n";
          controller.enqueue(encoder.encode(zline));
          if (cacheBuf) cacheBuf.push(zline);
        }
        try { controller.close(); } catch (_) { }
        if (cacheBuf) {
          readCachePutRaw(context, "/channel/" + reqChannels[0], cacheBuf.join(""), "application/x-ndjson", CHANNEL_READ_TTL);
        }
      }
    });
    var channelHeaders = archiveFailed
      ? { ...ndjsonHeaders, "X-Nymchat-Archive": "partial", "Access-Control-Expose-Headers": "X-Nymchat-Archive" }
      : ndjsonHeaders;
    return new Response(stream, { status: 200, headers: channelHeaders });
  }

  if (body.action === "channel-latest") {
    var reqLatest = Array.isArray(body.channels) ? body.channels : [];
    var latestKeys = new Map();
    for (var lt = 0; lt < reqLatest.length && latestKeys.size < 200; lt++) {
      if (typeof reqLatest[lt] !== "string") continue;
      var askedL = reqLatest[lt].toLowerCase();
      var cleanL = archiveCleanChannel(reqLatest[lt]);
      var keyL = archiveChannelKey(cleanL);
      if (!keyL || latestKeys.has(askedL)) continue;
      var legacyL = legacyArchiveChannelKey(cleanL);
      latestKeys.set(askedL, legacyL ? [keyL, legacyL] : [keyL]);
    }
    var latest = {};
    var stored = {};
    if (!latestKeys.size) return json({ latest: latest, stored: stored });
    var newestOf = new Map();
    var storedOf = new Map();
    var noteMax = function (map, key, value) { if (value > (map.get(key) || 0)) map.set(key, value); };
    try {
      var latestDb = replica(env.DB_CHANNELS);
      var wantedL = Array.from(new Set(Array.from(latestKeys.values()).flat()));
      var nowL = Date.now();
      var spanL = "FROM events WHERE channel = j.value AND created_at >= ?2 AND created_at <= ?3 ORDER BY created_at DESC LIMIT ";
      ((await latestDb.prepare(
        "SELECT j.value AS channel, (SELECT created_at " + spanL + "1) AS at, "
        + "(SELECT MAX(stored_at) FROM (SELECT stored_at " + spanL + LATEST_STORED_WALK + ")) AS put FROM json_each(?1) AS j"
      ).bind(JSON.stringify(wantedL), Math.floor((nowL - CHANNEL_TTL_MS) / 1000), Math.floor(nowL / 1000) + CHANNEL_FUTURE_SKEW_S).all()).results || [])
        .forEach(function (r) {
          noteMax(newestOf, r.channel, Number(r.at) || 0);
          noteMax(storedOf, r.channel, Number(r.put) || 0);
        });
      if (await zapsStoredIndexed(env.DB_CHANNELS, latestDb)) {
        ((await latestDb.prepare(
          "SELECT events.channel AS channel, MAX(z.stored_at) AS put FROM (SELECT target_id, stored_at FROM zaps ORDER BY stored_at DESC LIMIT " + LATEST_ZAP_WALK + ") AS z JOIN events ON events.id = z.target_id GROUP BY events.channel"
        ).all()).results || [])
          .forEach(function (r) { if (newestOf.has(r.channel)) noteMax(storedOf, r.channel, Number(r.put) || 0); });
      }
    } catch (e) { return json({ error: "Archive unavailable. Try again shortly." }, 503); }
    latestKeys.forEach(function (keys, asked) {
      var most = function (map) { return Math.max.apply(null, keys.map(function (k) { return map.get(k) || 0; })); };
      if (!(most(newestOf) > 0)) return;
      latest[asked] = most(newestOf);
      stored[asked] = most(storedOf);
    });
    return json({ latest: latest, stored: stored });
  }

  if (body.action === "channel-activity") {
    var reqNames = Array.isArray(body.channels) ? body.channels : [];
    var wanted = [];
    var seenNames = new Set();
    for (var ai = 0; ai < reqNames.length && wanted.length < 200; ai++) {
      var anm = archiveSanitizeChannel(reqNames[ai]);
      if (!anm || seenNames.has(anm)) continue;
      seenNames.add(anm);
      wanted.push(anm);
    }
    var activity = {};
    var lastA = {};
    if (wanted.length === 0) return json({ activity: activity, last: lastA });
    var nowSecA = Math.floor(Date.now() / 1000);
    var minTsA = nowSecA - 24 * 3600;
    var misses = [];
    await Promise.all(wanted.map(async function (anm) {
      var cachedA = await readCacheGet("/channel-activity/" + anm);
      if (cachedA && Array.isArray(cachedA.b) && cachedA.b.length === 24) {
        activity[anm] = cachedA.b;
        if (cachedA.l) lastA[anm] = cachedA.l;
      } else misses.push(anm);
    }));
    if (misses.length) {
      // Only channel messages (20000 geohash, 23333 named) count toward activity.
      var innerWhereA = "channel IN (SELECT value FROM json_each(?)) AND kind IN (20000, 23333) AND created_at >= ?";
      var flaggedA = await activityFlagged(env);
      var rowsA = await spamAwareActivityRows(replica(env.DB_CHANNELS), innerWhereA, [nowSecA, JSON.stringify(misses), minTsA], 0, flaggedA);
      var builtA = buildActivityResult(rowsA);
      misses.forEach(function (anm) {
        var b = builtA.activity[anm] || new Array(24).fill(0);
        var l = builtA.last[anm] || 0;
        activity[anm] = b;
        if (l) lastA[anm] = l;
        readCachePut(context, "/channel-activity/" + anm, { b: b, l: l }, CHANNEL_READ_TTL);
      });
    }
    return json({ activity: activity, last: lastA });
  }

  // Returns 24 hourly buckets per channel, same shape as channel-activity.
  if (body.action === "channel-active") {
    var cachedActive = await readCacheGet("/channel-active");
    if (cachedActive && cachedActive.activity && typeof cachedActive.activity === "object") {
      return json({ activity: cachedActive.activity, last: cachedActive.last || {} });
    }
    var snapD = await activitySnapshot(context, env, "channel-active", async function () {
      var nowSecD = Math.floor(Date.now() / 1000);
      var minTsD = nowSecD - 24 * 3600;
      var flaggedD = await activityFlagged(env);
      var rowsD = await topChannelActivityRows(replica(env.DB_CHANNELS), 20000, nowSecD, minTsD, 4000, flaggedD);
      var builtD = buildActivityResult(rowsD);
      return { activity: builtD.activity, last: builtD.last };
    });
    var outD = { activity: (snapD && snapD.activity) || {}, last: (snapD && snapD.last) || {} };
    readCachePut(context, "/channel-active", outD, CHANNEL_READ_TTL);
    return json(outD);
  }

  if (body.action === "channel-active-named") {
    var cachedActiveN = await readCacheGet("/channel-active-named");
    if (cachedActiveN && cachedActiveN.activity && typeof cachedActiveN.activity === "object") {
      return json({ activity: cachedActiveN.activity, last: cachedActiveN.last || {} });
    }
    var snapN = await activitySnapshot(context, env, "channel-active-named", async function () {
      var nowSecN = Math.floor(Date.now() / 1000);
      var minTsN = nowSecN - 24 * 3600;
      var flaggedN = await activityFlagged(env);
      var rowsN = await topChannelActivityRows(replica(env.DB_CHANNELS), 23333, nowSecN, minTsN, 4000, flaggedN);
      var builtN = buildActivityResult(rowsN);
      return { activity: builtN.activity, last: builtN.last };
    });
    var outN = { activity: (snapN && snapN.activity) || {}, last: (snapN && snapN.last) || {} };
    readCachePut(context, "/channel-active-named", outN, CHANNEL_READ_TTL);
    return json(outN);
  }

  // NIP-09: delete only when the archived event's author matches the deletion's signer.
  if (body.action === "channel-delete") {
    var clean2 = archiveCleanChannel(body.channel);
    var name2 = archiveChannelKey(clean2);
    var legacy2 = legacyArchiveChannelKey(clean2);
    var del = body.deletionEvent;
    if (!name2) return json({ error: "Invalid channel." }, 400);
    if (!del || del.kind !== 5 || typeof del.id !== "string" || typeof del.sig !== "string"
      || typeof del.pubkey !== "string" || !Array.isArray(del.tags)) {
      return json({ error: "Invalid deletion event." }, 400);
    }
    try {
      if (getEventHash(del) !== del.id || !schnorr.verify(del.sig, del.id, del.pubkey)) {
        return json({ error: "Deletion event failed verification." }, 400);
      }
    } catch (e) { return json({ error: "Deletion event failed verification." }, 400); }
    var targets = del.tags.filter(function (t) { return Array.isArray(t) && t[0] === "e" && typeof t[1] === "string"; })
      .map(function (t) { return t[1].toLowerCase(); }).filter(function (t) { return /^[0-9a-f]{64}$/.test(t); }).slice(0, 100);
    var removed = 0;
    if (targets.length) {
      try {
        var dr2 = await env.DB_CHANNELS.prepare(
          "DELETE FROM events WHERE " + (legacy2 ? "channel IN (?, ?)" : "channel = ?") + " AND pubkey = ? AND id IN (SELECT value FROM json_each(?))"
        ).bind(...(legacy2 ? [name2, legacy2] : [name2]), del.pubkey, JSON.stringify(targets)).run();
        removed = (dr2.meta && dr2.meta.changes) || 0;
      } catch (e) { }
    }
    if (removed) readCacheDelete(context, "/channel/" + name2);
    if (removed && legacy2) readCacheDelete(context, "/channel/" + legacy2);
    return json({ ok: true, removed: removed });
  }

  return json({ error: "Unknown action" }, 400);
}

var EMOJI_READ_TTL = 300;

function emojiEtag(text) {
  return bytesToHex(sha256(utf8ToBytes(text || ""))).slice(0, 32);
}

async function emojiPacksCacheGet() {
  try {
    var hit = await caches.default.match(readCacheRequest("/emoji-packs"));
    if (!hit) return null;
    var text = await hit.text();
    var tag = hit.headers.get("X-Etag");
    return { body: text, etag: tag && /^[0-9a-f]{32}$/.test(tag) ? tag : emojiEtag(text) };
  } catch (e) { return null; }
}

function emojiPacksCachePut(context, packs) {
  try {
    var headers = new Headers();
    headers.set("Content-Type", "application/x-ndjson");
    headers.set("Cache-Control", "public, max-age=" + EMOJI_READ_TTL);
    headers.set("X-Etag", packs.etag);
    var op = caches.default.put(readCacheRequest("/emoji-packs"), new Response(packs.body, { headers: headers }));
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
}

var EMOJI_PAGE_ROWS = 100;
var EMOJI_PAGE_BYTES = 512 * 1024;
var EMOJI_COORDS_MAX = 24;
var EMOJI_COORDS_BYTES = 1024 * 1024;
var EMOJI_COORD_RX = /^30030:[0-9a-f]{64}:[^\u0000-\u001f\u007f]{0,1024}$/;
var EMOJI_CURSOR_COORD_RX = /^30030:[0-9a-f]{64}:/;
var EMOJI_CURSOR_COORD_MAX = 2048;
var EMOJI_REGISTRY_INDEX = "CREATE INDEX IF NOT EXISTS emoji_packs_kind_created_coord ON emoji_packs (kind, created_at DESC, coord DESC)";
var emojiRegistryIndexReady = false;

async function ensureEmojiRegistryIndex(db) {
  if (emojiRegistryIndexReady) return;
  try { await db.prepare(EMOJI_REGISTRY_INDEX).run(); emojiRegistryIndexReady = true; } catch (e) { }
}

function emojiCursorEncode(createdAt, coord) {
  var c = String(coord);
  if (c.length > EMOJI_CURSOR_COORD_MAX) {
    c = c.slice(0, EMOJI_CURSOR_COORD_MAX);
    if (/[\ud800-\udbff]$/.test(c)) c = c.slice(0, -1);
  }
  var bytes = new TextEncoder().encode(JSON.stringify([createdAt, c]));
  var bin = "";
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function emojiCursorDecode(text) {
  if (typeof text !== "string" || !text || text.length > 12000 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    var bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var v = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(v) || v.length !== 2 || !Number.isSafeInteger(v[0]) || v[0] < 0) return null;
    if (typeof v[1] !== "string" || v[1].length > EMOJI_CURSOR_COORD_MAX || !EMOJI_CURSOR_COORD_RX.test(v[1])) return null;
    return { createdAt: v[0], coord: v[1] };
  } catch (e) { return null; }
}

async function emojiCachedRead(context, path, load) {
  var req = readCacheRequest(path);
  try {
    var hit = await caches.default.match(req);
    if (hit) {
      var text = await hit.text();
      var tag = hit.headers.get("X-Etag");
      return { body: text, etag: tag && /^[0-9a-f]{32}$/.test(tag) ? tag : emojiEtag(text), next: hit.headers.get("X-Next") || "" };
    }
  } catch (e) { }
  var fresh = await load();
  fresh.etag = emojiEtag(fresh.body);
  try {
    var headers = new Headers();
    headers.set("Content-Type", "application/x-ndjson");
    headers.set("Cache-Control", "public, max-age=" + EMOJI_READ_TTL);
    headers.set("X-Etag", fresh.etag);
    if (fresh.next) headers.set("X-Next", fresh.next);
    var op = caches.default.put(req, new Response(fresh.body, { headers: headers }));
    if (context && context.waitUntil) context.waitUntil(op);
  } catch (e) { }
  return fresh;
}

function emojiWithoutBlocked(result, gate) {
  if (!result || !result.body || !gate || !gate.k || !gate.k.size) return result;
  var lines = result.body.split("\n");
  var kept = [];
  var cut = false;
  for (var i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    if (packJsonHit(gate, lines[i])) { cut = true; continue; }
    kept.push(lines[i]);
  }
  if (!cut) return result;
  var body = kept.length ? kept.join("\n") + "\n" : "";
  return { body: body, etag: emojiEtag(body), next: result.next || "" };
}

function emojiNdjsonResponse(result, clientEtag, extra) {
  var headers = { "Content-Type": "application/x-ndjson", "X-Etag": result.etag, "Access-Control-Expose-Headers": "X-Etag, X-Same, X-Next", ...CLIENT_CORS_HEADERS };
  if (result.next) headers["X-Next"] = result.next;
  var same = typeof clientEtag === "string" && clientEtag.length <= 64 && clientEtag === result.etag;
  if (same) headers["X-Same"] = "1";
  return new Response((same ? "" : (result.body || "")) + (extra || ""), { status: 200, headers: headers });
}

async function emojiUserLine(env, body) {
  var userPk = (typeof body.pubkey === "string" && /^[0-9a-f]{64}$/i.test(body.pubkey)) ? body.pubkey.toLowerCase() : null;
  if (!userPk) return "";
  try {
    var urow = await replica(env.DB_CHANNELS).prepare(
      "SELECT json FROM emoji_packs WHERE coord = ?"
    ).bind("10030:" + userPk + ":").first();
    return urow && urow.json ? urow.json + "\n" : "";
  } catch (e) { return ""; }
}

async function emojiPageRead(context, body) {
  var env = context.env;
  var cursor = null;
  if (body.cursor !== undefined && body.cursor !== null && body.cursor !== "") {
    cursor = emojiCursorDecode(body.cursor);
    if (!cursor) return null;
  }
  var path = "/emoji-page/" + (cursor ? emojiEtag(body.cursor) : "head");
  return await emojiCachedRead(context, path, async function () {
    await ensureEmojiRegistryIndex(env.DB_CHANNELS);
    var rows = [];
    try {
      var stmt = cursor
        ? replica(env.DB_CHANNELS).prepare(
          "SELECT coord, created_at, json FROM emoji_packs WHERE kind = 30030 AND (created_at, coord) < (?, ?) ORDER BY created_at DESC, coord DESC LIMIT ?"
        ).bind(cursor.createdAt, cursor.coord, EMOJI_PAGE_ROWS + 1)
        : replica(env.DB_CHANNELS).prepare(
          "SELECT coord, created_at, json FROM emoji_packs WHERE kind = 30030 ORDER BY created_at DESC, coord DESC LIMIT ?"
        ).bind(EMOJI_PAGE_ROWS + 1);
      rows = (await stmt.all()).results || [];
    } catch (e) { rows = []; }
    var out = "";
    var last = null;
    var more = false;
    for (var i = 0; i < rows.length; i++) {
      var line = rows[i].json + "\n";
      if (i >= EMOJI_PAGE_ROWS || (last && out.length + line.length > EMOJI_PAGE_BYTES)) { more = true; break; }
      out += line;
      last = rows[i];
    }
    return { body: out, next: more && last ? emojiCursorEncode(Number(last.created_at) || 0, last.coord) : "" };
  });
}

async function emojiCoordsRead(context, body) {
  var env = context.env;
  if (!Array.isArray(body.coords) || body.coords.length === 0 || body.coords.length > EMOJI_COORDS_MAX) return null;
  var seen = new Set();
  for (var i = 0; i < body.coords.length; i++) {
    var c = body.coords[i];
    if (typeof c === "string" && EMOJI_COORD_RX.test(c)) seen.add(c);
  }
  if (seen.size === 0) return null;
  var coords = Array.from(seen).sort();
  return await emojiCachedRead(context, "/emoji-coords/" + emojiEtag(JSON.stringify(coords)), async function () {
    var rows = [];
    try {
      rows = (await replica(env.DB_CHANNELS).prepare(
        "SELECT coord, json FROM emoji_packs WHERE coord IN (" + coords.map(function () { return "?"; }).join(", ") + ")"
      ).bind(...coords).all()).results || [];
    } catch (e) { rows = []; }
    rows.sort(function (a, b) { return a.coord < b.coord ? -1 : (a.coord > b.coord ? 1 : 0); });
    var out = "";
    for (var j = 0; j < rows.length; j++) {
      var line = rows[j].json + "\n";
      if (out && out.length + line.length > EMOJI_COORDS_BYTES) break;
      out += line;
    }
    return { body: out, next: "" };
  });
}

// Serves the deduped NIP-30 emoji set (kind 30030 packs).
async function handleEmojiAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!hasD1(env.DB_CHANNELS)) return json({ error: "Emoji storage is not configured (missing DB_CHANNELS binding)." }, 503);
  var gate = null;
  try { gate = await filterSet(env); } catch (e) { gate = null; }

  if (body.action === "emoji-get") {
    var userPk = (typeof body.pubkey === "string" && /^[0-9a-f]{64}$/i.test(body.pubkey)) ? body.pubkey.toLowerCase() : null;

    var packs = await emojiPacksCacheGet();
    if (packs === null) {
      var packRows = [];
      try {
        packRows = (await replica(env.DB_CHANNELS).prepare(
          "SELECT json FROM emoji_packs WHERE kind = 30030 ORDER BY created_at DESC LIMIT 500"
        ).all()).results || [];
      } catch (e) { packRows = []; }
      var packsText = packRows.map(function (r) { return r.json; }).join("\n");
      if (packsText) packsText += "\n";
      packs = { body: packsText, etag: emojiEtag(packsText) };
      emojiPacksCachePut(context, packs);
    }
    packs = emojiWithoutBlocked(packs, gate);

    var userLine = "";
    if (userPk) {
      try {
        var urow = await replica(env.DB_CHANNELS).prepare(
          "SELECT json FROM emoji_packs WHERE coord = ?"
        ).bind("10030:" + userPk + ":").first();
        if (urow && urow.json) userLine = urow.json + "\n";
      } catch (e) { userLine = ""; }
    }

    var ndjsonHeaders = { "Content-Type": "application/x-ndjson", "X-Etag": packs.etag, "Access-Control-Expose-Headers": "X-Etag, X-Same", ...CLIENT_CORS_HEADERS };
    var same = typeof body.etag === "string" && body.etag.length <= 64 && body.etag === packs.etag;
    if (same) ndjsonHeaders["X-Same"] = "1";
    return new Response((same ? "" : (packs.body || "")) + userLine, { status: 200, headers: ndjsonHeaders });
  }

  if (body.action === "emoji-page") {
    var page = emojiWithoutBlocked(await emojiPageRead(context, body), gate);
    if (!page) return json({ error: "Invalid cursor" }, 400);
    var own = (body.cursor === undefined || body.cursor === null || body.cursor === "") ? await emojiUserLine(env, body) : "";
    return emojiNdjsonResponse(page, body.etag, own);
  }

  if (body.action === "emoji-coords") {
    var found = emojiWithoutBlocked(await emojiCoordsRead(context, body), gate);
    if (!found) return json({ error: "Invalid coords" }, 400);
    return emojiNdjsonResponse(found, body.etag, "");
  }

  return json({ error: "Unknown action" }, 400);
}

var ZAP_FUTURE_SKEW_S = 600;
var ZAP_REQUEST_MAX = 16384;

function zapTagValue(tags, name) {
  var t = Array.isArray(tags) ? tags.find(function (x) { return Array.isArray(x) && x[0] === name && typeof x[1] === "string"; }) : null;
  return t ? t[1] : null;
}

function zapSignedEventOk(ev, kind, nowS) {
  if (!ev || typeof ev !== "object" || ev.kind !== kind) return false;
  if (typeof ev.id !== "string" || typeof ev.sig !== "string" || typeof ev.pubkey !== "string") return false;
  if (!/^[0-9a-f]{64}$/.test(ev.pubkey)) return false;
  if (typeof ev.content !== "string" || !Array.isArray(ev.tags)) return false;
  if (!Number.isSafeInteger(ev.created_at) || ev.created_at < 0 || ev.created_at > nowS + ZAP_FUTURE_SKEW_S) return false;
  if (getEventHash(ev) !== ev.id) return false;
  return schnorr.verify(ev.sig, ev.id, ev.pubkey);
}

function zapBolt11Msats(invoice) {
  if (typeof invoice !== "string" || invoice.length < 16 || invoice.length > 4096) return null;
  var lower = invoice.toLowerCase();
  var sep = lower.lastIndexOf("1");
  if (sep < 4 || !/^[02-9ac-hj-np-z]{6,}$/.test(lower.slice(sep + 1))) return null;
  var m = lower.slice(0, sep).match(/^ln(?:bcrt|bc|tbs|tb|sb)([1-9][0-9]{0,14})([munp]?)$/);
  if (!m) return null;
  var n = BigInt(m[1]);
  var msats;
  if (m[2] === "m") msats = n * 100000000n;
  else if (m[2] === "u") msats = n * 100000n;
  else if (m[2] === "n") msats = n * 100n;
  else if (m[2] === "p") { if (n % 10n !== 0n) return null; msats = n / 10n; }
  else msats = n * 100000000000n;
  return msats > 0n ? msats : null;
}

var ZAP_SCRUPLE_KIND = 9322;

function zapScrupleTipOk(ev, nowS) {
  if (!zapSignedEventOk(ev, ZAP_SCRUPLE_KIND, nowS)) return false;
  var hex = /^[0-9a-f]{64}$/;
  var token = zapTagValue(ev.tags, "scash");
  return !!token && token.length <= 4096 && /^scashA[A-Za-z0-9_-]+$/.test(token)
    && hex.test(zapTagValue(ev.tags, "salt") || "") && hex.test(zapTagValue(ev.tags, "u") || "")
    && hex.test(zapTagValue(ev.tags, "p") || "") && hex.test(zapTagValue(ev.tags, "e") || "");
}

function zapIsValidReceipt(ev, nowMs) {
  try {
    var nowS = Math.floor((nowMs || Date.now()) / 1000);
    if (ev && ev.kind === ZAP_SCRUPLE_KIND) return zapScrupleTipOk(ev, nowS);
    if (!zapSignedEventOk(ev, 9735, nowS)) return false;
    var desc = zapTagValue(ev.tags, "description");
    if (!desc || desc.length > ZAP_REQUEST_MAX) return false;
    var req = JSON.parse(desc);
    if (!zapSignedEventOk(req, 9734, nowS)) return false;
    var reqP = zapTagValue(req.tags, "p");
    var recP = zapTagValue(ev.tags, "p");
    if (!reqP || !recP || !/^[0-9a-f]{64}$/i.test(reqP) || reqP.toLowerCase() !== recP.toLowerCase()) return false;
    var names = ["e", "a"];
    for (var i = 0; i < names.length; i++) {
      var recV = zapTagValue(ev.tags, names[i]);
      if (recV === null) continue;
      var reqV = zapTagValue(req.tags, names[i]);
      if (reqV === null || (names[i] === "e" ? reqV.toLowerCase() !== recV.toLowerCase() : reqV !== recV)) return false;
    }
    var zapper = zapTagValue(ev.tags, "P");
    if (zapper !== null && zapper.toLowerCase() !== req.pubkey) return false;
    var msats = zapBolt11Msats(zapTagValue(ev.tags, "bolt11"));
    if (msats === null) return false;
    var amount = zapTagValue(req.tags, "amount");
    if (amount !== null) {
      if (!/^[1-9][0-9]{0,18}$/.test(amount) || BigInt(amount) !== msats) return false;
    }
    return true;
  } catch (e) { return false; }
}

var ZAP_PROVIDER_TTL_S = 3600;
var ZAP_PROVIDER_MISS_TTL_S = 300;
var ZAP_PROVIDER_LOOKUPS_MAX = 8;
var ZAP_LNURL_TIMEOUT_MS = 4000;
var ZAP_LNURL_MAX_BYTES = 64 * 1024;
var ZAP_PROFILE_RELAY_TIMEOUT_MS = 2500;
var ZAP_PROVIDER_CACHE_HOST = "https://nymchat-zap-provider.invalid";
var zapProviderMemo = new Map();

function zapLud16FromProfile(ev, recipient) {
  if (!profileIsValidEvent(ev, recipient)) return null;
  var meta;
  try { meta = JSON.parse(ev.content); } catch (e) { return null; }
  var lud = meta && typeof meta.lud16 === "string" ? meta.lud16.trim().toLowerCase() : "";
  if (!/^[a-z0-9._+-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(lud)) return null;
  return lud;
}

function zapFetchRelayProfiles(recipient, relays, timeoutMs) {
  var filter = { kinds: [0], authors: [recipient], limit: 3 };
  function fromRelay(url) {
    return new Promise(function (resolve) {
      var out = [];
      var done = false;
      var ws;
      var timer;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.close(); } catch (e) { }
        resolve(out);
      }
      try { ws = new WebSocket(url); } catch (e) { resolve(out); return; }
      timer = setTimeout(finish, timeoutMs);
      ws.addEventListener("open", function () {
        try { ws.send(JSON.stringify(["REQ", "zp-" + Math.random().toString(36).slice(2, 8), filter])); }
        catch (e) { finish(); }
      });
      ws.addEventListener("message", function (msg) {
        try {
          var data = JSON.parse(msg.data);
          if (Array.isArray(data)) {
            if (data[0] === "EVENT" && data[2] && out.length < 10) out.push(data[2]);
            else if (data[0] === "EOSE") finish();
          }
        } catch (e) { }
      });
      ws.addEventListener("error", finish);
      ws.addEventListener("close", finish);
    });
  }
  return Promise.all((relays || []).map(fromRelay)).then(function (lists) {
    var all = [];
    for (var i = 0; i < lists.length; i++) all = all.concat(lists[i]);
    return all;
  }).catch(function () { return []; });
}

async function zapRecipientLud16(context, recipient) {
  var env = context && context.env;
  if (env && hasD1(env.DB_PROFILES)) {
    try {
      var row = await replica(env.DB_PROFILES).prepare("SELECT event FROM profiles WHERE pubkey = ?").bind(recipient).first();
      if (row && typeof row.event === "string") {
        var fromD1 = zapLud16FromProfile(JSON.parse(row.event), recipient);
        if (fromD1) return fromD1;
      }
    } catch (e) { }
  }
  var events = await zapFetchRelayProfiles(recipient, STORAGE_PQ_RELAYS, ZAP_PROFILE_RELAY_TIMEOUT_MS);
  var newest = null;
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (!ev || ev.kind !== 0 || ev.pubkey !== recipient) continue;
    if (newest && (ev.created_at || 0) <= (newest.created_at || 0)) continue;
    if (!profileIsValidEvent(ev, recipient)) continue;
    newest = ev;
  }
  return newest ? zapLud16FromProfile(newest, recipient) : null;
}

async function zapLnurlNostrPubkey(lud16) {
  var at = lud16.indexOf("@");
  var url = "https://" + lud16.slice(at + 1) + "/.well-known/lnurlp/" + encodeURIComponent(lud16.slice(0, at));
  if (isPrivateUrl(url)) return null;
  var ctrl = typeof AbortController === "function" ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ZAP_LNURL_TIMEOUT_MS) : null;
  try {
    var resp = await ssrfSafeFetch(url, {
      headers: { "Accept": "application/json" },
      ...(ctrl ? { signal: ctrl.signal } : {})
    });
    if (!resp || !resp.ok) return null;
    var text = await readBounded(resp, ZAP_LNURL_MAX_BYTES);
    if (text == null) return null;
    var data = JSON.parse(text);
    if (!data || data.allowsNostr !== true || typeof data.nostrPubkey !== "string") return null;
    if (!/^[0-9a-f]{64}$/i.test(data.nostrPubkey)) return null;
    return data.nostrPubkey.toLowerCase();
  } catch (e) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function zapRecipientProvider(context, recipient) {
  var nowMs = Date.now();
  var memo = zapProviderMemo.get(recipient);
  if (memo && memo.exp > nowMs) return memo.pk;
  var cacheKey = null;
  try {
    if (typeof caches !== "undefined" && caches.default) {
      cacheKey = new Request(ZAP_PROVIDER_CACHE_HOST + "/p?k=" + recipient, { method: "GET" });
      var hit = await caches.default.match(cacheKey);
      if (hit) {
        var v = (await hit.text()).trim();
        var cachedPk = /^[0-9a-f]{64}$/.test(v) ? v : null;
        zapProviderMemo.set(recipient, { pk: cachedPk, exp: nowMs + (cachedPk ? ZAP_PROVIDER_TTL_S : ZAP_PROVIDER_MISS_TTL_S) * 1000 });
        return cachedPk;
      }
    }
  } catch (e) { cacheKey = null; }
  var lud16 = await zapRecipientLud16(context, recipient);
  var pk = lud16 ? await zapLnurlNostrPubkey(lud16) : null;
  var ttl = pk ? ZAP_PROVIDER_TTL_S : ZAP_PROVIDER_MISS_TTL_S;
  zapProviderMemo.set(recipient, { pk: pk, exp: nowMs + ttl * 1000 });
  if (zapProviderMemo.size > 2000) zapProviderMemo = new Map(Array.from(zapProviderMemo.entries()).slice(-1000));
  if (cacheKey) {
    try {
      await caches.default.put(cacheKey, new Response(pk || "-", {
        headers: { "Content-Type": "text/plain", "Cache-Control": "max-age=" + ttl }
      }));
    } catch (e) { }
  }
  return pk;
}

function zapRequestPubkey(ev) {
  try {
    var req = JSON.parse(zapTagValue(ev.tags, "description"));
    return req && typeof req.pubkey === "string" ? req.pubkey.toLowerCase() : null;
  } catch (e) { return null; }
}

async function zapReceiptSignerOk(context, ev, providers) {
  var signer = typeof ev.pubkey === "string" ? ev.pubkey.toLowerCase() : "";
  if (!signer) return false;
  if (ev.kind === ZAP_SCRUPLE_KIND) return true;
  if (signer === zapRequestPubkey(ev)) return true;
  var recipient = zapTagValue(ev.tags, "p");
  if (!recipient) return false;
  recipient = recipient.toLowerCase();
  if (!providers.has(recipient)) {
    if (providers.size >= ZAP_PROVIDER_LOOKUPS_MAX) return false;
    providers.set(recipient, zapRecipientProvider(context, recipient));
  }
  var provider = await providers.get(recipient);
  return !!provider && provider === signer;
}

function zapTargetId(ev) {
  var tags = ev.tags || [];
  var e = tags.find(function (t) {
    return Array.isArray(t) && t[0] === "e" && typeof t[1] === "string" && /^[0-9a-f]{64}$/i.test(t[1]);
  });
  if (e) return e[1].toLowerCase();
  var d = tags.find(function (t) { return Array.isArray(t) && t[0] === "description" && typeof t[1] === "string"; });
  if (d) {
    try {
      var req = JSON.parse(d[1]);
      if (req && Array.isArray(req.tags)) {
        var re = req.tags.find(function (t) {
          return Array.isArray(t) && t[0] === "e" && typeof t[1] === "string" && /^[0-9a-f]{64}$/i.test(t[1]);
        });
        if (re) return re[1].toLowerCase();
      }
    } catch (e2) { }
  }
  return null;
}

function zapScopeFromDescription(ev) {
  var d = (ev.tags || []).find(function (t) { return Array.isArray(t) && t[0] === "description" && typeof t[1] === "string"; });
  if (!d) return null;
  var req;
  try { req = JSON.parse(d[1]); } catch (e) { return null; }
  if (!req || !Array.isArray(req.tags)) return null;
  return zapScopeOfKind(req.tags);
}

function zapScopeOfKind(tags) {
  var k = tags.find(function (t) { return Array.isArray(t) && t[0] === "k"; });
  if (!k || typeof k[1] !== "string") return null;
  if (k[1] === "20000" || k[1] === "23333") return "channel";
  if (k[1] === "1059") return "pm";
  if (k[1] === "0") return "profile";
  return null;
}

// Profile zaps carry no e tag; they key on the recipient (p tag) pubkey.
function zapRecipientPubkey(ev) {
  var p = (ev.tags || []).find(function (t) {
    return Array.isArray(t) && t[0] === "p" && typeof t[1] === "string" && /^[0-9a-f]{64}$/i.test(t[1]);
  });
  return p ? p[1].toLowerCase() : null;
}

function zapClassify(ev) {
  var scope = ev.kind === ZAP_SCRUPLE_KIND ? zapScopeOfKind(ev.tags) : zapScopeFromDescription(ev);
  if (!scope) return null;
  var targetId = scope === "profile" ? zapRecipientPubkey(ev) : zapTargetId(ev);
  if (!targetId) return null;
  return { scope: scope, targetId: targetId };
}

async function zapInsert(db, rows, now) {
  if (!hasD1(db) || rows.length === 0) return 0;
  var stmt = db.prepare("INSERT OR IGNORE INTO zaps (id, target_id, pubkey, created_at, json, stored_at) VALUES (?, ?, ?, ?, ?, ?)");
  var batch = rows.map(function (r) {
    return stmt.bind(r.ev.id, r.targetId, typeof r.ev.pubkey === "string" ? r.ev.pubkey : null, r.ev.created_at || 0, JSON.stringify(r.ev), now);
  });
  var added = 0;
  try {
    var res = await db.batch(batch);
    res.forEach(function (x) { added += (x.meta && x.meta.changes) || 0; });
  } catch (e) { }
  return added;
}

async function handleZapAction(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };

  if (body.action === "zap-get") {
    var scope = body.scope === "pm" ? "pm" : "channel";
    var db = scope === "pm" ? env.DB_PM : env.DB_CHANNELS;
    var rawIds = Array.isArray(body.ids) ? body.ids : [];
    var ids = [];
    var seen = new Set();
    for (var i = 0; i < rawIds.length && ids.length < 500; i++) {
      var id = rawIds[i];
      if (typeof id === "string" && /^[0-9a-f]{64}$/i.test(id)) {
        var lo = id.toLowerCase();
        if (!seen.has(lo)) { seen.add(lo); ids.push(lo); }
      }
    }
    var rows = [];
    if (ids.length && hasD1(db)) {
      try {
        rows = (await replica(db).prepare(
          "SELECT json FROM zaps WHERE target_id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 1000"
        ).bind(JSON.stringify(ids)).all()).results || [];
      } catch (e) { rows = []; }
    }
    var zapEncoder = new TextEncoder();
    var zapStream = new ReadableStream({
      start(controller) {
        for (var j = 0; j < rows.length; j++) {
          controller.enqueue(zapEncoder.encode(rows[j].json + "\n"));
        }
        try { controller.close(); } catch (_) { }
      }
    });
    return new Response(zapStream, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson", ...CLIENT_CORS_HEADERS }
    });
  }

  var userPubkey = body.pubkey;
  if (!userPubkey || !/^[0-9a-f]{64}$/i.test(userPubkey)) return json({ error: "Invalid pubkey" }, 400);
  userPubkey = userPubkey.toLowerCase();
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);

  if (body.action === "zap-put") {
    var events = Array.isArray(body.events) ? body.events.slice(0, 100)
      : (body.event ? [body.event] : []);
    if (!(await cacheRateTake("zap-put", userPubkey, Math.max(1, events.length), ZAP_PUT_RATE, STORAGE_RATE_WINDOW_MS))) {
      return json({ error: "Too many zap receipts. Try again in a minute." }, 429);
    }
    var now = Date.now();
    var chan = [];
    var pm = [];
    var zapProviders = new Map();
    for (var n = 0; n < events.length; n++) {
      var ev = events[n];
      if (!zapIsValidReceipt(ev, now)) continue;
      if (JSON.stringify(ev).length > ZAP_EVENT_MAX) continue;
      if (!(await zapReceiptSignerOk(context, ev, zapProviders))) continue;
      var info = zapClassify(ev);
      if (!info) continue;
      // Channel and profile zaps live in the channels DB; PM zaps in the PM DB.
      if (info.scope === "channel" || info.scope === "profile") chan.push({ ev: ev, targetId: info.targetId });
      else if (info.scope === "pm") pm.push({ ev: ev, targetId: info.targetId });
    }
    var added = 0;
    added += await zapInsert(env.DB_CHANNELS, chan, now);
    added += await zapInsert(env.DB_PM, pm, now);
    return json({ ok: true, added: added });
  }

  return json({ error: "Unknown action" }, 400);
}

var REPORT_DETAILS_MAX = 16384;
var REPORT_DETAILS_IP_RATE = 20;
var CALL_ICE_IP_RATE = 12;
var CALL_ICE_IP_HOUR_RATE = 120;
var CALL_ICE_USER_RATE = 6;
var CALL_ICE_USER_HOUR_RATE = 40;

async function handleCallIce(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CLIENT_CORS_HEADERS }
    });
  };
  if (!turnConfigured(env)) return json({ iceServers: [], ttl: 0 });
  var ip = requestIp(context);
  var ipGate = await cacheRateTakeAll([
    { bucket: "call-ice", who: ip, units: 1, limit: CALL_ICE_IP_RATE, windowMs: STORAGE_RATE_WINDOW_MS },
    { bucket: "call-ice-ip-hour", who: ip, units: 1, limit: CALL_ICE_IP_HOUR_RATE, windowMs: 3600000 }
  ]);
  if (!ipGate.ok) return json({ error: "Too many requests. Try again in a minute." }, 429);
  var userPubkey = typeof body.pubkey === "string" && /^[0-9a-f]{64}$/.test(body.pubkey) ? body.pubkey : "";
  if (!userPubkey) return json({ error: "Invalid pubkey" }, 400);
  if (typeof body.call !== "string" || !/^[0-9a-f]{64}$/.test(body.call)) return json({ error: "Invalid call" }, 400);
  if (!clientAuthOk(context, body, userPubkey)) return json({ error: "Authentication failed" }, 401);
  if (!context._wsAuthedPubkey) {
    var replay = await enforceAuthReplay(ledgerCall, env, body.auth && body.auth.id);
    if (!replay.ok) return json({ error: replay.error }, replay.status);
  }
  var userGate = await cacheRateTakeAll([
    { bucket: "call-ice-user", who: userPubkey, units: 1, limit: CALL_ICE_USER_RATE, windowMs: STORAGE_RATE_WINDOW_MS },
    { bucket: "call-ice-hour", who: userPubkey, units: 1, limit: CALL_ICE_USER_HOUR_RATE, windowMs: 3600000 }
  ]);
  if (!userGate.ok) return json({ error: "Too many requests. Try again in a minute." }, 429);
  var seat;
  try {
    seat = await ledgerCall(env, {
      op: "call-seat", call: body.call,
      seat: bytesToHex(sha256(utf8ToBytes("call-seat:" + body.call + ":" + userPubkey)))
    });
  } catch (e) { seat = null; }
  if (!seat || !seat.ok) {
    if (seat && seat.reason) return json({ error: "This call can't take more relay requests." }, 429);
    console.error("call relay seat error:", (seat && seat.error) || "no answer");
    return json({ iceServers: [], ttl: 0 });
  }
  try {
    return json(await turnServers(env, seat.seats > 1 ? TURN_TTL_SEC : TURN_RING_TTL_SEC));
  } catch (e) {
    console.error("call relay error:", (e && e.message) || e);
    return json({ iceServers: [], ttl: 0 });
  }
}

async function handleReportDetails(context, body) {
  var env = context.env;
  var json = function (obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  };
  if (context._wsAuthedPubkey) return json({ error: "Send report details over HTTPS." }, 400);
  if (!(await cacheRateTake("report-details", requestIp(context), 1, REPORT_DETAILS_IP_RATE, STORAGE_RATE_WINDOW_MS))) {
    return json({ error: "Too many requests. Try again in a minute." }, 429);
  }
  var reporter = typeof body.pubkey === "string" && /^[0-9a-f]{64}$/.test(body.pubkey) ? body.pubkey : "";
  if (!reporter) return json({ error: "Invalid pubkey" }, 400);
  var report = body.report;
  if (!report || typeof report !== "object" || report.kind !== 1984 || report.pubkey !== reporter || report.content !== "" ||
    !Array.isArray(report.tags) || typeof report.id !== "string" || typeof report.sig !== "string") {
    return json({ error: "Invalid report" }, 400);
  }
  try {
    if (getEventHash(report) !== report.id || !schnorr.verify(report.sig, report.id, report.pubkey)) return json({ error: "Invalid report" }, 400);
  } catch (e) {
    return json({ error: "Invalid report" }, 400);
  }
  if (typeof body.details !== "string" || !body.details.trim()) return json({ error: "Missing details" }, 400);
  if (body.details.length > REPORT_DETAILS_MAX) return json({ error: "Details too long" }, 413);
  if (!verifyClientAuth(body.auth, reporter, { url: context.request.url, action: body.action, body: body })) {
    return json({ error: "Authentication failed" }, 401);
  }
  if (env && env.NYM_LEDGER) {
    var repRp = await enforceAuthReplay(ledgerCall, env, body.auth && body.auth.id);
    if (!repRp.ok) return json({ error: repRp.error }, repRp.status);
  }
  if (!hasD1(env.DB_REPORT)) return json({ error: "Reports are not configured." }, 503);
  var stored = await noteReport(env, report, "api", body.details);
  if (stored && typeof context.waitUntil === "function") {
    context.waitUntil(reviewSpamReport(env, report, { context: context }).catch(function () { return null; }));
  }
  return json({ ok: true });
}

// Shared by the HTTP endpoint and the /api WebSocket (which sets context._wsAuthedPubkey).
async function sendSwitchReminder(env, recipient, text, proxyHost) {
  var privkey = env && env.BOT_PRIVKEY;
  if (!privkey) return false;
  var ev = await buildStoragePqDM(env, privkey, getPublicKey(privkey), recipient, text, null);
  if (!ev) return false;
  if (hasD1(env.DB_PM)) {
    try {
      await env.DB_PM.prepare("INSERT OR IGNORE INTO pm (pubkey, id, created_at, event, stored_at) VALUES (?, ?, ?, ?, ?)")
        .bind(recipient, ev.id, ev.created_at || 0, JSON.stringify(ev), Date.now()).run();
    } catch (e) { }
  }
  await relayPublisher(env, { proxyHost: proxyHost })(STORAGE_PQ_RELAYS, [ev]);
  return true;
}

async function routeStorageAction(context, body) {
  var res = await dispatchStorageAction(context, body);
  if (hasD1(context.env && context.env.DB_SETTINGS) && countsAsSeen(body, res && res.status)) {
    var seen = noteSeen(context.env, body.pubkey);
    if (typeof context.waitUntil === "function") context.waitUntil(seen);
    else await seen;
  }
  return res;
}

async function dispatchStorageAction(context, body) {
  if (body && body.action === "report-details") {
    try {
      return await handleReportDetails(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("settings-") === 0) {
    try {
      return await handleSettingsAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("account-") === 0) {
    try {
      return await handleAccountAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("panic-") === 0) {
    try {
      return await handlePanicAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("profile-") === 0) {
    try {
      return await handleProfileAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("pm-") === 0) {
    try {
      return await handlePmAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && (body.action.indexOf("channel-") === 0 || body.action === "event-get")) {
    try {
      return await handleChannelAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("emoji-") === 0) {
    try {
      return await handleEmojiAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("zap-") === 0) {
    try {
      return await handleZapAction(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("schedule-") === 0) {
    try {
      return await handleScheduleAction(context, body, clientAuthOk, deletionRefusal);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("switch-") === 0) {
    try {
      return await handleSwitchAction(context, body, clientAuthOk, deletionRefusal);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && typeof body.action === "string" && body.action.indexOf("shop-") === 0) {
    const privkey = context.env.BOT_PRIVKEY;
    let pubkey = null;
    if (privkey) {
      try { pubkey = getPublicKey(privkey); } catch (e) { pubkey = null; }
    }
    try {
      return await handleShopAction(context, body, privkey, pubkey);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && body.action === "call-ice") {
    try {
      return await handleCallIce(context, body);
    } catch (e) {
      console.error("storage action error:", e);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
      });
    }
  }

  if (body && body.action === "filter-get") {
    var fs = await filterSet(context.env);
    var payload = listPayload(fs);
    var epu = await packUrls(context.env, fs);
    if (Array.isArray(epu)) payload.epu = epu;
    return new Response(JSON.stringify(payload), {
      status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "max-age=60", ...CLIENT_CORS_HEADERS }
    });
  }

  return new Response(JSON.stringify({ error: "Unknown action" }), {
    status: 400, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
  });
}

async function onRequest(context) {
  const { request } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CLIENT_CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  }
  if (!isNymchatClient(request, context.env)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400, headers: { "Content-Type": "application/json", ...CLIENT_CORS_HEADERS }
    });
  }

  return await routeStorageAction(context, body);
}

export {
  onRequest,
  routeStorageAction,
  sendSwitchReminder,
  SHOP_CATALOG
};
