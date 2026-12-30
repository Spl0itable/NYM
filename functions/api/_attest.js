import {
  schnorr,
  sha256,
  hmac,
  bytesToHex,
  hexToBytes,
  utf8ToBytes,
  concatBytes,
  randomBytes,
  botBase64Encode,
  botBase64Decode,
  getPublicKey
} from "./_shared.js";
import { APPLE_APP_ATTEST_ROOT_CA_PEM } from "./_apple-root.js";

const BADGE_VERSION = "1";
const BADGE_TAG = "nymattest";
// A badge outlives a normal upgrade cycle but not an abandoned device.
const BADGE_TTL_DAYS = 45;
const CHALLENGED_BADGE_TTL_DAYS = 14;
const MIN_BADGE_TTL_DAYS = 8;
const DAY_MS = 86400000;
const CHALLENGED_CAP_WINDOW_MS = 86400000;
const MAX_CHALLENGED_PER_IP = 8;
const MAX_CHALLENGED_PER_ASN = 250;
// Long enough for slow attestation round trips, short enough that a captured challenge is stale.
const CHALLENGE_TTL_MS = 300000;
// One device may back a few identities (per-session keys are legitimate) but not a farm.
const MAX_PUBKEYS_PER_DEVICE = 8;
const DEVICE_WINDOW_MS = 30 * DAY_MS;

const PLATFORMS = new Set(["ios", "android", "web"]);
// Only platforms whose proof a third party cannot mint; `web` enrolls at the `origin` tier.
const ATTESTED_PLATFORMS = new Set(["ios", "android"]);

function base64UrlEncode(bytes) {
  return botBase64Encode(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return botBase64Decode(s);
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isHex64(s) {
  return typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
}

// secp256k1 group order; a private key must be in [1, n-1].
const SECP256K1_N = BigInt(
  "0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");

// Minimal bech32 (BIP-173) so operators can paste an `nsec1…`; the checksum catches typos that hex would not.
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let j = 0; j < 5; j++) if ((top >>> j) & 1) chk ^= GEN[j];
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

// 32-byte payload for the given prefix, or null; never throws and never returns a partial decode.
function bech32Decode32(str, expectedHrp) {
  if (typeof str !== "string") return null;
  const s = str.trim().toLowerCase();
  // 1 (hrp) + 1 (separator) + 52 (32 bytes as 5-bit words) + 6 (checksum).
  if (s.length < 8 || s.length > 200) return null;
  const sep = s.lastIndexOf("1");
  if (sep < 1 || sep + 7 > s.length) return null;
  if (s.slice(0, sep) !== expectedHrp) return null;

  const words = [];
  for (let i = sep + 1; i < s.length; i++) {
    const v = BECH32_CHARSET.indexOf(s[i]);
    if (v < 0) return null;
    words.push(v);
  }
  if (bech32Polymod(bech32HrpExpand(expectedHrp).concat(words)) !== 1) return null;

  const data = words.slice(0, words.length - 6);
  let acc = 0, bits = 0;
  const out = [];
  for (const w of data) {
    acc = ((acc << 5) | w) >>> 0;
    bits += 5;
    while (bits >= 8) { bits -= 8; out.push((acc >>> bits) & 0xff); }
  }
  // Nonzero padding bits are rejected so two strings can't decode to the same key.
  if (bits >= 5 || ((acc << (8 - bits)) & 0xff) !== 0) return null;
  if (out.length !== 32) return null;
  return bytesToHex(new Uint8Array(out));
}

// Badge-only key kept separate from the bot key; hex or nsec, range-checked so a bad paste reads as unconfigured.
function authoritySecret(env) {
  const raw = env && typeof env.ATTEST_AUTHORITY_SECRET === "string"
    ? env.ATTEST_AUTHORITY_SECRET.trim().toLowerCase() : "";
  const hex = isHex64(raw) ? raw : bech32Decode32(raw, "nsec");
  if (!hex) return null;
  let n;
  try { n = BigInt("0x" + hex); } catch (_) { return null; }
  if (n <= 0n || n >= SECP256K1_N) return null;
  return hex;
}

// PINNED_AUTHORITY may be pasted as an npub, as the app shows it.
function normalizeAuthorityPubkey(value) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (isHex64(raw)) return raw;
  return bech32Decode32(raw, "npub");
}

function authorityPubkey(env) {
  const sec = authoritySecret(env);
  if (!sec) return null;
  try { return getPublicKey(sec); } catch (_) { return null; }
}

// The signed message names the pubkey so a badge can't be lifted onto another key's event.
function badgeDigest(pubkey, expDay, tier) {
  return bytesToHex(sha256(utf8ToBytes(`nymattest:${BADGE_VERSION}:${pubkey}:${expDay}:${tier}`)));
}

function dayOf(ms) {
  return Math.floor(ms / DAY_MS);
}

