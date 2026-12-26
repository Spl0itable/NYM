(function () {
    const G = typeof globalThis !== 'undefined' ? globalThis : self;
    const P = () => G.NymMeshProtocol;
    const C = () => G.NymMeshCrypto;

    const KIND_POST = 0x01, KIND_TOMBSTONE = 0x02;
    const FLAG_URGENT = 0x01;
    const ID_LENGTH = 16;
    const CONTENT_MAX_BYTES = 512;
    const NICKNAME_MAX_BYTES = 64;
    const GEOHASH_MAX = 12;
    const MAX_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
    const CLOCK_SKEW_MS = 60 * 60 * 1000;
    const MAX_POSTS = 200, MAX_PER_AUTHOR = 5;
    const MAX_ORPHANS = 100, MAX_ORPHANS_PER_AUTHOR = 5;
    const POST_CONTEXT = 'bitchat-board-v1';
    const TOMBSTONE_CONTEXT = 'bitchat-board-del-v1';
    const LIFETIMES_MS = [3600000, 6 * 3600000, 24 * 3600000, MAX_LIFETIME_MS];

    const enc = new TextEncoder();
    const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

    function u64(n) {
        const out = new Uint8Array(8);
        let v = BigInt(n);
        for (let i = 7; i >= 0; i--) { out[i] = Number(v & 0xFFn); v >>= 8n; }
        return out;
    }

    function readU64(bytes) {
        if (bytes.length > 8) return null;
        let v = 0n;
        for (const b of bytes) v = (v << 8n) | BigInt(b);
        return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(v);
    }

    function join(parts) {
        let len = 0;
        for (const p of parts) len += p.length;
        const out = new Uint8Array(len);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        return out;
    }

    const context = (s) => { const b = enc.encode(s); return [new Uint8Array([b.length]), b]; };
    const prefixed = (b) => [new Uint8Array([(b.length >> 8) & 255, b.length & 255]), b];

    function clipUtf8(text, max) {
        const bytes = enc.encode(String(text || ''));
        if (bytes.length <= max) return String(text || '');
        let end = max;
        while (end > 0 && (bytes[end] & 0xC0) === 0x80) end--;
        return new TextDecoder().decode(bytes.subarray(0, end));
    }

    function postSigningBytes(n) {
        return join([
            ...context(POST_CONTEXT), n.id,
            ...prefixed(enc.encode(n.geohash)), ...prefixed(enc.encode(n.content)),
            n.authorKey, ...prefixed(enc.encode(n.nickname)),
            u64(n.createdAt), u64(n.expiresAt), new Uint8Array([n.flags]),
        ]);
    }

    function tombstoneSigningBytes(n) {
        return join([...context(TOMBSTONE_CONTEXT), n.id, u64(n.deletedAt)]);
    }

    function encodeNotice(n) {
        const parts = [];
        const tlv = (t, v) => parts.push(new Uint8Array([t, (v.length >> 8) & 255, v.length & 255]), v);
        if (n.kind === KIND_TOMBSTONE) {
            tlv(0x01, new Uint8Array([KIND_TOMBSTONE]));
            tlv(0x02, n.id);
            tlv(0x05, n.authorKey);
            tlv(0x0B, u64(n.deletedAt));
            tlv(0x0A, n.signature);
            return join(parts);
        }
        tlv(0x01, new Uint8Array([KIND_POST]));
        tlv(0x02, n.id);
        tlv(0x03, enc.encode(n.geohash));
        tlv(0x04, enc.encode(n.content));
        tlv(0x05, n.authorKey);
        tlv(0x06, enc.encode(n.nickname));
        tlv(0x07, u64(n.createdAt));
        tlv(0x08, u64(n.expiresAt));
        tlv(0x09, new Uint8Array([n.flags]));
        tlv(0x0A, n.signature);
        return join(parts);
    }

    function decodeNotice(data) {
        const n = {};
        let off = 0;
        const text = (v) => { try { return strict.decode(v); } catch (_) { return null; } };
        while (off + 3 <= data.length) {
            const t = data[off];
            const len = (data[off + 1] << 8) | data[off + 2];
            off += 3;
            if (off + len > data.length) return null;
            const v = data.slice(off, off + len);
            off += len;
            if (t === 0x01) { if (len !== 1) return null; n.kind = v[0]; }
            else if (t === 0x02) { if (len !== ID_LENGTH) return null; n.id = v; }
            else if (t === 0x03) { if (len > GEOHASH_MAX) return null; n.geohash = text(v); }
            else if (t === 0x04) { if (len > CONTENT_MAX_BYTES || !len) return null; n.content = text(v); }
            else if (t === 0x05) { if (len !== 32) return null; n.authorKey = v; }
            else if (t === 0x06) { if (len > NICKNAME_MAX_BYTES) return null; n.nickname = text(v); }
            else if (t === 0x07) n.createdAt = readU64(v);
            else if (t === 0x08) n.expiresAt = readU64(v);
            else if (t === 0x09) { if (len !== 1) return null; n.flags = v[0]; }
            else if (t === 0x0A) { if (len !== 64) return null; n.signature = v; }
            else if (t === 0x0B) n.deletedAt = readU64(v);
        }
        if (!n.id || !n.authorKey || !n.signature) return null;
        if (n.kind === KIND_TOMBSTONE) {
            if (!Number.isFinite(n.deletedAt)) return null;
            return { kind: KIND_TOMBSTONE, id: n.id, authorKey: n.authorKey, deletedAt: n.deletedAt, signature: n.signature };
        }
        if (n.kind !== KIND_POST) return null;
        if (typeof n.geohash !== 'string' || typeof n.content !== 'string' || typeof n.nickname !== 'string') return null;
        if (!Number.isFinite(n.createdAt) || !Number.isFinite(n.expiresAt) || n.flags === undefined) return null;
        if (!/^[0-9b-hjkmnp-z]*$/.test(n.geohash)) return null;
        if (n.expiresAt <= n.createdAt || n.expiresAt - n.createdAt > MAX_LIFETIME_MS) return null;
        return {
            kind: KIND_POST, id: n.id, geohash: n.geohash, content: n.content, authorKey: n.authorKey,
            nickname: n.nickname, createdAt: n.createdAt, expiresAt: n.expiresAt, flags: n.flags, signature: n.signature,
        };
    }

    const isUrgent = (n) => !!n && n.kind === KIND_POST && (n.flags & FLAG_URGENT) !== 0;

    async function makePost(identity, o) {
        const now = o.now || Date.now();
        const n = {
            kind: KIND_POST,
            id: o.id || crypto.getRandomValues(new Uint8Array(ID_LENGTH)),
            geohash: String(o.geohash || ''),
            content: clipUtf8(String(o.content || '').replace(/^\uFEFF+/, '').trim(), CONTENT_MAX_BYTES),
            authorKey: identity.signPublic,
            nickname: clipUtf8(o.nickname || '', NICKNAME_MAX_BYTES),
            createdAt: now,
            expiresAt: now + Math.min(Math.max(60000, o.lifetimeMs || LIFETIMES_MS[2]), MAX_LIFETIME_MS),
            flags: o.urgent ? FLAG_URGENT : 0,
        };
        if (!n.content) return null;
        n.signature = await identity.sign(postSigningBytes(n));
        return n;
    }

    async function makeTombstone(identity, id, now) {
        const n = { kind: KIND_TOMBSTONE, id, authorKey: identity.signPublic, deletedAt: now || Date.now() };
        n.signature = await identity.sign(tombstoneSigningBytes(n));
        return n;
    }

    function verifyNotice(n) {
        const bytes = n.kind === KIND_TOMBSTONE ? tombstoneSigningBytes(n) : postSigningBytes(n);
        return C().ed25519Verify(n.authorKey, n.signature, bytes);
    }

    class NoticeStore {
        constructor(opts) {
            opts = opts || {};
            this.now = opts.now || (() => Date.now());
            this.verify = opts.verify || verifyNotice;
            this.posts = new Map();
            this.tombstones = new Map();
        }

        _tombKey(n) { return P().toHex(n.id) + P().toHex(n.authorKey); }

        async ingest(notice, packet) {
            if (!notice) return 'rejected';
            const now = this.now();
            this.prune();
            const key = P().toHex(notice.id);
            if (notice.kind === KIND_TOMBSTONE) {
                if (this.tombstones.has(this._tombKey(notice))) return 'duplicate';
                const held = this.posts.get(key);
                if (held && P().toHex(held.notice.authorKey) !== P().toHex(notice.authorKey)) return 'rejected';
                const cap = Math.min(notice.deletedAt + MAX_LIFETIME_MS, now + MAX_LIFETIME_MS + CLOCK_SKEW_MS);
                const until = held ? held.notice.expiresAt : cap;
                if (until <= now) return 'rejected';
                if (!(await this.verify(notice))) return 'rejected';
                this.posts.delete(key);
                this.tombstones.set(this._tombKey(notice), { notice, packet, until, orphan: !held });
                if (!held) this._capOrphans(P().toHex(notice.authorKey));
                return 'accepted';
            }
            if (this.posts.has(key)) return 'duplicate';
            if (notice.expiresAt <= now) return 'rejected';
            if (notice.createdAt > now + CLOCK_SKEW_MS || notice.expiresAt > now + MAX_LIFETIME_MS + CLOCK_SKEW_MS) return 'rejected';
            if (this.tombstones.has(this._tombKey(notice))) return 'rejected';
            if (!(await this.verify(notice))) return 'rejected';
            this.posts.set(key, { notice, packet });
            const author = P().toHex(notice.authorKey);
            this._evict([...this.posts].filter(([, v]) => P().toHex(v.notice.authorKey) === author), MAX_PER_AUTHOR);
            this._evict([...this.posts], MAX_POSTS);
            return 'accepted';
        }

        _evict(rows, keep) {
            if (rows.length <= keep) return;
            rows.sort((a, b) => a[1].notice.createdAt - b[1].notice.createdAt);
            for (const [k] of rows.slice(0, rows.length - keep)) this.posts.delete(k);
        }

        _capOrphans(author) {
            const mine = [...this.tombstones].filter(([, v]) => v.orphan && P().toHex(v.notice.authorKey) === author);
            for (const [k] of mine.slice(0, Math.max(0, mine.length - MAX_ORPHANS_PER_AUTHOR))) this.tombstones.delete(k);
            const all = [...this.tombstones].filter(([, v]) => v.orphan);
            for (const [k] of all.slice(0, Math.max(0, all.length - MAX_ORPHANS))) this.tombstones.delete(k);
        }

        prune() {
            const now = this.now();
            let changed = false;
            for (const [k, v] of [...this.posts]) if (v.notice.expiresAt <= now) { this.posts.delete(k); changed = true; }
            for (const [k, v] of [...this.tombstones]) if (v.until <= now) { this.tombstones.delete(k); changed = true; }
            return changed;
        }

        get list() {
            const now = this.now();
            return [...this.posts.values()].map((v) => v.notice).filter((n) => n.expiresAt > now)
                .sort((a, b) => (isUrgent(b) ? 1 : 0) - (isUrgent(a) ? 1 : 0) || b.createdAt - a.createdAt);
        }

        get packets() {
            return [...this.posts.values(), ...this.tombstones.values()].map((v) => v.packet).filter(Boolean);
        }

        clear() { this.posts.clear(); this.tombstones.clear(); }
    }

    const SOS_MARK = '\u{1F198}';

    function sosText(message, geoUri) {
        const words = String(message || '').replace(/\s+/g, ' ').trim();
        const tail = geoUri ? ' ' + geoUri : '';
        return SOS_MARK + ' ' + clipUtf8(words || 'SOS', CONTENT_MAX_BYTES - 5 - enc.encode(tail).length) + tail;
    }

    function parseSos(content) {
        const s = String(content || '');
        if (!s.startsWith(SOS_MARK)) return null;
        const geo = noticePlace(s);
        return { text: noticeWords(s.slice(SOS_MARK.length)), place: geo };
    }

    const GEO_RE = /(?:^|\s)geo:(-?\d{1,2}(?:\.\d{1,7})?),(-?\d{1,3}(?:\.\d{1,7})?)((?:;[a-z]{1,10}=[A-Za-z0-9._-]{1,24})*)/;

    function noticePlace(content) {
        const m = GEO_RE.exec(String(content || ''));
        if (!m) return null;
        const lat = Number(m[1]), lon = Number(m[2]);
        if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
        const u = /;u=(\d+(?:\.\d+)?)/.exec(m[3] || '');
        return { lat, lon, accuracy: u ? Number(u[1]) : null };
    }

    const noticeWords = (content) => String(content || '').replace(GEO_RE, '').trim();

    function distanceMeters(a, b) {
        const rad = Math.PI / 180;
        const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
        return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    function bearingDegrees(a, b) {
        const rad = Math.PI / 180;
        const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
        const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) -
            Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
        return (Math.atan2(y, x) / rad + 360) % 360;
    }

    G.NymMeshNotices = {
        KIND_POST, KIND_TOMBSTONE, FLAG_URGENT, CONTENT_MAX_BYTES, NICKNAME_MAX_BYTES, MAX_LIFETIME_MS, LIFETIMES_MS,
        MAX_POSTS, MAX_PER_AUTHOR,
        encodeNotice, decodeNotice, postSigningBytes, tombstoneSigningBytes, verifyNotice, isUrgent,
        makePost, makeTombstone, NoticeStore, clipUtf8,
        SOS_MARK, sosText, parseSos, noticePlace, noticeWords, distanceMeters, bearingDegrees,
    };
})();
