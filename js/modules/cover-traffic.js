(function () {
    const KEY = 'nym_cover_traffic';
    const MEAN_MS = 45000, MIN_MS = 4000, MAX_MS = 180000;
    const DIRECT_SLOWDOWN = 3;
    const DEFAULT_BURSTS = [[2009, 2226, 7492], [2009, 2226, 7492], [2097, 2314, 7580]];
    const GROUP_FRAME = 7492;
    const BURST_MAX = 12, BURST_MEMORY = 20, BURST_GAP_MS = 1500;
    const DEPOSIT_MS = 4000;
    const MIN_FRAME = 200, MAX_FRAME = 60000;
    const CLOSE_MIN_MS = 5000, CLOSE_SPREAD_MS = 15000;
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

    const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
    const nextDelay = (r) => Math.min(MAX_MS, Math.max(MIN_MS, Math.round(-Math.log(1 - r) * MEAN_MS)));

    function burstFrom(learned, r, groupSizes, r2) {
        if (learned.length && r < 0.7) return learned[Math.floor(r / 0.7 * learned.length)].slice();
        if (groupSizes.length && r2 < 0.4) return Array(Math.min(BURST_MAX, Math.max(2, groupSizes[Math.floor(r2 / 0.4 * groupSizes.length)]))).fill(GROUP_FRAME);
        return DEFAULT_BURSTS[Math.floor(r2 * DEFAULT_BURSTS.length)].slice();
    }

    function poolFrame(size) {
        const head = '["COVER","', tail = '"]';
        return head + pad(size - head.length - tail.length) + tail;
    }

    function relayFrame(id, size) {
        const ids = Array.from({ length: Math.max(1, Math.round((size - 40) / 67)) }, () => hex(32));
        return JSON.stringify(['REQ', id, { ids, limit: 1 }]);
    }

    window.NymCoverTraffic = { MEAN_MS, MIN_MS, MAX_MS, DEFAULT_BURSTS, nextDelay, burstFrom, poolFrame, relayFrame, pad };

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
            if (!this._coverTimer) return;
            const size = JSON.stringify(message).length + 3;
            if (size < MIN_FRAME || size > MAX_FRAME) return;
            const now = Date.now();
            const bursts = this._coverBursts || (this._coverBursts = []);
            const last = bursts[bursts.length - 1];
            if (last && now - this._coverNotedAt < BURST_GAP_MS) { if (last.length < BURST_MAX) last.push(size); }
            else {
                bursts.push([size]);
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
            const burst = burstFrom(this._coverBursts || [], roll(), this._coverGroupSizes(), roll());
            const viaPool = this.useRelayProxy && this._isAnyPoolOpen();
            const subId = viaPool ? '' : hex(6);
            let relays = [];
            let sent = 0;
            for (const size of burst) {
                if (viaPool) this._poolSend(poolFrame(size));
                else {
                    relays = [...this.relayPool.values()].filter((r) => r && r.ws && r.ws.readyState === WebSocket.OPEN);
                    this._broadcastAsync(relays, relayFrame(subId, size), { critical: false });
                }
                sent++;
                await new Promise((r) => setTimeout(r, 5 + Math.floor(roll() * 40)));
            }
            if (viaPool) setTimeout(() => this._coverDeposit(burst.reduce((a, b) => a + b, 0) - burst[burst.length - 1]), DEPOSIT_MS + Math.floor(roll() * 1000));
            else setTimeout(() => this._broadcastAsync(relays, JSON.stringify(['CLOSE', subId]), { critical: false }), CLOSE_MIN_MS + Math.floor(roll() * CLOSE_SPREAD_MS));
            return sent;
        },

        _coverDeposit(size) {
            if (!this.coverTrafficOn() || typeof this._apiSocketSend !== 'function') return;
            this._apiSocketSend('pm-cover', { pad: pad(Math.min(MAX_FRAME, size)) }).catch(() => { });
        },
    });
})();
