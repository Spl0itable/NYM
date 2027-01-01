// Shared worker infrastructure for the Nymchat Pages Functions.
// Vendored crypto (secp256k1/schnorr, hashing), Nostr event + NIP-44/NIP-59
// helpers, request auth and CORS gating used by both the bot and storage endpoints.
//
// VENDORED-CRYPTO PROVENANCE (see SECURITY.md): the primitives below are
// bundled copies of @noble/hashes and @noble/curves (the `node_modules/...`
// path comments mark each vendored section) plus NIP-44/NIP-59 helpers in the
// style of nostr-tools. Because they are vendored, dependency scanners will
// NOT surface upstream security advisories for them — when an advisory lands
// for @noble/curves, @noble/hashes, or nostr-tools, re-vendor this file from
// the patched release and record the version here.

// node_modules/@noble/hashes/esm/crypto.js
var crypto = typeof globalThis === "object" && "crypto" in globalThis ? globalThis.crypto : void 0;

// node_modules/@noble/hashes/esm/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function anumber(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
function abytes(b, ...lengths) {
  if (!isBytes(b))
    throw new Error("Uint8Array expected");
  if (lengths.length > 0 && !lengths.includes(b.length))
    throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
}
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new Error("Hash should be wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out);
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
var hasHexBuiltin = /* @__PURE__ */ (() => (
  // @ts-ignore
  typeof Uint8Array.from([]).toHex === "function" && typeof Uint8Array.fromHex === "function"
))();
var hexes = /* @__PURE__ */ Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
function bytesToHex(bytes) {
  abytes(bytes);
  if (hasHexBuiltin)
    return bytes.toHex();
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += hexes[bytes[i]];
  }
  return hex;
}
var asciis = { _0: 48, _9: 57, A: 65, F: 70, a: 97, f: 102 };
function asciiToBase16(ch) {
  if (ch >= asciis._0 && ch <= asciis._9)
    return ch - asciis._0;
  if (ch >= asciis.A && ch <= asciis.F)
    return ch - (asciis.A - 10);
  if (ch >= asciis.a && ch <= asciis.f)
    return ch - (asciis.a - 10);
  return;
}
function hexToBytes(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  if (hasHexBuiltin)
    return Uint8Array.fromHex(hex);
  const hl = hex.length;
  const al = hl / 2;
  if (hl % 2)
    throw new Error("hex string expected, got unpadded hex of length " + hl);
  const array = new Uint8Array(al);
  for (let ai = 0, hi = 0; ai < al; ai++, hi += 2) {
    const n1 = asciiToBase16(hex.charCodeAt(hi));
    const n2 = asciiToBase16(hex.charCodeAt(hi + 1));
    if (n1 === void 0 || n2 === void 0) {
      const char = hex[hi] + hex[hi + 1];
      throw new Error('hex string expected, got non-hex character "' + char + '" at index ' + hi);
    }
    array[ai] = n1 * 16 + n2;
  }
  return array;
}
function utf8ToBytes(str) {
  if (typeof str !== "string")
    throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(str));
}
function toBytes(data) {
  if (typeof data === "string")
    data = utf8ToBytes(data);
  abytes(data);
  return data;
}
function concatBytes(...arrays) {
  let sum = 0;
  for (let i = 0; i < arrays.length; i++) {
    const a = arrays[i];
    abytes(a);
    sum += a.length;
  }
  const res = new Uint8Array(sum);
  for (let i = 0, pad = 0; i < arrays.length; i++) {
    const a = arrays[i];
    res.set(a, pad);
    pad += a.length;
  }
  return res;
}
var Hash = class {
};
function createHasher(hashCons) {
  const hashC = (msg) => hashCons().update(toBytes(msg)).digest();
  const tmp = hashCons();
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = () => hashCons();
  return hashC;
}
function randomBytes(bytesLength = 32) {
  if (crypto && typeof crypto.getRandomValues === "function") {
    return crypto.getRandomValues(new Uint8Array(bytesLength));
  }
  if (crypto && typeof crypto.randomBytes === "function") {
    return Uint8Array.from(crypto.randomBytes(bytesLength));
  }
  throw new Error("crypto.getRandomValues must be defined");
}

