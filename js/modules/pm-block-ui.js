(function () {
    const B = () => window.NymPmBlock;
    const NOTIFY_TYPES = ['pm', 'group', 'group-invite'];
    const HEX64 = /^[0-9a-f]{64}$/;

    Object.assign(NYM.prototype, {
        _pmBlockState() {
            const P = B();
            if (!P) return null;
            if (!this._pmbState) {
                let raw = null;
                try { raw = JSON.parse(localStorage.getItem(P.STORAGE_KEY) || 'null'); } catch (_) { raw = null; }
                this._pmbState = P.compile(P.fromStored(raw));
            }
            return this._pmbState;
        },

        _setGlobalPmBlocks(payload) {
            const P = B();
            if (!P) return false;
            const next = P.parse(payload);
            if (!next) return false;
            const prev = this._pmBlockState();
            const st = P.compile(next);
            if (prev && prev.key === st.key) return false;
            this._pmbState = st;
            try { localStorage.setItem(P.STORAGE_KEY, JSON.stringify({ d: st.d, t: st.t, p: st.p })); } catch (_) { }
            this._pmBlockPurge();
            return true;
        },

        _pmBlockExempt(pk, self, verified) {
            if (verified !== true || typeof pk !== 'string' || !HEX64.test(pk)) return false;
            const me = typeof self === 'string' && self ? self : this.pubkey;
            if (me && pk === me) return true;
            if (!self && typeof this.isBotAnonPubkey === 'function' && this.isBotAnonPubkey(pk)) return true;
            return typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pk);
        },

        _pmBlockKeepGroup(groupId, pk) {
            if (this.groupConversations && typeof this.groupConversations.has === 'function' && this.groupConversations.has(groupId)) return true;
            return typeof this._gtPendingJoinFrom === 'function' && !!this._gtPendingJoinFrom(groupId, pk);
        },

        _pmBlockedSender(rumor, self, verified, keepGroup) {
            const st = this._pmBlockState();
            if (!st || !st.keys.size) return false;
            return B().senderHit(st, rumor, {
                verified: verified === true,
                exempt: (pk) => this._pmBlockExempt(pk, self, true),
                keepGroup: typeof keepGroup === 'function' ? keepGroup : (g, pk) => this._pmBlockKeepGroup(g, pk)
            });
        },

        _pmBlockedHistoryAuthor(pk) {
            const st = this._pmBlockState();
            if (!st || !st.keys.size || typeof pk !== 'string') return false;
            return this._pmBlockedSender({ pubkey: pk, tags: [] }, undefined, true);
        },

        _pmBlockedRumor(rumor, self, verified, keepGroup) {
            const st = this._pmBlockState();
            if (!st || st.none) return false;
            if (this._pmBlockedSender(rumor, self, verified, keepGroup)) return true;
            if (st.empty) return false;
            return B().rumorHit(st, rumor, { verified: verified === true, exempt: (pk) => this._pmBlockExempt(pk, self, true) });
        },

        _pmBlockedText(pubkey, text, verified) {
            const st = this._pmBlockState();
            if (!st || st.empty || this._pmBlockExempt(pubkey, undefined, verified)) return false;
            return B().textHit(st, text);
        },

        _pmBlockedMessage(m) {
            if (!m || m.isOwn || m.system) return false;
            const st = this._pmBlockState();
            if (!st || st.none) return false;
            const verified = m.senderVerified !== false;
            if (st.keys.size && this._pmBlockedSender({ pubkey: m.pubkey, tags: [] }, undefined, verified)) return true;
            if (st.empty) return false;
            return this._pmBlockedText(m.pubkey, typeof m.content === 'string' ? m.content : '', verified);
        },

        _pmBlockPurge() {
            const st = this._pmBlockState();
            if (!st || st.none) return 0;
            let removed = 0;
            const gone = [];
            let unreadChanged = false;
            if (this.pmMessages) {
                for (const [key, list] of Array.from(this.pmMessages.entries())) {
                    if (!Array.isArray(list) || !list.length) continue;
                    const lastRead = (this.channelLastRead && this.channelLastRead.get(key)) || 0;
                    const kept = [];
                    let unreadGone = 0;
                    let peer = '';
                    let group = false;
                    for (const m of list) {
                        if (m && m.isGroup) group = true;
                        if (!peer && m && typeof m.conversationPubkey === 'string') peer = m.conversationPubkey;
                        if (this._pmBlockedMessage(m)) {
                            removed++;
                            if (m.id) gone.push(m.id);
                            if (m.nymMessageId) gone.push(m.nymMessageId);
                            if ((m.created_at || 0) > lastRead) unreadGone++;
                        } else {
                            kept.push(m);
                        }
                    }
                    if (kept.length === list.length) continue;
                    if (this.channelDOMCache) this.channelDOMCache.delete(key);
                    const stranger = !group && !!peer && !(typeof this.isFriend === 'function' && this.isFriend(peer));
                    if (!kept.length && stranger) {
                        this.pmMessages.delete(key);
                        if (typeof this._cacheDelete === 'function') this._cacheDelete('pms', key);
                        if (this.pmConversations) this.pmConversations.delete(peer);
                        if (this.unreadCounts && this.unreadCounts.has(key)) { this.unreadCounts.delete(key); unreadChanged = true; }
                        if (typeof document !== 'undefined') {
                            const row = document.querySelector('.pm-item[data-pubkey="' + peer + '"]');
                            if (row) row.remove();
                        }
                        if (this.inPMMode && this.currentPM === peer && typeof this.switchChannel === 'function') this.switchChannel('nymchat', 'nymchat');
                        continue;
                    }
                    this.pmMessages.set(key, kept);
                    if (typeof this.persistPMMessages === 'function') this.persistPMMessages(key);
                    if (unreadGone && this.unreadCounts && this.unreadCounts.get(key)) {
                        const n = Math.max(0, (this.unreadCounts.get(key) || 0) - unreadGone);
                        this.unreadCounts.set(key, n);
                        if (typeof this._renderUnreadBadge === 'function') this._renderUnreadBadge(key, n);
                        unreadChanged = true;
                    }
                }
            }
            if (unreadChanged && typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);
            if (gone.length && typeof document !== 'undefined') {
                for (const id of gone) {
                    const esc = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id;
                    document.querySelectorAll('.message[data-message-id="' + esc + '"]').forEach((el) => el.remove());
                }
            }
            this._pmBlockPurgeInvites();
            this._pmBlockPurgeNotifications(gone);
            return removed;
        },

        _pmBlockPurgeInvites() {
            if (typeof this._giState !== 'function' || typeof this._giPersist !== 'function') return;
            const st = this._giState();
            if (!st || !Array.isArray(st.items) || !st.items.length) return;
            const drop = st.items.filter((i) => i && i.rumor && (this._pmBlockedRumor(i.rumor) || this._pmBlockedSender(i.rumor, undefined, true)));
            if (!drop.length) return;
            this._giPersist(Object.assign({}, st, { items: st.items.filter((i) => !drop.includes(i)) }));
            for (const i of drop) if (typeof this._giForget === 'function') this._giForget(i.gid);
            if (typeof this._giChanged === 'function') this._giChanged();
        },

        _pmBlockPurgeNotifications(gone) {
            const list = this.notificationHistory;
            if (!Array.isArray(list) || !list.length) return;
            const goneIds = new Set(Array.isArray(gone) ? gone : []);
            const kept = list.filter((n) => {
                const info = n && n.channelInfo;
                if (!info || !NOTIFY_TYPES.includes(info.type)) return true;
                if (n.eventId && goneIds.has(n.eventId)) return false;
                const sender = n.senderPubkey || info.pubkey || '';
                if (this._pmBlockedSender({ pubkey: sender, tags: [] }, undefined, true)) return false;
                return !(this._pmBlockedText(sender, String(n.body || ''), true) || this._pmBlockedText(sender, String(n.title || ''), true));
            });
            if (kept.length === list.length) return;
            this.notificationHistory = kept;
            if (typeof this._saveNotificationHistory === 'function') this._saveNotificationHistory();
            if (typeof this._updateNotificationBadge === 'function') this._updateNotificationBadge();
            if (typeof this._refreshNotificationsModalIfOpen === 'function') this._refreshNotificationsModalIfOpen();
        }
    });
})();
