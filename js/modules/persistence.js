// persistence.js - IndexedDB-backed cache for channel messages, PMs, group chats, user profiles, and reactions.

(function () {
    const DB_NAME = (window.NymAccounts && typeof window.NymAccounts.pageDb === 'function') ? window.NymAccounts.pageDb('nym-cache') : 'nym-cache';
    const DB_VERSION = 2;
    const STORES = ['meta', 'profiles', 'channels', 'pms', 'reactions', 'avatars', 'banners'];

    const PERSIST_DEBOUNCE_MS = 1500;
    const MSG_PERSIST_DEBOUNCE_MS = 6000;

    const STORE_LIMITS = {
        profiles: 2000,
        channels: 50,
        pms: 100,
        reactions: 5000,
        avatars: 500,
        banners: 200
    };

    const DEDUP_PERSIST_DEBOUNCE_MS = 5000;

    const META_PROCESSED_PM_EVENT_IDS = 'processedPMEventIds';
    const META_DELETED_EVENT_IDS = 'deletedEventIds';
    const META_NYMCHAT_PUBKEYS = 'nymchatPubkeys';
    const META_PQ_KEYS = 'pqKeys';
    // Mirrors pq.js: publish stamps `exp = now + TTL`, so a row's expiry doubles as its signing time.
    const PQ_KEY_TTL_SEC = 7 * 24 * 3600;
    const META_NYMCHAT_VOUCHES = 'nymchatVouches';
    const META_TRUSTED_PUBKEYS = 'trustedPubkeys';
    const META_AUTO_MUTED = 'autoMutedPubkeys';
    const META_POOL_SHARD_LAST_SEEN = 'poolShardLastSeen';
    // Ids verified in past sessions; safe to trust because _verifiedIdCheck re-hashes on every cache hit.
    const META_VERIFIED_EVENT_IDS = 'verifiedEventIds';
    const META_EVENT_TIME_CEILINGS = 'eventTimeCeilings';
    const META_PM_D1_CURSOR = 'pmD1Cursor';
    const META_PM_INBOX_CURSORS = 'pmInboxCursors';
    const PM_CURSOR_META_KEYS = [META_PM_D1_CURSOR, META_PM_INBOX_CURSORS, 'settingsHave'];
    const META_CHANNEL_COVERED = 'channelCovered';
    const META_BRIDGE_CACHE_PURGED = 'bridgeCachePurged';
    const META_ANON_SEND_PURGED = 'anonSendPurged';
    const HEX64 = /^[0-9a-f]{64}$/;

    Object.assign(NYM.prototype, {

        _cacheOpen() {
            if (this._cacheDbPromise) return this._cacheDbPromise;
            this._cacheDbPromise = new Promise((resolve, reject) => {
                if (!('indexedDB' in window)) {
                    reject(new Error('IndexedDB not available'));
                    return;
                }
                let req;
                try {
                    req = indexedDB.open(DB_NAME, DB_VERSION);
                } catch (e) {
                    reject(e);
                    return;
                }
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
                    if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'pubkey' });
                    if (!db.objectStoreNames.contains('channels')) db.createObjectStore('channels', { keyPath: 'key' });
                    if (!db.objectStoreNames.contains('pms')) db.createObjectStore('pms', { keyPath: 'key' });
                    if (!db.objectStoreNames.contains('reactions')) db.createObjectStore('reactions', { keyPath: 'messageId' });
                    if (!db.objectStoreNames.contains('avatars')) db.createObjectStore('avatars', { keyPath: 'pubkey' });
                    if (!db.objectStoreNames.contains('banners')) db.createObjectStore('banners', { keyPath: 'pubkey' });
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
                req.onblocked = () => reject(new Error('IndexedDB blocked'));
            }).catch(err => {
                // Once a load fails (private mode, quota, etc.), stop trying.
                this._cacheDbPromise = null;
                this._cacheDisabled = true;
                throw err;
            });
            return this._cacheDbPromise;
        },

        // IndexedDB transactions go inactive at the end of the task
        async _cacheGetAll(storeName) {
            if (this._cacheDisabled) return [];
            if (!STORES.includes(storeName)) return [];
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    let result = [];
                    try {
                        const tx = db.transaction(storeName, 'readonly');
                        const store = tx.objectStore(storeName);
                        const req = store.getAll();
                        req.onsuccess = () => { result = req.result || []; };
                        req.onerror = () => { result = []; };
                        tx.oncomplete = () => resolve(result);
                        tx.onabort = () => resolve(result);
                        tx.onerror = () => resolve(result);
                    } catch (_) {
                        resolve([]);
                    }
                });
            } catch (_) {
                return [];
            }
        },

        async _cacheGetOne(storeName, key) {
            if (this._cacheDisabled) return null;
            if (!STORES.includes(storeName)) return null;
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    try {
                        const req = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
                        req.onsuccess = () => resolve(req.result || null);
                        req.onerror = () => resolve(null);
                    } catch (_) {
                        resolve(null);
                    }
                });
            } catch (_) {
                return null;
            }
        },

        async _cacheCount(storeName) {
            if (this._cacheDisabled) return 0;
            if (!STORES.includes(storeName)) return 0;
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    try {
                        const req = db.transaction(storeName, 'readonly').objectStore(storeName).count();
                        req.onsuccess = () => resolve(Number.isFinite(req.result) ? req.result : null);
                        req.onerror = () => resolve(null);
                    } catch (_) {
                        resolve(null);
                    }
                });
            } catch (_) {
                return null;
            }
        },

        async _cacheDropNaming(pks) {
            if (this._cacheDisabled || !Array.isArray(pks) || !pks.length) return;
            const names = (r) => { let t = ''; try { t = JSON.stringify(r); } catch (_) { return false; } for (const p of pks) if (t.includes(p)) return true; return false; };
            try {
                const db = await this._cacheOpen();
                for (const name of ['meta', 'profiles', 'channels', 'pms', 'reactions']) {
                    await new Promise((resolve) => {
                        try {
                            const tx = db.transaction(name, 'readwrite');
                            const req = tx.objectStore(name).openCursor();
                            req.onsuccess = () => { const c = req.result; if (!c) return; if (names(c.key) || names(c.value)) c.delete(); c.continue(); };
                            tx.oncomplete = () => resolve();
                            tx.onabort = () => resolve();
                            tx.onerror = () => resolve();
                        } catch (_) { resolve(); }
                    });
                }
            } catch (_) { }
        },

        async _cachePut(storeName, value) {
            if (this._cacheDisabled) return;
            if (!STORES.includes(storeName)) return;
            let named = false;
            const S = self.NymStorage;
            if (S && typeof S.namesSession === 'function') {
                try { named = S.namesSession('', JSON.stringify(value)); } catch (_) { named = false; }
            }
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    try {
                        const tx = db.transaction(storeName, 'readwrite');
                        const store = tx.objectStore(storeName);
                        if (named) {
                            const id = typeof store.keyPath === 'string' && value ? value[store.keyPath] : undefined;
                            if (id !== undefined && id !== null) store.delete(id);
                        } else {
                            store.put({ ...value, lastTouched: Date.now() });
                        }
                        tx.oncomplete = () => resolve();
                        tx.onabort = () => resolve();
                        tx.onerror = () => resolve();
                    } catch (_) {
                        resolve();
                    }
                });
            } catch (_) { }
        },

        async _cacheDelete(storeName, key) {
            if (this._cacheDisabled) return;
            if (!STORES.includes(storeName)) return;
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    try {
                        const tx = db.transaction(storeName, 'readwrite');
                        tx.objectStore(storeName).delete(key);
                        tx.oncomplete = () => resolve();
                        tx.onabort = () => resolve();
                        tx.onerror = () => resolve();
                    } catch (_) {
                        resolve();
                    }
                });
            } catch (_) { }
        },

        async _cacheClearStore(storeName) {
            if (this._cacheDisabled) return;
            if (!STORES.includes(storeName)) return;
            try {
                const db = await this._cacheOpen();
                return await new Promise((resolve) => {
                    try {
                        const tx = db.transaction(storeName, 'readwrite');
                        tx.objectStore(storeName).clear();
                        tx.oncomplete = () => resolve();
                        tx.onabort = () => resolve();
                        tx.onerror = () => resolve();
                    } catch (_) {
                        resolve();
                    }
                });
            } catch (_) { }
        },

        _serialiseMessage(m) {
            const c = m.__serCache;
            if (c
                && c.content === m.content
                && c.author === m.author
                && c.nameAt === m.nameAt
                && c.isEdited === m.isEdited
                && c.editAt === m.editAt
                && c.editId === m.editId
                && c.deliveryStatus === m.deliveryStatus
                && c.nymMessageId === m.nymMessageId
                && c.senderVerified === m.senderVerified
                && c.pqEncrypted === m.pqEncrypted
                && c.pqRoot === m.pqRoot
                && c.isHistorical === m.isHistorical
                && c.slowHeld === m.slowHeld
                && c.heldTags === m.heldTags
                && c.pqPending === m.pqPending
                && c.meshAlias === m.meshAlias
                && c.rumorId === m.rumorId
                && c.bitchatMid === m.bitchatMid) {
                return c.ser;
            }
            const ser = {
                id: m.id,
                author: m.author,
                pubkey: m.pubkey,
                content: m.content,
                created_at: m.created_at,
                _originalCreatedAt: m._originalCreatedAt,
                _ms: m._ms,
                _seq: m._seq,
                timestamp: m.timestamp,
                isOwn: m.isOwn,
                isPM: m.isPM,
                isGroup: m.isGroup,
                groupId: m.groupId,
                conversationKey: m.conversationKey,
                conversationPubkey: m.conversationPubkey,
                eventKind: m.eventKind,
                isHistorical: m.isHistorical,
                senderVerified: m.senderVerified,
                // Confidentiality, separate from senderVerified; group coverage keeps partial protection visible.
                pqEncrypted: m.pqEncrypted,
                pqRoot: m.pqRoot,
                pqCoverage: m.pqCoverage,
                bitchatMessageId: m.bitchatMessageId,
                nymMessageId: m.nymMessageId,
                deliveryStatus: m.deliveryStatus,
                isEdited: m.isEdited,
                ...(m.isEdited && m.editAt ? { editAt: m.editAt } : {}),
                ...(m.isEdited && m.editId ? { editId: m.editId } : {}),
                channel: m.channel,
                geohash: m.geohash,
                isFileOffer: m.isFileOffer,
                fileOffer: m.fileOffer,
                isBot: m.isBot,
                thinking: m.thinking,
                // Without it restored history loses reply grouping.
                threadRoot: m.threadRoot,
                replyTo: m.replyTo,
                _anchorAt: m._anchorAt,
                _anchorMs: m._anchorMs,
                // NIP-13 target from the sender's nonce tag; dropping it makes reloads report "no proof of work".
                powTarget: m.powTarget,
                ...(Number.isFinite(m.nameAt) ? { nameAt: m.nameAt } : {}),
                ...(m.expiresAt ? { expiresAt: m.expiresAt } : {}),
                ...(m.slowHeld ? { slowHeld: true } : {}),
                ...(m.anonSender ? { anonSender: true } : {}),
                ...(m.anonWrap ? { anonWrap: true } : {}),
                ...(m.pqPending ? { pqPending: true } : {}),
                ...(m.meshAlias ? { meshAlias: m.meshAlias } : {}),
                ...(m.rumorId ? { rumorId: m.rumorId } : {}),
                ...(m.bitchatMid ? { bitchatMid: m.bitchatMid } : {}),
                ...(m.nymClient ? { nymClient: true } : {}),
                ...(Array.isArray(m.people) && m.people.length ? { people: m.people.slice() } : {}),
                ...(m.isNotice && m.notice ? { isNotice: true, notice: { type: m.notice.type, target: m.notice.target, actor: m.notice.actor } } : {}),
                ...(Array.isArray(m.quoted) && m.quoted.length ? { quoted: m.quoted.slice() } : {}),
                ...(Array.isArray(m.heldTags) && m.heldTags.length ? { heldTags: m.heldTags.map((t) => t.slice()) } : {})
            };
            // Non-enumerable so it never leaks into JSON/structured-clone of the live message.
            Object.defineProperty(m, '__serCache', {
                value: {
                    ser,
                    content: m.content,
                    author: m.author,
                    nameAt: m.nameAt,
                    isEdited: m.isEdited,
                    editAt: m.editAt,
                    editId: m.editId,
                    deliveryStatus: m.deliveryStatus,
                    nymMessageId: m.nymMessageId,
                    senderVerified: m.senderVerified,
                    pqEncrypted: m.pqEncrypted,
                    pqRoot: m.pqRoot,
                    isHistorical: m.isHistorical,
                    slowHeld: m.slowHeld,
                    heldTags: m.heldTags,
                    pqPending: m.pqPending,
                    meshAlias: m.meshAlias,
                    rumorId: m.rumorId,
                    bitchatMid: m.bitchatMid
                },
                writable: true,
                configurable: true,
                enumerable: false
            });
            return ser;
        },

        // Merge rather than skip a key live events already created; the live object wins on a shared id.
        _mergeCachedMessages(existing, cached, key) {
            if (!Array.isArray(existing) || existing.length === 0) return cached;
            if (!Array.isArray(cached) || cached.length === 0) return existing;
            const seen = new Map();
            for (const m of existing) {
                if (!m) continue;
                if (m.id) seen.set(m.id, m);
                if (m.nymMessageId) seen.set(m.nymMessageId, m);
            }
            const T = window.NymChatTools;
            const merged = existing.slice();
            for (const m of cached) {
                if (!m) continue;
                const live = (m.id && seen.get(m.id)) || (m.nymMessageId && seen.get(m.nymMessageId)) || null;
                if (live) {
                    if (T && live.pubkey === m.pubkey && T.newerCopy(live, m)) {
                        const wasHidden = typeof this.isContentHidden === 'function' && this.isContentHidden(live);
                        live.content = m.content;
                        live.isEdited = true;
                        live.editAt = m.editAt;
                        live.editId = m.editId;
                        this._showMergedEdit(live, key, wasHidden);
                    }
                    continue;
                }
                if (m.id) seen.set(m.id, m);
                if (m.nymMessageId) seen.set(m.nymMessageId, m);
                merged.push(m);
            }
            if (merged.length === existing.length) return existing;
            const cmp = typeof this._compareMessages === 'function'
                ? (a, b) => this._compareMessages(a, b)
                : (a, b) => (a.created_at || 0) - (b.created_at || 0);
            merged.sort(cmp);
            return merged;
        },

        _showMergedEdit(m, key, wasHidden) {
            const domId = m.nymMessageId || m.id;
            if (typeof this.updateMessageInDOM === 'function') {
                this.updateMessageInDOM(domId, m.content);
                if (m.id && m.id !== domId) this.updateMessageInDOM(m.id, m.content);
            }
            if (typeof this._notifRetext === 'function') this._notifRetext([m.id, m.nymMessageId], m.content);
            if (typeof this._applyEditVisibility === 'function') this._applyEditVisibility(domId, m, key, wasHidden);
        },

        _cachedBlobMessage(m) {
            const B = typeof window !== 'undefined' ? window.NymEncryptedBlob : null;
            const BV = typeof window !== 'undefined' ? window.NymBitchatVerify : null;
            return !!(m && ((B && B.isEncryptedBlobContent(m.content)) || (BV && BV.isBitchatVerifyContent(m.content))));
        },

        _cachedBridgeMessage(m) {
            const R = typeof window !== 'undefined' ? window.NymBridgeBlock : null;
            return !!(m && R && R.isBridgeNick(m.author));
        },

        _cachedBlobFilter(channels, bridgeDone) {
            for (const c of channels || []) {
                if (!c || !Array.isArray(c.messages)) continue;
                for (const m of c.messages) {
                    if (m && m.id && this._cachedBlobMessage(m) && typeof this._noteDroppedBlobId === 'function') this._noteDroppedBlobId(m.id);
                }
            }
            return (m) => this._cachedBlobMessage(m) || (!bridgeDone && this._cachedBridgeMessage(m))
                || !!(m && m.threadRoot && this._blobDroppedIds instanceof Set && this._blobDroppedIds.has(m.threadRoot));
        },

        _anonSendOwner() {
            const hex = (v) => (typeof v === 'string' && HEX64.test(v) ? v : '');
            const A = typeof window !== 'undefined' ? window.NymAccounts : null;
            const page = A && A.page ? hex(A.page.pubkey) : '';
            if (page) return page;
            try { return hex(localStorage.getItem('nym_nostr_login_pubkey')); } catch (_) { return ''; }
        },

        _anonSendRow(m, owner) {
            return !!m && m.isOwn === true && !m.isPM && !m.isGroup && typeof m.pubkey === 'string' && HEX64.test(m.pubkey) && m.pubkey !== owner;
        },

        _healHydratedEdits(list, cached) {
            if (!Array.isArray(list)) return false;
            const T = window.NymChatTools;
            let changed = false;
            if (this.editedMessages && this.editedMessages.size && typeof this._applyPendingEdit === 'function') {
                for (const m of list) if (m && this._applyPendingEdit(m)) changed = true;
            }
            if (!changed && T && Array.isArray(cached) && cached.length) {
                const byId = new Map();
                for (const m of list) if (m && m.id) byId.set(m.id, m);
                changed = cached.some((c) => c && byId.has(c.id) && byId.get(c.id) !== c && T.newerCopy(c, byId.get(c.id)));
            }
            return changed;
        },

        _hydrateMessage(m) {
            if (m.timestamp && !(m.timestamp instanceof Date)) {
                try { m.timestamp = new Date(m.timestamp); } catch (_) { }
            }
            // Legacy false positive: a real event id means it reached the relays.
            if (m.deliveryStatus === 'failed' && (m.isPM || m.isGroup) && m.id && !String(m.id).startsWith('failed-')) {
                m.deliveryStatus = 'sent';
            }
            if (m.deliveryStatus === 'sending') {
                m.deliveryStatus = /^[0-9a-f]{64}$/i.test(String(m.id || '')) ? 'sent' : 'failed';
            }
            return m;
        },

        async clearPMCache() {
            this._pmCursorInvalidate();
            this._dropPrivateReactionRows();
            await this._cacheClearStore('pms');
        },

        _pmCacheOff() {
            return !!(this.settings && this.settings.cachePMs === false);
        },

        _isChannelReactionTarget(messageId) {
            if (messageId && this.polls instanceof Map && this.polls.has(messageId)) return true;
            if (!messageId || !(this.messages instanceof Map)) return false;
            for (const list of this.messages.values()) {
                if (!Array.isArray(list)) continue;
                if (typeof this._msgListHas === 'function') {
                    if (this._msgListHas(list, messageId)) return true;
                } else if (list.some(m => m && m.id === messageId)) {
                    return true;
                }
            }
            return false;
        },

        _dropPrivateReactionRows() {
            if (!(this.reactions instanceof Map)) return;
            for (const id of Array.from(this.reactions.keys())) {
                if (!this._isChannelReactionTarget(id)) this._cacheDelete('reactions', id).catch(() => { });
            }
        },

        async resetCache() {
            this._pmCursorInvalidate();
            this._channelCoveredTo = new Map();
            this._channelCoveredSaved = null;
            this._archiveMarks = new Map();
            for (const s of STORES) {
                await this._cacheClearStore(s);
            }
            this._bridgeCacheDone = true;
            this._anonSendPurged = true;
            await this._cachePut('meta', { key: META_BRIDGE_CACHE_PURGED, done: 1 });
            await this._cachePut('meta', { key: META_ANON_SEND_PURGED, done: 1 });
        },

        _pmCursorInvalidate() {
            this._pmCursorBlocked = true;
            this._pmCursorMeta = null;
            if (this._pendingPersists) {
                for (const k of PM_CURSOR_META_KEYS) this._pendingPersists.delete('meta:' + k);
            }
            for (const k of PM_CURSOR_META_KEYS) this._cacheDelete('meta', k).catch(() => { });
        },

        _pmCursorPersistOk(pk) {
            if (this._cacheDisabled || !this._pmCacheHydrated || this._pmCursorBlocked) return false;
            if (!pk || this.pubkey !== pk) return false;
            if (this.settings && this.settings.cachePMs === false) return false;
            if (typeof this.vaultEnabled === 'function' && this.vaultEnabled() && !this._vaultKey) return false;
            return true;
        },

        _pmCursorMetaFor(key, pk) {
            const all = this._pmCursorMeta;
            const rec = all && all[key];
            if (!rec || rec.pk !== pk || !this._pmCursorPersistOk(pk)) return null;
            return rec;
        },

        _pmMetaCommit(rec) {
            if (!rec || !PM_CURSOR_META_KEYS.includes(rec.key)) return;
            if (!this._pmCursorPersistOk(rec.pk)) return;
            this._ensurePersistState();
            const tkey = 'meta:' + rec.key;
            this._pendingPersists.delete(tkey);
            this._pendingPersists.set(tkey, () => {
                const waits = this._pmPersistWrites ? [...this._pmPersistWrites] : [];
                Promise.allSettled(waits).then(() => {
                    if (!this._pmCursorPersistOk(rec.pk)) return;
                    if (!this._pmCursorMeta) this._pmCursorMeta = {};
                    this._pmCursorMeta[rec.key] = rec;
                    return this._cachePut('meta', rec);
                }).catch(() => { });
            });
            if (!this._pendingPersistTimer) {
                this._pendingPersistTimer = setTimeout(() => this.flushPendingPersists(), PERSIST_DEBOUNCE_MS);
            }
        },

        _trackPmPersistWrite(p) {
            if (!p || typeof p.then !== 'function') return;
            if (!this._pmPersistWrites) this._pmPersistWrites = new Set();
            const w = p.catch(() => { });
            this._pmPersistWrites.add(w);
            w.then(() => { if (this._pmPersistWrites) this._pmPersistWrites.delete(w); });
        },

        _persistChannelCovered() {
            if (this._cacheDisabled || !this.pubkey) return;
            const pk = this.pubkey;
            this._schedulePersist('meta', META_CHANNEL_COVERED, () => {
                if (this.pubkey !== pk) return;
                if (this._dedupSetsHydrated && !this._channelCoveredRead) {
                    this._channelCoveredLate = true;
                    return;
                }
                const map = {};
                const saved = this._channelCoveredSaved && this._channelCoveredSaved.pk === pk ? this._channelCoveredSaved.map : null;
                if (saved) for (const [k, v] of Object.entries(saved)) if (Number.isFinite(v) && v > 0) map[k] = v;
                if (this._channelCoveredTo) for (const [k, v] of this._channelCoveredTo) if (Number.isFinite(v) && v > (map[k] || 0)) map[k] = v;
                const keys = Object.keys(map).sort((a, b) => map[b] - map[a]).slice(0, 200);
                const out = {};
                for (const k of keys) out[k] = map[k];
                const polls = typeof this._pollCacheRows === 'function' ? this._pollCacheRows() : [];
                this._cachePut('meta', { key: META_CHANNEL_COVERED, pk, map: out, polls });
            });
        },

        hydrateGate() {
            return this._hydrateGate || Promise.resolve();
        },

        async _trimStore(storeName) {
            const limit = STORE_LIMITS[storeName];
            if (!limit) return;
            const count = typeof this._cacheCount === 'function' ? await this._cacheCount(storeName) : null;
            if (Number.isFinite(count) && count <= limit) return;
            let all = await this._cacheGetAll(storeName);
            if (storeName === 'pms') all = all.filter((r) => !(r && typeof r.key === 'string' && r.key.startsWith('group-')));
            if (all.length <= limit) return;

            const target = Math.floor(limit * 0.9);
            const evictCount = all.length - target;
            const rank = storeName === 'pms'
                ? (r) => (r && (r.lastActivity || r.lastTouched)) || 0
                : (r) => (r && r.lastTouched) || 0;
            all.sort((a, b) => rank(a) - rank(b));
            const toEvict = all.slice(0, evictCount);

            const keyForRecord = (r) => {
                if (storeName === 'profiles') return r.pubkey;
                if (storeName === 'avatars') return r.pubkey;
                if (storeName === 'banners') return r.pubkey;
                if (storeName === 'reactions') return r.messageId;
                return r.key; // channels, pms, meta
            };

            if (storeName === 'pms' && toEvict.length && typeof this._pmNoteEvicted === 'function') {
                let newest = 0;
                for (const r of toEvict) newest = Math.max(newest, rank(r));
                this._pmNoteEvicted(Math.floor(newest / 1000));
            }
            for (const r of toEvict) {
                const k = keyForRecord(r);
                if (k != null) await this._cacheDelete(storeName, k);
            }
        },

        async _trimAllStores() {
            for (const s of Object.keys(STORE_LIMITS)) {
                try { await this._trimStore(s); } catch (_) { }
            }
        },

        _scheduleTrim() {
            if (this._cacheDisabled) return;
            if (this._trimTimer) return;
            this._trimTimer = setTimeout(() => {
                this._trimTimer = null;
                this._trimAllStores().catch(() => { });
            }, 30000);
        },

        _persistDeletedIds() {
            if (this._cacheDisabled || !this.deletedEventIds || !this.deletedEventIds.size) return;
            this._schedulePersist('meta', META_DELETED_EVENT_IDS, () => {
                this._cachePut('meta', { key: META_DELETED_EVENT_IDS, ids: Array.from(this.deletedEventIds) });
            });
        },

        _persistDedupSets() {
            if (this._cacheDisabled) return;
            if (this._dedupPersistTimer) clearTimeout(this._dedupPersistTimer);
            this._dedupPersistTimer = setTimeout(() => {
                this._dedupPersistTimer = null;
                if (this.processedPMEventIds && this.processedPMEventIds.size > 0) {
                    this._cachePut('meta', {
                        key: META_PROCESSED_PM_EVENT_IDS,
                        ids: Array.from(this.processedPMEventIds)
                    });
                }
                if (this.deletedEventIds && this.deletedEventIds.size > 0) {
                    this._cachePut('meta', {
                        key: META_DELETED_EVENT_IDS,
                        ids: Array.from(this.deletedEventIds)
                    });
                }
                if (this.nymchatPubkeys && this.nymchatPubkeys.size > 0) {
                    this._cachePut('meta', {
                        key: META_NYMCHAT_PUBKEYS,
                        ids: Array.from(this.nymchatPubkeys)
                    });
                }
                // Restored so a reload doesn't send classically while re-looking up keys; expired entries drop on restore.
                if (this.pqKeys && this.pqKeys.size > 0) {
                    const entries = [];
                    for (const [pubkey, rec] of this.pqKeys) {
                        if (!rec || !rec.exp) continue;
                        entries.push([
                            pubkey,
                            rec.pk ? window.NymCrypto._b64uEncode(rec.pk) : null,
                            rec.exp,
                            rec.epoch || 0,
                            // Without this a reload reads every peer as legacy until the next announcement.
                            rec.root ? 1 : 0,
                            // Accepted formats; without them a reload would seal the legacy format to a signer that can't open it.
                            rec.pq1 ? 1 : 0,
                            rec.pq2 ? 1 : 0,
                            // Announcement time, weighed by the send plan against the peer's last Bitchat-format message.
                            rec.at || 0,
                            rec.fs ? [rec.fs.d, window.NymCrypto._b64uEncode(rec.fs.k), rec.fs.x] : 0,
                        ]);
                    }
                    if (entries.length) this._cachePut('meta', { key: META_PQ_KEYS, entries });
                }
                if (this.nymchatVouches && this.nymchatVouches.size > 0) {
                    this._cachePut('meta', {
                        key: META_NYMCHAT_VOUCHES,
                        ids: Array.from(this.nymchatVouches)
                    });
                }
                if (this.trustedPubkeys && this.trustedPubkeys.size > 0) {
                    this._cachePut('meta', {
                        key: META_TRUSTED_PUBKEYS,
                        ids: Array.from(this.trustedPubkeys).slice(-20000)
                    });
                }
                if (this.autoMutedPubkeys && this.autoMutedPubkeys.size > 0) {
                    const now = Date.now();
                    const ids = [];
                    for (const [pk, until] of this.autoMutedPubkeys) {
                        if (typeof until === 'number' && until > now) ids.push([pk, until]);
                    }
                    this._cachePut('meta', { key: META_AUTO_MUTED, ids });
                }
                if (this._verifiedEventIds && this._verifiedEventIds.size > 0) {
                    this._cachePut('meta', {
                        key: META_VERIFIED_EVENT_IDS,
                        ids: Array.from(this._verifiedEventIds).slice(-20000)
                    });
                }
                if (this._eventTimeCeilings && this._eventTimeCeilings.size > 0) {
                    const cutoff = Date.now() - (this.channelHistoryMaxAgeMs || (24 * 60 * 60 * 1000));
                    const map = {};
                    for (const [id, ms] of this._eventTimeCeilings) {
                        if (!Number.isFinite(ms) || ms <= cutoff) {
                            this._eventTimeCeilings.delete(id);
                            continue;
                        }
                        map[id] = ms;
                    }
                    this._cachePut('meta', { key: META_EVENT_TIME_CEILINGS, map });
                }
            }, DEDUP_PERSIST_DEBOUNCE_MS);
        },

        _schedulePoolStatePersist() {
            if (this._cacheDisabled) return;
            if (this._poolStatePersistTimer) clearTimeout(this._poolStatePersistTimer);
            this._poolStatePersistTimer = setTimeout(() => {
                this._poolStatePersistTimer = null;
                if (this._shardLastSeenAt && this._shardLastSeenAt.size > 0) {
                    const map = {};
                    for (const [shardId, ts] of this._shardLastSeenAt) map[shardId] = ts;
                    this._cachePut('meta', { key: META_POOL_SHARD_LAST_SEEN, map });
                }
            }, DEDUP_PERSIST_DEBOUNCE_MS);
        },

        async _hydratePqKeys(meta) {
            if (!this.pqKeys) this.pqKeys = new Map();
            const nowSec = Math.floor(Date.now() / 1000);
            for (const m of meta) {
                if (!m || m.key !== META_PQ_KEYS || !Array.isArray(m.entries)) continue;
                for (const e of m.entries) {
                    if (!Array.isArray(e) || e.length < 3) continue;
                    const [pubkey, pkB64, exp, epoch, root, pq1, pq2, at, fs] = e;
                    if (typeof pubkey !== 'string' || typeof exp !== 'number') continue;
                    if (exp <= nowSec) continue;
                    let pk = null;
                    if (pkB64) {
                        try { pk = window.NymCrypto._b64uDecode(pkB64); } catch (_) { continue; }
                        if (!(pk instanceof Uint8Array) || pk.length !== 1184) continue;
                    }
                    // Pre-format rows restore keyless: still marks the peer as Nymchat, but `pqLayeredKeyFor` needs `pq2`.
                    const preSplit = pq2 === undefined;
                    this.pqKeys.set(pubkey, {
                        pk: preSplit ? null : pk,
                        exp, epoch: epoch || 0, root: root === 1,
                        pq1: pq1 === undefined ? true : pq1 === 1,
                        pq2: pq2 === 1,
                        // Every publish stamps `exp = now + TTL`, so the expiry implies the signing time.
                        at: at || (exp - PQ_KEY_TTL_SEC),
                        fs: Array.isArray(fs) && window.NymForwardSecrecy ? window.NymForwardSecrecy.readPublic({ d: fs[0], k: fs[1], x: fs[2] }) : null
                    });
                }
            }
        },

        async _hydrateDedupSets() {
            // Idempotent: init() calls this early and hydrateFromCache calls it again as a no-op.
            if (this._dedupSetsHydrated) return;
            this._dedupSetsHydrated = true;
            let pollRows = null;
            try {
                const meta = await this._cacheGetAll('meta');
                try { await this._hydratePqKeys(meta); } catch (_) { }
                for (const m of meta) {
                    if (m && m.key === META_BRIDGE_CACHE_PURGED) {
                        this._bridgeCacheDone = true;
                        continue;
                    }
                    if (m && m.key === META_ANON_SEND_PURGED) {
                        this._anonSendPurged = true;
                        continue;
                    }
                    if (m && m.key === META_CHANNEL_COVERED && m.map && typeof m.map === 'object' && typeof m.pk === 'string') {
                        if (Array.isArray(m.polls)) {
                            this._channelCoveredSaved = { pk: m.pk, map: m.map };
                            pollRows = m.polls;
                        }
                        continue;
                    }
                    if (m && m.key === 'firstMsgGate' && m.data && typeof m.data === 'object') {
                        this._fmSaved = m.data;
                        const g = typeof this._fm === 'function' ? this._fm() : null;
                        if (g && !this._fmLoaded) {
                            g.load(m.data);
                            this._fmLoaded = true;
                        }
                        continue;
                    }
                    if (m && PM_CURSOR_META_KEYS.includes(m.key) && !this._pmCursorBlocked) {
                        if (!this._pmCursorMeta) this._pmCursorMeta = {};
                        this._pmCursorMeta[m.key] = m;
                        continue;
                    }
                    if (!m || !m.key || !Array.isArray(m.ids)) continue;
                    if (m.key === META_DELETED_EVENT_IDS && this.deletedEventIds) {
                        for (const id of m.ids) this.deletedEventIds.add(id);
                    } else if (m.key === META_NYMCHAT_PUBKEYS && this.nymchatPubkeys) {
                        for (const id of m.ids) this.nymchatPubkeys.add(id);
                    } else if (m.key === META_NYMCHAT_VOUCHES && this.nymchatVouches) {
                        for (const id of m.ids) this.nymchatVouches.add(id);
                    } else if (m.key === META_TRUSTED_PUBKEYS && this.trustedPubkeys) {
                        for (const id of m.ids) this.trustedPubkeys.add(id);
                    } else if (m.key === META_AUTO_MUTED) {
                        if (!this.autoMutedPubkeys) this.autoMutedPubkeys = new Map();
                        const now = Date.now();
                        for (const pair of m.ids) {
                            if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
                            if (typeof pair[1] === 'number' && pair[1] > now) this.autoMutedPubkeys.set(pair[0], pair[1]);
                        }
                    } else if (m.key === META_VERIFIED_EVENT_IDS) {
                        if (!this._verifiedEventIds) this._verifiedEventIds = new Set();
                        for (const id of m.ids) this._verifiedEventIds.add(id);
                    } else if (m.key === META_EVENT_TIME_CEILINGS && m.map && typeof m.map === 'object') {
                        if (!this._eventTimeCeilings) this._eventTimeCeilings = new Map();
                        const ceilCutoff = Date.now() - (this.channelHistoryMaxAgeMs || (24 * 60 * 60 * 1000));
                        for (const [id, ms] of Object.entries(m.map)) {
                            if (typeof ms === 'number' && ms > ceilCutoff) this._eventTimeCeilings.set(id, ms);
                        }
                    } else if (m.key === META_POOL_SHARD_LAST_SEEN && m.map && typeof m.map === 'object') {
                        if (!this._shardLastSeenAt) this._shardLastSeenAt = new Map();
                        for (const [shardId, ts] of Object.entries(m.map)) {
                            if (typeof ts === 'number' && ts > 0) this._shardLastSeenAt.set(shardId, ts);
                        }
                    }
                }
            } catch (_) { }
            this._channelCoveredRead = true;
            if (pollRows && typeof this._pollCacheRestore === 'function') { try { if (this._pollCacheRestore(pollRows)) this.renderChannelPolls(); } catch (_) { } }
            if (this._channelCoveredLate) {
                this._channelCoveredLate = false;
                this._persistChannelCovered();
            }
        },

        // Runs late, only once the PM/group stores are hydrated (see _hydrateDedupSets).
        async _hydrateProcessedPmIds() {
            if (this._processedPmIdsHydrated) return;
            this._processedPmIdsHydrated = true;
            try {
                const meta = await this._cacheGetAll('meta');
                for (const m of meta) {
                    if (!m || m.key !== META_PROCESSED_PM_EVENT_IDS || !Array.isArray(m.ids)) continue;
                    if (!this.processedPMEventIds) continue;
                    for (const id of m.ids) this.processedPMEventIds.add(id);
                }
            } catch (_) { }
        },

        // Restored channel messages count as verified; _verifiedIdCheck still re-hashes on every cache hit.
        _seedVerifiedEventIds() {
            if (!this.messages) return;
            if (!this._verifiedEventIds) this._verifiedEventIds = new Set();
            for (const msgs of this.messages.values()) {
                if (!Array.isArray(msgs)) continue;
                for (const m of msgs) {
                    if (m && typeof m.id === 'string' && m.id) this._verifiedEventIds.add(m.id);
                }
            }
        },

        _seedDecryptedWrapIds() {
            if (!this.pmMessages) return;
            if (!this._decryptedWrapIds) this._decryptedWrapIds = new Set();
            for (const msgs of this.pmMessages.values()) {
                if (!Array.isArray(msgs)) continue;
                for (const m of msgs) {
                    if (m && typeof m.id === 'string' && m.id) this._decryptedWrapIds.add(m.id);
                }
            }
        },

        async hydrateFromCache() {
            if (this._hydrateGate) return this._hydrateGate;
            let open = null;
            this._hydrateGate = new Promise((r) => { open = r; });
            try { await this._hydrateFromCacheRun(); } finally {
                open();
                if (typeof this._noteConvRestore === 'function') this._noteConvRestore('cache');
            }
        },

        async _hydrateFromCacheRun() {
            if (this._cacheDisabled) return;
            const cachePMsAllowed = this.settings && this.settings.cachePMs !== false;

            // Hydration touches EVERY cached message
            const SLICE_MS = 12;
            let sliceStart = (typeof performance !== 'undefined' && performance.now)
                ? performance.now() : Date.now();
            const nowMs = () => (typeof performance !== 'undefined' && performance.now)
                ? performance.now() : Date.now();
            const breathe = async () => {
                if (nowMs() - sliceStart < SLICE_MS) return;
                await new Promise(r => setTimeout(r, 0));
                sliceStart = nowMs();
            };

            try {
                const [profiles, channels, pms, reactions, avatars, banners] = await Promise.all([
                    this._cacheGetAll('profiles'),
                    this._cacheGetAll('channels'),
                    cachePMsAllowed ? this._cacheGetAll('pms') : Promise.resolve([]),
                    this._cacheGetAll('reactions'),
                    this._cacheGetAll('avatars'),
                    this._cacheGetAll('banners')
                ]);

                let profileCount = 0;
                for (const p of profiles) {
                    await breathe();
                    if (!p || !p.pubkey) continue;
                    if (profileCount++ >= STORE_LIMITS.profiles) break;
                    const cached = p.profile || p;
                    if (typeof cached.nym === 'string' && cached.nym && typeof window !== 'undefined' && window.NymSuffix) {
                        const base = this.receivedNym(cached.nym.replace(/#[0-9a-f]{4}$/i, ''), p.pubkey) || 'nym';
                        cached.nym = base !== 'nym' && /#[0-9a-f]{4}$/i.test(cached.nym) ? base + '#' + String(p.pubkey).slice(-4).toLowerCase() : base;
                    }
                    const shownUser = this.users.get(p.pubkey);
                    const cachedReal = !!cached.nym && !this._isPlaceholderNym(cached.nym);
                    const cachedChosen = !cachedReal && !!cached.nym && typeof cached.kind0Name === 'string'
                        && cached.kind0Name !== '' && this._isPlaceholderNym(cached.kind0Name);
                    const cachedNamed = cachedReal || cachedChosen;
                    const restoredTs = p.profile && p.profile.kind0Ts;
                    const shownSource = shownUser && this._nameSources && this._nameSources.get(p.pubkey);
                    const linkedOlder = cachedReal && !!shownSource && shownSource.src === 'mesh'
                        && typeof restoredTs === 'number' && restoredTs > shownSource.ts;
                    const takeName = !shownUser || linkedOlder || (cachedNamed && this._isPlaceholderNym(shownUser.nym) && !this._isChosenNym(p.pubkey));
                    if (!shownUser) {
                        this.users.set(p.pubkey, cached);
                    } else if (takeName) {
                        shownUser.nym = cached.nym;
                    }
                    if (takeName && cachedNamed) {
                        if (typeof restoredTs === 'number' && restoredTs > 0
                            && (linkedOlder || !(this._nameSources && this._nameSources.has(p.pubkey)))) {
                            this._noteNameSource(p.pubkey, 'kind0', restoredTs);
                        }
                        if (shownUser) this._propagateFirstName(p.pubkey, cached.nym);
                    }
                    // Restore the kind 0 source URL so getAvatarUrl can return it before the blob hydrates.
                    if (p.profile) {
                        if (typeof p.profile.kind0Ts === 'number') {
                            if (!this._kind0Ts) this._kind0Ts = new Map();
                            this._kind0Ts.set(p.pubkey, p.profile.kind0Ts);
                        }
                        if (typeof p.profile.kind0Name === 'string' && !this._kind0Seen(p.pubkey)) {
                            this._noteKind0Seen(p.pubkey, p.profile.kind0Name);
                        }
                        if (p.profile.pictureUrl && !this.userAvatars.has(p.pubkey)) {
                            this.userAvatars.set(p.pubkey, p.profile.pictureUrl);
                        }
                        if (p.profile.bannerUrl && !this.userBanners.has(p.pubkey)) {
                            this.userBanners.set(p.pubkey, p.profile.bannerUrl);
                        }
                        if (p.profile.bio && !this.userBios.has(p.pubkey)) {
                            this.userBios.set(p.pubkey, p.profile.bio);
                        }
                        if (p.profile.lnAddress && !this.userLightningAddresses.has(p.pubkey)) {
                            this.userLightningAddresses.set(p.pubkey, p.profile.lnAddress);
                        }
                        // Restore the fetch time so a reload inside the 5-minute window doesn't re-request every profile.
                        if (typeof p.profile.fetchedAt === 'number' && p.profile.fetchedAt > 0) {
                            if (!this.profileFetchedAt) this.profileFetchedAt = new Map();
                            if (!this.profileFetchedAt.has(p.pubkey)) {
                                this.profileFetchedAt.set(p.pubkey, p.profile.fetchedAt);
                            }
                        }
                    }
                }

                for (const a of avatars) {
                    await breathe();
                    if (!a || !a.pubkey || !a.blob) continue;
                    try {
                        const currentSource = this.userAvatars.get(a.pubkey);
                        if (currentSource && a.sourceUrl && currentSource !== a.sourceUrl) {
                            this._cacheDelete('avatars', a.pubkey);
                            continue;
                        }
                        if (this.avatarBlobCache.has(a.pubkey)) continue;
                        if (window.NymMediaNotes && (window.NymMediaNotes.isAvifType(a.blob.type) || window.NymMediaNotes.isAvifUrl(a.sourceUrl))) {
                            this._cacheDelete('avatars', a.pubkey);
                            continue;
                        }
                        if (!this._avatarFitsCache(a.blob.size)) {
                            this._cacheDelete('avatars', a.pubkey);
                            continue;
                        }
                        this._avatarCachePut(a.pubkey, URL.createObjectURL(a.blob), a.blob.size);
                    } catch (_) { }
                }

                for (const b of banners) {
                    await breathe();
                    if (!b || !b.pubkey || !b.blob) continue;
                    try {
                        const currentSource = this.userBanners.get(b.pubkey);
                        if (currentSource && b.sourceUrl && currentSource !== b.sourceUrl) {
                            this._cacheDelete('banners', b.pubkey);
                            continue;
                        }
                        if (window.NymMediaNotes && (window.NymMediaNotes.isAvifType(b.blob.type) || window.NymMediaNotes.isAvifUrl(b.sourceUrl))) {
                            this._cacheDelete('banners', b.pubkey);
                            continue;
                        }
                        const objectUrl = URL.createObjectURL(b.blob);
                        this.bannerBlobCache.set(b.pubkey, objectUrl);
                    } catch (_) { }
                }

                const loadedChannelKeys = [];
                await this._hydrateDedupSets();
                const bridgeDone = !!this._bridgeCacheDone;
                const dropCached = this._cachedBlobFilter(channels, bridgeDone);
                const anonOwner = this._anonSendPurged ? '' : this._anonSendOwner();
                const bitchatRows = [];
                const bitchatPmRows = [];
                const BR = typeof window !== 'undefined' ? window.BitchatReact : null;
                for (const c of channels) {
                    if (!c || !c.key || !Array.isArray(c.messages)) continue;
                    let msgs = [];
                    let blobs = 0;
                    let rxDropped = 0;
                    let anonDropped = 0;
                    const rxKey = !!BR && typeof this._bitchatRxRowKey === 'function' && this._bitchatRxRowKey(c.key);
                    for (const m of c.messages) {
                        await breathe();
                        if (dropCached(m)) { blobs++; continue; }
                        if (anonOwner && this._anonSendRow(m, anonOwner)) { anonDropped++; continue; }
                        if (rxKey && m && BR.parse(m.content)) { bitchatRows.push({ id: m.id, pubkey: m.pubkey, created_at: m.created_at, content: m.content, author: m.author, key: c.key }); rxDropped++; continue; }
                        msgs.push(this._hydrateMessage(m));
                    }
                    if (blobs) this._purgedCachedBlobs = (this._purgedCachedBlobs || 0) + blobs;
                    // Old or stale caches must not put aged-out history back into memory.
                    msgs = this._pruneChannelWindow(msgs);
                    if (!msgs.length) { this._cacheDelete('channels', c.key); continue; }
                    // breathe() may have let a live event land for this key; merge so neither side is dropped.
                    this.messages.set(c.key, this._mergeCachedMessages(this.messages.get(c.key), msgs, c.key));
                    loadedChannelKeys.push(c.key);
                    if (this._healHydratedEdits(this.messages.get(c.key), msgs) || blobs || rxDropped || anonDropped) this.persistChannelMessages(c.key);
                    if (this.pendingQuote && typeof this._refreshPendingQuote === 'function') this._refreshPendingQuote();
                }
                if (typeof this._meshSplitMigrateMessages === 'function') this._meshSplitMigrateMessages();
                if (!bridgeDone) {
                    this._bridgeCacheDone = true;
                    this._scheduleMsgPersist('meta', META_BRIDGE_CACHE_PURGED, () => this._cachePut('meta', { key: META_BRIDGE_CACHE_PURGED, done: 1 }));
                }
                if (anonOwner) {
                    this._anonSendPurged = true;
                    this._scheduleMsgPersist('meta', META_ANON_SEND_PURGED, () => this._cachePut('meta', { key: META_ANON_SEND_PURGED, done: 1 }));
                }

                // Columns only append after first paint, so ask them to reconcile now rather than at the end.
                if (typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile();

                if (typeof this._fmHydrate === 'function') this._fmHydrate(loadedChannelKeys);
                const held = typeof this._fmHeld === 'function' ? (m) => this._fmHeld(m) : () => false;
                for (const key of loadedChannelKeys) {
                    const msgs = this.messages.get(key);
                    if (!msgs || !msgs.length) continue;
                    let lastTs = 0;
                    for (const m of msgs) {
                        await breathe();
                        if (!m) continue;
                        m._spamGated = false;
                        if (held(m)) continue;
                        const ts = (m.created_at || 0) * 1000;
                        if (ts > lastTs) lastTs = ts;
                    }
                    if (typeof this._unreadStale === 'function') this._unreadStale();
                    if (lastTs > 0) this.channelLastActivity.set(key, lastTs);
                }
                if (loadedChannelKeys.length && typeof this._psSchedule === 'function') this._psSchedule();

                // Encrypted records are skipped without the vault key; plaintext ones are re-written encrypted when it's on.
                if (cachePMsAllowed) {
                    const pmVaultOn = typeof this.vaultEnabled === 'function' && this.vaultEnabled();
                    const migrateKeys = [];
                    let pmSkipped = 0;
                    for (const p of pms) {
                        if (!p || !p.key) continue;
                        let rawMsgs = null;
                        if (p.enc === 'v1' && typeof p.payload === 'string') {
                            if (!pmVaultOn || !this._vaultKey) { pmSkipped++; continue; }
                            try {
                                rawMsgs = JSON.parse(await this._vaultDecrypt(p.payload));
                            } catch (_) { pmSkipped++; continue; }
                        } else if (Array.isArray(p.messages)) {
                            rawMsgs = p.messages;
                            if (pmVaultOn && this._vaultKey) migrateKeys.push(p.key);
                        }
                        if (!Array.isArray(rawMsgs)) continue;
                        const msgs = [];
                        let pmRxDropped = 0;
                        let pmBlockDropped = 0;
                        const pmRxKey = !!BR && typeof p.key === 'string' && p.key.startsWith('pm-') && typeof this._bitchatRxTake === 'function';
                        for (const m of rawMsgs) {
                            await breathe();
                            const pmRx = pmRxKey && m && !m.isOwn && typeof m.pubkey === 'string' ? BR.parse(m.content) : null;
                            if (pmRx) {
                                pmRxDropped++;
                                if (BR.isStrictReactionEmoji(pmRx.emoji) && !(this.blockedUsers && this.blockedUsers.has(m.pubkey))) {
                                    const rxId = (m.isMesh && m.nymMessageId) || m.id;
                                    bitchatPmRows.push({ id: 'dm:' + String(rxId).toUpperCase(), pubkey: m.pubkey, created_at: m.created_at || 0, shortId: pmRx.shortId, emoji: pmRx.emoji, key: p.key, nym: '', quiet: true });
                                }
                                continue;
                            }
                            if (typeof this._pmBlockedMessage === 'function' && this._pmBlockedMessage(m)) { pmBlockDropped++; continue; }
                            msgs.push(this._hydrateMessage(m));
                        }
                        // Merged, not skipped, same as the channels above.
                        this.pmMessages.set(p.key, this._mergeCachedMessages(this.pmMessages.get(p.key), msgs, p.key));
                        if (this._healHydratedEdits(this.pmMessages.get(p.key), msgs) || pmRxDropped || pmBlockDropped) this.persistPMMessages(p.key);
                        if (this.pendingQuote && typeof this._refreshPendingQuote === 'function') this._refreshPendingQuote();
                        if (typeof this._pruneForeignBotThreads === 'function') this._pruneForeignBotThreads(p.key);
                    }
                    for (const k of migrateKeys) this.persistPMMessages(k);
                    if (!pmSkipped && !(pmVaultOn && !this._vaultKey)) this._pmCacheHydrated = true;
                    if (typeof this.duressChats === 'function') { try { await this.duressChats(); } catch (_) { } }
                    if (typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile();
                    // Rebuild peer-format sets; relay copies are dedup-dropped so they never repopulate after a reload.
                    for (const msgs of this.pmMessages.values()) {
                        if (!Array.isArray(msgs)) continue;
                        for (const m of msgs) {
                            await breathe();
                            if (!m || m.isOwn || m.isGroup || !m.pubkey) continue;
                            if (m.nymMessageId) this.nymUsers.add(m.pubkey);
                            // The PQ send plan compares this time against the peer's announcement.
                            if (m.bitchatMessageId && m.senderVerified === true) {
                                this.noteBitchatFormatSeen(m.pubkey, Math.min(m.created_at || 0, Math.floor(Date.now() / 1000)));
                            }
                        }
                    }
                    if (typeof this._resumeOwedPqVerdicts === 'function') this._resumeOwedPqVerdicts();
                } else {
                    this.clearPMCache().catch(() => { });
                }

                // Drop reaction rows whose target message is gone rather than reload them.
                const heldIds = new Set();
                for (const list of this.messages.values()) {
                    for (const m of (list || [])) {
                        await breathe();
                        if (!m) continue;
                        if (m.id) heldIds.add(m.id);
                        if (m.nymMessageId) heldIds.add(m.nymMessageId);
                    }
                }
                for (const list of this.pmMessages.values()) {
                    for (const m of (list || [])) {
                        await breathe();
                        if (!m) continue;
                        if (m.id) heldIds.add(m.id);
                        if (m.nymMessageId) heldIds.add(m.nymMessageId);
                    }
                }

                if (this.polls instanceof Map) for (const id of this.polls.keys()) heldIds.add(id);

                for (const r of reactions) {
                    await breathe();
                    if (!r || !r.messageId || !Array.isArray(r.entries)) continue;
                    if (!heldIds.has(r.messageId)) {
                        this._cacheDelete('reactions', r.messageId);
                        continue;
                    }
                    if (Array.isArray(r.bitchat) && typeof this._bitchatRxRestore === 'function') this._bitchatRxRestore(r.messageId, r.bitchat);
                    if (this.reactions.has(r.messageId)) continue;
                    const emojiMap = new Map();
                    for (const [emoji, reactors] of r.entries) {
                        if (!Array.isArray(reactors)) continue;
                        emojiMap.set(emoji, new Map(reactors));
                    }
                    if (emojiMap.size > 0) this.reactions.set(r.messageId, emojiMap);
                }

                if (bitchatRows.length && typeof this._bitchatRxFromRow === 'function') {
                    for (const row of bitchatRows) this._bitchatRxFromRow(row);
                }
                for (const rx of bitchatPmRows) this._bitchatRxTake(rx);

                // PM/group bubbles render keyed by nymMessageId; migrate reactions cached under the event ID.
                if (typeof this._migrateReactionKey === 'function') {
                    for (const msgs of this.pmMessages.values()) {
                        if (!Array.isArray(msgs)) continue;
                        for (const m of msgs) {
                            await breathe();
                            if (m && m.id && m.nymMessageId && m.id !== m.nymMessageId) {
                                this._migrateReactionKey(m.id, m.nymMessageId);
                            }
                        }
                    }
                }

                await this._hydrateDedupSets();
                await this._hydrateProcessedPmIds();
                this._seedDecryptedWrapIds();
                this._seedVerifiedEventIds();

                this._populateSidebarFromHydration();
            } catch (_) {
                // Cache failure is non-fatal; we'll just refetch from relays.
            }

            // The active view may have opened before hydration finished (the 1500ms boot race).
            if (typeof this._refreshActiveViewsAfterHydration === 'function') {
                this._refreshActiveViewsAfterHydration();
            }

            if (typeof this.startChannelWindowPrune === 'function') this.startChannelWindowPrune();
            this._trimAllStores().catch(() => { });
        },

        _populateSidebarFromHydration() {
            if (this._chanNameScan) this._chanNameScan.clear();
            if (typeof this._meshRestoreLinkedNames === 'function') this._meshRestoreLinkedNames();
            // Suppress addChannel's per-add sidebar sweeps, which would make boot O(n^2) in DOM queries.
            this._bulkChannelAdd = true;
            try {
                if (typeof this.addChannel === 'function') {
                    const F = window.NymContentFilter;
                    const onlyHidden = (key, list) => !!F && !(this.channels && this.channels.has(key))
                        && Array.isArray(list) && F.lastVisible(this._cfCtx(), list, (m) => this._cfView(m)) < 0;
                    for (const storageKey of [...this.messages.keys()]) {
                        if (!storageKey) continue;
                        if (storageKey !== 'unknown' && onlyHidden(storageKey.replace(/^#/, ''), this.messages.get(storageKey))) continue;
                        if (storageKey.startsWith('#')) {
                            const geohash = storageKey.slice(1);
                            this.addChannel(geohash, geohash);
                        } else if (storageKey === 'unknown') {
                            this.messages.delete(storageKey);
                        } else {
                            this.addChannel(storageKey, storageKey);
                        }
                    }
                }

                if (typeof this.addPMConversation === 'function') {
                    if (typeof this._storedChannelNames === 'function') {
                        const unnamed = [];
                        for (const msgs of this.pmMessages.values()) {
                            if (!Array.isArray(msgs) || msgs.some(m => m && m.isGroup)) continue;
                            const sample = msgs.find(m => m && m.conversationPubkey);
                            const peer = sample && sample.conversationPubkey;
                            const user = peer && this.users.get(peer);
                            if (peer && !(user && !this._isPlaceholderNym(user.nym))) unnamed.push(peer);
                        }
                        if (unnamed.length) this._storedChannelNames(unnamed);
                    }
                    for (const [convKey, msgs] of this.pmMessages.entries()) {
                        if (!Array.isArray(msgs) || msgs.length === 0) continue;
                        // Skip groups; _loadGroupConversations handles those.
                        if (msgs.some(m => m && m.isGroup)) continue;
                        const sample = msgs.find(m => m && m.conversationPubkey);
                        if (!sample || !sample.conversationPubkey) continue;
                        const peer = sample.conversationPubkey;
                        const last = typeof this._previewMessage === 'function' ? this._previewMessage(msgs) : msgs[msgs.length - 1];
                        if (!last) continue;
                        const lastSec = Math.floor(last.created_at || 0);
                        if (this.closedPMs && this.closedPMs.has(peer)
                            && lastSec <= ((this.closedPMTimes && this.closedPMTimes.get(peer)) || 0)) continue;
                        const ts = (lastSec || (sample.created_at || 0)) * 1000;
                        const hasName = (m) => Number.isFinite(m.nameAt) || (!this._isPlaceholderNym(m.author) && !/^[0-9a-f]{16}$/i.test(m.author.trim()));
                        const newest = (pick) => msgs.reduce((a, m) => (m && m.pubkey === peer && typeof m.author === 'string' && m.author && pick(m)
                            && (!a || (m.created_at || 0) >= (a.created_at || 0)) ? m : a), null);
                        const named = newest(hasName);
                        const said = named || newest(() => true);
                        const nameAt = named && Number.isFinite(named.nameAt) ? named.nameAt : null;
                        if (named && !(this._nameSources && this._nameSources.has(peer))) {
                            this._noteNameSource(peer, 'message', nameAt !== null ? nameAt : Math.floor(named.created_at || 0), this.parseNymFromDisplay(named.author));
                        }
                        if (!named && typeof this._nameFromChannels === 'function') this._nameFromChannels(peer);
                        const nym = said ? said.author : this.users.has(peer)
                            ? this.users.get(peer).nym
                            : `nym#${(peer || '').slice(0, 4)}`;
                        this.addPMConversation(nym, peer, ts || Date.now());
                    }
                }

                if (typeof this.recomputeAllUnreadCounts === 'function') {
                    this.recomputeAllUnreadCounts();
                }

                if (typeof this.sortChannelsByActivity === 'function') {
                    this.sortChannelsByActivity();
                }

                if (typeof this._clearSidebarSkel === 'function') {
                    this._clearSidebarSkel('channelList');
                    this._clearSidebarSkel('pmList');
                }
            } catch (_) {
                // Leaving the bulk flag set would stop later addChannel calls refreshing pins and hidden state.
            } finally {
                if (typeof this._flushBulkChannelAdd === 'function') {
                    this._flushBulkChannelAdd();
                } else {
                    this._bulkChannelAdd = false;
                }
            }
        },

        _ensurePersistState() {
            if (!this._pendingPersists) {
                this._pendingPersists = new Map();
                this._pendingPersistTimer = null;

                if (typeof window !== 'undefined' && !this._persistUnloadHooked) {
                    this._persistUnloadHooked = true;
                    // Unload-path flushes must run to completion now; the page may be gone before a slice fires.
                    const flush = () => this.flushPendingPersists({ sync: true });
                    // pagehide / beforeunload: desktop + most mobile.
                    window.addEventListener('pagehide', flush);
                    window.addEventListener('beforeunload', flush);
                    // visibilitychange: backgrounded PWAs.
                    document.addEventListener('visibilitychange', () => {
                        if (document.hidden) flush();
                    });
                    window.addEventListener('freeze', flush);
                    window.addEventListener('blur', flush);
                }
            }
        },

        _schedulePersist(category, key, fn) {
            this._ensurePersistState();
            const tkey = `${category}:${key}`;
            this._pendingPersists.set(tkey, fn);
            if (!this._pendingPersistTimer) {
                this._pendingPersistTimer = setTimeout(
                    () => this.flushPendingPersists(),
                    PERSIST_DEBOUNCE_MS
                );
            }
        },

        _scheduleMsgPersist(category, key, fn) {
            this._ensurePersistState();
            this._pendingPersists.set(`${category}:${key}`, fn);
            if (!this._pendingPersistTimer && !this._pendingMsgPersistTimer) {
                this._pendingMsgPersistTimer = setTimeout(
                    () => this.flushPendingPersists(),
                    MSG_PERSIST_DEBOUNCE_MS
                );
            }
        },

        flushPendingPersists(opts) {
            const sync = !!(opts && opts.sync);
            if (this._pendingPersistTimer) {
                clearTimeout(this._pendingPersistTimer);
                this._pendingPersistTimer = null;
            }
            if (this._pendingMsgPersistTimer) {
                clearTimeout(this._pendingMsgPersistTimer);
                this._pendingMsgPersistTimer = null;
            }
            // Drain a previous sliced flush's remainder first to preserve order.
            const fns = this._persistFlushRemainder || [];
            this._persistFlushRemainder = null;
            if (this._pendingPersists && this._pendingPersists.size > 0) {
                fns.push(...this._pendingPersists.values());
                this._pendingPersists.clear();
            }
            if (fns.length === 0) return;
            if (sync) {
                for (const fn of fns) {
                    try { fn(); } catch (_) { }
                }
                return;
            }
            // Time-sliced so a catch-up with dozens of dirty conversations isn't one long main-thread task.
            const start = Date.now();
            let i = 0;
            for (; i < fns.length; i++) {
                try { fns[i](); } catch (_) { }
                if (Date.now() - start > 12 && i + 1 < fns.length) {
                    this._persistFlushRemainder = fns.slice(i + 1);
                    setTimeout(() => this.flushPendingPersists(), 0);
                    return;
                }
            }
        },

        // Public channel history is a rolling 24-hour window (see channelHistoryMaxAgeMs in app.js).
        _channelWindowFloorSec() {
            const maxAge = this.channelHistoryMaxAgeMs || (24 * 60 * 60 * 1000);
            return Math.floor((Date.now() - maxAge) / 1000);
        },

        // Keep thread roots the surviving replies point at, so in-window replies don't reflow inline.
        _pruneChannelWindow(messages) {
            if (!Array.isArray(messages) || messages.length === 0) return messages;
            const floor = this._channelWindowFloorSec();
            let anyOld = false;
            for (const m of messages) {
                if (m && (m.created_at || 0) < floor) { anyOld = true; break; }
            }
            if (!anyOld) return messages;
            const kept = messages.filter(m => m && (m.created_at || 0) >= floor);
            return this._withPinnedThreadRoots(messages, kept, m => m.id);
        },

        // Pin roots referenced by the kept window so replies can still re-thread after a reload.
        _withPinnedThreadRoots(messages, trimmed, keyOf) {
            if (trimmed === messages) return trimmed;
            const kept = new Set();
            for (const m of trimmed) { if (m) kept.add(keyOf(m)); }
            const wanted = new Set();
            for (const m of trimmed) {
                if (m && m.threadRoot && !kept.has(m.threadRoot)) wanted.add(m.threadRoot);
            }
            if (!wanted.size) return trimmed;
            const pinned = [];
            for (const m of messages) {
                if (!m) continue;
                const k = keyOf(m);
                if (wanted.has(k)) { pinned.push(m); wanted.delete(k); }
            }
            return pinned.length ? [...pinned, ...trimmed] : trimmed;
        },

        persistChannelMessages(key) {
            if (!key || this._cacheDisabled) return;
            this._scheduleMsgPersist('ch', key, () => {
                const messages = this.messages.get(key);
                if (!messages || messages.length === 0) {
                    this._cacheDelete('channels', key);
                    return;
                }
                const limit = this.channelMessageLimit || 100;
                // Age first, then the count cap.
                const inWindow = this._pruneChannelWindow(messages);
                let trimmed;
                if (typeof this._storeTrim === 'function') {
                    trimmed = this._storeTrim(inWindow, limit, m => m.id);
                } else {
                    trimmed = inWindow.length > limit ? inWindow.slice(-limit) : inWindow;
                    trimmed = this._withPinnedThreadRoots(inWindow, trimmed, m => m.id);
                }
                if (!trimmed.length) {
                    this._cacheDelete('channels', key);
                    return;
                }
                this._cachePut('channels', {
                    key,
                    messages: trimmed.map(m => this._serialiseMessage(m))
                });
                this._scheduleTrim();
            });
        },

        persistPMMessages(key) {
            if (!key || this._cacheDisabled) return;
            if (this._pmCacheOff()) return;
            this._scheduleMsgPersist('pm', key, () => {
                if (this._pmCacheOff()) return;
                const messages = this.pmMessages.get(key);
                if (!messages || messages.length === 0) {
                    this._cacheDelete('pms', key);
                    return;
                }
                const limit = this.pmStorageLimit || 500;
                let trimmed;
                if (typeof this._storeTrim === 'function') {
                    trimmed = this._storeTrim(messages, limit, m => m.nymMessageId || m.id);
                } else {
                    trimmed = messages.length > limit ? messages.slice(-limit) : messages;
                    trimmed = this._withPinnedThreadRoots(
                        messages, trimmed, m => m.nymMessageId || m.id);
                }
                const serialised = trimmed.map(m => this._serialiseMessage(m));
                let lastActivity = 0;
                for (const m of trimmed) {
                    const t = m && m.created_at;
                    if (Number.isFinite(t) && t * 1000 > lastActivity) lastActivity = t * 1000;
                }
                // With Identity Encryption on, PM/group cache is vault-encrypted and never written while locked.
                if (typeof this.vaultEnabled === 'function' && this.vaultEnabled()) {
                    if (!this._vaultKey) return;
                    this._trackPmPersistWrite(this._vaultEncrypt(JSON.stringify(serialised))
                        .then(payload => (this._pmCacheOff() ? undefined : this._cachePut('pms', { key, enc: 'v1', payload, lastActivity }))));
                } else {
                    this._trackPmPersistWrite(this._cachePut('pms', { key, messages: serialised, lastActivity }));
                }
                this._scheduleTrim();
            });
        },

        persistProfile(pubkey) {
            if (!pubkey || this._cacheDisabled) return;
            this._schedulePersist('pr', pubkey, () => {
                const profile = this.users.get(pubkey);
                if (!profile) return;
                const enriched = {
                    ...profile,
                    pictureUrl: this.userAvatars && this.userAvatars.get(pubkey) || null,
                    bannerUrl: this.userBanners && this.userBanners.get(pubkey) || null,
                    bio: this.userBios && this.userBios.get(pubkey) || null,
                    lnAddress: this.userLightningAddresses && this.userLightningAddresses.get(pubkey) || null,
                    kind0Ts: this._kind0Ts && this._kind0Ts.get(pubkey) || profile.kind0Ts || null,
                    kind0Name: this._kind0Names && this._kind0Names.has(pubkey) ? this._kind0Names.get(pubkey)
                        : (typeof profile.kind0Name === 'string' ? profile.kind0Name : null),
                    // Fetch time travels with the profile so a reload doesn't treat every cached profile as stale.
                    fetchedAt: this.profileFetchedAt && this.profileFetchedAt.get(pubkey) || null
                };
                this._cachePut('profiles', { pubkey, profile: enriched });
                this._scheduleTrim();
            });
        },

        persistAvatarBlob(pubkey, blob, sourceUrl, kind0Ts) {
            if (!pubkey || !blob || this._cacheDisabled) return;
            this._schedulePersist('av', pubkey, () => {
                this._cachePut('avatars', { pubkey, blob, sourceUrl: sourceUrl || null, kind0Ts: kind0Ts || null });
                this._scheduleTrim();
            });
        },

        persistBannerBlob(pubkey, blob, sourceUrl, kind0Ts) {
            if (!pubkey || !blob || this._cacheDisabled) return;
            this._schedulePersist('bn', pubkey, () => {
                this._cachePut('banners', { pubkey, blob, sourceUrl: sourceUrl || null, kind0Ts: kind0Ts || null });
                this._scheduleTrim();
            });
        },

        deleteCachedAvatar(pubkey) {
            if (!pubkey || this._cacheDisabled) return;
            this._cacheDelete('avatars', pubkey);
        },

        deleteCachedBanner(pubkey) {
            if (!pubkey || this._cacheDisabled) return;
            this._cacheDelete('banners', pubkey);
        },

        persistReactions(messageId) {
            if (!messageId || this._cacheDisabled) return;
            this._schedulePersist('rx', messageId, () => {
                const r = this.reactions.get(messageId);
                const bitchat = typeof this._bitchatRxEntries === 'function' ? this._bitchatRxEntries(messageId) : null;
                if ((!r || r.size === 0) && !bitchat) {
                    this._cacheDelete('reactions', messageId);
                    return;
                }
                if (this._pmCacheOff() && !this._isChannelReactionTarget(messageId)) return;
                const entries = [];
                if (r) {
                    for (const [emoji, reactorMap] of r.entries()) {
                        entries.push([emoji, Array.from(reactorMap.entries())]);
                    }
                }
                this._cachePut('reactions', bitchat ? { messageId, entries, bitchat } : { messageId, entries });
                this._scheduleTrim();
            });
        },

        // Sessions left open for days accumulate in memory; drop aged-out channel messages and their reactions.
        pruneChannelHistoryWindow() {
            if (!this.messages || typeof this._pruneChannelWindow !== 'function') return 0;
            let dropped = 0;
            for (const [key, messages] of this.messages) {
                if (!Array.isArray(messages) || messages.length === 0) continue;
                const kept = this._pruneChannelWindow(messages);
                if (kept === messages || kept.length === messages.length) continue;
                const keptIds = new Set();
                for (const m of kept) { if (m && m.id) keptIds.add(m.id); }
                for (const m of messages) {
                    if (!m || !m.id || keptIds.has(m.id)) continue;
                    dropped++;
                    this._dropChannelMessageSideTables(m);
                }
                this.messages.set(key, kept);
                if (typeof this.persistChannelMessages === 'function') {
                    this.persistChannelMessages(key);
                }
                if (typeof this.refreshUnreadCount === 'function' && this.unreadCounts && (this.unreadCounts.get(key) || 0) > 0) {
                    this.refreshUnreadCount(key);
                }
            }
            if (dropped) {
                // Columns reconcile against the store; single view re-renders the open channel.
                if (typeof this._cvScheduleReconcile === 'function') this._cvScheduleReconcile(0);
                if (typeof this._refreshActiveViewsAfterHydration === 'function') {
                    this._refreshActiveViewsAfterHydration(true);
                }
            }
            return dropped;
        },

        _dropChannelMessageSideTables(m) {
            const ids = [m.id];
            if (m.nymMessageId && m.nymMessageId !== m.id) ids.push(m.nymMessageId);
            for (const id of ids) {
                const hadReactions = !!(this.reactions && this.reactions.delete(id));
                const hadBitchat = !!(this._bitchatRx && this._bitchatRx.delete(id));
                if (hadReactions || hadBitchat) {
                    this._cacheDelete('reactions', id);
                }
                if (this.renderedMessageIds) this.renderedMessageIds.delete(id);
            }
            const el = typeof document !== 'undefined'
                ? document.querySelector(`.message[data-message-id="${String(m.id).replace(/"/g, '\\"')}"]`)
                : null;
            if (el) el.remove();
        },

        _scheduleChannelWindowPrune() {
            if (this._channelWindowPruneSoonTimer) return;
            this._channelWindowPruneSoonTimer = setTimeout(() => {
                this._channelWindowPruneSoonTimer = null;
                try { this.pruneChannelHistoryWindow(); } catch (_) { }
            }, 600);
        },

        startChannelWindowPrune() {
            if (this._channelWindowPruneTimer) return;
            const run = () => { try { this.pruneChannelHistoryWindow(); } catch (_) { } };
            run();
            this._channelWindowPruneTimer = setInterval(run, 15 * 60 * 1000);
        },

        persistDedupSets() {
            this._persistDedupSets();
            this._persistDeletedIds();
        }
    });
})();
