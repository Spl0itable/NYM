(function () {
    'use strict';
    const G = globalThis;

    const T_NICK = 0x01, T_SAME = 0x03;
    const KINDS = {
        avatar: { flag: 0x01, tag: 0x10, mime: 0x11, max: 200, sizes: [[160, 160], [96, 96]], quality: 0.82 },
        banner: { flag: 0x02, tag: 0x20, mime: 0x21, max: 40, sizes: [[640, 214], [480, 160]], quality: 0.72 },
    };
    const MAX_BYTES = 48 * 1024;
    const MAX_DIM = 2048;
    const RETRY_MS = 60 * 1000;
    const REFRESH_MS = 30 * 60 * 1000;
    const TRIES = 3;
    const HASH_BYTES = 8;

    function imageInfo(b) {
        if (!(b instanceof Uint8Array) || b.length < 24 || b.length > MAX_BYTES) return null;
        const be = (o) => (b[o] << 8) | b[o + 1];
        const le = (o) => b[o] | (b[o + 1] << 8);
        const is = (o, s) => { for (let i = 0; i < s.length; i++) if (b[o + i] !== s.charCodeAt(i)) return false; return true; };
        let out = null;
        if (b[0] === 0x89 && is(1, 'PNG') && is(12, 'IHDR')) {
            out = { mime: 'image/png', w: be(16) * 65536 + be(18), h: be(20) * 65536 + be(22) };
        } else if (b[0] === 0xFF && b[1] === 0xD8) {
            for (let o = 2; o + 9 < b.length;) {
                if (b[o] !== 0xFF) return null;
                const m = b[o + 1];
                if (m === 0xFF) { o++; continue; }
                if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) { out = { mime: 'image/jpeg', w: be(o + 7), h: be(o + 5) }; break; }
                o += 2 + be(o + 2);
            }
        } else if (is(0, 'RIFF') && is(8, 'WEBP') && b.length >= 30) {
            if (is(12, 'VP8 ')) out = { mime: 'image/webp', w: le(26) & 0x3FFF, h: le(28) & 0x3FFF };
            else if (is(12, 'VP8L')) out = { mime: 'image/webp', w: 1 + (le(21) & 0x3FFF), h: 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0F) << 10)) };
            else if (is(12, 'VP8X')) out = { mime: 'image/webp', w: 1 + le(24) + b[26] * 65536, h: 1 + le(27) + b[29] * 65536 };
        }
        return out && out.w > 0 && out.h > 0 && out.w <= MAX_DIM && out.h <= MAX_DIM ? out : null;
    }

    function encodeProfile(nickname, kind, face) {
        const utf = new TextEncoder();
        const rows = [[T_NICK, utf.encode(nickname || 'nym').slice(0, 255)]];
        rows.push(face ? [KINDS[kind].tag, face.bytes] : [T_SAME, new Uint8Array([KINDS[kind].flag])]);
        if (face && face.mime) rows.push([KINDS[kind].mime, utf.encode(face.mime)]);
        const out = new Uint8Array(rows.reduce((n, r) => n + 3 + r[1].length, 0));
        let o = 0;
        for (const [t, v] of rows) {
            out[o] = t;
            out[o + 1] = v.length >> 8;
            out[o + 2] = v.length & 0xFF;
            out.set(v, o + 3);
            o += 3 + v.length;
        }
        return out;
    }

    function decodeProfile(data) {
        const out = { nickname: null, avatar: null, banner: null, same: null };
        let o = 0;
        while (o + 3 <= data.length) {
            const len = (data[o + 1] << 8) | data[o + 2];
            const v = data.slice(o + 3, o + 3 + len);
            if (v.length !== len) return null;
            if (data[o] === T_NICK) out.nickname = new TextDecoder().decode(v);
            for (const k of Object.keys(KINDS)) {
                if (data[o] === KINDS[k].tag) out[k] = v;
                if (data[o] === T_SAME && v[0] === KINDS[k].flag) out.same = k;
            }
            o += 3 + len;
        }
        return out.nickname === null ? null : out;
    }

    const encodeRequest = (kind, have) => {
        const out = new Uint8Array(1 + (have ? HASH_BYTES : 0));
        out[0] = KINDS[kind].flag;
        if (have) out.set(have.slice(0, HASH_BYTES), 1);
        return out;
    };
    const decodeRequest = (data) => {
        const flags = data.length ? data[0] : KINDS.avatar.flag;
        return {
            kind: flags & KINDS.avatar.flag ? 'avatar' : flags & KINDS.banner.flag ? 'banner' : null,
            have: data.length >= 1 + HASH_BYTES ? data.slice(1, 1 + HASH_BYTES) : null,
        };
    };
    const hash = async (bytes) => new Uint8Array(await G.crypto.subtle.digest('SHA-256', bytes)).slice(0, HASH_BYTES);

    G.NymMeshFaces = { KINDS, MAX_BYTES, RETRY_MS, REFRESH_MS, TRIES, imageInfo, encodeProfile, decodeProfile, encodeRequest, decodeRequest, hash };

    if (typeof NYM === 'undefined') return;

    const toBytes = (canvas, type, q) => new Promise((resolve) => canvas.toBlob(async (b) => {
        resolve(b && b.type === type ? new Uint8Array(await b.arrayBuffer()) : null);
    }, type, q));

    Object.assign(NYM.prototype, {
        async _meshOwnFace(kind) {
            const pk = this.pubkey;
            const banner = kind === 'banner';
            const url = (banner ? this.userBanners : this.userAvatars).get(pk);
            const own = (banner ? this.bannerBlobCache : this.avatarBlobCache).get(pk) || (url ? this._profileMediaUrl(url) : '');
            if (!own) return { bytes: new Uint8Array(0), mime: '' };
            if (!this._meshOwnFaces) this._meshOwnFaces = {};
            const held = this._meshOwnFaces[kind];
            if (held && held.src === own) return held.face;
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.src = own;
            try { await img.decode(); } catch (_) { return null; }
            const { sizes, quality } = KINDS[kind];
            for (const [w, h] of sizes) {
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const g = canvas.getContext('2d');
                const nw = img.naturalWidth || w, nh = img.naturalHeight || h;
                const k = Math.max(w / nw, h / nh);
                g.imageSmoothingQuality = 'high';
                g.drawImage(img, (w - nw * k) / 2, (h - nh * k) / 2, nw * k, nh * k);
                let clear = false;
                try {
                    const px = g.getImageData(0, 0, w, h).data;
                    for (let i = 3; i < px.length && !clear && !banner; i += 4) clear = px[i] < 250;
                } catch (_) { return null; }
                const mime = clear ? 'image/png' : 'image/jpeg';
                const bytes = await toBytes(canvas, mime, quality);
                if (bytes && bytes.length <= MAX_BYTES) {
                    const face = { bytes, mime };
                    if (this.pubkey === pk) this._meshOwnFaces[kind] = { src: own, face };
                    return face;
                }
            }
            return null;
        },

        _meshFace(kind, key) {
            const map = this._meshFaces && this._meshFaces[kind];
            return map ? map.get(key) : undefined;
        },

        _meshFaceKeys(peerID) {
            const peer = this._mesh && this._mesh.peers.get(peerID);
            const pk = this._meshLinkedKey(peer);
            return [peerID, 'mesh:' + peerID].concat(pk ? [pk] : []);
        },

        _meshFaceDue(kind, peerID) {
            if (!this._meshFaceAsks) this._meshFaceAsks = new Map();
            const asks = this._meshFaceAsks;
            const key = kind + ':' + peerID;
            const now = Date.now();
            const row = asks.get(key) || { n: 0, next: 0 };
            if (row.next > now) return false;
            row.n++;
            row.next = now + (row.n < TRIES ? RETRY_MS : REFRESH_MS);
            if (row.n >= TRIES) row.n = 0;
            asks.delete(key);
            asks.set(key, row);
            while (asks.size > 500) asks.delete(asks.keys().next().value);
            return true;
        },

        _meshCanAskFace(p) {
            const E = G.NymMeshEvents;
            return !!(p && p.nymCaps && !(E && p.nymCaps & E.CAP_BOX) && p.isVerified && !this._meshPeerHidden(p));
        },

        _meshAskFaces() {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || typeof mesh.requestFace !== 'function') return;
            for (const p of mesh.peerList || []) {
                if (this._meshCanAskFace(p) && this._meshFaceDue('avatar', p.peerID)) this._meshAskFace('avatar', p).catch(() => { });
            }
        },

        _meshAskBanner(pubkey) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || typeof mesh.requestFace !== 'function') return;
            const p = (mesh.peerList || []).find((x) => this._meshLinkedKey(x) === pubkey || 'mesh:' + x.peerID === pubkey);
            if (this._meshCanAskFace(p) && this._meshFaceDue('banner', p.peerID)) this._meshAskFace('banner', p).catch(() => { });
        },

        async _meshAskFace(kind, p) {
            const pk = this._meshLinkedKey(p);
            const banner = kind === 'banner';
            const cache = banner ? this.bannerBlobCache : this.avatarBlobCache;
            const url = pk && (banner ? this.userBanners : this.userAvatars).get(pk);
            if (url && !cache.has(pk)) await (banner ? this.cacheBannerImage(pk, url) : this.cacheAvatarImage(pk, url));
            if (pk && cache.has(pk)) return;
            const held = this._meshFace(kind, p.peerID);
            const mesh = this._mesh;
            if (mesh && mesh.running) await mesh.requestFace(p.peerID, kind, held && !mesh.ghostEnabled ? held.hash : null);
        },

        async _onMeshFace(got) {
            for (const kind of Object.keys(KINDS)) {
                const row = this._meshFaceAsks && this._meshFaceAsks.get(kind + ':' + got.peerID);
                const bytes = got[kind];
                if (!row || !(bytes || kind === got.same)) continue;
                row.n = 0;
                row.next = Date.now() + REFRESH_MS;
                if (!bytes) continue;
                const keys = this._meshFaceKeys(got.peerID);
                if (!bytes.length) this._meshDropFaces(kind, keys);
                else {
                    const info = imageInfo(bytes);
                    if (!info) continue;
                    this._meshPutFace(kind, keys, bytes, info.mime, await hash(bytes));
                }
                this._meshSave('faces');
                const pk = keys[2] || keys[1];
                if (kind === 'banner') this.updateRenderedBanner(pk);
                else {
                    if (keys[2]) this.updateRenderedAvatars(pk, this.getAvatarUrl(pk));
                    this._renderMeshPanel();
                }
            }
        },

        _meshPutFace(kind, keys, bytes, mime, sum) {
            if (!this._meshFaces) this._meshFaces = { avatar: new Map(), banner: new Map() };
            this._meshDropFaces(kind, keys);
            const map = this._meshFaces[kind];
            const face = { url: URL.createObjectURL(new Blob([bytes], { type: mime })), bytes, mime, hash: sum, keys };
            for (const k of keys) map.set(k, face);
            while (new Set(map.values()).size > KINDS[kind].max) this._meshDropFaces(kind, [map.keys().next().value]);
        },

        _meshDropFaces(kind, keys) {
            const map = this._meshFaces && this._meshFaces[kind];
            if (!map) return;
            for (const face of new Set(keys.map((k) => map.get(k)).filter(Boolean))) {
                for (const k of face.keys) if (map.get(k) === face) map.delete(k);
                URL.revokeObjectURL(face.url);
            }
        },

        _meshForgetFaces() {
            for (const kind of Object.keys(this._meshFaces || {})) this._meshDropFaces(kind, [...this._meshFaces[kind].keys()]);
        },

        _meshExportFaces() {
            return Object.keys(this._meshFaces || {}).flatMap((kind) => [...new Set(this._meshFaces[kind].values())].map((f) => ({ kind, keys: f.keys, bytes: f.bytes })));
        },

        async _meshRestoreFaces(rows) {
            for (const r of Array.isArray(rows) ? rows : []) {
                const info = r && KINDS[r.kind] && Array.isArray(r.keys) && r.keys.length ? imageInfo(r.bytes) : null;
                if (info) this._meshPutFace(r.kind, r.keys.map(String), r.bytes, info.mime, await hash(r.bytes));
            }
        },
    });
})();