function envInt(env, name, fallback) {
  const raw = env && env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = parseInt(String(raw), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function badgeTtlDays(env, tier) {
  if (tier === "attested") return BADGE_TTL_DAYS;
  const days = envInt(env, "ATTEST_CHALLENGED_TTL_DAYS", CHALLENGED_BADGE_TTL_DAYS);
  return Math.min(BADGE_TTL_DAYS, Math.max(MIN_BADGE_TTL_DAYS, days));
}

function challengedCaps(env) {
  return {
    ip: envInt(env, "ATTEST_CHALLENGED_IP_CAP", MAX_CHALLENGED_PER_IP),
    asn: envInt(env, "ATTEST_CHALLENGED_ASN_CAP", MAX_CHALLENGED_PER_ASN),
    windowMs: Math.max(1, envInt(env, "ATTEST_CHALLENGED_CAP_HOURS", CHALLENGED_CAP_WINDOW_MS / 3600000)) * 3600000
  };
}

function issueBadge(env, pubkey, tier) {
  const sec = authoritySecret(env);
  if (!sec) return null;
  const expDay = dayOf(Date.now()) + badgeTtlDays(env, tier);
  const sig = schnorr.sign(badgeDigest(pubkey, expDay, tier), sec);
  return `${BADGE_VERSION}.${tier}.${expDay.toString(36)}.${base64UrlEncode(sig)}`;
}

// Mirrored verbatim by the PWA and the Flutter client; keep the three in step.
function verifyBadge(badge, pubkey, expectedAuthorityPubkey, nowMs) {
  if (typeof badge !== "string" || !isHex64(pubkey) || !isHex64(expectedAuthorityPubkey)) return null;
  const parts = badge.split(".");
  if (parts.length !== 4 || parts[0] !== BADGE_VERSION) return null;
  const tier = parts[1];
  // `attested` = hardware-backed; `challenged` = browser that solved a transferable challenge; `origin` = browser only.
  if (tier !== "attested" && tier !== "challenged" && tier !== "origin") return null;
  const expDay = parseInt(parts[2], 36);
  if (!Number.isFinite(expDay) || expDay <= 0) return null;
  if (dayOf(typeof nowMs === "number" ? nowMs : Date.now()) > expDay) return null;
  let sig;
  try { sig = base64UrlDecode(parts[3]); } catch (_) { return null; }
  if (sig.length !== 64) return null;
  try {
    if (!schnorr.verify(bytesToHex(sig), badgeDigest(pubkey, expDay, tier), expectedAuthorityPubkey)) return null;
  } catch (_) { return null; }
  return { tier, expDay };
}

// Stateless: the MAC binds nonce, pubkey and expiry; the secret falls back to the authority key.
function challengeKey(env) {
  const raw = env && typeof env.ATTEST_CHALLENGE_SECRET === "string"
    ? env.ATTEST_CHALLENGE_SECRET.trim() : "";
  if (raw) return utf8ToBytes(raw);
  const sec = authoritySecret(env);
  return sec ? hexToBytes(sec) : null;
}

function issueChallenge(env, pubkey) {
  const key = challengeKey(env);
  if (!key || !isHex64(pubkey)) return null;
  const nonce = bytesToHex(randomBytes(16));
  const exp = Date.now() + CHALLENGE_TTL_MS;
  const mac = bytesToHex(hmac(sha256, key, utf8ToBytes(`${nonce}:${exp}:${pubkey}`)));
  return { challenge: `${nonce}.${exp}.${mac}`, expiresAt: exp };
}

// Per-enrollment PoW taxes identities, not volume; carried by the challenge-bound NIP-98 auth event.
const ENROLL_POW_DEFAULT_BITS = 22;
const ENROLL_POW_MAX_BITS = 28;

function enrollPowBits(env) {
  const raw = env && env.ATTEST_POW_BITS;
  if (raw === undefined || raw === null || raw === "") return ENROLL_POW_DEFAULT_BITS;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return ENROLL_POW_DEFAULT_BITS;
  return Math.min(ENROLL_POW_MAX_BITS, n);
}

// Leading zero bits of a hex id, per NIP-13.
function powBitsForId(id) {
  if (typeof id !== "string") return 0;
  let bits = 0;
  for (const ch of id) {
    const v = parseInt(ch, 16);
    if (!Number.isFinite(v)) return bits;
    if (v === 0) { bits += 4; continue; }
    bits += Math.clz32(v) - 28;
    break;
  }
  return bits;
}

// No commitment check: the server picks the target, so the expected work is fixed.
function enrollPowOk(env, auth) {
  const need = enrollPowBits(env);
  if (need <= 0) return true;
  return powBitsForId(auth && auth.id) >= need;
}

// Build proof: hashes of challenge-chosen asset paths; it makes forging cheap rather than free, hence `challenged`.
const BUILD_MANIFEST_PATH = "/build-manifest.json";
const BUILD_PROBE_COUNT = 4;
const BUILD_MANIFEST_TTL_MS = 300000;

let buildManifestCache = null;

// The running deployment's own manifest: checks "did the caller load THIS build", not "is it official".
async function fetchOwnAsset(url, env) {
  const assets = env && env.ASSETS;
  if (assets && typeof assets.fetch === "function") {
    try {
      const res = await assets.fetch(new Request(url));
      if (res && res.ok) return res;
    } catch (_) {}
  }
  return fetch(url, { cf: { cacheTtl: 300 } });
}

async function buildManifestFiles(origin, env) {
  const now = Date.now();
  if (buildManifestCache && buildManifestCache.origin === origin
    && now - buildManifestCache.at < BUILD_MANIFEST_TTL_MS) {
    return buildManifestCache.files;
  }
  try {
    const res = await fetchOwnAsset(origin + BUILD_MANIFEST_PATH, env);
    if (!res.ok) return null;
    const manifest = await res.json();
    const files = manifest && manifest.files;
    if (!files || typeof files !== "object") return null;
    buildManifestCache = { origin, at: now, files };
    return files;
  } catch (_) {
    return null;
  }
}

// Derived from the HMAC'd challenge so nothing is stored and callers can't steer the selection.
function buildProbePaths(files, challenge, count) {
  const paths = Object.keys(files).sort();
  if (!paths.length) return [];
  const digest = sha256(utf8ToBytes(`nymbuildprobe:${challenge}`));
  const out = [];
  const used = new Set();
  for (let i = 0; i + 1 < digest.length && out.length < count; i += 2) {
    const idx = ((digest[i] << 8) | digest[i + 1]) % paths.length;
    if (used.has(idx)) continue;
    used.add(idx);
    out.push(paths[idx]);
  }
  return out;
}

async function verifyBuildProof(origin, challenge, proof, env) {
  const files = await buildManifestFiles(origin, env);
  // Fail closed: a badge issued without the check means nothing.
  if (!files) return { ok: false, reason: "build-manifest-unavailable" };
  const want = buildProbePaths(files, challenge, BUILD_PROBE_COUNT);
  if (!want.length) return { ok: false, reason: "build-no-probe" };
  if (!proof || typeof proof !== "object") return { ok: false, reason: "build-missing" };
  for (const path of want) {
    if (typeof proof[path] !== "string" || proof[path] !== files[path]) {
      return { ok: false, reason: "build-mismatch" };
    }
  }
  return { ok: true, probed: want.length };
}

function verifyChallenge(env, pubkey, challenge) {
  const key = challengeKey(env);
  if (!key || !isHex64(pubkey) || typeof challenge !== "string") return false;
  const parts = challenge.split(".");
  if (parts.length !== 3) return false;
  const [nonce, expStr, mac] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const want = bytesToHex(hmac(sha256, key, utf8ToBytes(`${nonce}:${exp}:${pubkey}`)));
  return timingSafeEqual(mac, want);
}

// Both platforms bind to a hash of the challenge: Play Integrity requestHash, App Attest clientDataHash.
function challengeHash(challenge) {
  return sha256(utf8ToBytes(challenge));
}

// Minimal CBOR (App Attest objects only: maps, arrays, byte/text strings, ints).

function cborDecode(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const maxDepth = 8;
  let pos = 0;

  function need(n) {
    if (n < 0 || pos + n > bytes.length) throw new Error("cbor truncated");
  }

  function readLength(info) {
    if (info < 24) return info;
    if (info === 24) { need(1); return bytes[pos++]; }
    if (info === 25) { need(2); const v = view.getUint16(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = view.getUint32(pos); pos += 4; return v; }
    if (info === 27) {
      need(8);
      const hi = view.getUint32(pos), lo = view.getUint32(pos + 4);
      pos += 8;
      const v = hi * 4294967296 + lo;
      if (!Number.isSafeInteger(v)) throw new Error("cbor length too large");
      return v;
    }
    throw new Error("cbor indefinite length");
  }

  function readItem(depth = 0) {
    if (depth > maxDepth) throw new Error("cbor depth exceeded");
    need(1);
    const initial = bytes[pos++];
    const major = initial >> 5;
    const info = initial & 0x1f;
    switch (major) {
      case 0: return readLength(info);
      case 1: return -1 - readLength(info);
      case 2: {
        const len = readLength(info);
        need(len);
        const out = bytes.slice(pos, pos + len);
        pos += len;
        return out;
      }
      case 3: {
        const len = readLength(info);
        need(len);
        const out = new TextDecoder().decode(bytes.subarray(pos, pos + len));
        pos += len;
        return out;
      }
      case 4: {
        const len = readLength(info);
        need(len);
        const arr = [];
        for (let i = 0; i < len; i++) arr.push(readItem(depth + 1));
        return arr;
      }
      case 5: {
        const len = readLength(info);
        need(len * 2);
        const map = new Map();
        for (let i = 0; i < len; i++) {
          const k = readItem(depth + 1);
          map.set(typeof k === "string" ? k : String(k), readItem(depth + 1));
        }
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error("cbor unsupported simple value");
      default:
        throw new Error("cbor unsupported major type");
    }
  }

  const value = readItem();
  return value;
}

// Returns { tag, headerLen, len, start, end, content } for the TLV at `pos`.
function derRead(bytes, pos) {
  if (pos + 2 > bytes.length) throw new Error("der truncated");
  const tag = bytes[pos];
  let i = pos + 1;
  let len = bytes[i++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error("der bad length");
    if (i + n > bytes.length) throw new Error("der truncated");
    if (bytes[i] === 0) throw new Error("der bad length");
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + bytes[i++];
    if (len < 128) throw new Error("der bad length");
  }
  const start = i;
  const end = start + len;
  if (end > bytes.length) throw new Error("der truncated");
  return { tag, headerLen: start - pos, len, start, end, content: bytes.subarray(start, end) };
}

function derChildren(bytes) {
  const out = [];
  let pos = 0;
  while (pos < bytes.length) {
    const tlv = derRead(bytes, pos);
    if (tlv.end <= pos) throw new Error("der bad length");
    out.push({ ...tlv, raw: bytes.subarray(pos, tlv.end) });
    pos = tlv.end;
  }
  return out;
}

function parseAsn1Time(tlv) {
  if (!tlv || (tlv.tag !== 0x17 && tlv.tag !== 0x18)) throw new Error("cert bad time tag");
  const s = new TextDecoder().decode(tlv.content);
  let m;
  if (tlv.tag === 0x17) {
    m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s);
    if (!m) throw new Error("cert bad utctime");
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }
  m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(s);
  if (!m) throw new Error("cert bad generalizedtime");
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

function parseValidity(validityRaw) {
  if (!validityRaw) throw new Error("cert missing validity");
  const seq = derRead(validityRaw, 0);
  if (seq.tag !== 0x30) throw new Error("cert validity not a sequence");
  const times = derChildren(validityRaw.subarray(seq.start, seq.end));
  if (times.length !== 2) throw new Error("cert validity bad length");
  const notBefore = parseAsn1Time(times[0]);
  const notAfter = parseAsn1Time(times[1]);
  if (!Number.isFinite(notBefore) || !Number.isFinite(notAfter) || notBefore > notAfter) {
    throw new Error("cert validity range invalid");
  }
  return { notBefore, notAfter };
}

// Extracts the signed TBS bytes, signature, SPKI and extensions by OID.
function parseCertificate(der) {
  const cert = derRead(der, 0);
  if (cert.tag !== 0x30) throw new Error("cert not a sequence");
  const top = derChildren(der.subarray(cert.start, cert.end));
  if (top.length < 3) throw new Error("cert too short");
  const tbsRaw = top[0].raw;
  const sigAlgOid = derAlgorithmOid(top[1]);
  const sigBitString = top[2];
  if (sigBitString.tag !== 0x03 || sigBitString.len < 1) throw new Error("cert bad signature");
  const signature = sigBitString.content.subarray(1);

  const tbs = derChildren(tbsRaw.subarray(top[0].headerLen));
  let idx = 0;
  if (tbs[0] && tbs[0].tag === 0xa0) idx = 1;       // [0] EXPLICIT version
  const serial = tbs[idx];                           // serialNumber
  const issuer = tbs[idx + 2];                       // issuer Name
  const validity = tbs[idx + 3];
  const subject = tbs[idx + 4];                      // subject Name
  const spki = tbs[idx + 5];                         // SubjectPublicKeyInfo
  if (!serial || !issuer || !validity || !subject || !spki) throw new Error("cert missing fields");
  const { notBefore, notAfter } = parseValidity(validity.raw);

  const extensions = new Map();
  for (let i = idx + 6; i < tbs.length; i++) {
    if (tbs[i].tag !== 0xa3) continue;               // [3] EXPLICIT extensions
    const seq = derRead(tbs[i].raw, tbs[i].headerLen);
    for (const ext of derChildren(seq.content)) {
      const parts = derChildren(ext.content);
      if (!parts.length || parts[0].tag !== 0x06) continue;
      const oid = derOidToString(parts[0].content);
      const value = parts[parts.length - 1];
      if (value.tag === 0x04) extensions.set(oid, value.content);
    }
  }

  return {
    der,
    tbsRaw,
    signature,
    sigAlgOid,
    spkiDer: spki.raw,
    issuerRaw: issuer.raw,
    subjectRaw: subject.raw,
    validityRaw: validity.raw,
    notBefore,
    notAfter,
    extensions
  };
}

function derOidToString(content) {
  if (!content.length) return "";
  const parts = [Math.floor(content[0] / 40), content[0] % 40];
  let value = 0;
  for (let i = 1; i < content.length; i++) {
    value = value * 128 + (content[i] & 0x7f);
    if (!(content[i] & 0x80)) { parts.push(value); value = 0; }
  }
  return parts.join(".");
}

function derAlgorithmOid(tlv) {
  if (!tlv || tlv.tag !== 0x30) return "";
  const parts = derChildren(tlv.raw.subarray(tlv.headerLen));
  return parts.length && parts[0].tag === 0x06 ? derOidToString(parts[0].content) : "";
}

// The uncompressed EC point (0x04 || X || Y) inside a SubjectPublicKeyInfo.
function ecPointFromSpki(spkiDer) {
  const seq = derRead(spkiDer, 0);
  const children = derChildren(spkiDer.subarray(seq.start, seq.end));
  const bitString = children[children.length - 1];
  if (!bitString || bitString.tag !== 0x03 || bitString.len < 2) throw new Error("spki bad bit string");
  return bitString.content.subarray(1);
}

const CURVE_OIDS = { "1.2.840.10045.3.1.7": "P-256", "1.3.132.0.34": "P-384", "1.3.132.0.35": "P-521" };
const HASH_OIDS = {
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
  "1.2.840.10045.4.3.4": "SHA-512"
};
const CURVE_SIZES = { "P-256": 32, "P-384": 48, "P-521": 66 };

// The key's curve comes from its own SPKI; Apple's chain mixes sizes.
function curveFromSpki(spkiDer) {
  const seq = derRead(spkiDer, 0);
  const children = derChildren(spkiDer.subarray(seq.start, seq.end));
  if (!children.length || children[0].tag !== 0x30) return null;
  const alg = derChildren(children[0].raw.subarray(children[0].headerLen));
  if (alg.length < 2 || alg[1].tag !== 0x06) return null;
  return CURVE_OIDS[derOidToString(alg[1].content)] || null;
}

// WebCrypto wants r||s; X.509 carries a DER SEQUENCE of two INTEGERs.
function derSignatureToRaw(sig, size) {
  const seq = derRead(sig, 0);
  const [r, s] = derChildren(sig.subarray(seq.start, seq.end));
  if (!r || !s || r.tag !== 0x02 || s.tag !== 0x02) throw new Error("bad ecdsa signature");
  const out = new Uint8Array(size * 2);
  const put = (tlv, offset) => {
    let v = tlv.content;
    while (v.length > 1 && v[0] === 0) v = v.subarray(1);
    if (v.length > size) throw new Error("ecdsa component too long");
    out.set(v, offset + size - v.length);
  };
  put(r, 0);
  put(s, size);
  return out;
}

async function verifyCertSignature(child, issuerSpkiDer) {
  const curve = curveFromSpki(issuerSpkiDer);
  const hash = HASH_OIDS[child.sigAlgOid];
  if (!curve || !hash) return false;
  let key;
  try {
    key = await crypto.subtle.importKey(
      "spki", issuerSpkiDer, { name: "ECDSA", namedCurve: curve }, false, ["verify"]
    );
  } catch (_) {
    return false;
  }
  let raw;
  try { raw = derSignatureToRaw(child.signature, CURVE_SIZES[curve]); } catch (_) { return false; }
  return crypto.subtle.verify({ name: "ECDSA", hash }, key, raw, child.tbsRaw).catch(() => false);
}

function pemToDer(pem) {
  const body = String(pem || "")
    .replace(/\\[rn]/g, "\n")
    .replace(/-----[A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  if (!body || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
  try { return botBase64Decode(body); } catch (_) { return null; }
}

const APPLE_NONCE_OID = "1.2.840.113635.100.8.2";

// Root bundled by the apple-attest-root workflow so it can't be forgotten or mistyped; APPLE_APP_ATTEST_ROOT_CA overrides.
function appleRootDer(env) {
  return pemToDer((env && env.APPLE_APP_ATTEST_ROOT_CA) || APPLE_APP_ATTEST_ROOT_CA_PEM);
}

async function verifyAppAttest(env, { keyId, attestation, challenge }) {
  const teamId = (env && env.APPLE_TEAM_ID) || "";
  const bundleId = (env && env.APPLE_BUNDLE_ID) || "";
  const rootDer = appleRootDer(env);
  if (!teamId || !bundleId) return { ok: false, reason: "ios-not-configured" };
  // Parse the root first so a bad root reports as misconfiguration, not an attestation failure.
  let root = null;
  if (rootDer) { try { root = parseCertificate(rootDer); } catch (_) { root = null; } }
  if (!root) return { ok: false, reason: "ios-root-invalid" };
  if (typeof keyId !== "string" || typeof attestation !== "string"
    || keyId.length > 256 || attestation.length > 24576) {
    return { ok: false, reason: "malformed" };
  }

  let obj, keyIdBytes;
  try {
    const attBytes = base64UrlDecode(attestation);
    if (attBytes.length > 16384) return { ok: false, reason: "malformed" };
    obj = cborDecode(attBytes);
    keyIdBytes = base64UrlDecode(keyId);
  } catch (_) {
    return { ok: false, reason: "malformed" };
  }
  if (!(obj instanceof Map) || obj.get("fmt") !== "apple-appattest") {
    return { ok: false, reason: "bad-format" };
  }
  const attStmt = obj.get("attStmt");
  const authData = obj.get("authData");
  if (!(attStmt instanceof Map) || !(authData instanceof Uint8Array)) {
    return { ok: false, reason: "bad-format" };
  }
  const x5c = attStmt.get("x5c");
  if (!Array.isArray(x5c) || x5c.length !== 2) return { ok: false, reason: "bad-chain" };

  let credCert, chain;
  try {
    chain = x5c.map((c) => parseCertificate(c));
    credCert = chain[0];
  } catch (_) {
    return { ok: false, reason: "bad-chain" };
  }

  const nowMs = Date.now();
  // Chain: each certificate valid now and signed by the next, the last by Apple's root.
  for (let i = 0; i < chain.length; i++) {
    if (nowMs < chain[i].notBefore || nowMs > chain[i].notAfter) {
      return { ok: false, reason: "cert-expired" };
    }
    const issuerCert = i + 1 < chain.length ? chain[i + 1] : root;
    if (bytesToHex(chain[i].issuerRaw) !== bytesToHex(issuerCert.subjectRaw)) {
      return { ok: false, reason: i + 1 < chain.length ? "chain-issuer-mismatch" : "chain-root-mismatch" };
    }
    if (!(await verifyCertSignature(chain[i], issuerCert.spkiDer))) {
      return { ok: false, reason: "chain-signature" };
    }
  }

  // Apple's nonce is sha256(authData || sha256(challenge)), binding the cert to this enrollment.
  const expectedNonce = sha256(concatBytes(authData, challengeHash(challenge)));
  const ext = credCert.extensions.get(APPLE_NONCE_OID);
  if (!ext) return { ok: false, reason: "nonce-missing" };
  let extNonce;
  try {
    const seq = derRead(ext, 0);
    const inner = derChildren(seq.content);
    const tagged = inner.find((c) => c.tag === 0xa1) || inner[0];
    const octet = derChildren(tagged.content).find((c) => c.tag === 0x04);
    extNonce = octet ? octet.content : null;
  } catch (_) {
    return { ok: false, reason: "nonce-malformed" };
  }
  if (!extNonce || bytesToHex(extNonce) !== bytesToHex(expectedNonce)) {
    return { ok: false, reason: "nonce-mismatch" };
  }

  // keyId is the attested key's digest, so the device can't assert with a different key.
  let publicKeyPoint;
  try { publicKeyPoint = ecPointFromSpki(credCert.spkiDer); } catch (_) {
    return { ok: false, reason: "bad-key" };
  }
  if (bytesToHex(sha256(publicKeyPoint)) !== bytesToHex(keyIdBytes)) {
    return { ok: false, reason: "keyid-mismatch" };
  }

  // authData: rpIdHash(32) || flags(1) || counter(4) || aaguid(16) || credIdLen(2) || credId
  if (authData.length < 55) return { ok: false, reason: "authdata-short" };
  const rpIdHash = authData.subarray(0, 32);
  if (bytesToHex(rpIdHash) !== bytesToHex(sha256(utf8ToBytes(`${teamId}.${bundleId}`)))) {
    return { ok: false, reason: "app-mismatch" };
  }
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  if (counter !== 0) return { ok: false, reason: "counter-not-zero" };
  const aaguid = new TextDecoder().decode(authData.subarray(37, 53)).replace(/\0+$/, "");
  const allowDevelopment = env && env.APPLE_APP_ATTEST_ALLOW_DEVELOPMENT === "1";
  if (aaguid !== "appattest" && !(allowDevelopment && aaguid === "appattestdevelop")) {
    return { ok: false, reason: "environment-mismatch" };
  }
  const credIdLen = (authData[53] << 8) | authData[54];
  const credId = authData.subarray(55, 55 + credIdLen);
  if (credIdLen !== keyIdBytes.length || bytesToHex(credId) !== bytesToHex(keyIdBytes)) {
    return { ok: false, reason: "credid-mismatch" };
  }

  return { ok: true, deviceId: bytesToHex(sha256(keyIdBytes)) };
}

async function googleAccessToken(env) {
  const email = env && env.PLAY_INTEGRITY_SA_EMAIL;
  const pem = env && env.PLAY_INTEGRITY_SA_KEY;
  if (!email || !pem) return null;
  const der = pemToDer(pem);
  if (!der) return null;
  let key;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
    );
  } catch (_) {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(utf8ToBytes(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64UrlEncode(utf8ToBytes(JSON.stringify({
    iss: email,
    scope: "https://www.googleapis.com/auth/playintegrity",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  })));
  const signingInput = `${header}.${claims}`;
  const sig = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, utf8ToBytes(signingInput)
  ));
  const assertion = `${signingInput}.${base64UrlEncode(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  return body && typeof body.access_token === "string" ? body.access_token : null;
}

function normalizeCertDigest(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const hex = s.replace(/:/g, "").toLowerCase();
  if (/^[0-9a-f]{64}$/.test(hex)) return base64UrlEncode(hexToBytes(hex));
  return s.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function playIntegrityChallengeBound(details, challenge) {
  const want = base64UrlEncode(challengeHash(challenge));
  const strip = (v) => (typeof v === "string" ? v.replace(/=+$/, "") : null);
  return strip(details && details.nonce) === want || strip(details && details.requestHash) === want;
}

async function verifyPlayIntegrity(env, { token, challenge }) {
  const packageName = env && env.ANDROID_PACKAGE_NAME;
  const certDigests = String((env && env.ANDROID_CERT_SHA256) || "")
    .split(",").map(normalizeCertDigest).filter(Boolean);
  if (!packageName || certDigests.length === 0) return { ok: false, reason: "android-not-configured" };
  if (typeof token !== "string" || !token) return { ok: false, reason: "malformed" };

  const accessToken = await googleAccessToken(env);
  if (!accessToken) return { ok: false, reason: "android-credentials" };

  const res = await fetch(
    `https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ integrity_token: token })
    }
  );
  if (!res.ok) return { ok: false, reason: "decode-failed" };
  const body = await res.json().catch(() => null);
  const payload = body && body.tokenPayloadExternal;
  if (!payload) return { ok: false, reason: "decode-failed" };

  const details = payload.requestDetails || {};
  if (details.requestPackageName !== packageName) return { ok: false, reason: "package-mismatch" };
  // The challenge binds the verdict to this enrollment; classic requests echo `nonce`, standard ones `requestHash`.
  if (!playIntegrityChallengeBound(details, challenge)) {
    return { ok: false, reason: "challenge-mismatch" };
  }
  const issuedMs = Number(details.timestampMillis);
  if (!Number.isFinite(issuedMs) || Math.abs(Date.now() - issuedMs) > CHALLENGE_TTL_MS) {
    return { ok: false, reason: "stale-verdict" };
  }

  const app = payload.appIntegrity || {};
  if (app.appRecognitionVerdict !== "PLAY_RECOGNIZED") return { ok: false, reason: "app-not-recognized" };
  if (app.packageName !== packageName) return { ok: false, reason: "package-mismatch" };
  const digests = (Array.isArray(app.certificateSha256Digest) ? app.certificateSha256Digest : [])
    .map(normalizeCertDigest).filter(Boolean);
  if (!digests.some((d) => certDigests.includes(d))) return { ok: false, reason: "signature-mismatch" };

  const device = payload.deviceIntegrity || {};
  const verdicts = Array.isArray(device.deviceRecognitionVerdict) ? device.deviceRecognitionVerdict : [];
  if (!verdicts.includes("MEETS_DEVICE_INTEGRITY")) return { ok: false, reason: "device-integrity" };

  // Without a stable per-install id the cap falls back to the per-request token digest, so the verdict is the primary defense.
  const account = payload.accountDetails || {};
  const stable = (device.recentDeviceActivity && device.recentDeviceActivity.deviceActivityLevel)
    || account.appLicensingVerdict || "";
  return { ok: true, deviceId: bytesToHex(sha256(utf8ToBytes(`android:${packageName}:${stable}:${token.slice(0, 64)}`))) };
}

let schemaReady = false;

async function ensureAttestSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS app_attestations (" +
      "pubkey TEXT PRIMARY KEY, platform TEXT NOT NULL, tier TEXT NOT NULL, " +
      "device_id TEXT, attested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, " +
      "revoked_at INTEGER NOT NULL DEFAULT 0, reason TEXT)"
    ),
    db.prepare("CREATE INDEX IF NOT EXISTS app_attestations_device ON app_attestations (device_id, attested_at)"),
    db.prepare("CREATE INDEX IF NOT EXISTS app_attestations_at ON app_attestations (attested_at)")
  ]);
  // Duplicate-column error on an already-migrated table is the success case.
  try { await db.prepare("ALTER TABLE app_attestations ADD COLUMN reason TEXT").run(); } catch (_) { }
  try { await db.prepare("ALTER TABLE app_attestations ADD COLUMN ip TEXT").run(); } catch (_) { }
  try { await db.prepare("ALTER TABLE app_attestations ADD COLUMN asn INTEGER").run(); } catch (_) { }
  try {
    await db.batch([
      db.prepare("CREATE INDEX IF NOT EXISTS app_attestations_ip ON app_attestations (ip, attested_at)"),
      db.prepare("CREATE INDEX IF NOT EXISTS app_attestations_asn ON app_attestations (asn, attested_at)")
    ]);
  } catch (_) { }
  schemaReady = true;
}

