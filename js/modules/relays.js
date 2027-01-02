// relays.js - Relay pool, connection lifecycle, proxy worker, geo-relays, stats, retries

const EDGE_CHALLENGE_RELOAD_MIN_MS = 60000;
const EDGE_CHALLENGE_RELOAD_WINDOW_MS = 15 * 60 * 1000;
const EDGE_CHALLENGE_RELOAD_MAX = 3;
const EDGE_CHALLENGE_CONFIRM_MS = 1500;
const EDGE_CHALLENGE_NOTE_MIN_MS = 30000;
const HELD_EVENTS_MAX = 16;
const HELD_EVENTS_MS = 20000;
const HELD_SENDS_MAX = 200;
const COMPOSER_CONN_TEXT = {
    connecting: 'Connecting… messages will send when connected',
    offline: 'Offline – messages will send when you reconnect',
    mesh: 'Offline – sending over the Bluetooth mesh',
    meshWaiting: 'No mesh device in range — waiting for Bluetooth range.'
};
const COMPOSER_CONN_CUE = {
    connecting: '',
    offline: 'Offline – messages will send when you reconnect',
    mesh: 'Offline – sending over the Bluetooth mesh',
    meshWaiting: 'No mesh device in range — waiting for Bluetooth range.'
};
const COMPOSER_QUEUED_LABEL = 'Waiting to send';
const COMPOSER_CARRIED_LABEL = 'On the mesh';
const CONN_NOTICE_GRACE_MS = 2000;
const CONN_NOTICE_HOLD_MS = 5000;
const CONN_OFFLINE_TIP = 'No internet. Relays reconnect on their own when the network is back.';
const CONN_STATS_TIP = 'View network stats';
const CONN_STATUS_OFFLINE = /Failed|Disconnected/;
const POOL_QUIET_MS = 60000;
const POOL_PROBE_TIMEOUT_MS = 10000;
const POOL_RESUME_FRESH_MS = 5000;
const POOL_RESUME_PROBE_TIMEOUT_MS = 3000;
const POOL_FRESH_REDIAL_WAIT_MS = 1000;
const POOL_LIVE_WAIT_MS = 5000;
const CHANNEL_CATCH_UP_FIRST = 4;
const CHANNEL_CATCH_UP_BATCH = 4;
const CHANNEL_CATCH_UP_PAUSE_MS = 120;
const CHANNEL_CATCH_UP_CONCURRENCY = 4;
const CHANNEL_SWEEP_BURST = 40;
const CHANNEL_SWEEP_PER_SEC = 2;
const POOL_UNACKED_MAX = 200;
const POOL_UNACKED_TTL_MS = 60000;
const POOL_PROBE_BACKOFF_MAX_MS = 10 * 60 * 1000;
const POOL_CONNECT_TIMEOUT_MS = 12000;
const RECONNECT_QUICK_MAX_MS = 250;
const RECONNECT_QUICK_AFTER_OPEN_MS = 2000;
const RATE_LIMIT_RECONNECT_STEP = 4;
const DIRECT_REPAIR_SLOW_MS = 5 * 60 * 1000;
const DIRECT_REPAIR_ALL_DOWN_MS = 60 * 1000;
const SESSION_BAN_TTL_MS = 60 * 60 * 1000;
const POOL_RETURN_REDIAL_GAP_MS = 2000;

Object.assign(NYM.prototype, {

    // localStorage key for the persisted geo-relay directory.
    _GEO_RELAY_CACHE_KEY: 'nym_geo_relays',
    // 24h, matching bitchat iOS (geoRelayFetchIntervalSeconds) and Android (ONE_DAY_MS).
    _GEO_RELAY_TTL_MS: 24 * 60 * 60 * 1000,

    // Null when absent or unusable, never when merely stale, so a failed refresh can fall back to it.
    _loadGeoRelayCache() {
        try {
            const raw = localStorage.getItem(this._GEO_RELAY_CACHE_KEY);
            if (!raw) return null;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.relays) || !data.relays.length) return null;
            const ok = (arr) => (Array.isArray(arr) ? arr : []).filter(r =>
                r && typeof r.url === 'string' && Number.isFinite(r.lat) && Number.isFinite(r.lng));
            const relays = ok(data.relays);
            if (!relays.length) return null;
            return { fetchedAt: Number(data.fetchedAt) || 0, relays, vetted: ok(data.vetted) };
        } catch (_) {
            return null;
        }
    },

    _saveGeoRelayCache(relays, vetted) {
        const slim = (list) => (list || []).map(r => ({ url: r.url, lat: r.lat, lng: r.lng }));
        try {
            localStorage.setItem(this._GEO_RELAY_CACHE_KEY, JSON.stringify({
                fetchedAt: Date.now(),
                relays: slim(relays),
                vetted: slim(vetted),
            }));
        } catch (_) { /* Quota or private mode; the in-memory list still works. */ }
    },

    // Same CSV as bitchat; a cache within _GEO_RELAY_TTL_MS skips the network unless { force: true }.
    fetchGeoRelays(opts = {}) {
        const directCsvUrl = 'https://raw.githubusercontent.com/permissionlesstech/georelays/refs/heads/main/nostr_relays.csv';
        const base = this._getProxyBaseUrl();

        const vettedCsvUrl = 'https://raw.githubusercontent.com/permissionlesstech/bitchat/refs/heads/main/relays/online_relays_gps.csv';

        const cached = this._loadGeoRelayCache();
        if (cached) {
            // Adopt the cache immediately so geohash channels work while a refresh is in flight.
            this._adoptGeoRelays(cached.relays, cached.vetted, { persist: false });
            const age = Date.now() - cached.fetchedAt;
            if (!opts.force && age >= 0 && age < this._GEO_RELAY_TTL_MS && cached.vetted.length > 0) {
                return Promise.resolve();
            }
        }

        const clean = (arr) => Array.isArray(arr)
            ? arr.filter(r => r && r.url && Number.isFinite(r.lat) && Number.isFinite(r.lng))
            : [];

        const tryProxyJson = async () => {
            if (!base) return null;
            try {
                const res = await this._edgeFetch(`${base}?action=geo-relays`);
                if (!res.ok) return null;
                const data = await res.json();
                if (!data || !Array.isArray(data.relays)) return null;
                return { relays: clean(data.relays), vetted: clean(data.vetted) };
            } catch {
                return null;
            }
        };

        const fetchCsv = async (url) => {
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return this._parseGeoRelaysCsv(await res.text());
        };

        return (async () => {
            let got = await tryProxyJson();
            if (!got || got.relays.length === 0) {
                // The vetted list is best-effort; without it we still match bitchat Android.
                const [relays, vetted] = await Promise.all([
                    fetchCsv(directCsvUrl),
                    fetchCsv(vettedCsvUrl).catch(() => []),
                ]);
                got = { relays, vetted };
            } else if (got.vetted.length === 0) {
                got.vetted = await fetchCsv(vettedCsvUrl).catch(() => []);
            }
            if (got && got.relays.length > 0) {
                const fresh = got.vetted.length > 0;
                const vetted = fresh ? got.vetted : (this._geoRelaysVetted || []);
                this._adoptGeoRelays(got.relays, vetted, { persist: fresh });
            }
        })().catch((err) => {
            // Any cached directory was already adopted above, so a failed refresh keeps what we had.
            console.warn(`[GeoRelays] CSV fetch failed (${this.geoRelays.length} geo relays):`, err.message);
        });
    },

    // `geoRelays` stays the union; the two lists stay apart so selection applies each client's own rule.
    _adoptGeoRelays(relays, vetted, { persist }) {
        const canon = (list) => (list || []).map(r => ({ ...r, url: this._canonicalRelayUrl(r.url) }));
        this._geoRelaysUpstream = canon(relays);
        this._geoRelaysVetted = canon(vetted);

        const byUrl = new Map();
        for (const r of this._geoRelaysUpstream) byUrl.set(r.url, r);
        for (const r of this._geoRelaysVetted) if (!byUrl.has(r.url)) byUrl.set(r.url, r);
        this.geoRelays = [...byUrl.values()];
        // Defensive: this can run from the constructor before allRelayUrls is seeded (see app.js).
        if (!this.allRelayUrls) this.allRelayUrls = new Set(this.defaultRelays || []);
        for (const r of this.geoRelays) this.allRelayUrls.add(r.url);

        if (persist) this._saveGeoRelayCache(this._geoRelaysUpstream, this._geoRelaysVetted);
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSendRelayConfig();
        }
    },

    _parseGeoRelaysCsv(csv) {
        const parsed = [];
        const lines = csv.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) continue;
            if (i === 0 && line.toLowerCase().includes('relay url')) continue;
            const parts = line.split(',');
            if (parts.length < 3) continue;
            const host = parts[0].trim()
                .replace('https://', '').replace('http://', '')
                .replace('wss://', '').replace('ws://', '')
                .replace(/\/+$/, '');
            const lat = parseFloat(parts[1]);
            const lng = parseFloat(parts[2]);
            if (!host || isNaN(lat) || isNaN(lng)) continue;
            parsed.push({ url: `wss://${host}`, lat, lng });
        }
        return parsed;
    },

    // The union of what each bitchat client (iOS and Android) would pick.
    getClosestRelaysForGeohash(geohash, count = this.geoRelayCount) {
        try {
            const coords = this.decodeGeohash(geohash);
            if (!coords || typeof coords.lat !== 'number' || typeof coords.lng !== 'number') {
                return [];
            }

            const rank = (list) => list.map((relay, index) => ({
                url: relay.url,
                index,
                distance: this.calculateDistance(coords.lat, coords.lng, relay.lat, relay.lng),
            }));

            // Android's rule: distance only; the stable sort keeps directory order on ties like Kotlin's sortedBy.
            const upstream = rank(this._geoRelaysUpstream || this.geoRelays || []);
            upstream.sort((a, b) => (a.distance - b.distance) || (a.index - b.index));

            // iOS's rule: (distance, host) ascending.
            const vetted = rank(this._geoRelaysVetted || []);
            vetted.sort((a, b) => (a.distance - b.distance) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

            const out = [];
            const seen = new Set();
            for (const r of [...upstream.slice(0, count), ...vetted.slice(0, count)]) {
                if (seen.has(r.url)) continue;
                seen.add(r.url);
                out.push({ url: r.url, distance: r.distance });
            }
            // Closest-first overall, so callers taking a prefix still get the nearest relays.
            out.sort((a, b) => a.distance - b.distance);
            return out;
        } catch (error) {
            return [];
        }
    },

    // Ensure an event reaches the geo relays for a given geohash channel.
    // Only kind 20000 channel messages use geo relays; other kinds stay on
    // the default relays.
    ensureGeoRelayDelivery(signedEvent, geohash) {
        if (!geohash) return;
        if (!signedEvent || signedEvent.kind !== 20000) return;
        const closestRelays = this.getClosestRelaysForGeohash(geohash);
        if (closestRelays.length === 0) return;
        const geoUrls = new Set(closestRelays.map(r => r.url));

        // Pool mode: retry with GEO_EVENT to geo workers only.
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            setTimeout(() => {
                if (this._isAnyPoolOpen()) {
                    this._poolSendToRole('geo', ['GEO_EVENT', signedEvent, closestRelays.map(r => r.url)]);
                }
            }, 2000);
            return;
        }

        const msg = JSON.stringify(['EVENT', signedEvent]);

        const trySend = () => {
            const refused = this._writeRefusedFor(signedEvent.kind);
            for (const url of geoUrls) {
                if (refused.has(url)) continue;
                const relay = this.relayPool.get(url);
                if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                    try { relay.ws.send(msg); } catch (_) {}
                }
            }
        };

        trySend();
        setTimeout(trySend, 2000);
    },

    startGeoRelayKeepAlive(geohash) {
        if (this._geoRelayKeepAliveInterval) {
            clearInterval(this._geoRelayKeepAliveInterval);
            this._geoRelayKeepAliveInterval = null;
        }
        if (!geohash || !this.isValidGeohash(geohash)) return;

        this._geoRelayKeepAliveGeohash = geohash;
        this._geoRelayKeepAliveInterval = setInterval(() => {
            if (this.currentGeohash !== this._geoRelayKeepAliveGeohash || document.hidden) return;
            if (this.settings && this.settings.groupChatPMOnlyMode) return;

            const closest = this.getClosestRelaysForGeohash(this._geoRelayKeepAliveGeohash);
            if (closest.length === 0) return;

            if (this.useRelayProxy) {
                const expected = new Set(closest.map(r => r.url).filter(u => !this.isRelayBlocked(u)));
                const present = new Set(this.poolConnectedRelays || []);
                let missing = 0;
                expected.forEach(u => { if (!present.has(u)) missing++; });
                if (missing > 0) this.connectToGeoRelays(this._geoRelayKeepAliveGeohash);
                return;
            }

            let alive = 0;
            const wanted = closest.filter(r => !this.isRelayBlocked(r.url));
            for (const r of wanted) {
                const relay = this.relayPool.get(r.url);
                if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) alive++;
            }
            if (alive < wanted.length) {
                this.connectToGeoRelays(this._geoRelayKeepAliveGeohash);
            }
        }, 30000);
    },

    stopGeoRelayKeepAlive() {
        if (this._geoRelayKeepAliveInterval) {
            clearInterval(this._geoRelayKeepAliveInterval);
            this._geoRelayKeepAliveInterval = null;
        }
        this._geoRelayKeepAliveGeohash = null;
    },

    async connectToGeoRelays(geohash) {
        if (!geohash || !this.isValidGeohash(geohash)) {
            return;
        }

        if (this.settings.groupChatPMOnlyMode) return;

        // Wait for the remote CSV so we match bitchat's relay set for this geohash.
        if (this._geoRelaysReady) {
            await this._geoRelaysReady;
        }

        const closestRelays = this.getClosestRelaysForGeohash(geohash, this.geoRelayCount);
        if (closestRelays.length === 0) {
            return;
        }
        const geoRelayUrls = new Set(closestRelays.map(r => r.url));

        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            const prev = this.geoRelayConnections.get(geohash);
            const changed = !prev || prev.size !== geoRelayUrls.size ||
                [...geoRelayUrls].some(u => !prev.has(u));
            this.geoRelayConnections.set(geohash, geoRelayUrls);
            for (const url of geoRelayUrls) this.currentGeoRelays.add(url);

            const present = new Set(this.poolConnectedRelays || []);
            const anyMissing = [...geoRelayUrls].some(u => !present.has(u) && !this.isRelayBlocked(u));

            if (changed || anyMissing) {
                this._poolSendRelayConfig();
                this._ensureAllShardsConnected();
                this.channelLoadedFromRelays.delete(geohash);
                this.subscribeToChannelTargeted(geohash, 'geohash');
            }
            return;
        }

        this.geoRelayConnections.set(geohash, geoRelayUrls);

        const connectionPromises = [];
        let newlyConnected = 0;
        for (const { url: relayUrl } of closestRelays) {
            // Already connected: ensure it has the standing kind-20000 sub.
            const existing = this.relayPool.get(relayUrl);
            if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
                this.currentGeoRelays.add(relayUrl);
                this._ensureGeoRelayLiveSub(existing, relayUrl);
                continue;
            }

            if (this.blacklistedRelays.has(relayUrl) && !this.isBlacklistExpired(relayUrl)) {
                continue;
            }
            if (!this.shouldRetryRelay(relayUrl)) {
                continue;
            }

            connectionPromises.push(
                this.connectToRelayWithTimeout(relayUrl, 'relay', 3000).then(() => {
                    const relay = this.relayPool.get(relayUrl);
                    if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        this.currentGeoRelays.add(relayUrl);
                        this._ensureGeoRelayLiveSub(relay, relayUrl);
                        this.updateConnectionStatus();
                        newlyConnected++;
                    }
                })
            );
        }

        await Promise.all(connectionPromises);

        this.updateRelayStatus();

        if (newlyConnected > 0) {
            this.channelLoadedFromRelays.delete(geohash);
            this.loadChannelFromRelays(geohash, 'geohash');
        }

        this.ensureDefaultRelaysConnected();
        // The geo-origin gate needs a source for the other geohash channels in view too.
        this.ensureGeoRelayCoverage();
    },

    DIRECT_DIAL_CONCURRENCY: 24,
    DIRECT_SOCKET_RESERVE: 24,
    DIRECT_REFUSAL_RUN: 16,
    DIRECT_CEILING_HOLD_MS: 600000,

    async ensureGeoRelayCoverage() {
        if (this.useRelayProxy) return;
        if (this.settings && this.settings.groupChatPMOnlyMode) return;
        if (this._geoRelaysReady) await this._geoRelaysReady;
        if (this.useRelayProxy) return;

        const wanted = [];
        const seen = new Set();
        const push = (url) => {
            if (typeof url !== 'string' || !url || url === this.appRelay || seen.has(url)) return;
            seen.add(url);
            wanted.push(url);
        };
        const add = (name) => {
            const gh = typeof name === 'string' ? name.toLowerCase() : '';
            if (!gh || !this.isValidGeohash(gh)) return;
            for (const r of this.getClosestRelaysForGeohash(gh)) push(r.url);
        };
        add(this.currentGeohash);
        for (const c of (this.userJoinedChannels || [])) add(c);
        for (const c of (this.pinnedChannels || [])) add(c);
        for (const k of (this.channels ? this.channels.keys() : [])) add(k);
        for (const r of (this.geoRelays || [])) push(r && (r.url || r));
        this._directQueue = wanted;
        this._pumpDirectDials();
    },

    _directOpenCount() {
        let n = 0;
        this.relayPool.forEach((r) => { if (r && r.ws && r.ws.readyState === WebSocket.OPEN) n++; });
        return n;
    },

    _pumpDirectDials() {
        if (this.useRelayProxy || !Array.isArray(this._directQueue)) return;
        if (!this._directActive) this._directActive = 0;
        while (this._directActive < this.DIRECT_DIAL_CONCURRENCY && this._directQueue.length > 0) {
            if (this._directCeiling) {
                if (Date.now() - (this._directCeilingAt || 0) >= this.DIRECT_CEILING_HOLD_MS) {
                    this._directCeiling = Math.min(this._directCeiling + 1, this._directOpenCount() + 1);
                    this._directCeilingAt = Date.now();
                }
                if (this._directOpenCount() + this._directActive >= this._directCeiling) return;
            }
            const relayUrl = this._directQueue.shift();
            this._directActive++;
            Promise.resolve(this._dialGeoRelay(relayUrl)).catch(() => { }).then(() => {
                this._directActive--;
                this._pumpDirectDials();
            });
        }
        if (this._directActive === 0 && this._directQueue.length === 0) this.updateRelayStatus();
    },

    async _dialGeoRelay(relayUrl) {
        if (this.useRelayProxy) return;
        const existing = this.relayPool.get(relayUrl);
        if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
            this.currentGeoRelays.add(relayUrl);
            this._ensureGeoRelayLiveSub(existing, relayUrl);
            return;
        }
        if (this.blacklistedRelays.has(relayUrl) && !this.isBlacklistExpired(relayUrl)) return;
        if (!this.shouldRetryRelay(relayUrl)) return;
        try {
            await this.connectToRelayWithTimeout(relayUrl, 'relay', 5000);
        } catch (_) { }
        const relay = this.relayPool.get(relayUrl);
        if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
            this._directRefused = 0;
            this.currentGeoRelays.add(relayUrl);
            this._ensureGeoRelayLiveSub(relay, relayUrl);
            if (this._directCeiling) this._shedDirectSockets(this._directOpenCount() - this._directCeiling);
            return;
        }
        this._noteDirectRefusal(relayUrl);
    },

    _noteDirectRefusal(relayUrl) {
        if (!Array.isArray(this._directRefusedUrls)) this._directRefusedUrls = [];
        this._directRefusedUrls.push(relayUrl);
        this._directRefused = (this._directRefused || 0) + 1;
        if (this._directRefused < this.DIRECT_REFUSAL_RUN) return;
        const open = this._directOpenCount();
        if (open < 128) return;
        this._directRefused = 0;
        this._directCeiling = Math.max(8, open - this.DIRECT_SOCKET_RESERVE);
        this._directCeilingAt = Date.now();
        const retry = this._directRefusedUrls.splice(0);
        for (const u of retry) {
            this.failedRelays.delete(u);
            this.blacklistedRelays.delete(u);
            if (Array.isArray(this._directQueue)) this._directQueue.push(u);
        }
        this._shedDirectSockets(open - this._directCeiling);
    },

    _shedDirectSockets(n) {
        if (n <= 0) return;
        const keep = new Set([this.appRelay, ...(this.broadcastRelays || [])]);
        const geo = [];
        this.relayPool.forEach((r, u) => {
            if (keep.has(u) || !this.currentGeoRelays.has(u)) return;
            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) geo.push([u, r]);
        });
        if (!this._droppedRelays) this._droppedRelays = new Set();
        for (const [u, r] of geo.slice(-n)) {
            this._droppedRelays.add(u);
            this.currentGeoRelays.delete(u);
            try { r.ws.close(1000); } catch (_) { }
            if (Array.isArray(this._directQueue)) this._directQueue.push(u);
        }
    },

    directSocketSummary() {
        return {
            open: this._directOpenCount(),
            known: new Set([...(this.broadcastRelays || []), ...((this.geoRelays || []).map((r) => r && (r.url || r)))]).size,
            ceiling: this._directCeiling || 0,
        };
    },

    _ensureGeoRelayLiveSub(relay, relayUrl) {
        if (!relay || relay._geoLiveSub) return;
        relay._geoLiveSub = true;
        if (relay.subscriptions && relay.subscriptions.size > 0) return;
        this.subscribeToSingleRelay(relayUrl);
    },

    // Force the app relay (wss://relay.nymchat.app) to be connected.
    async ensureAppRelayConnected() {
        const url = this.appRelay;
        if (!url) return;
        if (!this.useRelayProxy && !this._userDirectMode) return;

        this.blacklistedRelays.delete(url);
        this.blacklistTimestamps.delete(url);
        this.failedRelays.delete(url);

        if (this.useRelayProxy) {
            if (!navigator.onLine) return;
            if (!this._isAnyPoolOpen()) {
                if (!this._poolReconnecting) this._schedulePoolReconnect();
                return;
            }
            const expectedShards = this._computeExpectedShards();
            const shard = expectedShards.find(s => Array.isArray(s.relays) && s.relays.includes(url));
            if (!shard) return;
            const existing = this.poolSockets.find(p => p.id === shard.id);
            const shardOpen = existing && existing.ws && existing.ws.readyState === WebSocket.OPEN;
            if (!shardOpen) this._reconnectPoolShard(shard);
            return;
        }

        const relay = this.relayPool.get(url);
        const isOpen = relay && relay.ws && relay.ws.readyState === WebSocket.OPEN;
        if (isOpen) return;

        if (this.reconnectingRelays && this.reconnectingRelays.has(url)) return;
        if (this.pendingConnections && this.pendingConnections.has(url)) return;

        await this.connectToRelay(url, 'relay');
        const r = this.relayPool.get(url);
        if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
            this.subscribeToSingleRelay(url);
            this.updateConnectionStatus();
        }
    },

    startAppRelayWatchdog() {
        if (this._appRelayWatchdog) return;
        if (!this.useRelayProxy && !this._userDirectMode) return;
        this.ensureAppRelayConnected();
        this._appRelayWatchdog = setInterval(() => {
            if (!navigator.onLine) return;
            this.ensureAppRelayConnected();
        }, 15000);
    },

    async ensureDefaultRelaysConnected() {
        if (this.useRelayProxy) return;

        for (const relayUrl of this._coreRelayUrls()) {
            const relay = this.relayPool.get(relayUrl);
            const isConnected = relay && relay.ws && relay.ws.readyState === WebSocket.OPEN;

            if (!isConnected && this.shouldRetryRelay(relayUrl)) {
                await this.connectToRelayWithTimeout(relayUrl, 'relay', 3000);
                const r = this.relayPool.get(relayUrl);
                if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                    this.subscribeToSingleRelay(relayUrl);
                    this.updateConnectionStatus();
                }
            }
        }
    },

    applyLowDataMode(enabled) {
        this._syncPresenceSub();
        this._syncSidebarTypingSub();
        this._scheduleChannelScopeSync();
        if (typeof this._ldModeChanged === 'function') this._ldModeChanged(enabled);
        if (enabled) {
            if (this.useRelayProxy && this._isAnyPoolOpen()) {
                // _poolSendRelayConfig respects lowDataMode (defaults + DM relays + active geo relays).
                this._poolSendRelayConfig();
            } else {
                const keepRelays = new Set(this._coreRelayUrls());
                for (const url of this.currentGeoRelays) {
                    keepRelays.add(url);
                }
                for (const [url, relay] of this.relayPool) {
                    if (!keepRelays.has(url) && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        relay.ws.close();
                        this.relayPool.delete(url);
                    }
                }
                this.updateConnectionStatus();
            }
        } else {
            if (this.useRelayProxy) {
                this._poolSendRelayConfig();
            } else {
                this._coreRelayUrls().forEach(relayUrl => {
                    if (!this.relayPool.has(relayUrl) && this.shouldRetryRelay(relayUrl)) {
                        this.connectToRelay(relayUrl, 'relay').then(() => {
                            const r = this.relayPool.get(relayUrl);
                            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                                this.subscribeToSingleRelay(relayUrl);
                                this.updateConnectionStatus();
                            }
                        });
                    }
                });
                this.geoRelays.forEach((relay, index) => {
                    const relayUrl = relay.url;
                    if (!this.relayPool.has(relayUrl) && this.shouldRetryRelay(relayUrl)) {
                        setTimeout(() => {
                            this.connectToRelayWithTimeout(relayUrl, 'relay', 3000).then(() => {
                                const r = this.relayPool.get(relayUrl);
                                if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                                    this.subscribeToSingleRelay(relayUrl);
                                    this.updateConnectionStatus();
                                }
                            });
                        }, index * 50);
                    }
                });
            }
        }
    },

    cleanupGeoRelays(previousGeohash) {
        if (!previousGeohash) return;

        const previousGeoRelays = this.geoRelayConnections.get(previousGeohash);
        if (!previousGeoRelays) return;

        const stillNeededRelays = new Set();
        for (const [geohash, relays] of this.geoRelayConnections) {
            if (geohash !== previousGeohash) {
                for (const url of relays) {
                    stillNeededRelays.add(url);
                }
            }
        }

        const keepRelays = new Set(this._coreRelayUrls());

        for (const url of previousGeoRelays) {
            if (!stillNeededRelays.has(url) && !keepRelays.has(url)) {
                this.currentGeoRelays.delete(url);

                if (this.settings && this.settings.lowDataMode) {
                    if (this.useRelayProxy) {
                        // Pool mode: config is sent after the loop so the proxy drops the relay.
                    } else {
                        const relay = this.relayPool.get(url);
                        if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                            relay.ws.close();
                        }
                        this.relayPool.delete(url);
                    }
                }
            }
        }

        this.geoRelayConnections.delete(previousGeohash);

        if (this.settings && this.settings.lowDataMode && this.useRelayProxy) {
            this._poolSendRelayConfig();
        }

        this.updateConnectionStatus();
    },

    updateRelayStatus() {
        const listEl = document.getElementById('connectedRelaysList');
        if (!listEl) return;

        const connectedRelays = [];

        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            connectedRelays.push(url);
        });

        let html = '';

        if (connectedRelays.length > 0) {
            html += '<div class="nm-relay-1"><strong class="nm-primary">Connected Relays:</strong><br/>';
            connectedRelays.slice(0, 20).forEach(url => {
                html += `<div class="nm-relay-2">• ${this.escapeHtml(url)}</div>`;
            });
            if (connectedRelays.length > 20) {
                html += `<div class="nm-relay-3">... and ${connectedRelays.length - 20} more</div>`;
            }
            html += '</div>';
        }

        html += `<div class="nm-relay-4">Total Connected: ${this.relayPool.size} relays</div>`;

        const gateSockets = (this.poolSockets || []).filter(p => p && typeof p.badgeGate === 'string');
        if (gateSockets.length) {
            const gated = gateSockets.filter(p => p.badgeGate !== 'off');
            if (gated.length) {
                const dropped = gated.reduce((n, p) => n + (p.unbadged || 0), 0);
                html += `<div class="nm-relay-4">Badge gate: ${this.escapeHtml(gated[0].badgeGate)} · ${dropped} unbadged message${dropped === 1 ? '' : 's'} dropped by this pool</div>`;
            } else {
                html += '<div class="nm-relay-4">Badge gate: off</div>';
            }
        }

        listEl.innerHTML = html || '<div class="nm-dim12">No relays connected</div>';
    },

    setupVisibilityMonitoring() {
        const reconcile = () => {
            if (typeof this.reconcilePendingPurchases === 'function') {
                try { this.reconcilePendingPurchases(); } catch (e) { }
            }
        };
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconcile(); });
        window.addEventListener('focus', reconcile);
        window.addEventListener('online', reconcile);
        setTimeout(reconcile, 4000);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                this._probePoolsNow({ fresh: true });
                const delay = this.isFlutterWebView ? 200 : 500;
                setTimeout(() => {
                    this.clearRelayBlocksForReconnection();

                    this.checkConnectionHealth();

                    if (!this.connected && navigator.onLine) {
                        this.attemptReconnection();
                    }

                    if (this.useRelayProxy) {
                        if (this._isAnyWorkerPoolOpen()) this._poolSubscribe({ onReturn: true });
                        this._poolRedialOnReturn();
                    } else {
                        setTimeout(() => this.resubscribeAllRelays(), 250);
                        if (this._poolFallbackActive && navigator.onLine) {
                            this._schedulePoolReconnectInBackground(true);
                        }
                    }

                    if (typeof this.markVisibleChannelMessagesRead === 'function') {
                        this.markVisibleChannelMessagesRead();
                    }
                    if (typeof this._markVisibleGroupMessagesRead === 'function') {
                        this._markVisibleGroupMessagesRead();
                    }
                    // Background tabs may skip column render hooks, so reconcile columns on return.
                    if (typeof this._cvScheduleReconcile === 'function') {
                        this._cvScheduleReconcile(0);
                    }
                    if (typeof this._cvMarkVisibleColumnsRead === 'function') {
                        this._cvMarkVisibleColumnsRead();
                    }
                    if (typeof this._markOpenConversationReadOnReturn === 'function') {
                        this._markOpenConversationReadOnReturn();
                    }

                    this.backfillFromD1OnReconnect();
                    this._catchUpLiveGap();
                }, delay);
            } else {
                this._poolHiddenAt = Date.now();
                this._noteLiveGap();
            }
        });

        window.addEventListener('freeze', () => {
            this._poolHiddenAt = Date.now();
            this._noteLiveGap();
        });
        window.addEventListener('resume', () => {
            this._probePoolsNow({ fresh: true });
            this._catchUpLiveGap();
        });
        window.addEventListener('pageshow', (e) => {
            if (!e || !e.persisted) return;
            this._probePoolsNow({ fresh: true });
            if (this.useRelayProxy) this._poolRedialOnReturn();
        });
        window.addEventListener('offline', () => { this._netChangedAt = Date.now(); });
        window.addEventListener('online', () => this._probePoolsNow({ fresh: true }));
        const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
        this._netSig = this._netSignature();
        if (conn && typeof conn.addEventListener === 'function') conn.addEventListener('change', () => {
            const sig = this._netSignature();
            if (sig !== this._netSig) {
                this._netSig = sig;
                this._netChangedAt = Date.now();
            }
            this._probePoolsNow({ fresh: true });
        });

        window.addEventListener('focus', () => {
            const delay = this.isFlutterWebView ? 200 : 500;
            setTimeout(() => {
                this.clearRelayBlocksForReconnection();

                this.checkConnectionHealth();

                if (!this.connected && navigator.onLine) {
                    this.attemptReconnection();
                }

                if (this.useRelayProxy) {
                    if (this._isAnyWorkerPoolOpen()) {
                        this._poolSubscribe({ onReturn: true });
                        this._ensureAllShardsConnected();
                    } else if (!this._poolReconnecting && navigator.onLine) {
                        this._schedulePoolReconnect();
                    }
                } else {
                    setTimeout(() => this.resubscribeAllRelays(), 250);
                    if (this._poolFallbackActive && navigator.onLine) {
                        this._schedulePoolReconnectInBackground(true);
                    }
                }

                if (typeof this.markVisibleChannelMessagesRead === 'function') {
                    this.markVisibleChannelMessagesRead();
                }
                if (typeof this._markVisibleGroupMessagesRead === 'function') {
                    this._markVisibleGroupMessagesRead();
                }
                if (typeof this._cvMarkVisibleColumnsRead === 'function') {
                    this._cvMarkVisibleColumnsRead();
                }

                this.backfillFromD1OnReconnect();
            }, delay);
        });

        if (this.isFlutterWebView) {
            window.addEventListener('resume', () => {
                setTimeout(() => {
                    this.clearRelayBlocksForReconnection();

                    this.checkConnectionHealth();

                    if (!this.connected && navigator.onLine) {
                        this.attemptReconnection();
                    }

                    if (this.useRelayProxy) {
                        if (this._isAnyWorkerPoolOpen()) this._poolSubscribe({ onReturn: true });
                        this._poolRedialOnReturn();
                    } else {
                        setTimeout(() => this.resubscribeAllRelays(), 250);
                        if (this._poolFallbackActive && navigator.onLine) {
                            this._schedulePoolReconnectInBackground(true);
                        }
                    }

                    this.backfillFromD1OnReconnect();
                }, 200);
            });
        }
    },

    _poolRedialOnReturn() {
        const now = Date.now();
        if (this._poolReturnRedialAt && now - this._poolReturnRedialAt < POOL_RETURN_REDIAL_GAP_MS) return;
        this._poolReturnRedialAt = now;
        if (this._isAnyWorkerPoolOpen()) this._ensureAllShardsConnected({ quick: true });
        else if (!this._poolReconnecting && navigator.onLine) this._schedulePoolReconnect();
    },

    _netSignature() {
        const c = typeof navigator !== 'undefined' ? navigator.connection : null;
        return c ? `${c.type || ''}|${c.effectiveType || ''}` : '';
    },

    clearRelayBlocksForReconnection() {
        this.failedRelays.clear();
        this._forgetRelayFailures();

        // Preserve permanent rejections (auth-required, unsupported filter); those won't change.
        const keep = this._permanentBlacklist || new Set();
        this.blacklistedRelays.clear();
        this.blacklistTimestamps.clear();
        for (const url of keep) {
            this.blacklistedRelays.add(url);
            this.blacklistTimestamps.set(url, Date.now() + (10 * 365 * 24 * 3600 * 1000));
        }

        if (this.reconnectingRelays) {
            this.reconnectingRelays.clear();
        }

        this.reconnectionAttempts = 0;
        this.isReconnecting = false;
        this._poolReconnecting = false;
        this._poolReconnectRetries = 0;
    },

    async checkConnectionHealth() {

        if (this.useRelayProxy) {
            this.updateConnectionStatus();
            if (!this._isAnyWorkerPoolOpen() && !this._poolReconnecting && navigator.onLine) {
                this._schedulePoolReconnect();
            }
            return;
        }

        let actuallyConnected = 0;
        const deadRelays = [];

        this.relayPool.forEach((relay, url) => {
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                actuallyConnected++;
            } else {
                deadRelays.push(url);
            }
        });

        deadRelays.forEach(url => {
            this.relayPool.delete(url);
        });

        if (actuallyConnected === 0) {
            this.connected = false;
            this.updateConnectionStatus('Disconnected');

            if (this.reconnectingRelays) {
                this.reconnectingRelays.clear();
            }

            await this.reconnectToBroadcastRelays();

            if (this.currentGeohash) {
                setTimeout(() => {
                    this.connectToGeoRelays(this.currentGeohash);
                }, 3000);
            }

        } else {
            this.updateConnectionStatus();

            const missingEssential = this._coreRelayUrls().filter(url => !this.relayPool.has(url));
            if (missingEssential.length > 0) {
                this.reconnectToBroadcastRelays();
            }

            if (this.currentGeohash) {
                this.connectToGeoRelays(this.currentGeohash);
            }

            this.ensureDefaultRelaysConnected();
            this.ensureGeoRelayCoverage();
        }
    },

    async reconnectToBroadcastRelays() {
        if (this.useRelayProxy) {
            if (this._isAnyPoolOpen()) return;
            this._schedulePoolReconnect();
            return;
        }

        let connectedCount = 0;

        const relaysToConnect = this._coreRelayUrls();
        if (this.previouslyConnectedRelays && this.previouslyConnectedRelays.size > 0) {
            relaysToConnect.sort((a, b) => {
                const aWasConnected = this.previouslyConnectedRelays.has(a);
                const bWasConnected = this.previouslyConnectedRelays.has(b);
                if (aWasConnected && !bWasConnected) return -1;
                if (!aWasConnected && bWasConnected) return 1;
                return 0;
            });
        }

        for (const relayUrl of relaysToConnect) {
            if (!this.relayPool.has(relayUrl) ||
                (this.relayPool.get(relayUrl).ws &&
                    this.relayPool.get(relayUrl).ws.readyState !== WebSocket.OPEN)) {

                await this.connectToRelay(relayUrl, 'relay');
                const r = this.relayPool.get(relayUrl);
                if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                    this.subscribeToSingleRelay(relayUrl);
                    connectedCount++;

                    if (connectedCount === 1) {
                        this.connected = true;
                        this.updateConnectionStatus();
                    }
                }

                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }

        this.updateConnectionStatus();
    },

    setupNetworkMonitoring() {
        this.reconnectionAttempts = 0;
        this.maxReconnectionAttempts = 10;
        this.reconnectionInterval = null;

        window.addEventListener('online', () => {
            if (this._launchWaitWake) this._launchWaitWake();
            this.reconnectionAttempts = 0;
            this._expireSessionBans(true);

            this.updateConnectionStatus('Reconnecting...');

            if (this.useRelayProxy) {
                this._poolReconnecting = false;
                this._poolReconnectRetries = 0;
                this._lastPoolReconnectSchedule = 0;
                this._schedulePoolReconnect();
                this._ensureAllShardsConnected({ quick: true });
                return;
            }

            if (this._poolFallbackActive) {
                this._schedulePoolReconnectInBackground(true);
            }

            this._forgetRelayFailures();

            if (this.reconnectionInterval) {
                clearInterval(this.reconnectionInterval);
                this.reconnectionInterval = null;
            }

            if (this.reconnectingRelays) {
                this.reconnectingRelays.clear();
            }

            this.relayPool.forEach((relay, url) => {
                if (!relay.ws || relay.ws.readyState !== WebSocket.OPEN) {
                    this.relayPool.delete(url);

                }
            });

            this.blacklistedRelays.clear();
            this.blacklistTimestamps.clear();
            this.isReconnecting = false;

            this.reconnectToBroadcastRelays();

            setTimeout(() => this.retryPendingDMsOnReconnect(), 3000);
            // Publish what the Bluetooth mesh carried while offline (mesh-outbox.js).
            setTimeout(() => this.flushMeshOutbox && this.flushMeshOutbox(), 3500);
        });

        window.addEventListener('offline', () => {

            this.relayPool.forEach((relay, url) => {
                if (relay.ws) {
                    try {
                        relay.ws.close();
                    } catch (e) {
                    }
                }
                this.relayPool.delete(url);
            });

            this.connected = false;
            this.updateConnectionStatus('Disconnected');
        });

        this.startReconnectionMonitoring();
    },

    startReconnectionMonitoring() {
        this.reconnectionInterval = null;

        const startMonitoring = () => {
            if (this.reconnectionInterval) {
                clearInterval(this.reconnectionInterval);
            }

            // Don't monitor during the initial connection; connectToRelays() handles it.
            if (this.initialConnectionInProgress) {
                return;
            }

            if (!this.connected) {
                this.reconnectionInterval = setInterval(() => {
                    if (this.initialConnectionInProgress) {
                        return;
                    }
                    if (!this.connected && navigator.onLine) {
                        this.attemptReconnection();
                    }
                }, 5000);
            }
        };

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                setTimeout(() => {
                    this.checkConnectionHealth();
                    if (!this.connected && navigator.onLine) {
                        this.attemptReconnection();
                        startMonitoring();
                    }
                }, 200);
            }
        });

        startMonitoring();
    },

    async attemptReconnection() {
        if (this.useRelayProxy) {
            // Don't reset _poolReconnecting; _schedulePoolReconnect's guard prevents duplicate attempts.
            if (!this._poolReconnecting) {
                this._schedulePoolReconnect();
            }
            return;
        }

        if (this.isReconnecting) {
            return;
        }

        const slow = this.reconnectionAttempts >= this.maxReconnectionAttempts;
        if (slow) {
            this.updateConnectionStatus('Disconnected - Click to reconnect');
            if (!this._directRepairOn() || Date.now() - (this._slowReconnectAt || 0) < DIRECT_REPAIR_ALL_DOWN_MS) return;
            this._slowReconnectAt = Date.now();
        }

        this.isReconnecting = true;
        if (!slow) {
            this.reconnectionAttempts++;
            this.updateConnectionStatus(`Reconnecting (${this.reconnectionAttempts}/${this.maxReconnectionAttempts})...`);
        }

        try {
            this.relayPool.forEach((relay, url) => {
                if (!relay.ws || relay.ws.readyState !== WebSocket.OPEN) {
                    this.relayPool.delete(url);

                }
            });

            // In low data mode, only try the 5 defaults.
            const reconnectCandidates = this.settings && this.settings.lowDataMode
                ? this.defaultRelays
                : this.defaultRelays;
            let connected = false;
            for (const relayUrl of reconnectCandidates) {
                if (this.relayPool.has(relayUrl)) {
                    const relay = this.relayPool.get(relayUrl);
                    if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        connected = true;
                        break;
                    }
                }

                await this.connectToRelayWithTimeout(relayUrl, 'relay', 3000);
                const relay = this.relayPool.get(relayUrl);
                if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                    this.subscribeToSingleRelay(relayUrl);
                    connected = true;
                    break;
                }
            }

            if (connected) {
                this.connected = true;
                this.reconnectionAttempts = 0;
                this.updateConnectionStatus();

                this.reconnectToBroadcastRelays();

                this.ensureDefaultRelaysConnected();

                if (this.currentGeohash) {
                    this.connectToGeoRelays(this.currentGeohash);
                }

                setTimeout(() => this.retryPendingDMsOnReconnect(), 2000);
                setTimeout(() => this.flushMeshOutbox && this.flushMeshOutbox(), 2500);
            }
        } catch (error) {
        } finally {
            this.isReconnecting = false;
        }
    },

    _loadQuietList() {
        const load = async () => {
            try {
                const d = await this._storageApiRequest('filter-get', {}, false);
                if (typeof this._setGlobalPmBlocks === 'function') this._setGlobalPmBlocks(d);
                if (typeof this._setGlobalChannelBlocks === 'function') this._setGlobalChannelBlocks(d);
                this._quiet = new Set([].concat(d.p || [], d.e || []));
                this._dropQuietFromView();
                if (typeof this._setGlobalEmojiBlocks === 'function') this._setGlobalEmojiBlocks(d && d.ep, d && d.epu);
            } catch (_) { }
        };
        load();
        if (!this._quietTimer) this._quietTimer = setInterval(load, 600000);
    },

    _quietMessage(m) {
        const q = this._quiet;
        if (!q || !q.size || !m || m.isOwn) return false;
        return q.has(m.pubkey) || q.has(m.id);
    },

    _dropQuietFromView() {
        const q = this._quiet;
        if (!q || !q.size || typeof document === 'undefined') return;
        document.querySelectorAll('.message[data-message-id]').forEach((el) => {
            const d = el.dataset || {};
            if (d.pubkey === this.pubkey) return;
            if (q.has(d.messageId) || q.has(d.pubkey)) el.remove();
        });
    },

    _quietHit(ev) {
        const q = this._quiet;
        if (!q || !q.size) return false;
        if (this.pubkey && q.has(this.pubkey)) return true;
        return !!(ev && (q.has(ev.pubkey) || q.has(ev.id)));
    },

    async connectToRelays() {
        this._bindProxyLink();
        try { if (typeof this.ensureAttestBadge === 'function') this.ensureAttestBadge(); } catch (_) { }
        if (typeof this._botChannelRunsRecover === 'function') this._botChannelRunsRecover();
        try {
            this.initialConnectionInProgress = true;
            this._loadQuietList();
            this.updateConnectionStatus('Connecting...');
            this.startAppRelayWatchdog();

            if (this.useRelayProxy) {
                let poolConnected = false;
                let gaveUp = false;
                for (let attempt = 0; !poolConnected && !gaveUp; attempt++) {
                    try {
                        if (attempt > 0) {
                            const base = Math.min(2000 * Math.pow(2, attempt - 1), 8000);
                            const delay = this._jitter(base);
                            this.updateConnectionStatus(`Reconnecting (attempt ${attempt + 1})...`);
                            await new Promise(r => {
                                const wake = () => {
                                    if (this._launchWaitWake === wake) this._launchWaitWake = null;
                                    clearTimeout(timer);
                                    r();
                                };
                                const timer = setTimeout(wake, delay);
                                this._launchWaitWake = wake;
                            });
                        }
                        await this._connectToRelayPool();
                        poolConnected = true;
                        break;
                    } catch (poolErr) {
                        console.warn(`[NYM] Relay pool attempt ${attempt + 1} failed:`, poolErr.message);
                        if (this._proxyDownFailure(Date.now(), 'pool', 1, this._closeNamesRateLimit(poolErr))) {
                            gaveUp = true;
                            // All retries exhausted: use direct connections and keep retrying the pool in the background.
                            console.warn('[NYM] Relay pool failed, falling back to direct connections');
                            this.useRelayProxy = false;
                            this._poolFallbackActive = true;
                            this._noteAutoFallback();
                            this._schedulePoolReconnectInBackground();
                        }
                    }
                }

                if (this.useRelayProxy && poolConnected) {
                    this.connected = true;
                    this._startPoolShardHealthCheck();
                    this.updateConnectionStatus();

                    this._poolSubscribe();

                    // This is a first connect, which the reconnect paths never cover; without it a fresh login never announces.
                    try { this.schedulePqAnnouncement(); } catch (_) { }
                    try { if (typeof this.ensureAttestBadge === 'function') this.ensureAttestBadge(); } catch (_) { }

                    if (!this.settings.groupChatPMOnlyMode && this.currentChannel) {
                        this._renderChannelTitle(this.currentChannel, this.currentGeohash || this.currentChannel);
                    }

                    setTimeout(() => {
                        this._ensureChatViewMode();
                        if (window.pendingChannel || window.urlChannelRouted) return;
                        if (this._cvActive) return;
                        // Don't override if the user already navigated.
                        if (this.navigationHistory.length > 0) return;
                        if (this.settings.groupChatPMOnlyMode) {
                            this.navigateToLatestPMOrGroup();
                        } else {
                            const pinned = this.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };
                            this.currentChannel = '';
                            this.currentGeohash = '';
                            if (pinned.type === 'geohash' && pinned.geohash) {
                                this.switchChannel(pinned.geohash, pinned.geohash);
                            } else {
                                this.switchChannel('nymchat', 'nymchat');
                            }
                        }
                        this._landingNavSeq = this._navSeq || 0;
                    }, 100);

                    if (this.messageQueue.length > 0) {
                        const queuedMessages = [...this.messageQueue];
                        this.messageQueue = [];
                        queuedMessages.forEach(msg => {
                            try {
                                const parsed = JSON.parse(msg);
                                this.sendToRelay(parsed);
                            } catch (e) { }
                        });
                    }

                    this.initialConnectionInProgress = false;
                    return;
                }
            }

            let initialConnected = false;
            let connectedRelayUrl = null;

            for (const relayUrl of this.defaultRelays) {
                if (this.relayPool.has(relayUrl)) {
                    const relay = this.relayPool.get(relayUrl);
                    if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        initialConnected = true;
                        connectedRelayUrl = relayUrl;
                        break;
                    }
                }
            }

            if (!initialConnected) {
                const initialRelays = this.defaultRelays
                    .filter(url => this.shouldRetryRelay(url))
                    .slice(0, 5);

                if (initialRelays.length > 0) {
                    const connectionPromises = initialRelays.map(relayUrl =>
                        this.connectToRelayWithTimeout(relayUrl, 'relay', 2000).then(() => {
                            const relay = this.relayPool.get(relayUrl);
                            if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                                return relayUrl;
                            }
                            return null;
                        })
                    );

                    const firstSuccessful = await new Promise((resolve) => {
                        let pending = connectionPromises.length;
                        connectionPromises.forEach(p => {
                            p.then(result => {
                                if (result) resolve(result);
                                else {
                                    pending--;
                                    if (pending === 0) resolve(null);
                                }
                            });
                        });
                    });

                    if (firstSuccessful) {
                        initialConnected = true;
                        connectedRelayUrl = firstSuccessful;
                    }
                }

                if (!initialConnected) {
                    const remainingRelays = this.defaultRelays.slice(5);
                    for (const relayUrl of remainingRelays) {
                        if (!this.shouldRetryRelay(relayUrl)) {
                            continue;
                        }

                        await this.connectToRelayWithTimeout(relayUrl, 'relay', 2000);
                        const relay = this.relayPool.get(relayUrl);
                        if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                            initialConnected = true;
                            connectedRelayUrl = relayUrl;
                            break;
                        }
                    }
                }
            }

            if (!initialConnected) {
                throw new Error('Could not connect to any relay');
            }

            this.connected = true;
            if (typeof this._syncComposerConnHint === 'function') this._syncComposerConnHint();

            if (this.messageQueue.length > 0) {
                const queuedMessages = [...this.messageQueue];
                this.messageQueue = [];
                queuedMessages.forEach(msg => {
                    try {
                        const parsed = JSON.parse(msg);
                        this.sendToRelay(parsed);
                    } catch (e) {
                    }
                });
            }

            if (!this.settings.groupChatPMOnlyMode && this.currentChannel) {
                this._renderChannelTitle(this.currentChannel, this.currentGeohash || this.currentChannel);
            }

            this.subscribeToAllRelays();

            // Announce post-quantum capability (see the pool branch above).
            try { this.schedulePqAnnouncement(); } catch (_) { }
            try { if (typeof this.ensureAttestBadge === 'function') this.ensureAttestBadge(); } catch (_) { }

            setTimeout(() => {
                this._ensureChatViewMode();
                // Skip if a URL channel is pending or was already routed.
                if (window.pendingChannel || window.urlChannelRouted) return;
                if (this._cvActive) return;
                // Don't override if the user already navigated.
                if (this.navigationHistory.length > 0) return;

                if (this.settings.groupChatPMOnlyMode) {
                    this.navigateToLatestPMOrGroup();
                } else {
                    const pinned = this.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };
                    this.currentChannel = '';
                    this.currentGeohash = '';

                    if (pinned.type === 'geohash' && pinned.geohash) {
                        this.switchChannel(pinned.geohash, pinned.geohash);
                    } else {
                        this.switchChannel('nymchat', 'nymchat');
                    }
                }
                this._landingNavSeq = this._navSeq || 0;
            }, 100);

            this._coreRelayUrls().forEach(relayUrl => {
                if (!this.relayPool.has(relayUrl) && this.shouldRetryRelay(relayUrl)) {
                    this.connectToRelay(relayUrl, 'relay').then(() => {
                        const r = this.relayPool.get(relayUrl);
                        if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                            this.subscribeToSingleRelay(relayUrl);
                            this.updateConnectionStatus();
                        }
                    });
                }
            });

            if (!this.settings.lowDataMode && !this.settings.groupChatPMOnlyMode) {
                (this._geoRelaysReady || Promise.resolve()).then(() => {
                    const geoRelayUrls = (this.geoRelays || []).map(r => r.url || r).filter(Boolean);
                    for (const relayUrl of geoRelayUrls) {
                        if (!this.relayPool.has(relayUrl) && this.shouldRetryRelay(relayUrl)) {
                            this.connectToRelayWithTimeout(relayUrl, 'relay', this.relayTimeout).then(() => {
                                const r = this.relayPool.get(relayUrl);
                                if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                                    this.subscribeToSingleRelay(relayUrl);
                                    this.updateConnectionStatus();
                                }
                            });
                        }
                    }
                });
            }

            if (!this.settings.lowDataMode && !this.settings.groupChatPMOnlyMode) {
                setTimeout(() => {
                    const relaysToConnect = [...this.allRelayUrls]
                        .filter(url =>
                            !this.relayPool.has(url) &&
                            !this.blacklistedRelays.has(url) &&
                            this.shouldRetryRelay(url))
                        .slice(0, this.maxRelaysForReq);
                    relaysToConnect.forEach((relayUrl, index) => {
                        setTimeout(() => {
                            this.connectToRelayWithTimeout(relayUrl, 'relay', this.relayTimeout).then(() => {
                                const r = this.relayPool.get(relayUrl);
                                if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                                    this.subscribeToSingleRelay(relayUrl);
                                    this.updateConnectionStatus();
                                }
                            });
                        }, index * 100);
                    });
                }, 100);
            }

        } catch (error) {
            this.updateConnectionStatus('Connection Failed');
            this.displaySystemMessage(this.uiText('Failed to connect to relays: {error}', { error: error.message }));

        } finally {
            this.initialConnectionInProgress = false;
            if (typeof this._syncComposerConnHint === 'function') this._syncComposerConnHint();
        }
    },

    // Debounced so bursts of author-list changes don't rebuild every subscription each time.
    _scheduleCriticalResubscribe(delayMs = 750) {
        if (this._criticalResubscribeTimer) {
            clearTimeout(this._criticalResubscribeTimer);
        }
        this._criticalResubscribeTimer = setTimeout(() => {
            this._criticalResubscribeTimer = null;
            try { this.resubscribeAllRelays(); } catch (_) { }
        }, delayMs);
    },

    resubscribeAllRelays() {
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSubscribe();
            return;
        }

        this.relayPool.forEach((relay, url) => {
            if (!relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
            this.closeSubscriptionsForRelay(url);
            this.subscribeToSingleRelay(url);
        });

        // Ephemeral pubkeys use independent REQs (metadata separation).
        this._refreshEphemeralSubscriptions();

        this._resubscribeChannels();
        this._catchUpLiveGap();
    },

    closeSubscriptionsForRelay(relayUrl) {
        const relay = this.relayPool.get(relayUrl);
        if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;

        if (relay.subscriptions) {
            const presence = this._presenceSubId && relay.subscriptions.has(this._presenceSubId) ? this._presenceSubId : null;
            relay.subscriptions.forEach(subId => {
                if (subId === presence) return;
                this._safeWsSend(relay.ws, JSON.stringify(["CLOSE", subId]), { critical: true });
            });
            relay.subscriptions.clear();
            if (presence) relay.subscriptions.add(presence);
        } else {
            relay.subscriptions = new Set();
        }
        if (relay.reqFilters) relay.reqFilters.clear();
    },

    _isGeoOrDiscoveredRelay(relayUrl) {
        const defaultSet = new Set(this._coreRelayUrls());
        return !defaultSet.has(relayUrl);
    },

    subscribeToSingleRelay(relayUrl) {
        if (this.writeOnlyRelays && this.writeOnlyRelays.has(relayUrl)) return;
        const relay = this.relayPool.get(relayUrl);
        if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;

        const since24h = Math.floor(Date.now() / 1000) - 86400;
        const filters = this._isGeoOrDiscoveredRelay(relayUrl) ? this._buildGeoFilters(since24h) : this._buildCriticalFilters(since24h);
        const subId = Math.random().toString(36).substring(2);
        if (!relay.subscriptions) relay.subscriptions = new Set();
        relay.historySubId = null;
        relay.mainSubId = subId;
        relay.scopeSig = this._channelScoped() ? this._scopedChannelKeys().join('\n') : '';
        for (const [id, part] of this._mainReqParts(subId, filters)) this._sendRelayReq(relay, relayUrl, id, part);
        this._sendPresenceSubToRelay(relay);
        this._sbTypingToRelay(relay);
    },

    _sendRelayReq(relay, relayUrl, subId, filters) {
        const payload = this._normalizeReqPayload(['REQ', subId, ...filters]);
        const kept = payload.slice(2);
        if (!kept.length || this._relayRefusesReq(relayUrl, kept)) return false;
        if (!relay.subscriptions) relay.subscriptions = new Set();
        relay.subscriptions.add(subId);
        if (!relay.historySubId) relay.historySubId = subId;
        if (!relay.reqFilters) relay.reqFilters = new Map();
        relay.reqFilters.set(subId, kept);
        this._safeWsSend(relay.ws, JSON.stringify(payload), { critical: true });
        return true;
    },

    _presenceSubWanted() {
        if (this.settings && (this.settings.groupChatPMOnlyMode || this.settings.lowDataMode)) return false;
        return !(typeof document !== 'undefined' && document.hidden);
    },

    _presenceReq() {
        const GP = (typeof self !== 'undefined' && self.NymGeoPresence) || null;
        if (!GP) return null;
        if (!this._presenceSubId) this._presenceSubId = 'gp' + Math.random().toString(36).substring(2);
        return ['REQ', this._presenceSubId, GP.wideFilter(Math.floor(Date.now() / 1000))];
    },

    _sendPresenceSubToRelay(relay) {
        if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
        if (!this._presenceSubWanted()) {
            this._closePresenceSub();
            return;
        }
        const req = this._presenceReq();
        if (!req) return;
        if (!this._presenceSentWs) this._presenceSentWs = new WeakMap();
        if (!relay.subscriptions) relay.subscriptions = new Set();
        if (this._presenceSentWs.get(relay.ws) === req[1] && relay.subscriptions.has(req[1])) return;
        this._presenceSentWs.set(relay.ws, req[1]);
        relay.subscriptions.add(req[1]);
        this._safeWsSend(relay.ws, JSON.stringify(req), { critical: true });
    },

    _sendPresenceSubToPool() {
        if (!this._presenceSubWanted()) {
            this._closePresenceSub();
            return;
        }
        if (!this._presenceReq()) return;
        for (const p of this.poolSockets || []) {
            if (p) this._sendPresenceSubToEntry(p._next || p);
        }
    },

    _sendPresenceSubToEntry(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        if (!this._presenceSubId || !this._presenceSubWanted()) return;
        const req = this._presenceReq();
        if (!req) return;
        if (!this._presenceSentWs) this._presenceSentWs = new WeakMap();
        if (this._presenceSentWs.get(p.ws) === req[1]) return;
        this._presenceSentWs.set(p.ws, req[1]);
        this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(req)), { critical: false });
    },

    _syncPresenceSub() {
        if (!this._presenceSubWanted()) {
            this._closePresenceSub();
            return;
        }
        if (this._presenceSubId) return;
        this._openPresenceSub();
    },

    _openPresenceSub() {
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            if (!this._presenceReq()) return;
            setTimeout(() => this._sendPresenceSubToPool(), 0);
            return;
        }
        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            this._sendPresenceSubToRelay(relay);
        });
    },

    _closePresenceSub() {
        const id = this._presenceSubId;
        if (!id) return;
        this._presenceSubId = null;
        if (this.useRelayProxy && this._isAnyPoolOpen()) this._poolSend(['CLOSE', id]);
        this.relayPool.forEach((relay) => {
            if (!relay || !relay.subscriptions || !relay.subscriptions.has(id)) return;
            relay.subscriptions.delete(id);
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) this._safeWsSend(relay.ws, JSON.stringify(['CLOSE', id]), { critical: true });
        });
    },

    _sendChannelReq(subId, filters, channelKey, channelType) {
        if (!filters || filters.length === 0) return;

        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSend(["REQ", subId, ...filters]);
            return;
        }

        const reqStr = JSON.stringify(this._normalizeReqPayload(["REQ", subId, ...filters]));
        const targets = [];
        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                if (!relay.subscriptions) relay.subscriptions = new Set();
                relay.subscriptions.add(subId);
                targets.push(relay);
            }
        });
        this._broadcastAsync(targets, reqStr, { critical: true });
    },

    // Auto-CLOSEs ~300ms after the first EOSE or after a hard timeout (default 4s).
    _registerBackfillSub(subId, opts) {
        if (!subId) return;
        if (!this._backfillSubs) this._backfillSubs = new Map();
        if (this._backfillSubs.has(subId)) return;
        const timeoutMs = (opts && opts.timeoutMs) || 4000;

        let closed = false;
        const closeNow = () => {
            if (closed) return;
            closed = true;
            if (entry.timer) clearTimeout(entry.timer);
            if (this._backfillSubs) this._backfillSubs.delete(subId);
            const closeMsg = JSON.stringify(["CLOSE", subId]);
            if (this.useRelayProxy && this._isAnyPoolOpen()) {
                for (const p of this.poolSockets) {
                    this._safeWsSend(p.ws, closeMsg, { critical: true });
                }
            } else {
                this.relayPool.forEach((relay) => {
                    if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
                    if (relay.subscriptions && relay.subscriptions.has(subId)) {
                        this._safeWsSend(relay.ws, closeMsg, { critical: true });
                        relay.subscriptions.delete(subId);
                    }
                });
            }
        };
        const entry = { timer: setTimeout(closeNow, timeoutMs), close: closeNow };
        this._backfillSubs.set(subId, entry);
    },

    _relayChannelBackfill(names) {
        if (this.useRelayProxy || this.inPMMode) return;
        const key = String(this.currentGeohash || this.currentChannel || '').toLowerCase();
        if (!key || !Array.isArray(names) || !names.includes(key)) return;
        if (new TextEncoder().encode(key).length > 255) return;
        if (!this._relayBackfilledChannels) this._relayBackfilledChannels = new Set();
        if (this._relayBackfilledChannels.has(key)) return;
        this._relayBackfilledChannels.add(key);
        const since = Math.floor(Date.now() / 1000) - 86400;
        const filters = [
            { kinds: [20000], '#g': [key], since, limit: 200 },
            { kinds: [23333], '#d': [key], since, limit: 200 }
        ];
        this._oneShotReqAcquire(() => {
            const subId = Math.random().toString(36).substring(2);
            this._registerBackfillSub(subId, { timeoutMs: 6000 });
            this._sendChannelReq(subId, filters, key, 'geohash');
            this._waitForEoseOrTimeout(subId, 6000).then(() => {
                this._oneShotReqDone();
                if (typeof this._refreshDirectHistoryNote === 'function') this._refreshDirectHistoryNote([key]);
            });
        });
    },

    _ensureChannelTypingSub(channelKey, channelType, force) {
        if (!channelKey) return;
        if (typeof this.meshGroupOnly === 'function' && this.meshGroupOnly(channelKey)) return;
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(channelKey)) return;
        const isCurrent = channelKey === this.currentChannel || channelKey === this.currentGeohash;
        if (!isCurrent && !force) return;
        if (!this._channelTypingSubs) this._channelTypingSubs = new Map();
        if (this._channelTypingSubs.has(channelKey)) return;

        const sinceNow = Math.floor(Date.now() / 1000);
        const typingTag = this.isValidGeohash(channelKey) ? "#g" : "#d";
        const typingFilter = [{ kinds: [24420, 24421], [typingTag]: [channelKey], since: sinceNow }];
        const typingSubId = Math.random().toString(36).substring(2);
        this._channelTypingSubs.set(channelKey, typingSubId);
        this.channelSubscriptions.set(channelKey, typingSubId);
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolEnsureTypingSubs();
            return;
        }
        this._sendChannelReq(typingSubId, typingFilter, channelKey, channelType);
    },

    _typingWanted(key) {
        if (key === this.currentChannel || key === this.currentGeohash) return true;
        return !!(this._cvActive && Array.isArray(this._cvColumns) && this._cvColumns.some(c => c && c.type === 'channel' && (c.geohash || c.channel) === key));
    },

    _poolTypingOnEntry(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        this._sbTypingToEntry(p);
        if (!this._channelTypingSubs) return;
        if (!p._typingIds) p._typingIds = new Set();
        const sinceNow = Math.floor(Date.now() / 1000);
        for (const [key, subId] of this._channelTypingSubs) {
            if (p._typingIds.has(subId) || !this._typingWanted(key)) continue;
            const tag = this.isValidGeohash(key) ? "#g" : "#d";
            p._typingIds.add(subId);
            this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(["REQ", subId, { kinds: [24420, 24421], [tag]: [key], since: sinceNow }])), { critical: true });
        }
    },

    _poolEnsureTypingSubs() {
        for (const p of this.poolSockets) {
            this._poolTypingOnEntry(p);
            if (p && p._next) this._poolTypingOnEntry(p._next);
        }
    },

    _sbTypingWanted() {
        if (this.settings && (this.settings.groupChatPMOnlyMode || this.settings.lowDataMode)) return false;
        return typeof this.isTypingIndicatorAllowedFor !== 'function' || this.isTypingIndicatorAllowedFor('channel');
    },

    _sbTypingPayload() {
        const id = this._sbTypingSubId;
        if (!id) return null;
        return ['REQ', id, { kinds: [24420], since: Math.floor(Date.now() / 1000) }];
    },

    _channelScoped() {
        return !!(this.settings && this.settings.lowDataMode && !this.settings.groupChatPMOnlyMode && !this.useRelayProxy);
    },

    _scopedChannelKeys() {
        const keys = new Set();
        const blocked = this.blockedChannels instanceof Set ? this.blockedChannels : null;
        const add = (name) => {
            const k = typeof name === 'string' ? name.toLowerCase() : '';
            if (!k || (blocked && blocked.has(k)) || new TextEncoder().encode(k).length > 255) return;
            if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(k)) return;
            if (typeof this.meshGroupOnly === 'function' && this.meshGroupOnly(k)) return;
            keys.add(k);
        };
        add('nymchat');
        add(this.currentGeohash || this.currentChannel);
        if (this._cvActive && Array.isArray(this._cvColumns)) {
            for (const c of this._cvColumns) if (c && c.type === 'channel') add(c.geohash || c.channel);
        }
        for (const c of (this.userJoinedChannels || [])) add(c);
        for (const c of (this.pinnedChannels || [])) add(c);
        const landing = this.pinnedLandingChannel;
        if (landing && landing.type === 'geohash') add(landing.geohash);
        return [...keys].sort();
    },

    _scopedChannelFilters(keys, since, limit) {
        const out = [];
        const push = (list, kind, tag) => {
            for (let i = 0; i < list.length; i += 50) {
                const f = { kinds: [kind], [tag]: list.slice(i, i + 50), since };
                if (limit) f.limit = limit;
                out.push(f);
            }
        };
        push(keys.filter((k) => this.isValidGeohash(k)), 20000, '#g');
        push(keys.filter((k) => !this.isValidGeohash(k)), 23333, '#d');
        return out;
    },

    _scheduleChannelScopeSync() {
        if (this._channelScopeTimer) return;
        this._channelScopeTimer = setTimeout(() => {
            this._channelScopeTimer = null;
            this._syncChannelScope();
        }, 250);
    },

    _syncChannelScope() {
        if (this.useRelayProxy || !this.relayPool) return;
        const keys = this._channelScoped() ? this._scopedChannelKeys() : null;
        const sig = keys ? keys.join('\n') : '';
        const missing = new Set();
        const now = Math.floor(Date.now() / 1000);
        this.relayPool.forEach((relay, url) => {
            if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN || !relay.mainSubId) return;
            if (relay.scopeSig === sig) return;
            const had = relay.scopeSig ? new Set(relay.scopeSig.split('\n')) : null;
            if (keys && had) for (const k of keys) if (!had.has(k)) missing.add(k);
            const filters = this._buildCriticalFilters(now - 86400).filter((f) => this._isChannelFilter(f));
            if (keys) for (const f of filters) f.since = now - 120;
            const parts = this._mainReqParts(relay.mainSubId, filters);
            const keep = new Set(parts.map((p) => p[0]));
            for (const id of [...(relay.subscriptions || [])]) {
                if (!String(id).startsWith(relay.mainSubId + '~g') || keep.has(id)) continue;
                relay.subscriptions.delete(id);
                if (relay.reqFilters) relay.reqFilters.delete(id);
                this._safeWsSend(relay.ws, JSON.stringify(['CLOSE', id]), { critical: true });
            }
            for (const [id, part] of parts) this._sendRelayReq(relay, url, id, part);
            relay.scopeSig = sig;
        });
        if (missing.size) this._scopedChannelHistory([...missing]);
    },

    _scopedChannelHistory(names) {
        const filters = this._scopedChannelFilters(names, Math.floor(Date.now() / 1000) - 86400, 200);
        this._oneShotReqAcquire(() => {
            const subId = Math.random().toString(36).substring(2);
            this._registerBackfillSub(subId, { timeoutMs: 6000 });
            this._sendChannelReq(subId, filters, names[0], 'geohash');
            this._waitForEoseOrTimeout(subId, 6000).then(() => this._oneShotReqDone());
        });
    },

    _scheduleSidebarTypingSync() {
        this._scheduleChannelScopeSync();
        if (this._sbTypingTimer) return;
        this._sbTypingTimer = setTimeout(() => {
            this._sbTypingTimer = null;
            this._syncSidebarTypingSub();
        }, 250);
    },

    _syncSidebarTypingSub() {
        if (!this._sbTypingWanted()) {
            this._closeSidebarTypingSub();
            return;
        }
        if (!this._sbTypingSubId) this._sbTypingSubId = 'sbt' + Math.random().toString(36).substring(2);
        this._sbTypingResend();
    },

    _sbTypingResend() {
        if (!this._sbTypingSubId) return;
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            for (const p of this.poolSockets || []) {
                if (!p) continue;
                this._sbTypingToEntry(p);
                if (p._next) this._sbTypingToEntry(p._next);
            }
            return;
        }
        if (!this.relayPool) return;
        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            this._sbTypingToRelay(relay);
        });
    },

    _sbTypingToRelay(relay) {
        if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
        const id = this._sbTypingSubId;
        if (!id) return;
        if (!relay.subscriptions) relay.subscriptions = new Set();
        if (relay.subscriptions.has(id)) return;
        const req = this._sbTypingPayload();
        if (!req) return;
        relay.subscriptions.add(id);
        this._safeWsSend(relay.ws, JSON.stringify(this._normalizeReqPayload(req)), { critical: true });
    },

    _sbTypingToEntry(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        const id = this._sbTypingSubId;
        if (!id) return;
        if (!p._typingIds) p._typingIds = new Set();
        if (p._typingIds.has(id)) return;
        const req = this._sbTypingPayload();
        if (!req) return;
        p._typingIds.add(id);
        this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(req)), { critical: true });
    },

    _closeSidebarTypingSub() {
        const id = this._sbTypingSubId;
        this._sbTypingSubId = null;
        if (!id) return;
        const closeMsg = JSON.stringify(['CLOSE', id]);
        for (const p of this.poolSockets || []) {
            for (const k of [p, p && p._next]) {
                if (!k || !k._typingIds || !k._typingIds.has(id)) continue;
                k._typingIds.delete(id);
                if (k.ws && k.ws.readyState === WebSocket.OPEN) this._safeWsSend(k.ws, closeMsg, { critical: true });
            }
        }
        if (!this.relayPool) return;
        this.relayPool.forEach((relay) => {
            if (!relay || !relay.subscriptions || !relay.subscriptions.has(id)) return;
            relay.subscriptions.delete(id);
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) this._safeWsSend(relay.ws, closeMsg, { critical: true });
        });
    },

    // Kind 20000 is ephemeral and not stored, so only open a typing sub for the viewed channel.
    subscribeToChannelTargeted(channelKey, channelType) {
        if (this._channelScoped()) this._scheduleChannelScopeSync();
        if (this.channelLoadedFromRelays.has(channelKey)) {
            this._ensureChannelTypingSub(channelKey, channelType);
            return;
        }
        this.channelLoadedFromRelays.add(channelKey);
        this._ensureChannelTypingSub(channelKey, channelType);
    },

    // No-op: per-channel backfill REQs spammed relays; the broad kind-20000 sub covers stored events.
    subscribeToChannelBatch(channels) {
        if (!channels || channels.length === 0) return;
        channels.forEach(({ key }) => {
            if (key) this.channelLoadedFromRelays.add(key);
        });
    },

    loadChannelFromRelays(channelKey, channelType) {
        if (this._channelScoped()) this._scheduleChannelScopeSync();
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(channelKey)) return;
        if (typeof this.meshGroupOnly === 'function' && this.meshGroupOnly(channelKey)) return;
        if (this.channelLoadedFromRelays.has(channelKey)) {
            this._ensureChannelTypingSub(channelKey, channelType);
            return;
        }

        // Storage key uses a # prefix for every channel with a g-tag.
        const storageKey = `#${channelKey}`;
        const currentMessages = this.messages.get(storageKey) || [];
        const enough = typeof this._visibleAtLeast === 'function' ? this._visibleAtLeast(currentMessages, 50) : currentMessages.length >= 50;

        if (!enough) {
            this._queueChannelSubscription(channelKey, channelType);
        } else {
            this.channelLoadedFromRelays.add(channelKey);
        }
    },

    async connectToRelayWithTimeout(relayUrl, type, timeout) {
        return Promise.race([
            this.connectToRelay(relayUrl, type),
            new Promise(resolve => setTimeout(resolve, timeout))
        ]);
    },

    shouldRetryRelay(relayUrl) {
        if (relayUrl === this.appRelay) return true;
        if (this.isRelayBlocked(relayUrl)) return false;

        if (this.relayPool.size > 0) {
            const s = this._getRelayStats().get(relayUrl);
            if (s && s.fails >= 3) {
                const coolDown = Math.min(
                    5 * 60 * 1000 * Math.pow(2, s.fails - 3),
                    this._directRepairOn() ? DIRECT_REPAIR_SLOW_MS : 6 * 60 * 60 * 1000
                );
                if (Date.now() - s.lastFail < coolDown) return false;
            }
        }

        const failedAttempt = this.failedRelays.get(relayUrl);
        if (!failedAttempt) return true;
        return Date.now() - failedAttempt > this.relayRetryDelay;
    },

    _directRepairOn() {
        return !(this.settings && this.settings.lowDataMode);
    },

    _relayDialable(relayUrl) {
        if (this.blacklistedRelays.has(relayUrl) && !this.isBlacklistExpired(relayUrl)) return false;
        return this.shouldRetryRelay(relayUrl);
    },

    _forgetRelayFailures() {
        if (!this._directRepairOn()) return;
        const stats = this._getRelayStats();
        let changed = false;
        for (const s of stats.values()) {
            if (s && s.fails > 0) {
                s.fails = 0;
                changed = true;
            }
        }
        if (changed) this._saveRelayStats();
    },

    trackRelayFailure(relayUrl) {
        this.failedRelays.set(relayUrl, Date.now());
        if (navigator.onLine === false) return;
        const stats = this._getRelayStats();
        const s = stats.get(relayUrl) || { fails: 0, lastFail: 0, lastOk: 0 };
        s.fails++;
        s.lastFail = Date.now();
        stats.set(relayUrl, s);
        this._saveRelayStats();
    },

    clearRelayFailure(relayUrl) {
        this.failedRelays.delete(relayUrl);
        const stats = this._getRelayStats();
        const s = stats.get(relayUrl);
        if (s && s.fails > 0) {
            s.fails = 0;
            s.lastOk = Date.now();
            this._saveRelayStats();
        }
    },

    _getRelayStats() {
        if (!this._relayStatsMap) {
            this._relayStatsMap = new Map();
            try {
                const raw = JSON.parse(localStorage.getItem('nym_relay_stats') || '{}');
                for (const [url, s] of Object.entries(raw)) {
                    if (s && typeof s === 'object') this._relayStatsMap.set(url, s);
                }
            } catch (_) { }
        }
        return this._relayStatsMap;
    },

    _saveRelayStats() {
        if (this._relayStatsSaveTimer) return;
        this._relayStatsSaveTimer = setTimeout(() => {
            this._relayStatsSaveTimer = null;
            try {
                let stats = this._getRelayStats();
                // Keep the map bounded: drop the stalest entries past 200.
                if (stats.size > 200) {
                    const recency = (s) => Math.max(s.lastFail || 0, s.lastOk || 0);
                    stats = this._relayStatsMap = new Map(
                        [...stats.entries()]
                            .sort((a, b) => recency(b[1]) - recency(a[1]))
                            .slice(0, 200)
                    );
                }
                localStorage.setItem('nym_relay_stats', JSON.stringify(Object.fromEntries(stats)));
            } catch (_) { }
        }, 3000);
    },

    // True on the app's own domain, where the browser can reach wss://relay.nymchat.app directly.
    _d1Backed() {
        return !!(this._getApiHost && this._getApiHost()) && !!this.useRelayProxy;
    },

    _pmD1Restores() {
        return this._d1Backed() && typeof this._pmArchiveAllowed === 'function' && this._pmArchiveAllowed()
            && !(this._pmD1DownPks && this._pmD1DownPks.has(this.pubkey));
    },

    _pmRelayBackfill() {
        if (typeof this.pubkey !== 'string' || !this.pubkey) return null;
        const subId = 'nym-gap-' + Math.random().toString(36).slice(2, 12);
        this.sendRequestToAllRelays(['REQ', subId, { kinds: [1059], '#p': [this.pubkey], limit: this._giftWrapCatchUpLimit }]);
        setTimeout(() => {
            try { this.sendRequestToAllRelays(['CLOSE', subId]); } catch (_) { }
        }, this._giftWrapCatchUpWindowMs);
        return subId;
    },

    _ensureChatViewMode() {
        if (this._cvActive || !this.settings || this.settings.chatViewMode !== 'columns') return;
        if (typeof this.applyChatViewMode === 'function') this.applyChatViewMode('columns');
    },

    _afterTransportSwitch() {
        this._ephSubscribedPks = new Set();
        this._lastResubscribeAt = 0;
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSubscribe();
        } else {
            this._refreshEphemeralSubscriptions();
            this._resubscribeChannels();
            this._catchUpLiveGap();
        }
        this.retryPendingDMsOnReconnect();
        this._ensureChatViewMode();
        if (this._cvActive && typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile(0);
        this.updateConnectionStatus();
    },

    _getApiHost() {
        try {
            const p = window.location.protocol;
            if (p === 'https:' || p === 'http:') return window.location.host || null;
        } catch (_) {}
        return null;
    },

    PROXY_DOWN: { minFailures: 4, windowMs: 45000, resumeGraceMs: 10000, maxGapMs: 20000 },
    RESTORE_EVERY_MS: 30000,
    RELAY_SWITCH_LIMIT_MS: 25000,

    _proxyLinkState() {
        if (!this._proxyLink) this._proxyLink = { foreground: true, online: true, graceUntil: 0, epoch: 0 };
        return this._proxyLink;
    },

    _proxyLinkPaused() {
        const l = this._proxyLinkState();
        l.foreground = false;
        l.epoch++;
    },

    _proxyLinkResumed(now) {
        const l = this._proxyLinkState();
        l.foreground = true;
        l.graceUntil = now + this.PROXY_DOWN.resumeGraceMs;
        l.epoch++;
        this._cutFramelessWaits();
    },

    _cutFramelessWaits() {
        if (!this.useRelayProxy) return;
        const waits = [];
        if (this._poolBackoffWait) {
            clearTimeout(this._poolBackoffWait.timer);
            this._poolBackoffWait = null;
            this._poolBackoffStep = 0;
            this._poolReconnecting = false;
            this._schedulePoolReconnect({ quick: true, closed: true });
        }
        if (this._shardBackoffWaits) {
            for (const [id, w] of [...this._shardBackoffWaits]) {
                if (!w.frameless) continue;
                waits.push(w);
                this._shardBackoffWaits.delete(id);
                if (this._shardBackoffStep) this._shardBackoffStep.delete(id);
            }
        }
        for (const w of waits) {
            clearTimeout(w.timer);
            w.fire();
        }
    },

    _cutShardWaits() {
        if (!this.useRelayProxy || !this._shardBackoffWaits) return;
        const waits = [];
        for (const [id, w] of [...this._shardBackoffWaits]) {
            if (w.rateLimited || w.frameless) continue;
            if (this._shardBackoffStep && (this._shardBackoffStep.get(id) || 0) >= RATE_LIMIT_RECONNECT_STEP) continue;
            waits.push(w);
            this._shardBackoffWaits.delete(id);
        }
        for (const w of waits) {
            clearTimeout(w.timer);
            w.fire();
        }
    },

    _proxyLinkOffline() {
        const l = this._proxyLinkState();
        l.online = false;
        l.epoch++;
    },

    _proxyLinkOnline(now) {
        const l = this._proxyLinkState();
        l.online = true;
        l.graceUntil = now + this.PROXY_DOWN.resumeGraceMs;
        l.epoch++;
        this._cutFramelessWaits();
        this._cutShardWaits();
        if (this._launchWaitWake) this._launchWaitWake();
    },

    _proxyDownSuccess() {
        this._proxyDown = null;
    },

    _proxyDownFailure(now, shard, shardCount, rateLimited) {
        const l = this._proxyLinkState();
        const counts = l.foreground && l.online && now >= (l.graceUntil || 0);
        if (rateLimited || !counts) {
            this._proxyDown = null;
            return false;
        }
        let d = this._proxyDown;
        if (!d || d.epoch !== l.epoch) {
            d = this._proxyDown = { failures: 0, shards: new Set(), span: 0, lastAt: null, epoch: l.epoch };
        }
        if (d.lastAt !== null && now >= d.lastAt) d.span += Math.min(now - d.lastAt, this.PROXY_DOWN.maxGapMs);
        d.lastAt = now;
        d.failures++;
        d.shards.add(shard);
        if (d.failures < this.PROXY_DOWN.minFailures || d.span < this.PROXY_DOWN.windowMs) return false;
        return shardCount <= 1 || d.shards.size >= 2;
    },

    _closeNamesRateLimit(x) {
        if (!x) return false;
        const s = typeof x === 'string' ? x : [x.reason, x.message].filter(Boolean).join(' ');
        return /rate.?limit|too many (connections|requests)|\b429\b/i.test(s);
    },

    _bindProxyLink() {
        if (this._proxyLinkBound || typeof document === 'undefined' || typeof window === 'undefined') return;
        this._proxyLinkBound = true;
        if (document.visibilityState === 'hidden') this._proxyLinkPaused();
        if (navigator.onLine === false) this._proxyLinkOffline();
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') this._proxyLinkResumed(Date.now());
            else this._proxyLinkPaused();
        });
        window.addEventListener('pagehide', () => this._proxyLinkPaused());
        window.addEventListener('pageshow', () => this._proxyLinkResumed(Date.now()));
        window.addEventListener('offline', () => this._proxyLinkOffline());
        window.addEventListener('online', () => this._proxyLinkOnline(Date.now()));
    },

    _fallbackToDirectConnections() {
        if (!this.useRelayProxy) return;

        this._stopPoolShardHealthCheck();

        for (const p of this.poolSockets) {
            p._closing = true;
            try { if (p.ws) p.ws.close(); } catch (_) { }
        }
        this.poolSockets = [];
        this.poolSocket = null;
        this.poolConnectedRelays = [];
        this.poolReady = false;
        this.relayPool.clear();
        if (this._poolRelayLastSeen) this._poolRelayLastSeen.clear();
        this._poolReconnecting = false;
        this._poolReconnectRetries = 0;
        this._proxyDown = null;
        if (this._poolBackoffWait) clearTimeout(this._poolBackoffWait.timer);
        this._poolBackoffWait = null;
        if (this._shardBackoffWaits) {
            for (const w of this._shardBackoffWaits.values()) clearTimeout(w.timer);
            this._shardBackoffWaits.clear();
        }
        if (this._shardReconnecting) this._shardReconnecting.clear();

        this.useRelayProxy = false;
        this._poolFallbackActive = true;
        this._noteAutoFallback();
        console.warn('[NYM] Pool mode disabled, switching to direct relay connections');

        Promise.resolve(this.reconnectToBroadcastRelays()).catch(() => { }).then(() => {
            if (!this.useRelayProxy) this._afterTransportSwitch();
        });
        // Fallback sessions still need geo neighbourhoods for the geo-origin gate.
        this.ensureGeoRelayCoverage();
        if (this.currentGeohash) {
            this.connectToGeoRelays(this.currentGeohash);
        }

        this._schedulePoolReconnectInBackground();
    },

    _restoreDelay() {
        const n = this._bgPoolReconnectAttempts || 0;
        if (n <= 0) return 15000;
        const background = !!this._proxyLink && this._proxyLink.foreground === false;
        const cap = background ? 120000 : this.RESTORE_EVERY_MS;
        const base = Math.min(15000 * Math.pow(2, Math.min(n - 1, 3)), cap);
        return Math.floor(base * (0.5 + Math.random() * 0.5));
    },

    _schedulePoolReconnectInBackground(immediate = false, manual = false) {
        if (!this._poolFallbackActive) return null;
        if (!this._getApiHost()) return null;
        if (this._bgPoolReconnectInFlight) return this._restoreAttempt || null;

        if (this._bgPoolReconnectTimer) {
            if (!immediate) return;
            clearTimeout(this._bgPoolReconnectTimer);
            this._bgPoolReconnectTimer = null;
        }

        if (typeof this._bgPoolReconnectAttempts !== 'number') {
            this._bgPoolReconnectAttempts = 0;
        }

        const tryRestore = (byHand) => {
            this._bgPoolReconnectTimer = null;
            if (!this._poolFallbackActive) return null;
            if (byHand !== true && !navigator.onLine) {
                this._bgPoolReconnectAttempts = 0;
                this._bgPoolReconnectTimer = setTimeout(tryRestore, this._restoreDelay());
                return null;
            }

            this._bgPoolReconnectAttempts++;
            const wasRemoteApiFailed = this._remoteApiFailed;
            this._remoteApiFailed = false;
            this.useRelayProxy = true;
            this._poolConnecting = false;
            this._poolReconnecting = false;
            this._bgPoolReconnectInFlight = true;

            const attempt = this._connectToRelayPool({ confirm: true })
                .then(() => {
                    this._bgPoolReconnectInFlight = false;
                    if (this._userDirectMode) {
                        this._dropPoolSockets();
                        this.useRelayProxy = false;
                        return;
                    }
                    this._bgPoolReconnectAttempts = 0;
                    this._poolFallbackActive = false;
                    console.log('[NYM] Pool mode restored');
                    this._fallbackNoticeEpisode = false;
                    this._startPoolShardHealthCheck();
                    this.relayPool.forEach((relay) => {
                        try { if (relay.ws) relay.ws.close(); } catch (_) { }
                    });
                    this.relayPool.clear();
                    this._afterTransportSwitch();
                    return 'done';
                })
                .catch(() => {
                    this._bgPoolReconnectInFlight = false;
                    this._remoteApiFailed = wasRemoteApiFailed;
                    this.useRelayProxy = false;
                    if (!this._poolFallbackActive) return;
                    this._recoverFromEdgeChallenge().catch(() => { });
                    this._bgPoolReconnectTimer = setTimeout(tryRestore, this._restoreDelay());
                    return byHand === true && !navigator.onLine ? 'offline' : 'proxyUnreachable';
                })
                .then((outcome) => {
                    if (this._restoreAttempt === attempt) this._restoreAttempt = null;
                    return outcome || 'busy';
                });
            this._restoreAttempt = attempt;
            return attempt;
        };

        if (manual) {
            if (this._bgPoolReconnectTimer) clearTimeout(this._bgPoolReconnectTimer);
            this._bgPoolReconnectTimer = null;
            return tryRestore(true);
        }
        const initialDelay = immediate ? 0 : 15000;
        this._bgPoolReconnectTimer = setTimeout(tryRestore, initialDelay);
        return null;
    },

    fallbackNoticeEnabled() {
        try { return localStorage.getItem('nym_relay_fallback_notice_off') !== 'true'; } catch (_) { return true; }
    },

    setFallbackNoticeEnabled(on) {
        try {
            if (on) localStorage.removeItem('nym_relay_fallback_notice_off');
            else localStorage.setItem('nym_relay_fallback_notice_off', 'true');
        } catch (_) { }
        this._syncFallbackNoticeToggle();
    },

    _syncFallbackNoticeToggle() {
        if (typeof document === 'undefined') return;
        const sel = document.getElementById('fallbackNoticeToggle');
        if (sel) sel.checked = this.fallbackNoticeEnabled();
    },

    _noteAutoFallback() {
        if (this._userDirectMode || this._fallbackNoticeEpisode) return;
        this._fallbackNoticeEpisode = true;
        if (!this.fallbackNoticeEnabled() || typeof this.showToast !== 'function') return;
        const ui = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
        this.showToast(ui('Direct relay connections: the proxy was unreachable, so relays can see your IP address. The app will switch back when it recovers.'), {
            kind: 'info',
            action: ui("Don't show again"),
            onAction: () => this.setFallbackNoticeEnabled(false)
        });
    },

    _readUserDirectPref() {
        try { return localStorage.getItem('nym_relay_direct_mode') === 'true'; } catch (_) { return false; }
    },

    _writeUserDirectPref(direct) {
        try {
            if (direct) localStorage.setItem('nym_relay_direct_mode', 'true');
            else localStorage.removeItem('nym_relay_direct_mode');
        } catch (_) { }
    },

    _relayDirectAcknowledged() {
        try { return localStorage.getItem('nym_relay_direct_ack') === 'true'; } catch (_) { return false; }
    },

    _acknowledgeRelayDirect() {
        try { localStorage.setItem('nym_relay_direct_ack', 'true'); } catch (_) { }
    },

    _initRelayTransportMode() {
        this._syncFallbackNoticeToggle();
        const host = !!this._getApiHost();
        this._userDirectMode = host && this._readUserDirectPref();
        this.useRelayProxy = host && !this._userDirectMode;
    },

    canSwitchRelayTransport() {
        return !!this._getApiHost();
    },

    _stopPoolReconnectInBackground() {
        if (this._bgPoolReconnectTimer) {
            clearTimeout(this._bgPoolReconnectTimer);
            this._bgPoolReconnectTimer = null;
        }
        this._bgPoolReconnectAttempts = 0;
    },

    _dropPoolSockets(sockets) {
        const list = sockets || this.poolSockets.slice();
        for (const p of list) {
            p._closing = true;
            try { if (p.ws) p.ws.close(); } catch (_) { }
        }
        this.poolSockets = this.poolSockets.filter(p => !list.includes(p));
        if (!this.poolSockets.length) {
            this.poolSocket = null;
            this.poolConnectedRelays = [];
            this.poolReady = false;
            if (this._poolRelayLastSeen) this._poolRelayLastSeen.clear();
        }
    },

    async setUserDirectMode(direct) {
        if (!this.canSwitchRelayTransport()) return 'failed';
        this._writeUserDirectPref(!!direct);
        this._fallbackNoticeEpisode = !direct;
        if (direct) {
            this._userDirectMode = true;
            this._poolFallbackActive = false;
            this._stopPoolReconnectInBackground();
            if (this.useRelayProxy) await this._switchPoolToDirect();
            else for (const u of this._addedRelaysInUse()) this._connectAddedRelay(u);
            this.startAppRelayWatchdog();
            this.ensureAppRelayConnected();
            this.updateConnectionStatus();
            return this.useRelayProxy ? 'failed' : 'done';
        }
        this._userDirectMode = false;
        if (this.useRelayProxy) return 'done';
        this._poolFallbackActive = true;
        this._dropAddedDirect();
        return this.retryProxyNow(true);
    },

    relayTransportAction() {
        if (!this.canSwitchRelayTransport()) return null;
        if (this._userDirectMode) return 'proxy';
        if (this._poolFallbackActive) return 'retry';
        return 'direct';
    },

    relayTransportActions() {
        const action = this.relayTransportAction();
        if (!action) return [];
        return action === 'retry' ? ['retry', 'direct'] : [action];
    },

    relayTransportBusy() {
        return !!this._relayTransportSwitching || (this._poolFallbackActive === true && this._bgPoolReconnectInFlight === true);
    },

    relayTransportNote() {
        if (this.relayTransportBusy()) return 'switching';
        const n = this._relayTransportNote;
        if (!n || this._relayTransportNoteFor !== this.relayTransportAction()) return '';
        return n;
    },

    async requestRelayTransportToggle(which) {
        if (this._relayTransportSwitching) return false;
        const actions = this.relayTransportActions();
        const action = which || actions[0];
        if (!actions.includes(action)) return false;
        if (action === 'direct' && !this._relayDirectAcknowledged()) {
            const ui = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
            const message = ui("Nymchat will disconnect from the relay pool proxy and connect to each relay directly. Images, videos, voice messages, avatars, custom emoji, GIFs and link previews will also load straight from the sites that host them, and uploads will go straight to them. Relays and those sites will see your IP address, and the proxy's spam filtering won't apply. You can switch back anytime from Network Stats.");
            let ok;
            if (typeof window.showAppConfirm === 'function') {
                const res = await window.showAppConfirm(message, { title: ui('Use direct connections?'), okLabel: ui('Use direct') });
                ok = (res && typeof res === 'object') ? res.confirmed : res;
            } else {
                ok = typeof window.confirm === 'function' ? window.confirm(message) : true;
            }
            if (!ok) return false;
            this._acknowledgeRelayDirect();
        }
        this._relayTransportSwitching = true;
        this._relayTransportNote = '';
        let outcome;
        let limit = null;
        try {
            const run = action === 'retry'
                ? this.retryProxyNow(true)
                : this.setUserDirectMode(action === 'direct');
            outcome = await Promise.race([
                Promise.resolve(run).catch(() => 'failed'),
                new Promise((resolve) => { limit = setTimeout(() => resolve('failed'), this.RELAY_SWITCH_LIMIT_MS); }),
            ]);
        } catch (_) {
            outcome = 'failed';
        } finally {
            if (limit) clearTimeout(limit);
            this._relayTransportSwitching = false;
        }
        if (outcome === 'done' || outcome === 'busy') {
            this._relayTransportNote = '';
            return outcome === 'done';
        }
        this._relayTransportNote = outcome === 'proxyUnreachable' || outcome === 'offline' ? outcome : 'failed';
        this._relayTransportNoteFor = this.relayTransportAction();
        return false;
    },

    retryProxyNow(manual = false) {
        if (this._userDirectMode || !this._poolFallbackActive) {
            return Promise.resolve(this.useRelayProxy ? 'done' : 'busy');
        }
        if (this._bgPoolReconnectInFlight) return Promise.resolve(this._restoreAttempt || 'busy');
        return Promise.resolve(this._schedulePoolReconnectInBackground(true, manual === true) || 'busy');
    },

    async _switchPoolToDirect() {
        if (!this.useRelayProxy) return;
        this._stopPoolShardHealthCheck();
        const old = this.poolSockets.slice();
        const oldWs = new Set(old.map(p => p.ws).filter(Boolean));
        if (this.poolSocket) oldWs.add(this.poolSocket);
        for (const p of old) p._draining = true;
        for (const [url, entry] of [...this.relayPool]) {
            if (entry && oldWs.has(entry.ws)) this.relayPool.delete(url);
        }
        if (this._poolRelayLastSeen) this._poolRelayLastSeen.clear();
        this._poolReconnecting = false;
        this._poolReconnectRetries = 0;
        this.useRelayProxy = false;
        try { await this.reconnectToBroadcastRelays(); } catch (_) { }
        this.ensureGeoRelayCoverage();
        if (this.currentGeohash) this.connectToGeoRelays(this.currentGeohash);
        this._dropPoolSockets(old);
        for (const [url, entry] of [...this.relayPool]) {
            if (entry && oldWs.has(entry.ws)) this.relayPool.delete(url);
        }
        if (!this.useRelayProxy) this._afterTransportSwitch();
    },

    _getProxiedRelayUrl(relayUrl) {
        const host = this._getApiHost();
        if (!this.useRelayProxy || !host) return relayUrl;
        return `wss://${host}/api/relay?relay=${encodeURIComponent(relayUrl)}`;
    },

    _getRelayPoolUrl() {
        const host = this._getApiHost();
        if (!host) return null;
        return `wss://${host}/api/relay-pool`;
    },

    _isAnyPoolOpen() {
        return this.poolSockets.some(p => p.ws && p.ws.readyState === WebSocket.OPEN);
    },

    _isAnyWorkerPoolOpen() {
        return this.poolSockets.some(p => p.ws && p.ws.readyState === WebSocket.OPEN);
    },

    // Stable role-keyed shard ids so membership doesn't reshuffle as geo/discovered relays load.
    _shardRelaysByRole(allRelays, geoRelayUrls, dmRelays) {
        if (this.settings && this.settings.groupChatPMOnlyMode) {
            allRelays = this.defaultRelays;
            geoRelayUrls = [];
        } else if (this.settings && this.settings.lowDataMode) {
            allRelays = this.defaultRelays;
        }
        const blocked = new Set(['wss://relay.nosflare.com', 'wss://relay.nostraddress.com', 'wss://nostr-server-production.up.railway.app']);
        const permanent = this._permanentBlacklist || new Set();
        const isValid = (url) => typeof url === 'string' && url.startsWith('wss://') && !blocked.has(url);

        const geoSet = new Set((geoRelayUrls || []).filter(isValid));
        const appRelay = this.appRelay;
        const appValid = appRelay && isValid(appRelay);

        // Critical = default relays (+ DM relays), excluding the app relay.
        const critical = [...new Set([...this.defaultRelays, ...(dmRelays || [])])]
            .filter(url => isValid(url) && url !== appRelay);

        const reservedSet = new Set(critical);
        if (appValid) reservedSet.add(appRelay);

        const added = (typeof this._addedRelaysInUse === 'function' ? this._addedRelaysInUse() : [])
            .filter(url => isValid(url) && !reservedSet.has(url));
        for (const url of added) reservedSet.add(url);

        const geo = [...geoSet].filter(url => !reservedSet.has(url));

        const geoForDiscovered = new Set(geo);
        const claimedCanon = new Set([...reservedSet, ...geoForDiscovered].map(u => this._canonicalRelayUrl(u)));
        const seenDiscoveredCanon = new Set();
        const discovered = [...new Set(allRelays || [])].filter(url => {
            if (!isValid(url) || reservedSet.has(url) || geoForDiscovered.has(url)) return false;
            const canon = this._canonicalRelayUrl(url);
            if (claimedCanon.has(canon) || seenDiscoveredCanon.has(canon)) return false;
            seenDiscoveredCanon.add(canon);
            return true;
        });

        const chunkArray = (arr, size) => {
            const chunks = [];
            for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
            return chunks;
        };

        const size = this.RELAYS_PER_WORKER || 50;
        const shards = [];

        // Dedicated app relay shard so the default relays always have a live socket via the proxy.
        if (appValid) {
            shards.push({ id: 'app-0', role: 'critical', relays: [appRelay], dmRelays: [appRelay] });
        }

        const criticalDmRelays = (dmRelays || []).filter(url => isValid(url) && url !== appRelay);
        chunkArray(critical, size).forEach((chunk, i) => {
            shards.push({ id: `critical-${i}`, role: 'critical', relays: chunk, dmRelays: i === 0 ? criticalDmRelays : [] });
        });

        chunkArray(added, size).forEach((chunk, i) => {
            shards.push({ id: `added-${i}`, role: 'added', relays: chunk, dmRelays: chunk.slice() });
        });

        chunkArray(geo, size).forEach((chunk, i) => {
            shards.push({ id: `geo-${i}`, role: 'geo', relays: chunk, dmRelays: [] });
        });

        chunkArray(discovered, size).forEach((chunk, i) => {
            shards.push({ id: `discovered-${i}`, role: 'discovered', relays: chunk, dmRelays: [] });
        });

        const kept = NymRelayBlock.filterShards(NymRelayBlock.filterShards(shards, permanent), this._blockedRelaySet());
        if (kept.length === 0) kept.push({ id: 'critical-0', role: 'critical', relays: [], dmRelays: [] });
        return kept;
    },
    _poolAddMessageListener(handler) {
        for (const p of this.poolSockets) {
            if (p.ws) p.ws.addEventListener('message', handler);
        }
    },

    _poolRemoveMessageListener(handler) {
        for (const p of this.poolSockets) {
            if (p.ws) {
                try { p.ws.removeEventListener('message', handler); } catch (_) { }
            }
        }
    },

    async _edgeChallengePending() {
        if (!this._getApiHost()) return false;
        try {
            const resp = await fetch('/bundle-hash.txt?t=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' });
            const challenged = resp.headers.get('cf-mitigated') === 'challenge';
            this._edgeHttpPasses = !challenged && resp.ok;
            return challenged;
        } catch (_) {
            return false;
        }
    },

    _reloadForEdgeChallenge() {
        const key = 'nym_edge_challenge_reloads';
        const now = Date.now();
        let times = [];
        try { times = JSON.parse(sessionStorage.getItem(key) || '[]'); } catch (_) { times = []; }
        if (!Array.isArray(times)) times = [];
        times = times.filter((t) => typeof t === 'number' && now - t < EDGE_CHALLENGE_RELOAD_WINDOW_MS);
        if (times.length && now - times[times.length - 1] < EDGE_CHALLENGE_RELOAD_MIN_MS) return false;
        if (times.length >= EDGE_CHALLENGE_RELOAD_MAX) return false;
        times.push(now);
        try { sessionStorage.setItem(key, JSON.stringify(times)); } catch (_) { }
        location.reload();
        return true;
    },

    async _logEdgeTrace() {
        try {
            const resp = await fetch('/cdn-cgi/trace', { cache: 'no-store', credentials: 'same-origin' });
            const text = await resp.text();
            const pick = (k) => (text.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1] || '-';
            console.warn(`[NYM] This page reaches the edge as ip=${pick('ip')} over ${pick('http')} (colo ${pick('colo')}); compare with the address on the refused socket's event.`);
        } catch (_) { }
    },

    _noteServerClock(resp, opts) {
        if (!resp || !resp.headers || typeof resp.headers.get !== 'function') return;
        if (!opts || String(opts.method || '').toUpperCase() !== 'POST') return;
        const at = Date.parse(resp.headers.get('date') || '');
        if (!Number.isFinite(at)) return;
        const age = Number(resp.headers.get('age'));
        const ahead = Date.now() - (at + (Number.isFinite(age) && age > 0 ? age * 1000 : 0));
        this._clockAheadMs = ahead > 5000 ? ahead : 0;
    },

    _serverNowSec() {
        return Math.floor((Date.now() - (this._clockAheadMs > 0 ? this._clockAheadMs : 0)) / 1000);
    },

    _noteEdgeResponse(resp, opts) {
        this._noteServerClock(resp, opts);
        if (!resp || resp.status !== 403 || !resp.headers || typeof resp.headers.get !== 'function') return resp;
        if (resp.headers.get('cf-mitigated') !== 'challenge') return resp;
        const now = Date.now();
        if (this._edgeChallengeNotedAt && now - this._edgeChallengeNotedAt < EDGE_CHALLENGE_NOTE_MIN_MS) return resp;
        this._edgeChallengeNotedAt = now;
        this._recoverFromEdgeChallenge().catch(() => { });
        return resp;
    },

    _noteProxiedMediaFailure() {
        const now = Date.now();
        if (this._edgeChallengeNotedAt && now - this._edgeChallengeNotedAt < EDGE_CHALLENGE_NOTE_MIN_MS) return;
        this._edgeChallengeNotedAt = now;
        this._recoverFromEdgeChallenge().catch(() => { });
    },

    async _edgeFetch(url, opts) {
        const resp = await fetch(url, opts);
        return this._noteEdgeResponse(resp, opts);
    },

    _proxyUnreachable(errOrResponse) {
        if (!errOrResponse) return false;
        if (typeof errOrResponse.status !== 'number') {
            return errOrResponse.name === 'TypeError' || errOrResponse.name === 'TimeoutError';
        }
        const status = errOrResponse.status;
        if (status !== 502 && status !== 503 && (status < 520 || status > 527)) return false;
        const headers = errOrResponse.headers;
        const type = (headers && typeof headers.get === 'function' && headers.get('content-type')) || '';
        return !/^\s*(application\/([a-z0-9.-]+\+)?json|text\/plain)\b/i.test(type);
    },

    async _recoverFromEdgeChallenge() {
        if (!(await this._edgeChallengePending())) return false;
        await new Promise((r) => setTimeout(r, EDGE_CHALLENGE_CONFIRM_MS));
        if (!(await this._edgeChallengePending())) return false;
        return this._reloadForEdgeChallenge();
    },

    _reconnectQuick(openMs) {
        return typeof openMs === 'number' && openMs >= RECONNECT_QUICK_AFTER_OPEN_MS;
    },

    _poolReconnectDelay(step, rand) {
        if (step < 0) return Math.floor(rand * RECONNECT_QUICK_MAX_MS);
        return Math.floor(Math.min(3000 * Math.pow(2, step), 30000) * (0.5 + rand * 0.5));
    },

    _shardReconnectDelay(step, rand) {
        if (step < 0) return Math.floor(rand * RECONNECT_QUICK_MAX_MS);
        return Math.floor(Math.min(3000 * Math.pow(1.7, step), 60000) * (0.7 + rand * 0.3));
    },

    // Schedule a pool reconnection with exponential backoff, preventing concurrent attempts.
    _schedulePoolReconnect(opts) {
        if (this._poolReconnecting) return;
        if (this.initialConnectionInProgress || this._poolConnecting) return;
        if (!this.useRelayProxy) return;
        if (!this._getApiHost()) return;

        const now = Date.now();
        const rateLimited = !!(opts && opts.rateLimited);
        const frameless = !!(opts && opts.frameless);
        const cuttable = frameless && !rateLimited;
        if (!rateLimited && !(opts && opts.closed) && this._lastPoolReconnectSchedule && now - this._lastPoolReconnectSchedule < 2000) return;
        this._lastPoolReconnectSchedule = now;
        const from = this._poolReconnectRetries || 0;
        const floor = Math.max(rateLimited ? RATE_LIMIT_RECONNECT_STEP : 0, frameless ? (this._poolBackoffStep || 0) : 0);
        const stepUp = Math.max(0, floor - from);
        if (frameless && !(opts && opts.quick)) this._poolBackoffStep = from + stepUp + 1;

        const attempt = (retries, quick) => {
            if (this._isAnyWorkerPoolOpen()) {
                this._poolReconnecting = false;
                return;
            }
            if (!navigator.onLine) {
                // Wait for the 'online' event to trigger reconnection instead.
                this._poolReconnecting = false;
                return;
            }

            const delay = frameless
                ? this._shardReconnectDelay(quick ? -1 : retries + stepUp, Math.random())
                : this._poolReconnectDelay(quick ? -1 : retries + stepUp, Math.random());
            this.updateConnectionStatus(retries > 0
                ? `Reconnecting (attempt ${retries + 1})...`
                : 'Reconnecting...');

            const fire = () => {
                if (this._poolBackoffWait && this._poolBackoffWait.fire === fire) this._poolBackoffWait = null;
                if (!this.useRelayProxy) {
                    this._poolReconnecting = false;
                    return;
                }
                // Another path may have reconnected while we waited.
                if (this._isAnyWorkerPoolOpen()) {
                    this._poolReconnecting = false;
                    return;
                }
                if (this.initialConnectionInProgress || this._poolConnecting) {
                    this._poolReconnecting = false;
                    return;
                }
                this._connectToRelayPool()
                    .then(() => {
                        this._poolReconnecting = false;
                        this._poolReconnectRetries = 0;
                        this._startPoolShardHealthCheck();
                        this._poolSubscribe();
                        this.retryPendingDMsOnReconnect();
                    })
                    .catch(async (err) => {
                        if ((err && err.inProgress) || quick) {
                            attempt(retries, false);
                            return;
                        }
                        if (!this._proxyDownFailure(Date.now(), 'pool', 1, this._closeNamesRateLimit(err))) {
                            attempt(retries + 1, false);
                        } else {
                            this._poolReconnecting = false;
                            this._poolReconnectRetries = 0;
                            if (await this._recoverFromEdgeChallenge()) return;
                            if (this._edgeHttpPasses === true) {
                                console.warn('[NYM] The edge refuses the pool socket while plain requests pass. The clearance is not being honoured for WebSocket upgrades; check the Security Events row for /api/relay-pool.');
                                this._logEdgeTrace();
                            }
                            console.warn('[NYM] Relay pool unreachable for the whole window, falling back to direct connections');
                            this._fallbackToDirectConnections();
                        }
                    });
            };
            const timer = setTimeout(fire, delay);
            if (cuttable && !quick) this._poolBackoffWait = { timer, fire };
        };

        this._poolReconnecting = true;
        attempt(from, !(opts && opts.quick === false));
    },

    // Retries until reconnected or no longer needed; _ensureAllShardsConnected is the safety net.
    _reconnectPoolShard(shard, opts) {
        if (!this.useRelayProxy) return;
        if (!this._getApiHost()) return;
        const shardId = shard.id;

        if (!this._shardReconnecting) this._shardReconnecting = new Set();
        if (!this._shardReconnectAt) this._shardReconnectAt = new Map();
        // Self-heal a stuck flag: a stale timestamp lets a fresh call take over.
        if (this._shardReconnecting.has(shardId)) {
            const startedAt = this._shardReconnectAt.get(shardId) || 0;
            if (Date.now() - startedAt < 90000) return;
        }
        this._shardReconnecting.add(shardId);

        const attempt = (retries, quick) => {
            this._shardReconnectAt.set(shardId, Date.now());
            const existing = this.poolSockets.find(p => p.id === shardId);
            if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) {
                this._shardReconnecting.delete(shardId);
                return;
            }
            if (!this.useRelayProxy) {
                this._shardReconnecting.delete(shardId);
                return;
            }

            const delay = this._shardReconnectDelay(quick ? -1 : retries, Math.random());
            const next = quick ? retries : retries + 1;
            const fire = () => {
                const waiting = this._shardBackoffWaits && this._shardBackoffWaits.get(shardId);
                if (waiting && waiting.fire === fire) this._shardBackoffWaits.delete(shardId);
                const stillDown = this.poolSockets.find(p => p.id === shardId);
                if (stillDown && stillDown.ws && stillDown.ws.readyState === WebSocket.OPEN) {
                    this._shardReconnecting.delete(shardId);
                    return;
                }
                const pending = this._poolShardConnectPendingMs(stillDown);
                if (pending > 0) {
                    this._shardReconnectAt.set(shardId, Date.now());
                    setTimeout(fire, pending + 250);
                    return;
                }
                if (!this.useRelayProxy) {
                    this._shardReconnecting.delete(shardId);
                    return;
                }
                if (!navigator.onLine) {
                    attempt(next, false);
                    return;
                }

                this._connectSinglePoolWorker(shard)
                    .then(() => {
                        this._shardReconnecting.delete(shardId);
                        this._poolSubscribeOnWorker(shard.id);
                    })
                    .catch(() => {
                        // The health check stops us if the shard is no longer expected.
                        attempt(next, false);
                    });
            };
            const timer = setTimeout(fire, delay);
            if (!this._shardBackoffWaits) this._shardBackoffWaits = new Map();
            this._shardBackoffWaits.set(shardId, { timer, fire, frameless: cuttable && !quick, rateLimited: !!(opts && opts.rateLimited) });
        };

        const cuttable = !!(opts && opts.frameless && !opts.rateLimited);
        let from = 0;
        if (opts && (opts.rateLimited || opts.frameless)) {
            if (!this._shardBackoffStep) this._shardBackoffStep = new Map();
            from = Math.max(opts.rateLimited ? RATE_LIMIT_RECONNECT_STEP : 0, this._shardBackoffStep.get(shardId) || 0);
            if (!opts.quick) this._shardBackoffStep.set(shardId, from + 1);
        }
        attempt(from, !!(opts && opts.quick));
    },

    _poolShardConnectPendingMs(entry) {
        if (!entry || !entry.ws || entry.ws.readyState !== WebSocket.CONNECTING) return 0;
        return Math.max(0, POOL_CONNECT_TIMEOUT_MS - (Date.now() - (entry._connectStartedAt || 0)));
    },

    _computeExpectedShards() {
        let geoRelayUrls = [];
        if (this.settings && this.settings.lowDataMode) {
            geoRelayUrls = [...this.currentGeoRelays];
        } else {
            geoRelayUrls = (this.geoRelays || []).map(r => r.url || r).filter(Boolean);
            for (const url of this.currentGeoRelays) {
                if (!geoRelayUrls.includes(url)) geoRelayUrls.unshift(url);
            }
        }
        return this._shardRelaysByRole([...this.allRelayUrls], geoRelayUrls, this.defaultRelays);
    },

    // Reconnect any expected shard that's missing, not OPEN, or a "zombie".
    _ensureAllShardsConnected(opts) {
        if (!this.useRelayProxy) return;
        if (!this._getApiHost()) return;
        if (!navigator.onLine) return;
        if (!this._isAnyPoolOpen()) return;

        if (opts && opts.quick) this._cutShardWaits();
        const ZOMBIE_MS = 45000;
        const now = Date.now();
        const expectedShards = this._computeExpectedShards();
        for (const shard of expectedShards) {
            const existing = this.poolSockets.find(p => p.id === shard.id);
            const isOpen = existing && existing.ws && existing.ws.readyState === WebSocket.OPEN;
            if (!isOpen) {
                const stepped = !!(this._shardBackoffStep && this._shardBackoffStep.get(shard.id));
                this._reconnectPoolShard(shard, opts && opts.quick && !stepped ? { quick: true } : undefined);
                continue;
            }

            if (shard.relays && shard.relays.length > 0) {
                const healthy = existing.connectedRelays && existing.connectedRelays.length > 0;
                if (healthy) {
                    existing._healthyAt = now;
                } else if (existing._healthyAt && now - existing._healthyAt > ZOMBIE_MS) {
                    this._noteLiveGap(existing._healthyAt, true);
                    existing._closing = true;
                    try { existing.ws.close(); } catch (_) { }
                    existing.ws = null;
                    if (this._shardReconnecting) this._shardReconnecting.delete(shard.id);
                    this._reconnectPoolShard(shard, { quick: this._reconnectQuick(existing._openedAt ? now - existing._openedAt : null) });
                    continue;
                }
                if (this._poolShardDeaf(existing, now)) this._dropPoolShardNow(existing);
            }
        }
    },

    _dropPoolShardNow(p) {
        const ws = p.ws;
        if (!ws) return;
        const onclose = ws.onclose;
        ws.onclose = null;
        try { ws.close(); } catch (_) { }
        if (typeof onclose === 'function') onclose.call(ws, { code: 1006, reason: '', wasClean: false });
    },

    _poolShardDeaf(p, now) {
        if (!this._poolProbeFails) this._poolProbeFails = new Map();
        if (p._probe) {
            if (now - p._probe.at < (p._probe.limit || POOL_PROBE_TIMEOUT_MS)) return false;
            p._probe = null;
            this._poolProbeFails.set(p.id, (this._poolProbeFails.get(p.id) || 0) + 1);
            return true;
        }
        const fails = this._poolProbeFails.get(p.id) || 0;
        const quiet = Math.min(POOL_QUIET_MS * Math.pow(2, fails), POOL_PROBE_BACKOFF_MAX_MS);
        if (now - Math.max(p._upstreamAt || 0, p._openedAt || 0) < quiet) return false;
        this._sendPoolProbe(p, now);
        return false;
    },

    _sendPoolProbe(p, now, limit) {
        const bytes = new Uint8Array(32);
        crypto.getRandomValues(bytes);
        const probeId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        p._probe = { id: 'nym-live-' + probeId.slice(0, 12), at: now, limit: limit || POOL_PROBE_TIMEOUT_MS };
        this._safeWsSend(p.ws, JSON.stringify(['REQ', p._probe.id, { ids: [probeId], limit: 1 }]), { critical: true });
    },

    _probeDirectRelaysNow() {
        if (this.useRelayProxy || !(this.relayPool instanceof Map)) return;
        for (const [url, relay] of this.relayPool) {
            const ws = relay && relay.ws;
            if (!ws || ws.readyState !== WebSocket.OPEN || relay._probe) continue;
            const bytes = new Uint8Array(32);
            crypto.getRandomValues(bytes);
            const target = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
            const probe = { id: 'nym-live-' + target.slice(0, 12), timer: null };
            const prev = ws.onmessage;
            const hook = (ev) => {
                if (ws.onmessage === hook) ws.onmessage = prev;
                if (relay._probe === probe) {
                    relay._probe = null;
                    clearTimeout(probe.timer);
                    this._safeWsSend(ws, JSON.stringify(['CLOSE', probe.id]), { critical: true });
                }
                if (typeof prev === 'function') prev.call(ws, ev);
            };
            ws.onmessage = hook;
            relay._probe = probe;
            this._safeWsSend(ws, JSON.stringify(['REQ', probe.id, { ids: [target], limit: 1 }]), { critical: true });
            probe.timer = setTimeout(() => {
                if (relay._probe !== probe) return;
                relay._probe = null;
                if (ws.onmessage === hook) ws.onmessage = prev;
                const current = this.relayPool.get(url);
                if (!current || current.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
                this._dropPoolShardNow({ ws });
            }, POOL_RESUME_PROBE_TIMEOUT_MS);
        }
    },

    _probePoolsNow(opts) {
        this._probeDirectRelaysNow();
        if (!this.useRelayProxy || !Array.isArray(this.poolSockets)) return;
        const now = Date.now();
        if (!opts || opts.fresh !== false) this._refreshPoolShards(now);
        let sent = false;
        for (const p of this.poolSockets) {
            if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN) continue;
            if (p._probe) {
                p._probe.limit = Math.min(p._probe.limit || POOL_PROBE_TIMEOUT_MS, POOL_RESUME_PROBE_TIMEOUT_MS);
                sent = true;
                continue;
            }
            if (now - Math.max(p._upstreamAt || 0, p._openedAt || 0) < POOL_RESUME_FRESH_MS) continue;
            this._sendPoolProbe(p, now, POOL_RESUME_PROBE_TIMEOUT_MS);
            sent = true;
        }
        if (!sent) return;
        if (this._poolProbeCheckTimer) clearTimeout(this._poolProbeCheckTimer);
        this._poolProbeCheckTimer = setTimeout(() => {
            this._poolProbeCheckTimer = null;
            this._ensureAllShardsConnected();
        }, POOL_RESUME_PROBE_TIMEOUT_MS + 250);
    },

    _refreshPoolShards(now) {
        if (!this._getApiHost() || typeof this._getRelayPoolUrl !== 'function' || !this._getRelayPoolUrl()) return;
        if (this._shardReconnecting) this._shardReconnecting.clear();
        const shards = typeof this._computeExpectedShards === 'function' ? this._computeExpectedShards() : [];
        for (const p of this.poolSockets.slice()) {
            if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) continue;
            const own = p._connectStartedAt || 0;
            const dialAt = p._next ? (p._next._connectStartedAt || 0) : Math.max(p._freshDialAt || 0, this._poolHiddenAt && own >= this._poolHiddenAt ? own : 0);
            const moved = (this._netChangedAt || 0) >= dialAt;
            if (!moved && now - dialAt < (p._next ? POOL_RESUME_PROBE_TIMEOUT_MS : POOL_RESUME_FRESH_MS)) continue;
            if (p._next) this._dropPoolNext(p);
            const shard = shards.find(s => s.id === p.id) || { id: p.id, role: p.role, relays: p.relays, dmRelays: p.dmRelays };
            p._refreshAt = now;
            p._freshFails = 0;
            if (!p._probe) this._sendPoolProbe(p, now, POOL_RESUME_PROBE_TIMEOUT_MS);
            this._poolDialFresh(p, shard);
        }
    },

    _poolDialFresh(p, shard) {
        this._connectSinglePoolWorker(shard, { alongside: p }).then((entry) => {
            if (entry && entry.ws && entry.ws.readyState === WebSocket.OPEN && !entry._closing) this._poolSubscribeOnEntry(entry);
        }).catch(() => { });
        const next = p._next;
        if (!next) return null;
        next._checkTimer = setTimeout(() => {
            next._checkTimer = null;
            if (p._next !== next || p._closing) return;
            if (!this._poolHeardSince(p, p._refreshAt || 0)) {
                this._dropPoolShardNow(p);
                return;
            }
            if (!next._framed) this._sendPresenceSubToEntry(p);
            next._checkTimer = setTimeout(() => {
                next._checkTimer = null;
                if (p._next !== next) return;
                this._dropPoolNext(p);
                this._sendPresenceSubToEntry(p);
            }, POOL_CONNECT_TIMEOUT_MS);
        }, POOL_RESUME_PROBE_TIMEOUT_MS);
        return next;
    },

    _poolRedialFresh(p, shard) {
        const n = p._freshFails || 0;
        p._freshFails = n + 1;
        const wait = (p._refreshAt || 0) + POOL_FRESH_REDIAL_WAIT_MS - Date.now();
        setTimeout(() => {
            if (p._closing || p._next || !p.ws || p.ws.readyState !== WebSocket.OPEN || !this.poolSockets.includes(p)) return;
            if (this._poolHeardSince(p, p._refreshAt || 0)) return;
            const next = this._poolDialFresh(p, shard);
            if (next) next._redial = true;
        }, Math.max(this._shardReconnectDelay(n - 1, Math.random()), wait));
    },

    _probePoolShardNow(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        if (p._probe) p._probe.limit = Math.min(p._probe.limit || POOL_PROBE_TIMEOUT_MS, POOL_RESUME_PROBE_TIMEOUT_MS);
        else this._sendPoolProbe(p, Date.now(), POOL_RESUME_PROBE_TIMEOUT_MS);
        if (this._poolProbeCheckTimer) clearTimeout(this._poolProbeCheckTimer);
        this._poolProbeCheckTimer = setTimeout(() => {
            this._poolProbeCheckTimer = null;
            this._ensureAllShardsConnected();
        }, POOL_RESUME_PROBE_TIMEOUT_MS + 250);
    },

    _poolFreshLive() {
        return Array.isArray(this.poolSockets) && this.poolSockets.some(p => p && p.ws && p.ws.readyState === WebSocket.OPEN && !p._closing && !p._next && !p._pendingFor && (p.lastMessage || 0) >= (p._openedAt || Infinity) && p.connectedRelays && p.connectedRelays.length > 0);
    },

    _poolHeardSince(p, at) {
        return Math.max(p.lastMessage || 0, p._upstreamAt || 0) >= at;
    },

    _dropPoolNext(p) {
        const next = p && p._next;
        if (!next) return;
        p._next = null;
        next._pendingFor = null;
        next._closing = true;
        if (next._checkTimer) { clearTimeout(next._checkTimer); next._checkTimer = null; }
        try { if (next.ws) next.ws.close(); } catch (_) { }
    },

    _promotePoolEntry(next) {
        const old = next._pendingFor;
        next._pendingFor = null;
        if (next._checkTimer) { clearTimeout(next._checkTimer); next._checkTimer = null; }
        if (!old) return;
        if (old._next === next) old._next = null;
        const alive = this._poolHeardSince(old, old._refreshAt || Infinity);
        if (!(next.connectedRelays && next.connectedRelays.length)) next.connectedRelays = old.ws ? (old.connectedRelays || []) : [];
        if (old._unacked) {
            if (!next._unacked) next._unacked = new Map();
            for (const [id, v] of old._unacked) {
                if (next._unacked.has(id)) continue;
                next._unacked.set(id, v);
                if (next.ws && next.ws.readyState === WebSocket.OPEN) this._safeWsSend(next.ws, v.msg, { critical: true });
            }
        }
        old._closing = true;
        if (old.ws) {
            old.ws.onmessage = null;
            try { old.ws.close(); } catch (_) { }
        }
        const idx = this.poolSockets.indexOf(old);
        if (idx >= 0) this.poolSockets[idx] = next;
        else if (!this.poolSockets.some(p => p.id === next.id)) this.poolSockets.push(next);
        if (!alive && old.ws) this._noteLiveGap(old._upstreamAt, true);
        next._healthyAt = Date.now();
        this._mergePoolStatus();
        this._syncLegacyPoolSocket();
        if (next.ws && next.ws.readyState === WebSocket.OPEN) this._resubscribeChannels();
        if (this._liveGapWaitTimer && this._poolFreshLive()) this._catchUpLiveGap();
        if (next._framed || next._adoptTimer) return;
        const shard = { id: next.id, role: next.role, relays: next.relays, dmRelays: next.dmRelays };
        next._adoptTimer = setTimeout(() => {
            next._adoptTimer = null;
            if (next._framed || next._closing || next._next || !this.poolSockets.includes(next)) return;
            const retry = this._poolDialFresh(next, shard);
            if (retry) retry._redial = true;
        }, Math.max(0, (next._connectStartedAt || 0) + POOL_RESUME_PROBE_TIMEOUT_MS - Date.now()) + this._shardReconnectDelay(-1, Math.random()));
    },

    _notePoolUnacked(p, id, msg) {
        if (!p) return;
        if (!p._unacked) p._unacked = new Map();
        p._unacked.delete(id);
        p._unacked.set(id, { msg, at: Date.now() });
        while (p._unacked.size > POOL_UNACKED_MAX) p._unacked.delete(p._unacked.keys().next().value);
    },

    _resendPoolUnacked(p) {
        if (!p || !p._unacked || !p.ws || p.ws.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        for (const [id, v] of [...p._unacked]) {
            if (now - v.at > POOL_UNACKED_TTL_MS) {
                p._unacked.delete(id);
                continue;
            }
            this._safeWsSend(p.ws, v.msg, { critical: true });
        }
    },

    _settlePoolProbe(p) {
        const id = p._probe && p._probe.id;
        p._probe = null;
        p._upstreamAt = Date.now();
        if (this._poolProbeFails) this._poolProbeFails.delete(p.id);
        if (id) this._safeWsSend(p.ws, JSON.stringify(['CLOSE', id]), { critical: true });
    },

    _liveSubRetryable(reason) {
        if (typeof reason !== 'string' || !reason.trim()) return false;
        if (this._isRateLimitReason(reason)) return true;
        if (this._isUnsupportedKind(reason) || this._isRelayWideRejection(reason)) return false;
        return !/^\s*(auth-required|restricted|blocked|invalid|unsupported)\b/i.test(reason);
    },

    _poolReleaseClosedTyping() {
        for (const p of this.poolSockets) {
            if (!p || !p._typingRetry) continue;
            for (const id of p._typingRetry) if (p._typingIds) p._typingIds.delete(id);
            p._typingRetry = null;
        }
    },

    _liveSubClosed(subId, reason, relayUrl) {
        if (typeof subId !== 'string' || !subId || !this._liveSubRetryable(reason)) return;
        const parent = subId.split('~')[0];
        const typing = !!(parent && ((this._channelTypingSubs && [...this._channelTypingSubs.values()].includes(parent)) || parent === this._sbTypingSubId));
        let target;
        if (this.useRelayProxy) {
            if (typing) target = 'pool-typing';
            else if (parent && parent === this._lastEphemeralSubId) target = 'pool-eph';
            else if (!parent || parent !== this._lastPoolSubId) return;
            else target = 'pool';
        } else {
            const relay = this.relayPool instanceof Map ? this.relayPool.get(relayUrl) : null;
            if (!relay || !relay.subscriptions || !relay.subscriptions.has(subId)) return;
            relay.subscriptions.delete(subId);
            target = relayUrl;
        }
        const full = this.useRelayProxy || subId !== this._presenceSubId;
        const gap = subId !== this._presenceSubId && !typing;
        if (!this._liveSubRetry) this._liveSubRetry = new Map();
        const now = Date.now();
        const prev = this._liveSubRetry.get(target);
        if (prev && prev.timer) {
            if (full) prev.full = true;
            if (gap && !prev.gap) {
                prev.gap = true;
                this._noteLiveGap(prev.at);
            }
            return;
        }
        const n = prev && now - prev.at < 120000 ? prev.n + 1 : 0;
        const slow = /rate-?limit|too many|slow down|concurrent/i.test(reason);
        const delay = Math.min((slow ? 10000 : 1000) * Math.pow(2, n), 120000);
        const entry = { at: now, n, timer: null, full, gap };
        this._liveSubRetry.set(target, entry);
        if (gap) this._noteLiveGap(now);
        entry.timer = setTimeout(() => {
            entry.timer = null;
            entry.at = Date.now();
            if (target === 'pool-typing') {
                this._poolReleaseClosedTyping();
                if (this.useRelayProxy && this._isAnyPoolOpen()) this._poolEnsureTypingSubs();
                return;
            }
            if (target === 'pool-eph') {
                this._poolReleaseClosedEph();
                if (this.useRelayProxy && this._isAnyPoolOpen()) {
                    this._poolEnsureEphSubs();
                    this._catchUpLiveGap();
                }
                return;
            }
            if (target === 'pool') {
                if (this.useRelayProxy && this._isAnyPoolOpen()) this._poolSubscribe();
                return;
            }
            const relay = this.relayPool instanceof Map ? this.relayPool.get(target) : null;
            if (this.useRelayProxy || !relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
            const rebuild = entry.full;
            const catchUp = entry.gap;
            entry.full = false;
            entry.gap = false;
            if (rebuild) {
                this.closeSubscriptionsForRelay(target);
                this.subscribeToSingleRelay(target);
            } else {
                this._sendPresenceSubToRelay(relay);
            }
            if (catchUp) this._catchUpLiveGap();
        }, delay);
    },

    _poolPingTick() {
        if (typeof document === 'undefined' || !document.hidden) return;
        const now = Date.now();
        if (this._poolPingCheckAt && now - this._poolPingCheckAt < 15000) return;
        this._poolPingCheckAt = now;
        this._ensureAllShardsConnected();
    },

    _startPoolShardHealthCheck() {
        if (this._poolShardHealthTimer) clearInterval(this._poolShardHealthTimer);
        this._poolShardHealthTimer = setInterval(() => {
            this._ensureAllShardsConnected();
        }, 15000);
    },

    _stopPoolShardHealthCheck() {
        if (this._poolShardHealthTimer) {
            clearInterval(this._poolShardHealthTimer);
            this._poolShardHealthTimer = null;
        }
    },

    _connectToRelayPool(opts) {
        if (this._poolConnecting || this.poolSockets.some(p => p.ws && p.ws.readyState === WebSocket.CONNECTING)) {
            return Promise.reject(Object.assign(new Error('Connection already in progress'), { inProgress: true }));
        }
        this._poolConnecting = true;

        let geoRelayUrls = [];

        if (this.settings && this.settings.lowDataMode) {
            geoRelayUrls = [...this.currentGeoRelays];
        } else {
            geoRelayUrls = (this.geoRelays || []).map(r => r.url || r).filter(Boolean);
        }

        const shards = this._shardRelaysByRole(
            [...this.allRelayUrls],
            geoRelayUrls,
            this.defaultRelays
        );

        // Mark old sockets as intentionally closed to prevent reconnect loops.
        const oldSockets = this.poolSockets;
        this.poolSockets = [];
        this.poolSocket = null;
        this._carryUnacked = new Map();
        for (const p of oldSockets) {
            if (p._unacked && p._unacked.size) this._carryUnacked.set(p.id, p._unacked);
            this._dropPoolNext(p);
            p._closing = true;
            try { if (p.ws) p.ws.close(); } catch (_) { }
        }

        if (shards.length === 0) {
            this._poolConnecting = false;
            return Promise.reject(new Error('No relay shards to connect'));
        }

        const [firstShard, ...restShards] = shards;

        return new Promise((resolve, reject) => {
            this._connectSinglePoolWorker(firstShard, opts && opts.confirm ? { confirm: true } : undefined).then(() => {
                this._poolConnecting = false;
                this.poolReady = true;
                this.connected = true;
                this._syncLegacyPoolSocket();
                resolve();
                if (restShards.length > 0) this._connectRemainingShards(restShards);
            }).catch((err) => {
                this._poolConnecting = false;
                reject(err);
            });
        });
    },

    _connectRemainingShards(shards) {
        const STAGGER_MS = 250;
        shards.forEach((shard, i) => {
            setTimeout(() => {
                if (!this.useRelayProxy) return;
                const existing = this.poolSockets.find(p => p.id === shard.id);
                if (existing && existing.ws && existing.ws.readyState === WebSocket.OPEN) return;
                if (this._poolShardConnectPendingMs(existing) > 0) return;
                this._connectSinglePoolWorker(shard)
                    .then(() => {
                        this._poolSubscribeOnWorker(shard.id);
                        this._resubscribeChannels();
                    })
                    .catch(() => {
                        this._reconnectPoolShard(shard);
                    });
            }, (i + 1) * STAGGER_MS);
        });
    },

    _connectSinglePoolWorker(shard, opts) {
        const host = opts && opts.alongside;
        const confirm = !!(opts && opts.confirm);
        return new Promise((resolve, reject) => {
            const url = this._getRelayPoolUrl();
            if (!url) return reject(new Error('Relay proxy unavailable on this host'));
            const ws = new WebSocket(url);
            ws._nymShardRole = shard.role;

            const poolEntry = {
                id: shard.id,
                ws: ws,
                role: shard.role,
                relays: shard.relays,
                dmRelays: shard.dmRelays || [],
                connectedRelays: [],
                lastMessage: Date.now(),
                _connectStartedAt: Date.now()
            };

            const existingIdx = this.poolSockets.findIndex(p => p.id === shard.id);
            if (host) {
                host._next = poolEntry;
                poolEntry._pendingFor = host;
                poolEntry._freshDialAt = poolEntry._connectStartedAt;
                poolEntry._unacked = new Map(host._unacked || []);
            } else if (existingIdx >= 0) {
                const old = this.poolSockets[existingIdx];
                this._dropPoolNext(old);
                if (old._unacked) poolEntry._unacked = old._unacked;
                old._closing = true;
                try { if (old.ws) old.ws.close(); } catch (_) { }
                this.poolSockets[existingIdx] = poolEntry;
            } else {
                const carried = this._carryUnacked && this._carryUnacked.get(shard.id);
                if (carried) {
                    poolEntry._unacked = carried;
                    this._carryUnacked.delete(shard.id);
                }
                this.poolSockets.push(poolEntry);
            }

            const timeout = setTimeout(() => {
                if (ws.readyState !== WebSocket.OPEN || (confirm && !poolEntry._framed)) {
                    try { ws.close(); } catch (_) { }
                    reject(new Error(`Pool worker ${shard.id} connection timeout`));
                }
            }, POOL_CONNECT_TIMEOUT_MS);

            ws.onopen = () => {
                if (!confirm) clearTimeout(timeout);
                wasOpen = true;

                ws.send(JSON.stringify(['RELAYS', {
                    relays: poolEntry.relays || [],
                    dmRelays: poolEntry.dmRelays || []
                }]));

                if (this._relayUnsupportedKinds && this._relayUnsupportedKinds.size > 0) {
                    const payload = {};
                    for (const [relay, kinds] of this._relayUnsupportedKinds) {
                        payload[relay] = [...kinds];
                    }
                    try { ws.send(JSON.stringify(['KIND_BLACKLIST', payload])); } catch (_) { }
                }

                poolEntry.lastMessage = Date.now();
                poolEntry._healthyAt = Date.now();
                poolEntry._openedAt = Date.now();
                this._syncLegacyPoolSocket();
                this._flushHeldEvents();
                this._resendPoolUnacked(poolEntry);

                if (!confirm) resolve(poolEntry);
            };

            ws.onmessage = (event) => {
                this._proxyDownSuccess();
                try {
                    const dataLen = typeof event.data === 'string' ? event.data.length : (event.data.byteLength || 0);
                    this.relayStats.bytesReceived += dataLen;
                    poolEntry.lastMessage = Date.now();
                    const redial = poolEntry._next;
                    if (redial && redial._redial && redial._pendingFor === poolEntry) this._dropPoolNext(poolEntry);

                    const msg = JSON.parse(event.data);
                    if (!Array.isArray(msg)) return;

                    const msgType = msg[0];
                    if (!poolEntry._framed) {
                        if (this._shardBackoffStep) this._shardBackoffStep.delete(poolEntry.id);
                        this._poolBackoffStep = 0;
                        if (confirm) {
                            clearTimeout(timeout);
                            resolve(poolEntry);
                        }
                    }
                    poolEntry._framed = true;

                    if (poolEntry._pendingFor) {
                        const st = msgType === 'POOL:STATUS' && msg[1] && Array.isArray(msg[1].connected) ? msg[1].connected : null;
                        if (!(msgType === 'EVENT' || msgType === 'EOSE' || msgType === 'OK' || msgType === 'CLOSED' || (st && st.length > 0))) return;
                        this._promotePoolEntry(poolEntry);
                    }

                    if (msgType === 'OK' && poolEntry._unacked) poolEntry._unacked.delete(msg[1]);

                    if (msgType === 'POOL:PING') {
                        poolEntry.lastMessage = Date.now();
                        this._poolPingTick();
                        return;
                    }

                    if (msgType === 'COVER') return;

                    if (msgType === 'POOL:RETRACT') {
                        if (typeof msg[1] === 'string' && /^[0-9a-f]{64}$/.test(msg[1]) && typeof this._applyVerifiedDeletion === 'function') {
                            this._applyVerifiedDeletion(msg[1]);
                        }
                        return;
                    }

                    if (msgType === 'POOL:RELAY_BAN') {
                        const banUrl = msg[1];
                        const banReason = typeof msg[2] === 'string' ? msg[2].slice(0, 300) : 'banned';
                        if (msg.length <= 3 && typeof banUrl === 'string' && banUrl.startsWith('wss://') && banUrl.length <= 512) {
                            this._permanentlyBlacklistRelay(banUrl, banReason);
                        }
                        return;
                    }

                    if (msgType === 'POOL:SHARDS') {
                        return;
                    }

                    if (msgType === 'EVENT' || msgType === 'EOSE' || msgType === 'OK' || msgType === 'POOL:SEEN') {
                        poolEntry._upstreamAt = Date.now();
                    }

                    if ((msgType === 'EOSE' || msgType === 'CLOSED') && poolEntry._probe && msg[1] === poolEntry._probe.id) {
                        this._settlePoolProbe(poolEntry);
                        return;
                    }

                    if (msgType === 'POOL:STATUS') {
                        if (poolEntry._draining) return;
                        const status = msg[1];
                        if (!status || typeof status !== 'object' || Array.isArray(status)) return;
                        poolEntry.connectedRelays = Array.isArray(status.connected)
                            ? status.connected.filter((u) => typeof u === 'string' && u.startsWith('wss://'))
                            : [];
                        if (poolEntry.connectedRelays.length > 0) poolEntry._healthyAt = Date.now();
                        poolEntry.badgeGate = typeof status.badgeGate === 'string' ? status.badgeGate : null;
                        poolEntry.unbadged = Number(status.unbadged) || 0;

                        if (status.latency) {
                            for (const [url, ms] of Object.entries(status.latency)) {
                                this.relayStats.latencyPerRelay.set(url, ms);
                            }
                        }

                        // Per-relay event counts are tracked post-dedup in handleRelayMessage.

                        this._mergePoolStatus();
                        if (this._liveGapWaitTimer && poolEntry.connectedRelays.length > 0 && this._poolFreshLive()) this._catchUpLiveGap();
                    } else if (msgType === 'EVENT') {
                        const evt = msg[2];
                        if (evt && typeof evt.created_at === 'number' && evt.created_at > 0) {
                            this._updateShardLastSeen(poolEntry.id, evt.created_at);
                            if (typeof evt.kind === 'number') {
                                if (!this._poolKindNewest) this._poolKindNewest = new Map();
                                const seenAt = Math.min(evt.created_at, Math.floor(Date.now() / 1000));
                                if (seenAt > (this._poolKindNewest.get(evt.kind) || 0)) {
                                    this._poolKindNewest.set(evt.kind, seenAt);
                                }
                            }
                        }
                        this.handleRelayMessage(msg, 'relay-pool');
                    } else {
                        if (msgType === 'CLOSED' && poolEntry._typingIds && this._liveSubRetryable(msg[2])) {
                            const closedId = String(msg[1]).split('~')[0];
                            if (poolEntry._typingIds.has(closedId)) (poolEntry._typingRetry || (poolEntry._typingRetry = new Set())).add(closedId);
                        }
                        if (msgType === 'CLOSED' && poolEntry._ephId && String(msg[1]).split('~')[0] === poolEntry._ephId && this._liveSubRetryable(msg[2])) poolEntry._ephRetry = true;
                        this.handleRelayMessage(msg, 'relay-pool');
                    }
                } catch {
                }
            };

            let wasOpen = false;
            let errorRejected = false;

            ws.onclose = (event) => {
                clearTimeout(timeout);

                if (poolEntry._pendingFor) {
                    const pendingHost = poolEntry._pendingFor;
                    poolEntry._pendingFor = null;
                    if (poolEntry._checkTimer) { clearTimeout(poolEntry._checkTimer); poolEntry._checkTimer = null; }
                    if (pendingHost._next === poolEntry) pendingHost._next = null;
                    if (!wasOpen && !errorRejected) reject(new Error(`Pool worker ${shard.id} closed before open`));
                    if (!pendingHost._closing && !pendingHost._next) this._sendPresenceSubToEntry(pendingHost);
                    if (!pendingHost._closing && !this._poolHeardSince(pendingHost, pendingHost._refreshAt || 0)) {
                        this._probePoolShardNow(pendingHost);
                        if (!pendingHost._next) this._poolRedialFresh(pendingHost, shard);
                    }
                    return;
                }

                // Skip reconnect logic if this socket was intentionally closed.
                if (poolEntry._closing) {
                    if (confirm && !poolEntry._framed) reject(new Error(`Pool worker ${shard.id} closed before its first frame`));
                    return;
                }

                // Never opened: the caller's retry loop handles initial failures.
                if (!wasOpen) {
                    if (!errorRejected) reject(new Error(`Pool worker ${shard.id} closed before open`));
                    return;
                }

                if (confirm && !poolEntry._framed) {
                    poolEntry.ws = null;
                    reject(new Error(`Pool worker ${shard.id} closed before its first frame`));
                    return;
                }

                const rateLimited = this._closeNamesRateLimit(event);
                const frameless = !poolEntry._framed;
                const down = frameless && this._proxyDownFailure(Date.now(), shard.id, this.poolSockets.length, rateLimited);
                const quick = !frameless && this._reconnectQuick(poolEntry._openedAt ? Date.now() - poolEntry._openedAt : null);
                this._noteLiveGap(poolEntry._upstreamAt, true);
                if (!this._reconnectingShards) this._reconnectingShards = new Set();
                this._reconnectingShards.add(shard.id);
                if (this._poolEventBaselines) this._poolEventBaselines.delete(shard.id);

                poolEntry.connectedRelays = [];
                poolEntry.ws = null;
                const adopt = poolEntry._next;
                if (adopt && adopt.ws && adopt.ws.readyState <= WebSocket.OPEN) {
                    this._promotePoolEntry(adopt);
                    return;
                }
                this._mergePoolStatus();
                this._syncLegacyPoolSocket();

                if (down && !this.poolSockets.some((p) => p._framed && p.ws && p.ws.readyState === WebSocket.OPEN)) {
                    this.poolReady = false;
                    this.connected = false;
                    console.warn('[NYM] The proxy keeps closing connections before any frame, falling back to direct connections');
                    this._fallbackToDirectConnections();
                    return;
                }

                // If all workers are down, rebuild the pool; the direct app relay staying up must not suppress this.
                if (!this._isAnyWorkerPoolOpen()) {
                    this.poolReady = false;
                    this.connected = false;
                    this.updateConnectionStatus('Disconnected');
                    this._schedulePoolReconnect({ quick, rateLimited, closed: true, frameless });
                } else {
                    this._reconnectPoolShard(shard, { quick, rateLimited, frameless });
                }
            };

            ws.onerror = () => {
                clearTimeout(timeout);
                errorRejected = true;
                reject(new Error(`Pool worker ${shard.id} connection error`));
            };
        });
    },



    _mergePoolStatus() {
        const allConnected = new Set();
        for (const p of this.poolSockets) {
            if (p.connectedRelays) {
                for (const url of p.connectedRelays) allConnected.add(url);
            }
        }
        this.poolConnectedRelays = [...allConnected];

        if (!this._poolRelayLastSeen) this._poolRelayLastSeen = new Map();
        const now = Date.now();
        const graceMs = 15000;

        for (const url of allConnected) {
            this._poolRelayLastSeen.set(url, now);
        }

        // Anything seen within the grace window stays as connected or recently-disconnected.
        for (const url of [...this._poolRelayLastSeen.keys()]) {
            const lastSeen = this._poolRelayLastSeen.get(url);
            const stillConnected = allConnected.has(url);
            if (!stillConnected && (now - lastSeen) > graceMs) {
                this._poolRelayLastSeen.delete(url);
                this.relayPool.delete(url);
                continue;
            }
            const existing = this.relayPool.get(url);
            if (stillConnected) {
                if (existing) {
                    existing.status = 'connected';
                } else {
                    this.relayPool.set(url, {
                        ws: this.poolSocket,
                        type: 'relay',
                        status: 'connected',
                        connectedAt: now
                    });
                }
            } else if (existing) {
                existing.status = 'reconnecting';
            }
        }

        for (const url of [...this.relayPool.keys()]) {
            if (!this._poolRelayLastSeen.has(url)) {
                const entry = this.relayPool.get(url);
                // Direct-mode entries have a ws other than the pool socket; leave those alone.
                if (entry && entry.type === 'relay' && entry.ws === this.poolSocket) {
                    this.relayPool.delete(url);
                }
            }
        }

        this.updateConnectionStatus();
    },

    // Legacy this.poolSocket points to the first open socket for external compat.
    _syncLegacyPoolSocket() {
        const open = this.poolSockets.find(p => p.ws && p.ws.readyState === WebSocket.OPEN);
        this.poolSocket = open ? open.ws : null;
    },

    // Strict relays (Pocket) reject filters with duplicate tag values.
    _normalizeFilters(filters) {
        if (!Array.isArray(filters)) return filters;
        const hexOnlyKeys = new Set(['ids', 'authors', '#e', '#p']);
        const seen = new Set();
        const out = [];
        for (const f of filters) {
            if (!f || typeof f !== 'object') continue;
            const cleaned = {};
            let invalid = false;
            for (const key of Object.keys(f)) {
                const v = f[key];
                if (Array.isArray(v)) {
                    let arr = [...new Set(v)];
                    if (hexOnlyKeys.has(key)) {
                        arr = arr.filter(s => this._isNostrHex64(s));
                        if (arr.length === 0) { invalid = true; break; }
                    }
                    cleaned[key] = arr;
                } else {
                    cleaned[key] = v;
                }
            }
            if (invalid) continue;
            const sig = JSON.stringify(
                Object.keys(cleaned).sort().reduce((acc, k) => {
                    const v = cleaned[k];
                    acc[k] = Array.isArray(v) ? [...v].sort() : v;
                    return acc;
                }, {})
            );
            if (seen.has(sig)) continue;
            seen.add(sig);
            out.push(cleaned);
        }
        return out;
    },

    _normalizeReqPayload(data) {
        if (!Array.isArray(data)) return data;
        if (data[0] === 'REQ') {
            const subId = data[1];
            const filters = data.slice(2);
            if (subId) this._trackSubKinds(subId, filters);
            if (subId) this._trackSubScope(subId, filters);
            return ['REQ', subId, ...this._normalizeFilters(filters)];
        }
        return data;
    },

    _trackSubKinds(subId, filters) {
        if (!this._subKinds) this._subKinds = new Map();
        const kinds = new Set();
        for (const f of filters) {
            if (f && Array.isArray(f.kinds)) {
                for (const k of f.kinds) if (typeof k === 'number') kinds.add(k);
            }
        }
        if (kinds.size === 0) return;
        if (this._subKinds.has(subId)) this._subKinds.delete(subId);
        this._subKinds.set(subId, kinds);
        if (this._subKinds.size > 2000) {
            const firstKey = this._subKinds.keys().next().value;
            this._subKinds.delete(firstKey);
        }
    },

    _trackSubScope(subId, filters) {
        if (!this._subScoped) this._subScoped = new Map();
        this._subScoped.delete(subId);
        this._subScoped.set(subId, filters.some((f) => this._isScopedFilter(f)));
        if (this._subScoped.size > 2000) this._subScoped.delete(this._subScoped.keys().next().value);
    },

    _subIsScoped(subId) {
        return !!(this._subScoped && this._subScoped.get(subId));
    },

    _sentEventIsDm(eventId) {
        return !!(this._sentEventKinds && this._sentEventKinds.get(eventId) === 1059);
    },

    _reqShape(filters) {
        const masked = new Set(['authors', 'ids', '#p', '#e']);
        return (filters || []).map((f) => JSON.stringify(Object.keys(f || {})
            .filter((k) => k !== 'since' && k !== 'until' && k !== 'limit').sort()
            .map((k) => [k, masked.has(k) ? '*' : f[k]]))).sort().join('|');
    },

    _noteRelayRefusal(relayUrl, subId) {
        const relay = this.relayPool instanceof Map ? this.relayPool.get(relayUrl) : null;
        const filters = relay && relay.reqFilters && relay.reqFilters.get(subId);
        if (!filters) return;
        relay.reqFilters.delete(subId);
        if (relay.subscriptions) relay.subscriptions.delete(subId);
        if (!this._relayRefused) this._relayRefused = new Map();
        let set = this._relayRefused.get(relayUrl);
        if (!set) {
            if (this._relayRefused.size >= 512) this._relayRefused.delete(this._relayRefused.keys().next().value);
            set = new Set();
            this._relayRefused.set(relayUrl, set);
        }
        if (set.size >= 32) set.delete(set.values().next().value);
        set.add(this._reqShape(filters));
    },

    _relayRefusesReq(relayUrl, filters) {
        const set = this._relayRefused && this._relayRefused.get(relayUrl);
        return !!(set && set.size && set.has(this._reqShape(filters)));
    },

    _extractUnsupportedKind(reason) {
        if (typeof reason !== 'string') return null;
        let m = reason.match(/\bNIP[\s\-_:]*(\d+)\b/i);
        if (m) return parseInt(m[1], 10);
        m = reason.match(/\bkinds?[\s\-_:]*(\d+)\b/i);
        if (m) return parseInt(m[1], 10);
        return null;
    },

    _recordUnsupportedKindRejection(relayUrl, subId, reason) {
        if (!relayUrl || relayUrl === 'relay-pool' || !subId) return;
        const specific = this._extractUnsupportedKind(reason);
        let kinds;
        if (specific !== null) {
            kinds = new Set([specific]);
        } else {
            kinds = this._subKinds && this._subKinds.get(subId);
        }
        if (!kinds || kinds.size === 0) return;
        if (!this._relayUnsupportedKinds) this._relayUnsupportedKinds = new Map();
        let set = this._relayUnsupportedKinds.get(relayUrl);
        if (!set) {
            set = new Set();
            this._relayUnsupportedKinds.set(relayUrl, set);
        }
        let added = false;
        for (const k of kinds) {
            if (!set.has(k)) { set.add(k); added = true; }
        }
        if (added) this._sendKindBlacklistToWorkers();
    },

    _trackSentEventKind(message) {
        if (!Array.isArray(message) || message[0] !== 'EVENT') return;
        const evt = message[1];
        if (!evt || typeof evt.id !== 'string' || typeof evt.kind !== 'number') return;
        if (!this._sentEventKinds) this._sentEventKinds = new Map();
        if (this._sentEventKinds.has(evt.id)) this._sentEventKinds.delete(evt.id);
        this._sentEventKinds.set(evt.id, evt.kind);
        if (this._sentEventKinds.size > 1000) {
            const firstKey = this._sentEventKinds.keys().next().value;
            this._sentEventKinds.delete(firstKey);
        }
    },

    _ownNymChannelRow(m) {
        return !!m && m.isOwn === true && !m.isPM && !!this.pubkey && m.pubkey === this.pubkey;
    },

    _ownChannelRowFind(eventId) {
        if (!eventId || !(this.messages instanceof Map)) return null;
        for (const [key, list] of this.messages) {
            if (!Array.isArray(list) || !list.length) continue;
            const idx = typeof this._msgIndexOf === 'function' ? this._msgIndexOf(list) : null;
            const m = idx && !idx.clash ? idx.map.get(eventId) : list.find((x) => x && x.id === eventId);
            if (m && m.id === eventId && this._ownNymChannelRow(m)) return { key, list, msg: m };
        }
        return null;
    },

    _ownChannelSendFind(eventId) {
        const kind = this._sentEventKinds && this._sentEventKinds.get(eventId);
        if (kind !== 20000 && kind !== 23333) return null;
        return this._ownChannelRowFind(eventId);
    },

    _ownChannelSendAnswered(eventId, accepted, reason, fromRelay) {
        if (!this._ownSendTaken) this._ownSendTaken = new Set();
        if (!this._ownSendFailedIds) this._ownSendFailedIds = new Set();
        if (accepted) {
            this._ownSendTaken.add(eventId);
            if (this._ownSendTaken.size > 500) this._ownSendTaken.delete(this._ownSendTaken.values().next().value);
            if (!this._ownSendFailedIds.delete(eventId)) return;
            const hit = this._ownChannelSendFind(eventId);
            if (hit && hit.msg.deliveryStatus === 'failed') {
                delete hit.msg.deliveryStatus;
                const el = typeof this.findMessageElementAnywhere === 'function' ? this.findMessageElementAnywhere(eventId) : null;
                const mark = el && el.querySelector('.delivery-status.failed');
                if (mark) mark.remove();
                if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(hit.key);
            }
            return;
        }
        if (fromRelay || this._ownSendTaken.has(eventId)) return;
        const badge = /^restricted:\s*attestation badge required/i.test(reason);
        if (!badge && !/^restricted:\s*channel message limit reached/i.test(reason) && !/^rate-limited\b/i.test(reason)) return;
        const hit = this._ownChannelSendFind(eventId);
        if (!hit || hit.msg.deliveryStatus === 'failed') return;
        hit.msg.deliveryStatus = 'failed';
        this._ownSendFailedIds.add(eventId);
        if (this._ownSendFailedIds.size > 500) this._ownSendFailedIds.delete(this._ownSendFailedIds.values().next().value);
        if (typeof this._updateDeliveryStatusEl === 'function') this._updateDeliveryStatusEl(eventId, 'failed', eventId);
        if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(hit.key);
        if (badge && typeof this.ensureAttestBadge === 'function') {
            const now = Date.now();
            const force = !(this._ownSendBadgeForcedAt > now - 600000);
            if (force) this._ownSendBadgeForcedAt = now;
            try { Promise.resolve(this.ensureAttestBadge(force ? { force: true } : undefined)).catch(() => { }); } catch (_) { }
        }
    },

    _channelRetryMarkHtml(message) {
        if (!message || message.deliveryStatus !== 'failed' || !this._ownNymChannelRow(message)) return '';
        return `<span class="delivery-status failed nm-pointer" title="${this.escapeHtml(this.uiText('Failed to send - click to retry'))}" data-retry-event-id="${this.escapeHtml(String(message.id || ''))}">!</span>`;
    },

    _channelRetryFailed(eventId) {
        const hit = this._ownChannelRowFind(eventId);
        if (!hit || hit.msg.deliveryStatus !== 'failed') return false;
        const { key, list, msg } = hit;
        const at = list.indexOf(msg);
        if (at < 0) return false;
        list.splice(at, 1);
        if (this._msgIndex) this._msgIndex.delete(list);
        if (this._ownSendFailedIds) this._ownSendFailedIds.delete(eventId);
        if (this.channelDOMCache) this.channelDOMCache.delete(key);
        if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(key);
        const el = typeof this.findMessageElementAnywhere === 'function' ? this.findMessageElementAnywhere(eventId) : null;
        if (el) el.remove();
        this.publishMessage(msg.content, msg.geohash || msg.channel || key, msg.geohash || '', msg.threadRoot || null);
        return true;
    },

    _recordWriteRefusal(relayUrl, eventId) {
        if (typeof relayUrl !== 'string' || !relayUrl.startsWith('wss://')) return;
        if (relayUrl === this.appRelay || this._coreRelayUrls().includes(relayUrl)) return;
        const kind = this._sentEventKinds && this._sentEventKinds.get(eventId);
        if (typeof kind !== 'number' || kind === 1059) return;
        if (!this._relayWriteRefused) this._relayWriteRefused = new Map();
        let kinds = this._relayWriteRefused.get(relayUrl);
        if (!kinds) {
            if (this._relayWriteRefused.size >= 256) return;
            kinds = new Set();
            this._relayWriteRefused.set(relayUrl, kinds);
        }
        if (kinds.size < 64) kinds.add(kind);
        this._recordEventKindRejection(relayUrl, eventId);
    },

    _writeRefusedFor(kind) {
        const out = new Set();
        if (typeof kind !== 'number' || !this._relayWriteRefused) return out;
        for (const [url, kinds] of this._relayWriteRefused) if (kinds.has(kind)) out.add(url);
        return out;
    },

    _recordEventKindRejection(relayUrl, eventId) {
        if (!relayUrl || relayUrl === 'relay-pool' || !eventId) return;
        const kind = this._sentEventKinds && this._sentEventKinds.get(eventId);
        if (typeof kind !== 'number') return;
        if (!this._relayUnsupportedKinds) this._relayUnsupportedKinds = new Map();
        let set = this._relayUnsupportedKinds.get(relayUrl);
        if (!set) {
            set = new Set();
            this._relayUnsupportedKinds.set(relayUrl, set);
        }
        if (!set.has(kind)) {
            set.add(kind);
            this._sendKindBlacklistToWorkers();
        }
    },

    _sendKindBlacklistToWorkers() {
        if (!this.useRelayProxy || !this._isAnyPoolOpen()) return;
        if (!this._relayUnsupportedKinds || this._relayUnsupportedKinds.size === 0) return;
        const payload = {};
        for (const [relay, kinds] of this._relayUnsupportedKinds) {
            payload[relay] = [...kinds];
        }
        const msg = JSON.stringify(['KIND_BLACKLIST', payload]);
        for (const p of this.poolSockets) {
            this._safeWsSend(p.ws, msg, { critical: true });
        }
    },

    _poolSend(data) {
        if (Array.isArray(data) && data[0] === 'REQ') {
            data = this._normalizeReqPayload(data);
        }
        if (typeof this._privLaneDivert === 'function' && !(data = this._privLaneDivert(data))) return;
        const msg = typeof data === 'string' ? data : JSON.stringify(data);
        const critical = Array.isArray(data) && (data[0] === 'EVENT' || data[0] === 'DM_EVENT' || data[0] === 'GEO_EVENT' || data[0] === 'CLOSE');
        if (Array.isArray(data) && (data[0] === 'EVENT' || data[0] === 'GEO_EVENT')) this._dmOutboxCharge(1);
        const eventId = Array.isArray(data) && data[0] !== 'CLOSE' && critical && data[1] && typeof data[1].id === 'string' ? data[1].id : null;
        for (const p of this.poolSockets) {
            this._safeWsSend(p.ws, msg, { critical });
            if (eventId) this._notePoolUnacked(p, eventId, msg);
            const next = p._next;
            if (!next) continue;
            if (next.ws && next.ws.readyState === WebSocket.OPEN) this._safeWsSend(next.ws, msg, { critical });
            if (eventId) this._notePoolUnacked(next, eventId, msg);
        }
    },

    // Role scoping is a no-op now; kept as an alias for existing callers.
    _poolSendToRole(role, data) {
        this._poolSend(data);
    },

    _poolSubscribeOnWorker(shardId) {
        this._poolSubscribeOnEntry(this.poolSockets.find(w => w.id === shardId));
    },

    _poolSubscribeOnEntry(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN) return;
        this._keptPoolSubsOnEntry(p);
        // Re-subscribe only this socket with the live sub ids, so one shard recycle doesn't re-REQ the pool.
        if (!this._lastPoolSubId || !this._lastPoolFilters) {
            this._poolSubscribe();
            return;
        }
        const host = p._pendingFor;
        const catchUp = !!(host && this._poolHeardSince(host, host._refreshAt || Infinity));
        for (const [id, part] of this._mainReqParts(this._lastPoolSubId, this._lastPoolFilters)) {
            const filters = part.map((f) => ({ ...f }));
            if (catchUp) this._applyReconnectSince(filters, this._poolReturnSinceCap(p.id));
            this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(["REQ", id, ...filters])), { critical: true });
        }
        p._mainSubId = this._lastPoolSubId;
        p._mainSubAt = Date.now();
        if (typeof this._privLaneEph !== 'function' || !this._privLaneEph()) this._poolEphOnEntry(p);
        this._sendPresenceSubToEntry(p);
        this._poolTypingOnEntry(p);
        this._catchUpLiveGap();
    },

    _getShardSinceFloor(shardId) {
        const nowSec = Math.floor(Date.now() / 1000);
        const since24h = nowSec - 86400;
        if (!this._reconnectingShards || !this._reconnectingShards.has(shardId)) return since24h;
        const seen = this._shardLastSeenAt && this._shardLastSeenAt.get(shardId);
        if (typeof seen !== 'number' || seen < since24h) return since24h;
        const lastSeen = Math.min(seen, nowSec);
        const buffered = lastSeen - 30;
        return buffered > since24h ? buffered : since24h;
    },

    _updateShardLastSeen(shardId, createdAt) {
        if (!shardId || typeof createdAt !== 'number' || createdAt <= 0) return;
        createdAt = Math.min(createdAt, Math.floor(Date.now() / 1000));
        if (!this._shardLastSeenAt) this._shardLastSeenAt = new Map();
        const cur = this._shardLastSeenAt.get(shardId) || 0;
        if (createdAt <= cur) return;
        this._shardLastSeenAt.set(shardId, createdAt);
        if (typeof this._schedulePoolStatePersist === 'function') {
            this._schedulePoolStatePersist();
        }
    },

    _buildGeoFilters(since24h) {
        return this._buildCriticalFilters(since24h);
    },

    _MAX_FILTERS_PER_REQ: 10,

    _isScopedFilter(f) {
        return !!f && (Array.isArray(f['#p']) || Array.isArray(f.authors));
    },

    _isChannelFilter(f) {
        if (!f || !Array.isArray(f.kinds) || this._isScopedFilter(f)) return false;
        if (f.kinds.includes(20000) || f.kinds.includes(23333)) return true;
        const k = Array.isArray(f['#k']) ? f['#k'].map(String) : [];
        if ((f.kinds.includes(7) || f.kinds.includes(5) || f.kinds.includes(9735) || f.kinds.includes(9322)) && (k.includes('20000') || k.includes('23333'))) return true;
        const t = Array.isArray(f['#t']) ? f['#t'] : [];
        return f.kinds.includes(30078) && t.some((x) => x === 'nym-presence' || x === 'nym-poll' || x === 'nym-poll-vote');
    },

    _chunkReqFilters(filters, max) {
        const size = Math.max(1, max || this._MAX_FILTERS_PER_REQ);
        const list = Array.isArray(filters) ? filters : [];
        const out = [];
        for (const group of [list.filter((f) => !this._isScopedFilter(f)), list.filter((f) => this._isScopedFilter(f))]) {
            for (let i = 0; i < group.length; i += size) out.push(group.slice(i, i + size));
        }
        return out;
    },

    _mainReqParts(subId, filters) {
        const channel = [];
        const personal = [];
        for (const f of Array.isArray(filters) ? filters : []) (this._isChannelFilter(f) ? channel : personal).push(f);
        const parts = [];
        this._chunkReqFilters(channel).forEach((chunk, i) => parts.push([i ? `${subId}~g${i}` : subId, chunk]));
        this._chunkReqFilters(personal).forEach((chunk, i) => parts.push([`${subId}~p${i}`, chunk]));
        return parts;
    },

    _poolPartIds() {
        if (!this._lastPoolSubId) return [];
        const ids = this._mainReqParts(this._lastPoolSubId, this._lastPoolFilters || []).map((part) => part[0]);
        return ids.length ? ids : [this._lastPoolSubId];
    },

    _buildCriticalFilters(since24h, channelSince) {
        const filters = [];
        const nowSec = Math.floor(Date.now() / 1000);
        const channelMode = !this.settings.groupChatPMOnlyMode;
        const d1Available = this._d1Backed();
        const serverNow = typeof this._serverNowSec === 'function' ? this._serverNowSec() : nowSec;
        const chSince = d1Available ? Math.min(nowSec, serverNow) : ((typeof channelSince === 'number') ? channelSince : since24h);
        const lim = (n) => d1Available ? 1 : n;

        if (this.pubkey) {
            filters.push({ kinds: [1059], "#p": [this.pubkey], limit: this._pmD1Restores() ? 1 : 500 });
        }
        if (channelMode && this._channelScoped()) {
            filters.push(...this._scopedChannelFilters(this._scopedChannelKeys(), chSince));
        } else if (channelMode) {
            // Deliberately unscoped: the sidebar discovers channels by watching this stream.
            filters.push(d1Available ? { kinds: [20000], since: nowSec - 3600, limit: 200 } : { kinds: [20000], since: chSince });
            filters.push({ kinds: [23333], since: chSince });
        }
        if (this.pubkey) {
            const f = { kinds: [7], "#p": [this.pubkey], "#k": ["20000", "23333"], limit: lim(100) };
            if (d1Available) f.since = nowSec;
            filters.push(f);
        }
        if (channelMode) {
            filters.push({ kinds: [7], "#k": ["20000", "23333"], since: chSince, limit: lim(100) });
        }
        {
            const f = { kinds: [7], "#k": ["1059"], limit: lim(100) };
            if (d1Available) f.since = nowSec;
            filters.push(f);
        }
        if (channelMode) {
            filters.push({ kinds: [5], "#k": ["20000", "23333", "1059"], since: d1Available ? nowSec : since24h, limit: lim(100) });
        }
        if (this.pubkey) {
            filters.push({ kinds: [9735, 9322], "#p": [this.pubkey], "#k": ["20000", "23333", "1059", "0"], since: chSince, limit: lim(200) });
        }
        if (channelMode) {
            filters.push({ kinds: [9735, 9322], "#k": ["20000", "23333"], since: chSince, limit: lim(100) });
        }
        filters.push({ kinds: [9735], "#k": ["1059"], since: chSince, limit: lim(100) });

        if (this.pubkey) {
            filters.push({ kinds: [25051], "#p": [this.pubkey], since: nowSec - 120, limit: lim(50) });
        }
        {
            const f = { kinds: [30078], "#t": ["nym-presence"], limit: lim(100) };
            if (d1Available) f.since = nowSec;
            filters.push(f);
        }
        if (channelMode) {
            filters.push({ kinds: [30078], "#t": ["nym-poll", "nym-poll-vote"], since: d1Available ? chSince - 900 : chSince, limit: 100 });
        }
        // Scoped to conversation partners, group members and ourselves; follows the send gate (pqSendCapable).
        if (this.pubkey && typeof this.pqEnabled === 'function' && this.pqEnabled()) {
            const pqAuthors = new Set([this.pubkey]);
            if (this.pmConversations) {
                for (const pk of this.pmConversations.keys()) {
                    if (this._isNostrHex64(pk)) pqAuthors.add(pk);
                }
            }
            if (this.groupConversations) {
                for (const [, group] of this.groupConversations) {
                    for (const pk of (group.members || [])) {
                        if (this._isNostrHex64(pk)) pqAuthors.add(pk);
                    }
                }
            }
            const authors = [...pqAuthors].slice(0, 500);
            if (d1Available) {
                filters.push({
                    kinds: [30078], "#t": [this.PQ_D_TAG], since: nowSec, limit: 1
                });
            } else {
                filters.push({
                    kinds: [30078], "#t": [this.PQ_D_TAG], authors,
                    limit: authors.length
                });
            }
        }
        if (d1Available) {
            filters.push({ kinds: [30078], "#t": ["nym-vouches"], since: nowSec, limit: 1 });
        } else {
            const vouchAuthors = this.nymchatPubkeys
                ? [...this.nymchatPubkeys].filter(pk => this._isNostrHex64(pk)).slice(0, 500)
                : [];
            if (vouchAuthors.length > 0) {
                filters.push({ kinds: [30078], "#t": ["nym-vouches"], authors: vouchAuthors, limit: vouchAuthors.length });
            }
        }
        {
            const f = { kinds: [30030], limit: d1Available ? 1 : 300 };
            if (d1Available) f.since = nowSec;
            filters.push(f);
        }
        if (this.pubkey) {
            filters.push({ kinds: [25052], since: d1Available ? nowSec : nowSec - 86400, limit: lim(100) });
            filters.push({ kinds: [10030], authors: [this.pubkey], limit: 1 });
        }
        if (d1Available) {
            if (this.pubkey) {
                filters.push({ kinds: [0], authors: [this.pubkey], since: nowSec, limit: 1 });
            }
        } else {
            const profileAuthors = this.pmConversations
                ? Array.from(this.pmConversations.keys()).filter(pk => typeof pk === 'string' && pk.length === 64)
                : [];
            if (this.pubkey && !profileAuthors.includes(this.pubkey)) {
                profileAuthors.push(this.pubkey);
            }
            if (profileAuthors.length > 0) {
                filters.push({ kinds: [0], authors: profileAuthors });
            }
        }

        return filters;
    },

    _isNostrHex64(s) {
        return typeof s === 'string' && s.length === 64 && /^[0-9a-f]{64}$/i.test(s);
    },

    // Raise broad filters' since to their oldest per-kind watermark; scoped filters and gift wraps are untouched.
    _applyReconnectSince(filters, capSec) {
        if (!this._poolKindNewest || this._poolKindNewest.size === 0) return;
        const GAP = 120;
        const nowSec = Math.floor(Date.now() / 1000);
        for (const f of filters) {
            if (!f || !Array.isArray(f.kinds) || f.kinds.length === 0) continue;
            if (f.authors || f['#p']) continue;
            if (f.kinds.includes(1059)) continue;
            if (f.kinds.length === 1 && f.kinds[0] === 20000 && typeof f.limit === 'number') continue;
            let oldest = Infinity;
            for (const k of f.kinds) {
                const w = this._poolKindNewest.get(k);
                if (typeof w !== 'number') { oldest = -Infinity; break; }
                if (w < oldest) oldest = w;
            }
            if (!isFinite(oldest)) continue;
            const floor = Math.min(oldest, nowSec, typeof capSec === 'number' ? capSec : Infinity) - GAP;
            if (typeof f.since !== 'number' || f.since < floor) f.since = floor;
        }
    },

    _poolSubscribe(opts) {
        if (!this._isAnyPoolOpen()) return;
        for (const p of this.poolSockets) this._keptPoolSubsOnEntry(p);
        if (opts && opts.onReturn && this._poolReturnCovered()) {
            this._lastPoolFilters = this._poolBuildFilters();
            this._sendPresenceSubToPool();
            this._poolEphOnReturn();
            this._resubscribeChannels();
            this._catchUpLiveGap();
            return;
        }

        if (this._lastPoolSubId) {
            if (!this._poolSubsRetiring) this._poolSubsRetiring = new Set();
            for (const id of this._poolPartIds()) this._poolSubsRetiring.add(id);
        }
        const subId = Math.random().toString(36).substring(2);
        this._lastPoolSubId = subId;
        // With D1 backfill available, ask relays for a short real-time window only; else 24h.
        const filters = this._poolBuildFilters();
        this._lastPoolFilters = filters;
        for (const [id, part] of this._mainReqParts(subId, filters)) this._poolSend(["REQ", id, ...part]);
        this._sendPresenceSubToPool();
        this._schedulePoolSubRetire(this._poolSubRetireMaxMs);

        if (opts && opts.onReturn) this._poolEphOnReturn();
        else this._refreshEphemeralSubscriptions();

        this._resubscribeChannels();
        this._catchUpLiveGap();
    },

    _poolBuildFilters() {
        const nowSec = Math.floor(Date.now() / 1000);
        const isReconnect = this._poolHasSubscribed;
        this._poolHasSubscribed = true;
        const since24h = nowSec - 86400;
        const channelSince = this._d1Backed() ? nowSec - 300 : since24h;
        const filters = this._buildCriticalFilters(since24h, channelSince);
        if (isReconnect) this._applyReconnectSince(filters);
        return filters;
    },

    _poolReturnCovered() {
        let open = 0;
        for (const p of this.poolSockets) {
            if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) continue;
            open++;
            if (p._next && !p._next._closing) continue;
            if (p._mainSubId === this._lastPoolSubId && Date.now() - (p._mainSubAt || 0) < POOL_RESUME_PROBE_TIMEOUT_MS + POOL_CONNECT_TIMEOUT_MS) continue;
            return false;
        }
        return open > 0;
    },

    _poolReturnSinceCap(shardId) {
        const seen = this._shardLastSeenAt && this._shardLastSeenAt.get(shardId);
        const caps = [typeof seen === 'number' ? Math.min(seen, Math.floor(Date.now() / 1000)) : -Infinity];
        if (this._liveGapAt) caps.push(Math.floor(this._liveGapAt / 1000));
        return Math.min(...caps);
    },

    _poolSubRetireGraceMs: 1500,
    _poolSubRetireMaxMs: 10000,

    _schedulePoolSubRetire(ms) {
        if (!this._poolSubsRetiring || !this._poolSubsRetiring.size) return;
        if (this._poolSubRetireTimer) clearTimeout(this._poolSubRetireTimer);
        this._poolSubRetireTimer = setTimeout(() => {
            this._poolSubRetireTimer = null;
            const ids = [...(this._poolSubsRetiring || [])];
            if (this._poolSubsRetiring) this._poolSubsRetiring.clear();
            const live = new Set(this._poolPartIds());
            for (const id of ids) {
                if (!live.has(id)) this._poolSend(["CLOSE", id]);
            }
        }, ms);
    },

    _notePoolSubLive(subId) {
        const live = this._lastPoolSubId;
        if (!live || typeof subId !== 'string') return;
        if (subId !== live && !subId.startsWith(live + '~')) return;
        if (!this._poolSubsRetiring || !this._poolSubsRetiring.size || this._poolSubRetireLiveFor === live) return;
        this._poolSubRetireLiveFor = live;
        this._schedulePoolSubRetire(this._poolSubRetireGraceMs);
    },

    _noteLiveGap(lastLiveAt, socketLost) {
        const now = Date.now();
        const at = lastLiveAt > 0 && lastLiveAt < now ? Math.max(lastLiveAt, now - 86400000) : now;
        if (!this._liveGapAt || at < this._liveGapAt) this._liveGapAt = at;
        if (socketLost) this._liveGapSocketLost = true;
        this._liveGapSeq = (this._liveGapSeq || 0) + 1;
    },

    _liveGapChannelKeys() {
        const keys = new Set();
        const current = this.currentGeohash || this.currentChannel;
        if (current) keys.add(current);
        if (this._cvActive && Array.isArray(this._cvColumns)) {
            for (const col of this._cvColumns) {
                const key = col && col.type === 'channel' ? (col.geohash || col.channel) : '';
                if (key) keys.add(key);
            }
        }
        if (this.userJoinedChannels) this.userJoinedChannels.forEach(k => { if (k) keys.add(k); });
        if (this.pinnedChannels) this.pinnedChannels.forEach(k => { if (k) keys.add(k); });
        if (typeof document !== 'undefined') {
            document.querySelectorAll('#channelList .channel-item').forEach(el => {
                const k = el.dataset && (el.dataset.geohash || el.dataset.channel);
                if (k) keys.add(k);
            });
        }
        if (this.channels) this.channels.forEach((v, k) => { if (k) keys.add(k); });
        return [...keys];
    },

    _scheduleLiveGapSettle(since) {
        if (this._liveGapSettleTimer) clearTimeout(this._liveGapSettleTimer);
        this._liveGapSettleSince = Math.min(since, this._liveGapSettleSince || since);
        if (this._d1Backed()) {
            if (this._liveGapFollowTimer) clearTimeout(this._liveGapFollowTimer);
            this._liveGapFollowTimer = setTimeout(() => {
                this._liveGapFollowTimer = null;
                this._liveGapD1Pass(this._liveGapSettleSince || since, false);
            }, this._liveGapFollowUpMs || 7000);
        }
        this._liveGapSettleTimer = setTimeout(() => {
            const from = this._liveGapSettleSince;
            this._liveGapSettleTimer = null;
            if (!this._liveGapInFlight) this._liveGapSettleSince = 0;
            this._liveGapD1Pass(from, this._d1Backed() && !this._liveGapInFlight);
        }, this._liveGapSettleMs || 35000);
    },

    _liveGapD1Pass(from, channels) {
        const passes = [];
        if (channels && typeof this._restoreListedChannels === 'function') {
            passes.push(Promise.resolve()
                .then(() => this._restoreListedChannels({ force: true, since: from, paced: true }))
                .then((ok) => !!ok, () => false));
        }
        const gap = this._d1Backed() && Number.isFinite(from) && from > 0 && typeof this._pmGapRestore === 'function';
        if (gap) {
            const prev = this._gapD1Floor > 0 ? this._gapD1Floor : 0;
            const held = !prev || from < prev;
            if (held) this._gapD1Floor = from;
            const reads = [this._pmGapRestore(from)];
            const ephPks = typeof this._getAllSelfEphemeralPubkeys === 'function' ? this._getAllSelfEphemeralPubkeys() : [];
            if (ephPks && ephPks.length && typeof this._recoverEphemeralHistory === 'function') {
                reads.push(this._recoverEphemeralHistory(ephPks, { force: true }));
            }
            passes.push(Promise.all(reads.map((p) => Promise.resolve(p).catch(() => { })))
                .then(() => true, () => false)
                .finally(() => { if (held && this._gapD1Floor === from) this._gapD1Floor = prev && this._liveGapInFlight ? prev : 0; }));
        } else if (typeof this.pmRestoreFromD1 === 'function') {
            passes.push(Promise.resolve()
                .then(() => this.pmRestoreFromD1())
                .then(() => true, () => false));
        }
        if (!passes.length) return Promise.resolve();
        return Promise.all(passes).then((oks) => {
            if (oks.some(Boolean) && typeof this.recomputeAllUnreadCounts === 'function') this.recomputeAllUnreadCounts();
            if (typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile(0);
        }, () => { });
    },

    _liveGapFollowUpMs: 7000,
    _liveGapSettleMs: 35000,

    _giftWrapBackdateSec: 172800,
    _giftWrapCatchUpLimit: 500,
    _giftWrapCatchUpWindowMs: 10000,
    _giftWrapCatchUpMaxKeys: 1000,

    _botAnonKeySet() {
        return new Set(typeof this.botAnonPubkeys === 'function' ? (this.botAnonPubkeys() || []) : []);
    },

    _giftWrapCatchUpFilter(floorSec) {
        const anon = this._botAnonKeySet();
        const eph = (!this._d1Backed() && typeof this._getAllSelfEphemeralPubkeys === 'function'
            ? (this._getAllSelfEphemeralPubkeys() || []) : []).filter((pk) => !anon.has(pk));
        const pks = [...new Set([this.pubkey, ...eph].filter(pk => typeof pk === 'string' && pk))]
            .slice(0, this._giftWrapCatchUpMaxKeys);
        if (!pks.length) return null;
        return {
            kinds: [1059],
            '#p': pks,
            since: Math.max(0, floorSec - this._giftWrapBackdateSec),
            limit: this._giftWrapCatchUpLimit
        };
    },

    _catchUpGiftWraps(floorSec) {
        if (!Number.isFinite(floorSec) || floorSec <= 0) return null;
        const filter = this._giftWrapCatchUpFilter(floorSec);
        if (!filter) return null;
        const subId = 'nym-gap-' + Math.random().toString(36).slice(2, 12);
        if (!this._subscriptionHandlers) this._subscriptionHandlers = new Map();
        this._subscriptionHandlers.set(subId, (type, data) => {
            if (type !== 'EVENT' || !data || data[0] !== subId) return;
            const ev = data[1];
            if (ev && ev.kind === 1059 && typeof ev.id === 'string' && ev.id) this._noteGapWrapFloor(ev.id, floorSec);
        });
        if (!this._gapWrapSubs) this._gapWrapSubs = new Set();
        this._gapWrapSubs.add(subId);
        this.sendRequestToAllRelays(['REQ', subId, filter]);
        setTimeout(() => {
            if (this._subscriptionHandlers) this._subscriptionHandlers.delete(subId);
            if (this._gapWrapSubs) this._gapWrapSubs.delete(subId);
            try { this.sendRequestToAllRelays(['CLOSE', subId]); } catch (_) { }
        }, this._giftWrapCatchUpWindowMs);
        return subId;
    },

    _noteGapWrapFloor(wrapId, floorSec) {
        if (!this._gapWrapFloors) this._gapWrapFloors = new Map();
        const floors = this._gapWrapFloors;
        floors.delete(wrapId);
        floors.set(wrapId, floorSec);
        while (floors.size > 2000) floors.delete(floors.keys().next().value);
    },

    _gapWrapVerdict(wrapId, rumor) {
        const floors = this._gapWrapFloors;
        if (!floors || !wrapId || !floors.has(wrapId)) return null;
        const floorSec = floors.get(wrapId);
        floors.delete(wrapId);
        const ts = rumor && Number.isFinite(rumor.created_at) ? rumor.created_at : 0;
        return { stale: ts < floorSec, floorSec };
    },

    _catchUpLiveGap() {
        if (!this._liveGapAt || this._liveGapInFlight) return;
        if (this.useRelayProxy && !this._isAnyPoolOpen()) {
            this._liveGapWaitAt = 0;
            return;
        }
        if (this.useRelayProxy && !this._poolFreshLive()) {
            if (!this._liveGapWaitAt) this._liveGapWaitAt = Date.now();
            const left = this._liveGapWaitAt + POOL_LIVE_WAIT_MS - Date.now();
            if (left > 0) {
                if (!this._liveGapWaitTimer) {
                    this._liveGapWaitTimer = setTimeout(() => {
                        this._liveGapWaitTimer = null;
                        this._catchUpLiveGap();
                    }, left);
                }
                return;
            }
        }
        this._liveGapWaitAt = 0;
        if (this._liveGapWaitTimer) { clearTimeout(this._liveGapWaitTimer); this._liveGapWaitTimer = null; }
        const seqAt = this._liveGapSeq;
        const since = Math.floor(this._liveGapAt / 1000) - 300;
        const d1Only = this._d1Backed();
        if (!this._pmD1Restores()) this._catchUpGiftWraps(since);
        if (!this._getApiHost || !this._getApiHost()) return;
        this._liveGapInFlight = true;
        if (d1Only) this._gapD1Floor = since;
        this.backfillFromD1OnReconnect({ force: true, since, socketLost: !!this._liveGapSocketLost, gap: d1Only, channels: this._liveGapChannelKeys(), paced: true, lossAt: this._liveGapAt, gapSeq: seqAt }).then((ok) => {
            if (!ok) return;
            if (this._liveGapSeq === seqAt) {
                this._liveGapAt = 0;
                this._liveGapSocketLost = false;
            }
            this._scheduleLiveGapSettle(since);
        }, () => { }).finally(() => {
            if (this._gapD1Floor === since) this._gapD1Floor = 0;
            this._liveGapInFlight = false;
            if (typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile(0);
            if (this._liveGapAt && this._liveGapSeq !== seqAt) this._catchUpLiveGap();
        });
    },

    // Direct mode only; in pool mode these come from D1 via the pool worker.
    _shardEphemeralKeys(ephPks, relayUrls, redundancy = 2) {
        const out = new Map(relayUrls.map(u => [u, []]));
        const n = relayUrls.length;
        if (!n || !ephPks.length) return out;
        // Fewer relays than the redundancy target: everyone gets everything.
        if (n <= redundancy) {
            for (const url of relayUrls) out.set(url, ephPks.slice());
            return out;
        }
        const hash = (str) => {
            let h = 0x811c9dc5;                       // FNV-1a, 32-bit
            for (let i = 0; i < str.length; i++) {
                h ^= str.charCodeAt(i);
                h = (h * 0x01000193) >>> 0;
            }
            return h;
        };
        for (const pk of ephPks) {
            const ranked = relayUrls
                .map(url => ({ url, score: hash(pk + '|' + url) }))
                .sort((a, b) => (b.score - a.score) || (a.url < b.url ? -1 : 1));
            for (let r = 0; r < redundancy; r++) out.get(ranked[r].url).push(pk);
        }
        return out;
    },

    _readableRelayUrls() {
        const urls = [];
        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) urls.push(url);
        });
        return urls.sort();
    },

    // One filter per relay carrying only that relay's shard.
    _sendShardedEphemeralReq(subId, ephPks, buildFilter) {
        const lane = typeof this._privLaneRelays === 'function' ? this._privLaneRelays() : [];
        const shards = this._shardEphemeralKeys(ephPks, this._readableRelayUrls().filter((u) => !lane.includes(u)));
        shards.forEach((keys, url) => {
            if (!keys.length) return;
            const relay = this.relayPool.get(url);
            if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
            const msg = JSON.stringify(this._normalizeReqPayload(['REQ', subId, buildFilter(keys)]));
            this._safeWsSend(relay.ws, msg, { critical: true });
        });
    },

    _pmInboxRestore(keys, opts) {
        if (!this._pmInboxQ) this._pmInboxQ = new Set();
        if (!this._pmInboxForced) this._pmInboxForced = new Set();
        const force = !!(opts && opts.force);
        for (const k of Array.isArray(keys) ? keys : []) {
            if (typeof k !== 'string' || !k) continue;
            this._pmInboxQ.add(k);
            if (force) this._pmInboxForced.add(k);
        }
        if (this._pmInboxRunning) return this._pmInboxRunning;
        const run = (async () => {
            const D = window.NymD1Cursor;
            if (!this._pmInboxDoneAt) this._pmInboxDoneAt = new Map();
            while (this._pmInboxQ.size) {
                const batch = [...this._pmInboxQ];
                this._pmInboxQ.clear();
                const now = Date.now();
                const forced = this._pmInboxForced;
                const due = D ? batch.filter((k) => forced.has(k) || !D.coalesce(this._pmInboxDoneAt.get(k), now)) : batch;
                for (const k of batch) forced.delete(k);
                if (due.length) await this._pmInboxPass(due);
            }
        })().finally(() => { if (this._pmInboxRunning === run) this._pmInboxRunning = null; });
        this._pmInboxRunning = run;
        return run;
    },

    async _pmInboxState(pk) {
        let st = this._pmInboxCur;
        if (!st || st.pk !== pk) {
            st = { pk, map: {}, loaded: false, holds: [], heldSince: 0 };
            this._pmInboxCur = st;
        }
        if (st.loaded) return this._pmCursorAdopt(st);
        if (typeof this.hydrateGate === 'function') {
            await Promise.race([this.hydrateGate(), new Promise((r) => setTimeout(r, 20000))]);
        }
        if (st.loaded) return this._pmCursorAdopt(st);
        if (this.pubkey !== pk) return st;
        st.loaded = true;
        const rec = typeof this._pmCursorMetaFor === 'function' ? this._pmCursorMetaFor('pmInboxCursors', pk) : null;
        if (rec && rec.map && typeof rec.map === 'object') {
            const opened = this._pmCursorOpen(rec.map, pk);
            st.opaque = opened.opaque;
            st.map = window.NymD1Cursor.inboxStore(opened.map, [], null, null);
            if (Number.isFinite(rec.heldSince) && rec.heldSince > 0) st.heldSince = rec.heldSince;
        }
        return st;
    },

    async _pmInboxRead(chunk, extra) {
        const events = [];
        const resp = await this._storageApiStream('pm-get', Object.assign({ pubkeys: chunk }, extra || {}), false, { statsAction: 'pm-get:inbox' });
        await this._readNdjsonStream(resp, (ev) => { if (ev) events.push(ev); });
        return { events, headers: resp.headers };
    },

    async _pmInboxReplay(events, hold) {
        events.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
        this._restoreFromD1Depth = (this._restoreFromD1Depth || 0) + 1;
        try {
            for (let k = 0; k < events.length; k++) {
                const ev = events[k];
                if (!ev || typeof ev.id !== 'string') continue;
                if (this._gapD1Floor > 0) this._noteGapWrapFloor(ev.id, this._gapD1Floor);
                try { await this.handleGiftWrapDM(ev, { fromD1: true }); } catch (_) { }
                const kind = hold && typeof this._pmWrapRetryable === 'function' ? this._pmWrapRetryable(ev) : false;
                if (kind) hold(ev, kind);
                if (k + 1 < events.length && typeof this._yieldIfDue === 'function') await this._yieldIfDue();
            }
        } finally {
            this._restoreDepthLeave();
        }
    },

    async _pmInboxPass(keys) {
        const D = window.NymD1Cursor;
        const pk = this.pubkey;
        if (!D) {
            for (let i = 0; i < keys.length; i += 200) {
                const r = await this._pmInboxRead(keys.slice(i, i + 200));
                await this._pmInboxReplay(r.events, null);
            }
            return;
        }
        const st = await this._pmInboxState(pk);
        if (this.pubkey !== pk) return;
        const holdFor = (chunk, after) => (ev, kind) => {
            if (st.holds.some((h) => h.id === ev.id)) return;
            const now = Date.now();
            const persist = kind === 'hold';
            const since = persist && st.heldSince && now - st.heldSince < D.HOLD_MS ? st.heldSince : now;
            if (persist && !st.heldSince) st.heldSince = since;
            st.holds.push({ id: ev.id, ev, since, persist, keys: chunk.slice(), after: D.valid(after) ? after : null });
            while (st.holds.length > 500) st.holds.shift();
        };
        const done = (chunk) => { const t = Date.now(); for (const k of chunk) this._pmInboxDoneAt.set(k, t); };
        const legacyRead = async (chunk) => {
            const r = await this._pmInboxRead(chunk);
            if (this.pubkey !== pk) return;
            await this._pmInboxReplay(r.events, holdFor(chunk, null));
            const head = D.fromHead(r.headers.get('X-Cursor-Head'));
            if (head) st.map = D.inboxStore(st.map, chunk, head, null);
            done(chunk);
        };
        const plan = D.inboxPlan(keys, st.map);
        for (const chunk of plan.legacy) {
            try { await legacyRead(chunk); } catch (_) { }
            if (this.pubkey !== pk) return;
        }
        for (const group of plan.cursor) {
            let after = group.after;
            let best = null;
            let legacy = false;
            try {
                for (let page = 0; page < D.CATCHUP_PAGES; page++) {
                    const r = await this._pmInboxRead(group.keys, { after, limit: D.PAGE_LIMIT });
                    if (this.pubkey !== pk) return;
                    const step = D.step(page, after, r.headers.get('X-Cursor'), r.headers.get('X-Has-More'));
                    if (!step.serverOk) {
                        legacy = true;
                        await this._pmInboxReplay(r.events, null);
                        break;
                    }
                    await this._pmInboxReplay(r.events, holdFor(group.keys, after));
                    best = D.newer(best, step.cursor);
                    if (!step.next) break;
                    after = step.next;
                    if ((page + 1) % D.MAX_PAGES === 0) {
                        st.map = D.inboxStore(st.map, group.keys, best, null);
                        this._pmInboxCommit();
                    }
                }
            } catch (_) { }
            if (this.pubkey !== pk) return;
            if (legacy) {
                const next = {};
                for (const [k, v] of Object.entries(st.map)) if (!group.keys.includes(k)) next[k] = v;
                st.map = next;
                st.legacyServer = true;
                try { await this._pmInboxRead(group.keys).then((r) => this._pmInboxReplay(r.events, null)); } catch (_) { }
                done(group.keys);
                continue;
            }
            if (best) st.map = D.inboxStore(st.map, group.keys, best, null);
            done(group.keys);
        }
        if (st.legacyServer) st.map = {};
        await this._pmInboxRetryHeld();
        this._pmInboxCommit();
    },

    async _botAnonInboxRestore(keys, opts) {
        const force = !!(opts && opts.force);
        const D = window.NymD1Cursor;
        const pk = this.pubkey;
        if (!D || typeof this._botAnonStream !== 'function' || typeof this._botAnonIdentities !== 'function') return;
        const st = await this._pmInboxState(pk);
        if (this.pubkey !== pk) return;
        if (!this._pmInboxDoneAt) this._pmInboxDoneAt = new Map();
        const ids = this._botAnonIdentities();
        for (const key of keys) {
            const id = ids.find((i) => i.pk === key);
            if (!id || (!force && D.coalesce(this._pmInboxDoneAt.get(key), Date.now()))) continue;
            try {
                if (!D.valid(st.map[key])) {
                    const r = await this._botAnonStream(id, { since: 0, before: 0, limit: 1000 });
                    if (this.pubkey !== pk) return;
                    await this._pmInboxReplay(r.events, null);
                    const head = D.fromHead(r.headers.get('X-Cursor-Head'));
                    if (head) st.map = D.inboxStore(st.map, [key], head, null);
                } else {
                    let after = D.startAfter(st.map[key]);
                    let best = null;
                    let legacy = false;
                    for (let page = 0; page < D.CATCHUP_PAGES; page++) {
                        const r = await this._botAnonStream(id, { after, limit: D.PAGE_LIMIT });
                        if (this.pubkey !== pk) return;
                        const step = D.step(page, after, r.headers.get('X-Cursor'), r.headers.get('X-Has-More'));
                        await this._pmInboxReplay(r.events, null);
                        if (!step.serverOk) { legacy = true; break; }
                        best = D.newer(best, step.cursor);
                        if (!step.next) break;
                        after = step.next;
                    }
                    if (legacy) {
                        const next = Object.assign({}, st.map);
                        delete next[key];
                        st.map = next;
                        const r = await this._botAnonStream(id, { since: 0, before: 0, limit: 1000 });
                        await this._pmInboxReplay(r.events, null);
                    } else if (best) {
                        st.map = D.inboxStore(st.map, [key], best, null);
                    }
                }
                this._pmInboxDoneAt.set(key, Date.now());
            } catch (_) { }
        }
        this._pmInboxCommit();
    },

    async _pmInboxRetryHeld() {
        const st = this._pmInboxCur;
        if (!st || st.pk !== this.pubkey || !st.holds.length || this._pmInboxRetrying) return false;
        this._pmInboxRetrying = true;
        let changed = false;
        try {
            const D = window.NymD1Cursor;
            const now = Date.now();
            const keep = new Set();
            const held = st.holds.slice();
            const seen = new Set(held.map((h) => h.id));
            for (const h of held) {
                if (this._decryptedWrapIds && this._decryptedWrapIds.has(h.id)) { changed = true; continue; }
                if (now - h.since >= D.HOLD_MS) { changed = true; continue; }
                try { await this.handleGiftWrapDM(h.ev, { fromD1: true }); } catch (_) { }
                if (this._decryptedWrapIds && this._decryptedWrapIds.has(h.id)) { changed = true; continue; }
                keep.add(h.id);
            }
            if (this._pmInboxCur === st) {
                st.holds = st.holds.filter((h) => !seen.has(h.id) || keep.has(h.id));
                if (!st.holds.length) st.heldSince = 0;
            }
        } finally {
            this._pmInboxRetrying = false;
        }
        if (changed) this._pmInboxCommit();
        return changed;
    },

    _pmInboxCommit() {
        const st = this._pmInboxCur;
        const D = window.NymD1Cursor;
        if (!D || !st || st.pk !== this.pubkey || typeof this._pmMetaCommit !== 'function') return;
        const live = typeof this._getAllSelfEphemeralPubkeys === 'function' ? this._getAllSelfEphemeralPubkeys() : null;
        st.map = D.inboxStore(st.map, [], null, live);
        const now = Date.now();
        const out = Object.assign({}, st.map);
        const active = st.holds.filter((h) => h.persist && now - h.since < D.HOLD_MS);
        for (const h of active) {
            for (const k of h.keys) {
                if (!(k in out)) continue;
                if (!D.valid(h.after)) delete out[k];
                else out[k] = D.older(out[k], h.after);
            }
        }
        this._pmMetaCommit({ key: 'pmInboxCursors', pk: st.pk, map: this._pmCursorSeal(out, st), heldSince: active.length ? st.heldSince || now : 0 });
    },

    _pmCursorOpaque(owner, k) {
        const h = window.NostrTools._sha256(new TextEncoder().encode('nym-pm-cursor:' + owner + ':' + k));
        let s = '';
        for (let i = 0; i < 16; i++) s += h[i].toString(16).padStart(2, '0');
        return 'o:' + s;
    },

    _pmCursorSeal(map, st) {
        const out = {};
        const anon = (k) => typeof this.isBotAnonPubkey === 'function' && this.isBotAnonPubkey(k);
        for (const k of Object.keys(map)) out[anon(k) ? this._pmCursorOpaque(st.pk, k) : k] = map[k];
        const opaque = st.opaque || {};
        for (const k of Object.keys(opaque)) if (!(k in out)) out[k] = opaque[k];
        return out;
    },

    _pmCursorAdopt(st) {
        if (!st.opaque || !Object.keys(st.opaque).length) return st;
        const opened = this._pmCursorOpen(st.opaque, st.pk);
        if (!Object.keys(opened.map).length) return st;
        st.map = Object.assign(window.NymD1Cursor.inboxStore(opened.map, [], null, null), st.map);
        st.opaque = opened.opaque;
        return st;
    },

    _pmCursorOpen(map, owner) {
        const ids = new Map();
        const anon = typeof this.botAnonPubkeys === 'function' ? this.botAnonPubkeys() : [];
        for (const a of anon) ids.set(this._pmCursorOpaque(owner, a), a);
        const out = {};
        const opaque = {};
        for (const k of Object.keys(map)) {
            if (k.indexOf('o:') !== 0) out[k] = map[k];
            else if (ids.has(k)) out[ids.get(k)] = map[k];
            else opaque[k] = map[k];
        }
        return { map: out, opaque };
    },

    async _recoverEphemeralHistory(ephPks, opts) {
        if (!Array.isArray(ephPks) || ephPks.length === 0) return;
        const since = this._isFreshDevice
            ? 0
            : (this.lastPMSyncTime > 0 ? Math.max(0, this.lastPMSyncTime - 300) : 0);

        if (this._getApiHost && this._getApiHost() && typeof this._storageApiStream === 'function') {
            const anon = this._botAnonKeySet();
            const groupKeys = ephPks.filter((k) => !anon.has(k));
            const anonKeys = ephPks.filter((k) => anon.has(k));
            if (groupKeys.length) {
                try { await this._pmInboxRestore(groupKeys, opts); } catch (_) { }
            }
            if (anonKeys.length) {
                try { await this._botAnonInboxRestore(anonKeys, opts); } catch (_) { }
            }
            return;
        }

        const anon = this._botAnonKeySet();
        ephPks = ephPks.filter((k) => !anon.has(k));
        if (!ephPks.length) return;
        const filter = { kinds: [1059], '#p': ephPks, limit: Math.min(ephPks.length * 20, 1000) };
        if (since > 0) filter.since = since;
        const subId = Math.random().toString(36).substring(2);
        this._registerBackfillSub(subId);

        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSendToRole('critical', ['REQ', subId, filter]);
        } else {
            // Sharded: no relay gets the whole ephemeral set (_shardEphemeralKeys).
            this._sendShardedEphemeralReq(subId, ephPks, (keys) => {
                const f = { kinds: [1059], '#p': keys, limit: Math.min(keys.length * 20, 1000) };
                if (since > 0) f.since = since;
                return f;
            });
        }

        await this._waitForEoseOrTimeout(subId, 5000);
    },

    _scheduleEphemeralSubRefresh(delayMs = 2000) {
        this._ephSubRefreshPending = true;
        if (this._ephSubRefreshTimer) return;
        const run = () => {
            if (!this._ephSubRefreshPending) { this._ephSubRefreshTimer = null; return; }
            if (this._ephRefreshInFlight) {
                this._ephSubRefreshTimer = setTimeout(run, 1000);
                return;
            }
            this._ephSubRefreshPending = false;
            if (!this._ownEphemeralKeysCovered()) this._refreshEphemeralSubscriptions();
            this._ephSubRefreshTimer = setTimeout(run, delayMs);
        };
        run();
    },

    _closeEphemeralSubs(subIds) {
        for (const oldSubId of subIds || []) {
            const quiet = typeof this._privLaneFrame === 'function' && this._privLaneFrame(JSON.stringify(['CLOSE', oldSubId]));
            if (quiet && this.useRelayProxy) continue;
            if (this.useRelayProxy && this._isAnyPoolOpen()) {
                this._poolSendToRole('critical', ['CLOSE', oldSubId]);
            } else {
                const closeMsg = JSON.stringify(['CLOSE', oldSubId]);
                this.relayPool.forEach(relay => {
                    if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        this._safeWsSend(relay.ws, closeMsg, { critical: true });
                    }
                });
            }
        }
    },

    _ephemeralSubTransportOpen() {
        if (this.useRelayProxy && this._isAnyPoolOpen()) return true;
        if (!this.relayPool) return false;
        for (const [, relay] of this.relayPool) {
            if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) return true;
        }
        return false;
    },

    _openEphemeralSub() {
        const superseded = this._ephemeralSubIds || [];
        this._ephemeralSubIds = [];
        const ephPks = this._getAllSelfEphemeralPubkeys();
        if (!ephPks.length) {
            this._ephSubscribedPks = new Set();
            return { subId: null, superseded };
        }

        const subId = Math.random().toString(36).substring(2);
        this._ephemeralSubIds.push(subId);
        const filter = { kinds: [1059], "#p": ephPks };
        if (this._d1Backed()) {
            filter.limit = 1;
        } else {
            filter.since = Math.floor(Date.now() / 1000) - 604800;
            filter.limit = 200 * ephPks.length;
        }
        this._lastEphemeralSubId = subId;
        this._lastEphemeralFilter = filter;

        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolEnsureEphSubs();
        } else {
            if (typeof this._privLaneEph === 'function') this._privLaneEph();
            // Sharded; `filter` stays unsharded because the pool path and shard recycles reuse it.
            this._sendShardedEphemeralReq(subId, ephPks, (keys) => {
                const f = { kinds: [1059], '#p': keys };
                if (this._d1Backed()) {
                    f.limit = 1;
                } else {
                    f.since = Math.floor(Date.now() / 1000) - 604800;
                    f.limit = 200 * keys.length;
                }
                return f;
            });
        }
        this._ephSubscribedPks = this._ephemeralSubTransportOpen() ? new Set(ephPks) : new Set();
        return { subId, superseded };
    },

    async _refreshEphemeralSubscriptions() {
        if (this._ephRefreshInFlight) return;
        this._ephRefreshInFlight = true;
        try {
            const { subId, superseded } = this._openEphemeralSub();
            if (subId) await this._waitForEoseOrTimeout(subId, 5000);
            this._closeEphemeralSubs(superseded);
        } finally {
            this._ephRefreshInFlight = false;
        }
    },

    _poolEphOnEntry(p) {
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        const id = this._lastEphemeralSubId;
        if (!id || !this._lastEphemeralFilter || p._ephId === id) return;
        p._ephId = id;
        p._ephRetry = false;
        this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(["REQ", id, this._lastEphemeralFilter])), { critical: true });
    },

    _poolEnsureEphSubs() {
        if (typeof this._privLaneEph === 'function' && this._privLaneEph()) return;
        for (const p of this.poolSockets || []) {
            this._poolEphOnEntry(p);
            if (p && p._next) this._poolEphOnEntry(p._next);
        }
    },

    _poolEphOnReturn() {
        if (this._lastEphemeralSubId && this._ephSubscribedPks && this._ephSubscribedPks.size && this._ownEphemeralKeysCovered()) this._poolEnsureEphSubs();
        else this._refreshEphemeralSubscriptions();
    },

    _poolReleaseClosedEph() {
        for (const p of this.poolSockets || []) {
            for (const k of [p, p && p._next]) {
                if (!k || !k._ephRetry) continue;
                k._ephRetry = false;
                k._ephId = null;
            }
        }
    },

    _ownEphemeralKeysCovered() {
        const have = this._ephSubscribedPks;
        const pks = this._getAllSelfEphemeralPubkeys();
        return !!have && have.size === pks.length && pks.every(pk => have.has(pk));
    },

    _ensureOwnEphemeralSub() {
        const pks = this._getAllSelfEphemeralPubkeys();
        const have = this._ephSubscribedPks;
        if (!pks.length || (have && pks.every(pk => have.has(pk)))) return false;
        if (!this._ephemeralSubTransportOpen()) return false;
        const { subId, superseded } = this._openEphemeralSub();
        if (!subId) {
            this._closeEphemeralSubs(superseded);
            return false;
        }
        this._waitForEoseOrTimeout(subId, 5000).then(() => this._closeEphemeralSubs(superseded));
        return true;
    },

    // Coalesced so back-to-back shard reconnects don't re-fire every channel's REQ.
    _resubscribeChannels() {
        const pool = this.useRelayProxy && this._isAnyPoolOpen();
        if (pool) this._poolEnsureTypingSubs();
        const now = Date.now();
        if (this._lastResubscribeAt && now - this._lastResubscribeAt < 15000) return;
        this._lastResubscribeAt = now;

        // Channel history comes from the global sub and D1, so just clear stale tracking.
        this.channelLoadedFromRelays.clear();
        this.channelSubscriptions.clear();
        if (this._channelTypingSubs && pool) {
            for (const key of [...this._channelTypingSubs.keys()]) if (!this._typingWanted(key)) this.closeChannelSubscription(key);
        } else if (this._channelTypingSubs) this._channelTypingSubs.clear();

        // Typing kinds (24420/24421) aren't in the global subscription.
        const current = this.currentChannel || this.currentGeohash;
        if (current) this._ensureChannelTypingSub(current, 'geohash');

        this.backfillFromD1OnReconnect();
    },

    _relayHistoryEnded() {
        if (this._getApiHost && this._getApiHost()) return;
        if (this.settings && this.settings.groupChatPMOnlyMode) return;
        const keys = typeof this._liveGapChannelKeys === 'function' ? this._liveGapChannelKeys() : [];
        const fresh = keys.filter((k) => !this._channelHistoryKnown(k));
        if (!fresh.length) return;
        this._noteChannelHistoryLoaded(fresh);
        if (typeof this.recomputeAllUnreadCounts === 'function') this.recomputeAllUnreadCounts();
    },

    _planChannelCatchUp(keys, opts = {}) {
        const open = String(opts.open || '').toLowerCase();
        const lossAt = Number(opts.lossAt) > 0 ? Number(opts.lossAt) : 0;
        const restoredAt = this._archiveRestoredAt instanceof Map ? this._archiveRestoredAt : new Map();
        const seen = new Set();
        const todo = [];
        const skipped = [];
        for (const k of keys || []) {
            const name = String(k || '').toLowerCase();
            if (!name || seen.has(name)) continue;
            seen.add(name);
            if (name !== open && lossAt > 0 && (restoredAt.get(name) || 0) >= lossAt) {
                skipped.push(name);
                continue;
            }
            todo.push([name, todo.length]);
        }
        const activity = this.channelLastActivity instanceof Map ? this.channelLastActivity : new Map();
        const last = (k) => activity.get('#' + k) || activity.get(k) || 0;
        todo.sort((a, b) => {
            const ao = a[0] === open, bo = b[0] === open;
            if (ao !== bo) return ao ? -1 : 1;
            return (last(b[0]) - last(a[0])) || (a[1] - b[1]);
        });
        const ordered = todo.map((e) => e[0]);
        const first = ordered.slice(0, CHANNEL_CATCH_UP_FIRST);
        const rest = ordered.slice(CHANNEL_CATCH_UP_FIRST);
        const batches = [];
        for (let i = 0; i < rest.length; i += CHANNEL_CATCH_UP_BATCH) batches.push(rest.slice(i, i + CHANNEL_CATCH_UP_BATCH));
        return { first, batches, skipped };
    },

    async _channelRestoreEach(names, opts = {}) {
        const list = [...new Set((names || []).filter(Boolean))];
        let next = 0;
        let ok = true;
        const limit = this._channelRestoreTimeoutMs || 10000;
        const worker = async () => {
            while (next < list.length) {
                const name = list[next++];
                let done = false;
                let timer = null;
                const cap = new Promise((resolve) => { timer = setTimeout(() => resolve(false), limit); });
                const sweep = !(opts.visible instanceof Set && opts.visible.has(String(name).toLowerCase()));
                try { done = await Promise.race([this.channelRestoreManyFromD1([name], { force: !!opts.force, since: opts.since, sweep }), cap]); } catch (_) { done = false; }
                clearTimeout(timer);
                if (!done) ok = false;
            }
        };
        const count = Math.min(CHANNEL_CATCH_UP_CONCURRENCY, list.length);
        await Promise.all(Array.from({ length: count }, worker));
        return ok;
    },

    async _restoreListedChannels(opts = {}) {
        if (!this._getApiHost || !this._getApiHost()) return false;
        const keys = typeof this._liveGapChannelKeys === 'function' ? this._liveGapChannelKeys() : [];
        if (Array.isArray(opts.extra)) keys.push(...opts.extra);
        const blocked = this.blockedChannels instanceof Set ? this.blockedChannels : null;
        const mesh = typeof this.isBluetoothMeshChannel === 'function' ? (k) => this.isBluetoothMeshChannel(String(k || '')) : () => false;
        const wanted = keys.filter((k) => !mesh(k) && !(blocked && (blocked.has(String(k || '').toLowerCase()) || blocked.has(k))));
        const open = this.inPMMode ? '' : (this.currentGeohash || this.currentChannel || '');
        const plan = this._planChannelCatchUp(wanted, { open, lossAt: opts.lossAt });
        const visible = new Set();
        if (open) visible.add(String(open).toLowerCase());
        if (this._cvActive && Array.isArray(this._cvColumns)) {
            for (const col of this._cvColumns) {
                const key = col && col.type === 'channel' ? (col.geohash || col.channel) : '';
                if (key) visible.add(String(key).toLowerCase());
            }
        }
        const run = this._channelSweepRun = (this._channelSweepRun || 0) + 1;
        const pk = this.pubkey;
        const stale = () => this._channelSweepRun !== run || this.pubkey !== pk || (opts.gapSeq > 0 && this._liveGapSeq !== opts.gapSeq);
        const askedAt = Date.now();
        const ordered = [...plan.first, ...plan.batches.flat()];
        const shown = ordered.filter((k) => visible.has(k));
        const others = ordered.filter((k) => !visible.has(k));
        let marks = new Map();
        const restore = async (batch) => {
            if (!batch.length) return true;
            const done = await this._channelRestoreEach(batch, Object.assign({}, opts, { visible }));
            if (typeof this._noteArchiveMarks === 'function') this._noteArchiveMarks(batch, marks, askedAt);
            return done;
        };
        this._channelSweepWait(shown.length, 0);
        const [shownOk, checked] = await Promise.all([
            restore(shown),
            others.length && typeof this._archiveChangedSince === 'function' ? this._archiveChangedSince(others, askedAt) : null
        ]);
        let ok = shownOk;
        const same = checked ? checked.same : new Set();
        if (checked) marks = checked.marks;
        const todo = others.filter((k) => !same.has(k));
        const head = todo.slice(0, Math.max(0, CHANNEL_CATCH_UP_FIRST - shown.length));
        const batches = head.length ? [head] : [];
        for (let i = head.length; i < todo.length; i += CHANNEL_CATCH_UP_BATCH) batches.push(todo.slice(i, i + CHANNEL_CATCH_UP_BATCH));
        for (const batch of batches) {
            if (stale()) return false;
            const wait = this._channelSweepWait(batch.length, opts.paced && batch !== head ? CHANNEL_CATCH_UP_PAUSE_MS : 0);
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            if (stale()) return false;
            if (!await restore(batch)) ok = false;
        }
        return stale() ? false : ok;
    },

    _channelSweepWait(count, least) {
        const now = Date.now();
        const held = this._channelSweepBudget || { left: CHANNEL_SWEEP_BURST, at: now };
        const left = Math.min(CHANNEL_SWEEP_BURST, held.left + Math.max(0, now - held.at) / 1000 * CHANNEL_SWEEP_PER_SEC);
        this._channelSweepBudget = { left: left - count, at: now };
        return left >= count ? least : Math.max(least, Math.ceil((count - left) / CHANNEL_SWEEP_PER_SEC * 1000));
    },

    backfillFromD1OnReconnect(opts = {}) {
        if (!this._getApiHost || !this._getApiHost()) return Promise.resolve(false);
        if (typeof this.pullReadState === 'function') this.pullReadState();
        const force = !!opts.force;
        if (!force && this._liveGapAt) return Promise.resolve(false);
        const now = Date.now();
        if (!force && this._lastD1BackfillAt && now - this._lastD1BackfillAt < 30000) return Promise.resolve(false);
        const extras = !this._lastD1BackfillAt || now - this._lastD1BackfillAt >= 30000;
        this._lastD1BackfillAt = now;
        if (force) {
            this._geohashActivityFetchedAt = 0;
            this._namedActivityFetchedAt = 0;
        }

        const restorePromises = [];

        const gap = !!opts.gap;
        const conversations = extras || !!opts.socketLost;
        if (conversations && gap && typeof this._pmGapRestore === 'function') {
            restorePromises.push(this._pmGapRestore(opts.since).catch(() => { }));
        } else if (conversations && typeof this.pmRestoreFromD1 === 'function') {
            restorePromises.push(this.pmRestoreFromD1().catch(() => { }));
        }

        // Other members' group messages are deposited under our ephemeral keys, so pull that inbox too.
        if (conversations && typeof this._recoverEphemeralHistory === 'function' &&
            typeof this._getAllSelfEphemeralPubkeys === 'function') {
            const ephPks = this._getAllSelfEphemeralPubkeys();
            if (ephPks && ephPks.length) {
                restorePromises.push(this._recoverEphemeralHistory(ephPks, gap ? { force: true } : undefined).catch(() => { }));
            }
        }

        const seedPromises = [];
        if (typeof this.fetchGeohashActivityFromD1 === 'function') {
            seedPromises.push(this.fetchGeohashActivityFromD1().catch(() => { }));
        }
        if (typeof this.fetchNamedChannelActivityFromD1 === 'function') {
            seedPromises.push(this.fetchNamedChannelActivityFromD1().catch(() => { }));
        }

        let channelsRestored = Promise.resolve(true);
        if (typeof this._restoreListedChannels === 'function') {
            channelsRestored = Promise.allSettled(seedPromises)
                .then(() => this._restoreListedChannels({ force, since: opts.since, extra: opts.channels, paced: !!opts.paced, lossAt: opts.lossAt, gapSeq: opts.gapSeq }))
                .catch(() => false);
            restorePromises.push(channelsRestored);
        }

        const settled = Promise.allSettled([...restorePromises, ...seedPromises]).then(() => {
            if ((restorePromises.length || seedPromises.length) && typeof this.recomputeAllUnreadCounts === 'function') {
                this.recomputeAllUnreadCounts();
            }
        });

        if (!extras) return settled.then(() => channelsRestored);

        if (typeof this._emojiRestoreFromD1 === 'function') {
            this._emojiRestoreFromD1().catch(() => { });
        }

        // Profile zaps are keyed on our pubkey and the relay window for #p zaps is tight.
        if (this.pubkey && typeof this._backfillZapReceiptsFromD1 === 'function') {
            this._backfillZapReceiptsFromD1([this.pubkey], 'profile').catch(() => { });
        }

        // Rebuild the web of trust from D1 vouch lists instead of relays.
        if (typeof this._fetchVouchesFromD1 === 'function') {
            this._fetchVouchesFromD1().catch(() => { });
        }
        return settled.then(() => channelsRestored);
    },

    _poolSendRelayConfig() {
        if (!this._isAnyPoolOpen()) return;
        if (this._poolSendRelayConfigTimer) return;
        this._poolSendRelayConfigTimer = setTimeout(() => {
            this._poolSendRelayConfigTimer = null;
            this._poolSendRelayConfigNow();
        }, 500);
    },

    _poolSendRelayConfigNow() {
        if (!this._isAnyPoolOpen()) return;

        let geoRelayUrls = [];

        if (this.settings && this.settings.lowDataMode) {
            geoRelayUrls = [...this.currentGeoRelays];
        } else {
            geoRelayUrls = (this.geoRelays || []).map(r => r.url || r).filter(Boolean);
            for (const url of this.currentGeoRelays) {
                if (!geoRelayUrls.includes(url)) geoRelayUrls.unshift(url);
            }
        }

        const shards = this._shardRelaysByRole(
            [...this.allRelayUrls],
            geoRelayUrls,
            this.defaultRelays
        );
        const shardById = new Map(shards.map(s => [s.id, s]));

        const arraysEqual = (a, b) => {
            if (!a || !b) return a === b;
            if (a.length !== b.length) return false;
            const setA = new Set(a);
            for (const v of b) if (!setA.has(v)) return false;
            return true;
        };

        // Each socket gets only its own shard's relays; sockets for vanished shards are closed.
        let dropped = false;
        for (const p of this.poolSockets) {
            const shard = shardById.get(p.id);
            if (!shard) {
                this._dropPoolNext(p);
                p._closing = true;
                try { if (p.ws) p.ws.close(); } catch (_) { }
                dropped = true;
                continue;
            }
            for (const e of [p, p._next]) {
                if (!e || !e.ws || (e.ws.readyState !== WebSocket.OPEN && e.ws.readyState !== WebSocket.CONNECTING)) continue;
                if (arraysEqual(e.relays, shard.relays)) continue;
                e.relays = shard.relays;
                e.dmRelays = shard.dmRelays || [];
                if (e.ws.readyState === WebSocket.OPEN) this._safeWsSend(e.ws, JSON.stringify(['RELAYS', { relays: shard.relays, dmRelays: shard.dmRelays || [] }]), { critical: true });
            }
        }
        this.poolSockets = this.poolSockets.filter(p => shardById.has(p.id));
        if (dropped) this._mergePoolStatus();

        this._ensureAllShardsConnected();
    },

    _isUnsafeRelayUrl(url) {
        if (typeof url !== 'string') return true;
        let u;
        try { u = new URL(url.trim()); } catch (_) { return true; }
        const h = (u.hostname || '').toLowerCase();
        if (this._onTor && typeof NymRelayAdd !== 'undefined' && NymRelayAdd.isOnion(url.trim())) return false;
        if (u.protocol !== 'wss:') return true;
        if (!h) return true;
        if (h === 'localhost' || h.endsWith('.localhost')) return true;
        if (h.endsWith('.onion') || h.endsWith('.i2p')) return true;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
        if (h.startsWith('[') || h.includes(':')) return true;
        return false;
    },

    async connectToRelay(relayUrl, type = 'relay') {
        if (this.useRelayProxy) return;

        const viaPool = relayUrl === this.appRelay;
        if (viaPool && !(this._userDirectMode && this._getRelayPoolUrl())) return;

        if (this._isUnsafeRelayUrl(relayUrl)) return;

        if (this.isRelayBlocked(relayUrl)) return;

        if (this._addedRelayHeldBack(relayUrl)) return;

        if (this._droppedRelays) this._droppedRelays.delete(relayUrl);

        // Block known-bad relays entirely.
        if (relayUrl === 'wss://relay.nosflare.com' || relayUrl === 'wss://relay.nostraddress.com' || relayUrl === 'wss://nostr-server-production.up.railway.app') {
            return;
        }

        if (this.blacklistedRelays.has(relayUrl) && !this.isBlacklistExpired(relayUrl)) {
            return;
        }
        if (!this.shouldRetryRelay(relayUrl)) {
            return;
        }

        if (this.relayPool.has(relayUrl)) {
            const existingRelay = this.relayPool.get(relayUrl);
            if (existingRelay.ws && existingRelay.ws.readyState === WebSocket.OPEN) {
                return Promise.resolve();
            }
        }

        // Reuse an in-flight connection attempt's promise.
        if (this.pendingConnections.has(relayUrl)) {
            return this.pendingConnections.get(relayUrl);
        }

        const connectionPromise = new Promise((resolve) => {
            try {

                const wsTarget = viaPool ? this._getRelayPoolUrl() : this._getProxiedRelayUrl(relayUrl);
                const ws = new WebSocket(wsTarget);
                ws._nymUrl = relayUrl;
                const wsCreatedAt = Date.now();
                let verificationTimeout;
                let connectionTimeout;

                connectionTimeout = setTimeout(() => {
                    if (ws.readyState !== WebSocket.OPEN) {
                        this._dropWriteOnlyQueue(relayUrl);
                        ws.close();
                        if (relayUrl !== this.appRelay) {
                            this.blacklistedRelays.add(relayUrl);
                            this.blacklistTimestamps.set(relayUrl, Date.now());
                        }
                        resolve(); // Resolve (not reject) — callers check relayPool state
                    }
                }, 5000);

                ws.onopen = () => {
                    clearTimeout(connectionTimeout);

                    if (this.isRelayBlocked(relayUrl) || this._relayDropped(relayUrl)) {
                        try { ws.close(1000); } catch (_) { }
                        resolve();
                        return;
                    }

                    this.relayStats.latencyPerRelay.set(relayUrl, Date.now() - wsCreatedAt);

                    if (viaPool) {
                        try { ws.send(JSON.stringify(['RELAYS', { relays: [relayUrl], dmRelays: [relayUrl] }])); } catch (_) { }
                    }

                    this.relayPool.set(relayUrl, {
                        ws,
                        type,
                        status: 'connected',
                        connectedAt: Date.now()
                    });

                    this.clearRelayFailure(relayUrl);
                    this._flushWriteOnlyQueue(relayUrl, ws);
                    this._flushHeldEvents();
                    resolve();
                };

                ws.onmessage = (event) => {
                    try {
                        const dataLen = typeof event.data === 'string' ? event.data.length : (event.data.byteLength || 0);
                        this.relayStats.bytesReceived += dataLen;
                        const msg = JSON.parse(event.data);
                        if (viaPool && Array.isArray(msg) && typeof msg[0] === 'string' && msg[0].startsWith('POOL:')) return;
                        this.handleRelayMessage(msg, relayUrl);
                    } catch (e) {
                    }
                };

                ws.onerror = () => {
                    clearTimeout(verificationTimeout);
                    clearTimeout(connectionTimeout);
                    this._dropWriteOnlyQueue(relayUrl);

                    if (relayUrl !== this.appRelay) {
                        this.blacklistedRelays.add(relayUrl);
                        this.blacklistTimestamps.set(relayUrl, Date.now());
                    }

                    resolve(); // Resolve (not reject) — callers check relayPool state
                };

                ws.onclose = (event) => {
                    clearTimeout(verificationTimeout);
                    clearTimeout(connectionTimeout);
                    this._dropWriteOnlyQueue(relayUrl);

                    const wasConnected = this.relayPool.has(relayUrl) &&
                        this.relayPool.get(relayUrl).ws === ws;
                    const openMs = wasConnected && this.relayPool.get(relayUrl).connectedAt
                        ? Date.now() - this.relayPool.get(relayUrl).connectedAt
                        : null;

                    if (this.isRelayBlocked(relayUrl) || this._relayDropped(relayUrl)) {
                        if (wasConnected) this.relayPool.delete(relayUrl);
                        this.updateConnectionStatus();
                        return;
                    }

                    // Only blacklist on actual connection failures, not normal closes.
                    const isConnectionFailure = !wasConnected && event.code !== 1000 && event.code !== 1001;

                    if (isConnectionFailure && relayUrl !== this.appRelay) {
                        this.blacklistedRelays.add(relayUrl);
                        this.blacklistTimestamps.set(relayUrl, Date.now());
                    }

                    if (wasConnected) {
                        if (!this.previouslyConnectedRelays) {
                            this.previouslyConnectedRelays = new Set();
                        }
                        this.previouslyConnectedRelays.add(relayUrl);
                    }

                    this.relayPool.delete(relayUrl);

                    this.updateConnectionStatus();

                    if (!this.useRelayProxy && !this.connected && !this.initialConnectionInProgress &&
                        navigator.onLine && this._reconnectQuick(openMs)) {
                        this.attemptReconnection();
                    }

                    // Pool mode handles its own reconnections; previously connected relays skip the blacklist check.
                    const repairFirstFail = !wasConnected && relayUrl !== this.appRelay && this._directRepairOn();
                    if (!this.useRelayProxy && this.connected && (wasConnected || repairFirstFail || !this.blacklistedRelays.has(relayUrl))) {
                        if (!this.reconnectingRelays) {
                            this.reconnectingRelays = new Set();
                        }

                        if (this.reconnectingRelays.has(relayUrl)) {
                            return;
                        }

                        this.reconnectingRelays.add(relayUrl);

                        const isAppRelay = relayUrl === this.appRelay;
                        const attemptReconnect = (attempt = 0) => {
                            const repair = this._directRepairOn();
                            const maxAttempts = isAppRelay || repair ? Infinity : 10;
                            // Faster initial delay for previously connected relays (1s vs 5s).
                            const baseDelay = (wasConnected || isAppRelay) ? 1000 : 5000;
                            const maxDelay = (wasConnected || isAppRelay) ? 30000 : 60000;

                            const delay = repair && !isAppRelay && attempt >= 10
                                ? DIRECT_REPAIR_SLOW_MS
                                : Math.min(baseDelay * Math.pow(1.5, attempt), maxDelay);

                            setTimeout(() => {
                                if (!navigator.onLine) {
                                    this.reconnectingRelays.delete(relayUrl);
                                    this.updateConnectionStatus();
                                    return;
                                }

                                if (!this.connected || this.isRelayBlocked(relayUrl) || this._relayDropped(relayUrl)) {
                                    this.reconnectingRelays.delete(relayUrl);
                                    this.updateConnectionStatus();
                                    return;
                                }

                                if (!isAppRelay && this._directRepairOn() && !this._relayDialable(relayUrl)) {
                                    attemptReconnect(attempt);
                                    return;
                                }

                                this.connectToRelay(relayUrl, type).then(() => {
                                    // connectToRelay resolves even on failure.
                                    const relay = this.relayPool.get(relayUrl);
                                    const isConnected = relay && relay.ws && relay.ws.readyState === WebSocket.OPEN;

                                    if (isConnected) {
                                        this.subscribeToSingleRelay(relayUrl);
                                        this.updateConnectionStatus();
                                        this.reconnectingRelays.delete(relayUrl);

                                        if (this.reconnectingRelays.size === 0) {
                                            setTimeout(() => this.retryPendingDMsOnReconnect(), 1000);
                                        }
                                    } else {
                                        this.trackRelayFailure(relayUrl);
                                        this.updateConnectionStatus();
                                        if (attempt < maxAttempts - 1) {
                                            attemptReconnect(attempt + 1);
                                        } else {
                                            this.reconnectingRelays.delete(relayUrl);
                                            this.updateConnectionStatus();
                                        }
                                    }
                                });
                            }, delay);
                        };

                        attemptReconnect(0);
                    }
                };

            } catch (error) {
                if (relayUrl !== this.appRelay) {
                    this.blacklistedRelays.add(relayUrl);
                    this.blacklistTimestamps.set(relayUrl, Date.now());
                }
                this.trackRelayFailure(relayUrl);
                resolve();
            }
        });

        this.pendingConnections.set(relayUrl, connectionPromise);
        connectionPromise.finally(() => {
            this.pendingConnections.delete(relayUrl);
        });

        return connectionPromise;
    },

    isBlacklistExpired(relayUrl) {
        if (!this.blacklistTimestamps.has(relayUrl)) {
            return true; // Not in timestamp map, shouldn't be blacklisted
        }

        const blacklistedAt = this.blacklistTimestamps.get(relayUrl);
        const now = Date.now();

        if (now - blacklistedAt > this.blacklistDuration) {
            this.blacklistedRelays.delete(relayUrl);
            this.blacklistTimestamps.delete(relayUrl);
            return true;
        }

        return false;
    },

    _canonicalRelayUrl(url) {
        return NymRelayBlock.canon(url);
    },

    _blockedRelayState() {
        if (!this._blockedRelays) {
            let raw = null;
            try { raw = JSON.parse(localStorage.getItem('nym_blocked_relays') || 'null'); } catch (_) { }
            this._blockedRelays = NymRelayBlock.norm(raw, Date.now());
            this._blockedRelaySetCache = null;
        }
        return this._blockedRelays;
    },

    _blockedRelaySet() {
        if (!this._blockedRelaySetCache) this._blockedRelaySetCache = new Set(NymRelayBlock.list(this._blockedRelayState()));
        return this._blockedRelaySetCache;
    },

    isRelayBlocked(url) {
        return NymRelayBlock.isBlocked(this._blockedRelaySet(), url);
    },

    blockedRelayList() {
        return NymRelayBlock.list(this._blockedRelayState());
    },

    _blockedRelaysForSync() {
        return NymRelayBlock.norm(this._blockedRelayState(), Date.now());
    },

    _nip46SignerRelay() {
        try {
            if (localStorage.getItem('nym_nostr_login_method') !== 'nip46') return '';
            return localStorage.getItem('nym_nip46_relay') || '';
        } catch (_) { return ''; }
    },

    relayBlockGuard(url) {
        return NymRelayBlock.guard(url, {
            blocked: this._blockedRelaySet(),
            defaults: this.defaultRelays,
            writeOnly: [...(this.writeOnlyRelays || [])],
            signer: this._nip46SignerRelay()
        });
    },

    _relayReaderContext() {
        return { defaults: this.defaultRelays, writeOnly: [...(this.writeOnlyRelays || [])] };
    },

    blockRelay(url, opts) {
        const why = this.relayBlockGuard(url);
        if (why !== 'ok' && !(why === 'signer' && opts && opts.confirmed)) return why;
        this._setBlockedRelayState(NymRelayBlock.block(this._blockedRelayState(), url, Date.now()));
        return 'blocked';
    },

    unblockRelay(url) {
        if (!this.isRelayBlocked(url)) return false;
        this._setBlockedRelayState(NymRelayBlock.unblock(this._blockedRelayState(), url, Date.now()));
        return true;
    },

    applySyncedBlockedRelays(remote) {
        const now = Date.now();
        const merged = NymRelayBlock.keepReader(NymRelayBlock.merge(this._blockedRelayState(), remote, now), this._relayReaderContext(), now);
        const behind = JSON.stringify(merged) !== JSON.stringify(NymRelayBlock.norm(remote, now));
        this._setBlockedRelayState(merged, { quiet: true });
        if (behind && typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(3000);
    },

    _setBlockedRelayState(next, opts) {
        const before = this._blockedRelaySet();
        const usedBefore = this._addedRelaysInUse();
        this._blockedRelays = next;
        this._blockedRelaySetCache = null;
        try { localStorage.setItem('nym_blocked_relays', JSON.stringify(next)); } catch (_) { }
        const after = this._blockedRelaySet();
        const changes = [];
        for (const u of after) if (!before.has(u)) changes.push([u, true]);
        for (const u of before) if (!after.has(u)) changes.push([u, false]);
        this._restoreAddedRelays(changes.filter(([, b]) => !b).map(([u]) => u), opts);
        if (changes.length) this._applyRelayBlockChanges(changes);
        this._applyAddedRelayChanges(usedBefore, this._addedRelaysInUse());
        if (!(opts && opts.quiet) && typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(1500, { wanted: true });
        return changes.length > 0;
    },

    _applyRelayBlockChanges(changes) {
        for (const [url, blocked] of changes) {
            if (blocked) this._dropBlockedRelay(url);
            else this._restoreUnblockedRelay(url);
        }
        if (this.useRelayProxy && typeof this._poolSendRelayConfig === 'function') this._poolSendRelayConfig();
        if (typeof this.updateBlockedRelaysList === 'function') this.updateBlockedRelaysList();
        if (typeof this.updateConnectionStatus === 'function') this.updateConnectionStatus();
    },

    _isPoolSocket(ws) {
        if (!ws) return false;
        if (ws === this.poolSocket) return true;
        return (this.poolSockets || []).some(p => p.ws === ws);
    },

    _dropBlockedRelay(url) {
        const C = NymRelayBlock.canon;
        for (const [u, relay] of [...this.relayPool]) {
            if (C(u) !== url) continue;
            if (relay && relay.ws && !this._isPoolSocket(relay.ws)) {
                try { relay.ws.close(); } catch (_) { }
            }
            this.relayPool.delete(u);
            if (this._poolRelayLastSeen) this._poolRelayLastSeen.delete(u);
        }
        if (this.useRelayProxy) return;
        if (this.currentGeoRelays) {
            for (const u of [...this.currentGeoRelays]) if (C(u) === url) this.currentGeoRelays.delete(u);
        }
        if (this.geoRelayConnections) {
            for (const set of this.geoRelayConnections.values()) {
                for (const u of [...set]) if (C(u) === url) set.delete(u);
            }
        }
    },

    _wantedRelaySpelling(url) {
        const C = NymRelayBlock.canon;
        const geohash = this.currentGeohash && this.isValidGeohash && this.isValidGeohash(this.currentGeohash) ? this.currentGeohash : '';
        const nearest = geohash && !(this.settings && this.settings.groupChatPMOnlyMode)
            ? this.getClosestRelaysForGeohash(geohash).map(r => r.url) : [];
        const geoHit = nearest.find(u => C(u) === url);
        if (geoHit) return { url: geoHit, geo: true };
        const def = (this.defaultRelays || []).find(u => C(u) === url);
        if (def) return { url: def, geo: false };
        if (this.settings && (this.settings.lowDataMode || this.settings.groupChatPMOnlyMode)) return null;
        const geo = (this.geoRelays || []).map(r => r.url || r).find(u => typeof u === 'string' && C(u) === url);
        if (geo) return { url: geo, geo: false };
        const found = [...(this.allRelayUrls || [])].find(u => C(u) === url);
        return found ? { url: found, geo: false } : null;
    },

    _restoreUnblockedRelay(url) {
        if (this.useRelayProxy) return;
        const want = this._wantedRelaySpelling(url);
        if (!want) return;
        if (this._isAddedRelay(url, true) && (!want.geo || this._addedRelaysWaitForPool())) return;
        for (const u of new Set([want.url, url])) {
            if (this.failedRelays) this.failedRelays.delete(u);
            this.blacklistedRelays.delete(u);
            this.blacklistTimestamps.delete(u);
        }
        this.connectToRelay(want.url, 'relay').then(() => {
            const r = this.relayPool.get(want.url);
            if (!r || !r.ws || r.ws.readyState !== WebSocket.OPEN) return;
            this.subscribeToSingleRelay(want.url);
            if (want.geo) {
                this.currentGeoRelays.add(want.url);
                this._ensureGeoRelayLiveSub(r, want.url);
            }
            this.updateConnectionStatus();
        }).catch(() => { });
    },

    relayBlockLeavesGeoBare(url) {
        const geohash = this.currentGeohash;
        if (!geohash || !this.isValidGeohash || !this.isValidGeohash(geohash)) return '';
        if (this.settings && this.settings.groupChatPMOnlyMode) return '';
        const nearest = this.getClosestRelaysForGeohash(geohash).map(r => r.url);
        const C = NymRelayBlock.canon;
        const target = C(url);
        if (!nearest.some(u => C(u) === target)) return '';
        const next = new Set(this._blockedRelaySet());
        next.add(target);
        return NymRelayBlock.geoAllBlocked(nearest, next) ? geohash : '';
    },

    updateBlockedRelaysList() {
        const list = document.getElementById('blockedRelaysList');
        if (!list) return;
        const urls = this.blockedRelayList();
        list.textContent = '';
        const t = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
        if (!urls.length) {
            const empty = document.createElement('div');
            empty.className = 'list-empty-msg';
            empty.textContent = t('No blocked relays');
            list.appendChild(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        for (const url of urls) {
            const row = document.createElement('div');
            row.className = 'blocked-item';
            row.dataset.relayUrl = url;
            const span = document.createElement('span');
            span.className = 'blocked-relay-url';
            span.title = url;
            span.textContent = NymRelayBlock.shown(url);
            const btn = document.createElement('button');
            btn.className = 'unblock-btn';
            btn.type = 'button';
            btn.textContent = t('Unblock');
            btn.addEventListener('click', () => this.unblockRelay(url));
            row.appendChild(span);
            row.appendChild(btn);
            frag.appendChild(row);
        }
        list.appendChild(frag);
    },

    relayBlockGeoNote(url) {
        const geohash = this.currentGeohash;
        if (!geohash || !this.isValidGeohash || !this.isValidGeohash(geohash)) return '';
        const nearest = this.getClosestRelaysForGeohash(geohash).map(r => r.url);
        const C = NymRelayBlock.canon;
        if (!nearest.some(u => C(u) === C(url))) return '';
        if (!NymRelayBlock.geoAllBlocked(nearest, this._blockedRelaySet())) return '';
        return geohash;
    },

    _relayAddApi() {
        return typeof NymRelayAdd !== 'undefined' ? NymRelayAdd : null;
    },

    _addedRelayStored() {
        const RA = this._relayAddApi();
        if (!RA) return [];
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(RA.STORAGE_KEY) || 'null'); } catch (_) { }
        return Array.isArray(raw) ? raw : [];
    },

    _addedRelayContext() {
        return { defaults: this.defaultRelays || [], blocked: [...this._blockedRelaySet()] };
    },

    _addedRelayViews() {
        const RA = this._relayAddApi();
        if (!RA) return null;
        let raw = null;
        try { raw = localStorage.getItem(RA.STORAGE_KEY); } catch (_) { }
        const blocked = this._blockedRelaySet();
        const c = this._addedRelaysCache;
        if (c && c.raw === raw && c.blocked === blocked && c.defaults === this.defaultRelays) return c;
        const ctx = this._addedRelayContext();
        const stored = RA.norm(this._addedRelayStored(), ctx);
        const list = RA.listed(stored, ctx);
        const active = RA.inUse(stored, ctx);
        this._addedRelaysCache = { raw, blocked, defaults: this.defaultRelays, stored, list, active, set: new Set(active), all: new Set(stored) };
        return this._addedRelaysCache;
    },

    addedRelayList() {
        const v = this._addedRelayViews();
        return v ? v.list.slice() : [];
    },

    _addedRelayActive() {
        const v = this._addedRelayViews();
        return v ? v.active.slice() : [];
    },

    _addedRelayAll() {
        const v = this._addedRelayViews();
        return v ? v.stored.slice() : [];
    },

    addedRelayOverCap(url) {
        const v = this._addedRelayViews();
        if (!v || typeof url !== 'string') return false;
        const c = NymRelayBlock.canon(url);
        return v.list.includes(c) && !v.set.has(c);
    },

    _isAddedRelay(url, stored) {
        if (typeof url !== 'string' || !url) return false;
        const v = this._addedRelayViews();
        const c = NymRelayBlock.canon(url);
        return !!(v && (stored ? v.all.has(c) : v.set.has(c)));
    },

    _addedRelaysWaitForPool() {
        return !!this._poolFallbackActive && !this._userDirectMode;
    },

    relayCheckViaPool() {
        if (!this._getRelayPoolUrl || !this._getRelayPoolUrl()) return false;
        return !!this.useRelayProxy || this._addedRelaysWaitForPool();
    },

    _coreRelayUrls() {
        const out = [...(this.defaultRelays || [])];
        if (this._addedRelaysWaitForPool()) return out;
        for (const u of this._addedRelaysInUse()) if (!out.includes(u)) out.push(u);
        return out;
    },

    _dropAddedDirect() {
        for (const u of this._addedRelayActive()) this._dropAddedRelay(u);
    },

    _addedRelayHeldBack(url) {
        if (!this._isAddedRelay(url, true) || (this.defaultRelays || []).includes(url)) return false;
        if (this._isAddedRelay(url) && !this._addedRelaysWaitForPool()) return false;
        return !this._geoRelayWanted(url);
    },

    _geoRelayWanted(url) {
        if (this.currentGeoRelays && this.currentGeoRelays.has(url)) return true;
        if (this.geoRelayConnections) for (const s of this.geoRelayConnections.values()) if (s && s.has(url)) return true;
        return false;
    },

    addedRelayCap() {
        return NymRelayAdd.cap(this.defaultRelays || []);
    },

    addedRelayCheck(input) {
        return NymRelayAdd.check(input, Object.assign(this._addedRelayContext(), { added: this._addedRelayAll(), tor: !!this._onTor && !this.relayCheckViaPool() }));
    },

    _addedRelaysInUse() {
        const list = this._addedRelayActive();
        return this._onTor && !this.useRelayProxy ? list : list.filter((u) => !NymRelayAdd.isOnion(u));
    },

    async checkTor() {
        if (this._onTor !== undefined) return this._onTor;
        let on = /\.onion$/i.test(location.hostname);
        if (!on) {
            try {
                const resp = await fetch('/cdn-cgi/trace', { cache: 'no-store', credentials: 'same-origin' });
                if (!resp.ok) return false;
                on = /^loc=T1$/m.test(await resp.text());
            } catch (_) { return false; }
        }
        const before = this._addedRelaysInUse();
        this._onTor = on;
        if (on) this._applyAddedRelayChanges(before, this._addedRelaysInUse());
        return on;
    },

    addRelay(input) {
        const r = this.addedRelayCheck(input);
        if (r.status !== 'ok') return r.status;
        this._setAddedRelays(NymRelayAdd.add(this._addedRelayAll(), r.url, this._addedRelayContext()));
        return 'ok';
    },

    removeAddedRelay(url) {
        const before = this._addedRelayAll();
        const next = NymRelayAdd.remove(before, url);
        if (next.length === before.length) return false;
        this._setAddedRelays(next);
        return true;
    },

    applySyncedAddedRelays(list) {
        this._setAddedRelays(NymRelayAdd.norm(list, this._addedRelayContext()), { quiet: true });
    },

    _addedRelaysForSync() {
        return this._addedRelayAll();
    },

    _setAddedRelays(next, opts) {
        const before = this._addedRelaysInUse();
        try { localStorage.setItem(NymRelayAdd.STORAGE_KEY, JSON.stringify(next)); } catch (_) { }
        this._addedRelaysCache = null;
        const after = this.addedRelayList();
        if (!(opts && opts.quiet)) this._stampAddedRelays();
        this._applyAddedRelayChanges(before, this._addedRelaysInUse());
        return after;
    },

    _stampAddedRelays() {
        if (this._applyingRemoteSettings) {
            if (typeof this._prefStampSet === 'function') this._prefStampSet(NymRelayAdd.SYNC_KEY, Date.now());
            return;
        }
        if (typeof this.notePrefChanged === 'function') this.notePrefChanged(NymRelayAdd.SYNC_KEY);
    },

    _restoreAddedRelays(urls, opts) {
        const RA = this._relayAddApi();
        if (!RA || !urls.length) return;
        const stored = this._addedRelayAll();
        const next = RA.restore(stored, urls, this._addedRelayContext());
        if (JSON.stringify(next) === JSON.stringify(stored)) return;
        try { localStorage.setItem(RA.STORAGE_KEY, JSON.stringify(next)); } catch (_) { }
        this._addedRelaysCache = null;
        if (!(opts && opts.quiet)) this._stampAddedRelays();
    },

    _applyAddedRelayChanges(before, after) {
        const gone = before.filter(u => !after.includes(u));
        const fresh = after.filter(u => !before.includes(u));
        if (!gone.length && !fresh.length) return;
        if (!this._addedRelayAt) this._addedRelayAt = new Map();
        for (const u of fresh) this._addedRelayAt.set(u, Date.now());
        if (this.useRelayProxy) {
            if (typeof this._poolSendRelayConfig === 'function') this._poolSendRelayConfig();
        } else {
            for (const u of gone) this._dropAddedRelay(u);
            if (!this._addedRelaysWaitForPool()) for (const u of fresh) this._connectAddedRelay(u);
        }
        if (typeof this.updateConnectionStatus === 'function') this.updateConnectionStatus();
        if (typeof this.updateAddedRelaysList === 'function') this.updateAddedRelaysList();
    },

    addedRelayStatus(url) {
        const now = Date.now();
        const poolOpen = this._isAnyPoolOpen();
        let connected = false;
        if (this.useRelayProxy && poolOpen) {
            connected = (this.poolConnectedRelays || []).includes(url);
        } else {
            const r = this.relayPool.get(url);
            connected = !!(r && r.ws && r.ws.readyState === WebSocket.OPEN);
        }
        const at = this._addedRelayAt && this._addedRelayAt.get(url);
        let shard = null;
        if (this.useRelayProxy) {
            const p = (this.poolSockets || []).find(x => x.role === 'added' && (x.relays || []).includes(url));
            if (p) shard = { open: !!(p.ws && p.ws.readyState === WebSocket.OPEN), openedAgoMs: p._openedAt ? now - p._openedAt : null };
        }
        return NymRelayAdd.status({
            paused: this._addedRelaysWaitForPool() && !poolOpen,
            overCap: this.addedRelayOverCap(url),
            connected,
            addedAgoMs: at ? now - at : null,
            proxy: !!this.useRelayProxy,
            shard,
            connecting: !!((this.pendingConnections && this.pendingConnections.has(url)) || (this.reconnectingRelays && this.reconnectingRelays.has(url))),
        });
    },

    _relayDropped(url) {
        return !!(this._droppedRelays && this._droppedRelays.has(url));
    },

    _dropAddedRelay(url) {
        if (this.currentGeoRelays && this.currentGeoRelays.has(url)) return;
        if (!this._droppedRelays) this._droppedRelays = new Set();
        this._droppedRelays.add(url);
        const relay = this.relayPool.get(url);
        if (relay && relay.ws) {
            try { relay.ws.close(1000); } catch (_) { }
        }
        this.relayPool.delete(url);
        if (this.relayStats && this.relayStats.latencyPerRelay) this.relayStats.latencyPerRelay.delete(url);
    },

    _connectAddedRelay(url) {
        if (this._addedRelaysWaitForPool()) return;
        if (this._droppedRelays) this._droppedRelays.delete(url);
        if (this.isRelayBlocked(url)) return;
        if (this.failedRelays) this.failedRelays.delete(url);
        this.blacklistedRelays.delete(url);
        this.blacklistTimestamps.delete(url);
        const p = this.connectToRelay(url, 'relay');
        if (!p || typeof p.then !== 'function') return;
        p.then(() => {
            const r = this.relayPool.get(url);
            if (!r || !r.ws || r.ws.readyState !== WebSocket.OPEN) return;
            this.subscribeToSingleRelay(url);
            this.updateConnectionStatus();
        }).catch(() => { });
    },

    _wsIsAdded(ws) {
        if (!ws) return false;
        if (ws._nymShardRole) return ws._nymShardRole === 'added';
        return !!ws._nymUrl && this._isAddedRelay(ws._nymUrl);
    },

    _markAnonLane(ids) {
        if (!this._anonLaneIds) this._anonLaneIds = new Set();
        for (const id of ids || []) {
            if (typeof id === 'string' && id) this._anonLaneIds.add(id);
        }
        while (this._anonLaneIds.size > 4000) this._anonLaneIds.delete(this._anonLaneIds.values().next().value);
    },

    _anonLaneEvent(ev) {
        const RA = this._relayAddApi();
        if (!RA) return false;
        return RA.anonEvent(ev, this._botAnonKeySet(), this._anonLaneIds || []);
    },

    _frameForAdded(msg) {
        if (msg.startsWith('["REQ"')) return this._reqWithoutAnonKeys(msg);
        if (!msg.startsWith('["EVENT"') && !msg.startsWith('["DM_EVENT"') && !msg.startsWith('["GEO_EVENT"')) return msg;
        let frame;
        try { frame = JSON.parse(msg); } catch (_) { return msg; }
        return Array.isArray(frame) && this._anonLaneEvent(frame[1]) ? null : msg;
    },

    _reqWithoutAnonKeys(msg) {
        const RA = this._relayAddApi();
        const anon = typeof this._botAnonKeySet === 'function' ? this._botAnonKeySet() : new Set();
        if (!RA || !anon.size) return msg;
        let req;
        try { req = JSON.parse(msg); } catch (_) { return msg; }
        const out = RA.stripKeys(req, anon);
        if (out === req) return msg;
        return out ? JSON.stringify(out) : null;
    },

    checkRelayReachable(url, opts) {
        const o = opts || {};
        const timeoutMs = o.timeoutMs || NymRelayAdd.CHECK_TIMEOUT_MS;
        const viaPool = this.relayCheckViaPool();
        const target = viaPool ? this._getRelayPoolUrl() : url;
        const bytes = new Uint8Array(32);
        crypto.getRandomValues(bytes);
        const probeId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        const subId = 'nym-add-' + probeId.slice(0, 12);
        return new Promise((resolve) => {
            let ws = null;
            let done = false;
            let connectedAt = 0;
            let latency = null;
            let graceTimer = null;
            const started = Date.now();
            const finish = (res) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (graceTimer) clearTimeout(graceTimer);
                try { if (ws) ws.close(1000); } catch (_) { }
                resolve(Object.assign({ via: viaPool ? 'pool' : 'direct' }, res));
            };
            const ok = () => finish({ ok: true, code: 'reachable', ms: latency !== null ? latency : Math.max(0, (connectedAt || Date.now()) - started) });
            const timer = setTimeout(() => {
                if (connectedAt) ok();
                else finish({ ok: false, code: 'timeout', s: Math.round(timeoutMs / 1000) });
            }, timeoutMs);
            try { ws = new WebSocket(target); } catch (_) { finish({ ok: false, code: viaPool ? 'poolDown' : 'unreachable' }); return; }
            let opened = false;
            ws.onopen = () => {
                opened = true;
                try {
                    if (viaPool) ws.send(JSON.stringify(['RELAYS', { relays: [url], dmRelays: [] }]));
                    else connectedAt = Date.now();
                    ws.send(JSON.stringify(['REQ', subId, { ids: [probeId], limit: 1 }]));
                } catch (_) { finish({ ok: false, code: viaPool ? 'poolDown' : 'unreachable' }); }
            };
            ws.onmessage = (e) => {
                let m;
                try { m = JSON.parse(e.data); } catch (_) { return; }
                if (!Array.isArray(m)) return;
                if (viaPool && m[0] === 'POOL:STATUS' && m[1] && Array.isArray(m[1].connected)) {
                    if (m[1].connected.includes(url) && !connectedAt) {
                        connectedAt = Date.now();
                        const lat = m[1].latency && m[1].latency[url];
                        if (typeof lat === 'number' && isFinite(lat)) latency = Math.round(lat);
                        graceTimer = setTimeout(ok, 3000);
                    }
                    return;
                }
                if (viaPool && m[0] === 'POOL:RELAY_BAN' && m[1] === url) {
                    finish({ ok: false, code: 'refused', reason: String(m[2] || 'refused') });
                    return;
                }
                if (m[0] === 'EOSE' && m[1] === subId) {
                    if (!connectedAt) connectedAt = Date.now();
                    ok();
                    return;
                }
                if (m[0] === 'CLOSED' && m[1] === subId) {
                    const why = String(m[2] || '');
                    if (!viaPool || !m[3] || m[3] === url) finish({ ok: false, code: 'refused', reason: why || 'closed' });
                }
            };
            ws.onerror = () => { if (!opened) finish({ ok: false, code: viaPool ? 'poolDown' : 'unreachable' }); };
            ws.onclose = () => {
                if (done) return;
                if (opened && viaPool && connectedAt) ok();
                else finish({ ok: false, code: viaPool ? 'poolDown' : 'unreachable' });
            };
        });
    },

    _throttledProxyFetch(url, opts) {
        return new Promise((resolve, reject) => {
            this._proxyFetchQueue.push({ url, opts, resolve, reject });
            this._drainProxyFetchQueue();
        });
    },

    _drainProxyFetchQueue() {
        while (this._proxyFetchActive < this._proxyFetchMaxConcurrent && this._proxyFetchQueue.length > 0) {
            const { url, opts, resolve, reject } = this._proxyFetchQueue.shift();
            this._proxyFetchActive++;
            fetch(url, opts)
                .then(resolve, reject)
                .finally(() => {
                    this._proxyFetchActive--;
                    this._drainProxyFetchQueue();
                });
        }
    },

    // Uses the production host when running locally; null if remote is down.
    _getProxyBaseUrl() {
        const host = this._getApiHost();
        if (!host) return null;
        return `https://${host}/api/proxy`;
    },

    _mediaProxyBase() {
        if (this._userDirectMode) return null;
        return this._getProxyBaseUrl();
    },

    // Fetch a JSON resource through the Cloudflare proxy when available.
    async proxiedJsonFetch(targetUrl, opts = {}) {
        const base = this._getProxyBaseUrl();
        if (!base) return fetch(targetUrl, opts);
        const proxyUrl = `${base}?action=json&url=${encodeURIComponent(targetUrl)}`;
        let resp;
        try {
            resp = await this._edgeFetch(proxyUrl, opts);
        } catch (err) {
            if (!this._proxyUnreachable(err)) throw err;
            return fetch(targetUrl, opts);
        }
        return this._proxyUnreachable(resp) ? fetch(targetUrl, opts) : resp;
    },

    async fetchGeocode(lat, lng, zoom = 10) {
        const base = this._getProxyBaseUrl();
        const direct = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=${zoom}&accept-language=en`;
        if (base) {
            let res = null;
            try {
                res = await this._edgeFetch(`${base}?action=geocode&lat=${lat}&lng=${lng}&zoom=${zoom}&lang=en`);
            } catch (err) {
                if (!this._proxyUnreachable(err)) throw err;
            }
            if (res && !this._proxyUnreachable(res)) {
                if (!res.ok) throw new Error(`Geocode failed: ${res.status}`);
                return res.json();
            }
        }
        const res = await fetch(direct, { headers: { 'Accept-Language': 'en' } });
        if (!res.ok) throw new Error(`Geocode failed: ${res.status}`);
        return res.json();
    },

    // Edge-cached proxy, with a direct Giphy fallback if the worker is unreachable.
    async fetchGiphy({ trending = false, query = '', apiKey }) {
        const base = this._mediaProxyBase();
        const directUrl = trending
            ? `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(apiKey)}&limit=20&rating=g`
            : `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&limit=20&rating=g`;
        if (base) {
            try {
                const params = trending
                    ? `trending=1&api_key=${encodeURIComponent(apiKey)}`
                    : `q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(apiKey)}`;
                const res = await this._edgeFetch(`${base}?action=giphy&${params}`);
                if (res.ok) return await res.json();
            } catch (_) { /* fall through */ }
        }
        const res = await fetch(directUrl);
        if (!res.ok) throw new Error(`Giphy failed: ${res.status}`);
        return res.json();
    },

    sendToRelay(message) {
        if (this._keptPoolSubs && Array.isArray(message) && message[0] === 'CLOSE') this._keptPoolSubs.delete(message[1]);
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            // Route EVENTs through broadcastEvent so geohash-tagged events use GEO_EVENT.
            if (Array.isArray(message) && message[0] === 'EVENT') {
                this.broadcastEvent(message);
            } else {
                this._poolSend(message);
            }
            return;
        }

        const msg = JSON.stringify(message);

        if (Array.isArray(message) && message[0] === 'EVENT') {
            this.broadcastEvent(message);
        } else if (Array.isArray(message) && message[0] === 'REQ') {
            this.sendRequestToAllRelays(message);
        } else {
            const targets = [];
            this.relayPool.forEach((relay) => {
                if (relay.ws && relay.ws.readyState === WebSocket.OPEN) targets.push(relay);
            });
            const critical = Array.isArray(message) && message[0] === 'CLOSE';
            this._broadcastAsync(targets, msg, { critical });
        }
    },

    _keepPoolSub(subId, filter) {
        if (!this._keptPoolSubs) this._keptPoolSubs = new Map();
        this._keptPoolSubs.set(subId, filter);
        this.sendToRelay(["REQ", subId, filter]);
    },

    _keptPoolSubsOnEntry(p) {
        if (!this._keptPoolSubs || !this._keptPoolSubs.size) return;
        if (!p || !p.ws || p.ws.readyState !== WebSocket.OPEN || p._closing) return;
        for (const [id, filter] of this._keptPoolSubs) {
            this._safeWsSend(p.ws, JSON.stringify(this._normalizeReqPayload(["REQ", id, filter])), { critical: true });
        }
    },

    _anyRelayOpen() {
        if (this._isAnyPoolOpen()) return true;
        for (const relay of this.relayPool.values()) {
            if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) return true;
        }
        return false;
    },

    _heldKept(h) {
        if (!h || !Array.isArray(h.message) || !h.message[1]) return false;
        const ev = h.message[1];
        if (h.kind === 'event' && ev.kind === 0) return true;
        return !!(this._queuedSends && this._queuedSends.has(ev.id));
    },

    _holdEvent(kind, message) {
        if (!this._heldEvents) this._heldEvents = [];
        const entry = { kind, message, at: Date.now() };
        const kept = this._heldKept(entry);
        const same = this._heldEvents.filter((h) => this._heldKept(h) === kept);
        if (same.length >= (kept ? HELD_SENDS_MAX : HELD_EVENTS_MAX)) {
            this._heldEvents.splice(this._heldEvents.indexOf(same[0]), 1);
        }
        this._heldEvents.push(entry);
    },

    _flushHeldEvents() {
        const list = this._heldEvents || [];
        this._heldEvents = [];
        const now = Date.now();
        for (const h of list) {
            if (now - h.at > HELD_EVENTS_MS && !this._heldKept(h)) continue;
            if (h.kind === 'dm') this.sendDMToRelays(h.message);
            else this.broadcastEvent(h.message);
        }
        this._dmOutboxDrain();
        this._syncComposerConnHint();
    },

    _noteQueuedSend(eventId, domId) {
        if (!eventId) return;
        if (!this._queuedSends) this._queuedSends = new Map();
        const dom = domId || eventId;
        this._queuedSends.set(eventId, dom);
        this._paintQueued(dom, true);
        this._syncComposerConnHint();
    },

    _settleQueuedSend(eventId) {
        const q = this._queuedSends;
        if (!q || !eventId || !q.has(eventId)) return;
        const dom = q.get(eventId);
        q.delete(eventId);
        if (!this._isQueuedDomId(dom)) this._paintQueued(dom, false);
        this._syncComposerConnHint();
    },

    _isQueuedDomId(domId) {
        const q = this._queuedSends;
        if (!q || !q.size || !domId) return false;
        for (const v of q.values()) if (v === domId) return true;
        return false;
    },

    _paintQueuedEl(el, on) {
        if (!el) return;
        el.classList.toggle('msg-queued', !!on);
        let tag = el.querySelector(':scope > .msg-queued-tag');
        if (on && !tag) {
            tag = document.createElement('span');
            tag.className = 'msg-queued-tag';
            el.appendChild(tag);
        } else if (!on && tag) {
            tag.remove();
        }
        if (on && tag) {
            const label = this._meshCarriedDoms && this._meshCarriedDoms.has(el.dataset.messageId) ? COMPOSER_CARRIED_LABEL : this._composerQueuedLabel();
            const text = typeof this.uiText === 'function' ? this.uiText(label) : label;
            if (tag.textContent !== text) tag.textContent = text;
        }
    },

    _paintQueued(domId, on) {
        if (typeof document === 'undefined' || !domId) return;
        const sel = `[data-message-id="${String(domId).replace(/["\\]/g, '\\$&')}"]`;
        document.querySelectorAll(sel).forEach((el) => this._paintQueuedEl(el, on));
    },

    _composerConnText(state) {
        return COMPOSER_CONN_TEXT[state] || '';
    },

    _composerConnCueText(state) {
        return COMPOSER_CONN_CUE[state] || '';
    },

    _composerConnCue() {
        if (!this.pubkey || !this._connNoticeArmed()) return '';
        const s = this._composerConnState();
        return s === 'mesh' || s === 'meshWaiting' || s === 'offline' ? s : '';
    },

    _composerQueuedLabel() {
        return COMPOSER_QUEUED_LABEL;
    },

    _composerConnStateFor(o) {
        if (o.relayOpen) return '';
        if (o.meshCarries) return o.meshLinked === false ? 'meshWaiting' : 'mesh';
        if (o.deviceOffline || o.connectFailed) return 'offline';
        return 'connecting';
    },

    _composerConnectFailedFor(o) {
        return !!(o.everConnected || o.statusFailed);
    },

    _composerMeshCarriesView() {
        if (this.inPMMode) {
            if (!this.connected && typeof this._meshCarriesEvents === 'function' && this._meshCarriesEvents()) return true;
            if (this.currentGroup) return false;
            return !this.connected && typeof this.meshPmPeerId === 'function' && !!this.meshPmPeerId(this.currentPM);
        }
        return typeof this.meshShouldCarry === 'function' && !!this.meshShouldCarry(this.currentGeohash || this.currentChannel);
    },

    _composerConnState() {
        const relayOpen = !!this.connected && this._anyRelayOpen();
        if (relayOpen) this._connEverOpen = true;
        return this._composerConnStateFor({
            relayOpen,
            meshCarries: this._composerMeshCarriesView(),
            meshLinked: !!(this._mesh && this._mesh.linkCount > 0),
            deviceOffline: typeof navigator !== 'undefined' && navigator.onLine === false,
            connectFailed: this._composerConnectFailedFor({
                everConnected: !!this._connEverOpen,
                statusFailed: !this.initialConnectionInProgress && /Failed|Disconnected/.test(this._connStatusText || '')
            })
        });
    },

    _connNoticeGraceMs() {
        return CONN_NOTICE_GRACE_MS;
    },

    _connNoticeHoldMs() {
        return CONN_NOTICE_HOLD_MS;
    },

    _connNoticeStep(memo, t, state, restart) {
        if (!state) return { since: null, armed: false, armedAt: null, key: '', shown: '' };
        const m = memo && !restart ? memo : { since: null, armed: false };
        const since = m.since == null ? t : m.since;
        let armed = !!m.armed;
        let armedAt = m.armedAt == null ? null : m.armedAt;
        let key = m.key || '';
        if (!armed && t - since >= CONN_NOTICE_GRACE_MS) {
            armed = true;
            armedAt = since + CONN_NOTICE_GRACE_MS;
            key = state;
        } else if (armed) {
            if (armedAt == null) armedAt = since + CONN_NOTICE_GRACE_MS;
            if (key && key !== state) armedAt = t;
            key = state;
        }
        return { since, armed, armedAt, key, shown: armed && t - armedAt < CONN_NOTICE_HOLD_MS ? state : '' };
    },

    _connNoticeNow() {
        return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    },

    _connNoticeArmed() {
        return !!(this._connNotice && this._connNotice.armed);
    },

    _armConnNoticeTimer(g) {
        const due = g.since != null && !g.armed ? g.since + CONN_NOTICE_GRACE_MS : null;
        const hide = g.armed && g.shown && g.armedAt != null ? g.armedAt + CONN_NOTICE_HOLD_MS : null;
        const next = due != null ? due : hide;
        if (this._connNoticeDue === next) return;
        if (this._connNoticeTimer) clearTimeout(this._connNoticeTimer);
        this._connNoticeTimer = null;
        this._connNoticeDue = next;
        if (next == null) return;
        this._connNoticeTimer = setTimeout(() => {
            this._connNoticeTimer = null;
            this._connNoticeDue = null;
            const n = this._connNotice;
            if (n && n.since != null && !n.armed) {
                n.armed = true;
                n.armedAt = n.since + CONN_NOTICE_GRACE_MS;
                n.key = '';
            }
            this._syncComposerConnHint();
        }, Math.max(0, next - this._connNoticeNow()));
    },

    _restartConnNotice() {
        this._connNotice = null;
        this._syncComposerConnHint();
    },

    _syncComposerConnHint() {
        if (typeof document === 'undefined') return;
        if (!this._connHintWired && typeof window !== 'undefined') {
            this._connHintWired = true;
            const resync = () => this._syncComposerConnHint();
            window.addEventListener('online', resync);
            window.addEventListener('offline', resync);
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') this._restartConnNotice();
            });
        }
        const raw = this.pubkey ? this._composerConnState() : '';
        const g = this._connNoticeStep(this._connNotice, this._connNoticeNow(), raw, false);
        this._connNotice = g;
        this._armConnNoticeTimer(g);
        this._paintConnStatus();
        if (typeof this._syncComposerPlaceholder === 'function') this._syncComposerPlaceholder();
        const el = document.getElementById('composerConnHint');
        if (!el) return;
        const state = g.shown;
        const text = this._composerConnText(state);
        const shown = text && typeof this.uiText === 'function' ? this.uiText(text) : text;
        if (el.textContent !== shown) el.textContent = shown;
        el.hidden = !state;
        this._watchComposerConnHintPlace(el);
        if (state) this._placeComposerConnHint(el);
        if (typeof this._syncFloatOffsets === 'function') this._syncFloatOffsets();
    },

    _watchComposerConnHintPlace(el) {
        if (this._connHintRO || typeof ResizeObserver === 'undefined') return;
        const wrapper = el.parentElement;
        const container = el.closest('.input-container');
        if (!wrapper || !container) return;
        this._connHintRO = new ResizeObserver(() => {
            if (!el.hidden) this._placeComposerConnHint(el);
        });
        this._connHintRO.observe(wrapper);
        this._connHintRO.observe(container);
    },

    _placeComposerConnHint(el) {
        const wrapper = el.parentElement;
        const container = el.closest('.input-container');
        if (!wrapper || !container) return;
        const w = wrapper.getBoundingClientRect();
        const c = container.getBoundingClientRect();
        const cs = getComputedStyle(container);
        const innerL = c.left + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0);
        const innerR = c.right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0);
        const l = (w.left - innerL).toFixed(2) + 'px';
        const r = (innerR - w.right).toFixed(2) + 'px';
        if (wrapper.style.getPropertyValue('--conn-hint-l') !== l) wrapper.style.setProperty('--conn-hint-l', l);
        if (wrapper.style.getPropertyValue('--conn-hint-r') !== r) wrapper.style.setProperty('--conn-hint-r', r);
    },

    sendDMToRelays(message, opts) {
        const ev = Array.isArray(message) && message[0] === 'EVENT' ? message[1] : null;
        if (!ev || typeof ev.id !== 'string' || !ev.id) return this._sendDMNow(message);
        if (typeof this._anonLane === 'function' && this._anonLaneEvent(ev)) return this._anonLaneDM(ev);
        const tier = opts && Number.isInteger(opts.tier) ? opts.tier : 0;
        if (typeof this._meshOfferEvent === 'function') this._meshOfferEvent(ev, tier);
        this._dmOutboxPush(message, tier, 0);
        return this._dmOutboxDrain();
    },

    _anonLaneDM(ev) {
        let lane = this._anonDMLane;
        if (!lane || lane.dead) lane = this._anonDMLane = this._anonLane('');
        lane.hold();
        Promise.resolve().then(() => lane.publish(ev)).catch(() => { }).then(() => lane.release());
        return 1;
    },

    _dmOutboxW() {
        return (typeof self !== 'undefined' && self.NymWrapOutbox) || (typeof window !== 'undefined' && window.NymWrapOutbox) || null;
    },

    _dmOutboxPush(message, tier, tries) {
        if (!this._dmOutbox) this._dmOutbox = [[], [], []];
        if (!this._dmOutboxIds) this._dmOutboxIds = new Set();
        const id = message[1].id;
        if (this._dmOutboxIds.has(id)) return;
        const t = tier === 0 || tier === 1 || tier === 2 ? tier : 1;
        this._dmOutboxSeq = (this._dmOutboxSeq || 0) + 1;
        const entry = { id, tier: t, seq: this._dmOutboxSeq, message, tries: tries || 0 };
        if (tries) this._dmOutbox[t].unshift(entry);
        else this._dmOutbox[t].push(entry);
        this._dmOutboxIds.add(id);
        const cap = this.DM_OUTBOX_MAX || 2000;
        const all = this._dmOutbox[0].length + this._dmOutbox[1].length + this._dmOutbox[2].length;
        const W = this._dmOutboxW();
        if (all <= cap || !W) return;
        const flat = [].concat(this._dmOutbox[0], this._dmOutbox[1], this._dmOutbox[2]);
        const gone = new Set(W.queueEvict(flat, cap).evicted);
        for (let i = 0; i < 3; i++) this._dmOutbox[i] = this._dmOutbox[i].filter(e => !gone.has(e.id));
        gone.forEach(x => this._dmOutboxIds.delete(x));
        this._dmOutboxDropped = (this._dmOutboxDropped || 0) + gone.size;
        if (!this._dmOutboxDropWarnTs || Date.now() - this._dmOutboxDropWarnTs > 30000) {
            this._dmOutboxDropWarnTs = Date.now();
            console.warn('[Relay] DM outbox full; dropped', this._dmOutboxDropped, 'wraps');
        }
    },

    _dmOutboxSize() {
        const q = this._dmOutbox;
        return q ? q[0].length + q[1].length + q[2].length : 0;
    },

    _dmOutboxCharge(units) {
        const W = this._dmOutboxW();
        if (!W) return;
        this._dmOutboxBucket = W.bucketTake(this._dmOutboxBucket, Date.now(), units, this.DM_OUTBOX_BUCKET || W.RELAY_BUCKET, true).state;
    },

    _dmOutboxArm(ms) {
        if (this._dmOutboxTimer) return;
        this._dmOutboxTimer = setTimeout(() => {
            this._dmOutboxTimer = null;
            this._dmOutboxDrain();
        }, Math.max(50, ms));
    },

    _dmOutboxDrain() {
        if (!this._dmOutboxSize()) return 0;
        if (!this._anyRelayOpen()) {
            this._dmOutboxArm(1000);
            return 0;
        }
        const W = this._dmOutboxW();
        let sent = 0;
        while (this._dmOutboxSize()) {
            const head = this._dmOutbox[0].length ? this._dmOutbox[0] : (this._dmOutbox[1].length ? this._dmOutbox[1] : this._dmOutbox[2]);
            if (W) {
                const r = W.bucketTake(this._dmOutboxBucket, Date.now(), 1, this.DM_OUTBOX_BUCKET || W.RELAY_BUCKET);
                this._dmOutboxBucket = r.state;
                if (!r.ok) {
                    this._dmOutboxArm(r.waitMs);
                    break;
                }
            }
            const q = this._dmOutbox[0].length ? this._dmOutbox[0] : (this._dmOutbox[1].length ? this._dmOutbox[1] : this._dmOutbox[2]);
            const entry = q.shift();
            this._dmOutboxIds.delete(entry.id);
            this._dmOutboxTrackInflight(entry);
            sent = this._sendDMNow(entry.message);
        }
        return sent;
    },

    _dmOutboxTrackInflight(entry) {
        if (!this._dmInflight) this._dmInflight = new Map();
        const now = Date.now();
        this._dmInflight.delete(entry.id);
        this._dmInflight.set(entry.id, { message: entry.message, tier: entry.tier, tries: entry.tries, at: now });
        for (const [id, v] of this._dmInflight) {
            if (now - v.at <= 120000 && this._dmInflight.size <= 4000) break;
            this._dmInflight.delete(id);
        }
    },

    _dmOutboxRefused(eventId) {
        const v = this._dmInflight && this._dmInflight.get(eventId);
        if (!v) return false;
        this._dmInflight.delete(eventId);
        const W = this._dmOutboxW();
        if (W) {
            const st = W.bucketTake(this._dmOutboxBucket, Date.now(), 0, this.DM_OUTBOX_BUCKET || W.RELAY_BUCKET).state;
            this._dmOutboxBucket = { tokens: Math.min(st.tokens, 0), at: st.at };
        }
        if (v.tries + 1 > (this.DM_OUTBOX_MAX_TRIES || 8)) {
            this._dmOutboxFailed = (this._dmOutboxFailed || 0) + 1;
            return false;
        }
        this._dmOutboxPush(v.message, v.tier, v.tries + 1);
        this._dmOutboxDrain();
        return true;
    },

    _sendDMNow(message) {
        if (!this._anyRelayOpen()) {
            this._holdEvent('dm', message);
            return 0;
        }
        if (Array.isArray(message) && message[1]) this._settleQueuedSend(message[1].id);
        this._trackSentEventKind(message);
        if (typeof this._coverNote === 'function') this._coverNote(message);
        const quiet = Array.isArray(message) && typeof this._privLaneTakes === 'function' && this._privLaneTakes(message[1]);
        if (quiet) this._privLaneSend(message);
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            if (quiet) return this.poolConnectedRelays.length;
            const eventObj = Array.isArray(message) && message[0] === 'EVENT' ? message[1] : message;
            this._poolSend(['DM_EVENT', eventObj]);
            return this.poolConnectedRelays.length;
        }

        const msg = JSON.stringify(message);
        const sent = new Set();
        const priority = [];
        const rest = [];
        if (quiet) for (const url of this._privLaneRelays()) sent.add(url);

        for (const url of this._coreRelayUrls()) {
            if (sent.has(url)) continue;
            const relay = this.relayPool.get(url);
            if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                priority.push(relay);
                sent.add(url);
            } else if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) {
                this._queueWriteOnly(url, msg);
            }
        }
        this.relayPool.forEach((relay, url) => {
            if (!sent.has(url) && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                rest.push(relay);
            }
        });

        this._broadcastAsync(priority, msg, { critical: true });
        this._broadcastAsync(rest, msg, { critical: true });

        return sent.size;
    },

    _WRITE_ONLY_QUEUE_MAX: 50,

    _queueWriteOnly(url, msg) {
        if (!this.pendingConnections || !this.pendingConnections.has(url)) return;
        if (!this._writeOnlyQueue) this._writeOnlyQueue = new Map();
        let list = this._writeOnlyQueue.get(url);
        if (!list) {
            list = [];
            this._writeOnlyQueue.set(url, list);
        }
        if (list.length >= this._WRITE_ONLY_QUEUE_MAX) list.shift();
        list.push(msg);
    },

    _flushWriteOnlyQueue(url, ws) {
        const list = this._writeOnlyQueue && this._writeOnlyQueue.get(url);
        if (!list) return;
        this._writeOnlyQueue.delete(url);
        for (const msg of list) this._safeWsSend(ws, msg, { critical: true });
    },

    _dropWriteOnlyQueue(url) {
        if (this._writeOnlyQueue) this._writeOnlyQueue.delete(url);
    },

    sendRequestToAllRelays(message) {
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSend(message);
            return;
        }

        const msg = JSON.stringify(message);
        const targets = [];
        const own = this._ownRelayRequest(message);
        this.relayPool.forEach((relay, url) => {
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) return;
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                if (own.urls.includes(url)) {
                    if (own.message) this._safeWsSend(relay.ws, JSON.stringify(own.message), { critical: true });
                    return;
                }
                targets.push(relay);
            }
        });
        this._broadcastAsync(targets, msg, { critical: true });
    },

    _ownRelayRequest(message) {
        const urls = typeof this._privLaneRelays === 'function' ? this._privLaneRelays() : [];
        return { urls, message: urls.length ? this._privLaneDivert(message) : message };
    },

    sendRequestToFewRelays(message, maxRelays = 5) {
        // Pool mode: critical relays only (profiles don't need geo).
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSendToRole('critical', message);
            return;
        }

        const msg = JSON.stringify(message);
        let sent = 0;
        const subId = Array.isArray(message) && message[0] === 'REQ' ? message[1] : null;
        const own = this._ownRelayRequest(message);

        const sendTo = (relay, url) => {
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                const mine = own.urls.includes(url);
                if (mine && !own.message) return false;
                if (this._safeWsSend(relay.ws, mine ? JSON.stringify(own.message) : msg, { critical: true })) {
                    if (subId) {
                        if (!relay.subscriptions) relay.subscriptions = new Set();
                        relay.subscriptions.add(subId);
                    }
                    sent++;
                    return true;
                }
            }
            return false;
        };

        for (const url of this.defaultRelays) {
            if (sent >= maxRelays) break;
            if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) continue;
            const relay = this.relayPool.get(url);
            if (relay) sendTo(relay, url);
        }

        if (sent < maxRelays) {
            for (const [url, relay] of this.relayPool) {
                if (sent >= maxRelays) break;
                if (this.defaultRelays.includes(url)) continue;
                if (this.writeOnlyRelays && this.writeOnlyRelays.has(url)) continue;
                sendTo(relay, url);
            }
        }
    },

    // Uses the REQ's destinations so relays that never saw it don't answer "No such subscription".
    closeFewRelaysSub(subId) {
        if (!subId) return;
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSendToRole('critical', ["CLOSE", subId]);
            return;
        }
        this._ownRelayRequest(["CLOSE", subId]);
        const closeMsg = JSON.stringify(["CLOSE", subId]);
        this.relayPool.forEach((relay) => {
            if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
            if (relay.subscriptions && relay.subscriptions.has(subId)) {
                this._safeWsSend(relay.ws, closeMsg, { critical: true });
                relay.subscriptions.delete(subId);
            }
        });
    },

    broadcastEvent(message) {
        if (Array.isArray(message) && message[0] === 'EVENT' && this._quietHit(message[1])) return;
        if (Array.isArray(message) && message[0] === 'EVENT' && typeof this._meshGroupLeak === 'function' && this._meshGroupLeak(message[1])) return;
        if (Array.isArray(message) && message[0] === 'EVENT' && typeof this._meshOfferEvent === 'function') this._meshOfferEvent(message[1]);
        if (!this._anyRelayOpen()) {
            this._holdEvent('event', message);
            return;
        }
        if (Array.isArray(message) && message[1]) this._settleQueuedSend(message[1].id);
        this._trackSentEventKind(message);
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            let evt = null;
            try {
                if (Array.isArray(message) && message[0] === 'EVENT' && message[1] && typeof message[1] === 'object') {
                    evt = message[1];
                }
            } catch (_) { }
            // Only geohash channel messages (kind 20000) target geo relays.
            const geohashTag = evt && evt.kind === 20000 && evt.tags && evt.tags.find(t => t[0] === 'g');
            if (geohashTag && geohashTag[1]) {
                const closestRelays = this.getClosestRelaysForGeohash(geohashTag[1]);
                if (closestRelays.length > 0) {
                    const geoMsg = JSON.stringify(['GEO_EVENT', evt, closestRelays.map(r => r.url)]);
                    for (const p of this.poolSockets) {
                        this._safeWsSend(p.ws, geoMsg, { critical: true });
                    }
                    return;
                }
            }
            this._poolSend(message);
            return;
        }

        const msg = JSON.stringify(message);

        let evt = null;
        try {
            if (Array.isArray(message) && message[0] === 'EVENT' && message[1] && typeof message[1] === 'object') {
                evt = message[1];
            }
        } catch (_) { }

        const is30078Fanout = evt && evt.kind === 30078 && evt.tags && evt.tags.some(t => t[0] === 't' && ['nym-poll', 'nym-poll-vote'].includes(t[1]));
        const wideFanout = evt && (evt.kind === 0 || evt.kind === 5 || evt.kind === 7 || evt.kind === 20000 || evt.kind === 23333 || evt.kind === 9734 || evt.kind === 9735 || evt.kind === 9322 || evt.kind === 10022 || evt.kind === 1059 || evt.kind === 25051 || evt.kind === 25052 || is30078Fanout);

        const writeOnly = this.writeOnlyRelays || new Set();
        const refused = this._writeRefusedFor(evt && evt.kind);
        const writeOnlyTargets = [];
        writeOnly.forEach(url => {
            if (refused.has(url)) return;
            const r = this.relayPool.get(url);
            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) writeOnlyTargets.push(r);
            else this._queueWriteOnly(url, msg);
        });

        if (wideFanout) {
            const sent = new Set([...writeOnly, ...refused]);
            const geoTargets = [];
            const otherTargets = [];
            const geohashTag = evt && evt.tags && evt.tags.find(t => t[0] === 'g');
            if (geohashTag && geohashTag[1]) {
                const closestRelays = this.getClosestRelaysForGeohash(geohashTag[1]);
                for (const r of closestRelays) {
                    const relay = this.relayPool.get(r.url);
                    if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN && !refused.has(r.url)) {
                        geoTargets.push(relay);
                        sent.add(r.url);
                    }
                }
            }
            this.relayPool.forEach((relay, url) => {
                if (!sent.has(url) && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                    otherTargets.push(relay);
                }
            });
            this._broadcastAsync(writeOnlyTargets, msg, { critical: true });
            this._broadcastAsync(geoTargets, msg, { critical: true });
            this._broadcastAsync(otherTargets, msg, { critical: true });
        } else {
            const targets = [];
            this._coreRelayUrls().forEach(relayUrl => {
                if (writeOnly.has(relayUrl)) return;
                const relay = this.relayPool.get(relayUrl);
                if (relay && relay.ws && relay.ws.readyState === WebSocket.OPEN) targets.push(relay);
            });
            this._broadcastAsync(writeOnlyTargets, msg, { critical: true });
            this._broadcastAsync(targets, msg, { critical: true });
        }
    },

    subscribeToAllRelays() {
        if (this.useRelayProxy && this._isAnyPoolOpen()) {
            this._poolSubscribe();
            this.discoverChannels();
            setTimeout(() => {
                this.loadJoinedChannelsFromRelays();
            }, 2000);
            return;
        }

        const readableRelays = Array.from(this.relayPool.entries())
            .filter(([url, relay]) => relay.ws && relay.ws.readyState === WebSocket.OPEN);

        if (readableRelays.length === 0) {
            return;
        }

        readableRelays.forEach(([url, relay]) => {
            this.subscribeToSingleRelay(url);
        });

        this._refreshEphemeralSubscriptions();
        this._resubscribeChannels();
        this._catchUpLiveGap();

        this.discoverChannels();

        setTimeout(() => {
            this.loadJoinedChannelsFromRelays();
        }, 2000);
    },

    loadJoinedChannelsFromRelays() {
        if (this.settings.groupChatPMOnlyMode) return;

        // Debounce: don't re-batch joined channels more than once per 30s.
        const now = Date.now();
        if (this._lastJoinedChannelsLoadAt && now - this._lastJoinedChannelsLoadAt < 30000) return;

        const channelsToLoad = [];
        const seen = new Set();
        const add = (key, type) => {
            if (!key || seen.has(key)) return;
            if (this.channelLoadedFromRelays.has(key)) return;
            seen.add(key);
            channelsToLoad.push({ key, type });
        };

        this.userJoinedChannels.forEach(k => add(k, 'geohash'));
        this.commonGeohashes.forEach(g => add(g, 'geohash'));
        if (this.currentChannel) add(this.currentChannel, 'geohash');

        if (channelsToLoad.length === 0) return;
        this._lastJoinedChannelsLoadAt = now;

        const batchSize = this.channelSubscriptionBatchSize;
        for (let i = 0; i < channelsToLoad.length; i += batchSize) {
            const batch = channelsToLoad.slice(i, i + batchSize);
            setTimeout(() => {
                this.subscribeToChannelBatch(batch);
            }, Math.floor(i / batchSize) * 500);
        }
    },

    // true/false when the id is known-verified (cheap hash check), undefined when unknown.
    _verifiedIdCheck(event) {
        try {
            if (!this._verifiedEventIds) this._verifiedEventIds = new Set();
            const id = event && typeof event.id === 'string' ? event.id : null;
            if (!id || !this._verifiedEventIds.has(id)) return undefined;
            const NT = window.NostrTools;
            if (!NT || typeof NT.getEventHash !== 'function') return undefined;
            return NT.getEventHash(event) === id;
        } catch (_) {
            return false;
        }
    },

    _noteVerifiedEventId(id) {
        if (typeof id !== 'string' || !id) return;
        if (!this._verifiedEventIds) this._verifiedEventIds = new Set();
        this._verifiedEventIds.add(id);
        if (this._verifiedEventIds.size > 20000) {
            let toDrop = this._verifiedEventIds.size - 15000;
            for (const key of this._verifiedEventIds) {
                if (toDrop-- <= 0) break;
                this._verifiedEventIds.delete(key);
            }
        }
        // Persisted so the next session's replay skips the verify workers too (_hydrateDedupSets).
        if (typeof this._persistDedupSets === 'function') this._persistDedupSets();
    },

    _noteVerifiedRelayEvent(event) {
        if (event && event.kind !== 20001) this._noteVerifiedEventId(event.id);
    },

    _verifyRelayEvent(event) {
        try {
            const NT = window.NostrTools;
            if (!NT || typeof NT.verifyEvent !== 'function') return false;
            const cached = this._verifiedIdCheck(event);
            if (cached !== undefined) return cached;
            if (NT.verifyEvent(event) !== true) return false;
            this._noteVerifiedRelayEvent(event);
            return true;
        } catch (_) {
            return false;
        }
    },

    async _verifyRelayEventAsync(event) {
        const cached = this._verifiedIdCheck(event);
        if (cached !== undefined) return cached;
        if (!this._getVerifyWorker()) return this._verifyRelayEvent(event);
        const ok = await this._workerVerify(event);
        if (ok === null) return this._verifyRelayEvent(event);
        if (ok === true) this._noteVerifiedRelayEvent(event);
        return ok === true;
    },

    _getVerifyWorker() {
        if (this._verifyWorkerFailed) return null;
        if (this._verifyPool) return this._verifyPool.length ? this._verifyPool : null;
        if (typeof Worker !== 'function') {
            this._verifyWorkerFailed = true;
            return null;
        }
        this._verifyWorkerSeq = 0;
        this._verifyWorkerPending = new Map();
        this._verifyPool = [];
        const n = Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 4));
        for (let i = 0; i < n; i++) {
            let w;
            try { w = new Worker('/js/verify-worker.js'); }
            catch (_) { continue; }
            const rec = { w, busy: 0 };
            w.onmessage = (e) => {
                const d = e.data || {};
                const p = this._verifyWorkerPending.get(d.seq);
                if (p) {
                    this._verifyWorkerPending.delete(d.seq);
                    rec.busy--;
                    p.resolve(d.ok === true);
                }
            };
            // Resolve the failed worker's in-flight checks with null so callers fall back to sync verification.
            w.onerror = () => this._dropVerifyWorker(rec);
            w.onmessageerror = () => this._dropVerifyWorker(rec);
            this._verifyPool.push(rec);
        }
        if (!this._verifyPool.length) { this._verifyWorkerFailed = true; return null; }
        return this._verifyPool;
    },

    _dropVerifyWorker(rec) {
        const pool = this._verifyPool;
        if (pool) {
            const i = pool.indexOf(rec);
            if (i >= 0) pool.splice(i, 1);
        }
        for (const [seq, p] of this._verifyWorkerPending) {
            if (p.rec !== rec) continue;
            this._verifyWorkerPending.delete(seq);
            p.resolve(null);
        }
        try { rec.w.terminate(); } catch (_) { }
        if (pool && !pool.length) this._verifyWorkerFailed = true;
    },

    _workerVerify(event) {
        return new Promise((resolve) => {
            const pool = this._getVerifyWorker();
            if (!pool || !pool.length) { resolve(null); return; }
            let rec = pool[0];
            for (const r of pool) if (r.busy < rec.busy) rec = r;
            const seq = ++this._verifyWorkerSeq;
            this._verifyWorkerPending.set(seq, { resolve, rec });
            rec.busy++;
            try {
                rec.w.postMessage({ seq, event });
            } catch (_) {
                this._verifyWorkerPending.delete(seq);
                rec.busy--;
                resolve(null);
            }
        });
    },

    _trackRelayKindData(relayUrl, kind, bytes) {
        if (typeof relayUrl !== 'string' || !relayUrl.startsWith('wss://')) relayUrl = 'relay-pool';
        if (!this.relayStats.kindStatsPerRelay) this.relayStats.kindStatsPerRelay = new Map();
        let perKind = this.relayStats.kindStatsPerRelay.get(relayUrl);
        if (!perKind) { perKind = new Map(); this.relayStats.kindStatsPerRelay.set(relayUrl, perKind); }
        let s = perKind.get(kind);
        if (!s) { s = { count: 0, bytes: 0 }; perKind.set(kind, s); }
        s.count++;
        s.bytes += bytes || 0;
    },

    _anyRelayConnected(urls) {
        if (this.useRelayProxy) {
            for (const u of (this.poolConnectedRelays || [])) if (urls.has(u)) return true;
            return false;
        }
        for (const u of urls) {
            const r = this.relayPool.get(u);
            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) return true;
        }
        return false;
    },

    // Kind 20000 only: bitchat uses a geohash's nearest relays (iOS ∪ Android), so other sources sprayed the tag.
    _geoOriginAllows(event, relayUrl) {
        if (!event || (event.kind !== 20000 && event.kind !== 20001)) return true;
        if (typeof relayUrl !== 'string' || !relayUrl) return true;
        if (relayUrl === this.appRelay) return true;
        const tags = Array.isArray(event.tags) ? event.tags : [];
        const tag = tags.find(t => Array.isArray(t) && t[0] === 'g');
        const geohash = tag && typeof tag[1] === 'string' ? tag[1].toLowerCase() : '';
        if (!geohash || !this.isValidGeohash(geohash)) return true;

        const closest = this.getClosestRelaysForGeohash(geohash);
        // Refusing here would empty every geohash channel on a cold start or failed CSV fetch.
        if (!closest.length) return true;

        const allow = new Set(closest.map(r => r.url));
        if (allow.has(relayUrl)) return true;
        // No admissible source is held, so rejecting would hide the channel rather than filter it.
        if (!this._anyRelayConnected(allow)) return true;
        return false;
    },

    _isAppRelayOnlyEvent(event) {
        if (!event || !Array.isArray(event.tags)) return false;
        if (!this.APP_RELAY_ONLY_KINDS.has(event.kind)) return false;
        const tagVal = (name) => {
            const t = event.tags.find(x => Array.isArray(x) && x[0] === name);
            return t && typeof t[1] === 'string' ? t[1].toLowerCase() : '';
        };
        const channel = event.kind === 23333 ? tagVal('d') : (tagVal('g') || tagVal('d'));
        return channel === this.APP_RELAY_ONLY_CHANNEL;
    },

    // FIFO gate: EVENTs verify in the worker; everything dispatches in arrival
    // order so EOSE/OK never overtake the events that preceded them
    handleRelayMessage(msg, relayUrl) {
        if (!Array.isArray(msg)) return;
        if (typeof msg[1] === 'string' && msg[1].startsWith('mesh-gw-')) { this._meshGatewayMessage(msg); return; }
        if (!this._relayMsgQueue) this._relayMsgQueue = [];
        const entry = { msg, relayUrl, ready: true, ok: true };
        if (msg[0] === 'EVENT') {
            const ev = msg[2];
            if (this._quietHit(ev)) return;
            if (typeof this._channelBlockHit === 'function' && this._clientGatesActive() && this._channelBlockHit(ev)) return;
            if (typeof this._bridgeBlocked === 'function' && this._bridgeBlocked(ev)) return;
            const source = (typeof msg[3] === 'string' && msg[3].startsWith('wss://'))
                ? msg[3]
                : ((typeof relayUrl === 'string' && relayUrl.startsWith('wss://')) ? relayUrl : null);
            if (this._isAppRelayOnlyEvent(ev) && source !== this.appRelay && (relayUrl !== 'mesh' || this._anyRelayOpen())) return;
            const cached = this._verifiedIdCheck(ev);
            if (cached !== undefined) {
                entry.ok = cached;
            } else if (!this._getVerifyWorker()) {
                entry.ok = this._verifyRelayEvent(ev);
            } else {
                entry.ready = false;
                this._workerVerify(ev).then((ok) => {
                    if (ok === null) ok = this._verifyRelayEvent(ev);
                    else if (ok === true) this._noteVerifiedRelayEvent(ev);
                    entry.ok = ok === true;
                    entry.ready = true;
                    this._drainRelayMessageQueue();
                });
            }
        }
        this._relayMsgQueue.push(entry);
        this._drainRelayMessageQueue();
    },

    _drainRelayMessageQueue() {
        if (this._relayQueueDraining) return;
        this._relayQueueDraining = true;
        let rescheduled = false;
        try {
            const start = Date.now();
            while (this._relayMsgQueue.length && this._relayMsgQueue[0].ready) {
                const entry = this._relayMsgQueue.shift();
                if (entry.ok) this._dispatchRelayMessage(entry.msg, entry.relayUrl);
                if (Date.now() - start > 12 && this._relayMsgQueue.length && this._relayMsgQueue[0].ready) {
                    rescheduled = true;
                    let resumed = false;
                    const resume = () => {
                        if (resumed) return;
                        resumed = true;
                        if (this._relayQueueResume === resume) this._relayQueueResume = null;
                        this._relayQueueDraining = false;
                        this._drainRelayMessageQueue();
                    };
                    this._relayQueueResume = resume;
                    if (typeof this._yieldToIdle === 'function') this._yieldToIdle().then(resume, resume);
                    setTimeout(resume, 100);
                    return;
                }
            }
        } finally {
            if (!rescheduled) this._relayQueueDraining = false;
        }
    },

    _dispatchRelayMessage(msg, relayUrl) {
        const [type, ...data] = msg;
        if (type === 'EVENT' && typeof this._encryptedBlobDrop === 'function' && this._encryptedBlobDrop(data[1])) return;

        if (this._subscriptionHandlers && this._subscriptionHandlers.size) {
            const handler = this._subscriptionHandlers.get(data[0]);
            if (handler) handler(type, data, relayUrl);
        }

        switch (type) {
            case 'EVENT':
                const [subscriptionId, event, sourceRelay] = data;

                if (event && event.id) {
                    const attributed = (typeof sourceRelay === 'string' && sourceRelay.startsWith('wss://'))
                        ? sourceRelay
                        : (relayUrl && relayUrl !== 'relay-pool' ? relayUrl : null);
                    // Before the dedup return: the duplicate copies are the list of relays this event came from.
                    if (typeof this.recordEventProvenance === 'function') {
                        this.recordEventProvenance(event, attributed);
                    }
                    if (this.eventDeduplication.has(event.id)) {
                        return;
                    }

                    this.eventDeduplication.set(event.id, true);
                    this.relayStats.totalEvents++;
                    this.relayStats.eventsThisSecond++;

                    const attributedRelay = attributed;
                    if (attributedRelay) {
                        const cur = this.relayStats.eventsPerRelay.get(attributedRelay) || 0;
                        this.relayStats.eventsPerRelay.set(attributedRelay, cur + 1);
                        // Same post-dedup event, so the per-kind view sums to the collapsed count.
                        if (typeof event.kind === 'number') {
                            this._trackRelayKindData(attributedRelay, event.kind, JSON.stringify(event).length);
                        }
                    }

                    if (this.eventDeduplication.size > 10000) {
                        const entriesToDelete = this.eventDeduplication.size - 10000;
                        let deleted = 0;
                        for (const key of this.eventDeduplication.keys()) {
                            if (deleted >= entriesToDelete) break;
                            this.eventDeduplication.delete(key);
                            deleted++;
                        }
                    }
                }

                this.handleEvent(event);
                break;
            case 'POOL:SEEN': {
                // A relay the proxy deduped away; this only adds the source.
                if (typeof this.noteEventRelay === 'function') {
                    this.noteEventRelay(data[0], data[1]);
                }
                break;
            }
            case 'OK': {
                const okEventId = data[0];
                const accepted = data[1];
                const reason = data[2] || '';
                const attributedRelay = (typeof data[3] === 'string' && data[3].startsWith('wss://'))
                    ? data[3] : relayUrl;
                const r = typeof reason === 'string' ? reason : '';
                const hasEventId = typeof okEventId === 'string' && okEventId.length > 0;
                if (hasEventId && relayUrl === 'relay-pool') this._ownChannelSendAnswered(okEventId, accepted === true, r, typeof data[3] === 'string');
                if (accepted === true && hasEventId && this._dmInflight) this._dmInflight.delete(okEventId);
                if (accepted === true && hasEventId && typeof this._pmWrapAccepted === 'function') this._pmWrapAccepted(okEventId);
                if (this._isAuthRejection(reason)) {
                } else if (this._isRateLimitReason(r)) {
                    if (accepted === false) {
                        if (hasEventId) this._dmOutboxRefused(okEventId);
                        this._noteRateLimit(attributedRelay);
                        this._recordRelayError(attributedRelay, reason);
                    }
                } else if (this._isUnsupportedKind(reason)) {
                    if (hasEventId) this._recordEventKindRejection(attributedRelay, okEventId);
                } else if (this._isRelayWideRejection(reason)) {
                    if (hasEventId && accepted === false && !this._sentEventIsDm(okEventId)) this._recordWriteRefusal(attributedRelay, okEventId);
                } else if (accepted === false) {
                    if (this._isPermanentRejection(reason)) {
                        if (hasEventId) this._recordEventKindRejection(attributedRelay, okEventId);
                    } else if (/^mute[\s:]/i.test(r)) {
                        // NIP-01 mute: relay accepted but no subscribers
                    } else if (/event[\s_-]?too[\s_-]?large|\btoo[\s_-]large\b|\bsize[\s_]*\d+.*max[\s_]*\d+|created_at\b.*\b(too|in)\b.*(early|late|future|past)|timestamp.*too/i.test(r)) {
                        // Per-event problem, not the relay's fault
                    } else if (/rate-?limit|too many|concurrent|slow down/i.test(r)) {
                        if (hasEventId) this._dmOutboxRefused(okEventId);
                        this._noteRateLimit(attributedRelay);
                        this._recordRelayError(attributedRelay, reason);
                    } else if (/error|invalid/i.test(r)) {
                        this._recordRelayError(attributedRelay, reason);
                    }
                }
                break;
            }
            case 'EOSE': {
                const eoseSubId = data[0];
                this._notePoolSubLive(eoseSubId);
                const histRelay = relayUrl && this.relayPool instanceof Map ? this.relayPool.get(relayUrl) : null;
                if (histRelay && histRelay.historySubId === eoseSubId) this._relayHistoryEnded();
                if (this._eoseWaiters && this._eoseWaiters.has(eoseSubId)) {
                    const w = this._eoseWaiters.get(eoseSubId);
                    clearTimeout(w.timer);
                    this._eoseWaiters.delete(eoseSubId);
                    w.resolve();
                }
                if (this._backfillSubs && this._backfillSubs.has(eoseSubId)) {
                    const entry = this._backfillSubs.get(eoseSubId);
                    if (entry && !entry._eoseScheduled) {
                        entry._eoseScheduled = true;
                        setTimeout(() => entry.close(), 300);
                    }
                }
                break;
            }
            case 'CLOSED': {
                // Direct: ["CLOSED", subId, reason]; pool: ["CLOSED", subId, reason, relayUrl].
                const closedSubId = data[0];
                const reason = data[1] || '';
                const attributedRelay = (typeof data[2] === 'string' && data[2].startsWith('wss://'))
                    ? data[2] : relayUrl;
                if (this._backfillSubs && this._backfillSubs.has(closedSubId)) {
                    const entry = this._backfillSubs.get(closedSubId);
                    if (entry) {
                        if (entry.timer) clearTimeout(entry.timer);
                        this._backfillSubs.delete(closedSubId);
                    }
                }
                const fromRelay = attributedRelay === relayUrl && relayUrl !== 'relay-pool';
                if (this._isTooManyFilters(reason)) {
                    if (fromRelay) this._resplitRelayReq(relayUrl, closedSubId, reason);
                    break;
                }
                if (this._isRateLimitReason(reason)) {
                    this._noteRateLimit(attributedRelay);
                    this._recordRelayError(attributedRelay, reason);
                } else if (this._isAuthRejection(reason) || (this._isRelayWideRejection(reason) && this._subIsScoped(closedSubId))) {
                    if (fromRelay) this._noteRelayRefusal(relayUrl, closedSubId);
                } else if (this._isUnsupportedKind(reason)) {
                    this._recordUnsupportedKindRejection(attributedRelay, closedSubId, reason);
                } else if (this._isRelayWideRejection(reason)) {
                    this._permanentlyBlacklistRelay(attributedRelay, reason);
                } else if (typeof reason === 'string' && /rate-?limit|too many|concurrent/i.test(reason)) {
                    this._noteRateLimit(attributedRelay);
                    this._recordRelayError(attributedRelay, reason);
                } else if (typeof reason === 'string' && /error|invalid|bad filter|malformed/i.test(reason)) {
                    this._recordRelayError(attributedRelay, reason);
                }
                this._liveSubClosed(closedSubId, reason, relayUrl);
                break;
            }
            case 'NOTICE': {
                // Direct: ["NOTICE", reason]; pool: ["NOTICE", reason, relayUrl].
                const notice = data[0];
                const attributedRelay = (typeof data[1] === 'string' && data[1].startsWith('wss://'))
                    ? data[1] : relayUrl;
                if (this._isAuthRejection(notice)) {
                } else if (this._isRateLimitReason(notice)) {
                    this._noteRateLimit(attributedRelay);
                    this._recordRelayError(attributedRelay, notice);
                } else if (this._isUnsupportedKind(notice)) {
                    // Per-REQ only: don't blacklist the relay for other kinds.
                } else if (this._isRelayWideRejection(notice)) {
                    this._permanentlyBlacklistRelay(attributedRelay, notice);
                } else if (typeof notice === 'string' && /rate-?limit|too many|concurrent/i.test(notice)) {
                    this._noteRateLimit(attributedRelay);
                    this._recordRelayError(attributedRelay, notice);
                } else if (typeof notice === 'string' && /error|invalid|bad filter|malformed/i.test(notice)) {
                    this._recordRelayError(attributedRelay, notice);
                }
                break;
            }
        }
    },

    async fetchProfileFromRelay(pubkey) {
        if (/^mesh:/.test(String(pubkey || ''))) return null;
        return new Promise((resolve) => {
            this.profileFetchQueue.push({ pubkey, resolve });

            if (this.profileFetchTimer) {
                clearTimeout(this.profileFetchTimer);
            }

            this.profileFetchTimer = setTimeout(() => {
                this.processBatchedProfileFetch();
            }, this.profileFetchBatchDelay);
        });
    },

    updateConnectionStatus(status) {
        try {
            this._renderConnectionStatus(status);
        } finally {
            const now = !!this.connected;
            if (now !== this._connEdgeWas && typeof this._meshOfflineEdge === 'function') this._meshOfflineEdge(now);
            if (now && !this._connEdgeWas) setTimeout(() => this.flushMeshOutbox && this.flushMeshOutbox(), 2500);
            this._connEdgeWas = now;
            if (typeof this._syncComposerConnHint === 'function') this._syncComposerConnHint();
            if (this.connected && typeof this.notePresenceActivity === 'function') this.notePresenceActivity('connect');
        }
    },

    _renderConnectionStatus(status) {
        if (status && typeof status === 'string') this._connStatusText = status;
        else this._connStatusText = '';

        if (status && typeof status === 'string') {
            let color = '';
            if (status.includes('Connected') || status.includes('relays')) {
                color = 'var(--primary)';
            } else if (status.includes('Connecting') || status.includes('Discovering')) {
                color = 'var(--warning)';
            } else if (status.includes('Failed') || status.includes('Disconnected')) {
                color = 'var(--danger)';
            }
            this._setConnStatus(status, color);
        } else {
            // Pool mode: relayPool entries hold a stale poolSocket ref during single-worker reconnects.
            if (this.useRelayProxy) {
                const count = this.poolConnectedRelays.length;
                if (this._isAnyPoolOpen() && count > 0) {
                    this._setConnStatus(`Proxy Connected (${count} relays)`, 'var(--primary)');
                    this.connected = true;
                } else {
                    this._setConnStatus('Connecting...', 'var(--warning)');
                }
                return;
            }

            let actuallyConnected = 0;

            this.relayPool.forEach((relay, url) => {
                if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                    actuallyConnected++;
                } else {
                    this.relayPool.delete(url);
                }
            });

            if (actuallyConnected > 0) {
                this._setConnStatus(`Direct Connected (${actuallyConnected} relays)`, 'var(--primary)');
                this.connected = true;
            } else {
                this._setConnStatus('Disconnected', 'var(--danger)');
                this.connected = false;
            }

        }
    },

    _setConnStatus(text, color) {
        const prev = this._connStatusShown;
        this._connStatusShown = { text, color: color || (prev && prev.color) || '' };
        this._paintConnStatus();
    },

    _paintConnStatus() {
        const cur = this._connStatusShown;
        if (!cur || typeof document === 'undefined') return;
        const statusEl = document.getElementById('connectionStatus');
        const dot = document.getElementById('statusDot');
        const held = !this._connNoticeArmed();
        const offline = !held && typeof navigator !== 'undefined' && navigator.onLine === false && !this._anyRelayOpen();
        const text = offline ? 'Offline' : (held && CONN_STATUS_OFFLINE.test(cur.text) ? 'Connecting...' : cur.text);
        const color = offline ? 'var(--text-dim)' : (held && cur.color === 'var(--danger)' ? 'var(--warning)' : cur.color);
        if (statusEl && statusEl.textContent !== text) statusEl.textContent = text;
        if (dot && color && dot.style.background !== color) dot.style.background = color;
        const row = statusEl && statusEl.parentElement;
        const hint = offline ? CONN_OFFLINE_TIP : CONN_STATS_TIP;
        if (row && typeof row.setAttribute === 'function' && row.getAttribute('data-conn-hint') !== hint) {
            row.setAttribute('data-conn-hint', hint);
            row.setAttribute('data-tip', typeof this.uiText === 'function' ? this.uiText(hint) : hint);
        }
    },

    _jitter(baseMs, spread = 0.25) {
        const factor = 1 - spread + Math.random() * spread * 2;
        return Math.max(0, Math.floor(baseMs * factor));
    },

    // Back off new REQs to relays that rate-limited us recently.
    _noteRateLimit(relayUrl) {
        if (!this._rateLimitedRelays) this._rateLimitedRelays = new Map();
        const now = Date.now();
        const key = relayUrl || 'relay-pool';
        const prev = this._rateLimitedRelays.get(key) || { count: 0, until: 0 };
        prev.count++;
        // 10s for the first hit, doubling up to 5 min.
        const backoff = Math.min(10000 * Math.pow(2, prev.count - 1), 300000);
        prev.until = now + backoff;
        this._rateLimitedRelays.set(key, prev);
        if (this._backfillSubs) {
            for (const [, entry] of this._backfillSubs) {
                try { entry.close(); } catch (_) { }
            }
        }
        // Decay the count so a one-off doesn't punish forever.
        setTimeout(() => {
            const cur = this._rateLimitedRelays.get(key);
            if (cur && cur.count > 0) cur.count--;
        }, 60000);
    },

    _isRateLimited(relayUrl) {
        if (!this._rateLimitedRelays) return false;
        const entry = this._rateLimitedRelays.get(relayUrl || 'relay-pool');
        return !!(entry && entry.until > Date.now());
    },

    _isPermanentRejection(reason) {
        if (typeof reason !== 'string') return false;
        return /auth[\s\-_:]*required/i.test(reason)
            || /\bauthentic/i.test(reason)
            || /nip-?42/i.test(reason)
            || /\bblocked\b/i.test(reason)
            || /\bbanned\b/i.test(reason)
            || /\brestricted\b/i.test(reason)
            || /\bforbidden\b/i.test(reason)
            || /\bunauthorized\b/i.test(reason)
            || /\bunsupported\b/i.test(reason)
            || /payment[\s\-_:]*required/i.test(reason)
            || /\bpaid\b/i.test(reason)
            || /\bpow\b/i.test(reason)
            || /\bprotected\b/i.test(reason)
            || /must have ['"]?h['"]?,?\s*['"]?e['"]?\s*or\s*['"]?a['"]?\s*tag/i.test(reason)
            || /\binvalid query\b/i.test(reason)
            || /\bconnection-failed\b/i.test(reason)
            || /kinds?\s*not\s*supported/i.test(reason)
            || /\bNIP[\s\-_:]*\d+\b/i.test(reason)
            || /\bnot\s+whitelisted\b/i.test(reason)
            || /\bauthor[\s\-_]+banned\b/i.test(reason)
            || /\bnot\s+allowed\b/i.test(reason)
            || /(does\s+not\s+have\s+permission|no\s+permission|permission\s+to\s+write)/i.test(reason)
            || /\bonly\s+members\b/i.test(reason)
            || /out\s+of\s+time\b/i.test(reason)
            || /\btop[\s\-]?up\b/i.test(reason)
            || /\baccepted\s+(repository|event)\b/i.test(reason)
            || /\bmust\s+reference\b/i.test(reason)
            || /\bweb\s+of\s+trust\b/i.test(reason)
            || /\bpolicy\s+violated\b/i.test(reason)
            || /\blow\s+trust\b/i.test(reason);
    },

    _isUnsupportedKind(reason) {
        if (typeof reason !== 'string') return false;
        return /kinds?\s*not\s*supported/i.test(reason)
            || /\bNIP[\s\-_:]*\d+\b/i.test(reason)
            || /\bkinds?[\s\-_:]*\d+\b/i.test(reason);
    },

    _isRateLimitReason(reason) {
        return typeof reason === 'string' && /rate[\s_-]?limit/i.test(reason);
    },

    _isAuthRejection(reason) {
        if (typeof reason !== 'string') return false;
        return /auth[\s\-_:]*required/i.test(reason) || /\bauthentic/i.test(reason) || /nip-?42/i.test(reason);
    },

    _isTooManyFilters(reason) {
        if (typeof reason !== 'string') return false;
        return /max[_\s-]?filters|too many filters|filters?[;,]?\s+the limit is|\barr too big\b|at most \d+ filters/i.test(reason);
    },

    _resplitRelayReq(relayUrl, subId, reason) {
        const relay = this.relayPool instanceof Map ? this.relayPool.get(relayUrl) : null;
        const filters = relay && relay.reqFilters && relay.reqFilters.get(subId);
        if (!filters) return;
        relay.reqFilters.delete(subId);
        if (relay.subscriptions) relay.subscriptions.delete(subId);
        if (relay.historySubId === subId) relay.historySubId = null;
        if (filters.length < 2 || String(subId).split('~s').length > 6) return;
        const m = String(reason).match(/max[_\s-]?filters\D{0,3}(\d+)|the limit is (\d+)|at most (\d+) filters/i);
        const limit = m ? Number(m[1] || m[2] || m[3]) : 0;
        const size = limit >= 1 && limit < filters.length ? limit : Math.ceil(filters.length / 2);
        this._chunkReqFilters(filters, size).forEach((chunk, i) => this._sendRelayReq(relay, relayUrl, `${subId}~s${i}`, chunk));
    },

    _isRelayWideRejection(reason) {
        if (typeof reason !== 'string') return false;
        return /auth[\s\-_:]*required/i.test(reason)
            || /\bauthentic/i.test(reason)
            || /nip-?42/i.test(reason)
            || /\bblocked\b/i.test(reason)
            || /\brestricted\b/i.test(reason)
            || /\bbanned\b/i.test(reason)
            || /\bforbidden\b/i.test(reason)
            || /\bunauthorized\b/i.test(reason)
            || /payment[\s\-_:]*required/i.test(reason)
            || /\bpaid\b/i.test(reason)
            || /must have ['"]?h['"]?,?\s*['"]?e['"]?\s*or\s*['"]?a['"]?\s*tag/i.test(reason)
            || /\binvalid query\b/i.test(reason)
            || /\bconnection-failed\b/i.test(reason)
            || /\bnot\s+whitelisted\b/i.test(reason)
            || /\bauthor[\s\-_]+banned\b/i.test(reason)
            || /\bnot\s+allowed\b/i.test(reason)
            || /(does\s+not\s+have\s+permission|no\s+permission|permission\s+to\s+write)/i.test(reason)
            || /\bonly\s+members\b/i.test(reason)
            || /out\s+of\s+time\b/i.test(reason)
            || /\btop[\s\-]?up\b/i.test(reason)
            || /\baccepted\s+(repository|event)\b/i.test(reason)
            || /\bmust\s+reference\b/i.test(reason)
            || /\bweb\s+of\s+trust\b/i.test(reason)
            || /\bpolicy\s+violated\b/i.test(reason)
            || /\blow\s+trust\b/i.test(reason);
    },

    // 5+ errors within 60s rests the relay for the blacklist window.
    _recordRelayError(relayUrl, reason) {
        if (!relayUrl || relayUrl === 'relay-pool') return;
        if (this._permanentBlacklist && this._permanentBlacklist.has(relayUrl)) return;
        if (!this._relayErrorCounts) this._relayErrorCounts = new Map();
        const now = Date.now();
        let entry = this._relayErrorCounts.get(relayUrl);
        if (!entry || (now - entry.firstAt) > 60000) {
            entry = { count: 0, firstAt: now };
            this._relayErrorCounts.set(relayUrl, entry);
        }
        entry.count++;
        if (entry.count >= 5) {
            this._relayErrorCounts.delete(relayUrl);
            this._restRelay(relayUrl);
        }
    },

    _restRelay(relayUrl) {
        if (!relayUrl || relayUrl === 'relay-pool') return;
        if (relayUrl === this.appRelay) return;
        if (this._coreRelayUrls().includes(relayUrl)) return;
        this.blacklistedRelays.add(relayUrl);
        if (this.blacklistTimestamps) this.blacklistTimestamps.set(relayUrl, Date.now());
        this._noteRateLimit(relayUrl);
    },

    // Session-long; in pool mode a RELAYS update makes the worker drop the upstream connection.
    _permanentlyBlacklistRelay(relayUrl, reason) {
        if (!relayUrl || relayUrl === 'relay-pool') return;
        if (relayUrl === this.appRelay) return;
        // Default relays are curated and must stay eligible.
        if (this._coreRelayUrls().includes(relayUrl)) return;
        if (!this._permanentBlacklist) this._permanentBlacklist = new Set();
        if (this._permanentBlacklist.has(relayUrl)) return;
        this._permanentBlacklist.add(relayUrl);
        if (!this._sessionBanAt) this._sessionBanAt = new Map();
        this._sessionBanAt.set(relayUrl, Date.now());
        this._scheduleSessionBanExpiry();

        // Far-future timestamp so existing skip checks (shouldRetryRelay etc.) honor it.
        this.blacklistedRelays.add(relayUrl);
        if (this.blacklistTimestamps) {
            this.blacklistTimestamps.set(relayUrl, Date.now() + (10 * 365 * 24 * 3600 * 1000));
        }

        const direct = this.relayPool && this.relayPool.get(relayUrl);
        if (direct && direct.ws) {
            try { direct.ws.close(); } catch (_) { }
            this.relayPool.delete(relayUrl);
        }

        if (this.currentGeoRelays) this.currentGeoRelays.delete(relayUrl);
        if (this.geoRelayConnections) {
            for (const set of this.geoRelayConnections.values()) set.delete(relayUrl);
        }

        if (this.useRelayProxy && typeof this._poolSendRelayConfig === 'function') {
            this._poolSendRelayConfig();
        }
    },

    _scheduleSessionBanExpiry() {
        if (this._sessionBanTimer || !this._sessionBanAt || this._sessionBanAt.size === 0) return;
        let first = Infinity;
        for (const at of this._sessionBanAt.values()) if (at < first) first = at;
        const wait = Math.max(1000, first + SESSION_BAN_TTL_MS - Date.now());
        this._sessionBanTimer = setTimeout(() => {
            this._sessionBanTimer = null;
            this._expireSessionBans(false);
        }, wait);
    },

    _expireSessionBans(all) {
        if (!this._sessionBanAt || this._sessionBanAt.size === 0) return;
        if (this.settings && this.settings.lowDataMode) {
            if (!this._sessionBanTimer) {
                this._sessionBanTimer = setTimeout(() => {
                    this._sessionBanTimer = null;
                    this._expireSessionBans(false);
                }, SESSION_BAN_TTL_MS);
            }
            return;
        }
        const now = Date.now();
        let changed = false;
        for (const [url, at] of [...this._sessionBanAt]) {
            if (!all && now - at < SESSION_BAN_TTL_MS) continue;
            this._sessionBanAt.delete(url);
            if (this._permanentBlacklist) this._permanentBlacklist.delete(url);
            this.blacklistedRelays.delete(url);
            if (this.blacklistTimestamps) this.blacklistTimestamps.delete(url);
            changed = true;
        }
        if (all && this._sessionBanTimer) {
            clearTimeout(this._sessionBanTimer);
            this._sessionBanTimer = null;
        }
        if (changed && this.useRelayProxy && typeof this._poolSendRelayConfig === 'function') this._poolSendRelayConfig();
        this._scheduleSessionBanExpiry();
    },

    // Serializes ephemeral-pubkey REQs so they don't burst in parallel.
    _waitForEoseOrTimeout(subId, timeoutMs = 2000) {
        return new Promise(resolve => {
            if (!this._eoseWaiters) this._eoseWaiters = new Map();
            if (this._eoseWaiters.has(subId)) {
                resolve();
                return;
            }
            const timer = setTimeout(() => {
                this._eoseWaiters.delete(subId);
                resolve();
            }, timeoutMs);
            this._eoseWaiters.set(subId, { resolve, timer });
        });
    },

    // Stay under per-relay "too many concurrent subscriptions" limits.
    _oneShotReqMax: 4,
    _oneShotReqAcquire(fn) {
        if (!this._oneShotReqState) this._oneShotReqState = { active: 0, queue: [] };
        const s = this._oneShotReqState;
        const run = () => {
            s.active++;
            try { fn(); } catch (_) { this._oneShotReqDone(); }
        };
        if (s.active < this._oneShotReqMax) run();
        else s.queue.push(run);
    },
    _oneShotReqDone() {
        if (!this._oneShotReqState) return;
        const s = this._oneShotReqState;
        s.active = Math.max(0, s.active - 1);
        if (s.active < this._oneShotReqMax && s.queue.length > 0) {
            const next = s.queue.shift();
            try { next(); } catch (_) { this._oneShotReqDone(); }
        }
    },

    // bufferedAmount-aware send with an optional per-socket queue for critical messages.
    _safeWsSend(ws, msg, opts) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        if (typeof msg === 'string' && this._wsIsAdded(ws)) {
            const kept = this._frameForAdded(msg);
            if (!kept) return msg.startsWith('["REQ"');
            msg = kept;
        }
        const threshold = (opts && opts.threshold) || 1048576;
        if (ws.bufferedAmount > threshold) {
            if (opts && opts.critical) this._queueSocketSend(ws, msg);
            return false;
        }
        try {
            ws.send(msg);
            if (this.relayStats) this.relayStats.bytesSent = (this.relayStats.bytesSent || 0) + (typeof msg === 'string' ? msg.length : 0);
            return true;
        }
        catch (_) { return false; }
    },

    _queueSocketSend(ws, msg) {
        if (!ws._sendQueue) ws._sendQueue = [];
        if (ws._sendQueue.length >= this.MAX_SOCKET_QUEUE) {
            ws._droppedSends = (ws._droppedSends || 0) + 1;
            if (this.relayStats) {
                this.relayStats.droppedSends = (this.relayStats.droppedSends || 0) + 1;
            }
            if (!this._dropWarnTs || Date.now() - this._dropWarnTs > 30000) {
                this._dropWarnTs = Date.now();
                console.warn('[Relay] send queue full; dropped', ws._droppedSends, 'frames');
            }
            return;
        }
        ws._sendQueue.push(msg);
        if (ws._draining) return;
        ws._draining = true;
        const drain = () => {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                ws._draining = false;
                ws._sendQueue = null;
                return;
            }
            const drainTarget = 524288;
            while (ws._sendQueue && ws._sendQueue.length > 0 && ws.bufferedAmount < drainTarget) {
                try { ws.send(ws._sendQueue.shift()); }
                catch (_) { break; }
            }
            if (ws._sendQueue && ws._sendQueue.length > 0) {
                setTimeout(drain, 50);
            } else {
                ws._draining = false;
            }
        };
        setTimeout(drain, 50);
    },

    // Yields between chunks so slow relays don't block faster ones.
    _broadcastAsync(relays, msg, opts) {
        const list = Array.isArray(relays) ? relays : Array.from(relays || []);
        const chunkSize = (opts && opts.chunkSize) || 6;
        const sendOpts = { critical: !!(opts && opts.critical) };
        let i = 0;
        const step = () => {
            let count = 0;
            while (i < list.length && count < chunkSize) {
                const entry = list[i++];
                const ws = entry && (entry.ws || entry);
                this._safeWsSend(ws, msg, sendOpts);
                count++;
            }
            if (i < list.length) setTimeout(step, 0);
        };
        step();
    },

    // Backfill subs self-close on EOSE.
    closeChannelSubscription(channelKey, opts) {
        if (!channelKey) return;

        const subIds = [];
        if (this._channelTypingSubs && this._channelTypingSubs.has(channelKey)) {
            subIds.push(this._channelTypingSubs.get(channelKey));
            this._channelTypingSubs.delete(channelKey);
        }
        if (this.channelSubscriptions.has(channelKey)) {
            const sid = this.channelSubscriptions.get(channelKey);
            if (sid && !subIds.includes(sid)) subIds.push(sid);
            this.channelSubscriptions.delete(channelKey);
        }
        this.channelLoadedFromRelays.delete(channelKey);
        if (subIds.length === 0) return;

        const sendCloseFor = (subId) => {
            const closeMsg = JSON.stringify(["CLOSE", subId]);
            if (this.useRelayProxy && this._isAnyPoolOpen()) {
                this._poolSend(["CLOSE", subId]);
                return;
            }
            this.relayPool.forEach((relay) => {
                if (!relay || !relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;
                if (relay.subscriptions && relay.subscriptions.has(subId)) {
                    this._safeWsSend(relay.ws, closeMsg, { critical: true });
                    relay.subscriptions.delete(subId);
                }
            });
        };
        for (const id of subIds) sendCloseFor(id);
    },

    // Coalesce so multiple channels share one batched REQ.
    _queueChannelSubscription(channelKey, channelType) {
        if (!channelKey) return;
        if (this.channelLoadedFromRelays.has(channelKey)) return;
        if (!this._pendingChannelLoadQueue) this._pendingChannelLoadQueue = [];
        if (this._pendingChannelLoadQueue.some(c => c.key === channelKey)) return;
        this._pendingChannelLoadQueue.push({ key: channelKey, type: channelType });

        const isCurrent = (channelKey === this.currentChannel || channelKey === this.currentGeohash);
        const delay = isCurrent ? 30 : 150;

        if (this._pendingChannelLoadTimer) clearTimeout(this._pendingChannelLoadTimer);
        this._pendingChannelLoadTimer = setTimeout(() => this._flushPendingChannelLoad(), delay);
    },

    _flushPendingChannelLoad() {
        if (this._pendingChannelLoadTimer) {
            clearTimeout(this._pendingChannelLoadTimer);
            this._pendingChannelLoadTimer = null;
        }
        // Rate-limited: defer so relays can clear their concurrent-sub counter; the queue keeps accumulating.
        if (this._isRateLimited('relay-pool')) {
            this._pendingChannelLoadTimer = setTimeout(() => this._flushPendingChannelLoad(), 5000);
            return;
        }
        const queue = this._pendingChannelLoadQueue || [];
        this._pendingChannelLoadQueue = [];
        if (queue.length === 0) return;
        if (queue.length === 1) {
            this.subscribeToChannelTargeted(queue[0].key, queue[0].type);
        } else {
            this.subscribeToChannelBatch(queue);
        }
    },

});
