// mesh-ui.js - wires the Bluetooth mesh into the app

// `NYM` is read as the lexical global from app.js (loaded first), never `window.NYM`, which is always undefined.
(function () {
    const MESH_CHANNEL = '~mesh';
    const MESH_LIST_FIRST = 5;
    const MESH_LIST_STEP = 20;
    const LEGACY_MESH = 'mesh';
    const MESH_SPLIT_FLAG = 'nym_meshsplit_v1';
    const MESH_SPLIT_MSGS_FLAG = 'nym_meshsplit_msgs_v1';
    const BT_GLYPH = '<polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"></polyline>';

    function isBluetoothMeshChannel(key) {
        if (typeof key !== 'string' || !key) return false;
        return (key.charAt(0) === '#' ? key.slice(1) : key) === MESH_CHANNEL;
    }

    function isLegacyBluetoothMessage(m) {
        if (!m) return false;
        if (m.isMesh) return true;
        const id = typeof m.id === 'string' ? m.id : '';
        if (id.indexOf('mesh-') === 0 || id.indexOf('_optim_mesh') === 0) return true;
        return typeof m.pubkey === 'string' && m.pubkey.indexOf('mesh:') === 0;
    }

    const G = (typeof window !== 'undefined' ? window : globalThis);
    G.NymMeshChannel = Object.freeze({
        KEY: MESH_CHANNEL,
        LEGACY: LEGACY_MESH,
        LABEL: '#' + LEGACY_MESH,
        isBluetoothMeshChannel,
        isLegacyBluetoothMessage,
        glyphSvg(size) {
            const px = size || 16;
            return `<svg class="channel-glyph mesh-bt-glyph" viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BT_GLYPH}</svg>`;
        },
    });
    const MESH_GOSSIP_KEY = 'nym_mesh_gossip_archive';
    // A private half lost on reload is mail nobody can open, so it outlives the session.
    const MESH_PREKEYS_KEY = 'nym_mesh_prekeys_v1';
    // The peer's announce may be minutes old; silence is an answer, not a hang.
    const MESH_PING_TIMEOUT_MS = 10 * 1000;
    const MESH_FAILOVER_MS = 4000;
    const MESH_REACH_VERIFIED_MS = 60 * 1000;
    const MESH_REACH_UNVERIFIED_MS = 45 * 1000;
    const MESH_PM_MAX_BYTES = 255;
    const MESH_GROUPS_KEY = 'nym_mesh_groups';
    const MESH_GROUP_KINDS_KEY = 'nym_mesh_group_kinds';
    const MESH_GROUP_PW_KEY = 'nym_mesh_group_pw';
    const MESH_ENABLED_KEY = 'nym_mesh_enabled';
    const MESH_PREFER_KEY = 'nym_mesh_prefer';
    const MESH_NOT_RUNNING = "The Bluetooth mesh isn't running.";
    const MESH_CHANNEL_RECENT_MS = 10 * 60 * 1000;
    const MESH_REACH_TICK_MS = 15 * 1000;
    const MESH_BT_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/></svg>';
    const BITCHAT_ACCOUNTS_KEY = 'nym_bitchat_account_peers';
    const hexOf = (b) => Array.from(b || [], (x) => x.toString(16).padStart(2, '0')).join('');
    const boundNoise = (v) => (typeof v === 'string' ? v : (v && typeof v.noise === 'string' ? v.noise : ''));

    Object.assign(NYM.prototype, {

        isBluetoothMeshChannel(key) {
            return isBluetoothMeshChannel(key);
        },

        _meshSplitMoveKey(map, from, to) {
            if (!map || typeof map.has !== 'function' || !map.has(from)) return false;
            if (!map.has(to)) map.set(to, map.get(from));
            map.delete(from);
            return true;
        },

        _meshSplitMigrateState() {
            let done = null;
            try { done = localStorage.getItem(MESH_SPLIT_FLAG); } catch (_) { }
            if (done) return;
            const joined = !!(this.userJoinedChannels && this.userJoinedChannels.has(LEGACY_MESH));
            try {
                const raw = localStorage.getItem('nym_mesh_outbox');
                const list = raw ? JSON.parse(raw) : null;
                if (Array.isArray(list) && list.some((e) => e && e.target === LEGACY_MESH)) {
                    localStorage.setItem('nym_mesh_outbox', JSON.stringify(list.filter((e) => !(e && e.target === LEGACY_MESH))));
                    this._meshOutbox = null;
                }
            } catch (_) { }
            if (!joined) {
                if (this.pinnedChannels && this.pinnedChannels.has(LEGACY_MESH)) {
                    this.pinnedChannels.delete(LEGACY_MESH);
                    this.pinnedChannels.add(MESH_CHANNEL);
                    try { localStorage.setItem('nym_pinned_channels', JSON.stringify(Array.from(this.pinnedChannels))); } catch (_) { }
                }
                let moved = false;
                for (const map of [this.unreadCounts, this.channelLastRead, this.channelLastActivity]) {
                    if (this._meshSplitMoveKey(map, '#' + LEGACY_MESH, '#' + MESH_CHANNEL)) moved = true;
                    if (this._meshSplitMoveKey(map, LEGACY_MESH, MESH_CHANNEL)) moved = true;
                }
                if (moved && typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);
                try {
                    if (localStorage.getItem('nym_last_view') === '#' + LEGACY_MESH) localStorage.setItem('nym_last_view', '#' + MESH_CHANNEL);
                } catch (_) { }
                try {
                    const saved = JSON.parse(localStorage.getItem('nym_auto_ephemeral_channel') || 'null');
                    if (saved && (saved.geohash || saved.channel) === LEGACY_MESH) {
                        localStorage.setItem('nym_auto_ephemeral_channel', JSON.stringify({ channel: MESH_CHANNEL, geohash: MESH_CHANNEL }));
                    }
                } catch (_) { }
                try {
                    const cols = JSON.parse(localStorage.getItem('nym_columns_layout') || 'null');
                    if (Array.isArray(cols) && cols.some((c) => c && c.type === 'channel' && (c.geohash || c.channel) === LEGACY_MESH)) {
                        const next = cols.map((c) => (c && c.type === 'channel' && (c.geohash || c.channel) === LEGACY_MESH) ? Object.assign({}, c, { channel: MESH_CHANNEL, geohash: MESH_CHANNEL }) : c);
                        localStorage.setItem('nym_columns_layout', JSON.stringify(next));
                        if (Array.isArray(this.columnsLayout)) this.columnsLayout = next;
                    }
                } catch (_) { }
            }
            try { localStorage.setItem(MESH_SPLIT_FLAG, '1'); } catch (_) { }
        },

        _meshSplitMigrateMessages() {
            let done = null;
            try { done = localStorage.getItem(MESH_SPLIT_MSGS_FLAG); } catch (_) { }
            if (done || this._meshSplitMsgsPending || !this.messages) return null;
            const joined = !!(this.userJoinedChannels && this.userJoinedChannels.has(LEGACY_MESH));
            const oldKey = '#' + LEGACY_MESH;
            const newKey = '#' + MESH_CHANNEL;
            const legacy = this.messages.get(oldKey);
            const writes = [];
            if (Array.isArray(legacy) && legacy.length) {
                const radio = [];
                const relay = [];
                for (const m of legacy) (isLegacyBluetoothMessage(m) ? radio : relay).push(m);
                if (radio.length) {
                    const into = (this.messages.get(newKey) || []).slice();
                    const seen = new Set(into.map((m) => m && m.id));
                    for (const m of radio) {
                        if (seen.has(m.id)) continue;
                        m.channel = MESH_CHANNEL;
                        m.geohash = MESH_CHANNEL;
                        m.isMesh = true;
                        into.push(m);
                    }
                    if (typeof this._compareMessages === 'function') into.sort((a, b) => this._compareMessages(a, b));
                    this.messages.set(newKey, into);
                    if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(newKey);
                    writes.push(this._meshSplitWriteBucket(newKey));
                }
                if (joined) {
                    if (radio.length) this.messages.set(oldKey, relay);
                } else {
                    this.messages.delete(oldKey);
                }
                if (radio.length || !joined) {
                    if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(oldKey);
                    writes.push(this._meshSplitWriteBucket(oldKey));
                }
                if (this.channelDOMCache && typeof this.channelDOMCache.delete === 'function') {
                    this.channelDOMCache.delete(oldKey);
                    this.channelDOMCache.delete(newKey);
                }
            }
            const mark = () => { try { localStorage.setItem(MESH_SPLIT_MSGS_FLAG, '1'); } catch (_) { } };
            if (!writes.length) { mark(); return null; }
            this._meshSplitMsgsPending = true;
            return Promise.all(writes).then(mark, () => { }).finally(() => { this._meshSplitMsgsPending = false; });
        },

        _meshSplitWriteBucket(key) {
            if (typeof this._cachePut !== 'function' || typeof this._cacheDelete !== 'function') return Promise.resolve();
            const list = this.messages.get(key);
            if (!Array.isArray(list) || !list.length) return Promise.resolve(this._cacheDelete('channels', key));
            return Promise.resolve(this._cachePut('channels', { key, messages: list.map((m) => this._serialiseMessage(m)) }));
        },

        meshSupported() {
            return !!(window.NymMeshLinks && window.NymMeshLinks.isSupported());
        },

        async meshUsable() {
            if (!this.meshSupported()) return false;
            try { return await window.NymMeshCrypto.cryptoSupported(); } catch (_) { return false; }
        },

        async initMeshUI() {
            const row = document.getElementById('meshStatusRow');
            if (!row) return;
            this._wrapMeshNav();
            this._meshAvailable = await this.meshUsable();
            if (!this._meshAvailable) { row.classList.add('nm-hidden'); return; }
            row.classList.remove('nm-hidden');
            this._meshLog = [];
            this._renderMeshStatusRow();
            if (this._meshRestoreAsked) this.meshRestoreOnLoad().catch(() => { });
        },

        meshRememberSwitch(on) {
            try { localStorage.setItem(MESH_ENABLED_KEY, on ? '1' : '0'); } catch (_) { }
        },

        async meshRestoreOnLoad() {
            this._meshRestoreAsked = true;
            if (!this._meshAvailable) return false;
            let on = false;
            try { on = localStorage.getItem(MESH_ENABLED_KEY) === '1'; } catch (_) { }
            if (!on) return false;
            const bt = typeof navigator !== 'undefined' ? navigator.bluetooth : null;
            if (!bt || typeof bt.getDevices !== 'function') return false;
            if (this._mesh && this._mesh.running) return true;
            await this.startMesh();
            return true;
        },

        meshPreferOn() {
            try { return localStorage.getItem(MESH_PREFER_KEY) !== '0'; } catch (_) { return true; }
        },

        setMeshPrefer(on, fromSync) {
            try { localStorage.setItem(MESH_PREFER_KEY, on ? '1' : '0'); } catch (_) { }
            if (typeof this._meshPrefNoted === 'function') this._meshPrefNoted('meshPrefer', fromSync);
        },

        meshPmFits(content) {
            return new TextEncoder().encode(String(content || '')).length <= MESH_PM_MAX_BYTES;
        },

        _meshGroupSet() {
            if (this._meshGroups) return this._meshGroups;
            const set = new Set();
            try {
                const raw = JSON.parse(localStorage.getItem(MESH_GROUPS_KEY) || '[]');
                if (Array.isArray(raw)) {
                    for (const g of raw) if (typeof g === 'string' && g) set.add(g);
                }
            } catch (_) { }
            this._meshGroups = set;
            return set;
        },

        _meshGroupsSave() {
            try { localStorage.setItem(MESH_GROUPS_KEY, JSON.stringify([...this._meshGroupSet()].sort())); } catch (_) { }
            try { localStorage.setItem(MESH_GROUP_KINDS_KEY, JSON.stringify(this._meshGroupKinds())); } catch (_) { }
        },

        _meshGroupKinds() {
            if (this._meshKinds) return this._meshKinds;
            const kinds = Object.create(null);
            let raw = null;
            try { raw = localStorage.getItem(MESH_GROUP_KINDS_KEY); } catch (_) { raw = null; }
            if (raw == null) {
                for (const g of this._meshGroupSet()) kinds[g] = '?';
            } else {
                try {
                    const p = JSON.parse(raw);
                    if (p && typeof p === 'object' && !Array.isArray(p)) {
                        for (const k of Object.keys(p)) if (k && (p[k] === 'pw' || p[k] === '?')) kinds[k] = p[k];
                    }
                } catch (_) { }
            }
            this._meshKinds = kinds;
            if (raw == null) this._meshGroupsSave();
            return kinds;
        },

        _meshVaultOn() {
            return typeof this.vaultEnabled === 'function' && this.vaultEnabled() && !!this._vaultKey
                && typeof this._vaultEncrypt === 'function' && typeof this._vaultDecrypt === 'function';
        },

        async _meshPwRead() {
            let raw = null;
            try { raw = localStorage.getItem(MESH_GROUP_PW_KEY); } catch (_) { return null; }
            if (!raw) return {};
            if (!String(raw).startsWith('enc:v1:')) {
                try { localStorage.removeItem(MESH_GROUP_PW_KEY); } catch (_) { }
                return {};
            }
            if (!this._meshVaultOn()) return null;
            try {
                const p = JSON.parse(await this._vaultDecrypt(raw));
                return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
            } catch (_) { return null; }
        },

        _meshPwQueue(job) {
            const next = (this._meshPwChain || Promise.resolve()).then(job, job).catch(() => { });
            this._meshPwChain = next;
            return next;
        },

        _meshPwStore(name, password) {
            return this._meshPwQueue(async () => {
                if (!this._meshVaultOn()) return;
                const map = await this._meshPwRead();
                if (!map) return;
                map[name] = password;
                const blob = await this._vaultEncrypt(JSON.stringify(map));
                if (this._meshVaultOn() && this._meshGroupSet().has(name)) localStorage.setItem(MESH_GROUP_PW_KEY, blob);
            });
        },

        _meshPwDrop(name) {
            return this._meshPwQueue(async () => {
                const map = await this._meshPwRead();
                if (!map || !this._meshVaultOn()) {
                    if (map === null || Object.prototype.hasOwnProperty.call(map, name)) localStorage.removeItem(MESH_GROUP_PW_KEY);
                    return;
                }
                if (!Object.prototype.hasOwnProperty.call(map, name)) return;
                delete map[name];
                if (!Object.keys(map).length) {
                    localStorage.removeItem(MESH_GROUP_PW_KEY);
                    return;
                }
                localStorage.setItem(MESH_GROUP_PW_KEY, await this._vaultEncrypt(JSON.stringify(map)));
            });
        },

        _meshPwKeepSession() {
            if (!this._meshPwMem || !this._meshVaultOn()) return;
            for (const [g, pw] of this._meshPwMem) {
                if (this._meshGroupSet().has(g)) this._meshPwStore(g, pw);
            }
        },

        async _meshRestoreGroupKeys() {
            const mesh = this._mesh;
            if (!mesh || typeof mesh.setChannelPassword !== 'function' || typeof mesh.hasChannelKey !== 'function') return;
            const kinds = this._meshGroupKinds();
            const groups = this._meshGroupSet();
            const want = Object.keys(kinds).filter((g) => kinds[g] === 'pw' && groups.has(g) && !mesh.hasChannelKey('#' + g));
            if (!want.length) return;
            const mem = this._meshPwMem || new Map();
            const map = want.some((g) => !mem.has(g)) ? await this._meshPwRead() : null;
            for (const g of want) {
                let pw = mem.get(g) || '';
                if (!pw && map && Object.prototype.hasOwnProperty.call(map, g) && typeof map[g] === 'string') pw = map[g];
                if (!pw || !this._meshGroupSet().has(g)) continue;
                try { await mesh.setChannelPassword('#' + g, pw); } catch (_) { }
            }
        },

        meshGroupOnly(channel) {
            return !!channel && !isBluetoothMeshChannel(channel) && this._meshGroupSet().has(String(channel));
        },

        _meshGroupLeak(ev) {
            const groups = this._meshGroupSet();
            if (!groups.size || !ev || !Array.isArray(ev.tags) || ev.kind === 30078 || ev.kind === 1059) return false;
            return ev.tags.some((t) => Array.isArray(t) && (t[0] === 'g' || t[0] === 'd') && groups.has(String(t[1])));
        },

        meshGroupLocked(channel) {
            if (!channel || isBluetoothMeshChannel(channel) || !this._meshGroupSet().has(channel)) return false;
            if (!this._meshGroupKinds()[channel]) return false;
            const mesh = this._mesh;
            return !(mesh && typeof mesh.hasChannelKey === 'function' && mesh.hasChannelKey('#' + channel));
        },

        async meshPromptGroupPassword(channel) {
            try { await this._meshRestoreGroupKeys(); } catch (_) { }
            if (!this.meshGroupLocked(channel)) return false;
            this.openMeshJoin(channel);
            return true;
        },

        meshReachableNow(pubkey) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || !pubkey) return false;
            const list = Array.isArray(mesh.peerList) ? mesh.peerList : [];
            const peer = list.find((p) => p && p.nostrPubkey === pubkey);
            if (!peer) return false;
            if (peer.isDirectLink) return true;
            if (!(mesh.linkCount > 0)) return false;
            const age = Date.now() - (peer.lastSeen || 0);
            return age <= (peer.isVerified ? MESH_REACH_VERIFIED_MS : MESH_REACH_UNVERIFIED_MS);
        },

        meshForgetGroup(name) {
            const groups = this._meshGroupSet();
            if (!name || isBluetoothMeshChannel(name) || !groups.has(name)) return false;
            groups.delete(name);
            const kinds = this._meshGroupKinds();
            if (kinds[name]) {
                if (!this._meshForgotPw) this._meshForgotPw = new Set();
                this._meshForgotPw.add(name);
                delete kinds[name];
            }
            if (this._meshPwMem) this._meshPwMem.delete(name);
            this._meshGroupsSave();
            this._meshPwDrop(name);
            const mesh = this._mesh;
            if (mesh && typeof mesh.leaveChannel === 'function') {
                try { mesh.leaveChannel('#' + name); } catch (_) { }
            }
            if (this._meshChannelAt instanceof Map) this._meshChannelAt.delete(name);
            return true;
        },

        meshRememberGroup(name) {
            if (!name || isBluetoothMeshChannel(name)) return;
            const groups = this._meshGroupSet();
            if (groups.has(name)) return;
            groups.add(name);
            if (this._meshForgotPw && this._meshForgotPw.delete(name)) this._meshGroupKinds()[name] = 'pw';
            this._meshGroupsSave();
        },

        meshChannelRecent(channel) {
            if (!channel) return false;
            if (isBluetoothMeshChannel(channel)) return true;
            const at = this._meshChannelAt instanceof Map ? this._meshChannelAt.get(channel) : 0;
            return !!at && Date.now() - at < MESH_CHANNEL_RECENT_MS;
        },

        _meshNoteChannelTraffic(channel) {
            if (!channel || isBluetoothMeshChannel(channel)) return;
            if (!(this._meshChannelAt instanceof Map)) this._meshChannelAt = new Map();
            const fresh = !this.meshChannelRecent(channel);
            this._meshChannelAt.set(channel, Date.now());
            if (fresh) this._meshRefreshGlyphs();
        },

        meshWantsChannelCopy(channel, claim) {
            const mesh = this._mesh;
            if (!channel || isBluetoothMeshChannel(channel) || !mesh || !mesh.running || !this.connected) return false;
            if (mesh.ghostEnabled) return false;
            if (claim && claim.pubkey && claim.pubkey !== this.pubkey) return false;
            if (this._meshGroupSet().has(channel)) return false;
            return this.meshChannelRecent(channel);
        },

        async meshChannelPublishOpts(channel, content, opts) {
            if (!this.meshWantsChannelCopy(channel, opts && opts.claim)) return opts;
            let id = null;
            try { id = await this._mesh.sendPublicMessage(window.NymNickParse.lineQuote(content), channel); } catch (_) { id = null; }
            if (!id) return opts;
            const base = opts || {};
            const extra = Array.isArray(base.extraTags) ? base.extraTags : [];
            return { ...base, extraTags: [...extra, ['nymmesh', id]] };
        },

        meshReachOf(pubkey) {
            if (!this.meshReachableNow(pubkey)) return '';
            const list = this._mesh && Array.isArray(this._mesh.peerList) ? this._mesh.peerList : [];
            const p = list.find((x) => x && x.nostrPubkey === pubkey);
            return p && p.isDirectLink ? 'direct' : 'relayed';
        },

        _meshGlyphSpan(message, layoutClass) {
            if (!message || !message.isMesh) return '';
            return `<span class="mesh-glyph ${layoutClass}" aria-hidden="true">${MESH_BT_SVG}</span>`;
        },

        _meshSetReachGlyph(host, pubkey, reach) {
            if (!host) return;
            const kids = Array.from(host.children || []);
            let el = kids.find((c) => c && typeof c.className === 'string' && c.className.split(' ').includes('mesh-reach'));
            const state = reach === undefined ? this.meshReachOf(pubkey) : reach;
            if (!state) {
                if (el) el.remove();
                return;
            }
            if (!el) {
                el = document.createElement('span');
                el.className = 'mesh-reach';
                el.setAttribute('aria-hidden', 'true');
                el.innerHTML = MESH_BT_SVG;
                if (typeof host.insertBefore === 'function') host.insertBefore(el, host.firstChild || null);
            }
            if (el.dataset.reach !== state) el.dataset.reach = state;
        },

        _meshRefreshGlyphs() {
            if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
            try {
                for (const item of document.querySelectorAll('.pm-item[data-pubkey]')) {
                    this._meshSetReachGlyph(item.querySelector('.channel-badges'), item.dataset.pubkey);
                }
                this._meshRefreshHeaderGlyph();
                for (const item of document.querySelectorAll('.channel-item[data-channel]')) {
                    const key = item.dataset.geohash || item.dataset.channel;
                    this._meshSetReachGlyph(item.querySelector('.channel-badges'), '', this.meshChannelRecent(key) ? 'direct' : '');
                }
            } catch (_) { }
        },

        _meshRefreshHeaderGlyph() {
            if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return;
            const header = document.querySelector('#currentChannel .pm-header-row');
            if (!header) return;
            const pk = this.inPMMode && !this.currentGroup ? this.currentPM : '';
            this._meshSetReachGlyph(header, pk, pk ? undefined : '');
        },

        _meshStartGlyphTick() {
            if (this._meshGlyphTimer) return;
            this._meshGlyphTimer = setInterval(() => this._meshRefreshGlyphs(), MESH_REACH_TICK_MS);
        },

        _meshStopGlyphTick() {
            if (this._meshGlyphTimer) clearInterval(this._meshGlyphTimer);
            this._meshGlyphTimer = null;
            if (this._meshChannelAt instanceof Map) this._meshChannelAt.clear();
            this._meshRefreshGlyphs();
        },

        meshRouteFor(target) {
            const mesh = this._mesh;
            const running = !!(mesh && mesh.running);
            if (target && typeof target === 'object') {
                const pubkey = String(target.pubkey || '');
                if (/^mesh:/.test(pubkey)) return 'meshOnly';
                if (!running || typeof this.meshPmPeerId !== 'function' || !this.meshPmPeerId(pubkey)) return 'nostr';
                if (!this.connected) return 'meshOnly';
                if (mesh.ghostEnabled) return 'nostr';
                if (this.meshPreferOn() && this.meshReachableNow(pubkey)) return 'meshFirst';
                return 'nostr';
            }
            const channel = String(target || '');
            if (isBluetoothMeshChannel(channel)) return 'meshOnly';
            if (channel === LEGACY_MESH) return 'nostr';
            if (!running) return 'nostr';
            if (this._meshGroupSet().has(channel)) return 'meshOnly';
            return this.connected ? 'nostr' : 'meshOnly';
        },

        _meshArmFailover(p) {
            if (!p || !p.mid || !p.pubkey || /^mesh:/.test(p.pubkey)) return;
            if (this._mesh && this._mesh.ghostEnabled) return;
            if (!this._meshPending) this._meshPending = new Map();
            const prev = this._meshPending.get(p.mid);
            this._meshForgetLateAck(p.mid);
            if (prev && prev.timer) clearTimeout(prev.timer);
            const entry = {
                kind: 'pm',
                target: p.pubkey,
                content: p.content,
                createdAt: Math.floor(Date.now() / 1000),
                localId: 'mesh-pm-' + p.mid,
                nymMessageId: p.mid,
                meshMessageId: p.mid,
                owner: this.pubkey,
                ...(p.threadRoot ? { threadRoot: p.threadRoot } : {}),
            };
            const pending = { peerID: p.peerID, entry, queued: !this.connected, timer: null };
            if (pending.queued && typeof this.meshOutboxQueue === 'function') {
                this.meshOutboxQueue(Object.assign({}, entry, { holdUntil: Date.now() + MESH_FAILOVER_MS }));
            }
            pending.timer = setTimeout(() => this._meshFailoverExpire(p.mid), MESH_FAILOVER_MS);
            this._meshPending.set(p.mid, pending);
        },

        _meshForgetLateAck(mid) {
            if (this._meshQueuedAfterHold instanceof Map) this._meshQueuedAfterHold.delete(mid);
        },

        _meshFailoverAck(r) {
            if (!r) return;
            const late = this._meshQueuedAfterHold instanceof Map ? this._meshQueuedAfterHold.get(r.messageId) : null;
            if (late && late.peerID === r.fromPeerID) {
                this._meshQueuedAfterHold.delete(r.messageId);
                if (typeof this._meshOutboxDrop === 'function') this._meshOutboxDrop(late.localId);
            }
            if (!this._meshPending) return;
            const pending = this._meshPending.get(r.messageId);
            if (!pending || pending.peerID !== r.fromPeerID) return;
            this._meshPending.delete(r.messageId);
            if (pending.timer) clearTimeout(pending.timer);
            if (pending.queued && typeof this._meshOutboxDrop === 'function') this._meshOutboxDrop(pending.entry.localId);
        },

        _meshFailoverPeers() {
            if (!this._meshPending || !this._meshPending.size) return;
            const mesh = this._mesh;
            const list = mesh && Array.isArray(mesh.peerList) ? mesh.peerList : [];
            const present = new Set(list.map((p) => p && p.peerID));
            for (const [mid, pending] of [...this._meshPending]) {
                if (!present.has(pending.peerID)) this._meshFailover(mid);
            }
        },

        _meshFailoverExpire(mid) {
            const pending = this._meshPending && this._meshPending.get(mid);
            if (!pending) return;
            if (!pending.queued) { this._meshFailover(mid); return; }
            this._meshPending.delete(mid);
            if (!(this._meshQueuedAfterHold instanceof Map)) this._meshQueuedAfterHold = new Map();
            this._meshQueuedAfterHold.set(mid, { peerID: pending.peerID, localId: pending.entry.localId });
            while (this._meshQueuedAfterHold.size > 256) {
                this._meshQueuedAfterHold.delete(this._meshQueuedAfterHold.keys().next().value);
            }
            if (this.connected && typeof this.flushMeshOutbox === 'function') this.flushMeshOutbox().catch(() => { });
        },

        _meshFailover(mid) {
            const pending = this._meshPending && this._meshPending.get(mid);
            if (!pending) return;
            this._meshPending.delete(mid);
            if (pending.timer) clearTimeout(pending.timer);
            if (this._mesh && this._mesh.ghostEnabled) return;
            if (pending.queued && typeof this._meshOutboxDrop === 'function') this._meshOutboxDrop(pending.entry.localId);
            if ((this.connected || (typeof this._meshCarriesEvents === 'function' && this._meshCarriesEvents())) && pending.entry.owner === this.pubkey) {
                this._meshFailoverSend(pending.entry).catch(() => { });
                return;
            }
            if (typeof this.meshOutboxQueue === 'function') this.meshOutboxQueue(pending.entry);
        },

        async _meshFailoverSend(entry) {
            if (!entry || entry.owner !== this.pubkey) return false;
            if (this._mesh && this._mesh.ghostEnabled) return false;
            const key = this.getPMConversationKey(entry.target);
            const list = this.pmMessages && this.pmMessages.get(key);
            if (list) {
                const i = list.findIndex((m) => m && m.id === entry.localId);
                if (i >= 0) {
                    list.splice(i, 1);
                    if (typeof this.findMessageElementAnywhere === 'function') {
                        const el = this.findMessageElementAnywhere(entry.localId);
                        if (el) el.remove();
                    }
                }
            }
            return !!await this.sendPM(entry.content, entry.target, {
                nymMessageId: entry.nymMessageId,
                bitchatMessageId: entry.nymMessageId,
                ...(entry.threadRoot ? { threadRoot: entry.threadRoot } : {}),
            });
        },

        meshSendRefused(channel) {
            if (!channel || isBluetoothMeshChannel(channel)) return null;
            if (this._mesh && this._mesh.running) return null;
            return this._meshGroupSet().has(channel) ? this.uiText(MESH_NOT_RUNNING) : null;
        },

        _wrapMeshNav() {
            const proto = Object.getPrototypeOf(this);
            if (proto._meshNavWrapped) return;
            proto._meshNavWrapped = true;
            ['switchChannel', 'openPM', 'openUserPM', 'openGroup', 'navigateToLatestPMOrGroup'].forEach((name) => {
                const orig = proto[name];
                if (typeof orig !== 'function') return;
                proto[name] = function () {
                    if (this._meshPageOpen) this.closeMeshPage();
                    const out = orig.apply(this, arguments);
                    if (typeof this._renderMeshNoticeStrip === 'function') setTimeout(() => this._renderMeshNoticeStrip(), 0);
                    return out;
                };
            });
        },

        _meshPlural(n, one, many) {
            return this.uiText(n === 1 ? one : many.replace('{count}', String(n)));
        },

        _syncMeshSettings() {
            const sec = document.querySelector('.settings-section[data-section-key="mesh"]');
            if (!sec) return;
            sec.classList.toggle('nm-hidden', !this._meshAvailable);
            const on = {
                meshEnabledToggle: !!(this._mesh && this._mesh.running),
                meshPreferToggle: this.meshPreferOn(),
                meshGatewayToggle: this.meshGatewayOn(),
                meshCoverToggle: this.meshCoverOn(),
            };
            for (const id of Object.keys(on)) {
                const el = document.getElementById(id);
                if (el) el.checked = on[id];
            }
        },

        _renderMeshStatusRow() {
            if (typeof this._syncComposerConnHint === 'function') this._syncComposerConnHint();
            const row = document.getElementById('meshStatusRow');
            const label = document.getElementById('meshStatusLabel');
            const links = document.getElementById('meshStatusLinks');
            this._syncMeshSettings();
            if (!row || !label) return;
            const mesh = this._mesh;
            const running = !!(mesh && mesh.running);
            const peers = running ? mesh.peerList.length : 0;
            label.textContent = !running
                ? this.uiText('Mesh off')
                : (peers === 0 ? this.uiText('Mesh · no peers') : this._meshPlural(peers, 'Mesh · 1 peer', 'Mesh · {count} peers'));
            row.classList.toggle('active', running);
            const open = !!this._meshPageOpen;
            row.classList.toggle('selected', open);
            if (open) row.setAttribute('aria-current', 'page');
            else row.removeAttribute('aria-current');
            if (links) {
                const n = running ? mesh.linkCount : 0;
                links.textContent = n > 0 ? this._meshPlural(n, '1 link', '{count} links') : '';
            }
            this._renderMeshHeader();
        },

        _meshService() {
            if (this._mesh) return this._mesh;
            this._mesh = new window.NymMeshService.MeshService({
                transport: window.NymMeshLinks ? new window.NymMeshLinks.MultiTransport({ log: (line) => this._meshLogLine(line) }) : undefined,
                onNymEvent: (ev, meta) => this._onMeshNymEvent(ev, meta),
                onNotices: (list) => this._onMeshNotices(list),
                verifyEvent: (ev) => this._meshVerifyCarried(ev),
                coverOn: () => typeof this.meshCoverOn === 'function' && this.meshCoverOn(),
                hasInternet: () => !!this.connected && this._anyRelayOpen() && this.meshGatewayOn(),
                refusesPeer: (p) => !!(p && p.nostrPubkey && this.blockedUsers && this.blockedUsers.has(p.nostrPubkey)),
                onStoreChanged: (kind) => this._meshSave(kind),
                nickname: () => this._wireNym(this.pubkey, this.nym) || 'nym',
                nostrLink: () => this._meshNostrLink || null,
                log: (line) => {
                    if (!this._meshLog) this._meshLog = [];
                    this._meshLog.push(new Date().toLocaleTimeString() + '  ' + line);
                    if (this._meshLog.length > 200) this._meshLog.shift();
                    this._renderMeshLog();
                },
                onPublicMessage: (m) => this._onMeshPublicMessage(m),
                onPrivateMessage: (m) => this._onMeshPrivateMessage(m),
                onReaction: (r) => this._onMeshLegacyReaction(r),
                onRouteLink: (l) => this._onMeshRouteLink(l),
                onNymShare: (m) => { if (typeof this._nearbyReceive === 'function') this._nearbyReceive(m); },
                onCallSignal: typeof this._onMeshCallSignal === 'function' ? (m) => this._onMeshCallSignal(m) : null,
                acksPrivateMessage: (m) => this._meshAcksPrivate(m),
                onReceipt: (r) => {
                    this._meshFailoverAck(r);
                    if (typeof this.onMeshReceipt === 'function') this.onMeshReceipt(r);
                },
                ownFace: (kind) => this._meshOwnFace(kind),
                onFace: (f) => this._onMeshFace(f).catch(() => { }),
                onFile: (f) => { if (typeof this.onMeshFile === 'function') this.onMeshFile(f); },
                onPeersChanged: () => { this._meshFailoverPeers(); if (typeof this._meshGatewayTick === 'function') this._meshGatewayTick(); if (typeof this._meshAskFaces === 'function') this._meshAskFaces(); this._renderMeshPanel(); this._renderMeshStatusRow(); this._meshRefreshGlyphs(); },
                onGhostChanged: () => { this._renderMeshPanel(); this._renderMeshStatusRow(); },
            });
            // Persisted so the backlog survives reloads and partition hops.
            this._mesh.onGossipArchiveChanged = (archive) => {
                try { localStorage.setItem(MESH_GOSSIP_KEY, archive); } catch (_) { }
            };
            this._mesh.onPrekeysChanged = (blob) => {
                try { localStorage.setItem(MESH_PREKEYS_KEY, blob); } catch (_) { }
            };
            this._mesh.onNostrCarrier = (carrier, fromPeerID) =>
                this._onMeshNostrCarrier(carrier, fromPeerID);
            this._mesh.onNoticeArrived = (n) => this._onMeshNoticeArrived(n);
            this._mesh.onPingResult = (result) => this._onMeshPingResult(result);
            return this._mesh;
        },

        async startMesh() {
            const mesh = this._meshService();
            await this._prepareMeshNostrLink(mesh);
            try {
                await mesh.restoreGossipArchive(localStorage.getItem(MESH_GOSSIP_KEY));
            } catch (_) { }
            try {
                await mesh.restorePrekeys(localStorage.getItem(MESH_PREKEYS_KEY));
            } catch (_) { }
            try { await this._meshRestoreStores(); } catch (_) { }
            await mesh.start();
            try { await this._meshRestoreGroupKeys(); } catch (_) { }
            this.meshRememberSwitch(true);
            this._meshStartGlyphTick();
            this.addChannel(MESH_CHANNEL, MESH_CHANNEL);
            this._renderMeshPanel();
            this._renderMeshStatusRow();
        },

        async stopMesh() {
            if (!this._mesh) return;
            this.meshRememberSwitch(false);
            await this._mesh.stop();
            if (typeof this._meshGatewayTick === 'function') this._meshGatewayTick();
            this._meshStopGlyphTick();
            // A round trip to an unreachable peer is stale.
            if (this._meshPings) {
                for (const held of this._meshPings.values()) {
                    if (held.timeout) clearTimeout(held.timeout);
                }
                this._meshPings.clear();
            }
            this._renderMeshPanel();
            this._renderMeshStatusRow();
        },

        async toggleMesh() {
            if (this._mesh && this._mesh.running) await this.stopMesh();
            else {
                try { await this.startMesh(); }
                finally { this._syncMeshSettings(); }
            }
        },

        // Both directions verify first: the originator signs, so a gateway is a postbox, not an author.
        async _onMeshNostrCarrier(carrier, fromPeerID) {
            const D = window.NymMeshExtras.CARRIER_DIRECTION;
            const event = window.NymMeshExtras.carrierEvent(carrier);
            if (!event || typeof event.id !== 'string' || typeof event.sig !== 'string') return;
            if (typeof this._bridgeBlocked === 'function' && this._bridgeBlocked(event)) return;
            if (typeof this._encryptedBlobDrop === 'function' && this._encryptedBlobDrop(event)) return;
            let ok = false;
            try { ok = await this._verifyRelayEventAsync(event); } catch (_) { ok = false; }
            if (!ok) {
                this._meshLogLine(`carried event from ${fromPeerID} FAILED verification — dropped`);
                return;
            }
            const outbound = carrier.direction === D.toGateway || carrier.direction === D.toBridge;
            if (outbound) {
                // Refused without our own connection.
                if (!this.connected) return;
                if (!this._meshCarrierGate) this._meshCarrierGate = new window.NymMeshExtras.CarrierGate();
                if (!this._meshCarrierGate.allows(carrier, event, fromPeerID)) {
                    this._meshLogLine(`carried event from ${fromPeerID} not published (kind, cell, age or rate)`);
                    return;
                }
                this.broadcastEvent(['EVENT', event]);
                this.ensureGeoRelayDelivery(event, carrier.geohash);
                this._meshLogLine(`published carried event for ${fromPeerID}`);
                return;
            }
            // Through the ordinary relay ingest so it renders, notifies and dedups like any event.
            this.handleRelayMessage(['EVENT', 'mesh-carrier', event], 'mesh');
        },

        // Returns peers asked, not published (the outbox keeps the message); never while ghosted (real-key signature).
        async meshCarryToGateway(geohash, event) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || mesh.ghostEnabled) return 0;
            let asked = 0;
            for (const peer of mesh.peerList) {
                // Verified only: handing traffic to an unverified radio tells a stranger we're here.
                if (!peer.isVerified) continue;
                if (await mesh.carryToGateway(peer.peerID, geohash, event)) asked++;
            }
            if (asked) this._meshLogLine(`asked ${asked} peer(s) to publish for us`);
            return asked;
        },

        _meshLogLine(line) {
            if (!this._meshLog) this._meshLog = [];
            this._meshLog.push(new Date().toLocaleTimeString() + '  ' + line);
            if (this._meshLog.length > 200) this._meshLog.shift();
            this._renderMeshLog();
        },

        // Only for the durable identity; Ghost Mode signs its own link.
        async _prepareMeshNostrLink(mesh) {
            try {
                const sk = this.privkey;
                if (!sk || !mesh.realIdentity) {
                    mesh.realIdentity = mesh.realIdentity || await window.NymMeshCrypto.MeshIdentity.loadOrCreate();
                }
                if (!sk) { this._meshNostrLink = null; return; }
                const C = window.NymMeshCrypto;
                const msgHex = await C.NostrLink.messageHex(mesh.realIdentity.staticPublic);
                const sig = window.NostrTools._schnorr.sign(
                    window.NymMeshProtocol.fromHex(msgHex), sk);
                this._meshNostrLink = C.NostrLink.build(this.pubkey, window.NymMeshProtocol.toHex(sig));
            } catch (_) {
                this._meshNostrLink = null;
            }
        },

        async addMeshPeer() {
            if (!this._mesh || !this._mesh.running) return;
            if (this._mesh.transport && !this._mesh.transport.radio && typeof this.openMeshLink === 'function') { this.openMeshLink(); return; }
            try {
                const name = await this._meshService().addPeer();
                this.displaySystemMessage(this.uiText('Mesh peer added: {name}', { name }));
            } catch (err) {
                if (err && err.name === 'NotFoundError') return;
                this.displaySystemMessage(this.uiText('Could not add mesh peer: {error}', { error: err && err.message }));
            }
            this._renderMeshPanel();
        },

        async setMeshGhostMode(on) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running) return;
            if (on) {
                const modal = document.getElementById('meshGhostModal');
                if (modal) modal.classList.add('active');
                return;
            }
            await mesh.setGhostMode(false);
            this._renderMeshPanel();
        },

        async meshGhostConfirm() {
            if (typeof window.closeModal === 'function') window.closeModal('meshGhostModal');
            const mesh = this._mesh;
            if (!mesh || !mesh.running) return;
            await mesh.setGhostMode(true);
            this._renderMeshPanel();
        },

        _sanitizeMeshGroupName(raw) {
            const lower = String(raw || '').trim().toLowerCase().replace(/^#+/, '');
            const cleaned = lower.replace(/[^\p{L}\p{N}]/gu, '');
            return cleaned.length > 40 ? cleaned.slice(0, 40) : cleaned;
        },

        openMeshJoin(prefill) {
            const modal = document.getElementById('meshJoinModal');
            if (!modal) return;
            const name = document.getElementById('meshJoinName');
            const pass = document.getElementById('meshJoinPassword');
            const preset = typeof prefill === 'string' ? prefill : '';
            if (name) name.value = preset;
            if (pass) pass.value = '';
            modal.classList.add('active');
            const target = preset ? pass : name;
            if (target) setTimeout(() => { try { target.focus(); } catch (_) { } }, 50);
        },

        async meshJoinSubmit() {
            const name = this._sanitizeMeshGroupName((document.getElementById('meshJoinName') || {}).value);
            const password = (document.getElementById('meshJoinPassword') || {}).value || '';
            if (typeof window.closeModal === 'function') window.closeModal('meshJoinModal');
            if (!name) return;
            await this.joinMeshGroup(name, password);
        },

        async joinMeshGroup(name, password) {
            const groups = this._meshGroupSet();
            const kinds = this._meshGroupKinds();
            groups.add(name);
            if (this._meshForgotPw) this._meshForgotPw.delete(name);
            if (password) kinds[name] = 'pw';
            else if (kinds[name] === '?') delete kinds[name];
            this._meshGroupsSave();
            if (password) {
                if (!this._meshPwMem) this._meshPwMem = new Map();
                this._meshPwMem.set(name, password);
                const mesh = this._mesh;
                if (mesh && typeof mesh.setChannelPassword === 'function') {
                    try { await mesh.setChannelPassword('#' + name, password); } catch (_) { }
                }
                this._meshPwStore(name, password);
            }
            if (typeof this.addChannel === 'function') this.addChannel(name, name);
            this.closeMeshPage();
            this.switchChannel(name, name);
        },

        // inbound 
        async _onMeshPublicMessage(m) {
            const named = this.sanitizeChannelName(m.channel || '');
            const channel = named && named !== LEGACY_MESH ? named : MESH_CHANNEL;
            if (typeof this.isChannelBlocked === 'function' && this.isChannelBlocked(channel, channel)) return;
            const seconds = Math.floor((m.timestampMs || Date.now()) / 1000);
            const pubkey = m.senderNostrPubkey || ('mesh:' + m.senderPeerID);
            let stableId = null;
            if (!m.channel && !m.id && !m.meshFile && Number.isFinite(m.timestampMs) && window.BitchatReact) {
                try { stableId = await window.BitchatReact.meshStableId(m.senderPeerID, m.timestampMs, m.content || ''); } catch (_) { stableId = null; }
            }
            const BR = window.BitchatReact;
            const rxParsed = !m.channel && !m.meshFile && BR ? BR.parse(m.content || '') : null;
            if (rxParsed) {
                if (BR.isStrictReactionEmoji(rxParsed.emoji) && !(this.blockedUsers && this.blockedUsers.has(pubkey))) {
                    this._bitchatRxTake({ id: 'mesh:' + (stableId || (m.senderPeerID + '-' + m.timestampMs)), pubkey, created_at: seconds, shortId: rxParsed.shortId, emoji: rxParsed.emoji, key: '#' + MESH_CHANNEL, nym: m.senderNickname || '' });
                }
                return;
            }
            this._meshNoteChannelTraffic(channel);
            const replayId = m.id || stableId;
            // The sender's outbox later republishes with a `['nymmesh', id]` tag; remembering the id drops that copy.
            if (replayId) {
                if (!this._meshReplayIds) this._meshReplayIds = new Set();
                if (m.channel && this._meshReplayIds.has(replayId)) return;
                this._meshReplayIds.add(replayId);
            }
            const row = {
                id: stableId ? 'mesh-' + stableId : 'mesh-' + m.senderPeerID + '-' + (m.timestampMs || Date.now()) + '-' + (this._msgSeq || 0),
                ...(stableId ? { nymMessageId: stableId } : {}),
                author: m.senderNickname,
                pubkey,
                content: m.content,
                created_at: seconds,
                _ms: m.timestampMs || Date.now(),
                _seq: ++this._msgSeq,
                timestamp: new Date(seconds * 1000),
                channel,
                geohash: channel,
                isOwn: false,
                isMesh: true,
                isPM: false,
                meshFile: m.meshFile || null,
            };
            this.displayMessage(row);
            if (channel === MESH_CHANNEL && this._bitchatRxOrphans && this._bitchatRxOrphans.size) this._bitchatRxRetry('#' + MESH_CHANNEL, row);
        },

        _onMeshLegacyReaction(r) {
            if (!r || typeof r.targetId !== 'string' || !r.targetId || typeof r.emoji !== 'string' || !r.emoji) return;
            const list = this.messages && this.messages.get('#' + MESH_CHANNEL);
            const row = Array.isArray(list) ? list.find((x) => x && (x.id === r.targetId || x.nymMessageId === r.targetId || x.meshAlias === r.targetId)) : null;
            if (!row) return;
            const pubkey = r.senderNostrPubkey || ('mesh:' + r.senderPeerID);
            if (pubkey === this.pubkey || (this.blockedUsers && this.blockedUsers.has(pubkey))) return;
            if (typeof this.isValidReactionEmoji === 'function' && !this.isValidReactionEmoji(r.emoji)) return;
            const id = row.id;
            if (!this.reactions.has(id)) this.reactions.set(id, new Map());
            const byEmoji = this.reactions.get(id);
            if (r.isRemove) {
                const reactors = byEmoji.get(r.emoji);
                if (reactors) {
                    reactors.delete(pubkey);
                    if (!reactors.size) byEmoji.delete(r.emoji);
                }
                if (!byEmoji.size) this.reactions.delete(id);
            } else {
                if (!byEmoji.has(r.emoji)) byEmoji.set(r.emoji, new Map());
                byEmoji.get(r.emoji).set(pubkey, r.reactorNick || this.getNymFromPubkey(pubkey));
            }
            if (typeof this.persistReactions === 'function') this.persistReactions(id);
            if (typeof this.updateMessageReactions === 'function') this.updateMessageReactions(id);
        },

        _meshSenderKey(m) {
            const linked = m && typeof m.senderNostrPubkey === 'string' ? m.senderNostrPubkey : '';
            return linked || ('mesh:' + String((m && m.senderPeerID) || '').toLowerCase());
        },

        _meshAcksPrivate(m) {
            if (!m) return true;
            const pubkey = this._meshSenderKey(m);
            if (pubkey !== this.pubkey) {
                if (this.blockedUsers && this.blockedUsers.has(pubkey)) return false;
                if (window.NymMeshRouteExchange && window.NymMeshRouteExchange.isFavoriteNotice(m.content)) return true;
                const accept = this.settings && this.settings.acceptPMs;
                if (accept === 'disabled') return false;
                if (accept === 'friends' && !(typeof this.isFriend === 'function' && this.isFriend(pubkey))) return false;
            }
            if (typeof this.isContentHidden !== 'function') return true;
            return !this.isContentHidden({
                pubkey,
                author: m.senderNickname || '',
                content: typeof m.content === 'string' ? m.content : '',
                isMesh: true,
                isPM: true
            });
        },

        _meshFavoriteNotice(m) {
            const RX = window.NymMeshRouteExchange;
            const text = m && typeof m.content === 'string' ? m.content : '';
            if (!RX || !RX.isFavoriteNotice(text)) return false;
            const mesh = this._mesh;
            const parsed = mesh && typeof mesh.verifyRouteBinding === 'function' ? mesh.verifyRouteBinding(m.senderPeerID, text) : null;
            if (parsed) this._onMeshRouteLink({ peerID: m.senderPeerID, pubkey: parsed.pubkey, via: 'favorited' }).catch(() => { });
            return true;
        },

        _onMeshPrivateMessage(m) {
            if (this._meshFavoriteNotice(m)) return;
            const seconds = Math.floor((m.timestampMs || Date.now()) / 1000);
            const ms = m.timestampMs || Date.now();
            const pubkey = this._meshSenderKey(m);
            const meshOnly = /^mesh:/.test(pubkey);
            const BR = window.BitchatReact;
            const rxParsed = BR ? BR.parse(m.content || '') : null;

            if (this.blockedUsers && this.blockedUsers.has(pubkey)) return;
            const accept = this.settings && this.settings.acceptPMs;
            if (accept && accept !== 'enabled') {
                if (accept === 'disabled') return;
                if (accept === 'friends' && !(typeof this.isFriend === 'function' && this.isFriend(pubkey))) return;
            }

            if (rxParsed) {
                if (BR.isStrictReactionEmoji(rxParsed.emoji)) {
                    this._bitchatRxTake({ id: 'dm:' + String(m.messageId || (m.senderPeerID + '-' + ms)).toUpperCase(), pubkey, created_at: seconds, shortId: rxParsed.shortId, emoji: rxParsed.emoji, key: this.getPMConversationKey(pubkey), nym: '' });
                }
                return;
            }

            const conversationKey = this.getPMConversationKey(pubkey);
            const msg = {
                id: 'mesh-pm-' + m.messageId,
                nymMessageId: m.messageId,
                author: m.senderNickname,
                pubkey,
                content: m.content,
                created_at: seconds,
                _ms: ms,
                _seq: ++this._msgSeq,
                timestamp: new Date(seconds * 1000),
                isOwn: false,
                isMesh: true,
                isPM: true,
                conversationKey,
                conversationPubkey: pubkey,
                senderVerified: true,
                meshFile: m.meshFile || null,
            };

            let list = this.pmMessages.get(conversationKey) || [];
            if (list.some(x => x.id === msg.id)) return;
            if (typeof this._gtAbsorbLive === 'function' && this._gtAbsorbLive(msg, list)) return;
            list.push(msg);
            list.sort((a, b) => this._compareMessages(a, b));
            if (list.length > this.pmStorageLimit) list = typeof this._storeTrim === 'function' ? this._storeTrim(list, this.pmStorageLimit) : list.slice(-this.pmStorageLimit);
            this.pmMessages.set(conversationKey, list);
            if (typeof this.persistPMMessages === 'function') this.persistPMMessages(conversationKey);
            if (typeof this.isContentHidden === 'function' && this.isContentHidden(msg)) return;

            this.addPMConversation(meshOnly ? (m.senderNickname || String(m.senderPeerID || '').slice(0, 8)) : this.getNymFromPubkey(pubkey), pubkey, ms);
            this.movePMToTop(pubkey, ms);
            this.displayMessage(msg);
            if (typeof this.updateUnreadCount === 'function') this.updateUnreadCount(conversationKey, msg.created_at);
            this._meshMaybeSendRoute(m.senderPeerID).catch(() => { });
        },

        _bitchatAccountPeers() {
            try {
                const v = JSON.parse(localStorage.getItem(BITCHAT_ACCOUNTS_KEY) || '{}');
                return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
            } catch (_) {
                return {};
            }
        },

        isBitchatAccountPeer(pubkey) {
            return !!pubkey && Object.prototype.hasOwnProperty.call(this._bitchatAccountPeers(), String(pubkey).toLowerCase());
        },

        _noteBitchatAccountPeer(pubkey, noiseHex, name) {
            const all = this._bitchatAccountPeers();
            const prev = all[pubkey];
            const noise = noiseHex || boundNoise(prev);
            const kept = prev && typeof prev === 'object' && typeof prev.nym === 'string' && prev.nym ? prev : null;
            const same = !!(name && kept && kept.nym === name.nym && Number(kept.at) > 0);
            const named = name && name.nym && !same ? name : kept;
            all[pubkey] = named ? { noise, nym: named.nym, at: named.at } : noise;
            try { localStorage.setItem(BITCHAT_ACCOUNTS_KEY, JSON.stringify(all)); } catch (_) { }
        },

        _meshRestoreLinkedNames() {
            if (typeof this._noteMeshName !== 'function') return;
            const all = this._bitchatAccountPeers();
            for (const pk of Object.keys(all)) {
                const v = all[pk];
                const at = v && typeof v === 'object' ? Math.floor(Number(v.at)) : 0;
                if (!/^[0-9a-f]{64}$/.test(pk) || !(at > 0) || typeof v.nym !== 'string' || !v.nym) continue;
                this._noteMeshName(pk, v.nym, at);
            }
        },

        async _onMeshRouteLink(link) {
            const mesh = this._mesh;
            if (!mesh || !link || !link.peerID || !/^[0-9a-f]{64}$/.test(String(link.pubkey || ''))) return false;
            const peer = mesh.peers && mesh.peers.get(link.peerID);
            if (!peer || link.pubkey === this.pubkey) return false;
            const meshKey = 'mesh:' + String(link.peerID).toLowerCase();
            const blocked = this.blockedUsers || new Set();
            if (blocked.has(meshKey) || blocked.has(link.pubkey)) return false;
            const noiseHex = hexOf(peer.noisePublicKey);
            if (!noiseHex) return false;
            for (const other of mesh.peers.values()) {
                if (other === peer || !other.nostrLinkVerified || other.nostrPubkey !== link.pubkey) continue;
                if (hexOf(other.noisePublicKey) !== noiseHex) return false;
            }
            const bound = boundNoise(this._bitchatAccountPeers()[link.pubkey]);
            if (bound && bound !== noiseHex) return false;
            if (peer.nostrLinkVerified && peer.nostrPubkey && peer.nostrPubkey !== link.pubkey) return false;
            const viaAnnounce = !!peer.nostrLinkVerified && !peer.linkedByRoute;
            if (!mesh.linkPeer(link.peerID, link.pubkey)) return false;
            const nick = typeof peer.nickname === 'string' ? peer.nickname : '';
            const at = Math.floor(Date.now() / 1000);
            if (nick && typeof this._noteMeshName === 'function') this._noteMeshName(link.pubkey, nick, at);
            if (!viaAnnounce) this._noteBitchatAccountPeer(link.pubkey, noiseHex, nick ? { nym: nick, at } : null);
            this._meshMergeMeshThread(link.peerID, link.pubkey);
            if (link.via === 'route') await this._meshMaybeSendRoute(link.peerID);
            return true;
        },

        _meshMergeMeshThread(peerID, pubkey) {
            const from = 'mesh:' + String(peerID).toLowerCase();
            const oldKey = this.getPMConversationKey(from);
            const newKey = this.getPMConversationKey(pubkey);
            const moving = this.pmMessages && this.pmMessages.get(oldKey);
            if (moving && moving.length) {
                const list = this.pmMessages.get(newKey) || [];
                const seen = new Set(list.map((x) => x.id));
                for (const x of moving) {
                    if (seen.has(x.id)) continue;
                    seen.add(x.id);
                    list.push(Object.assign({}, x, { pubkey: x.isOwn ? x.pubkey : pubkey, conversationKey: newKey, conversationPubkey: pubkey }));
                }
                list.sort((a, b) => this._compareMessages(a, b));
                this.pmMessages.set(newKey, list);
                this.pmMessages.delete(oldKey);
                if (typeof this.persistPMMessages === 'function') {
                    this.persistPMMessages(oldKey);
                    this.persistPMMessages(newKey);
                }
            }
            if (this.unreadCounts && this.unreadCounts.has(oldKey)) {
                this.unreadCounts.set(newKey, (this.unreadCounts.get(newKey) || 0) + this.unreadCounts.get(oldKey));
                this.unreadCounts.delete(oldKey);
            }
            const convo = this.pmConversations && this.pmConversations.get(from);
            if (!convo) return;
            this.pmConversations.delete(from);
            if (typeof document !== 'undefined' && document.querySelectorAll) {
                document.querySelectorAll('.pm-item[data-pubkey="' + from + '"]').forEach((el) => el.remove());
            }
            this.addPMConversation(convo.nym, pubkey, convo.lastMessageTime || Date.now());
            if (this.inPMMode && this.currentPM === from && typeof this.openPM === 'function') this.openPM(convo.nym, pubkey);
        },

        _meshMutualDM(keys) {
            let mine = false, theirs = false;
            for (const k of keys) {
                const list = (this.pmMessages && this.pmMessages.get(this.getPMConversationKey(k))) || [];
                for (const x of list) {
                    if (!x || x.isSystem || x.type === 'system') continue;
                    if (x.isOwn) mine = true;
                    else theirs = true;
                }
            }
            return mine && theirs;
        },

        _meshRoutePayload() {
            const RX = window.NymMeshRouteExchange;
            const mesh = this._mesh;
            if (!RX || !mesh || !mesh.identity || !this.privkey) return null;
            return RX.sign(this.privkey, mesh.identity.staticPublic, mesh.identity.signPublic);
        },

        async _meshMaybeSendRoute(peerID) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || mesh.ghostEnabled || typeof mesh.sendRouteExchange !== 'function') return false;
            if (this.nostrLoginMethod !== 'nsec' || !this.privkey) return false;
            if (!mesh.identity || mesh.identity !== mesh.realIdentity) return false;
            const peer = mesh.peers && mesh.peers.get(peerID);
            if (!peer || !peer.noisePublicKey) return false;
            if (typeof mesh.isGhostPinned === 'function' && mesh.isGhostPinned(hexOf(peer.noisePublicKey))) return false;
            if (mesh.routeExchangeSent(peerID)) return false;
            const meshKey = 'mesh:' + String(peerID).toLowerCase();
            const pk = peer.nostrLinkVerified && /^[0-9a-f]{64}$/.test(String(peer.nostrPubkey || '')) ? peer.nostrPubkey : null;
            const blocked = this.blockedUsers || new Set();
            if (blocked.has(meshKey) || (pk && blocked.has(pk))) return false;
            const trusted = !!pk && typeof this.isFriend === 'function' && this.isFriend(pk);
            if (!trusted && !this._meshMutualDM(pk ? [pk, meshKey] : [meshKey])) return false;
            const payload = this._meshRoutePayload();
            if (!payload) return false;
            return mesh.sendRouteExchange(peerID, payload);
        },

        meshShouldCarry(channel) {
            return this.meshRouteFor(channel) !== 'nostr';
        },

        // Nothing comes back from the mesh for our own packet, so echo locally.
        async _sendChannelOverMesh(content, channel, claim) {
            content = window.NymNickParse.lineQuote(content);
            const bluetooth = isBluetoothMeshChannel(channel);
            if (bluetooth && !(this._mesh && this._mesh.running)) {
                this.displaySystemMessage(this.uiText("The Bluetooth mesh isn't running."));
                return;
            }
            if (!bluetooth && this.meshGroupLocked(channel)) {
                this.meshPromptGroupPassword(channel);
                return;
            }
            const mesh = this._meshService();
            let meshId = null;
            try {
                meshId = await mesh.sendPublicMessage(content, channel === MESH_CHANNEL ? null : channel);
            } catch (err) {
                this.displaySystemMessage(this.uiText('Mesh send failed: {error}', { error: err && err.message }));
                return;
            }
            if (mesh.linkCount === 0) {
                this.displaySystemMessage(this.uiText('No mesh device in range — waiting for Bluetooth range.'));
            }
            const now = Date.now();
            // `_optim_` so the Nostr replay reconciles onto this bubble (`_replaceOptimisticMessage`).
            const localId = '_optim_mesh' + now.toString(36) + (this._msgSeq || 0);
            this.displayMessage({
                id: localId,
                author: claim && claim.pubkey ? claim.nym : this.nym,
                pubkey: claim && claim.pubkey ? claim.pubkey : this.pubkey,
                content,
                created_at: Math.floor(now / 1000),
                _ms: now,
                _seq: ++this._msgSeq,
                timestamp: new Date(now),
                channel,
                geohash: channel,
                isOwn: true,
                isMesh: true,
                isPM: false,
                _optimistic: true,
                _storageKey: `#${channel}`,
                ...(meshId ? { meshAlias: meshId } : {}),
            });
            if (bluetooth || this.connected) return;
            if (this._meshGroupSet().has(channel)) return;
            const entry = {
                kind: 'channel',
                target: channel,
                content,
                createdAt: Math.floor(now / 1000),
                localId,
                meshMessageId: meshId || null,
                ...(claim && claim.pubkey ? { owner: claim.pubkey } : {}),
            };
            // Sign once so gateway and outbox publish identical bytes and relays dedup the second.
            let signed = null;
            try { signed = await this._meshBuildOutboxEvent(entry, claim); } catch (_) { }
            if (signed) entry.signedEvent = signed;
            if (typeof this.meshOutboxQueue === 'function') this.meshOutboxQueue(entry);
            if (this.connected && typeof this.flushMeshOutbox === 'function') this.flushMeshOutbox().catch(() => { });
            // A gateway shortcut; the entry stays queued since nothing confirms gateway success.
            if (signed) {
                if (typeof this._meshOfferEvent === 'function') this._meshOfferEvent(signed);
                this.meshCarryToGateway(channel, signed).catch(() => { });
            }
        },

        // Signed by us, so a carrying gateway can't alter or forge it.
        async _meshBuildOutboxEvent(entry, claim) {
            if (!entry || entry.kind !== 'channel') return null;
            if (typeof this.publishMessage !== 'function') return null;
            const event = await this.publishMessage(
                entry.content, entry.target, entry.target, entry.threadRoot || null,
                {
                    buildOnly: true,
                    ...(claim ? { claim } : {}),
                    createdAt: entry.createdAt,
                    localId: entry.localId,
                    extraTags: entry.meshMessageId ? [['nymmesh', entry.meshMessageId]] : [],
                });
            return event && event.sig ? event : null;
        },

        meshPageAvailable() {
            return !!this._meshAvailable;
        },

        openMeshPanel() {
            if (!this.meshPageAvailable()) return;
            const page = document.getElementById('meshPage');
            const main = document.querySelector('.main-content');
            if (!page || !main) return;
            const typing = document.activeElement;
            if (typing && typing.matches('input, textarea, [contenteditable="true"]')) typing.blur();
            if (!this._meshPageOpen) {
                this._meshSavedActive = Array.from(document.querySelectorAll('#sidebar .channel-item.active, #sidebar .pm-item.active'));
                this._meshSavedActive.forEach((el) => el.classList.remove('active'));
                this._meshSidebarRewindow();
            }
            this._meshPageOpen = true;
            main.classList.add('mesh-mode');
            document.body.classList.add('mesh-page-open');
            page.hidden = false;
            if (typeof this._pushNavigation === 'function') this._pushNavigation({ type: 'mesh' });
            this._renderMeshPanel();
            this._renderMeshLog();
            this._renderMeshStatusRow();
        },

        closeMeshPage() {
            if (!this._meshPageOpen) return;
            this._meshPageOpen = false;
            const page = document.getElementById('meshPage');
            const main = document.querySelector('.main-content');
            if (page) page.hidden = true;
            if (main) main.classList.remove('mesh-mode');
            document.body.classList.remove('mesh-page-open');
            (this._meshSavedActive || []).forEach((el) => { if (el.isConnected) el.classList.add('active'); });
            this._meshSavedActive = null;
            this._meshSidebarRewindow();
            this._renderMeshStatusRow();
            if (!this._navigating) setTimeout(() => this._meshRecordLeave(), 0);
        },

        _meshSidebarRewindow() {
            if (typeof this.updateViewMoreButton !== 'function') return;
            this.updateViewMoreButton('channelList');
            this.updateViewMoreButton('pmList');
        },

        _meshRecordLeave() {
            if (this._meshPageOpen || this._navigating || !Array.isArray(this.navigationHistory)) return;
            const current = this.navigationHistory[this.navigationIndex];
            if (!current || current.type !== 'mesh') return;
            let entry = null;
            if (this.inPMMode && this.currentGroup) entry = { type: 'group', groupId: this.currentGroup };
            else if (this.inPMMode && this.currentPM) entry = { type: 'pm', nym: this.getNymFromPubkey(this.currentPM), pubkey: this.currentPM };
            else if (!this.inPMMode && this.currentChannel) entry = { type: 'channel', channel: this.currentChannel, geohash: this.currentGeohash || '' };
            if (entry) this._pushNavigation(entry);
        },

        meshBackToList() {
            this.closeMeshPage();
            const s = document.getElementById('sidebar');
            if (s && !s.classList.contains('open') && typeof this.toggleSidebar === 'function') this.toggleSidebar();
        },

        meshOpenChannel() {
            this.closeMeshPage();
            this.addChannel(MESH_CHANNEL, MESH_CHANNEL);
            this.switchChannel(MESH_CHANNEL, MESH_CHANNEL);
        },

        _meshLinkedKey(peer) {
            return peer && peer.nostrLinkVerified && typeof peer.nostrPubkey === 'string' && /^[0-9a-f]{64}$/i.test(peer.nostrPubkey)
                ? peer.nostrPubkey.toLowerCase() : null;
        },

        meshOpenGroup(name) {
            if (!name || !this._meshGroupSet().has(name)) return;
            this.closeMeshPage();
            this.addChannel(name, name);
            this.switchChannel(name, name);
        },

        _meshUnread(chatKeys) {
            if (!this.unreadCounts) return 0;
            if (typeof this.isConversationLocked === 'function' && this.isConversationLocked(chatKeys[0])) return 0;
            return Math.max(0, ...chatKeys.map((k) => this.unreadCounts.get(k) || 0));
        },

        _meshPeerUnread(pk) {
            return pk && typeof this.getPMConversationKey === 'function' ? this._meshUnread([this.getPMConversationKey(pk)]) : 0;
        },

        _meshChatList() {
            const out = [];
            for (const g of this._meshGroupSet()) {
                if (g === MESH_CHANNEL) continue;
                if (typeof this.isConversationLocked === 'function' && this.isConversationLocked('#' + g)) continue;
                if (typeof this.isChannelBlocked === 'function' && this.isChannelBlocked(g, g)) continue;
                out.push({ name: g, unread: this._meshUnread(['#' + g, g]) });
            }
            return out.sort((a, b) => (b.unread > 0) - (a.unread > 0) || (a.name < b.name ? -1 : 1));
        },

        _meshSortPeople(peers) {
            const rank = (p) => {
                if ((p.nymCaps || 0) & 8) return 5;
                const pk = this._meshLinkedKey(p);
                if (this._meshPeerUnread(pk)) return 0;
                if (pk && typeof this.isFriend === 'function' && this.isFriend(pk)) return 1;
                if (pk && this.pmMessages && this.pmMessages.has(this.getPMConversationKey(pk))) return 2;
                return p.isDirectLink ? 3 : 4;
            };
            return peers.map((p) => ({ p, r: rank(p), h: p.hops || 9, n: String(p.nickname || '~' + p.peerID).toLowerCase() }))
                .sort((a, b) => a.r - b.r || a.h - b.h || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0)).map((x) => x.p);
        },

        _meshWindow(kind, total) {
            const shown = Math.max(MESH_LIST_FIRST, (this._meshShown || {})[kind] || 0);
            const visible = Math.min(shown, total);
            const left = total - visible;
            if (total <= MESH_LIST_FIRST) return { visible, html: '' };
            const btn = (go, label) => `<button type="button" class="view-more-btn" data-action="meshMore" data-kind="${kind}" data-go="${go}">${this.escapeHtml(label)}</button>`;
            const n = Math.min(MESH_LIST_STEP, left);
            return {
                visible,
                html: '<div class="ps-more-row">' +
                    (left ? btn('more', this.uiText(shown === MESH_LIST_FIRST ? 'View {n} more...' : 'Show {n} more...', { n })) : '') +
                    (shown > MESH_LIST_FIRST ? btn('less', this.uiText('Show less')) : '') + '</div>',
            };
        },

        meshMore(kind, go) {
            if (!this._meshShown) this._meshShown = {};
            this._meshShown[kind] = go === 'more' ? Math.max(MESH_LIST_FIRST, this._meshShown[kind] || 0) + MESH_LIST_STEP : 0;
            this._renderMeshPanel();
            const sec = document.getElementById(kind === 'chats' ? 'meshChats' : 'meshPeople');
            if (go !== 'more' && sec) sec.scrollIntoView({ block: 'nearest' });
            const btn = sec && (sec.querySelector(`.view-more-btn[data-go="${go}"]`) || sec.querySelector('.view-more-btn'));
            if (btn) btn.focus({ preventScroll: true });
        },

        meshOpenPeer(peerID) {
            const mesh = this._mesh;
            const peer = mesh && mesh.peerList ? mesh.peerList.find((p) => p.peerID === peerID) : null;
            const pk = this._meshLinkedKey(peer);
            if (!pk) return;
            this.closeMeshPage();
            this.openPM(peer.nickname || this.getNymFromPubkey(pk), pk);
        },

        _meshHeaderSub() {
            const mesh = this._mesh;
            if (!mesh || !mesh.running) return this.uiText('Off');
            const peers = mesh.peerList.length;
            let base;
            if (!peers) base = this.uiText('Searching · no peers yet');
            else {
                const parts = [this._meshPlural(peers, '1 peer', '{count} peers')];
                if (mesh.linkCount > 0) parts.push(this._meshPlural(mesh.linkCount, '1 link', '{count} links'));
                base = parts.join(' · ');
            }
            return mesh.ghostEnabled ? base + ' · ' + this.uiText('Ghost Mode') : base;
        },

        _renderMeshHeader() {
            const sub = document.getElementById('meshHeaderSub');
            if (!sub) return;
            const mesh = this._mesh;
            const running = !!(mesh && mesh.running);
            const ghost = running && !!mesh.ghostEnabled;
            sub.textContent = this._meshHeaderSub();
            const g = document.getElementById('meshGhostBtn');
            if (g) {
                g.disabled = !running;
                g.setAttribute('aria-pressed', ghost ? 'true' : 'false');
                g.classList.toggle('on', ghost);
                g.setAttribute('aria-label', this.uiText(ghost ? 'Ghost Mode on' : 'Ghost Mode off'));
            }
            const add = document.getElementById('meshAddBtn');
            if (add) add.disabled = !running;
        },

        _meshPeerLine(peer) {
            const held = this._meshPings && this._meshPings.get(peer.peerID);
            if (held) {
                if (held.state === 'waiting') return this.uiText('Pinging…');
                if (held.state === 'lost') return this.uiText('No reply to ping');
                if (held.hops === null || held.hops === undefined) return this.uiText('{ms} ms', { ms: held.roundTripMs });
                if (held.hops === 1) return this.uiText('1 hop · {ms} ms', { ms: held.roundTripMs });
                return this.uiText('{hops} hops · {ms} ms', { hops: held.hops, ms: held.roundTripMs });
            }
            const parts = [this.uiText((peer.nymCaps || 0) & 8 ? 'Drop box' : peer.isVerified ? 'Verified' : 'Not verified yet')];
            if (peer.isDirectLink) parts.push(this.uiText('direct'));
            else if (peer.hops > 1) parts.push(this.uiText('{hops} hops away', { hops: peer.hops }));
            if ((peer.nymCaps || 0) & 2) parts.push(this.uiText('has internet'));
            return parts.join(' · ');
        },

        _meshRefreshForFilters() {
            if (this._meshPageOpen) this._renderMeshPanel();
            this._renderMeshLog();
        },

        _meshPeerHidden(p) {
            return typeof this.isPersonHidden === 'function' && this.isPersonHidden(this._meshLinkedKey(p) || '', (p && p.nickname) || '');
        },

        _renderMeshPanel() {
            this._renderMeshHeader();
            const body = document.getElementById('meshPanelBody');
            if (!body || !this._meshPageOpen) return;
            const mesh = this._mesh;
            const running = !!(mesh && mesh.running);
            const links = running ? (mesh.linkList || []) : [];
            const peers = this._meshSortPeople((running ? (mesh.peerList || []) : []).filter((p) => !this._meshPeerHidden(p)));
            const esc = (s) => this.escapeHtml(String(s == null ? '' : s));
            const u = (s) => esc(this.uiText(s));
            const icon = (inner) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
            const RADAR = icon('<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="4.75"></circle><path d="M12 12 L18.36 5.64"></path>');
            const CLOSE = icon('<path d="M18 6 6 18M6 6l12 12"></path>');
            const PLUS = '<svg class="channel-glyph" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
            const GEAR = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';
            const short = running && mesh.peerID ? String(mesh.peerID).slice(0, 8) : '';
            const onLine = esc(this.uiText('On · your mesh ID {id}', { id: '\u0000' })).split('\u0000');
            const powerSub = !running
                ? u('Chat with people nearby, no internet needed')
                : (short ? onLine[0] + `<code>${esc(short)}</code>` + onLine.slice(1).join('') : u('Starting…'));
            const empty = (text) => `<div class="list-empty mesh-empty"><span class="list-empty-text">${u(text)}</span></div>`;
            const section = (title) => `<div class="nav-title mesh-sec"><span class="nav-title-text">${esc(title)}</span></div>`;
            const row = (cls, attrs, lead, name, sub, trail) => `<div class="mesh-row${cls}" ${attrs}>${lead}<span class="mesh-row-text"><span class="mesh-row-name">${name}</span><span class="mesh-row-sub">${sub}</span></span>${trail || ''}</div>`;

            const badge = (n) => n > 0 ? `<span class="unread-badge">${n > 99 ? '99+' : n}</span>` : '';
            const people = this._meshWindow('people', peers.length);
            const peerRows = peers.slice(0, people.visible).map((p) => {
                const pk = this._meshLinkedKey(p);
                const display = p.nickname ? p.nickname : String(p.peerID).slice(0, 8);
                const suffix = pk || p.nickname ? '#' + this.getPubkeySuffix(pk || 'mesh:' + String(p.peerID).toLowerCase()) : '';
                const avatar = `<img class="mesh-row-avatar" src="${esc(this.getAvatarUrl(pk || p.peerID))}" alt="" aria-hidden="true">`;
                const name = window.NymSuffix.sqHtml(display, suffix);
                const attrs = `data-peer-id="${esc(p.peerID)}" title="${esc((p.nickname || display) + ' · ' + p.peerID)}"` +
                    (pk ? ` role="button" tabindex="0" data-action="meshOpenPeer"` : '');
                const held = this._meshPings && this._meshPings.get(p.peerID);
                const waiting = !!(held && held.state === 'waiting');
                const ping = `<button type="button" class="mesh-icon-btn" data-action="meshPingPeer" data-peer-id="${esc(p.peerID)}" aria-label="${u('Ping')}" data-tip=""${waiting ? ' disabled' : ''}>${RADAR}</button>`;
                return row(' mesh-peer' + (pk ? ' mesh-tappable' : ''), attrs, avatar, name, esc(this._meshPeerLine(p)), badge(this._meshPeerUnread(pk)) + ping);
            }).join('');

            const linkRows = links.map((l) => row(
                '',
                'data-link-id="' + esc(l.id) + '"',
                `<span class="mesh-link-dot ${l.connected ? 'up' : 'down'}" aria-hidden="true"></span>`,
                esc(l.name),
                u(l.connected ? 'Connected' : 'Out of range'),
                `<button type="button" class="mesh-icon-btn" data-action="meshForgetPeer" data-peer-id="${esc(l.id)}" aria-label="${u('Forget')}" data-tip="">${CLOSE}</button>`,
            )).join('');

            let peersBlock;
            if (!running) peersBlock = empty('Turn the mesh on to find people nearby.');
            else if (!peers.length) peersBlock = empty('No one in range yet. Peers show up when another Nymchat device is nearby.');
            else peersBlock = peerRows + people.html;

            const groups = this._meshChatList();
            const chats = this._meshWindow('chats', groups.length);
            const groupRows = groups.slice(0, chats.visible).map((g) => row(' mesh-tappable mesh-group', `role="button" tabindex="0" data-action="meshOpenGroup" data-name="${esc(g.name)}"`, `<span class="channel-tile" aria-hidden="true">${G.NymMeshChannel.glyphSvg(10)}</span>`, esc('#' + g.name), u('Mesh group'), badge(g.unread))).join('');
            const nearby = running && peers.length ? this.uiText('People nearby ({count})', { count: peers.length }) : this.uiText('People nearby');

            const off = this._meshOfflineHtml(peers, running);
            body.innerHTML = `
                <div class="mesh-power">
                    <div class="mesh-power-text">
                        <div class="mesh-power-title">${u('Mesh')}</div>
                        <div class="mesh-power-sub">${powerSub}</div>
                    </div>
                    <button type="button" class="mesh-icon-btn mesh-gear" id="meshSettingsBtn" data-action="meshOpenSettings" aria-label="${u('Mesh settings')}" data-tip="">${GEAR}</button>
                    <label class="nym-switch" title="${u('Bluetooth mesh')}">
                        <input type="checkbox" role="switch" id="meshPowerSwitch" data-on-change="meshToggle" aria-label="${u('Bluetooth mesh')}"${running ? ' checked' : ''}>
                        <span class="nym-switch-track" aria-hidden="true"><span class="nym-switch-thumb"></span></span>
                    </label>
                </div>
                ${off.urgent}
                <div class="mesh-cols">
                    <div class="mesh-col">
                        <section id="meshChats">
                            ${section(this.uiText('Chats'))}
                            ${row(' mesh-tappable', 'id="meshChannelRow" role="button" tabindex="0" data-action="meshOpenChannel"', `<span class="channel-tile" aria-hidden="true">${G.NymMeshChannel.glyphSvg(10)}</span>`, '#mesh', u('Public · everyone in range'), badge(this._meshUnread(['#' + MESH_CHANNEL, MESH_CHANNEL])))}
                            ${groupRows}${chats.html}
                            ${row(' mesh-tappable', 'id="meshJoinRow" role="button" tabindex="0" data-action="meshOpenJoin"', `<span class="channel-tile" aria-hidden="true">${PLUS}</span>`, u('Join or create a mesh group'), u('Named room · optional password'))}
                        </section>
                        <section id="meshPeople">
                            ${section(nearby)}
                            ${peersBlock}
                            ${off.link}
                        </section>
                    </div>
                    <div class="mesh-col">
                        ${off.acts}
                        ${off.notices}
                        ${off.map}
                        ${running && links.length ? section(this.uiText('Paired devices')) + linkRows : ''}
                        <p class="mesh-hint">${window.NymMeshTransport.isSupported() ? u("Browsers can't advertise, so this tab connects out to nearby phones and relays through them. Pick each device once; it reconnects by itself.") : u('This browser has no Bluetooth. Link phones by code instead.')}</p>
                    </div>
                </div>
            `;
            this._meshMapMotion(body);
        },

        meshToggleDiag() {
            const log = document.getElementById('meshLogBody');
            const btn = document.querySelector('.mesh-diag-toggle');
            const diag = document.getElementById('meshDiag');
            if (!log || !btn) return;
            const open = log.hidden;
            log.hidden = !open;
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (diag) diag.classList.toggle('open', open);
            this._renderMeshLog();
        },

        _meshDiagLines() {
            const mesh = this._mesh;
            const ids = [];
            if (mesh && mesh.running && mesh.peerID) ids.push(this.uiText('Your mesh ID') + '  ' + mesh.peerID);
            if (mesh && mesh.running) for (const p of (mesh.peerList || [])) if (!this._meshPeerHidden(p)) ids.push((p.nickname || p.peerID) + '  ' + p.peerID);
            return ids.concat((this._meshLog || []).slice(-60));
        },

        meshCopyDiag() {
            const text = this._meshDiagLines().join('\n');
            try { navigator.clipboard.writeText(text); } catch (_) { }
        },

        meshClearDiag() {
            this._meshLog = [];
            this._renderMeshLog();
        },

        _renderMeshLog() {
            const el = document.getElementById('meshLogBody');
            if (!el) return;
            const lines = this._meshDiagLines();
            el.textContent = lines.length ? lines.join('\n') : this.uiText('No mesh activity yet');
        },

        meshForgetPeer(id) {
            if (!this._mesh) return;
            this._mesh.forgetPeer(id).then(() => this._renderMeshPanel());
        },

        // The echo shows whether a peer is in the same room or several relays away.
        meshPingPeer(peerID) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || !peerID) return;
            if (!this._meshPings) this._meshPings = new Map();
            this._meshPings.set(peerID, { state: 'waiting' });
            this._renderMeshPanel();
            // Time it out: the announce may be minutes old.
            const timeout = setTimeout(() => {
                const held = this._meshPings.get(peerID);
                if (!held || held.state !== 'waiting') return;
                this._meshPings.set(peerID, { state: 'lost' });
                this._renderMeshPanel();
            }, MESH_PING_TIMEOUT_MS);
            this._meshPings.get(peerID).timeout = timeout;
            mesh.ping(peerID).then((sent) => {
                if (sent) return;
                clearTimeout(timeout);
                this._meshPings.set(peerID, { state: 'lost' });
                this._renderMeshPanel();
            });
        },

        _onMeshPingResult(result) {
            if (!this._meshPings) this._meshPings = new Map();
            const held = this._meshPings.get(result.peerID);
            if (held && held.timeout) clearTimeout(held.timeout);
            this._meshPings.set(result.peerID, {
                state: 'ok', roundTripMs: result.roundTripMs, hops: result.hops,
            });
            this._meshLogLine(`pong from ${result.peerID} ${result.roundTripMs}ms`
                + (result.hops === null ? '' : ` (${result.hops} hop${result.hops === 1 ? '' : 's'})`));
            this._renderMeshPanel();
        },
    });
})();
