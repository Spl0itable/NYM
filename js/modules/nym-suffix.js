(function () {
    'use strict';
    const G = typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis;

    const CLASS = 'nym-suffix';
    const LABEL_CLASS = 'nym-l';
    const SEG_CLASS = 'nym-seg';
    const BIDI = /[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/;
    const BIDI_ALL = new RegExp(BIDI.source, 'g');
    const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]/g;
    const ISOLATE_MARK = /[\u2066-\u2069]/g;
    const AFTER_ISOLATE = /^#[0-9a-f]{4}(?![0-9a-z_])/i;
    const LABEL = /^([\s\S]*[^\s#])(#[0-9a-f]{4})$/i;
    const MENTION = /@[^@#\n]*?(?<!\s)#[0-9a-f]{4}\b/gi;
    const GLUED = /(?<=[^\s#@(\[{\/\\"'`<>=?&:;,.!])#([0-9a-f]{4})(?![0-9a-z_])/gi;
    const seen = new Set();

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }[c]));
    }

    function tail(v) {
        const s = String(v == null ? '' : v);
        const m = /#([0-9a-f]{4})$/i.exec(s) || /^([0-9a-f]{4})$/i.exec(s) || /^[0-9a-f]{60}([0-9a-f]{4})$/i.exec(s);
        return m ? m[1].toLowerCase() : '';
    }

    function remember(v) {
        const t = tail(v);
        if (t) seen.add(t);
        return t;
    }

    function known() {
        return new Set(seen);
    }

    function suffixOf(pubkey) {
        const t = tail(pubkey);
        return t ? '#' + t : '';
    }

    function split(label) {
        const m = LABEL.exec(String(label == null ? '' : label));
        return m ? { base: m[1], suffix: m[2] } : null;
    }

    function strip(name) {
        return String(name == null ? '' : name).replace(/#[0-9a-f]{4}$/i, '');
    }

    const MAX = 20;
    const UNITS = 80;
    const CAPPED = /^([\s\S]*)#([0-9a-f]{4})$/i;

    const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
    const LONE_ONE = new RegExp(LONE.source);
    const JOINS = /^(?:\p{M}|[\u200c\u200d\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}])/u;
    const PICT = /^\p{Extended_Pictographic}/u;
    const RI = /^[\u{1f1e6}-\u{1f1ff}]/u;
    const TO_SPACE = /[\t\n\v\f\r\u0085\u2028\u2029\u00a0\u1680\u2000-\u200a\u202f\u205f]/g;
    const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
    const INVISIBLE = /[\u200b\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\u2060-\u2064\ufeff\u00ad\u034f\u180e\u115f\u1160\u3164\uffa0\u17b4\u17b5\u2800\ufff9-\ufffb\u{1bca0}-\u{1bca3}\u{e0001}]/gu;
    const FORMAT = /[^\P{Cf}\u200c\u200d\u{e0020}-\u{e007f}]/gu;
    const BLANK = /[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200d\u2060-\u2064\u2800\u3164\uffa0]/g;
    const SELECTOR = /[\ufe00-\ufe0f\u180b-\u180d\u180f\uff9e\uff9f\u{1f3fb}-\u{1f3ff}\u{e0100}-\u{e01ef}]/u;
    const EMOJI_CP = /^\p{Emoji}$/u;
    const MOD_BASE_CP = /^\p{Emoji_Modifier_Base}$/u;
    const HAN_CP = /^\p{Script=Han}$/u;
    const MONGOL_CP = /^[\u1820-\u18aa]$/u;
    const KANA_CP = /^[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9d]$/u;
    const TAG_RUN = /[\u{e0020}-\u{e007f}]+/gu;
    const TAG_SEQ = /^[\u{e0020}-\u{e007e}]+\u{e007f}$/u;
    const TAG_BASE = /\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?$/u;
    const JOINER = /[\u200c\u200d]/;
    const JOIN_SKIP = /^[\p{M}\u{1f3fb}-\u{1f3ff}]$/u;
    const PICT_CP = /^\p{Extended_Pictographic}$/u;
    const JOIN_LETTER = /^(?=\p{L})[\u0600-\u06ff\u0700-\u074f\u0750-\u077f\u07c0-\u07ff\u0860-\u086f\u0870-\u089f\u08a0-\u08ff\u0900-\u0dff\ua8e0-\ua8ff\ufb50-\ufdff\ufe70-\ufefe]$/u;
    const MARK_RUN = /\p{M}{5,}/gu;
    const TAG4 = /[#\uff03\ufe5f\u266f]+(?=[0-9a-f\uff10-\uff19\uff21-\uff26\uff41-\uff46]{4}(?![0-9a-z_\uff10-\uff19\uff21-\uff3a\uff3f\uff41-\uff5a]))/gi;
    const EDGE = /^[ \u3000]+|[ \u3000]+$/g;
    const AT_SPACE = /(?<=[ \u3000])@+/g;
    const PLAIN = /^(?![\s\S]* @)[!"$-~](?:[ !"$-~]{0,18}[!"$-~])?$/;
    const RESERVED = ['nymbot', 'luxas'];
    const LOOK_UPPER = { 'I': 'l', '\u0391': 'a', '\u0392': 'b', '\u0399': 'l', '\u039c': 'm', '\u039d': 'n', '\u039f': 'o', '\u03a4': 't', '\u03a5': 'y', '\u03a7': 'x', '\u0405': 's', '\u0406': 'l', '\u0410': 'a', '\u0412': 'b', '\u041c': 'm', '\u041e': 'o', '\u0422': 't', '\u0423': 'y', '\u0425': 'x', '\u04ae': 'y', '\u04c0': 'l' };
    const LOOK_LOWER = { '0': 'o', '1': 'l', '\u03b1': 'a', '\u03b7': 'n', '\u03bf': 'o', '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x', '\u0430': 'a', '\u0432': 'b', '\u043c': 'm', '\u043e': 'o', '\u043f': 'n', '\u0442': 't', '\u0443': 'y', '\u0445': 'x', '\u044c': 'b', '\u0455': 's', '\u04af': 'y', '\u04cf': 'l', '\u0274': 'n', '\u028f': 'y', '\u0299': 'b', '\u029f': 'l', '\u1d00': 'a', '\u1d0d': 'm', '\u1d0f': 'o', '\u1d1b': 't', '\u1d1c': 'u', '\ua731': 's' };
    const FOLD_SRC = { n: '\u00f1\u0144\u0146\u0148\u01f9\u1e45\u1e47\u1e49\u1e4b\u019e\u0272\u0273\u0235\u014b', y: '\u00fd\u00ff\u0177\u0233\u1e8f\u1e99\u1ef3\u1ef5\u1ef7\u1ef9\u01b4\u024f\u03b3', m: '\u1e3f\u1e41\u1e43\u0271\u217f\u216f', b: '\u1e03\u1e05\u1e07\u0180\u0253\u0183', o: '\u00f2\u00f3\u00f4\u00f5\u00f6\u014d\u014f\u0151\u01a1\u01d2\u01eb\u01ed\u020d\u020f\u022b\u022d\u022f\u0231\u1e4d\u1e4f\u1e51\u1e53\u1ecd\u1ecf\u1ed1\u1ed3\u1ed5\u1ed7\u1ed9\u1edb\u1edd\u1edf\u1ee1\u1ee3\u00f8\u0275', t: '\u0163\u0165\u021b\u1e6b\u1e6d\u1e6f\u1e71\u1e97\u0167\u01ad\u0288\u0236\u01ab', l: '\u013a\u013c\u013e\u1e37\u1e39\u1e3b\u1e3d\u0142\u019a\u0140\u026b\u026c\u026d\u0234|\u01c0\u05c0\u2113\u2223\u0269\u0196\u217c\u216c\ua7ad', u: '\u00f9\u00fa\u00fb\u00fc\u0169\u016b\u016d\u016f\u0171\u0173\u01b0\u01d4\u01d6\u01d8\u01da\u01dc\u0215\u0217\u1e73\u1e75\u1e77\u1e79\u1e7b\u1ee5\u1ee7\u1ee9\u1eeb\u1eed\u1eef\u1ef1\u0289', x: '\u1e8b\u1e8d\u2179\u2169', a: '\u00e0\u00e1\u00e2\u00e3\u00e4\u00e5\u0101\u0103\u0105\u01ce\u01df\u01e1\u01fb\u0201\u0203\u0227\u1e01\u1ea1\u1ea3\u1ea5\u1ea7\u1ea9\u1eab\u1ead\u1eaf\u1eb1\u1eb3\u1eb5\u1eb7\u2c65\u0251', s: '\u015b\u015d\u015f\u0161\u0219\u1e61\u1e63\u1e65\u1e67\u1e69\u0282\u023f\ua7c5\u2c7e' };
    const FOLD = {};
    for (const k of Object.keys(FOLD_SRC)) for (const ch of FOLD_SRC[k]) FOLD[ch] = k;
    const OWNERS = { nymbot: 'fb242a282d605f5f8141da8087a3ff0c16b255935306b324b578b43c6cf54bb2', luxas: 'd49a9023a21dba1b3c8306ca369bf3243d8b44b8f0b6d1196607f7b0990fa8df' };
    const SKELETON_KEEP = /^[\p{L}\p{N}]$/u;
    let cutSegmenter = null;

    function wellFormed(v) {
        return String(v == null ? '' : v).replace(LONE, '');
    }

    function boundary(s, i) {
        if (i <= 0 || i >= s.length) return true;
        const c = s.charCodeAt(i);
        if (c >= 0xdc00 && c <= 0xdfff && s.charCodeAt(i - 1) >= 0xd800 && s.charCodeAt(i - 1) <= 0xdbff) return false;
        const at = s.slice(i, i + 2);
        if (JOINS.test(at)) return false;
        if (s.charCodeAt(i - 1) === 0x200d && PICT.test(at)) return false;
        if (RI.test(at)) {
            let n = 0;
            for (let j = i - 2; j >= 0 && RI.test(s.slice(j, j + 2)); j -= 2) n++;
            if (n % 2 === 1) return false;
        }
        return true;
    }

    function clusters(text) {
        const s = String(text == null ? '' : text);
        if (G.Intl && typeof G.Intl.Segmenter === 'function') {
            if (!cutSegmenter) cutSegmenter = new G.Intl.Segmenter(undefined, { granularity: 'grapheme' });
            return Array.from(cutSegmenter.segment(s), (g) => g.segment);
        }
        const out = [];
        let start = 0;
        for (let i = 1; i <= s.length; i++) {
            if (i < s.length && !boundary(s, i)) continue;
            out.push(s.slice(start, i));
            start = i;
        }
        return out;
    }

    function count(text) {
        const s = String(text == null ? '' : text);
        return s.length <= 1 ? s.length : clusters(s).length;
    }

    function cutAt(text, max) {
        const s = String(text == null ? '' : text);
        const room = Math.max(0, Math.floor(max));
        if (s.length <= room) return s.length;
        let end = 0;
        for (const g of clusters(s)) {
            if (end + g.length > room) break;
            end += g.length;
        }
        return end;
    }

    function clip(text, max, units) {
        const s = String(text == null ? '' : text);
        const most = max == null ? MAX : max;
        const room = units == null ? UNITS : units;
        if (s.length <= most && s.length <= room) return s;
        let out = '';
        let n = 0;
        for (const g of clusters(s)) {
            if (n >= most || out.length + g.length > room) break;
            out += g;
            n++;
        }
        return out;
    }

    function capBase(base) {
        const s = wellFormed(base);
        const c = clip(s);
        return c.length === s.length ? s : c.replace(/\s+$/, '');
    }

    function tailOf(pubkey) {
        const p = String(pubkey == null ? '' : pubkey);
        if (/^[0-9a-f]{64}$/i.test(p)) return p.slice(-4).toLowerCase();
        return /^[0-9a-f]{4}$/i.test(p) ? p.toLowerCase() : '';
    }

    function keepTags(s) {
        return s.replace(TAG_RUN, (run, at, all) => (TAG_SEQ.test(run) && TAG_BASE.test(all.slice(Math.max(0, at - 4), at)) ? run : ''));
    }

    function keepSelectors(s) {
        if (!SELECTOR.test(s)) return s;
        let out = '';
        let prev = '';
        for (const c of s) {
            const cp = c.codePointAt(0);
            let keep = true;
            if (cp === 0xfe0e || cp === 0xfe0f) keep = EMOJI_CP.test(prev);
            else if ((cp >= 0xfe00 && cp <= 0xfe0d) || (cp >= 0xe0100 && cp <= 0xe01ef)) keep = HAN_CP.test(prev);
            else if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) keep = MONGOL_CP.test(prev);
            else if (cp === 0xff9e || cp === 0xff9f) keep = KANA_CP.test(prev);
            else if (cp >= 0x1f3fb && cp <= 0x1f3ff) keep = MOD_BASE_CP.test(prev);
            if (!keep) continue;
            out += c;
            prev = c;
        }
        return out;
    }

    function keepJoiners(s) {
        if (!JOINER.test(s)) return s;
        const cps = Array.from(s);
        let out = '';
        for (let i = 0; i < cps.length; i++) {
            const c = cps[i];
            if (c !== '\u200c' && c !== '\u200d') { out += c; continue; }
            let p = i - 1;
            while (p >= 0 && JOIN_SKIP.test(cps[p])) p--;
            const prev = p >= 0 ? cps[p] : '';
            const next = i + 1 < cps.length ? cps[i + 1] : '';
            const emoji = c === '\u200d' && PICT_CP.test(prev) && PICT_CP.test(next);
            if (emoji || (JOIN_LETTER.test(prev) && JOIN_LETTER.test(next))) out += c;
        }
        return out;
    }

    function normalizeOnce(s, tail) {
        let v = s.replace(LONE, '').replace(TO_SPACE, ' ').replace(CONTROL, '').replace(INVISIBLE, '').replace(FORMAT, '');
        v = keepJoiners(keepTags(keepSelectors(v))).replace(MARK_RUN, (m) => Array.from(m).slice(0, 4).join('')).replace(EDGE, '').replace(AT_SPACE, '');
        if (tail) {
            const own = new RegExp('#' + tail + '$', 'i');
            while (own.test(v)) v = v.replace(own, '').replace(EDGE, '');
        }
        v = v.replace(TAG4, '').replace(EDGE, '');
        return clip(v).replace(EDGE, '');
    }

    const normMemo = new Map();

    function blankOf(input) {
        const kept = input.match(BLANK);
        return kept ? clip(kept.join('')) : '';
    }

    function normalize(raw, opts) {
        let s = String(raw == null ? '' : raw);
        if (PLAIN.test(s)) return s;
        const tail = tailOf(opts && opts.pubkey);
        const key = tail + '|' + s;
        const hit = normMemo.get(key);
        if (hit !== undefined) return hit;
        const input = s;
        for (let i = 0; i < 8; i++) {
            const next = normalizeOnce(s, tail);
            if (next === s) break;
            s = next;
        }
        if (!s) s = blankOf(input);
        if (normMemo.size >= 4000) normMemo.clear();
        normMemo.set(key, s);
        return s;
    }

    function normalizeLabel(label) {
        const m = CAPPED.exec(String(label == null ? '' : label));
        return m ? normalize(m[1]) + '#' + m[2] : normalize(label);
    }

    function skeleton(name) {
        let out = '';
        for (const ch of normalize(name)) {
            let c = LOOK_UPPER[ch] || ch;
            const cp = c.codePointAt(0);
            if (cp >= 0xff01 && cp <= 0xff5e) c = String.fromCharCode(cp - 0xfee0);
            else if (cp >= 0x1d400 && cp <= 0x1d6a3) { const k = (cp - 0x1d400) % 52; c = String.fromCharCode(k < 26 ? 97 + k : 71 + k); }
            else if (cp >= 0x1d7ce && cp <= 0x1d7ff) c = String((cp - 0x1d7ce) % 10);
            c = LOOK_UPPER[c] || c.toLowerCase();
            for (const d of c) {
                const e = FOLD[d] || LOOK_LOWER[d] || d;
                if (SKELETON_KEEP.test(e)) out += e;
            }
        }
        return out.replace(/rn/g, 'm');
    }

    function markupView(name) {
        return String(name == null ? '' : name).replace(/<span class="nym-suffix">[\s\S]*$/, '').replace(/<[^>]*>/g, '')
            .replace(/&lt;|&gt;/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(EDGE, '').replace(/#[0-9a-f]{4}$/i, '');
    }

    const reservedMemo = new Map();

    function reservedOf(name) {
        const s = String(name == null ? '' : name);
        if (s.length < 5) return '';
        const hit = reservedMemo.get(s);
        if (hit !== undefined) return hit;
        let k = skeleton(s);
        if (RESERVED.indexOf(k) < 0) {
            const n = normalize(s);
            const v = markupView(n);
            k = v === n ? '' : skeleton(v);
        }
        const out = RESERVED.indexOf(k) >= 0 ? k : '';
        if (reservedMemo.size >= 4000) reservedMemo.clear();
        reservedMemo.set(s, out);
        return out;
    }

    function impostorName(name) {
        if (name.toLowerCase() === 'nymbot') return true;
        const v = markupView(name);
        return v !== name && normalize(v).toLowerCase() === 'nymbot';
    }

    function receive(raw, pubkey, owners) {
        const name = normalize(raw, { pubkey });
        const own = owners || OWNERS;
        const pk = String(pubkey == null ? '' : pubkey).toLowerCase();
        const drop = !!name && impostorName(name) && pk !== String(own.nymbot || '').toLowerCase();
        const k = reservedOf(name);
        if (!name || (k && pk !== String(own[k] || '').toLowerCase())) return { nym: 'nym', drop };
        return { nym: name, drop };
    }

    function receiveMesh(raw, linkedPubkey, owners) {
        const pk = /^[0-9a-f]{64}$/i.test(String(linkedPubkey == null ? '' : linkedPubkey)) ? String(linkedPubkey) : '';
        if (!normalize(raw, { pubkey: pk })) return '';
        return receive(raw, pk, owners).nym;
    }

    function fitInsert(value, start, end, data, max) {
        const v = String(value == null ? '' : value);
        const limit = max == null ? MAX : max;
        const a = Math.max(0, Math.min(v.length, start == null ? v.length : start));
        const b = Math.max(a, Math.min(v.length, end == null ? a : end));
        const raw = String(data == null ? '' : data);
        const text = wellFormed(raw.replace(/[\r\n]+/g, ''));
        const pre = v.slice(0, a);
        const post = v.slice(b);
        const fits = (t) => pre.length + t.length + post.length <= UNITS && count(pre + t + post) <= limit;
        if (text === raw && fits(text)) return null;
        let put = '';
        for (const g of clusters(text)) {
            if (!fits(put + g)) break;
            put += g;
        }
        return { value: pre + put + post, caret: a + put.length };
    }

    function fitComposed(before, after, data, from, max) {
        const b = String(before == null ? '' : before);
        const v = String(after == null ? '' : after);
        const d = String(data == null ? '' : data).replace(/[\r\n]+/g, '');
        const limit = max == null ? MAX : max;
        const keep = b.length - Math.max(0, Math.min(b.length, from == null ? b.length : from));
        let s = 0;
        while (s < keep && s < v.length && b.charCodeAt(b.length - 1 - s) === v.charCodeAt(v.length - 1 - s)) s++;
        const e = v.length - s;
        let k = Math.min(d.length, e);
        while (k > 0 && v.slice(e - k, e) !== d.slice(0, k)) k--;
        if (k === 0) return null;
        const a = e - k;
        const rest = v.slice(0, a) + v.slice(e);
        return fitInsert(rest, a, a, d, limit);
    }

    const composing = new WeakMap();

    function isNymField(el) {
        return !!el && typeof el.hasAttribute === 'function' && el.hasAttribute('data-nym-input');
    }

    function refitComposed(el, data) {
        const snap = composing.get(el);
        if (!snap || data == null) return;
        const fit = fitComposed(snap.before, el.value, data, snap.from, MAX);
        if (!fit || fit.value === el.value) return;
        el.value = fit.value;
        try { el.setSelectionRange(fit.caret, fit.caret); } catch (_) { }
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function onNymCompositionStart(e) {
        const el = e.target;
        if (!isNymField(el)) return;
        composing.set(el, { before: String(el.value || ''), from: el.selectionEnd == null ? String(el.value || '').length : el.selectionEnd });
    }

    function onNymCompositionEnd(e) {
        if (isNymField(e.target)) refitComposed(e.target, e.data);
    }

    function onNymInput(e) {
        if (e.isComposing || !isNymField(e.target) || !/^(insertCompositionText|insertFromComposition)$/.test(e.inputType || '')) return;
        refitComposed(e.target, e.data);
    }

    function onNymBeforeInput(e) {
        const el = e.target;
        if (!el || typeof el.hasAttribute !== 'function' || !el.hasAttribute('data-nym-input') || e.isComposing) return;
        const t = e.inputType || '';
        if (!/^insert(Text|FromPaste|FromDrop|ReplacementText|FromYank)$/.test(t)) return;
        const data = e.data != null ? e.data : (e.dataTransfer && typeof e.dataTransfer.getData === 'function' ? e.dataTransfer.getData('text/plain') : '');
        const fit = fitInsert(el.value, el.selectionStart, el.selectionEnd, data, MAX);
        if (!fit) return;
        e.preventDefault();
        el.value = fit.value;
        try { el.setSelectionRange(fit.caret, fit.caret); } catch (_) { }
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }

    if (G.document && typeof G.document.addEventListener === 'function') {
        G.document.addEventListener('beforeinput', onNymBeforeInput, true);
        G.document.addEventListener('compositionstart', onNymCompositionStart, true);
        G.document.addEventListener('compositionend', onNymCompositionEnd, true);
        G.document.addEventListener('input', onNymInput, true);
    }

    function cap(name) {
        const s = String(name == null ? '' : name);
        const m = CAPPED.exec(s);
        return m ? capBase(m[1]) + '#' + m[2] : capBase(s);
    }

    function labelText(label) {
        const s = String(label == null ? '' : label);
        const base = s.replace(/#[0-9a-f]{4}$/i, '');
        if (base.trim()) return base;
        return s.trim() ? s : 'nym';
    }

    let segmenter = null;
    function graphemes(s) {
        if (G.Intl && typeof G.Intl.Segmenter === 'function') {
            if (!segmenter) segmenter = new G.Intl.Segmenter(undefined, { granularity: 'grapheme' });
            return Array.from(segmenter.segment(s), (g) => g.segment);
        }
        return Array.from(s);
    }

    function initial(v) {
        const s = wellFormed(v);
        return s ? graphemes(s)[0] : '';
    }

    const GUARD_MEMO_MAX = 2000;
    const guardMemo = new Map();
    let measureCtx = null;
    let measureFamily = null;
    let familyReadAt = -Infinity;
    let familyQueued = false;

    function readFamily(doc) {
        familyReadAt = Date.now();
        const fam = G.getComputedStyle(doc.body).fontFamily || 'sans-serif';
        if (fam !== measureFamily) {
            measureFamily = fam;
            measureCtx.font = '100px ' + fam;
            guardMemo.clear();
        }
    }

    function queueFamily(doc) {
        if (familyQueued) return;
        if (typeof G.requestAnimationFrame !== 'function' || typeof G.setTimeout !== 'function') { readFamily(doc); return; }
        familyQueued = true;
        G.requestAnimationFrame(() => {
            G.setTimeout(() => {
                familyQueued = false;
                try { if (measureCtx && doc.body) readFamily(doc); } catch (e) { }
            }, 0);
        });
    }

    function measurer() {
        const doc = G.document;
        if (!doc || !doc.body || typeof doc.createElement !== 'function' || typeof G.getComputedStyle !== 'function') return null;
        try {
            if (!measureCtx) {
                const canvas = doc.createElement('canvas');
                measureCtx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
                if (!measureCtx) { measureCtx = false; return null; }
            }
            if (measureCtx === false) return null;
            if (measureFamily === null) readFamily(doc);
            else if (Date.now() - familyReadAt >= 1000) queueFamily(doc);
            return measureCtx;
        } catch (e) {
            return null;
        }
    }

    function guard(base) {
        const b = String(base == null ? '' : base);
        const g = graphemes(b);
        if (g.length < 2) return '';
        const m = measurer();
        if (!m) return g.length > 2 ? g[0] : '';
        const hit = guardMemo.get(b);
        if (hit !== undefined) return hit;
        let out;
        try {
            out = m.measureText(b).width > m.measureText(g[0] + '…').width ? g[0] : '';
        } catch (e) {
            out = g.length > 2 ? g[0] : '';
        }
        if (guardMemo.size >= GUARD_MEMO_MAX) guardMemo.clear();
        guardMemo.set(b, out);
        return out;
    }

    function shown(name) {
        return String(name == null ? '' : name).replace(BIDI_ALL, '').replace(BREAKS, ' ');
    }

    function balanced(text) {
        let open = 0;
        const out = String(text).replace(ISOLATE_MARK, (c) => {
            if (c !== '\u2069') { open++; return c; }
            if (!open) return '';
            open--;
            return c;
        });
        return open ? out + '\u2069'.repeat(open) : out;
    }

    function sqRaw(baseHtml, suffixHtml, firstLetter, baseClass) {
        const f = firstLetter ? ' data-f="' + esc(firstLetter) + '"' : '';
        return '<span class="nym-sq"' + f + '><span class="nym-b' + (baseClass ? ' ' + esc(baseClass) : '') + '">' + shown(baseHtml) + '</span>' + (suffixHtml ? '<span class="' + CLASS + '">' + suffixHtml + '</span>' : '') + '</span>';
    }

    function sqHtml(base, suffix, baseClass) {
        const b = capBase(shown(base));
        const m = /^#?([0-9a-f]{4})$/i.exec(String(suffix == null ? '' : suffix));
        return sqRaw(esc(b), m ? '#' + m[1] : '', guard(b), baseClass);
    }

    function sqLabelHtml(label) {
        const p = split(label);
        return p ? sqHtml(p.base, p.suffix) : sqHtml(label, '');
    }

    function sqPubkeyHtml(name, pubkey) {
        const t = remember(pubkey);
        if (!t) return sqLabelHtml(name);
        return sqHtml(strip(name), '#' + t);
    }

    function squeeze(el, base, suffix) {
        if (el) el.innerHTML = sqHtml(base, suffix);
        return el;
    }

    function html(base, suffix) {
        const m = /^#?([0-9a-f]{4})$/i.exec(String(suffix == null ? '' : suffix));
        if (!m) return '<bdi>' + esc(shown(base)) + '</bdi>';
        return '<span class="' + LABEL_CLASS + '"><bdi>' + esc(shown(base)) + '</bdi><span class="' + CLASS + '">#' + m[1] + '</span></span>';
    }

    function labelHtml(label) {
        const p = split(label);
        return p ? html(p.base, p.suffix) : esc(label);
    }

    function pubkeyHtml(name, pubkey) {
        const t = remember(pubkey);
        if (!t) return labelHtml(name);
        return html(strip(name), '#' + t);
    }

    function listHtml(labels, sep) {
        return (labels || []).map((l) => (split(l) ? labelHtml(l) : '<bdi>' + esc(shown(l)) + '</bdi>')).join(esc(sep == null ? ', ' : sep));
    }

    function knownSet(k) {
        if (k === true) return known();
        const out = new Set();
        if (!k) return out;
        for (const v of k) {
            const t = tail(v);
            if (t) out.add(t);
        }
        return out;
    }

    function inLink(s, at) {
        let i = at;
        while (i > 0 && !/\s/.test(s.charAt(i - 1))) i--;
        return s.slice(i, at).indexOf('/') >= 0;
    }

    function ranges(text, knownSuffixes) {
        const s = String(text == null ? '' : text);
        const out = [];
        if (!s) return out;
        for (const m of s.matchAll(MENTION)) {
            const end = m.index + m[0].length;
            out.push([end - 5, end]);
        }
        const any = knownSuffixes === '*';
        const k = any ? null : knownSet(knownSuffixes);
        if (any || k.size) {
            for (const m of s.matchAll(GLUED)) {
                if (!any && !k.has(m[1].toLowerCase())) continue;
                const at = m.index;
                if (inLink(s, at) || out.some((r) => r[0] === at)) continue;
                out.push([at, at + 5]);
            }
        }
        return out.sort((a, b) => a[0] - b[0]);
    }

    function isoRuns(s) {
        const out = [];
        if (s.indexOf('\u2068') < 0) return out;
        const open = [];
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c >= 0x2066 && c <= 0x2068) open.push(i);
            else if (c === 0x2069 && open.length) {
                const a = open.pop();
                if (!open.length && s.charCodeAt(a) === 0x2068) out.push([a, i + 1]);
            }
        }
        return out;
    }

    function pieces(text, knownSuffixes, labels, nested) {
        const s = String(text == null ? '' : text);
        const marks = [];
        const taken = (a, b) => marks.some((m) => a < m.to && b > m.from);
        for (const [a, b] of nested ? [] : isoRuns(s)) {
            const inner = s.slice(a + 1, b - 1);
            if (!shown(inner).trim()) continue;
            const one = pieces(inner, knownSuffixes, labels, true);
            let lab = one.length === 1 && one[0].base ? one[0] : null;
            if (!lab && one.length === 2 && one[0].text !== undefined && one[0].text.trim() && !one[1].base && one[1].suffix) lab = { base: one[0].text, suffix: one[1].suffix };
            const tag = lab && lab.suffix ? null : AFTER_ISOLATE.exec(s.slice(b, b + 6));
            marks.push({ from: a, to: b + (tag ? tag[0].length : 0), base: lab ? lab.base : inner, suffix: lab && lab.suffix ? lab.suffix : (tag ? tag[0] : '') });
        }
        const list = Array.from(new Set((labels || []).map((l) => String(l == null ? '' : l)))).filter((l) => {
            const m = CAPPED.exec(l);
            return !!m && !!m[1].trim();
        }).sort((a, b) => b.length - a.length);
        for (const l of list) {
            for (let i = s.indexOf(l); i >= 0; i = s.indexOf(l, i + 1)) {
                const end = i + l.length;
                if (!/[0-9a-z_]/i.test(s.charAt(end)) && !/[\p{L}\p{N}_]/u.test(s.charAt(i - 1)) && !inLink(s, i) && !taken(i, end)) marks.push({ from: i, cut: end - 5, to: end });
            }
        }
        for (const m of s.matchAll(MENTION)) {
            const end = m.index + m[0].length;
            if (!taken(m.index + 1, end)) marks.push({ from: m.index + 1, cut: end - 5, to: end });
        }
        for (const r of ranges(s, knownSuffixes)) {
            if (!taken(r[0], r[1])) marks.push({ from: r[0], cut: r[0], to: r[1] });
        }
        marks.sort((a, b) => a.from - b.from);
        const out = [];
        let at = 0;
        for (const m of marks) {
            if (m.from > at) out.push({ text: s.slice(at, m.from) });
            out.push(m.base !== undefined ? { base: m.base, suffix: m.suffix } : { base: s.slice(m.from, m.cut), suffix: s.slice(m.cut, m.to) });
            at = m.to;
        }
        if (at < s.length) out.push({ text: s.slice(at) });
        return out;
    }

    function textHtml(text, knownSuffixes, labels) {
        let out = '';
        for (const p of pieces(text, knownSuffixes, labels)) {
            if (p.text !== undefined) out += BIDI.test(p.text) ? '<span class="' + SEG_CLASS + '">' + esc(balanced(p.text)) + '</span>' : esc(p.text);
            else if (p.base) out += '<span class="' + LABEL_CLASS + '"><bdi>' + esc(shown(p.base)) + '</bdi>' + (p.suffix ? '<span class="' + CLASS + '">' + esc(p.suffix) + '</span>' : '') + '</span>';
            else out += '<span class="' + CLASS + '">' + esc(p.suffix) + '</span>';
        }
        return out;
    }

    function dimHtml(html, knownSuffixes) {
        const any = knownSuffixes === '*';
        const k = any ? new Set() : knownSet(knownSuffixes);
        const src = String(html == null ? '' : html);
        if (!any && !k.size) return src;
        let skip = 0;
        return src.split(/(<[^>]*>)/).map((part) => {
            if (part.charAt(0) === '<') {
                const m = /^<(\/?)([a-z0-9]+)/i.exec(part);
                if (m && /^(code|pre|a)$/i.test(m[2]) && !/\/>$/.test(part)) skip = Math.max(0, skip + (m[1] ? -1 : 1));
                return part;
            }
            if (skip || part.indexOf('#') < 0) return part;
            return part.replace(GLUED, (all, hex, at) => (!inLink(part, at) && (any || k.has(hex.toLowerCase())) ? '<span class="' + CLASS + '">' + all + '</span>' : all));
        }).join('');
    }

    function render(el, text, knownSuffixes, labels) {
        if (!el) return el;
        const doc = el.ownerDocument || G.document;
        const span = (cls, t) => {
            const n = doc.createElement('span');
            n.className = cls;
            if (t !== undefined) n.textContent = t;
            return n;
        };
        el.textContent = '';
        for (const p of pieces(text, knownSuffixes, labels)) {
            if (p.text !== undefined) {
                el.appendChild(BIDI.test(p.text) ? span(SEG_CLASS, balanced(p.text)) : doc.createTextNode(p.text));
            } else if (p.base) {
                const label = span(LABEL_CLASS);
                const bdi = doc.createElement('bdi');
                bdi.textContent = shown(p.base);
                label.appendChild(bdi);
                if (p.suffix) label.appendChild(span(CLASS, p.suffix));
                el.appendChild(label);
            } else {
                el.appendChild(span(CLASS, p.suffix));
            }
        }
        return el;
    }

    G.NymSuffix = { CLASS, MAX, UNITS, cap, capBase, cutAt, count, clusters, normalize, normalizeLabel, skeleton, markupView, reservedOf, receive, receiveMesh, fitInsert, fitComposed, wellFormed, initial, labelText, guard, shown, sqRaw, sqHtml, sqLabelHtml, sqPubkeyHtml, squeeze, split, strip, suffixOf, remember, known, html, labelHtml, pubkeyHtml, listHtml, ranges, textHtml, dimHtml, render };
})();
