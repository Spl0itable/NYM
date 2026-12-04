(function () {
    const G = (typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis));

    const PREFIX = '[react:';
    const PREFIX_UNITS = ['[', 'r', 'e', 'a', 'c', 't', ':'];
    const MIN_BYTES = 11;
    const SHORT_ID_LENGTH = 8;
    const MAX_TARGET = 16;
    const MAX_EMOJI = 4;
    const MAX_GRAPHEMES = PREFIX_UNITS.length + MAX_TARGET + 1 + MAX_EMOJI + 1;
    const MAX_FALLBACK = PREFIX_UNITS.length + MAX_TARGET + 1 + 64 + 1;
    const BITCOIN = '\u20BF';
    const RX_STRICT = new RegExp('^(?:(?:[\\u{1F1E0}-\\u{1F1FF}]{2})|(?:[#*0-9]\\u{FE0F}?\\u{20E3})|(?:(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic})(?:\\u{FE0F}|\\u{FE0E})?(?:[\\u{1F3FB}-\\u{1F3FF}])?(?:\\u{200D}(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic})(?:\\u{FE0F}|\\u{FE0E})?(?:[\\u{1F3FB}-\\u{1F3FF}])?)*)(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?)$', 'u');

    let segmenter;
    function getSegmenter() {
        if (segmenter === undefined) {
            try {
                segmenter = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
                    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
            } catch (_) { segmenter = null; }
        }
        return segmenter;
    }

    function units(s, cap) {
        const seg = getSegmenter();
        const out = [];
        if (seg) {
            for (const part of seg.segment(s)) {
                out.push(part.segment);
                if (out.length > cap) return null;
            }
            return out;
        }
        for (const cp of s) {
            out.push(cp);
            if (out.length > cap) return null;
        }
        return out;
    }

    function isSwiftSpace(c) {
        return c === 0x20 || (c >= 0x09 && c <= 0x0D) || c === 0x85 || c === 0xA0 || c === 0x1680 ||
            (c >= 0x2000 && c <= 0x200A) || c === 0x2028 || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000;
    }

    function swiftTrim(s) {
        if (typeof s !== 'string') return '';
        let a = 0;
        let b = s.length;
        while (a < b && isSwiftSpace(s.charCodeAt(a))) a++;
        while (b > a && isSwiftSpace(s.charCodeAt(b - 1))) b--;
        return (a === 0 && b === s.length) ? s : s.slice(a, b);
    }

    function hasMinBytes(s) {
        let n = 0;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c < 0x80) n += 1;
            else if (c < 0x800) n += 2;
            else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
            else n += 3;
            if (n >= MIN_BYTES) return true;
        }
        return false;
    }

    function isStrictReactionEmoji(e) {
        return typeof e === 'string' && (e === BITCOIN || RX_STRICT.test(e));
    }

    function parse(content) {
        if (typeof content !== 'string' || content.length < 3 || !hasMinBytes(content)) return null;
        let i = 0;
        while (i < content.length) {
            const c = content.charCodeAt(i);
            if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D) i++;
            else break;
        }
        if (i >= content.length) return null;
        const first = content.charCodeAt(i);
        if (first < 0x80 && first !== 0x5B) return null;
        if (first === 0x5B && !content.startsWith(PREFIX, i)) return null;
        const trimmed = swiftTrim(content);
        if (!trimmed.startsWith(PREFIX) || trimmed.charCodeAt(trimmed.length - 1) !== 0x5D) return null;
        const graphemes = !!getSegmenter();
        const g = units(trimmed, graphemes ? MAX_GRAPHEMES : MAX_FALLBACK);
        if (!g || g.length < PREFIX_UNITS.length + 1) return null;
        for (let k = 0; k < PREFIX_UNITS.length; k++) if (g[k] !== PREFIX_UNITS[k]) return null;
        if (g[g.length - 1] !== ']') return null;
        const inner = g.slice(PREFIX_UNITS.length, g.length - 1);
        const sep = inner.indexOf(':');
        if (sep < 1 || sep > MAX_TARGET) return null;
        const emoji = inner.slice(sep + 1);
        if (emoji.length < 1) return null;
        const emojiText = emoji.join('');
        if (graphemes ? emoji.length > MAX_EMOJI : (emoji.length > 1 && !isStrictReactionEmoji(emojiText))) return null;
        return { shortId: inner.slice(0, sep).join(''), emoji: emojiText };
    }

    function shortId(id) {
        if (typeof id !== 'string') return '';
        const g = units(id.length > 64 ? id.slice(0, 64) : id, 64) || [];
        return g.slice(0, SHORT_ID_LENGTH).join('');
    }

    function encode(targetId, emoji) {
        return PREFIX + shortId(targetId) + ':' + swiftTrim(emoji) + ']';
    }

    function matches(id, sid) {
        if (typeof id !== 'string' || typeof sid !== 'string' || !sid) return false;
        if (sid.length !== Math.min(SHORT_ID_LENGTH, id.length)) return false;
        return id.toLowerCase().startsWith(sid.toLowerCase());
    }

    async function meshStableId(senderHex16, tsMs, content) {
        const input = String(senderHex16 || '').toLowerCase() + '|' + String(tsMs) + '|' + swiftTrim(String(content || ''));
        const digest = await G.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
        const bytes = new Uint8Array(digest);
        let hex = '';
        for (let k = 0; k < 16; k++) hex += bytes[k].toString(16).padStart(2, '0');
        return hex;
    }

    G.BitchatReact = Object.freeze({
        SHORT_ID_LENGTH,
        parse,
        encode,
        matches,
        swiftTrim,
        meshStableId,
        isStrictReactionEmoji,
    });
})();
