var NYM_MAX = 20;
var NYM_UNITS = 80;
var NYM_LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
var NYM_TO_SPACE = /[\t\n\v\f\r\u0085\u2028\u2029\u00a0\u1680\u2000-\u200a\u202f\u205f]/g;
var NYM_CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
var NYM_INVISIBLE = /[\u200b\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\u2060-\u2064\ufeff\u00ad\u034f\u180e\u115f\u1160\u3164\uffa0\u17b4\u17b5\u2800\ufff9-\ufffb\u{1bca0}-\u{1bca3}\u{e0001}]/gu;
var NYM_BLANK = /[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200d\u2060-\u2064\u2800\u3164\uffa0]/g;
var NYM_FORMAT = /[^\P{Cf}\u200c\u200d\u{e0020}-\u{e007f}]/gu;
var NYM_SELECTOR = /[\ufe00-\ufe0f\u180b-\u180d\u180f\uff9e\uff9f\u{1f3fb}-\u{1f3ff}\u{e0100}-\u{e01ef}]/u;
var NYM_EMOJI_CP = /^\p{Emoji}$/u;
var NYM_MOD_BASE_CP = /^\p{Emoji_Modifier_Base}$/u;
var NYM_HAN_CP = /^\p{Script=Han}$/u;
var NYM_MONGOL_CP = /^[\u1820-\u18aa]$/u;
var NYM_KANA_CP = /^[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9d]$/u;
var NYM_TAG_RUN = /[\u{e0020}-\u{e007f}]+/gu;
var NYM_TAG_SEQ = /^[\u{e0020}-\u{e007e}]+\u{e007f}$/u;
var NYM_TAG_BASE = /\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?$/u;
var NYM_JOIN_SKIP = /^[\p{M}\u{1f3fb}-\u{1f3ff}]$/u;
var NYM_PICT = /^\p{Extended_Pictographic}$/u;
var NYM_JOIN_LETTER = /^(?=\p{L})[\u0600-\u06ff\u0700-\u074f\u0750-\u077f\u07c0-\u07ff\u0860-\u086f\u0870-\u089f\u08a0-\u08ff\u0900-\u0dff\ua8e0-\ua8ff\ufb50-\ufdff\ufe70-\ufefe]$/u;
var NYM_MARK_RUN = /\p{M}{5,}/gu;
var NYM_TAG4 = /[#\uff03\ufe5f\u266f]+(?=[0-9a-f\uff10-\uff19\uff21-\uff26\uff41-\uff46]{4}(?![0-9a-z_\uff10-\uff19\uff21-\uff3a\uff3f\uff41-\uff5a]))/gi;
var NYM_EDGE = /^[ \u3000]+|[ \u3000]+$/g;
var NYM_AT_SPACE = /(?<=[ \u3000])@+/g;
var NYM_PLAIN = /^(?![\s\S]* @)[!"$-~](?:[ !"$-~]{0,18}[!"$-~])?$/;
var NYM_RESERVED = ["nymbot", "luxas"];
var NYM_LOOK_UPPER = { "I": "l", "\u0391": "a", "\u0392": "b", "\u0399": "l", "\u039c": "m", "\u039d": "n", "\u039f": "o", "\u03a4": "t", "\u03a5": "y", "\u03a7": "x", "\u0405": "s", "\u0406": "l", "\u0410": "a", "\u0412": "b", "\u041c": "m", "\u041e": "o", "\u0422": "t", "\u0423": "y", "\u0425": "x", "\u04ae": "y", "\u04c0": "l" };
var NYM_LOOK_LOWER = { "0": "o", "1": "l", "\u03b1": "a", "\u03b7": "n", "\u03bf": "o", "\u03c4": "t", "\u03c5": "u", "\u03c7": "x", "\u0430": "a", "\u0432": "b", "\u043c": "m", "\u043e": "o", "\u043f": "n", "\u0442": "t", "\u0443": "y", "\u0445": "x", "\u044c": "b", "\u0455": "s", "\u04af": "y", "\u04cf": "l", "\u0274": "n", "\u028f": "y", "\u0299": "b", "\u029f": "l", "\u1d00": "a", "\u1d0d": "m", "\u1d0f": "o", "\u1d1b": "t", "\u1d1c": "u", "\ua731": "s" };
var NYM_FOLD = { n: "\u00f1\u0144\u0146\u0148\u01f9\u1e45\u1e47\u1e49\u1e4b\u019e\u0272\u0273\u0235\u014b", y: "\u00fd\u00ff\u0177\u0233\u1e8f\u1e99\u1ef3\u1ef5\u1ef7\u1ef9\u01b4\u024f\u03b3", m: "\u1e3f\u1e41\u1e43\u0271\u217f\u216f", b: "\u1e03\u1e05\u1e07\u0180\u0253\u0183", o: "\u00f2\u00f3\u00f4\u00f5\u00f6\u014d\u014f\u0151\u01a1\u01d2\u01eb\u01ed\u020d\u020f\u022b\u022d\u022f\u0231\u1e4d\u1e4f\u1e51\u1e53\u1ecd\u1ecf\u1ed1\u1ed3\u1ed5\u1ed7\u1ed9\u1edb\u1edd\u1edf\u1ee1\u1ee3\u00f8\u0275", t: "\u0163\u0165\u021b\u1e6b\u1e6d\u1e6f\u1e71\u1e97\u0167\u01ad\u0288\u0236\u01ab", l: "\u013a\u013c\u013e\u1e37\u1e39\u1e3b\u1e3d\u0142\u019a\u0140\u026b\u026c\u026d\u0234|\u01c0\u05c0\u2113\u2223\u0269\u0196\u217c\u216c\ua7ad", u: "\u00f9\u00fa\u00fb\u00fc\u0169\u016b\u016d\u016f\u0171\u0173\u01b0\u01d4\u01d6\u01d8\u01da\u01dc\u0215\u0217\u1e73\u1e75\u1e77\u1e79\u1e7b\u1ee5\u1ee7\u1ee9\u1eeb\u1eed\u1eef\u1ef1\u0289", x: "\u1e8b\u1e8d\u2179\u2169", a: "\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u0101\u0103\u0105\u01ce\u01df\u01e1\u01fb\u0201\u0203\u0227\u1e01\u1ea1\u1ea3\u1ea5\u1ea7\u1ea9\u1eab\u1ead\u1eaf\u1eb1\u1eb3\u1eb5\u1eb7\u2c65\u0251", s: "\u015b\u015d\u015f\u0161\u0219\u1e61\u1e63\u1e65\u1e67\u1e69\u0282\u023f\ua7c5\u2c7e" };
var NYM_FOLD_MAP = nymFoldMap();
var NYM_KEEP = /^[\p{L}\p{N}]$/u;
var nymSegmenter = null;

function nymClusters(s) {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    if (!nymSegmenter) nymSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return Array.from(nymSegmenter.segment(s), function (g) { return g.segment; });
  }
  var out = [];
  var cps = Array.from(s);
  for (var i = 0; i < cps.length; i++) {
    var c = cps[i];
    var prev = out.length ? out[out.length - 1] : "";
    var glue = prev && (/^[\p{M}\u200c\u200d\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]$/u.test(c) || (/\u200d$/.test(prev) && NYM_PICT.test(c)) || (/^[\u{1f1e6}-\u{1f1ff}]$/u.test(c) && /^[\u{1f1e6}-\u{1f1ff}]$/u.test(prev)));
    if (glue) out[out.length - 1] = prev + c;
    else out.push(c);
  }
  return out;
}

function nymCount(s) {
  var v = String(s == null ? "" : s);
  return v.length <= 1 ? v.length : nymClusters(v).length;
}

function nymClip(s) {
  if (s.length <= NYM_MAX) return s;
  var out = "";
  var n = 0;
  var parts = nymClusters(s);
  for (var i = 0; i < parts.length; i++) {
    if (n >= NYM_MAX || out.length + parts[i].length > NYM_UNITS) break;
    out += parts[i];
    n++;
  }
  return out;
}

function nymKeepTags(s) {
  return s.replace(NYM_TAG_RUN, function (run, at, all) {
    return NYM_TAG_SEQ.test(run) && NYM_TAG_BASE.test(all.slice(Math.max(0, at - 4), at)) ? run : "";
  });
}

function nymFoldMap() {
  var out = {};
  Object.keys(NYM_FOLD).forEach(function (k) { Array.from(NYM_FOLD[k]).forEach(function (ch) { out[ch] = k; }); });
  return out;
}

function nymKeepSelectors(s) {
  if (!NYM_SELECTOR.test(s)) return s;
  var out = "";
  var prev = "";
  var cps = Array.from(s);
  for (var i = 0; i < cps.length; i++) {
    var c = cps[i];
    var cp = c.codePointAt(0);
    var keep = true;
    if (cp === 0xfe0e || cp === 0xfe0f) keep = NYM_EMOJI_CP.test(prev);
    else if ((cp >= 0xfe00 && cp <= 0xfe0d) || (cp >= 0xe0100 && cp <= 0xe01ef)) keep = NYM_HAN_CP.test(prev);
    else if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) keep = NYM_MONGOL_CP.test(prev);
    else if (cp === 0xff9e || cp === 0xff9f) keep = NYM_KANA_CP.test(prev);
    else if (cp >= 0x1f3fb && cp <= 0x1f3ff) keep = NYM_MOD_BASE_CP.test(prev);
    if (!keep) continue;
    out += c;
    prev = c;
  }
  return out;
}

