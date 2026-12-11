(function () {
    const G = typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis);

    const STORAGE_KEY = 'nym_global_pm_blocks';
    const DOMAIN_FIELD = 'dd';
    const TERM_FIELD = 'dt';
    const KEY_FIELD = 'dp';
    const MAX_ENTRIES = 2000;
    const MAX_KEYS = 20000;
    const MAX_SCAN = 65536;
    const MAX_DOMAIN = 253;
    const MIN_TERM = 3;
    const MAX_TERM = 200;
    const KINDS = Object.freeze([14, 15, 7, 9735]);
    const TEXT_TAGS = Object.freeze(['subject', 'name', 'title', 'description', 'about', 'summary', 'alt', 'r', 'url']);
    const IMETA_KEYS = Object.freeze(['url', 'alt', 'summary', 'fallback', 'thumb', 'image']);
    const GROUP_META_TAGS = Object.freeze(['subject', 'name', 'description', 'about']);
    const HEX64 = /^[0-9a-f]{64}$/;
    const GROUP_CONTROL_KEEP = Object.freeze([
        'group-join-request', 'group-add-member', 'group-remove-member', 'group-promote-mod', 'group-revoke-mod',
        'group-promote-admin', 'group-revoke-admin', 'group-roster-req', 'group-roster', 'group-transfer-owner',
        'group-metadata', 'group-delete-message', 'group-leave', 'group-unban', 'key-resync',
        'group-join-pending', 'group-join-waiting', 'group-join-declined', 'group-join-resolved'
    ]);

    const ODD = /[^\x20-\x7e]/;
    const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
    const FULLWIDTH = /[\uff01-\uff5e]/g;
    const DOTS = /[\u3002\uff61\ufe52]/g;
    const SPACES = /[\t\n\u000b\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
    const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//;
    const REST = /[/?# ].*$/;
    const PORT = /:\d*$/;
    const EDGE_DOTS = /^\.+|\.+$/g;
    const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
    const TOKEN = /(?<![a-z0-9-])[a-z0-9-]+(?:\.[a-z0-9-]+)+/g;
    const PERCENT_BYTE = /%([0-9a-f]{2})/g;

    function fold(v) {
        let s = typeof v === 'string' ? v : '';
        if (!s) return '';
        if (s.length > MAX_SCAN) s = s.slice(0, MAX_SCAN);
        if (ODD.test(s)) {
            s = s.replace(INVISIBLE, '')
                .replace(FULLWIDTH, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
                .replace(DOTS, '.');
        }
        return s.replace(SPACES, ' ').toLowerCase().trim();
    }

    function normDomain(v) {
        let s = fold(v);
        if (!s) return '';
        s = s.replace(SCHEME, '').replace(REST, '');
        const at = s.lastIndexOf('@');
        if (at !== -1) s = s.slice(at + 1);
        s = s.replace(PORT, '').replace(EDGE_DOTS, '');
        if (s.startsWith('www.')) s = s.slice(4);
        if (!s || s.length > MAX_DOMAIN || !DOMAIN.test(s)) return '';
        return s;
    }

    function normTerm(v) {
        const s = fold(v);
        return s.length >= MIN_TERM && s.length <= MAX_TERM ? s : '';
    }

    function listOf(arr, norm) {
        const out = [];
        const seen = new Set();
        for (const v of arr) {
            if (out.length >= MAX_ENTRIES) break;
            const n = typeof v === 'string' ? norm(v) : '';
            if (!n || seen.has(n)) continue;
            seen.add(n);
            out.push(n);
        }
        return out.sort();
    }

    function keysOf(arr) {
        if (!Array.isArray(arr)) return [];
        const seen = new Set();
        for (const v of arr) {
            if (seen.size >= MAX_KEYS) break;
            if (typeof v !== 'string' || v.length !== 64) continue;
            const k = v.toLowerCase();
            if (HEX64.test(k)) seen.add(k);
        }
        return Array.from(seen).sort();
    }

    function parse(payload) {
        const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
        if (!p || !Array.isArray(p[DOMAIN_FIELD]) || !Array.isArray(p[TERM_FIELD])) return null;
        return { d: listOf(p[DOMAIN_FIELD], normDomain), t: listOf(p[TERM_FIELD], normTerm), p: keysOf(p[KEY_FIELD]) };
    }

    function fromStored(raw) {
        const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
        if (!p || !Array.isArray(p.d) || !Array.isArray(p.t)) return null;
        return parse({ [DOMAIN_FIELD]: p.d, [TERM_FIELD]: p.t, [KEY_FIELD]: p.p });
    }

    function gram(s, i) {
        return (s.charCodeAt(i) * 65536 + s.charCodeAt(i + 1)) * 65536 + s.charCodeAt(i + 2);
    }

    function termHit(st, s) {
        const short = st.short;
        for (let i = 0; i < short.length; i++) if (s.indexOf(short[i]) !== -1) return true;
        const grams = st.grams;
        if (!grams.size) return false;
        for (let i = 0; i + 3 <= s.length; i++) {
            const c = grams.get(gram(s, i));
            if (!c) continue;
            for (let j = 0; j < c.length; j++) if (s.startsWith(c[j], i)) return true;
        }
        return false;
    }

    function compile(list) {
        const d = list && Array.isArray(list.d) ? list.d.slice() : [];
        const t = list && Array.isArray(list.t) ? list.t.slice() : [];
        const p = list && Array.isArray(list.p) ? list.p.slice() : [];
        const grams = new Map();
        const short = [];
        for (const term of t) {
            if (term.length < 3) { short.push(term); continue; }
            const k = gram(term, 0);
            const c = grams.get(k);
            if (c) c.push(term); else grams.set(k, [term]);
        }
        const keys = new Set(p);
        return Object.freeze({
            d, t, p,
            domains: new Set(d),
            terms: t,
            grams, short,
            keys,
            empty: d.length === 0 && t.length === 0,
            none: d.length === 0 && t.length === 0 && keys.size === 0,
            key: JSON.stringify([d, t, p])
        });
    }

    const EMPTY = compile(null);

    function domainHit(set, tok) {
        if (tok.length <= MAX_DOMAIN && set.has(tok)) return true;
        let i = tok.indexOf('.', Math.max(0, tok.length - MAX_DOMAIN - 1));
        while (i !== -1) {
            if (set.has(tok.slice(i + 1))) return true;
            i = tok.indexOf('.', i + 1);
        }
        return false;
    }

    function tokenHit(st, s) {
        if (s.indexOf('.') === -1) return false;
        TOKEN.lastIndex = 0;
        let m;
        while ((m = TOKEN.exec(s)) !== null) {
            const raw = m[0];
            let a = 0;
            let b = raw.length;
            while (a < b && raw.charCodeAt(a) === 45) a++;
            while (b > a && raw.charCodeAt(b - 1) === 45) b--;
            if (a < b && domainHit(st.domains, a === 0 && b === raw.length ? raw : raw.slice(a, b))) return true;
        }
        return false;
    }

    function percentDecodeOnce(s) {
        return s.replace(PERCENT_BYTE, (m, h) => {
            const c = parseInt(h, 16);
            return c >= 0x20 && c <= 0x7e ? String.fromCharCode(c).toLowerCase() : m;
        });
    }

    function foldedHit(st, s) {
        if (!s) return false;
        if (termHit(st, s)) return true;
        if (!st.domains.size) return false;
        if (tokenHit(st, s)) return true;
        if (s.indexOf('%') === -1) return false;
        const dec = percentDecodeOnce(s);
        return dec !== s && tokenHit(st, dec);
    }

    function textHit(st, text) {
        if (!st || st.empty || typeof text !== 'string' || !text) return false;
        return foldedHit(st, fold(text));
    }

    function typeOf(tags) {
        for (const t of tags) {
            if (Array.isArray(t) && t[0] === 'type' && typeof t[1] === 'string') return t[1];
        }
        return '';
    }

    function controlType(type) {
        return type === 'group-history' || GROUP_CONTROL_KEEP.indexOf(type) !== -1;
    }

    function groupOf(tags) {
        for (const t of tags) {
            if (Array.isArray(t) && t[0] === 'g' && typeof t[1] === 'string' && t[1]) return t[1];
        }
        return '';
    }

    function groupTagged(tags) {
        return groupOf(tags) !== '';
    }

    function partsOf(rumor) {
        const r = rumor && typeof rumor === 'object' ? rumor : {};
        const tags = Array.isArray(r.tags) ? r.tags : [];
        const out = [];
        const type = typeOf(tags);
        const skipMeta = type !== 'group-invite' && groupTagged(tags);
        if (typeof r.content === 'string' && r.content && !controlType(type)) out.push(r.content);
        for (const t of tags) {
            if (!Array.isArray(t) || typeof t[0] !== 'string') continue;
            if (t[0] === 'imeta') {
                for (let i = 1; i < t.length; i++) {
                    const p = t[i];
                    if (typeof p !== 'string') continue;
                    const sp = p.indexOf(' ');
                    if (sp <= 0 || IMETA_KEYS.indexOf(p.slice(0, sp)) === -1) continue;
                    const val = p.slice(sp + 1);
                    if (val) out.push(val);
                }
            } else if (TEXT_TAGS.indexOf(t[0]) !== -1 && typeof t[1] === 'string' && t[1]
                && !(skipMeta && GROUP_META_TAGS.indexOf(t[0]) !== -1)) {
                out.push(t[1]);
            }
        }
        return out;
    }

    function exempted(pk, o) {
        if (o.verified !== true || !HEX64.test(pk)) return false;
        if (typeof o.self === 'string' && pk === o.self) return true;
        const ex = o.exempt;
        if (!ex) return false;
        if (typeof ex === 'function') return !!ex(pk);
        if (typeof ex.has === 'function') return ex.has(pk);
        if (Array.isArray(ex)) return ex.includes(pk);
        return false;
    }

    function senderHit(st, rumor, opts) {
        if (!st || !st.keys || !st.keys.size || !rumor || typeof rumor !== 'object') return false;
        const o = opts || {};
        if (o.verified !== true) return false;
        const pk = typeof rumor.pubkey === 'string' ? rumor.pubkey : '';
        if (pk.length !== 64) return false;
        const low = pk.toLowerCase();
        if (!HEX64.test(low) || !st.keys.has(low)) return false;
        if (exempted(pk, o)) return false;
        const tags = Array.isArray(rumor.tags) ? rumor.tags : [];
        const type = typeOf(tags);
        if (GROUP_CONTROL_KEEP.indexOf(type) === -1) return true;
        const g = groupOf(tags);
        if (!g || typeof o.keepGroup !== 'function') return true;
        return !o.keepGroup(g, pk);
    }

    function rumorHit(st, rumor, opts) {
        if (!st || st.empty || !rumor || typeof rumor !== 'object') return false;
        if (KINDS.indexOf(rumor.kind) === -1) return false;
        const pk = typeof rumor.pubkey === 'string' ? rumor.pubkey : '';
        if (exempted(pk, opts || {})) return false;
        const parts = partsOf(rumor);
        for (let i = 0; i < parts.length; i++) if (textHit(st, parts[i])) return true;
        return false;
    }

    const api = Object.freeze({
        STORAGE_KEY, DOMAIN_FIELD, TERM_FIELD, KEY_FIELD, MAX_ENTRIES, MAX_KEYS, MAX_SCAN, MIN_TERM, MAX_TERM, KINDS, TEXT_TAGS, IMETA_KEYS, GROUP_META_TAGS, GROUP_CONTROL_KEEP, EMPTY,
        fold, normDomain, normTerm, parse, fromStored, compile, textHit, partsOf, rumorHit, senderHit
    });
    G.NymPmBlock = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
