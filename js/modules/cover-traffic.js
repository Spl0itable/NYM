(function () {
    const KEY = 'nym_cover_traffic';
    const MEAN_MS = 45000, MIN_MS = 4000, MAX_MS = 180000;
    const DIRECT_SLOWDOWN = 3;
    const RELAY_SHARE = 1 / 3;
    const SELF_GAP_MS = 600000;
    const DECOY_KIND = 69421;
    const KEM_CT = 1088, PQ_HEAD = 1456;
    const V2 = { z: 2009, n: 1579, f: 'v2:', s: false, k: 0 };
    const PLAIN = { z: 2226, n: 1796, f: '', s: false, k: 0 };
    const SEALED = { z: 7492, n: 7062, f: 'pq2.', s: false, k: 0 };
    const SELF = { z: 7492, n: 7062, f: 'pq2.', s: true, k: 1 };
    const DEFAULT_BURSTS = [
        [V2, PLAIN, SELF],
        [SEALED, SELF],
        [{ ...V2, z: 2097, n: 1667 }, { ...PLAIN, z: 2314, n: 1884 }, { ...SELF, z: 7580, n: 7150 }]
    ];
    const BURST_MAX = 12, BURST_MEMORY = 20, BURST_GAP_MS = 1500;
    const DEPOSIT_MS = 4000;
    const MIN_FRAME = 200, MAX_FRAME = 60000;
    const PAD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

    const roll = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

    function pad(n) {
        const out = [];
        for (let left = Math.max(0, n); left > 0; left -= 4096) {
            const bytes = crypto.getRandomValues(new Uint8Array(Math.min(left, 4096)));
            let s = '';
            for (const b of bytes) s += PAD[b & 63];
            out.push(s);
        }
        return out.join('');
    }

    const nextDelay = (r) => Math.min(MAX_MS, Math.max(MIN_MS, Math.round(-Math.log(1 - r) * MEAN_MS)));

    function burstFrom(learned, r, groupSizes, r2) {
        if (learned.length && r < 0.7) return learned[Math.floor(r / 0.7 * learned.length)].slice();
        if (groupSizes.length && r2 < 0.4) {
            const n = Math.min(BURST_MAX, Math.max(2, groupSizes[Math.floor(r2 / 0.4 * groupSizes.length)]));
            return Array.from({ length: n }, (_, k) => ({ ...SEALED, k }));
        }
        return DEFAULT_BURSTS[Math.floor(r2 * DEFAULT_BURSTS.length)].slice();
    }

    function shapeOf(ev, size, self) {
        if (!ev || ev.kind !== 1059 || typeof ev.content !== 'string' || !Array.isArray(ev.tags)) return null;
        if (ev.tags.some((t) => t[0] !== 'p' && t[0] !== 'expiration')) return null;
        const p = ev.tags.find((t) => t[0] === 'p');
        if (!p) return null;
        const f = (/^pq3\.\d+\./.exec(ev.content) || [])[0] || ['v2:', 'pq1.', 'pq2.'].find((x) => ev.content.startsWith(x)) || '';
        return { z: size, n: ev.content.length, f, s: p[1] === self, k: p[1] };
    }

    const nipBytes = (n) => [0, 1, 2].map((p) => n / 4 * 3 - p).find((b) => b >= 99 && (b - 67) % 32 === 0) || 0;

    function sealedBytes(n) {
        const size = nipBytes(n);
        if (!size) return null;
        const b = crypto.getRandomValues(new Uint8Array(size));
        b[0] = 2;
        return btoa(String.fromCharCode(...b));
    }

    function filler(shape) {
        const b64u = window.NymCrypto._b64uEncode;
        const raw = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
        const { n, f } = shape;
        let out = null;
        if (f === '') out = sealedBytes(n);
        else if (f === 'v2:') out = f + raw(Math.floor((n - 3) * 3 / 4));
        else if (n > PQ_HEAD) {
            const left = n - PQ_HEAD + 4 - f.length;
            const rest = f === 'pq1.' ? sealedBytes(left) : raw(Math.floor(left * 3 / 4));
            if (rest) out = f + raw(KEM_CT) + '.' + rest;
        }
        return out && out.length === n ? out : null;
    }

    function reframed(shape, f) {
        const more = f.length - shape.f.length;
        return { ...shape, f, n: shape.n + more, z: shape.z + more };
    }

    function padded(len) {
        if (len <= 32) return 32;
        const next = 2 ** (Math.floor(Math.log2(len - 1)) + 1);
        const chunk = next <= 256 ? 32 : next / 8;
        return chunk * (Math.floor((len - 1) / chunk) + 1);
    }

    function sealedLength(f, len) {
        const inner = Math.ceil((67 + padded(len)) / 3) * 4;
        if (f === '') return inner;
        return PQ_HEAD - 4 + f.length + (f === 'pq1.' ? inner : Math.ceil((inner + 16) * 4 / 3));
    }

    const H64 = '0'.repeat(64);
    const RUMOR_JSON = JSON.stringify({ created_at: 1700000000, content: '', tags: [], kind: DECOY_KIND, pubkey: H64, id: H64 }).length;
    const SEAL_JSON = JSON.stringify({ kind: 13, content: '', created_at: 1700000000, tags: [], pubkey: H64, id: H64, sig: H64 + H64 }).length;

    function noteLength(shape) {
        for (let len = 256; len <= 32768; len = padded(len + 1)) {
            if (len <= RUMOR_JSON) continue;
            const n = sealedLength(shape.f, SEAL_JSON + sealedLength(shape.f.startsWith('pq3.') ? 'pq2.' : shape.f, len));
            if (n === shape.n) return len - RUMOR_JSON;
            if (n > shape.n) return 0;
        }
        return 0;
    }

    function poolFrame(size) {
        const head = '["COVER","', tail = '"]';
        return head + pad(size - head.length - tail.length) + tail;
    }

    window.NymCoverTraffic = { MEAN_MS, MIN_MS, MAX_MS, DEFAULT_BURSTS, nextDelay, burstFrom, poolFrame, pad, shapeOf, filler, noteLength, DECOY_KIND, RELAY_SHARE, SELF_GAP_MS };

    Object.assign(NYM.prototype, {
        coverTrafficOn() {
            try { return localStorage.getItem(KEY) === 'true'; } catch (_) { return false; }
        },

        setCoverTraffic(on, fromSync) {
            if (fromSync) {
                const box = document.getElementById('coverTrafficToggle');
                if (box) box.checked = on;
                if (on === this.coverTrafficOn()) return;
            }
            try { if (on) localStorage.setItem(KEY, 'true'); else localStorage.removeItem(KEY); } catch (_) { }
            this._coverArm();
            if (!fromSync && typeof this.notePrefChanged === 'function') this.notePrefChanged('coverTraffic');
        },

        _coverArm() {
            clearTimeout(this._coverTimer);
            this._coverTimer = null;
            if (!this.coverTrafficOn()) return;
            const direct = !(this.useRelayProxy && this._isAnyPoolOpen());
            this._coverTimer = setTimeout(() => {
                this._coverTimer = null;
                this._coverBurst().catch(() => { }).then(() => this._coverArm());
            }, nextDelay(roll()) * (direct ? DIRECT_SLOWDOWN : 1));
        },

        _coverNote(message) {
            if (!this._coverTimer || this._coverSending) return;
            const size = JSON.stringify(message).length + 3;
            if (size < MIN_FRAME || size > MAX_FRAME) return;
            const shape = shapeOf(message && message[1], size, this.pubkey);
            if (!shape) return;
            const now = Date.now();
            const bursts = this._coverBursts || (this._coverBursts = []);
            const last = bursts[bursts.length - 1];
            if (last && now - this._coverNotedAt < BURST_GAP_MS) { if (last.length < BURST_MAX) last.push(shape); }
            else {
                bursts.push([shape]);
                if (bursts.length > BURST_MEMORY) bursts.shift();
            }
            this._coverNotedAt = now;
        },

        _coverGroupSizes() {
            const out = [];
            if (this.groupConversations) for (const g of this.groupConversations.values()) {
                if (g && Array.isArray(g.members) && g.members.length > 1) out.push(g.members.length);
            }
            return out;
        },

        async _coverBurst() {
            if (!this.pubkey || !this._anyRelayOpen() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return 0;
            const viaPool = this.useRelayProxy && this._isAnyPoolOpen();
            if (typeof this._dmOutboxSize === 'function' && this._dmOutboxSize()) return 0;
            const own = typeof this.fsSelfPublic === 'function' ? this.fsSelfPublic() : null;
            const learned = (this._coverBursts || []).length > 0;
            const burst = burstFrom(this._coverBursts || [], roll(), this._coverGroupSizes(), roll())
                .map((s) => (own && (s.f.startsWith('pq3.') || (!learned && s.f === 'pq2.')) ? reframed(s, 'pq3.' + own.d + '.') : s));
            const wraps = !viaPool || roll() < RELAY_SHARE ? await this._coverWraps(burst) : null;
            const sizes = wraps ? wraps.map((w) => JSON.stringify(w).length + 13) : burst.map((s) => s.z);
            for (let i = 0; i < sizes.length; i++) {
                if (!this._anyRelayOpen()) return i;
                if (wraps) {
                    if (typeof this._dmOutboxCharge === 'function') this._dmOutboxCharge(1);
                    this._coverSending = true;
                    try { this._sendDMNow(['EVENT', wraps[i]]); } finally { this._coverSending = false; }
                } else if (burst[i].s || typeof this._privLaneFrame !== 'function' || !this._privLaneFrame(poolFrame(sizes[i]))) this._poolSend(poolFrame(sizes[i]));
                await new Promise((r) => setTimeout(r, 5 + Math.floor(roll() * 40)));
            }
            if (viaPool && sizes.length) setTimeout(() => this._coverDeposit(sizes.reduce((a, b) => a + b, 0) - (sizes.length > 1 ? sizes[sizes.length - 1] : 0)), DEPOSIT_MS + Math.floor(roll() * 1000));
            return sizes.length;
        },

        async _coverWraps(burst) {
            const T = window.NostrTools, C = window.NymCrypto;
            const s = this.settings || {};
            const exp = s.dmForwardSecrecyEnabled && s.dmTTLSeconds > 0 ? Math.floor(Date.now() / 1000) + s.dmTTLSeconds : null;
            const someone = () => T.getPublicKey(T.generateSecretKey());
            const direct = burst.some((x) => x.s) || new Set(burst.map((x) => x.k)).size < burst.length;
            if (direct && !this._coverPeers) this._coverPeers = [someone(), someone(), someone()];
            const peer = direct ? this._coverPeers[Math.floor(roll() * this._coverPeers.length)] : '';
            const first = (burst.find((x) => !x.s) || {}).k;
            const to = new Map();
            const out = [];
            for (const shape of burst) {
                if (shape.s) {
                    const own = await this._coverSelf(shape, exp).catch(() => null);
                    if (own) out.push(own);
                    continue;
                }
                const content = filler(shape);
                if (!content) continue;
                if (!to.has(shape.k)) to.set(shape.k, direct && shape.k === first ? peer : someone());
                const sk = T.generateSecretKey();
                const v2 = shape.f === 'v2:';
                const wrap = { kind: 1059, content, created_at: v2 ? C.bitchatNow() : C.randomNow(), tags: [['p', to.get(shape.k)]], pubkey: T.getPublicKey(sk) };
                if (exp && !v2) wrap.tags.push(['expiration', String(exp)]);
                out.push(T.finalizeEvent(wrap, sk));
            }
            return out;
        },

        async _coverSelf(shape, exp) {
            const sk = this.privkey, pk = this.pubkey;
            if (!sk || !pk || Date.now() - (this._coverSelfAt || 0) < SELF_GAP_MS) return null;
            const kem = this.pqSelfKeyFor();
            const pq2 = !!kem && this.pqSelfUsesPq2();
            const fs = pq2 && typeof this.fsKeyFor === 'function' ? this.fsKeyFor(pk) : null;
            const mine = fs ? 'pq3.' + fs.d + '.' : (kem ? (pq2 ? 'pq2.' : 'pq1.') : '');
            if (fs && shape.f.startsWith('pq')) shape = reframed(shape, mine);
            if (shape.f !== mine) return null;
            const n = noteLength(shape);
            if (!n) return null;
            this._coverSelfAt = Date.now();
            return this.wrapAsSenderAsync({ sk, pubkey: pk }, { kind: DECOY_KIND, content: pad(n), tags: [] }, pk, kem, pq2, exp, null, fs);
        },

        _coverDeposit(size) {
            if (!this.coverTrafficOn() || typeof this._storageApiRequest !== 'function') return;
            this._storageApiRequest('pm-cover', { pad: pad(Math.min(MAX_FRAME, size)) }, false).catch(() => { });
        },
    });
})();