function nymKeepJoiners(s) {
  if (!/[\u200c\u200d]/.test(s)) return s;
  var cps = Array.from(s);
  var out = "";
  for (var i = 0; i < cps.length; i++) {
    var c = cps[i];
    if (c !== "\u200c" && c !== "\u200d") { out += c; continue; }
    var p = i - 1;
    while (p >= 0 && NYM_JOIN_SKIP.test(cps[p])) p--;
    var prev = p >= 0 ? cps[p] : "";
    var next = i + 1 < cps.length ? cps[i + 1] : "";
    var emoji = c === "\u200d" && NYM_PICT.test(prev) && NYM_PICT.test(next);
    if (emoji || (NYM_JOIN_LETTER.test(prev) && NYM_JOIN_LETTER.test(next))) out += c;
  }
  return out;
}

function nymNormalizeOnce(s, tail) {
  var v = s.replace(NYM_LONE, "").replace(NYM_TO_SPACE, " ").replace(NYM_CONTROL, "").replace(NYM_INVISIBLE, "").replace(NYM_FORMAT, "");
  v = nymKeepJoiners(nymKeepTags(nymKeepSelectors(v))).replace(NYM_MARK_RUN, function (m) { return Array.from(m).slice(0, 4).join(""); }).replace(NYM_EDGE, "").replace(NYM_AT_SPACE, "");
  if (tail) {
    var own = new RegExp("#" + tail + "$", "i");
    while (own.test(v)) v = v.replace(own, "").replace(NYM_EDGE, "");
  }
  v = v.replace(NYM_TAG4, "").replace(NYM_EDGE, "");
  return nymClip(v).replace(NYM_EDGE, "");
}