function attestDb(env) {
  const db = env && env.DB_CHANNELS;
  return db && typeof db.prepare === "function" ? db : null;
}

async function deviceAtCap(db, deviceId, pubkey) {
  if (!deviceId) return false;
  const since = Date.now() - DEVICE_WINDOW_MS;
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM app_attestations WHERE device_id = ? AND pubkey != ? AND attested_at > ? AND revoked_at = 0"
  ).bind(deviceId, pubkey, since).first();
  return !!row && Number(row.n) >= MAX_PUBKEYS_PER_DEVICE;
}

async function challengedSourceAtCap(db, env, { ip, asn, pubkey }) {
  const caps = challengedCaps(env);
  const since = Date.now() - caps.windowMs;
  if (caps.ip > 0 && typeof ip === "string" && ip) {
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM app_attestations WHERE tier = 'challenged' AND ip = ? AND pubkey != ? AND attested_at > ?"
    ).bind(ip, pubkey, since).first();
    if (row && Number(row.n) >= caps.ip) return "ip";
  }
  if (caps.asn > 0 && Number.isFinite(asn) && asn > 0) {
    const row = await db.prepare(
      "SELECT COUNT(*) AS n FROM app_attestations WHERE tier = 'challenged' AND asn = ? AND pubkey != ? AND attested_at > ?"
    ).bind(asn, pubkey, since).first();
    if (row && Number(row.n) >= caps.asn) return "asn";
  }
  return null;
}

