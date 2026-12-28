(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const TRIGGER = /cashu[AB][A-Za-z0-9_-]{40,}/;
    const TOKEN = /(?<![\w/.#=&?"'-])(?:(?:web\+)?cashu:(?:\/\/)?)?(cashu[AB][A-Za-z0-9_-]{40,}={0,2})(?![\w-])(?![^<]*>)/g;
    const MAX_LENGTH = 60000;
    const MAX_PROOFS = 200;
    const MAX_AMOUNT = 21e14;
    const NOTE_MAX = 140;
    const HEX = /^[0-9a-f]+$/;

    const enc = new TextEncoder();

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

    function fromBase64(text) {
        const bin = atob(text.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/'));
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    function toBase64(bytes) {
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function cborRead(bytes) {
        let at = 0;
        const need = (n) => { if (at + n > bytes.length) throw new Error('cbor'); };
        const head = (low) => {
            if (low < 24) return low;
            const size = low === 24 ? 1 : low === 25 ? 2 : low === 26 ? 4 : low === 27 ? 8 : 0;
            if (!size) throw new Error('cbor');
            need(size);
            let n = 0;
            for (let i = 0; i < size; i++) n = n * 256 + bytes[at++];
            if (!Number.isSafeInteger(n)) throw new Error('cbor');
            return n;
        };
        const item = (depth) => {
            if (depth > 12) throw new Error('cbor');
            need(1);
            const b = bytes[at++];
            const major = b >> 5, low = b & 31;
            if (major === 7) {
                if (low === 20 || low === 21) return low === 21;
                if (low === 22 || low === 23) return null;
                throw new Error('cbor');
            }
            const n = head(low);
            if (major === 0) return n;
            if (major === 1) return -1 - n;
            if (major === 2 || major === 3) {
                need(n);
                const part = bytes.slice(at, at + n);
                at += n;
                return major === 2 ? part : new TextDecoder('utf-8', { fatal: true }).decode(part);
            }
            if (major === 4) {
                if (n > bytes.length) throw new Error('cbor');
                const out = [];
                for (let i = 0; i < n; i++) out.push(item(depth + 1));
                return out;
            }
            if (major === 5) {
                if (n > bytes.length) throw new Error('cbor');
                const out = new Map();
                for (let i = 0; i < n; i++) {
                    const k = item(depth + 1);
                    if (out.has(k)) throw new Error('cbor');
                    out.set(k, item(depth + 1));
                }
                return out;
            }
            return item(depth + 1);
        };
        const value = item(0);
        if (at !== bytes.length) throw new Error('cbor');
        return value;
    }

    function cborWrite(value) {
        const out = [];
        const head = (major, n) => {
            const m = major << 5;
            if (n < 24) out.push(m | n);
            else if (n < 0x100) out.push(m | 24, n);
            else if (n < 0x10000) out.push(m | 25, n >> 8, n & 255);
            else if (n < 0x100000000) out.push(m | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
            else {
                out.push(m | 27);
                for (let i = 7; i >= 0; i--) out.push(Math.floor(n / Math.pow(256, i)) % 256);
            }
        };
        const put = (v) => {
            if (typeof v === 'number') head(0, v);
            else if (typeof v === 'string') { const b = enc.encode(v); head(3, b.length); for (const x of b) out.push(x); }
            else if (v instanceof Uint8Array) { head(2, v.length); for (const x of v) out.push(x); }
            else if (Array.isArray(v)) { head(4, v.length); v.forEach(put); }
            else { head(5, v.size); for (const [k, x] of v) { put(k); put(x); } }
        };
        put(value);
        return new Uint8Array(out);
    }

    function mintUrl(raw) {
        try {
            const text = String(raw || '').trim();
            const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text);
            if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !u.hostname.includes('.')) return '';
            return ('https://' + u.host + u.pathname).replace(/\/+$/, '');
        } catch (_) { return ''; }
    }

    function mintLabel(url) {
        return String(url || '').replace(/^https:\/\//, '').slice(0, 80);
    }

    function cleanNote(text) {
        if (typeof text !== 'string') return '';
        const t = text.replace(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFDD0-\uFDEF\uFFFD]/g, ' ').replace(/\s+/g, ' ').trim();
        const chars = Array.from(t);
        return chars.length > NOTE_MAX ? chars.slice(0, NOTE_MAX - 1).join('').trimEnd() + '…' : t;
    }

    function lockedSecret(secret) {
        return secret[0] === '[';
    }

    function proofOf(id, amount, secret, c, dleq) {
        if (typeof id !== 'string' || !HEX.test(id) || id.length < 16 || id.length > 66) return null;
        if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) return null;
        if (typeof secret !== 'string' || !secret || secret.length > 4096) return null;
        if (typeof c !== 'string' || !HEX.test(c) || (c.length !== 66 && c.length !== 96)) return null;
        const p = { id, a: amount, s: secret, c };
        if (dleq && ['e', 's', 'r'].every((k) => typeof dleq[k] === 'string' && /^[0-9a-f]{64}$/.test(dleq[k]))) {
            p.d = { e: dleq.e, s: dleq.s, r: dleq.r };
        }
        return p;
    }

    function readA(body) {
        const o = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fromBase64(body)));
        const rows = Array.isArray(o.token) ? o.token : [];
        const proofs = [];
        const mints = new Set();
        for (const row of rows) {
            mints.add(mintUrl(row.mint));
            for (const p of row.proofs || []) {
                proofs.push(proofOf(String(p.id || '').toLowerCase(), p.amount, p.secret, String(p.C || '').toLowerCase(), p.dleq));
            }
        }
        return { mints: [...mints], unit: o.unit, note: o.memo, proofs };
    }

    function readB(body) {
        const o = cborRead(fromBase64(body));
        if (!(o instanceof Map) || !Array.isArray(o.get('t'))) throw new Error('token');
        const proofs = [];
        const h = (v) => (v instanceof Uint8Array ? hex(v) : '');
        for (const row of o.get('t')) {
            const id = h(row.get('i'));
            for (const p of row.get('p')) {
                const d = p.get('d');
                proofs.push(proofOf(id, p.get('a'), p.get('s'), h(p.get('c')),
                    d instanceof Map ? { e: h(d.get('e')), s: h(d.get('s')), r: h(d.get('r')) } : null));
            }
        }
        return { mints: [mintUrl(o.get('m'))], unit: o.get('u'), note: o.get('d'), proofs };
    }

    function decode(raw, anyMint) {
        if (typeof raw !== 'string') return null;
        const text = raw.trim().replace(/^(?:web\+)?cashu:(?:\/\/)?/i, '');
        const m = /^cashu([AB])([A-Za-z0-9_-]+={0,2})$/.exec(text);
        if (!m || text.length > MAX_LENGTH) return null;
        try {
            const t = m[1] === 'A' ? readA(m[2]) : readB(m[2]);
            if (t.mints.length !== 1 || (!t.mints[0] && !anyMint)) return null;
            if (!t.proofs.length || t.proofs.length > MAX_PROOFS || t.proofs.includes(null)) return null;
            if (new Set(t.proofs.map((p) => p.s)).size !== t.proofs.length) return null;
            const unit = typeof t.unit === 'string' && t.unit ? t.unit.toLowerCase() : 'sat';
            if (!/^[a-z0-9_-]{1,12}$/.test(unit)) return null;
            const amount = t.proofs.reduce((n, p) => n + p.a, 0);
            if (!Number.isSafeInteger(amount)) return null;
            return {
                token: text, mint: t.mints[0], unit, amount, note: cleanNote(t.note), proofs: t.proofs,
                locked: t.proofs.some((p) => lockedSecret(p.s)),
                newer: t.proofs.some((p) => !/^0[01]/.test(p.id))
            };
        } catch (_) { return null; }
    }

    function encode({ mint, unit, note, proofs }) {
        const rows = new Map();
        for (const p of proofs) {
            if (!rows.has(p.id)) rows.set(p.id, []);
            const m = [['a', p.a], ['s', p.s], ['c', unhex(p.c)]];
            if (p.d) m.push(['d', new Map([['e', unhex(p.d.e)], ['s', unhex(p.d.s)], ['r', unhex(p.d.r)]])]);
            rows.get(p.id).push(new Map(m));
        }
        const out = [['t', [...rows].map(([id, p]) => new Map([['i', unhex(id)], ['p', p]]))]];
        if (note) out.push(['d', note]);
        out.push(['m', mint], ['u', unit || 'sat']);
        return 'cashuB' + toBase64(cborWrite(new Map(out)));
    }

    function replace(text, fn) {
        if (typeof text !== 'string' || !TRIGGER.test(text)) return text;
        return text.replace(TOKEN, (match, token) => {
            const t = decode(token);
            return t ? fn(t, match) : match;
        });
    }

    G.NymCashuToken = { TRIGGER, NOTE_MAX, decode, encode, replace, mintUrl, mintLabel, hex, unhex };
})();
