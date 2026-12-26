(function () {
    const G = typeof globalThis !== 'undefined' ? globalThis : self;
    const P = () => G.NymMeshProtocol;
    const S = () => G.NymMeshSync;

    const CODEC_VERSION = 1;
    const MAX_ENCODED_BYTES = 48 * 1024;
    const MAX_TAGS = 400;
    const BAG_MAX_EVENTS = 1000;
    const BAG_MAX_BYTES = 3 * 1024 * 1024;
    const BAG_PER_RECIPIENT = 250;
    const BAG_PER_AUTHOR = 150;
    const HOLD_WRAP_MS = 72 * 60 * 60 * 1000;
    const HOLD_PUBLIC_MS = 24 * 60 * 60 * 1000;
    const WRAP_MAX_AGE_S = 6 * 24 * 60 * 60;
    const PUBLIC_MAX_AGE_S = 24 * 60 * 60;
    const FUTURE_SKEW_S = 15 * 60;
    const MIN_REMAINING_S = 10 * 60;
    const PART_SIZE = 250;
    const MAX_PARTS = 8;
    const REPLY_MAX_EVENTS = 64;
    const REPLY_MAX_BYTES = 64 * 1024;
    const LINK_BUCKET = { capacity: 200, perSecond: 2 };

    const KIND_WRAP = 1059;
    const CARRIED_KINDS = new Set([0, 5, 7, KIND_WRAP, 20000, 23333, 30078]);
    const APP_TOPICS = new Set(['nym-poll', 'nym-poll-vote', 'nym-pq', 'nym-vouches']);

    const CAP_EVENTS = 0x01, CAP_INTERNET = 0x02, CAP_COVER = 0x04, CAP_BOX = 0x08, CAP_CALLS = 0x10;

    const HEX64 = /^[0-9a-f]{64}$/;
    const enc = new TextEncoder();
    const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

    const toBase64 = (bytes) => {
        let s = '';
        for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        return btoa(s);
    };
    const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const fromBase64 = (text) => {
        let bin;
        try { bin = atob(text); } catch (_) { return null; }
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    };

    function packContent(content) {
        const colon = content.lastIndexOf(':', 15);
        const prefix = colon >= 0 && /^[\x21-\x7e]*$/.test(content.slice(0, colon + 1)) ? content.slice(0, colon + 1) : '';
        const body = content.slice(prefix.length);
        if (body.length >= 16 && /^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
            const raw = fromBase64(body);
            if (raw && toBase64(raw) === body) return { mode: 1, prefix, body: raw };
        }
        if (body.length >= 16 && /^[A-Za-z0-9_-]+$/.test(body)) {
            const raw = fromBase64(body.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((body.length + 3) % 4));
            if (raw && toBase64Url(raw) === body) return { mode: 2, prefix, body: raw };
        }
        return { mode: 0, prefix: '', body: enc.encode(content) };
    }

    function encodeEvent(ev) {
        if (!ev || !HEX64.test(ev.pubkey || '') || !/^[0-9a-f]{128}$/.test(ev.sig || '')) return null;
        if (!Number.isInteger(ev.kind) || ev.kind < 0 || ev.kind > 0xFFFF) return null;
        if (!Number.isInteger(ev.created_at) || ev.created_at < 0 || ev.created_at > 0xFFFFFFFF) return null;
        if (!Array.isArray(ev.tags) || ev.tags.length > MAX_TAGS || typeof ev.content !== 'string') return null;
        const out = [];
        let len = 0;
        const put = (b) => { out.push(b); len += b.length; };
        const varint = (n) => {
            const b = [];
            do { b.push((n & 0x7F) | (n > 0x7F ? 0x80 : 0)); n = Math.floor(n / 128); } while (n > 0);
            put(new Uint8Array(b));
        };
        const c = packContent(ev.content);
        put(new Uint8Array([CODEC_VERSION, c.mode, ev.kind >> 8, ev.kind & 255,
            (ev.created_at >>> 24) & 255, (ev.created_at >>> 16) & 255, (ev.created_at >>> 8) & 255, ev.created_at & 255]));
        put(P().fromHex(ev.pubkey));
        put(P().fromHex(ev.sig));
        varint(ev.tags.length);
        for (const tag of ev.tags) {
            if (!Array.isArray(tag)) return null;
            varint(tag.length);
            for (const item of tag) {
                if (typeof item !== 'string') return null;
                const hex = item.length >= 32 && item.length % 2 === 0 && /^[0-9a-f]+$/.test(item);
                const bytes = hex ? P().fromHex(item) : enc.encode(item);
                varint(bytes.length * 2 + (hex ? 1 : 0));
                put(bytes);
            }
        }
        if (c.mode) { const pre = enc.encode(c.prefix); put(new Uint8Array([pre.length])); put(pre); }
        varint(c.body.length);
        put(c.body);
        if (len > MAX_ENCODED_BYTES) return null;
        const bytes = new Uint8Array(len);
        let o = 0;
        for (const b of out) { bytes.set(b, o); o += b.length; }
        return bytes;
    }

    function decodeEvent(data) {
        if (!data || data.length < 106 || data.length > MAX_ENCODED_BYTES || data[0] !== CODEC_VERSION) return null;
        const mode = data[1];
        if (mode > 2) return null;
        let o = 2;
        const kind = (data[o] << 8) | data[o + 1]; o += 2;
        const createdAt = data[o] * 16777216 + (data[o + 1] << 16) + (data[o + 2] << 8) + data[o + 3]; o += 4;
        const pubkey = P().toHex(data.slice(o, o + 32)); o += 32;
        const sig = P().toHex(data.slice(o, o + 64)); o += 64;
        const varint = () => {
            let v = 0, m = 1;
            for (let i = 0; i < 4; i++) {
                if (o >= data.length) return -1;
                const b = data[o++];
                v += (b & 0x7F) * m;
                if (!(b & 0x80)) return v;
                m *= 128;
            }
            return -1;
        };
        const take = (n) => {
            if (n < 0 || o + n > data.length) return null;
            const v = data.slice(o, o + n);
            o += n;
            return v;
        };
        const text = (b) => { try { return strict.decode(b); } catch (_) { return null; } };
        const count = varint();
        if (count < 0 || count > MAX_TAGS) return null;
        const tags = [];
        for (let i = 0; i < count; i++) {
            const items = varint();
            if (items < 0 || items > 1000) return null;
            const tag = [];
            for (let j = 0; j < items; j++) {
                const head = varint();
                if (head < 0) return null;
                const bytes = take(Math.floor(head / 2));
                if (!bytes) return null;
                const s = head & 1 ? P().toHex(bytes) : text(bytes);
                if (s === null) return null;
                tag.push(s);
            }
            tags.push(tag);
        }
        let prefix = '';
        if (mode) {
            const pre = take(take(1)?.[0] ?? -1);
            if (!pre) return null;
            prefix = text(pre);
            if (prefix === null) return null;
        }
        const body = take(varint());
        if (!body || o !== data.length) return null;
        const content = mode === 1 ? prefix + toBase64(body) : mode === 2 ? prefix + toBase64Url(body) : text(body);
        if (content === null) return null;
        const ev = { pubkey, created_at: createdAt, kind, tags, content, sig };
        ev.id = G.NostrTools.getEventHash(ev);
        return ev;
    }

    const tagOf = (ev, name) => { const t = ev.tags.find((x) => x[0] === name); return t && typeof t[1] === 'string' ? t[1] : ''; };

    function refusal(ev, nowMs) {
        const now = Math.floor(nowMs / 1000);
        if (!CARRIED_KINDS.has(ev.kind)) return 'kind';
        if (ev.kind === 30078 && !APP_TOPICS.has(tagOf(ev, 't')) && !APP_TOPICS.has(tagOf(ev, 'd'))) return 'kind';
        if (ev.created_at > now + FUTURE_SKEW_S) return 'future';
        if (ev.kind === KIND_WRAP) {
            if (!HEX64.test(tagOf(ev, 'p'))) return 'recipient';
            if (ev.created_at < now - WRAP_MAX_AGE_S) return 'age';
        } else if (ev.kind !== 0 && ev.kind !== 30078 && ev.created_at < now - PUBLIC_MAX_AGE_S) return 'age';
        const exp = Number(tagOf(ev, 'expiration'));
        if (exp && exp < now + MIN_REMAINING_S) return 'expiring';
        return null;
    }

    const eventHash = (id) => BigInt('0x' + id.slice(0, 16)) & 0x7fffffffffffffffn;

    class EventBag {
        constructor(opts) {
            opts = opts || {};
            this.now = opts.now || (() => Date.now());
            this.maxEvents = opts.maxEvents || BAG_MAX_EVENTS;
            this.maxBytes = opts.maxBytes || BAG_MAX_BYTES;
            this.holdWrapMs = opts.holdWrapMs || HOLD_WRAP_MS;
            this.rows = new Map();
            this.bytes = 0;
            this.known = new Map();
            this.held = new Set();
        }

        get size() { return this.rows.size; }
        has(id) { return this.rows.has(id) || this.known.has(id); }
        get(id) { const r = this.rows.get(id); return r ? r.ev : null; }

        markKnown(id) {
            this.known.delete(id);
            this.known.set(id, this.now());
            while (this.known.size > 6000) this.known.delete(this.known.keys().next().value);
        }

        add(ev, opts) {
            opts = opts || {};
            if (this.rows.has(ev.id)) {
                if (opts.own) this.rows.get(ev.id).own = true;
                return false;
            }
            const now = this.now();
            if (refusal(ev, now)) return false;
            const bytes = opts.bytes || encodeEvent(ev);
            if (!bytes) return false;
            if (ev.kind === 0 || ev.kind === 30078) {
                const slot = ev.kind + ev.pubkey + tagOf(ev, 'd');
                for (const [id, r] of this.rows) {
                    if ((r.ev.kind === 0 || r.ev.kind === 30078) && r.ev.kind + r.ev.pubkey + tagOf(r.ev, 'd') === slot) {
                        if (r.ev.created_at >= ev.created_at) return false;
                        this.drop(id);
                    }
                }
            }
            this.rows.set(ev.id, { ev, bytes, at: opts.at || now, own: !!opts.own, group: ev.kind === KIND_WRAP ? 'p' + tagOf(ev, 'p') : 'a' + ev.pubkey });
            this.bytes += bytes.length;
            this._evict(ev);
            return this.rows.has(ev.id);
        }

        drop(id) {
            const r = this.rows.get(id);
            if (!r) return false;
            this.rows.delete(id);
            this.held.delete(id);
            this.bytes -= r.bytes.length;
            this.markKnown(id);
            return true;
        }

        _evict(ev) {
            const cap = ev.kind === KIND_WRAP ? BAG_PER_RECIPIENT : BAG_PER_AUTHOR;
            const group = this.rows.get(ev.id).group;
            const same = [...this.rows].filter(([, r]) => r.group === group && !r.own);
            for (const [id] of same.slice(0, Math.max(0, same.length - cap))) this.drop(id);
            if (this.rows.size <= this.maxEvents && this.bytes <= this.maxBytes) return;
            for (const own of [false, true]) {
                for (const [id, r] of [...this.rows]) {
                    if (this.rows.size <= this.maxEvents && this.bytes <= this.maxBytes) return;
                    if (r.own === own) this.drop(id);
                }
            }
        }

        prune() {
            const now = this.now();
            let changed = false;
            for (const [id, r] of [...this.rows]) {
                const hold = r.ev.kind === KIND_WRAP ? this.holdWrapMs : HOLD_PUBLIC_MS;
                const exp = Number(tagOf(r.ev, 'expiration'));
                if (now - r.at > hold || (exp && exp * 1000 <= now)) { this.drop(id); changed = true; }
            }
            for (const [id, at] of this.known) { if (now - at <= HOLD_WRAP_MS * 2) break; this.known.delete(id); }
            return changed;
        }

        parts() { return Math.min(MAX_PARTS, Math.max(1, Math.ceil(this.rows.size / PART_SIZE))); }

        requests() {
            const n = this.parts();
            const lists = Array.from({ length: n }, () => []);
            for (const id of this.rows.keys()) if (!this.held.has(id)) lists[parseInt(id.slice(62), 16) % n].push(eventHash(id));
            return lists.map((hashes, i) => {
                const f = S().buildFilter(hashes, S().GCS_MAX_BYTES, S().GCS_TARGET_FPR);
                const body = S().encodeRequestSync({ p: f.p, m: f.m, data: f.data });
                const out = new Uint8Array(3 + body.length);
                out.set([CODEC_VERSION, i, n]);
                out.set(body, 3);
                return out;
            });
        }

        missingFrom(payload, peerPubkey, wanted) {
            if (!payload || payload.length < 4 || payload[0] !== CODEC_VERSION) return [];
            const part = payload[1], n = payload[2];
            if (!n || n > MAX_PARTS || part >= n) return [];
            const req = S().decodeRequestSync(payload.slice(3));
            if (!req) return [];
            const sorted = S().decodeToSortedSet(req.p, req.m, req.data);
            const M = BigInt(Math.max(1, req.m));
            const rows = [...this.rows].filter(([id]) => !this.held.has(id) && (!wanted || wanted(id)) && parseInt(id.slice(62), 16) % n === part &&
                !S().containsBucket(sorted, S().mapHash(eventHash(id), M))).map(([, r]) => r);
            const forPeer = (r) => (peerPubkey && r.ev.kind === KIND_WRAP && tagOf(r.ev, 'p') === peerPubkey ? 1 : 0);
            rows.sort((a, b) => forPeer(b) - forPeer(a) || b.at - a.at);
            const out = [];
            let bytes = 0;
            for (const r of rows) {
                if (out.length >= REPLY_MAX_EVENTS) break;
                if (out.length && bytes + r.bytes.length > REPLY_MAX_BYTES) continue;
                bytes += r.bytes.length;
                out.push(r);
            }
            return out;
        }

        export() {
            return [...this.rows.values()].map((r) => ({ at: r.at, own: r.own, bytes: r.bytes }));
        }

        restore(rows) {
            for (const r of rows || []) {
                if (!r || !(r.bytes instanceof Uint8Array)) continue;
                const ev = decodeEvent(r.bytes);
                if (ev) this.add(ev, { bytes: r.bytes, at: Number(r.at) || this.now(), own: !!r.own });
            }
            this.prune();
        }

        clear() { this.held.clear(); this.rows.clear(); this.known.clear(); this.bytes = 0; }
    }

    class LinkGate {
        constructor(now) { this.now = now || (() => Date.now()); this.rows = new Map(); }
        allows(linkId) {
            const t = this.now();
            const r = this.rows.get(linkId) || { tokens: LINK_BUCKET.capacity, at: t };
            r.tokens = Math.min(LINK_BUCKET.capacity, r.tokens + ((t - r.at) / 1000) * LINK_BUCKET.perSecond);
            r.at = t;
            const ok = r.tokens >= 1;
            if (ok) r.tokens -= 1;
            this.rows.set(linkId, r);
            if (this.rows.size > 200) this.rows.delete(this.rows.keys().next().value);
            return ok;
        }
    }

    const PACK_MAGIC = enc.encode('NYMPACK1');
    const PACK_MAX_BYTES = 24 * 1024 * 1024;

    function encodePack(frames) {
        const parts = [PACK_MAGIC];
        let len = PACK_MAGIC.length;
        for (const f of frames) {
            if (!f || !f.length || len + f.length + 4 > PACK_MAX_BYTES) continue;
            parts.push(new Uint8Array([(f.length >>> 24) & 255, (f.length >>> 16) & 255, (f.length >>> 8) & 255, f.length & 255]), f);
            len += f.length + 4;
        }
        const out = new Uint8Array(len);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        return out;
    }

    function decodePack(bytes) {
        if (!bytes || bytes.length < 8 || bytes.length > PACK_MAX_BYTES) return null;
        for (let i = 0; i < 8; i++) if (bytes[i] !== PACK_MAGIC[i]) return null;
        const out = [];
        let o = 8;
        while (o + 4 <= bytes.length) {
            const len = bytes[o] * 16777216 + (bytes[o + 1] << 16) + (bytes[o + 2] << 8) + bytes[o + 3];
            o += 4;
            if (!len || o + len > bytes.length) return null;
            out.push(bytes.slice(o, o + len));
            o += len;
        }
        return o === bytes.length ? out : null;
    }

    G.NymMeshEvents = {
        CODEC_VERSION, CAP_EVENTS, CAP_INTERNET, CAP_COVER, CAP_BOX, CAP_CALLS, KIND_WRAP, CARRIED_KINDS, MAX_ENCODED_BYTES,
        encodeEvent, decodeEvent, refusal, eventHash, tagOf, EventBag, LinkGate,
        encodePack, decodePack, HOLD_WRAP_MS, HOLD_PUBLIC_MS,
    };
})();
