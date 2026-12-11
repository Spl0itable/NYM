(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const LIMITS = Object.freeze({
        knownMax: 5000,
        pendingMax: 2000,
        pendingTtlSec: 7 * 24 * 60 * 60,
        knownTtlSec: 90 * 24 * 60 * 60
    });

    function whole(v, d) {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : d;
    }

    function stamp(v) {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }

    const MARK = /^[1-9][0-9]{0,15}$/;
    const POW_FLOOR = 16;

    function clientMark(tags) {
        if (!Array.isArray(tags)) return false;
        for (const t of tags) {
            if (Array.isArray(t) && t[0] === 'ms' && typeof t[1] === 'string' && MARK.test(t[1])) return true;
        }
        return false;
    }

    function nymchatSender(tags, verified, powBits) {
        return verified === true || (clientMark(tags) && Number(powBits) >= POW_FLOOR);
    }

    function create(limits) {
        const lim = {};
        for (const k of Object.keys(LIMITS)) lim[k] = whole(limits && limits[k], LIMITS[k]);
        const known = new Map();
        const pending = new Map();
        const cap = (map, max) => {
            while (map.size > max) map.delete(map.keys().next().value);
        };
        const remember = (pk, at) => {
            const prev = known.get(pk) || 0;
            known.delete(pk);
            known.set(pk, Math.max(prev, at));
            cap(known, lim.knownMax);
        };
        const gate = {
            limits: Object.freeze(Object.assign({}, lim)),

            isKnown(pk) {
                return typeof pk === 'string' && known.has(pk);
            },

            isPending(pk) {
                return typeof pk === 'string' && pending.has(pk);
            },

            note(pk, id, at) {
                if (typeof pk !== 'string' || !pk || typeof id !== 'string' || !id) return 'skip';
                const t = stamp(at);
                if (known.has(pk)) {
                    remember(pk, t);
                    return 'known';
                }
                const p = pending.get(pk);
                if (p && p.id === id) return 'first';
                if (p) {
                    pending.delete(pk);
                    remember(pk, Math.max(p.at, t));
                    return 'promoted';
                }
                pending.set(pk, { id, at: t });
                cap(pending, lim.pendingMax);
                return 'first';
            },

            admit(pk, id, at, nymchat) {
                if (nymchat !== true) return gate.note(pk, id, at);
                if (typeof pk !== 'string' || !pk || typeof id !== 'string' || !id) return 'skip';
                const t = stamp(at);
                if (known.has(pk)) {
                    remember(pk, t);
                    return 'known';
                }
                const p = pending.get(pk);
                pending.delete(pk);
                remember(pk, p ? Math.max(p.at, t) : t);
                return p ? 'promoted' : 'nymchat';
            },

            seed(pks, at) {
                const t = stamp(at);
                let added = 0;
                for (const pk of pks || []) {
                    if (typeof pk !== 'string' || !pk || known.has(pk)) continue;
                    pending.delete(pk);
                    remember(pk, t);
                    added++;
                }
                return added;
            },

            prune(now) {
                const t = stamp(now);
                if (!t) return 0;
                let gone = 0;
                for (const [pk, at] of Array.from(known)) {
                    if (at < t - lim.knownTtlSec) { known.delete(pk); gone++; }
                }
                for (const [pk, p] of Array.from(pending)) {
                    if (p.at < t - lim.pendingTtlSec) { pending.delete(pk); gone++; }
                }
                return gone;
            },

            knownKeys() {
                return Array.from(known.keys());
            },

            pendingKeys() {
                return Array.from(pending.keys());
            },

            size() {
                return { known: known.size, pending: pending.size };
            },

            toJSON() {
                return {
                    v: 1,
                    known: Array.from(known, ([pk, at]) => [pk, at]),
                    pending: Array.from(pending, ([pk, p]) => [pk, p.id, p.at])
                };
            },

            load(data) {
                if (!data || typeof data !== 'object') return;
                for (const e of Array.isArray(data.known) ? data.known : []) {
                    if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[0] || typeof e[1] !== 'number') continue;
                    if (!known.has(e[0])) {
                        pending.delete(e[0]);
                        remember(e[0], stamp(e[1]));
                    }
                }
                for (const e of Array.isArray(data.pending) ? data.pending : []) {
                    if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'string' || typeof e[2] !== 'number') continue;
                    gate.note(e[0], e[1], e[2]);
                }
            }
        };
        return gate;
    }

    G.NymFirstMsg = Object.freeze({ LIMITS, POW_FLOOR, create, clientMark, nymchatSender });
})();
