(function () {
    const OPEN_MS = 12000;
    const STALE_MS = 75000;
    const RESUME_STALE_MS = 40000;
    const CHECK_MS = 15000;
    const READY_MS = 4000;
    const REPLAY_MS = 8000;
    const REPLAY_MAX = 40;
    const GAP_MS = 2000;
    const FOLLOW_UP_MS = 8000;
    const EPH_RETRY_MS = 5000;
    const HELD_MAX = 2000;
    const FLUSH_BURST = 150;
    const FLUSH_MS = 600;
    const HELD_AGE_MS = 60 * 60 * 1000;
    const BACKOFF = [1000, 3000, 8000, 20000, 45000];
    const HEX64 = /^[0-9a-f]{64}$/;

    const open = (ws) => !!ws && ws.readyState === 1;
    const loose = (t) => { if (t && typeof t.unref === 'function') t.unref(); return t; };

    function recipientOf(ev) {
        if (!ev || ev.kind !== 1059 || !Array.isArray(ev.tags)) return '';
        const p = ev.tags.find((t) => Array.isArray(t) && t[0] === 'p');
        return p && typeof p[1] === 'string' ? p[1] : '';
    }

    window.NymQuietLane = { recipientOf, BACKOFF, READY_MS, REPLAY_MS, STALE_MS, HELD_MAX };

    Object.assign(NYM.prototype, {
        _privLaneRelays() {
            if (!this.pubkey || typeof this._getRelayPoolUrl !== 'function' || !this._getRelayPoolUrl()) return [];
            if (this.useRelayProxy) return this._sendAsRelays('', this._blockedRelaySet()).relays;
            const app = this.appRelay;
            if (!this._userDirectMode || !app) return [];
            return this._sendAsRelays('', this._blockedRelaySet()).relays.filter((u) => u === app);
        },

        _privLaneTakes(ev) {
            const to = recipientOf(ev);
            return !!to && to !== this.pubkey && this._privLaneRelays().length > 0;
        },

        _privLaneEnsure() {
            const relays = this._privLaneRelays();
            const cur = this._privLane;
            if (!relays.length) {
                if (cur) this._privLaneStop();
                return null;
            }
            if (cur && cur.pk === this.pubkey) {
                if (cur.relays.length !== relays.length || relays.some((u) => !cur.relays.includes(u))) {
                    cur.relays = relays;
                    if (open(cur.ws)) this._safeWsSend(cur.ws, this._privLaneConfig(cur), { critical: true });
                }
                return cur;
            }
            if (cur) this._privLaneStop();
            const lane = {
                pk: this.pubkey, id: 'quiet', relays, ws: null, ready: false, connected: new Set(), held: new Map(), queue: [],
                sentEarly: [], fails: 0, timer: null, openTimer: null, readyTimer: null, replayTimer: null, last: 0, downAt: 0,
            };
            this._privLane = lane;
            this._privLaneDial(lane);
            this._privLaneWatch();
            return lane;
        },

        _privLaneConfig(lane) {
            return JSON.stringify(['RELAYS', { relays: lane.relays, dmRelays: lane.relays }]);
        },

        _privLaneWatch() {
            if (!this._privLaneTimer) this._privLaneTimer = loose(setInterval(() => this._privLaneCheck(STALE_MS), CHECK_MS));
            if (this._privLaneBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
            this._privLaneBound = true;
            window.addEventListener('online', () => this._privLaneCheck(0));
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                document.addEventListener('visibilitychange', () => { if (!document.hidden) this._privLaneCheck(RESUME_STALE_MS); });
            }
        },

        _privLaneCheck(staleMs) {
            if (!this._privLane) return;
            const lane = this._privLaneEnsure();
            if (!lane) return;
            if (lane.ws) {
                if (open(lane.ws) && Date.now() - lane.last > staleMs) this._privLaneDrop(lane, lane.ws);
                return;
            }
            if (staleMs !== STALE_MS) this._privLaneDial(lane);
        },

        _privLaneStop() {
            const lane = this._privLane;
            this._privLane = null;
            if (this._privLaneTimer) { clearInterval(this._privLaneTimer); this._privLaneTimer = null; }
            if (!lane) return;
            for (const k of ['timer', 'openTimer', 'readyTimer', 'replayTimer']) { clearTimeout(lane[k]); lane[k] = null; }
            const ws = lane.ws;
            lane.ws = null;
            lane.ready = false;
            lane.held.clear();
            lane.queue = [];
            if (ws) { try { ws.close(); } catch (_) { } }
        },

        _privLaneDial(lane) {
            if (this._privLane !== lane || lane.ws) return;
            clearTimeout(lane.timer);
            lane.timer = null;
            let ws;
            try { ws = new WebSocket(this._getRelayPoolUrl()); } catch (_) { this._privLaneRetry(lane); return; }
            lane.ws = ws;
            lane.ready = false;
            lane.connected = new Set();
            lane.sentEarly = [];
            lane._ephId = null;
            lane.last = Date.now();
            lane.openTimer = loose(setTimeout(() => { if (lane.ws === ws && !open(ws)) this._privLaneDrop(lane, ws); }, OPEN_MS));
            ws.onopen = () => {
                if (lane.ws !== ws) return;
                clearTimeout(lane.openTimer);
                lane.last = Date.now();
                this._safeWsSend(ws, this._privLaneConfig(lane), { critical: true });
                this._privLaneEphOn(lane);
                lane.readyTimer = loose(setTimeout(() => this._privLaneReady(lane, ws), READY_MS));
            };
            ws.onmessage = (e) => { if (lane.ws === ws) this._privLaneMessage(lane, ws, e.data); };
            ws.onclose = () => this._privLaneDrop(lane, ws);
            ws.onerror = () => { };
        },

        _privLaneDrop(lane, ws) {
            if (lane.ws !== ws) return;
            lane.ws = null;
            if (lane.ready || !lane.downAt) lane.downAt = Date.now();
            lane.ready = false;
            for (const k of ['openTimer', 'readyTimer', 'replayTimer']) { clearTimeout(lane[k]); lane[k] = null; }
            try { ws.close(); } catch (_) { }
            if (this._privLane === lane) this._privLaneRetry(lane);
        },

        _privLaneRetry(lane) {
            if (lane.timer) return;
            const base = BACKOFF[Math.min(lane.fails, BACKOFF.length - 1)];
            lane.fails++;
            lane.timer = loose(setTimeout(() => { lane.timer = null; if (this._privLaneEnsure() === lane) this._privLaneDial(lane); }, Math.floor(base * (0.6 + Math.random() * 0.4))));
        },

        _privLaneReady(lane, ws) {
            if (lane.ws !== ws || lane.ready || !open(ws)) return;
            clearTimeout(lane.readyTimer);
            lane.readyTimer = null;
            lane.ready = true;
            lane.fails = 0;
            const seen = lane.connected.size;
            const gap = lane.downAt ? Date.now() - lane.downAt : 0;
            lane.downAt = 0;
            const queue = lane.queue;
            lane.queue = [];
            for (const f of queue) this._safeWsSend(ws, f, { critical: true });
            this._resendPoolUnacked(lane);
            lane.replayTimer = loose(setTimeout(() => {
                lane.replayTimer = null;
                const early = lane.sentEarly;
                lane.sentEarly = [];
                if (lane.ws === ws && open(ws) && lane.connected.size > seen) for (const f of early) this._safeWsSend(ws, f, { critical: true });
            }, REPLAY_MS));
            this._privLaneFlush(lane, ws, FLUSH_BURST);
            if (gap > GAP_MS) this._privLaneCatchUp(lane, ws);
        },

        _privLaneFlush(lane, ws, burst) {
            const next = [...lane.held.values()].sort((a, b) => a.tier - b.tier);
            for (const h of next) {
                if (burst <= 0) break;
                lane.held.delete(h.ev.id);
                if (Date.now() - h.at > HELD_AGE_MS) continue;
                this._privLanePut(lane, h.ev);
                burst--;
            }
            if (!lane.held.size) return;
            loose(setTimeout(() => { if (lane.ws === ws && lane.ready) this._privLaneFlush(lane, ws, 1); }, FLUSH_MS));
        },

        _privLanePut(lane, ev) {
            const frame = JSON.stringify(['DM_EVENT', ev]);
            this._safeWsSend(lane.ws, frame, { critical: true });
            this._notePoolUnacked(lane, ev.id, frame);
            if (lane.replayTimer && lane.sentEarly.length < REPLAY_MAX) lane.sentEarly.push(frame);
        },

        _privLaneCatchUp(lane, ws) {
            const read = () => {
                if (this._privLane !== lane || lane.ws !== ws) return;
                const keys = this._getAllSelfEphemeralPubkeys();
                if (keys.length) this._recoverEphemeralHistory(keys, { force: true }).catch(() => { });
            };
            read();
            loose(setTimeout(read, FOLLOW_UP_MS));
        },

        _privLaneMessage(lane, ws, data) {
            lane.last = Date.now();
            if (this.relayStats) this.relayStats.bytesReceived = (this.relayStats.bytesReceived || 0) + (typeof data === 'string' ? data.length : 0);
            let m;
            try { m = JSON.parse(data); } catch (_) { return; }
            if (!Array.isArray(m) || typeof m[0] !== 'string') return;
            if (m[0] === 'POOL:STATUS') {
                const list = m[1] && Array.isArray(m[1].connected) ? m[1].connected.filter((u) => typeof u === 'string') : [];
                lane.connected = new Set(list);
                const app = this.appRelay;
                if (list.length && (!app || !lane.relays.includes(app) || lane.connected.has(app))) this._privLaneReady(lane, ws);
                return;
            }
            if (m[0] === 'COVER' || (m[0].startsWith('POOL:') && m[0] !== 'POOL:SEEN')) return;
            if (m[0] === 'OK' && lane._unacked) lane._unacked.delete(m[1]);
            if (m[0] === 'CLOSED' && lane._ephId && String(m[1]).split('~')[0] === lane._ephId && this._liveSubRetryable(m[2])) {
                loose(setTimeout(() => { if (lane.ws === ws) { lane._ephId = null; this._privLaneEphOn(lane); } }, EPH_RETRY_MS));
            }
            try { this.handleRelayMessage(m, 'relay-pool'); } catch (_) { }
        },

        _privLaneEphOn(lane) {
            if (lane) this._poolEphOnEntry(lane);
        },

        _privLaneEph() {
            const lane = this._privLaneEnsure();
            if (!lane) return false;
            this._privLaneEphOn(lane);
            return true;
        },

        _privLaneFrame(frame) {
            const lane = this._privLaneEnsure();
            if (!lane) return false;
            if (lane.ready) this._safeWsSend(lane.ws, frame, { critical: true });
            else if (lane.queue.length < 200) lane.queue.push(frame);
            return true;
        },

        _privLaneSend(message) {
            const lane = this._privLaneEnsure();
            const ev = message && message[1];
            if (!lane || !ev) return false;
            if (!lane.ready) {
                const v = this._dmInflight && this._dmInflight.get(ev.id);
                lane.held.set(ev.id, { ev, tier: v ? v.tier : 1, at: Date.now() });
                while (lane.held.size > HELD_MAX) lane.held.delete(lane.held.keys().next().value);
                return true;
            }
            this._privLanePut(lane, ev);
            return true;
        },

        _privLaneDivert(data) {
            if (!Array.isArray(data) || typeof data[1] !== 'string') return data;
            const ids = this._privLaneSubIds || (this._privLaneSubIds = new Map());
            if (data[0] === 'CLOSE') {
                if (!ids.has(data[1])) return data;
                const whole = ids.get(data[1]);
                ids.delete(data[1]);
                this._privLaneFrame(JSON.stringify(data));
                return whole ? null : data;
            }
            if (data[0] !== 'REQ' || data.length < 3) return data;
            const peers = this._privLanePeers();
            const keep = [];
            const away = [];
            for (const f of data.slice(2)) {
                const [mine, theirs] = this._privLaneParts(f, peers);
                if (mine) keep.push(mine);
                if (theirs) away.push(theirs);
            }
            if (!away.length || !this._privLaneEnsure()) return data;
            ids.set(data[1], !keep.length);
            while (ids.size > 500) ids.delete(ids.keys().next().value);
            this._privLaneFrame(JSON.stringify(['REQ', data[1], ...away]));
            return keep.length ? ['REQ', data[1], ...keep] : null;
        },

        _privLaneParts(f, peers) {
            const me = this.pubkey;
            if (!f || typeof f !== 'object') return [f, null];
            const to = f['#p'];
            if (Array.isArray(to) && Array.isArray(f.kinds) && f.kinds.length === 1 && f.kinds[0] === 1059) {
                const rest = to.filter((pk) => pk !== me);
                if (!rest.length) return [f, null];
                return [rest.length < to.length ? { ...f, '#p': [me] } : null, { ...f, '#p': rest }];
            }
            const who = f.authors;
            if (!Array.isArray(who) || !who.some((pk) => pk !== me && peers.has(pk))) return [f, null];
            const others = who.filter((pk) => pk !== me);
            return [others.length < who.length ? { ...f, authors: [me] } : null, { ...f, authors: others }];
        },

        _privLanePeers() {
            const out = new Set();
            if (this.pmConversations) for (const pk of this.pmConversations.keys()) if (HEX64.test(pk)) out.add(pk);
            if (this.groupConversations) for (const g of this.groupConversations.values()) for (const pk of (g && g.members) || []) out.add(pk);
            if (this.currentPM) out.add(this.currentPM);
            out.delete(this.pubkey);
            return out;
        },
    });
})();
