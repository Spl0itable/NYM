(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const TYPE = 0x22;
    const DOMAIN = 'bitchat-invite-v1';
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const DECODE = (() => {
        const t = new Int16Array(128).fill(-1);
        for (let i = 0; i < ALPHABET.length; i++) t[ALPHABET.charCodeAt(i)] = i;
        t['+'.charCodeAt(0)] = 62;
        t['/'.charCodeAt(0)] = 63;
        return t;
    })();
    const FAVORITE_NOTICE = /^\[(UN)?FAVORITED\](:|$)/;

    const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    const fromHex = (h) => {
        const out = new Uint8Array(h.length >> 1);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
        return out;
    };

    function b64uEncode(bytes) {
        let out = '';
        let i = 0;
        for (; i + 2 < bytes.length; i += 3) {
            const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
            out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63] + ALPHABET[n & 63];
        }
        const rem = bytes.length - i;
        if (rem === 1) {
            const n = bytes[i] << 16;
            out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
        } else if (rem === 2) {
            const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
            out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + ALPHABET[(n >> 6) & 63];
        }
        return out;
    }

    function b64uDecode(str) {
        if (typeof str !== 'string') return null;
        const len = str.length;
        if (len % 4 === 1) return null;
        const vals = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
            const c = str.charCodeAt(i);
            const v = c < 128 ? DECODE[c] : -1;
            if (v < 0) return null;
            vals[i] = v;
        }
        const out = new Uint8Array(Math.floor(len * 3 / 4));
        let o = 0;
        for (let i = 0; i < len; i += 4) {
            const a = vals[i], b = vals[i + 1];
            const c = i + 2 < len ? vals[i + 2] : 0, d = i + 3 < len ? vals[i + 3] : 0;
            const n = (a << 18) | (b << 12) | (c << 6) | d;
            out[o++] = (n >> 16) & 255;
            if (i + 2 < len) out[o++] = (n >> 8) & 255;
            if (i + 3 < len) out[o++] = n & 255;
        }
        return out.subarray(0, o);
    }

    function digest(noisePublicKey, signingPublicKey) {
        const d = new TextEncoder().encode(DOMAIN);
        const pre = new Uint8Array(d.length + noisePublicKey.length + signingPublicKey.length);
        pre.set(d, 0);
        pre.set(noisePublicKey, d.length);
        pre.set(signingPublicKey, d.length + noisePublicKey.length);
        return G.NostrTools._sha256(pre);
    }

    function npubFor(pubkeyHex) {
        return G.NostrTools.nip19.npubEncode(String(pubkeyHex).toLowerCase());
    }

    function pubkeyFromNpub(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (/^[0-9a-f]{64}$/.test(s)) return s;
        if (!s.startsWith('npub1')) return null;
        try {
            const d = G.NostrTools.nip19.decode(s);
            if (!d || d.type !== 'npub') return null;
            const hex = typeof d.data === 'string' ? d.data : toHex(d.data);
            return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
        } catch (_) {
            return null;
        }
    }

    function build(pubkeyHex, noisePublicKey, signingPublicKey, signature) {
        return '[FAVORITED]:' + npubFor(pubkeyHex) + ':' + b64uEncode(noisePublicKey) + ':' + b64uEncode(signingPublicKey) + ':' + b64uEncode(signature);
    }

    function sign(secretKey, noisePublicKey, signingPublicKey) {
        if (!secretKey || !noisePublicKey || !signingPublicKey) return null;
        if (noisePublicKey.length !== 32 || signingPublicKey.length !== 32) return null;
        try {
            const T = G.NostrTools;
            const sk = typeof secretKey === 'string' ? fromHex(secretKey) : secretKey;
            const sig = T._schnorr.sign(digest(noisePublicKey, signingPublicKey), sk);
            return build(T.getPublicKey(sk), noisePublicKey, signingPublicKey, sig);
        } catch (_) {
            return null;
        }
    }

    function parse(text) {
        const s = String(text == null ? '' : text).trim();
        if (!s.startsWith('[FAVORITED]:')) return null;
        const parts = s.split(':');
        if (parts.length < 5) return null;
        const pubkey = pubkeyFromNpub(parts[1]);
        if (!pubkey) return null;
        if (/=/.test(parts[2]) || /=/.test(parts[3]) || /=/.test(parts[4])) return null;
        const noisePublicKey = b64uDecode(parts[2]);
        const signingPublicKey = b64uDecode(parts[3]);
        const signature = b64uDecode(parts[4]);
        if (!noisePublicKey || noisePublicKey.length !== 32) return null;
        if (!signingPublicKey || signingPublicKey.length !== 32) return null;
        if (!signature || signature.length !== 64) return null;
        try {
            if (!G.NostrTools._schnorr.verify(signature, digest(noisePublicKey, signingPublicKey), pubkey)) return null;
        } catch (_) {
            return null;
        }
        return { pubkey, npub: npubFor(pubkey), noisePublicKey, signingPublicKey, signature };
    }

    function isFavoriteNotice(text) {
        return FAVORITE_NOTICE.test(String(text == null ? '' : text).trim());
    }

    G.NymMeshRouteExchange = { TYPE, DOMAIN, b64uEncode, b64uDecode, digest, build, sign, parse, isFavoriteNotice, pubkeyFromNpub };
})();
