// shop.js - Shop UI: styles, flair, cosmetics

const SHOP_STATUS_FRESH_MS = 30 * 60 * 1000;
const SHOP_STATUS_BATCH_MS = 2000;
const SHOP_STATUS_BATCH_MAX = 100;
const SHOP_STATUS_PROFILE_MS = 60 * 1000;
const SHOP_STATUS_RETRY_MS = 5000;
const SHOP_STATUS_RETRIES = 6;
const API_SOCKET_SKIP_ACTIONS = {
    'transfer-credits': 1, 'shop-transfer': 1, 'voucher-issue': 1, 'gift-create': 1,
    'panic-mark': 1, 'panic-clear': 1, 'switch-set': 1, 'switch-off': 1,
    'report-details': 1, 'account-purge': 1
};

Object.assign(NYM.prototype, {

    _apiWsUrl() {
        const host = this._getApiHost();
        return host ? `wss://${host}/api` : null;
    },

    // One persistent authenticated WebSocket for D1 storage ops avoids an HTTP request and auth event per call.
    _ensureApiSocket(open) {
        const K = open ? '_apiOpen' : '_api';
        const needAuth = !open && !!this.pubkey;
        const forPubkey = needAuth ? this.pubkey : null;
        const s = this[K + 'Sock'];
        const bound = s && (needAuth ? (s.authed && s.pubkey === forPubkey) : !s.authed);
        if (s && s.ws && s.ws.readyState === WebSocket.OPEN && bound) return Promise.resolve(s);
        if (this[K + 'SockPromise'] && this[K + 'SockPromiseFor'] === forPubkey) return this[K + 'SockPromise'];

        // After a failure, skip the socket for a cooldown so a broken endpoint doesn't delay every call.
        if (this[K + 'SockFailedUntil'] && Date.now() < this[K + 'SockFailedUntil']) {
            return Promise.reject(new Error('api socket cooling down'));
        }

        const url = this._apiWsUrl();
        if (!url) return Promise.reject(new Error('api socket unavailable'));

        this[K + 'SockPromiseFor'] = forPubkey;
        this[K + 'SockPromise'] = (async () => {
            // Logged-out sockets are unauthenticated and usable for public reads.
            const auth = needAuth ? await this._signBotAuth('api-ws', 'WS') : null;
            try { if (this[K + 'Sock'] && this[K + 'Sock'].ws) this[K + 'Sock'].ws.close(); } catch (_) { }
            this[K + 'Sock'] = null;
            return await new Promise((resolve, reject) => {
                let ws;
                try { ws = new WebSocket(url); } catch (e) { this[K + 'SockPromise'] = null; return reject(e); }
                const sock = { ws, authed: false, ready: false, pending: new Map(), nextId: 1, pubkey: forPubkey };
                let settled = false;
                const fail = (err) => {
                    for (const [, p] of sock.pending) { try { p.reject(err); } catch (_) { } }
                    sock.pending.clear();
                    if (this[K + 'Sock'] === sock) this[K + 'Sock'] = null;
                    // Cool down only on connect/auth failures, not a clean post-ready drop.
                    if (!sock.ready) this[K + 'SockFailedUntil'] = Date.now() + 5000;
                    if (!settled) {
                        settled = true;
                        if (this[K + 'SockPromiseFor'] === forPubkey) this[K + 'SockPromise'] = null;
                        reject(err);
                    }
                };
                const timer = setTimeout(() => { try { ws.close(); } catch (_) { } fail(new Error('api socket timeout')); }, 12000);
                const markReady = () => {
                    clearTimeout(timer);
                    sock.ready = true;
                    const wanted = open ? null : (this.pubkey || null);
                    if (sock.pubkey !== wanted) {
                        try { ws.close(); } catch (_) { }
                        if (this[K + 'SockPromiseFor'] === forPubkey) this[K + 'SockPromise'] = null;
                        settled = true;
                        reject(new Error('api socket identity changed'));
                        return;
                    }
                    this[K + 'Sock'] = sock;
                    this[K + 'SockPromise'] = null;
                    this[K + 'SockFailedUntil'] = 0;
                    settled = true;
                    resolve(sock);
                };

                ws.onopen = () => {
                    if (!auth) { markReady(); return; }
                    try { const f = JSON.stringify(['AUTH', auth]); this._trackApiData('auth', f.length, 0); ws.send(f); }
                    catch (e) { clearTimeout(timer); fail(e); }
                };
                ws.onmessage = (event) => {
                    const recvLen = typeof event.data === 'string' ? event.data.length : (event.data && event.data.byteLength) || 0;
                    let msg;
                    try { msg = JSON.parse(event.data); } catch (_) { this._trackApiData('other', 0, recvLen); return; }
                    if (!Array.isArray(msg)) { this._trackApiData('other', 0, recvLen); return; }
                    const t = msg[0];
                    if (t === 'AUTH_OK' || t === 'AUTH_ERR') this._trackApiData('auth', 0, recvLen);
                    else { const pa = sock.pending.get(msg[1]); this._trackApiData(pa ? pa.action : 'other', 0, recvLen); }
                    if (t === 'AUTH_OK') {
                        sock.authed = true;
                        markReady();
                        return;
                    }
                    if (t === 'AUTH_ERR') {
                        clearTimeout(timer);
                        try { ws.close(); } catch (_) { }
                        fail(new Error(msg[1] || 'Authentication failed'));
                        return;
                    }
                    const p = sock.pending.get(msg[1]);
                    if (!p) return;
                    if (t === 'RES') {
                        sock.pending.delete(msg[1]);
                        const status = msg[2], data = msg[3] || {};
                        if (p.raw) {
                            p.resolve({ status, data });
                        } else if (status >= 400 || (data && data.error)) {
                            try { p.reject(this._apiRequestError(status, data, null)); } catch (_) { }
                        } else {
                            p.resolve(data);
                        }
                    } else if (t === 'ITEM') {
                        if (p.items) p.items.push(msg[2]);
                    } else if (t === 'END') {
                        sock.pending.delete(msg[1]);
                        const hdrs = msg[3] || {};
                        p.resolve({
                            _wsItems: p.items || [],
                            headers: { get: (n) => { const v = hdrs[String(n).toLowerCase()]; return v === undefined ? null : v; } }
                        });
                    }
                };
                ws.onclose = () => { clearTimeout(timer); fail(new Error('api socket closed')); };
                ws.onerror = () => { clearTimeout(timer); fail(new Error('api socket error')); };
            });
        })();
        return this[K + 'SockPromise'];
    },

    _trackApiData(action, sent, recv) {
        if (!this.relayStats) return;
        if (!this.relayStats.apiActionStats) this.relayStats.apiActionStats = new Map();
        this.relayStats.apiBytesSent = (this.relayStats.apiBytesSent || 0) + (sent || 0);
        this.relayStats.apiBytesReceived = (this.relayStats.apiBytesReceived || 0) + (recv || 0);
        this.relayStats.bytesReceived = (this.relayStats.bytesReceived || 0) + (recv || 0);
        this.relayStats.bytesSent = (this.relayStats.bytesSent || 0) + (sent || 0);
        let s = this.relayStats.apiActionStats.get(action);
        if (!s) { s = { count: 0, bytesSent: 0, bytesReceived: 0 }; this.relayStats.apiActionStats.set(action, s); }
        if (sent) s.count++;
        s.bytesSent += sent || 0;
        s.bytesReceived += recv || 0;
    },

    // opts.stream collects ndjson items; opts.raw resolves { status, data } instead of rejecting.
    _apiSocketSend(action, extra, opts) {
        opts = opts || {};
        const sock = opts.open ? this._apiOpenSock : this._apiSock;
        if (!sock || !sock.ws || sock.ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('api socket not ready'));
        }
        const id = sock.nextId++;
        return new Promise((resolve, reject) => {
            const statsAction = opts.statsAction || action;
            const p = { resolve, reject, action: statsAction };
            if (opts.stream) p.items = [];
            if (opts.raw) p.raw = true;
            const timer = setTimeout(() => {
                if (sock.pending.delete(id)) reject(new Error('api request timeout'));
            }, opts.timeout || 45000);
            p.resolve = (v) => { clearTimeout(timer); resolve(v); };
            p.reject = (e) => { clearTimeout(timer); reject(e); };
            sock.pending.set(id, p);
            const frame = JSON.stringify(['REQ', id, action, extra || {}]);
            this._trackApiData(statsAction, frame.length, 0);
            try { sock.ws.send(frame); }
            catch (e) { sock.pending.delete(id); p.reject(e); }
        });
    },

    // WS-first, falling back to a signed HTTP POST to /api/bot; returns { status, data }.
    async _botMoneyRequest(action, extra, opts) {
        if ((action === 'pm' || action === 'pm-steer' || action === 'pm-answer')
            && typeof this.aiConsentAllowed === 'function' && !this.aiConsentAllowed('nymbot')) {
            const notice = window.NymAiConsentStrings ? window.NymAiConsentStrings.offNotice : 'Nothing was sent.';
            return { status: 403, data: { error: this._aiText ? this._aiText(notice) : notice } };
        }
        const apiHost = this._getApiHost();
        if (!apiHost) return { status: 0, data: {} };
        const anon = (opts && typeof opts.anon === 'boolean')
            ? opts.anon
            : (typeof this._botAnonAutoRoute === 'function' && this._botAnonAutoRoute(action));
        if (anon) {
            if (!this.botAnonReady() && !(opts && opts.anon === true && typeof this.botAnonIdentity === 'function' && this.botAnonIdentity())) {
                return { status: 503, data: { error: 'Anonymous Nymbot chat is not ready on this device yet.' } };
            }
            return this.botAnonRequest(action, extra, opts);
        }
        const as = (opts && opts.as) || null;
        if (this.pubkey && !as && !API_SOCKET_SKIP_ACTIONS[action]) {
            try {
                await this._ensureApiSocket();
                const res = await this._apiSocketSend(action, extra, { raw: true, timeout: opts && opts.timeout });
                if (!((action === 'create-invoice' || action === 'check-invoice' || action === 'claim-credits') && res && res.status >= 500)) return res;
            } catch (_) { /* fall back to HTTP */ }
        }
        const body = Object.assign({ action, pubkey: as ? as.pubkey : this.pubkey }, extra || {});
        body.auth = await this._signBotAuth(action, 'bot', await this._authPayloadHash(body), as);
        const resp = await this._edgeFetch(`https://${apiHost}/api/bot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: opts && opts.signal ? opts.signal : undefined
        });
        const data = await resp.json().catch(() => ({}));
        return { status: resp.status, data: data || {} };
    },

    _apiRequestError(status, data, headers) {
        const err = new Error((data && data.error) || `Request failed (${status})`);
        err.status = status;
        if (data && typeof data.code === 'string' && data.code) err.code = data.code;
        err.data = data && typeof data === 'object' ? data : {};
        let after = data && Number(data.retryAfter);
        const header = headers && typeof headers.get === 'function' ? headers.get('Retry-After') : null;
        if (header != null && header !== '') {
            const secs = Number(header);
            if (Number.isFinite(secs)) after = secs;
            else {
                const at = Date.parse(header);
                if (Number.isFinite(at)) after = Math.max(0, (at - Date.now()) / 1000);
            }
        }
        if (Number.isFinite(after) && after >= 0) err.retryAfterMs = Math.round(after * 1000);
        return err;
    },

    async _storageApiRequest(action, extra, withAuth = true) {
        const own = withAuth && typeof this.remotePanicStamp === 'function';
        const send = () => this._storageApiSend(action, own ? this.remotePanicStamp(action, extra) : extra, withAuth);
        try {
            return await send();
        } catch (e) {
            const again = e && e.code === 'deleted' && typeof this.remotePanicRefused === 'function' && await this.remotePanicRefused();
            if (!again) throw e;
            return send();
        }
    },

    async _storageApiSend(action, extra, withAuth) {
        const apiHost = this._getApiHost();
        if (!apiHost) throw new Error('Storage is unavailable on this host.');
        if ((this.pubkey || !withAuth) && !API_SOCKET_SKIP_ACTIONS[action]) {
            try {
                await this._ensureApiSocket(!withAuth);
                return await this._apiSocketSend(action, extra, { open: !withAuth });
            } catch (e) {
                if (e && (e.status === 429 || e.code === 'deleted')) throw e;
            }
        }
        const body = Object.assign({ action }, extra || {});
        if (withAuth) {
            if (!this.pubkey) throw new Error('Login required.');
            body.pubkey = this.pubkey;
            body.auth = await this._signBotAuth(action, 'storage', await this._authPayloadHash(body));
        }
        const resp = await this._edgeFetch(`https://${apiHost}/api/storage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || (data && data.error)) {
            throw this._apiRequestError(resp.status, data, resp.headers);
        }
        return data || {};
    },

    _shopApiRequest(action, extra, withAuth = true) {
        return this._storageApiRequest(action, extra, withAuth);
    },

    // Returns a fetch Response (HTTP fallback) or { _wsItems }; both are consumed by _readNdjsonStream.
    async _storageApiStream(action, extra, withAuth = true, opts) {
        const apiHost = this._getApiHost();
        if (!apiHost) throw new Error('Storage is unavailable on this host.');
        const noIdentity = !withAuth && !!(opts && opts.noIdentity);
        if (!noIdentity && (this.pubkey || !withAuth)) {
            for (let attempt = 0; ; attempt++) {
                try {
                    await this._ensureApiSocket(!withAuth);
                    return await this._apiSocketSend(action, extra, { stream: true, open: !withAuth, statsAction: opts && opts.statsAction });
                } catch (e) {
                    if (!e || e.status !== 429) break;
                    if (attempt) throw e;
                    await new Promise((r) => setTimeout(r, Math.min(e.retryAfterMs > 0 ? e.retryAfterMs : 5000, 15000)));
                }
            }
        }
        const body = Object.assign({ action }, extra || {});
        if (withAuth) {
            if (!this.pubkey) throw new Error('Login required.');
            body.pubkey = this.pubkey;
            body.auth = await this._signBotAuth(action, 'storage');
        }
        const init = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        };
        if (noIdentity) init.credentials = 'omit';
        const resp = await this._edgeFetch(`https://${apiHost}/api/storage`, init);
        const ct = resp.headers.get('Content-Type') || '';
        if (!resp.ok || ct.indexOf('application/x-ndjson') < 0) {
            let msg = `Request failed (${resp.status})`;
            try { const j = await resp.json(); if (j && j.error) msg = j.error; } catch (_) { }
            throw new Error(msg);
        }
        return resp;
    },

    async _readNdjsonStream(resp, onItem) {
        if (resp && resp._wsItems) {
            for (const it of resp._wsItems) {
                try { if (onItem(it) === false) return; } catch (_) { }
            }
            return;
        }
        if (!resp || !resp.body) return;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let stop = false;
        const handle = (line) => {
            if (!line || stop) return;
            try { if (onItem(JSON.parse(line)) === false) stop = true; } catch (_) { }
        };
        while (!stop) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let nl;
            while (!stop && (nl = buf.indexOf('\n')) >= 0) {
                handle(buf.slice(0, nl));
                buf = buf.slice(nl + 1);
            }
        }
        if (stop) { try { await reader.cancel(); } catch (_) { } return; }
        buf += decoder.decode();
        if (buf) handle(buf);
    },

    _SHOP_ACTIVE_KEY: 'nym_shop_active_cache',
    _SHOP_ACTIVE_MAX_AGE: 24 * 60 * 60 * 1000,
    _SHOP_ACTIVE_MAX: 400,
    _SHOP_ACTIVE_BYTES: 200000,
    _SHOP_ACTIVE_DELAY: 2000,

    _shopActiveMem() {
        if (this._shopActive) return this._shopActive;
        const mem = new Map();
        this._shopActive = mem;
        let raw = null;
        try { raw = localStorage.getItem(this._SHOP_ACTIVE_KEY); } catch (e) { raw = null; }
        if (!raw) return mem;
        let cache = null;
        try { cache = JSON.parse(raw); } catch (e) { cache = null; }
        const now = Date.now();
        const rows = [];
        if (cache && typeof cache === 'object') {
            for (const [pubkey, entry] of Object.entries(cache)) {
                if (entry && entry.items && Object.prototype.hasOwnProperty.call(entry.items, 'ring') && typeof entry.ts === 'number' && now - entry.ts < this._SHOP_ACTIVE_MAX_AGE && now - entry.ts >= -60000) rows.push([pubkey, entry]);
            }
        }
        rows.sort((a, b) => a[1].ts - b[1].ts);
        for (const [pubkey, entry] of rows.slice(-this._SHOP_ACTIVE_MAX)) mem.set(pubkey, entry);
        const text = this._shopActiveText();
        if (text !== raw) this._shopActiveWrite(text);
        return mem;
    },

    _shopActiveText() {
        const mem = this._shopActive;
        const now = Date.now();
        for (const [pubkey, entry] of mem) {
            if (now - entry.ts >= this._SHOP_ACTIVE_MAX_AGE) mem.delete(pubkey);
            else break;
        }
        while (mem.size > this._SHOP_ACTIVE_MAX) mem.delete(mem.keys().next().value);
        const parts = [];
        let size = 2;
        const list = [...mem].reverse();
        for (const [pubkey, entry] of list) {
            const part = JSON.stringify(pubkey) + ':' + JSON.stringify(entry);
            if (size + part.length + 1 > this._SHOP_ACTIVE_BYTES) break;
            size += part.length + 1;
            parts.push(part);
        }
        for (const [pubkey] of list.slice(parts.length)) mem.delete(pubkey);
        return '{' + parts.reverse().join(',') + '}';
    },

    _shopActiveWrite(text) {
        try {
            if (text === '{}') localStorage.removeItem(this._SHOP_ACTIVE_KEY);
            else localStorage.setItem(this._SHOP_ACTIVE_KEY, text);
        } catch (e) {}
    },

    _shopActiveSchedule() {
        if (this._shopActiveTimer) return;
        this._shopActiveTimer = setTimeout(() => {
            this._shopActiveTimer = null;
            if (this._panicking || this._deletingAccount) return;
            if (this._shopActive) this._shopActiveWrite(this._shopActiveText());
        }, this._SHOP_ACTIVE_DELAY);
    },

    loadShopActiveCache() {
        const mem = this._shopActiveMem();
        for (const [pubkey, entry] of mem) {
            this.otherUsersShopItems.set(pubkey, entry.items);
            this.shopItemsCache.set(pubkey, {
                items: entry.items,
                timestamp: entry.ts,
                updatedAt: entry.updatedAt || 0
            });
        }
    },

    cacheShopActiveItems(pubkey, items, updatedAt = 0) {
        const now = Date.now();
        const mem = this._shopActiveMem();
        mem.delete(pubkey);
        mem.set(pubkey, { items, ts: now, updatedAt });
        if (mem.size > this._SHOP_ACTIVE_MAX) mem.delete(mem.keys().next().value);
        this.shopItemsCache.set(pubkey, { items, timestamp: now, updatedAt });
        this._shopActiveSchedule();
    },

    invalidateShopCache(pubkey) {
        if (!pubkey || pubkey === this.pubkey || !/^[0-9a-f]{64}$/.test(pubkey) || this._shopLookupBarred(pubkey)) return;
        if (this.shopItemsCache) this.shopItemsCache.delete(pubkey);
        if (this._shopStatusInFlight) this._shopStatusInFlight.delete(pubkey);
        if (this._shopStatusMissAt) this._shopStatusMissAt.delete(pubkey);
        if (!this._shopStatusForceFresh) this._shopStatusForceFresh = new Set();
        this._shopStatusForceFresh.add(pubkey);
        if (this._shopActiveMem().delete(pubkey)) this._shopActiveSchedule();
        this._queueShopStatusFetch(pubkey);
    },

    _cacheShopRecord() {
        if (!this._shopRecordLoaded) return;
        try {
            const owned = {};
            this.userPurchases.forEach((p, id) => {
                owned[id] = {
                    at: (p.timestamp || 0) * 1000,
                    amountSats: p.amount || 0,
                    code: p.code || null,
                    gift: !!p.gift,
                    edition: p.edition || null,
                    editionMax: p.editionMax || 0
                };
            });
            localStorage.setItem('nym_shop_record', JSON.stringify({
                owned,
                active: {
                    style: this.activeMessageStyle || null,
                    ring: this.activeAvatarRing || null,
                    flair: Array.from(this.activeFlairs || []),
                    cosmetics: Array.from(this.activeCosmetics || []),
                    supporter: this.supporterBadgeActive !== false
                },
                ts: Date.now()
            }));
        } catch (e) {}
    },

    _restoreShopRecordFromCache() {
        try {
            const raw = localStorage.getItem('nym_shop_record');
            if (!raw) return;
            const cache = JSON.parse(raw);
            if (cache && typeof cache === 'object' && cache.owned && typeof cache.owned === 'object') this._applyOwnShopRecord(cache);
        } catch (e) {}
    },

    async loadShopFromServer() {
        if (!this.pubkey) return;
        const pubkey = this.pubkey;
        const gen = this._shopRecordGen || 0;
        this._shopRecordFailed = false;
        let data = null;
        try {
            data = await this._shopApiRequest('shop-get', {});
        } catch (e) {}
        if (this.pubkey !== pubkey || (this._shopRecordGen || 0) !== gen) return;
        if (data && data.owned && typeof data.owned === 'object') {
            this._applyOwnShopRecord(data);
            return;
        }
        this._shopRecordFailed = true;
        this._rerenderOpenShop();
    },

    retryShopRecord() {
        this._shopRecordFailed = false;
        this._rerenderOpenShop();
        this.loadShopFromServer();
    },

    _rerenderOpenShop() {
        const modal = document.getElementById('shopModal');
        if (modal && modal.classList.contains('active') && this.activeShopTab) {
            this.switchShopTab(this.activeShopTab);
        }
    },

    _shopRecordPendingHtml() {
        const t = (s) => this.escapeHtml(typeof this.uiText === 'function' ? this.uiText(s) : s);
        if (this._shopRecordFailed) {
            return `
<div class="shop-loading">
    <div class="shop-loading-text">${t("Couldn't load your purchases.")}</div>
    <button class="shop-buy-btn" type="button" data-action="retryShopRecord">${t('Retry')}</button>
</div>
`;
        }
        return `
<div class="shop-loading">
    <div class="shop-loading-spinner"></div>
    <div class="shop-loading-text">${t('Loading your purchases…')}</div>
</div>
`;
    },

    applyCachedShopItemsToNewIdentity() {
        if (!this.pubkey) return;
        // Purchases are bound to a pubkey server-side.
        this.userPurchases.clear();
        this._shopRecordLoaded = false;
        this._shopRecordFailed = false;
        this._shopRecordGen = (this._shopRecordGen || 0) + 1;
        this.activeMessageStyle = null;
        this.localActiveStyle = null;
        this.activeAvatarRing = null;
        this.activeFlairs = new Set();
        this.activeCosmetics = new Set();
        this.supporterBadgeActive = true;
        this.loadShopFromServer();
    },

    _applyOwnShopRecord(data) {
        if (!data || typeof data !== 'object') return;
        if (data.owned && typeof data.owned === 'object') {
            this._shopRecordLoaded = true;
            this._shopRecordFailed = false;
            this._shopRecordGen = (this._shopRecordGen || 0) + 1;
            this.userPurchases.clear();
            Object.entries(data.owned).forEach(([id, info]) => {
                info = info || {};
                this.userPurchases.set(id, {
                    itemId: id,
                    timestamp: Math.floor((info.at || Date.now()) / 1000),
                    amount: info.amountSats || 0,
                    code: info.code || null,
                    gift: !!info.gift,
                    edition: info.edition || null,
                    editionMax: info.editionMax || 0
                });
            });
        }
        if (data.active && typeof data.active === 'object') {
            this.activeMessageStyle = data.active.style || null;
            this.localActiveStyle = this.activeMessageStyle;
            this.activeAvatarRing = this._ringIdOf(data.active.ring);
            const flairArr = Array.isArray(data.active.flair) ? data.active.flair : [];
            this.activeFlairs = new Set(flairArr.length ? [flairArr[flairArr.length - 1]] : []);
            this.activeCosmetics = new Set(Array.isArray(data.active.cosmetics) ? data.active.cosmetics : []);
            this.supporterBadgeActive = !!data.active.supporter;
        }
        this._cacheShopRecord();
        this.applyShopStylesToOwnMessages();
        this._rerenderOpenShop();
    },

    _buildActiveItemsPayload() {
        return {
            style: this.activeMessageStyle || null,
            ring: this.activeAvatarRing || null,
            flair: Array.from(this.activeFlairs || []),
            cosmetics: Array.from(this.activeCosmetics || []),
            supporter: this.userPurchases.has('supporter-badge') && this.supporterBadgeActive !== false
        };
    },

    async publishActiveShopItems() {
        if (!this._shopRecordLoaded) return;
        this._cacheShopRecord();
        if (!this.pubkey) return;
        try {
            await this._shopApiRequest('shop-set-active', { active: this._buildActiveItemsPayload() });
            this.publishShopUpdate();
        } catch (e) {}
    },

    // Skips anyone with a fresh cache entry so we don't repeatedly hit the worker.
    _queueShopStatusFetch(pubkey) {
        if (!pubkey || pubkey === this.pubkey || !/^[0-9a-f]{64}$/.test(pubkey)) return;
        const now = Date.now();
        const cached = this.shopItemsCache.get(pubkey);
        if (cached && (now - cached.timestamp) < SHOP_STATUS_FRESH_MS) return;
        const missAt = this._shopStatusMissAt ? this._shopStatusMissAt.get(pubkey) || 0 : 0;
        if (missAt && now - missAt < SHOP_STATUS_FRESH_MS) return;
        if (this._shopStatusInFlight && this._shopStatusInFlight.has(pubkey)) return;
        if (!this._shopStatusQueue) this._shopStatusQueue = new Set();
        if (!this._shopStatusQueue.has(pubkey)) {
            if (this._shopLookupBarred(pubkey)) return;
            this._shopStatusQueue.add(pubkey);
        }
        if (this._shopStatusTimer) return;
        this._shopStatusTimer = setTimeout(() => this._flushShopStatusQueue(), SHOP_STATUS_BATCH_MS);
    },

    refreshShopStatusForProfile(pubkey) {
        if (!pubkey || pubkey === this.pubkey || !/^[0-9a-f]{64}$/.test(pubkey) || this._shopLookupBarred(pubkey)) return;
        if (this._shopStatusInFlight && this._shopStatusInFlight.has(pubkey)) return;
        if (this._shopStatusForceFresh && this._shopStatusForceFresh.has(pubkey)) return;
        const at = this._shopStatusAskedAt ? this._shopStatusAskedAt.get(pubkey) || 0 : 0;
        if (Date.now() - at < SHOP_STATUS_PROFILE_MS) return;
        if (!this._shopStatusForceFresh) this._shopStatusForceFresh = new Set();
        this._shopStatusForceFresh.add(pubkey);
        if (!this._shopStatusQueue) this._shopStatusQueue = new Set();
        this._shopStatusQueue.add(pubkey);
        if (this._shopStatusTimer) clearTimeout(this._shopStatusTimer);
        this._shopStatusTimer = setTimeout(() => this._flushShopStatusQueue(), 0);
    },

    _shopLookupBarred(pubkey) {
        if (typeof this._ownOtherKey === 'function' && this._ownOtherKey(pubkey)) return true;
        return typeof this.isBotAnonPubkey === 'function' && this.isBotAnonPubkey(pubkey);
    },

    async _flushShopStatusQueue() {
        this._shopStatusTimer = null;
        const waiting = Array.from(this._shopStatusQueue || []).filter((pk) => !this._shopLookupBarred(pk));
        const first = this._shopStatusForceFresh || new Set();
        waiting.sort((a, b) => first.has(b) - first.has(a));
        const pubkeys = waiting.slice(0, SHOP_STATUS_BATCH_MAX);
        this._shopStatusQueue = new Set(waiting.slice(SHOP_STATUS_BATCH_MAX));
        if (!pubkeys.length) return;
        let ok = false;
        if (!this._shopStatusInFlight) this._shopStatusInFlight = new Set();
        pubkeys.forEach(pk => this._shopStatusInFlight.add(pk));
        let fresh = [];
        if (this._shopStatusForceFresh && this._shopStatusForceFresh.size) {
            fresh = pubkeys.filter(pk => this._shopStatusForceFresh.delete(pk));
        }
        try {
            const data = await this._shopApiRequest('shop-status', fresh.length ? { pubkeys, fresh } : { pubkeys }, false);
            if (!data || !data.statuses) throw new Error('no statuses');
            const statuses = data.statuses;
            ok = true;
            if (!this._shopStatusMissAt) this._shopStatusMissAt = new Map();
            const at = Date.now();
            if (!this._shopStatusAskedAt || this._shopStatusAskedAt.size > 5000) this._shopStatusAskedAt = new Map();
            for (const pk of pubkeys) this._shopStatusAskedAt.set(pk, at);
            for (const pk of pubkeys) {
                if (Object.prototype.hasOwnProperty.call(statuses, pk)) this._shopStatusMissAt.delete(pk);
                else this._shopStatusMissAt.set(pk, at);
            }
            if (this._shopStatusMissAt.size > 5000) this._shopStatusMissAt = new Map(Array.from(this._shopStatusMissAt).slice(-2500));
            Object.entries(statuses).forEach(([pk, st]) => {
                const active = (st && st.active) || {};
                const items = {
                    style: active.style || null,
                    ring: this._ringIdOf(active.ring),
                    flair: Array.isArray(active.flair) ? active.flair : [],
                    cosmetics: Array.isArray(active.cosmetics) ? active.cosmetics : [],
                    supporter: !!active.supporter,
                    editions: (active.editions && typeof active.editions === 'object') ? active.editions : {}
                };
                const prev = this.shopItemsCache.get(pk);
                const updatedAt = (st && st.updatedAt) || 0;
                if (prev && prev.updatedAt === updatedAt && prev.items && Object.prototype.hasOwnProperty.call(prev.items, 'ring')) {
                    this.cacheShopActiveItems(pk, prev.items, updatedAt);
                    return;
                }
                this.otherUsersShopItems.set(pk, items);
                this.cacheShopActiveItems(pk, items, updatedAt);
                this.applyShopStylesToUserMessages(pk, items);
            });
        } catch (e) {}
        finally {
            pubkeys.forEach(pk => this._shopStatusInFlight.delete(pk));
            this._shopStatusFails = ok ? 0 : (this._shopStatusFails || 0) + 1;
            let wait = SHOP_STATUS_BATCH_MS;
            if (this._shopStatusFails > SHOP_STATUS_RETRIES) this._shopStatusFails = 0;
            else if (!ok) {
                pubkeys.forEach(pk => this._shopStatusQueue.add(pk));
                fresh.forEach(pk => this._shopStatusForceFresh.add(pk));
                wait = Math.min(SHOP_STATUS_RETRY_MS * 2 ** (this._shopStatusFails - 1), 60000);
                if (this._shopStatusTimer) { clearTimeout(this._shopStatusTimer); this._shopStatusTimer = null; }
            }
            if (this._shopStatusQueue.size && !this._shopStatusTimer) this._shopStatusTimer = setTimeout(() => this._flushShopStatusQueue(), wait);
        }
    },

    _applyShopClassesToMessage(msg, style, cosmetics, supporter) {
        [...msg.classList].forEach(cls => {
            if (cls.startsWith('style-') || cls.startsWith('cosmetic-') || cls === 'supporter-style') {
                msg.classList.remove(cls);
            }
        });
        if (style) msg.classList.add(style);
        if (supporter) msg.classList.add('supporter-style');
        (cosmetics || []).forEach(c => {
            if (c === 'cosmetic-redacted') {
                const auth = msg.querySelector('.message-author');
                if (auth) auth.classList.add('cosmetic-redacted');
                const contentEl = msg.querySelector('.message-content');
                if (contentEl && !contentEl.classList.contains('cosmetic-redacted-message')) {
                    setTimeout(() => this._blankRedactedContent(msg, contentEl), 10000);
                }
            } else if (c) {
                msg.classList.add(c);
            }
        });
    },

    _applyFlairBadgesToMessage(msg, flairIds, supporter, editions) {
        const authorEl = msg.querySelector('.message-author');
        if (!authorEl) return;
        authorEl.querySelectorAll('.flair-badge').forEach(el => el.remove());
        authorEl.classList.remove('has-genesis-flair');
        const suffix = authorEl.querySelector('.nym-suffix');
        let anchor = authorEl.querySelector('.nym-sq') || suffix;
        editions = editions || {};
        (flairIds || []).forEach(id => {
            const flairItem = this.getShopItemById(id);
            if (!flairItem) return;
            const span = document.createElement('span');
            span.className = `flair-badge ${id}`;
            span.innerHTML = this._flairIconHtml(id, editions[id]);
            if (anchor) { anchor.after(span); anchor = span; }
            if (id === 'flair-genesis') authorEl.classList.add('has-genesis-flair');
        });
        const existingSupporter = authorEl.querySelector('.supporter-badge');
        if (existingSupporter) existingSupporter.remove();
        if (supporter) {
            const holder = document.createElement('span');
            holder.innerHTML = this._supporterBadgeMarkup();
            const badge = holder.firstElementChild;
            const clickable = authorEl.querySelector('.author-clickable');
            if (clickable) {
                const friendBadge = clickable.querySelector('.friend-badge');
                if (friendBadge) clickable.insertBefore(badge, friendBadge);
                else clickable.appendChild(badge);
            } else {
                authorEl.insertBefore(badge, authorEl.lastChild);
            }
        }
        // A re-render race could otherwise stack two checkmarks.
        this._dedupeAuthorBadges(authorEl);
    },

    _dedupeAuthorBadges(authorEl) {
        if (!authorEl) return;
        ['.verified-badge', '.supporter-badge', '.friend-badge'].forEach(sel => {
            const found = authorEl.querySelectorAll(sel);
            for (let i = 1; i < found.length; i++) found[i].remove();
        });
    },

    applyShopStylesToUserMessages(pubkey, items) {
        if (!pubkey || !items) return;
        const messages = document.querySelectorAll(`.message[data-pubkey="${pubkey}"]`);
        messages.forEach(msg => {
            this._applyShopClassesToMessage(msg, items.style, items.cosmetics, items.supporter);
            this._applyFlairBadgesToMessage(msg, items.flair, items.supporter, items.editions);
        });
        if (this.inPMMode && !this.currentGroup && this.currentPM === pubkey && typeof this._renderPMHeaderForPubkey === 'function') {
            this._renderPMHeaderForPubkey(pubkey);
        }
        if (typeof this.updateRenderedProfileCard === 'function') this.updateRenderedProfileCard(pubkey);
        this._queueRingPatch(pubkey);
    },

    applyShopStylesToOwnMessages() {
        if (!this.pubkey) return;
        const supporterActive = this.userPurchases.has('supporter-badge') && this.supporterBadgeActive !== false;
        const cosmetics = Array.from(this.activeCosmetics || []);
        const flairs = Array.from(this.activeFlairs || []);
        const editions = this._ownEditions();
        document.querySelectorAll(`.message[data-pubkey="${this.pubkey}"]`).forEach(msg => {
            this._applyShopClassesToMessage(msg, this.activeMessageStyle, cosmetics, supporterActive);
            this._applyFlairBadgesToMessage(msg, flairs, supporterActive, editions);
        });
        this._queueRingPatch(this.pubkey);
    },

    activateCosmetic(itemId) {
        const item = this.getShopItemById(itemId);
        if (!item || item.type !== 'cosmetic') return;
        if (!this.userPurchases.has(itemId)) return;

        if (this.activeCosmetics.has(itemId)) {
            this.activeCosmetics.delete(itemId);
            this.displaySystemMessage(this.uiText(`Deactivated {name}`, { name: item.name }));
        } else {
            this.activeCosmetics.add(itemId);
            this.displaySystemMessage(this.uiText(`Activated {name}`, { name: item.name }));
        }
        this.publishActiveShopItems();
        this.applyShopStylesToOwnMessages();

        if (document.getElementById('shopModal').classList.contains('active') &&
            this.activeShopTab === 'inventory') {
            this.renderInventoryTab(document.getElementById('shopBody'));
        }
    },

    activateMessageStyle(styleId) {
        if (!this.userPurchases.has(styleId)) return;
        if (this.activeMessageStyle === styleId) {
            this.activeMessageStyle = null;
            this.localActiveStyle = null;
            this.displaySystemMessage(this.uiText(`Deactivated {name}`, { name: this.getShopItemById(styleId).name }));
        } else {
            this.activeMessageStyle = styleId;
            this.localActiveStyle = styleId;
            this.displaySystemMessage(this.uiText(`Activated {name}`, { name: this.getShopItemById(styleId).name }));
        }
        this.publishActiveShopItems();
        this.renderInventoryTab(document.getElementById('shopBody'));
        this.applyShopStylesToOwnMessages();
    },

    activateFlair(flairId) {
        if (!this.userPurchases.has(flairId)) return;
        const item = this.getShopItemById(flairId);
        if (!this.activeFlairs) this.activeFlairs = new Set();
        if (this.activeFlairs.has(flairId)) {
            this.activeFlairs.delete(flairId);
            this.displaySystemMessage(this.uiText(`Deactivated {name}`, { name: item.name }));
        } else {
            this.activeFlairs.clear();
            this.activeFlairs.add(flairId);
            this.displaySystemMessage(this.uiText(`Activated {name}`, { name: item.name }));
        }
        this.publishActiveShopItems();
        this.renderInventoryTab(document.getElementById('shopBody'));
        this.applyShopStylesToOwnMessages();
    },

    activateAvatarRing(ringId) {
        if (!this.userPurchases.has(ringId)) return;
        const item = this.getShopItemById(ringId);
        if (!item || item.type !== 'avatar-ring') return;
        if (this.activeAvatarRing === ringId) {
            this.activeAvatarRing = null;
            this.displaySystemMessage(this.uiText(`Deactivated {name}`, { name: item.name }));
        } else {
            this.activeAvatarRing = ringId;
            this.displaySystemMessage(this.uiText(`Activated {name}`, { name: item.name }));
        }
        this.publishActiveShopItems();
        this._rerenderOpenShop();
        this.applyShopStylesToOwnMessages();
    },

    activateSupporter() {
        if (!this.userPurchases.has('supporter-badge')) return;
        if (this.supporterBadgeActive !== false) {
            this.supporterBadgeActive = false;
            this.displaySystemMessage('Deactivated Nymchat Supporter badge');
        } else {
            this.supporterBadgeActive = true;
            this.displaySystemMessage('Activated Nymchat Supporter badge');
        }
        this.publishActiveShopItems();
        this.renderInventoryTab(document.getElementById('shopBody'));
        this.applyShopStylesToOwnMessages();
    },

    getActiveMessageStyle() {
        return this.activeMessageStyle ? this.getShopItemById(this.activeMessageStyle) : null;
    },

    getActiveAvatarRing() {
        const item = this.activeAvatarRing ? this.getShopItemById(this.activeAvatarRing) : null;
        return item && item.type === 'avatar-ring' ? item : null;
    },

    getActiveFlairs() {
        return Array.from(this.activeFlairs || [])
            .map(id => this.getShopItemById(id))
            .filter(Boolean);
    },

    async openShop(tab) {
        const modal = document.getElementById('shopModal');
        modal.classList.add('active');

        const shopBody = document.getElementById('shopBody');
        shopBody.innerHTML = `
<div class="shop-loading">
    <div class="shop-loading-spinner"></div>
    <div class="shop-loading-text">Loading shop items...</div>
</div>
`;

        this.loadShopFromServer();
        this.switchShopTab(typeof tab === 'string' && tab ? tab : 'styles');
    },

    closeShop() {
        document.getElementById('shopModal').classList.remove('active');
    },

    switchShopTab(tab, event) {
        this.activeShopTab = tab;

        document.querySelectorAll('.shop-tab').forEach(btn => btn.classList.remove('active'));
        const recovery = document.querySelector('#shopModal .shop-recovery');
        if (recovery) recovery.classList.toggle('nm-hidden', tab !== 'inventory');
        const btn = document.querySelector(`.shop-tab[data-shop-tab="${tab}"]`);
        if (btn) btn.classList.add('active');
        const activeTab = document.querySelector('.shop-tab.active');
        if (activeTab && typeof activeTab.scrollIntoView === 'function') activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });

        const shopBody = document.getElementById('shopBody');
        if (!this._shopRecordLoaded) {
            shopBody.innerHTML = this._shopRecordPendingHtml();
            return;
        }
        switch (tab) {
            case 'styles': this.renderStylesTab(shopBody); break;
            case 'flair': this.renderFlairTab(shopBody); break;
            case 'rings': this.renderRingsTab(shopBody); break;
            case 'special': this.renderSpecialTab(shopBody); break;
            case 'limited': this.renderLimitedTab(shopBody); break;
            case 'inventory': this.renderInventoryTab(shopBody); break;
        }
    },

    _shopSats(n) {
        return String(n).replace(/\B(?=(\d{3})+$)/g, ',');
    },

    _shopItemActionsHtml(item, isPurchased) {
        if (isPurchased) return '';
        return `
        <div class="shop-item-price">
            <span class="shop-price-amount">⚡ ${this._shopSats(item.price)} sats</span>
            <div class="shop-item-buttons">
                <button class="shop-buy-btn" data-action="purchaseItem" data-item-id="${item.id}">BUY</button>
                <button class="shop-buy-btn shop-gift-btn" data-action="promptGiftShopItem" data-item-id="${item.id}">GIFT</button>
            </div>
        </div>`;
    },

    // Keeps GIFT available so an owned item can still be bought as a gift.
    _shopItemOwnedHtml(item, allowGift) {
        return `
        <div class="shop-item-price">
            <span class="shop-price-amount">⚡ ${this._shopSats(item.price)} sats</span>
            ${allowGift ? `<button class="shop-buy-btn shop-gift-btn" data-action="promptGiftShopItem" data-item-id="${item.id}">GIFT</button>` : ''}
        </div>`;
    },

    _shopStyleDemo(item) {
        return `<div class="shop-msg-demo"><div class="message ${item.id}"><div class="message-content"><span>${this.escapeHtml(this.uiText('Preview message'))}</span></div></div></div>`;
    },

    renderStylesTab(container) {
        let html = '<div class="shop-category-title">Message Styles</div>';
        html += '<div class="shop-items">';
        this.shopItems.styles.forEach(item => {
            const isPurchased = this.userPurchases.has(item.id);
            html += `
    <div class="shop-item ${isPurchased ? 'purchased' : ''} ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${item.icon}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        ${this._shopStyleDemo(item)}
        ${isPurchased ? this._shopItemOwnedHtml(item, true) : this._shopItemActionsHtml(item, false)}
    </div>
`;
        });
        html += '</div>';
        container.innerHTML = html;
    },

    renderFlairTab(container) {
        let html = '<div class="shop-category-title">Nickname Flair</div>';
        html += '<div class="shop-items">';
        this.shopItems.flair.forEach(item => {
            const isPurchased = this.userPurchases.has(item.id);
            html += `
    <div class="shop-item ${isPurchased ? 'purchased' : ''} ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${item.icon}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        <div class="shop-item-preview">
            <span>Your_Nick <span class="flair-badge ${item.id}">${item.icon}</span></span>
        </div>
        ${isPurchased ? this._shopItemOwnedHtml(item, true) : this._shopItemActionsHtml(item, false)}
    </div>
`;
        });
        html += '</div>';
        container.innerHTML = html;
    },

    _RING_SURFACES: '.message-author .avatar-message, .me-message > .avatar-message, .message-group-avatar img.avatar-bubble, .user-item .avatar-user-list, .pm-item > .avatar-pm, .sb-frow > .avatar-pm, .nm-mention .avatar-message, .quote-author .avatar-message, .quote-preview-author .avatar-message, .input-mention .avatar-message, .typing-indicator-avatars img, .group-reader-avatar, .group-info-member .avatar-message, .group-ctx-member-avatar, .autocomplete-item .avatar-message, .notification-item-header > .avatar-message, .cv-col-icon .avatar-pm, .cv-tab-icon .avatar-pm, .pm-header-avatar .avatar-message, .uh-avatar img, .call-title-avatar, .call-mention-item .avatar-message, .call-tile-avatar',

    _shopRingSlug(item) {
        return item && item.type === 'avatar-ring' && typeof item.id === 'string' && item.id.startsWith('ring-') ? item.id.slice(5) : '';
    },

    _shopItemIconHtml(item) {
        if (!item) return '';
        const slug = this._shopRingSlug(item);
        if (slug) return `<span class="shop-ring-icon shop-ring-sample-tiny shop-ring shop-ring-${slug}" aria-hidden="true"></span>`;
        return item.icon || '';
    },

    _shopRingPreview(item) {
        const slug = this._shopRingSlug(item);
        if (!slug) return '';
        const src = this.escapeHtml(this.getAvatarUrl(this.pubkey));
        const ring = `shop-ring shop-ring-${slug}`;
        return `<div class="shop-item-preview shop-ring-preview"><img class="shop-ring-sample-profile ${ring}" src="${src}" alt="" decoding="async"><img class="shop-ring-sample-row ${ring}" src="${src}" alt="" decoding="async"><img class="shop-ring-sample-tiny ${ring}" src="${src}" alt="" decoding="async"></div>`;
    },

    renderRingsTab(container) {
        let html = '<div class="shop-category-title">Avatar Rings</div>';
        html += '<div class="shop-items">';
        (this.shopItems.rings || []).forEach(item => {
            const isPurchased = this.userPurchases.has(item.id);
            html += `
    <div class="shop-item ${isPurchased ? 'purchased' : ''} ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${this._shopItemIconHtml(item)}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        ${this._shopRingPreview(item)}
        ${isPurchased ? this._shopItemOwnedHtml(item, true) : this._shopItemActionsHtml(item, false)}
    </div>
`;
        });
        html += '</div>';
        container.innerHTML = html;
    },

    _legendaryRibbon(item) {
        return item && item.tier === 'legendary' ? '<div class="shop-legendary-ribbon">LEGENDARY</div>' : '';
    },

    // Reuses the real cosmetic classes, so it reflects the user's current bubble mode.
    _shopCosmeticDemo(item) {
        const text = this.escapeHtml(this.uiText('Preview message'));
        if (item.id === 'cosmetic-redacted') {
            return `<div class="shop-msg-demo"><div class="message"><div class="message-content cosmetic-redacted-message">${text}</div></div></div>`;
        }
        if (item.type === 'supporter') {
            const badge = this._supporterBadgeMarkup();
            return `<div class="shop-item-preview"><span><strong>Your_Nick</strong> ${badge}</span></div><div class="shop-msg-demo"><div class="message supporter-style"><div class="message-content">${text}</div></div></div>`;
        }
        const cls = item.cssClass || '';
        return `<div class="shop-msg-demo"><div class="message ${cls}"><div class="message-content">${text}</div></div></div>`;
    },

    renderSpecialTab(container) {
        let html = '<div class="shop-category-title">Special Items</div>';
        html += '<div class="shop-items">';
        this.shopItems.special.forEach(item => {
            const isPurchased = this.userPurchases.has(item.id);
            const legend = item.tier === 'legendary';
            html += `
    <div class="shop-item ${isPurchased ? 'purchased' : ''} ${legend ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${item.icon}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        ${this._shopCosmeticDemo(item)}
        ${isPurchased ? this._shopItemOwnedHtml(item, true) : this._shopItemActionsHtml(item, false)}
    </div>
`;
        });
        html += '</div>';
        container.innerHTML = html;
    },

    // state is one of: available | soon | ended | soldout.
    _shopItemAvailability(item, supply) {
        const now = Date.now();
        if (typeof item.startsAt === 'number' && now < item.startsAt) {
            return { state: 'soon', label: 'Starts ' + new Date(item.startsAt).toLocaleDateString() };
        }
        if (typeof item.endsAt === 'number' && now > item.endsAt) {
            return { state: 'ended', label: 'Drop ended' };
        }
        if (item.maxSupply) {
            const s = supply && supply[item.id];
            if (s && typeof s.remaining === 'number') {
                if (s.remaining <= 0) return { state: 'soldout', label: 'Sold out' };
                return { state: 'available', label: `${s.remaining} / ${item.maxSupply} left` };
            }
            return { state: 'available', label: `Limited · ${item.maxSupply}` };
        }
        return { state: 'available', label: '' };
    },

    async fetchShopSupply(itemIds) {
        try {
            const data = await this._shopApiRequest('shop-supply', { itemIds }, false);
            this._shopSupply = Object.assign(this._shopSupply || {}, data.supply || {});
        } catch (e) {}
        return this._shopSupply || {};
    },

    _maybeFetchSupply() {
        const ids = (this.shopItems.limited || []).filter(i => i.maxSupply).map(i => i.id);
        if (!ids.length || this._shopSupplyFetching) return;
        if (this._shopSupplyTs && Date.now() - this._shopSupplyTs < 30000) return;
        this._shopSupplyFetching = true;
        this.fetchShopSupply(ids).then(() => {
            this._shopSupplyTs = Date.now();
            this._shopSupplyFetching = false;
            if (this.activeShopTab === 'limited') {
                const body = document.getElementById('shopBody');
                if (body) this.renderLimitedTab(body);
            }
        }).catch(() => { this._shopSupplyFetching = false; });
    },

    _renderLimitedCard(item, supply) {
        const isPurchased = this.userPurchases.has(item.id);
        const avail = this._shopItemAvailability(item, supply);
        const supplyBadge = avail.label
            ? `<div class="shop-supply-badge shop-supply-${avail.state}">${avail.label}</div>` : '';
        let preview = '';
        if (item.type === 'nickname-flair') {
            const sampleEdition = item.id === 'flair-genesis' ? 69 : null;
            preview = `<div class="shop-item-preview"><span><strong>Your_Nick</strong> <span class="flair-badge ${item.id}">${this._flairIconHtml(item.id, sampleEdition)}</span></span></div>`;
        } else if (item.type === 'message-style') {
            preview = this._shopStyleDemo(item);
        }
        let footer;
        if (isPurchased) footer = this._shopItemOwnedHtml(item, false);
        else if (avail.state === 'available') footer = this._shopItemActionsHtml(item, false);
        else footer = `<div class="shop-item-price"><span class="shop-price-amount">${avail.label}</span></div>`;
        return `
    <div class="shop-item ${isPurchased ? 'purchased' : ''} ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${item.icon}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        ${supplyBadge}
        ${preview}
        ${footer}
    </div>
`;
    },

    _renderBundleCard(item) {
        const all = item.bundle || [];
        const CHIP_CAP = 10;
        const shown = all.slice(0, CHIP_CAP);
        let contents = shown.map(id => {
            const ci = this.getShopItemById(id);
            return ci ? `<span class="shop-bundle-chip">${this._shopItemIconHtml(ci)}<span>${ci.name}</span></span>` : '';
        }).join('');
        if (all.length > CHIP_CAP) {
            contents += `<span class="shop-bundle-chip shop-bundle-more">+${all.length - CHIP_CAP} more</span>`;
        }
        const sum = (item.bundle || []).reduce((t, id) => {
            const ci = this.getShopItemById(id);
            return t + (ci ? ci.price : 0);
        }, 0);
        const savePct = sum > item.price ? Math.round((1 - item.price / sum) * 100) : 0;
        const save = savePct > 0
            ? `<div class="shop-supply-badge shop-supply-available">Save ${savePct}% · ${this._shopSats(sum)} sats value</div>` : '';
        return `
    <div class="shop-item ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${item.icon}</div>
        <div class="shop-item-name">${item.name}</div>
        <div class="shop-item-description">${item.description}</div>
        ${save}
        <div class="shop-bundle-contents">${contents}</div>
        ${this._shopItemActionsHtml(item, false)}
    </div>
`;
    },

    renderLimitedTab(container) {
        const supply = this._shopSupply || {};
        let html = '';
        const limited = this.shopItems.limited || [];
        if (limited.length) {
            html += '<div class="shop-category-title">Limited Editions</div>';
            html += '<div class="shop-items">';
            limited.forEach(item => { html += this._renderLimitedCard(item, supply); });
            html += '</div>';
        }
        const bundles = this.shopItems.bundles || [];
        if (bundles.length) {
            html += '<div class="shop-category-title nm-shop-3">Bundles</div>';
            html += '<div class="shop-items">';
            bundles.forEach(item => { html += this._renderBundleCard(item); });
            html += '</div>';
        }
        container.innerHTML = html;
        this._maybeFetchSupply();
    },

    _renderActiveItemsPreview() {
        const supporterActive = this.userPurchases.has('supporter-badge') && this.supporterBadgeActive !== false;
        const cosmetics = this.activeCosmetics ? Array.from(this.activeCosmetics) : [];
        const flairs = this.getActiveFlairs();
        const ring = this.getActiveAvatarRing();
        const hasActive = !!this.activeMessageStyle || supporterActive || cosmetics.length || flairs.length || !!ring;
        if (!hasActive) return '';

        const classes = ['message', 'self', 'shop-preview-message'];
        if (this.activeMessageStyle) classes.push(this.activeMessageStyle);
        if (supporterActive) classes.push('supporter-style');
        cosmetics.forEach(c => { if (c && c !== 'cosmetic-redacted') classes.push(c); });

        const colorClass = this.getUserColorClass(this.pubkey);
        const authorExtra = cosmetics.includes('cosmetic-redacted') ? ' cosmetic-redacted' : '';
        const nym = this.escapeHtml(this.stripPubkeySuffix(this.nym) || 'You');
        const suffix = this.escapeHtml(this.getPubkeySuffix(this.pubkey));
        const editions = this._ownEditions();
        const flairHtml = flairs.map(f => `<span class="flair-badge ${f.id}">${this._flairIconHtml(f.id, editions[f.id])}</span>`).join('');
        const supporterBadge = supporterActive
            ? this._supporterBadgeMarkup()
            : '';
        const ringAvatar = ring
            ? `<img src="${this.escapeHtml(this.getAvatarUrl(this.pubkey))}" class="avatar-message shop-ring shop-ring-${this._shopRingSlug(ring)}" alt="" decoding="async">`
            : '';

        return `
<div class="shop-active-items shop-preview-block">
    <div class="shop-active-items-title">Preview</div>
    <div class="${classes.join(' ')}">
        <span class="message-author self ${colorClass}${authorExtra}">${ringAvatar}<span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(this.stripPubkeySuffix(this.nym) || 'You', suffix)}${flairHtml}${supporterBadge}<span class="nym-bracket">&gt;</span></span>
        <span class="message-content ${colorClass}">${this.escapeHtml(this.uiText('This is how your messages look.'))}</span>
    </div>
</div>`;
    },

    renderInventoryTab(container) {
        let html = '<div class="shop-category-title">My Items</div>';

        if (this.userPurchases.size === 0) {
            html += '<div class="nm-shop-2">No items purchased yet</div>';
            container.innerHTML = html;
            return;
        }

        html += this._renderActiveItemsPreview();

        const activeStyle = this.getActiveMessageStyle();
        if (activeStyle) {
            html += '<div class="shop-active-items">';
            html += '<div class="shop-active-items-title">Active Message Style</div>';
            html += `<div class="shop-active-item">${activeStyle.name}</div>`;
            html += '</div>';
        }

        const activeFlairs = this.getActiveFlairs();
        if (activeFlairs.length) {
            html += '<div class="shop-active-items">';
            html += '<div class="shop-active-items-title">Active Nickname Flair</div>';
            activeFlairs.forEach(f => {
                html += `<div class="shop-active-item">${f.name} ${f.icon}</div>`;
            });
            html += '</div>';
        }

        const activeRing = this.getActiveAvatarRing();
        if (activeRing) {
            html += '<div class="shop-active-items">';
            html += '<div class="shop-active-items-title">Active Avatar Ring</div>';
            html += `<div class="shop-active-item">${this._shopItemIconHtml(activeRing)} ${activeRing.name}</div>`;
            html += '</div>';
        }

        if (this.activeCosmetics.size > 0) {
            html += '<div class="shop-active-items">';
            html += '<div class="shop-active-items-title">Active Special Items</div>';
            this.activeCosmetics.forEach(id => {
                const it = this.getShopItemById(id);
                if (it) html += `<div class="shop-active-item">${it.icon} ${it.name}</div>`;
            });
            html += '</div>';
        }

        html += '<div class="shop-category-title nm-shop-3">All Purchased Items</div>';
        html += '<div class="shop-items">';

        this.userPurchases.forEach((purchase, itemId) => {
            const item = this.getShopItemById(itemId);
            if (!item) return;

            const editionNo = purchase.edition
                ? ` <span class="shop-edition-no">#${purchase.edition}${purchase.editionMax ? '/' + purchase.editionMax : ''}</span>` : '';
            html += `
    <div class="shop-item purchased ${item.tier === 'legendary' ? 'shop-item-legendary' : ''}">
        ${this._legendaryRibbon(item)}
        <div class="shop-item-icon">${this._shopItemIconHtml(item)}</div>
        <div class="shop-item-name">${item.name}${editionNo}</div>
        <div class="shop-item-description">${item.description}</div>
        <div class="nm-shop-4">
            Acquired: ${new Date((purchase.timestamp || 0) * 1000).toLocaleDateString()}
        </div>
    `;

            if (item.type === 'message-style') {
                const isActive = this.activeMessageStyle === itemId;
                html += `
<button class="shop-buy-btn nm-shop-5" data-action="activateMessageStyle" data-item-id="${itemId}">
${isActive ? 'DEACTIVATE' : 'ACTIVATE'}
</button>`;
            } else if (item.type === 'nickname-flair') {
                const isActive = this.activeFlairs && this.activeFlairs.has(itemId);
                html += `
<button class="shop-buy-btn nm-shop-5" data-action="activateFlair" data-item-id="${itemId}">
${isActive ? 'DEACTIVATE' : 'ACTIVATE'}
</button>`;
            } else if (item.type === 'avatar-ring') {
                const isActive = this.activeAvatarRing === itemId;
                html += this._shopRingPreview(item);
                html += `
<button class="shop-buy-btn nm-shop-5" data-action="activateAvatarRing" data-item-id="${itemId}">
${isActive ? 'DEACTIVATE' : 'ACTIVATE'}
</button>`;
            } else if (item.type === 'cosmetic') {
                const isOn = this.activeCosmetics.has(itemId);
                html += `
<button class="shop-buy-btn nm-shop-5" data-action="activateCosmetic" data-item-id="${itemId}">
${isOn ? 'DEACTIVATE' : 'ACTIVATE'}
</button>`;
            } else if (item.type === 'supporter') {
                const isActive = this.supporterBadgeActive !== false;
                html += `<div class="shop-item-preview">${this._supporterBadgeMarkup()}</div>`;
                html += `
<button class="shop-buy-btn nm-shop-5" data-action="activateSupporter">
${isActive ? 'DEACTIVATE' : 'ACTIVATE'}
</button>`;
            }

            if (purchase.code) {
                html += `
<div class="nm-shop-6">Recovery code</div>
<div class="nm-shop-7" data-action="copyTextFromData" data-copy-text="${purchase.code}" title="Click to copy">${purchase.code}</div>`;
            }

            html += `
<button class="shop-buy-btn shop-transfer-btn nm-shop-8" data-action="promptTransferShopItem" data-item-id="${itemId}">
TRANSFER TO PUBKEY
</button>`;

            html += `</div>`;
        });

        html += '</div>';
        container.innerHTML = html;
    },

    getShopItemById(itemId) {
        const shop = this.shopItems;
        if (!shop) return undefined;
        if (this._shopIndexOf !== shop || !this._shopIndex) {
            const index = new Map();
            for (const list of [shop.styles, shop.flair, shop.rings, shop.special, shop.limited, shop.bundles]) {
                for (const item of (list || [])) if (item && !index.has(item.id)) index.set(item.id, item);
            }
            this._shopIndex = index;
            this._shopIndexOf = shop;
        }
        return this._shopIndex.get(itemId);
    },

    getSupporterTrophyIcon() {
        const item = this.getShopItemById('supporter-badge');
        if (item && item.icon) return item.icon;
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" role="img" aria-label="Trophy"><title>Trophy</title><path d="M7 4h10v6a5 5 0 0 1-10 0V4z"/><path d="M7 6H4.5a2.5 2.5 0 0 0 2.5 2.5"/><path d="M17 6h2.5a2.5 2.5 0 0 1-2.5 2.5"/><path d="M12 15v3"/><path d="M9 21h6"/><path d="M10 18h4l.5 3h-5z"/></svg>';
    },

    _supporterBadgeMarkup(cls = 'supporter-badge') {
        const label = this.escapeHtml(typeof this.uiText === 'function' ? this.uiText('Supporter') : 'Supporter');
        const glyph = this.getSupporterTrophyIcon()
            .replace(/<title>[^<]*<\/title>/g, '')
            .replace(/\srole="[^"]*"/, '')
            .replace(/\saria-label="[^"]*"/, ' aria-hidden="true" focusable="false"');
        return `<span class="${cls}" role="img" aria-label="${label}" data-tip="">${glyph}</span>`;
    },

    _supporterMarkFor(pubkey) {
        const items = this.getUserShopItems(pubkey);
        return items && items.supporter ? this._supporterBadgeMarkup('supporter-mark') : '';
    },

    getSupporterBadgeHtml(pubkey) {
        const items = this.getUserShopItems(pubkey);
        return items && items.supporter ? this._supporterBadgeMarkup() : '';
    },

    _ownEditions() {
        const out = {};
        this.userPurchases.forEach((p, id) => { if (p && p.edition) out[id] = p.edition; });
        return out;
    },

    getUserShopItems(pubkey) {
        if (pubkey === this.pubkey) {
            return {
                style: this.activeMessageStyle,
                ring: this.activeAvatarRing || null,
                flair: Array.from(this.activeFlairs || []),
                supporter: this.userPurchases.has('supporter-badge') && this.supporterBadgeActive !== false,
                cosmetics: Array.from(this.activeCosmetics || []),
                editions: this._ownEditions()
            };
        }
        this._queueShopStatusFetch(pubkey);
        const items = this.otherUsersShopItems && this.otherUsersShopItems.get(pubkey);
        if (!items) return null;
        return {
            style: items.style || null,
            ring: this._ringIdOf(items.ring),
            flair: Array.isArray(items.flair) ? items.flair : [],
            supporter: !!items.supporter,
            cosmetics: Array.isArray(items.cosmetics) ? items.cosmetics : [],
            editions: (items.editions && typeof items.editions === 'object') ? items.editions : {}
        };
    },

    _flairIconHtml(id, edition) {
        const item = this.getShopItemById(id);
        if (!item) return '';
        if (id === 'flair-genesis' && edition) {
            const n = parseInt(edition, 10);
            if (!Number.isInteger(n) || n < 0 || n > 1e7) return item.icon;
            const txt = `<text x="12" y="19.4" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none">${n}</text>`;
            return item.icon.replace('</svg>', txt + '</svg>');
        }
        return item.icon;
    },

    getFlairForUser(pubkey) {
        const userItems = this.getUserShopItems(pubkey);
        if (!userItems || !userItems.flair || !userItems.flair.length) return '';
        const editions = userItems.editions || {};
        return userItems.flair.map(id => {
            const flairItem = this.getShopItemById(id);
            return flairItem ? `<span class="flair-badge ${id}">${this._flairIconHtml(id, editions[id])}</span>` : '';
        }).join('');
    },

    _ringIdOf(value) {
        return typeof value === 'string' && /^ring-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64 ? value : null;
    },

    _ringClass(pubkey, items) {
        if (!pubkey || !items || !items.ring) return '';
        if (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pubkey)) return '';
        const slug = this._shopRingSlug(this.getShopItemById(items.ring));
        if (!slug) return '';
        if (pubkey !== this.pubkey && typeof this._personMask === 'function' && this._personMask(pubkey)) return '';
        return ` shop-ring shop-ring-${slug}`;
    },

    _ringPeek(pubkey) {
        if (!pubkey) return '';
        const items = pubkey === this.pubkey ? { ring: this.activeAvatarRing || null } : (this.otherUsersShopItems && this.otherUsersShopItems.get(pubkey));
        return this._ringClass(pubkey, items ? { ring: this._ringIdOf(items.ring) } : null);
    },

    _setRingClass(img, ring) {
        if (!img) return;
        const cur = typeof img.className === 'string' ? img.className : '';
        const kept = cur.split(/\s+/).filter((c) => c && c !== 'shop-ring' && !c.startsWith('shop-ring-'));
        const next = [...kept, ...String(ring || '').split(/\s+/).filter(Boolean)].join(' ');
        if (next !== cur) img.className = next;
    },

    _queueRingPatch(pubkey) {
        const safePk = typeof this._safePubkey === 'function' ? this._safePubkey(pubkey) : pubkey;
        if (!safePk) return;
        if (!this._ringPatchQueue) this._ringPatchQueue = new Set();
        this._ringPatchQueue.add(safePk);
        if (this._avatarUpdateRaf) return;
        this._avatarUpdateRaf = true;
        const run = () => this._flushAvatarUpdates();
        if (typeof this._frameOrTimer === 'function') this._frameOrTimer(run);
        else setTimeout(run, 16);
    },

    async purchaseItem(itemId, recipientPubkey = null) {
        const item = this.getShopItemById(itemId);
        if (!item) return;
        await this.generateShopInvoice(itemId, item.price, recipientPubkey);
    },

    async generateShopInvoice(itemId, amount, recipientPubkey = null) {
        const item = this.getShopItemById(itemId);
        if (!item) return;

        this.currentPurchaseContext = { type: 'shop', itemId, item, amount, recipientPubkey };

        const zapModal = document.getElementById('zapModal');
        const recipientInfo = document.getElementById('zapRecipientInfo');
        if (recipientInfo) {
            recipientInfo.innerHTML = `
<div>${recipientPubkey ? 'Gifting' : 'Purchasing'}: <strong>${item.name}</strong></div>
<div class="nm-shop-9">Price: ${this._shopSats(amount)} sats${recipientPubkey ? ' — gift to ' + recipientPubkey.substring(0, 8) + '...' : ''}</div>
`;
        }

        ['zap-amounts', 'zap-comment'].forEach(cls => {
            const el = document.querySelector('.' + cls);
            if (el) el.style.display = 'none';
        });
        const amountSection = document.getElementById('zapAmountSection');
        if (amountSection) amountSection.style.display = 'none';
        const customAmountInput = document.getElementById('zapCustomAmount');
        if (customAmountInput) customAmountInput.style.display = 'none';

        const sendBtn = document.getElementById('zapSendBtn');
        if (sendBtn) sendBtn.style.display = 'none';

        this._showPurchaseFinalNote(true);
        zapModal.classList.add('active');
        this.generateShopPaymentInvoice();
    },

    async generateShopPaymentInvoice() {
        const ctx = this.currentPurchaseContext;
        if (!ctx || ctx.type !== 'shop') return;

        if (this.shopPaymentCheckInterval) {
            clearInterval(this.shopPaymentCheckInterval);
            this.shopPaymentCheckInterval = null;
        }
        this.currentShopInvoice = null;
        this.currentZapInvoice = null;

        document.getElementById('zapAmountSection').style.display = 'none';
        document.getElementById('zapInvoiceSection').style.display = 'block';
        document.getElementById('zapStatus').className = 'zap-status checking';
        document.getElementById('zapStatus').innerHTML = '<span class="loader"></span> Generating invoice...';

        try {
            const extra = { itemId: ctx.itemId, comment: this._shopPurchaseComment(ctx) };
            if (ctx.recipientPubkey && ctx.recipientPubkey !== this.pubkey) {
                extra.recipientPubkey = ctx.recipientPubkey;
            }
            const zapRequest = await this._buildShopZapRequest(ctx.amount);
            if (zapRequest) extra.zapRequest = zapRequest;
            const data = await this._shopApiRequest('shop-buy-invoice', extra);
            if (this.currentPurchaseContext !== ctx) return;
            if (!data.pr) throw new Error('Invoice unavailable');

            this.currentShopInvoice = {
                pr: data.pr,
                verify: data.verify || null,
                serverVerify: !!data.serverVerify,
                invoiceId: data.invoiceId,
                itemId: ctx.itemId,
                item: ctx.item,
                isGift: !!extra.recipientPubkey,
                receipt: null,
                createdAt: Date.now()
            };
            this.currentZapInvoice = { pr: data.pr };
            this._addPendingPurchase({ kind: 'shop', invoiceId: data.invoiceId, itemId: ctx.itemId, isGift: !!extra.recipientPubkey });
            this.displayZapInvoice({ pr: data.pr });
            // LUD-21 verify URL, else worker confirmation via the bot wallet (NWC), else the NIP-57 receipt.
            if (data.verify) {
                this.checkShopPayment(data.verify);
            } else {
                if (data.serverVerify) this.checkShopPaymentViaServer();
                this._listenForShopReceipt();
            }
        } catch (error) {
            if (this.currentPurchaseContext !== ctx) return;
            document.getElementById('zapStatus').className = 'zap-status error';
            document.getElementById('zapStatus').textContent = this.uiText('Failed: {error}', { error: error.message });
        }
    },

    checkShopPayment(verifyUrl) {
        if (this.shopPaymentCheckInterval) {
            clearInterval(this.shopPaymentCheckInterval);
            this.shopPaymentCheckInterval = null;
        }
        const inv = this.currentShopInvoice;
        if (!inv) return;
        let checkCount = 0;
        let busy = false;
        const maxChecks = 180;
        const handle = setInterval(async () => {
            if (busy) return;
            busy = true;
            checkCount++;
            try {
                const paid = await this._serverVerifyZapPaid({ pr: inv.pr, verify: verifyUrl });
                if (this.shopPaymentCheckInterval !== handle || this.currentShopInvoice !== inv) return;
                if (paid) {
                    clearInterval(handle);
                    this.shopPaymentCheckInterval = null;
                    await this.handleShopPaymentSuccess();
                } else if (checkCount >= maxChecks) {
                    clearInterval(this.shopPaymentCheckInterval);
                    this.shopPaymentCheckInterval = null;
                    const el = document.getElementById('zapStatus');
                    if (el) {
                        el.style.display = 'block';
                        el.className = 'zap-status';
                        el.innerHTML = '⏱️ Payment timeout - please check your wallet';
                    }
                }
            } catch (e) {
            } finally {
                busy = false;
            }
        }, 1000);
        this.shopPaymentCheckInterval = handle;
    },

    checkShopPaymentViaServer() {
        if (this.shopPaymentCheckInterval) {
            clearInterval(this.shopPaymentCheckInterval);
            this.shopPaymentCheckInterval = null;
        }
        const invoiceId = this.currentShopInvoice && this.currentShopInvoice.invoiceId;
        if (!invoiceId) return;
        let checkCount = 0;
        let busy = false;
        const maxChecks = 180;
        const handle = setInterval(async () => {
            if (busy) return;
            if (!this.currentShopInvoice || this.currentShopInvoice.invoiceId !== invoiceId) {
                clearInterval(handle);
                if (this.shopPaymentCheckInterval === handle) this.shopPaymentCheckInterval = null;
                return;
            }
            checkCount++;
            let paid = false;
            busy = true;
            try { paid = await this._checkShopInvoicePaid(invoiceId); } catch (e) { } finally { busy = false; }
            if (this.shopPaymentCheckInterval !== handle) return;
            if (paid) {
                clearInterval(this.shopPaymentCheckInterval);
                this.shopPaymentCheckInterval = null;
                await this.handleShopPaymentSuccess();
            } else if (checkCount >= maxChecks) {
                clearInterval(this.shopPaymentCheckInterval);
                this.shopPaymentCheckInterval = null;
                const el = document.getElementById('zapStatus');
                if (el) {
                    el.style.display = 'block';
                    el.className = 'zap-status';
                    el.innerHTML = 'Payment not detected yet — if you paid, tap "I\'ve paid" or reopen the shop shortly.';
                }
            }
        }, 2000);
        this.shopPaymentCheckInterval = handle;
    },

    async _checkShopInvoicePaid(invoiceId) {
        const data = await this._shopApiRequest('shop-check', { invoiceId });
        return !!(data && data.paid);
    },

    async _claimShopPurchase(invoiceId, receipt) {
        const extra = { invoiceId };
        if (receipt) extra.receipt = receipt;
        if (this.nym) extra.gifterNym = String(this.nym || 'nym').replace(/#[0-9a-f]{4}$/i, '') + '#' + this.getPubkeySuffix(this.pubkey);
        let data = null;
        for (let attempt = 0; attempt < 6; attempt++) {
            try {
                data = await this._shopApiRequest('shop-claim', extra);
                break;
            } catch (e) {
                if (/not confirmed/i.test(e.message) && attempt < 5) {
                    await new Promise(r => setTimeout(r, 2000));
                    continue;
                }
                throw e;
            }
        }
        if (!data) throw new Error('Could not confirm purchase');
        return data;
    },

    _applyShopClaim(data, item) {
        if (data.gift) {
            if (data.giftEvent) {
                try { this.sendDMToRelays(['EVENT', data.giftEvent]); } catch (e) { }
            }
        } else {
            if (data.owned && data.active) {
                this._applyOwnShopRecord({ owned: data.owned, active: data.active });
            }
            if (item && item.type === 'cosmetic' && data.itemId) {
                this.activeCosmetics.add(data.itemId);
                this.publishActiveShopItems();
                this.applyShopStylesToOwnMessages();
            }
        }
    },

    // Persisted so a payment settled while the PWA was closed is finalized on return.
    _loadPendingPurchases() {
        try {
            const raw = localStorage.getItem('nym_pending_purchases');
            const arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
    },

    _savePendingPurchases(arr) {
        try { localStorage.setItem('nym_pending_purchases', JSON.stringify((arr || []).slice(-20))); } catch (e) { }
    },

    _addPendingPurchase(entry) {
        if (!entry || !entry.invoiceId) return;
        const arr = this._loadPendingPurchases().filter(e => e && e.invoiceId !== entry.invoiceId);
        entry.createdAt = Date.now();
        arr.push(entry);
        this._savePendingPurchases(arr);
    },

    _removePendingPurchase(invoiceId) {
        if (!invoiceId) return;
        this._savePendingPurchases(this._loadPendingPurchases().filter(e => e && e.invoiceId !== invoiceId));
    },

    async reconcilePendingPurchases() {
        if (this._reconcilingPurchases) return;
        const pending = this._loadPendingPurchases();
        if (!pending.length) return;
        if (!this.pubkey || !this._getApiHost()) {
            if (!this._reconcileRetryScheduled) {
                this._reconcileRetryScheduled = true;
                setTimeout(() => { this._reconcileRetryScheduled = false; this.reconcilePendingPurchases(); }, 5000);
            }
            return;
        }
        this._reconcilingPurchases = true;
        const ttl = 2 * 60 * 60 * 1000;
        const now = Date.now();
        try {
            for (const entry of pending) {
                if (!entry || !entry.invoiceId) { this._removePendingPurchase(entry && entry.invoiceId); continue; }
                if (now - (entry.createdAt || 0) > ttl) { this._removePendingPurchase(entry.invoiceId); continue; }
                try {
                    if (entry.kind === 'shop') await this._reconcileShopEntry(entry);
                    else if (entry.kind === 'credit') await this._reconcileCreditEntry(entry);
                    else if (entry.kind === 'zap') await this._reconcileZapEntry(entry);
                } catch (e) {}
            }
        } finally {
            this._reconcilingPurchases = false;
        }
    },

    async _reconcileShopEntry(entry) {
        if (this.currentShopInvoice && this.currentShopInvoice.invoiceId === entry.invoiceId) return;
        if (!await this._checkShopInvoicePaid(entry.invoiceId)) return;
        const item = this.getShopItemById(entry.itemId);
        const data = await this._claimShopPurchase(entry.invoiceId, null);
        this._removePendingPurchase(entry.invoiceId);
        if (data.alreadyClaimed) return;
        this._applyShopClaim(data, item);
        const name = item ? item.name : 'item';
        if (data.gift) {
            this.displaySystemMessage(this.uiText(`Gift purchase completed: {name}.`, { name }));
        } else {
            const shown = data.edition && data.edition.n ? `${name} #${data.edition.n}/${data.edition.max}` : name;
            if (Array.isArray(data.bundle) && data.bundle.length) this.displaySystemMessage(this.uiText('Purchase completed: {name}. Unlocked {count} items.', { name: shown, count: data.bundle.length }));
            else if (data.code) this.displaySystemMessage(this.uiText('Purchase completed: {name}. Recovery code: {code}', { name: shown, code: data.code }));
            else this.displaySystemMessage(this.uiText('Purchase completed: {name}.', { name: shown }));
        }
    },

    async _reconcileCreditEntry(entry) {
        if (this.currentZapInvoice && this.currentZapInvoice.invoiceId === entry.invoiceId) return;
        if (!await this._checkBotInvoicePaid(entry.invoiceId, entry.anon)) return;
        if (await this._claimBotCredits(entry.invoiceId, entry.recipientNym, null, entry.anon)) {
            this._removePendingPurchase(entry.invoiceId);
        }
    },

    _shopPurchaseComment(ctx) {
        if (!ctx || !ctx.item) return 'Nymchat shop purchase';
        const item = ctx.item;
        const kind = item.type === 'message-style' ? 'Message style'
            : item.type === 'nickname-flair' ? 'Nickname flair'
            : item.type === 'avatar-ring' ? 'Avatar ring'
            : item.type === 'supporter' ? 'Supporter badge'
            : item.type === 'cosmetic' ? 'Cosmetic'
            : 'Shop item';
        let label = `${kind}: ${item.name}`;
        if (ctx.recipientPubkey && ctx.recipientPubkey !== this.pubkey) label += ' (gift)';
        return label;
    },

    async _buildShopZapRequest(amountSats) {
        try {
            const evt = {
                kind: 9734,
                created_at: Math.floor(Date.now() / 1000),
                tags: [
                    ['p', this.verifiedBot.pubkey],
                    ['amount', String(parseInt(amountSats, 10) * 1000)],
                    ['relays', ...this._zapReceiptRelays()]
                ],
                content: this._shopPurchaseComment(this.currentPurchaseContext),
                pubkey: this.pubkey
            };
            return await this.signEvent(evt);
        } catch (e) {
            return null;
        }
    },

    // Fallback without a LUD-21 verify URL: match the NIP-57 zap receipt by bolt11 (handleZapReceipt).
    _listenForShopReceipt() {
        const inv = this.currentShopInvoice;
        if (!inv) return;
        if (this._shopReceiptWait && this._shopReceiptWait.subId) {
            this.sendToRelay(['CLOSE', this._shopReceiptWait.subId]);
            if (this._shopReceiptWait.timer) clearTimeout(this._shopReceiptWait.timer);
        }
        const subId = 'shopreceipt-' + Math.random().toString(36).slice(2, 9);
        const wait = { subId, pr: inv.pr, timer: null };
        this._shopReceiptWait = wait;
        this._keepPoolSub(subId, {
            kinds: [9735],
            '#p': [this.verifiedBot.pubkey],
            since: Math.floor((inv.createdAt || Date.now()) / 1000) - 60,
            limit: 25
        });
        wait.timer = setTimeout(() => {
            if (this._shopReceiptWait === wait) {
                this.sendToRelay(['CLOSE', subId]);
                this._shopReceiptWait = null;
                const el = document.getElementById('zapStatus');
                if (el && !this.shopPaymentCheckInterval) {
                    el.style.display = 'block';
                    el.className = 'zap-status';
                    el.innerHTML = 'Payment not detected yet — if you paid, reopen the shop shortly.';
                }
            }
        }, 180000);
    },

    _clearShopReceiptWait() {
        if (this._shopReceiptWait) {
            if (this._shopReceiptWait.subId) this.sendToRelay(['CLOSE', this._shopReceiptWait.subId]);
            if (this._shopReceiptWait.timer) clearTimeout(this._shopReceiptWait.timer);
            this._shopReceiptWait = null;
        }
    },

    async handleShopPaymentSuccess() {
        const inv = this.currentShopInvoice;
        if (!inv) return;
        this.currentShopInvoice = null;
        this.currentPurchaseContext = null;
        this._clearShopReceiptWait();
        if (this.shopPaymentCheckInterval) {
            clearInterval(this.shopPaymentCheckInterval);
            this.shopPaymentCheckInterval = null;
        }

        const item = inv.item;
        const zapStatus = document.getElementById('zapStatus');
        const zapInvoiceDisplay = document.getElementById('zapInvoiceDisplay');
        if (zapInvoiceDisplay) zapInvoiceDisplay.style.display = 'none';
        const zapPaidBtn = document.getElementById('zapPaidBtn');
        if (zapPaidBtn) zapPaidBtn.classList.add('nm-hidden');
        if (zapStatus) {
            zapStatus.style.display = 'block';
            zapStatus.className = 'zap-status checking';
            zapStatus.innerHTML = '<span class="loader"></span> Confirming purchase...';
        }

        try {
            const data = await this._claimShopPurchase(inv.invoiceId, inv.receipt);
            this._applyShopClaim(data, item);
            this._removePendingPurchase(inv.invoiceId);
            this._shopSupplyTs = 0;
            this._renderShopSuccess(item, data.gift, data.gift ? null : data.code, data);
        } catch (e) {
            if (zapStatus) {
                zapStatus.className = 'zap-status error';
                zapStatus.textContent = this.uiText('Purchase confirmation failed: {error}', { error: e.message });
            }
        }
    },

    _renderShopSuccess(item, isGift, code, data) {
        this._showPurchaseFinalNote(false);
        const zapStatus = document.getElementById('zapStatus');
        data = data || {};
        const edition = data.edition && data.edition.n
            ? `<div class="nm-shop-11">Edition #${data.edition.n} of ${data.edition.max}</div>` : '';
        const bundleCodes = (!isGift && Array.isArray(data.bundle) && data.bundle.length)
            ? `<div class="nm-shop-12">
    <div class="nm-shop-13">⚠️ SAVE YOUR RECOVERY CODES</div>
    ${data.bundle.map(b => {
                const ci = this.getShopItemById(b.itemId);
                return `<div class="nm-shop-14">${ci ? ci.name : b.itemId}</div>
    <div class="nm-shop-15" data-action="copyTextFromData" data-copy-text="${b.code}" title="Click to copy">${b.code}</div>`;
            }).join('')}
</div>` : '';
        if (zapStatus) {
            zapStatus.style.display = 'block';
            zapStatus.className = 'zap-status paid';
            zapStatus.innerHTML = `
<div class="nm-shop-10">✅</div>
<div>${isGift ? 'Gift sent!' : 'Purchase successful!'}</div>
<div class="nm-shop-11">${item ? item.name : ''}</div>
${edition}
${bundleCodes || (code ? `
<div class="nm-shop-12">
    <div class="nm-shop-13">⚠️ SAVE YOUR RECOVERY CODE</div>
    <div class="nm-shop-14">Use this code to restore this item on another pubkey:</div>
    <div class="nm-shop-15" data-action="copyTextFromData" data-copy-text="${code}" title="Click to copy">${code}</div>
</div>` : '')}
`;
        }
        const modalActions = document.querySelector('#zapModal .modal-actions');
        if (modalActions) {
            modalActions.innerHTML = `<button class="send-btn" data-action="dismissShopSuccess">Close</button>`;
        }
    },

    dismissShopSuccess() {
        if (this._shopSuccessAutoClose) {
            clearTimeout(this._shopSuccessAutoClose);
            this._shopSuccessAutoClose = null;
        }
        this.closeZapModal();
        if (this.activeShopTab) this.switchShopTab(this.activeShopTab);
    },

    promptGiftShopItem(itemId) {
        const item = this.getShopItemById(itemId);
        if (!item) return;

        const modal = document.createElement('div');
        modal.className = 'modal active';
        modal.id = 'giftShopModal';
        modal.innerHTML = `
<div class="modal-content nm-shop-16">
    <button class="modal-close" data-action="removeElementById" data-remove-id="giftShopModal">✕</button>
    <h3 class="nm-shop-17">Gift Item</h3>
    <div class="nm-shop-18">
        <div class="nm-shop-19">
            <span>${this._shopItemIconHtml(item)}</span>
            <strong>${item.name}</strong>
            <span class="nm-shop-20">${this._shopSats(item.price)} sats</span>
        </div>
        <p class="nm-shop-21">
            Enter the recipient's public key — an npub or a 64-character hex pubkey. You pay for the item and it lands directly in their inventory.
        </p>
        <input type="text" id="giftPubkeyInput" placeholder="Recipient npub or hex pubkey"
            class="nm-shop-22" />
        <p id="giftError" class="nm-shop-23 nm-hidden"></p>
    </div>
    <div class="modal-actions">
        <button class="icon-btn" data-action="removeElementById" data-remove-id="giftShopModal">Cancel</button>
        <button class="send-btn" data-action="executeGiftShopItem" data-item-id="${itemId}">Continue</button>
    </div>
</div>`;
        document.body.appendChild(modal);
        setTimeout(() => document.getElementById('giftPubkeyInput')?.focus(), 100);
    },

    async executeGiftShopItem(itemId) {
        const input = document.getElementById('giftPubkeyInput');
        const errorEl = document.getElementById('giftError');
        if (!input || !errorEl) return;

        const recipientPubkey = this.normalizePubkeyInput(input.value);
        if (!recipientPubkey) {
            errorEl.textContent = 'Invalid public key. Paste an npub or a 64-character hex pubkey.';
            errorEl.style.display = 'block';
            return;
        }
        if (recipientPubkey === this.pubkey) {
            errorEl.textContent = 'Use GET to buy an item for yourself.';
            errorEl.style.display = 'block';
            return;
        }

        const modal = document.getElementById('giftShopModal');
        if (modal) modal.remove();
        await this.purchaseItem(itemId, recipientPubkey);
    },

    // Claims the item for this pubkey and revokes it from the previous holder.
    async restorePurchases(recoveryCode) {
        const code = (recoveryCode || '').trim();
        if (!code) {
            this.displaySystemMessage('Enter a recovery code');
            return false;
        }
        try {
            const data = await this._shopApiRequest('shop-redeem', { code });
            this._applyOwnShopRecord(data);
            this.displaySystemMessage('✅ Shop item restored successfully!');
            if (document.getElementById('shopModal').classList.contains('active')) {
                this.switchShopTab(this.activeShopTab || 'inventory');
            }
            return true;
        } catch (e) {
            this.displaySystemMessage(this.uiText('❌ Restore failed: {error}', { error: e.message }));
            return false;
        }
    },

    promptTransferShopItem(itemId) {
        const item = this.getShopItemById(itemId);
        if (!item) return;

        if (!this.userPurchases.has(itemId)) {
            this.displaySystemMessage('❌ You do not own this item');
            return;
        }

        const modal = document.createElement('div');
        modal.className = 'modal active';
        modal.id = 'transferModal';
        modal.innerHTML = `
<div class="modal-content nm-shop-16">
    <button class="modal-close" data-action="removeElementById" data-remove-id="transferModal">✕</button>
    <h3 class="nm-shop-17">Transfer Item</h3>
    <div class="nm-shop-18">
        <div class="nm-shop-19">
            <span>${this._shopItemIconHtml(item)}</span>
            <strong>${item.name}</strong>
        </div>
        <p class="nm-shop-21">
            Enter the recipient's public key — an npub or a 64-character hex pubkey. The item will be revoked from your inventory and assigned to theirs.
        </p>
        <input type="text" id="transferPubkeyInput" placeholder="Recipient npub or hex pubkey"
            class="nm-shop-22" />
        <p id="transferError" class="nm-shop-23 nm-hidden"></p>
    </div>
    <div class="modal-actions">
        <button class="icon-btn" data-action="removeElementById" data-remove-id="transferModal">Cancel</button>
        <button class="send-btn" data-action="executeTransferShopItem" data-item-id="${itemId}">Confirm</button>
    </div>
</div>`;
        document.body.appendChild(modal);
        setTimeout(() => document.getElementById('transferPubkeyInput')?.focus(), 100);
    },

    async executeTransferShopItem(itemId) {
        const input = document.getElementById('transferPubkeyInput');
        const errorEl = document.getElementById('transferError');
        if (!input || !errorEl) return;

        const recipientPubkey = this.normalizePubkeyInput(input.value);
        if (!recipientPubkey) {
            errorEl.textContent = 'Invalid public key. Paste an npub or a 64-character hex pubkey.';
            errorEl.style.display = 'block';
            return;
        }
        if (recipientPubkey === this.pubkey) {
            errorEl.textContent = 'Cannot transfer to yourself.';
            errorEl.style.display = 'block';
            return;
        }

        const item = this.getShopItemById(itemId);
        if (!item || !this.userPurchases.has(itemId)) {
            errorEl.textContent = 'Item not found in your inventory.';
            errorEl.style.display = 'block';
            return;
        }

        try {
            const extra = { itemId, toPubkey: recipientPubkey };
            if (this.nym) extra.gifterNym = String(this.nym || 'nym').replace(/#[0-9a-f]{4}$/i, '') + '#' + this.getPubkeySuffix(this.pubkey);
            const data = await this._shopApiRequest('shop-transfer', extra);

            if (data.giftEvent) {
                try { this.sendDMToRelays(['EVENT', data.giftEvent]); } catch (e) { }
            }
            this._applyOwnShopRecord({ owned: data.owned, active: data.active });
            this.publishActiveShopItems();

            const modal = document.getElementById('transferModal');
            if (modal) modal.remove();

            this.displaySystemMessage(this.uiText(`{name} transferred to {v2}...`, { name: item.name, v2: recipientPubkey.substring(0, 8) }));
            if (this.activeShopTab === 'inventory') {
                this.renderInventoryTab(document.getElementById('shopBody'));
            }
        } catch (error) {
            errorEl.textContent = this.uiText('Transfer failed: {error}', { error: error.message });
            errorEl.style.display = 'block';
        }
    },

    async executeSettingsTransfer() {
        const input = document.getElementById('settingsTransferPubkeyInput');
        const errorEl = document.getElementById('settingsTransferError');
        if (!input || !errorEl) return;

        const recipientPubkey = this.normalizePubkeyInput(input.value);
        errorEl.style.display = 'none';

        if (!recipientPubkey) {
            errorEl.textContent = 'Invalid public key. Paste an npub or a 64-character hex pubkey.';
            errorEl.style.display = 'block';
            return;
        }

        if (recipientPubkey === this.pubkey) {
            errorEl.textContent = 'Cannot transfer settings to yourself.';
            errorEl.style.display = 'block';
            return;
        }

        if (!this._canSendGiftWraps()) {
            errorEl.textContent = 'Settings transfer requires a logged-in account.';
            errorEl.style.display = 'block';
            return;
        }

        try {
            const avatarUrl = this.userAvatars.get(this.pubkey) || localStorage.getItem('nym_avatar_url') || '';

            const transferSettings = this._buildSettingsPayload();
            for (const name of Object.keys((window.NymSyncMerge && window.NymSyncMerge.SETS) || {})) delete transferSettings[name + window.NymSyncMerge.SET_SUFFIX];
            if (window.NymSyncMerge && window.NymSyncMerge.COL_WIRE) delete transferSettings[window.NymSyncMerge.COL_WIRE];
            delete transferSettings.closedPMs;
            delete transferSettings.leftGroups;
            delete transferSettings.notificationLastReadTime;
            delete transferSettings.userJoinedChannels;
            delete transferSettings.pinnedChannels;

            const settingsPayload = {
                fromPubkey: this.pubkey,
                fromNym: this.nym,
                toPubkey: recipientPubkey,
                transferredAt: Math.floor(Date.now() / 1000),
                nickname: this.nym,
                avatarUrl: avatarUrl,
                settings: transferSettings
            };

            const rumor = {
                kind: 30078,
                created_at: Math.floor(Date.now() / 1000),
                tags: [
                    ['d', `nym-settings-transfer-${this.pubkey}-${recipientPubkey}`],
                    ['title', 'Nymchat Settings Transfer'],
                    ['p', recipientPubkey],
                    ['settings-transfer-to', recipientPubkey]
                ],
                content: JSON.stringify(settingsPayload),
                pubkey: this.pubkey
            };

            await this._sendGiftWrapsAsync([recipientPubkey], rumor, null);

            input.value = '';
            this.displaySystemMessage(this.uiText(`Settings transfer sent to {v1}...!`, { v1: recipientPubkey.substring(0, 8) }));
        } catch (error) {
            errorEl.textContent = 'Failed to send settings transfer. Please try again.';
            errorEl.style.display = 'block';
        }
    },

    handleSettingsTransferEvent(event) {
        try {
            if (!event._giftWrapped && !window.NostrTools.verifyEvent(event)) return;

            const transferTo = event.tags.find(t => t[0] === 'settings-transfer-to');
            if (!transferTo || transferTo[1] !== this.pubkey) return;

            const data = JSON.parse(event.content);
            if (!data.fromPubkey || !data.settings) return;
            if (window.NymSyncMerge && window.NymSyncMerge.COL_WIRE && typeof data.settings === 'object') delete data.settings[window.NymSyncMerge.COL_WIRE];

            if (event.pubkey !== data.fromPubkey) return;
            if (typeof this.isPersonHidden === 'function'
                && (this.isPersonHidden(event.pubkey) || this.isPersonHidden(event.pubkey, String(data.fromNym || '')))) return;

            if (this.dismissedTransferEvents.has(event.id)) return;
            if (this.pendingSettingsTransfers.some(t => t.eventId === event.id)) return;

            this.pendingSettingsTransfers.push({
                eventId: event.id,
                fromPubkey: data.fromPubkey,
                fromNym: data.fromNym || data.fromPubkey.substring(0, 8) + '...',
                nickname: typeof data.nickname === 'string' ? window.NymSuffix.normalize(data.nickname.replace(/#[0-9a-f]{4}$/i, '')) : data.nickname,
                avatarUrl: data.avatarUrl,
                settings: data.settings,
                transferredAt: data.transferredAt || event.created_at
            });

            this.displaySystemMessage(this.uiText(`Settings received from {v1}...! Approve from settings modal.`, { v1: data.fromPubkey.substring(0, 8) }));

            this.renderPendingSettingsTransfers();
        } catch (e) {
        }
    },

    async acceptSettingsTransfer(eventId) {
        const transfer = this.pendingSettingsTransfers.find(t => t.eventId === eventId);
        if (!transfer) return;

        const nickname = typeof transfer.nickname === 'string' ? window.NymSuffix.normalize(transfer.nickname.replace(/#[0-9a-f]{4}$/i, ''), { pubkey: this.pubkey }) : '';
        if (nickname) {
            this.nym = nickname;
            localStorage.setItem(`nym_nickname_${this.pubkey}`, nickname);
            document.getElementById('currentNym').innerHTML = this.formatNymWithPubkey(this.nym, this.pubkey);
            this.saveToNostrProfile();
        }

        if (transfer.avatarUrl) {
            this.userAvatars.set(this.pubkey, transfer.avatarUrl);
            localStorage.setItem('nym_avatar_url', transfer.avatarUrl);
            this.cacheAvatarImage(this.pubkey, transfer.avatarUrl);
        }

        const s = transfer.settings;
        if (s) {
            if (typeof applyNostrSettings === 'function') {
                try { await applyNostrSettings(s, { accepted: true }); } catch (_) { }
            }

            if (s.lightningAddress && this.pubkey) {
                this.lightningAddress = s.lightningAddress;
                this._lnStore(s.lightningAddress);
            }

            this.saveSyncedSettings();
        }

        this.pendingSettingsTransfers = this.pendingSettingsTransfers.filter(t => t.eventId !== eventId);
        this.dismissTransferEvent(eventId);
        this.renderPendingSettingsTransfers();

        this.updateSidebarAvatar();

        if (document.getElementById('settingsModal').classList.contains('active')) {
            const s = transfer.settings;
            if (s) {
                if (s.theme) document.getElementById('themeSelect').value = s.theme;
                if (s.sound !== undefined) document.getElementById('soundSelect').value = ({ icq: 'uhoh', msn: 'msnding' })[s.sound] || s.sound;
                if (s.autoscroll !== undefined) document.getElementById('autoscrollToggle').checked = String(s.autoscroll) === 'true';
                if (s.threadsEnabled !== undefined) {
                    const thEl = document.getElementById('threadsToggle');
                    if (thEl) thEl.checked = s.threadsEnabled !== false;
                }
                if (s.showTimestamps !== undefined) {
                    document.getElementById('timestampToggle').checked = String(s.showTimestamps) === 'true';
                    const timeFormatGroup = document.getElementById('timeFormatGroup');
                    if (timeFormatGroup) timeFormatGroup.style.display = s.showTimestamps ? 'block' : 'none';
                }
                if (s.timeFormat !== undefined) document.getElementById('timeFormatSelect').value = s.timeFormat;
                if (s.dateFormat !== undefined) {
                    const dfEl = document.getElementById('dateFormatSelect');
                    if (dfEl) dfEl.value = s.dateFormat;
                }
                if (s.sortByProximity !== undefined) {
                    const el = document.getElementById('proximityToggle');
                    if (el) el.checked = String(s.sortByProximity) === 'true';
                }
                if (s.blurOthersImages !== undefined) {
                    const el = document.getElementById('blurImagesSelect');
                    if (el) el.value = String(s.blurOthersImages);
                }
                if (s.lightningAddress) {
                    const el = document.getElementById('nickEditLightningInput');
                    if (el) el.value = s.lightningAddress;
                }
                if (s.dmForwardSecrecyEnabled !== undefined) {
                    const el = document.getElementById('dmForwardSecrecyToggle');
                    if (el) el.checked = String(s.dmForwardSecrecyEnabled) === 'true';
                    const ttlGroup = document.getElementById('dmTTLGroup');
                    if (ttlGroup) ttlGroup.classList.toggle('nm-hidden', !s.dmForwardSecrecyEnabled);
                }
                if (s.dmTTLSeconds !== undefined) {
                    const el = document.getElementById('dmTTLSelect');
                    if (el) el.value = String(s.dmTTLSeconds);
                }
                if (s.readReceiptsEnabled !== undefined) {
                    const el = document.getElementById('readReceiptsSelect');
                    if (el) el.value = String(s.readReceiptsEnabled);
                }
                if (s.typingIndicatorsEnabled !== undefined) {
                    const el = document.getElementById('typingIndicatorsSelect');
                    if (el) el.value = String(s.typingIndicatorsEnabled);
                }
                if (s.nickStyle) {
                    const el = document.getElementById('nickStyleSelect');
                    if (el) el.value = s.nickStyle;
                }
                if (s.colorMode) {
                    const colorModeGroup = document.getElementById('colorModeGroup');
                    if (colorModeGroup) {
                        colorModeGroup.querySelectorAll('.color-mode-btn').forEach(btn => {
                            btn.classList.toggle('active', btn.dataset.mode === s.colorMode);
                        });
                    }
                }
                if (s.wallpaperType !== undefined) {
                    document.querySelectorAll('.wallpaper-option').forEach(opt => {
                        opt.classList.toggle('selected', opt.dataset.wallpaper === s.wallpaperType);
                    });
                }
                if (s.chatLayout) {
                    document.querySelectorAll('.layout-option').forEach(opt => {
                        opt.classList.toggle('selected', opt.dataset.layout === s.chatLayout);
                    });
                }
            }
        }

        this.displaySystemMessage(`Settings from <span data-no-i18n>${this.dimNymSuffix(transfer.fromNym)}</span> applied successfully!`, 'system', { html: true });
    },

    rejectSettingsTransfer(eventId) {
        const transfer = this.pendingSettingsTransfers.find(t => t.eventId === eventId);
        this.pendingSettingsTransfers = this.pendingSettingsTransfers.filter(t => t.eventId !== eventId);
        this.renderPendingSettingsTransfers();
        this.dismissTransferEvent(eventId);
        if (transfer) {
            this.displaySystemMessage(`Settings transfer from <span data-no-i18n>${this.dimNymSuffix(transfer.fromNym)}</span> rejected.`, 'system', { html: true });
        }
    },

    dismissTransferEvent(eventId) {
        this.dismissedTransferEvents.add(eventId);
        localStorage.setItem('nym_dismissed_transfers', JSON.stringify([...this.dismissedTransferEvents]));
    },

    renderPendingSettingsTransfers() {
        const container = document.getElementById('pendingSettingsTransfers');
        if (!container) return;

        const shown = this.pendingSettingsTransfers.filter((t) => !(typeof this.isPersonHidden === 'function'
            && (this.isPersonHidden(t.fromPubkey) || this.isPersonHidden(t.fromPubkey, String(t.fromNym || '')))));
        if (shown.length === 0) {
            container.innerHTML = '<div class="nm-shop-26">No pending transfers</div>';
            return;
        }

        container.innerHTML = shown.map(t => {
            const date = new Date(t.transferredAt * 1000).toLocaleString();
            return `
                <div class="nm-shop-27">
                    <div class="nm-shop-28">
                        <div class="nm-shop-29">${this.escapeHtml(t.fromNym)}</div>
                        <div class="nm-shop-30" title="${this.escapeHtml(t.fromPubkey)}">Verified sender key: ${this.escapeHtml(String(t.fromPubkey).slice(0, 16))}…${this.escapeHtml(String(t.fromPubkey).slice(-8))}</div>
                        <div class="nm-shop-30">${date}</div>
                        <div class="nm-shop-31">Includes: ${t.nickname ? 'nickname' : ''}${t.avatarUrl ? ', avatar' : ''}${t.settings ? ', preferences' : ''}</div>
                        ${t.settings && typeof t.settings.lightningAddress === 'string' && t.settings.lightningAddress ? `<div class="nm-shop-31">Sets your lightning address to ${this.escapeHtml(t.settings.lightningAddress)}</div>` : ''}
                    </div>
                    <div class="nm-shop-32">
                        <button class="icon-btn nm-shop-33" data-action="acceptSettingsTransfer" data-event-id="${t.eventId}">Accept</button>
                        <button class="icon-btn nm-shop-34" data-action="rejectSettingsTransfer" data-event-id="${t.eventId}">Reject</button>
                    </div>
                </div>`;
        }).join('');
    },

});
