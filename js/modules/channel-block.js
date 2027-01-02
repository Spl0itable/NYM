(function () {
    const G = typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis);

    const STORAGE_KEY = 'nym_global_channel_blocks';
    const DOMAIN_FIELD = 'cd';
    const TERM_FIELD = 'ct';
    const MAX_ENTRIES = 2000;
    const MAX_SCAN = 16384;
    const MAX_NICK = 4096;
    const MAX_HOST = 253;
    const KINDS = Object.freeze({
        always: Object.freeze([20000, 20001, 23333, 24420, 24421]),
        channelTagged: Object.freeze([5, 7, 9735, 9322]),
        channelTags: Object.freeze(['20000', '23333']),
        typed: Object.freeze({ kind: 30078, types: Object.freeze(['nym-poll', 'nym-poll-vote', 'nym-presence']) })
    });
    const HOST = /^[a-z0-9.-]+$/;
    const NICK_SUFFIX = /#[0-9a-f]{4}$/i;
    const PERCENT_BYTE = /%([0-9a-f]{2})/g;

    function lower(s) {
        return s.toLowerCase();
    }

    function listOf(arr, ok) {
        const seen = new Set();
        for (const v of arr) {
            if (seen.size >= MAX_ENTRIES) break;
            if (typeof v === 'string' && ok(v)) seen.add(v);
        }
        return Array.from(seen).sort();
    }

    function hostOk(v) {
        return v.length > 0 && v.length <= MAX_HOST && HOST.test(v);
    }

    function termOk(v) {
        return v.length > 0;
    }

    function parse(payload) {
        const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
        if (!p || !Array.isArray(p[DOMAIN_FIELD]) || !Array.isArray(p[TERM_FIELD])) return null;
        return { d: listOf(p[DOMAIN_FIELD], hostOk), t: listOf(p[TERM_FIELD], termOk) };
    }

    function fromStored(raw) {
        const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
        if (!p || !Array.isArray(p.d) || !Array.isArray(p.t)) return null;
        return parse({ [DOMAIN_FIELD]: p.d, [TERM_FIELD]: p.t });
    }

    function gram(s, i) {
        return (s.charCodeAt(i) * 65536 + s.charCodeAt(i + 1)) * 65536 + s.charCodeAt(i + 2);
    }

    function compile(list) {
        const d = list && Array.isArray(list.d) ? list.d.slice() : [];
        const t = list && Array.isArray(list.t) ? list.t.slice() : [];
        const grams = new Map();
        const short = [];
        for (const term of t) {
            if (term.length < 3) { short.push(term); continue; }
            const k = gram(term, 0);
            let byLen = grams.get(k);
            if (!byLen) { byLen = new Map(); grams.set(k, byLen); }
            let set = byLen.get(term.length);
            if (!set) { set = new Set(); byLen.set(term.length, set); }
            set.add(term);
        }
        const buckets = new Map();
        for (const [k, byLen] of grams) buckets.set(k, Array.from(byLen.entries()));
        return Object.freeze({
            d, t,
            domains: new Set(d),
            grams: buckets,
            short,
            empty: d.length === 0 && t.length === 0,
            key: JSON.stringify([d, t])
        });
    }

    function termHit(st, s) {
        const short = st.short;
        for (let i = 0; i < short.length; i++) if (s.indexOf(short[i]) !== -1) return true;
        const grams = st.grams;
        if (!grams.size) return false;
        const n = s.length;
        for (let i = 0; i + 3 <= n; i++) {
            const b = grams.get(gram(s, i));
            if (!b) continue;
            for (let j = 0; j < b.length; j++) {
                const len = b[j][0];
                if (i + len <= n && b[j][1].has(s.substr(i, len))) return true;
            }
        }
        return false;
    }

    function hostChar(c) {
        return (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 46 || c === 45;
    }

    function endsHost(c) {
        return c === 0 || c === 47 || c === 58 || c === 34 || c === 32 || c === 63 || c === 35 || c === 41 || c === 10;
    }

    function startsHost(s, i) {
        if (i === 0) return true;
        const p = s.charCodeAt(i - 1);
        if (p === 0 || p === 32 || p === 64) return true;
        return i >= 3 && p === 47 && s.charCodeAt(i - 2) === 47 && s.charCodeAt(i - 3) === 58;
    }

    function hostScan(set, s) {
        const n = s.length;
        let i = 0;
        while (i < n) {
            if (!hostChar(s.charCodeAt(i))) { i++; continue; }
            const start = i;
            let dot = false;
            while (i < n) {
                const c = s.charCodeAt(i);
                if (!hostChar(c)) break;
                if (c === 46) dot = true;
                i++;
            }
            const end = i;
            if (!dot || !endsHost(end < n ? s.charCodeAt(end) : 0)) continue;
            if (end - start <= MAX_HOST && startsHost(s, start) && set.has(s.slice(start, end))) return true;
            for (let j = Math.max(start, end - MAX_HOST - 1); j < end - 1; j++) {
                if (s.charCodeAt(j) === 46 && set.has(s.slice(j + 1, end))) return true;
            }
        }
        return false;
    }

    function percentDecodeOnce(s) {
        return s.replace(PERCENT_BYTE, (m, h) => {
            const c = parseInt(h, 16);
            return c >= 0x20 && c <= 0x7e ? String.fromCharCode(c).toLowerCase() : m;
        });
    }

    function textHit(st, text) {
        if (!st || st.empty || typeof text !== 'string' || !text) return false;
        const low = lower(text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text);
        if (termHit(st, low)) return true;
        if (!st.domains.size) return false;
        if (hostScan(st.domains, low)) return true;
        if (low.indexOf('%') === -1) return false;
        const dec = percentDecodeOnce(low);
        return dec !== low && hostScan(st.domains, dec);
    }

    function nickHit(st, nick) {
        if (!st || !st.t.length || typeof nick !== 'string' || !nick) return false;
        const s = (nick.length > MAX_NICK ? nick.slice(0, MAX_NICK) : nick).replace(NICK_SUFFIX, '');
        if (!s) return false;
        return termHit(st, lower(s));
    }

    function tagValue(tags, name) {
        for (const t of tags) {
            if (Array.isArray(t) && t[0] === name && typeof t[1] === 'string') return t[1];
        }
        return null;
    }

    function channelEvent(ev) {
        const k = ev.kind;
        if (KINDS.always.indexOf(k) !== -1) return true;
        const tags = Array.isArray(ev.tags) ? ev.tags : [];
        if (KINDS.channelTagged.indexOf(k) !== -1) {
            for (const t of tags) {
                if (Array.isArray(t) && t[0] === 'k' && KINDS.channelTags.indexOf(t[1]) !== -1) return true;
            }
            return false;
        }
        if (k === KINDS.typed.kind) {
            const type = tagValue(tags, 't');
            return type !== null && KINDS.typed.types.indexOf(type) !== -1;
        }
        return false;
    }

    function eventHit(st, ev, opts) {
        if (!st || st.empty || !ev || typeof ev !== 'object' || !channelEvent(ev)) return false;
        const o = opts || {};
        const pk = typeof ev.pubkey === 'string' ? ev.pubkey : '';
        if (pk && typeof o.self === 'string' && pk === o.self) return false;
        if (typeof ev.content === 'string' && textHit(st, ev.content)) return true;
        if (!st.t.length || !Array.isArray(ev.tags)) return false;
        if (pk && typeof o.isBot === 'function' && o.isBot(pk.toLowerCase())) return false;
        for (const t of ev.tags) {
            if (Array.isArray(t) && t[0] === 'n' && nickHit(st, t[1])) return true;
        }
        return false;
    }

    const api = Object.freeze({
        STORAGE_KEY, DOMAIN_FIELD, TERM_FIELD, MAX_ENTRIES, MAX_SCAN, MAX_NICK, MAX_HOST, KINDS, EMPTY: compile(null),
        lower, parse, fromStored, compile, textHit, nickHit, eventHit
    });
    G.NymChannelBlock = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