// node_modules/@noble/hashes/esm/_md.js
function setBigUint64(view, byteOffset, value, isLE) {
  if (typeof view.setBigUint64 === "function")
    return view.setBigUint64(byteOffset, value, isLE);
  const _32n = BigInt(32);
  const _u32_max = BigInt(4294967295);
  const wh = Number(value >> _32n & _u32_max);
  const wl = Number(value & _u32_max);
  const h = isLE ? 4 : 0;
  const l = isLE ? 0 : 4;
  view.setUint32(byteOffset + h, wh, isLE);
  view.setUint32(byteOffset + l, wl, isLE);
}
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
var HashMD = class extends Hash {
  constructor(blockLen, outputLen, padOffset, isLE) {
    super();
    this.finished = false;
    this.length = 0;
    this.pos = 0;
    this.destroyed = false;
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    data = toBytes(data);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        continue;
      }
      buffer.set(data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
      }
    }
    this.length += data.length;
    this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    clean(this.buffer.subarray(pos));
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      pos = 0;
    }
    for (let i = pos; i < blockLen; i++)
      buffer[i] = 0;
    setBigUint64(view, blockLen - 8, BigInt(this.length * 8), isLE);
    this.process(view, 0);
    const oview = createView(out);
    const len = this.outputLen;
    if (len % 4)
      throw new Error("_sha2: outputLen should be aligned to 32bit");
    const outLen = len / 4;
    const state = this.get();
    if (outLen > state.length)
      throw new Error("_sha2: outputLen bigger than state");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneInto(to) {
    to || (to = new this.constructor());
    to.set(...this.get());
    const { blockLen, buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (length % blockLen)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);

// node_modules/@noble/hashes/esm/sha2.js
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var SHA256 = class extends HashMD {
  constructor(outputLen = 32) {
    super(64, outputLen, 8, false);
    this.A = SHA256_IV[0] | 0;
    this.B = SHA256_IV[1] | 0;
    this.C = SHA256_IV[2] | 0;
    this.D = SHA256_IV[3] | 0;
    this.E = SHA256_IV[4] | 0;
    this.F = SHA256_IV[5] | 0;
    this.G = SHA256_IV[6] | 0;
    this.H = SHA256_IV[7] | 0;
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var sha256 = /* @__PURE__ */ createHasher(() => new SHA256());

// node_modules/@noble/hashes/esm/hmac.js
var HMAC = class extends Hash {
  constructor(hash, _key) {
    super();
    this.finished = false;
    this.destroyed = false;
    ahash(hash);
    const key = toBytes(_key);
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("Expected instance of class which extends utils.Hash");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf) {
    aexists(this);
    this.iHash.update(buf);
    return this;
  }
  digestInto(out) {
    aexists(this);
    abytes(out, this.outputLen);
    this.finished = true;
    this.iHash.digestInto(out);
    this.oHash.update(out);
    this.oHash.digestInto(out);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to || (to = Object.create(Object.getPrototypeOf(this), {}));
    const { oHash, iHash, finished, destroyed, blockLen, outputLen } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
var hmac = (hash, key, message) => new HMAC(hash, key).update(message).digest();
hmac.create = (hash, key) => new HMAC(hash, key);

// node_modules/@noble/curves/esm/utils.js
var _0n = /* @__PURE__ */ BigInt(0);
var _1n = /* @__PURE__ */ BigInt(1);
function _abool2(value, title = "") {
  if (typeof value !== "boolean") {
    const prefix = title && `"${title}"`;
    throw new Error(prefix + "expected boolean, got type=" + typeof value);
  }
  return value;
}
function _abytes2(value, length, title = "") {
  const bytes = isBytes(value);
  const len = value?.length;
  const needsLen = length !== void 0;
  if (!bytes || needsLen && len !== length) {
    const prefix = title && `"${title}" `;
    const ofLen = needsLen ? ` of length ${length}` : "";
    const got = bytes ? `length=${len}` : `type=${typeof value}`;
    throw new Error(prefix + "expected Uint8Array" + ofLen + ", got " + got);
  }
  return value;
}
function numberToHexUnpadded(num2) {
  const hex = num2.toString(16);
  return hex.length & 1 ? "0" + hex : hex;
}
function hexToNumber(hex) {
  if (typeof hex !== "string")
    throw new Error("hex string expected, got " + typeof hex);
  return hex === "" ? _0n : BigInt("0x" + hex);
}
function bytesToNumberBE(bytes) {
  return hexToNumber(bytesToHex(bytes));
}
function bytesToNumberLE(bytes) {
  abytes(bytes);
  return hexToNumber(bytesToHex(Uint8Array.from(bytes).reverse()));
}
function numberToBytesBE(n, len) {
  return hexToBytes(n.toString(16).padStart(len * 2, "0"));
}
function numberToBytesLE(n, len) {
  return numberToBytesBE(n, len).reverse();
}
function ensureBytes(title, hex, expectedLength) {
  let res;
  if (typeof hex === "string") {
    try {
      res = hexToBytes(hex);
    } catch (e) {
      throw new Error(title + " must be hex string or Uint8Array, cause: " + e);
    }
  } else if (isBytes(hex)) {
    res = Uint8Array.from(hex);
  } else {
    throw new Error(title + " must be hex string or Uint8Array");
  }
  const len = res.length;
  if (typeof expectedLength === "number" && len !== expectedLength)
    throw new Error(title + " of length " + expectedLength + " expected, got " + len);
  return res;
}
var isPosBig = (n) => typeof n === "bigint" && _0n <= n;
function inRange(n, min, max) {
  return isPosBig(n) && isPosBig(min) && isPosBig(max) && min <= n && n < max;
}
function aInRange(title, n, min, max) {
  if (!inRange(n, min, max))
    throw new Error("expected valid " + title + ": " + min + " <= n < " + max + ", got " + n);
}
function bitLen(n) {
  let len;
  for (len = 0; n > _0n; n >>= _1n, len += 1)
    ;
  return len;
}
var bitMask = (n) => (_1n << BigInt(n)) - _1n;
function createHmacDrbg(hashLen, qByteLen, hmacFn) {
  if (typeof hashLen !== "number" || hashLen < 2)
    throw new Error("hashLen must be a number");
  if (typeof qByteLen !== "number" || qByteLen < 2)
    throw new Error("qByteLen must be a number");
  if (typeof hmacFn !== "function")
    throw new Error("hmacFn must be a function");
  const u8n = (len) => new Uint8Array(len);
  const u8of = (byte) => Uint8Array.of(byte);
  let v = u8n(hashLen);
  let k = u8n(hashLen);
  let i = 0;
  const reset = () => {
    v.fill(1);
    k.fill(0);
    i = 0;
  };
  const h = (...b) => hmacFn(k, v, ...b);
  const reseed = (seed = u8n(0)) => {
    k = h(u8of(0), seed);
    v = h();
    if (seed.length === 0)
      return;
    k = h(u8of(1), seed);
    v = h();
  };
  const gen = () => {
    if (i++ >= 1e3)
      throw new Error("drbg: tried 1000 values");
    let len = 0;
    const out = [];
    while (len < qByteLen) {
      v = h();
      const sl = v.slice();
      out.push(sl);
      len += v.length;
    }
    return concatBytes(...out);
  };
  const genUntil = (seed, pred) => {
    reset();
    reseed(seed);
    let res = void 0;
    while (!(res = pred(gen())))
      reseed();
    reset();
    return res;
  };
  return genUntil;
}
function _validateObject(object, fields, optFields = {}) {
  if (!object || typeof object !== "object")
    throw new Error("expected valid options object");
  function checkField(fieldName, expectedType, isOpt) {
    const val = object[fieldName];
    if (isOpt && val === void 0)
      return;
    const current = typeof val;
    if (current !== expectedType || val === null)
      throw new Error(`param "${fieldName}" is invalid: expected ${expectedType}, got ${current}`);
  }
  Object.entries(fields).forEach(([k, v]) => checkField(k, v, false));
  Object.entries(optFields).forEach(([k, v]) => checkField(k, v, true));
}
function memoized(fn) {
  const map = /* @__PURE__ */ new WeakMap();
  return (arg, ...args) => {
    const val = map.get(arg);
    if (val !== void 0)
      return val;
    const computed = fn(arg, ...args);
    map.set(arg, computed);
    return computed;
  };
}

// node_modules/@noble/curves/esm/abstract/modular.js
var _0n2 = BigInt(0);
var _1n2 = BigInt(1);
var _2n = /* @__PURE__ */ BigInt(2);
var _3n = /* @__PURE__ */ BigInt(3);
var _4n = /* @__PURE__ */ BigInt(4);
var _5n = /* @__PURE__ */ BigInt(5);
var _7n = /* @__PURE__ */ BigInt(7);
var _8n = /* @__PURE__ */ BigInt(8);
var _9n = /* @__PURE__ */ BigInt(9);
var _16n = /* @__PURE__ */ BigInt(16);
function mod(a, b) {
  const result = a % b;
  return result >= _0n2 ? result : b + result;
}
function pow2(x, power, modulo) {
  let res = x;
  while (power-- > _0n2) {
    res *= res;
    res %= modulo;
  }
  return res;
}
function invert(number, modulo) {
  if (number === _0n2)
    throw new Error("invert: expected non-zero number");
  if (modulo <= _0n2)
    throw new Error("invert: expected positive modulus, got " + modulo);
  let a = mod(number, modulo);
  let b = modulo;
  let x = _0n2, y = _1n2, u = _1n2, v = _0n2;
  while (a !== _0n2) {
    const q = b / a;
    const r = b % a;
    const m = x - u * q;
    const n = y - v * q;
    b = a, a = r, x = u, y = v, u = m, v = n;
  }
  const gcd = b;
  if (gcd !== _1n2)
    throw new Error("invert: does not exist");
  return mod(x, modulo);
}
function assertIsSquare(Fp, root, n) {
  if (!Fp.eql(Fp.sqr(root), n))
    throw new Error("Cannot find square root");
}
function sqrt3mod4(Fp, n) {
  const p1div4 = (Fp.ORDER + _1n2) / _4n;
  const root = Fp.pow(n, p1div4);
  assertIsSquare(Fp, root, n);
  return root;
}
function sqrt5mod8(Fp, n) {
  const p5div8 = (Fp.ORDER - _5n) / _8n;
  const n2 = Fp.mul(n, _2n);
  const v = Fp.pow(n2, p5div8);
  const nv = Fp.mul(n, v);
  const i = Fp.mul(Fp.mul(nv, _2n), v);
  const root = Fp.mul(nv, Fp.sub(i, Fp.ONE));
  assertIsSquare(Fp, root, n);
  return root;
}
function sqrt9mod16(P) {
  const Fp_ = Field(P);
  const tn = tonelliShanks(P);
  const c1 = tn(Fp_, Fp_.neg(Fp_.ONE));
  const c2 = tn(Fp_, c1);
  const c3 = tn(Fp_, Fp_.neg(c1));
  const c4 = (P + _7n) / _16n;
  return (Fp, n) => {
    let tv1 = Fp.pow(n, c4);
    let tv2 = Fp.mul(tv1, c1);
    const tv3 = Fp.mul(tv1, c2);
    const tv4 = Fp.mul(tv1, c3);
    const e1 = Fp.eql(Fp.sqr(tv2), n);
    const e2 = Fp.eql(Fp.sqr(tv3), n);
    tv1 = Fp.cmov(tv1, tv2, e1);
    tv2 = Fp.cmov(tv4, tv3, e2);
    const e3 = Fp.eql(Fp.sqr(tv2), n);
    const root = Fp.cmov(tv1, tv2, e3);
    assertIsSquare(Fp, root, n);
    return root;
  };
}
function tonelliShanks(P) {
  if (P < _3n)
    throw new Error("sqrt is not defined for small field");
  let Q = P - _1n2;
  let S = 0;
  while (Q % _2n === _0n2) {
    Q /= _2n;
    S++;
  }
  let Z = _2n;
  const _Fp = Field(P);
  while (FpLegendre(_Fp, Z) === 1) {
    if (Z++ > 1e3)
      throw new Error("Cannot find square root: probably non-prime P");
  }
  if (S === 1)
    return sqrt3mod4;
  let cc = _Fp.pow(Z, Q);
  const Q1div2 = (Q + _1n2) / _2n;
  return function tonelliSlow(Fp, n) {
    if (Fp.is0(n))
      return n;
    if (FpLegendre(Fp, n) !== 1)
      throw new Error("Cannot find square root");
    let M = S;
    let c = Fp.mul(Fp.ONE, cc);
    let t = Fp.pow(n, Q);
    let R = Fp.pow(n, Q1div2);
    while (!Fp.eql(t, Fp.ONE)) {
      if (Fp.is0(t))
        return Fp.ZERO;
      let i = 1;
      let t_tmp = Fp.sqr(t);
      while (!Fp.eql(t_tmp, Fp.ONE)) {
        i++;
        t_tmp = Fp.sqr(t_tmp);
        if (i === M)
          throw new Error("Cannot find square root");
      }
      const exponent = _1n2 << BigInt(M - i - 1);
      const b = Fp.pow(c, exponent);
      M = i;
      c = Fp.sqr(b);
      t = Fp.mul(t, c);
      R = Fp.mul(R, b);
    }
    return R;
  };
}
function FpSqrt(P) {
  if (P % _4n === _3n)
    return sqrt3mod4;
  if (P % _8n === _5n)
    return sqrt5mod8;
  if (P % _16n === _9n)
    return sqrt9mod16(P);
  return tonelliShanks(P);
}
var FIELD_FIELDS = [
  "create",
  "isValid",
  "is0",
  "neg",
  "inv",
  "sqrt",
  "sqr",
  "eql",
  "add",
  "sub",
  "mul",
  "pow",
  "div",
  "addN",
  "subN",
  "mulN",
  "sqrN"
];
function validateField(field) {
  const initial = {
    ORDER: "bigint",
    MASK: "bigint",
    BYTES: "number",
    BITS: "number"
  };
  const opts = FIELD_FIELDS.reduce((map, val) => {
    map[val] = "function";
    return map;
  }, initial);
  _validateObject(field, opts);
  return field;
}
function FpPow(Fp, num2, power) {
  if (power < _0n2)
    throw new Error("invalid exponent, negatives unsupported");
  if (power === _0n2)
    return Fp.ONE;
  if (power === _1n2)
    return num2;
  let p = Fp.ONE;
  let d = num2;
  while (power > _0n2) {
    if (power & _1n2)
      p = Fp.mul(p, d);
    d = Fp.sqr(d);
    power >>= _1n2;
  }
  return p;
}
function FpInvertBatch(Fp, nums, passZero = false) {
  const inverted = new Array(nums.length).fill(passZero ? Fp.ZERO : void 0);
  const multipliedAcc = nums.reduce((acc, num2, i) => {
    if (Fp.is0(num2))
      return acc;
    inverted[i] = acc;
    return Fp.mul(acc, num2);
  }, Fp.ONE);
  const invertedAcc = Fp.inv(multipliedAcc);
  nums.reduceRight((acc, num2, i) => {
    if (Fp.is0(num2))
      return acc;
    inverted[i] = Fp.mul(acc, inverted[i]);
    return Fp.mul(acc, num2);
  }, invertedAcc);
  return inverted;
}
function FpLegendre(Fp, n) {
  const p1mod2 = (Fp.ORDER - _1n2) / _2n;
  const powered = Fp.pow(n, p1mod2);
  const yes = Fp.eql(powered, Fp.ONE);
  const zero = Fp.eql(powered, Fp.ZERO);
  const no = Fp.eql(powered, Fp.neg(Fp.ONE));
  if (!yes && !zero && !no)
    throw new Error("invalid Legendre symbol result");
  return yes ? 1 : zero ? 0 : -1;
}
function nLength(n, nBitLength) {
  if (nBitLength !== void 0)
    anumber(nBitLength);
  const _nBitLength = nBitLength !== void 0 ? nBitLength : n.toString(2).length;
  const nByteLength = Math.ceil(_nBitLength / 8);
  return { nBitLength: _nBitLength, nByteLength };
}
function Field(ORDER, bitLenOrOpts, isLE = false, opts = {}) {
  if (ORDER <= _0n2)
    throw new Error("invalid field: expected ORDER > 0, got " + ORDER);
  let _nbitLength = void 0;
  let _sqrt = void 0;
  let modFromBytes = false;
  let allowedLengths = void 0;
  if (typeof bitLenOrOpts === "object" && bitLenOrOpts != null) {
    if (opts.sqrt || isLE)
      throw new Error("cannot specify opts in two arguments");
    const _opts = bitLenOrOpts;
    if (_opts.BITS)
      _nbitLength = _opts.BITS;
    if (_opts.sqrt)
      _sqrt = _opts.sqrt;
    if (typeof _opts.isLE === "boolean")
      isLE = _opts.isLE;
    if (typeof _opts.modFromBytes === "boolean")
      modFromBytes = _opts.modFromBytes;
    allowedLengths = _opts.allowedLengths;
  } else {
    if (typeof bitLenOrOpts === "number")
      _nbitLength = bitLenOrOpts;
    if (opts.sqrt)
      _sqrt = opts.sqrt;
  }
  const { nBitLength: BITS, nByteLength: BYTES } = nLength(ORDER, _nbitLength);
  if (BYTES > 2048)
    throw new Error("invalid field: expected ORDER of <= 2048 bytes");
  let sqrtP;
  const f = Object.freeze({
    ORDER,
    isLE,
    BITS,
    BYTES,
    MASK: bitMask(BITS),
    ZERO: _0n2,
    ONE: _1n2,
    allowedLengths,
    create: (num2) => mod(num2, ORDER),
    isValid: (num2) => {
      if (typeof num2 !== "bigint")
        throw new Error("invalid field element: expected bigint, got " + typeof num2);
      return _0n2 <= num2 && num2 < ORDER;
    },
    is0: (num2) => num2 === _0n2,
    // is valid and invertible
    isValidNot0: (num2) => !f.is0(num2) && f.isValid(num2),
    isOdd: (num2) => (num2 & _1n2) === _1n2,
    neg: (num2) => mod(-num2, ORDER),
    eql: (lhs, rhs) => lhs === rhs,
    sqr: (num2) => mod(num2 * num2, ORDER),
    add: (lhs, rhs) => mod(lhs + rhs, ORDER),
    sub: (lhs, rhs) => mod(lhs - rhs, ORDER),
    mul: (lhs, rhs) => mod(lhs * rhs, ORDER),
    pow: (num2, power) => FpPow(f, num2, power),
    div: (lhs, rhs) => mod(lhs * invert(rhs, ORDER), ORDER),
    // Same as above, but doesn't normalize
    sqrN: (num2) => num2 * num2,
    addN: (lhs, rhs) => lhs + rhs,
    subN: (lhs, rhs) => lhs - rhs,
    mulN: (lhs, rhs) => lhs * rhs,
    inv: (num2) => invert(num2, ORDER),
    sqrt: _sqrt || ((n) => {
      if (!sqrtP)
        sqrtP = FpSqrt(ORDER);
      return sqrtP(f, n);
    }),
    toBytes: (num2) => isLE ? numberToBytesLE(num2, BYTES) : numberToBytesBE(num2, BYTES),
    fromBytes: (bytes, skipValidation = true) => {
      if (allowedLengths) {
        if (!allowedLengths.includes(bytes.length) || bytes.length > BYTES) {
          throw new Error("Field.fromBytes: expected " + allowedLengths + " bytes, got " + bytes.length);
        }
        const padded = new Uint8Array(BYTES);
        padded.set(bytes, isLE ? 0 : padded.length - bytes.length);
        bytes = padded;
      }
      if (bytes.length !== BYTES)
        throw new Error("Field.fromBytes: expected " + BYTES + " bytes, got " + bytes.length);
      let scalar = isLE ? bytesToNumberLE(bytes) : bytesToNumberBE(bytes);
      if (modFromBytes)
        scalar = mod(scalar, ORDER);
      if (!skipValidation) {
        if (!f.isValid(scalar))
          throw new Error("invalid field element: outside of range 0..ORDER");
      }
      return scalar;
    },
    // TODO: we don't need it here, move out to separate fn
    invertBatch: (lst) => FpInvertBatch(f, lst),
    // We can't move this out because Fp6, Fp12 implement it
    // and it's unclear what to return in there.
    cmov: (a, b, c) => c ? b : a
  });
  return Object.freeze(f);
}
function getFieldBytesLength(fieldOrder) {
  if (typeof fieldOrder !== "bigint")
    throw new Error("field order must be bigint");
  const bitLength = fieldOrder.toString(2).length;
  return Math.ceil(bitLength / 8);
}
function getMinHashLength(fieldOrder) {
  const length = getFieldBytesLength(fieldOrder);
  return length + Math.ceil(length / 2);
}
function mapHashToField(key, fieldOrder, isLE = false) {
  const len = key.length;
  const fieldLen = getFieldBytesLength(fieldOrder);
  const minLen = getMinHashLength(fieldOrder);
  if (len < 16 || len < minLen || len > 1024)
    throw new Error("expected " + minLen + "-1024 bytes of input, got " + len);
  const num2 = isLE ? bytesToNumberLE(key) : bytesToNumberBE(key);
  const reduced = mod(num2, fieldOrder - _1n2) + _1n2;
  return isLE ? numberToBytesLE(reduced, fieldLen) : numberToBytesBE(reduced, fieldLen);
}

// node_modules/@noble/curves/esm/abstract/curve.js
var _0n3 = BigInt(0);
var _1n3 = BigInt(1);
function negateCt(condition, item) {
  const neg = item.negate();
  return condition ? neg : item;
}
function normalizeZ(c, points) {
  const invertedZs = FpInvertBatch(c.Fp, points.map((p) => p.Z));
  return points.map((p, i) => c.fromAffine(p.toAffine(invertedZs[i])));
}
function validateW(W, bits) {
  if (!Number.isSafeInteger(W) || W <= 0 || W > bits)
    throw new Error("invalid window size, expected [1.." + bits + "], got W=" + W);
}
function calcWOpts(W, scalarBits) {
  validateW(W, scalarBits);
  const windows = Math.ceil(scalarBits / W) + 1;
  const windowSize = 2 ** (W - 1);
  const maxNumber = 2 ** W;
  const mask = bitMask(W);
  const shiftBy = BigInt(W);
  return { windows, windowSize, mask, maxNumber, shiftBy };
}
function calcOffsets(n, window, wOpts) {
  const { windowSize, mask, maxNumber, shiftBy } = wOpts;
  let wbits = Number(n & mask);
  let nextN = n >> shiftBy;
  if (wbits > windowSize) {
    wbits -= maxNumber;
    nextN += _1n3;
  }
  const offsetStart = window * windowSize;
  const offset = offsetStart + Math.abs(wbits) - 1;
  const isZero = wbits === 0;
  const isNeg = wbits < 0;
  const isNegF = window % 2 !== 0;
  const offsetF = offsetStart;
  return { nextN, offset, isZero, isNeg, isNegF, offsetF };
}
function validateMSMPoints(points, c) {
  if (!Array.isArray(points))
    throw new Error("array expected");
  points.forEach((p, i) => {
    if (!(p instanceof c))
      throw new Error("invalid point at index " + i);
  });
}
function validateMSMScalars(scalars, field) {
  if (!Array.isArray(scalars))
    throw new Error("array of scalars expected");
  scalars.forEach((s, i) => {
    if (!field.isValid(s))
      throw new Error("invalid scalar at index " + i);
  });
}
var pointPrecomputes = /* @__PURE__ */ new WeakMap();
var pointWindowSizes = /* @__PURE__ */ new WeakMap();
function getW(P) {
  return pointWindowSizes.get(P) || 1;
}
function assert0(n) {
  if (n !== _0n3)
    throw new Error("invalid wNAF");
}
var wNAF = class {
  // Parametrized with a given Point class (not individual point)
  constructor(Point, bits) {
    this.BASE = Point.BASE;
    this.ZERO = Point.ZERO;
    this.Fn = Point.Fn;
    this.bits = bits;
  }
  // non-const time multiplication ladder
  _unsafeLadder(elm, n, p = this.ZERO) {
    let d = elm;
    while (n > _0n3) {
      if (n & _1n3)
        p = p.add(d);
      d = d.double();
      n >>= _1n3;
    }
    return p;
  }
  /**
   * Creates a wNAF precomputation window. Used for caching.
   * Default window size is set by `utils.precompute()` and is equal to 8.
   * Number of precomputed points depends on the curve size:
   * 2^(𝑊−1) * (Math.ceil(𝑛 / 𝑊) + 1), where:
   * - 𝑊 is the window size
   * - 𝑛 is the bitlength of the curve order.
   * For a 256-bit curve and window size 8, the number of precomputed points is 128 * 33 = 4224.
   * @param point Point instance
   * @param W window size
   * @returns precomputed point tables flattened to a single array
   */
  precomputeWindow(point, W) {
    const { windows, windowSize } = calcWOpts(W, this.bits);
    const points = [];
    let p = point;
    let base = p;
    for (let window = 0; window < windows; window++) {
      base = p;
      points.push(base);
      for (let i = 1; i < windowSize; i++) {
        base = base.add(p);
        points.push(base);
      }
      p = base.double();
    }
    return points;
  }
  /**
   * Implements ec multiplication using precomputed tables and w-ary non-adjacent form.
   * More compact implementation:
   * https://github.com/paulmillr/noble-secp256k1/blob/47cb1669b6e506ad66b35fe7d76132ae97465da2/index.ts#L502-L541
   * @returns real and fake (for const-time) points
   */
  wNAF(W, precomputes, n) {
    if (!this.Fn.isValid(n))
      throw new Error("invalid scalar");
    let p = this.ZERO;
    let f = this.BASE;
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      const { nextN, offset, isZero, isNeg, isNegF, offsetF } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        f = f.add(negateCt(isNegF, precomputes[offsetF]));
      } else {
        p = p.add(negateCt(isNeg, precomputes[offset]));
      }
    }
    assert0(n);
    return { p, f };
  }
  /**
   * Implements ec unsafe (non const-time) multiplication using precomputed tables and w-ary non-adjacent form.
   * @param acc accumulator point to add result of multiplication
   * @returns point
   */
  wNAFUnsafe(W, precomputes, n, acc = this.ZERO) {
    const wo = calcWOpts(W, this.bits);
    for (let window = 0; window < wo.windows; window++) {
      if (n === _0n3)
        break;
      const { nextN, offset, isZero, isNeg } = calcOffsets(n, window, wo);
      n = nextN;
      if (isZero) {
        continue;
      } else {
        const item = precomputes[offset];
        acc = acc.add(isNeg ? item.negate() : item);
      }
    }
    assert0(n);
    return acc;
  }
  getPrecomputes(W, point, transform) {
    let comp = pointPrecomputes.get(point);
    if (!comp) {
      comp = this.precomputeWindow(point, W);
      if (W !== 1) {
        if (typeof transform === "function")
          comp = transform(comp);
        pointPrecomputes.set(point, comp);
      }
    }
    return comp;
  }
  cached(point, scalar, transform) {
    const W = getW(point);
    return this.wNAF(W, this.getPrecomputes(W, point, transform), scalar);
  }
  unsafe(point, scalar, transform, prev) {
    const W = getW(point);
    if (W === 1)
      return this._unsafeLadder(point, scalar, prev);
    return this.wNAFUnsafe(W, this.getPrecomputes(W, point, transform), scalar, prev);
  }
  // We calculate precomputes for elliptic curve point multiplication
  // using windowed method. This specifies window size and
  // stores precomputed values. Usually only base point would be precomputed.
  createCache(P, W) {
    validateW(W, this.bits);
    pointWindowSizes.set(P, W);
    pointPrecomputes.delete(P);
  }
  hasCache(elm) {
    return getW(elm) !== 1;
  }
};
function mulEndoUnsafe(Point, point, k1, k2) {
  let acc = point;
  let p1 = Point.ZERO;
  let p2 = Point.ZERO;
  while (k1 > _0n3 || k2 > _0n3) {
    if (k1 & _1n3)
      p1 = p1.add(acc);
    if (k2 & _1n3)
      p2 = p2.add(acc);
    acc = acc.double();
    k1 >>= _1n3;
    k2 >>= _1n3;
  }
  return { p1, p2 };
}
function pippenger(c, fieldN, points, scalars) {
  validateMSMPoints(points, c);
  validateMSMScalars(scalars, fieldN);
  const plength = points.length;
  const slength = scalars.length;
  if (plength !== slength)
    throw new Error("arrays of points and scalars must have equal length");
  const zero = c.ZERO;
  const wbits = bitLen(BigInt(plength));
  let windowSize = 1;
  if (wbits > 12)
    windowSize = wbits - 3;
  else if (wbits > 4)
    windowSize = wbits - 2;
  else if (wbits > 0)
    windowSize = 2;
  const MASK = bitMask(windowSize);
  const buckets = new Array(Number(MASK) + 1).fill(zero);
  const lastBits = Math.floor((fieldN.BITS - 1) / windowSize) * windowSize;
  let sum = zero;
  for (let i = lastBits; i >= 0; i -= windowSize) {
    buckets.fill(zero);
    for (let j = 0; j < slength; j++) {
      const scalar = scalars[j];
      const wbits2 = Number(scalar >> BigInt(i) & MASK);
      buckets[wbits2] = buckets[wbits2].add(points[j]);
    }
    let resI = zero;
    for (let j = buckets.length - 1, sumI = zero; j > 0; j--) {
      sumI = sumI.add(buckets[j]);
      resI = resI.add(sumI);
    }
    sum = sum.add(resI);
    if (i !== 0)
      for (let j = 0; j < windowSize; j++)
        sum = sum.double();
  }
  return sum;
}
function createField(order, field, isLE) {
  if (field) {
    if (field.ORDER !== order)
      throw new Error("Field.ORDER must match order: Fp == p, Fn == n");
    validateField(field);
    return field;
  } else {
    return Field(order, { isLE });
  }
}
function _createCurveFields(type, CURVE, curveOpts = {}, FpFnLE) {
  if (FpFnLE === void 0)
    FpFnLE = type === "edwards";
  if (!CURVE || typeof CURVE !== "object")
    throw new Error(`expected valid ${type} CURVE object`);
  for (const p of ["p", "n", "h"]) {
    const val = CURVE[p];
    if (!(typeof val === "bigint" && val > _0n3))
      throw new Error(`CURVE.${p} must be positive bigint`);
  }
  const Fp = createField(CURVE.p, curveOpts.Fp, FpFnLE);
  const Fn = createField(CURVE.n, curveOpts.Fn, FpFnLE);
  const _b = type === "weierstrass" ? "b" : "d";
  const params = ["Gx", "Gy", "a", _b];
  for (const p of params) {
    if (!Fp.isValid(CURVE[p]))
      throw new Error(`CURVE.${p} must be valid field element of CURVE.Fp`);
  }
  CURVE = Object.freeze(Object.assign({}, CURVE));
  return { CURVE, Fp, Fn };
}

// node_modules/@noble/curves/esm/abstract/weierstrass.js
var divNearest = (num2, den) => (num2 + (num2 >= 0 ? den : -den) / _2n2) / den;
function _splitEndoScalar(k, basis, n) {
  const [[a1, b1], [a2, b2]] = basis;
  const c1 = divNearest(b2 * k, n);
  const c2 = divNearest(-b1 * k, n);
  let k1 = k - c1 * a1 - c2 * a2;
  let k2 = -c1 * b1 - c2 * b2;
  const k1neg = k1 < _0n4;
  const k2neg = k2 < _0n4;
  if (k1neg)
    k1 = -k1;
  if (k2neg)
    k2 = -k2;
  const MAX_NUM = bitMask(Math.ceil(bitLen(n) / 2)) + _1n4;
  if (k1 < _0n4 || k1 >= MAX_NUM || k2 < _0n4 || k2 >= MAX_NUM) {
    throw new Error("splitScalar (endomorphism): failed, k=" + k);
  }
  return { k1neg, k1, k2neg, k2 };
}
function validateSigFormat(format) {
  if (!["compact", "recovered", "der"].includes(format))
    throw new Error('Signature format must be "compact", "recovered", or "der"');
  return format;
}
function validateSigOpts(opts, def) {
  const optsn = {};
  for (let optName of Object.keys(def)) {
    optsn[optName] = opts[optName] === void 0 ? def[optName] : opts[optName];
  }
  _abool2(optsn.lowS, "lowS");
  _abool2(optsn.prehash, "prehash");
  if (optsn.format !== void 0)
    validateSigFormat(optsn.format);
  return optsn;
}
var DERErr = class extends Error {
  constructor(m = "") {
    super(m);
  }
};
var DER = {
  // asn.1 DER encoding utils
  Err: DERErr,
  // Basic building block is TLV (Tag-Length-Value)
  _tlv: {
    encode: (tag, data) => {
      const { Err: E } = DER;
      if (tag < 0 || tag > 256)
        throw new E("tlv.encode: wrong tag");
      if (data.length & 1)
        throw new E("tlv.encode: unpadded data");
      const dataLen = data.length / 2;
      const len = numberToHexUnpadded(dataLen);
      if (len.length / 2 & 128)
        throw new E("tlv.encode: long form length too big");
      const lenLen = dataLen > 127 ? numberToHexUnpadded(len.length / 2 | 128) : "";
      const t = numberToHexUnpadded(tag);
      return t + lenLen + len + data;
    },
    // v - value, l - left bytes (unparsed)
    decode(tag, data) {
      const { Err: E } = DER;
      let pos = 0;
      if (tag < 0 || tag > 256)
        throw new E("tlv.encode: wrong tag");
      if (data.length < 2 || data[pos++] !== tag)
        throw new E("tlv.decode: wrong tlv");
      const first = data[pos++];
      const isLong = !!(first & 128);
      let length = 0;
      if (!isLong)
        length = first;
      else {
        const lenLen = first & 127;
        if (!lenLen)
          throw new E("tlv.decode(long): indefinite length not supported");
        if (lenLen > 4)
          throw new E("tlv.decode(long): byte length is too big");
        const lengthBytes = data.subarray(pos, pos + lenLen);
        if (lengthBytes.length !== lenLen)
          throw new E("tlv.decode: length bytes not complete");
        if (lengthBytes[0] === 0)
          throw new E("tlv.decode(long): zero leftmost byte");
        for (const b of lengthBytes)
          length = length << 8 | b;
        pos += lenLen;
        if (length < 128)
          throw new E("tlv.decode(long): not minimal encoding");
      }
      const v = data.subarray(pos, pos + length);
      if (v.length !== length)
        throw new E("tlv.decode: wrong value length");
      return { v, l: data.subarray(pos + length) };
    }
  },
  // https://crypto.stackexchange.com/a/57734 Leftmost bit of first byte is 'negative' flag,
  // since we always use positive integers here. It must always be empty:
  // - add zero byte if exists
  // - if next byte doesn't have a flag, leading zero is not allowed (minimal encoding)
  _int: {
    encode(num2) {
      const { Err: E } = DER;
      if (num2 < _0n4)
        throw new E("integer: negative integers are not allowed");
      let hex = numberToHexUnpadded(num2);
      if (Number.parseInt(hex[0], 16) & 8)
        hex = "00" + hex;
      if (hex.length & 1)
        throw new E("unexpected DER parsing assertion: unpadded hex");
      return hex;
    },
    decode(data) {
      const { Err: E } = DER;
      if (data[0] & 128)
        throw new E("invalid signature integer: negative");
      if (data[0] === 0 && !(data[1] & 128))
        throw new E("invalid signature integer: unnecessary leading zero");
      return bytesToNumberBE(data);
    }
  },
  toSig(hex) {
    const { Err: E, _int: int, _tlv: tlv } = DER;
    const data = ensureBytes("signature", hex);
    const { v: seqBytes, l: seqLeftBytes } = tlv.decode(48, data);
    if (seqLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    const { v: rBytes, l: rLeftBytes } = tlv.decode(2, seqBytes);
    const { v: sBytes, l: sLeftBytes } = tlv.decode(2, rLeftBytes);
    if (sLeftBytes.length)
      throw new E("invalid signature: left bytes after parsing");
    return { r: int.decode(rBytes), s: int.decode(sBytes) };
  },
  hexFromSig(sig) {
    const { _tlv: tlv, _int: int } = DER;
    const rs = tlv.encode(2, int.encode(sig.r));
    const ss = tlv.encode(2, int.encode(sig.s));
    const seq = rs + ss;
    return tlv.encode(48, seq);
  }
};
var _0n4 = BigInt(0);
var _1n4 = BigInt(1);
var _2n2 = BigInt(2);
var _3n2 = BigInt(3);
var _4n2 = BigInt(4);
function _normFnElement(Fn, key) {
  const { BYTES: expected } = Fn;
  let num2;
  if (typeof key === "bigint") {
    num2 = key;
  } else {
    let bytes = ensureBytes("private key", key);
    try {
      num2 = Fn.fromBytes(bytes);
    } catch (error) {
      throw new Error(`invalid private key: expected ui8a of size ${expected}, got ${typeof key}`);
    }
  }
  if (!Fn.isValidNot0(num2))
    throw new Error("invalid private key: out of range [1..N-1]");
  return num2;
}
function weierstrassN(params, extraOpts = {}) {
  const validated = _createCurveFields("weierstrass", params, extraOpts);
  const { Fp, Fn } = validated;
  let CURVE = validated.CURVE;
  const { h: cofactor, n: CURVE_ORDER } = CURVE;
  _validateObject(extraOpts, {}, {
    allowInfinityPoint: "boolean",
    clearCofactor: "function",
    isTorsionFree: "function",
    fromBytes: "function",
    toBytes: "function",
    endo: "object",
    wrapPrivateKey: "boolean"
  });
  const { endo } = extraOpts;
  if (endo) {
    if (!Fp.is0(CURVE.a) || typeof endo.beta !== "bigint" || !Array.isArray(endo.basises)) {
      throw new Error('invalid endo: expected "beta": bigint and "basises": array');
    }
  }
  const lengths = getWLengths(Fp, Fn);
  function assertCompressionIsSupported() {
    if (!Fp.isOdd)
      throw new Error("compression is not supported: Field does not have .isOdd()");
  }
  function pointToBytes2(_c, point, isCompressed) {
    const { x, y } = point.toAffine();
    const bx = Fp.toBytes(x);
    _abool2(isCompressed, "isCompressed");
    if (isCompressed) {
      assertCompressionIsSupported();
      const hasEvenY = !Fp.isOdd(y);
      return concatBytes(pprefix(hasEvenY), bx);
    } else {
      return concatBytes(Uint8Array.of(4), bx, Fp.toBytes(y));
    }
  }
  function pointFromBytes(bytes) {
    _abytes2(bytes, void 0, "Point");
    const { publicKey: comp, publicKeyUncompressed: uncomp } = lengths;
    const length = bytes.length;
    const head = bytes[0];
    const tail = bytes.subarray(1);
    if (length === comp && (head === 2 || head === 3)) {
      const x = Fp.fromBytes(tail);
      if (!Fp.isValid(x))
        throw new Error("bad point: is not on curve, wrong x");
      const y2 = weierstrassEquation(x);
      let y;
      try {
        y = Fp.sqrt(y2);
      } catch (sqrtError) {
        const err = sqrtError instanceof Error ? ": " + sqrtError.message : "";
        throw new Error("bad point: is not on curve, sqrt error" + err);
      }
      assertCompressionIsSupported();
      const isYOdd = Fp.isOdd(y);
      const isHeadOdd = (head & 1) === 1;
      if (isHeadOdd !== isYOdd)
        y = Fp.neg(y);
      return { x, y };
    } else if (length === uncomp && head === 4) {
      const L = Fp.BYTES;
      const x = Fp.fromBytes(tail.subarray(0, L));
      const y = Fp.fromBytes(tail.subarray(L, L * 2));
      if (!isValidXY(x, y))
        throw new Error("bad point: is not on curve");
      return { x, y };
    } else {
      throw new Error(`bad point: got length ${length}, expected compressed=${comp} or uncompressed=${uncomp}`);
    }
  }
  const encodePoint = extraOpts.toBytes || pointToBytes2;
  const decodePoint = extraOpts.fromBytes || pointFromBytes;
  function weierstrassEquation(x) {
    const x2 = Fp.sqr(x);
    const x3 = Fp.mul(x2, x);
    return Fp.add(Fp.add(x3, Fp.mul(x, CURVE.a)), CURVE.b);
  }
  function isValidXY(x, y) {
    const left = Fp.sqr(y);
    const right = weierstrassEquation(x);
    return Fp.eql(left, right);
  }
  if (!isValidXY(CURVE.Gx, CURVE.Gy))
    throw new Error("bad curve params: generator point");
  const _4a3 = Fp.mul(Fp.pow(CURVE.a, _3n2), _4n2);
  const _27b2 = Fp.mul(Fp.sqr(CURVE.b), BigInt(27));
  if (Fp.is0(Fp.add(_4a3, _27b2)))
    throw new Error("bad curve params: a or b");
  function acoord(title, n, banZero = false) {
    if (!Fp.isValid(n) || banZero && Fp.is0(n))
      throw new Error(`bad point coordinate ${title}`);
    return n;
  }
  function aprjpoint(other) {
    if (!(other instanceof Point))
      throw new Error("ProjectivePoint expected");
  }
  function splitEndoScalarN(k) {
    if (!endo || !endo.basises)
      throw new Error("no endo");
    return _splitEndoScalar(k, endo.basises, Fn.ORDER);
  }
  const toAffineMemo = memoized((p, iz) => {
    const { X, Y, Z } = p;
    if (Fp.eql(Z, Fp.ONE))
      return { x: X, y: Y };
    const is0 = p.is0();
    if (iz == null)
      iz = is0 ? Fp.ONE : Fp.inv(Z);
    const x = Fp.mul(X, iz);
    const y = Fp.mul(Y, iz);
    const zz = Fp.mul(Z, iz);
    if (is0)
      return { x: Fp.ZERO, y: Fp.ZERO };
    if (!Fp.eql(zz, Fp.ONE))
      throw new Error("invZ was invalid");
    return { x, y };
  });
  const assertValidMemo = memoized((p) => {
    if (p.is0()) {
      if (extraOpts.allowInfinityPoint && !Fp.is0(p.Y))
        return;
      throw new Error("bad point: ZERO");
    }
    const { x, y } = p.toAffine();
    if (!Fp.isValid(x) || !Fp.isValid(y))
      throw new Error("bad point: x or y not field elements");
    if (!isValidXY(x, y))
      throw new Error("bad point: equation left != right");
    if (!p.isTorsionFree())
      throw new Error("bad point: not in prime-order subgroup");
    return true;
  });
  function finishEndo(endoBeta, k1p, k2p, k1neg, k2neg) {
    k2p = new Point(Fp.mul(k2p.X, endoBeta), k2p.Y, k2p.Z);
    k1p = negateCt(k1neg, k1p);
    k2p = negateCt(k2neg, k2p);
    return k1p.add(k2p);
  }
  class Point {
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    constructor(X, Y, Z) {
      this.X = acoord("x", X);
      this.Y = acoord("y", Y, true);
      this.Z = acoord("z", Z);
      Object.freeze(this);
    }
    static CURVE() {
      return CURVE;
    }
    /** Does NOT validate if the point is valid. Use `.assertValidity()`. */
    static fromAffine(p) {
      const { x, y } = p || {};
      if (!p || !Fp.isValid(x) || !Fp.isValid(y))
        throw new Error("invalid affine point");
      if (p instanceof Point)
        throw new Error("projective point not allowed");
      if (Fp.is0(x) && Fp.is0(y))
        return Point.ZERO;
      return new Point(x, y, Fp.ONE);
    }
    static fromBytes(bytes) {
      const P = Point.fromAffine(decodePoint(_abytes2(bytes, void 0, "point")));
      P.assertValidity();
      return P;
    }
    static fromHex(hex) {
      return Point.fromBytes(ensureBytes("pointHex", hex));
    }
    get x() {
      return this.toAffine().x;
    }
    get y() {
      return this.toAffine().y;
    }
    /**
     *
     * @param windowSize
     * @param isLazy true will defer table computation until the first multiplication
     * @returns
     */
    precompute(windowSize = 8, isLazy = true) {
      wnaf.createCache(this, windowSize);
      if (!isLazy)
        this.multiply(_3n2);
      return this;
    }
    // TODO: return `this`
    /** A point on curve is valid if it conforms to equation. */
    assertValidity() {
      assertValidMemo(this);
    }
    hasEvenY() {
      const { y } = this.toAffine();
      if (!Fp.isOdd)
        throw new Error("Field doesn't support isOdd");
      return !Fp.isOdd(y);
    }
    /** Compare one point to another. */
    equals(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      const U1 = Fp.eql(Fp.mul(X1, Z2), Fp.mul(X2, Z1));
      const U2 = Fp.eql(Fp.mul(Y1, Z2), Fp.mul(Y2, Z1));
      return U1 && U2;
    }
    /** Flips point to one corresponding to (x, -y) in Affine coordinates. */
    negate() {
      return new Point(this.X, Fp.neg(this.Y), this.Z);
    }
    // Renes-Costello-Batina exception-free doubling formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 3
    // Cost: 8M + 3S + 3*a + 2*b3 + 15add.
    double() {
      const { a, b } = CURVE;
      const b3 = Fp.mul(b, _3n2);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      let t0 = Fp.mul(X1, X1);
      let t1 = Fp.mul(Y1, Y1);
      let t2 = Fp.mul(Z1, Z1);
      let t3 = Fp.mul(X1, Y1);
      t3 = Fp.add(t3, t3);
      Z3 = Fp.mul(X1, Z1);
      Z3 = Fp.add(Z3, Z3);
      X3 = Fp.mul(a, Z3);
      Y3 = Fp.mul(b3, t2);
      Y3 = Fp.add(X3, Y3);
      X3 = Fp.sub(t1, Y3);
      Y3 = Fp.add(t1, Y3);
      Y3 = Fp.mul(X3, Y3);
      X3 = Fp.mul(t3, X3);
      Z3 = Fp.mul(b3, Z3);
      t2 = Fp.mul(a, t2);
      t3 = Fp.sub(t0, t2);
      t3 = Fp.mul(a, t3);
      t3 = Fp.add(t3, Z3);
      Z3 = Fp.add(t0, t0);
      t0 = Fp.add(Z3, t0);
      t0 = Fp.add(t0, t2);
      t0 = Fp.mul(t0, t3);
      Y3 = Fp.add(Y3, t0);
      t2 = Fp.mul(Y1, Z1);
      t2 = Fp.add(t2, t2);
      t0 = Fp.mul(t2, t3);
      X3 = Fp.sub(X3, t0);
      Z3 = Fp.mul(t2, t1);
      Z3 = Fp.add(Z3, Z3);
      Z3 = Fp.add(Z3, Z3);
      return new Point(X3, Y3, Z3);
    }
    // Renes-Costello-Batina exception-free addition formula.
    // There is 30% faster Jacobian formula, but it is not complete.
    // https://eprint.iacr.org/2015/1060, algorithm 1
    // Cost: 12M + 0S + 3*a + 3*b3 + 23add.
    add(other) {
      aprjpoint(other);
      const { X: X1, Y: Y1, Z: Z1 } = this;
      const { X: X2, Y: Y2, Z: Z2 } = other;
      let X3 = Fp.ZERO, Y3 = Fp.ZERO, Z3 = Fp.ZERO;
      const a = CURVE.a;
      const b3 = Fp.mul(CURVE.b, _3n2);
      let t0 = Fp.mul(X1, X2);
      let t1 = Fp.mul(Y1, Y2);
      let t2 = Fp.mul(Z1, Z2);
      let t3 = Fp.add(X1, Y1);
      let t4 = Fp.add(X2, Y2);
      t3 = Fp.mul(t3, t4);
      t4 = Fp.add(t0, t1);
      t3 = Fp.sub(t3, t4);
      t4 = Fp.add(X1, Z1);
      let t5 = Fp.add(X2, Z2);
      t4 = Fp.mul(t4, t5);
      t5 = Fp.add(t0, t2);
      t4 = Fp.sub(t4, t5);
      t5 = Fp.add(Y1, Z1);
      X3 = Fp.add(Y2, Z2);
      t5 = Fp.mul(t5, X3);
      X3 = Fp.add(t1, t2);
      t5 = Fp.sub(t5, X3);
      Z3 = Fp.mul(a, t4);
      X3 = Fp.mul(b3, t2);
      Z3 = Fp.add(X3, Z3);
      X3 = Fp.sub(t1, Z3);
      Z3 = Fp.add(t1, Z3);
      Y3 = Fp.mul(X3, Z3);
      t1 = Fp.add(t0, t0);
      t1 = Fp.add(t1, t0);
      t2 = Fp.mul(a, t2);
      t4 = Fp.mul(b3, t4);
      t1 = Fp.add(t1, t2);
      t2 = Fp.sub(t0, t2);
      t2 = Fp.mul(a, t2);
      t4 = Fp.add(t4, t2);
      t0 = Fp.mul(t1, t4);
      Y3 = Fp.add(Y3, t0);
      t0 = Fp.mul(t5, t4);
      X3 = Fp.mul(t3, X3);
      X3 = Fp.sub(X3, t0);
      t0 = Fp.mul(t3, t1);
      Z3 = Fp.mul(t5, Z3);
      Z3 = Fp.add(Z3, t0);
      return new Point(X3, Y3, Z3);
    }
    subtract(other) {
      return this.add(other.negate());
    }
    is0() {
      return this.equals(Point.ZERO);
    }
    /**
     * Constant time multiplication.
     * Uses wNAF method. Windowed method may be 10% faster,
     * but takes 2x longer to generate and consumes 2x memory.
     * Uses precomputes when available.
     * Uses endomorphism for Koblitz curves.
     * @param scalar by which the point would be multiplied
     * @returns New point
     */
    multiply(scalar) {
      const { endo: endo2 } = extraOpts;
      if (!Fn.isValidNot0(scalar))
        throw new Error("invalid scalar: out of range");
      let point, fake;
      const mul = (n) => wnaf.cached(this, n, (p) => normalizeZ(Point, p));
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(scalar);
        const { p: k1p, f: k1f } = mul(k1);
        const { p: k2p, f: k2f } = mul(k2);
        fake = k1f.add(k2f);
        point = finishEndo(endo2.beta, k1p, k2p, k1neg, k2neg);
      } else {
        const { p, f } = mul(scalar);
        point = p;
        fake = f;
      }
      return normalizeZ(Point, [point, fake])[0];
    }
    /**
     * Non-constant-time multiplication. Uses double-and-add algorithm.
     * It's faster, but should only be used when you don't care about
     * an exposed secret key e.g. sig verification, which works over *public* keys.
     */
    multiplyUnsafe(sc) {
      const { endo: endo2 } = extraOpts;
      const p = this;
      if (!Fn.isValid(sc))
        throw new Error("invalid scalar: out of range");
      if (sc === _0n4 || p.is0())
        return Point.ZERO;
      if (sc === _1n4)
        return p;
      if (wnaf.hasCache(this))
        return this.multiply(sc);
      if (endo2) {
        const { k1neg, k1, k2neg, k2 } = splitEndoScalarN(sc);
        const { p1, p2 } = mulEndoUnsafe(Point, p, k1, k2);
        return finishEndo(endo2.beta, p1, p2, k1neg, k2neg);
      } else {
        return wnaf.unsafe(p, sc);
      }
    }
    multiplyAndAddUnsafe(Q, a, b) {
      const sum = this.multiplyUnsafe(a).add(Q.multiplyUnsafe(b));
      return sum.is0() ? void 0 : sum;
    }
    /**
     * Converts Projective point to affine (x, y) coordinates.
     * @param invertedZ Z^-1 (inverted zero) - optional, precomputation is useful for invertBatch
     */
    toAffine(invertedZ) {
      return toAffineMemo(this, invertedZ);
    }
    /**
     * Checks whether Point is free of torsion elements (is in prime subgroup).
     * Always torsion-free for cofactor=1 curves.
     */
    isTorsionFree() {
      const { isTorsionFree } = extraOpts;
      if (cofactor === _1n4)
        return true;
      if (isTorsionFree)
        return isTorsionFree(Point, this);
      return wnaf.unsafe(this, CURVE_ORDER).is0();
    }
    clearCofactor() {
      const { clearCofactor } = extraOpts;
      if (cofactor === _1n4)
        return this;
      if (clearCofactor)
        return clearCofactor(Point, this);
      return this.multiplyUnsafe(cofactor);
    }
    isSmallOrder() {
      return this.multiplyUnsafe(cofactor).is0();
    }
    toBytes(isCompressed = true) {
      _abool2(isCompressed, "isCompressed");
      this.assertValidity();
      return encodePoint(Point, this, isCompressed);
    }
    toHex(isCompressed = true) {
      return bytesToHex(this.toBytes(isCompressed));
    }
    toString() {
      return `<Point ${this.is0() ? "ZERO" : this.toHex()}>`;
    }
    // TODO: remove
    get px() {
      return this.X;
    }
    get py() {
      return this.X;
    }
    get pz() {
      return this.Z;
    }
    toRawBytes(isCompressed = true) {
      return this.toBytes(isCompressed);
    }
    _setWindowSize(windowSize) {
      this.precompute(windowSize);
    }
    static normalizeZ(points) {
      return normalizeZ(Point, points);
    }
    static msm(points, scalars) {
      return pippenger(Point, Fn, points, scalars);
    }
    static fromPrivateKey(privateKey) {
      return Point.BASE.multiply(_normFnElement(Fn, privateKey));
    }
  }
  Point.BASE = new Point(CURVE.Gx, CURVE.Gy, Fp.ONE);
  Point.ZERO = new Point(Fp.ZERO, Fp.ONE, Fp.ZERO);
  Point.Fp = Fp;
  Point.Fn = Fn;
  const bits = Fn.BITS;
  const wnaf = new wNAF(Point, extraOpts.endo ? Math.ceil(bits / 2) : bits);
  Point.BASE.precompute(8);
  return Point;
}
function pprefix(hasEvenY) {
  return Uint8Array.of(hasEvenY ? 2 : 3);
}
function getWLengths(Fp, Fn) {
  return {
    secretKey: Fn.BYTES,
    publicKey: 1 + Fp.BYTES,
    publicKeyUncompressed: 1 + 2 * Fp.BYTES,
    publicKeyHasPrefix: true,
    signature: 2 * Fn.BYTES
  };
}
function ecdh(Point, ecdhOpts = {}) {
  const { Fn } = Point;
  const randomBytes_ = ecdhOpts.randomBytes || randomBytes;
  const lengths = Object.assign(getWLengths(Point.Fp, Fn), { seed: getMinHashLength(Fn.ORDER) });
  function isValidSecretKey(secretKey) {
    try {
      return !!_normFnElement(Fn, secretKey);
    } catch (error) {
      return false;
    }
  }
  function isValidPublicKey(publicKey, isCompressed) {
    const { publicKey: comp, publicKeyUncompressed } = lengths;
    try {
      const l = publicKey.length;
      if (isCompressed === true && l !== comp)
        return false;
      if (isCompressed === false && l !== publicKeyUncompressed)
        return false;
      return !!Point.fromBytes(publicKey);
    } catch (error) {
      return false;
    }
  }
  function randomSecretKey(seed = randomBytes_(lengths.seed)) {
    return mapHashToField(_abytes2(seed, lengths.seed, "seed"), Fn.ORDER);
  }
  function getPublicKey2(secretKey, isCompressed = true) {
    return Point.BASE.multiply(_normFnElement(Fn, secretKey)).toBytes(isCompressed);
  }
  function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: getPublicKey2(secretKey) };
  }
  function isProbPub(item) {
    if (typeof item === "bigint")
      return false;
    if (item instanceof Point)
      return true;
    const { secretKey, publicKey, publicKeyUncompressed } = lengths;
    if (Fn.allowedLengths || secretKey === publicKey)
      return void 0;
    const l = ensureBytes("key", item).length;
    return l === publicKey || l === publicKeyUncompressed;
  }
  function getSharedSecret(secretKeyA, publicKeyB, isCompressed = true) {
    if (isProbPub(secretKeyA) === true)
      throw new Error("first arg must be private key");
    if (isProbPub(publicKeyB) === false)
      throw new Error("second arg must be public key");
    const s = _normFnElement(Fn, secretKeyA);
    const b = Point.fromHex(publicKeyB);
    return b.multiply(s).toBytes(isCompressed);
  }
  const utils = {
    isValidSecretKey,
    isValidPublicKey,
    randomSecretKey,
    // TODO: remove
    isValidPrivateKey: isValidSecretKey,
    randomPrivateKey: randomSecretKey,
    normPrivateKeyToScalar: (key) => _normFnElement(Fn, key),
    precompute(windowSize = 8, point = Point.BASE) {
      return point.precompute(windowSize, false);
    }
  };
  return Object.freeze({ getPublicKey: getPublicKey2, getSharedSecret, keygen, Point, utils, lengths });
}
function ecdsa(Point, hash, ecdsaOpts = {}) {
  ahash(hash);
  _validateObject(ecdsaOpts, {}, {
    hmac: "function",
    lowS: "boolean",
    randomBytes: "function",
    bits2int: "function",
    bits2int_modN: "function"
  });
  const randomBytes2 = ecdsaOpts.randomBytes || randomBytes;
  const hmac2 = ecdsaOpts.hmac || ((key, ...msgs) => hmac(hash, key, concatBytes(...msgs)));
  const { Fp, Fn } = Point;
  const { ORDER: CURVE_ORDER, BITS: fnBits } = Fn;
  const { keygen, getPublicKey: getPublicKey2, getSharedSecret, utils, lengths } = ecdh(Point, ecdsaOpts);
  const defaultSigOpts = {
    prehash: false,
    lowS: typeof ecdsaOpts.lowS === "boolean" ? ecdsaOpts.lowS : false,
    format: void 0,
    //'compact' as ECDSASigFormat,
    extraEntropy: false
  };
  const defaultSigOpts_format = "compact";
  function isBiggerThanHalfOrder(number) {
    const HALF = CURVE_ORDER >> _1n4;
    return number > HALF;
  }
  function validateRS(title, num2) {
    if (!Fn.isValidNot0(num2))
      throw new Error(`invalid signature ${title}: out of range 1..Point.Fn.ORDER`);
    return num2;
  }
  function validateSigLength(bytes, format) {
    validateSigFormat(format);
    const size = lengths.signature;
    const sizer = format === "compact" ? size : format === "recovered" ? size + 1 : void 0;
    return _abytes2(bytes, sizer, `${format} signature`);
  }
  class Signature {
    constructor(r, s, recovery) {
      this.r = validateRS("r", r);
      this.s = validateRS("s", s);
      if (recovery != null)
        this.recovery = recovery;
      Object.freeze(this);
    }
    static fromBytes(bytes, format = defaultSigOpts_format) {
      validateSigLength(bytes, format);
      let recid;
      if (format === "der") {
        const { r: r2, s: s2 } = DER.toSig(_abytes2(bytes));
        return new Signature(r2, s2);
      }
      if (format === "recovered") {
        recid = bytes[0];
        format = "compact";
        bytes = bytes.subarray(1);
      }
      const L = Fn.BYTES;
      const r = bytes.subarray(0, L);
      const s = bytes.subarray(L, L * 2);
      return new Signature(Fn.fromBytes(r), Fn.fromBytes(s), recid);
    }
    static fromHex(hex, format) {
      return this.fromBytes(hexToBytes(hex), format);
    }
    addRecoveryBit(recovery) {
      return new Signature(this.r, this.s, recovery);
    }
    recoverPublicKey(messageHash) {
      const FIELD_ORDER = Fp.ORDER;
      const { r, s, recovery: rec } = this;
      if (rec == null || ![0, 1, 2, 3].includes(rec))
        throw new Error("recovery id invalid");
      const hasCofactor = CURVE_ORDER * _2n2 < FIELD_ORDER;
      if (hasCofactor && rec > 1)
        throw new Error("recovery id is ambiguous for h>1 curve");
      const radj = rec === 2 || rec === 3 ? r + CURVE_ORDER : r;
      if (!Fp.isValid(radj))
        throw new Error("recovery id 2 or 3 invalid");
      const x = Fp.toBytes(radj);
      const R = Point.fromBytes(concatBytes(pprefix((rec & 1) === 0), x));
      const ir = Fn.inv(radj);
      const h = bits2int_modN(ensureBytes("msgHash", messageHash));
      const u1 = Fn.create(-h * ir);
      const u2 = Fn.create(s * ir);
      const Q = Point.BASE.multiplyUnsafe(u1).add(R.multiplyUnsafe(u2));
      if (Q.is0())
        throw new Error("point at infinify");
      Q.assertValidity();
      return Q;
    }
    // Signatures should be low-s, to prevent malleability.
    hasHighS() {
      return isBiggerThanHalfOrder(this.s);
    }
    toBytes(format = defaultSigOpts_format) {
      validateSigFormat(format);
      if (format === "der")
        return hexToBytes(DER.hexFromSig(this));
      const r = Fn.toBytes(this.r);
      const s = Fn.toBytes(this.s);
      if (format === "recovered") {
        if (this.recovery == null)
          throw new Error("recovery bit must be present");
        return concatBytes(Uint8Array.of(this.recovery), r, s);
      }
      return concatBytes(r, s);
    }
    toHex(format) {
      return bytesToHex(this.toBytes(format));
    }
    // TODO: remove
    assertValidity() {
    }
    static fromCompact(hex) {
      return Signature.fromBytes(ensureBytes("sig", hex), "compact");
    }
    static fromDER(hex) {
      return Signature.fromBytes(ensureBytes("sig", hex), "der");
    }
    normalizeS() {
      return this.hasHighS() ? new Signature(this.r, Fn.neg(this.s), this.recovery) : this;
    }
    toDERRawBytes() {
      return this.toBytes("der");
    }
    toDERHex() {
      return bytesToHex(this.toBytes("der"));
    }
    toCompactRawBytes() {
      return this.toBytes("compact");
    }
    toCompactHex() {
      return bytesToHex(this.toBytes("compact"));
    }
  }
  const bits2int = ecdsaOpts.bits2int || function bits2int_def(bytes) {
    if (bytes.length > 8192)
      throw new Error("input is too large");
    const num2 = bytesToNumberBE(bytes);
    const delta = bytes.length * 8 - fnBits;
    return delta > 0 ? num2 >> BigInt(delta) : num2;
  };
  const bits2int_modN = ecdsaOpts.bits2int_modN || function bits2int_modN_def(bytes) {
    return Fn.create(bits2int(bytes));
  };
  const ORDER_MASK = bitMask(fnBits);
  function int2octets(num2) {
    aInRange("num < 2^" + fnBits, num2, _0n4, ORDER_MASK);
    return Fn.toBytes(num2);
  }
  function validateMsgAndHash(message, prehash) {
    _abytes2(message, void 0, "message");
    return prehash ? _abytes2(hash(message), void 0, "prehashed message") : message;
  }
  function prepSig(message, privateKey, opts) {
    if (["recovered", "canonical"].some((k) => k in opts))
      throw new Error("sign() legacy options not supported");
    const { lowS, prehash, extraEntropy } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    const h1int = bits2int_modN(message);
    const d = _normFnElement(Fn, privateKey);
    const seedArgs = [int2octets(d), int2octets(h1int)];
    if (extraEntropy != null && extraEntropy !== false) {
      const e = extraEntropy === true ? randomBytes2(lengths.secretKey) : extraEntropy;
      seedArgs.push(ensureBytes("extraEntropy", e));
    }
    const seed = concatBytes(...seedArgs);
    const m = h1int;
    function k2sig(kBytes) {
      const k = bits2int(kBytes);
      if (!Fn.isValidNot0(k))
        return;
      const ik = Fn.inv(k);
      const q = Point.BASE.multiply(k).toAffine();
      const r = Fn.create(q.x);
      if (r === _0n4)
        return;
      const s = Fn.create(ik * Fn.create(m + r * d));
      if (s === _0n4)
        return;
      let recovery = (q.x === r ? 0 : 2) | Number(q.y & _1n4);
      let normS = s;
      if (lowS && isBiggerThanHalfOrder(s)) {
        normS = Fn.neg(s);
        recovery ^= 1;
      }
      return new Signature(r, normS, recovery);
    }
    return { seed, k2sig };
  }
  function sign(message, secretKey, opts = {}) {
    message = ensureBytes("message", message);
    const { seed, k2sig } = prepSig(message, secretKey, opts);
    const drbg = createHmacDrbg(hash.outputLen, Fn.BYTES, hmac2);
    const sig = drbg(seed, k2sig);
    return sig;
  }
  function tryParsingSig(sg) {
    let sig = void 0;
    const isHex = typeof sg === "string" || isBytes(sg);
    const isObj = !isHex && sg !== null && typeof sg === "object" && typeof sg.r === "bigint" && typeof sg.s === "bigint";
    if (!isHex && !isObj)
      throw new Error("invalid signature, expected Uint8Array, hex string or Signature instance");
    if (isObj) {
      sig = new Signature(sg.r, sg.s);
    } else if (isHex) {
      try {
        sig = Signature.fromBytes(ensureBytes("sig", sg), "der");
      } catch (derError) {
        if (!(derError instanceof DER.Err))
          throw derError;
      }
      if (!sig) {
        try {
          sig = Signature.fromBytes(ensureBytes("sig", sg), "compact");
        } catch (error) {
          return false;
        }
      }
    }
    if (!sig)
      return false;
    return sig;
  }
  function verify(signature, message, publicKey, opts = {}) {
    const { lowS, prehash, format } = validateSigOpts(opts, defaultSigOpts);
    publicKey = ensureBytes("publicKey", publicKey);
    message = validateMsgAndHash(ensureBytes("message", message), prehash);
    if ("strict" in opts)
      throw new Error("options.strict was renamed to lowS");
    const sig = format === void 0 ? tryParsingSig(signature) : Signature.fromBytes(ensureBytes("sig", signature), format);
    if (sig === false)
      return false;
    try {
      const P = Point.fromBytes(publicKey);
      if (lowS && sig.hasHighS())
        return false;
      const { r, s } = sig;
      const h = bits2int_modN(message);
      const is = Fn.inv(s);
      const u1 = Fn.create(h * is);
      const u2 = Fn.create(r * is);
      const R = Point.BASE.multiplyUnsafe(u1).add(P.multiplyUnsafe(u2));
      if (R.is0())
        return false;
      const v = Fn.create(R.x);
      return v === r;
    } catch (e) {
      return false;
    }
  }
  function recoverPublicKey(signature, message, opts = {}) {
    const { prehash } = validateSigOpts(opts, defaultSigOpts);
    message = validateMsgAndHash(message, prehash);
    return Signature.fromBytes(signature, "recovered").recoverPublicKey(message).toBytes();
  }
  return Object.freeze({
    keygen,
    getPublicKey: getPublicKey2,
    getSharedSecret,
    utils,
    lengths,
    Point,
    sign,
    verify,
    recoverPublicKey,
    Signature,
    hash
  });
}
function _weierstrass_legacy_opts_to_new(c) {
  const CURVE = {
    a: c.a,
    b: c.b,
    p: c.Fp.ORDER,
    n: c.n,
    h: c.h,
    Gx: c.Gx,
    Gy: c.Gy
  };
  const Fp = c.Fp;
  let allowedLengths = c.allowedPrivateKeyLengths ? Array.from(new Set(c.allowedPrivateKeyLengths.map((l) => Math.ceil(l / 2)))) : void 0;
  const Fn = Field(CURVE.n, {
    BITS: c.nBitLength,
    allowedLengths,
    modFromBytes: c.wrapPrivateKey
  });
  const curveOpts = {
    Fp,
    Fn,
    allowInfinityPoint: c.allowInfinityPoint,
    endo: c.endo,
    isTorsionFree: c.isTorsionFree,
    clearCofactor: c.clearCofactor,
    fromBytes: c.fromBytes,
    toBytes: c.toBytes
  };
  return { CURVE, curveOpts };
}
function _ecdsa_legacy_opts_to_new(c) {
  const { CURVE, curveOpts } = _weierstrass_legacy_opts_to_new(c);
  const ecdsaOpts = {
    hmac: c.hmac,
    randomBytes: c.randomBytes,
    lowS: c.lowS,
    bits2int: c.bits2int,
    bits2int_modN: c.bits2int_modN
  };
  return { CURVE, curveOpts, hash: c.hash, ecdsaOpts };
}
function _ecdsa_new_output_to_legacy(c, _ecdsa) {
  const Point = _ecdsa.Point;
  return Object.assign({}, _ecdsa, {
    ProjectivePoint: Point,
    CURVE: Object.assign({}, c, nLength(Point.Fn.ORDER, Point.Fn.BITS))
  });
}
function weierstrass(c) {
  const { CURVE, curveOpts, hash, ecdsaOpts } = _ecdsa_legacy_opts_to_new(c);
  const Point = weierstrassN(CURVE, curveOpts);
  const signs = ecdsa(Point, hash, ecdsaOpts);
  return _ecdsa_new_output_to_legacy(c, signs);
}

// node_modules/@noble/curves/esm/_shortw_utils.js
function createCurve(curveDef, defHash) {
  const create = (hash) => weierstrass({ ...curveDef, hash });
  return { ...create(defHash), create };
}

// node_modules/@noble/curves/esm/secp256k1.js
var secp256k1_CURVE = {
  p: BigInt("0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f"),
  n: BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"),
  h: BigInt(1),
  a: BigInt(0),
  b: BigInt(7),
  Gx: BigInt("0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
  Gy: BigInt("0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8")
};
var secp256k1_ENDO = {
  beta: BigInt("0x7ae96a2b657c07106e64479eac3434e99cf0497512f58995c1396c28719501ee"),
  basises: [
    [BigInt("0x3086d221a7d46bcde86c90e49284eb15"), -BigInt("0xe4437ed6010e88286f547fa90abfe4c3")],
    [BigInt("0x114ca50f7a8e2f3f657c1108d9d44cfd8"), BigInt("0x3086d221a7d46bcde86c90e49284eb15")]
  ]
};
var _0n5 = /* @__PURE__ */ BigInt(0);
var _1n5 = /* @__PURE__ */ BigInt(1);
var _2n3 = /* @__PURE__ */ BigInt(2);
function sqrtMod(y) {
  const P = secp256k1_CURVE.p;
  const _3n3 = BigInt(3), _6n = BigInt(6), _11n = BigInt(11), _22n = BigInt(22);
  const _23n = BigInt(23), _44n = BigInt(44), _88n = BigInt(88);
  const b2 = y * y * y % P;
  const b3 = b2 * b2 * y % P;
  const b6 = pow2(b3, _3n3, P) * b3 % P;
  const b9 = pow2(b6, _3n3, P) * b3 % P;
  const b11 = pow2(b9, _2n3, P) * b2 % P;
  const b22 = pow2(b11, _11n, P) * b11 % P;
  const b44 = pow2(b22, _22n, P) * b22 % P;
  const b88 = pow2(b44, _44n, P) * b44 % P;
  const b176 = pow2(b88, _88n, P) * b88 % P;
  const b220 = pow2(b176, _44n, P) * b44 % P;
  const b223 = pow2(b220, _3n3, P) * b3 % P;
  const t1 = pow2(b223, _23n, P) * b22 % P;
  const t2 = pow2(t1, _6n, P) * b2 % P;
  const root = pow2(t2, _2n3, P);
  if (!Fpk1.eql(Fpk1.sqr(root), y))
    throw new Error("Cannot find square root");
  return root;
}
var Fpk1 = Field(secp256k1_CURVE.p, { sqrt: sqrtMod });
var secp256k1 = createCurve({ ...secp256k1_CURVE, Fp: Fpk1, lowS: true, endo: secp256k1_ENDO }, sha256);
var TAGGED_HASH_PREFIXES = {};
function taggedHash(tag, ...messages) {
  let tagP = TAGGED_HASH_PREFIXES[tag];
  if (tagP === void 0) {
    const tagH = sha256(utf8ToBytes(tag));
    tagP = concatBytes(tagH, tagH);
    TAGGED_HASH_PREFIXES[tag] = tagP;
  }
  return sha256(concatBytes(tagP, ...messages));
}
var pointToBytes = (point) => point.toBytes(true).slice(1);
var Pointk1 = /* @__PURE__ */ (() => secp256k1.Point)();
var hasEven = (y) => y % _2n3 === _0n5;
function schnorrGetExtPubKey(priv) {
  const { Fn, BASE } = Pointk1;
  const d_ = _normFnElement(Fn, priv);
  const p = BASE.multiply(d_);
  const scalar = hasEven(p.y) ? d_ : Fn.neg(d_);
  return { scalar, bytes: pointToBytes(p) };
}
function lift_x(x) {
  const Fp = Fpk1;
  if (!Fp.isValidNot0(x))
    throw new Error("invalid x: Fail if x \u2265 p");
  const xx = Fp.create(x * x);
  const c = Fp.create(xx * x + BigInt(7));
  let y = Fp.sqrt(c);
  if (!hasEven(y))
    y = Fp.neg(y);
  const p = Pointk1.fromAffine({ x, y });
  p.assertValidity();
  return p;
}
var num = bytesToNumberBE;
function challenge(...args) {
  return Pointk1.Fn.create(num(taggedHash("BIP0340/challenge", ...args)));
}
function schnorrGetPublicKey(secretKey) {
  return schnorrGetExtPubKey(secretKey).bytes;
}
function schnorrSign(message, secretKey, auxRand = randomBytes(32)) {
  const { Fn } = Pointk1;
  const m = ensureBytes("message", message);
  const { bytes: px, scalar: d } = schnorrGetExtPubKey(secretKey);
  const a = ensureBytes("auxRand", auxRand, 32);
  const t = Fn.toBytes(d ^ num(taggedHash("BIP0340/aux", a)));
  const rand = taggedHash("BIP0340/nonce", t, px, m);
  const { bytes: rx, scalar: k } = schnorrGetExtPubKey(rand);
  const e = challenge(rx, px, m);
  const sig = new Uint8Array(64);
  sig.set(rx, 0);
  sig.set(Fn.toBytes(Fn.create(k + e * d)), 32);
  if (!schnorrVerify(sig, m, px))
    throw new Error("sign: Invalid signature produced");
  return sig;
}
function schnorrVerify(signature, message, publicKey) {
  const { Fn, BASE } = Pointk1;
  const sig = ensureBytes("signature", signature, 64);
  const m = ensureBytes("message", message);
  const pub = ensureBytes("publicKey", publicKey, 32);
  try {
    const P = lift_x(num(pub));
    const r = num(sig.subarray(0, 32));
    if (!inRange(r, _1n5, secp256k1_CURVE.p))
      return false;
    const s = num(sig.subarray(32, 64));
    if (!inRange(s, _1n5, secp256k1_CURVE.n))
      return false;
    const e = challenge(Fn.toBytes(r), pointToBytes(P), m);
    const R = BASE.multiplyUnsafe(s).add(P.multiplyUnsafe(Fn.neg(e)));
    const { x, y } = R.toAffine();
    if (R.is0() || !hasEven(y) || x !== r)
      return false;
    return true;
  } catch (error) {
    return false;
  }
}
var schnorr = /* @__PURE__ */ (() => {
  const size = 32;
  const seedLength = 48;
  const randomSecretKey = (seed = randomBytes(seedLength)) => {
    return mapHashToField(seed, secp256k1_CURVE.n);
  };
  secp256k1.utils.randomSecretKey;
  function keygen(seed) {
    const secretKey = randomSecretKey(seed);
    return { secretKey, publicKey: schnorrGetPublicKey(secretKey) };
  }
  return {
    keygen,
    getPublicKey: schnorrGetPublicKey,
    sign: schnorrSign,
    verify: schnorrVerify,
    Point: Pointk1,
    utils: {
      randomSecretKey,
      randomPrivateKey: randomSecretKey,
      taggedHash,
      // TODO: remove
      lift_x,
      pointToBytes,
      numberToBytesBE,
      bytesToNumberBE,
      mod
    },
    lengths: {
      secretKey: size,
      publicKey: size,
      publicKeyHasPrefix: false,
      signature: size * 2,
      seed: seedLength
    }
  };
})();

// node_modules/@noble/hashes/esm/sha256.js
var sha2562 = sha256;

// functions/api/bot.js
function getPublicKey(privkeyHex) {
  return bytesToHex(schnorr.getPublicKey(privkeyHex));
}
function serializeEvent(evt) {
  return JSON.stringify([
    0,
    evt.pubkey,
    evt.created_at,
    evt.kind,
    evt.tags,
    evt.content
  ]);
}
function getEventHash(evt) {
  const serialized = serializeEvent(evt);
  const encoder = new TextEncoder();
  return bytesToHex(sha2562(encoder.encode(serialized)));
}
function signEvent(evt, privkeyHex) {
  const hash = getEventHash(evt);
  evt.id = hash;
  evt.sig = bytesToHex(schnorr.sign(hash, privkeyHex));
  return evt;
}

// NIP-44 v2 encryption.
function botBase64Encode(bytes) {
  var s = "";
  for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function hkdfExpand(prk, info, length) {
  var blocks = Math.ceil(length / 32);
  var out = new Uint8Array(blocks * 32);
  var prev = new Uint8Array(0);
  for (var i = 0; i < blocks; i++) {
    prev = hmac(sha256, prk, concatBytes(prev, info, new Uint8Array([i + 1])));
    out.set(prev, i * 32);
  }
  return out.slice(0, length);
}
function nip44ConversationKey(privHex, pubHex) {
  var shared = secp256k1.getSharedSecret(hexToBytes(privHex), hexToBytes("02" + pubHex));
  var sharedX = shared.slice(1, 33);
  return hmac(sha256, utf8ToBytes("nip44-v2"), sharedX);
}
function chachaRotl(x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0; }
function chachaQR(x, a, b, c, d) {
  x[a] = (x[a] + x[b]) >>> 0; x[d] = chachaRotl(x[d] ^ x[a], 16);
  x[c] = (x[c] + x[d]) >>> 0; x[b] = chachaRotl(x[b] ^ x[c], 12);
  x[a] = (x[a] + x[b]) >>> 0; x[d] = chachaRotl(x[d] ^ x[a], 8);
  x[c] = (x[c] + x[d]) >>> 0; x[b] = chachaRotl(x[b] ^ x[c], 7);
}
function chachaReadLE32(b, i) {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}
function chacha20Block(state) {
  var x = state.slice();
  for (var i = 0; i < 10; i++) {
    chachaQR(x, 0, 4, 8, 12); chachaQR(x, 1, 5, 9, 13);
    chachaQR(x, 2, 6, 10, 14); chachaQR(x, 3, 7, 11, 15);
    chachaQR(x, 0, 5, 10, 15); chachaQR(x, 1, 6, 11, 12);
    chachaQR(x, 2, 7, 8, 13); chachaQR(x, 3, 4, 9, 14);
  }
  var out = new Uint8Array(64);
  for (var j = 0; j < 16; j++) {
    var v = (x[j] + state[j]) >>> 0;
    out[j * 4] = v & 0xff; out[j * 4 + 1] = (v >>> 8) & 0xff;
    out[j * 4 + 2] = (v >>> 16) & 0xff; out[j * 4 + 3] = (v >>> 24) & 0xff;
  }
  return out;
}
function chacha20(key, nonce, data) {
  var state = new Uint32Array(16);
  state[0] = 0x61707865; state[1] = 0x3320646e;
  state[2] = 0x79622d32; state[3] = 0x6b206574;
  for (var i = 0; i < 8; i++) state[4 + i] = chachaReadLE32(key, i * 4);
  state[12] = 0;
  state[13] = chachaReadLE32(nonce, 0);
  state[14] = chachaReadLE32(nonce, 4);
  state[15] = chachaReadLE32(nonce, 8);
  var out = new Uint8Array(data.length);
  var counter = 0;
  for (var off = 0; off < data.length; off += 64) {
    state[12] = counter++;
    var block = chacha20Block(state);
    var end = Math.min(64, data.length - off);
    for (var k = 0; k < end; k++) out[off + k] = data[off + k] ^ block[k];
  }
  return out;
}
function nip44PaddedLen(len) {
  if (len <= 32) return 32;
  var nextPower = 1 << (Math.floor(Math.log2(len - 1)) + 1);
  var chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((len - 1) / chunk) + 1);
}
function nip44Encrypt(plaintext, conversationKey) {
  var nonce = randomBytes(32);
  var keys = hkdfExpand(conversationKey, nonce, 76);
  var chachaKey = keys.slice(0, 32);
  var chachaNonce = keys.slice(32, 44);
  var hmacKey = keys.slice(44, 76);
  var pt = utf8ToBytes(plaintext);
  if (pt.length < 1 || pt.length > 65535) throw new Error("invalid plaintext length");
  var padded = new Uint8Array(2 + nip44PaddedLen(pt.length));
  padded[0] = (pt.length >>> 8) & 0xff;
  padded[1] = pt.length & 0xff;
  padded.set(pt, 2);
  var ciphertext = chacha20(chachaKey, chachaNonce, padded);
  var mac = hmac(sha256, hmacKey, concatBytes(nonce, ciphertext));
  return botBase64Encode(concatBytes(new Uint8Array([2]), nonce, ciphertext, mac));
}

// NIP-59 gift wrap.
function secureRandomBelow(n) {
  var buf = new Uint32Array(1);
  var limit = Math.floor(4294967296 / n) * n;
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % n;
}
function secureRandomId(prefix) {
  var bytes = crypto.getRandomValues(new Uint8Array(6));
  return prefix + Array.from(bytes, function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}
function randomTimestampNow() {
  return Math.floor(Date.now() / 1000) - secureRandomBelow(172800);
}
function buildGiftWrappedDM(plaintext, botPrivkey, botPubkey, recipientPubkey) {
  var rumor = {
    kind: 14,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["p", recipientPubkey], ["ms", String(Date.now())], ["bot", "nymchat"]],
    content: plaintext,
    pubkey: botPubkey
  };
  rumor.id = getEventHash(rumor);
  var seal = {
    kind: 13,
    created_at: randomTimestampNow(),
    tags: [],
    content: nip44Encrypt(JSON.stringify(rumor), nip44ConversationKey(botPrivkey, recipientPubkey)),
    pubkey: botPubkey
  };
  signEvent(seal, botPrivkey);
  var ephSk = bytesToHex(randomBytes(32));
  var ephPk = getPublicKey(ephSk);
  var wrap = {
    kind: 1059,
    created_at: randomTimestampNow(),
    tags: [["p", recipientPubkey]],
    content: nip44Encrypt(JSON.stringify(seal), nip44ConversationKey(ephSk, recipientPubkey)),
    pubkey: ephPk
  };
  signEvent(wrap, ephSk);
  return wrap;
}

function buildGiftWrappedDMPair(plaintext, botPrivkey, botPubkey, recipientPubkey) {
  var rumor = {
    kind: 14,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["p", recipientPubkey], ["ms", String(Date.now())], ["bot", "nymchat"]],
    content: plaintext,
    pubkey: botPubkey
  };
  rumor.id = getEventHash(rumor);
  function wrapFor(targetPubkey) {
    var seal = {
      kind: 13,
      created_at: randomTimestampNow(),
      tags: [],
      content: nip44Encrypt(JSON.stringify(rumor), nip44ConversationKey(botPrivkey, targetPubkey)),
      pubkey: botPubkey
    };
    signEvent(seal, botPrivkey);
    var ephSk = bytesToHex(randomBytes(32));
    var ephPk = getPublicKey(ephSk);
    var wrap = {
      kind: 1059,
      created_at: randomTimestampNow(),
      tags: [["p", targetPubkey]],
      content: nip44Encrypt(JSON.stringify(seal), nip44ConversationKey(ephSk, targetPubkey)),
      pubkey: ephPk
    };
    signEvent(wrap, ephSk);
    return wrap;
  }
  return { event: wrapFor(recipientPubkey), selfEvent: wrapFor(botPubkey) };
}

function botBase64Decode(b64) {
  var s = atob(b64);
  var out = new Uint8Array(s.length);
  for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function nip44Decrypt(payload, conversationKey) {
  var data = botBase64Decode(payload);
  if (data.length < 99 || data[0] !== 2) throw new Error("invalid nip44 payload");
  var nonce = data.slice(1, 33);
  var ciphertext = data.slice(33, data.length - 32);
  var mac = data.slice(data.length - 32);
  var keys = hkdfExpand(conversationKey, nonce, 76);
  var chachaKey = keys.slice(0, 32);
  var chachaNonce = keys.slice(32, 44);
  var hmacKey = keys.slice(44, 76);
  var expectedMac = hmac(sha256, hmacKey, concatBytes(nonce, ciphertext));
  var diff = mac.length ^ expectedMac.length;
  for (var i = 0; i < mac.length && i < expectedMac.length; i++) diff |= mac[i] ^ expectedMac[i];
  if (diff !== 0) throw new Error("nip44 mac mismatch");
  var padded = chacha20(chachaKey, chachaNonce, ciphertext);
  var len = (padded[0] << 8) | padded[1];
  if (len < 1 || len + 2 > padded.length) throw new Error("invalid nip44 padding");
  return new TextDecoder().decode(padded.slice(2, 2 + len));
}

var BOT_LIGHTNING_ADDRESS = "69420@cake.cash";
// Backup wallet for every project-owned payment.
var BOT_LIGHTNING_ADDRESS_FALLBACK = "69420@wallet.yakihonne.com";

// Primary first, backup second, env overrides winning; duplicates and malformed entries dropped.
function botLightningAddresses(env) {
  var out = [];
  var candidates = [
    (env && env.BOT_LIGHTNING_ADDRESS) || BOT_LIGHTNING_ADDRESS,
    (env && env.BOT_LIGHTNING_ADDRESS_FALLBACK) || BOT_LIGHTNING_ADDRESS_FALLBACK
  ];
  for (var i = 0; i < candidates.length; i++) {
    var a = candidates[i];
    if (typeof a !== "string") continue;
    var parts = a.split("@");
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
    if (out.indexOf(a) === -1) out.push(a);
  }
  return out;
}

function authPayloadHashHex(text) {
  return bytesToHex(sha256(utf8ToBytes(String(text))));
}

function canonicalAuthBody(body) {
  if (!body || typeof body !== "object") return body;
  var out = {};
  var keys = Object.keys(body).filter(function (k) { return k !== "auth"; }).sort();
  for (var i = 0; i < keys.length; i++) out[keys[i]] = body[keys[i]];
  return out;
}

var AUTH_MAX_AGE_S = 120;
var AUTH_MAX_FUTURE_S = 60;
var AUTH_REPLAY_TTL_S = AUTH_MAX_AGE_S + AUTH_MAX_FUTURE_S + 15;

var AUTH_PAYLOAD_REQUIRED = {
  "transfer-credits": 1,
  "shop-transfer": 1,
  "voucher-issue": 1,
  "gift-create": 1,
  "panic-mark": 1,
  "panic-clear": 1,
  "switch-set": 1,
  "switch-off": 1,
  "report-details": 1
};

function verifyClientAuth(auth, expectedPubkey, binding) {
  try {
    if (!auth || typeof auth !== "object") return false;
    if (typeof auth.pubkey !== "string" || !/^[0-9a-f]{64}$/.test(auth.pubkey)) return false;
    if (auth.pubkey !== expectedPubkey) return false;
    if (auth.kind !== 27235) return false;
    var nowSec = Math.floor(Date.now() / 1000);
    // Auth events are short-lived request proofs.
    var maxAgeSec = binding && binding.maxAgeSec > 0 ? binding.maxAgeSec : AUTH_MAX_AGE_S;
    if (!auth.created_at || Math.abs(nowSec - auth.created_at) > maxAgeSec) return false;
    if (auth.created_at - nowSec > AUTH_MAX_FUTURE_S) return false;
    if (getEventHash(auth) !== auth.id) return false;
    if (!schnorr.verify(auth.sig, auth.id, auth.pubkey)) return false;
    // Optional NIP-98-style binding of endpoint, method and action so a captured auth can't be replayed elsewhere.
    if (binding) {
      var tags = Array.isArray(auth.tags) ? auth.tags : [];
      var tagVal = function (name) {
        for (var i = 0; i < tags.length; i++) {
          if (Array.isArray(tags[i]) && tags[i][0] === name) return tags[i][1];
        }
        return null;
      };
      if (binding.action && tagVal("action") !== binding.action) return false;
      if (String(tagVal("method") || "").toUpperCase() !== "POST") return false;
      if (binding.url) {
        var got = tagVal("u");
        if (!got) return false;
        try {
          var ua = new URL(got), ub = new URL(binding.url);
          if (ua.origin !== ub.origin || ua.pathname !== ub.pathname) return false;
        } catch (e) { return false; }
      }
      var payloadTag = tagVal("payload");
      if (payloadTag == null && typeof binding.body !== "undefined" && AUTH_PAYLOAD_REQUIRED[binding.action]) return false;
      if (payloadTag != null && typeof binding.body !== "undefined") {
        var expected = authPayloadHashHex(JSON.stringify(canonicalAuthBody(binding.body)));
        if (String(payloadTag).toLowerCase() !== expected) return false;
      }
    }
    return true;
  } catch (e) {
    return false;
  }
}

async function enforceAuthReplay(ledgerCall, env, authId, ttl) {
  var rp = await ledgerCall(env, { op: "replay", id: authId, ttl: Math.max(Number(ttl) || 0, AUTH_REPLAY_TTL_S) });
  if (rp && rp._noLedger) return { ok: false, status: 503, error: "Service temporarily unavailable." };
  if (!rp || !rp.fresh) return { ok: false, status: 401, error: "This authorization was already used. Please retry." };
  return { ok: true };
}

// NIP-57 zap receipt (kind 9735) check; returns an error string, or null when valid.
function validateZapReceipt(receipt, pending) {
  if (!receipt || typeof receipt !== "object") return "Zap receipt missing.";
  if (receipt.kind !== 9735) return "Not a zap receipt.";
  if (receipt.pubkey !== pending.providerPubkey) return "Zap receipt is not from the bot's Lightning wallet.";
  try {
    if (getEventHash(receipt) !== receipt.id) return "Zap receipt failed its integrity check.";
    if (!schnorr.verify(receipt.sig, receipt.id, receipt.pubkey)) return "Zap receipt signature is invalid.";
  } catch (e) {
    return "Zap receipt could not be verified.";
  }
  var bolt = null;
  var tags = receipt.tags || [];
  for (var i = 0; i < tags.length; i++) {
    if (Array.isArray(tags[i]) && tags[i][0] === "bolt11") { bolt = tags[i][1]; break; }
  }
  if (!bolt) return "Zap receipt has no invoice.";
  if (String(bolt).toLowerCase() !== String(pending.pr).toLowerCase()) {
    return "Zap receipt is for a different invoice.";
  }
  return null;
}

function parseNwcUri(uri) {
  if (typeof uri !== "string") return null;
  var m = uri.trim().match(/^nostr\+walletconnect:(?:\/\/)?([0-9a-f]{64})(?:\?(.*))?$/i);
  if (!m) return null;
  var params = new URLSearchParams(m[2] || "");
  var secret = params.get("secret");
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) return null;
  var relay = null;
  var relays = params.getAll("relay");
  for (var i = 0; i < relays.length; i++) {
    if (/^wss?:\/\//i.test(relays[i])) { relay = relays[i]; break; }
  }
  if (!relay) return null;
  return { walletPubkey: m[1].toLowerCase(), relay: relay, secret: secret.toLowerCase() };
}

// NIP-04, only as the negotiated fallback for legacy NWC wallets without nip44_v2.
async function nip04Encrypt(privHex, pubHex, text) {
  var key = secp256k1.getSharedSecret(hexToBytes(privHex), hexToBytes("02" + pubHex)).slice(1, 33);
  var ck = await crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["encrypt"]);
  var iv = randomBytes(16);
  var ct = await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv }, ck, utf8ToBytes(text));
  return botBase64Encode(new Uint8Array(ct)) + "?iv=" + botBase64Encode(iv);
}
async function nip04Decrypt(privHex, pubHex, payload) {
  var parts = String(payload).split("?iv=");
  if (parts.length !== 2) throw new Error("Invalid NIP-04 payload.");
  var key = secp256k1.getSharedSecret(hexToBytes(privHex), hexToBytes("02" + pubHex)).slice(1, 33);
  var ck = await crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["decrypt"]);
  var pt = await crypto.subtle.decrypt({ name: "AES-CBC", iv: botBase64Decode(parts[1]) }, ck, botBase64Decode(parts[0]));
  return new TextDecoder().decode(pt);
}

