(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const CONFIG = Object.freeze({
        keep: 100,
        version: 1,
    });

    const KEYS = Object.freeze({
        state: 'nym_viewed_chats:',
    });

    const STRINGS = Object.freeze({
        title: 'Recently viewed',
        empty: 'Nothing viewed yet',
        emptyHint: 'Channels, private messages and groups you open show up here, so you can find your way back to them.',
        off: 'Viewed chats are not being remembered',
        offHint: 'Turn on “Remember searches and viewed chats” in Settings to keep a list here.',
        foot: 'This list stays on this device and is never sent anywhere.',
        channel: 'Public channel',
        dm: 'Private message',
        group: 'Group',
        remove: 'Remove {chat} from recently viewed',
        removed: 'Removed from recently viewed',
        clear: 'Clear recently viewed',
        cleared: 'Recently viewed cleared',
        close: 'Close',
    });

    const CHANNEL = /^#[^\s#]{1,64}$/;
    const PM = /^pm-[0-9a-f]{64}$/;
    const GROUP = /^group-[^\s]{1,128}$/;

    function normalize(raw) {
        if (typeof raw !== 'string') return null;
        const k = raw.trim();
        if (GROUP.test(k)) return k;
        const low = k.toLowerCase();
        return CHANNEL.test(low) || PM.test(low) ? low : null;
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

    function pick(items, current, hidden) {
        const skip = normalize(current);
        const not = new Set();
        for (const h of list(hidden)) {
            const k = normalize(h);
            if (k) not.add(k);
        }
        return list(items).filter((e) => e && e.k !== skip && !not.has(e.k));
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

    G.NymViewedChats = { CONFIG, KEYS, STRINGS, normalize, add, remove, pick, decode, encode };
})();
