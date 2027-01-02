(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const TRIGGER = /scashA[A-Za-z0-9_-]{90,}/;
    const TOKEN = /(?<![\w/.#=&?"'-])(?:(?:web\+)?scash:(?:\/\/)?)?(scashA[A-Za-z0-9_-]{90,}={0,2})(?![\w-])(?![^<]*>)/g;
    const MAX_LENGTH = 60000;
    const MAX_NOTES = 256;
    const MAX_LEAF = 2 ** 28;
    const UNIT = 1e8;
    const PLACES = 8;
    const NOTE_MAX = 140;
    const PK = 83;
    const LOCK_P2PK = 1 + PK + 8 + PK;
    const LOCK_HTLC = LOCK_P2PK + 32;
    const TIP_KIND = 9322;
    const CONFIG_KIND = 10022;
    const SUBTREE = 1024;
    const KNOWN = [{
        id: '927995125a1100a2e1ee6d56d048632008d18a52911047bec85b2f7ffbf0f9f5',
        name: 'Scruple',
        urls: ['https://mint.scruple.eu', 'https://scruple.grownostr.org', 'https://scruple.nostrlobby.com', 'https://scruple.satoshirouter.com', 'https://scruple.peekbtc.com']
    }];

    const GLYPH = 'M114.28 200Q96.23 200 85.64 195.88 75.04 191.76 70.33 185.29 65.63 178.81 65.63 171.36 65.63 162.92 71.02 158.11 76.42 153.31 85.64 153.31 86.81 168.02 93.78 177.73 100.74 187.44 114.87 187.44 126.05 187.44 133.31 180.48 140.57 173.51 144.3 161.45 148.02 149.38 148.42 133.69H102.31V121.92H148.42Q147.83 96.22 141.35 82.39 134.88 68.56 118.99 68.56 109.57 68.56 104.08 72.97 98.58 77.38 96.23 83.96 93.88 90.53 93.88 97.2 82.69 97.2 75.83 93.57 68.96 89.94 68.96 81.31 68.96 75.03 73.77 69.24 78.57 63.46 89.17 59.73 99.76 56 117.22 56 139.19 56 153.42 64.53 167.64 73.07 174.51 88.37 181.37 103.67 181.37 124.27 181.37 147.81 173.43 164.78 165.48 181.75 150.48 190.88 135.47 200 114.28 200Z';
    const ICON = `<svg class="sc-icon" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M128 0a128 128 0 1 0 0 256a128 128 0 1 0 0-256Z${GLYPH}"/></svg>`;

    const enc = new TextEncoder();

    const IV = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const ORDER = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];

    function compress(cv, words, count, size, flags) {
        const v = new Uint32Array(16);
        v.set(cv);
        v.set(IV.subarray(0, 4), 8);
        v[12] = count;
        v[13] = Math.floor(count / 2 ** 32);
        v[14] = size;
        v[15] = flags;
        let m = words;
        const g = (a, b, c, d, x, y) => {
            v[a] = v[a] + v[b] + x;
            let t = v[d] ^ v[a];
            v[d] = (t >>> 16) | (t << 16);
            v[c] += v[d];
            t = v[b] ^ v[c];
            v[b] = (t >>> 12) | (t << 20);
            v[a] = v[a] + v[b] + y;
            t = v[d] ^ v[a];
            v[d] = (t >>> 8) | (t << 24);
            v[c] += v[d];
            t = v[b] ^ v[c];
            v[b] = (t >>> 7) | (t << 25);
        };
        for (let r = 0; r < 7; r++) {
            g(0, 4, 8, 12, m[0], m[1]);
            g(1, 5, 9, 13, m[2], m[3]);
            g(2, 6, 10, 14, m[4], m[5]);
            g(3, 7, 11, 15, m[6], m[7]);
            g(0, 5, 10, 15, m[8], m[9]);
            g(1, 6, 11, 12, m[10], m[11]);
            g(2, 7, 8, 13, m[12], m[13]);
            g(3, 4, 9, 14, m[14], m[15]);
            const from = m;
            m = ORDER.map((i) => from[i]);
        }
        for (let i = 0; i < 8; i++) v[i] ^= v[i + 8];
        return v.slice(0, 8);
    }

    function blake3(bytes) {
        const block = (at, size) => {
            const w = new Uint32Array(16);
            for (let i = 0; i < size; i++) w[i >> 2] |= bytes[at + i] << (8 * (i & 3));
            return w;
        };
        const leaf = (at, size, index) => {
            let cv = IV;
            const blocks = Math.max(1, Math.ceil(size / 64));
            for (let i = 0; i < blocks; i++) {
                const n = Math.min(64, size - i * 64);
                const flags = (i === 0 ? 1 : 0) | (i === blocks - 1 ? 2 : 0);
                if (i === blocks - 1) return { cv, words: block(at + i * 64, n), count: index, size: n, flags };
                cv = compress(cv, block(at + i * 64, n), index, n, flags);
            }
            return null;
        };
        const finish = (n, root) => compress(n.cv, n.words, n.count, n.size, n.flags | (root ? 8 : 0));
        const tree = (at, size, index) => {
            if (size <= 1024) return leaf(at, size, index);
            const chunks = Math.ceil(size / 1024);
            const left = 2 ** (31 - Math.clz32(chunks - 1)) * 1024;
            const words = new Uint32Array(16);
            words.set(finish(tree(at, left, index)));
            words.set(finish(tree(at + left, size - left, index + left / 1024)), 8);
            return { cv: IV, words, count: 0, size: 64, flags: 4 };
        };
        const out = new Uint8Array(32);
        const view = new DataView(out.buffer);
        finish(tree(0, bytes.length, 0), true).forEach((w, i) => view.setUint32(i * 4, w, true));
        return out;
    }

    function join(parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out;
    }

    const tagged = (domain, ...parts) => blake3(join([enc.encode(domain), ...parts]));

    function hex(bytes) {
        let s = '';
        for (const b of bytes) s += b.toString(16).padStart(2, '0');
        return s;
    }

    function unhex(str) {
        const out = new Uint8Array(str.length / 2);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(str.substr(i * 2, 2), 16);
        return out;
    }

    function le(value, size) {
        const out = new Uint8Array(size);
        for (let i = 0, n = value; i < size; i++) { out[i] = n % 256; n = Math.floor(n / 256); }
        return out;
    }

    function fromBase64(text) {
        const body = text.replace(/=+$/, '');
        const bin = atob(body.replace(/-/g, '+').replace(/_/g, '/'));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        if (toBase64(out) !== body) throw new Error('token');
        return out;
    }

    function toBase64(bytes) {
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

    function mintUrl(raw) {
        try {
            const text = String(raw || '').trim();
            const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text);
            if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !u.hostname.includes('.')) return '';
            return ('https://' + u.host + u.pathname).replace(/\/+$/, '');
        } catch (_) { return ''; }
    }

    function known(fed) {
        return KNOWN.find((k) => k.id === fed) || null;
    }

    function mintLabel(t) {
        const k = known(t.fed);
        return k ? k.name : String(t.url || '').replace(/^https:\/\//, '').slice(0, 80) || `${t.fed.slice(0, 12)}…`;
    }

    function cleanNote(text) {
        if (typeof text !== 'string') return '';
        const t = text.replace(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFDD0-\uFDEF\uFFFD]/g, ' ').replace(/\s+/g, ' ').trim();
        const chars = Array.from(t);
        return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX - 1).join('').trimEnd() + '…' : t;
    }

    function lockOf(raw) {
        if (raw[0] === 1 && raw.length === LOCK_P2PK) {
            const to = raw.subarray(1, 1 + PK);
            const time = raw.subarray(1 + PK, 9 + PK);
            const refund = raw.subarray(9 + PK);
            return { to: hex(to), timed: time.some((b) => b), hash: tagged('scruple-ecash-p2pk-v1', to, time, refund) };
        }
        if ((raw[0] === 2 || raw[0] === 3) && raw.length === LOCK_HTLC) {
            return { to: '', timed: true, hash: tagged(raw[0] === 2 ? 'scruple-ecash-htlc-v1' : 'scruple-ecash-htlc-sha256-v1', raw.subarray(1)) };
        }
        throw new Error('token');
    }

    function read(bytes) {
        let at = 0;
        const take = (n) => {
            if (at + n > bytes.length) throw new Error('token');
            at += n;
            return bytes.subarray(at - n, at);
        };
        const varint = (max) => {
            let n = 0, scale = 1;
            for (let i = 0; i < 9; i++) {
                const b = take(1)[0];
                n += (b & 127) * scale;
                if (n > max) throw new Error('token');
                if (b < 128) {
                    if (i && !b) throw new Error('token');
                    return n;
                }
                scale *= 128;
            }
            throw new Error('token');
        };
        const text = () => new TextDecoder('utf-8', { fatal: true }).decode(take(varint(256)));
        const head = take(2);
        if (head[0] !== 1 || head[1] !== 1) throw new Error('token');
        const fed = take(32);
        const url = text();
        const memo = text();
        const count = varint(MAX_NOTES);
        if (!count) throw new Error('token');
        const notes = [];
        for (let i = 0; i < count; i++) {
            const tree = varint(0xffffffff);
            const leaf = varint(MAX_LEAF - 1);
            const amount = varint(Number.MAX_SAFE_INTEGER);
            const flags = take(1)[0];
            if (!amount || flags > 1) throw new Error('token');
            const secret = take(32);
            let lock = null;
            if (flags) {
                const size = varint(512);
                if (!size) throw new Error('token');
                lock = lockOf(take(size));
            }
            const id = tagged('scruple-ecash-noteid-v1', secret);
            const cm = tagged('scruple-ecash-cm-v1', fed, le(tree, 4), le(amount, 8), lock ? lock.hash : new Uint8Array(32), id);
            notes.push({ tree, leaf, amount, secret: hex(secret), to: lock ? lock.to : '', locked: !!lock, timed: !!lock && lock.timed, cm: hex(cm) });
        }
        if (at !== bytes.length) throw new Error('token');
        return { fed: hex(fed), url, memo, notes };
    }

    function decode(raw) {
        if (typeof raw !== 'string') return null;
        const text = raw.trim().replace(/^(?:web\+)?scash:(?:\/\/)?/i, '');
        const m = /^scashA([A-Za-z0-9_-]+)={0,2}$/.exec(text);
        if (!m || text.length > MAX_LENGTH) return null;
        try {
            const all = fromBase64(m[1]);
            const body = all.subarray(0, all.length - 4);
            if (!sameBytes(tagged('scruple-ecash-token-v1', body).subarray(0, 4), all.subarray(all.length - 4))) return null;
            const t = read(body);
            const cms = t.notes.map((n) => n.cm);
            if (new Set(cms).size !== cms.length) return null;
            const amount = t.notes.reduce((n, x) => n + x.amount, 0);
            if (!Number.isSafeInteger(amount)) return null;
            return {
                token: 'scashA' + m[1], fed: t.fed, url: mintUrl(t.url), amount, note: cleanNote(t.memo), notes: t.notes,
                locked: t.notes.some((n) => n.locked), key: hex(blake3(enc.encode(cms.sort().join(''))))
            };
        } catch (_) { return null; }
    }

    function replace(text, fn) {
        if (typeof text !== 'string' || !TRIGGER.test(text)) return text;
        return text.replace(TOKEN, (match, token) => {
            const t = decode(token);
            return t ? fn(t, match) : match;
        });
    }

    function amountText(grains, locale) {
        const n = (Number(grains) || 0) / UNIT;
        try { return new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: PLACES }).format(n); }
        catch (_) { return n.toFixed(PLACES).replace(/\.?0+$/, ''); }
    }

    function pointOf(locale) {
        try { return new Intl.NumberFormat(locale || undefined).formatToParts(0.5).find((p) => p.type === 'decimal').value; } catch (_) { return '.'; }
    }

    function parseAmount(text, locale) {
        let s = String(text || '').trim()
            .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (c) => String(c.charCodeAt(0) & 15))
            .replace(/\u066b/g, '.').replace(/\u066c/g, '').replace(/[\s\u00a0\u202f'’]/g, '');
        if (!/^[0-9.,]+$/.test(s)) return 0;
        const marks = s.replace(/[0-9]/g, '');
        const last = marks.slice(-1);
        const groups = last && ((marks.length > 1 && new Set(marks).size === 1)
            || (marks.length === 1 && last !== pointOf(locale) && /^[1-9]\d{0,2}[.,]\d{3}$/.test(s)));
        const cut = groups ? s.length : last ? s.lastIndexOf(last) : s.length;
        const whole = s.slice(0, cut);
        if (/[.,]/.test(whole) && !/^\d{1,3}(?:[.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return 0;
        s = whole.replace(/[.,]/g, '') + (cut < s.length ? '.' + s.slice(cut + 1) : '');
        const m = /^(\d{0,8})(?:\.(\d{0,8}))?$/.exec(s);
        if (!m || !(m[1] || m[2])) return 0;
        return Number(m[1] || 0) * UNIT + Number((m[2] || '').padEnd(PLACES, '0'));
    }

    const tagOf = (ev, name) => ev.tags.filter((t) => Array.isArray(t) && t[0] === name);
    const isHex = (s, size) => typeof s === 'string' && s.length === size && /^[0-9a-f]+$/.test(s);

    function readConfig(ev) {
        if (!ev || ev.kind !== CONFIG_KIND || !Array.isArray(ev.tags)) return null;
        const keys = tagOf(ev, 'pubkey');
        if (keys.length !== 1 || !isHex(keys[0][1], PK * 2)) return null;
        const mints = tagOf(ev, 'mint').filter((t) => isHex(t[1], 64) && mintUrl(t[2])).map((t) => ({ fed: t[1], url: mintUrl(t[2]) }));
        if (!mints.length) return null;
        return {
            pubkey: keys[0][1],
            old: tagOf(ev, 'pubkey_prev').map((t) => t[1]).filter((k) => isHex(k, PK * 2)),
            mints,
            relays: tagOf(ev, 'relay').map((t) => t[1]).filter((r) => /^wss:\/\//.test(String(r || ''))).slice(0, 8),
            at: ev.created_at || 0
        };
    }

    function configTags(pubkey, mints, relays) {
        return [['pubkey', pubkey], ...mints.map((m) => ['mint', m.fed, m.url]), ...(relays || []).map((r) => ['relay', r])];
    }

    function tipContext(sender, recipient, e, a) {
        const part = (s) => { const b = enc.encode(s || ''); return join([le(b.length, 4), b]); };
        return tagged('scruple-nostr-tip-v1', unhex(sender), unhex(recipient), part(e), part(a));
    }

    function readTip(ev) {
        if (!ev || ev.kind !== TIP_KIND || !Array.isArray(ev.tags) || !isHex(ev.pubkey, 64)) return null;
        const one = (name) => { const t = tagOf(ev, name); return t.length === 1 ? t[0] : null; };
        const token = one('scash'), p = one('p'), u = one('u'), salt = one('salt');
        if (!token || !p || !u || !salt || !isHex(p[1], 64) || !isHex(u[1], 64) || !isHex(salt[1], 64)) return null;
        const e = tagOf(ev, 'e'), a = tagOf(ev, 'a'), k = tagOf(ev, 'k');
        if (e.length > 1 || a.length > 1) return null;
        const event = e.length ? String(e[0][1] || '') : '', address = a.length ? String(a[0][1] || '') : '';
        if (event && !isHex(event, 64)) return null;
        const t = decode(token[1]);
        if (!t || t.fed !== u[1]) return null;
        const context = tipContext(ev.pubkey, p[1], event, address);
        const to = t.notes[0].to;
        for (let i = 0; i < t.notes.length; i++) {
            const n = t.notes[i];
            if (!n.to || n.to !== to || n.timed) return null;
            if (n.secret !== hex(tagged('scruple-ecash-context-v1', context, le(i, 4), unhex(salt[1])))) return null;
        }
        return { id: ev.id, from: ev.pubkey, to: p[1], lockedTo: to, token: t, fed: t.fed, amount: t.amount, event, address, kind: k.length ? String(k[0][1] || '') : '', note: cleanNote(ev.content), at: ev.created_at || 0 };
    }

    function tipFits(tip, config) {
        return !!(tip && config && [config.pubkey, ...config.old].includes(tip.lockedTo) && config.mints.some((m) => m.fed === tip.fed));
    }

    function inTree(note, subtree) {
        const leaves = subtree && subtree.leaves;
        const want = hex(tagged('scruple-ecash-mleaf-v1', unhex(note.cm)));
        return Array.isArray(leaves) && leaves[note.leaf % SUBTREE] === want;
    }

    G.NymScrupleToken = {
        TRIGGER, ICON, GLYPH, NOTE_MAX, UNIT, KNOWN, TIP_KIND, CONFIG_KIND, SUBTREE, decode, replace, mintUrl, mintLabel, known, cleanNote, amountText, parseAmount,
        blake3, hex, unhex, readConfig, configTags, readTip, tipFits, inTree
    };
})();
