(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const NOISE_ENCRYPTED = 0x11;
    const MAX_ORIGINAL = 64 * 1024;
    const MAX_RATIO = 32;
    const INFLATE_STEP = 1024;
    const FAVORITE_RX = /^\[(UN)?FAVORITED\](:|$)/;
    const MAX_EXTENDED_CONTENT = 16000;
    const MEDIA_PREFIX = '[bitchat-media:v1:';
    const MEDIA_PLACEHOLDER = "[Bitchat photo or voice note. Nymchat can't open it.]";
    const UUID_RX = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;
    const MEDIA_MAX_BYTES = 2 * 1024 * 1024;
    const MEDIA_GCM_OVERHEAD = 28;
    const HEX64_RX = /^[0-9a-fA-F]{64}$/;
    const MEDIA_MIME_RX = /^(image\/(jpeg|jpg|png|webp|gif)|audio\/[a-z0-9.+-]{1,40})$/;
    const text = new TextDecoder('utf-8', { fatal: true });
    const utf8 = (bytes) => { try { return text.decode(bytes); } catch (_) { return null; } };

    function fromBase64Url(s) {
        let b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    function receiptId(body) {
        if (!body.length) return null;
        if (body[0] === 0x00 && body.length >= 2 && body.length === 2 + body[1]) {
            return utf8(body.subarray(2)) || null;
        }
        const raw = utf8(body);
        if (raw === null) return null;
        if (UUID_RX.test(raw)) return raw;
        return /^[\x21-\x7e]{1,128}$/.test(raw) ? raw : null;
    }

    function parsePm(body) {
        let pos = 0;
        let content = null;
        let messageId = null;
        const end = body.length;
        while (end - pos >= 2) {
            const field = body[pos++];
            if (field !== 0x00 && field !== 0x01 && field !== 0x02) return null;
            let len;
            if (field === 0x02) {
                if (end - pos < 2) return null;
                len = (body[pos] << 8) | body[pos + 1];
                pos += 2;
                if (len > MAX_EXTENDED_CONTENT) return null;
            } else {
                len = body[pos++];
            }
            if (end - pos < len) return null;
            const value = utf8(body.subarray(pos, pos + len));
            pos += len;
            if (value === null) return null;
            if (field === 0x00) {
                if (messageId !== null) return null;
                messageId = value;
            } else {
                if (content !== null) return null;
                content = value;
            }
        }
        if (content === null) return null;
        return { type: 0x01, content, messageId };
    }

    function parsePayload(payload) {
        if (!payload || !payload.length) return null;
        const type = payload[0];
        const body = payload.subarray(1);
        if (type === 0x02 || type === 0x03) return { type, content: null, messageId: receiptId(body) };
        if (type !== 0x01) return { type, content: null, messageId: null, body };
        return parsePm(body);
    }

    async function inflateExact(deflated, originalSize) {
        if (typeof DecompressionStream === 'undefined') return null;
        let w, r;
        try {
            const ds = new DecompressionStream('deflate-raw');
            w = ds.writable.getWriter();
            r = ds.readable.getReader();
        } catch (_) {
            return null;
        }
        const out = new Uint8Array(originalSize);
        let n = 0, bad = false;
        const reading = (async () => {
            for (;;) {
                const { done, value } = await r.read();
                if (done) return;
                if (n + value.length > originalSize) { bad = true; r.cancel().catch(() => {}); return; }
                out.set(value, n);
                n += value.length;
            }
        })().catch(() => { bad = true; });
        try {
            for (let i = 0; i < deflated.length && !bad; i += INFLATE_STEP) await w.write(deflated.subarray(i, i + INFLATE_STEP));
            if (!bad) await w.close();
        } catch (_) {
            bad = true;
        }
        if (bad) w.abort().catch(() => {});
        await reading;
        return !bad && n === originalSize ? out : null;
    }

    async function decode(content) {
        if (typeof content !== 'string' || !content.startsWith('bitchat1:')) return { type: 0x01, content, messageId: null };
        const MP = G.NymMeshProtocol;
        if (!MP || typeof MP.decodePacket !== 'function') return null;
        let bytes;
        try { bytes = fromBase64Url(content.slice(9)); } catch (_) { return null; }
        const packet = MP.decodePacket(bytes);
        if (!packet || packet.type !== NOISE_ENCRYPTED) return null;
        let payload = packet.payload;
        if (packet._compressed) {
            const { originalSize, bytes: deflated } = packet._compressed;
            if (!(originalSize > 0) || originalSize > MAX_ORIGINAL || originalSize > MAX_RATIO * deflated.length || deflated.length >= originalSize) return null;
            const inflated = await inflateExact(deflated, originalSize);
            if (!inflated) return null;
            payload = inflated;
        }
        return parsePayload(payload);
    }

    function isFavoriteControl(content) {
        return typeof content === 'string' && FAVORITE_RX.test(content.trim());
    }

    function isMediaMarker(content) {
        if (typeof content !== 'string') return false;
        const t = content.trim();
        return t.length > MEDIA_PREFIX.length && t.startsWith(MEDIA_PREFIX) && t.endsWith(']');
    }

    function mediaUrlOk(u) {
        if (typeof u !== 'string' || !u || u.length > 1024 || /[\s#<>"]/.test(u)) return false;
        let url;
        try { url = new URL(u); } catch (_) { return false; }
        if (url.protocol !== 'https:' || url.username || url.password) return false;
        const host = url.hostname.toLowerCase();
        if (!host || host.indexOf('.') < 0 || host.endsWith('.') || host.startsWith('[')) return false;
        if (/^[0-9.]+$/.test(host) || host === 'localhost' || /\.(local|localhost|internal|lan|home|arpa)$/.test(host)) return false;
        return true;
    }

    function parseMediaMarker(content) {
        if (!isMediaMarker(content)) return null;
        const t = content.trim();
        const payload = t.slice(MEDIA_PREFIX.length, -1);
        if (!payload || !/^[A-Za-z0-9_+/-]+$/.test(payload)) return null;
        let d;
        try {
            const json = utf8(fromBase64Url(payload));
            if (json === null) return null;
            d = JSON.parse(json);
        } catch (_) {
            return null;
        }
        if (!d || typeof d !== 'object' || d.v !== 1) return null;
        const { u, k, h, p, m, n, s } = d;
        if (typeof k !== 'string' || typeof h !== 'string' || typeof p !== 'string' || typeof m !== 'string' || typeof n !== 'string') return null;
        if (!Number.isInteger(s) || s <= 0 || s > MEDIA_MAX_BYTES) return null;
        if (!mediaUrlOk(u) || !HEX64_RX.test(h) || !HEX64_RX.test(p)) return null;
        let key;
        try { key = fromBase64Url(k); } catch (_) { return null; }
        if (key.length !== 32) return null;
        key.fill(0);
        const mime = m.trim().toLowerCase();
        if (!MEDIA_MIME_RX.test(mime)) return null;
        const kind = mime.startsWith('image/') ? 'photo' : 'voice';
        const keyB64 = k.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        return { url: u, key: keyB64, cipherHash: h.toLowerCase(), plainHash: p.toLowerCase(), mime, size: s, kind };
    }

    function mediaNoteFromMarker(content) {
        const d = parseMediaMarker(content);
        const MN = G.NymMediaNotes;
        if (!d || !MN || typeof MN.attachDescriptor !== 'function') return null;
        const out = MN.attachDescriptor(d.url, { kind: d.kind, mime: d.mime, size: d.size, bc: { key: d.key, cipherHash: d.cipherHash, plainHash: d.plainHash } });
        return out || null;
    }

    function toHex(buf) {
        return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function openMedia(ciphertext, bc, size) {
        const C = G.crypto && G.crypto.subtle;
        if (!C || !bc) throw new Error('unavailable');
        const ct = ciphertext instanceof Uint8Array ? ciphertext : new Uint8Array(ciphertext || 0);
        if (!(size > 0 && size <= MEDIA_MAX_BYTES) || ct.length !== size + MEDIA_GCM_OVERHEAD) throw new Error('size');
        if (toHex(await C.digest('SHA-256', ct)) !== String(bc.cipherHash).toLowerCase()) throw new Error('hash');
        const raw = fromBase64Url(bc.key);
        if (raw.length !== 32) throw new Error('key');
        let key;
        try {
            key = await C.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
        } finally {
            raw.fill(0);
        }
        const plain = new Uint8Array(await C.decrypt({ name: 'AES-GCM', iv: ct.subarray(0, 12) }, key, ct.subarray(12)));
        if (plain.length !== size) throw new Error('size');
        if (toHex(await C.digest('SHA-256', plain)) !== String(bc.plainHash).toLowerCase()) throw new Error('hash');
        return plain;
    }

    G.NymBitchatFrame = { decode, parsePayload, isFavoriteControl, isMediaMarker, parseMediaMarker, mediaNoteFromMarker, openMedia, MEDIA_MAX_BYTES, MEDIA_GCM_OVERHEAD, MEDIA_PLACEHOLDER };
})();