// NIP-47 negotiation from the kind 13194 info event: prefer nip44_v2, otherwise nip04-only.
function nwcSchemeFromInfo(infoEvt) {
  if (!infoEvt) return "nip44_v2";
  var tag = (infoEvt.tags || []).find(function (t) { return t[0] === "encryption"; });
  if (!tag) return "nip04";
  return String(tag[1] || "").split(/\s+/).indexOf("nip44_v2") >= 0 ? "nip44_v2" : "nip04";
}
async function nwcEncrypt(scheme, cfg, convKey, plaintext) {
  if (scheme === "nip44_v2") return nip44Encrypt(plaintext, convKey);
  return await nip04Encrypt(cfg.secret, cfg.walletPubkey, plaintext);
}
async function nwcDecrypt(scheme, cfg, convKey, payload) {
  if (scheme === "nip44_v2") return nip44Decrypt(payload, convKey);
  return await nip04Decrypt(cfg.secret, cfg.walletPubkey, payload);
}

var BOLT11_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bolt11PaymentHash(bolt11) {
  var s = String(bolt11 || "").toLowerCase();
  var sep = s.lastIndexOf("1");
  if (sep < 1 || s.length - sep < 8) return null;
  var words = [];
  for (var i = sep + 1; i < s.length - 6; i++) {
    var v = BOLT11_CHARSET.indexOf(s[i]);
    if (v < 0) return null;
    words.push(v);
  }
  var pos = 7;
  while (pos + 3 <= words.length) {
    var type = words[pos];
    var len = words[pos + 1] * 32 + words[pos + 2];
    var start = pos + 3;
    if (start + len > words.length) return null;
    if (type === 1 && len === 52) {
      var acc = 0, bits = 0, out = [];
      for (var j = start; j < start + len; j++) {
        acc = (acc << 5) | words[j];
        bits += 5;
        while (bits >= 8) {
          bits -= 8;
          out.push((acc >> bits) & 255);
        }
        acc &= (1 << bits) - 1;
      }
      return out.length >= 32 ? bytesToHex(new Uint8Array(out.slice(0, 32))) : null;
    }
    pos = start + len;
  }
  return null;
}