function nymBlankOf(input) {
  var kept = input.match(NYM_BLANK);
  return kept ? nymClip(kept.join("")) : "";
}

function nymNormalize(raw, opts) {
  var s = String(raw == null ? "" : raw);
  if (NYM_PLAIN.test(s)) return s;
  var pk = String(opts && opts.pubkey != null ? opts.pubkey : "");
  var tail = /^[0-9a-f]{64}$/i.test(pk) ? pk.slice(-4).toLowerCase() : /^[0-9a-f]{4}$/i.test(pk) ? pk.toLowerCase() : "";
  var input = s;
  for (var i = 0; i < 8; i++) {
    var next = nymNormalizeOnce(s, tail);
    if (next === s) break;
    s = next;
  }
  return s || nymBlankOf(input);
}

function nymSkeleton(name) {
  var out = "";
  var cps = Array.from(nymNormalize(name));
  for (var i = 0; i < cps.length; i++) {
    var c = NYM_LOOK_UPPER[cps[i]] || cps[i];
    var cp = c.codePointAt(0);
    if (cp >= 0xff01 && cp <= 0xff5e) c = String.fromCharCode(cp - 0xfee0);
    else if (cp >= 0x1d400 && cp <= 0x1d6a3) { var k = (cp - 0x1d400) % 52; c = String.fromCharCode(k < 26 ? 97 + k : 71 + k); }
    else if (cp >= 0x1d7ce && cp <= 0x1d7ff) c = String((cp - 0x1d7ce) % 10);
    c = NYM_LOOK_UPPER[c] || c.toLowerCase();
    var ds = Array.from(c);
    for (var j = 0; j < ds.length; j++) {
      var e = NYM_FOLD_MAP[ds[j]] || NYM_LOOK_LOWER[ds[j]] || ds[j];
      if (NYM_KEEP.test(e)) out += e;
    }
  }
  return out.replace(/rn/g, "m");
}

function nymMarkupView(name) {
  return String(name == null ? "" : name).replace(/<span class="nym-suffix">[\s\S]*$/, "").replace(/<[^>]*>/g, "")
    .replace(/&lt;|&gt;/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(NYM_EDGE, "").replace(/#[0-9a-f]{4}$/i, "");
}

function nymReservedOf(name) {
  var s = String(name == null ? "" : name);
  if (s.length < 5) return "";
  var k = nymSkeleton(s);
  if (NYM_RESERVED.indexOf(k) < 0) {
    var n = nymNormalize(s);
    var v = nymMarkupView(n);
    k = v === n ? "" : nymSkeleton(v);
  }
  return NYM_RESERVED.indexOf(k) >= 0 ? k : "";
}

function nymImpostor(raw, pubkey, bots) {
  var name = nymNormalize(raw, { pubkey: pubkey });
  if (!name) return false;
  var v = nymMarkupView(name);
  if (name.toLowerCase() !== "nymbot" && (v === name || nymNormalize(v).toLowerCase() !== "nymbot")) return false;
  var pk = String(pubkey == null ? "" : pubkey).toLowerCase();
  if (typeof bots === "string") return pk !== bots.toLowerCase();
  return !(bots && typeof bots.has === "function" && bots.has(pk));
}

function nymAccepts(label) {
  if (typeof label !== "string" || label.length > NYM_UNITS + 5) return false;
  var m = label.match(/^([\s\S]*)#[0-9a-f]{4}$/i);
  if (!m || !m[1]) return false;
  return nymNormalize(m[1]) === m[1];
}

export { NYM_MAX, NYM_UNITS, nymNormalize, nymCount, nymSkeleton, nymMarkupView, nymReservedOf, nymImpostor, nymAccepts };
