// nostr-cards.js - NIP-19 reference chips unfurled into display cards, like link previews.

(function () {

    Object.assign(NYM.prototype, {

        NOSTR_REF_TTL_MS: 7 * 24 * 60 * 60 * 1000,
        NOSTR_REF_MISS_TTL_MS: 10 * 60 * 1000,
        NOSTR_REF_CACHE_MAX: 200,

        // Decodes a reference token, or null when it is not a NIP-19 entity this app renders a card for.
        _decodeNostrRef(token) {
            const raw = String(token || '').trim().replace(/^nostr:/i, '');
            if (!raw) return null;
            if (/^[0-9a-f]{64}$/i.test(raw)) {
                return { type: 'event', id: raw.toLowerCase(), relays: [] };
            }
            const NT = window.NostrTools;
            if (!NT || !NT.nip19 || typeof NT.nip19.decode !== 'function') return null;
            let dec;
            try { dec = NT.nip19.decode(raw); } catch (_) { return null; }
            if (!dec || !dec.data) return null;
            const hex = (v) => (typeof v === 'string' ? v.toLowerCase() : '');
            const relays = (v) => (Array.isArray(v) ? v.slice(0, 4) : []);
            switch (dec.type) {
                case 'note':
                    return { type: 'event', id: hex(dec.data), relays: [] };
                case 'nevent':
                    return {
                        type: 'event',
                        id: hex(dec.data.id),
                        author: hex(dec.data.author),
                        eventKind: Number.isFinite(dec.data.kind) ? dec.data.kind : null,
                        relays: relays(dec.data.relays)
                    };
                case 'npub':
                    return { type: 'profile', pubkey: hex(dec.data), relays: [] };
                case 'nprofile':
                    return { type: 'profile', pubkey: hex(dec.data.pubkey), relays: relays(dec.data.relays) };
                case 'naddr':
                    return {
                        type: 'addr',
                        pubkey: hex(dec.data.pubkey),
                        eventKind: Number.isFinite(dec.data.kind) ? dec.data.kind : null,
                        identifier: typeof dec.data.identifier === 'string' ? dec.data.identifier : '',
                        relays: relays(dec.data.relays)
                    };
                default:
                    return null;
            }
        },

        // nevent for the clipboard, falling back to the raw id when nostr-tools is missing or encoding fails.
        neventForMessage(id, pubkey, relays, kind) {
            if (!id || !/^[0-9a-f]{64}$/i.test(id)) return '';
            const NT = window.NostrTools;
            if (NT && NT.nip19 && typeof NT.nip19.neventEncode === 'function') {
                try {
                    const hints = Array.isArray(relays) ? relays.slice(0, 3) : [];
                    return NT.nip19.neventEncode({
                        id: id.toLowerCase(),
                        author: (pubkey && /^[0-9a-f]{64}$/i.test(pubkey)) ? pubkey.toLowerCase() : undefined,
                        relays: hints.length ? hints : undefined,
                        kind: Number.isInteger(kind) ? kind : undefined
                    });
                } catch (_) { }
            }
            return id.toLowerCase();
        },

        _nostrRefRelayHints() {
            const out = [];
            const list = Array.isArray(this.relayList) ? this.relayList : [];
            for (const r of list) {
                const url = typeof r === 'string' ? r : (r && r.url);
                if (typeof url !== 'string' || !/^wss?:\/\//i.test(url)) continue;
                out.push(url);
                if (out.length >= 3) break;
            }
            return out;
        },

        _nostrRefCacheKey(ref) {
            if (!ref) return '';
            if (ref.type === 'event') return 'e:' + ref.id;
            if (ref.type === 'profile') return 'p:' + ref.pubkey;
            if (ref.type === 'addr') return `a:${ref.eventKind}:${ref.pubkey}:${ref.identifier}`;
            return '';
        },

        _applyNostrRefCacheJson(json) {
            try {
                const now = Date.now();
                for (const [key, entry] of Object.entries(JSON.parse(json) || {})) {
                    if (!entry || typeof entry.at !== 'number' || !entry.data) continue;
                    if (now - entry.at > this.NOSTR_REF_TTL_MS) continue;
                    const cur = this._nostrRefCache.get(key);
                    if (!cur || cur.at < entry.at) this._nostrRefCache.set(key, entry);
                }
            } catch (_) { }
        },

        _loadNostrRefCache() {
            if (this._nostrRefCacheLoaded) return;
            this._nostrRefCacheLoaded = true;
            if (!this._nostrRefCache) this._nostrRefCache = new Map();
            try {
                const raw = localStorage.getItem('nym_nostr_ref_cache');
                if (!raw) return;
                if (String(raw).startsWith('enc:v1:')) {
                    if (this._vaultKey && typeof this._vaultDecrypt === 'function') {
                        this._vaultDecrypt(raw).then((plain) => this._applyNostrRefCacheJson(plain)).catch(() => { });
                    }
                    return;
                }
                this._applyNostrRefCacheJson(raw);
            } catch (_) { }
        },

        _saveNostrRefCache() {
            if (this._nostrRefSaveTimer) return;
            this._nostrRefSaveTimer = setTimeout(async () => {
                this._nostrRefSaveTimer = null;
                try {
                    const out = {};
                    for (const [key, entry] of this._nostrRefCache) {
                        if (entry && entry.data) out[key] = entry;
                    }
                    let payload = JSON.stringify(out);
                    if (typeof this.vaultEnabled === 'function' && this.vaultEnabled()) {
                        if (!this._vaultKey || typeof this._vaultEncrypt !== 'function') return;
                        payload = await this._vaultEncrypt(payload);
                    }
                    localStorage.setItem('nym_nostr_ref_cache', payload);
                } catch (_) { }
            }, 2000);
        },

        _cacheNostrRef(key, data) {
            if (!key) return data || null;
            if (!this._nostrRefCache) this._nostrRefCache = new Map();
            this._nostrRefCache.set(key, { at: Date.now(), data: data || null });
            while (this._nostrRefCache.size > this.NOSTR_REF_CACHE_MAX) {
                this._nostrRefCache.delete(this._nostrRefCache.keys().next().value);
            }
            this._saveNostrRefCache();
            return data || null;
        },

        // Local stores first, then a one-shot relay REQ; results are cached and concurrent lookups shared.
        resolveNostrRef(token, opts) {
            const ref = this._decodeNostrRef(token);
            if (!ref) return Promise.resolve(null);
            const key = this._nostrRefCacheKey(ref);
            if (!key) return Promise.resolve(null);

            const local = this._localNostrRefCard(ref, opts);
            if (local) return Promise.resolve(local);

            this._loadNostrRefCache();
            const hit = this._nostrRefCache.get(key);
            if (hit) {
                const ttl = hit.data ? this.NOSTR_REF_TTL_MS : this.NOSTR_REF_MISS_TTL_MS;
                if (Date.now() - hit.at <= ttl) return Promise.resolve(hit.data);
                this._nostrRefCache.delete(key);
            }

            if (!this._nostrRefInflight) this._nostrRefInflight = new Map();
            const pending = this._nostrRefInflight.get(key);
            if (pending) return pending;

            const p = this._fetchNostrRef(ref)
                .then(data => this._cacheNostrRef(key, data))
                .catch(() => this._cacheNostrRef(key, null))
                .finally(() => this._nostrRefInflight.delete(key));
            this._nostrRefInflight.set(key, p);
            return p;
        },

        _anonLookupContext(m) {
            if (!m) return false;
            if (typeof this._anonNymbotMessage === 'function' && this._anonNymbotMessage(m)) return true;
            const pk = typeof m.pubkey === 'string' ? m.pubkey : '';
            return !!(pk && pk !== this.pubkey && typeof this._ownOtherKey === 'function' && this._ownOtherKey(pk));
        },

        _localNostrRefCard(ref, opts) {
            if (!ref) return null;
            if (ref.type === 'profile') {
                const card = this._profileNostrRefCard(ref.pubkey);
                if (card) return card;
                if (typeof this.queueProfileFetch === 'function') {
                    try { this.queueProfileFetch(ref.pubkey, opts && opts.anon ? { anon: true } : undefined); } catch (_) { }
                }
                return null;
            }
            if (ref.type !== 'event') return null;
            const msg = this._findStoredMessage(ref.id);
            if (!msg) return null;
            return {
                type: 'event',
                id: msg.id,
                pubkey: msg.pubkey || '',
                author: msg.author || '',
                content: msg.content || '',
                created_at: msg.created_at || 0,
                eventKind: msg.eventKind || (msg.geohash ? 20000 : 0),
                channel: msg.geohash ? `#${msg.geohash}` : (msg.channel || ''),
                quoted: typeof this._quotedOf === 'function' ? this._quotedOf(msg).slice() : [],
                people: Array.isArray(msg.people) ? msg.people.slice() : [],
                local: true
            };
        },

        // Channels key `#<name>`, PMs `pm-<pubkey>`, groups `group-<id>`; '' when this client has no copy.
        _conversationHolding(id) {
            if (!id) return '';
            for (const store of [this.messages, this.pmMessages]) {
                if (!store || typeof store.forEach !== 'function') continue;
                for (const [key, list] of store) {
                    if (!Array.isArray(list)) continue;
                    for (const m of list) {
                        if (m && (m.id === id || m.nymMessageId === id)) return key;
                    }
                }
            }
            const poll = typeof this._pollMessage === 'function' ? this._pollMessage(id) : null;
            return poll ? poll._storageKey : '';
        },

        _findStoredMessage(id) {
            if (!id) return null;
            const stores = [this.messages, this.pmMessages];
            for (const store of stores) {
                if (!store || typeof store.forEach !== 'function') continue;
                for (const list of store.values()) {
                    if (!Array.isArray(list)) continue;
                    for (const m of list) {
                        if (m && (m.id === id || m.nymMessageId === id)) return m;
                    }
                }
            }
            return typeof this._pollMessage === 'function' ? this._pollMessage(id) : null;
        },

        _profileNostrRefCard(pubkey) {
            if (!pubkey) return null;
            const user = this.users && this.users.get(pubkey);
            const profile = user && user.profile;
            const nym = (user && user.nym) || '';
            const about = (profile && profile.about) || '';
            if (!nym && !about) return null;
            return {
                type: 'profile',
                pubkey,
                author: nym,
                about,
                nip05: (profile && profile.nip05) || '',
                local: true
            };
        },

        async _fetchNostrRef(ref) {
            if (ref.type === 'profile') {
                if (typeof this.fetchProfileDirect === 'function') {
                    try { await this.fetchProfileDirect(ref.pubkey); } catch (_) { }
                }
                return this._profileNostrRefCard(ref.pubkey);
            }

            let filter;
            if (ref.type === 'event') {
                filter = { ids: [ref.id], limit: 1 };
            } else if (ref.type === 'addr') {
                if (!ref.pubkey || !Number.isFinite(ref.eventKind)) return null;
                filter = {
                    kinds: [ref.eventKind],
                    authors: [ref.pubkey],
                    '#d': [ref.identifier],
                    limit: 1
                };
            } else {
                return null;
            }

            const channelKind = ref.type === 'event' && (ref.eventKind === 20000 || ref.eventKind === 23333);
            let event = channelKind ? await this._fetchArchivedNostrEvent(ref.id) : null;
            if (!event) event = await this._fetchNostrEventOnce(filter);
            if (!event && ref.type === 'event' && !channelKind) event = await this._fetchArchivedNostrEvent(ref.id);
            if (!event) return null;
            const nymTag = Array.isArray(event.tags)
                ? event.tags.find(t => Array.isArray(t) && t[0] === 'n')
                : null;
            const rawNym = nymTag && typeof nymTag[1] === 'string'
                ? (typeof this.receivedNym === 'function'
                    ? this.receivedNym(nymTag[1], event.pubkey) : nymTag[1])
                : '';
            const author = typeof this.resolveDisplayNym === 'function'
                ? this.resolveDisplayNym(event.pubkey, rawNym)
                : rawNym;
            const channelTag = Array.isArray(event.tags)
                ? event.tags.find(t => Array.isArray(t) && (t[0] === 'g' || (t[0] === 'd' && event.kind !== 30078)))
                : null;
            const pollText = typeof this._pollEventText === 'function' ? this._pollEventText(event) : '';
            return {
                type: 'event',
                id: event.id,
                pubkey: event.pubkey,
                author,
                ...(pollText ? { poll: true } : {}),
                content: pollText || (typeof event.content === 'string' ? event.content : ''),
                created_at: event.created_at || 0,
                eventKind: event.kind,
                channel: channelTag && channelTag[1] ? `#${channelTag[1]}` : '',
                quoted: typeof this._quotedFromTags === 'function' ? this._quotedFromTags(event.tags) : [],
                people: (typeof this._botAskerOf === 'function' && this._botAskerOf(event)) || []
            };
        },

        _fetchArchivedNostrEvent(id) {
            if (typeof this._storageApiRequest !== 'function' || !/^[0-9a-f]{64}$/.test(String(id || ''))) return Promise.resolve(null);
            return this._storageApiRequest('event-get', { ids: [id] }, false).then((res) => {
                const ev = res && Array.isArray(res.events) ? res.events[0] : null;
                if (!ev || ev.id !== id || (typeof this._bridgeBlocked === 'function' && this._bridgeBlocked(ev))) return null;
                return ev;
            }).catch(() => null);
        },

        // EOSE only ends the wait once something has arrived: the first relay to answer often lacks it.
        _fetchNostrEventOnce(filter, timeoutMs) {
            return new Promise(resolve => {
                if (!this.connected || typeof this.sendRequestToFewRelays !== 'function') {
                    resolve(null);
                    return;
                }
                if (!this._subscriptionHandlers) this._subscriptionHandlers = new Map();
                const subId = 'nref-' + Math.random().toString(36).slice(2);
                let best = null;
                let settled = false;
                let timer = null;
                const cleanup = () => {
                    if (settled) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    this._subscriptionHandlers.delete(subId);
                    try { this.closeFewRelaysSub(subId); } catch (_) { }
                    if (typeof this._oneShotReqDone === 'function') this._oneShotReqDone();
                    resolve(best);
                };
                this._subscriptionHandlers.set(subId, (type, data) => {
                    if (type === 'EVENT' && data[0] === subId) {
                        const ev = data[1];
                        if (ev && ev.id && (!best || (ev.created_at || 0) > (best.created_at || 0))) {
                            best = ev;
                        }
                    } else if (type === 'EOSE' && data[0] === subId && best) {
                        cleanup();
                    }
                });
                const run = () => {
                    timer = setTimeout(cleanup, timeoutMs || 4000);
                    try { this.sendRequestToFewRelays(['REQ', subId, filter]); }
                    catch (_) { cleanup(); }
                };
                if (typeof this._oneShotReqAcquire === 'function') this._oneShotReqAcquire(run);
                else run();
            });
        },

        _nostrRefKindLabel(kind) {
            switch (kind) {
                case 0: return 'Profile';
                case 1: return 'Note';
                case 7: return 'Reaction';
                case 20000:
                case 23333: return 'Channel message';
                case 30078: return 'Poll';
                case 30023: return 'Article';
                case 1059:
                case 1060: return 'Private message';
                default: return Number.isFinite(kind) ? `Kind ${kind}` : 'Event';
            }
        },

        _cardAuthorHtml(data) {
            const esc = (s) => this.escapeHtml(s || '');
            const raw = (data && data.author) || '';
            const base = typeof this.stripPubkeySuffix === 'function'
                ? this.stripPubkeySuffix(raw) : raw;
            if (!base) return '';
            const pubkey = (data && data.pubkey) || '';
            const suffix = (pubkey && typeof this.getPubkeySuffix === 'function')
                ? this.getPubkeySuffix(pubkey) : '';
            const attrs = pubkey
                ? ` data-action="openNostrProfileCard" data-nostr-pubkey="${esc(pubkey)}" role="button" tabindex="0"`
                : '';
            return `<span class="nostr-card-author"${attrs}>${window.NymSuffix.sqHtml(base, suffix)}</span>`;
        },

        _hydrateCardAuthor(cardEl, data, anon) {
            const pubkey = data && data.pubkey;
            if (!cardEl || !pubkey) return;
            if (typeof this.hasResolvedNym === 'function' && this.hasResolvedNym(pubkey)) return;
            if (typeof this.fetchProfileDirect !== 'function') return;
            Promise.resolve(this.fetchProfileDirect(pubkey, anon ? { anon: true } : undefined)).then(() => {
                const span = cardEl.querySelector('.nostr-card-author');
                const nym = this.resolveDisplayNym(pubkey, '');
                if (!span || !nym || nym.toLowerCase() === 'nym') return;
                const fresh = this._cardAuthorHtml(Object.assign({}, data, { author: nym }));
                if (fresh) span.outerHTML = fresh;
            }).catch(() => { });
        },

        _nostrRefHidden(data) {
            if (!data) return true;
            const F = window.NymContentFilter;
            if (!F || typeof this._cfCtx !== 'function') {
                return !!(data.pubkey && data.pubkey !== this.pubkey && this.blockedUsers && this.blockedUsers.has(data.pubkey));
            }
            const ctx = this._cfCtx();
            const nym = typeof this._cfNym === 'function' ? this._cfNym(data.author || '') : (data.author || '');
            if (data.type === 'profile') return F.personHidden(ctx, data.pubkey || '', nym);
            if (data.channel && F.channelHidden(ctx, data.channel)) return true;
            const stored = data.id ? this._findStoredMessage(data.id) : null;
            if (stored && typeof this.isContentHidden === 'function') return this.isContentHidden(stored);
            return F.hidden(ctx, {
                pubkey: data.pubkey || '', content: data.content || '', nym,
                quoted: Array.isArray(data.quoted) ? data.quoted : [], people: Array.isArray(data.people) ? data.people : []
            });
        },

        _pruneHiddenNostrCards() {
            if (typeof document === 'undefined') return;
            document.querySelectorAll('.nostr-card-container').forEach((el) => {
                if (el._nostrRefData && this._nostrRefHidden(el._nostrRefData)) el.remove();
            });
        },

        _renderNostrRefCard(data) {
            if (!data || this._nostrRefHidden(data)) return '';
            const esc = (s) => this.escapeHtml(s || '');
            const avatarSrc = (data.pubkey && typeof this.getAvatarUrl === 'function')
                ? this.getAvatarUrl(data.pubkey) : '';
            // `data-avatar-pubkey` lets a late-arriving picture ride the global _flushAvatarUpdates sweep.
            const avatarHtml = avatarSrc
                ? `<img src="${esc(avatarSrc)}" class="nostr-card-avatar" alt="" decoding="async" loading="lazy" data-avatar-pubkey="${esc(this._safePubkey(data.pubkey))}" data-error-action="errorHideElement">`
                : '';
            const authorHtml = this._cardAuthorHtml(data);

            if (data.type === 'profile') {
                const nip05Html = data.nip05
                    ? `<span class="nostr-card-nip05">${esc(data.nip05)}</span>` : '';
                const aboutHtml = data.about
                    ? `<div class="nostr-card-body">${this._cardBodyHtml(data.about, [])}</div>` : '';
                // Only the head opens the profile menu; the body holds real content and links.
                const profileAttr = data.pubkey
                    ? ' data-action="openNostrProfileCard" role="button" tabindex="0"' : '';
                return `<div class="nostr-card nostr-card-profile" data-nostr-pubkey="${esc(data.pubkey)}">
                    <div class="nostr-card-head"${profileAttr}>${avatarHtml}<div class="nostr-card-ident">${authorHtml}${nip05Html}</div><span class="nostr-card-kind">Profile</span></div>
                    ${aboutHtml}
                </div>`;
            }

            const kindLabel = this._nostrRefKindLabel(data.eventKind);
            const timeHtml = data.created_at
                ? `<span class="nostr-card-time">${esc(this._formatRelativeTime(data.created_at * 1000))}</span>`
                : '';
            const channelHtml = data.channel
                ? `<span class="nostr-card-channel">${esc(data.channel)}</span>` : '';
            // Render the body as a message body, not an escaped excerpt; the event is often just media.
            const quoted = Array.isArray(data.quoted) ? data.quoted : [];
            const body = (typeof this._shownContent === 'function'
                ? this._shownContent({ content: data.content || '', quoted })
                : (data.content || '')).trim();
            const bodyHtml = body
                ? `<div class="nostr-card-body">${this._cardBodyHtml(body, quoted)}</div>`
                : '<div class="nostr-card-body nostr-card-empty">No text content</div>';
            // The head is the jump affordance, not the whole card.
            const jumpAttr = (this._findStoredMessage(data.id) || this._nostrRefOrigin(data))
                ? ' data-action="jumpToNostrRef" role="button" tabindex="0"' : '';
            return `<div class="nostr-card" data-nostr-event-id="${esc(data.id)}">
                <div class="nostr-card-head"${jumpAttr}>${avatarHtml}<div class="nostr-card-ident">${authorHtml}${channelHtml}</div><span class="nostr-card-kind">${esc(kindLabel)}</span>${timeHtml}</div>
                ${bodyHtml}
            </div>`;
        },

        _cardBodyHtml(text, quoted) {
            if (typeof this.noteMissingCustomEmojiIn === 'function') this.noteMissingCustomEmojiIn(text);
            return this.formatMessageWithQuotes(text, 0, false, quoted);
        },

        // Idempotent, and paints straight from the cache when warm.
        _attachNostrCards(messageEl, message) {
            if (!messageEl || messageEl.dataset.nostrCardsAttached === '1') return;
            const chips = messageEl.querySelectorAll('.nostr-ref[data-nostr-ref]');
            if (chips.length === 0) return;
            const container = messageEl.querySelector('.message-content');
            if (!container) return;
            messageEl.dataset.nostrCardsAttached = '1';
            const gen = messageEl._finishGen;

            const seen = new Set();
            const tokens = [];
            for (const chip of chips) {
                const token = chip.dataset.nostrRef;
                if (!token || seen.has(token)) continue;
                if (typeof chip.closest === 'function' && chip.closest('.spoiler, blockquote')) continue;
                seen.add(token);
                tokens.push(token);
                if (tokens.length >= 4) break;
            }
            if (tokens.length === 0) return;
            const anon = this._anonLookupContext(message);

            const paint = (data) => {
                if (!data || !container.isConnected || messageEl._finishGen !== gen) return;
                const html = this._renderNostrRefCard(data);
                if (!html) return;
                const el = document.createElement('div');
                el.className = 'nostr-card-container';
                el._nostrRefData = data;
                el.innerHTML = html;
                container.appendChild(el);
                this._attachCardBody(el, data);
                this._hydrateCardAuthor(el, data, anon);
            };

            const run = () => {
                for (const token of tokens) {
                    this.resolveNostrRef(token, anon ? { anon: true } : undefined).then(paint).catch(() => { });
                }
            };

            // Deferred like link previews so a 50-message window doesn't fire a REQ per offscreen reference.
            if (typeof IntersectionObserver !== 'function') { run(); return; }
            if (!this._nostrCardObserver) {
                this._nostrCardObserver = new IntersectionObserver((entries) => {
                    for (const en of entries) {
                        if (!en.isIntersecting) continue;
                        this._nostrCardObserver.unobserve(en.target);
                        const cb = en.target._nostrCardRun;
                        if (cb) { en.target._nostrCardRun = null; cb(); }
                    }
                }, { rootMargin: '200px' });
            }
            messageEl._nostrCardRun = run;
            this._nostrCardObserver.observe(messageEl);
        },

        openNostrRef(token, e) {
            const ref = this._decodeNostrRef(token);
            if (!ref) return;
            if (ref.type === 'profile') {
                if (typeof this.showContextMenu !== 'function') return;
                const nym = this.resolveDisplayNym(ref.pubkey, '');
                const suffix = typeof this.getPubkeySuffix === 'function'
                    ? this.getPubkeySuffix(ref.pubkey) : '';
                this.showContextMenu(e, suffix ? `${nym}#${suffix}` : nym, ref.pubkey, null, null, true);
                return;
            }
            if (ref.type !== 'event') return;
            this.jumpToNostrRef(ref.id);
        },

        // Referenced events often live in another conversation, so switch to it before scrolling.
        openNostrProfileCard(pubkey, e) {
            if (!pubkey || typeof this.showContextMenu !== 'function') return;
            const raw = this.resolveDisplayNym(pubkey, '');
            // Both sources may already carry `#xxxx`, so strip before re-adding.
            const nym = typeof this.stripPubkeySuffix === 'function'
                ? this.stripPubkeySuffix(raw) : raw;
            const suffix = typeof this.getPubkeySuffix === 'function'
                ? this.getPubkeySuffix(pubkey) : '';
            this.showContextMenu(e, suffix ? `${nym}#${suffix}` : nym, pubkey, null, null, false);
        },

        jumpToNostrRef(id, left) {
            if (!id) return;
            if (!left && this.activeThread && typeof this._threadRevealReply === 'function') this._threadRevealReply(id);
            if (!left && this.activeThread && typeof this._usLeaveThread === 'function') {
                const row = this.findMessageElementAnywhere(id);
                if (!(row && row.closest && row.closest('.thread-view-active'))) {
                    this._usLeaveThread();
                    requestAnimationFrame(() => this.jumpToNostrRef(id, true));
                    return;
                }
            }
            if (this._scrollToLoadedMessage(id)) {
                if (typeof window !== 'undefined' && window.innerWidth <= 1024 && typeof this.closeSidebar === 'function') this.closeSidebar();
                return;
            }

            const key = this._conversationHolding(id);
            const poll = key && typeof this._pollMessage === 'function' ? this._pollMessage(id) : null;
            if (poll && typeof this.unifiedSearchJump === 'function') {
                this.unifiedSearchJump(key, poll);
                return;
            }
            if (!key) {
                if (/^[0-9a-f]{64}$/i.test(id) && typeof this.resolveNostrRef === 'function') {
                    this.resolveNostrRef(id).then((data) => {
                        const origin = this._nostrRefOrigin(data);
                        if (origin) this._jumpToOrigin(String(data.id).toLowerCase(), origin);
                        else if (typeof this.displaySystemMessage === 'function') this.displaySystemMessage('Referenced event is not available');
                    }).catch(() => { });
                    return;
                }
                if (typeof this.displaySystemMessage === 'function') {
                    this.displaySystemMessage('Referenced event is not available');
                }
                return;
            }
            if (!this._switchToConversation(key)) return;
            // The row exists only once the switched conversation repaints, so retry across a few frames.
            this._scrollWhenRendered(id);
        },

        _nostrRefOrigin(data) {
            if (!data || data.type !== 'event' || !data.id) return '';
            if (data.eventKind !== 20000 && data.eventKind !== 23333 && !data.poll) return '';
            const name = String(data.channel || '').replace(/^#/, '');
            if (!name || typeof this.sanitizeChannelName !== 'function' || this.sanitizeChannelName(name) !== name) return '';
            return name;
        },

        _jumpToOrigin(id, channel, attempts) {
            const left = attempts == null ? 40 : attempts;
            if (left === 40) {
                if (typeof window !== 'undefined' && window.innerWidth <= 1024 && typeof this.closeSidebar === 'function') this.closeSidebar();
                if (typeof this.handleChannelLink !== 'function') return;
                this.handleChannelLink(channel);
                this._fetchArchivedNostrEvent(id).then((ev) => ev || this._fetchNostrEventOnce({ ids: [id], limit: 1 })).then((ev) => {
                    if (ev && ev.id === id && !this._findStoredMessage(id) && typeof this.handleEvent === 'function') {
                        if (this.processedMessageEventIds && typeof this.processedMessageEventIds.delete === 'function') this.processedMessageEventIds.delete(id);
                        try { this.handleEvent(ev); } catch (_) { }
                    }
                }).catch(() => { });
            }
            const key = this._conversationHolding(id);
            const msg = key ? this._findStoredMessage(id) : null;
            if (msg) {
                if (typeof this.unifiedSearchJump === 'function') this.unifiedSearchJump(key, msg);
                else this._scrollWhenRendered(id);
                return;
            }
            if (left <= 1) {
                if (typeof this.displaySystemMessage === 'function') this.displaySystemMessage('Referenced event is not available');
                return;
            }
            setTimeout(() => this._jumpToOrigin(id, channel, left - 1), 250);
        },

        _scrollToLoadedMessage(id) {
            if (typeof this._threadRevealReply === 'function') this._threadRevealReply(id);
            const el = (typeof this.findMessageElementAnywhere === 'function')
                ? this.findMessageElementAnywhere(id) : null;
            if (!el || !el.isConnected) return false;
            this._readerJumpTo(el);
            el.classList.add('message-scroll-flash');
            setTimeout(() => el.classList.remove('message-scroll-flash'), 1600);
            return true;
        },

        // Returns false when the key's shape isn't one we can route to.
        _switchToConversation(key) {
            if (key.startsWith('pm-')) {
                const pubkey = key.slice(3);
                if (!/^[0-9a-f]{64}$/i.test(pubkey)) return false;
                if (typeof this.openPM !== 'function') return false;
                this.openPM(this.resolveDisplayNym(pubkey, ''), pubkey);
                return true;
            }
            if (key.startsWith('group-')) {
                const groupId = key.slice(6);
                if (!groupId || typeof this.openGroup !== 'function') return false;
                this.openGroup(groupId);
                return true;
            }
            const name = key.startsWith('#') ? key.slice(1) : key;
            if (!name || typeof this.switchChannel !== 'function') return false;
            this.switchChannel(name, this.isValidGeohash(name) ? name : '');
            return true;
        },

        _scrollWhenRendered(id, attempts = 12) {
            requestAnimationFrame(() => {
                if (this._scrollToLoadedMessage(id)) return;
                if (attempts > 1) { this._scrollWhenRendered(id, attempts - 1); return; }
                if (typeof this.displaySystemMessage === 'function') {
                    this.displaySystemMessage('Referenced event is not available');
                }
            });
        },

        // Reference chips inside a card are deliberately not unfurled.
        _attachCardBody(cardEl, data) {
            const bodyEl = cardEl.querySelector('.nostr-card-body');
            if (!bodyEl || bodyEl.classList.contains('nostr-card-empty')) return;

            const text = (data.type === 'profile' ? data.about : data.content) || '';
            if (text.length > this._readMoreThreshold()) {
                const target = this._collapseWithReadMore(bodyEl);
                if (target) this._settleReadMore([target]);
            }

            const pubkey = data.pubkey || '';
            const isOwn = !!pubkey && pubkey === this.pubkey;
            bodyEl.dataset.imgAuthor = pubkey;
            if (typeof this._attachLinkPreviews === 'function') {
                this._attachLinkPreviews(cardEl, {
                    scope: bodyEl,
                    container: bodyEl,
                    flag: 'cardPreviewsAttached',
                    blur: () => this._blursImagesFrom(pubkey, isOwn),
                });
            }
            if (typeof this._attachMediaFallbacks === 'function') {
                this._attachMediaFallbacks(cardEl);
            }

            if (this._blursImagesFrom(pubkey, isOwn)) {
                bodyEl.querySelectorAll('img:not(.avatar-message)')
                    .forEach(img => img.classList.add('blurred'));
            }
        },

        copyNostrEventRef(text, btnEl) {
            if (!text) return;
            const done = (ok) => {
                if (!btnEl) return;
                const prev = btnEl.dataset.label || btnEl.textContent;
                btnEl.dataset.label = prev;
                btnEl.textContent = ok ? 'Copied' : 'Copy failed';
                setTimeout(() => { btnEl.textContent = btnEl.dataset.label || prev; }, 1500);
            };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false));
                return;
            }
            done(false);
        }

    });

})();