function preimageMatches(preimage, paymentHash) {
  if (typeof preimage !== "string" || !/^[0-9a-f]{64}$/i.test(preimage) || !paymentHash) return false;
  try {
    return bytesToHex(sha256(hexToBytes(preimage.toLowerCase()))) === paymentHash;
  } catch (e) {
    return false;
  }
}

function nwcResultIsPaid(result, paymentHash) {
  if (!result || typeof result !== "object") return false;
  var state = typeof result.state === "string" ? result.state.toLowerCase() : "";
  if (state) return state === "settled";
  if (Number(result.settled_at) > 0) return true;
  if (preimageMatches(result.preimage, paymentHash)) return true;
  return result.paid === true;
}

function nwcResultIsFor(parsed, bolt11, paymentHash) {
  if (!parsed || parsed.result_type !== "lookup_invoice") return false;
  var r = parsed.result;
  if (!r || typeof r !== "object") return false;
  if (paymentHash && typeof r.payment_hash === "string") return r.payment_hash.toLowerCase() === paymentHash;
  if (typeof r.invoice === "string") return r.invoice.toLowerCase() === String(bolt11).toLowerCase();
  return false;
}

function nwcReplyAuthentic(evt, walletPubkey, requestId) {
  if (!evt || evt.pubkey !== walletPubkey || typeof evt.sig !== "string") return false;
  try {
    if (getEventHash(evt) !== evt.id) return false;
    if (!schnorr.verify(evt.sig, evt.id, evt.pubkey)) return false;
  } catch (e) {
    return false;
  }
  var tags = Array.isArray(evt.tags) ? evt.tags : [];
  return tags.some(function (t) { return Array.isArray(t) && t[0] === "e" && t[1] === requestId; });
}

