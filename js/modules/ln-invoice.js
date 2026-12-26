(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
    const TRIGGER = /ln(?:bcrt|bc|tbs|tb)(?:\d+[munp]?)?1[02-9ac-hj-np-z]{100,}/i;
    const TOKEN = /(?<![\w/.#=&?"'-])(?:lightning:(?:\/\/)?)?(ln(?:bcrt|bc|tbs|tb)(?:\d+[munp]?)?1[02-9ac-hj-np-z]{100,})(?![\w-])(?![^<]*>)/gi;
    const HRP = /^ln(bcrt|bc|tbs|tb)(?:(\d{1,15})([munp]?))?$/;
    const MAX_LENGTH = 2400;
    const MAX_SATS = 21e14;
    const MAX_EXPIRY = 1e10;
    const SIGNATURE_WORDS = 104;
    const TIMESTAMP_WORDS = 7;
    const PER_SAT = { '': 1e-8, m: 1e-5, u: 1e-2, n: 10, p: 10000 };
    const NOTE_MAX = 280;

    function polymod(values) {
        let chk = 1;
        for (const v of values) {
            const top = chk >>> 25;
            chk = ((chk & 0x1ffffff) << 5) ^ v;
            if (top & 1) chk ^= 0x3b6a57b2;
            if (top & 2) chk ^= 0x26508e6d;
            if (top & 4) chk ^= 0x1ea119fa;
            if (top & 8) chk ^= 0x3d4233dd;
            if (top & 16) chk ^= 0x2a1462b3;
        }
        return chk >>> 0;
    }

    function hrpWords(hrp) {
        const out = [];
        for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
        out.push(0);
        for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
        return out;
    }

    function wordsToNumber(words) {
        let n = 0;
        for (const w of words) {
            n = n * 32 + w;
            if (n > MAX_EXPIRY * 32) return n;
        }
        return n;
    }

    function wordsToText(words) {
        const bytes = [];
        let acc = 0, bits = 0;
        for (const w of words) {
            acc = ((acc << 5) | w) & 0xfff;
            bits += 5;
            if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
        }
        let text = '';
        try { text = new TextDecoder().decode(new Uint8Array(bytes)); } catch (_) { return ''; }
        text = text.replace(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFDD0-\uFDEF\uFFFD]/g, ' ').replace(/\s+/g, ' ').trim();
        const chars = Array.from(text);
        return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX - 1).join('').trimEnd() + '…' : text;
    }

    function amountOf(digits, unit) {
        if (!digits) return null;
        if (unit === 'p' && digits.slice(-1) !== '0') return undefined;
        const n = Number(digits);
        const scale = PER_SAT[unit || ''];
        const sats = scale < 1 ? n * Math.round(1 / scale) : n / scale;
        if (!(sats > 0) || sats > MAX_SATS) return undefined;
        return Math.max(0.001, Math.round(sats * 1000) / 1000);
    }

    function decode(raw) {
        if (typeof raw !== 'string') return null;
        let pr = raw.trim().replace(/^lightning:(?:\/\/)?/i, '');
        if (pr.length > MAX_LENGTH || (pr !== pr.toLowerCase() && pr !== pr.toUpperCase())) return null;
        pr = pr.toLowerCase();
        const sep = pr.lastIndexOf('1');
        if (sep < 4) return null;
        const hrp = pr.slice(0, sep);
        const m = HRP.exec(hrp);
        if (!m) return null;
        const words = [];
        for (let i = sep + 1; i < pr.length; i++) {
            const v = CHARSET.indexOf(pr[i]);
            if (v < 0) return null;
            words.push(v);
        }
        if (words.length < TIMESTAMP_WORDS + SIGNATURE_WORDS + 6) return null;
        if (polymod(hrpWords(hrp).concat(words)) !== 1) return null;
        const sats = amountOf(m[2], m[3]);
        if (sats === undefined) return null;
        const data = words.slice(0, words.length - 6 - SIGNATURE_WORDS);
        const createdAt = wordsToNumber(data.slice(0, TIMESTAMP_WORDS));
        let note = '', expiry = 3600, seenNote = false, seenExpiry = false;
        let at = TIMESTAMP_WORDS;
        while (at + 3 <= data.length) {
            const tag = data[at];
            const len = data[at + 1] * 32 + data[at + 2];
            const body = data.slice(at + 3, at + 3 + len);
            if (body.length < len) return null;
            if (tag === 13 && !seenNote) { note = wordsToText(body); seenNote = true; }
            else if (tag === 6 && !seenExpiry) { expiry = Math.min(MAX_EXPIRY, wordsToNumber(body)); seenExpiry = true; }
            at += 3 + len;
        }
        return { pr, sats, note, createdAt, expiresAt: createdAt + expiry, test: m[1] !== 'bc' };
    }

    function replace(text, fn) {
        if (typeof text !== 'string' || !TRIGGER.test(text)) return text;
        return text.replace(TOKEN, (match, token) => {
            const invoice = decode(token);
            return invoice ? fn(invoice, match) : match;
        });
    }

    function formatSats(sats, locale) {
        try { return new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 3 }).format(sats); }
        catch (_) { return String(sats); }
    }

    function expired(expiresAt, nowMs) {
        return Number(expiresAt) * 1000 <= (nowMs == null ? Date.now() : nowMs);
    }

    G.NymLnInvoice = { TRIGGER, decode, replace, formatSats, expired };
})();