async function recordAttestation(db, { pubkey, platform, tier, deviceId, expiresAt, reason, ip, asn }) {
  const now = Date.now();
  await db.prepare(
    "INSERT INTO app_attestations (pubkey, platform, tier, device_id, attested_at, expires_at, revoked_at, reason, ip, asn) " +
    "VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET " +
    "platform = excluded.platform, tier = excluded.tier, device_id = excluded.device_id, " +
    "attested_at = excluded.attested_at, expires_at = excluded.expires_at, revoked_at = 0, reason = excluded.reason, " +
    "ip = excluded.ip, asn = excluded.asn"
  ).bind(pubkey, platform, tier, deviceId || null, now, expiresAt, reason || null,
    typeof ip === "string" && ip ? ip.slice(0, 64) : null,
    Number.isFinite(asn) && asn > 0 ? asn : null).run();
}

async function lookupAttestations(db, pubkeys) {
  if (!Array.isArray(pubkeys) || pubkeys.length === 0) return [];
  const clean = pubkeys.filter(isHex64).slice(0, 200);
  if (clean.length === 0) return [];
  const ph = clean.map(() => "?").join(",");
  const res = await db.prepare(
    "SELECT pubkey, platform, tier, expires_at FROM app_attestations " +
    `WHERE pubkey IN (${ph}) AND revoked_at = 0 AND expires_at > ?`
  ).bind(...clean, Date.now()).all();
  return (res && res.results) || [];
}

