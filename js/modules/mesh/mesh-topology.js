(function () {
    const G = typeof globalThis !== 'undefined' ? globalThis : self;

    const FRESH_MS = 60 * 1000;
    const MAP_MS = 3 * 60 * 1000;
    const MAX_NODES = 512;
    const MAX_NEIGHBORS = 10;
    const MAX_ROUTE_HOPS = 4;
    const DENSE_DEGREE = 6;

    class MeshTopology {
        constructor(opts) {
            opts = opts || {};
            this.now = opts.now || (() => Date.now());
            this.claims = new Map();
            this.routable = new Map();
        }

        update(peerID, neighbors) {
            if (!peerID) return;
            this.claims.delete(peerID);
            this.claims.set(peerID, { to: new Set((neighbors || []).filter((n) => n && n !== peerID)), at: this.now() });
            if (this.claims.size > MAX_NODES) this.prune();
            while (this.claims.size > MAX_NODES) this.claims.delete(this.claims.keys().next().value);
        }

        noteRoutable(peerID, on) {
            if (on) this.routable.set(peerID, this.now());
            else this.routable.delete(peerID);
        }

        forget(peerID) { this.claims.delete(peerID); this.routable.delete(peerID); }
        clear() { this.claims.clear(); this.routable.clear(); }

        prune() {
            const cutoff = this.now() - MAP_MS;
            for (const [k, v] of [...this.claims]) if (v.at < cutoff) this.claims.delete(k);
            for (const [k, at] of [...this.routable]) if (at < cutoff) this.routable.delete(k);
        }

        _neighbors(id, maxAge, mutual) {
            const row = this.claims.get(id);
            const cutoff = this.now() - maxAge;
            if (!row || row.at < cutoff) return [];
            const out = [];
            for (const n of row.to) {
                const back = this.claims.get(n);
                const confirmed = !!back && back.at >= cutoff && back.to.has(id);
                if (confirmed || !mutual) out.push(n);
            }
            return out;
        }

        path(from, to, opts) {
            opts = opts || {};
            const maxAge = opts.maxAge || MAP_MS;
            const mutual = !!opts.mutual;
            if (from === to) return [];
            const parent = new Map([[from, null]]);
            let frontier = [from];
            for (let depth = 0; frontier.length && depth <= (opts.maxHops === undefined ? 16 : opts.maxHops); depth++) {
                const next = [];
                for (const id of frontier) {
                    for (const n of this._neighbors(id, maxAge, mutual)) {
                        if (parent.has(n)) continue;
                        if (opts.routableOnly && !this.routable.has(n)) continue;
                        parent.set(n, id);
                        if (n === to) {
                            const hops = [];
                            for (let at = parent.get(to); at && at !== from; at = parent.get(at)) hops.unshift(at);
                            return hops;
                        }
                        next.push(n);
                    }
                }
                frontier = next;
            }
            return null;
        }

        route(from, to, relays) {
            const most = relays === undefined ? MAX_ROUTE_HOPS : Math.min(relays, MAX_ROUTE_HOPS);
            const hops = this.path(from, to, { maxAge: FRESH_MS, mutual: true, routableOnly: true, maxHops: most });
            return hops && hops.length && hops.length <= most ? hops : null;
        }

        hops(from, to) {
            const p = this.path(from, to);
            return p ? p.length + 1 : null;
        }

        edges() {
            const cutoff = this.now() - MAP_MS;
            const out = new Map();
            for (const [a, row] of this.claims) {
                if (row.at < cutoff) continue;
                for (const b of row.to) {
                    const key = a < b ? a + '|' + b : b + '|' + a;
                    const back = this.claims.get(b);
                    out.set(key, { a: a < b ? a : b, b: a < b ? b : a, mutual: !!back && back.at >= cutoff && back.to.has(a) });
                }
            }
            return [...out.values()];
        }
    }

    const span = (lo, hi, rand) => lo + Math.floor((rand || Math.random)() * (hi - lo + 1));

    function relayPlan(o) {
        const ttl = Math.min(o.ttl, 7);
        if (ttl <= 1) return null;
        const degree = o.degree || 0;
        const dense = degree >= DENSE_DEGREE;
        if (o.handshake) return { ttl: ttl - 1, delay: span(10, 35, o.rand) };
        if (o.directed) return { ttl: ttl - 1, delay: span(20, 60, o.rand) };
        if (o.fragment) return { ttl: Math.min(ttl - 1, dense ? 5 : 7), delay: span(8, 25, o.rand) };
        const full = degree <= 2 || o.priority;
        const cap = dense && !o.priority ? 5 : (full ? 7 : 6);
        const window = degree <= 2 ? [10, 40] : degree <= 5 ? [60, 150] : degree <= 9 ? [80, 180] : [100, 220];
        return { ttl: Math.min(ttl - 1, cap), delay: span(window[0], window[1], o.rand) };
    }

    function layoutMap(selfID, ids, edges, size) {
        const adj = new Map();
        const link = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
        for (const e of edges) { link(e.a, e.b); link(e.b, e.a); }
        const depth = new Map([[selfID, 0]]);
        const kids = new Map();
        const order = [selfID];
        const adopt = (parent, id, d) => { depth.set(id, d); if (!kids.has(parent)) kids.set(parent, []); kids.get(parent).push(id); order.push(id); };
        for (let i = 0; i < order.length; i++) {
            for (const n of [...(adj.get(order[i]) || [])].sort()) if (!depth.has(n)) adopt(order[i], n, depth.get(order[i]) + 1);
        }
        const deepest = Math.max(1, ...depth.values());
        for (const id of [...new Set(ids)].sort()) if (!depth.has(id)) adopt(selfID, id, deepest + (deepest < 2 ? 1 : 0));
        const leaves = new Map();
        for (const id of [...order].reverse()) leaves.set(id, Math.max(1, (kids.get(id) || []).reduce((n, k) => n + leaves.get(k), 0)));
        const from = new Map([[selfID, (kids.get(selfID) || []).length === 1 ? 0 : -Math.PI / 2]]);
        const span = new Map([[selfID, 2 * Math.PI]]);
        for (const id of order) {
            let at = from.get(id);
            for (const k of kids.get(id) || []) {
                span.set(k, (span.get(id) * leaves.get(k)) / leaves.get(id));
                from.set(k, at);
                at += span.get(k);
            }
        }
        const raw = order.map((id) => { const a = from.get(id) + span.get(id) / 2; return { id, hops: depth.get(id), x: Math.cos(a) * depth.get(id), y: Math.sin(a) * depth.get(id) }; });
        const xs = raw.map((p) => p.x), ys = raw.map((p) => p.y);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const k = Math.min((size - 72) / Math.max(1, x1 - x0, y1 - y0), size * 0.36);
        const out = raw.map((p) => ({ id: p.id, hops: p.hops, x: size / 2 + (p.x - (x0 + x1) / 2) * k, y: size / 2 + (p.y - (y0 + y1) / 2) * k }));
        return out;
    }

    G.NymMeshTopology = { MeshTopology, relayPlan, layoutMap, MAX_NEIGHBORS, MAX_ROUTE_HOPS, FRESH_MS, MAP_MS, DENSE_DEGREE };
})();
