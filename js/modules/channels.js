const CHANNEL_COVER_OVERLAP_S = 600;
const CHANNEL_SWEEP_FAIL_BACKOFF_MS = 10 * 60 * 1000;

Object.assign(NYM.prototype, {

    async handleChannelLink(channelInput, event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        // Strip legacy g: prefix from old shared URLs.
        let channelName = channelInput;
        if (channelInput.startsWith('g:')) {
            channelName = channelInput.substring(2);
        }

        channelName = this.sanitizeChannelName(channelName);
        if (!channelName) return;

        if (this.isValidGeohash(channelName)) {
            if (!this.channels.has(channelName)) {
                this.addChannel(channelName, channelName);
            }
            this.switchChannel(channelName, channelName);
            this.userJoinedChannels.add(channelName);
            this.saveUserChannels();
        } else if (channelName) {
            if (!this.channels.has(channelName)) {
                this.addChannel(channelName, channelName);
            }
            this.switchChannel(channelName, channelName);
            this.userJoinedChannels.add(channelName);
            this.saveUserChannels();
        }
    },

    addGeohashChannelToGlobe(geohash) {
        if (!this.isValidGeohash(geohash)) return;
        if (this.geohashMap) {
            this.geohashMap.updatePoints();
        }
    },

    updateGeohashChannels() {
        this.geohashChannels = [];

        const allGeohashes = new Set();

        this.commonGeohashes.forEach(g => allGeohashes.add(g.toLowerCase()));

        this.channels.forEach((value, key) => {
            if (value.geohash && this.isValidGeohash(value.geohash)) {
                allGeohashes.add(value.geohash.toLowerCase());
            }
        });

        this.messages.forEach((msgs, channel) => {
            if (channel.startsWith('#') && this.isValidGeohash(channel.substring(1))) {
                allGeohashes.add(channel.substring(1).toLowerCase());
            }
        });

        // From D1 activity counts, so the explorer reflects channels never opened here.
        if (this._geohashD1Activity) {
            this._geohashD1Activity.forEach((_buckets, name) => {
                if (this.isValidGeohash(name)) allGeohashes.add(name.toLowerCase());
            });
        }

        const F = window.NymContentFilter;
        if (F && typeof this._cfCtx === 'function') {
            const ctx = this._cfCtx();
            for (const g of [...allGeohashes]) {
                if (F.channelHidden(ctx, g)) allGeohashes.delete(g);
            }
        }
        for (const g of [...allGeohashes]) {
            if (this._gxCellNameHidden(g)) allGeohashes.delete(g);
        }

        const windowHours = window.NymGeoExplore
            ? window.NymGeoExplore.normalizeWindowHours(this._geohashActiveWindowHours) : 24;
        const nowSec = Math.floor(Date.now() / 1000);
        const cutoffMs = (nowSec - windowHours * 3600) * 1000;

        allGeohashes.forEach(geohash => {
            try {
                // 24 hourly slots aligned with the D1 activity buckets (index 0 = the most recent hour).
                const localBuckets = new Array(24).fill(0);
                const allMsgs = this.messages.get(`#${geohash}`) || [];
                const d1LastSec = (this._d1ChannelLast && this._d1ChannelLast.get(geohash.toLowerCase())) || 0;
                const heldBuckets = new Array(24).fill(0);
                let heldAt = 0;
                let lastMs = (this.channelLastActivity && this.channelLastActivity.get(`#${geohash}`)) || 0;
                for (const m of allMsgs) {
                    if (m._spamGated) continue;
                    const ts = m.created_at || 0;
                    if (typeof this.isContentHidden === 'function' && this.isContentHidden(m)) {
                        if (ts && typeof this._fmHeld === 'function' && this._fmHeld(m)) {
                            heldAt = Math.max(heldAt, ts, m._originalCreatedAt || 0);
                            const heldH = Math.max(0, Math.floor((nowSec - ts) / 3600));
                            if (heldH < 24) heldBuckets[heldH]++;
                        }
                        continue;
                    }
                    if (!ts) continue;
                    if (ts * 1000 > lastMs) lastMs = ts * 1000;
                    let ageH = Math.floor((nowSec - ts) / 3600);
                    if (ageH < 0) ageH = 0;
                    if (ageH < 24) localBuckets[ageH]++;
                }
                if (d1LastSec > heldAt && d1LastSec * 1000 > lastMs) lastMs = d1LastSec * 1000;
                let recentCount = this._combineGeohashActivity(geohash, localBuckets, windowHours, heldBuckets);
                const d1 = this._geohashD1Activity && this._geohashD1Activity.get(geohash.toLowerCase());
                if (recentCount < 1 && (!Array.isArray(d1) || d1.length === 0) && lastMs >= cutoffMs) recentCount = 1;
                if (recentCount < 1) return;
                const coords = this.decodeGeohash(geohash);
                this.geohashChannels.push({
                    geohash: geohash.toLowerCase(),
                    lat: coords.lat,
                    lng: coords.lng,
                    messages: recentCount,
                    isJoined: this.channels.has(geohash),
                    lastActivityMs: lastMs
                });
            } catch (e) {
            }
        });
    },

    _combineGeohashActivity(geohash, localBuckets, windowHours, heldBuckets) {
        const d1 = this._geohashD1Activity
            ? this._geohashD1Activity.get(String(geohash).toLowerCase())
            : null;
        const n = Math.max(1, Math.min(24, windowHours | 0));
        let total = 0;
        for (let i = 0; i < n; i++) {
            const local = (localBuckets && localBuckets[i]) || 0;
            const d1c = (Array.isArray(d1) && d1[i]) || 0;
            const held = (heldBuckets && heldBuckets[i]) || 0;
            total += Math.max(local, d1c - held);
        }
        return total;
    },

    async fetchGeohashActivityFromD1() {
        if (!this._getApiHost || !this._getApiHost()) return;
        if (typeof this._storageApiRequest !== 'function') return;
        const now = Date.now();
        if (this._geohashActivityFetchedAt && now - this._geohashActivityFetchedAt < 30000) return;
        this._geohashActivityFetchedAt = now;

        const names = new Set();
        const add = (g) => { if (g && this.isValidGeohash(g)) names.add(String(g).toLowerCase()); };
        this.commonGeohashes.forEach(add);
        this.channels.forEach((value) => { if (value && value.geohash) add(value.geohash); });
        this.messages.forEach((_msgs, channel) => {
            if (channel.startsWith('#')) add(channel.substring(1));
        });
        const list = [...names];

        try {
            if (!this._geohashD1Activity) this._geohashD1Activity = new Map();
            if (!this._d1ChannelLast) this._d1ChannelLast = new Map();
            const [discovered, known] = await Promise.all([
                this._storageApiRequest('channel-active', {}, false).catch(() => null),
                list.length ? this._storageApiRequest('channel-activity', { channels: list }, false).catch(() => null) : null
            ]);
            const hasDiscovered = discovered && discovered.activity && Object.keys(discovered.activity).length > 0;
            const target = hasDiscovered ? new Map() : this._geohashD1Activity;
            if (discovered && discovered.activity && typeof discovered.activity === 'object') {
                for (const [name, buckets] of Object.entries(discovered.activity)) {
                    if (Array.isArray(buckets) && this.isValidGeohash(name)) {
                        target.set(String(name).toLowerCase(), buckets);
                    }
                }
            }
            this._mergeD1Last(discovered && discovered.last);
            this._geohashD1Activity = target;
            this._mergeUnreadBuckets(known);
            const added = this._populateSidebarFromD1Activity();
            this._seedUnreadFromD1Activity();
            this._fetchUnreadBucketsFor(added);
            if (this.geohashMap && typeof this.geohashMap.updatePoints === 'function') {
                this.geohashMap.updatePoints();
            }
        } catch (_) {
            this._geohashActivityFetchedAt = 0;
        }
    },

    _mergeUnreadBuckets(data) {
        if (!data || !data.activity || typeof data.activity !== 'object') return;
        if (!this._d1UnreadBuckets) this._d1UnreadBuckets = new Map();
        for (const [name, buckets] of Object.entries(data.activity)) {
            if (Array.isArray(buckets)) this._d1UnreadBuckets.set(String(name).toLowerCase(), buckets);
        }
        this._mergeD1Last(data.last);
    },

    _mergeD1Last(last) {
        if (!last || typeof last !== 'object') return;
        if (!this._d1ChannelLast) this._d1ChannelLast = new Map();
        for (const [name, ts] of Object.entries(last)) {
            const sec = Number(ts) || 0;
            if (sec <= 0) continue;
            const k = String(name).toLowerCase();
            if (sec > (this._d1ChannelLast.get(k) || 0)) this._d1ChannelLast.set(k, sec);
        }
    },

    // Precise last-activity (ms) from D1, falling back to hourly buckets (index 0 = current hour).
    _d1ChannelLastActivityMs(name, buckets) {
        const exact = this._d1ChannelLast && this._d1ChannelLast.get(String(name).toLowerCase());
        if (exact) return exact * 1000;
        if (!Array.isArray(buckets)) return 0;

        const anchor = Math.floor(
            (this._geohashActivityFetchedAt || Date.now()) / 1000);

        for (let h = 0; h < buckets.length && h < 24; h++) {
            if ((buckets[h] || 0) > 0) {

                return (anchor - (h + 1) * 3600) * 1000;
            }
        }
        return 0;
    },

    _channelNameHidden(name) {
        return typeof this.hasBlockedKeyword === 'function' && this.hasBlockedKeyword(String(name || ''), '', '');
    },

    _gxCellNameHidden(gh) {
        const key = String(gh || '').toLowerCase();
        if (!key) return false;
        const saved = this.pinnedChannels ? [...this.pinnedChannels].some((x) => String(x).toLowerCase() === key) : false;
        if (saved) return false;
        if (this._channelNameHidden(key)) return true;
        const label = this._gxPlaces && typeof this._gxPlaceLabel === 'function' ? this._gxPlaceLabel(key) : '';
        return !!label && this._channelNameHidden(label);
    },

    _discoveryRefreshForFilters() {
        if (!this.channels || typeof this._dropBlockedChannelRow !== 'function') return;
        const joined = this.userJoinedChannels || new Set();
        let dropped = false;
        for (const key of Array.from(this.channels.keys())) {
            if (!key || joined.has(key) || key === this.currentChannel || key === this.currentGeohash || !this._channelNameHidden(key)) continue;
            const entry = this.channels.get(key) || {};
            this._dropBlockedChannelRow(entry.channel || key, entry.geohash || '');
            dropped = true;
        }
        if (dropped && typeof this.updateViewMoreButton === 'function') this.updateViewMoreButton('channelList');
    },

    // The relay proxy pool relies on D1 instead of relay backfill, so this is how the sidebar learns of active channels.
    _populateSidebarFromD1Activity() {
        if (!this._getApiHost()) return [];
        // Never fewer than the collapsed row budget, so every visible row can carry a badge.
        const expanded = this.listExpansionStates && this.listExpansionStates.get('channelList');
        const SIDEBAR_DISCOVER_LIMIT = Math.max(
            this.COLLAPSED_LIST_VISIBLE, expanded ? 120 : 30);
        const added = [];
        const candidates = [];
        const consider = (name, buckets) => {
            const nm = String(name).toLowerCase();
            if (!window.NymChannelName.isChannelName(nm)) return;
            const ts = this._d1ChannelLastActivityMs(nm, buckets);
            const key = '#' + nm;
            const covered = () => typeof this._fmCovers === 'function' && this._fmCovers(key, ts);
            if (this.channels.has(nm)) {
                if (ts > (this.channelLastActivity.get(key) || 0) && !covered()) {
                    this.channelLastActivity.set(key, ts);
                }
                return;
            }
            if (this.isChannelBlocked(nm, nm) || this._channelNameHidden(nm)) return;
            if (covered()) return;
            candidates.push({ nm, key, ts });
        };
        if (this._geohashD1Activity) this._geohashD1Activity.forEach((b, n) => { if (this.isValidGeohash(n)) consider(n, b); });
        if (this._namedChannelActivity) this._namedChannelActivity.forEach((b, n) => { if (!this.isValidGeohash(n)) consider(n, b); });
        candidates.sort((a, b) => b.ts - a.ts);
        this._withBulkChannelAdd(() => {
            for (let i = 0; i < candidates.length && i < SIDEBAR_DISCOVER_LIMIT; i++) {
                const c = candidates[i];
                this.addChannelToList(c.nm, c.nm);
                if (c.ts > 0) this.channelLastActivity.set(c.key, c.ts);
                added.push(c.nm);
            }
        });
        if (added.length) this._persistUnreadCounts();
        this._scheduleChannelSort();
        return added;
    },

    // Discovery activity includes spam, so seed badges from the spam-aware buckets instead.
    async _fetchUnreadBucketsFor(names) {
        if (!Array.isArray(names) || names.length === 0) return;
        if (typeof this._storageApiRequest !== 'function') return;
        if (!this._d1UnreadBuckets) this._d1UnreadBuckets = new Map();
        const missing = names.filter(n => n && !this._d1UnreadBuckets.has(n));
        if (missing.length === 0) return;
        try {
            const data = await this._storageApiRequest('channel-activity', { channels: missing }, false);
            if (!data) return;
            this._mergeUnreadBuckets(data);
            this._seedUnreadFromD1Activity();
        } catch (_) { }
    },

    _seedUnreadFromD1Activity() {
        const act = this._d1UnreadBuckets;
        if (!act || act.size === 0 || !this.channels) return;
        if (!this.channelLastRead) this.channelLastRead = new Map();
        let changed = false;
        const seedKey = (unreadKey) => {
            const standing = this.unreadCounts.get(unreadKey) || 0;
            const count = this._publicUnreadCount(unreadKey);
            if (count === standing) return;
            this._setUnreadCount(unreadKey, count);
            this._renderUnreadBadge(unreadKey, count);
            changed = true;
        };
        this.channels.forEach((value) => {
            if (!value) return;
            const name = String(value.geohash || value.channel || '').toLowerCase();
            if (!name) return;
            if (this.blockedChannels && this.blockedChannels.has(name)) return;
            if (this._channelIsOnScreen('#' + name)) return;
            seedKey('#' + name);
        });
        if (changed) this._persistUnreadCounts();
    },

    _noteChannelHistoryLoaded(names) {
        if (!this._channelHistoryLoaded) this._channelHistoryLoaded = new Set();
        for (const n of names || []) if (n) this._channelHistoryLoaded.add(String(n).toLowerCase());
    },

    _channelHistoryKnown(key) {
        if (!this._channelHistoryLoaded || typeof key !== 'string') return false;
        return this._channelHistoryLoaded.has((key.charAt(0) === '#' ? key.slice(1) : key).toLowerCase());
    },

    _isPublicUnreadKey(key) {
        return typeof key === 'string' && !!key && !key.startsWith('pm-') && !key.startsWith('group-');
    },

    _publicUnreadCount(key) {
        const cached = this.messages && this.messages.get(key);
        if (Array.isArray(cached) && cached.length > 0) return this._recomputeUnreadCount(key);
        const saved = (this.unreadCounts && this.unreadCounts.get(key)) || 0;
        return saved && !this._channelHistoryKnown(key) && this._unreadCountStillValid(key) ? saved : 0;
    },

    _unreadOwnKeys() {
        const now = Date.now();
        const c = this._unreadOwnCache;
        if (c && c.pk === this.pubkey && now - c.at < 5000) return c.keys;
        const keys = new Set();
        if (this.pubkey) keys.add(this.pubkey);
        try {
            const A = typeof window !== 'undefined' ? window.NymAccounts : null;
            const idx = A && typeof A.read === 'function' ? A.read() : null;
            if (idx && Array.isArray(idx.accounts)) for (const a of idx.accounts) if (a && typeof a.pubkey === 'string' && a.pubkey) keys.add(a.pubkey);
        } catch (_) { }
        this._unreadOwnCache = { pk: this.pubkey, at: now, keys };
        return keys;
    },

    _unreadOwnKey(pk) {
        return !!pk && this._unreadOwnKeys().has(pk);
    },

    // Under column view this is the focused, visible, bottom-pinned column (as in _cvMarkColumnRead).
    _channelIsOnScreen(unreadKey) {
        if (typeof document !== 'undefined' && document.hidden) return false;
        if (this._cvActive) {
            const col = typeof this._cvColumnForKey === 'function'
                ? this._cvColumnForKey(unreadKey) : null;
            return !!col && this._cvFocusedId === col.id && col._atBottom !== false;
        }
        if (this.inPMMode) return false;
        return unreadKey === (this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel);
    },

    async fetchNamedChannelActivityFromD1() {
        if (!this._getApiHost || !this._getApiHost()) return;
        if (typeof this._storageApiRequest !== 'function') return;
        const now = Date.now();
        if (this._namedActivityFetchedAt && now - this._namedActivityFetchedAt < 30000) return;
        this._namedActivityFetchedAt = now;
        const names = new Set();
        this.channels.forEach((value) => {
            const nm = value ? String(value.geohash || value.channel || '').toLowerCase() : '';
            if (nm && !this.isValidGeohash(nm)) names.add(nm);
        });
        const list = [...names];
        try {
            if (!this._namedChannelActivity) this._namedChannelActivity = new Map();
            if (!this._d1ChannelLast) this._d1ChannelLast = new Map();
            const [discovered, known] = await Promise.all([
                this._storageApiRequest('channel-active-named', {}, false).catch(() => null),
                list.length ? this._storageApiRequest('channel-activity', { channels: list }, false).catch(() => null) : null
            ]);

            const hasDiscovered = discovered && discovered.activity && Object.keys(discovered.activity).length > 0;
            const target = hasDiscovered ? new Map() : this._namedChannelActivity;
            if (discovered && discovered.activity && typeof discovered.activity === 'object') {
                for (const [name, buckets] of Object.entries(discovered.activity)) {
                    if (Array.isArray(buckets) && !this.isValidGeohash(name)) {
                        target.set(String(name).toLowerCase(), buckets);
                    }
                }
            }
            this._mergeD1Last(discovered && discovered.last);
            this._namedChannelActivity = target;
            // Spam-aware activity feeds unread floors only.
            this._mergeUnreadBuckets(known);
            const added = this._populateSidebarFromD1Activity();
            this._seedUnreadFromD1Activity();
            this._fetchUnreadBucketsFor(added);
        } catch (_) {
            this._namedActivityFetchedAt = 0;
        }
    },

    setGeohashActiveWindow(hours) {
        const parsed = parseInt(hours, 10);
        const h = window.NymGeoExplore ? window.NymGeoExplore.normalizeWindowHours(parsed) : 24;
        this._geohashActiveWindowHours = h;
        document.querySelectorAll('.geohash-window-btn').forEach(b => {
            const on = parseInt(b.dataset.hours, 10) === h;
            b.classList.toggle('active', on);
            b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', on ? 'true' : 'false');
        });
        document.querySelectorAll('.geohash-window-select').forEach(s => {
            if (parseInt(s.value, 10) !== h) s.value = String(h);
        });
        if (this.geohashMap) {
            this.geohashMap.updatePoints();
        }
        if (typeof this._gxRenderLists === 'function') this._gxRenderLists();
    },

    async selectGeohashChannel(channel) {
        this.selectedGeohash = channel.geohash.toLowerCase();

        const infoPanel = document.getElementById('geohashInfoPanel');
        const infoTitle = document.getElementById('geohashInfoTitle');
        const infoContent = document.getElementById('geohashInfoContent');
        const joinBtn = document.getElementById('geohashJoinBtn');

        infoTitle.textContent = `#${channel.geohash.toLowerCase()}`;

        const distance = this.userLocation ?
            this.calculateDistance(this.userLocation.lat, this.userLocation.lng, channel.lat, channel.lng).toFixed(1) + ' km away' :
            '';

        let locationInfo = 'Loading location...';
        infoContent.innerHTML = `
<div class="geohash-info-item">
    <strong>Coordinates:</strong> ${channel.lat.toFixed(4)}, ${channel.lng.toFixed(4)}
</div>
<div class="geohash-info-item" id="locationInfoItem">
    <strong>Location:</strong> ${locationInfo}
</div>
${distance ? `<div class="geohash-info-item"><strong>Distance:</strong> ${distance}</div>` : ''}
<div class="geohash-info-item">
    <strong>Messages:</strong> <span id="geohashInfoMessages">${Number(channel.messages) || 0}</span>
</div>
`;

        if (channel.isJoined) {
            joinBtn.textContent = 'Go to Channel';
        } else {
            joinBtn.textContent = 'Join Channel';
        }

        joinBtn.onclick = () => {
            this.joinSelectedGeohash();
        };

        infoPanel.style.display = 'flex';
        if (typeof this._gxAfterSelect === 'function') this._gxAfterSelect(channel);

        const selected = this.selectedGeohash;
        let place = '';
        try {
            place = await this._resolveGeohashPlaceName(selected);
        } catch (_) {
            place = await this._geoPlaceFallbackLabel(selected);
        }
        if (this.selectedGeohash !== selected) return;
        locationInfo = place || this.getGeohashLocation(selected) || 'Unknown location';
        const locationInfoItem = document.getElementById('locationInfoItem');
        if (locationInfoItem) {
            locationInfoItem.innerHTML = `<strong>Location:</strong> <span data-no-i18n>${this.escapeHtml(locationInfo)}</span>`;
        }

    },

    shareChannel(channelOverride) {
        const channel = (typeof channelOverride === 'string' && channelOverride) || this.currentChannel || 'nymchat';
        this.openShareSheet(this._shareTargetChannel(channel));
    },

    copyShareUrl() {
        const input = document.getElementById('shareUrlInput');
        input.select();

        navigator.clipboard.writeText(input.value).then(() => {
            const btn = document.querySelector('.copy-url-btn');
            const originalText = btn.textContent;
            btn.textContent = 'COPIED!';
            btn.classList.add('copied');

            setTimeout(() => {
                btn.textContent = originalText;
                btn.classList.remove('copied');
            }, 2000);
        }).catch(err => {
            this.displaySystemMessage('Failed to copy URL');
        });
    },

    isValidGeohash(str) {
        return this.geohashRegex.test(str.toLowerCase());
    },

    _channelGlyphSvg(geohash, size) {
        const px = size || 16;
        const body = geohash
            ? '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle>'
            : '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>';
        return `<svg class="channel-glyph" viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
    },

    _ensureChannelTile(item) {
        if (!item || !item.closest('#channelList') || item.querySelector(':scope > .channel-tile')) return;
        const tile = document.createElement('span');
        tile.className = 'channel-tile';
        tile.setAttribute('aria-hidden', 'true');
        tile.innerHTML = this._channelGlyphSvg(!!this.channelGeohashKey(item.dataset.channel, item.dataset.geohash), 10);
        item.insertBefore(tile, item.firstChild);
    },

    _channelKeyIsGeohash(key) {
        const name = String(key || '').replace(/^#+/, '');
        return !!name && this.isValidGeohash(name);
    },

    // Derived from the name rather than trusting callers, many of which pass a named channel as the geohash.
    channelGeohashKey(channel, geohash) {
        const g = this.sanitizeChannelName(geohash || '');
        if (g && this.isValidGeohash(g)) return g;
        const c = this.sanitizeChannelName(channel || '');
        return (c && this.isValidGeohash(c)) ? c : '';
    },

    // Geohash channels use kind 20000 + `g` tag; named channels use kind 23333 + `d` tag.
    channelWire(channelKey) {
        const isGeohash = !!channelKey && this.isValidGeohash(channelKey);
        return {
            isGeohash,
            kind: isGeohash ? 20000 : 23333,
            tag: isGeohash ? 'g' : 'd'
        };
    },

    handleChannelSearch(searchTerm) {
        const term = this.sanitizeChannelName(searchTerm.trim());
        const resultsDiv = document.getElementById('channelSearchResults');

        this.filterChannels(term);

        if (term.length > 0) {
            const isGeohash = this.isValidGeohash(term);
            const exists = Array.from(this.channels.keys()).some(k => k.toLowerCase() === term);

            resultsDiv.innerHTML = '';

            if (isGeohash && !exists) {
                const location = this._geoPlaceLabel(term) || 'Unknown location';
                const prompt = document.createElement('div');
                prompt.className = 'search-create-prompt';
                prompt.innerHTML = `
        <span>Join geohash channel "${term}" (${this.escapeHtml(location)})</span>
    `;
                prompt.onclick = async () => {
                    this.addChannel(term, term);
                    this.switchChannel(term, term);
                    this.userJoinedChannels.add(term);
                    document.getElementById('channelSearch').value = '';
                    resultsDiv.innerHTML = '';
                    this.filterChannels('');
                    this.saveUserChannels();
                };
                resultsDiv.appendChild(prompt);
            } else if (!isGeohash && !exists) {
                const prompt = document.createElement('div');
                prompt.className = 'search-create-prompt';
                prompt.innerHTML = `
        <span>Join channel "${term}"</span>
    `;
                prompt.onclick = async () => {
                    this.addChannel(term, term);
                    this.switchChannel(term, term);
                    this.userJoinedChannels.add(term);
                    document.getElementById('channelSearch').value = '';
                    resultsDiv.innerHTML = '';
                    this.filterChannels('');
                    this.saveUserChannels();
                };
                resultsDiv.appendChild(prompt);
            }
        } else {
            resultsDiv.innerHTML = '';
        }
    },

    sanitizeChannelName(name) {
        return window.NymChannelName.sanitizeChannelName(name);
    },

    truncateText(text, max) {
        const s = typeof text === 'string' ? text : String(text ?? '');
        if (s.length <= max) return s;
        let end = max;
        const last = s.charCodeAt(end - 1);
        if (last >= 0xD800 && last <= 0xDBFF) end--;
        return s.slice(0, end);
    },

    isValidChannelTag(value) {
        return typeof value === 'string' && value.length > 0 && !/\s/.test(value);
    },

    isValidBotChannelEvent(event) {
        if (!event || !Array.isArray(event.tags)) return false;
        if (event.kind !== 20000 && event.kind !== 23333) return true;
        const tagName = event.kind === 20000 ? 'g' : 'd';
        const tag = event.tags.find(t => Array.isArray(t) && t[0] === tagName);
        return !!tag && this.isValidChannelTag(tag[1]);
    },

    _pushNavigation(entry) {
        if (this._navigating) return;
        const current = this.navigationHistory[this.navigationIndex];
        if (current && current.type === entry.type) {
            if (entry.type === 'channel' && current.channel === entry.channel && current.geohash === entry.geohash) return;
            if (entry.type === 'pm' && current.pubkey === entry.pubkey) return;
            if (entry.type === 'group' && current.groupId === entry.groupId) return;
            if (entry.type === 'thread' && current.rootId === entry.rootId) return;
            if (entry.type === 'mesh') return;
        }
        this.navigationHistory = this.navigationHistory.slice(0, this.navigationIndex + 1);
        if (!this._navSession) this._navSession = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        this._navSeq = (this._navSeq || 0) + 1;
        this.navigationHistory.push(Object.assign({}, entry, { _navId: this._navSession + ':' + this._navSeq }));
        if (this.navigationHistory.length > 50) {
            this.navigationHistory.shift();
        }
        this.navigationIndex = this.navigationHistory.length - 1;
        try { history.pushState(this._navState(), ''); } catch { }
        this._updateNavButtons();
    },

    _navState() {
        const entry = this.navigationHistory[this.navigationIndex];
        return { _nym_nav: this.navigationIndex, _nym_nav_id: entry ? entry._navId : null };
    },

    _navPop(state) {
        if (!state || typeof state !== 'object' || !state._nym_nav_id) return false;
        const target = this.navigationHistory.findIndex((e) => e && e._navId === state._nym_nav_id);
        if (target < 0 || target === this.navigationIndex) return false;
        this.navigationIndex = target;
        this._navigateTo(this.navigationHistory[target]);
        this._updateNavButtons();
        return true;
    },

    navigateBack() {
        if (this.navigationIndex <= 0) return;
        this.navigationIndex--;
        this._navigateTo(this.navigationHistory[this.navigationIndex]);
        try { history.replaceState(this._navState(), ''); } catch { }
        this._updateNavButtons();
    },

    navigateForward() {
        if (this.navigationIndex >= this.navigationHistory.length - 1) return;
        this.navigationIndex++;
        this._navigateTo(this.navigationHistory[this.navigationIndex]);
        try { history.replaceState(this._navState(), ''); } catch { }
        this._updateNavButtons();
    },

    _navigateTo(entry) {
        if (!entry || typeof entry !== 'object' || !entry.type) return;
        const jump = !!entry._navId && this._navJumpId === entry._navId;
        this._navJumpId = null;
        this._navigating = true;
        try {
            if (entry.type === 'mesh') {
                if (typeof this.openMeshPanel === 'function') this.openMeshPanel();
                return;
            }
            if (this._meshPageOpen && typeof this.closeMeshPage === 'function') this.closeMeshPage();
            if (entry.type === 'thread') {
                if (typeof this._navOpenThread === 'function') this._navOpenThread(entry);
                return;
            }
            const at = this.activeThread;
            const same = entry.type === 'pm' && (this._anonThreadClosing === entry.pubkey
                || !!(at && at.ctx && at.ctx.pubkey === entry.pubkey && typeof this._threadAnonLane === 'function' && this._threadAnonLane(at)));
            const focused = this._cvActive ? (this._cvColumns || []).find(c => c.id === this._cvFocusedId) : null;
            const key = focused && typeof this._cvColKey === 'function' ? this._cvColKey(this._cvNormaliseDesc(entry)) : null;
            const elsewhere = !!focused && typeof this._cvColKey === 'function' && key !== focused.key;
            const go = () => {
                if (!elsewhere && typeof this.closeThreadView === 'function') this.closeThreadView({ nav: false });
                if (entry.type === 'channel') {
                    this.switchChannel(entry.channel, entry.geohash);
                } else if (entry.type === 'pm') {
                    this.openUserPM(entry.nym, entry.pubkey);
                } else if (entry.type === 'group') {
                    this.openGroup(entry.groupId);
                }
                const landed = this.activeThread;
                if (jump && elsewhere && landed && landed.ctx && landed.ctx.storageKey === key && typeof this.closeThreadView === 'function') this.closeThreadView({ nav: false });
            };
            if (typeof this._threadQuietClose === 'function') this._threadQuietClose(same ? entry.pubkey : null, go);
            else go();
        } finally {
            this._navigating = false;
        }
    },

    _updateNavButtons() {
        const backBtn = document.getElementById('channelBackBtn');
        const fwdBtn = document.getElementById('channelForwardBtn');
        if (backBtn) backBtn.disabled = this.navigationIndex <= 0;
        if (fwdBtn) fwdBtn.disabled = this.navigationIndex >= this.navigationHistory.length - 1;
        const phoneBack = document.getElementById('phoneBackBtn');
        if (phoneBack && phoneBack.hidden !== this.navigationIndex <= 0) phoneBack.hidden = this.navigationIndex <= 0;
    },

    discoverChannels() {
        if (this.settings.groupChatPMOnlyMode) return;

        const allChannels = [];

        this.commonGeohashes.forEach(geohash => {
            if (!this.channels.has(geohash) && !this.userJoinedChannels.has(geohash)) {
                allChannels.push({
                    name: geohash,
                    geohash: geohash,
                    type: 'geo',
                    sortKey: Math.random()
                });
            }
        });

        allChannels.sort((a, b) => a.sortKey - b.sortKey);

        this._withBulkChannelAdd(() => {
            allChannels.forEach(channel => {
                this.addChannel(channel.name, channel.geohash);
            });
        });
    },

    rerenderCurrentView() {
        const container = document.getElementById('messagesContainer');
        if (!container) return;

        if (this.inPMMode) {
            const conversationKey = this.currentGroup
                ? this.getGroupConversationKey(this.currentGroup)
                : this.currentPM;
            if (conversationKey) {
                this.renderMessagesWithVirtualScroll(container, conversationKey, false, true);
            }
        } else {
            const storageKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
            if (storageKey) {
                this.renderMessagesWithVirtualScroll(container, storageKey, false);
            }
        }
    },

    filterChannels(searchTerm) {
        const items = document.querySelectorAll('.channel-item');
        const term = searchTerm.toLowerCase();

        const wrapper = document.getElementById('channelSearchWrapper');
        if (wrapper) {
            wrapper.classList.toggle('has-value', term.length > 0);
        }

        items.forEach(item => {
            // Match on the row's identity, not its text, which includes the location subline.
            const key = (item.dataset.geohash || item.dataset.channel || '').toLowerCase();
            const channelName = key ? `#${key}` : '';
            if (!window.NymChannelName.isChannelName(key)) {
                item.style.display = 'none';
                item.classList.add('search-hidden');
            } else if (term.length === 0 || channelName.includes(term)) {
                item.style.display = 'flex';
                item.classList.remove('search-hidden');
            } else {
                item.style.display = 'none';
                item.classList.add('search-hidden');
            }
        });
        this.applyHiddenChannels();
        this.updateViewMoreButton('channelList');
    },

    filterUsers(searchTerm) {
        this.userSearchTerm = searchTerm;
        this.updateUserList();

        const wrapper = document.getElementById('userSearchWrapper');
        if (wrapper) {
            wrapper.classList.toggle('has-value', searchTerm.length > 0);
        }
    },

    togglePin(channel, geohash) {
        if ((geohash || channel) === 'nymchat') {
            this.displaySystemMessage('#nymchat is always at the top');
            return;
        }

        const key = geohash || channel;

        if (this.pinnedChannels.has(key)) {
            this.pinnedChannels.delete(key);
        } else {
            this.pinnedChannels.add(key);
        }

        this.savePinnedChannels();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.updateChannelPins();
        this.sortChannelsByActivity();
        this._refreshFavoriteChannelBtn();
    },

    _refreshFavoriteChannelBtn() {
        if (typeof this._refreshCallButtons === 'function') this._refreshCallButtons();
        const btn = document.getElementById('favoriteChannelBtn');
        if (!btn) return;
        const key = this.currentGeohash || this.currentChannel;
        const inChannel = !this.inPMMode && !!key;
        if (!inChannel) {
            btn.style.display = 'none';
            return;
        }
        btn.style.display = 'block';
        if (key === 'nymchat') {
            btn.disabled = true;
            btn.classList.remove('active');
            btn.title = typeof this.uiText === 'function' ? this.uiText('#nymchat is always at the top') : '#nymchat is always at the top';
            btn.setAttribute('aria-label', btn.title);
            return;
        }
        btn.disabled = false;
        const isFav = this.pinnedChannels && this.pinnedChannels.has(key);
        btn.classList.toggle('active', !!isFav);
        const favLabel = isFav ? 'Unfavorite channel' : 'Favorite channel';
        btn.title = typeof this.uiText === 'function' ? this.uiText(favLabel) : favLabel;
        btn.setAttribute('aria-label', btn.title);
    },

    toggleFavoriteCurrentChannel() {
        if (this.inPMMode) return;
        const channel = this.currentChannel;
        const geohash = this.currentGeohash;
        if (!channel && !geohash) return;
        this.togglePin(channel, geohash);
        this._refreshFavoriteChannelBtn();
    },

    updateChannelPins() {
        let flipped = false;
        document.querySelectorAll('.channel-item').forEach(item => {
            let key;

            const channel = item.dataset.channel;
            const geohash = item.dataset.geohash;
            key = geohash || channel;

            this._ensureChannelTile(item);
            const pinBtn = item.querySelector('.pin-btn');

            const pin = this.pinnedChannels.has(key);
            if (item.classList.contains('pinned') !== pin && item.closest && item.closest('#channelList')) flipped = true;
            if (pin) {
                item.classList.add('pinned');
                if (pinBtn) pinBtn.classList.add('pinned');
            } else {
                item.classList.remove('pinned');
                if (pinBtn) pinBtn.classList.remove('pinned');
            }
        });
        if (flipped) this._sbSoon('channelList');
    },

    savePinnedChannels() {
        try { localStorage.setItem('nym_pinned_channels', JSON.stringify(Array.from(this.pinnedChannels))); } catch (_) { }
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
    },

    loadPinnedChannels() {
        if (localStorage.getItem('nym_pinned_channels')) {
            this._scheduleIdle(() => {
                this.updateChannelPins();
                this.sortChannelsByActivity();
            });
        }
    },

    toggleHideChannel(channel, geohash) {
        if ((geohash || channel) === 'nymchat') {
            this.displaySystemMessage('#nymchat cannot be hidden');
            return;
        }

        const key = geohash || channel;
        const hiding = !this.hiddenChannels.has(key);

        if (this.hiddenChannels.has(key)) {
            this.hiddenChannels.delete(key);
        } else {
            if (typeof this._privacyFitsWith === 'function' && !this._privacyFitsWith('hiddenChannels', key)) return;
            this.hiddenChannels.add(key);
        }

        this.saveHiddenChannels();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.applyHiddenChannels();
        if (hiding && typeof this.showUndoToast === 'function') {
            const text = (typeof this.uiText === 'function' ? this.uiText('#{channel} hidden') : '#{channel} hidden').replace('{channel}', key);
            this.showUndoToast(text, () => {
                if (this.hiddenChannels.has(key)) this.toggleHideChannel(channel, geohash);
            });
        }
    },

    _withBulkChannelAdd(fn) {
        const outer = !this._bulkChannelAdd;
        if (outer) this._bulkChannelAdd = true;
        try {
            return fn();
        } finally {
            // Never leave the flag set on a throw, or later addChannel calls stop refreshing pins and hidden state.
            if (outer) this._flushBulkChannelAdd();
        }
    },

    // Runs the per-add sidebar refreshes that _bulkChannelAdd suppressed.
    _flushBulkChannelAdd() {
        this._bulkChannelAdd = false;
        this.updateChannelPins();
        this.applyHiddenChannels();
        // After applyHiddenChannels, so overflow marking sees settled display state.
        this.updateViewMoreButton('channelList');
        if (typeof this.refreshChannelAutocompleteIfOpen === 'function') {
            this.refreshChannelAutocompleteIfOpen();
        }
    },

    // Rows a collapsed list shows before "View N more...".
    COLLAPSED_LIST_VISIBLE: 20,

    _sbRowShown(el) {
        return !el.classList.contains('search-hidden')
            && el.style.display !== 'none'
            && !el.classList.contains('cf-hidden-row')
            && !el.classList.contains('cl-locked-row');
    },

    _sbModel() {
        const g = typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : null);
        return g && g.NymSidebarMore ? g.NymSidebarMore : null;
    },

    _sbText(text, args) {
        if (typeof this.uiText === 'function') return this.uiText(text, args);
        return args ? String(text).replace(/\{(\w+)\}/g, (m, k) => (args[k] != null ? String(args[k]) : m)) : text;
    },

    _sbShown(listId) {
        const v = this.listExpansionStates ? this.listExpansionStates.get(listId) : 0;
        return typeof v === 'number' && v > this.COLLAPSED_LIST_VISIBLE ? v : this.COLLAPSED_LIST_VISIBLE;
    },

    _sbStore(listId, shown) {
        if (!this.listExpansionStates) this.listExpansionStates = new Map();
        const M = this._sbModel();
        const keep = M ? M.store(shown) : (shown > this.COLLAPSED_LIST_VISIBLE ? shown : 0);
        if (keep) this.listExpansionStates.set(listId, keep);
        else this.listExpansionStates.delete(listId);
    },

    _sbSearching(list) {
        const sec = list ? list.parentNode : null;
        const wrapper = sec && typeof sec.querySelector === 'function' ? sec.querySelector('.search-input-wrapper') : null;
        const input = wrapper ? wrapper.querySelector('.search-input') : null;
        return !!(input && typeof input.value === 'string' && input.value.trim().length > 0);
    },

    _sbRowEl(listId) {
        const list = document.getElementById(listId);
        const sec = list ? list.parentNode : null;
        const row = sec && typeof sec.querySelector === 'function' ? sec.querySelector(`.sb-more-row[data-more-for="${listId}"]`) : null;
        if (row && !row._sbBound) {
            row._sbBound = true;
            row.addEventListener('click', (e) => {
                const t = e.target && typeof e.target.closest === 'function' ? e.target : null;
                if (!t) return;
                if (t.closest('.sb-less')) { this._sbMore(listId, 'less'); return; }
                if (t.closest('.sb-more')) this._sbMore(listId, 'more');
            });
        }
        return row;
    },

    _sbMoreRow(listId, win) {
        if (!this._sbLast) this._sbLast = new Map();
        this._sbLast.set(listId, win);
        const row = this._sbRowEl(listId);
        if (!row) return;
        const buttons = win && Array.isArray(win.buttons) ? win.buttons : [];
        const go = buttons.find((b) => b.kind !== 'less') || null;
        const back = buttons.some((b) => b.kind === 'less');
        if (row.hidden !== (!go && !back)) row.hidden = !go && !back;
        const more = row.querySelector('.sb-more');
        const less = row.querySelector('.sb-less');
        if (more) {
            if (more.hidden !== !go) more.hidden = !go;
            let t = '';
            if (go) {
                const n = typeof this.abbreviateNumber === 'function' ? this.abbreviateNumber(go.n) : go.n;
                t = go.kind === 'view' ? this._sbText('View {n} more...', { n }) : this._sbText('Show {n} more...', { n });
            }
            if (more.textContent !== t) more.textContent = t;
        }
        if (less) {
            if (less.hidden !== !back) less.hidden = !back;
            const lt = back ? this._sbText('Show less') : '';
            if (less.textContent !== lt) less.textContent = lt;
        }
    },

    _sbRank(el) {
        const c = el.classList;
        if (c.contains('pm-item')) return c.contains('chat-pinned') ? -2 : 0;
        if (!c.contains('channel-item')) return 0;
        if (el.dataset.geohash === 'nymchat' || el.dataset.channel === 'nymchat') return -4;
        if (c.contains('pinned')) return -3;
        if (c.contains('active')) return -2;
        return c.contains('has-unread') ? -1 : 0;
    },

    _sbPainted(els) {
        const rank = els.map((el) => this._sbRank(el));
        if (!rank.some((r) => r !== 0)) return els;
        return els.map((el, i) => i).sort((a, b) => (rank[a] - rank[b]) || (a - b)).map((i) => els[i]);
    },

    _sbMoreApply(listId) {
        const list = document.getElementById(listId);
        if (!list) return;
        const M = this._sbModel();
        const rows = this._sbPainted(Array.from(list.querySelectorAll('.list-item')).filter((el) => this._sbRowShown(el)));
        const searching = this._sbSearching(list);
        const shown = this._sbShown(listId);
        const win = M ? M.window(rows.length, shown, { searching }) : { shown, visible: rows.length, hidden: 0, buttons: [] };
        if (!searching) this._sbStore(listId, win.shown);
        const cut = new Set(rows.slice(win.visible));
        const a = document.activeElement;
        const lost = !!a && (cut.has(a) || (typeof a.closest === 'function' && cut.has(a.closest('.list-item'))));
        list.querySelectorAll('.list-overflow').forEach((el) => { if (!cut.has(el)) el.classList.remove('list-overflow'); });
        cut.forEach((el) => { if (!el.classList.contains('list-overflow')) el.classList.add('list-overflow'); });
        const collapsed = cut.size > 0;
        if (list.classList.contains('list-collapsed') !== collapsed) list.classList.toggle('list-collapsed', collapsed);
        this._sbMoreRow(listId, win);
        if (!lost) return;
        const row = this._sbRowEl(listId);
        const go = row ? row.querySelector('.sb-more') : null;
        if (go && !go.hidden && typeof go.focus === 'function') go.focus({ preventScroll: true });
    },

    _sbHeadVar() {
        const sc = document.getElementById('sidebar');
        const h = sc && typeof sc.querySelector === 'function' ? sc.querySelector(':scope > .sidebar-header') : null;
        if (!sc || !h || typeof h.getBoundingClientRect !== 'function') return;
        const top = sc.getBoundingClientRect().top;
        const height = h.getClientRects().length ? Math.max(0, h.getBoundingClientRect().bottom - top) : 0;
        const want = Math.round(height) + 'px';
        if (sc.style.getPropertyValue('--ps-head') !== want) sc.style.setProperty('--ps-head', want);
    },

    _sbMore(listId, kind) {
        const M = this._sbModel();
        const win = this._sbLast ? this._sbLast.get(listId) : null;
        const next = M && win ? M.press(win, kind) : null;
        if (next == null) return;
        this._sbStore(listId, next);
        const row = this._sbRowEl(listId);
        const back = row ? row.querySelector('.sb-less') : null;
        const fwd = row ? row.querySelector('.sb-more') : null;
        const refocus = !!back && document.activeElement === back;
        const handoff = kind !== 'less' && !!fwd && document.activeElement === fwd;
        if (kind === 'less') {
            const list = document.getElementById(listId);
            const sec = list ? list.parentNode : null;
            const title = sec && typeof sec.querySelector === 'function' ? sec.querySelector('.nav-title') : null;
            this._sbHeadVar();
            if (title && typeof title.scrollIntoView === 'function') title.scrollIntoView({ block: 'nearest' });
        } else if (listId === 'channelList') {
            if (typeof this._seedUnreadFromD1Activity === 'function') this._seedUnreadFromD1Activity();
            this._geohashActivityFetchedAt = 0;
            this._namedActivityFetchedAt = 0;
            if (typeof this.fetchGeohashActivityFromD1 === 'function') this.fetchGeohashActivityFromD1().catch(() => { });
            if (typeof this.fetchNamedChannelActivityFromD1 === 'function') this.fetchNamedChannelActivityFromD1().catch(() => { });
        }
        if (listId === 'userListContent') {
            this._userListSig = '';
            if (typeof this._doUpdateUserList === 'function') this._doUpdateUserList();
        } else {
            this._sbMoreApply(listId);
        }
        const go = refocus && row ? row.querySelector('.sb-more') : null;
        if (go && !go.hidden && typeof go.focus === 'function') go.focus({ preventScroll: true });
        if (handoff && fwd.hidden && back && !back.hidden && typeof back.focus === 'function') back.focus({ preventScroll: true });
    },

    applyHiddenChannels() {
        let moved = false;
        const show = (item, value) => {
            if ((item.style.display === 'none') !== (value === 'none')) moved = true;
            item.style.display = value;
        };
        document.querySelectorAll('.channel-item').forEach(item => {
            const channel = item.dataset.channel;
            const geohash = item.dataset.geohash;
            const key = geohash || channel;

            if (item.classList.contains('search-hidden')) {
                return;
            }

            if (key === 'nymchat' || item.classList.contains('active')) {
                show(item, '');
                return;
            }

            if (this.hiddenChannels.has(key)) {
                show(item, 'none');
                return;
            }

            if (this.hideNonPinned && !this.pinnedChannels.has(key)) {
                show(item, 'none');
                return;
            }

            show(item, '');
        });
        if (moved && !this._bulkChannelAdd) this.updateViewMoreButton('channelList');
    },

    saveHiddenChannels() {
        try { localStorage.setItem('nym_hidden_channels', JSON.stringify(Array.from(this.hiddenChannels))); } catch (_) { }
        if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
    },

    loadHiddenChannels() {
        this.hideNonPinned = localStorage.getItem('nym_hide_non_pinned') === 'true';
        this._scheduleIdle(() => this.applyHiddenChannels());
    },

    saveBlockedChannels() {
        try { localStorage.setItem('nym_blocked_channels', JSON.stringify(Array.from(this.blockedChannels))); } catch (_) { }
        if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
    },

    isChannelBlocked(channel, geohash) {
        const key = geohash || channel;
        return this.blockedChannels.has(key);
    },

    blockChannel(channel, geohash) {
        const key = geohash || channel;
        if (typeof this._privacyFitsWith === 'function' && !this._privacyFitsWith('blockedChannels', key)) return false;
        this.blockedChannels.add(key);
        this.saveBlockedChannels();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this._dropBlockedChannelRow(channel, geohash);
        this.updateViewMoreButton('channelList');
        return true;
    },

    _dropBlockedChannelRow(channel, geohash) {
        const key = geohash || channel;
        const selector = geohash ?
            `[data-geohash="${geohash}"]` :
            `[data-channel="${channel}"][data-geohash=""]`;
        const element = document.querySelector(selector);
        if (element) {
            element.remove();
        }

        this.channels.delete(key);
        this._noteChannelsChanged();
        if (this.unreadCounts) this._setUnreadCount(geohash ? `#${geohash}` : channel, 0);

        if ((this.currentChannel === channel && this.currentGeohash === geohash) ||
            (geohash && this.currentGeohash === geohash)) {
            this.switchChannel('nymchat', 'nymchat');
        }
    },

    _applySyncedChannelBlocks(before) {
        if (!this.blockedChannels) return;
        let dropped = false;
        for (const key of this.blockedChannels) {
            if (!key || (before && before.has(key))) continue;
            const isGeo = typeof this.isValidGeohash === 'function' && this.isValidGeohash(key);
            this._dropBlockedChannelRow(key, isGeo ? key : '');
            dropped = true;
        }
        if (dropped && typeof this.updateViewMoreButton === 'function') this.updateViewMoreButton('channelList');
    },

    unblockChannel(channel, geohash) {
        const key = geohash || channel;
        this.blockedChannels.delete(key);
        this.saveBlockedChannels();

        if (geohash) {
            this.addChannel(geohash, geohash);
        } else {
            this.addChannel(channel, channel);
        }

        this.updateViewMoreButton('channelList');
    },

    updateBlockedChannelsList() {
        const container = document.getElementById('blockedChannelsList');
        if (!container) return;

        if (this.blockedChannels.size === 0) {
            container.innerHTML = '<div class="nm-dim12">No blocked channels</div>';
        } else {
            container.innerHTML = Array.from(this.blockedChannels).map(key => {
                const displayName = this.isValidGeohash(key) ? `#${key} [GEO]` : `#${key} [EPH]`;
                return `
        <div class="blocked-item">
            <span>${this.escapeHtml(displayName)}</span>
            <button class="unblock-btn" data-action="unblockChannelFromSettings" data-channel-key="${this.escapeHtml(key)}">Unblock</button>
        </div>
    `;
            }).join('');
        }
    },

    unblockChannelFromSettings(key) {
        if (this.isValidGeohash(key)) {
            this.unblockChannel(key, key);
        } else {
            this.unblockChannel(key, '');
        }
        this.updateBlockedChannelsList();
    },

    updateHiddenChannelsList() {
        const container = document.getElementById('hiddenChannelsList');
        if (!container) return;

        if (this.hiddenChannels.size === 0) {
            container.innerHTML = '<div class="nm-dim12">No hidden channels</div>';
        } else {
            container.innerHTML = Array.from(this.hiddenChannels).map(key => {
                const displayName = `#${key}`;
                const location = this._geoPlaceLabel(key);
                const label = location ? `${this.escapeHtml(displayName)} (<span data-geo-place="${this.escapeHtml(key.toLowerCase())}">${this.escapeHtml(location)}</span>)` : this.escapeHtml(displayName);
                return `
        <div class="blocked-item">
            <span>${label}</span>
            <button class="unblock-btn" data-action="unhideChannelFromSettings" data-channel-key="${this.escapeHtml(key)}">Unhide</button>
        </div>
    `;
            }).join('');
        }
    },

    updateFavoriteChannelsList() {
        const container = document.getElementById('favoriteChannelsList');
        if (!container) return;
        const ui = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
        const keys = ['nymchat'].concat([...(this.pinnedChannels || [])].filter((k) => k && k !== 'nymchat'));
        container.innerHTML = keys.map((key) => {
            const location = key === 'nymchat' ? '' : this._geoPlaceLabel(key);
            const label = location ? `${this.escapeHtml('#' + key)} (<span data-geo-place="${this.escapeHtml(key.toLowerCase())}">${this.escapeHtml(location)}</span>)` : this.escapeHtml('#' + key);
            const control = key === 'nymchat'
                ? `<span class="nm-dim12">${this.escapeHtml(ui('Always favorited'))}</span>`
                : `<button class="unblock-btn" data-action="unfavoriteChannelFromSettings" data-channel-key="${this.escapeHtml(key)}">${this.escapeHtml(ui('Unfavorite'))}</button>`;
            return `
        <div class="blocked-item">
            <span>${label}</span>
            ${control}
        </div>
    `;
        }).join('');
    },

    unfavoriteChannelFromSettings(key) {
        const N = window.NymChatNav;
        const pinKey = N ? N.pinKey('channel', key) : '';
        if (!pinKey || typeof this.isChatPinned !== 'function' || !this.isChatPinned(pinKey)) return;
        this.togglePinChat(pinKey);
    },

    unhideChannelFromSettings(key) {
        this.hiddenChannels.delete(key);
        this.saveHiddenChannels();
        this.applyHiddenChannels();
        this.updateHiddenChannelsList();
    },

    _renderChannelTitle(channel, geohash) {
        const titleEl = document.getElementById('currentChannel');
        if (!titleEl) return;
        if (typeof this._hideBotControlBar === 'function') this._hideBotControlBar();
        delete titleEl.dataset.pmHeaderSig;
        delete titleEl.dataset.groupHeaderSig;

        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(geohash || channel)) {
            const line = document.createElement('span');
            line.className = 'channel-title-line';
            line.appendChild(document.createTextNode(window.NymMeshChannel.LABEL));
            const sub = document.createElement('div');
            sub.className = 'channel-location';
            const label = document.createElement('span');
            label.className = 'loc-country';
            label.textContent = this.uiText('Bluetooth mesh');
            sub.appendChild(label);
            titleEl.replaceChildren(line, sub);
            return;
        }
        const safeChannel = this.sanitizeChannelName(channel);
        const safeGeohash = this.channelGeohashKey(channel, geohash);
        const isGeo = !!safeGeohash;
        const displayName = safeGeohash ? `#${safeGeohash}` : `#${safeChannel}`;
        if (!safeChannel && !safeGeohash) {
            titleEl.replaceChildren();
            return;
        }

        const titleLine = document.createElement('span');
        titleLine.className = 'channel-title-line';
        titleLine.appendChild(document.createTextNode(displayName));

        const nodes = [titleLine];

        if (!isGeo) {
            const locWrap = document.createElement('div');
            locWrap.className = 'channel-location';
            const notGeo = document.createElement('span');
            notGeo.className = 'loc-country';
            notGeo.textContent = 'Public channel';
            locWrap.appendChild(notGeo);
            nodes.push(locWrap);
        }

        if (isGeo) {
            const locWrap = document.createElement('div');
            locWrap.className = 'channel-location';

            // Opens our own explorer zoomed to this cell rather than an external geohash site.
            const link = document.createElement('a');
            // The class _paintPlaceEverywhere looks the header up by.
            link.className = 'channel-location-link';
            const ghLower = safeGeohash.toLowerCase();
            link.setAttribute('href', `#${encodeURIComponent(ghLower)}`);
            link.setAttribute('aria-label', typeof this.uiText === 'function' ? this.uiText('Show this location on the map') : 'Show this location on the map');
            link.setAttribute('data-tip', '');
            link.addEventListener('click', (e) => {
                e.preventDefault();
                if (typeof this.showGeohashExplorer === 'function') {
                    this.showGeohashExplorer(ghLower);
                }
            });

            const known = this._geoPlaceKnown(ghLower);
            const cached = known && known.place;
            this._fillLocationLink(link, cached || (known ? (known.label || this.getGeohashLocation(safeGeohash) || '') : 'Loading location...'));
            locWrap.appendChild(link);

            if (this.userLocation && this.settings.sortByProximity) {
                try {
                    const coords = this.decodeGeohash(safeGeohash);
                    const distance = this.calculateDistance(
                        this.userLocation.lat, this.userLocation.lng,
                        coords.lat, coords.lng
                    );
                    const distSpan = document.createElement('span');
                    distSpan.className = 'channel-location-dist';
                    distSpan.textContent = ` (${distance.toFixed(1)}km)`;
                    locWrap.appendChild(distSpan);
                } catch (e) { }
            }

            nodes.push(locWrap);

            if (!cached) {
                this._resolveGeohashPlaceName(safeGeohash).then(place => {
                    if (link.isConnected) this._fillLocationLink(link, place);
                }).catch(() => this._geoPlaceFallbackLabel(safeGeohash).then(label => {
                    if (link.isConnected) this._fillLocationLink(link, label);
                }));
            }
        }

        titleEl.replaceChildren(...nodes);
    },

    _fillLocationLink(link, place) {
        this._fillLocationParts(link, place);
    },

    // The country part never truncates, so a narrow container ellipsizes the city instead.
    _fillLocationParts(el, place) {
        el.replaceChildren();
        const idx = place.lastIndexOf(', ');
        if (idx > 0 && idx < place.length - 2) {
            const city = document.createElement('span');
            city.className = 'loc-city';
            city.textContent = place.slice(0, idx);
            const country = document.createElement('span');
            country.className = 'loc-country';
            country.textContent = place.slice(idx);
            el.appendChild(city);
            el.appendChild(country);
        } else {
            const only = document.createElement('span');
            only.className = 'loc-city';
            only.textContent = place;
            el.appendChild(only);
        }
    },

    _GEO_PLACE_KEY: 'nym_geohash_places',
    _GEO_PLACE_MAX: 500,
    // Nominatim's documented rate limit plus headroom, for the direct fallback path.
    _GEO_PLACE_MIN_INTERVAL_MS: 1100,
    _GEO_PLACE_RETRY_BASE_MS: 45 * 1000,
    _GEO_PLACE_RETRY_MAX_MS: 30 * 60 * 1000,
    _GEO_PLACE_MAX_ATTEMPTS: 4,
    _GEO_PLACE_SETTLED_MS: 30 * 24 * 60 * 60 * 1000,
    _GEO_PLACE_TOUCH_MS: 60 * 60 * 1000,

    _geoPlaceBackoff(attempts) {
        return Math.min(
            this._GEO_PLACE_RETRY_MAX_MS,
            this._GEO_PLACE_RETRY_BASE_MS * Math.pow(3, Math.max(0, attempts - 1)));
    },

    _geoPlaceMiss(key) {
        const e = this._loadGeohashPlaceCache().get(key);
        return e && typeof e.p !== 'string' ? e : null;
    },

    _geoPlaceRetryAt(key) {
        const miss = this._geoPlaceMiss(key);
        const fail = this._geoPlaceFailures && this._geoPlaceFailures.get(key);
        let at = 0;
        if (miss) {
            if (miss.n >= this._GEO_PLACE_MAX_ATTEMPTS) return Infinity;
            at = miss.t + this._geoPlaceBackoff(miss.n);
        }
        if (fail) {
            if (fail.n >= this._GEO_PLACE_MAX_ATTEMPTS) return Infinity;
            at = Math.max(at, fail.t + this._geoPlaceBackoff(fail.n));
        }
        return at;
    },

    _geoPlaceLookupAllowed(key, force) {
        const e = this._loadGeohashPlaceCache().get(key);
        if (e && typeof e.p === 'string') return false;
        const now = Date.now();
        if (e && e.n >= this._GEO_PLACE_MAX_ATTEMPTS) {
            if (now < e.t + this._GEO_PLACE_SETTLED_MS) return false;
        } else if (e && !force && now < e.t + this._geoPlaceBackoff(e.n)) {
            return false;
        }
        const fail = this._geoPlaceFailures && this._geoPlaceFailures.get(key);
        if (fail && !force && (fail.n >= this._GEO_PLACE_MAX_ATTEMPTS || now < fail.t + this._geoPlaceBackoff(fail.n))) {
            return false;
        }
        return true;
    },

    _geoPlaceKnown(key) {
        const e = this._loadGeohashPlaceCache().get(key);
        if (!e) return null;
        const now = Date.now();
        if (!(now - e.u < this._GEO_PLACE_TOUCH_MS)) {
            e.u = now;
            this._saveGeohashPlaceCache();
        }
        if (typeof e.p === 'string') return { place: e.p };
        return { place: null, label: e.l, settled: e.n >= this._GEO_PLACE_MAX_ATTEMPTS };
    },

    _geoPlaceNoteAnswer(key, place) {
        const m = this._loadGeohashPlaceCache();
        m.delete(key);
        m.set(key, { p: place, u: Date.now() });
        if (this._geoPlaceFailures) this._geoPlaceFailures.delete(key);
        if (this._geoPlacePending) this._geoPlacePending.delete(key);
        this._saveGeohashPlaceCache();
        this._geoPlacePaintLists(key);
    },

    _geoPlaceNoteNoName(key, label, water) {
        const m = this._loadGeohashPlaceCache();
        const prev = this._geoPlaceMiss(key);
        const max = this._GEO_PLACE_MAX_ATTEMPTS;
        const n = (water || (prev && prev.n >= max)) ? max : Math.min(max, (prev ? prev.n : 0) + 1);
        const now = Date.now();
        m.delete(key);
        m.set(key, { l: label || (prev ? prev.l : ''), n, t: now, u: now });
        if (this._geoPlaceFailures) this._geoPlaceFailures.delete(key);
        if (!this._geoPlacePending) this._geoPlacePending = new Set();
        if (n >= max) this._geoPlacePending.delete(key);
        else this._geoPlacePending.add(key);
        this._saveGeohashPlaceCache();
        this._scheduleGeoPlaceSweep();
        this._geoPlacePaintLists(key);
    },

    _geoPlaceNoteFailure(key) {
        if (!this._geoPlaceFailures) this._geoPlaceFailures = new Map();
        const prev = this._geoPlaceFailures.get(key);
        this._geoPlaceFailures.set(key, { t: Date.now(), n: (prev ? prev.n : 0) + 1 });
        if (!this._geoPlacePending) this._geoPlacePending = new Set();
        this._geoPlacePending.add(key);
        this._scheduleGeoPlaceSweep();
    },

    // Re-resolves rows still showing a fallback and repaints them in place.
    _scheduleGeoPlaceSweep() {
        if (this._geoPlaceSweepTimer || !this._geoPlacePending || this._geoPlacePending.size === 0) return;
        const anyRetryable = [...this._geoPlacePending]
            .some(k => this._geoPlaceRetryAt(k) !== Infinity);
        if (!anyRetryable) return;
        this._geoPlaceSweepTimer = setTimeout(() => {
            this._geoPlaceSweepTimer = null;
            this.refreshUnresolvedPlaces();
            this._scheduleGeoPlaceSweep();
        }, this._GEO_PLACE_RETRY_BASE_MS);
    },

    refreshUnresolvedPlaces(force) {
        const pending = this._geoPlacePending;
        if (!pending || pending.size === 0) return;
        const cache = this._loadGeohashPlaceCache();
        for (const key of [...pending]) {
            const e = cache.get(key);
            if (e && typeof e.p === 'string') { pending.delete(key); continue; }
            if (!this._geoPlaceLookupAllowed(key, !!force)) continue;
            this._resolveGeohashPlaceName(key, !!force)
                .then(place => { if (place) this._paintPlaceEverywhere(key, place); })
                .catch(() => { });
        }
    },

    _geoPlaceName(geohash) {
        const key = String(geohash || '').toLowerCase();
        const known = this._geoPlaceKnown(key);
        return (known && (known.place || known.label)) || (this._geoPlaceRegions && this._geoPlaceRegions.get(key)) || '';
    },

    _geoPlaceLabel(geohash) {
        return this._geoPlaceName(geohash) || this.getGeohashLocation(String(geohash || '').toLowerCase()) || '';
    },

    _geoPlacePaintLists(key) {
        if (typeof document === 'undefined' || typeof CSS === 'undefined' || typeof document.querySelectorAll !== 'function') return;
        const label = this._geoPlaceLabel(key);
        if (!label) return;
        const sel = CSS.escape(key);
        document.querySelectorAll(`#channelAutocomplete .channel-ac-location[data-geohash="${sel}"], [data-geo-place="${sel}"]`)
            .forEach(el => { el.textContent = label; });
        document.querySelectorAll(`#pinnedLandingChannelDropdown .channel-dropdown-option[data-geohash="${sel}"]`)
            .forEach(el => { el.textContent = `#${key} (${label})`; });
        const field = document.getElementById('pinnedLandingChannelSearch');
        if (field && document.activeElement !== field && field.value.startsWith(`#${key} (`)) field.value = `#${key} (${label})`;
    },

    _geoPlaceNoteRegion(key, label) {
        if (!this._geoPlaceRegions) this._geoPlaceRegions = new Map();
        if (this._geoPlaceRegions.get(key) === label) return;
        this._geoPlaceRegions.delete(key);
        if (this._geoPlaceRegions.size >= this._GEO_PLACE_MAX) this._geoPlaceRegions.delete(this._geoPlaceRegions.keys().next().value);
        this._geoPlaceRegions.set(key, label);
        this._geoPlacePaintLists(key);
        if (typeof document !== 'undefined' && typeof CSS !== 'undefined') this._paintPlaceEverywhere(key, this._geoPlaceLabel(key));
    },

    _paintPlaceEverywhere(key, place) {
        document.querySelectorAll(`.channel-item[data-geohash="${CSS.escape(key)}"] .channel-sub`)
            .forEach(el => this._fillLocationParts(el, place));
        if (String(this.currentGeohash || '').toLowerCase() === key) {
            const link = document.querySelector('.channel-location-link');
            if (link) this._fillLocationParts(link, place);
        }
    },
    // Concurrent lookups via our proxy, which edge-caches and is itself Nominatim's client.
    _GEO_PLACE_CONCURRENCY: 4,

    _geoPlaceEntryFrom(v, order) {
        const poison = 'Unknown location';
        if (typeof v === 'string') return v && v !== poison ? { p: v, u: order } : null;
        if (!v || typeof v !== 'object') return null;
        const u = Number.isFinite(v.u) ? Math.floor(v.u) : order;
        if (typeof v.p === 'string') return v.p && v.p !== poison ? { p: v.p, u } : null;
        if (Number.isInteger(v.n) && v.n > 0 && Number.isFinite(v.t)) {
            return {
                l: typeof v.l === 'string' ? v.l : '',
                n: Math.min(v.n, this._GEO_PLACE_MAX_ATTEMPTS),
                t: Math.floor(v.t),
                u
            };
        }
        return null;
    },

    _loadGeohashPlaceCache() {
        if (this._geohashPlaceCache) return this._geohashPlaceCache;
        const m = new Map();
        this._geohashPlaceCache = m;
        try {
            const raw = localStorage.getItem(this._GEO_PLACE_KEY);
            const obj = raw ? JSON.parse(raw) : null;
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                let order = 0;
                for (const k of Object.keys(obj)) {
                    const e = this._geoPlaceEntryFrom(obj[k], order++);
                    if (e) m.set(k, e);
                }
            }
        } catch (_) { }
        return m;
    },

    _saveGeohashPlaceCache() {
        if (this._geoPlaceSaveTimer) return;
        this._geoPlaceSaveTimer = setTimeout(() => {
            this._geoPlaceSaveTimer = null;
            this._geoPlacePersistNow();
        }, 1000);
    },

    _geoPlacePersistNow() {
        try {
            const m = this._geohashPlaceCache;
            if (!m) return;
            const drop = m.size - this._GEO_PLACE_MAX;
            if (drop > 0) {
                const byUse = [...m.entries()].sort((a, b) =>
                    (a[1].u - b[1].u) || (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)));
                for (const [k] of byUse.slice(0, drop)) m.delete(k);
            }
            const out = {};
            for (const [k, e] of m) out[k] = e;
            localStorage.setItem(this._GEO_PLACE_KEY, JSON.stringify(out));
        } catch (_) { }
    },

    // Nominatim `zoom` granularity (3 country, 5 state, 8 county, 10 city), matched to the cell size.
    _geoPlaceZoomFor(geohash) {
        const n = (geohash || '').length;
        if (n <= 2) return 5;   // ~1250km — state/country
        if (n <= 4) return 8;   // ~40km — county
        return 10;              // ~5km and finer — city
    },

    // The center first, then the four quarter-points, since a short cell's center often falls in water.
    _geoPlaceProbePoints(geohash) {
        const zoom = this._geoPlaceZoomFor(geohash);
        let b;
        try { b = this.decodeGeohashBounds(geohash); } catch (_) { return []; }
        const [latLo, latHi] = b.lat;
        const [lngLo, lngHi] = b.lng;
        const at = (fx, fy) => ({
            lat: latLo + (latHi - latLo) * fy,
            lng: lngLo + (lngHi - lngLo) * fx,
            zoom
        });
        return [
            at(0.5, 0.5),
            at(0.25, 0.25), at(0.75, 0.25),
            at(0.25, 0.75), at(0.75, 0.75)
        ];
    },

    // "City, Country" from a reverse-geocode response, falling back to state/region, or ''.
    _geoPlaceFromAddress(data) {
        const addr = (data && data.address) || {};
        const city = addr.city || addr.town || addr.village || addr.county
            || addr.state || addr.region || addr.territory || '';
        const country = addr.country || '';
        return [city, country].filter(x => x).join(', ');
    },

    // Fetched lazily, only after a lookup fails; independent of the globe's worker copy.
    _loadWorldPlaceFeatures() {
        if (!this._worldPlaceFeatures) {
            this._worldPlaceFeatures = fetch('/data/countries-110m.json', { cache: 'force-cache' })
                .then(r => r.ok ? r.json() : null)
                .then(j => (j && window.NymGeoDecode) ? window.NymGeoDecode.decodeWorld(j) : [])
                .catch(() => []);
        }
        return this._worldPlaceFeatures;
    },

    async _geoPlaceRegion(geohash) {
        try {
            const feats = await this._loadWorldPlaceFeatures();
            const G = window.NymGeoDecode;
            if (!feats || !feats.length || !G) return { label: '', water: false };
            const c = this.decodeGeohash(geohash);
            const label = G.describeRegion(feats, c.lat, c.lng) || '';
            return { label, water: !!label && c.lat > -85.5 && !G.countryAt(feats, c.lat, c.lng) };
        } catch (_) { return { label: '', water: false }; }
    },

    async _geoPlaceFallbackLabel(geohash) {
        const region = await this._geoPlaceRegion(geohash);
        if (region.label) this._geoPlaceNoteRegion(String(geohash || '').toLowerCase(), region.label);
        return region.label || this.getGeohashLocation(geohash) || '';
    },

    async _resolveGeohashPlaceName(geohash, force) {
        const key = String(geohash || '').toLowerCase();
        if (!key) return 'Unknown location';
        const known = this._geoPlaceKnown(key);
        if (known && known.place) return known.place;

        if (!this._geoPlaceInflight) this._geoPlaceInflight = new Map();
        const existing = this._geoPlaceInflight.get(key);
        if (existing) return existing;

        if (!this._geoPlaceLookupAllowed(key, !!force)) {
            if (known && !known.settled) {
                if (!this._geoPlacePending) this._geoPlacePending = new Set();
                this._geoPlacePending.add(key);
                this._scheduleGeoPlaceSweep();
            }
            return known ? (known.label || this.getGeohashLocation(geohash) || '') : this._geoPlaceFallbackLabel(geohash);
        }

        const p = (async () => {
            try {
                const place = await this._geoPlaceRun(async () => {
                    // Probes are sequential and, on the direct Nominatim path, spaced to respect its 1/s limit.
                    const viaProxy = typeof this._getProxyBaseUrl === 'function' && !!this._getProxyBaseUrl();
                    let first = true;
                    for (const pt of this._geoPlaceProbePoints(geohash)) {
                        if (!first && !viaProxy) {
                            const gap = (this._geoPlaceLastAt || 0) + this._GEO_PLACE_MIN_INTERVAL_MS - Date.now();
                            if (gap > 0) await new Promise(r => setTimeout(r, gap));
                        }
                        first = false;
                        this._geoPlaceLastAt = Date.now();
                        const data = await this.fetchGeocode(pt.lat, pt.lng, pt.zoom);
                        const named = this._geoPlaceFromAddress(data);
                        if (named) return named;
                    }
                    return '';
                });
                if (place) {
                    this._geoPlaceNoteAnswer(key, place);
                    return place;
                }
                const region = await this._geoPlaceRegion(geohash);
                this._geoPlaceNoteNoName(key, region.label, region.water);
                return region.label || this.getGeohashLocation(geohash) || '';
            } catch (err) {
                this._geoPlaceNoteFailure(key);
                throw err;
            } finally {
                this._geoPlaceInflight.delete(key);
            }
        })();
        this._geoPlaceInflight.set(key, p);
        return p;
    },

    // Via the proxy several lookups may run at once; direct to Nominatim they are paced one per second.
    async _geoPlaceRun(fn) {
        const viaProxy = typeof this._getProxyBaseUrl === 'function' && !!this._getProxyBaseUrl();

        if (!viaProxy) {
            const mine = (this._geoPlaceQueue || Promise.resolve()).then(async () => {
                const gap = (this._geoPlaceLastAt || 0) + this._GEO_PLACE_MIN_INTERVAL_MS - Date.now();
                if (gap > 0) await new Promise(r => setTimeout(r, gap));
                this._geoPlaceLastAt = Date.now();
                return fn();
            });
            // Keep the chain alive after a rejection so one failure doesn't wedge every queued lookup.
            this._geoPlaceQueue = mine.catch(() => { });
            return mine;
        }

        if (!this._geoPlaceWaiters) this._geoPlaceWaiters = [];
        if (!this._geoPlaceActive) this._geoPlaceActive = 0;
        if (this._geoPlaceActive >= this._GEO_PLACE_CONCURRENCY) {
            await new Promise(resolve => this._geoPlaceWaiters.push(resolve));
        }
        this._geoPlaceActive++;
        try {
            return await fn();
        } finally {
            this._geoPlaceActive--;
            const next = this._geoPlaceWaiters.shift();
            if (next) next();
        }
    },

    _getInputContextKey() {
        if (this.inPMMode && this.currentGroup) return 'g:' + this.currentGroup;
        if (this.inPMMode && this.currentPM) return 'p:' + this.currentPM;
        return 'c:' + (this.currentGeohash || this.currentChannel || '');
    },

    _saveCurrentDraft() {
        const input = document.getElementById('messageInput');
        if (!input || !input._richInit || !this._activeDraftKey) return;
        if (!this._inputDrafts) this._inputDrafts = new Map();
        const v = input.value || '';
        if (v.trim()) this._inputDrafts.set(this._activeDraftKey, v);
        else this._inputDrafts.delete(this._activeDraftKey);
    },

    _restoreDraftForContext() {
        if (typeof this._syncComposerConnHint === 'function') this._syncComposerConnHint();
        else if (typeof this._syncComposerPlaceholder === 'function') this._syncComposerPlaceholder();
        const input = document.getElementById('messageInput');
        if (!input || !input._richInit) return;
        if (!this._inputDrafts) this._inputDrafts = new Map();
        const key = this._getInputContextKey();
        this._activeDraftKey = key;
        const draft = this._inputDrafts.get(key) || '';
        if ((input.value || '') === draft) return;
        input.value = draft;
        this._parkComposer(input);
        if (typeof this.autoResizeTextarea === 'function') this.autoResizeTextarea(input);
        if (typeof this.updateTranslateInputBtn === 'function') this.updateTranslateInputBtn();
        if (typeof this.handleInputChange === 'function') this.handleInputChange(draft);
    },

    // Oldest-first through handleEvent so edits and reaction add/remove net correctly; throttled per channel.
    async channelRestoreFromD1(channelName, opts = {}) {
        if (!channelName) return;
        return this.channelRestoreManyFromD1([channelName], opts);
    },

    async channelRestoreManyFromD1(channelNames, opts = {}) {
        if (!Array.isArray(channelNames) || channelNames.length === 0) return true;
        if (!this._getApiHost || !this._getApiHost()) return false;
        if (!this._channelD1FetchedAt) this._channelD1FetchedAt = new Map();
        if (!(this._channelD1FailedAt instanceof Map)) this._channelD1FailedAt = new Map();
        const force = !!opts.force;
        const sweep = !!opts.sweep;
        const now = Date.now();
        const names = [];
        const seen = new Set();
        for (const cn of channelNames) {
            if (!cn) continue;
            if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(String(cn))) continue;
            const name = String(cn).toLowerCase();
            if (seen.has(name)) continue;
            if (sweep && (this._channelD1FailedAt.get(name) || 0) > now - CHANNEL_SWEEP_FAIL_BACKOFF_MS) continue;
            if (!force && (this._channelD1FetchedAt.get(name) || 0) > now - 60000) continue;
            seen.add(name);
            this._channelD1FetchedAt.set(name, now);
            names.push(name);
            if (names.length >= 50) break;
        }
        if (names.length === 0) return true;
        const gap = Number(opts.since) > 0 ? Math.floor(Number(opts.since)) : 0;
        const bySince = new Map();
        for (const name of names) {
            const covered = this._channelCoveredSince(name);
            const since = covered && gap ? Math.min(covered, gap) : (covered || gap);
            if (!bySince.has(since)) bySince.set(since, []);
            bySince.get(since).push(name);
        }
        let ok = true;
        for (const [since, group] of bySince) {
            if (!await this._channelRestoreShared(group, since)) ok = false;
        }
        return ok;
    },

    async _channelRestoreShared(names, since) {
        if (names.length !== 1) return this._channelRestoreGroupFromD1(names, since);
        if (!(this._channelRestoreInFlight instanceof Map)) this._channelRestoreInFlight = new Map();
        const name = names[0];
        const held = this._channelRestoreInFlight.get(name);
        if (held && (!held.since || (since > 0 && held.since <= since))) return held.run;
        const entry = { since, run: this._channelRestoreGroupFromD1(names, since) };
        this._channelRestoreInFlight.set(name, entry);
        try {
            return await entry.run;
        } finally {
            if (this._channelRestoreInFlight.get(name) === entry) this._channelRestoreInFlight.delete(name);
        }
    },

    _channelCoveredSince(name) {
        const D = typeof window !== 'undefined' ? window.NymD1Cursor : null;
        if (!D) return 0;
        let covered = this._channelCoveredTo ? this._channelCoveredTo.get(name) || 0 : 0;
        if (!covered && this._channelCoveredSaved && this._channelCoveredSaved.pk === this.pubkey) {
            const saved = this._channelCoveredSaved.map[name] || 0;
            const msgs = this.messages && (this.messages.get(name) || this.messages.get('#' + name));
            const cap = this.channelMessageLimit || 1000;
            if (saved > 0 && Array.isArray(msgs) && msgs.length > 0 && msgs.length < cap) covered = saved;
        }
        return covered > 0 ? Math.max(1, covered - CHANNEL_COVER_OVERLAP_S) : 0;
    },

    _noteChannelCovered(names, newest) {
        if (!(newest > 0)) return;
        if (!this._channelCoveredTo) this._channelCoveredTo = new Map();
        for (const name of names) {
            if ((this._channelCoveredTo.get(name) || 0) < newest) this._channelCoveredTo.set(name, newest);
        }
        if (typeof this._persistChannelCovered === 'function') this._persistChannelCovered();
    },

    _archiveEventNym(ev) {
        const tag = (Array.isArray(ev && ev.tags) ? ev.tags : []).find((t) => Array.isArray(t) && t[0] === 'n' && typeof t[1] === 'string');
        const raw = tag ? (typeof this.receivedNym === 'function' ? this.receivedNym(tag[1], ev.pubkey) : tag[1]) : '';
        return raw || (typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(ev.pubkey) : '');
    },

    async _channelRestoreGroupFromD1(names, since) {
        const startedAt = Date.now();
        let resp;
        try {
            resp = await this._storageApiStream('channel-get', since ? { channels: names, since } : { channels: names }, false);
        } catch (_) {
            if (!(this._channelD1FailedAt instanceof Map)) this._channelD1FailedAt = new Map();
            for (const name of names) this._channelD1FailedAt.set(name, Date.now());
            this._noteArchiveResult(names, false);
            return false;
        }
        const partial = !!(resp && resp.headers && typeof resp.headers.get === 'function'
            && String(resp.headers.get('X-Nymchat-Archive') || '').toLowerCase() === 'partial');
        let newest = 0;

        let applied = false;
        const applyBatch = async (got) => {
            for (const ev of got) {
                if (ev && Number.isFinite(ev.created_at)) {
                    const storedSec = Number(ev.stored_at) > 0 ? Math.floor(Number(ev.stored_at) / 1000) : 0;
                    const at = storedSec > 0 ? Math.min(ev.created_at, storedSec) : ev.created_at;
                    if (at > newest) newest = at;
                }
            }
            const batch = got.filter((ev) => !(typeof this._bridgeBlocked === 'function' && this._bridgeBlocked(ev))
                && !(typeof this._encryptedBlobDrop === 'function' && this._encryptedBlobDrop(ev)));
            if (!batch.length) return;
            if (typeof this._preformatBatch === 'function') {
                for (const ev of batch) {
                    if (ev && ev.pubkey !== this.pubkey && this.blockedUsers && this.blockedUsers.has(ev.pubkey)) continue;
                    if (ev && typeof this._quietHit === 'function' && this._quietHit(ev)) continue;
                    if (ev && typeof this._channelEmojiHidden === 'function' && this._channelEmojiHidden(ev, this._archiveEventNym(ev))) continue;
                    if (typeof this.ingestEmojiTags === 'function') this.ingestEmojiTags(ev.tags);
                    if (typeof this.ingestImetaTags === 'function') this.ingestImetaTags(ev.tags);
                }
                try { await this._preformatBatch(batch.map(ev => ev && ev.content)); } catch (_) { }
            }
            for (const ev of batch) {
                if (typeof this._quietHit === 'function' && this._quietHit(ev)) continue;
                if (await this._verifyRelayEventAsync(ev)) {
                    if (!this._archiveEvents) this._archiveEvents = new WeakSet();
                    if (ev && typeof ev === 'object') this._archiveEvents.add(ev);
                    if (typeof this.recordEventProvenanceSource === 'function') {
                        this.recordEventProvenanceSource(ev, 'NYMCHAT ARCHIVE');
                    }
                    try { await this.handleEvent(ev); applied = true; } catch (_) { }
                }
                if (typeof this._yieldIfDue === 'function') await this._yieldIfDue();
            }
        };

        const FLUSH = 30;
        let batch = [];
        let completed = true;
        try {
            if (resp && resp._wsItems) {
                for (const ev of resp._wsItems) {
                    batch.push(ev);
                    if (batch.length >= FLUSH) { const b = batch; batch = []; await applyBatch(b); }
                }
            } else if (resp && resp.body) {
                const reader = resp.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    let nl;
                    while ((nl = buf.indexOf('\n')) >= 0) {
                        const line = buf.slice(0, nl);
                        buf = buf.slice(nl + 1);
                        if (line) { try { batch.push(JSON.parse(line)); } catch (_) { } }
                    }
                    if (batch.length >= FLUSH) { const b = batch; batch = []; await applyBatch(b); }
                }
                buf += decoder.decode();
                if (buf) { try { batch.push(JSON.parse(buf)); } catch (_) { } }
            }
            await applyBatch(batch);
        } catch (_) {
            completed = false;
        }

        // Paint the active channel if its view settled empty before the archive arrived.
        if (applied) this._repaintActiveChannelIfEmpty(names);
        const whole = completed && !partial;
        if (whole) this._noteChannelCovered(names, newest);
        if (whole) this._noteChannelHistoryLoaded(names);
        if (!(this._channelD1FailedAt instanceof Map)) this._channelD1FailedAt = new Map();
        if (whole) {
            if (!(this._archiveRestoredAt instanceof Map)) this._archiveRestoredAt = new Map();
            for (const name of names) {
                this._archiveRestoredAt.set(name, startedAt);
                this._channelD1FailedAt.delete(name);
            }
        } else {
            for (const name of names) this._channelD1FailedAt.set(name, Date.now());
        }
        this._noteArchiveResult(names, whole);
        return completed;
    },

    _noteArchiveResult(names, ok) {
        if (!this._archiveUnavailable) this._archiveUnavailable = new Set();
        for (const name of names) {
            if (ok) this._archiveUnavailable.delete(name);
            else this._archiveUnavailable.add(name);
        }
        if (typeof this._refreshDirectHistoryNote === 'function') this._refreshDirectHistoryNote(names);
        if (!ok && typeof this._relayChannelBackfill === 'function') this._relayChannelBackfill(names);
    },

    _repaintActiveChannelIfEmpty(names) {
        // Column view: repaint each channel column whose DOM has fallen behind its store.
        if (this._cvActive) {
            this._cvReconcileColumns();
            return;
        }
        if (this.inPMMode) return;
        const activeKey = this.currentGeohash || this.currentChannel;
        if (!activeKey || !names.includes(String(activeKey).toLowerCase())) return;
        const storageKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        if (!this.getFilteredMessages(storageKey).length) return;
        const container = document.getElementById('messagesContainer');
        if (!container) return;
        if (container.querySelectorAll('.message[data-message-id], .me-message[data-message-id], .group-notice[data-message-id]').length > 0) return;
        if (typeof this._clearMessageSkeleton === 'function') this._clearMessageSkeleton(container);
        container.dataset.lastChannel = '';
        this.channelDOMCache.delete(storageKey);
        this.loadChannelMessages(this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel);
    },

    switchChannel(channel, geohash = '') {
        if (typeof this._syncGeoPresenceSend === 'function') setTimeout(() => this._syncGeoPresenceSend(), 0);
        if (this._cvActive) { this._cvOpenConversation({ type: 'channel', channel, geohash: geohash || '' }); return; }
        if (typeof this._flushHeldChannelCloses === 'function') this._flushHeldChannelCloses();
        if (typeof this._closeThreadViewOnSwitch === 'function') this._closeThreadViewOnSwitch();
        this._saveCurrentDraft();
        const previousChannel = this.currentChannel;
        const previousGeohash = this.currentGeohash;

        const isSameChannel = !this.inPMMode &&
            channel === previousChannel &&
            geohash === previousGeohash;

        if (isSameChannel) {
            const container = document.getElementById('messagesContainer');
            const storageKey = geohash ? `#${geohash}` : channel;
            const storedCount = (this.messages.get(storageKey) || []).length;
            const domCount = container ? container.querySelectorAll('.message[data-message-id]').length : 0;

            if (storedCount > 0 && domCount === 0) {
                if (container) container.dataset.lastChannel = '';
            } else {
                document.querySelectorAll('.channel-item').forEach(item => {
                    const isActive = item.dataset.channel === channel &&
                        item.dataset.geohash === geohash;
                    item.classList.toggle('active', isActive);
                });
                return;
            }
        }

        if (!this.inPMMode && previousGeohash && previousGeohash !== geohash &&
            typeof this.sendChannelTypingStop === 'function') {
            this.sendChannelTypingStop(previousGeohash);
        }

        this.inPMMode = false;
        this.currentPM = null;
        this.currentChannel = channel;
        this.currentGeohash = geohash;
        this.userScrolledUp = false;

        const bluetooth = typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(geohash || channel);

        // Feeds the same handler as the relays, which merge by created_at plus the millisecond 'ms' tag.
        if (!bluetooth && typeof this.channelRestoreFromD1 === 'function') {
            this.channelRestoreFromD1(geohash || channel, { force: true });
        }
        this.clearQuoteReply();
        if (this.pendingEdit) this.cancelEditMessage();

        // Close the mobile sidebar first so later throws can't leave it stuck open.
        if (window.innerWidth <= 1024) {
            this.closeSidebar();
        }

        this._pushNavigation({ type: 'channel', channel, geohash });

        this.renderTypingIndicator();

        if (previousGeohash && previousGeohash !== geohash) {
            this.cleanupGeoRelays(previousGeohash);
        }

        // Keep joined/common channels' REQs alive so background unread counts keep updating.
        const previousKey = previousGeohash || previousChannel;
        const newKey = geohash || channel;
        if (previousKey && previousKey !== newKey && typeof this.closeChannelSubscription === 'function') {
            this.closeChannelSubscription(previousKey);
        }

        // Non-blocking: the proxy buffers GEO_EVENTs for relays still connecting.
        if (geohash && !bluetooth) {
            this.connectToGeoRelays(geohash);
            this.startGeoRelayKeepAlive(geohash);
        } else {
            this.stopGeoRelayKeepAlive();
        }

        this.ensureDefaultRelaysConnected();

        const channelType = (geohash && this.isValidGeohash(geohash)) ? 'geohash' : 'non-geohash';
        const channelKey = geohash || channel;
        if (!bluetooth) this.loadChannelFromRelays(channelKey, channelType);

        const shareBtn = document.getElementById('shareChannelBtn');
        if (shareBtn) {
            shareBtn.style.display = bluetooth ? 'none' : 'block';
        }
        this._refreshFavoriteChannelBtn();

        const displayName = geohash ? `#${geohash}` : `#${channel}`;

        this._renderChannelTitle(channel, geohash);

        if (!document.querySelector(`[data-channel="${channel}"][data-geohash="${geohash}"]`)) {
            this.addChannel(channel, geohash);
        }

        document.querySelectorAll('.channel-item').forEach(item => {
            const isActive = item.dataset.channel === channel &&
                item.dataset.geohash === geohash;
            item.classList.toggle('active', isActive);
        });

        document.querySelectorAll('.pm-item').forEach(item => {
            item.classList.remove('active');
        });
        this.updateViewMoreButton('channelList');
        this.updateViewMoreButton('pmList');

        const unreadKey = geohash ? `#${geohash}` : channel;
        this.clearUnreadCount(unreadKey);

        this.sortChannelsByActivity();

        // loadChannelMessages dedups via container.dataset.lastChannel, so always call it.
        this.loadChannelMessages(displayName);

        if (typeof this.markVisibleChannelMessagesRead === 'function') {
            this.markVisibleChannelMessagesRead();
        }

        this.updateUserList();

        if (localStorage.getItem('nym_auto_ephemeral') === 'true') {
            try {
                localStorage.setItem('nym_auto_ephemeral_channel', JSON.stringify({
                    channel: channel,
                    geohash: geohash
                }));
            } catch (_) { }
        }

        this._restoreDraftForContext();

        this.hideAutocomplete();
        this.hideChannelAutocomplete();
        this.hideEmojiAutocomplete();
        this._focusMessageInput(true);
    },

    _focusMessageInput(park) {
        if (window.innerWidth <= 768) return;
        // Only refocus the message input when focus isn't already on another control.
        const active = document.activeElement;
        if (active && active.id !== 'messageInput') {
            const tag = active.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
                return;
            }
        }
        const input = document.getElementById('messageInput');
        if (!input) return;
        input.focus();
        if (park) this._parkComposer(input);
    },

    _parkComposer(input) {
        if (input && document.activeElement === input && window.NymShortcuts && typeof window.NymShortcuts.park === 'function') window.NymShortcuts.park(input);
    },

    addChannel(channel, geohash = '') {
        const list = document.getElementById('channelList');
        const key = geohash || channel;

        const bluetooth = typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(key);
        if (key && !bluetooth && !window.NymChannelName.isChannelName(key)) {
            return;
        }

        if (this.isChannelBlocked(channel, geohash)) {
            return;
        }

        // Duplicate guard keyed on the logical channel identity (geohash || channel).
        const alreadyPresent = list &&
            Array.from(list.querySelectorAll('.channel-item'))
                .some(el => (el.dataset.geohash || el.dataset.channel) === key);

        if (!alreadyPresent) {
            this._clearSidebarSkel('channelList');
            const item = document.createElement('div');
            item.className = 'channel-item list-item';
            item.setAttribute('role', 'button');
            item.tabIndex = 0;
            item.dataset.channel = channel;
            // The routing key as registered (`geohash || channel` keys the store); not an "is geohash" flag.
            item.dataset.geohash = geohash;

            const isCurrentChannel = !this.inPMMode &&
                this.currentChannel === channel &&
                (this.currentGeohash || '') === geohash;
            if (isCurrentChannel) {
                item.classList.add('active');
            }

            // Display only: whether this channel has a location to show, derived via channelGeohashKey.
            const geoKey = this.channelGeohashKey(channel, geohash);
            const isGeo = !!geoKey;
            const displayName = geoKey ? `#${this.escapeHtml(geoKey)}` : `#${this.escapeHtml(channel)}`;

            let locationHint = '';
            if (isGeo) {
                const location = this.getGeohashLocation(geoKey);
                if (location) {
                    locationHint = ` title="${this.escapeHtml(location)}"`;
                }
            }

            const isPinned = this.pinnedChannels.has(key);
            if (isPinned) {
                item.classList.add('pinned');
            }

            const known = isGeo ? this._geoPlaceKnown(geoKey) : null;
            const cachedPlace = known && known.place;
            const subText = bluetooth ? this.uiText('Bluetooth mesh') : (isGeo ? this._geoPlaceLabel(geoKey) : 'Public channel');
            const tile = bluetooth ? window.NymMeshChannel.glyphSvg(10) : this._channelGlyphSvg(isGeo, 10);
            const rowName = bluetooth ? this.escapeHtml(window.NymMeshChannel.LABEL) : displayName;

            item.innerHTML = `
    <span class="channel-tile" aria-hidden="true">${tile}</span>
    <span class="channel-name${isGeo ? ' channel-name-geo' : ''}"${locationHint}>${isGeo ? `<span class="channel-name-text">${rowName}</span>` : rowName}<span class="channel-sub"></span></span>
    <div class="channel-badges">
        <span class="unread-badge nm-hidden">0</span>
        <button class="row-menu-btn" data-action="sidebarRowMenu" aria-label="Channel menu" title="More" type="button">${NymMenuDotsIcon.svg({ size: 16 })}</button>
    </div>
`;

            const subEl = item.querySelector('.channel-sub');
            if (subEl) {
                if (cachedPlace) {
                    this._fillLocationParts(subEl, cachedPlace);
                } else {
                    // Wrapped rather than bare text: an anonymous flex item can't ellipsize.
                    const only = document.createElement('span');
                    only.className = 'loc-city';
                    only.textContent = subText;
                    subEl.appendChild(only);
                }
            }
            if (isGeo && !cachedPlace) {
                this._resolveGeohashPlaceName(geoKey).then(place => {
                    if (place && subEl && subEl.isConnected) this._fillLocationParts(subEl, place);
                }).catch(() => { });
            }

            list.appendChild(item);

            this.channels.set(key, { channel, geohash });
            this._noteChannelsChanged();
            // Seed the badge from the live count, since rows are often built after counts are painted.
            const unreadKey = geohash ? `#${geohash}` : channel;
            const standingUnread = (this.unreadCounts && this.unreadCounts.get(unreadKey)) || 0;
            if (standingUnread > 0) this._renderUnreadBadge(unreadKey, standingUnread);
            // During a bulk add these per-list sweeps run once at the end (_flushBulkChannelAdd) to avoid O(n^2).
            if (!this._bulkChannelAdd) {
                this.updateChannelPins();
                this.applyHiddenChannels();
                if (typeof this.refreshChannelAutocompleteIfOpen === 'function') {
                    this.refreshChannelAutocompleteIfOpen();
                }
            }

            const searchInput = document.getElementById('channelSearch');
            if (searchInput && searchInput.value.trim().length > 0) {
                const term = searchInput.value.toLowerCase();
                const channelNameEl = item.querySelector('.channel-name');
                const channelName = channelNameEl ? channelNameEl.textContent.toLowerCase() : '';
                if (!channelName.includes(term)) {
                    item.style.display = 'none';
                    item.classList.add('search-hidden');
                }
            }

            if (!this._bulkChannelAdd) this.updateViewMoreButton('channelList');
        }
    },

    updateViewMoreButton(listId) {
        if (listId === 'userListContent') {
            this._userListSig = '';
            if (typeof this.updateUserList === 'function') this.updateUserList();
            return;
        }
        this._sbMoreApply(listId);
    },

    removeChannel(channel, geohash = '') {
        const key = geohash || channel;

        if (key === 'nymchat') {
            this.displaySystemMessage('Cannot remove the default #nymchat channel');
            return;
        }

        const wasCurrent = (this.currentChannel === channel && this.currentGeohash === geohash) ||
            !!(geohash && this.currentGeohash === geohash);
        const wasJoined = this.userJoinedChannels.has(key);

        this.channels.delete(key);
        this._noteChannelsChanged();

        this.userJoinedChannels.delete(key);

        const selector = geohash ?
            `[data-geohash="${geohash}"]` :
            `[data-channel="${channel}"][data-geohash=""]`;
        const element = document.querySelector(selector);
        if (element) {
            element.remove();
        }

        if ((this.currentChannel === channel && this.currentGeohash === geohash) ||
            (geohash && this.currentGeohash === geohash)) {
            this.switchChannel('nymchat', 'nymchat');
        }

        this.saveUserChannels();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        const wasMeshGroup = typeof this.meshForgetGroup === 'function' && this.meshForgetGroup(key);

        const left = this.uiText('Left channel {name}', { name: '#' + (geohash || channel) });
        if (typeof this.showUndoToast === 'function') {
            const text = (typeof this.uiText === 'function' ? this.uiText('Left channel #{channel}') : 'Left channel #{channel}').replace('{channel}', key);
            this.showUndoToast(text, () => this.restoreLeftChannel(channel, geohash, wasCurrent, wasJoined, wasMeshGroup));
        } else {
            this.displaySystemMessage(left);
        }
    },

    restoreLeftChannel(channel, geohash = '', wasCurrent = false, wasJoined = true, wasMeshGroup = false) {
        const key = geohash || channel;
        if (!key || this.channels.has(key) || this.isChannelBlocked(channel, geohash)) return;
        if (wasMeshGroup && typeof this.meshRememberGroup === 'function') this.meshRememberGroup(key);
        this.addChannel(channel, geohash);
        if (wasJoined) this.userJoinedChannels.add(key);
        this.saveUserChannels();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        if (wasCurrent) this.switchChannel(channel, geohash);
    },

    // Cap on the joined-channel set.
    MAX_JOINED_CHANNELS: 300,

    saveUserJoinedChannels() {
        // No union with the stored copy: the in-memory set is authoritative, and merging would undo removals.
        this._capUserJoinedChannels();
        try { localStorage.setItem('nym_user_joined_channels', JSON.stringify(Array.from(this.userJoinedChannels))); } catch (_) { }
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
    },

    // Drops least-recently-active first; pinned channels and the current one are never dropped.
    _capUserJoinedChannels() {
        const set = this.userJoinedChannels;
        if (!set || set.size <= this.MAX_JOINED_CHANNELS) return;
        const activity = this.channelLastActivity instanceof Map
            ? this.channelLastActivity : new Map();
        const current = this.currentGeohash || this.currentChannel || '';
        const keep = (k) =>
            k === 'nymchat' || k === current ||
            (this.pinnedChannels && this.pinnedChannels.has(k));
        const at = (k) => activity.get('#' + k) || activity.get(k) || 0;

        const droppable = [...set].filter(k => !keep(k)).sort((a, b) => at(a) - at(b));
        let over = set.size - this.MAX_JOINED_CHANNELS;
        for (const k of droppable) {
            if (over-- <= 0) break;
            set.delete(k);
        }
    },

    loadUserJoinedChannels() {
        const saved = localStorage.getItem('nym_user_joined_channels');
        if (saved) {
            try {
                const channels = JSON.parse(saved);
                // Drop invalid legacy names and migrate the legacy default channel key.
                return [...new Set(channels
                    .filter(ch => window.NymChannelName.isChannelName(ch))
                    .map(ch => ch === 'nym' ? 'nymchat' : ch))];
            } catch (error) {
                return [];
            }
        }
        return [];
    },

    saveUserChannels() {
        const userChannels = [];
        this.channels.forEach((value, key) => {
            if (this.userJoinedChannels.has(key)) {
                userChannels.push({
                    key: key,
                    channel: value.channel,
                    geohash: value.geohash
                });
            }
        });

        try { localStorage.setItem('nym_user_channels', JSON.stringify(userChannels)); } catch (_) { }

        this.saveUserJoinedChannels();
    },

    addChannelToList(channel, geohash) {
        // For geohash channels, always use the geohash as the key.
        const key = geohash ? geohash : channel;

        const wasUserJoined = this.userJoinedChannels.has(key);

        if (geohash) {
            if (!this.channels.has(geohash)) {
                this.addChannel(geohash, geohash);
                if (wasUserJoined) {
                    this.userJoinedChannels.add(geohash);
                }
                this.addGeohashChannelToGlobe(geohash);
            }
        } else {
            if (!this.channels.has(channel)) {
                this.addChannel(channel, '');
                if (wasUserJoined) {
                    this.userJoinedChannels.add(channel);
                }
            }
        }
    },

    // Every caller gates this on `!message.isHistorical`, so it means one more live unread arrived.
    updateUnreadCount(channel, createdAt, live) {
        if (this._isPublicUnreadKey(channel)) { this._applyPublicUnread(channel); return; }
        let count = this._recomputeUnreadCount(channel);
        if (this._unreadCountStillValid(channel)) {
            const standing = this._standingUnread(channel);
            const lastRead = (this.channelLastRead && this.channelLastRead.get(channel)) || 0;
            const isNew = !(createdAt > 0) || createdAt > lastRead || (live === true && createdAt >= lastRead);
            count = Math.max(count, standing + (isNew ? 1 : 0));
        }
        this._setUnreadCount(channel, count);
        this._persistUnreadCounts();
        this._renderUnreadBadge(channel, count);
        this._scheduleChannelSort();
    },

    // Re-derive without the live-arrival bump, for callers that only changed which stored messages are visible.
    refreshUnreadCount(channel) {
        if (this._isPublicUnreadKey(channel)) { this._applyPublicUnread(channel); return; }
        let count = this._recomputeUnreadCount(channel);
        if (this._unreadCountStillValid(channel)) {
            count = Math.max(count, this._standingUnread(channel));
        }
        this._setUnreadCount(channel, count);
        this._persistUnreadCounts();
        this._renderUnreadBadge(channel, count);
        this._scheduleChannelSort();
    },

    _applyPublicUnread(channel) {
        const count = this._publicUnreadCount(channel);
        if ((this.unreadCounts.get(channel) || 0) === count && this.unreadCounts.has(channel) === (count > 0)) return;
        this._setUnreadCount(channel, count);
        this._persistUnreadCounts();
        this._renderUnreadBadge(channel, count);
        this._scheduleChannelSort();
    },

    _markReadStateKnown() {
        if (this._readStateKnown !== false) return;
        this._readStateKnown = true;
        if (this._readStateKnownTimer) {
            clearTimeout(this._readStateKnownTimer);
            this._readStateKnownTimer = null;
        }
        this._seedUnreadFromD1Activity();
        this.recomputeAllUnreadCounts();
        if (typeof this._scheduleAppBadge === 'function') this._scheduleAppBadge();
    },

    _awaitReadState(ms) {
        if (this._readStateKnown === true) return;
        this._readStateKnown = false;
        if (this._readStateKnownTimer) clearTimeout(this._readStateKnownTimer);
        this._readStateKnownTimer = setTimeout(() => {
            this._readStateKnownTimer = null;
            this._markReadStateKnown();
        }, ms || 15000);
    },

    // Derived from cached messages newer than lastRead so it can't drift from the cache.
    _recomputeUnreadCount(channel) {
        if (!this.channelLastRead) this.channelLastRead = new Map();
        const lastRead = this.channelLastRead.get(channel) || 0;
        let messages;
        const chan = this._isPublicUnreadKey(channel);
        if (!chan) {
            messages = this.pmMessages && this.pmMessages.get(channel);
        } else {
            messages = this.messages && this.messages.get(channel);
        }
        if (!Array.isArray(messages) || messages.length === 0) return 0;
        const idx = typeof this._msgIndexOf === 'function' ? this._msgIndexOf(messages) : null;
        if (!idx) return this._unreadTally(messages, 0, messages.length, lastRead, null, chan ? this._unreadView(messages) : null);
        if (!this._unreadMemo) this._unreadMemo = new WeakMap();
        const state = this._unreadState(lastRead);
        const memo = this._unreadMemo.get(messages);
        const n = messages.length;
        if (memo && memo.idx === idx && this._unreadSame(memo, state) && Date.now() < memo.until
            && n >= memo.n && messages[0] === memo.first && messages[memo.n - 1] === memo.last && this._unreadPeopleSame(memo)
            && !this._unreadRootArrived(memo, messages, n)) {
            let count = memo.count;
            const view = memo.view ? this._unreadView(messages, memo.view.track) : null;
            for (const m of memo.pending) count += this._unreadTally([m], 0, 1, lastRead, memo.people, view);
            count += this._unreadTally(messages, memo.n, n, lastRead, memo.people, view);
            if (view && view.track.until < memo.until) memo.until = view.track.until;
            memo.count = count;
            memo.n = n;
            memo.last = messages[n - 1];
            memo.pending.clear();
            return count;
        }
        const people = this._unreadNymsMatter() ? new Map() : null;
        const view = chan ? this._unreadView(messages) : null;
        const count = this._unreadTally(messages, 0, n, lastRead, people, view);
        const until = Math.min(this._unreadMuteUntil(), view ? view.track.until : Infinity);
        this._unreadMemo.set(messages, { idx, lastRead, sig: state.sig, refs: state.refs, until, n, first: messages[0], last: messages[n - 1], pending: new Set(), count, people, view: view ? { track: view.track } : null });
        return count;
    },

    _unreadView(list, track) {
        return {
            list,
            own: this._unreadOwnKeys(),
            threads: typeof this.threadsEnabled === 'function' && !!this.threadsEnabled(),
            gates: typeof this._clientGatesActive === 'function' && !!this._clientGatesActive(),
            track: track || { roots: new Set(), until: Infinity }
        };
    },

    _unreadRootArrived(memo, messages, n) {
        const track = memo.view && memo.view.track;
        if (!track || !track.roots.size) return false;
        for (const m of memo.pending) if (m && track.roots.has(m.id)) return true;
        for (let i = memo.n; i < n; i++) if (messages[i] && track.roots.has(messages[i].id)) return true;
        return false;
    },

    _unreadTally(messages, from, to, lastRead, people, view) {
        const filtered = typeof this.isContentHidden === 'function';
        const held = this._pmPieceHolds;
        const drawn = view && typeof this._channelDrawn === 'function';
        let count = 0;
        for (let i = from; i < to; i++) {
            const m = messages[i];
            if (!m || m.isOwn || m.slowHeld || m._spamGated) continue;
            if (held && held.has(m)) continue;
            if ((m.created_at || 0) <= lastRead) continue;
            if (view && m.pubkey && view.own.has(m.pubkey)) continue;
            if (people && filtered && Array.isArray(m.people) && m.people.length) this._unreadNotePeople(people, m.people);
            if (filtered ? this.isContentHidden(m) : (this.blockedUsers && m.pubkey && this.blockedUsers.has(m.pubkey))) continue;
            if (drawn && !this._channelDrawn(m, view.list, view.threads, view.gates)) continue;
            if (view) {
                if (view.threads && m.threadRoot) view.track.roots.add(m.threadRoot);
                if (m.expiresAt > 0) view.track.until = Math.min(view.track.until, m.expiresAt * 1000);
            }
            count++;
        }
        return count;
    },

    _unreadNymOf(pk) {
        const ctx = typeof this._cfCtx === 'function' ? this._cfCtx() : null;
        return ctx && typeof ctx.nymOf === 'function' ? String(ctx.nymOf(pk) || '') : '';
    },

    _unreadNotePeople(people, list) {
        for (const pk of list) {
            if (typeof pk === 'string' && pk && !people.has(pk)) people.set(pk, this._unreadNymOf(pk));
        }
    },

    _unreadNymsMatter() {
        if (this.blockedKeywords && this.blockedKeywords.size) return true;
        return typeof this.activeFilterPacks === 'function' && this.activeFilterPacks().length > 0;
    },

    _unreadPeopleSame(memo) {
        if (!memo.people) return true;
        for (const [pk, nym] of memo.people) if (this._unreadNymOf(pk) !== nym) return false;
        return true;
    },

    _unreadState(lastRead) {
        const size = (v) => (v && typeof v.size === 'number' ? v.size : (Array.isArray(v) ? v.length : 0));
        const gates = typeof this._clientGatesActive === 'function' && this._clientGatesActive() ? 1 : 0;
        const sig = [lastRead, this.pubkey || '', this.nym || '', typeof this.threadsEnabled === 'function' && this.threadsEnabled() ? 1 : 0, size(this._unreadOwnKeys()), this._cfVersion || 0, this._cfEditEpoch || 0, this._cnFilterEpoch || 0,
            this._unreadEpoch || 0, size(this.blockedUsers), size(this.blockedKeywords), size(this.deletedEventIds), size(this._quiet),
            size(this.autoMutedPubkeys), size(this.friends), size(this.blockedChannels), size(this.hiddenChannels),
            this.spamFilterEnabled === false ? 0 : 1, this.spamFilterAggressive === false ? 0 : 1, this.notifyFriendsOnly ? 1 : 0, gates,
            typeof this.isContentHidden === 'function' ? 1 : 0, typeof window !== 'undefined' && window.NymContentFilter ? 1 : 0].join('|');
        const refs = [this.blockedUsers, this.blockedKeywords, this.deletedEventIds, this._quiet, this.autoMutedPubkeys, this.friends, this._pmPieceHolds, this.channelLastRead];
        return { sig, refs };
    },

    _unreadSame(memo, state) {
        if (memo.sig !== state.sig) return false;
        for (let i = 0; i < state.refs.length; i++) if (memo.refs[i] !== state.refs[i]) return false;
        return true;
    },

    _unreadMuteUntil() {
        const muted = this.autoMutedPubkeys;
        if (!muted || typeof muted.values !== 'function' || !muted.size) return Infinity;
        let until = Infinity;
        for (const v of muted.values()) if (typeof v === 'number' && v < until) until = v;
        return until;
    },

    _unreadStale() {
        this._unreadEpoch = (this._unreadEpoch || 0) + 1;
    },

    _unreadDrop(arr) {
        if (this._unreadMemo && arr) this._unreadMemo.delete(arr);
    },

    _unreadNoteAdd(arr, msg, idx, fresh) {
        const memo = this._unreadMemo ? this._unreadMemo.get(arr) : null;
        if (!memo) return;
        if (!idx || !fresh || idx.clash || memo.idx !== idx) { this._unreadMemo.delete(arr); return; }
        const end = memo.n;
        if (arr[end - 1] === memo.last && arr[0] === memo.first) return;
        if (arr[end] === memo.last && (arr[0] === memo.first || (arr[0] === msg && arr[1] === memo.first))) {
            memo.n = end + 1;
            memo.first = arr[0];
            memo.pending.add(msg);
            return;
        }
        this._unreadMemo.delete(arr);
    },

    _unreadCarry(from, to, dropped) {
        const memo = this._unreadMemo ? this._unreadMemo.get(from) : null;
        if (!memo) return;
        this._unreadMemo.delete(from);
        if (from === to || !Array.isArray(dropped) || to.length + dropped.length !== from.length || !to.length) return;
        const end = memo.n;
        if (from[0] !== memo.first || from[end - 1] !== memo.last || !(Date.now() < memo.until)) return;
        const lastRead = memo.lastRead;
        if (!this._unreadSame(memo, this._unreadState(lastRead))) return;
        let count = memo.count;
        let gone = 0;
        const view = memo.view ? this._unreadView(from, memo.view.track) : null;
        for (const i of dropped) {
            if (!(i >= 0 && i < end)) continue;
            const m = from[i];
            if (m === memo.last) return;
            gone++;
            if (memo.pending.has(m)) memo.pending.delete(m);
            else count -= this._unreadTally(from, i, i + 1, lastRead, null, view);
        }
        const n = end - gone;
        if (n <= 0 || to[n - 1] !== memo.last) return;
        memo.count = count;
        memo.n = n;
        memo.first = to[0];
        this._unreadMemo.set(to, memo);
    },

    _markChannelRead(channel, ts) {
        if (!this.channelLastRead) this.channelLastRead = new Map();
        const cur = this.channelLastRead.get(channel) || 0;
        const next = ts || Math.floor(Date.now() / 1000);
        if (next > cur) {
            this.channelLastRead.set(channel, next);
            this._persistUnreadCounts();
            const anonOnly = typeof this._anonLaneAdvance === 'function' && this._anonLaneAdvance(channel, 0, (m) => m.created_at > cur && m.created_at <= next);
            if (typeof this._readAnonHold === 'function') this._readAnonHold(channel, anonOnly);
            if (!anonOnly && typeof this._syncReadStateToD1 === 'function') this._syncReadStateToD1(false, channel);
            if (typeof this._markConversationNotificationsSeen === 'function') {
                this._markConversationNotificationsSeen(channel, next);
            }
        }
    },

    _renderUnreadBadge(channel, count) {
        let item = null;
        const pmList = document.getElementById('pmList');
        const channelList = document.getElementById('channelList');
        if (channel.startsWith('pm-')) {
            const keys = channel.substring(3).split('-');
            const otherPubkey = keys.find(k => k !== this.pubkey) || keys[0];
            if (otherPubkey) item = pmList?.querySelector(`.pm-item[data-pubkey="${otherPubkey}"]`);
        } else if (channel.startsWith('group-')) {
            const groupId = channel.substring(6);
            item = pmList?.querySelector(`[data-group-id="${groupId}"]`);
        } else if (channel.startsWith('#')) {
            item = channelList?.querySelector(`[data-geohash="${channel.substring(1)}"]`);
        } else {
            item = channelList?.querySelector(`[data-channel="${channel}"][data-geohash=""]`);
        }
        if (!item) return;
        const shown = this._readStateKnown === false ? 0 : count;
        const badge = item.querySelector('.unread-badge');
        if (badge) {
            badge.textContent = shown > 99 ? '99+' : shown;
            badge.style.display = shown > 0 ? 'block' : 'none';
        }
        const unread = shown > 0;
        if (item.classList.contains('has-unread') === unread) return;
        item.classList.toggle('has-unread', unread);
        if (!channel.startsWith('pm-') && !channel.startsWith('group-')) this._sbSoon('channelList');
    },

    _sbSoon(listId) {
        if (!this._sbDue) this._sbDue = new Set();
        if (this._sbDue.has(listId)) return;
        this._sbDue.add(listId);
        const run = () => {
            this._sbDue.delete(listId);
            this.updateViewMoreButton(listId);
        };
        if (typeof queueMicrotask === 'function') queueMicrotask(run);
        else Promise.resolve().then(run);
    },

    _scheduleChannelSort() {
        const SORT_THROTTLE_MS = 300;
        const now = Date.now();
        const last = this._lastChannelSortAt || 0;
        const elapsed = now - last;

        if (elapsed >= SORT_THROTTLE_MS) {
            if (this._sortDebounceTimer) {
                clearTimeout(this._sortDebounceTimer);
                this._sortDebounceTimer = null;
            }
            this._lastChannelSortAt = now;
            this.sortChannelsByActivity();
            return;
        }

        if (this._sortDebounceTimer) return;
        this._sortDebounceTimer = setTimeout(() => {
            this._sortDebounceTimer = null;
            this._lastChannelSortAt = Date.now();
            this.sortChannelsByActivity();
        }, SORT_THROTTLE_MS - elapsed);
    },

    _noteChannelsChanged() {
        this._channelsRev = (this._channelsRev || 0) + 1;
        if (typeof this._scheduleSidebarTypingSync === 'function') this._scheduleSidebarTypingSync();
    },

    _channelJoinRanks() {
        const joined = this.userJoinedChannels || new Set();
        const channels = this.channels || new Map();
        const rev = this._channelsRev || 0;
        const cached = this._joinRanks;
        if (cached && cached.rev === rev && cached.size === channels.size
            && cached.joined === joined && cached.keys.length === joined.size) {
            let i = 0;
            let same = true;
            for (const key of joined) {
                if (key !== cached.keys[i++]) { same = false; break; }
            }
            if (same) return cached.map;
        }
        const keys = [...joined];
        const map = new Map();
        for (const key of keys) map.set(key, map.size);
        for (const key of channels.keys()) if (!map.has(key)) map.set(key, map.size);
        this._joinRanks = { rev, size: channels.size, joined, keys, map };
        return map;
    },

    sortChannelsByActivity() {
        const channelList = document.getElementById('channelList');
        const channels = Array.from(channelList.querySelectorAll('.channel-item'));

        const scrollTop = channelList.scrollTop;

        const ranks = this._channelJoinRanks();
        const proximity = !!(this.settings.sortByProximity && this.userLocation);
        const pinAt = typeof this._pinChannelIndex === 'function'
            ? (el) => this._pinChannelIndex(el) : (el) => (el.classList.contains('pinned') ? 0 : -1);
        const rows = channels.map((el) => {
            const geohash = el.dataset.geohash;
            const key = geohash || el.dataset.channel;
            const activityKey = geohash ? `#${geohash}` : el.dataset.channel;
            let distance = null;
            if (proximity && geohash && this.isValidGeohash(geohash)) {
                try {
                    const coords = this.decodeGeohash(geohash);
                    distance = this.calculateDistance(
                        this.userLocation.lat, this.userLocation.lng,
                        coords.lat, coords.lng
                    );
                } catch (e) {
                }
            }
            const rank = ranks.get(key);
            return {
                el,
                isDefault: key === 'nymchat',
                pin: pinAt(el),
                active: el.classList.contains('active'),
                distance,
                activity: this.channelLastActivity.get(activityKey) || 0,
                unread: this.unreadCounts.get(activityKey) || 0,
                rank: rank === undefined ? ranks.size : rank,
            };
        });

        rows.sort((a, b) => {
            if (a.isDefault) return -1;
            if (b.isDefault) return 1;

            if (a.pin >= 0 && b.pin >= 0 && a.pin !== b.pin) return a.pin - b.pin;
            if (a.pin >= 0 && b.pin < 0) return -1;
            if (a.pin < 0 && b.pin >= 0) return 1;

            if (a.active && !b.active) return -1;
            if (!a.active && b.active) return 1;

            if (a.distance !== null && b.distance !== null) return a.distance - b.distance;

            // Sort by most recent activity so live channels rise regardless of stale cached unread counts.
            if (a.activity !== b.activity) return b.activity - a.activity;
            if (a.unread !== b.unread) return b.unread - a.unread;
            return a.rank - b.rank;
        });
        const sorted = rows.map((r) => r.el);

        if (sorted.some((channel, i) => channel !== channels[i])) {
            let at = channelList.firstElementChild;
            for (const channel of sorted) {
                if (channel === at) { at = at.nextElementSibling; continue; }
                channelList.insertBefore(channel, at);
            }
        }

        // Hidden/blocked state must be settled before updateViewMoreButton counts visible rows.
        this.applyHiddenChannels();

        this.updateViewMoreButton('channelList');

        const searchInput = document.getElementById('channelSearch');
        if (searchInput && searchInput.value.trim().length > 0) {
            this.filterChannels(searchInput.value);
        }

        channelList.scrollTop = scrollTop;
    },

    clearUnreadCount(channel) {
        if (!this.channelLastRead) this.channelLastRead = new Map();
        const prevRead = this.channelLastRead.get(channel) || 0;
        let lastTs = Math.max(Math.floor(Date.now() / 1000), prevRead);
        let messages;
        if (channel.startsWith('pm-') || channel.startsWith('group-')) {
            messages = this.pmMessages && this.pmMessages.get(channel);
        } else {
            messages = this.messages && this.messages.get(channel);
        }
        if (Array.isArray(messages)) {
            for (const m of messages) {
                if (m && (m.created_at || 0) > lastTs) lastTs = m.created_at;
            }
        }
        this.channelLastRead.set(channel, lastTs);
        this._setUnreadCount(channel, 0);
        this._persistUnreadCounts(true);
        const anonRead = typeof this._anonLaneAdvance === 'function' && this._anonLaneAdvance(channel, 0, (m) => (m.created_at || 0) > prevRead && (m.created_at || 0) <= lastTs);
        if (typeof this._readAnonHold === 'function') this._readAnonHold(channel, anonRead);
        if (!anonRead && typeof this._syncReadStateToD1 === 'function') this._syncReadStateToD1(false, channel);
        this._renderUnreadBadge(channel, 0);
        if (typeof this._markConversationNotificationsSeen === 'function') {
            this._markConversationNotificationsSeen(channel, lastTs);
        }
    },

    navigateHistory(direction) {
        const input = document.getElementById('messageInput');

        if (direction === -1 && this.historyIndex > 0) {
            this.historyIndex--;
            input.value = this.commandHistory[this.historyIndex];
        } else if (direction === 1 && this.historyIndex < this.commandHistory.length - 1) {
            this.historyIndex++;
            input.value = this.commandHistory[this.historyIndex];
        } else if (direction === 1 && this.historyIndex === this.commandHistory.length - 1) {
            this.historyIndex = this.commandHistory.length;
            input.value = '';
        }

        this.autoResizeTextarea(input);
    },

    _persistUnreadCounts(immediate = false) {
        if (immediate) {
            if (this._persistUnreadTimer) {
                clearTimeout(this._persistUnreadTimer);
                this._persistUnreadTimer = null;
            }
            this._writeUnreadCountsToLocalStorage();
            return;
        }
        if (this._persistUnreadTimer) return;
        this._persistUnreadTimer = setTimeout(() => {
            this._persistUnreadTimer = null;
            this._writeUnreadCountsToLocalStorage();
        }, 1000);

        if (!this._unreadUnloadHooked && typeof window !== 'undefined') {
            this._unreadUnloadHooked = true;
            const flush = () => {
                this._persistUnreadCounts(true);
                if (typeof this._syncReadStateToD1 === 'function') this._syncReadStateToD1(true);
            };
            window.addEventListener('pagehide', flush);
            window.addEventListener('beforeunload', flush);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) flush();
            });
            window.addEventListener('freeze', flush);
        }
    },

    _UNREAD_STATE_MAX: 1000,
    _UNREAD_STATE_MAX_AGE: 90 * 24 * 60 * 60 * 1000,

    _unreadOpenKeys() {
        const open = new Set();
        if (this.channels) {
            for (const [k, c] of this.channels) {
                open.add(k);
                if (c && c.channel) open.add(c.channel);
                if (c && c.geohash) open.add('#' + c.geohash);
            }
        }
        if (this.pmConversations) {
            const pmKey = typeof this.getPMConversationKey === 'function' && this.pubkey;
            for (const k of this.pmConversations.keys()) {
                open.add(k);
                if (pmKey) open.add(this.getPMConversationKey(k));
            }
        }
        if (this.groupConversations) {
            for (const k of this.groupConversations.keys()) {
                open.add(k);
                open.add(typeof this.getGroupConversationKey === 'function' ? this.getGroupConversationKey(k) : 'group-' + k);
            }
        }
        if (this.currentChannel) open.add(this.currentChannel);
        if (this.currentGeohash) open.add('#' + this.currentGeohash);
        if (this._convRestore && this.channelLastRead) {
            for (const k of this.channelLastRead.keys()) {
                if (k.startsWith('pm-') || k.startsWith('group-')) open.add(k);
            }
        }
        return open;
    },

    _awaitConvRestore() {
        this._convRestore = new Set();
    },

    _noteConvRestore(part) {
        const parts = this._convRestore;
        if (!parts) return;
        parts.add(part);
        const archive = typeof this._pmArchiveAllowed === 'function' && this._pmArchiveAllowed();
        if (parts.has('cache') && parts.has('groups') && (parts.has('d1') || !archive)) this._convRestore = null;
    },

    _readMarkFromSync(key) {
        const m = /^pm-([0-9a-f]{64})$/.exec(key);
        return m && this.pubkey && typeof this.getPMConversationKey === 'function' ? this.getPMConversationKey(m[1]) : key;
    },

    _applySyncedLastRead(map) {
        if (!map || typeof map !== 'object') return false;
        if (!this.channelLastRead) this.channelLastRead = new Map();
        const advanced = [];
        for (const [k, v] of Object.entries(map)) {
            if (typeof v !== 'number' || v <= 0) continue;
            const ch = this._readMarkFromSync(k);
            const cur = this.channelLastRead.get(ch) || 0;
            if (v > cur) { this.channelLastRead.set(ch, v); advanced.push([ch, v]); }
        }
        if (!advanced.length) return false;
        if (typeof this._cnPruneRemoteRead === 'function') {
            try { this._cnPruneRemoteRead(advanced); } catch (_) { }
        }
        if (typeof this._markSyncedConversationsSeen === 'function') {
            try { this._markSyncedConversationsSeen(advanced); } catch (_) { }
        }
        if (typeof this._persistUnreadCounts === 'function') {
            this._persistUnreadCounts(true);
            if (typeof this._seedUnreadFromD1Activity === 'function') this._seedUnreadFromD1Activity();
            if (typeof this.recomputeAllUnreadCounts === 'function') this.recomputeAllUnreadCounts();
        }
        return true;
    },

    _readStateKept(entries, max) {
        if (!(entries.length > max)) return entries;
        const open = this._unreadOpenKeys();
        const kept = [];
        const rest = [];
        for (const e of entries) (open.has(e[0]) ? kept : rest).push(e);
        kept.sort((a, b) => b[1] - a[1]);
        rest.sort((a, b) => b[1] - a[1]);
        return kept.concat(rest).slice(0, max);
    },

    _unreadBounded(map, open, now) {
        const out = {};
        const rest = [];
        for (const [k, v] of map) {
            if (!(v > 0)) continue;
            if (open.has(k)) out[k] = v;
            else if (now - (v < 1e12 ? v * 1000 : v) <= this._UNREAD_STATE_MAX_AGE) rest.push([k, v]);
        }
        rest.sort((a, b) => b[1] - a[1]);
        for (const [k, v] of rest.slice(0, this._UNREAD_STATE_MAX)) out[k] = v;
        return out;
    },

    _writeUnreadCountsToLocalStorage() {
        if (this._panicking || this._deletingAccount) return;
        try {
            const now = Date.now();
            const open = this._unreadOpenKeys();
            const activity = this._unreadBounded(this.channelLastActivity, open, now);
            const lastRead = this.channelLastRead ? this._unreadBounded(this.channelLastRead, open, now) : {};
            const unread = {};
            for (const [k, v] of this.unreadCounts) {
                if (v > 0 && (open.has(k) || k in activity || k in lastRead)) unread[k] = v;
            }
            // The lastRead each stored count was computed against, to tell a thin cache from a stale count.
            const basis = {};
            if (this._unreadBasisRead) {
                for (const [k, v] of this._unreadBasisRead) {
                    if (unread[k] !== undefined) basis[k] = v;
                }
            }
            localStorage.setItem('nym_unread_counts', JSON.stringify(unread));
            localStorage.setItem('nym_channel_activity', JSON.stringify(activity));
            localStorage.setItem('nym_channel_last_read', JSON.stringify(lastRead));
            localStorage.setItem('nym_unread_basis', JSON.stringify(basis));
        } catch (_) { }
    },

    _hydrateUnreadCounts() {
        try {
            const u = localStorage.getItem('nym_unread_counts');
            if (u) {
                const parsed = JSON.parse(u);
                for (const [k, v] of Object.entries(parsed || {})) {
                    if (typeof v === 'number' && v > 0) this.unreadCounts.set(k, v);
                }
            }
            const a = localStorage.getItem('nym_channel_activity');
            if (a) {
                const parsed = JSON.parse(a);
                for (const [k, v] of Object.entries(parsed || {})) {
                    if (typeof v === 'number' && v > 0 && !this.channelLastActivity.has(k)) {
                        this.channelLastActivity.set(k, v);
                    }
                }
            }
            if (!this.channelLastRead) this.channelLastRead = new Map();
            const r = localStorage.getItem('nym_channel_last_read');
            if (r) {
                const parsed = JSON.parse(r);
                for (const [k, v] of Object.entries(parsed || {})) {
                    if (typeof v === 'number' && v > 0) this.channelLastRead.set(k, v);
                }
            }
            if (!this._unreadBasisRead) this._unreadBasisRead = new Map();
            const b = localStorage.getItem('nym_unread_basis');
            if (b) {
                const parsed = JSON.parse(b);
                for (const [k, v] of Object.entries(parsed || {})) {
                    if (typeof v === 'number' && v >= 0) this._unreadBasisRead.set(k, v);
                }
            }
        } catch (_) { }
        if (!this._cfLastSnap && typeof this._cfSnapshot === 'function') {
            try { this._cfLastSnap = this._cfSnapshot(); } catch (_) { }
        }
    },

    // Store an unread count and stamp the lastRead it was derived from.
    _setUnreadCount(channel, count) {
        if (typeof this._scheduleAppBadge === 'function') this._scheduleAppBadge();
        if (!this._unreadBasisRead) this._unreadBasisRead = new Map();
        if (count > 0) {
            this.unreadCounts.set(channel, count);
            this._unreadBasisRead.set(channel, (this.channelLastRead && this.channelLastRead.get(channel)) || 0);
        } else {
            this.unreadCounts.delete(channel);
            this._unreadBasisRead.delete(channel);
        }
    },

    // In seconds; channelLastActivity is in ms. Returns 0 when nothing is known.
    _channelActivityTime(channel) {
        let ts = 0;
        const ms = (this.channelLastActivity && this.channelLastActivity.get(channel)) || 0;
        if (ms > 0) ts = Math.floor(ms / 1000);
        const isConv = channel.startsWith('pm-') || channel.startsWith('group-');
        const store = isConv ? this.pmMessages : this.messages;
        const cached = store && store.get(channel);
        if (Array.isArray(cached)) {
            for (const m of cached) {
                if (m && (m.created_at || 0) > ts) ts = m.created_at;
            }
        }
        if (!isConv && channel.startsWith('#') && this._d1ChannelLast) {
            const d1 = this._d1ChannelLast.get(channel.slice(1)) || 0;
            if (d1 > ts) ts = d1;
        }
        return ts;
    },

    // Unstamped counts from older builds are treated as valid so an upgrade doesn't wipe badges.
    _unreadCountStillValid(channel) {
        const lastRead = (this.channelLastRead && this.channelLastRead.get(channel)) || 0;
        const basis = this._unreadBasisRead && this._unreadBasisRead.get(channel);
        if (basis === undefined) return true;
        if (lastRead <= basis) return true;
        // Only stale once the read mark reaches the newest known activity, not merely past the stamp.
        const activity = this._channelActivityTime(channel);
        if (activity <= 0) return true;
        return activity > lastRead;
    },

    _standingUnread(channel) {
        const count = this.unreadCounts.get(channel) || 0;
        if (!count) return 0;
        const basis = this._unreadBasisRead && this._unreadBasisRead.get(channel);
        const lastRead = (this.channelLastRead && this.channelLastRead.get(channel)) || 0;
        if (basis === undefined || lastRead <= basis) return count;
        const cached = this.pmMessages && this.pmMessages.get(channel);
        return Array.isArray(cached) && cached.length ? 0 : 1;
    },

    _contentFiltersChanged(opts) {
        this._cfVersion = (this._cfVersion || 0) + 1;
        if (opts && opts.force) this._cfForce = true;
        const run = () => {
            this._cfChangeTimer = null;
            const force = this._cfForce === true;
            this._cfForce = false;
            const snap = this._cfSnapshot();
            const prev = this._cfLastSnap || null;
            if (!force && prev && prev.sig === snap.sig) return;
            this._cfLastSnap = snap;
            this._cfRecountAll();
            this._cfRefreshRows();
            if (window.NymLayout && typeof window.NymLayout.refreshPreviews === 'function') window.NymLayout.refreshPreviews();
            if (typeof this._updateNotificationBadge === 'function') this._updateNotificationBadge();
            if (typeof this._refreshNotificationsModalIfOpen === 'function') this._refreshNotificationsModalIfOpen();
            for (const hook of ['_cnRefreshMentionsForFilters', '_refreshVisibleReactions', '_refreshAllThreadIndicators',
                'renderTypingIndicator', '_refreshGroupReaders', '_pruneHiddenNostrCards', '_pruneBlockedQuotes',
                '_refreshChannelPollsForFilters', '_ctRefreshSavedIfOpen', '_chRefreshForFilters', '_meshRefreshForFilters',
                '_cvRefreshForFilters', '_refreshGroupLabelsForFilters', '_closeHiddenSystemNotifications', '_etPruneHidden',
                '_callsRefreshForFilters', '_refreshFeedLinesForFilters', '_emojiRefreshForFilters', '_refreshGroupInfoForFilters', '_releaseHeldTags', '_p2pRefreshForFilters',
                '_botThinkingRefreshForFilters', '_discoveryRefreshForFilters']) {
                if (typeof this[hook] === 'function') {
                    try { this[hook](); } catch (_) { }
                }
            }
        };
        if (opts && opts.sync) {
            if (this._cfChangeTimer) clearTimeout(this._cfChangeTimer);
            run();
            return;
        }
        if (this._cfChangeTimer) return;
        this._cfChangeTimer = setTimeout(run, 60);
    },

    _cfSnapshot() {
        const sorted = (v) => Array.from(v || []).map((x) => String(x)).sort();
        const gates = typeof this._clientGatesActive === 'function' && this._clientGatesActive();
        const now = Date.now();
        const muted = [];
        if (this.autoMutedPubkeys && typeof this.autoMutedPubkeys.forEach === 'function') {
            this.autoMutedPubkeys.forEach((until, pk) => { if (until > now) muted.push(pk); });
        }
        muted.sort();
        const packs = typeof this.activeFilterPacks === 'function' ? sorted(this.activeFilterPacks()) : [];
        const ready = typeof this.loadedFilterPacks === 'function' ? sorted(this.loadedFilterPacks()) : [];
        const snap = {
            blockedUsers: new Set(this.blockedUsers || []),
            keywords: sorted(this.blockedKeywords),
            blockedChannels: sorted(this.blockedChannels),
            hiddenChannels: sorted(this.hiddenChannels),
            friends: new Set(this.friends || []),
            friendsOnly: !!this.notifyFriendsOnly,
            muted: new Set(muted),
            packs,
            gates: !!gates,
            spamOn: this.spamFilterEnabled !== false,
            spamAgg: this.spamFilterAggressive !== false
        };
        snap.sig = JSON.stringify([sorted(snap.blockedUsers), snap.keywords, snap.blockedChannels, snap.hiddenChannels,
            sorted(snap.friends), snap.friendsOnly, muted, packs, ready, snap.gates, snap.spamOn, snap.spamAgg]);
        return snap;
    },

    _cfRecountAll() {
        const keys = new Set();
        if (this.messages) for (const k of this.messages.keys()) keys.add(k);
        if (this.pmMessages) for (const k of this.pmMessages.keys()) keys.add(k);
        for (const k of keys) {
            if (!k) continue;
            const isConv = k.startsWith('pm-') || k.startsWith('group-');
            const store = isConv ? this.pmMessages : this.messages;
            const cached = store && store.get(k);
            if (!Array.isArray(cached) || cached.length === 0) continue;
            const count = this._recomputeUnreadCount(k);
            if ((this.unreadCounts.get(k) || 0) === count) continue;
            this._setUnreadCount(k, count);
            this._renderUnreadBadge(k, count);
        }
        if (typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);
    },

    _cfNewest(list) {
        const F = window.NymContentFilter;
        let all = 0;
        for (const m of list) {
            const ms = m ? this._messageMs(m) : 0;
            if (ms > all) all = ms;
        }
        const i = F ? F.lastVisible(this._cfCtx(), list, (m) => this._cfView(m)) : list.length - 1;
        return { all, visible: i >= 0 ? this._messageMs(list[i]) : 0 };
    },

    _pmPeerHidden(pubkey) {
        return !!pubkey && pubkey !== this.pubkey && typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey);
    },

    _cfRefreshRows() {
        const pmList = typeof document !== 'undefined' ? document.getElementById('pmList') : null;
        const moved = [];
        if (pmList) {
            for (const item of pmList.querySelectorAll('.pm-item')) {
                const pk = item.dataset ? item.dataset.pubkey : '';
                if (pk) item.classList.toggle('cf-hidden-row', this._pmPeerHidden(pk));
            }
        }
        const place = (selector, ts) => {
            const item = pmList && pmList.querySelector(selector);
            if (!item || !item.dataset || String(item.dataset.lastMessageTime) === String(ts)) return;
            item.dataset.lastMessageTime = ts;
            moved.push(item);
        };
        if (this.pmMessages) {
            for (const [key, list] of this.pmMessages) {
                if (!Array.isArray(list) || !list.length) continue;
                const { visible } = this._cfNewest(list);
                if (!(visible > 0)) continue;
                if (key.startsWith('group-')) {
                    const groupId = key.substring(6);
                    const group = this.groupConversations && this.groupConversations.get(groupId);
                    if (!group) continue;
                    group.lastMessageTime = visible;
                    place(`[data-group-id="${groupId}"]`, visible);
                    continue;
                }
                if (!key.startsWith('pm-') || list.some((m) => m && m.isGroup)) continue;
                const parts = key.substring(3).split('-');
                const peer = parts.find((k) => k !== this.pubkey) || parts[0];
                if (!/^[0-9a-f]{64}$/i.test(peer || '')) continue;
                const conv = this.pmConversations && this.pmConversations.get(peer);
                if (conv) {
                    conv.lastMessageTime = visible;
                    place(`.pm-item[data-pubkey="${peer}"]`, visible);
                    continue;
                }
                const closedAt = this.closedPMs && this.closedPMs.has(peer)
                    ? ((this.closedPMTimes && this.closedPMTimes.get(peer)) || 0) : -1;
                if (closedAt >= 0 && Math.floor(visible / 1000) <= closedAt) continue;
                if (typeof this.addPMConversation !== 'function') continue;
                const nym = typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(peer) : '';
                this.addPMConversation(nym, peer, visible);
                const unread = this._recomputeUnreadCount(key);
                if (unread) {
                    this._setUnreadCount(key, unread);
                    this._renderUnreadBadge(key, unread);
                }
            }
        }
        if (pmList && typeof this.insertPMInOrder === 'function') {
            for (const item of moved) {
                if (item.parentNode) item.remove();
                this.insertPMInOrder(item, pmList);
            }
        }
        if (pmList && this.listExpansionStates && typeof this.updateViewMoreButton === 'function') this.updateViewMoreButton('pmList');
        let channelsMoved = false;
        if (this.messages && this.channelLastActivity) {
            for (const [key, list] of this.messages) {
                if (!Array.isArray(list) || !list.length) continue;
                const { all, visible } = this._cfNewest(list);
                const cur = this.channelLastActivity.get(key);
                if (cur !== undefined && cur > all) continue;
                if (visible > 0) {
                    if (cur !== visible) { this.channelLastActivity.set(key, visible); channelsMoved = true; }
                } else if (cur !== undefined) {
                    this.channelLastActivity.delete(key);
                    channelsMoved = true;
                }
            }
        }
        if (channelsMoved && typeof this._scheduleChannelSort === 'function') this._scheduleChannelSort();
    },

    recomputeAllUnreadCounts() {
        const keys = new Set();
        if (this.messages) for (const k of this.messages.keys()) keys.add(k);
        if (this.pmMessages) for (const k of this.pmMessages.keys()) keys.add(k);
        if (this.unreadCounts) for (const k of this.unreadCounts.keys()) keys.add(k);
        for (const k of keys) {
            if (!k) continue;
            const isConv = k.startsWith('pm-') || k.startsWith('group-');
            const store = isConv ? this.pmMessages : this.messages;
            const cached = store && store.get(k);
            let count;
            if (!isConv) {
                count = this._publicUnreadCount(k);
            } else if (Array.isArray(cached) && cached.length > 0) {
                count = this._recomputeUnreadCount(k);
            } else {
                count = this._unreadCountStillValid(k) ? this._standingUnread(k) : 0;
            }
            this._setUnreadCount(k, count);
            this._renderUnreadBadge(k, count);
        }
        this._persistUnreadCounts(true);
    },

});