// NIP-47 lookup_invoice against the bot wallet; works even when the wallet publishes no zap receipt.
async function nwcInvoicePaid(nwcUri, bolt11, timeoutMs) {
  var cfg = parseNwcUri(nwcUri);
  if (!cfg || !bolt11) return false;
  var convKey = nip44ConversationKey(cfg.secret, cfg.walletPubkey);
  var clientPubkey = getPublicKey(cfg.secret);
  var paymentHash = bolt11PaymentHash(bolt11);
  var budget = timeoutMs || 8000;
  return await new Promise(function (resolve) {
    var done = false, ws;
    var timer = null, infoTimer = null, retryTimer = null;
    var infoSub = secureRandomId("nwci-");
    var tried = [];
    var subScheme = {};
    var reqIds = {};
    var subReq = {};
    var open = 0;

    function finish(val) {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (infoTimer) clearTimeout(infoTimer);
      if (retryTimer) clearTimeout(retryTimer);
      try { ws.close(); } catch (e) {}
      resolve(val);
    }

    function otherScheme() {
      return tried.indexOf("nip44_v2") >= 0 ? "nip04" : "nip44_v2";
    }

    function tryScheme(sch) {
      sendLookup(sch).catch(function () {});
    }

    async function sendLookup(sch) {
      if (done || tried.indexOf(sch) >= 0) return;
      tried.push(sch);
      if (infoTimer) { clearTimeout(infoTimer); infoTimer = null; }
      try { ws.send(JSON.stringify(["CLOSE", infoSub])); } catch (e) {}
      var sub = secureRandomId("nwc-");
      try {
        var tags = [["p", cfg.walletPubkey]];
        if (sch === "nip44_v2") tags.push(["encryption", sch]);
        var reqEvt = {
          kind: 23194,
          created_at: Math.floor(Date.now() / 1000),
          tags: tags,
          content: await nwcEncrypt(sch, cfg, convKey, JSON.stringify({
            method: "lookup_invoice",
            params: { invoice: bolt11 }
          })),
          pubkey: clientPubkey
        };
        signEvent(reqEvt, cfg.secret);
        if (done) return;
        subScheme[sub] = sch;
        reqIds[reqEvt.id] = sub;
        subReq[sub] = reqEvt.id;
        open++;
        ws.send(JSON.stringify(["REQ", sub, {
          kinds: [23195], authors: [cfg.walletPubkey], "#e": [reqEvt.id], limit: 1
        }]));
        ws.send(JSON.stringify(["EVENT", reqEvt]));
      } catch (e) {
        failAttempt(sub);
        return;
      }
      if (tried.length < 2) {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(function () { tryScheme(otherScheme()); }, Math.max(1200, Math.floor(budget / 3)));
      }
    }

    function failAttempt(sub) {
      if (subScheme[sub]) { dropSub(sub); return; }
      if (done) return;
      if (tried.length < 2) tryScheme(otherScheme());
      else finish(false);
    }

    function dropSub(sub) {
      if (!subScheme[sub]) return;
      delete subScheme[sub];
      open--;
      if (open > 0 || done) return;
      if (tried.length < 2) tryScheme(otherScheme());
      else finish(false);
    }

    try {
      ws = new WebSocket(cfg.relay);
    } catch (e) {
      resolve(false);
      return;
    }
    timer = setTimeout(function () { finish(false); }, budget);
    ws.addEventListener("open", function () {
      try {
        ws.send(JSON.stringify(["REQ", infoSub, { kinds: [13194], authors: [cfg.walletPubkey], limit: 1 }]));
      } catch (e) { finish(false); return; }
      infoTimer = setTimeout(function () { tryScheme("nip44_v2"); }, 1500);
    });
    ws.addEventListener("message", async function (msg) {
      try {
        var data = JSON.parse(msg.data);
        if (!Array.isArray(data)) return;
        if (data[0] === "EVENT" && data[1] === infoSub && data[2] && data[2].kind === 13194) {
          await sendLookup(nwcSchemeFromInfo(data[2]));
        } else if ((data[0] === "EOSE" || data[0] === "CLOSED") && data[1] === infoSub) {
          if (!tried.length) await sendLookup("nip44_v2");
        } else if (data[0] === "EVENT" && subScheme[data[1]] && data[2] && data[2].kind === 23195) {
          var evt = data[2];
          if (!nwcReplyAuthentic(evt, cfg.walletPubkey, subReq[data[1]])) return;
          var parsed;
          try {
            parsed = JSON.parse(await nwcDecrypt(subScheme[data[1]], cfg, convKey, evt.content));
          } catch (e) { dropSub(data[1]); return; }
          if (parsed && parsed.error) { finish(false); return; }
          if (!nwcResultIsFor(parsed, bolt11, paymentHash)) return;
          finish(nwcResultIsPaid(parsed.result, paymentHash));
        } else if (data[0] === "CLOSED" && subScheme[data[1]]) {
          dropSub(data[1]);
        } else if (data[0] === "OK" && data[2] === false && reqIds[data[1]]) {
          dropSub(reqIds[data[1]]);
        }
      } catch (e) {}
    });
    ws.addEventListener("error", function () { finish(false); });
    ws.addEventListener("close", function () { finish(false); });
  });
}