// Clients pull revocations; otherwise a badge stays valid for its whole term.
async function listRevoked(db, since) {
  const res = await db.prepare(
    "SELECT pubkey, revoked_at FROM app_attestations WHERE revoked_at > ? ORDER BY revoked_at ASC LIMIT 5000"
  ).bind(Number.isFinite(since) ? since : 0).all();
  return (res && res.results) || [];
}

async function revokeAttestation(db, pubkey) {
  await db.prepare("UPDATE app_attestations SET revoked_at = ? WHERE pubkey = ? AND revoked_at = 0")
    .bind(Date.now(), pubkey).run();
}

async function isRevoked(db, pubkey) {
  const row = await db.prepare("SELECT revoked_at FROM app_attestations WHERE pubkey = ?")
    .bind(pubkey).first();
  return !!row && Number(row.revoked_at) > 0;
}

export {
  BADGE_TAG,
  BADGE_TTL_DAYS,
  CHALLENGED_BADGE_TTL_DAYS,
  badgeTtlDays,
  challengedCaps,
  challengedSourceAtCap,
  PLATFORMS,
  ATTESTED_PLATFORMS,
  MAX_PUBKEYS_PER_DEVICE,
  normalizeCertDigest,
  authoritySecret,
  authorityPubkey,
  normalizeAuthorityPubkey,
  issueBadge,
  verifyBadge,
  issueChallenge,
  verifyChallenge,
  enrollPowBits,
  enrollPowOk,
  powBitsForId,
  buildManifestFiles,
  buildProbePaths,
  verifyBuildProof,
  challengeHash,
  verifyAppAttest,
  verifyPlayIntegrity,
  playIntegrityChallengeBound,
  attestDb,
  ensureAttestSchema,
  deviceAtCap,
  recordAttestation,
  lookupAttestations,
  listRevoked,
  revokeAttestation,
  isRevoked,
  base64UrlEncode,
  base64UrlDecode,
  cborDecode,
  derRead,
  derChildren,
  parseCertificate,
  derSignatureToRaw,
  ecPointFromSpki,
  curveFromSpki,
  verifyCertSignature,
  pemToDer
};
