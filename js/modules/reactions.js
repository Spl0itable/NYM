// reactions.js - Reaction sending/removal, reactor lists, emoji picker

Object.assign(NYM.prototype, {

    _queueGroupReaction(groupId, messageId, emoji, action) {
        if (!this._groupReactionQueue) this._groupReactionQueue = new Map();
        if (!this._groupReactionQueue.has(groupId)) this._groupReactionQueue.set(groupId, []);
        const q = this._groupReactionQueue.get(groupId);
        const i = q.findIndex(e => e.e === messageId && e.c === emoji);
        if (i >= 0) q.splice(i, 1);
        q.push({ e: messageId, c: emoji, a: action });
        if (q.length > 64) q.shift();
        if (!this._groupReactionTimers) this._groupReactionTimers = new Map();
        if (this._groupReactionTimers.has(groupId)) return;
        this._groupReactionTimers.set(groupId, setTimeout(() => {
            this._groupReactionTimers.delete(groupId);
            this._flushGroupReactions(groupId).catch(() => { });
        }, this.GROUP_REACTION_BATCH_MS));
    },

    flushPendingGroupReactions() {
        if (!this._groupReactionQueue) return;
        for (const groupId of [...this._groupReactionQueue.keys()]) {
            const t = this._groupReactionTimers && this._groupReactionTimers.get(groupId);
            if (t) { clearTimeout(t); this._groupReactionTimers.delete(groupId); }
            this._flushGroupReactions(groupId).catch(() => { });
        }
    },

    async _flushGroupReactions(groupId) {
        const q = this._groupReactionQueue && this._groupReactionQueue.get(groupId);
        if (!q || !q.length) return;
        this._groupReactionQueue.set(groupId, []);
        const group = this.groupConversations.get(groupId);
        if (!group || !this._canSendGiftWraps()) return;
        const primary = q[q.length - 1];
        const rest = q.slice(0, -1);
        const tags = [['g', groupId], ['e', primary.e], ['k', '14']];
        if (primary.a === 'remove') tags.push(['action', 'remove']);
        for (const it of q) tags.push(...this.customEmojiTagsForContent(it.c));
        if (rest.length) tags.push(['batch', JSON.stringify(rest)]);
        const claim = typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null;
        const rumor = {
            kind: 7,
            created_at: Math.floor(Date.now() / 1000),
            tags,
            content: primary.c,
            pubkey: this.pubkey
        };
        await this._sendGiftWrapsAsync(group.members, rumor, null, groupId, { claim });
    },


    _playReactionBurst(anchorEl, emoji) {
        if (!anchorEl) return;
        const rect = anchorEl.getBoundingClientRect();
        if (!rect.width && !rect.height) return;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;

        const burst = document.createElement('div');
        burst.className = 'reaction-burst';
        burst.style.left = cx + 'px';
        burst.style.top = cy + 'px';
        burst.innerHTML = this.renderReactionEmoji(emoji);

        const sparks = document.createElement('div');
        sparks.className = 'reaction-burst-sparks';
        sparks.style.left = cx + 'px';
        sparks.style.top = cy + 'px';
        const sparkCount = 10;
        for (let i = 0; i < sparkCount; i++) {
            const s = document.createElement('span');
            s.className = 'reaction-spark';
            const angle = (i / sparkCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
            const dist = 22 + Math.random() * 22;
            s.style.setProperty('--dx', (Math.cos(angle) * dist).toFixed(1) + 'px');
            s.style.setProperty('--dy', (Math.sin(angle) * dist).toFixed(1) + 'px');
            s.style.animationDelay = (Math.random() * 40) + 'ms';
            sparks.appendChild(s);
        }

        document.body.appendChild(burst);
        document.body.appendChild(sparks);
        setTimeout(() => {
            if (burst.parentNode) burst.remove();
            if (sparks.parentNode) sparks.remove();
        }, 900);
    },

    _findReactionBadge(messageId, emoji) {
        const badges = document.querySelectorAll(`.reaction-badge[data-message-id="${CSS.escape(messageId)}"]`);
        for (let i = 0; i < badges.length; i++) {
            if (badges[i].dataset.emoji === emoji) return badges[i];
        }
        return null;
    },

    _burstOnBadge(messageId, emoji, fallbackEl) {
        const badge = this._findReactionBadge(messageId, emoji);
        this._playReactionBurst(badge || fallbackEl, emoji);
    },

    _playMessageDisintegration(messageEl) {
        if (!messageEl) return false;
        if (messageEl.dataset.disintegrating === '1') return true;

        const isBubble = document.body.classList.contains('chat-bubbles');
        const group = isBubble ? messageEl.closest('.message-group') : null;
        const stack = group ? group.querySelector(':scope > .message-group-stack') : null;
        const siblingCount = stack ? stack.querySelectorAll(':scope > .message').length : 1;
        const wrapper = (group && siblingCount <= 1) ? group : messageEl;

        const rect = wrapper.getBoundingClientRect();
        if (!rect.width || !rect.height) return false;
        messageEl.dataset.disintegrating = '1';

        const stage = document.createElement('div');
        stage.className = 'msg-disintegrate-stage';
        stage.style.left = rect.left + 'px';
        stage.style.top = rect.top + 'px';
        stage.style.width = rect.width + 'px';
        stage.style.height = rect.height + 'px';

        const aspect = rect.width / rect.height;
        const cols = Math.max(6, Math.min(12, Math.round(Math.sqrt(rect.width * rect.height) / 26)));
        const rows = Math.max(3, Math.min(10, Math.round(cols / Math.max(0.6, aspect))));

        const tileWPct = 100 / cols;
        const tileHPct = 100 / rows;

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const tile = wrapper.cloneNode(true);
                tile.removeAttribute('id');
                tile.removeAttribute('data-message-id');
                tile.querySelectorAll('[data-message-id]').forEach(n => n.removeAttribute('data-message-id'));
                tile.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
                tile.classList.add('msg-disintegrate-tile');
                tile.style.width = rect.width + 'px';
                tile.style.height = rect.height + 'px';

                const x1 = c * tileWPct;
                const y1 = r * tileHPct;
                const x2 = (c + 1) * tileWPct;
                const y2 = (r + 1) * tileHPct;
                tile.style.clipPath = `polygon(${x1}% ${y1}%, ${x2}% ${y1}%, ${x2}% ${y2}%, ${x1}% ${y2}%)`;

                const dx = (Math.random() - 0.35) * 130;
                const dy = -20 - Math.random() * 110;
                const rot = (Math.random() - 0.5) * 90;
                const sweep = (c / cols) * 280;
                const delay = sweep + Math.random() * 160;
                tile.style.setProperty('--dx', dx.toFixed(1) + 'px');
                tile.style.setProperty('--dy', dy.toFixed(1) + 'px');
                tile.style.setProperty('--rot', rot.toFixed(0) + 'deg');
                tile.style.animationDelay = delay + 'ms';

                stage.appendChild(tile);
            }
        }

        document.body.appendChild(stage);
        wrapper.classList.add('msg-disintegrate-hidden');
        if (messageEl !== wrapper) messageEl.classList.add('msg-disintegrate-hidden');

        setTimeout(() => {
            if (stage.parentNode) stage.remove();
            if (messageEl.parentNode) messageEl.remove();
            if (group && !group.querySelector(':scope > .message-group-stack > .message')) {
                if (group.parentNode) group.remove();
            }
        }, 1400);
        return true;
    },

    loadRecentEmojis() {
        let saved = null;
        try { saved = localStorage.getItem('nym_recent_emojis'); } catch (_) { saved = null; }
        if (!saved) return;
        let parsed = null;
        try { parsed = JSON.parse(saved); } catch (_) { parsed = null; }
        this.recentEmojis = this.sanitizeRecentEmojis(parsed);
        if (!Array.isArray(parsed) || parsed.length !== this.recentEmojis.length) {
            try { localStorage.setItem('nym_recent_emojis', JSON.stringify(this.recentEmojis)); } catch (_) { }
        }
    },

    saveRecentEmojis() {
        this.recentEmojis = this.sanitizeRecentEmojis(this.recentEmojis);
        try { localStorage.setItem('nym_recent_emojis', JSON.stringify(this.recentEmojis)); } catch (_) { }
        if (typeof this._debouncedNostrSettingsSave === 'function') {
            this._debouncedNostrSettingsSave(5000, { wanted: true });
        }
    },

    addToRecentEmojis(emoji, scope) {
        if (!this.isValidReactionEmoji(emoji)) return;
        if (scope && this._anonLaneRecentsQuiet(scope)) return;
        this.recentEmojis = (Array.isArray(this.recentEmojis) ? this.recentEmojis : []).filter(e => e !== emoji);
        this.recentEmojis.unshift(emoji);
        this.recentEmojis = this.recentEmojis.slice(0, 24);
        this._emojiRecentsDirty = true;
        this.saveRecentEmojis();
    },

    _anonLaneRecentsQuiet(scope) {
        try {
            const id = scope.messageId;
            if (id) {
                if (typeof this._anonLaneMsg === 'function' && this._anonLaneMsg(id)) return true;
                const el = document.querySelector(`[data-message-id="${id}"]`);
                return !!(el && typeof this._botAnonReactionLane === 'function' && this._botAnonReactionLane(el, id));
            }
            if (!scope.composer || this.currentGroup || !this.currentPM) return false;
            const pm = this.currentPM;
            if (typeof this.isVerifiedBot !== 'function' || !this.isVerifiedBot(pm)) return false;
            return !!((typeof this.botAnonSuppressSendTo === 'function' && this.botAnonSuppressSendTo(pm))
                || (typeof this._anonLaneTyping === 'function' && this._anonLaneTyping(pm)));
        } catch (_) {
            return true;
        }
    },

    _recentEmojisForPicker() {
        const isMobile = window.innerWidth <= 768;
        const limit = isMobile ? 20 : 24;
        return this.recentEmojis.filter(e => {
            if (typeof e !== 'string') return true;
            const m = e.match(/^:([a-zA-Z0-9_]+):$/);
            if (!m) return true;
            return this.customEmojis && this.customEmojis.has(m[1]) && !this.isCustomEmojiBlocked(m[1]);
        }).slice(0, limit);
    },

    // nymMessageId can be assigned after reactions were stored under the event ID; rekey so they don't vanish.
    _migrateReactionKey(oldId, newId) {
        if (!oldId || !newId || oldId === newId) return false;
        let changed = false;

        const old = this.reactions.get(oldId);
        if (old) {
            const target = this.reactions.get(newId);
            if (!target) {
                this.reactions.set(newId, old);
            } else {
                for (const [emoji, reactors] of old) {
                    if (!target.has(emoji)) target.set(emoji, new Map());
                    const merged = target.get(emoji);
                    for (const [pk, nym] of reactors) merged.set(pk, nym);
                }
            }
            this.reactions.delete(oldId);
            changed = true;
        }

        if (this.reactionLastAction) {
            const prefix = oldId + ':';
            for (const [k, v] of Array.from(this.reactionLastAction.entries())) {
                if (k.startsWith(prefix)) {
                    this.reactionLastAction.delete(k);
                    this.reactionLastAction.set(newId + k.slice(oldId.length), v);
                }
            }
        }

        if (changed && typeof this.persistReactions === 'function') {
            this.persistReactions(oldId);
            this.persistReactions(newId);
        }
        return changed;
    },

    handleReaction(event) {
        if (this._eventExpired(event)) return;
        if (event && this.blockedUsers && this.blockedUsers.has(event.pubkey)) return;
        if (!(typeof this._emojiSourceHidden === 'function' && this._emojiSourceHidden(event.pubkey, '', ''))) this.ingestEmojiTags(event.tags);
        const reactionContent = event.content;
        if (!this.isValidReactionEmoji(reactionContent)) return;
        const eTag = event.tags.find(t => t[0] === 'e');
        const kTag = event.tags.find(t => t[0] === 'k');
        const pTag = event.tags.find(t => t[0] === 'p');
        const actionTag = event.tags.find(t => t[0] === 'action');
        const isRemoval = actionTag && actionTag[1] === 'remove';

        if (!eTag) return;

        // 20000 = geohash channel, 23333 = named channel, 1059 = NIP-17 gift wraps, 14 = group rumor messages.
        if (kTag && !['20000', '23333', '1059', '14'].includes(kTag[1])) {
            return;
        }

        const messageId = eTag[1];

        // Without a k tag, require a known Nymchat target to skip reactions from other Nostr apps.
        if (!kTag) {
            const inDom = !!document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
            let inMessages = false;
            if (!inDom) {
                for (const msgs of this.messages.values()) {
                    if (msgs.some(m => m.id === messageId)) { inMessages = true; break; }
                }
            }
            let inPMs = false;
            if (!inDom && !inMessages) {
                for (const msgs of this.pmMessages.values()) {
                    if (msgs.some(m => m.id === messageId || m.nymMessageId === messageId)) { inPMs = true; break; }
                }
            }
            if (!inDom && !inMessages && !inPMs) return;
        }

        const reactorNym = this.getNymFromPubkey(event.pubkey);

        // Latest action wins; relays can deliver out of order on reload.
        const actionKey = `${messageId}:${reactionContent}:${event.pubkey}`;
        const lastAction = this.reactionLastAction.get(actionKey);
        const eventTs = event.created_at || 0;
        if (lastAction && lastAction.ts > eventTs) {
            return;
        }
        this.reactionLastAction.set(actionKey, { action: isRemoval ? 'remove' : 'add', ts: eventTs });
        this._bitchatRxYield(messageId, reactionContent, event.pubkey, event.id);

        if (this.reactionLastAction.size > 5000) {
            const entries = Array.from(this.reactionLastAction.entries());
            this.reactionLastAction = new Map(entries.slice(-4000));
        }

        if (isRemoval) {
            const messageReactions = this.reactions.get(messageId);
            if (messageReactions && messageReactions.has(reactionContent)) {
                messageReactions.get(reactionContent).delete(event.pubkey);
                if (messageReactions.get(reactionContent).size === 0) {
                    messageReactions.delete(reactionContent);
                }
                if (messageReactions.size === 0) {
                    this.reactions.delete(messageId);
                }
            }
            this.persistReactions(messageId);
            const reactionApplied = this.updateMessageReactions(messageId);
            if (!reactionApplied) {
                for (const [key, msgs] of this.messages.entries()) {
                    if (msgs.some(m => m.id === messageId)) {
                        this.channelDOMCache.delete(key);
                        break;
                    }
                }
                for (const [key, msgs] of this.pmMessages.entries()) {
                    if (msgs.some(m => m.id === messageId || m.nymMessageId === messageId)) {
                        this.channelDOMCache.delete(key);
                        break;
                    }
                }
            }
            return;
        }

        if (!this.reactions.has(messageId)) {
            this.reactions.set(messageId, new Map());
        }

        const messageReactions = this.reactions.get(messageId);
        if (!messageReactions.has(reactionContent)) {
            messageReactions.set(reactionContent, new Map());
        }

        const isNewReaction = !messageReactions.get(reactionContent).has(event.pubkey);
        messageReactions.get(reactionContent).set(event.pubkey, reactorNym);
        this.persistReactions(messageId);

        // Off-screen: invalidate the owning channel's cached DOM so it re-renders with the reaction.
        const reactionApplied = this.updateMessageReactions(messageId);
        if (!reactionApplied) {
            for (const [key, msgs] of this.messages.entries()) {
                if (msgs.some(m => m.id === messageId)) {
                    this.channelDOMCache.delete(key);
                    break;
                }
            }
            for (const [key, msgs] of this.pmMessages.entries()) {
                if (msgs.some(m => m.id === messageId || m.nymMessageId === messageId)) {
                    this.channelDOMCache.delete(key);
                    break;
                }
            }
        }

        if (reactionApplied && isNewReaction && event.pubkey !== this.pubkey) {
            const reactionAge = Date.now() - (event.created_at * 1000);
            if (reactionAge <= 10000) {
                this._burstOnBadge(messageId, reactionContent, null);
            }
        }

        const reactionBlocked = typeof this._emojiStringBlocked === 'function' && this._emojiStringBlocked(reactionContent);
        if (pTag && pTag[1] === this.pubkey && event.pubkey !== this.pubkey && !reactionBlocked) {
            const messageAge = Date.now() - (event.created_at * 1000);
            const isHistorical = messageAge > 10000;
            const channelInfo = {
                type: 'reaction',
                id: event.id,
                eventId: event.id,
                stableId: true,
                pubkey: event.pubkey,
                messageId: messageId
            };
            const msgEl = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
            if (!channelInfo.sourceType) {
                for (const [key, msgs] of this.messages.entries()) {
                    if (msgs.some(m => m.id === messageId)) {
                        channelInfo.sourceType = 'geohash';
                        const gh = key.startsWith('#') ? key.slice(1) : key;
                        channelInfo.sourceChannel = gh;
                        channelInfo.sourceGeohash = gh;
                        break;
                    }
                }
            }
            if (!channelInfo.sourceType) {
                for (const [key, msgs] of this.pmMessages.entries()) {
                    if (msgs.some(m => m.id === messageId || m.nymMessageId === messageId)) {
                        if (key.startsWith('group-')) {
                            channelInfo.sourceType = 'group';
                            channelInfo.sourceGroupId = key.slice(6);
                        } else if (key.startsWith('pm-')) {
                            channelInfo.sourceType = 'pm';
                            const parts = key.slice(3).split('-');
                            channelInfo.sourcePubkey = parts.find(p => p && p !== this.pubkey) || parts[0];
                        }
                        break;
                    }
                }
            }
            if (!channelInfo.sourceType) Object.assign(channelInfo, this._notifSourceFromTags(event.tags) || {});
            let msgPreview = '';
            if (msgEl) {
                const raw = msgEl.dataset.rawContent;
                if (raw) {
                    msgPreview = raw.split('\n').filter(l => !l.startsWith('>')).join(' ').trim();
                }
            }
            if (!msgPreview) {
                for (const msgs of this.messages.values()) {
                    const found = msgs.find(m => m.id === messageId);
                    if (found) {
                        msgPreview = found.content.split('\n').filter(l => !l.startsWith('>')).join(' ').trim();
                        break;
                    }
                }
            }
            if (!msgPreview) {
                for (const msgs of this.pmMessages.values()) {
                    const found = msgs.find(m => m.id === messageId || m.nymMessageId === messageId);
                    if (found) {
                        msgPreview = found.content.split('\n').filter(l => !l.startsWith('>')).join(' ').trim();
                        break;
                    }
                }
            }
            if (msgPreview && window.NymFormat && typeof window.NymFormat.stripForPreview === 'function') msgPreview = window.NymFormat.stripForPreview(msgPreview);
            if (msgPreview && msgPreview.length > 80) msgPreview = msgPreview.slice(0, 80) + '…';
            const body = msgPreview
                ? `reacted ${reactionContent} to: "${msgPreview}"`
                : `reacted ${reactionContent} to your message`;
            if (isHistorical) {
                this._addNotificationToHistory(reactorNym, body, channelInfo, event.created_at * 1000);
            } else {
                this.showNotification(reactorNym, body, channelInfo, event.created_at * 1000);
            }
        }
    },

    _notifSourceFromTags(tags, more) {
        const pick = (list) => (Array.isArray(list) ? list.find((t) => Array.isArray(t) && (t[0] === 'g' || t[0] === 'd') && typeof t[1] === 'string' && t[1]) : null);
        const tag = pick(tags) || pick(more);
        if (!tag) return null;
        const ch = typeof this.sanitizeChannelName === 'function' ? this.sanitizeChannelName(tag[1]) : String(tag[1]).toLowerCase();
        return ch ? { sourceType: 'geohash', sourceChannel: ch, sourceGeohash: ch } : null;
    },

    _ingestBitchatReaction(event, geohash, nym) {
        const BR = window.BitchatReact;
        const parsed = BR && BR.parse(event.content);
        if (!parsed || !geohash) return;
        if (event.tags.some((t) => Array.isArray(t) && t[0] === 'ms')) return;
        if (this._bitchatRxBlocked(event.pubkey)) return;
        if (!BR.isStrictReactionEmoji(parsed.emoji)) return;
        this._bitchatRxTake({ id: event.id, pubkey: event.pubkey, created_at: event.created_at, shortId: parsed.shortId, emoji: parsed.emoji, key: '#' + geohash, nym: nym || '' });
    },

    _bitchatRxBlocked(pubkey) {
        if (pubkey !== this.pubkey && this.blockedUsers && this.blockedUsers.has(pubkey)) return true;
        if (typeof this.isAutoMuted === 'function' && this.isAutoMuted(pubkey)) return true;
        return typeof this.passesAppVerifiedFilter === 'function' && !this.passesAppVerifiedFilter(pubkey);
    },

    _bitchatRxRowKey(key) {
        return typeof key === 'string' && key.length > 1 && key[0] === '#' && !this._bitchatBluetoothKey(key) && this.isValidGeohash(key.slice(1));
    },

    _bitchatRxFromRow(row) {
        const BR = window.BitchatReact;
        const parsed = BR && row && BR.parse(row.content);
        if (!parsed || !row.id || typeof row.pubkey !== 'string' || this._bitchatRxBlocked(row.pubkey)) return;
        if (!BR.isStrictReactionEmoji(parsed.emoji)) return;
        this._bitchatRxTake({ id: row.id, pubkey: row.pubkey, created_at: row.created_at || 0, shortId: parsed.shortId, emoji: parsed.emoji, key: row.key, nym: row.author || '', quiet: true });
    },

    _bitchatRxTake(rx) {
        if (!this._bitchatRxIds) this._bitchatRxIds = new Set();
        if (this._bitchatRxIds.has(rx.id)) return;
        if (!this._bitchatRxCap) this._bitchatRxCap = new Map();
        const capKey = rx.pubkey + '|' + rx.key + '|' + Math.floor((rx.created_at || 0) / 60);
        const used = this._bitchatRxCap.get(capKey) || 0;
        if (used >= 30) return;
        this._bitchatRxCap.set(capKey, used + 1);
        if (this._bitchatRxCap.size > 5000) this._bitchatRxCap = new Map(Array.from(this._bitchatRxCap).slice(-4000));
        this._bitchatRxIds.add(rx.id);
        if (this._bitchatRxIds.size > 20000) this._bitchatRxIds = new Set(Array.from(this._bitchatRxIds).slice(-15000));
        if (this._bitchatRxApply(rx)) return;
        if (!this._bitchatRxOrphans) this._bitchatRxOrphans = new Map();
        const list = this._bitchatRxOrphans.get(rx.key) || [];
        rx.at = Date.now();
        list.push(rx);
        if (list.length > 200) list.splice(0, list.length - 200);
        this._bitchatRxOrphans.set(rx.key, list);
    },

    _bitchatRxTarget(key, shortId) {
        const list = this._bitchatRxPmKey(key) ? this.pmMessages && this.pmMessages.get(key) : this.messages && this.messages.get(key);
        if (!Array.isArray(list)) return null;
        let best = null;
        for (const m of list) {
            if (!m || typeof m.id !== 'string' || !this._bitchatRxHit(m, key, shortId)) continue;
            const t = m.created_at || 0;
            const bt = best ? (best.created_at || 0) : -1;
            if (!best || t > bt || (t === bt && (m._seq || 0) > (best._seq || 0))) best = m;
        }
        return best;
    },

    _bitchatRxApply(rx) {
        const target = this._bitchatRxTarget(rx.key, rx.shortId);
        if (!target) return false;
        const rid = this._bitchatRxKeyOf(target);
        if (!this._bitchatRx) this._bitchatRx = new Map();
        let byEmoji = this._bitchatRx.get(rid);
        if (!byEmoji) { byEmoji = new Map(); this._bitchatRx.set(rid, byEmoji); }
        let byPk = byEmoji.get(rx.emoji);
        if (!byPk) { byPk = new Map(); byEmoji.set(rx.emoji, byPk); }
        let entry = byPk.get(rx.pubkey);
        if (!entry) { entry = { ids: new Set(), nym: '' }; byPk.set(rx.pubkey, entry); }
        if (rx.nym) entry.nym = rx.nym;
        if (entry.ids.has(rx.id)) return true;
        entry.ids.add(rx.id);
        if (typeof this.persistReactions === 'function') this.persistReactions(rid);
        if (!this.updateMessageReactions(rid) && this.channelDOMCache) this.channelDOMCache.delete(rx.key);
        if (!rx.quiet && entry.ids.size % 2 === 1) this._bitchatRxNotify(rx, target);
        return true;
    },

    _bitchatRxNotify(rx, target) {
        if (!target || !(target.isOwn || target.pubkey === this.pubkey) || rx.pubkey === this.pubkey) return;
        if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(rx.pubkey, rx.nym)) return;
        if (typeof this._emojiStringBlocked === 'function' && this._emojiStringBlocked(rx.emoji)) return;
        const pm = this._bitchatRxPmKey(rx.key);
        const gh = rx.key.slice(1);
        const source = pm
            ? { sourceType: 'pm', sourcePubkey: typeof this._pmPeerOfKey === 'function' ? this._pmPeerOfKey(rx.key) : rx.pubkey }
            : { sourceType: 'geohash', sourceChannel: gh, sourceGeohash: gh };
        const channelInfo = { type: 'reaction', id: rx.id, eventId: rx.id, stableId: true, pubkey: rx.pubkey, messageId: this._bitchatRxKeyOf(target), ...source };
        let preview = String(target.content || '').split('\n').filter((l) => !l.startsWith('>')).join(' ').trim();
        if (preview && window.NymFormat && typeof window.NymFormat.stripForPreview === 'function') preview = window.NymFormat.stripForPreview(preview);
        if (preview && preview.length > 80) preview = preview.slice(0, 80) + '…';
        const body = preview ? `reacted ${rx.emoji} to: "${preview}"` : `reacted ${rx.emoji} to your message`;
        const known = this.users && typeof this.users.has === 'function' && this.users.has(rx.pubkey);
        const reactorNym = (!known && rx.nym && typeof this.getPubkeySuffix === 'function') ? `${rx.nym}#${this.getPubkeySuffix(rx.pubkey)}` : this.getNymFromPubkey(rx.pubkey);
        const at = (rx.created_at || 0) * 1000;
        if (Date.now() - at > 10000) this._addNotificationToHistory(reactorNym, body, channelInfo, at);
        else this.showNotification(reactorNym, body, channelInfo, at);
    },

    _bitchatMirrorChannel(messageId) {
        if (typeof messageId !== 'string' || !/^[0-9a-f]{64}$/i.test(messageId) || !this.messages) return '';
        for (const [key, list] of this.messages) {
            if (!this._bitchatRxRowKey(key) || !Array.isArray(list)) continue;
            if (list.some((m) => m && m.id === messageId && !m.isPM)) return key.slice(1);
        }
        return '';
    },

    _bitchatSentKey() {
        return this.pubkey ? `nym_bitchat_react_sent_${this.pubkey}` : '';
    },

    _bitchatSentLoad() {
        const out = new Map();
        const key = this._bitchatSentKey();
        if (!key) return out;
        try {
            const rows = JSON.parse(localStorage.getItem(key) || '[]');
            const floor = Math.floor(Date.now() / 1000) - 86400;
            if (Array.isArray(rows)) for (const r of rows) if (Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'number' && r[1] >= floor) out.set(r[0], r[1]);
        } catch (_) { }
        return out;
    },

    _bitchatSentSave(map) {
        const key = this._bitchatSentKey();
        if (!key) return;
        try {
            const rows = Array.from(map.entries()).slice(-500);
            if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
            else localStorage.removeItem(key);
        } catch (_) { }
    },

    _bitchatMirrorAllowed(entry, nowMs) {
        let t = this._bitchatMirrorThrottle;
        if (!t || t.pk !== this.pubkey) t = this._bitchatMirrorThrottle = { pk: this.pubkey, perKey: new Map(), recent: [] };
        t.recent = t.recent.filter((at) => nowMs - at < 60000);
        const mine = (t.perKey.get(entry) || []).filter((at) => nowMs - at < 600000);
        if (mine.length) t.perKey.set(entry, mine); else t.perKey.delete(entry);
        return t.recent.length < 4 && mine.length < 2;
    },

    _bitchatMirrorNote(entry, nowMs) {
        const t = this._bitchatMirrorThrottle;
        if (!t) return;
        t.recent.push(nowMs);
        const mine = t.perKey.get(entry) || [];
        mine.push(nowMs);
        t.perKey.set(entry, mine);
        if (t.perKey.size > 500) t.perKey.delete(t.perKey.keys().next().value);
    },

    _bitchatMirrorQueueSend(messageId, emoji, removal) {
        const run = () => this._bitchatMirror(messageId, emoji, removal).catch(() => false);
        this._bitchatMirrorQueue = (this._bitchatMirrorQueue || Promise.resolve()).then(run, run);
        return this._bitchatMirrorQueue;
    },

    async _bitchatMirror(messageId, emoji, removal) {
        const BR = window.BitchatReact;
        if (!BR || !this.pubkey) return false;
        const e = emoji === '+' ? '\u2764\uFE0F' : emoji;
        if (!BR.isStrictReactionEmoji(e)) return false;
        const gh = this._bitchatMirrorChannel(messageId);
        if (!gh) return false;
        const claim = this._claimChannelKey();
        const entry = messageId + '|' + e;
        const sent = this._bitchatSentLoad();
        if (removal !== sent.has(entry)) return false;
        const nowMs = Date.now();
        if (!this._bitchatMirrorAllowed(entry, nowMs)) return false;
        const nowSec = Math.floor(nowMs / 1000);
        const createdAt = removal ? Math.max(nowSec, (sent.get(entry) || 0) + 1) : nowSec;
        if (typeof this.awaitAttestBadge === 'function') {
            try { await this.awaitAttestBadge(); } catch (_) { }
        }
        if (!this._claimHolds(claim)) return false;
        const ev = await this.publishMessage(BR.encode(messageId, e), gh, gh, null, null, { buildOnly: true, quiet: true, claim, createdAt, extraTags: [['expiration', String(createdAt + 86400)]] });
        if (!ev || !ev.sig) return false;
        this._bitchatMirrorNote(entry, nowMs);
        if (this.processedMessageEventIds) this.processedMessageEventIds.add(ev.id);
        this.sendToRelay(['EVENT', ev]);
        this.ensureGeoRelayDelivery(ev, gh);
        const fresh = this._bitchatSentLoad();
        if (removal) fresh.delete(entry); else fresh.set(entry, createdAt);
        this._bitchatSentSave(fresh);
        return true;
    },

    _bitchatRxRetry(key, message) {
        const list = this._bitchatRxOrphans && this._bitchatRxOrphans.get(key);
        if (!list || !message || typeof message.id !== 'string') return;
        const BR = window.BitchatReact;
        const now = Date.now();
        const keep = [];
        for (const rx of list) {
            if (now - rx.at > 15 * 60 * 1000) continue;
            if (this._bitchatRxHit(message, key, rx.shortId) && this._bitchatRxApply(rx)) continue;
            keep.push(rx);
        }
        if (keep.length) this._bitchatRxOrphans.set(key, keep);
        else this._bitchatRxOrphans.delete(key);
    },

    _bitchatRxPmKey(key) {
        return typeof key === 'string' && key.startsWith('pm-');
    },

    _bitchatRxIdsOf(m, key) {
        if (this._bitchatBluetoothKey(key)) return [m.id, m.nymMessageId, m.meshAlias];
        if (this._bitchatRxPmKey(key)) return [m.bitchatMessageId, m.nymMessageId, m.rumorId, m.bitchatMid, m.id];
        return [m.id];
    },

    _bitchatRxHit(m, key, shortId) {
        const BR = window.BitchatReact;
        if (!BR || !m) return false;
        for (const id of this._bitchatRxIdsOf(m, key)) {
            if (typeof id === 'string' && id && BR.matches(id, shortId)) return true;
        }
        return false;
    },

    _bitchatRxKeyOf(m) {
        return (m.isPM && m.nymMessageId) ? m.nymMessageId : m.id;
    },

    _bitchatBluetoothKey(key) {
        return !!(window.NymMeshChannel && window.NymMeshChannel.isBluetoothMeshChannel(key));
    },

    _bitchatMeshRow(messageId) {
        const list = this.messages && window.NymMeshChannel && this.messages.get('#' + window.NymMeshChannel.KEY);
        if (!Array.isArray(list)) return null;
        const row = list.find((m) => m && m.id === messageId);
        if (!row) return null;
        const stable = (typeof row.meshAlias === 'string' && row.meshAlias) ? row.meshAlias
            : ((typeof row.nymMessageId === 'string' && /^mesh-/.test(row.id)) ? row.nymMessageId : '');
        return { row, stableId: stable };
    },

    _bitchatTxKey(pk) {
        return pk ? `nym_bitchat_react_tx_${pk}` : '';
    },

    _bitchatTxLoad(pk) {
        if (!this._bitchatTxMem) this._bitchatTxMem = new Map();
        const cached = this._bitchatTxMem.get(pk);
        if (cached) return cached;
        const out = new Map();
        const key = this._bitchatTxKey(pk);
        if (!key) return out;
        try {
            const rows = JSON.parse(localStorage.getItem(key) || '[]');
            const floor = Math.floor(Date.now() / 1000) - 30 * 86400;
            if (Array.isArray(rows)) for (const r of rows) if (Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'number' && r[1] >= floor) out.set(r[0], r[1]);
        } catch (_) { }
        this._bitchatTxMem.set(pk, out);
        return out;
    },

    _bitchatTxNote(pk, entry, on) {
        const key = this._bitchatTxKey(pk);
        if (!key) return;
        const map = this._bitchatTxLoad(pk);
        map.delete(entry);
        if (on) map.set(entry, Math.floor(Date.now() / 1000));
        while (map.size > 500) map.delete(map.keys().next().value);
        try {
            if (map.size) localStorage.setItem(key, JSON.stringify(Array.from(map.entries())));
            else localStorage.removeItem(key);
        } catch (_) { }
    },

    async _bitchatMeshReactionSend(messageId, emoji, remove) {
        const BR = window.BitchatReact;
        const mesh = this._mesh;
        if (!BR || !mesh || !mesh.running) return null;
        const hit = this._bitchatMeshRow(messageId);
        if (!hit || !hit.stableId) return null;
        if (!BR.isStrictReactionEmoji(emoji)) return 'skip';
        const pk = this.pubkey;
        const entry = 'mesh|' + messageId + '|' + emoji;
        if (remove !== this._bitchatTxLoad(pk).has(entry)) {
            if (!remove) return 'skip';
            return hit.row.id.startsWith('mesh-') || hit.row.id.startsWith('_optim_mesh') ? 'skip' : null;
        }
        await mesh.sendPublicMessage(BR.encode(hit.stableId, emoji), null);
        if (this.pubkey === pk) this._bitchatTxNote(pk, entry, !remove);
        return 'sent';
    },

    _bitchatPmRow(messageId, peer) {
        const key = typeof this.getPMConversationKey === 'function' ? this.getPMConversationKey(peer) : null;
        const list = key && this.pmMessages ? this.pmMessages.get(key) : null;
        if (!Array.isArray(list)) return null;
        return list.find((m) => m && (m.nymMessageId === messageId || m.id === messageId)) || null;
    },

    _bitchatPmTargetId(row) {
        if (!row) return '';
        if (row.bitchatMessageId) return row.bitchatMessageId;
        if (row.isMesh && row.nymMessageId) return row.nymMessageId;
        if (row.bitchatMid) return row.bitchatMid;
        if (row.rumorId) return row.rumorId;
        return row.nymMessageId || row.id || '';
    },

    _bitchatPmMeshPeer(peer) {
        if (this.connected || typeof this.meshPmPeerId !== 'function') return null;
        return this.meshPmPeerId(peer) || null;
    },

    async _bitchatMeshDmReactionSend(row, peerID, emoji, remove) {
        const BR = window.BitchatReact;
        if (!BR || !row || !peerID || !this._mesh || !BR.isStrictReactionEmoji(emoji)) return false;
        const pk = this.pubkey;
        const entry = 'dm|' + this._bitchatRxKeyOf(row) + '|' + emoji;
        if (remove !== this._bitchatTxLoad(pk).has(entry)) return !remove;
        await this._mesh.sendPrivateMessage(peerID, BR.encode(this._bitchatPmTargetId(row), emoji));
        if (this.pubkey === pk) this._bitchatTxNote(pk, entry, !remove);
        return true;
    },

    _bitchatKnownPeer(peer, row) {
        if (!peer || (typeof this.pqLayeredKeyFor === 'function' && this.pqLayeredKeyFor(peer))) return false;
        if (typeof this.bitchatFormatSeenAt === 'function' && this.bitchatFormatSeenAt(peer) > 0) return true;
        if (!row || row.isOwn || row.isMesh) return false;
        if (typeof this.isKnownNymchatClient === 'function' && this.isKnownNymchatClient(peer)) return false;
        return !!(row.bitchatMessageId || row.bitchatMid);
    },

    async _bitchatNostrDmReactionSend(row, peer, emoji, remove, claim, me) {
        const BR = window.BitchatReact;
        if (!BR || !row || !peer || !me || !me.pubkey || this.pubkey !== me.pubkey) return;
        if (claim && typeof this._claimHolds === 'function' && !this._claimHolds(claim)) return;
        const entry = 'dm|' + this._bitchatRxKeyOf(row) + '|' + emoji;
        const has = this._bitchatTxLoad(me.pubkey).has(entry);
        if (remove !== has || !BR.isStrictReactionEmoji(emoji) || !this._bitchatKnownPeer(peer, row)) {
            if (remove && has) this._bitchatTxNote(me.pubkey, entry, false);
            return;
        }
        const content = BR.encode(this._bitchatPmTargetId(row), emoji);
        const now = Math.floor(Date.now() / 1000);
        if (me.sk) {
            const encoded = this.encodeBitchatMessage(content, peer);
            const rumor = { kind: 14, created_at: now, tags: [], content: encoded.content, pubkey: me.pubkey };
            const wrapped = await this.bitchatWrapEventAsync(rumor, me.sk, peer, null);
            if (!wrapped || this.pubkey !== me.pubkey) return;
            this.sendDMToRelays(['EVENT', wrapped]);
        } else {
            const rumor = { kind: 14, created_at: now, tags: [['p', peer]], content, pubkey: me.pubkey };
            if (!await this._sendGiftWrapsAsync([peer], rumor, null, null, claim ? { claim } : undefined)) return;
        }
        this._bitchatTxNote(me.pubkey, entry, !remove);
    },

    _bitchatRxOn(messageId, emoji, pubkey) {
        const byEmoji = this._bitchatRx && this._bitchatRx.get(messageId);
        const entry = byEmoji && byEmoji.get(emoji) && byEmoji.get(emoji).get(pubkey);
        return !!(entry && entry.ids.size % 2 === 1);
    },

    _bitchatRxYield(messageId, emoji, pubkey, mark) {
        const byEmoji = this._bitchatRx && this._bitchatRx.get(messageId);
        const entry = byEmoji && byEmoji.get(emoji) && byEmoji.get(emoji).get(pubkey);
        if (!entry || entry.ids.size % 2 === 0) return false;
        entry.ids.add('nip25:' + mark);
        return true;
    },

    _bitchatRxEntries(messageId) {
        const byEmoji = this._bitchatRx && this._bitchatRx.get(messageId);
        if (!byEmoji || !byEmoji.size) return null;
        const out = [];
        byEmoji.forEach((byPk, emoji) => {
            const rows = [];
            byPk.forEach((entry, pk) => { if (entry.ids.size) rows.push([pk, entry.nym || '', Array.from(entry.ids)]); });
            if (rows.length) out.push([emoji, rows]);
        });
        return out.length ? out : null;
    },

    _bitchatRxRestore(messageId, saved) {
        if (!messageId || !Array.isArray(saved)) return;
        const BR = window.BitchatReact;
        if (!this._bitchatRx) this._bitchatRx = new Map();
        if (!this._bitchatRxIds) this._bitchatRxIds = new Set();
        let byEmoji = this._bitchatRx.get(messageId);
        for (const pair of saved) {
            if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Array.isArray(pair[1]) || !(BR && BR.isStrictReactionEmoji(pair[0]))) continue;
            for (const row of pair[1]) {
                if (!Array.isArray(row) || typeof row[0] !== 'string' || !Array.isArray(row[2])) continue;
                if (!byEmoji) { byEmoji = new Map(); this._bitchatRx.set(messageId, byEmoji); }
                let byPk = byEmoji.get(pair[0]);
                if (!byPk) { byPk = new Map(); byEmoji.set(pair[0], byPk); }
                let entry = byPk.get(row[0]);
                if (!entry) { entry = { ids: new Set(), nym: typeof row[1] === 'string' ? row[1] : '' }; byPk.set(row[0], entry); }
                for (const id of row[2]) {
                    if (typeof id !== 'string') continue;
                    entry.ids.add(id);
                    this._bitchatRxIds.add(id);
                }
            }
        }
    },

    _reactionsUnion(messageId) {
        const a = this.reactions && this.reactions.get(messageId);
        const b = this._bitchatRx && this._bitchatRx.get(messageId);
        if (!b) return a;
        const out = new Map();
        if (a) a.forEach((reactors, emoji) => out.set(emoji, new Map(reactors)));
        b.forEach((byPk, emoji) => {
            byPk.forEach((entry, pk) => {
                if (entry.ids.size % 2 !== 1) return;
                if (pk !== this.pubkey && this.blockedUsers && this.blockedUsers.has(pk)) return;
                let reactors = out.get(emoji);
                if (!reactors) { reactors = new Map(); out.set(emoji, reactors); }
                if (!reactors.has(pk)) reactors.set(pk, entry.nym || this.getNymFromPubkey(pk));
            });
        });
        return out;
    },

    _visibleReactions(messageId) {
        const all = this._reactionsUnion(messageId);
        if (!all || typeof this.isPersonHidden !== 'function') return all;
        const out = new Map();
        all.forEach((reactors, emoji) => {
            if (typeof this._emojiStringBlocked === 'function' && this._emojiStringBlocked(emoji)) return;
            const kept = new Map();
            reactors.forEach((nym, pk) => { if (!this.isPersonHidden(pk, nym)) kept.set(pk, nym); });
            if (kept.size) out.set(emoji, kept);
        });
        return out;
    },

    _refreshVisibleReactions() {
        if (typeof document === 'undefined') return;
        const ids = new Set();
        document.querySelectorAll('.message[data-message-id] > .reactions-row').forEach((row) => {
            const id = row.parentElement && row.parentElement.dataset.messageId;
            if (id) ids.add(id);
        });
        for (const id of ids) {
            if ((this.reactions && this.reactions.has(id)) || (this._bitchatRx && this._bitchatRx.has(id))) this.updateMessageReactions(id);
            else if (typeof this.updateMessageZaps === 'function') this.updateMessageZaps(id);
        }
    },

    updateMessageReactions(messageId) {
        // A message can render more than once (main + thread view); `.message` excludes the hover `.reaction-btn`.
        const els = document.querySelectorAll(`.message[data-message-id="${messageId}"]`);
        if (!els.length) return false;
        let updated = false;
        els.forEach(el => { updated = this._updateMessageReactionsEl(messageId, el) || updated; });
        return updated;
    },

    _rowChangeAtBottom() {
        if (!this.settings || !this.settings.autoscroll || this.userScrolledUp) return false;
        if (this.virtualScroll && this.virtualScroll.suppressAutoScroll) return false;
        if (this._rowAtBottomMemo !== undefined) return this._rowAtBottomMemo;
        const container = document.getElementById('messagesScroller');
        const at = !!container && (container.scrollHeight - container.scrollTop <= container.clientHeight + 150);
        this._rowAtBottomMemo = at;
        queueMicrotask(() => { this._rowAtBottomMemo = undefined; });
        return at;
    },

    _updateMessageReactionsEl(messageId, messageEl) {
        if (!messageEl) return false;

        const wasAtBottom = this._rowChangeAtBottom();

        // Defensive: drop any reactions-row nested inside the hover buttons so it can't shadow the real row.
        messageEl.querySelectorAll('.msg-hover-buttons .reactions-row, .reaction-btn .reactions-row')
            .forEach(el => el.remove());

        const reactions = this._visibleReactions(messageId);
        if (!reactions || reactions.size === 0) {
            const reactionsRow = messageEl.querySelector(':scope > .reactions-row');
            if (reactionsRow) {
                if (this.reactorsModal && reactionsRow.contains(this.reactorsModal._anchor)) this.closeReactorsModal();
                reactionsRow.querySelectorAll('.reaction-badge, .add-reaction-btn').forEach(el => el.remove());
                if (reactionsRow.children.length === 0) {
                    reactionsRow.remove();
                }
            }
            this.updateMessageZaps(messageId);
            return true;
        }

        // The row is always a direct child of the message row.
        let reactionsRow = messageEl.querySelector(':scope > .reactions-row');
        let zapBadge = null;
        let addZapBtn = null;

        if (reactionsRow) {
            zapBadge = reactionsRow.querySelector('.zap-badge');
            if (zapBadge) {
                zapBadge = zapBadge.cloneNode(true);
            }
            addZapBtn = reactionsRow.querySelector('.add-zap-btn');
            if (addZapBtn) {
                addZapBtn = addZapBtn.cloneNode(true);
            }
        }

        if (!reactionsRow) {
            reactionsRow = document.createElement('div');
            reactionsRow.className = 'reactions-row';
            const threadIndicator = messageEl.querySelector(':scope > .thread-indicator-row');
            if (threadIndicator) messageEl.insertBefore(reactionsRow, threadIndicator);
            else messageEl.appendChild(reactionsRow);
        }

        const rebind = this.reactorsModal && reactionsRow.contains(this.reactorsModal._anchor) ? this.reactorsModal : null;
        reactionsRow.innerHTML = '';

        if (zapBadge) {
            reactionsRow.appendChild(zapBadge);
        }

        if (addZapBtn) {
            reactionsRow.appendChild(addZapBtn);
            const pubkey = messageEl.dataset.pubkey;
            addZapBtn.onclick = async (e) => {
                e.stopPropagation();
                await this.handleQuickZap(messageId, pubkey, messageEl);
            };
        }

        reactions.forEach((reactors, emoji) => {
            const badge = document.createElement('span');

            const hasReacted = this._reactedByMe(messageId, emoji, reactors);

            badge.className = hasReacted ? 'reaction-badge user-reacted' : 'reaction-badge';
            badge.dataset.emoji = emoji;
            badge.dataset.messageId = messageId;
            badge.setAttribute('role', 'button');
            badge.setAttribute('aria-pressed', hasReacted ? 'true' : 'false');
            badge.tabIndex = 0;
            badge.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                badge.click();
            });

            badge.innerHTML = `${this.renderReactionEmoji(emoji, false)} ${this.abbreviateNumber(reactors.size)}`;
            const tipLabel = this._reactionTipLabel(emoji);
            if (tipLabel) {
                badge.setAttribute('data-tip', '');
                badge.setAttribute('data-tip-raw', tipLabel);
            }
            this._hoverModalBind(badge, () => this.showReactorsModal(messageId, emoji, badge), 'reactorsModal', messageId + '\n' + emoji);

            let longPressTimer = null;
            let didLongPress = false;
            let touchActive = false;
            let suppressClickUntil = 0;

            const startLongPress = (e) => {
                if (e.type === 'mousedown' && touchActive) return;
                didLongPress = false;
                longPressTimer = setTimeout(() => {
                    didLongPress = true;
                    suppressClickUntil = Date.now() + 800;
                    window.nymHaptic && window.nymHaptic('selection');
                    this.showReactorsModal(messageId, emoji, badge);
                }, 500);
            };

            const cancelLongPress = (e) => {
                if (longPressTimer) {
                    clearTimeout(longPressTimer);
                    longPressTimer = null;
                }
                // Swallow the synthetic click after a long press so it doesn't toggle the reaction.
                if (didLongPress && e && e.cancelable) {
                    try { e.preventDefault(); } catch { }
                }
            };

            badge.addEventListener('mousedown', startLongPress);
            badge.addEventListener('touchstart', (e) => { touchActive = true; startLongPress(e); }, { passive: false });
            badge.addEventListener('mouseup', cancelLongPress);
            badge.addEventListener('mouseleave', cancelLongPress);
            badge.addEventListener('touchend', (e) => { cancelLongPress(e); setTimeout(() => { touchActive = false; }, 600); });
            badge.addEventListener('touchcancel', (e) => { cancelLongPress(e); touchActive = false; });
            badge.addEventListener('touchmove', cancelLongPress);

            badge.onclick = async (e) => {
                e.stopPropagation();
                if (didLongPress || Date.now() < suppressClickUntil) {
                    e.preventDefault();
                    return;
                }
                if (this.reactorsModal && this.reactorsModal._hover) this.closeReactorsModal();
                if (!hasReacted) {
                    await this.sendReaction(messageId, emoji);
                } else {
                    await this.removeReaction(messageId, emoji);
                }
            };

            reactionsRow.appendChild(badge);
        });

        const addBtn = document.createElement('span');
        addBtn.className = 'add-reaction-btn';
        addBtn.innerHTML = `
<svg viewBox="0 0 20 20" class="nm-react-1">
    <path fill-rule="evenodd" clip-rule="evenodd" d="M15.5 1a.75.75 0 0 1 .75.75v2h2a.75.75 0 0 1 0 1.5h-2v2a.75.75 0 0 1-1.5 0v-2h-2a.75.75 0 0 1 0-1.5h2v-2A.75.75 0 0 1 15.5 1m-13 10a6.5 6.5 0 0 1 7.166-6.466.75.75 0 0 0 .152-1.493 8 8 0 1 0 7.14 7.139.75.75 0 0 0-1.492.152A7 7 0 0 1 15.5 11a6.5 6.5 0 1 1-13 0m4.25-.5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5m4.5 0a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5M9 15c1.277 0 2.553-.724 3.06-2.173.148-.426-.209-.827-.66-.827H6.6c-.452 0-.808.4-.66.827C6.448 14.276 7.724 15 9 15"></path>
</svg>
`;
        addBtn.title = 'Add reaction';
        addBtn.setAttribute('role', 'button');
        addBtn.setAttribute('aria-label', typeof this.uiText === 'function' ? this.uiText('Add reaction') : 'Add reaction');
        addBtn.tabIndex = 0;
        addBtn.onclick = (e) => {
            e.stopPropagation();
            this.showEnhancedReactionPicker(messageId, addBtn);
        };
        addBtn.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            addBtn.click();
        });
        reactionsRow.appendChild(addBtn);

        if (rebind && this.reactorsModal === rebind) this._rebindReactorsModal(rebind, messageId, reactionsRow);

        if (wasAtBottom) {
            this._scheduleScrollToBottom();
        }
        return true;
    },

    _reactionTipLabel(emoji) {
        if (typeof emoji !== 'string' || !emoji) return '';
        if (/^:[a-zA-Z0-9_]+:$/.test(emoji)) return emoji;
        const names = this._getEmojiToNames()[emoji];
        return Array.isArray(names) && names.length ? names[0] : '';
    },

    _hoverModalBind(anchor, open, key, hold) {
        if (!anchor || anchor._hoverModalBound) return;
        anchor._hoverModalBound = true;
        let timer = 0;
        if (hold) {
            anchor.addEventListener('pointerdown', (e) => {
                if (e.pointerType === 'mouse') this._hoverModalHold = hold;
            });
        }
        anchor.addEventListener('pointerenter', (e) => {
            if (e.pointerType !== 'mouse') return;
            if (hold && this._hoverModalHold === hold) return;
            const cur = this[key];
            if (cur && cur._anchor === anchor) {
                clearTimeout(cur._hoverClose);
                return;
            }
            clearTimeout(timer);
            timer = setTimeout(() => {
                timer = 0;
                if (!anchor.isConnected || !anchor.matches(':hover')) return;
                open();
                const m = this[key];
                if (!m || m._anchor !== anchor) return;
                m._hover = true;
                m.addEventListener('pointerenter', () => clearTimeout(m._hoverClose));
                m.addEventListener('pointerleave', (ev) => {
                    if (ev.pointerType === 'mouse') this._hoverModalLeave(key, m);
                });
                if (window.NymTooltip && anchor.hasAttribute('data-tip')) window.NymTooltip.show(anchor);
            }, 400);
        });
        anchor.addEventListener('pointerleave', (e) => {
            if (e.pointerType !== 'mouse') return;
            if (hold && this._hoverModalHold === hold) this._hoverModalHold = null;
            clearTimeout(timer);
            timer = 0;
            const cur = this[key];
            if (cur && cur._anchor === anchor) this._hoverModalLeave(key, cur);
        });
    },

    _hoverModalLeave(key, m) {
        if (!m._hover) return;
        clearTimeout(m._hoverClose);
        m._hoverClose = setTimeout(() => {
            if (this[key] !== m || m.matches(':hover') || (m._anchor && m._anchor.matches(':hover'))) return;
            if (key === 'reactorsModal') this.closeReactorsModal();
            else this.closeReadersModal();
        }, 300);
    },

    _anchoredTrack(m, close) {
        if (!m || !m._anchor) return;
        const r = m._anchor.getBoundingClientRect();
        m._anchorAt = { top: r.top, left: r.left };
        m._anchorClose = close;
        const host = document.getElementById('messagesContainer');
        if (m._anchorRO || !host || !host.contains(m._anchor) || typeof ResizeObserver !== 'function') return;
        const ro = new ResizeObserver(() => {
            if (!m.isConnected) { ro.disconnect(); return; }
            if (!this._anchoredFollow(m) && m._anchorClose) m._anchorClose();
        });
        m._anchorRO = ro;
        ro.observe(host);
    },

    _anchoredFollow(m) {
        const a = m && m._anchor;
        if (!a || !a.isConnected || !m._anchorAt) return false;
        const r = a.getBoundingClientRect();
        const dx = r.left - m._anchorAt.left;
        const dy = r.top - m._anchorAt.top;
        if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) return true;
        if (!r.width || !r.height) return false;
        const sc = a.closest('#messagesScroller');
        const box = sc ? sc.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        if (r.bottom <= Math.max(0, box.top) || r.top >= Math.min(window.innerHeight, box.bottom)) return false;
        if (typeof m._place === 'function') {
            m._place();
        } else {
            const s = m.style;
            if (s.top) s.top = (parseFloat(s.top) + dy) + 'px';
            if (s.bottom) s.bottom = (parseFloat(s.bottom) - dy) + 'px';
            if (s.left) s.left = (parseFloat(s.left) + dx) + 'px';
            if (s.right) s.right = (parseFloat(s.right) - dx) + 'px';
            m._anchorAt = { top: r.top, left: r.left };
        }
        const b = m.getBoundingClientRect();
        return b.top >= 0 && b.bottom <= window.innerHeight;
    },

    _fillReactorsModal(modal, messageId, emoji) {
        const reactions = this._visibleReactions(messageId);
        const reactors = reactions && reactions.get(emoji);
        if (!reactors || reactors.size === 0) return null;

        const MAX_ROWS = 50;
        const entries = Array.from(reactors.entries());
        const shown = entries.slice(0, MAX_ROWS);
        const userItems = shown.map(([pubkey, nym]) => {
            const isYou = pubkey === this.pubkey;
            const baseNym = this.resolveDisplayNym(pubkey, nym);
            const suffix = this.getPubkeySuffix(pubkey);
            const safePk = this._safePubkey(pubkey);
            return `<div class="reactors-modal-user" data-pubkey="${pubkey}">
                <img src="${this.escapeHtml(this.getAvatarUrl(pubkey))}" class="readers-modal-avatar" data-avatar-pubkey="${safePk}" decoding="async" loading="lazy">
                <span class="reactors-modal-nym">${window.NymSuffix.sqHtml(baseNym, suffix)}</span>
                ${isYou ? '<span class="reactors-modal-you">you</span>' : ''}
            </div>`;
        }).join('');
        const overflow = entries.length - shown.length;
        const overflowItem = overflow > 0
            ? `<div class="reactors-modal-more">+${overflow} more</div>`
            : '';

        modal.innerHTML = `
            <div class="reactors-modal-header"><span class="reactors-modal-emoji">${this.renderReactionEmoji(emoji)}</span> <span class="reactors-modal-count">${reactors.size}</span></div>
            <div class="reactors-modal-list">${userItems}${overflowItem}</div>
        `;

        modal.querySelectorAll('.reactors-modal-user').forEach((el, i) => {
            el.addEventListener('click', (e) => {
                const [pubkey, nym] = shown[i];
                this.closeReactorsModal();
                const baseNym = this.resolveDisplayNym(pubkey, nym);
                const suffix = this.getPubkeySuffix(pubkey);
                this.showContextMenu(e, `${baseNym}#${suffix}`, pubkey, null, null, false);
            });
        });
        return shown;
    },

    _placeReactorsModal(modal) {
        const badge = modal._anchor;
        const list = modal.querySelector('.reactors-modal-list');
        const keep = list ? list.scrollTop : 0;
        modal.style.top = '';
        modal.style.bottom = '';
        modal.style.maxHeight = '';

        const rect = badge.getBoundingClientRect();
        const modalRect = modal.getBoundingClientRect();
        const spaceAbove = rect.top;
        const spaceBelow = window.innerHeight - rect.bottom;

        let left = rect.left;
        if (left + modalRect.width > window.innerWidth - 10) {
            left = window.innerWidth - modalRect.width - 10;
        }
        if (left < 10) left = 10;
        modal.style.left = left + 'px';

        if (spaceAbove > modalRect.height + 10) {
            modal.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
        } else if (spaceBelow > modalRect.height + 10 || spaceBelow >= spaceAbove) {
            modal.style.top = (rect.bottom + 6) + 'px';
            if (spaceBelow <= modalRect.height + 10) modal.style.maxHeight = Math.max(96, spaceBelow - 16) + 'px';
        } else {
            modal.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
            modal.style.maxHeight = Math.max(96, spaceAbove - 16) + 'px';
        }
        if (list) list.scrollTop = keep;
        modal._anchorAt = { top: rect.top, left: rect.left };
    },

    _rebindReactorsModal(modal, messageId, row) {
        const emoji = modal._emoji;
        const badge = Array.from(row.querySelectorAll('.reaction-badge')).find((b) => b.dataset.emoji === emoji);
        const list = modal.querySelector('.reactors-modal-list');
        const keep = list ? list.scrollTop : 0;
        const shown = badge ? this._fillReactorsModal(modal, messageId, emoji) : null;
        if (!shown) {
            this.closeReactorsModal();
            return;
        }
        modal._anchor = badge;
        const next = modal.querySelector('.reactors-modal-list');
        if (next) next.scrollTop = keep;
        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(modal, shown.map(([pk]) => pk));
        }
        if (!this._anchoredFollow(modal)) this.closeReactorsModal();
    },

    showReactorsModal(messageId, emoji, badge) {
        const cur = this.reactorsModal;
        if (cur && cur._hover && cur._anchor === badge) {
            cur._hover = false;
            clearTimeout(cur._hoverClose);
            return;
        }
        this.closeReactorsModal();

        const modal = document.createElement('div');
        modal.className = 'reactors-modal';
        const shown = this._fillReactorsModal(modal, messageId, emoji);
        if (!shown) return;

        modal._anchor = badge;
        modal._emoji = emoji;
        modal._place = () => this._placeReactorsModal(modal);
        document.body.appendChild(modal);
        this.reactorsModal = modal;

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(modal, shown.map(([pk]) => pk));
        }

        this._placeReactorsModal(modal);
        this._anchoredTrack(modal, () => { if (this.reactorsModal === modal) this.closeReactorsModal(); });
    },

    closeReactorsModal() {
        if (this.reactorsModal) {
            clearTimeout(this.reactorsModal._hoverClose);
            if (this.reactorsModal._anchorRO) this.reactorsModal._anchorRO.disconnect();
            this.reactorsModal.remove();
            this.reactorsModal = null;
        }
    },

    showReactionPicker(messageId, button) {
        if (this.enhancedEmojiModal && this.activeReactionPickerButton === button) {
            this.closeEnhancedEmojiModal();
            this.activeReactionPickerButton = null;
            return;
        }

        this.activeReactionPickerButton = button;

        this.showEnhancedReactionPicker(messageId, button);
    },

    // The modal DOM is ~7k nodes, so it's built once, detached on close, and rebuilt only on data changes.
    _ensureEnhancedEmojiModal() {
        let modal = this._cachedEmojiModal;
        if (modal && !this._emojiPickerDirty && (this._emojiRecentsDirty || modal._recentsKey !== this._recentEmojisForPicker().join('\n'))) {
            this._refreshEmojiModalRecents(modal);
            this._emojiRecentsDirty = false;
        }
        if (modal && !this._emojiPickerDirty) {
            this._resetEmojiSearch(modal);
            return modal;
        }
        if (!modal) {
            modal = document.createElement('div');
            modal.className = 'enhanced-emoji-modal active';
            this._bindEmojiModalEvents(modal);
            this._cachedEmojiModal = modal;
        }
        modal.innerHTML = `
<div class="emoji-modal-header">
    <input type="text" class="emoji-search-input" placeholder="Search emoji..." id="emojiSearchInput">
    <button class="modal-close emoji-modal-close" data-action="closeEnhancedEmojiModal" aria-label="Close">&#x2715;</button>
</div>
${this._emojiSectionsHtml()}`;
        modal._recentsKey = this._recentEmojisForPicker().join('\n');
        this._indexEmojiSearch(modal, '.emoji-option', '.emoji-section');
        this._emojiPickerDirty = false;
        this._emojiRecentsDirty = false;
        return modal;
    },

    _refreshEmojiModalRecents(modal) {
        const recents = this._recentEmojisForPicker();
        modal._recentsKey = recents.join('\n');
        const section = modal.querySelector('.emoji-section[data-category="recent"]');
        if (!section) {
            if (recents.length > 0) this._emojiPickerDirty = true;
            return;
        }
        const grid = section.querySelector('.emoji-grid');
        if (!grid) return;
        const emojiToNames = this._getEmojiToNames();
        grid.innerHTML = recents.map(e => this.emojiOptionHtml(e, emojiToNames)).join('');
        this._reindexEmojiSection(modal, section);
    },

    _bindEmojiModalEvents(modal) {
        modal.addEventListener('click', async (e) => {
            if (e.target.closest('[data-action]')) return;
            const btn = e.target.closest('.emoji-option');
            if (!btn) return;
            e.stopPropagation();
            const emoji = btn.dataset.emoji;
            if (this._activePickerMode === 'input') {
                this.insertEmoji(emoji);
                this.closeEnhancedEmojiModal();
                return;
            }
            this.addToRecentEmojis(emoji, { messageId: this._activePickerMessageId });
            const onSelect = this._activePickerOnSelect;
            const messageId = this._activePickerMessageId;
            if (typeof onSelect === 'function') {
                onSelect(emoji);
            } else {
                await this.sendReaction(messageId, emoji);
            }
            this.closeEnhancedEmojiModal();
        });
        modal.addEventListener('input', (e) => {
            if (!e.target.classList.contains('emoji-search-input')) return;
            const value = e.target.value;
            if (modal._searchTimer) clearTimeout(modal._searchTimer);
            modal._searchTimer = setTimeout(() => {
                modal._searchTimer = null;
                this._applyEmojiSearch(modal, value);
            }, 80);
        });
    },

    _indexEmojiSearch(root, btnSel, sectionSel) {
        const sections = [];
        root.querySelectorAll(sectionSel).forEach(sec => {
            sections.push({ el: sec, items: this._indexEmojiSectionItems(sec, btnSel) });
        });
        root._emojiSearch = { sections, btnSel, active: false };
    },

    _indexEmojiSectionItems(sec, btnSel) {
        const items = [];
        sec.querySelectorAll(btnSel).forEach(btn => {
            items.push({ el: btn, text: btn.textContent, names: (btn.dataset.names || '').toLowerCase() });
        });
        return items;
    },

    _reindexEmojiSection(root, sec) {
        const idx = root._emojiSearch;
        if (!idx) return;
        const entry = idx.sections.find(s => s.el === sec);
        if (entry) entry.items = this._indexEmojiSectionItems(sec, idx.btnSel);
    },

    _applyEmojiSearch(root, value) {
        const idx = root._emojiSearch;
        if (!idx) return;
        const search = (value || '').toLowerCase();
        if (!search && !idx.active) return;
        for (const sec of idx.sections) {
            let visible = 0;
            for (const item of sec.items) {
                const show = !search || item.text.includes(search) || item.names.includes(search);
                item.el.classList.toggle('emoji-hidden', !show);
                if (show) visible++;
            }
            sec.el.classList.toggle('emoji-hidden', visible === 0);
        }
        idx.active = !!search;
    },

    _resetEmojiSearch(root) {
        const input = root.querySelector('.emoji-search-input, .emoji-picker-search-input');
        if (input && input.value) input.value = '';
        this._applyEmojiSearch(root, '');
    },

    showEnhancedReactionPicker(messageId, button, onSelect) {
        if (this.enhancedEmojiModal && this.activeReactionPickerButton === button) {
            this.closeEnhancedEmojiModal();
            return;
        }

        this.closeEnhancedEmojiModal();

        this.activeReactionPickerButton = button;
        this._activePickerOnSelect = onSelect || null;
        this._activePickerMessageId = messageId || null;
        this._activePickerMode = 'reaction';

        const modal = this._ensureEnhancedEmojiModal();

        const rect = button.getBoundingClientRect();
        const sheet = this._pickerSheetNarrow();
        let css = '';
        if (!sheet) {
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            const vertical = (spaceBelow > 450 || spaceBelow > spaceAbove)
                ? `top:${rect.bottom + 10}px;bottom:auto;`
                : `bottom:${window.innerHeight - rect.top + 10}px;top:auto;`;
            const horizontal = (rect.left > window.innerWidth * 0.5)
                ? `right:${Math.min(window.innerWidth - rect.right, 10)}px;left:auto;`
                : `left:${Math.max(rect.left, 10)}px;right:auto;`;
            css = `position:fixed;${vertical}${horizontal}max-height:400px;z-index:10010;`;
        }
        modal.style.cssText = css;
        if (sheet) this._pickerSheetMount(modal, 'reaction');
        else document.body.appendChild(modal);
        modal.scrollTop = 0;
        this.enhancedEmojiModal = modal;
        const held = messageId && typeof this._rowHold === 'function' ? this._pickerHoldRow(messageId, button) : null;
        if (held) this._rowHold(held, 'picker', () => this.enhancedEmojiModal === modal && modal.isConnected && modal.classList.contains('active'));
    },

    _pickerHoldRow(messageId, button) {
        const own = button && button.closest ? button.closest('.message[data-message-id]') : null;
        if (own) return own;
        const h = this._rowHeld;
        return h && h.id === messageId ? this._rowHoldRow(h) : null;
    },

    toggleEmojiPicker() {
        if (this.enhancedEmojiModal) {
            this.closeEnhancedEmojiModal();
            return;
        }

        const button = typeof this._composerEmojiButton === 'function' ? this._composerEmojiButton() : document.getElementById('emojiInputBtn');
        if (button) {
            this.showEnhancedEmojiPickerForInput(button);
        }
    },

    _pickerSheetNarrow() {
        return !!window.nymSheets && (window.matchMedia ? window.matchMedia('(max-width: 1024px)').matches : window.innerWidth <= 1024);
    },

    _pickerSheetMount(el, mode) {
        let wrap = document.getElementById('pickerSheetModal');
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.className = 'modal picker-sheet-modal';
            wrap.id = 'pickerSheetModal';
            wrap.setAttribute('data-sheet', '');
            wrap.setAttribute('data-sheet-guard', 'none');
            wrap.setAttribute('role', 'dialog');
            wrap.innerHTML = '<div class="modal-content picker-sheet">'
                + '<button type="button" class="picker-sheet-close" data-sheet-close tabindex="-1" aria-hidden="true" hidden></button>'
                + '</div>';
            wrap.querySelector('.picker-sheet-close').onclick = (e) => {
                e.stopPropagation();
                this.closeEnhancedEmojiModal();
                this.closeGifPicker();
            };
        }
        wrap.setAttribute('aria-label', this.uiText(mode === 'reaction' ? 'Add reaction' : 'Emoji and GIFs'));
        if (!wrap.isConnected || !wrap._sheet) document.body.appendChild(wrap);
        el.classList.add('in-sheet');
        const head = el.querySelector('.emoji-modal-header, .gif-modal-header');
        if (head) head.setAttribute('data-sheet-handle', '');
        wrap.querySelector('.picker-sheet').appendChild(el);
        wrap.classList.add('active');
        const tabs = el.querySelector('.picker-tabs');
        el.style.setProperty('--picker-tabs-h', (tabs ? tabs.offsetHeight : 0) + 'px');
    },

    _pickerSheetUnmount(el) {
        const wrap = document.getElementById('pickerSheetModal');
        if (el) el.classList.remove('in-sheet');
        if (!wrap || !wrap.classList.contains('active')) return;
        if (el && el.id === 'gifPicker' && wrap.contains(el)) document.body.appendChild(el);
        wrap.classList.remove('active');
    },

    showEnhancedEmojiPickerForInput(button) {
        this.closeEnhancedEmojiModal();

        this.activeReactionPickerButton = button;
        this._activePickerMode = 'input';

        const modal = this._ensureEnhancedEmojiModal();

        const rect = button.getBoundingClientRect();
        const sheet = this._pickerSheetNarrow();
        let css = '';
        if (sheet) {
            css = '';
        } else if (button.id === 'formatEmojiBtn') {
            const bottom = (window.innerHeight - rect.top + 10);
            css = `position:fixed;bottom:${bottom}px;left:${Math.max(10, Math.round(rect.left))}px;right:auto;`;
        } else {
            const bottom = (window.innerHeight - rect.top + 10);
            const right = Math.min(window.innerWidth - rect.right + 50, 10);
            css = `position:fixed;bottom:${bottom}px;right:${right}px;`;
        }
        modal.style.cssText = css;
        if (typeof this._composerPickerTabs === 'function') this._composerPickerTabs(modal, 'emoji');

        if (sheet) this._pickerSheetMount(modal, 'input');
        else document.body.appendChild(modal);
        modal.scrollTop = 0;
        this.enhancedEmojiModal = modal;
        if (typeof this._composerPickerOpened === 'function') this._composerPickerOpened(modal, 'emoji');
    },

    closeEnhancedEmojiModal(opts) {
        const wasOpen = !!this.enhancedEmojiModal;
        if (this.enhancedEmojiModal) {
            this.enhancedEmojiModal.querySelectorAll('.picker-tabs').forEach(el => el.remove());
            this.enhancedEmojiModal.remove();
            this._pickerSheetUnmount(this.enhancedEmojiModal);
            this.enhancedEmojiModal = null;
        }
        this.activeReactionPickerButton = null;
        this._activePickerOnSelect = null;
        this._activePickerMessageId = null;
        this._activePickerMode = null;
        if (wasOpen && typeof this._rowRelease === 'function') this._rowRelease('picker');
        if (wasOpen && typeof this._composerPickerClosed === 'function') this._composerPickerClosed('emoji');
        if (wasOpen && !(opts && opts.keepFocus) && typeof this._focusMessageInput === 'function') this._focusMessageInput();
    },

    _checkReactionRateLimit(messageId, emoji) {
        const key = `${messageId}:${emoji}`;
        const now = Date.now();
        const windowMs = 30000; // 30 second window
        const maxToggles = 3; // max 3 toggles (react/unreact) per window

        let tracker = this.reactionToggleTracker.get(key);
        if (!tracker) {
            tracker = { timestamps: [], cooldownUntil: 0 };
            this.reactionToggleTracker.set(key, tracker);
        }

        if (now < tracker.cooldownUntil) {
            const remaining = Math.ceil((tracker.cooldownUntil - now) / 1000);
            this.displaySystemMessage(this.uiText(`Slow down! You can react again in {remaining}s`, { remaining }));
            return false;
        }

        tracker.timestamps = tracker.timestamps.filter(ts => now - ts < windowMs);

        if (tracker.timestamps.length >= maxToggles) {
            tracker.cooldownUntil = now + 60000; // 1 minute cooldown
            this.displaySystemMessage('Too many reaction toggles. Try again in 60s');
            return false;
        }

        tracker.timestamps.push(now);
        return true;
    },

    _reactedByMe(messageId, emoji, reactors) {
        return !!(reactors && reactors.has(this.pubkey)) || this._bitchatRxOn(messageId, emoji, this.pubkey);
    },

    _pmPeerForElement(el) {
        if (typeof this._threadCtxForElement !== 'function') return this.currentPM || null;
        const ctx = this._threadCtxForElement(el);
        return ctx && ctx.type === 'pm' ? ctx.pubkey || null : null;
    },

    async sendReaction(messageId, emoji) {
        if (typeof this._emojiStringBlocked === 'function' && this._emojiStringBlocked(emoji)) return;
        let reactedAs = this.pubkey;
        try {
            if (!this._checkReactionRateLimit(messageId, emoji)) return;

            const messageEl = document.querySelector(`[data-message-id="${messageId}"]`);
            if (!messageEl) return;

            const targetPubkey = messageEl.dataset.pubkey;
            if (!targetPubkey) return;
            const lane = typeof this._botAnonReactionLane === 'function' ? this._botAnonReactionLane(messageEl, messageId) : null;
            if (lane === 'anon' && !this.botAnonIdentity()) {
                this.displaySystemMessage(this.uiText('Reactions are off on this anonymous Nymbot message: its anonymous key is gone, and a reaction from your nym would link the two.'));
                return;
            }
            const groupId = messageEl.dataset.groupId;
            const isPM = !groupId && (messageEl.dataset.isPM === '1' || messageEl.classList.contains('pm'));
            const peer = isPM && !lane ? this._pmPeerForElement(messageEl) : null;
            if (!lane && (isPM || groupId) && !(this._canSendGiftWraps() && (groupId ? this.groupConversations.get(groupId) : peer))) return;

            if (!this.reactions.has(messageId)) {
                this.reactions.set(messageId, new Map());
            }
            const messageReactions = this.reactions.get(messageId);
            if (!messageReactions.has(emoji)) {
                messageReactions.set(emoji, new Map());
            }

            if (this._reactedByMe(messageId, emoji, messageReactions.get(emoji))) {
                return;
            }

            window.nymHaptic && window.nymHaptic('light');

            let originalKind = '20000';
            if (messageEl.classList.contains('pm') || messageEl.dataset.isPM === '1') {
                originalKind = '1059';
            } else if (this.currentGeohash && !this.isValidGeohash(this.currentGeohash)) {
                originalKind = '23333';
            }
            const createdAt = Math.floor(Date.now() / 1000);
            const expires = !groupId && this._isChannelKind(originalKind);

            const claim = (typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null);
            const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
            reactedAs = me.pubkey;
            messageReactions.get(emoji).set(me.pubkey, me.nym);
            this.persistReactions(messageId);

            this.updateMessageReactions(messageId);

            this._burstOnBadge(messageId, emoji, messageEl);

            if (!lane) this.recordOwnActivity();

            if (!isPM && !groupId && !lane && await this._bitchatMeshReactionSend(messageId, emoji, false)) {
                this.addToRecentEmojis(emoji);
                return;
            }

            const reactionTags = [
                ['e', messageId],
                ['p', targetPubkey],
                ['k', originalKind],
                ...this.customEmojiTagsForContent(emoji)
            ];
            const reactionGeohash = (originalKind === '20000' && this.currentGeohash) ? this.currentGeohash : '';
            if (reactionGeohash) {
                reactionTags.push(['g', reactionGeohash]);
            } else if (originalKind === '23333' && this.currentChannel) {
                // Carry the named-channel id so the D1 archive can key the reaction.
                reactionTags.push(['d', this.currentChannel]);
            }

            if (expires) reactionTags.push(this._channelExpiryTag(createdAt));

            const event = {
                kind: 7,
                created_at: createdAt,
                tags: reactionTags,
                content: emoji,
                pubkey: me.pubkey
            };

            if (groupId && this._canSendGiftWraps()) {
                const group = this.groupConversations.get(groupId);
                if (group) {
                    this._queueGroupReaction(groupId, messageId, emoji, 'add');
                    this.addToRecentEmojis(emoji);
                    return;
                }
            }

            if (isPM && (lane || peer)) {
                if (lane) {
                    if (lane === 'anon') await this._botAnonSendReaction(messageId, targetPubkey, emoji, false);
                    return;
                }
                const pmRow = this._bitchatPmRow(messageId, peer);
                const meshPeer = this._bitchatPmMeshPeer(peer);
                if (meshPeer && pmRow && await this._bitchatMeshDmReactionSend(pmRow, meshPeer, emoji, false)) {
                    this.addToRecentEmojis(emoji);
                    return;
                }
                const now = Math.floor(Date.now() / 1000);
                const reactionRumor = {
                    kind: 7,
                    created_at: now,
                    tags: [['e', messageId], ['p', targetPubkey], ['k', '1059'],
                        ...this.customEmojiTagsForContent(emoji)],
                    content: emoji,
                    pubkey: me.pubkey
                };
                await this._sendGiftWrapsAsync([me.pubkey, peer], reactionRumor, null, null, { claim });
                this.addToRecentEmojis(emoji);
                try { await this._bitchatNostrDmReactionSend(pmRow, peer, emoji, false, claim, me); } catch (_) { }
                return;
            }

            if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(this.currentGeohash || this.currentChannel)) {
                messageReactions.get(emoji).delete(reactedAs);
                this.updateMessageReactions(messageId);
                return;
            }

            const signedEvent = await this.signEvent(event);

            if (signedEvent) {
                this.sendToRelay(["EVENT", signedEvent]);
                if (reactionGeohash) {
                    this.ensureGeoRelayDelivery(signedEvent, reactionGeohash);
                }
                this.addToRecentEmojis(emoji);
                if (!lane) this._bitchatMirrorQueueSend(messageId, emoji, false);
            } else {
                messageReactions.get(emoji).delete(reactedAs);
                this.updateMessageReactions(messageId);
                this.displaySystemMessage('Failed to sign reaction');
            }
        } catch (error) {
            const messageReactions = this.reactions.get(messageId);
            if (messageReactions && messageReactions.has(emoji)) {
                messageReactions.get(emoji).delete(reactedAs);
                this.updateMessageReactions(messageId);
            }
        }
    },

    async removeReaction(messageId, emoji) {
        const reactor = this.pubkey;
        const reactorNym = this.nym;
        const me = { sk: this.privkey, pubkey: this.pubkey };
        const claim = typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null;
        try {
            if (!this._checkReactionRateLimit(messageId, emoji)) return;

            const messageEl = document.querySelector(`[data-message-id="${messageId}"]`);
            if (!messageEl) return;

            const targetPubkey = messageEl.dataset.pubkey;
            if (!targetPubkey) return;
            const lane = typeof this._botAnonReactionLane === 'function' ? this._botAnonReactionLane(messageEl, messageId) : null;
            if (lane === 'anon' && !this.botAnonIdentity()) {
                this.displaySystemMessage(this.uiText('Reactions are off on this anonymous Nymbot message: its anonymous key is gone, and a reaction from your nym would link the two.'));
                return;
            }
            const groupId = messageEl.dataset.groupId;
            const isPM = !groupId && (messageEl.dataset.isPM === '1' || messageEl.classList.contains('pm'));
            const peer = isPM && !lane ? this._pmPeerForElement(messageEl) : null;
            if (!lane && (isPM || groupId) && !(this._canSendGiftWraps() && (groupId ? this.groupConversations.get(groupId) : peer))) return;

            const messageReactions = this.reactions.get(messageId);
            if (!messageReactions || !messageReactions.has(emoji)) return;
            if (!lane && !messageReactions.get(emoji).has(reactor)) return;
            messageReactions.get(emoji).delete(reactor);
            if (messageReactions.get(emoji).size === 0) {
                messageReactions.delete(emoji);
            }
            if (messageReactions.size === 0) {
                this.reactions.delete(messageId);
            }
            this.persistReactions(messageId);

            this.updateMessageReactions(messageId);

            if (!lane) this.recordOwnActivity();

            if (!isPM && !groupId && !lane && await this._bitchatMeshReactionSend(messageId, emoji, true)) return;

            let originalKind = '20000';
            if (messageEl.classList.contains('pm') || messageEl.dataset.isPM === '1') {
                originalKind = '1059';
            } else if (this.currentGeohash && !this.isValidGeohash(this.currentGeohash)) {
                originalKind = '23333';
            }

            const removeTags = [
                ['e', messageId],
                ['p', targetPubkey],
                ['k', originalKind],
                ['action', 'remove'],
                ...this.customEmojiTagsForContent(emoji)
            ];
            const removeGeohash = (originalKind === '20000' && this.currentGeohash) ? this.currentGeohash : '';
            if (removeGeohash) {
                removeTags.push(['g', removeGeohash]);
            } else if (originalKind === '23333' && this.currentChannel) {
                removeTags.push(['d', this.currentChannel]);
            }

            const createdAt = Math.floor(Date.now() / 1000);
            if (!groupId && this._isChannelKind(originalKind)) removeTags.push(this._channelExpiryTag(createdAt));

            const event = {
                kind: 7,
                created_at: createdAt,
                tags: removeTags,
                content: emoji,
                pubkey: reactor
            };

            if (groupId && this._canSendGiftWraps()) {
                const group = this.groupConversations.get(groupId);
                if (group) {
                    this._queueGroupReaction(groupId, messageId, emoji, 'remove');
                    return;
                }
            }

            if (isPM && (lane || peer)) {
                if (lane) {
                    if (lane === 'anon') await this._botAnonSendReaction(messageId, targetPubkey, emoji, true);
                    return;
                }
                const pmRow = this._bitchatPmRow(messageId, peer);
                const meshPeer = this._bitchatPmMeshPeer(peer);
                if (meshPeer && pmRow && await this._bitchatMeshDmReactionSend(pmRow, meshPeer, emoji, true)) return;
                const now = Math.floor(Date.now() / 1000);
                const reactionRumor = {
                    kind: 7,
                    created_at: now,
                    tags: [['e', messageId], ['p', targetPubkey], ['k', '1059'], ['action', 'remove'],
                        ...this.customEmojiTagsForContent(emoji)],
                    content: emoji,
                    pubkey: reactor
                };
                await this._sendGiftWrapsAsync([reactor, peer], reactionRumor, null, null);
                try { await this._bitchatNostrDmReactionSend(pmRow, peer, emoji, true, claim, me); } catch (_) { }
                return;
            }

            if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(this.currentGeohash || this.currentChannel)) return;

            const signedEvent = await this.signEvent(event);

            if (signedEvent) {
                this.sendToRelay(["EVENT", signedEvent]);
                if (removeGeohash) {
                    this.ensureGeoRelayDelivery(signedEvent, removeGeohash);
                }
                if (!lane) this._bitchatMirrorQueueSend(messageId, emoji, true);
            } else {
                if (!this.reactions.has(messageId)) this.reactions.set(messageId, new Map());
                const mr = this.reactions.get(messageId);
                if (!mr.has(emoji)) mr.set(emoji, new Map());
                mr.get(emoji).set(reactor, reactorNym);
                this.persistReactions(messageId);
                this.updateMessageReactions(messageId);
                this.displaySystemMessage('Failed to sign reaction removal');
            }
        } catch (error) {
            if (!this.reactions.has(messageId)) this.reactions.set(messageId, new Map());
            const mr = this.reactions.get(messageId);
            if (!mr.has(emoji)) mr.set(emoji, new Map());
            mr.get(emoji).set(reactor, reactorNym);
            this.updateMessageReactions(messageId);
        }
    },

    _safeTopInset() {
        let el = this._safeTopProbe;
        if (!el || !el.isConnected) {
            el = document.createElement('div');
            el.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top, 0px)';
            document.body.appendChild(el);
            this._safeTopProbe = el;
        }
        return parseFloat(getComputedStyle(el).paddingTop) || 0;
    },

    _fitEmojiPicker(picker) {
        if (!picker.classList.contains('active')) {
            if (picker.style.maxHeight) picker.style.maxHeight = '';
            return;
        }
        const anchor = picker.offsetParent || picker.parentElement;
        if (!anchor) return;
        const vv = window.visualViewport;
        const top = vv ? vv.offsetTop : 0;
        const gap = parseFloat(getComputedStyle(picker).marginBottom) || 0;
        const room = anchor.getBoundingClientRect().top - gap - top - this._safeTopInset() - 8;
        const want = Math.max(120, Math.min(400, Math.floor(room))) + 'px';
        if (picker.style.maxHeight !== want) picker.style.maxHeight = want;
    },

    setupEmojiPicker() {
        const picker = document.getElementById('emojiPicker');
        if (!picker) return;

        picker.innerHTML = `<div class="emoji-picker-search">
            <input type="text" class="emoji-picker-search-input" placeholder="Search emoji..." id="emojiPickerSearch">
        </div>` + this._emojiSectionsHtml({
            sectionClass: 'emoji-picker-section',
            titleClass: 'emoji-picker-section-title',
            gridClass: 'emoji-picker-grid',
            btnClass: 'emoji-btn'
        });

        this._indexEmojiSearch(picker, '.emoji-btn', '.emoji-picker-section');

        if (!picker._fitBound) {
            picker._fitBound = true;
            const fit = () => this._fitEmojiPicker(picker);
            new MutationObserver(fit).observe(picker, { attributes: true, attributeFilter: ['class'] });
            if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);
            window.addEventListener('resize', fit);
        }

        if (!picker._emojiBound) {
            picker._emojiBound = true;
            picker.addEventListener('click', (e) => {
                if (e.target.closest('[data-action]')) return;
                const btn = e.target.closest('.emoji-btn');
                if (btn) this.insertEmoji(btn.dataset.emoji || btn.textContent);
            });
            picker.addEventListener('input', (e) => {
                if (!e.target.classList.contains('emoji-picker-search-input')) return;
                const value = e.target.value;
                if (picker._searchTimer) clearTimeout(picker._searchTimer);
                picker._searchTimer = setTimeout(() => {
                    picker._searchTimer = null;
                    this._applyEmojiSearch(picker, value);
                }, 80);
            });
        }
    },

    insertEmoji(emoji) {
        const input = document.getElementById('messageInput');
        const start = input.selectionStart;
        const end = input.selectionEnd;
        const text = input.value;

        input.value = text.substring(0, start) + emoji + text.substring(end);
        input.selectionStart = input.selectionEnd = start + emoji.length;
        input.focus();

        this.addToRecentEmojis(emoji, { composer: true });
    },

});