var ZAP_RECEIPT_RELAYS = ["wss://relay.damus.io", "wss://offchain.pub", "wss://relay.primal.net", "wss://nos.lol"];

function zapReceiptOnRelay(url, filter, pending, timeoutMs) {
  return new Promise(function (resolve) {
    var done = false, ws, timer;
    function finish(val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch (e) {}
      resolve(val);
    }
    try { ws = new WebSocket(url); } catch (e) { resolve(null); return; }
    timer = setTimeout(function () { finish(null); }, timeoutMs);
    var sub = "zr-" + Math.random().toString(36).slice(2, 10);
    ws.addEventListener("open", function () {
      try { ws.send(JSON.stringify(["REQ", sub, filter])); } catch (e) { finish(null); }
    });
    ws.addEventListener("message", function (msg) {
      var data;
      try { data = JSON.parse(msg.data); } catch (e) { return; }
      if (!Array.isArray(data) || data[1] !== sub) return;
      if (data[0] === "EVENT" && data[2] && !validateZapReceipt(data[2], pending)) finish(true);
      else if (data[0] === "EOSE") finish(false);
      else if (data[0] === "CLOSED") finish(null);
    });
    ws.addEventListener("error", function () { finish(null); });
    ws.addEventListener("close", function () { finish(null); });
  });
}

