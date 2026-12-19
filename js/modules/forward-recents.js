(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const CONFIG = Object.freeze({
        keep: 20,
        show: 4,
        version: 1,
    });

    const KEYS = Object.freeze({
        state: 'nym_forward_recents:',
    });

    const CHANNEL = /^#[^\s#]{1,64}$/;
    const PM = /^pm-[0-9a-f]{64}$/;
    const GROUP = /^group-[^\s]{1,128}$/;

    function normalize(raw) {
        if (typeof raw !== 'string') return null;
        const k = raw.trim();
        if (CHANNEL.test(k)) return k.toLowerCase();
        if (PM.test(k.toLowerCase())) return k.toLowerCase();
        if (GROUP.test(k)) return k;
        return null;
    }

    function stamp(at) {
        const n = Number(at);
        if (!isFinite(n) || n <= 0) return 0;
        return Math.floor(n);
    }

    function list(items) {
        return Array.isArray(items) ? items : [];
    }

    function add(items, raw, now) {
        const k = normalize(raw);
        if (!k) return items;
        const out = [{ k, at: stamp(now) }];
        for (const e of list(items)) {
            if (!e || e.k === k) continue;
            out.push({ k: e.k, at: e.at });
            if (out.length >= CONFIG.keep) break;
        }
        return out;
    }

    function remove(items, raw) {
        const k = normalize(raw);
        if (!k) return items;
        const src = list(items);
        const out = src.filter((e) => e && e.k !== k);
        return out.length === src.length ? items : out;
    }

    function pick(items, available, exclude) {
        const have = new Set();
        for (const a of list(available)) {
            const k = normalize(a);
            if (k) have.add(k);
        }
        const skip = normalize(exclude);
        const out = [];
        for (const e of list(items)) {
            if (!e || e.k === skip || !have.has(e.k)) continue;
            out.push(e.k);
            if (out.length >= CONFIG.show) break;
        }
        return out;
    }

    function decode(json) {
        let rec = null;
        try { rec = typeof json === 'string' ? JSON.parse(json) : null; } catch (_) { return []; }
        if (!rec || typeof rec !== 'object' || Array.isArray(rec) || rec.v !== CONFIG.version || !Array.isArray(rec.items)) return [];
        const out = [];
        const seen = new Set();
        for (const it of rec.items) {
            if (!it || typeof it !== 'object') continue;
            const k = normalize(it.k);
            if (!k || seen.has(k)) continue;
            seen.add(k);
            out.push({ k, at: stamp(it.at) });
            if (out.length >= CONFIG.keep) break;
        }
        return out;
    }

    function encode(items) {
        return JSON.stringify({ v: CONFIG.version, items: list(items).filter(Boolean).map((e) => ({ k: e.k, at: e.at })) });
    }

    G.NymForwardRecents = { CONFIG, KEYS, normalize, add, remove, pick, decode, encode };
})();