async function zapReceiptOnRelays(pending, timeoutMs) {
  if (!pending || !pending.pr || !/^[0-9a-f]{64}$/.test(String(pending.providerPubkey || ""))) return null;
  var filter = {
    kinds: [9735],
    authors: [pending.providerPubkey],
    since: Math.floor((Number(pending.createdAt) || Date.now()) / 1000) - 120,
    limit: 200
  };
  var results = await Promise.all(ZAP_RECEIPT_RELAYS.map(function (url) {
    return zapReceiptOnRelay(url, filter, pending, timeoutMs).catch(function () { return null; });
  }));
  if (results.indexOf(true) >= 0) return true;
  return results.indexOf(false) >= 0 ? false : null;
}

// Tries the invoice's LUD-21 verify URL or NIP-57 receipt first, then the bot wallet's NWC lookup.
function isSafeExternalHttpsUrl(urlStr) {
  try {
    var parsed = new URL(String(urlStr || ""));
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    var host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host) return false;
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (host.indexOf(":") !== -1) return !ipv6Blocked(parsed.hostname.toLowerCase());
    var parts = host.split(".");
    if (parts.length <= 4 && parts.every(function (p) { return p !== "" && (/^0x[0-9a-f]+$/i.test(p) || /^0[0-7]+$/.test(p) || /^[0-9]+$/.test(p)); })) {
      if (parts.length !== 4 || parts.some(function (p) { return !/^\d{1,3}$/.test(p) || (p.length > 1 && p.charAt(0) === "0"); })) return false;
      var a = +parts[0], b = +parts[1], c = +parts[2], d = +parts[3];
      if (a > 255 || b > 255 || c > 255 || d > 255) return false;
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 192 && b === 0 && c === 0) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
      if (a === 198 && (b === 18 || b === 19)) return false;
      if (a >= 224) return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

var DOH_URL = "https://cloudflare-dns.com/dns-query";
var DNS_CACHE_TTL = 300000;
var DNS_TIMEOUT_MS = 3000;
var DNS_ATTEMPTS = 2;
var dnsPrivateCache = new Map();
var RUNTIME_WEBSOCKET = typeof WebSocket === "function" ? WebSocket : null;

function shouldCheckRelayDns(env) {
  if (env && env.RELAY_DNS_CHECK) return true;
  return RUNTIME_WEBSOCKET !== null && globalThis.WebSocket === RUNTIME_WEBSOCKET;
}

function resetDnsPrivateCache() {
  dnsPrivateCache.clear();
}

function ipv4ToInt(host) {
  var parts = String(host || "").split(".");
  if (parts.length === 0 || parts.length > 4) return null;
  var nums = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p === "") return null;
    var n;
    if (/^0x[0-9a-f]+$/i.test(p)) n = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) n = parseInt(p, 8);
    else if (/^[0-9]+$/.test(p)) n = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(n);
  }
  var len = nums.length;
  for (var j = 0; j < len - 1; j++) {
    if (nums[j] > 255) return null;
  }
  var last = nums[len - 1];
  var maxLast = Math.pow(256, 4 - (len - 1));
  if (last >= maxLast) return null;
  var value = last;
  for (var k = 0; k < len - 1; k++) value += nums[k] * Math.pow(256, 3 - k);
  return value >>> 0;
}

function ipv4IntIsPrivate(v) {
  var a = (v >>> 24) & 0xff, b = (v >>> 16) & 0xff;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && ((v >>> 8) & 0xff) === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function ipv6IsPrivate(host) {
  var h = String(host || "").toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  var pct = h.indexOf("%");
  if (pct !== -1) h = h.slice(0, pct);
  if (h === "::1" || h === "::" || h === "0:0:0:0:0:0:0:1") return true;
  if (ipv6Blocked(h)) return true;
  var mapped = h.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) {
    var v = ipv4ToInt(mapped[1]);
    if (v !== null && ipv4IntIsPrivate(v)) return true;
  }
  var mappedHex = h.match(/^(?:(?:0+:){5}|::)(?:ffff:(?:0+:)?|0+:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    var vh = ((parseInt(mappedHex[1], 16) << 16) | parseInt(mappedHex[2], 16)) >>> 0;
    if (ipv4IntIsPrivate(vh)) return true;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true;
  return false;
}

function hostNeedsDnsCheck(urlStr) {
  try {
    var host = new URL(urlStr).hostname.toLowerCase().replace(/\.$/, "");
    if (!host || host.indexOf(":") !== -1) return false;
    return ipv4ToInt(host) === null;
  } catch (e) {
    return false;
  }
}

async function dohAnswers(host, type) {
  var init = { headers: { Accept: "application/dns-json" } };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") init.signal = AbortSignal.timeout(DNS_TIMEOUT_MS);
  var resp = await fetch(DOH_URL + "?name=" + encodeURIComponent(host) + "&type=" + type, init);
  if (!resp.ok) throw new Error("DoH " + resp.status);
  var data = await resp.json();
  return data && Array.isArray(data.Answer) ? data.Answer : [];
}

async function hostAddressScope(rawHost) {
  var host = String(rawHost || "").toLowerCase().replace(/\.$/, "");
  if (!host) return "private";
  var now = Date.now();
  var cached = dnsPrivateCache.get(host);
  if (cached && cached.exp > now) return cached.isPrivate ? "private" : "public";
  var answers = null;
  for (var attempt = 0; attempt < DNS_ATTEMPTS && !answers; attempt++) {
    try {
      answers = await Promise.all([dohAnswers(host, "A"), dohAnswers(host, "AAAA")]);
    } catch (e) {
      answers = null;
    }
  }
  if (!answers) return "unknown";
  var isPrivate = false;
  var minTtlMs = Infinity;
  var all = answers[0].concat(answers[1]);
  for (var i = 0; i < all.length; i++) {
    var ans = all[i];
    if (!ans || typeof ans.data !== "string") continue;
    if (typeof ans.TTL === "number" && Number.isFinite(ans.TTL)) {
      var recMs = Math.max(0, Math.floor(ans.TTL * 1000));
      if (recMs < minTtlMs) minTtlMs = recMs;
    }
    var record = ans.data.trim();
    if (ans.type === 1) {
      var v = ipv4ToInt(record);
      if (v !== null && ipv4IntIsPrivate(v)) isPrivate = true;
    } else if (ans.type === 28) {
      if (ipv6IsPrivate(record)) isPrivate = true;
    }
  }
  var cacheMs = isPrivate
    ? DNS_CACHE_TTL
    : (minTtlMs < Infinity ? Math.min(DNS_CACHE_TTL, minTtlMs) : DNS_CACHE_TTL);
  if (cacheMs > 0) {
    dnsPrivateCache.set(host, { isPrivate: isPrivate, exp: now + cacheMs });
  } else {
    dnsPrivateCache.delete(host);
  }
  if (dnsPrivateCache.size > 5000) {
    for (var entry of dnsPrivateCache) {
      if (entry[1].exp <= now) dnsPrivateCache.delete(entry[0]);
    }
    while (dnsPrivateCache.size > 5000) dnsPrivateCache.delete(dnsPrivateCache.keys().next().value);
  }
  return isPrivate ? "private" : "public";
}

async function hostResolvesPrivate(rawHost) {
  return (await hostAddressScope(rawHost)) !== "public";
}

async function fetchNoRedirect(url, init) {
  if (!isSafeExternalHttpsUrl(url)) throw new Error("blocked external url");
  if (hostNeedsDnsCheck(url) && await hostResolvesPrivate(new URL(url).hostname)) {
    throw new Error("blocked private address");
  }
  var resp = await fetch(url, Object.assign({}, init, { redirect: "manual" }));
  if (resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400)) throw new Error("unexpected redirect");
  return resp;
}

async function invoicePaymentStatus(env, pending, receipt) {
  var answered = false;
  if (pending.verifyMethod === "lud21" && pending.verifyUrl && isSafeExternalHttpsUrl(pending.verifyUrl)) {
    try {
      var vr = await fetchNoRedirect(pending.verifyUrl, { headers: { "Accept": "application/json" } });
      var vd = await vr.json();
      answered = true;
      if (vd && (vd.settled || vd.paid)) return true;
    } catch (e) {}
  } else if (pending.verifyMethod === "nip57") {
    if (receipt && !validateZapReceipt(receipt, pending)) return true;
    var onRelays = await zapReceiptOnRelays(pending, 5000);
    if (onRelays === true) return true;
    if (onRelays === false) answered = true;
  }
  if (env && env.BOT_NWC_URI) {
    try {
      if (await nwcInvoicePaid(env.BOT_NWC_URI, pending.pr, 6000)) return true;
      if (pending.verifyMethod === "nwc") answered = true;
    } catch (e) {}
  }
  return answered ? false : null;
}

async function invoicePaymentConfirmed(env, pending, receipt) {
  return (await invoicePaymentStatus(env, pending, receipt)) === true;
}

// Truncate on a character boundary and drop orphan surrogates before handing the text on.
function truncateText(text, max) {
  var s = typeof text === "string" ? text : String(text == null ? "" : text);
  if (s.length <= max) return s;
  var end = max;
  var last = s.charCodeAt(end - 1);
  // A high surrogate in the last slot has its pair on the far side of the cut.
  if (last >= 0xD800 && last <= 0xDBFF) end--;
  return s.slice(0, end);
}

function wellFormedText(text) {
  if (typeof text !== "string") return text;
  // Common case: no surrogate code units at all.
  if (!/[\uD800-\uDFFF]/.test(text)) return text;
  if (typeof text.isWellFormed === "function" && text.isWellFormed()) return text;
  var out = "";
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    if (c >= 0xD800 && c <= 0xDBFF) {
      var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xDC00 && next <= 0xDFFF) {
        out += text.charAt(i) + text.charAt(i + 1);
        i++;
      }
      // A high surrogate with nothing after it: drop it.
    } else if (c >= 0xDC00 && c <= 0xDFFF) {
      // A low surrogate with no high surrogate before it: drop it.
    } else {
      out += text.charAt(i);
    }
  }
  return out;
}

function sanitizeInput(text, max) {
  if (typeof text !== "string") return "";
  text = truncateText(text, max > 0 ? max : 1000);
  // Strip zero-width/invisible characters used for steganographic injection.
  text = text.replace(/[\u200B-\u200F\u2028-\u202F\u2060-\u206F\uFEFF]/g, "");
  return wellFormedText(text).trim();
}

function giftSenderLabel(raw, pubkey) {
  var pk = String(pubkey || "").toLowerCase();
  if (typeof raw !== "string" || !/^[0-9a-f]{64}$/.test(pk)) return "";
  var m = sanitizeInput(raw, 64).match(/^([\s\S]*)#([0-9a-f]{4})$/i);
  if (!m || m[2].toLowerCase() !== pk.slice(-4)) return "";
  var base = m[1].replace(/[\u0000-\u001f\u007f<>#]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  return base ? base + "#" + pk.slice(-4) : "";
}

function ipv6Groups(ip) {
  var s = String(ip || "").toLowerCase().replace(/^\[|\]$/g, "");
  var pct = s.indexOf("%");
  if (pct !== -1) s = s.slice(0, pct);
  if (s.indexOf(":") === -1) return null;
  var v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    if (+v4[1] > 255 || +v4[2] > 255 || +v4[3] > 255 || +v4[4] > 255) return null;
    s = s.slice(0, v4.index) + ((+v4[1] << 8) | +v4[2]).toString(16) + ":" + ((+v4[3] << 8) | +v4[4]).toString(16);
  }
  var halves = s.split("::");
  if (halves.length > 2) return null;
  var head = halves[0] ? halves[0].split(":") : [];
  var tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  var fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  var parts = head.slice();
  for (var i = 0; i < fill; i++) parts.push("0");
  parts = parts.concat(tail);
  var out = [];
  for (var j = 0; j < parts.length; j++) {
    if (!/^[0-9a-f]{1,4}$/.test(parts[j])) return null;
    out.push(parseInt(parts[j], 16));
  }
  return out;
}

function ipv6Blocked(host) {
  var g = ipv6Groups(host);
  if (!g) return true;
  if (!g[0] && !g[1] && !g[2] && !g[3] && !g[4]) return true;
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
  if ((g[0] & 0xff00) === 0xff00) return true;
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;
  if (g[0] === 0x2002) return true;
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true;
  if (g[0] === 0x100 && !g[1] && !g[2] && !g[3]) return true;
  return false;
}

function ipv6NetKey(ip) {
  var g = ipv6Groups(ip);
  if (!g) return "";
  if (!g[0] && !g[1] && !g[2] && !g[3] && !g[4] && g[5] === 0xffff) {
    return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join(".");
  }
  var hex = function (n) { return ("000" + n.toString(16)).slice(-4); };
  return hex(g[0]) + ":" + hex(g[1]) + ":" + hex(g[2]) + ":" + hex(g[3]) + "::/64";
}

var RATE_CACHE_HOST = "https://nymchat-rate.invalid";
var CACHE_RATE_SLOTS = 60;
var CACHE_RATE_WRITERS_MAX = 16;
var CACHE_RATE_KEYS_MAX = 4096;
var CACHE_RATE_ENTRIES_MAX = 32768;
var RATE_LOCK_WAIT_MS = 2000;
var RATE_LOG_FIRST = 20;
var rateWriterId = "";
var rateKnown = new Map();
var rateKnownEntries = 0;
var rateLocks = new Map();
var rateErrors = 0;
var rateMisses = 0;
var rateOpen = 0;

function rateWriter() {
  if (!rateWriterId) rateWriterId = bytesToHex(randomBytes(6));
  return rateWriterId;
}

function rateSlotMs(span) {
  return Math.max(1, Math.floor(span / CACHE_RATE_SLOTS));
}

function rateNote(count, what, detail) {
  if (count <= RATE_LOG_FIRST || count % 1000 === 0) console.warn("rate limit " + what + " (" + count + "): " + detail);
}

function rateEmpty() {
  return { s: [], v: Object.create(null), f: 0 };
}

function rateParse(text) {
  var out = rateEmpty();
  var obj = null;
  try { obj = JSON.parse(text); } catch (e) { return out; }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  if (Array.isArray(obj.s)) {
    for (var i = 0; i < obj.s.length && out.s.length <= CACHE_RATE_SLOTS; i++) {
      var e = obj.s[i];
      if (Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[1] > 0) out.s.push([e[0], e[1]]);
    }
    out.s.sort(function (x, y) { return x[0] - y[0]; });
  }
  if (obj.v && typeof obj.v === "object" && !Array.isArray(obj.v)) {
    var n = 0;
    for (var w of Object.keys(obj.v)) {
      if (n >= CACHE_RATE_WRITERS_MAX * 4) break;
      var x = obj.v[w];
      if (!/^[0-9a-f]{1,32}$/.test(w) || !Array.isArray(x) || !Number.isFinite(x[0]) || x[0] < 0 || !Number.isFinite(x[1])) continue;
      out.v[w] = [x[0], x[1]];
      n++;
    }
  }
  if (Number.isFinite(obj.f)) out.f = obj.f;
  return out;
}

function rateClone(rec) {
  var out = rateEmpty();
  out.s = rec.s.map(function (e) { return [e[0], e[1]]; });
  for (var w in rec.v) out.v[w] = [rec.v[w][0], rec.v[w][1]];
  out.f = rec.f;
  return out;
}

function rateTrim(rec, now, span) {
  rec.s = rec.s.filter(function (e) { return e[0] + span > now; });
  for (var w in rec.v) if (rec.v[w][1] + span <= now) delete rec.v[w];
  if (rec.f + span <= now) rec.f = 0;
}

function rateTotal(rec) {
  var n = 0;
  for (var i = 0; i < rec.s.length; i++) n += rec.s[i][1];
  return n;
}

function rateSlotAdd(list, ts, units, span) {
  var slot = rateSlotMs(span);
  var idx = Math.floor(ts / slot);
  for (var i = list.length - 1; i >= 0; i--) {
    if (Math.floor(list[i][0] / slot) === idx) {
      list[i] = [Math.max(list[i][0], ts), list[i][1] + units];
      return;
    }
  }
  list.push([ts, units]);
  list.sort(function (x, y) { return x[0] - y[0]; });
  if (list.length > CACHE_RATE_SLOTS + 1) list.splice(0, list.length - CACHE_RATE_SLOTS - 1);
}

function rateMine(known, rec) {
  var mine = known ? known.mine : { total: 0, last: 0, log: [] };
  var have = rec.v[rateWriter()];
  if (have && have[0] > mine.total) {
    mine.total = have[0];
    mine.last = Math.max(mine.last, have[1]);
  }
  return mine;
}

function rateRepair(rec, mine, now, span) {
  var me = rateWriter();
  var have = rec.v[me];
  var included = have ? have[0] : (mine.last <= rec.f ? mine.total : 0);
  var missing = mine.total - included;
  var added = 0;
  for (var i = mine.log.length - 1; i >= 0 && missing > 0; i--) {
    var e = mine.log[i];
    if (e[0] + span <= now) break;
    var n = Math.min(missing, e[1]);
    rateSlotAdd(rec.s, e[0], n, span);
    missing -= n;
    added += n;
  }
  if (mine.last + span > now && mine.total > 0) rec.v[me] = [mine.total, mine.last];
  return added;
}

function rateCapWriters(rec) {
  var me = rateWriter();
  var others = Object.keys(rec.v).filter(function (w) { return w !== me; });
  var room = CACHE_RATE_WRITERS_MAX - (rec.v[me] ? 1 : 0);
  if (others.length <= room) return;
  others.sort(function (a, b) { return (rec.v[b][1] - rec.v[a][1]) || (a < b ? -1 : 1); });
  others.slice(room).forEach(function (w) {
    rec.f = Math.max(rec.f, rec.v[w][1]);
    delete rec.v[w];
  });
}

function rateWaitMs(rec, units, limit, now, span) {
  var total = rateTotal(rec);
  if (total + units <= limit) return 0;
  if (units > limit) return span;
  var freed = 0;
  for (var i = 0; i < rec.s.length; i++) {
    freed += rec.s[i][1];
    if (total - freed + units <= limit) return Math.min(span, Math.max(1, rec.s[i][0] + span - now));
  }
  return span;
}

function rateForget(key) {
  var old = rateKnown.get(key);
  if (!old) return;
  rateKnownEntries -= old.size;
  rateKnown.delete(key);
}

function rateRemember(key, rec, mine, now, span) {
  rateForget(key);
  mine.log = mine.log.filter(function (e) { return e[0] + span > now; });
  var until = 0;
  rec.s.forEach(function (e) { until = Math.max(until, e[0] + span); });
  mine.log.forEach(function (e) { until = Math.max(until, e[0] + span); });
  var size = rec.s.length + mine.log.length + Object.keys(rec.v).length;
  if (until > now) {
    rateKnown.set(key, { rec: rec, mine: mine, until: until, size: size });
    rateKnownEntries += size;
  }
  for (var entry of rateKnown) {
    if (entry[1].until > now && rateKnown.size <= CACHE_RATE_KEYS_MAX && rateKnownEntries <= CACHE_RATE_ENTRIES_MAX) break;
    rateForget(entry[0]);
  }
}

function rateLocked(keys, fn) {
  var uniq = Array.from(new Set(keys));
  var before = [];
  uniq.forEach(function (k) { if (rateLocks.has(k)) before.push(rateLocks.get(k)); });
  var release;
  var gate = new Promise(function (r) { release = r; });
  uniq.forEach(function (k) { rateLocks.set(k, gate); });
  var timer = null;
  var ready = before.length
    ? Promise.race([Promise.all(before), new Promise(function (r) { timer = setTimeout(r, RATE_LOCK_WAIT_MS); })])
    : Promise.resolve();
  return ready.then(function () {
    if (timer) clearTimeout(timer);
    return fn();
  }).finally(function () {
    uniq.forEach(function (k) { if (rateLocks.get(k) === gate) rateLocks.delete(k); });
    release();
  });
}

function rateRequest(url) {
  return new Request(url, { method: "GET" });
}

async function rateRead(url) {
  try {
    var hit = await caches.default.match(rateRequest(url));
    return hit ? rateParse(await hit.text()) : null;
  } catch (e) {
    rateErrors++;
    rateNote(rateErrors, "cache read failed", (e && e.message) || e);
    return null;
  }
}

async function rateWrite(url, rec, span) {
  try {
    await caches.default.put(rateRequest(url), new Response(JSON.stringify({ s: rec.s, v: rec.v, f: rec.f }), {
      headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + Math.ceil(span / 1000) }
    }));
  } catch (e) {
    rateErrors++;
    rateNote(rateErrors, "cache write failed", (e && e.message) || e);
  }
}

async function cacheRateTakeAll(checks) {
  var list = [];
  (Array.isArray(checks) ? checks : []).forEach(function (c) {
    if (!c || !c.who) return;
    list.push({
      bucket: String(c.bucket),
      url: RATE_CACHE_HOST + "/roll/" + encodeURIComponent(c.bucket) + "?k=" + encodeURIComponent(c.who),
      units: Number(c.units) > 0 ? Number(c.units) : 0,
      limit: Number(c.limit) || 0,
      span: c.windowMs > 0 ? c.windowMs : 60000
    });
  });
  if (!list.length || typeof caches === "undefined" || !caches.default) return { ok: true, retryAfterMs: 0 };
  return rateLocked(list.map(function (c) { return c.url; }), async function () {
    try {
      var cached = await Promise.all(list.map(function (c) { return rateRead(c.url); }));
      var now = Date.now();
      var wait = 0;
      list.forEach(function (c, i) {
        var known = rateKnown.get(c.url);
        if (known && known.until <= now) known = null;
        if (!cached[i] && known) {
          rateMisses++;
          rateNote(rateMisses, "cache miss, count kept from memory", c.bucket);
        }
        c.rec = cached[i] || (known ? rateClone(known.rec) : rateEmpty());
        rateTrim(c.rec, now, c.span);
        c.mine = rateMine(known, c.rec);
        c.dirty = rateRepair(c.rec, c.mine, now, c.span) > 0 || (!cached[i] && c.rec.s.length > 0);
        wait = Math.max(wait, rateWaitMs(c.rec, c.units, c.limit, now, c.span));
      });
      if (wait <= 0) {
        list.forEach(function (c) {
          if (c.units <= 0) return;
          rateSlotAdd(c.rec.s, now, c.units, c.span);
          rateSlotAdd(c.mine.log, now, c.units, c.span);
          c.mine.total += c.units;
          c.mine.last = Math.max(c.mine.last, now);
          c.rec.v[rateWriter()] = [c.mine.total, c.mine.last];
          c.dirty = true;
        });
      }
      list.forEach(function (c) {
        rateCapWriters(c.rec);
        rateRemember(c.url, c.rec, c.mine, now, c.span);
      });
      await Promise.all(list.filter(function (c) { return c.dirty; }).map(function (c) { return rateWrite(c.url, c.rec, c.span); }));
      return wait > 0 ? { ok: false, retryAfterMs: wait } : { ok: true, retryAfterMs: 0 };
    } catch (e) {
      rateOpen++;
      rateNote(rateOpen, "failed open", (e && e.message) || e);
      return { ok: true, retryAfterMs: 0 };
    }
  });
}

async function cacheRateTake(bucket, who, units, limit, windowMs) {
  return (await cacheRateTakeAll([{ bucket: bucket, who: who, units: units, limit: limit, windowMs: windowMs }])).ok;
}

function cacheRateKnownOver(bucket, who, units, limit, windowMs) {
  if (!who) return false;
  var known = rateKnown.get(RATE_CACHE_HOST + "/roll/" + encodeURIComponent(bucket) + "?k=" + encodeURIComponent(who));
  var now = Date.now();
  var span = windowMs > 0 ? windowMs : 60000;
  var rec = known && known.until > now ? rateClone(known.rec) : rateEmpty();
  rateTrim(rec, now, span);
  return rateWaitMs(rec, Number(units) > 0 ? Number(units) : 0, Number(limit) || 0, now, span) > 0;
}

var EARLY_HOLD_CHARS_MAX = 16 * 1024 * 1024;
var earlyHeld = 0;

function earlyHoldTake(n) {
  var size = Number(n) > 0 ? Number(n) : 0;
  if (earlyHeld + size > EARLY_HOLD_CHARS_MAX) return false;
  earlyHeld += size;
  return true;
}

function earlyHoldGive(n) {
  var size = Number(n) > 0 ? Number(n) : 0;
  earlyHeld = Math.max(0, earlyHeld - size);
}

function earlyHoldStats() {
  return { held: earlyHeld, max: EARLY_HOLD_CHARS_MAX };
}

function cacheRateStats() {
  return { keys: rateKnown.size, entries: rateKnownEntries, locks: rateLocks.size, writer: rateWriterId, errors: rateErrors, misses: rateMisses, failedOpen: rateOpen };
}

function cacheRateReset() {
  rateKnown.clear();
  rateKnownEntries = 0;
}

const CLIENT_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

export {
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
  canonicalAuthBody,
  authPayloadHashHex,
  AUTH_PAYLOAD_REQUIRED,
  enforceAuthReplay,
  AUTH_REPLAY_TTL_S,
  ipv6Groups,
  ipv6Blocked,
  ipv6NetKey,
  ipv4ToInt,
  ipv4IntIsPrivate,
  ipv6IsPrivate,
  hostNeedsDnsCheck,
  hostAddressScope,
  hostResolvesPrivate,
  resetDnsPrivateCache,
  shouldCheckRelayDns,
  isSafeExternalHttpsUrl,
  fetchNoRedirect,
  cacheRateTake,
  cacheRateTakeAll,
  cacheRateKnownOver,
  earlyHoldTake,
  earlyHoldGive,
  earlyHoldStats,
  cacheRateStats,
  cacheRateReset,
  CACHE_RATE_KEYS_MAX,
  CACHE_RATE_ENTRIES_MAX,
  CACHE_RATE_WRITERS_MAX,
  validateZapReceipt,
  parseNwcUri,
  nwcInvoicePaid,
  nwcResultIsPaid,
  bolt11PaymentHash,
  invoicePaymentConfirmed,
  invoicePaymentStatus,
  sanitizeInput,
  giftSenderLabel,
  truncateText,
  wellFormedText,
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
  BOT_LIGHTNING_ADDRESS_FALLBACK,
  botLightningAddresses,
  CLIENT_CORS_HEADERS
};
