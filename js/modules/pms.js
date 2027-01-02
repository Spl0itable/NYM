// pms.js - Private messages: send, open, conversation list, gift wrap DMs, new-PM modal, retry queue

const NYMBOT_TURN_IN = 3000;
const NYMBOT_TURN_OUT = 700;

Object.assign(NYM.prototype, {

    _pmHeaderAvatarHtml(pubkey, avatarSrc, safePk, ring) {
        const dotStatus = this._pmHeaderDotStatus(pubkey);
        const isHidden = dotStatus === 'hidden';
        return `<span class="user-avatar-wrap pm-header-avatar${isHidden ? ' no-status' : ''}"><img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${ring || ''}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy"><span class="user-status-dot status-${isHidden ? 'offline' : dotStatus}"></span></span>`;
    },

    refreshPMHeaderStatus() {
        if (!this.inPMMode || !this.currentPM) return;
        const channelEl = document.getElementById('currentChannel');
        if (!channelEl) return;
        const dot = channelEl.querySelector('.pm-header-avatar .user-status-dot');
        if (dot) {
            const dotStatus = this._pmHeaderDotStatus(this.currentPM);
            const isHidden = dotStatus === 'hidden';
            const wrap = dot.parentElement;
            if (wrap) wrap.classList.toggle('no-status', isHidden);
            dot.className = `user-status-dot status-${isHidden ? 'offline' : dotStatus}`;
        }
        const seenEl = channelEl.querySelector('.pm-last-seen .loc-country');
        if (seenEl) {
            seenEl.textContent = this._pmLastSeenText(this.currentPM);
        }
    },

    _pmPeerActivityMs(pubkey) {
        const key = typeof this.getPMConversationKey === 'function' ? this.getPMConversationKey(pubkey) : null;
        const list = key && this.pmMessages ? this.pmMessages.get(key) : null;
        let newest = 0;
        if (Array.isArray(list)) {
            for (const m of list) {
                if (!m || m.isOwn || m.pubkey !== pubkey) continue;
                const ms = (m.created_at || 0) * 1000;
                if (ms > newest) newest = ms;
            }
        }
        return newest;
    },

    _pmSeenView(pubkey) {
        const status = (typeof this.getEffectiveUserStatus === 'function')
            ? this.getEffectiveUserStatus(pubkey) : 'offline';
        const user = this.users.get(pubkey);
        const input = {
            nowMs: Date.now(),
            bot: this.isVerifiedBot(pubkey),
            hidden: status === 'hidden',
            away: status === 'away',
            seenMs: [user ? (user.lastSeen || 0) : 0, this._pmPeerActivityMs(pubkey)]
        };
        return { status, view: self.NymLastSeen.view(input) };
    },

    _pmHeaderDotStatus(pubkey) {
        const { status, view } = this._pmSeenView(pubkey);
        if (view.state === 'bot') return status === 'hidden' ? 'hidden' : status;
        if (view.state === 'hidden') return 'hidden';
        if (view.state === 'away') return 'away';
        return view.state === 'active' ? 'online' : 'offline';
    },

    _pmLastSeenText(pubkey) {
        const { view } = this._pmSeenView(pubkey);
        if (view.state === 'bot') return 'Always at your service';
        if (view.state === 'hidden') return '';
        if (view.state === 'active') return 'Active now';
        if (view.state === 'away') return 'Away';
        if (view.state === 'seen' && typeof this._formatRelativeTime === 'function') {
            return `Last seen ${this._formatRelativeTime(view.atMs)}`;
        }
        return 'Last seen unknown';
    },

    _pmLastSeenHtml(pubkey) {
        return `<div class="channel-location pm-last-seen"><span class="loc-country">${this.escapeHtml(this._pmLastSeenText(pubkey))}</span></div>`;
    },

    _ensurePMHeaderTimer() {
        if (typeof this._setManagedInterval !== 'function') return;
        this._setManagedInterval('pm-header-status', () => {
            if (this.inPMMode && this.currentPM) this.refreshPMHeaderStatus();
        }, 30000);
    },

    _updateDeliveryStatusEl(messageId, receiptType, retryId) {
        const msgEl = this.findMessageElementAnywhere(messageId);
        if (!msgEl) return;
        let statusEl = msgEl.querySelector('.delivery-status');
        if (!statusEl) {
            statusEl = document.createElement('span');
            msgEl.appendChild(statusEl);
        }
        if (receiptType === 'failed') {
            statusEl.className = 'delivery-status failed nm-pointer';
            statusEl.title = this.uiText('Failed to send - click to retry');
            statusEl.dataset.retryEventId = retryId || messageId;
            statusEl.textContent = '!';
            return;
        }
        delete statusEl.dataset.retryEventId;
        statusEl.className = `delivery-status ${receiptType}`;
        statusEl.title = receiptType === 'sending' ? this.uiText('Sending') : receiptType.charAt(0).toUpperCase() + receiptType.slice(1);
        statusEl.innerHTML = this.deliveryTicksHtml(receiptType);
    },

    _pmSendingBubble(o) {
        const conversationKey = this.getPMConversationKey(o.to);
        if (!this.pmMessages.has(conversationKey)) this.pmMessages.set(conversationKey, []);
        const list = this.pmMessages.get(conversationKey);
        const msg = {
            id: 'sending-' + o.nymMessageId,
            author: o.me.nym,
            pubkey: o.me.pubkey,
            content: o.content,
            created_at: o.now,
            _ms: o.nowMs,
            _seq: ++this._msgSeq,
            timestamp: new Date(o.now * 1000),
            isOwn: true,
            isPM: true,
            conversationKey,
            conversationPubkey: o.to,
            eventKind: 1059,
            nymMessageId: o.nymMessageId,
            threadRoot: o.threadRoot || undefined,
            expiresAt: o.expirationTs || undefined,
            senderVerified: true,
            isFileOffer: !!o.fileOffer,
            fileOffer: o.fileOffer,
            deliveryStatus: 'sending'
        };
        list.push(msg);
        list.sort((a, b) => this._compareMessages(a, b));
        if (this._msgIndex) this._msgIndex.delete(list);
        if (this.inPMMode && this.currentPM === o.to) {
            this.displayMessage(msg);
            this._scheduleScrollToBottom();
        }
        return msg;
    },

    _pmRumorId(rumor) {
        if (!rumor || typeof rumor !== 'object') return undefined;
        if (typeof rumor.id === 'string' && rumor.id.length === 64) return rumor.id;
        try { return window.NostrTools.getEventHash(rumor); } catch (_) { return undefined; }
    },

    _pmBitchatMid(rumor) {
        const tag = rumor && Array.isArray(rumor.tags)
            ? rumor.tags.find((t) => Array.isArray(t) && t[0] === 'bitchat-mid' && typeof t[1] === 'string' && t[1])
            : null;
        return tag ? tag[1] : undefined;
    },

    _pmSendingAdopt(list, early, entry) {
        if (early && list.includes(early)) {
            Object.assign(early, entry);
            if (this._msgIndex) this._msgIndex.delete(list);
            return early;
        }
        list.push(entry);
        return entry;
    },

    _pmSendingArm(msg, wraps, all) {
        if (!msg || msg.deliveryStatus !== 'sending' || !msg.nymMessageId) return;
        if (!(this._pmSendWraps instanceof Map)) this._pmSendWraps = new Map();
        if (!(this._pmSendKept instanceof Map)) this._pmSendKept = new Map();
        if (!(this._pmSendTimers instanceof Map)) this._pmSendTimers = new Map();
        const valid = (w) => Array.isArray(w) && w[1] && w[1].id;
        const list = (wraps || []).filter(valid);
        const resend = Array.isArray(all) && all.length ? all.filter(valid) : list;
        for (const w of list) this._pmSendWraps.set(w[1].id, msg);
        this._pmSendKept.delete(msg.nymMessageId);
        this._pmSendKept.set(msg.nymMessageId, { ok: list, all: resend });
        while (this._pmSendWraps.size > 600) this._pmSendWraps.delete(this._pmSendWraps.keys().next().value);
        while (this._pmSendKept.size > 200) this._pmSendKept.delete(this._pmSendKept.keys().next().value);
        this._pmSendingTimer(msg);
    },

    _pmSendingTimer(msg) {
        const key = msg.nymMessageId;
        clearTimeout(this._pmSendTimers.get(key));
        this._pmSendTimers.set(key, setTimeout(() => {
            this._pmSendTimers.delete(key);
            if (msg.deliveryStatus !== 'sending') return;
            if (typeof this._anyRelayOpen === 'function' && !this._anyRelayOpen()) {
                this._pmSendingTimer(msg);
                return;
            }
            this._pmSendSettle(msg, 'failed');
        }, this.pmSendOkMs || 15000));
    },

    _pmWrapAccepted(eventId) {
        const msg = this._pmSendWraps instanceof Map ? this._pmSendWraps.get(eventId) : null;
        if (!msg) return;
        for (const [id, m] of this._pmSendWraps) if (m === msg) this._pmSendWraps.delete(id);
        if (msg.deliveryStatus === 'sending' || msg.deliveryStatus === 'failed') this._pmSendSettle(msg, 'sent');
    },

    _pmSendSettle(msg, status) {
        if (this._pmSendTimers instanceof Map && msg.nymMessageId) {
            clearTimeout(this._pmSendTimers.get(msg.nymMessageId));
            this._pmSendTimers.delete(msg.nymMessageId);
        }
        msg.deliveryStatus = status;
        this._updateDeliveryStatusEl(msg.nymMessageId || msg.id, status, msg.id);
        if (msg.conversationKey && /^[0-9a-f]{64}$/i.test(String(msg.id || ''))) this.persistPMMessages(msg.conversationKey);
    },

    deliveryTicksHtml(type) {
        if (type === 'sending') {
            return '<svg class="delivery-ticks" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
        }
        const d = type === 'read'
            ? 'M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zM.41 13.41L6 19l1.41-1.41L1.83 12 .41 13.41z'
            : 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z';
        return `<svg class="delivery-ticks" viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
    },

    // Keyed by uppercased nym/bitchat message id, keeping the highest status per id.
    _bufferEarlyReceipt(receiptId, receiptType, senderPubkey) {
        if (!this._earlyReceipts) this._earlyReceipts = new Map();
        const order = { sent: 0, delivered: 1, read: 2 };
        const cur = this._earlyReceipts.get(receiptId);
        if (!cur || (order[receiptType] || 0) > (order[cur.receiptType] || 0)) {
            this._earlyReceipts.set(receiptId, { receiptType, senderPubkey, at: Date.now() });
        }
        if (this._earlyReceipts.size > 1000) {
            const keys = [...this._earlyReceipts.keys()].slice(0, 500);
            for (const k of keys) this._earlyReceipts.delete(k);
        }
    },

    _applyEarlyReceipt(msg, convKey) {
        if (!this._earlyReceipts || !this._earlyReceipts.size || !msg || !msg.isOwn) return;
        const order = { sent: 0, delivered: 1, read: 2 };
        for (const rawId of [msg.nymMessageId, msg.bitchatMessageId]) {
            if (!rawId) continue;
            const id = rawId.toUpperCase();
            const entry = this._earlyReceipts.get(id);
            if (!entry) continue;
            if (rawId !== msg.nymMessageId && convKey && entry.senderPubkey && this.getPMConversationKey(entry.senderPubkey) !== convKey) continue;
            this._earlyReceipts.delete(id);
            if ((order[entry.receiptType] || 0) < (order[msg.deliveryStatus] || 0)) continue;
            msg.deliveryStatus = entry.receiptType;
            this.pendingDMs.delete(msg.id);
            if (msg.isGroup && msg.nymMessageId && entry.receiptType === 'read') {
                if (!this.groupMessageReaders.has(msg.nymMessageId)) {
                    this.groupMessageReaders.set(msg.nymMessageId, new Map());
                }
                this.groupMessageReaders.get(msg.nymMessageId).set(entry.senderPubkey, this.resolveDisplayNym(entry.senderPubkey, ''));
            } else {
                this._updateDeliveryStatusEl(msg.nymMessageId || msg.id, entry.receiptType);
            }
            this.persistPMMessages(convKey);
        }
    },

    trackPendingDM(eventId, wrappedEvents, recipientPubkey, conversationKey) {
        this.pendingDMs.set(eventId, {
            wrappedEvents, // Array of ['EVENT', wrapped] messages to re-send
            recipientPubkey,
            conversationKey,
            attempts: 0,
            lastAttempt: Date.now(),
            maxAttempts: this.dmRetryMaxAttempts
        });

        if (!this.dmRetryInterval) {
            this.dmRetryInterval = setInterval(() => this.retryPendingDMs(), this.dmRetryCheckMs);
        }
    },

    retryPendingDMs() {
        if (this.pendingDMs.size === 0) {
            if (this.dmRetryInterval) {
                clearInterval(this.dmRetryInterval);
                this.dmRetryInterval = null;
            }
            return;
        }

        const now = Date.now();

        for (const [eventId, pending] of this.pendingDMs) {
            const msgs = this.pmMessages.get(pending.conversationKey);
            if (msgs) {
                const msg = msgs.find(m => m.id === eventId);
                if (msg && msg.deliveryStatus !== 'sent' && msg.deliveryStatus !== 'sending' && msg.deliveryStatus !== 'failed') {
                    this.pendingDMs.delete(eventId);
                    continue;
                }
            }

            if (now - pending.lastAttempt < this.dmRetryCheckMs) continue;

            // Stay 'sent' after max re-sends: a missing receipt means the recipient is offline, not a failure.
            if (pending.attempts >= pending.maxAttempts) {
                this.pendingDMs.delete(eventId);
                continue;
            }

            pending.attempts++;
            pending.lastAttempt = now;

            for (const wrappedMsg of pending.wrappedEvents) {
                this.sendDMToRelays(wrappedMsg);
            }
        }
    },

    manualRetryDM(eventId) {
        if (typeof this._channelRetryFailed === 'function' && this._channelRetryFailed(eventId)) return;
        if (this.currentGroup && typeof this._groupRetryFailed === 'function' && this._groupRetryFailed(eventId)) return;
        if (!this.currentPM) return;
        const conversationKey = this.getPMConversationKey(this.currentPM);
        const msgs = this.pmMessages.get(conversationKey);
        if (!msgs) return;
        const idx = msgs.findIndex(m => m.id === eventId);
        if (idx === -1) return;
        const msg = msgs[idx];
        const recipient = msg.conversationPubkey || this.currentPM;
        const kept = msg.nymMessageId && this._pmSendKept instanceof Map ? this._pmSendKept.get(msg.nymMessageId) : null;
        if (kept && kept.all.length) {
            msg.deliveryStatus = 'sending';
            this._updateDeliveryStatusEl(msg.nymMessageId, 'sending', msg.id);
            for (const w of kept.all) this.sendDMToRelays(w);
            this._pmSendingArm(msg, kept.ok, kept.all);
            return;
        }

        msgs.splice(idx, 1);
        if (this._msgIndex) this._msgIndex.delete(msgs);
        this.channelDOMCache.delete(conversationKey);
        this.persistPMMessages(conversationKey);
        const msgEl = this.findMessageElementAnywhere(msg.nymMessageId || msg.id);
        if (msgEl) msgEl.remove();

        this.sendPM(msg.content, recipient);
    },

    _persistLastPMSyncTime() {
        if (!this.pubkey || !this.lastPMSyncTime) return;
        if (this._lastPMSyncTimeWriteAt && Date.now() - this._lastPMSyncTimeWriteAt < 5000) return;
        this._lastPMSyncTimeWriteAt = Date.now();
        try {
            localStorage.setItem(`nym_last_pm_sync_${this.pubkey}`, String(this.lastPMSyncTime));
        } catch (_) { }
    },

    _loadLastPMSyncTime() {
        if (!this.pubkey) return;
        try {
            const raw = localStorage.getItem(`nym_last_pm_sync_${this.pubkey}`);
            if (!raw) {
                this._isFreshDevice = true;
                return;
            }
            const parsed = parseInt(raw, 10);
            if (Number.isFinite(parsed) && parsed > this.lastPMSyncTime) {
                this.lastPMSyncTime = parsed;
            }
            this._isFreshDevice = false;
        } catch (_) { }
    },

    retryPendingDMsOnReconnect() {
        let resolveCatchup;
        this._dmCatchupReady = new Promise(r => { resolveCatchup = r; });

        const d1Available = typeof this._d1Backed === 'function' ? this._d1Backed() : !!(this._getApiHost && this._getApiHost());
        const pmD1 = typeof this._pmD1Restores === 'function' ? this._pmD1Restores() : d1Available;
        if (this.pubkey && this.lastPMSyncTime && !pmD1) {
            const since = Math.max(
                Math.max(0, this.lastPMSyncTime - 174600),
                Math.floor(Date.now() / 1000) - 604800
            );
            const mkSubId = () => Math.random().toString(36).substring(2);

            const realFilter = { kinds: [1059], '#p': [this.pubkey], since, limit: 200 };
            const realSubId = mkSubId();
            this._registerBackfillSub(realSubId);
            if (this.useRelayProxy && this._isAnyPoolOpen()) {
                this._poolSendToRole('critical', ['REQ', realSubId, realFilter]);
            } else {
                const req = JSON.stringify(this._normalizeReqPayload(['REQ', realSubId, realFilter]));
                this.relayPool.forEach(relay => {
                    if (relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        this._safeWsSend(relay.ws, req, { critical: true });
                    }
                });
            }

            const ephPks = d1Available ? [] : this._getAllSelfEphemeralPubkeys();
            if (ephPks.length) {
                const subId = mkSubId();
                const filter = { kinds: [1059], '#p': ephPks, since, limit: 100 * ephPks.length };
                this._registerBackfillSub(subId);
                if (this.useRelayProxy && this._isAnyPoolOpen()) {
                    this._poolSendToRole('critical', ['REQ', subId, filter]);
                } else {
                    const lane = typeof this._privLaneRelays === 'function' ? this._privLaneRelays() : [];
                    if (lane.length) this._privLaneDivert(['REQ', subId, filter]);
                    const req = JSON.stringify(this._normalizeReqPayload(['REQ', subId, filter]));
                    this.relayPool.forEach((relay, url) => {
                        if (relay.ws && relay.ws.readyState === WebSocket.OPEN && !lane.includes(url)) {
                            this._safeWsSend(relay.ws, req, { critical: true });
                        }
                    });
                }
            }
        }

        // Give relays 3s to deliver missed gift wraps (and ephemeral keys) before outbound group sends.
        setTimeout(() => resolveCatchup(), 3000);

        // Re-exchange group ephemeral keys in case missed rotations expired off relays while offline.
        this._dmCatchupReady.then(() => {
            try { this._maybeSendGroupKeyResyncs(); } catch (_) { }
            // This only runs on re-connect; connectToRelays announces on the first connect.
            try { this.schedulePqAnnouncement(); } catch (_) { }
        });

        if (this.pendingDMs.size === 0) return;

        for (const [eventId, pending] of this.pendingDMs) {
            const msgs = this.pmMessages.get(pending.conversationKey);
            if (msgs) {
                const msg = msgs.find(m => m.id === eventId);
                if (msg && msg.deliveryStatus !== 'sent' && msg.deliveryStatus !== 'sending' && msg.deliveryStatus !== 'failed') {
                    this.pendingDMs.delete(eventId);
                    continue;
                }
            }

            for (const wrappedMsg of pending.wrappedEvents) {
                this.sendDMToRelays(wrappedMsg);
            }
            pending.lastAttempt = Date.now();
        }
    },

    _botLongPieces(content, recipientPubkey) {
        const LT = typeof window !== 'undefined' ? window.NymLongText : null;
        if (!LT || !this.isVerifiedBot(recipientPubkey) || LT.bodyCost(content) <= LT.BODY_MAX) return null;
        const checked = LT.check(content);
        if (!checked.ok) {
            throw new Error(this.uiText('This message is {kb} KB, and the most one message to Nymbot can carry is about {max} KB.', { kb: Math.round(checked.cost / 1024), max: Math.round(LT.LONG_MAX / 1024) }));
        }
        return LT.split(content);
    },

    _botLongRumor(rumor, pieces) {
        const keep = ['p', 'x', 'ms', 'nymthread'];
        rumor.tags = rumor.tags.filter(t => Array.isArray(t) && keep.includes(t[0]));
        const n = pieces.length;
        rumor.tags.push(['part', String(n), String(n)]);
        rumor.content = pieces[n - 1];
        return rumor;
    },

    async _botLongLead(rumor, pieces, wrapBot, wrapSelf) {
        const n = pieces.length;
        const ids = [];
        const wraps = [];
        const base = rumor.tags.filter(t => !(Array.isArray(t) && t[0] === 'part'));
        for (let i = 0; i < n - 1; i++) {
            const part = Object.assign({}, rumor, { tags: base.concat([['part', String(i + 1), String(n)]]), content: pieces[i] });
            const w = await wrapBot(part);
            ids.push(w.id);
            wraps.push(w);
            await wrapSelf(part);
        }
        return { ids, wraps };
    },

    _botLongNote(wrapped, lead) {
        if (!(this._botLongParts instanceof Map)) this._botLongParts = new Map();
        this._botLongParts.set(wrapped.id, { parts: lead.ids.concat([wrapped.id]), wraps: lead.wraps.concat([wrapped]) });
        while (this._botLongParts.size > 20) this._botLongParts.delete(this._botLongParts.keys().next().value);
    },

    _botLongJoin(senderPubkey, part, text) {
        const LT = typeof window !== 'undefined' ? window.NymLongText : null;
        if (!LT || !part || !part.x) return null;
        if (!this._botLongAsm) this._botLongAsm = LT.assembler({});
        const key = String(senderPubkey || '') + ':' + part.x;
        const got = this._botLongAsm.add(key, part.index, part.total, text);
        if (!(this._botLongTimers instanceof Map)) this._botLongTimers = new Map();
        const disarm = (k) => {
            const t = this._botLongTimers.get(k);
            if (t == null) return;
            clearTimeout(t);
            this._botLongTimers.delete(k);
        };
        if (got.state === 'done') {
            disarm(key);
            return got.text;
        }
        if (got.state === 'wait' && !this._botLongTimers.has(key)) {
            this._botLongTimers.set(key, setTimeout(() => {
                this._botLongTimers.delete(key);
                for (const gone of this._botLongAsm.expired(Date.now())) {
                    this._botLongAsm.drop(gone.key);
                    disarm(gone.key);
                    this.displaySystemMessage(this.uiText('Part {i} of {n} of a long message did not arrive. Ask for it to be sent again.', { i: gone.missing[0], n: gone.total }));
                }
            }, LT.WAIT_MS + 1000));
        }
        return null;
    },

    _pmLongHead(message, shown) {
        const SHOWN = 6000;
        if (!message || !message.isPM || !message.isOwn || typeof shown !== 'string' || shown.length <= SHOWN) return null;
        const nl = shown.lastIndexOf('\n', SHOWN - 1);
        let head = shown.slice(0, nl > SHOWN / 2 ? nl + 1 : SHOWN);
        if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1);
        return head;
    },

    _pmLongHtml(message, full, head) {
        if (!(this._pmLongTexts instanceof Map)) this._pmLongTexts = new Map();
        const key = String((message.isPM && message.nymMessageId) || message.id || '');
        const quoted = this._quotedOf(message);
        this._pmLongTexts.delete(key);
        this._pmLongTexts.set(key, { full, head, quoted });
        while (this._pmLongTexts.size > 200) this._pmLongTexts.delete(this._pmLongTexts.keys().next().value);
        return `<span class="msg-long-body">${this.formatMessageWithQuotes(head, 0, false, quoted)}</span><button type="button" class="msg-more" data-action="pmLongToggle" data-long-id="${this.escapeHtml(key)}">${this.escapeHtml(this.uiText('Show more'))}</button>`;
    },

    _pmLongToggle(btn) {
        const rec = this._pmLongTexts instanceof Map ? this._pmLongTexts.get((btn && btn.dataset && btn.dataset.longId) || '') : null;
        const body = btn && btn.parentElement ? btn.parentElement.querySelector('.msg-long-body') : null;
        if (!rec || !body) return;
        const open = btn.dataset.open !== '1';
        body.innerHTML = this.formatMessageWithQuotes(open ? rec.full : rec.head, 0, false, rec.quoted);
        btn.dataset.open = open ? '1' : '';
        btn.textContent = this.uiText(open ? 'Show less' : 'Show more');
    },

    async _botLongGate(content) {
        const LT = typeof window !== 'undefined' ? window.NymLongText : null;
        if (!LT) return { go: true };
        const cost = LT.bodyCost(content);
        if (cost <= LT.BODY_MAX) return { go: true };
        const cat = this._botProCatalog || {};
        const pro = typeof this._getBotProModel === 'function' ? this._getBotProModel() : null;
        const rows = (cat.models || []).filter(m => m && m.key && (!m.kind || m.kind === 'chat'));
        const row = pro ? rows.find(m => m.key === pro.key) : null;
        const context = row ? Number(row.context) || 0 : Number(cat.standardContext) || 128000;
        const out = row ? Number(row.outTokens) || Number(row.maxTokens) || 0 : Number(cat.standardOut) || 8192;
        const got = LT.contextCheck(cost, context, out);
        if (got.ok) return { go: true };
        const label = row ? (row.label || row.key) : (pro ? pro.label : this.uiText('the standard model'));
        const longer = rows.filter(m => Number(m.context) > 0 && LT.contextCheck(cost, m.context, Number(m.outTokens) || Number(m.maxTokens) || 0).ok)
            .sort((a, b) => Number(a.context) - Number(b.context))[0] || null;
        const chunks = LT.chunksFor(content, got.limit);
        const body = this.uiText('This message is about {kb} KB (about {tokens} tokens), and {model} reads at most about {limit} tokens at once. Nothing has been sent or charged yet.', { kb: Math.max(1, Math.round(cost / 1024)), tokens: got.tokens, model: label, limit: got.limit });
        const ask = typeof window !== 'undefined' && window.showAppConfirm ? window.showAppConfirm : async () => false;
        if (longer && await ask(body, { title: this.uiText('Too long for this model'), okLabel: this.uiText('Switch to {model}', { model: longer.label || longer.key }), cancelLabel: this.uiText('Other options') })) {
            this._setBotProModel(longer.key);
            return { go: true };
        }
        if (await ask(this.uiText('It can go as {n} separate questions, each charged as it is sent.', { n: chunks.length }), { title: this.uiText('Too long for this model'), okLabel: this.uiText('Send in {n} parts', { n: chunks.length }), cancelLabel: this.uiText('Cancel') })) {
            return { go: false, chunks };
        }
        return { go: false };
    },

    _signerBitchatSendNotice(recipientPubkey, bitchatCopySent) {
        if (!recipientPubkey || (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(recipientPubkey))) return;
        if (!this._signerBitchatSendNoted) this._signerBitchatSendNoted = new Set();
        const key = (bitchatCopySent ? 'copy:' : 'plain:') + recipientPubkey;
        if (this._signerBitchatSendNoted.has(key)) return;
        this._signerBitchatSendNoted.add(key);
        this.displaySystemMessage(bitchatCopySent
            ? this.uiText("Sent. Bitchat versions before 2.1 can't read messages from a remote signer.")
            : this.uiText("Sent as a standard PM only. If this person uses Bitchat, they can't read it: Bitchat needs your private key on this device, which a remote signer or browser extension can't use."));
    },

    _signerBitchatReceiveNotice() {
        if (this._signerBitchatReceiveNoted) return;
        this._signerBitchatReceiveNoted = true;
        this.displaySystemMessage(this.uiText("A Bitchat-format message arrived that this login can't open. Bitchat replies in location channels need your private key on this device; log in with your nsec here to read them."));
    },

    _peerHasBitchatEvidence(pubkey) {
        if (!pubkey) return false;
        if ((typeof this.bitchatFormatSeenAt === 'function' && this.bitchatFormatSeenAt(pubkey) > 0)
            || (this.bitchatUsers && this.bitchatUsers.has(pubkey))) return true;
        if ((typeof this.isKnownNymchatClient === 'function' && this.isKnownNymchatClient(pubkey))
            || (this.nymUsers && this.nymUsers.has(pubkey))
            || (this.nymchatPubkeys && this.nymchatPubkeys.has(pubkey))) return false;
        const user = this.users && this.users.get(pubkey);
        if (!user || !user.postedIn || typeof this.isValidGeohash !== 'function') return false;
        for (const channel of user.postedIn) {
            if (this.isValidGeohash(channel)) return true;
        }
        return false;
    },

    async sendNIP17PM(content, recipientPubkey, options = {}) {
        if (/^mesh:/.test(String(recipientPubkey || ''))) return false;
        const claim = options.claim || null;
        const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
        const nowMs = Date.now();
        const now = Math.floor(nowMs / 1000);

        const nymMessageId = options.nymMessageId || this._generateSharedEventId();

        const fileOffer = options.fileOffer || null;
        // Rides inside the rumor and references the root's shared nymMessageId, since wrap ids differ per recipient.
        const threadRoot = options.threadRoot || null;

        const rumor = {
            kind: 14,
            created_at: now,
            tags: [
                ['p', recipientPubkey],
                ['x', nymMessageId],  // Nymchat message ID for delivery receipts
                ['ms', String(nowMs)],  // Millisecond send time for sub-second ordering
                ...(threadRoot ? [['nymthread', threadRoot]] : []),
                ...(fileOffer ? [['offer', JSON.stringify(fileOffer)]] : []),
                ...this.customEmojiTagsForContent(content),
                ...(typeof this.imetaTagsForContent === 'function' ? this.imetaTagsForContent(content) : []),
                ...(typeof this.quoteTagsForContent === 'function' ? this.quoteTagsForContent(content) : [])
            ],
            content,
            pubkey: me.pubkey
        };

        const longPieces = this._botLongPieces(content, recipientPubkey);
        if (longPieces) this._botLongRumor(rumor, longPieces);

        const supportToken = this.pmSupportTokenFor(recipientPubkey);
        if (supportToken) rumor.tags.push(['nymbot-support', supportToken]);
        const supportWrapTags = supportToken ? [['t', supportToken]] : null;

        // Optional NIP-40 expiration on the gift wrap.
        const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
            ? Math.floor(Date.now() / 1000) + this.settings.dmTTLSeconds
            : null;

        if ((options.anonLane && this.isVerifiedBot(recipientPubkey)) || (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled() &&
            this._botAnonSenderFor(recipientPubkey))) {
            return await this._sendAnonBotPM(content, recipientPubkey, options);
        }

        const early = this._pmSendingBubble({ to: recipientPubkey, content, me, now, nowMs, nymMessageId, threadRoot, fileOffer, expirationTs });

        const viaSigner = !me.sk && me.pubkey === this.pubkey && !!this._signerOps();
        if (me.sk || viaSigner) {
            // Ensure at least one announcement lookup, for sends that skip opening the conversation.
            if (typeof this.ensurePqAnnouncement === 'function') {
                try { await this.ensurePqAnnouncement(recipientPubkey); } catch (_) { }
            }
            if (claim && !this._claimHolds(claim)) throw new Error('identity changed');
            // See pqPmPlan (pq.js) for why post-quantum replaces rather than accompanies the others.
            const plan = this.pqPmPlan(recipientPubkey);
            const recipientKemPk = plan.kemPk;
            const fsTo = recipientKemPk && plan.pq2 ? this._fsKeyOf(recipientPubkey) : null;
            const fsSelf = this._fsKeyOf(me.pubkey);
            let wrapped;
            let bitchatMessageId = null;
            let pqEncrypted = false;
            let pqRoot = false;
            let signerBitchatCopy = false;
            const sentWrappedEvents = [];
            const retryWraps = [];

            // Known bitchat users and unknown peers get a bitchat-format wrap so bitchat apps can decrypt.
            if (plan.bitchat && me.sk) {
                // Bitchat caps a TLV value at 255 bytes, so send one wrap per chunk.
                const chunks = this.chunkBitchatContent(content);
                for (const chunk of chunks) {
                    const encoded = this.encodeBitchatMessage(chunk, recipientPubkey, (chunks.length === 1 && options.bitchatMessageId) || undefined);
                    // The first chunk's id is what a bitchat receipt refers to, matching the mesh path.
                    if (bitchatMessageId === null) bitchatMessageId = encoded.messageId;

                    const bitchatRumor = {
                        kind: 14,
                        created_at: now,
                        tags: [],
                        content: encoded.content,
                        pubkey: me.pubkey
                    };
                    const bitchatWrapped = await this.bitchatWrapEventAsync(bitchatRumor, me.sk, recipientPubkey, expirationTs);
                    this.sendDMToRelays(['EVENT', bitchatWrapped]);
                    sentWrappedEvents.push(['EVENT', bitchatWrapped]);
                    retryWraps.push(['EVENT', bitchatWrapped]);
                    wrapped = bitchatWrapped;
                    this._recordGiftWrapId(nymMessageId, bitchatWrapped.id);

                    this._redactLater(nymMessageId, claim);
                }
            } else if (plan.bitchat && viaSigner && this._peerHasBitchatEvidence(recipientPubkey)) {
                try {
                    for (const chunk of this.chunkBitchatContent(content)) {
                        const encoded = this.encodeBitchatMessage(chunk, recipientPubkey);
                        const signerRumor = { kind: 14, created_at: now, tags: [], content: encoded.content, pubkey: me.pubkey };
                        const signerWrapped = await this.signerWrapAsync(signerRumor, recipientPubkey, null, false, null, null, () => window.NymCrypto.bitchatNow());
                        if (bitchatMessageId === null) bitchatMessageId = encoded.messageId;
                        this.sendDMToRelays(['EVENT', signerWrapped]);
                        sentWrappedEvents.push(['EVENT', signerWrapped]);
                        retryWraps.push(['EVENT', signerWrapped]);
                        wrapped = signerWrapped;
                        this._recordGiftWrapId(nymMessageId, signerWrapped.id);
                        this._redactLater(nymMessageId, claim);
                        signerBitchatCopy = true;
                    }
                } catch (_) { }
            }

            const nymCopy = plan.nym || !!fileOffer || !(me.sk || signerBitchatCopy);
            if (plan.bitchat && viaSigner && !nymCopy) this._signerBitchatSendNotice(recipientPubkey, signerBitchatCopy);
            if (nymCopy) {
                const lead = longPieces ? await this._botLongLead(rumor, longPieces, async (part) => {
                    const w = await this.wrapAsSenderAsync(me, part, recipientPubkey, recipientKemPk, plan.pq2, expirationTs, supportWrapTags, fsTo);
                    this.sendDMToRelays(['EVENT', w]);
                    retryWraps.push(['EVENT', w]);
                    this._recordGiftWrapId(nymMessageId, w.id);
                    this._depositPMEvent(w);
                    return w;
                }, async (part) => {
                    const selfKemPk = this.pqSelfKeyFor();
                    const w = await this.wrapAsSenderAsync(me, part, me.pubkey, selfKemPk, this.pqSelfUsesPq2(), expirationTs, supportWrapTags, fsSelf);
                    this.sendDMToRelays(['EVENT', w]);
                    retryWraps.push(['EVENT', w]);
                    this._recordGiftWrapId(nymMessageId, w.id, true);
                    this._archivePMEvent(w);
                }) : null;
                const nymWrapped = await this.wrapAsSenderAsync(me, rumor, recipientPubkey, recipientKemPk, plan.pq2, expirationTs, supportWrapTags, fsTo);
                this.sendDMToRelays(['EVENT', nymWrapped]);
                if (plan.bitchat && viaSigner) this._signerBitchatSendNotice(recipientPubkey, signerBitchatCopy);
                sentWrappedEvents.push(['EVENT', nymWrapped]);
                retryWraps.push(['EVENT', nymWrapped]);
                wrapped = nymWrapped;
                if (lead) this._botLongNote(nymWrapped, lead);
                pqEncrypted = !!recipientKemPk;
                pqRoot = pqEncrypted && plan.rootSeeded && this.pqHasRoot();
                this._recordGiftWrapId(nymMessageId, nymWrapped.id);
                this._depositPMEvent(nymWrapped);

                this._redactLater(nymMessageId, claim);
            }

            if (recipientPubkey !== me.pubkey) {
                const selfKemPk = this.pqSelfKeyFor();
                const selfCopy = async () => {
                    const selfWrapped = await this.wrapAsSenderAsync(me, rumor, me.pubkey, selfKemPk, this.pqSelfUsesPq2(), expirationTs, supportWrapTags, fsSelf);
                    this.sendDMToRelays(['EVENT', selfWrapped]);
                    retryWraps.push(['EVENT', selfWrapped]);
                    this._recordGiftWrapId(nymMessageId, selfWrapped.id, true);
                    this._archivePMEvent(selfWrapped);
                };
                if (me.sk) await selfCopy();
                else await selfCopy().catch(() => { });
            }

            if (wrapped && typeof this._anyRelayOpen === 'function' && !this._anyRelayOpen()) this._noteQueuedSend(wrapped.id, nymMessageId);
            const conversationKey = this.getPMConversationKey(recipientPubkey);
            if (!this.pmMessages.has(conversationKey)) this.pmMessages.set(conversationKey, []);
            const pmList = this.pmMessages.get(conversationKey);
            const sentMsg = this._pmSendingAdopt(pmList, early, {
                id: wrapped.id,
                author: me.nym,
                pubkey: me.pubkey,
                content,
                created_at: now,
                _ms: nowMs,
                _seq: ++this._msgSeq,
                timestamp: new Date(now * 1000),
                isOwn: true,
                isPM: true,
                conversationKey,
                conversationPubkey: recipientPubkey,
                eventKind: 1059,
                bitchatMessageId,  // For tracking Bitchat delivery/read receipts
                nymMessageId,  // Always store for reaction matching (peer may react using nymMessageId from x tag)
                rumorId: nymCopy ? this._pmRumorId(rumor) : undefined,
                threadRoot: threadRoot || undefined,
                expiresAt: expirationTs || undefined,
                senderVerified: true,
                pqEncrypted,
                pqRoot,
                isFileOffer: !!fileOffer,
                fileOffer,
                deliveryStatus: 'sending'
            });
            pmList.sort((a, b) => {
                return this._compareMessages(a, b);
            });
            if (pmList.length > this.pmStorageLimit) {
                this.pmMessages.set(conversationKey, pmList.slice(-this.pmStorageLimit));
            }
            this.persistPMMessages(conversationKey);

            this.trackPendingDM(wrapped.id, sentWrappedEvents, recipientPubkey, conversationKey);

            this.addPMConversation(this.getNymFromPubkey(recipientPubkey), recipientPubkey, Date.now());
            this.movePMToTop(recipientPubkey);

            if (this.inPMMode && this.currentPM === recipientPubkey) {
                this.displayMessage(this.pmMessages.get(conversationKey).slice(-1)[0]);
                this._scheduleScrollToBottom();
            }
            if (typeof this.refreshMessagePqBadge === 'function') this.refreshMessagePqBadge(nymMessageId);
            this._pmSendingArm(sentMsg, sentWrappedEvents, retryWraps);
            return wrapped.id;
        }

        throw new Error('No signing/encryption available for NIP-17 (need local privkey, extension, or remote signer)');
    },

    // Receive NIP-17 (GiftWrap 1059): unwrap, verify, store.
    _isGiftWrapBacklog(rumorSec) {
        if (this._giftWrapInitialSyncDone) return false;
        if (this._appInitTime && Date.now() - this._appInitTime > 20000) {
            this._giftWrapInitialSyncDone = true;
            return false;
        }
        if (!this._giftWrapSyncTimer) {
            this._giftWrapSyncTimer = setTimeout(() => {
                this._giftWrapInitialSyncDone = true;
            }, 12000);
        }
        if (this._appInitTime && Number.isFinite(rumorSec) && rumorSec >= Math.floor(this._appInitTime / 1000)) return false;
        return true;
    },

    _pqOwnLater(peerPubkey, ids) {
        if (!peerPubkey || typeof this.ensurePqAnnouncement !== 'function') return;
        if (!(this._pqOwnOwed instanceof Map)) this._pqOwnOwed = new Map();
        let owed = this._pqOwnOwed.get(peerPubkey);
        if (!owed) {
            owed = new Set();
            this._pqOwnOwed.set(peerPubkey, owed);
            Promise.resolve()
                .then(() => this.ensurePqAnnouncement(peerPubkey))
                .catch(() => { })
                .then(() => this._pqOwnSettle(peerPubkey));
        }
        for (const id of ids) if (id) owed.add(id);
    },

    _pqOwnSettle(peerPubkey) {
        const owed = this._pqOwnOwed && this._pqOwnOwed.get(peerPubkey);
        if (!owed) return;
        this._pqOwnOwed.delete(peerPubkey);
        if (!this.pqLayeredKeyFor(peerPubkey)) return;
        const convKey = this.getPMConversationKey(peerPubkey);
        const list = this.pmMessages.get(convKey) || [];
        const root = typeof this.pqSealRootVerdict === 'function' && this.pqSealRootVerdict(peerPubkey) === true;
        let changed = false;
        for (const m of list) {
            if (!m.isOwn || m.pqEncrypted || !(owed.has(m.id) || (m.nymMessageId && owed.has(m.nymMessageId)))) continue;
            m.pqEncrypted = true;
            m.pqRoot = root && !m.anonSender && !m.anonWrap;
            changed = true;
            if (typeof this.refreshMessagePqBadge === 'function') this.refreshMessagePqBadge(m.nymMessageId || m.id);
        }
        if (changed) this.persistPMMessages(convKey);
    },

    // Whether a wrap's payload is post-quantum, in either framing.
    _fsKeyOf(pubkey) {
        return typeof this.fsKeyFor === 'function' ? this.fsKeyFor(pubkey) : null;
    },

    _fsHoldUnopened(event, fromD1) {
        if (fromD1 || typeof this.fsSynced !== 'function' || !window.NymCrypto.isPq3Payload(event.content)) return;
        if (this.fsSynced() && !this.fsMissing(event.content)) return;
        this._pmHoldWrap(event, null, 'retry');
    },

    _isPqPayload(content) {
        const NC = window.NymCrypto;
        if (!NC || typeof content !== 'string') return false;
        return !!((NC.isPq3Payload && NC.isPq3Payload(content)) || (NC.isPq2Payload && NC.isPq2Payload(content))
            || (NC.isPqPayload && NC.isPqPayload(content)));
    },

    _giftWrapIsForMe(event) {
        if (!this.pubkey) return true;
        const wrapRecipients = [];
        for (const t of (event && event.tags) || []) {
            if (Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string') {
                wrapRecipients.push(t[1]);
            }
        }
        if (wrapRecipients.length === 0) return false;
        const myEphPks = this._getAllKnownEphemeralPubkeys();
        return wrapRecipients.includes(this.pubkey) ||
            wrapRecipients.some(r => myEphPks.includes(r));
    },

    // Bounded dispatcher: caps concurrent decryptions and yields between them.
    _enqueueGiftWrapDM(event, opts) {
        if (!this._giftWrapIsForMe(event)) return;
        if (!this._decryptQueue) {
            this._decryptQueue = [];
            this._decryptActive = 0;
        }
        this._decryptQueue.push({ event, opts });
        this._pumpDecryptQueue();
    },

    _pumpDecryptQueue() {
        const MAX_PARALLEL_DECRYPTS = 3;
        while (this._decryptActive < MAX_PARALLEL_DECRYPTS && this._decryptQueue.length) {
            const { event, opts } = this._decryptQueue.shift();
            this._decryptActive++;
            let held = true;
            const releaseDecryptSlot = () => {
                if (!held) return;
                held = false;
                Promise.resolve()
                    .then(() => this._yieldIfDue())
                    .then(() => {
                        this._decryptActive--;
                        this._pumpDecryptQueue();
                    });
            };
            Promise.resolve()
                .then(() => this.handleGiftWrapDM(event, Object.assign({}, opts, { releaseDecryptSlot })))
                .catch(() => { })
                .then(releaseDecryptSlot);
        }
    },

    // Only set after a successful decrypt, so a wrap that failed (e.g. signer not ready) stays retryable.
    _noteWrapDecrypted(id) {
        if (!id) return;
        if (!this._decryptedWrapIds) this._decryptedWrapIds = new Set();
        this._decryptedWrapIds.add(id);
        // Only reached after an unwrap returned, so a wrap we could not open stays retryable.
        if (this.processedPMEventIds) {
            this.processedPMEventIds.add(id);
            if (this.processedPMEventIds.size > 5000) {
                this.processedPMEventIds = new Set(
                    Array.from(this.processedPMEventIds).slice(-2500));
            }
            if (typeof this.persistDedupSets === 'function') this.persistDedupSets();
        }
        // Bounded well above 5000 because boot seeds the whole cached PM history; eviction only costs a decrypt.
        if (this._decryptedWrapIds.size > 50000) {
            this._decryptedWrapIds = new Set(Array.from(this._decryptedWrapIds).slice(-25000));
        }
    },

    _unverifiedWrapAllowed(rumor, bitchatFrame) {
        if (!rumor || rumor.kind !== 14 || typeof rumor.content !== 'string') return false;
        if (!rumor.pubkey || rumor.pubkey === this.pubkey) return false;
        if (typeof this.isBotAnonPubkey === 'function' && this.isBotAnonPubkey(rumor.pubkey)) return false;
        const blocked = new Set(['g', 'edit', 'typing', 'receipt', 'offer']);
        if ((rumor.tags || []).some(t => Array.isArray(t) && blocked.has(t[0]))) return false;
        if (rumor.content.startsWith('bitchat1:') && (!bitchatFrame || bitchatFrame.type !== 0x01)) return false;
        return true;
    },

    async _sealBindsSender(seal, rumor) {
        if (!seal || !rumor || seal.kind !== 13 || !rumor.pubkey || seal.pubkey !== rumor.pubkey) return false;
        if (typeof this._verifyRelayEventAsync === 'function') return (await this._verifyRelayEventAsync(seal)) === true;
        return !!(window.NostrTools && window.NostrTools.verifyEvent(seal));
    },

    async handleGiftWrapDM(event, opts) {
        try {
            const NT = window.NostrTools;

            if (!this._giftWrapIsForMe(event)) return;

            const fromD1 = !!(opts && opts.fromD1);
            const probe = opts && typeof opts.probe === 'function' ? opts.probe : null;

            // Already decrypted this run; skip the redundant ML-KEM + NIP-44 work.
            if (!this._decryptedWrapIds) this._decryptedWrapIds = new Set();
            if (!probe && this._decryptedWrapIds.has(event.id)) return;

            if (!fromD1 && this.processedPMEventIds.has(event.id)) {
                return;
            }
            // In-flight guard only; the persisted mark waits for success, and D1 replays (the retry) skip it.
            if (!this._pmWrapAttempted) this._pmWrapAttempted = new Set();
            if (!fromD1 && this._pmWrapAttempted.has(event.id)) return;
            this._pmWrapAttempted.add(event.id);
            if (this._pmWrapAttempted.size > 50000) {
                this._pmWrapAttempted = new Set(Array.from(this._pmWrapAttempted).slice(-25000));
            }

            if (event.created_at && event.created_at > this.lastPMSyncTime) {
                this.lastPMSyncTime = event.created_at;
                this._persistLastPMSyncTime();
            }

            // Bitchat format uses the v2: prefix.
            const isBitchatFormat = (content) => content.startsWith('v2:');

            // Remote signers get standard NIP-44 only; Bitchat needs raw ECDH that only a local key can do.
            const unwrapWithRemoteSigner = async (decryptFn) => {
                if (isBitchatFormat(event.content)) {
                    throw new Error('Bitchat format requires local key');
                }
                const NC = window.NymCrypto;
                // Layered format works with a signer: ML-KEM uses our root-derived key, the inner NIP-44 goes to the signer.
                const pTag = (event.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
                // Both layers were sealed to the p-tag target: identity key for PMs/self-copies, a rotating key for groups.
                const recipPk = (pTag && pTag[1]) || this.pubkey;
                let selfKems = null;
                let usedPq = false;
                const openPq2 = (content, senderPkHex) => {
                    if (NC.isPq3Payload && NC.isPq3Payload(content)) {
                        const inner = NC.pq3OpenAny(content, senderPkHex, recipPk, typeof this.fsKeysFor === 'function' ? this.fsKeysFor(content) : []);
                        usedPq = true;
                        return inner;
                    }
                    if (!NC.isPq2Payload(content)) return content;
                    if (!selfKems) {
                        const cands = typeof this.pqSelfCandidates === 'function' ? this.pqSelfCandidates() : [];
                        selfKems = cands.filter(c => c && c.kemSk && c.kemPk);
                        if (!selfKems.length) {
                            const keys = this.pqSelfKeys();
                            if (keys) selfKems = [{ kemSk: keys.secretKey, kemPk: keys.publicKey }];
                        }
                        if (!selfKems.length) throw new Error('no post-quantum key for this identity');
                    }
                    let lastErr = null;
                    for (const kem of selfKems) {
                        try {
                            const inner = NC.pq2Open(content, senderPkHex, recipPk, kem);
                            usedPq = true;
                            return inner;
                        } catch (e) { lastErr = e; }
                    }
                    throw lastErr || new Error('post-quantum layer did not open');
                };

                const sealJson = await decryptFn(event.pubkey,
                    openPq2(event.content, event.pubkey));
                const seal = JSON.parse(sealJson);
                const rumorJson = await decryptFn(seal.pubkey,
                    openPq2(seal.content, seal.pubkey));
                const rumor = JSON.parse(rumorJson);
                return { seal, rumor, isPq: usedPq };
            };

            const signer = this.privkey ? null : this._signerOps();
            const remoteDecrypt = signer ? (peer, ct) => signer.decrypt(peer, ct) : null;
            const wrapPTag = (event.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
            const wrapToIdentity = !wrapPTag || wrapPTag[1] === this.pubkey;

            const anonCandidates = typeof this.botAnonCandidatesFor === 'function'
                ? this.botAnonCandidatesFor(event) : [];
            let seal, rumor;
            // Confidentiality (this) is orthogonal to authentication (senderVerified).
            let isPqWrap = false;
            if (anonCandidates.length) {
                const anonRes = await this._cryptoCall('unwrapGiftWrap', [event, anonCandidates],
                    () => window.NymCrypto.unwrapGiftWrap(event, anonCandidates));
                if (!anonRes) return;
                ({ seal, rumor } = anonRes);
                isPqWrap = !!anonRes.isPq;
                if (!probe) this._noteWrapDecrypted(event.id);
                const anonGroupTag = rumor && (rumor.tags || []).some(t => Array.isArray(t) && t[0] === 'g');
                if (anonGroupTag) return;
                if (!fromD1) this._botAnonArchive(event);
            } else if (this.privkey) {
                // Real key (Bitchat + NIP-44) first, then ephemeral keys (NIP-44).
                const ephSks = this._ephemeralCandidateSks(event);
                // The p-tag match leads so the common case costs one ML-KEM decapsulation; classical wraps fall through.
                const pTag = (event.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
                const addressedToSelf = pTag && pTag[1] === this.pubkey;
                const orderedSks = addressedToSelf
                    ? [this.privkey, ...ephSks]
                    : [...ephSks, this.privkey];
                const candidates = [
                    ...this.pqUnwrapCandidates(orderedSks, event.content),
                    { sk: this.privkey, bitchat: true, selfId: this.pubkey },
                    ...ephSks.map(sk => ({ sk, bitchat: false }))
                ];
                let res = await this._cryptoCall('unwrapGiftWrap', [event, candidates],
                    () => window.NymCrypto.unwrapGiftWrap(event, candidates));
                // A worker without ML-KEM returns null for PQ wraps, so try this thread, which has it.
                if (!res && this._isPqPayload(event.content)) {
                    try { res = window.NymCrypto.unwrapGiftWrap(event, candidates); }
                    catch (_) { res = null; }
                }
                if (!res) { if (!probe) this._fsHoldUnopened(event, fromD1); return; }
                ({ seal, rumor } = res);
                isPqWrap = !!res.isPq;
                if (!probe) this._noteWrapDecrypted(event.id);
            } else if (!wrapToIdentity) {
                const ephSks = this._ephemeralCandidateSks(event);
                if (!ephSks.length) return;
                const candidates = [
                    ...this.pqUnwrapCandidates(ephSks, event.content),
                    ...ephSks.map(sk => ({ sk, bitchat: false }))
                ];
                let res = await this._cryptoCall('unwrapGiftWrap', [event, candidates],
                    () => window.NymCrypto.unwrapGiftWrap(event, candidates));
                if (!res && this._isPqPayload(event.content)) {
                    try { res = window.NymCrypto.unwrapGiftWrap(event, candidates); }
                    catch (_) { res = null; }
                }
                if (!res) { if (!probe) this._fsHoldUnopened(event, fromD1); return; }
                ({ seal, rumor } = res);
                isPqWrap = !!res.isPq;
                if (!probe) this._noteWrapDecrypted(event.id);
            } else if (isBitchatFormat(event.content) && this._signerLogin()) {
                if (!probe) this._signerBitchatReceiveNotice();
                return;
            } else if (remoteDecrypt) {
                let r;
                try { r = await unwrapWithRemoteSigner(remoteDecrypt); }
                catch (e) { if (!probe) this._fsHoldUnopened(event, fromD1); throw e; }
                ({ seal, rumor } = r);
                isPqWrap = !!r.isPq;
                if (!probe) this._noteWrapDecrypted(event.id);
            } else {
                return;
            }

            // Accept kinds 14, 15, 69420 (receipt), 7, 9735, 30078 (settings sync) and CALL_SIGNALING_KIND.
            if (!rumor || (rumor.kind !== 14 && rumor.kind !== 15 && rumor.kind !== 69420 && rumor.kind !== 7 && rumor.kind !== 9735 && rumor.kind !== 30078 && rumor.kind !== this.CALL_SIGNALING_KIND && rumor.kind !== this.FRIEND_PRESENCE_KIND && rumor.kind !== this.P2P_SIGNALING_KIND && rumor.kind !== this.P2P_FILE_STATUS_KIND)) {
                return;
            }

            if (!rumor.pubkey) return;
            const bitchatFrame = typeof rumor.content === 'string' && rumor.content.startsWith('bitchat1:')
                ? (window.NymBitchatFrame ? await window.NymBitchatFrame.decode(rumor.content) : null)
                : { type: 0x01, content: rumor.content, messageId: null };
            if (rumor.kind === 14 && bitchatFrame && bitchatFrame.type === 0x01
                && window.NymBitchatFrame && window.NymBitchatFrame.isFavoriteControl(bitchatFrame.content)) return;
            const isBitchatWrap = isBitchatFormat(event.content);
            let senderVerified = true;
            if (isBitchatWrap) {
                senderVerified = await this._sealBindsSender(seal, rumor);
            } else if (!seal || seal.pubkey !== rumor.pubkey) {
                return;
            } else if (!(typeof this._verifyRelayEventAsync === 'function'
                ? (await this._verifyRelayEventAsync(seal)) === true
                : NT.verifyEvent(seal))) {
                return;
            }
            if (!senderVerified && typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(rumor.pubkey)) return;
            if (!senderVerified && !this._unverifiedWrapAllowed(rumor, bitchatFrame)) return;
            if (senderVerified && typeof this.standaloneNymbotWrap === 'function' && this.standaloneNymbotWrap(seal, rumor)) {
                this._standaloneNymbotDrop(rumor.pubkey);
                return;
            }
            if (senderVerified && (rumor.kind === 14 || rumor.kind === 15) && typeof this._standaloneNymbotSettle === 'function') this._standaloneNymbotSettle(rumor.pubkey);
            if (probe) { probe(rumor, senderVerified); return; }
            if (typeof this._pmBlockedSender === 'function' && this._pmBlockedSender(rumor, undefined, senderVerified)) return;
            const gap = typeof this._gapWrapVerdict === 'function' ? this._gapWrapVerdict(event.id, rumor) : null;
            const gapStale = !!(gap && gap.stale);

            // Friend-presence rumors ("Friends only" mode); verified senders only.
            if (rumor.kind === this.FRIEND_PRESENCE_KIND) {
                if (senderVerified) this.handleFriendPresenceRumor(rumor, rumor.pubkey);
                return;
            }

            if (rumor.kind === this.P2P_SIGNALING_KIND || rumor.kind === this.P2P_FILE_STATUS_KIND) {
                if (senderVerified && !anonCandidates.length) this.handleSealedP2PRumor(rumor, event.id);
                return;
            }

            if (rumor.kind === this.CALL_SIGNALING_KIND) {
                if (!senderVerified || anonCandidates.length) return;
                this.handleCallSignalingEvent({
                    id: event.id,
                    kind: rumor.kind,
                    pubkey: rumor.pubkey,
                    content: rumor.content,
                    created_at: rumor.created_at,
                    tags: rumor.tags || []
                });
                return;
            }

            if (rumor.kind === 30078) {
                if (!senderVerified) return;
                const dTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'd' && t[1])?.[1];
                const isOwn = !!this.pubkey && rumor.pubkey === this.pubkey;

                if (dTag && dTag.startsWith('nym-settings-transfer-') && rumor.pubkey !== this.pubkey) {
                    this.handleSettingsTransferEvent({
                        id: event.id,
                        kind: rumor.kind,
                        pubkey: rumor.pubkey,
                        created_at: rumor.created_at,
                        tags: rumor.tags || [],
                        content: rumor.content,
                        sig: '',
                        _giftWrapped: true
                    });
                    return;
                }

                if (isOwn && dTag === 'nym-panic') {
                    if (typeof this.onRemotePanicRumor === 'function') this.onRemotePanicRumor(rumor);
                    return;
                }

                if (isOwn) {
                    // Cross-device ping with no settings content: pull the authoritative values from D1.
                    if (dTag === 'nymchat-sync-ping') {
                        try {
                            const ping = JSON.parse(rumor.content);
                            this._onSettingsChangedPing(ping, rumor.created_at || 0);
                        } catch (_) { }
                        return;
                    }
                    try {
                        const s = JSON.parse(rumor.content);
                        const rumorTs = rumor.created_at || 0;
                        // Core settings arrive split across nymchat-settings-<section> wraps.
                        const isCoreSettings = dTag === 'nymchat-settings' || dTag.startsWith('nymchat-settings-');
                        await applyNostrSettingsAdditive(s);
                        if (isCoreSettings) {
                            const subId = opts && opts.settingsLoadSubId;
                            const buf = subId && this._settingsLoadBuffer && this._settingsLoadBuffer.get(subId);
                            if (buf) {
                                // Buffer the newest payload per d-tag so each section applies once, after the initial REQ.
                                if (!buf.byTag) buf.byTag = {};
                                const prev = buf.byTag[dTag];
                                if (!prev || rumorTs > prev.ts) buf.byTag[dTag] = { ts: rumorTs, settings: s };
                                if (rumorTs > buf.newestTs) buf.newestTs = rumorTs;
                            } else if (dTag !== 'nymchat-settings') {
                                const appliedTs = (this._appliedSectionTs || (this._appliedSectionTs = {}));
                                if (rumorTs > (appliedTs[dTag] || 0) && rumorTs >= (this._lastSettingsSyncTs || 0)) {
                                    appliedTs[dTag] = rumorTs;
                                    if (rumorTs > (this._lastSettingsSyncTs || 0)) {
                                        this._lastSettingsSyncTs = rumorTs;
                                        try { localStorage.setItem('nym_last_settings_sync_ts', String(rumorTs)); } catch (_) { }
                                    }
                                    await applyNostrSettings(s, { rowTs: rumorTs * 1000 });
                                }
                            }
                        }
                    } catch (_) { }
                }
                return;
            }
            if (typeof rumor.content !== 'string') {
                return;
            }

            if (typeof this._pmBlockedRumor === 'function') {
                const pmbRumor = rumor.content.startsWith('bitchat1:')
                    ? Object.assign({}, rumor, { content: (bitchatFrame && bitchatFrame.type === 0x01 && typeof bitchatFrame.content === 'string') ? bitchatFrame.content : '' })
                    : rumor;
                if (this._pmBlockedRumor(pmbRumor, undefined, senderVerified)) return;
            }

            const rumorFromBlocked = rumor.pubkey !== this.pubkey && !!this.blockedUsers && this.blockedUsers.has(rumor.pubkey);
            const rumorHidden = rumorFromBlocked || (typeof this._emojiSourceHidden === 'function' && this._emojiSourceHidden(rumor.pubkey, '', rumor.content, {
                pm: true, id: typeof rumor.id === 'string' ? rumor.id : '', quoted: typeof this._quotedFromTags === 'function' ? this._quotedFromTags(rumor.tags) : []
            }));
            if (!rumorHidden) {
                this.ingestEmojiTags(rumor.tags, { anon: anonCandidates.length > 0 });
                if (typeof this.ingestImetaTags === 'function') this.ingestImetaTags(rumor.tags);
            }

            const senderPubkey = (typeof this.isBotAnonPubkey === 'function' && this.isBotAnonPubkey(rumor.pubkey))
                ? this.pubkey : rumor.pubkey;
            const isOwn = !!this.pubkey && senderPubkey === this.pubkey;

            const isBitchatUser = isBitchatFormat(event.content) || rumor.content?.startsWith('bitchat1:');
            if (isBitchatUser && !isOwn && senderVerified === true) {
                // With a timestamp: the PQ send plan must not let older evidence win (see `_pqPmPlan`).
                this.noteBitchatFormatSeen(senderPubkey, Math.min(
                    (rumor && rumor.created_at) || (event && event.created_at) || 0, Math.floor(Date.now() / 1000)));
            }

            const isNymUser = this.isNymMessage(rumor) || this.isNymReceipt(rumor);
            if (isNymUser && !isOwn) {
                this.nymUsers.add(senderPubkey);
            }

            const blockedPeer = !isOwn && !!this.blockedUsers && this.blockedUsers.has(senderPubkey);
            if (blockedPeer && (rumor.kind === 69420 || this.isTypingIndicator(rumor) || this.isNymReceipt(rumor))) return;

            // Typing indicators are ephemeral; discard stale ones.
            if (this.isTypingIndicator(rumor)) {
                if (!senderVerified) return;
                const rumorAge = Math.floor(Date.now() / 1000) - (rumor.created_at || 0);
                const parsed = this.parseTypingIndicator(rumor);
                const UA = window.NymUploadActivity;
                if (UA ? UA.isStale(rumorAge, parsed && parsed.ttl) : rumorAge > this._typingExpireMs / 1000) return;
                this.handleTypingIndicatorEvent(parsed, senderPubkey, senderVerified);
                if (!isOwn && parsed) this.recordUserActivity(senderPubkey, (rumor.created_at || 0) * 1000);
                return;
            }

            if (rumor.kind === 69420 && typeof this.handleOnceOpenedReceipt === 'function'
                && this.handleOnceOpenedReceipt(rumor, senderPubkey, senderVerified)) {
                return;
            }

            if (rumor.kind === 69420 && typeof this.handleKeepControl === 'function'
                && this.handleKeepControl(rumor, senderPubkey, senderVerified)) {
                return;
            }

            // Before any PM state so group receipts (no 'g' tag) don't create phantom 1:1 PMs.
            if (this.isNymReceipt(rumor)) {
                if (!senderVerified) return;
                const nymReceipt = this.parseNymReceipt(rumor);
                const receiptIds = (nymReceipt && nymReceipt.messageIds) || [];
                if (nymReceipt && receiptIds.length) {
                    const receiptType = nymReceipt.receiptType;
                    if (receiptType === 'read') this.recordUserActivity(senderPubkey, (rumor.created_at || 0) * 1000);
                    for (const rawId of receiptIds) {
                    const receiptId = rawId.toUpperCase();

                    let receiptMatched = false;
                    for (const [convKey, messages] of this.pmMessages) {
                        const msg = messages.find(m => m.nymMessageId?.toUpperCase() === receiptId);
                        if (msg && msg.isOwn) {
                            receiptMatched = true;
                            if (msg.isGroup && msg.groupId && typeof this._groupSenderAdmitted === 'function'
                                && !this._groupSenderAdmitted(msg.groupId, senderPubkey, null)) break;
                            const statusOrder = { sent: 0, delivered: 1, read: 2 };
                            if ((statusOrder[receiptType] || 0) >= (statusOrder[msg.deliveryStatus] || 0)) {
                                msg.deliveryStatus = receiptType;
                                this.pendingDMs.delete(msg.id);
                                this.persistPMMessages(convKey);

                                if (msg.isGroup && msg.nymMessageId && receiptType === 'read') {
                                    if (!this.groupMessageReaders.has(msg.nymMessageId)) {
                                        this.groupMessageReaders.set(msg.nymMessageId, new Map());
                                    }
                                    const readerNym = this.getNymFromPubkey(senderPubkey);
                                    this.groupMessageReaders.get(msg.nymMessageId).set(senderPubkey, readerNym);
                                    // Keyed by the receipt's conversation so it works regardless of which group is focused.
                                    if (this.channelDOMCache) this.channelDOMCache.delete(convKey);
                                    this.updateGroupReaderAvatars(msg.nymMessageId, convKey);
                                } else {
                                    const domId = msg.nymMessageId || msg.id;
                                    this._updateDeliveryStatusEl(domId, receiptType);
                                }
                            }
                            break;
                        }
                    }
                    // Receipt decrypted before its message; buffer it for when the message arrives.
                    if (!receiptMatched) this._bufferEarlyReceipt(receiptId, receiptType, senderPubkey);
                    }
                }
                return;
            }

            if (rumor.content?.startsWith('bitchat1:') && bitchatFrame) {
                const parsedEarly = bitchatFrame;
                if (parsedEarly.type === 0x02 || parsedEarly.type === 0x03) {
                    if (!senderVerified) return;
                    if (blockedPeer) return;
                    const receiptType = parsedEarly.type === 0x02 ? 'read' : 'delivered';
                    const receiptId = parsedEarly.messageId?.toUpperCase();

                    if (receiptType === 'read') this.recordUserActivity(senderPubkey, (rumor.created_at || 0) * 1000);

                    if (receiptId) {
                        let receiptMatched = false;
                        const peerKey = this.getPMConversationKey(senderPubkey);
                        const peerList = this.pmMessages.get(peerKey);
                        for (const [convKey, messages] of (peerList ? [[peerKey, peerList]] : [])) {
                            const msg = messages.find(m => m.bitchatMessageId?.toUpperCase() === receiptId);
                            if (msg && msg.isOwn) {
                                receiptMatched = true;
                                const statusOrder = { sent: 0, delivered: 1, read: 2 };
                                if ((statusOrder[receiptType] || 0) >= (statusOrder[msg.deliveryStatus] || 0)) {
                                    msg.deliveryStatus = receiptType;
                                    this.pendingDMs.delete(msg.id);
                                    this.persistPMMessages(convKey);
                                    const domId = msg.nymMessageId || msg.id;
                                    this._updateDeliveryStatusEl(domId, receiptType);
                                }
                                break;
                            }
                        }
                        if (!receiptMatched) this._bufferEarlyReceipt(receiptId, receiptType, senderPubkey);
                    }
                    return;
                }
            }

            // Kind 69420 is only receipts and typing (handled above); anything else is malformed.
            if (rumor.kind === 69420) {
                return;
            }

            const blockedSender = !isOwn && !!this.blockedUsers && this.blockedUsers.has(senderPubkey);
            if (blockedSender && !(typeof this._keepsBlockedGroupRumor === 'function' && this._keepsBlockedGroupRumor(rumor))) {
                if (typeof this._recordBlockedMemberKey === 'function') this._recordBlockedMemberKey(rumor, senderPubkey, senderVerified);
                if (!(typeof this._keepsBlockedChatRumor === 'function' && this._keepsBlockedChatRumor(rumor))) return;
            }

            if (senderVerified === true && rumor.kind === 14 && !blockedSender
                && !(rumor.tags || []).some(t => Array.isArray(t) && t[0] === 'g')) {
                const supportPeer = isOwn
                    ? (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string' && t[1] !== this.pubkey)?.[1]
                    : senderPubkey;
                if (supportPeer) this._notePmSupportToken(supportPeer, rumor);
            }

            // Archive only durable content; settings/signaling/typing/receipts already returned.
            const groupTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'g' && typeof t[1] === 'string');
            const dayKeyed = !!(window.NymCrypto.isPq3Payload && window.NymCrypto.isPq3Payload(event.content));
            if (!blockedSender && dayKeyed && this.keepsServerHistory()) this.fsKeep(event, seal);
            else if (!fromD1 && !blockedSender && !groupTag) this._archivePMEvent(event);

            if (!isOwn && !blockedSender && !groupTag && this._giNoMedia && this._giNoMedia.has(senderPubkey)) this._giReleaseMedia(senderPubkey);
            if (opts && typeof opts.releaseDecryptSlot === 'function') opts.releaseDecryptSlot();
            if (!isOwn && !blockedSender && !this.users.has(senderPubkey)) {
                if (groupTag && typeof this._giHoldMedia === 'function' && !(this.groupConversations && this.groupConversations.has(groupTag[1]) && !(this.leftGroups && this.leftGroups.has(groupTag[1])))) this._giHoldMedia(senderPubkey);
                if (!(typeof this._profileMissedRecently === 'function' && this._profileMissedRecently(senderPubkey))) {
                    const profileFetch = Promise.resolve(this.fetchProfileDirect(senderPubkey)).catch(() => { });
                    if (!fromD1) await profileFetch;
                }
            }

            // Route group messages before 1:1 PM logic.
            if (groupTag) {
                if (!senderVerified) return;
                await this.handleGroupMessage(rumor, event, senderPubkey, isOwn, senderVerified, isPqWrap, gap, fromD1);
                return;
            }

            if (rumor.kind === 7) {
                if (!senderVerified) return;
                if (!isOwn) this.recordUserActivity(senderPubkey, (rumor.created_at || 0) * 1000);
                const eTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'e' && t[1]);
                if (eTag) {
                    const reactionMessageId = eTag[1];
                    const emoji = rumor.content;
                    if (!this.isValidReactionEmoji(emoji)) { return; }
                    const actionTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'action');
                    const isRemoval = actionTag && actionTag[1] === 'remove';

                    const actionKey = `${reactionMessageId}:${emoji}:${senderPubkey}`;
                    const lastAction = this.reactionLastAction.get(actionKey);
                    const eventTs = rumor.created_at || 0;
                    if (lastAction && lastAction.ts > eventTs) { return; }
                    this.reactionLastAction.set(actionKey, { action: isRemoval ? 'remove' : 'add', ts: eventTs });
                    if (typeof this._bitchatRxYield === 'function') this._bitchatRxYield(reactionMessageId, emoji, senderPubkey, event.id);

                    if (isRemoval) {
                        const msgReactions = this.reactions.get(reactionMessageId);
                        if (msgReactions && msgReactions.has(emoji)) {
                            msgReactions.get(emoji).delete(senderPubkey);
                            if (msgReactions.get(emoji).size === 0) msgReactions.delete(emoji);
                            if (msgReactions.size === 0) this.reactions.delete(reactionMessageId);
                        }
                        this.persistReactions(reactionMessageId);
                        this.updateMessageReactions(reactionMessageId);
                    } else {
                        const reactorNym = this.getNymFromPubkey(senderPubkey);
                        if (!this.reactions.has(reactionMessageId)) this.reactions.set(reactionMessageId, new Map());
                        const msgReactions = this.reactions.get(reactionMessageId);
                        if (!msgReactions.has(emoji)) msgReactions.set(emoji, new Map());
                        msgReactions.get(emoji).set(senderPubkey, reactorNym);
                        this.persistReactions(reactionMessageId);
                        this.updateMessageReactions(reactionMessageId);

                        if (senderPubkey !== this.pubkey) {
                            this._notifyPmReactionToOurMessage(reactionMessageId, emoji, senderPubkey, event, rumor);
                        }
                    }
                    // Drop the cached render so the reaction shows after a channel switch.
                    if (!document.querySelector(`[data-message-id="${CSS.escape(reactionMessageId)}"]`)) {
                        for (const [key, msgs] of this.pmMessages.entries()) {
                            if (msgs.some(m => m.id === reactionMessageId || m.nymMessageId === reactionMessageId)) {
                                this.channelDOMCache.delete(key);
                                break;
                            }
                        }
                    }
                }
                return;
            }

            if (rumor.kind === 9735) {
                if (!senderVerified) return;
                if (typeof this.handlePrivateScrupleZap === 'function' && this.handlePrivateScrupleZap(rumor, senderPubkey, event.id)) return;
                if (typeof this.handlePrivateEcashZap === 'function' && this.handlePrivateEcashZap(rumor, senderPubkey, event.id)) return;
                const eTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'e' && t[1]);
                const boltTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'bolt11' && t[1]);
                if (!eTag) {
                    this._handlePrivateProfileZap(rumor, senderPubkey, event.id);
                    return;
                }
                if (boltTag) {
                    const zapMessageId = eTag[1];
                    const amount = this.parseAmountFromBolt11(boltTag[1]);
                    const dedupKey = 'b:' + boltTag[1].toLowerCase();
                    const existing = this.zaps.get(zapMessageId);
                    if (amount && !(existing && existing.receipts.has(dedupKey))) {
                        const isLive = (Date.now() - ((rumor.created_at || 0) * 1000)) <= 10000;
                        this._recordMessageZap(zapMessageId, senderPubkey, amount, dedupKey, isLive, senderVerified);

                        const pTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
                        if (senderPubkey !== this.pubkey && pTag && pTag[1] === this.pubkey) {
                            this._notifyZapToOurMessage(zapMessageId, amount, senderPubkey, { id: event.id, created_at: rumor.created_at, wrapped: true });
                        }
                    }
                }
                return;
            }

            if (typeof this._dpHandleControl === 'function'
                && this._dpHandleControl(rumor, senderPubkey, null, senderVerified)) return;

            const rumorPTags = (rumor.tags || []).filter(t => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string').map(t => t[1]);
            let peerPubkey = null;
            if (isOwn) {
                peerPubkey = rumorPTags.find(pk => pk !== this.pubkey) || rumorPTags[0] || null;
            } else {
                peerPubkey = senderPubkey;
            }
            if (!peerPubkey) return; // can't place the message without a peer

            if (this.verifiedBot && peerPubkey === this.verifiedBot.pubkey) {
                const clearedAt = this._getBotPmClearedAt();
                if (clearedAt && (rumor.created_at || 0) <= clearedAt) return;
            }

            // Stale relay backlog must not resurrect a conversation the user just deleted.
            let reopenClosed = false;
            if (this.closedPMs.has(peerPubkey)) {
                const closedAt = this.closedPMTimes?.get(peerPubkey) || 0;
                const msgTs = Math.floor(rumor.created_at || 0);
                if (msgTs > closedAt) reopenClosed = true;
                else return;
            }

            const conversationKey = this.getPMConversationKey(peerPubkey);
            if (!this.pmMessages.has(conversationKey)) this.pmMessages.set(conversationKey, []);

            let list = this.pmMessages.get(conversationKey);
            if (typeof this._msgListHas === 'function' ? this._msgListHas(list, event.id) : list.some(m => m.id === event.id)) return;

            const nowSec = Math.floor(Date.now() / 1000);
            const originalTsSec = Math.floor(rumor.created_at) || nowSec;
            let tsSec = originalTsSec;

            // Guard against clock skew: no future messages.
            if (tsSec > nowSec) tsSec = Math.min(nowSec, Math.floor(this._stableClampMs(event.id, tsSec * 1000) / 1000));

            const parsed = bitchatFrame;

            if (!parsed || parsed.type !== 0x01) return;

            let messageContent = parsed.content;
            if (window.NymBitchatFrame && window.NymBitchatFrame.isMediaMarker(messageContent)) {
                const mediaNote = typeof window.NymBitchatFrame.mediaNoteFromMarker === 'function'
                    ? window.NymBitchatFrame.mediaNoteFromMarker(messageContent) : null;
                if (mediaNote) {
                    messageContent = mediaNote;
                } else {
                    const placeholder = "[Bitchat photo or voice note. Nymchat can't open it.]";
                    messageContent = typeof this.uiText === 'function' ? this.uiText(placeholder) : placeholder;
                }
            }

            // Drop raw ciphertext from other NIP-17 implementations; exempt our own self-wraps.
            if (!isOwn && messageContent && messageContent.length > 80 &&
                !/\s/.test(messageContent) && /^[A-Za-z0-9+/=_-]+$/.test(messageContent) &&
                !/^(lnbc|lnurl|lntb|lntbs|cashu|scash|npub1|nsec1|nprofile1|nevent1|naddr1|note1|bc1|tb1|bitcoin:)/i.test(messageContent)) {
                return;
            }

            const longPart = window.NymLongText ? window.NymLongText.partOf(rumor.tags) : null;
            if (longPart && (isOwn || (senderVerified === true && typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(senderPubkey)))) {
                const joined = this._botLongJoin(senderPubkey, longPart, messageContent);
                if (joined === null) return;
                messageContent = joined;
                if (typeof this._pmBlockedText === 'function' && this._pmBlockedText(senderPubkey, messageContent, senderVerified)) return;
            }

            if (!messageContent || !messageContent.trim()) return;

            const bitchatRx = rumor.kind === 14 && window.BitchatReact
                && !(rumor.tags || []).some(t => Array.isArray(t) && t[0] === 'g')
                ? window.BitchatReact.parse(messageContent) : null;
            if (bitchatRx) {
                if (isOwn || blockedSender) return;
                if (this.settings.acceptPMs === 'disabled' || (this.settings.acceptPMs === 'friends' && !this.isFriend(senderPubkey))) return;
                const rxId = 'dm:' + String(event.id).toUpperCase();
                if (parsed.messageId && this.bitchatUsers.has(senderPubkey) && !(this._bitchatRxIds && this._bitchatRxIds.has(rxId))) this.sendBitchatReceipt(parsed.messageId, 0x03, senderPubkey);
                if (!window.BitchatReact.isStrictReactionEmoji(bitchatRx.emoji)) return;
                this._bitchatRxTake({ id: rxId, pubkey: senderPubkey, created_at: tsSec, shortId: bitchatRx.shortId, emoji: bitchatRx.emoji, key: conversationKey, nym: '' });
                return;
            }

            const pmEditTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'edit' && t[1]);
            if (pmEditTag) {
                if (!senderVerified) return;
                const originalId = pmEditTag[1];
                if (this.handleIncomingPMEdit(originalId, messageContent, senderPubkey, conversationKey, senderVerified, tsSec, (rumor && rumor.id) || '') === 'held') this._unmarkHeldEditWrap(event.id);
                return;
            }

            // Dual-wrapped duplicates: match on the shared `x` nymMessageId, else sender + content + close timestamp.
            const nymMsgIdFromRumor = this.getNymMessageId(rumor);
            const botReplyTo = (!isOwn && this.isVerifiedBot(senderPubkey) && typeof this.botReplyToFromRumor === 'function')
                ? (this.botReplyToFromRumor(rumor) || (opts && opts.botReplyTo) || null)
                : null;
            let dupMsg = null;
            if (nymMsgIdFromRumor) {
                dupMsg = list.find(m => m.pubkey === senderPubkey && m.nymMessageId === nymMsgIdFromRumor);
            }
            let absorbed = null;
            if (!dupMsg) {
                const pmKeyOf = (m) => ({
                    pubkey: m.pubkey, content: m.content, createdAt: m.timestamp?.getTime() / 1000 || 0, nymId: m.nymMessageId || '', replyTo: m.replyTo || ''
                });
                const incoming = { pubkey: senderPubkey, content: messageContent, createdAt: tsSec, nymId: nymMsgIdFromRumor || '', replyTo: botReplyTo || '' };
                const NV = window.NymNotifyView;
                dupMsg = list.find(m => NV.samePm(incoming, pmKeyOf(m)));
                if (!dupMsg && !isOwn && typeof NV.pmPiece === 'function') {
                    if (!nymMsgIdFromRumor) {
                        if (list.some(m => m.senderVerified === true && NV.pmPiece(incoming, pmKeyOf(m)))) return;
                    } else if (senderVerified === true) {
                        const pieces = list.filter(m => NV.pmPiece(pmKeyOf(m), incoming));
                        if (pieces.length) {
                            absorbed = this._pmTakePieces(list, pieces, conversationKey);
                            dupMsg = absorbed.host;
                        }
                    }
                }
            }
            if (dupMsg) {
                let needsRerender = false;
                const dupMayRewrite = senderVerified === true || dupMsg.senderVerified !== true;
                if (dupMayRewrite && !dupMsg.nymMessageId && nymMsgIdFromRumor) {
                    // Reactions follow the message to its nymMessageId, the ID the DOM renders with.
                    this._migrateReactionKey(dupMsg.id, nymMsgIdFromRumor);
                    dupMsg.nymMessageId = nymMsgIdFromRumor;
                    if (typeof this._msgIndexRekey === 'function') this._msgIndexRekey(list, dupMsg);
                    if (typeof this._notifRekey === 'function') {
                        if (absorbed) this._notifRekey([dupMsg.id].concat(absorbed.ids), nymMsgIdFromRumor, messageContent, this._quotedFromTags(rumor.tags));
                        else this._notifRekey(dupMsg.id, nymMsgIdFromRumor);
                    }
                    const oldEl = document.querySelector(`[data-message-id="${dupMsg.id}"]`);
                    if (oldEl) {
                        oldEl.dataset.messageId = nymMsgIdFromRumor;
                    }
                    this.updateMessageReactions(nymMsgIdFromRumor);
                    needsRerender = true;
                }
                // Prefer longer content; an older sender may have truncated the bitchat copy.
                if (dupMayRewrite && messageContent && messageContent.length > (dupMsg.content || '').length
                    && (!window.NymChatTools || window.NymChatTools.copyRewrites(dupMsg, messageContent))) {
                    dupMsg.content = messageContent;
                    if (typeof this._unreadStale === 'function') this._unreadStale();
                    needsRerender = true;
                }
                // Never for our own sent message.
                if (isPqWrap && !dupMsg.pqEncrypted && !dupMsg.isOwn) {
                    dupMsg.pqEncrypted = true;
                    dupMsg.pqRoot = this.pqSealIsRootSeeded(peerPubkey);
                    // Flip the shield immediately in case the classical copy rendered first.
                    if (typeof this.refreshMessagePqBadge === 'function') {
                        this.refreshMessagePqBadge(dupMsg.nymMessageId || dupMsg.id);
                    }
                    needsRerender = true;
                }
                if (senderVerified === true && dupMsg.senderVerified !== true) {
                    dupMsg.senderVerified = true;
                    // Flip the lock immediately so the verified copy wins over an unverified Bitchat copy.
                    this._setMessageVerifiedDOM(dupMsg.nymMessageId || dupMsg.id, true);
                    this._recordMsgVerification(dupMsg.nymMessageId, true);
                    needsRerender = true;
                }
                if (needsRerender) {
                    this.channelDOMCache.delete(conversationKey);
                    this.persistPMMessages(conversationKey);
                }
                if (absorbed) this._pmShowWhole(dupMsg);
                else if (nymMsgIdFromRumor) this._pmReleasePiece(dupMsg);
                return;
            }

            const invitedChannel = window.NymContentFilter ? window.NymContentFilter.inviteChannel(messageContent) : '';
            if (invitedChannel && this.isChannelBlocked(invitedChannel, invitedChannel)) return;

            if (!isOwn && this.settings.acceptPMs !== 'enabled') {
                if (this.settings.acceptPMs === 'disabled') return;
                if (this.settings.acceptPMs === 'friends' && !this.isFriend(senderPubkey)) return;
            }

            const sentNameTag = isOwn ? null : (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'n' && typeof t[1] === 'string' && t[1].trim());
            if (sentNameTag && (senderVerified || await this._sealBindsSender(seal, rumor))) {
                this._noteTaggedName(senderPubkey, sentNameTag[1], Math.floor(rumor.created_at || 0));
            }

            const senderName = this.getNymFromPubkey(senderPubkey);

            // Split a leading <think> block into its own field for previews and a collapsible section.
            let botThinking = null;
            if (this.isVerifiedBot(senderPubkey)) {
                const tm = /^\s*<think>([\s\S]*?)<\/think>\s*/i.exec(messageContent);
                if (tm && messageContent.slice(tm[0].length).trim()) {
                    botThinking = tm[1].trim();
                    messageContent = messageContent.slice(tm[0].length);
                }
            }

            const nymMsgId = nymMsgIdFromRumor;

            const pmFileOffer = senderVerified ? this.parseFileOfferTag(rumor.tags, senderPubkey) : null;

            // Our own archive copy is sealed to our key, so ask the recipient's plan instead of trusting isPqWrap.
            const pmIsPq = isOwn ? !!this.pqLayeredKeyFor(peerPubkey) : isPqWrap;
            if (isOwn && !pmIsPq && this.isVerifiedBot(peerPubkey)) this._pqOwnLater(peerPubkey, [event.id, nymMsgId]);

            const gifterTag = !isOwn && this.isVerifiedBot(senderPubkey)
                ? (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'gifter' && /^[0-9a-f]{64}$/i.test(String(t[1] || '')))
                : null;

            const msg = {
                id: event.id,
                author: isOwn ? this.nym : senderName,
                nameAt: isOwn || typeof this._nameAtFor !== 'function' ? undefined : this._nameAtFor(senderPubkey, senderName),
                pubkey: senderPubkey,
                content: messageContent,
                created_at: tsSec,
                _originalCreatedAt: originalTsSec,
                _ms: this._extractEventMs(rumor, tsSec),
                _seq: ++this._msgSeq,
                timestamp: new Date(tsSec * 1000),
                isOwn,
                isPM: true,
                conversationKey,
                conversationPubkey: peerPubkey,
                eventKind: 1059,
                isHistorical: gapStale || this._isGiftWrapBacklog(tsSec),
                senderVerified,
                // Confidentiality, orthogonal to senderVerified.
                pqEncrypted: pmIsPq,
                pqRoot: pmIsPq && this.pqSealRootVerdict(peerPubkey) === true,
                isFileOffer: !!pmFileOffer,
                fileOffer: pmFileOffer,
                thinking: botThinking || undefined,
                anonWrap: anonCandidates.length ? true : undefined,
                bitchatMessageId: parsed.messageId,  // For sending Bitchat read receipts
                nymMessageId: nymMsgId,  // For sending Nymchat read receipts
                rumorId: this._pmRumorId(rumor),
                bitchatMid: this._pmBitchatMid(rumor),
                threadRoot: (typeof this.threadRootFromRumorTags === 'function')
                    ? this.threadRootFromRumorTags(rumor.tags) : null,
                replyTo: botReplyTo || undefined,
                deliveryStatus: isOwn ? 'sent' : undefined,
                expiresAt: (window.NymChatTools && window.NymChatTools.wrapExpiration(event.tags)) || undefined,
                people: gifterTag ? [String(gifterTag[1]).toLowerCase()] : undefined,
                quoted: typeof this._quotedFromTags === 'function' && this._quotedFromTags(rumor.tags).length ? this._quotedFromTags(rumor.tags) : undefined
            };
            if (rumorHidden) this._holdEmojiTags(msg, rumor.tags);
            if (botReplyTo && typeof this._botReplyAnchor === 'function') this._botReplyAnchor(list, msg);
            // The announcement may still be in flight; fill the verdict in later.
            if (pmIsPq && !blockedSender) {
                this.pqResolveRootVerdict(peerPubkey, nymMsgId || msg.id,
                    (v) => { msg.pqRoot = v; });
            } else if (pmIsPq && !isOwn && this.pqSealRootVerdict(peerPubkey) === null) {
                msg.pqPending = true;
            }
            this._recordMsgVerification(nymMsgId, senderVerified);

            const pmHidden = !isOwn && typeof this.isContentHidden === 'function' && this.isContentHidden(msg);
            if (!isOwn && !pmHidden && typeof this._nameFromChannels === 'function' && this._nameFromChannels(senderPubkey)) {
                msg.author = this.getNymFromPubkey(senderPubkey);
                msg.nameAt = typeof this._nameAtFor === 'function' ? this._nameAtFor(senderPubkey, msg.author) : undefined;
            }
            if (reopenClosed && !pmHidden) {
                this.closedPMs.delete(peerPubkey);
                if (this.closedPMTimes) this.closedPMTimes.delete(peerPubkey);
                try { localStorage.setItem('nym_closed_pms', JSON.stringify([...this.closedPMs])); } catch { }
                try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(this.closedPMTimes || new Map()))); } catch { }
                if (msg.anonWrap || this._readMarkQuiet(peerPubkey)) this._pmQuietReopen(peerPubkey);
                else this._debouncedNostrSettingsSave();
            }

            if (typeof this._applyPendingEdit === 'function') this._applyPendingEdit(msg);
            if (this._botThreadForeign(msg, list)) {
                this._holdBotThreadOrphan(msg);
                return;
            }
            if (typeof this._gtAbsorbLive === 'function' && this._gtAbsorbLive(msg, list)) return;
            if (typeof this._msgListAdd === 'function') this._msgListAdd(list, msg);
            else { list.push(msg); list.sort((a, b) => this._compareMessages(a, b)); }
            if (list.length > this.pmStorageLimit || (blockedSender && this._blockedOverCap(list))) list = this._storeTrim(list, this.pmStorageLimit, undefined, true);
            this.pmMessages.set(conversationKey, list);
            if (this._bitchatRxOrphans && this._bitchatRxOrphans.size) this._bitchatRxRetry(conversationKey, msg);
            this._adoptBotThreadOrphans(msg, conversationKey);
            this.persistPMMessages(conversationKey);
            if (isOwn) this._applyEarlyReceipt(msg, conversationKey);

            if (!isOwn && !pmHidden && parsed.messageId && this.bitchatUsers.has(senderPubkey)) {
                this.sendBitchatReceipt(parsed.messageId, 0x03, senderPubkey); // 0x03 = DELIVERED
            }

            if (!isOwn && !pmHidden && nymMsgId && this.nymUsers.has(senderPubkey)) {
                this.sendNymReceipt(nymMsgId, 'delivered', senderPubkey);
            }

            if (pmHidden) return;

            const peerName = this.getNymFromPubkey(peerPubkey);
            this.addPMConversation(peerName, peerPubkey, tsSec * 1000, !!msg.anonWrap);
            this.movePMToTop(peerPubkey, tsSec * 1000);

            if (!isOwn) {
                if (senderVerified) this.recordUserActivity(senderPubkey, tsSec * 1000);
                const convTypers = this.typingUsers.get(conversationKey);
                if (convTypers && convTypers.has(senderPubkey)) {
                    const entry = convTypers.get(senderPubkey);
                    if (entry.timeout) clearTimeout(entry.timeout);
                    convTypers.delete(senderPubkey);
                    this.renderTypingIndicator();
                }
            }

            // Collapsed thread replies must neither advance the read watermark nor count as seen.
            const pmThreadHidden = typeof this._threadReplyHidden === 'function' &&
                this._threadReplyHidden(msg);
            const pmHistorical = () => (gap ? tsSec < gap.floorSec : (msg.isHistorical || Date.now() - (tsSec * 1000) > 30000));
            const pmLive = () => !gap && !pmHistorical();
            const pmUnreadTs = () => window.NymNotifyView.readTs(msg.created_at, Math.floor(Date.now() / 1000), pmLive());
            const notifyForPM = () => {
                if (gapStale) return;
                if (this.blockedUsers.has(peerPubkey) || this.hasBlockedKeyword(msg.content, msg.author, peerPubkey)) return;
                // `threadNotifyMentionsOnly` applies to PM threads too.
                if (this._threadReplySuppressed(msg)) return;
                const treatAsHistorical = pmHistorical();
                const pmAlert = window.NymNotifyView.alertId({ x: msg.nymMessageId, id: msg.id });
                const pmChannelInfo = {
                    type: 'pm',
                    nym: msg.author,
                    pubkey: peerPubkey,
                    id: conversationKey,
                    eventId: pmAlert.eventId,
                    ...(pmAlert.stable ? { stableId: true } : {}),
                    // Names the thread in the bell footer ("PM thread").
                    ...(msg.threadRoot && this.threadsEnabled()
                        ? { inThread: true, threadRoot: msg.threadRoot } : {}),
                    ...(Array.isArray(msg.quoted) && msg.quoted.length ? { quoted: msg.quoted.slice() } : {})
                };
                if (!treatAsHistorical) {
                    this.showNotification(`PM from ${msg.author}`, msg.content, pmChannelInfo, tsSec * 1000);
                } else {
                    this._addNotificationToHistory(`PM from ${msg.author}`, msg.content, pmChannelInfo, tsSec * 1000);
                }
            };
            const pmAlertNow = (bumpUnread) => {
                if (typeof this.isContentHidden === 'function' && this.isContentHidden(msg)) return;
                const before = (this.unreadCounts && this.unreadCounts.get(conversationKey)) || 0;
                bumpUnread();
                msg._pmUnreadBump = ((this.unreadCounts && this.unreadCounts.get(conversationKey)) || 0) > before;
                msg._pmAlerted = true;
                notifyForPM();
            };
            const pmHold = !isOwn && !gapStale && this._pmHoldsPiece(msg, list);
            const pmArrivedUnread = () => {
                const bump = () => this.updateUnreadCount(conversationKey, pmUnreadTs(), pmLive());
                return typeof this._cnArrived === 'function' ? this._cnArrived(conversationKey, msg, bump) : bump();
            };
            const pmAlertFor = (bumpUnread) => {
                if (pmHold) this._pmHoldPiece(msg, () => pmAlertNow(bumpUnread));
                else pmAlertNow(bumpUnread);
            };
            if (this.inPMMode && this.currentPM === peerPubkey && document.hidden) {
                this.displayMessage(msg);
                if (!isOwn && !gapStale) {
                    pmAlertFor(pmArrivedUnread);
                }
            } else if (this.inPMMode && this.currentPM === peerPubkey) {
                this.displayMessage(msg);
                this._scheduleScrollToBottom();
                if (typeof this._markChannelRead === 'function' && !pmThreadHidden) {
                    this._markChannelRead(conversationKey, msg.created_at);
                }
                if (!isOwn && pmThreadHidden) notifyForPM();
                // Mark it so openPM doesn't re-send the receipt.
                if (!isOwn) {
                    let sent = false;
                    if (parsed.messageId && this.bitchatUsers.has(senderPubkey)) {
                        this.sendBitchatReceipt(parsed.messageId, 0x02, senderPubkey); // 0x02 = READ
                        sent = true;
                    }
                    if (nymMsgId && this.nymUsers.has(senderPubkey)) {
                        this.sendNymReceipt(nymMsgId, 'read', senderPubkey);
                        sent = true;
                    }
                    if (sent) msg.readReceiptSent = true;
                    if (!msg.anonWrap) this.recordOwnActivity();
                }
            } else {
                // Column view: render into the conversation's open column even when unfocused.
                const cvShown = this._cvActive && this._cvListForKey(conversationKey);
                if (cvShown) this.displayMessage(msg);
                // Leave the cached DOM; loadPMMessages appends new messages to the cached fragment.
                if (!isOwn && !gapStale) {
                    pmAlertFor(() => {
                        const cvNow = this._cvActive && this._cvListForKey(conversationKey);
                        if (!(cvNow && this._cvMarkColumnRead(conversationKey))) pmArrivedUnread();
                    });
                }
            }
        } catch (err) {
        } finally {
            // Never reached _noteWrapDecrypted, so release it for the next delivery.
            if (this._pmWrapAttempted && event && event.id
                && !(this._decryptedWrapIds && this._decryptedWrapIds.has(event.id))) {
                this._pmWrapAttempted.delete(event.id);
            }
        }
    },

    _pmHoldsPiece(msg, list) {
        if (!msg || msg.isOwn || msg.nymMessageId) return false;
        const NV = window.NymNotifyView;
        if (!NV || typeof NV.pmOpenPiece !== 'function') return false;
        if (NV.pmOpenPiece(msg.content)) return true;
        const holds = this._pmPieceHolds;
        if (!holds || !holds.size) return false;
        return (list || []).some(m => m !== msg && holds.has(m) && m.pubkey === msg.pubkey
            && Math.abs((m.created_at || 0) - (msg.created_at || 0)) < 5);
    },

    _pmHoldPiece(msg, run) {
        if (!this._pmPieceHolds) this._pmPieceHolds = new Map();
        const NV = window.NymNotifyView;
        const t = setTimeout(() => this._pmReleasePiece(msg), (NV && NV.PIECE_HOLD_MS) || 3000);
        this._pmPieceHolds.set(msg, { t, run });
        if (typeof this._unreadDrop === 'function' && this.pmMessages) this._unreadDrop(this.pmMessages.get(msg.conversationKey));
    },

    _pmReleasePiece(msg, drop) {
        const holds = this._pmPieceHolds;
        const h = holds && holds.get(msg);
        if (!h) return false;
        clearTimeout(h.t);
        holds.delete(msg);
        if (typeof this._unreadDrop === 'function' && this.pmMessages) this._unreadDrop(this.pmMessages.get(msg.conversationKey));
        const list = this.pmMessages && this.pmMessages.get(msg.conversationKey);
        if (!drop && list && list.indexOf(msg) >= 0) h.run();
        return true;
    },

    _pmTakePieces(list, pieces, conversationKey) {
        const host = pieces.find(m => m._pmAlerted) || pieces[0];
        const ids = [];
        let bumps = 0;
        for (const p of pieces) {
            if (p === host) continue;
            this._pmReleasePiece(p, true);
            const i = list.indexOf(p);
            if (i >= 0) list.splice(i, 1);
            if (this._msgIndex) this._msgIndex.delete(list);
            ids.push(p.id);
            if (p._pmUnreadBump) bumps++;
            const el = typeof this.findMessageElementAnywhere === 'function' ? this.findMessageElementAnywhere(p.id) : null;
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        if (bumps && this.unreadCounts) {
            const count = Math.max(0, (this.unreadCounts.get(conversationKey) || 0) - bumps);
            this._setUnreadCount(conversationKey, count);
            if (typeof this._renderUnreadBadge === 'function') this._renderUnreadBadge(conversationKey, count);
            if (typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts();
        }
        this.persistPMMessages(conversationKey);
        return { host, ids };
    },

    _pmShowWhole(msg) {
        this._pmReleasePiece(msg);
        for (const id of [msg.id, msg.nymMessageId]) {
            const el = id && typeof this.findMessageElementAnywhere === 'function' ? this.findMessageElementAnywhere(id) : null;
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        this.channelDOMCache.delete(msg.conversationKey);
        this.displayMessage(msg);
    },

    _sendPmReadReceipts(conversationKey) {
        const pmMsgs = this.pmMessages.get(conversationKey) || [];
        for (const msg of pmMsgs) {
            if (msg.isOwn || msg.readReceiptSent) continue;
            if (typeof this.isContentHidden === 'function' && this.isContentHidden(msg)) continue;
            let sent = false;
            if (msg.bitchatMessageId && (this.bitchatUsers.has(msg.pubkey) || !msg.nymMessageId)) {
                this.sendBitchatReceipt(msg.bitchatMessageId, 0x02, msg.pubkey);
                sent = true;
            }
            if (msg.nymMessageId) {
                this.sendNymReceipt(msg.nymMessageId, 'read', msg.pubkey);
                sent = true;
            }
            if (sent) msg.readReceiptSent = true;
        }
    },

    _markOpenConversationReadOnReturn() {
        if (this._cvActive || this.userScrolledUp) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        let key = null;
        if (this.inPMMode) {
            if (this.currentGroup) key = this.getGroupConversationKey(this.currentGroup);
            else if (this.currentPM) key = this.getPMConversationKey(this.currentPM);
        } else {
            key = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        }
        if (!key) return;
        if (!((this.unreadCounts && this.unreadCounts.get(key)) > 0)) {
            if (typeof this._convHasUnreadNotif === 'function' && this._convHasUnreadNotif(key)) {
                this._markConversationNotificationsSeen(key, Math.floor(Date.now() / 1000));
            }
            return;
        }
        this.clearUnreadCount(key);
        if (this.inPMMode && this.currentPM && !this.currentGroup) this._sendPmReadReceipts(key);
    },

    getPMConversationKey(otherPubkey) {
        const keys = [this.pubkey, otherPubkey].sort();
        return `pm-${keys.join('-')}`;
    },

    // Only durable (logged-in) identities mirror PMs to D1 for cross-device restore.
    _pmArchiveAllowed() {
        if (!this.pubkey) return false;
        if (!this._getApiHost || !this._getApiHost()) return false;
        if (typeof isNostrLoggedIn === 'function' && !isNostrLoggedIn()) return false;
        return true;
    },

    _pmDepositAllowed() {
        return !!this.pubkey && !!(this._getApiHost && this._getApiHost());
    },

    _archivePMEvent(event) {
        if (!event || typeof event.id !== 'string') return;
        if (!this._pmArchiveAllowed()) return;
        // The server only stores wraps addressed to the authenticated pubkey.
        const addressedToMe = (event.tags || []).some(t =>
            Array.isArray(t) && t[0] === 'p' && t[1] === this.pubkey);
        if (!addressedToMe) return;
        if (typeof this.fsKeep === 'function' && window.NymCrypto.isPq3Payload(event.content) && this.keepsServerHistory()) return this.fsKeep(event);
        if (!this._pmArchivedIds) this._pmArchivedIds = new Set();
        if (this._pmArchivedIds.has(event.id)) return;
        this._pmArchivedIds.add(event.id);
        if (this._pmArchivedIds.size > 6000) {
            this._pmArchivedIds = new Set(Array.from(this._pmArchivedIds).slice(-4000));
        }
        if (!this._pmArchiveQueue) this._pmArchiveQueue = [];
        this._pmArchiveQueue.push(event);
        if (this._pmArchiveQueue.length > 300) this._pmArchiveQueue.shift();
        if (this._pmArchiveFlushTimer) return;
        this._pmArchiveFlushTimer = setTimeout(() => {
            this._pmArchiveFlushTimer = null;
            this._flushPMArchive();
        }, 4000);
    },

    async _flushPMArchive() {
        if (!this._pmArchiveQueue || this._pmArchiveQueue.length === 0) return;
        const batch = this._pmArchiveQueue.splice(0, 100);
        try {
            await this._storageApiRequest('pm-put', { events: batch });
        } catch (_) {
            // Best-effort: drop on failure rather than risk an upload loop.
        }
        if (this._pmArchiveQueue.length > 0 && !this._pmArchiveFlushTimer) {
            this._pmArchiveFlushTimer = setTimeout(() => {
                this._pmArchiveFlushTimer = null;
                this._flushPMArchive();
            }, 4000);
        }
    },

    _redactLater(messageId, claim) {
        if (!messageId || !this.activeCosmetics || !this.activeCosmetics.has('cosmetic-redacted')) return;
        if (!this._redactIds) this._redactIds = new Set();
        if (this._redactIds.has(messageId)) return;
        this._redactIds.add(messageId);
        setTimeout(() => { this._redactIds.delete(messageId); this.publishDeletionEvent(messageId, 1059, claim); }, 600000);
    },

    // Deposited into the recipient's D1 inbox so they can restore it even if offline when sent.
    _depositPMEvent(event, tier) {
        if (!event || typeof event.id !== 'string') return;
        if (!this._pmDepositAllowed()) return;
        const pTag = (event.tags || []).find(t =>
            Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string');
        if (!pTag || pTag[1] === this.pubkey) return;
        if (!this._pmDepositedIds) this._pmDepositedIds = new Set();
        if (this._pmDepositedIds.has(event.id)) return;
        this._pmDepositedIds.add(event.id);
        if (this._pmDepositedIds.size > 6000) {
            this._pmDepositedIds = new Set(Array.from(this._pmDepositedIds).slice(-4000));
        }
        if (!this._pmDepositQueue) this._pmDepositQueue = [];
        const t = tier === 0 || tier === 1 || tier === 2 ? tier : 0;
        this._pmDepositSeq = (this._pmDepositSeq || 0) + 1;
        this._pmDepositQueue.push({ ev: event, tier: t, seq: this._pmDepositSeq, at: Date.now(), tries: 0, pk: this.pubkey });
        this._pmDepositEnforceCap();
        this._pmDepositPersistSoon();
        if (this._pmDepositFlushTimer) return;
        this._pmDepositFlushTimer = setTimeout(() => {
            this._pmDepositFlushTimer = null;
            this._flushPMDeposit();
        }, this._pmDepositDelay(false));
    },

    _pmDepositW() {
        return (typeof self !== 'undefined' && self.NymWrapOutbox) || (typeof window !== 'undefined' && window.NymWrapOutbox) || null;
    },

    _pmDepositEnforceCap() {
        const q = this._pmDepositQueue;
        const cap = this.MAX_PM_DEPOSIT_QUEUE || 600;
        if (!q || q.length <= cap) return;
        const W = this._pmDepositW();
        let gone;
        if (W) {
            gone = new Set(W.queueEvict(q.map(e => ({ id: e.ev.id, tier: e.tier, seq: e.seq })), cap).evicted);
        } else {
            gone = new Set(q.slice(0, q.length - cap).map(e => e.ev.id));
        }
        this._pmDepositQueue = q.filter(e => !gone.has(e.ev.id));
        this._pmDepositDropped = (this._pmDepositDropped || 0) + gone.size;
        if (!this._pmDepositDropWarnTs || Date.now() - this._pmDepositDropWarnTs > 30000) {
            this._pmDepositDropWarnTs = Date.now();
            console.warn('[PM] deposit queue full; dropped', this._pmDepositDropped, 'wraps');
        }
    },

    _pmDepositPersistSoon() {
        if (this._pmDepositPersistTimer) return;
        this._pmDepositPersistTimer = setTimeout(() => {
            this._pmDepositPersistTimer = null;
            this._pmDepositPersist();
        }, this.PM_DEPOSIT_PERSIST_MS || 300);
    },

    async _pmDepositPersist() {
        if (typeof this._cachePut !== 'function' || !this.pubkey) return;
        const entries = (this._pmDepositInflight || []).concat(this._pmDepositQueue || [])
            .filter(e => e.pk === this.pubkey)
            .map(e => ({ ev: e.ev, tier: e.tier, seq: e.seq, at: e.at, tries: e.tries }));
        try {
            if (entries.length) await this._cachePut('meta', { key: 'pmDepositQueue', pubkey: this.pubkey, entries });
            else if (typeof this._cacheDelete === 'function') await this._cacheDelete('meta', 'pmDepositQueue');
        } catch (_) { }
    },

    async _restorePMDepositQueue() {
        if (!this._pmDepositAllowed() || typeof this._cacheGetAll !== 'function') return 0;
        let row = null;
        try {
            const meta = await this._cacheGetAll('meta');
            row = (meta || []).find(m => m && m.key === 'pmDepositQueue') || null;
        } catch (_) { row = null; }
        if (!row || row.pubkey !== this.pubkey || !Array.isArray(row.entries)) return 0;
        const maxAge = this.PM_DEPOSIT_MAX_AGE_MS || 7 * 24 * 60 * 60 * 1000;
        const now = Date.now();
        if (!this._pmDepositQueue) this._pmDepositQueue = [];
        if (!this._pmDepositedIds) this._pmDepositedIds = new Set();
        const have = new Set(this._pmDepositQueue.map(e => e.ev.id));
        let added = 0;
        for (const e of row.entries) {
            if (!e || !e.ev || typeof e.ev.id !== 'string' || have.has(e.ev.id)) continue;
            if (!(now - (Number(e.at) || 0) <= maxAge)) continue;
            have.add(e.ev.id);
            this._pmDepositedIds.add(e.ev.id);
            this._pmDepositSeq = Math.max(this._pmDepositSeq || 0, Number(e.seq) || 0);
            this._pmDepositQueue.push({ ev: e.ev, tier: e.tier === 0 || e.tier === 1 || e.tier === 2 ? e.tier : 1, seq: Number(e.seq) || 0, at: Number(e.at) || now, tries: Number(e.tries) || 0, pk: this.pubkey });
            added++;
        }
        if (!added) return 0;
        this._pmDepositEnforceCap();
        if (!this._pmDepositFlushTimer) {
            this._pmDepositFlushTimer = setTimeout(() => {
                this._pmDepositFlushTimer = null;
                this._flushPMDeposit();
            }, this._pmDepositDelay(true));
        }
        return added;
    },

    _pmSecureRandomInt(n) {
        const range = Math.floor(n);
        if (!(range > 1)) return 0;
        const limit = Math.floor(0x100000000 / range) * range;
        const buf = new Uint32Array(1);
        do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
        return buf[0] % range;
    },

    _pmDepositDelay(backlog) {
        const base = backlog
            ? (this.PM_DEPOSIT_BACKLOG_MS || 600)
            : (this.PM_DEPOSIT_FLUSH_MS || 4000);
        const jitter = this.PM_DEPOSIT_FLUSH_JITTER_MS || 0;
        return base + this._pmSecureRandomInt(jitter + 1);
    },

    _pmDepositBatchSize() {
        const min = this.PM_DEPOSIT_BATCH_MIN || 40;
        const max = this.PM_DEPOSIT_BATCH_MAX || 100;
        if (max <= min) return max;
        return min + this._pmSecureRandomInt(max - min + 1);
    },

    _pmDepositOrder() {
        const q = this._pmDepositQueue;
        const W = this._pmDepositW();
        if (!W) return q.slice();
        const rand = q.map(() => this._pmSecureRandomInt(0x40000000));
        const byId = new Map(q.map(e => [e.ev.id, e]));
        return W.tierOrder(q.map(e => ({ id: e.ev.id, tier: e.tier, seq: e.seq })), rand).map(id => byId.get(id));
    },

    _pmDepositRetryable(err) {
        const status = err && Number(err.status);
        if (!status) return true;
        return status === 408 || status === 429 || status >= 500;
    },

    _pmDepositRetryDelay(err, streak) {
        const base = this.PM_DEPOSIT_RETRY_BASE_MS || 2000;
        const cap = this.PM_DEPOSIT_RETRY_MAX_MS || 120000;
        const backoff = Math.min(cap, base * Math.pow(2, Math.max(0, streak - 1)));
        const told = err && Number.isFinite(err.retryAfterMs) ? Math.min(cap, err.retryAfterMs) : 0;
        return Math.max(backoff, told) + this._pmSecureRandomInt(Math.floor(base / 2) + 1);
    },

    _requeuePMDeposit(batch, err) {
        const maxAttempts = this.PM_DEPOSIT_MAX_ATTEMPTS || 5;
        const retryable = this._pmDepositRetryable(err);
        const status = err && Number(err.status);
        const counts = !!status && status !== 429;
        const keep = [];
        for (const e of batch) {
            if (!retryable) continue;
            if (counts) e.tries = (e.tries || 0) + 1;
            if (counts && e.tries >= maxAttempts) continue;
            keep.push(e);
        }
        const lost = batch.length - keep.length;
        if (lost) {
            this._pmDepositFailed = (this._pmDepositFailed || 0) + lost;
            console.warn('[PM] deposit failed; gave up on', lost, 'wraps', err && err.message);
        }
        if (status === 429) {
            const W = this._pmDepositW();
            if (W) this._pmDepositBucket = { tokens: 0, at: Date.now() };
        }
        if (keep.length) {
            this._pmDepositFailStreak = (this._pmDepositFailStreak || 0) + 1;
            this._pmDepositRetryAt = Date.now() + this._pmDepositRetryDelay(err, this._pmDepositFailStreak);
            this._pmDepositQueue.push(...keep);
            this._pmDepositEnforceCap();
        }
        this._pmDepositPersistSoon();
    },

    async _flushPMDeposit() {
        if (!this._pmDepositQueue || this._pmDepositQueue.length === 0) return;
        const maxAge = this.PM_DEPOSIT_MAX_AGE_MS || 7 * 24 * 60 * 60 * 1000;
        const now = Date.now();
        const fresh = this._pmDepositQueue.filter(e => e.pk === this.pubkey && now - (e.at || now) <= maxAge);
        if (fresh.length !== this._pmDepositQueue.length) {
            this._pmDepositFailed = (this._pmDepositFailed || 0) + this._pmDepositQueue.length - fresh.length;
            this._pmDepositQueue = fresh;
            this._pmDepositPersistSoon();
            if (!fresh.length) return;
        }
        const rearm = (ms) => {
            if (this._pmDepositFlushTimer) return;
            this._pmDepositFlushTimer = setTimeout(() => {
                this._pmDepositFlushTimer = null;
                this._flushPMDeposit();
            }, ms);
        };
        const wait = (this._pmDepositRetryAt || 0) - now;
        if (wait > 0) {
            rearm(wait);
            return;
        }
        const W = this._pmDepositW();
        let size = Math.min(this._pmDepositBatchSize(), this._pmDepositQueue.length);
        if (W) {
            const cfg = this.PM_DEPOSIT_BUCKET || W.DEPOSIT_BUCKET;
            const avail = W.bucketAvailable(this._pmDepositBucket, now, cfg);
            if (avail < 1) {
                const r = W.bucketTake(this._pmDepositBucket, now, 1, cfg);
                this._pmDepositBucket = r.state;
                rearm(Math.max(this._pmDepositDelay(true), r.waitMs));
                return;
            }
            size = Math.min(size, avail);
            this._pmDepositBucket = W.bucketTake(this._pmDepositBucket, now, size, cfg).state;
        }
        const order = this._pmDepositOrder();
        const batch = order.slice(0, size);
        const sending = new Set(batch);
        this._pmDepositQueue = this._pmDepositQueue.filter(e => !sending.has(e));
        this._pmDepositInflight = batch;
        try {
            await this._storageApiRequest('pm-deposit', { events: batch.map(e => e.ev) }, false);
            this._pmDepositInflight = null;
            this._pmDepositFailStreak = 0;
            this._pmDepositPersistSoon();
        } catch (err) {
            this._pmDepositInflight = null;
            this._requeuePMDeposit(batch, err);
        }
        const retryWait = (this._pmDepositRetryAt || 0) - Date.now();
        if (this._pmDepositQueue.length > 0) rearm(Math.max(this._pmDepositDelay(true), retryWait));
    },

    _yieldToIdle() {
        const done = () => { this._sliceStartedAt = this._perfNow(); };
        try {
            if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') {
                return scheduler.yield().then(done, done);
            }
        } catch (_) { }
        return new Promise(resolve => {
            const finish = () => { done(); resolve(); };
            if (typeof MessageChannel === 'function') {
                try {
                    const ch = new MessageChannel();
                    ch.port1.onmessage = () => { ch.port1.onmessage = null; ch.port1.close(); finish(); };
                    ch.port2.postMessage(0);
                    return;
                } catch (_) { }
            }
            setTimeout(finish, 0);
        });
    },

    _perfNow() {
        return (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') ? performance.now() : Date.now();
    },

    _sliceDue(budgetMs = 10) {
        const at = this._sliceStartedAt;
        return !at || this._perfNow() - at > budgetMs;
    },

    _yieldIfDue(budgetMs = 10) {
        if (!this._sliceDue(budgetMs)) return Promise.resolve();
        return this._yieldToIdle();
    },

    pmRestoreFromD1(opts) {
        if (!this._pmArchiveAllowed()) {
            if (typeof this._noteConvRestore === 'function') this._noteConvRestore('d1');
            return Promise.resolve();
        }
        const D = (typeof window !== 'undefined' && window.NymD1Cursor) || null;
        if (!D) return this._pmRestoreCold(this.pubkey);
        const pk = this.pubkey;
        if (this._pmPass && this._pmPass.pk === pk) return this._pmPass.promise;
        if (!(opts && opts.force) && this._pmPassDone && this._pmPassDone.pk === pk
            && D.coalesce(this._pmPassDone.at, Date.now())) return Promise.resolve();
        this._pmD1Missed = false;
        const promise = this._pmRestorePass(pk).catch((e) => { this._pmD1Missed = true; throw e; }).finally(() => {
            if (this._pmPass && this._pmPass.promise === promise) this._pmPass = null;
            this._pmPassDone = { pk, at: Date.now() };
            this._notePmD1Restore(pk, !this._pmD1Missed);
            if (!this._pmD1Missed && this.pubkey === pk && typeof this._noteConvRestore === 'function') this._noteConvRestore('d1');
            if (typeof this._standaloneNymbotSweep === 'function') this._standaloneNymbotSweep().catch(() => { });
        });
        this._pmPass = { pk, promise };
        return promise;
    },

    _notePmD1Restore(pk, ok) {
        if (!this._pmD1DownPks) this._pmD1DownPks = new Set();
        if (ok) {
            this._pmD1DownPks.delete(pk);
            return;
        }
        const was = this._pmD1DownPks.has(pk);
        this._pmD1DownPks.add(pk);
        if (!was && this.pubkey === pk && typeof this._d1Backed === 'function' && this._d1Backed()
            && typeof this._pmRelayBackfill === 'function') this._pmRelayBackfill();
    },

    _pmGapRestore(floorSec) {
        if (this._pmArchiveAllowed()) return this.pmRestoreFromD1({ force: true });
        const D = window.NymD1Cursor;
        if (!D || !this.pubkey || !this._getApiHost || !this._getApiHost() || !Number.isFinite(floorSec) || floorSec <= 0) return Promise.resolve();
        const pk = this.pubkey;
        const since = Math.max(0, floorSec - (this._giftWrapBackdateSec || 172800));
        let after = D.startAfter(String(floorSec * 1000));
        if (!after) return Promise.resolve();
        return (async () => {
            for (let page = 0; page < D.CATCHUP_PAGES; page++) {
                const events = [];
                const resp = await this._storageApiStream('pm-get', { after, since, limit: D.PAGE_LIMIT });
                await this._readNdjsonStream(resp, (ev) => { if (ev) events.push(ev); });
                if (this.pubkey !== pk) return;
                await this._pmReplayD1(events);
                const step = D.step(page, after, resp.headers.get('X-Cursor'), resp.headers.get('X-Has-More'));
                if (!step.serverOk || !step.next) return;
                after = step.next;
            }
        })();
    },

    _pmCursorState(pk) {
        let st = this._pmCurState;
        if (!st || st.pk !== pk) {
            st = { pk, c: null, loaded: false, holds: [], heldSince: 0 };
            this._pmCurState = st;
        }
        return st;
    },

    _pmD1CursorValue() {
        const st = this._pmCurState;
        return st && st.pk === this.pubkey ? st.c : null;
    },

    async _pmCursorLoad(pk) {
        const st = this._pmCursorState(pk);
        if (st.loaded) return st;
        if (typeof this.hydrateGate === 'function') {
            await Promise.race([this.hydrateGate(), new Promise((r) => setTimeout(r, 20000))]);
        }
        if (st.loaded || this.pubkey !== pk) return st;
        st.loaded = true;
        const D = window.NymD1Cursor;
        const rec = typeof this._pmCursorMetaFor === 'function' ? this._pmCursorMetaFor('pmD1Cursor', pk) : null;
        if (!rec) return st;
        if (Number.isFinite(rec.heldSince) && rec.heldSince > 0) st.heldSince = rec.heldSince;
        if (!D.valid(rec.c)) return st;
        st.c = rec.c;
        this._pmPagerFromCache(rec);
        return st;
    },

    _pmPagerFromCache(rec) {
        const cap = this.pmStorageLimit || 1000;
        let cappedOldest = 0;
        let anyCapped = false;
        for (const msgs of this.pmMessages.values()) {
            if (!Array.isArray(msgs) || msgs.length < cap) continue;
            anyCapped = true;
            let oldest = 0;
            for (const m of msgs) {
                const t = m && m.created_at;
                if (Number.isFinite(t) && t > 0 && (!oldest || t < oldest)) oldest = t;
            }
            if (oldest > cappedOldest) cappedOldest = oldest;
        }
        const saved = Number.isFinite(rec.oldestTs) && rec.oldestTs > 0 ? rec.oldestTs : 0;
        const capStart = anyCapped && cappedOldest ? cappedOldest + 172800 : 0;
        const evictStart = Number.isFinite(rec.evictedTs) && rec.evictedTs > 0 ? rec.evictedTs + 172800 : 0;
        const start = Math.max(saved, capStart, evictStart);
        this._pmD1OldestTs = start || null;
        this._pmD1NoMore = !!rec.noMore && !anyCapped && !evictStart;
        if (!this._pmD1OldestTs && !this._pmD1NoMore) this._pmD1NoMore = true;
    },

    async _pmRestorePass(pk) {
        const D = window.NymD1Cursor;
        const st = await this._pmCursorLoad(pk);
        if (this.pubkey !== pk) return;
        if (!D.valid(st.c)) return this._pmRestoreCold(pk);
        let after = D.startAfter(st.c);
        let best = st.c;
        for (let page = 0; page < D.CATCHUP_PAGES; page++) {
            let resp;
            const events = [];
            try {
                resp = await this._storageApiStream('pm-get', { after, limit: D.PAGE_LIMIT });
                await this._readNdjsonStream(resp, (ev) => { events.push(ev); });
            } catch (_) {
                this._pmD1Missed = true;
                break;
            }
            if (this.pubkey !== pk) return;
            const step = D.step(page, after, resp.headers.get('X-Cursor'), resp.headers.get('X-Has-More'));
            if (!step.serverOk) {
                st.c = null;
                st.holds = [];
                await this._pmReplayD1(events, null);
                return this._pmRestoreCold(pk, { noCursor: true });
            }
            await this._pmReplayD1(events, after);
            if (this.pubkey !== pk) return;
            best = D.newer(best, step.cursor);
            st.c = best;
            if (!step.next) break;
            after = step.next;
            if ((page + 1) % D.MAX_PAGES === 0) this._pmCursorCommit();
        }
        await this._pmRetryHeld();
        this._pmCursorCommit();
    },

    async _pmRestoreCold(pk, opts) {
        if (!this._pmArchiveAllowed() || this.pubkey !== pk) return;
        const D = (typeof window !== 'undefined' && window.NymD1Cursor) || null;
        this._pmD1OldestTs = null;
        this._pmD1NoMore = false;
        this._pmD1InitialPageSize = 200;
        const maxPages = 5;
        let before = 0;
        let head = null;
        for (let page = 0; page < maxPages; page++) {
            const got = await this._pmRestoreD1Page({
                before, limit: this._pmD1InitialPageSize,
                onHead: page === 0 ? (h) => { head = h; } : null,
                hold: true,
            });
            if (!got || this._pmD1NoMore || !this._pmD1OldestTs) break;
            before = this._pmD1OldestTs;
        }
        if (!D || (opts && opts.noCursor) || this.pubkey !== pk) return;
        const c = D.fromHead(head);
        if (!c) return;
        const st = this._pmCursorState(pk);
        st.loaded = true;
        st.c = D.newer(st.c, c);
        await this._pmRetryHeld();
        this._pmCursorCommit();
    },

    _pmWrapRetryable(ev) {
        if (!ev || typeof ev.id !== 'string') return false;
        if (this._decryptedWrapIds && this._decryptedWrapIds.has(ev.id)) return false;
        if (typeof this._signerLogin === 'function' && this._signerLogin() && typeof ev.content === 'string' && ev.content.startsWith('v2:')) return false;
        if (!this.privkey) return 'hold';
        if (typeof this.vaultEnabled === 'function' && this.vaultEnabled() && !this._vaultKey) return 'hold';
        if (this._isPqPayload(ev.content)) {
            if (typeof this.pqRootSettled === 'function' && !this.pqRootSettled()) return 'hold';
            if (typeof this.pqRootLocked === 'function' && this.pqRootLocked()) return 'retry';
            if (typeof this.fsSynced === 'function' && window.NymCrypto.isPq3Payload(ev.content)) {
                if (!this.fsSynced()) return 'hold';
                if (this.fsMissing(ev.content)) return 'retry';
            }
        }
        return false;
    },

    _pmHoldWrap(ev, after, kind) {
        const D = window.NymD1Cursor;
        const st = this._pmCursorState(this.pubkey);
        if (st.holds.some((h) => h.id === ev.id)) return;
        const now = Date.now();
        const persist = kind === 'hold';
        const since = persist && st.heldSince && now - st.heldSince < D.HOLD_MS ? st.heldSince : now;
        if (persist && !st.heldSince) st.heldSince = since;
        st.holds.push({ id: ev.id, ev, since, persist, after: D.valid(after) ? after : null });
        while (st.holds.length > 500) st.holds.shift();
    },

    _pmCursorResetAfterLink() {
        const D = (typeof window !== 'undefined' && window.NymD1Cursor) || null;
        if (!D || !this.pubkey) return;
        const st = this._pmCursorState(this.pubkey);
        st.c = null;
        st.loaded = true;
        if (this._pmArchivedIds) this._pmArchivedIds.clear();
        this._pmPassDone = null;
        if (this._pmInboxCur && this._pmInboxCur.pk === this.pubkey) this._pmInboxCur.map = {};
        if (this._pmInboxDoneAt) this._pmInboxDoneAt.clear();
        this._pmCursorCommit();
        if (typeof this._pmInboxCommit === 'function') this._pmInboxCommit();
        this.pmRestoreFromD1({ force: true }).catch(() => { });
    },

    _restoreDepthLeave() {
        this._restoreFromD1Depth = Math.max(0, (this._restoreFromD1Depth || 1) - 1);
        if (!this._restoreFromD1Depth && typeof this._flushHeldSettingsSave === 'function') this._flushHeldSettingsSave();
    },

    async _pmReplayD1(events, holdAfter) {
        if (!Array.isArray(events) || !events.length) return;
        events.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
        if (!this._pmArchivedIds) this._pmArchivedIds = new Set();
        const D = (typeof window !== 'undefined' && window.NymD1Cursor) || null;
        this._restoreFromD1Depth = (this._restoreFromD1Depth || 0) + 1;
        try {
            for (let k = 0; k < events.length; k++) {
                const ev = typeof this.fsAlias === 'function' ? this.fsAlias(events[k]) : events[k];
                if (!ev || typeof ev.id !== 'string') continue;
                if (this._pmArchivedIds.has(ev.id)) continue;
                this._pmArchivedIds.add(ev.id);
                if (this._gapD1Floor > 0 && typeof this._noteGapWrapFloor === 'function') this._noteGapWrapFloor(ev.id, this._gapD1Floor);
                try { await this.handleGiftWrapDM(ev, { fromD1: true }); } catch (_) { }
                const kind = D && holdAfter !== undefined ? this._pmWrapRetryable(ev) : false;
                if (kind) this._pmHoldWrap(ev, holdAfter, kind);
                if (k + 1 < events.length) await this._yieldIfDue();
            }
        } finally {
            this._restoreDepthLeave();
        }
    },

    async _pmRetryHeld() {
        const st = this._pmCurState;
        if (!st || st.pk !== this.pubkey || !st.holds.length) return false;
        if (this._pmRetrying) return false;
        this._pmRetrying = true;
        let changed = false;
        try {
            const D = window.NymD1Cursor;
            const now = Date.now();
            const keep = new Set();
            const held = st.holds.slice();
            const seen = new Set(held.map((h) => h.id));
            this._restoreFromD1Depth = (this._restoreFromD1Depth || 0) + 1;
            try {
                for (const h of held) {
                    if (this._decryptedWrapIds && this._decryptedWrapIds.has(h.id)) { changed = true; continue; }
                    if (now - h.since >= D.HOLD_MS) { changed = true; continue; }
                    if (this._pmWrapAttempted) this._pmWrapAttempted.delete(h.id);
                    try { await this.handleGiftWrapDM(h.ev, { fromD1: true }); } catch (_) { }
                    if (this._decryptedWrapIds && this._decryptedWrapIds.has(h.id)) { changed = true; continue; }
                    keep.add(h.id);
                    await this._yieldIfDue();
                }
            } finally {
                this._restoreDepthLeave();
            }
            if (this._pmCurState === st) {
                st.holds = st.holds.filter((h) => !seen.has(h.id) || keep.has(h.id));
                if (!st.holds.length) st.heldSince = 0;
            }
        } finally {
            this._pmRetrying = false;
        }
        if (changed) this._pmCursorCommit();
        if (typeof this._pmInboxRetryHeld === 'function') await this._pmInboxRetryHeld();
        return changed;
    },

    _pmNoteEvicted(tsSec) {
        if (!Number.isFinite(tsSec) || tsSec <= 0) return;
        if (!(this._pmEvictedTs >= tsSec)) this._pmEvictedTs = tsSec;
        const st = this._pmCurState;
        if (st && st.loaded && st.pk === this.pubkey && window.NymD1Cursor && window.NymD1Cursor.valid(st.c)) this._pmCursorCommit();
    },

    _pmCursorCommit() {
        const st = this._pmCurState;
        const D = (typeof window !== 'undefined' && window.NymD1Cursor) || null;
        if (!D || !st || st.pk !== this.pubkey || typeof this._pmMetaCommit !== 'function') return;
        const now = Date.now();
        const held = st.holds.filter((h) => h.persist);
        const c = D.persistable(st.c, held, now);
        const active = held.filter((h) => now - h.since < D.HOLD_MS);
        this._pmMetaCommit({
            key: 'pmD1Cursor', pk: st.pk, c,
            noMore: !!this._pmD1NoMore,
            oldestTs: Number.isFinite(this._pmD1OldestTs) ? this._pmD1OldestTs : 0,
            evictedTs: Number.isFinite(this._pmEvictedTs) ? this._pmEvictedTs : 0,
            heldSince: active.length ? st.heldSince || now : 0,
        });
    },

    async pmLoadOlderFromD1() {
        if (this._pmD1NoMore) return false;
        if (!this._pmD1OldestTs) return false;
        const got = await this._pmRestoreD1Page({ before: this._pmD1OldestTs, limit: 200 });
        if (this._pmCurState && this._pmCurState.pk === this.pubkey && window.NymD1Cursor
            && window.NymD1Cursor.valid(this._pmCurState.c)) this._pmCursorCommit();
        return got;
    },

    async _pmRestoreD1Page({ before = 0, limit = 200, onHead = null, hold = false } = {}) {
        if (!this._pmArchiveAllowed()) return false;
        if (this._pmD1Loading) return false;
        this._pmD1Loading = true;
        const events = [];
        let hasMore = false;
        try {
            const resp = await this._storageApiStream('pm-get', { since: 0, before, limit });
            hasMore = resp.headers.get('X-Has-More') === '1';
            if (onHead) onHead(resp.headers.get('X-Cursor-Head'));
            await this._readNdjsonStream(resp, (ev) => events.push(ev));
        } catch (_) {
            this._pmD1Loading = false;
            this._pmD1Missed = true;
            return false;
        }
        if (!hasMore || events.length < limit) this._pmD1NoMore = true;
        events.sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
        if (events.length) {
            const oldest = events[0].created_at || 0;
            if (oldest && (!this._pmD1OldestTs || oldest < this._pmD1OldestTs)) {
                this._pmD1OldestTs = oldest;
            }
        }
        try {
            await this._pmReplayD1(events, hold ? null : undefined);
        } finally {
            this._pmD1Loading = false;
        }
        return events.length > 0;
    },

    async pmLazyLoadOlderForConversation(conversationKey) {
        if (!conversationKey) return false;
        if (this._pmD1NoMore || this._pmD1Loading) return false;
        const beforeLen = this.getFilteredPMMessages(conversationKey).length;
        const fetched = await this.pmLoadOlderFromD1();
        if (!fetched) return false;
        const afterLen = this.getFilteredPMMessages(conversationKey).length;
        const added = afterLen - beforeLen;
        if (added <= 0) return false;
        const cur = this.pmRenderedStart.get(conversationKey) || 0;
        this.pmRenderedStart.set(conversationKey, cur + added);
        return this.loadOlderPMMessages(conversationKey);
    },

    async sendPM(content, recipientPubkey, options = {}) {
        if (/^mesh:[0-9a-f]{16}$/.test(String(recipientPubkey || ''))) {
            return typeof this.sendPMOverMesh === 'function' ? this.sendPMOverMesh(content, recipientPubkey, recipientPubkey.slice(5)) : false;
        }
        if (!options.claim && typeof this._claimChannelKey === 'function') options = Object.assign({}, options, { claim: this._claimChannelKey() });
        const botPeer = this.isVerifiedBot(recipientPubkey);
        const lane = botPeer && !options.anonLane && typeof this._botLaneFor === 'function'
            ? this._botLaneFor(recipientPubkey, options.threadRoot, options.quoteSource) : undefined;
        if (lane === null) {
            this.displaySystemMessage(this.uiText('Not sent: this would link your anonymous Nymbot chat to your nym.'));
            return false;
        }
        const anonSource = lane === true && typeof this._anonLaneMessageIds === 'function'
            && this._anonLaneMessageIds(recipientPubkey, [options.threadRoot, options.quoteSource]);
        if (anonSource && !(typeof this.botAnonIdentity === 'function' && this.botAnonIdentity())) {
            this.displaySystemMessage(this.uiText('Anonymous Nymbot chat is not ready on this device yet.'));
            return false;
        }
        if (botPeer && /^\s*\?(help|commands|balance|buy|clear|transfer|gift|model|anon|git|github)\b/i.test(content || '')) {
            Promise.resolve(this._handleBotPM(String(content).trim(), null, null, options.claim, anonSource ? true : undefined)).catch(() => { });
            return true;
        }
        if (anonSource) options = Object.assign({}, options, { anonLane: true });
        if (typeof this.aiConsentNeededForPM === 'function' && this.aiConsentNeededForPM(content, recipientPubkey)
            && !(await this.aiConsentEnsure('nymbot'))) {
            this.aiConsentBlocked('nymbot');
            return false;
        }
        if (this.isVerifiedBot(recipientPubkey) && !options.longChecked) {
            const gate = await this._botLongGate(String(content || ''));
            if (gate.chunks) {
                let sent = true;
                for (let i = 0; i < gate.chunks.length; i++) {
                    sent = await this.sendPM('[Part ' + (i + 1) + ' of ' + gate.chunks.length + ']\n' + gate.chunks[i], recipientPubkey, Object.assign({}, options, { longChecked: true })) && sent;
                }
                return sent;
            }
            if (!gate.go) return false;
        }
        const guardKey = (this.isVerifiedBot(recipientPubkey) && typeof this.botSendGuardTake === 'function')
            ? `${recipientPubkey}|${options.threadRoot || ''}|${content}` : null;
        if (guardKey && !this.botSendGuardTake(guardKey)) return true;
        try {
            return await this._sendPMOnce(content, recipientPubkey, options);
        } finally {
            if (guardKey) this.botSendGuardRelease(guardKey);
        }
    },

    async _sendPMOnce(content, recipientPubkey, options = {}) {
        if (!options.nymMessageId) options = Object.assign({}, options, { nymMessageId: this._generateSharedEventId() });
        try {
            if (!content || !content.trim()) return false;
            if (this.isVerifiedBot(recipientPubkey) && (options.anonLane || (this.botAnonEnabled && this.botAnonEnabled()))) {
                const blocked = this.botAnonBlockedReason();
                if (blocked) {
                    this.displaySystemMessage(this.uiText('Anonymous Nymbot chat: {reason}', { reason: blocked }));
                    return false;
                }
            }

            const wrapped = await this.sendNIP17PM(content, recipientPubkey, options);
            const anonSent = !!(wrapped && this._anonLaneIds && this._anonLaneIds.has(wrapped));
            if (!anonSent && !options.anonLane && !(this.isVerifiedBot(recipientPubkey) && this.botAnonEnabled && this.botAnonEnabled())) this.recordOwnActivity('send', options.claim);
            if (this.isVerifiedBot(recipientPubkey)) {
                this._handleBotPM(content, typeof wrapped === 'string' ? wrapped : null, undefined, undefined, options.anonLane ? true : undefined);
            }
            return !!wrapped;
        } catch (error) {
            const conversationKey = this.getPMConversationKey(recipientPubkey);
            if (!this.pmMessages.has(conversationKey)) this.pmMessages.set(conversationKey, []);
            const shown = this.pmMessages.get(conversationKey).find((m) => m.isOwn && m.nymMessageId === options.nymMessageId);
            if (shown) {
                this._pmSendSettle(shown, 'failed');
                return false;
            }
            const failedId = 'failed-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            const failedBy = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
            const _nowFail = Math.floor(Date.now() / 1000);
            const failedMsg = {
                id: failedId,
                author: failedBy.nym,
                pubkey: failedBy.pubkey,
                content,
                created_at: _nowFail,
                _ms: Date.now(),
                _seq: ++this._msgSeq,
                timestamp: new Date(_nowFail * 1000),
                isOwn: true,
                isPM: true,
                conversationKey,
                conversationPubkey: recipientPubkey,
                eventKind: 1059,
                senderVerified: true,
                deliveryStatus: 'failed'
            };
            const failList = this.pmMessages.get(conversationKey);
            failList.push(failedMsg);
            failList.sort((a, b) => {
                return this._compareMessages(a, b);
            });
            this.channelDOMCache.delete(conversationKey);
            this.persistPMMessages(conversationKey);
            if (this.inPMMode && this.currentPM === recipientPubkey) {
                this.displayMessage(failedMsg);
            }
            return false;
        }
    },

    // NIP-98-style (kind 27235) auth bound to endpoint + method + action; money actions are signed fresh.
    async _authPayloadHash(body) {
        const canonical = {};
        for (const k of Object.keys(body || {}).filter((k) => k !== 'auth').sort()) canonical[k] = body[k];
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical)));
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    },

    async _signBotAuth(action, endpoint, payloadHash, as) {
        endpoint = endpoint || 'bot';
        const apiHost = this._getApiHost();
        const url = apiHost ? `https://${apiHost}/api/${endpoint}` : '';
        const nowSec = Math.floor(Date.now() / 1000);
        const MONEY = {
            'transfer-credits': 1, 'create-invoice': 1, 'claim-credits': 1,
            'shop-buy-invoice': 1, 'shop-claim': 1, 'shop-transfer': 1, 'shop-redeem': 1,
            'voucher-issue': 1
        };
        const sensitive = !!MONEY[action] || action === 'clear-history' || action === 'account-purge' || action === 'api-ws';
        const cacheKey = (action || '') + '|' + url;
        if (!(this._botAuthCache instanceof Map)) this._botAuthCache = new Map();
        if (!sensitive && !payloadHash && !as) {
            const cached = this._botAuthCache.get(cacheKey);
            // Stay well under the worker's 120s window to avoid edge-of-window rejects.
            if (cached && cached.pubkey === this.pubkey && (nowSec - cached.auth.created_at) < 90) {
                return cached.auth;
            }
        }
        const tags = [['domain', 'nymbot-pm'], ['method', 'POST']];
        if (url) tags.push(['u', url]);
        if (action) tags.push(['action', action]);
        if (payloadHash) tags.push(['payload', payloadHash]);
        const event = {
            kind: 27235,
            created_at: nowSec,
            tags,
            content: 'nymbot-pm-auth',
            pubkey: as ? as.pubkey : this.pubkey
        };
        if (as) return window.NostrTools.finalizeEvent(event, as.sk);
        const auth = await this.signEvent(event);
        if (!sensitive && !payloadHash) this._botAuthCache.set(cacheKey, { pubkey: this.pubkey, auth });
        return auth;
    },

    async _clearBotServerThread(claim, lane) {
        try {
            const apiHost = this._getApiHost();
            if (!apiHost) return;
            await this._botMoneyRequest('clear-history', {}, lane ? { anon: true } : undefined);
        } catch { /* best effort */ }
    },

    _getBotPmClearedAt() {
        if (typeof this._botPmClearedAt === 'number') return this._botPmClearedAt;
        try {
            const v = parseInt(localStorage.getItem('nym_botpm_cleared_at') || '0', 10);
            this._botPmClearedAt = Number.isFinite(v) ? v : 0;
        } catch { this._botPmClearedAt = 0; }
        return this._botPmClearedAt;
    },

    _setBotPmClearedAt(ts) {
        this._botPmClearedAt = ts;
        try { localStorage.setItem('nym_botpm_cleared_at', String(ts)); } catch { }
    },

    _botWelcomeText() {
        return [
            'Hey, I\'m **Nymbot** 👋 — your private, end-to-end encrypted 1:1 AI assistant.',
            '',
            'I\'m smarter than the free public-channel bot. I read each message, figure out the type of task (coding, reasoning/math, creative writing, translation, or general chat) and route it to the best AI model for the job — so my answers are sharper.',
            '',
            '**Here\'s how to get the most out of me:**',
            '• `?help` — full guide to premium vs Pro, credits, and every command (free).',
            '• Just type normally — I use our whole conversation as context.',
            '• Start a message with `!` to get a one-off answer that ignores all earlier chat history (e.g. `!what is 2+2`).',
            '• Quote-reply any message to ask a follow-up about it — I\'ll see what you\'re replying to.',
            '• `?clear` — wipe this chat and start fresh.',
            '• `?balance` — check your credit balance (also shown in the header).',
            '• `?buy` — purchase more credits. `?gift @nym#xxxx` — gift credits to someone.',
            '• `?model` — go **Pro**: pick a specific frontier model (Claude Fable 5, Claude Opus/Sonnet/Haiku, GPT-5.6 Sol, Gemini, Grok, Kimi K3, Qwen, MiniMax) for every reply, paid with separate Pro credits.',
            '• `?image <description>` — generate a picture. On Pro, add `--model <name>` to pick a frontier generator (Nano Banana Pro, Imagen 4, FLUX 2, Seedream, GPT Image 2, Grok Imagine, Recraft) — `?image models` lists them free.',
            '• `?speak <text>` — get it read aloud as a voice clip.',
            '• Send or link a picture — models that can see will look at the image itself, not just the link.',
            '• `?transfer @nym#xxxx confirm` — move ALL your credits to another pubkey (great for switching nyms).',
            '',
            '**Pricing:** replies are metered on the tokens they actually use and charged in thousandths of a credit, so a short question costs a fraction of one and a long answer more. Coding and reasoning/math cost more per token because they use larger models, and repeated context is billed at a cached rate. Pro replies work the same way on separate Pro credits — the per-million-token rates are in `?model`. `?image` costs **5 credits** (2 Pro) and `?speak` **3 credits** (1 Pro), charged per generation — nothing is charged if it fails. Credits are tied to your nym — save your nsec so you don\'t lose them.',
            '',
            'So, what can I help you with?'
        ].join('\n');
    },

    _botWelcomeHtml(text) {
        return String(text == null ? this._botWelcomeText() : text).split('\n').map((line) => this.escapeHtml(line)
            .replace(/`([^`]+)`/g, '<code>$1</code>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')).join('<br>');
    },

    _displayBotPmHelp() {
        const proModel = this._getBotProModel();
        const std = this._lastBotCredits;
        const pro = this._lastBotProCredits;
        // Samples the catalog; the live list can run to dozens of models.
        const allProModels = this._botProModelList();
        const modelLines = allProModels.slice(0, 8).map(m =>
            `&nbsp;&nbsp;<code>${m.key}</code> — ${this.escapeHtml(m.label)}, ${this._botProPriceLabel(m)}`);
        if (allProModels.length > 8) {
            modelLines.push(`&nbsp;&nbsp;…and ${allProModels.length - 8} more — type <code>?model</code> or tap the model button.`);
        }
        const statusBits = [];
        if (typeof std === 'number') statusBits.push(this._creditWord(std, 'standard credit'));
        if (typeof pro === 'number') statusBits.push(this._creditWord(pro, 'Pro credit'));
        statusBits.push(proModel ? `Pro model: ${this.escapeHtml(proModel.label)}` : 'Pro model: off (standard routing)');
        this._displayBotInfoMessage([
            '<strong>📖 Nymbot premium guide</strong>',
            `<em>You right now: ${statusBits.join(' · ')}.</em>`,
            '',
            '<strong>1. Standard premium (this chat)</strong>',
            'Each message is auto-routed to the best AI model for its task. Replies are metered on the tokens they actually use and charged in thousandths of a <strong>standard credit</strong> (10 sats each, bulk bonuses from 500 sats) — a short question costs a fraction of one, a long answer more, and coding or reasoning routes cost more per token because they use bigger models. Repeated context is billed at a cached rate, so a long chat does not re-pay for its own history.',
            '',
            '<strong>2. Nymbot Pro</strong>',
            'Pin every reply to a specific frontier model instead of auto-routing. Pro replies spend separate <strong>Pro credits</strong> (100 sats each, bulk bonuses from 5K sats), metered the same way — these are the per-million-token rates you are charged:',
            ...modelLines,
            'Pick with <code>?model &lt;name&gt;</code> (e.g. <code>?model claude-opus</code>), back to standard with <code>?model off</code>. Buy Pro credits via <code>?buy</code> → Pro switch.',
            '',
            '<strong>3. Credits</strong>',
            '<code>?balance</code> shows both balances · <code>?buy</code> purchases over Lightning (Standard/Pro switch) · <code>?gift @nym#xxxx</code> gifts credits · <code>?transfer @nym#xxxx confirm</code> moves your ENTIRE balance (both pools) to another pubkey.',
            'Credits are tied to your nym — save your nsec (sidebar → your nym → Reveal private key) so they survive a new session.',
            '',
            '<strong>4. Chat tricks</strong>',
            'Start a message with <code>!</code> for a one-off answer that ignores history · <code>?clear</code> wipes the conversation · quote-reply any message to ask a follow-up about it.',
            '',
            'This guide is free — type <code>?help</code> anytime.'
        ].join('<br>'), 'nymbot-help-' + Date.now());
    },

    // Local-only, never persisted.
    _displayBotInfoMessage(html, messageId) {
        if (!messageId) messageId = 'nymbot-info-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        const container = document.getElementById('messagesContainer');
        if (!container || !this.verifiedBot) return;
        const pubkey = this.verifiedBot.pubkey;
        const botNym = this.parseNymFromDisplay(this.getNymFromPubkey(pubkey));
        const suffix = this.getPubkeySuffix(pubkey);
        const avatarSrc = this.getAvatarUrl(pubkey);
        const safePk = this._safePubkey(pubkey);
        const userColorClass = this.getUserColorClass(pubkey);
        const now = new Date();
        const fullTimestamp = now.toLocaleString('en-US', {
            year: 'numeric', month: 'short', day: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hour12: this.settings.timeFormat === '12hr'
        });
        const bubbleTime = now.toLocaleTimeString('en-US', {
            hour: '2-digit', minute: '2-digit', hour12: this.settings.timeFormat === '12hr'
        });
        const time = this.settings.showTimestamps ? bubbleTime : '';
        const verifiedBadge = '<span class="verified-badge" data-tip="Nymchat Bot">✓</span>';
        const displayAuthor = `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy"><span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(botNym, suffix)}`;

        const el = document.createElement('div');
        el.className = 'message pm';
        el.dataset.pubkey = pubkey;
        el.dataset.messageId = messageId;
        el.dataset.author = botNym;
        el.dataset.timestamp = now.getTime();
        el.innerHTML = `
    ${time ? `<span class="message-time ${this.settings.timeFormat === '12hr' ? 'time-12hr' : ''}" data-full-time="${fullTimestamp}" title="${fullTimestamp}">${time}</span>` : ''}
    <span class="message-author ${userColorClass}"><span class="bubble-time" data-full-time="${fullTimestamp}" title="${fullTimestamp}">${bubbleTime}</span><span class="author-clickable">${displayAuthor}${verifiedBadge}</span><span class="nym-bracket">&gt;</span></span>
    <span class="message-content ${userColorClass}">${html}<span class="bubble-time-inner" data-full-time="${fullTimestamp}" title="${fullTimestamp}">${bubbleTime}</span></span>
`;
        container.appendChild(el);
        this._updateBubbleGrouping(el);
        this._scheduleScrollToBottom();
        return el;
    },

    _displayBotWelcomeMessage() {
        const text = this._botWelcomeText();
        const el = this._displayBotInfoMessage(this._botWelcomeHtml(text), 'nymbot-welcome');
        if (el && typeof this.trackBotWelcome === 'function') {
            this.trackBotWelcome(el, text, (t) => this.localizeCommandTokensIn(this._botWelcomeHtml(t), true));
        }
    },

    // Markdown so it renders through the normal pipeline.
    _botFirstContactText() {
        return [
            'Welcome to **Nymchat** 👋 — I\'m **Nymbot**, your built-in AI assistant.',
            '',
            'In any public channel you can ask me anything for **free** — just type `?ask <your question>` or mention `@Nymbot`. Type `?help` in a channel to see everything I can do.',
            '',
            'Right here in our private 1:1 chat is the **premium** tier: it\'s end-to-end encrypted and I route each message to the best AI model for the job (coding, reasoning/math, creative writing, translation, or general chat). These private replies cost **credits**, metered on the tokens each reply uses — a short question costs a fraction of a credit, a long answer more, and the coding and reasoning routes cost more per token because they use bigger models.',
            '',
            'Want even more power? **Nymbot Pro** lets you pick a specific frontier model — Claude Fable 5, Claude Opus, GPT-5.1, and more — for every reply. Type `?model` to see them; Pro replies use separate Pro credits.',
            '',
            'Type `?buy` to get credits (Standard or Pro) and `?balance` to check your balance. Credits are tied to your nym, so save your nsec to keep them. Type `?help` here anytime for the full free guide to premium, Pro, and credits.',
            '',
            'So, what can I help you with?'
        ].join('\n');
    },

    // Sent locally, once per device.
    _maybeSendBotWelcomePM() {
        try {
            if (localStorage.getItem('nym_botpm_welcomed') === 'true') return;
        } catch { }
        const bot = this.verifiedBot;
        if (!bot || !bot.pubkey || !this.pubkey) return;
        const conversationKey = this.getPMConversationKey(bot.pubkey);
        const list = this.pmMessages.get(conversationKey) || [];
        if (list.length > 0) {
            try { localStorage.setItem('nym_botpm_welcomed', 'true'); } catch { }
            return;
        }
        const botNym = this.parseNymFromDisplay(this.getNymFromPubkey(bot.pubkey));
        const nowSec = Math.floor(Date.now() / 1000);
        const msg = {
            id: 'nymbot-welcome-' + nowSec,
            author: botNym,
            pubkey: bot.pubkey,
            content: this._botFirstContactText(),
            created_at: nowSec,
            _ms: Date.now(),
            _seq: ++this._msgSeq,
            timestamp: new Date(nowSec * 1000),
            isOwn: false,
            isPM: true,
            conversationKey,
            conversationPubkey: bot.pubkey,
            eventKind: 1059,
            isBot: true,
            senderVerified: true
        };
        list.push(msg);
        if (this._msgIndex) this._msgIndex.delete(list);
        this.pmMessages.set(conversationKey, list);
        this.persistPMMessages(conversationKey);
        this.addPMConversation(botNym, bot.pubkey, nowSec * 1000);
        this.movePMToTop(bot.pubkey, nowSec * 1000);
        this.updateUnreadCount(conversationKey, msg.created_at);
        try { localStorage.setItem('nym_botpm_welcomed', 'true'); } catch { }
        if (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled()) return;
        if (typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(2000, { wanted: true });
    },

    async _purgeBotPMArchive(conversationKey, anonOnly, lane) {
        const anonReady = !!lane || (typeof this.botAnonReady === 'function' && this.botAnonReady());
        const msgs = this.pmMessages.get(conversationKey) || [];
        const anonIds = new Set();
        const ownIds = new Set();
        for (const m of msgs) {
            if (!m) continue;
            const bucket = (m.anonSender || m.anonWrap) ? anonIds : ownIds;
            if (typeof m.id === 'string' && /^[0-9a-f]{64}$/i.test(m.id)) bucket.add(m.id);
            const shared = m.nymMessageId && this._giftWrapsForSharedId
                ? this._giftWrapsForSharedId.get(m.nymMessageId) : null;
            if (shared) for (const wid of shared) bucket.add(wid);
        }
        const send = async (ids, viaAnon) => {
            const list = Array.from(ids);
            for (let i = 0; i < list.length; i += 200) {
                const chunk = list.slice(i, i + 200);
                try {
                    if (viaAnon) await this._botAnonPost('storage', 'pm-delete', { ids: chunk });
                    else await this._storageApiRequest('pm-delete', { ids: chunk });
                } catch (_) { }
            }
        };
        if (anonReady && anonIds.size) await send(anonIds, true);
        if (!anonOnly && this._pmArchiveAllowed() && ownIds.size) await send(ownIds, false);
    },

    _clearBotPMHistory(claim, lane) {
        const pubkey = this.verifiedBot && this.verifiedBot.pubkey;
        if (!pubkey) return;
        if (!lane && this._botAnonPending()) {
            this._botAnonPendingNotice();
            return;
        }
        const conversationKey = this.getPMConversationKey(pubkey);
        const anonChat = !!lane || (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled());
        const at = this.activeThread;
        if (at && at.ctx && at.ctx.storageKey === conversationKey && typeof this.closeThreadView === 'function') this.closeThreadView({ nav: false });
        if (this.pendingQuote && this.inPMMode && this.currentPM === pubkey && typeof this.clearQuoteReply === 'function') this.clearQuoteReply();
        this._setBotPmClearedAt(Math.floor(Date.now() / 1000));
        this._clearBotServerThread(claim, lane);
        this._purgeBotPMArchive(conversationKey, anonChat, lane);
        if (!anonChat && typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(2000, { wanted: true });
        this.pmMessages.set(conversationKey, []);
        this.channelDOMCache.delete(conversationKey);
        if (typeof this._cacheDelete === 'function') this._cacheDelete('pms', conversationKey);
        this.persistPMMessages(conversationKey);
        const parked = this._cvActive && typeof this._threadOpenFor === 'function' ? this._threadOpenFor(conversationKey) : null;
        if (parked && parked.container !== this._threadContainer) {
            this._threadDropIn(parked.container);
            const col = this._cvColumnForKey(conversationKey);
            if (col) this._cvRenderColumn(col);
        }
        if (this.inPMMode && this.currentPM === pubkey) {
            const container = document.getElementById('messagesContainer');
            if (container) {
                container.innerHTML = '';
                container.dataset.lastChannel = '';
            }
            this.loadPMMessages(conversationKey, true, null, !!lane);
        }
        this.displaySystemMessage('Nymbot chat cleared — starting fresh. Earlier messages are no longer used as context.', 'system', { feed: true });
    },

    async _handleBotTransferCommand(trimmed, claim, lane) {
        const raw = trimmed.replace(/^\?transfer\b/i, '').trim();
        const parts = raw.split(/\s+/).filter(Boolean);
        const confirming = parts.length && /^confirm$/i.test(parts[parts.length - 1]);
        const targetArg = (confirming ? parts.slice(0, -1) : parts).join(' ').trim().replace(/^@/, '');
        if (!targetArg) {
            this.displaySystemMessage('Usage: ?transfer @nym#xxxx or ?transfer <npub/hex pubkey> — moves your entire Nymbot credit balance to another pubkey. Append "confirm" to execute (e.g. ?transfer @friend#a1b2 confirm).');
            return;
        }
        let targetPubkey = this.normalizePubkeyInput(targetArg);
        if (!targetPubkey) targetPubkey = this.resolvePubkeyFromNym(targetArg);
        if (!targetPubkey) {
            this.displaySystemMessage(this.uiText(`Could not resolve "{targetArg}". Try ?transfer with a full nym (e.g. ?transfer @friend#a1b2 confirm), an npub, or a 64-char hex pubkey.`, { targetArg }));
            return;
        }
        if (targetPubkey === this.pubkey) {
            this.displaySystemMessage("You can't transfer credits to your own pubkey.");
            return;
        }
        const targetNym = this.stripPubkeySuffix(this.getNymFromPubkey(targetPubkey)) || targetPubkey.slice(0, 8);
        if (!confirming) {
            const balance = await this._checkBotCredits(false, claim, lane);
            const have = typeof balance === 'number' ? balance : (this._lastBotCredits || 0);
            const havePro = this._lastBotProCredits || 0;
            if ((!have || have <= 0) && havePro <= 0) {
                this.displaySystemMessage('You have no Nymbot credits to transfer.');
                return;
            }
            const parts = [];
            if (have > 0) parts.push(this._creditWord(have, 'credit'));
            if (havePro > 0) parts.push(this._creditWord(havePro, 'Pro credit'));
            this.displaySystemMessage(this.uiText(`Transfer ALL {v1} to @{targetNym}? This empties your balance. To confirm, type: ?transfer @{targetNym2}#{targetPubkey} confirm`, { v1: parts.join(' and '), targetNym, targetNym2: targetNym, targetPubkey: this.getPubkeySuffix(targetPubkey) }), 'system', { feed: true });
            return;
        }
        const anonRun = lane === true || (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled());
        try {
            const apiHost = this._getApiHost();
            if (!apiHost) return;
            const { status, data } = await this._botMoneyRequest('transfer-credits', { targetPubkey }, anonRun ? { anon: true } : undefined);
            if (status >= 400 || !data || data.error) {
                this.displaySystemMessage(this.uiText('Transfer failed: {error}', { error: (data && data.error) || this.uiText('request failed') }));
                return;
            }
            this._setBotCreditDisplay(0);
            this._setBotProCreditDisplay(0);
            const moved = [];
            if (data.transferred > 0) moved.push(`${data.transferred} credit${data.transferred === 1 ? '' : 's'}`);
            if (data.proTransferred > 0) moved.push(`${data.proTransferred} Pro credit${data.proTransferred === 1 ? '' : 's'}`);
            this.displaySystemMessage(this.uiText(`Transferred {v1} to @{targetNym}. Your balance is now 0.`, { v1: moved.join(' and ') || '0 credits', targetNym }));
        } catch (e) {
            this.displaySystemMessage('Transfer failed. Please try again.');
        }
    },

    _setBotTyping(on) {
        const convKey = this.getPMConversationKey(this.verifiedBot.pubkey);
        if (!this.typingUsers.has(convKey)) this.typingUsers.set(convKey, new Map());
        const typers = this.typingUsers.get(convKey);
        const botPk = this.verifiedBot.pubkey;
        const existing = typers.get(botPk);
        if (existing && existing.timeout) clearTimeout(existing.timeout);
        if (this._botTypingHeartbeat) {
            clearInterval(this._botTypingHeartbeat);
            this._botTypingHeartbeat = null;
        }
        if (on) {
            const arm = () => {
                const prev = typers.get(botPk);
                if (prev && prev.timeout) clearTimeout(prev.timeout);
                const timeout = setTimeout(() => {
                    typers.delete(botPk);
                    if (this._botTypingHeartbeat) {
                        clearInterval(this._botTypingHeartbeat);
                        this._botTypingHeartbeat = null;
                    }
                    this.renderTypingIndicator();
                }, 30000);
                typers.set(botPk, { nym: 'Nymbot', timeout, timestamp: Date.now(), ttlMs: 30000, everywhere: true });
            };
            arm();
            this._botTypingHeartbeat = setInterval(arm, 20000);
        } else {
            typers.delete(botPk);
        }
        this.renderTypingIndicator();
    },

    _findMessageById(messageId) {
        for (const [key, msgs] of this.pmMessages.entries()) {
            const m = msgs.find(x => x.id === messageId || x.nymMessageId === messageId);
            if (m) return { msg: m, convKey: key, store: 'pm' };
        }
        for (const [key, msgs] of this.messages.entries()) {
            const m = msgs.find(x => x.id === messageId);
            if (m) return { msg: m, convKey: key, store: 'channel' };
        }
        return null;
    },

    _pmPeerOfKey(convKey) {
        const body = convKey.startsWith('pm-') ? convKey.slice(3) : convKey;
        return body.split('-').find(p => p && p !== this.pubkey) || body;
    },

    _findOwnMessageIn(messageId, inConv) {
        for (const [key, msgs] of this.pmMessages.entries()) {
            if (!inConv(key)) continue;
            const m = (msgs || []).find(x => x && x.pubkey === this.pubkey && (x.id === messageId || x.nymMessageId === messageId));
            if (m) return { msg: m, convKey: key, store: 'pm' };
        }
        return null;
    },

    _notifyPmReactionToOurMessage(messageId, emoji, reactorPubkey, event, rumor) {
        const found = this._findOwnMessageIn(messageId, (key) => key.startsWith('pm-') && this._pmPeerOfKey(key) === reactorPubkey);
        if (!found) return;

        const peer = this._pmPeerOfKey(found.convKey);
        const reactorNym = this.getNymFromPubkey(reactorPubkey);
        const alert = window.NymNotifyView.reactionId((event && event.id) || (rumor && rumor.id) || '', messageId);
        const eventId = alert.eventId;
        const ts = (rumor && rumor.created_at ? rumor.created_at * 1000 : Date.now());
        const msgPreview = this._notifPreviewText((found.msg.content || '').split('\n').filter(l => !l.startsWith('>')).join(' ').trim());
        const preview = msgPreview.length > 80 ? msgPreview.slice(0, 80) + '…' : msgPreview;
        const body = preview ? `reacted ${emoji} to: "${preview}"` : `reacted ${emoji} to your message`;
        const channelInfo = {
            type: 'reaction',
            id: eventId,
            eventId,
            ...(alert.stable ? { stableId: true } : {}),
            pubkey: reactorPubkey,
            messageId,
            sourceType: 'pm',
            sourcePubkey: peer
        };
        const isHistorical = (Date.now() - ts) > 10000;
        if (isHistorical) this._addNotificationToHistory(reactorNym, body, channelInfo, ts);
        else this.showNotification(reactorNym, body, channelInfo, ts);
    },

    _notifyGroupReactionToOurMessage(messageId, emoji, reactorPubkey, groupId, rumor, wrapId) {
        const found = this._findOwnMessageIn(messageId, (key) => key === this.getGroupConversationKey(groupId));
        if (!found) return;

        const reactorNym = this.getNymFromPubkey(reactorPubkey);
        const ts = (rumor && rumor.created_at ? rumor.created_at * 1000 : Date.now());
        const alert = window.NymNotifyView.reactionId(wrapId || (rumor && rumor.id) || '', messageId);
        const eventId = alert.eventId;
        const msgPreview = this._notifPreviewText((found.msg.content || '').split('\n').filter(l => !l.startsWith('>')).join(' ').trim());
        const preview = msgPreview.length > 80 ? msgPreview.slice(0, 80) + '…' : msgPreview;
        const body = preview ? `reacted ${emoji} to: "${preview}"` : `reacted ${emoji} to your message`;
        const channelInfo = {
            type: 'reaction',
            id: eventId,
            eventId,
            ...(alert.stable ? { stableId: true } : {}),
            pubkey: reactorPubkey,
            messageId,
            sourceType: 'group',
            sourceGroupId: groupId
        };
        const isHistorical = (Date.now() - ts) > 10000;
        if (isHistorical) this._addNotificationToHistory(reactorNym, body, channelInfo, ts);
        else this.showNotification(reactorNym, body, channelInfo, ts);
    },

    _markBotPMReceipts(status) {
        const convKey = this.getPMConversationKey(this.verifiedBot.pubkey);
        const messages = this.pmMessages.get(convKey);
        if (!messages) return;
        const statusOrder = { sent: 0, delivered: 1, read: 2 };
        let changed = false;
        for (const msg of messages) {
            if (!msg.isOwn || msg.deliveryStatus === 'failed') continue;
            if ((statusOrder[status] || 0) > (statusOrder[msg.deliveryStatus] || 0)) {
                msg.deliveryStatus = status;
                this.pendingDMs.delete(msg.id);
                this._updateDeliveryStatusEl(msg.nymMessageId || msg.id, status);
                changed = true;
            }
        }
        if (changed) {
            this.channelDOMCache.delete(convKey);
            this.persistPMMessages(convKey);
        }
    },

    // Mirrors BOT_PRO_MODELS in functions/api/bot.js; renders until the live D1-backed catalog loads.
    _botProModelsFallback: [
        { key: 'claude-fable', label: 'Claude Fable 5', credits: 2, max: 16 },
        { key: 'claude-opus', label: 'Claude Opus 5', credits: 1, max: 8 },
        { key: 'claude-sonnet', label: 'Claude Sonnet 5', credits: 1, max: 6 },
        { key: 'claude-haiku', label: 'Claude Haiku 4.5', credits: 1, max: 1 },
        { key: 'gpt-5', label: 'GPT-5.6 Sol', credits: 1, max: 6 },
        { key: 'gpt-5-mini', label: 'GPT-5.4 mini', credits: 1, max: 1 },
        { key: 'gemini-pro', label: 'Gemini 3.1 Pro', credits: 1, max: 5 },
        { key: 'gemini-flash', label: 'Gemini 3.6 Flash', credits: 1, max: 3 },
        { key: 'grok', label: 'Grok 4.6', credits: 1, max: 6 },
        { key: 'kimi', label: 'Kimi K3', credits: 1, max: 3 },
        { key: 'qwen', label: 'Qwen 3.5', credits: 1, max: 3 },
        { key: 'minimax', label: 'MiniMax M3', credits: 1, max: 3 },
        { key: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', credits: 1, max: 3, hosting: 'cloudflare-hosted', reasoning: true, tools: true },
        { key: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', credits: 1, max: 1, hosting: 'cloudflare-hosted', reasoning: true, tools: true },
        { key: 'deepseek-r1-distill-qwen-32b', label: 'DeepSeek R1 Distill Qwen 32B', credits: 1, max: 3, hosting: 'cloudflare-hosted', reasoning: true }
    ],

    // { models: [...], groups: [...], aliases: {} }.
    _botProCatalog: null,
    _botProCatalogAt: 0,

    // Degrades to the built-in list instead of an empty picker.
    _botProModelList() {
        const live = ((this._botProCatalog && this._botProCatalog.models) || [])
            .filter(m => m && (!m.kind || m.kind === 'chat') && !m.command);
        return live.length ? live : this._botProModelsFallback;
    },

    _botProGroups() {
        const live = this._botProCatalog;
        const groups = ((live && live.groups) || []).filter(g => g && (!g.kind || g.kind === 'chat'));
        if (groups.length) return groups;
        return [{ author: '', authorSlug: '', keys: this._botProModelsFallback.map(m => m.key) }];
    },

    _botGeneratorList() {
        return ((this._botProCatalog && this._botProCatalog.models) || [])
            .filter(m => m && (m.kind === 'image' || m.kind === 'video') && m.key);
    },

    _botGeneratorGroups() {
        return ((this._botProCatalog && this._botProCatalog.groups) || [])
            .filter(g => g && (g.kind === 'image' || g.kind === 'video') && Array.isArray(g.keys));
    },

    _botPriceUnavailable() {
        const cat = this._botProCatalog;
        return !!(cat && (cat.priceUnavailable || cat.usdPerCredit === null));
    },

    _botGeneratorDefaultRes(g) {
        const res = Array.isArray(g && g.resolutions) ? g.resolutions : [];
        return (g && g.resolution) || (res.length ? res[res.length - 1].res : '');
    },

    _botGeneratorCredits(v) {
        if (this._botPriceUnavailable() || v === null || v === undefined) return null;
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
    },

    // Resolves a pre-bump pinned key ("claude-opus") to the current name ("claude-opus-5").
    _botProResolveKey(key) {
        const k = String(key || '').trim().toLowerCase();
        if (!k) return '';
        const list = this._botProModelList();
        if (list.some(m => m.key === k)) return k;
        const aliases = (this._botProCatalog && this._botProCatalog.aliases) || {};
        if (aliases[k] && list.some(m => m.key === aliases[k])) return aliases[k];
        return '';
    },

    // Cached for 6h in localStorage so the picker opens instantly and works offline.
    async _loadBotProCatalog(force) {
        const TTL = 6 * 60 * 60 * 1000;
        const now = Date.now();
        if (!force && this._botProCatalog && now - this._botProCatalogAt < TTL) return this._botProCatalog;
        if (!force) {
            try {
                const raw = localStorage.getItem('nym_botpm_model_catalog');
                if (raw) {
                    const cached = JSON.parse(raw);
                    if (cached && Array.isArray(cached.models) && cached.models.length) {
                        this._botProCatalog = cached;
                        this._botProCatalogAt = cached.at || 0;
                        if (now - (cached.at || 0) < TTL) return cached;
                    }
                }
            } catch { }
        }
        const apiHost = typeof this._getApiHost === 'function' ? this._getApiHost() : '';
        if (!apiHost) return this._botProCatalog;
        try {
            const resp = await this._edgeFetch(`https://${apiHost}/api/bot`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'models' })
            });
            const data = await resp.json().catch(() => null);
            if (!resp.ok || !data || !Array.isArray(data.models) || !data.models.length) {
                return this._botProCatalog;
            }
            const cat = {
                models: data.models, groups: data.groups || [], aliases: data.aliases || {},
                source: data.source || '', at: now,
                usdPerCredit: data.usdPerCredit, standardUsdPerCredit: data.standardUsdPerCredit,
                priceUnavailable: !!data.priceUnavailable,
                standardRoutes: data.standardRoutes || [], minChargeCredits: data.minChargeCredits,
                metered: !!data.metered
            };
            this._botProCatalog = cat;
            this._botProCatalogAt = now;
            try { localStorage.setItem('nym_botpm_model_catalog', JSON.stringify(cat)); } catch { }
            return cat;
        } catch {
            return this._botProCatalog;
        }
    },

    // Falls back to the flat per-reply price when the catalog has no published rate.
    _replyBalance(data) {
        if (!data) return null;
        if (typeof data.balanceCredits === 'number') return data.balanceCredits;
        return typeof data.balance === 'number' ? data.balance : null;
    },

    _replyCost(data) {
        if (!data) return 0;
        if (typeof data.costCredits === 'number') return data.costCredits;
        return typeof data.cost === 'number' ? data.cost : 0;
    },

    _creditFigure(v) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '…';
        if (Number.isInteger(n)) return String(n);
        if (n > 0 && n < 0.01) return '<0.01';
        return n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    },

    _creditWord(v, word) {
        const n = Number(v);
        const one = Number.isFinite(n) && n === 1;
        return `${this._creditFigure(v)} ${word}${one ? '' : 's'}`;
    },

    _botProTurnCredits(m) {
        const cat = this._botProCatalog;
        const usd = (cat && !cat.priceUnavailable && Number(cat.usdPerCredit)) || 0;
        const pin = Number(m && m.inUsdPerMTok);
        const pout = Number(m && m.outUsdPerMTok);
        if (!(usd > 0) || !(pin > 0) || !(pout > 0)) return null;
        const spend = (NYMBOT_TURN_IN * pin + NYMBOT_TURN_OUT * pout) / 1e6 / usd;
        const floor = Number(cat.minChargeCredits) || 0;
        return spend < floor ? floor : spend;
    },

    _botProPriceLabel(m) {
        const turn = this._botProTurnCredits(m);
        if (turn !== null) {
            const n = this._creditFigure(turn);
            return `~${n} credit${n === '1' ? '' : 's'} a turn · $${m.inUsdPerMTok}/M in, $${m.outUsdPerMTok}/M out`
                + (Number(m.cacheReadUsdPerMTok) > 0 ? `, $${m.cacheReadUsdPerMTok}/M cached` : '');
        }
        if (m && Number(m.inUsdPerMTok) > 0 && Number(m.outUsdPerMTok) > 0) {
            return `$${m.inUsdPerMTok}/M in, $${m.outUsdPerMTok}/M out`
                + (Number(m.cacheReadUsdPerMTok) > 0 ? `, $${m.cacheReadUsdPerMTok}/M cached` : '');
        }
        const base = `${m.credits} Pro credit${m.credits === 1 ? '' : 's'}`;
        return m.max > m.credits ? `from ${base}, up to ${m.max} for max-length replies` : `${base}/reply`;
    },

    _getBotProModel() {
        try {
            const key = localStorage.getItem('nym_botpm_pro_model') || '';
            if (!key) return null;
            const list = this._botProModelList();
            return list.find(m => m.key === key)
                || list.find(m => m.key === this._botProResolveKey(key))
                || null;
        } catch { return null; }
    },

    _setBotProModel(key, opts) {
        try {
            if (key) localStorage.setItem('nym_botpm_pro_model', key);
            else localStorage.removeItem('nym_botpm_pro_model');
        } catch { }
        if (!(opts && opts.fromSync)) this._noteBotProModelChanged();
        this._renderBotCreditMeta();
    },

    _noteBotProModelChanged() {
        if (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled()) {
            if (typeof this._prefStampSet === 'function') this._prefStampSet('botProModel', Date.now());
            return;
        }
        if (typeof this.notePrefChanged === 'function') this.notePrefChanged('botProModel');
    },

    _botProModelKeyOk(key) {
        return typeof key === 'string' && key.length <= 128 && !/[\u0000-\u001f\u007f]/.test(key);
    },

    _applySyncedBotProModel(key) {
        if (!this._botProModelKeyOk(key)) return;
        this._setBotProModel(key || null, { fromSync: true });
        if (typeof this._refreshBotControlBar === 'function') this._refreshBotControlBar();
    },

    _handleBotModelCommand(trimmed) {
        const arg = trimmed.replace(/^\?model\b/i, '').trim().toLowerCase();
        const current = this._getBotProModel();
        const plural = n => n === 1 ? '' : 's';
        if (!arg) {
            this._loadBotProCatalog();
            const all = this._botProModelList();
            // List at most a provider's worth; the rest go to the picker.
            const groups = this._botProGroups();
            const lines = groups.length > 1
                ? groups.map(g => {
                    const names = g.keys.slice(0, 6).map(k => `<code>${k}</code>`).join(', ');
                    const more = g.keys.length > 6 ? ` +${g.keys.length - 6} more` : '';
                    return `• <strong>${this.escapeHtml(g.author || 'Other')}</strong> — ${names}${more}`;
                }).concat([`<em>${all.length} models available. Tap the model button for the full list with prices.</em>`])
                : all.map(m =>
                    `• <code>${m.key}</code>${current && current.key === m.key ? ' ✓' : ''} — ${this.escapeHtml(m.label)}, ${this._botProPriceLabel(m)}`);
            this._displayBotInfoMessage([
                current
                    ? `Nymbot Pro model: <strong>${this.escapeHtml(current.label)}</strong> (${this._botProPriceLabel(current)}).`
                    : 'Nymbot Pro is off — replies use standard multi-model routing and standard credits.',
                ...lines,
                'Short replies cost the base price; long replies scale with length. The maximum is reserved from your balance per message and only the actual cost is charged.',
                'Use <code>?model &lt;name&gt;</code> to select one, or <code>?model off</code> for standard routing. Pro credits: <code>?buy</code> → Pro.'
            ].join('<br>'));
            return;
        }
        if (arg === 'off' || arg === 'standard' || arg === 'none') {
            this._setBotProModel(null);
            this.displaySystemMessage('Nymbot Pro off — back to standard multi-model routing (standard credits).');
            return;
        }
        const resolved = this._botProResolveKey(arg) || arg;
        const picked = this._botProModelList().find(m => m.key === resolved);
        if (!picked) {
            this.displaySystemMessage(this.uiText(`Unknown model "{arg}". Type ?model to see the available Pro models.`, { arg }));
            return;
        }
        this._setBotProModel(picked.key);
        this.displaySystemMessage(this.uiText(`Nymbot Pro model set to {label} — every reply now uses it ({picked}). Type ?model off to switch back.`, { label: picked.label, picked: this._botProPriceLabel(picked) }));
    },

    _botCheckSvg() {
        return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    },

    _showBotControlBar() {
        const bar = document.getElementById('botControlBar');
        if (!bar) return;
        bar.classList.remove('nm-hidden');
        this._refreshBotControlBar();
        this._loadBotProCatalog().then(() => this._refreshBotControlBar()).catch(() => { });
        if (typeof this.botRunsOnChatOpen === 'function') this.botRunsOnChatOpen();
    },

    _hideBotControlBar() {
        const bar = document.getElementById('botControlBar');
        if (bar) bar.classList.add('nm-hidden');
    },

    // Never toggles visibility, so it's safe to call after any state change.
    _refreshBotControlBar() {
        const bar = document.getElementById('botControlBar');
        if (!bar) return;
        const proModel = this._getBotProModel();
        const isPro = !!proModel;
        bar.querySelectorAll('.bot-tier-btn').forEach(btn => {
            const active = (btn.dataset.tier === 'pro') === isPro;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        const modelBtn = document.getElementById('botModelBtn');
        const modelLabel = document.getElementById('botModelBtnLabel');
        if (modelLabel) {
            modelLabel.textContent = proModel ? proModel.label : 'Auto-routed';
            // A pinned model is a brand name and is never localized.
            modelLabel.toggleAttribute('data-no-i18n', !!proModel);
        }
        if (modelBtn) modelBtn.classList.toggle('active', isPro);
        const anonBtn = document.getElementById('botAnonBtn');
        const anonOn = typeof this.botAnonEnabled === 'function' && this.botAnonEnabled();
        if (anonBtn) {
            anonBtn.classList.toggle('active', anonOn);
            anonBtn.setAttribute('data-tip', anonOn
                ? 'Anonymous: Nymbot sees a throwaway key, not your nym'
                : 'Chat from a throwaway key Nymbot cannot link to your nym');
        }
        this._renderBotChip(isPro);
    },

    _botChipNow() {
        return Date.now();
    },

    _botChipKey(anon) {
        if (typeof anon !== 'boolean') {
            if (this._botAnonPending()) return null;
            anon = typeof this.botAnonReady === 'function' && this.botAnonReady();
        }
        if (!anon) return this.pubkey || null;
        return typeof this.botAnonPubkey === 'function' ? this.botAnonPubkey() : null;
    },

    _botAnonPending() {
        return typeof this.botAnonEnabled === 'function' && this.botAnonEnabled() &&
            !(typeof this.botAnonReady === 'function' && this.botAnonReady());
    },

    _botAnonPendingNotice() {
        const blocked = typeof this.botAnonBlockedReason === 'function' ? this.botAnonBlockedReason() : null;
        this.displaySystemMessage(blocked
            ? this.uiText('Anonymous Nymbot chat: {reason}', { reason: blocked })
            : this.uiText('Anonymous Nymbot chat is not ready on this device yet.'));
    },

    _botFreeSet(key, free) {
        if (!key || !free || typeof free !== 'object' || !Number.isFinite(Number(free.left))) return;
        if (!(this._botFree instanceof Map)) this._botFree = new Map();
        this._botFree.delete(key);
        this._botFree.set(key, {
            left: Number(free.left),
            limit: Number.isFinite(Number(free.limit)) && free.limit != null ? Number(free.limit) : null,
            resetsAt: Number.isFinite(Number(free.resetsAt)) && free.resetsAt != null ? Number(free.resetsAt) : null
        });
        if (this._botFree.size > 8) this._botFree.delete(this._botFree.keys().next().value);
        this._refreshBotControlBar();
    },

    _botChipView(s) {
        const DAY = 86400000;
        const noBuy = !!s.purchasesDisabled;
        const buyTip = noBuy ? 'Nymbot credits' : 'Buy Nymbot credits';
        const bal = typeof s.balance === 'number' && Number.isFinite(s.balance) ? s.balance : null;
        if (bal !== null && bal > 0) return { label: null, figure: bal, tip: buyTip };
        const f = s.free;
        if (s.tier !== 'pro' && f && f.left != null && Number.isFinite(Number(f.left))) {
            let left = Math.max(0, Math.floor(Number(f.left)));
            const limit = f.limit != null && Number.isFinite(Number(f.limit)) ? Math.max(0, Math.floor(Number(f.limit))) : null;
            let at = f.resetsAt != null && Number.isFinite(Number(f.resetsAt)) ? Number(f.resetsAt) : null;
            const now = Number(s.now);
            if (at !== null && limit !== null && Number.isFinite(now) && now >= at) {
                at += Math.ceil((now - at + 1) / DAY) * DAY;
                left = limit;
            }
            if (left > 0) {
                return at !== null
                    ? { label: '{n} free', n: left, tip: 'Free replies left today. Resets at {time}', at }
                    : { label: '{n} free', n: left, tip: 'Free replies left today' };
            }
            if (!noBuy) return { label: 'Buy', tip: buyTip };
            return at !== null
                ? { label: '{n} free', n: 0, tip: 'Free replies reset at {time}', at }
                : { label: '{n} free', n: 0, tip: 'Free replies left today' };
        }
        if (s.tier === 'pro' && bal !== null) return noBuy ? { label: null, figure: 0, tip: buyTip } : { label: 'Buy', tip: buyTip };
        return { label: noBuy ? 'Free' : 'Buy', tip: buyTip };
    },

    _renderBotChip(isPro) {
        const btn = document.getElementById('botBuyBtn');
        if (!btn) return;
        const key = this._botChipKey();
        const free = this._botFree instanceof Map && key ? (this._botFree.get(key) || null) : null;
        const now = this._botChipNow();
        const v = this._botChipView({
            tier: isPro ? 'pro' : 'standard',
            balance: isPro ? this._lastBotProCredits : this._lastBotCredits,
            free,
            now,
            purchasesDisabled: false
        });
        let label;
        if (v.label === '{n} free') label = this.uiText('{n} free', { n: String(v.n) });
        else if (v.label === 'Free') label = this.uiText('Free');
        else if (v.label === 'Buy') label = this.uiText('Buy');
        else label = this._creditFigure(v.figure);
        const span = btn.querySelector('.bot-ctrl-label');
        if (span) {
            span.textContent = label;
            span.toggleAttribute('data-no-i18n', true);
        }
        let time = '';
        if (v.at) {
            try {
                const lang = typeof this.getUiLanguage === 'function' ? this.getUiLanguage() : undefined;
                time = new Date(v.at).toLocaleTimeString(lang || undefined, { hour: 'numeric', minute: '2-digit' });
            } catch (_) {
                time = new Date(v.at).toLocaleTimeString();
            }
        }
        let tip;
        if (v.tip === 'Free replies left today. Resets at {time}') tip = this.uiText('Free replies left today. Resets at {time}', { time });
        else if (v.tip === 'Free replies reset at {time}') tip = this.uiText('Free replies reset at {time}', { time });
        else if (v.tip === 'Free replies left today') tip = this.uiText('Free replies left today');
        else if (v.tip === 'Nymbot credits') tip = this.uiText('Nymbot credits');
        else tip = this.uiText('Buy Nymbot credits');
        btn.setAttribute('data-tip', tip);
        if (this._botChipTimer) clearTimeout(this._botChipTimer);
        this._botChipTimer = null;
        let wake = null;
        if (free && free.resetsAt !== null && free.limit !== null) {
            wake = free.resetsAt > now ? free.resetsAt : free.resetsAt + Math.ceil((now - free.resetsAt + 1) / 86400000) * 86400000;
        }
        if (wake !== null) {
            this._botChipTimer = setTimeout(() => {
                this._botChipTimer = null;
                this._refreshBotControlBar();
            }, Math.min(2147483647, Math.max(0, wake - now) + 50));
        }
    },

    // Standard drops to multi-model routing; Pro opens the picker (matches the Flutter tabs).
    botSetTier(tier) {
        if (tier === 'pro') {
            this.openBotModelModal();
            return;
        }
        if (this._getBotProModel()) {
            this._setBotProModel(null);
            this.displaySystemMessage('Nymbot Pro off — back to standard multi-model routing (standard credits).');
        }
        this._refreshBotControlBar();
    },

    openBotCreditsModal() {
        this.showBotCreditsModal(null, this._getBotProModel() ? 'pro' : 'standard');
    },

    openBotModelModal() {
        const list = document.getElementById('botModelList');
        const modal = document.getElementById('botModelModal');
        if (!list || !modal) return;
        const search = document.getElementById('botModelSearch');
        if (search) {
            search.value = '';
            if (!search.dataset.bound) {
                search.dataset.bound = '1';
                search.addEventListener('input', () => this._renderBotModelList(search.value));
            }
        }
        this._renderBotModelList('');
        modal.classList.add('active');
        this._loadBotProCatalog(true).then((cat) => {
            if (cat && modal.classList.contains('active')) {
                this._renderBotModelList(search ? search.value : '');
            }
        }).catch(() => { });
    },

    // `filter` matches name, key, provider and blurb.
    _renderBotModelList(filter) {
        const list = document.getElementById('botModelList');
        if (!list) return;
        const q = String(filter || '').trim().toLowerCase();
        const current = this._getBotProModel();
        const check = this._botCheckSvg();
        const byKey = new Map(this._botProModelList().map(m => [m.key, m]));
        const rows = [];

        if (this._botPriceUnavailable()) {
            rows.push('<div class="bot-modal-status warn bot-model-notice">The Bitcoin price can’t be checked right now, so credit estimates are hidden. Paid messages will wait until it’s back.</div>');
        }

        if (!q) {
            rows.push(`<button class="bot-model-row${!current ? ' selected' : ''}" type="button" data-action="botSelectModel" data-model="">
                <span class="bot-model-row-main">
                    <span class="bot-model-row-name">Standard <span class="bot-model-row-tag">auto-routed</span></span>
                    <span class="bot-model-row-desc">Best model per task · 10 sats each (standard credits)</span>
                </span>
                <span class="bot-model-check">${!current ? check : ''}</span>
            </button>`);
        }

        const matches = (m) => !q || [m.key, m.label, m.author, m.description, m.kind === 'chat' ? '' : m.kind]
            .some(v => String(v || '').toLowerCase().includes(q));

        let shown = 0;
        for (const g of this._botProGroups()) {
            const models = g.keys.map(k => byKey.get(k)).filter(m => m && matches(m));
            if (!models.length) continue;
            if (g.author) {
                const marks = window.NymbotBrands;
                const tile = marks && g.authorSlug ? marks.markup(g.authorSlug, 16) : '';
                rows.push(`<div class="bot-model-group" data-no-i18n>${tile}${this.escapeHtml(g.author)}</div>`);
            }
            for (const m of models) {
                shown++;
                const sel = !!(current && current.key === m.key);
                const tags = [];
                if (m.vision) tags.push('vision');
                if (m.reasoning) tags.push('reasoning');
                if (m.tools) tags.push('tools');
                // Cloudflare-hosted weights run on the AI binding with no gateway hop.
                if (m.hosting === 'cloudflare-hosted') tags.push('cloudflare');
                const meta = [this._botProPriceLabel(m)].concat(tags.length ? [tags.join(' · ')] : []).join(' — ');
                rows.push(`<button class="bot-model-row bot-model-row-pro${sel ? ' selected' : ''}" type="button" data-action="botSelectModel" data-model="${this.escapeHtml(m.key)}">
                <span class="bot-model-row-main">
                    <span class="bot-model-row-name" data-no-i18n>${this.escapeHtml(m.label)}</span>
                    ${m.description ? `<span class="bot-model-row-about" data-no-i18n>${this.escapeHtml(m.description)}</span>` : ''}
                    <span class="bot-model-row-desc">${this.escapeHtml(meta)}</span>
                </span>
                <span class="bot-model-check">${sel ? check : ''}</span>
            </button>`);
            }
        }
        shown += this._renderBotGeneratorRows(rows, matches, current);
        if (!shown && q) {
            rows.push(`<div class="bot-model-empty">No model matches “${this.escapeHtml(filter)}”.</div>`);
        }
        list.innerHTML = rows.join('');
    },

    _renderBotGeneratorRows(rows, matches, current) {
        const byKey = new Map(this._botGeneratorList().map(m => [m.key, m]));
        if (!byKey.size) return 0;
        const groups = this._botGeneratorGroups();
        const grouped = new Set(groups.flatMap(g => g.keys));
        const loose = [...byKey.keys()].filter(k => !grouped.has(k));
        const all = loose.length ? groups.concat([{ author: '', authorSlug: '', keys: loose }]) : groups;
        const kindWord = { image: 'image', video: 'video' };
        const out = [];
        let shown = 0;
        for (const g of all) {
            const gens = g.keys.map(k => byKey.get(k)).filter(m => m && matches(m));
            if (!gens.length) continue;
            if (g.author) {
                const marks = window.NymbotBrands;
                const tile = marks && g.authorSlug ? marks.markup(g.authorSlug, 16) : '';
                const kind = kindWord[g.kind] ? ` <span class="bot-model-group-kind">${kindWord[g.kind]}</span>` : '';
                out.push(`<div class="bot-model-group">${tile}<span data-no-i18n>${this.escapeHtml(g.author)}</span>${kind}</div>`);
            }
            for (const m of gens) {
                shown++;
                out.push(this._botGeneratorRowHtml(m, current));
            }
        }
        if (!shown) return 0;
        rows.push('<div class="bot-model-section">Generators</div>');
        rows.push(...out);
        return shown;
    },

    _botGeneratorRowHtml(m, current) {
        const key = this.escapeHtml(m.key);
        const credits = this._botGeneratorCredits(m.credits);
        const price = credits === null ? 'price unavailable' : this._creditWord(credits, 'Pro credit');
        const meta = [price];
        if (m.needsImage) meta.push(m.kind === 'video' ? 'Animates a picture you send' : 'Edits a picture you send');
        const tag = current ? '' : ' <span class="bot-model-row-tag">Needs a Pro model</span>';
        const res = Array.isArray(m.resolutions) ? m.resolutions.filter(r => r && r.res) : [];
        const def = this._botGeneratorDefaultRes(m);
        const chips = m.kind === 'video' && res.length > 1
            ? `<span class="bot-gen-res">${res.map(r => {
                const sel = r.res === def;
                const c = this._botGeneratorCredits(r.credits);
                const label = c === null ? this.escapeHtml(r.res) : `${this.escapeHtml(r.res)} · ${this._creditFigure(c)}`;
                const aria = c === null ? `${r.res}, price unavailable` : `${r.res}, ${this._creditWord(c, 'Pro credit')}`;
                return `<button class="bot-gen-res-chip${sel ? ' selected' : ''}" type="button" data-action="botPickGenerator" data-generator="${key}" data-res="${this.escapeHtml(r.res)}" aria-pressed="${sel ? 'true' : 'false'}" aria-label="${this.escapeHtml(aria)}">${label}</button>`;
            }).join('')}</span>`
            : '';
        return `<div class="bot-model-row bot-gen-row">
                <button class="bot-gen-pick" type="button" data-action="botPickGenerator" data-generator="${key}">
                    <span class="bot-model-row-main">
                        <span class="bot-model-row-name"><span data-no-i18n>${this.escapeHtml(m.label)}</span>${tag}</span>
                        ${m.description ? `<span class="bot-model-row-about" data-no-i18n>${this.escapeHtml(m.description)}</span>` : ''}
                        <span class="bot-model-row-desc">${this.escapeHtml(meta.join(' · '))}</span>
                    </span>
                </button>
                ${chips}
            </div>`;
    },

    _botPickGenerator(key, res) {
        const g = this._botGeneratorList().find(m => m.key === key);
        if (!g) return;
        const base = g.command || `?${g.kind} --model ${String(g.key).split(':').pop()}`;
        const def = this._botGeneratorDefaultRes(g);
        const pick = g.kind === 'video' && res && res !== def ? ` --res ${res}` : '';
        const text = `${base}${pick} `;
        window.closeModal('botModelModal');
        const input = document.getElementById('messageInput');
        if (!input) return;
        input.value = text;
        input.focus();
        input.selectionStart = text.length;
        if (typeof this.autoResizeTextarea === 'function') this.autoResizeTextarea(input);
        if (typeof this.handleInputChange === 'function') this.handleInputChange(text);
    },

    _botSelectModel(key) {
        const prev = this._getBotProModel();
        const picked = key
            ? this._botProModelList().find(m => m.key === (this._botProResolveKey(key) || key))
            : null;
        if (key && !picked) return;
        this._setBotProModel(picked ? picked.key : null);
        if (picked) {
            this.displaySystemMessage(this.uiText(`Nymbot Pro model set to {label} — every reply now uses it ({picked}). Type ?model off to switch back.`, { label: picked.label, picked: this._botProPriceLabel(picked) }));
        } else if (prev) {
            this.displaySystemMessage('Nymbot Pro off — back to standard multi-model routing (standard credits).');
        }
        this._refreshBotControlBar();
        window.closeModal('botModelModal');
    },

    _setBotCreditDisplay(balance) {
        if (typeof balance === 'number') this._lastBotCredits = balance;
        this._renderBotCreditMeta();
    },

    _setBotProCreditDisplay(balance) {
        if (typeof balance === 'number') this._lastBotProCredits = balance;
        this._renderBotCreditMeta();
    },

    _renderBotCreditMeta() {
        this._refreshBotControlBar();
        const el = document.getElementById('botCreditMeta');
        if (!el) return;
        const proModel = this._getBotProModel();
        const std = this._lastBotCredits;
        const pro = this._lastBotProCredits;
        const anonTag = (typeof this.botAnonEnabled === 'function' && this.botAnonEnabled()) ? 'anonymous · ' : '';
        if (proModel) {
            const proText = typeof pro === 'number' ? this._creditFigure(pro) : '…';
            el.textContent = `${anonTag}${proText} Pro credit${pro === 1 ? '' : 's'} · ${proModel.label}`;
            return;
        }
        if (typeof std !== 'number') return;
        el.textContent = (typeof pro === 'number' && pro > 0)
            ? `${anonTag}${this._creditFigure(std)} standard · ${this._creditFigure(pro)} Pro credits left`
            : `${anonTag}${this._creditWord(std, 'credit')} left`;
    },

    async _refreshBotCreditMeta(quiet) {
        this._setBotCreditDisplay();
        const held = !!quiet && !(typeof this._botAnonAutoRoute === 'function' && this._botAnonAutoRoute('balance'));
        const bal = held ? null : await this._checkBotCredits(false);
        if (bal === null && typeof this._lastBotCredits !== 'number') {
            const el = document.getElementById('botCreditMeta');
            if (el) el.textContent = 'credits unavailable';
        }
    },

    async _handleBotPM(content, wrapId, heldLong, claim, lane) {
        // Fold a localized leading command back to English before ?command matching.
        const trimmed = this.canonicalizeCommandInput((content || '').trim());
        this._markBotPMReceipts('delivered');
        if (/^\?(help|commands)\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this._displayBotPmHelp();
            return;
        }
        if (/^\?balance\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this._checkBotCredits(true, claim, lane === true);
            return;
        }
        if (/^\?buy\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this.showBotCreditsModal(null, this._getBotProModel() ? 'pro' : 'standard');
            return;
        }
        if (/^\?model\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this._handleBotModelCommand(trimmed);
            return;
        }
        if (/^\?(git|github)\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this.displaySystemMessage('Repositories are in the Nymbot apps, not in Nymchat. Nothing you typed after ?git was sent. Connect a repository at nymbot.ai.');
            return;
        }
        if (/^\?anon\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this.openBotAnonModal();
            return;
        }
        if (/^\?clear\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this._clearBotPMHistory(claim, lane === true);
            return;
        }
        if (/^\?transfer\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            this._handleBotTransferCommand(trimmed, claim, lane === true);
            return;
        }
        if (/^\?gift\b/i.test(trimmed)) {
            this._markBotPMReceipts('read');
            const arg = trimmed.replace(/^\?gift\b/i, '').trim().replace(/^@/, '');
            if (!arg) {
                this.displaySystemMessage('Usage: ?gift @nym#xxxx — gift Nymbot credits to another user.');
                return;
            }
            const giftPubkey = this.resolvePubkeyFromNym(arg);
            if (!giftPubkey) {
                this.displaySystemMessage(this.uiText(`Could not find user "{arg}". Try ?gift with their full nym (e.g. ?gift @cyber_wolf#a3f2).`, { arg }));
                return;
            }
            const giftNym = this.stripPubkeySuffix(this.getNymFromPubkey(giftPubkey));
            this.showBotCreditsModal({ pubkey: giftPubkey, nym: giftNym });
            return;
        }
        if (!wrapId) {
            this.displaySystemMessage('Nymbot: could not publish your encrypted message. Please try again.');
            return;
        }
        const apiHost = this._getApiHost();
        if (!apiHost) return;
        const isFresh = /^\s*!\s*\S/.test(content);
        const proModel = this._getBotProModel();
        const reqExtra = { eventId: wrapId, fresh: isFresh };
        const long = heldLong || (this._botLongParts instanceof Map ? this._botLongParts.get(wrapId) : null);
        if (long) {
            reqExtra.parts = long.parts.slice();
            reqExtra.wraps = long.wraps.slice();
            if (this._botLongParts instanceof Map) this._botLongParts.delete(wrapId);
        }
        const sent = this._botOwnMessageForWrap(wrapId);
        const anonRouted = lane === true || !!((sent && sent.anonSender) || (this._anonLaneIds && this._anonLaneIds.has(wrapId)));
        const anonAnnouncement = anonRouted ? this._botAnonAnnouncement() : null;
        if (anonAnnouncement) {
            reqExtra.pqAnnouncement = anonAnnouncement;
        } else if (!anonRouted && this._pqSelfSignedAnnouncement) {
            reqExtra.pqAnnouncement = this._pqSelfSignedAnnouncement;
        }
        const cmdAlias = this.commandAliasHint(content);
        if (cmdAlias) reqExtra.cmdAlias = cmdAlias;
        if (proModel) reqExtra.proModel = proModel.key;
        const own = this._botOwnMessageForWrap(wrapId);
        const run = this._botRunStart({
            id: (own && own.nymMessageId) || wrapId,
            eventId: wrapId,
            thread: (own && own.threadRoot) || '',
            content,
            extra: reqExtra,
            anon: anonRouted
        });
        if (run && run.done) await run.done;
    },

    _showBotPriceRetry(content, wrapId, extra, anon) {
        if (!this._botPriceRetries) this._botPriceRetries = new Map();
        const id = 'bpr-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        const long = extra && Array.isArray(extra.parts) && Array.isArray(extra.wraps) ? { parts: extra.parts.slice(), wraps: extra.wraps.slice() } : null;
        this._botPriceRetries.set(id, { content, wrapId, long, anon: anon === true });
        this.displaySystemMessage(
            `Nymbot can’t check the Bitcoin price right now, so it couldn’t price that message. Nothing was charged. <button class="bot-retry-btn" type="button" data-action="botRetryPM" data-retry-id="${id}">Retry</button>`,
            'system', { html: true, feed: true });
    },

    async _botRetryPM(id) {
        const entry = this._botPriceRetries && this._botPriceRetries.get(id);
        if (!entry) return;
        if (entry.anon && !(typeof this.botAnonIdentity === 'function' && this.botAnonIdentity())) {
            this.displaySystemMessage(this.uiText('Anonymous Nymbot chat is not ready on this device yet.'));
            return;
        }
        this._botPriceRetries.delete(id);
        const btn = typeof document.querySelector === 'function'
            ? document.querySelector(`[data-retry-id="${id}"]`)
            : null;
        if (btn) btn.remove();
        await this._handleBotPM(entry.content, entry.wrapId, entry.long || null, undefined, entry.anon === true);
    },

    async _checkBotCredits(display, claim, lane) {
        try {
            const apiHost = this._getApiHost();
            if (!apiHost) return null;
            if (!lane && this._botAnonPending()) {
                if (display) this._botAnonPendingNotice();
                return null;
            }
            const anonLane = !!lane || (typeof this.botAnonReady === 'function' && this.botAnonReady());
            const key = this._botChipKey(anonLane);
            const { status, data } = await this._botMoneyRequest('balance', {}, lane ? { anon: true } : undefined);
            if (status >= 400 || !data || data.error) {
                if (display) this.displaySystemMessage(this.uiText('Nymbot: {error}', { error: (data && data.error) || this.uiText('could not check balance') }));
                return null;
            }
            this._setBotCreditDisplay(
                data.balanceCredits != null ? data.balanceCredits : data.balance);
            const proLeft = data.proBalanceCredits != null ? data.proBalanceCredits : data.proBalance;
            if (typeof proLeft === 'number') this._setBotProCreditDisplay(proLeft);
            this._botFreeSet(key, data.free);
            if (display) {
                const b = (data.balanceCredits != null ? data.balanceCredits : data.balance) || 0;
                const p = (data.proBalanceCredits != null ? data.proBalanceCredits : data.proBalance) || 0;
                const anon = anonLane;
                this._displayBotInfoMessage((anon ? 'Your anonymous balance: ' : 'Your balance: ') +
                    `<strong>${this._creditFigure(b)}</strong> standard credit${b === 1 ? '' : 's'} · <strong>${this._creditFigure(p)}</strong> Pro credit${p === 1 ? '' : 's'}.` +
                    (anon ? ' Type <code>?anon</code> to move more credits across from your nym.' : '') +
                    (b <= 0 && p <= 0 ? ' Type <code>?buy</code> to purchase more.' : ''));
            }
            return data.balanceCredits != null ? data.balanceCredits : data.balance;
        } catch (e) {
            if (display) this.displaySystemMessage('Could not reach Nymbot to check your balance.');
            return null;
        }
    },

    movePMToTop(pubkey, messageTimestamp) {
        const pmList = document.getElementById('pmList');
        const pmItem = pmList.querySelector(`[data-pubkey="${pubkey}"]`);

        if (pmItem) {
            const ts = messageTimestamp || Date.now();
            const currentTs = parseInt(pmItem.dataset.lastMessageTime || '0');
            const newTs = Math.max(ts, currentTs);
            pmItem.dataset.lastMessageTime = newTs;

            const conversation = this.pmConversations.get(pubkey);
            if (conversation) {
                conversation.lastMessageTime = newTs;
            }

            pmItem.remove();
            this.insertPMInOrder(pmItem, pmList);

        }
    },

    // Shared so every caller produces identical markup and no badge is dropped.
    _renderPMHeaderForPubkey(pubkey, displayName) {
        if (!(this.inPMMode && this.currentPM === pubkey)) return;
        const channelEl = document.getElementById('currentChannel');
        if (!channelEl) return;
        const baseNym = window.NymSuffix.capBase(this.resolveDisplayNym(pubkey, displayName || ''));
        const suffix = this.getPubkeySuffix(pubkey);
        const safePk = this._safePubkey(pubkey);
        const flairHtml = this.getFlairForUser(pubkey);
        const ringCls = this._ringPeek(pubkey);
        const friendBadge = this.getFriendBadgeHtml(pubkey);
        const verifiedBadge = this.isVerifiedDeveloper(pubkey)
            ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
            : this.isVerifiedBot(pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedBot.title}">✓</span>`
                : '';
        const supporterMark = this._supporterMarkFor(pubkey);
        const tint = this._nickTint(pubkey);
        const pmHeaderSig = `${tint}|${safePk}|${baseNym}|${suffix}|${flairHtml}|${ringCls}|${verifiedBadge}|${supporterMark}|${friendBadge}`;
        if (channelEl.dataset.pmHeaderSig === pmHeaderSig) return;
        const pmAvatarSrc = this.getAvatarUrl(pubkey);
        const lastSeenHtml = typeof this._pmLastSeenHtml === 'function' ? this._pmLastSeenHtml(pubkey) : '';
        const displayNym = `<span class="pm-name-text ${tint}">${this.escapeHtml(window.NymSuffix.shown(baseNym))}</span><span class="nym-suffix ${tint}">#${suffix}</span>${flairHtml}${verifiedBadge}${supporterMark}${friendBadge}`;
        channelEl.innerHTML = `<span class="pm-header-row">${this._pmHeaderAvatarHtml(pubkey, pmAvatarSrc, safePk, ringCls)}${displayNym}</span>${lastSeenHtml}`;
        channelEl.dataset.pmHeaderSig = pmHeaderSig;
        if (typeof this._meshRefreshHeaderGlyph === 'function') this._meshRefreshHeaderGlyph();
        // Preserve the header's click-to-open-profile behavior across rebuilds.
        const row = channelEl.querySelector('.pm-header-row');
        if (row) {
            row.classList.add('header-clickable');
            row.onclick = (e) => this.showContextMenu(e, `${baseNym}#${suffix}`, pubkey, null, null, true);
        }
    },

    updatePMNicknameFromProfile(pubkey, profileName) {
        if (!profileName) return;
        const clean = this.parseNymFromDisplay(profileName);

        if (this.pmConversations.has(pubkey)) {
            this.pmConversations.get(pubkey).nym = clean;
        }

        // Column view composes its title once, so refresh it after the memory update above.
        if (typeof this._cvRefreshColumnTitles === 'function') {
            this._cvRefreshColumnTitles(pubkey);
        }

        const item = document.querySelector(`.pm-item[data-pubkey="${pubkey}"]`);
        if (item) {
            const suffix = this.getPubkeySuffix(pubkey);
            const verifiedBadge = this.isVerifiedDeveloper(pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
                : this.isVerifiedBot(pubkey)
                    ? `<span class="verified-badge" data-tip="${this.verifiedBot.title}">✓</span>`
                    : '';
            const sidebarFlair = this.getFlairForUser(pubkey);
            const sidebarFriendBadge = this.getFriendBadgeHtml(pubkey);
            const pmNameEl = item.querySelector('.pm-name');
            if (pmNameEl) {
                pmNameEl.innerHTML = `${window.NymSuffix.sqHtml(clean, suffix)}${sidebarFlair} ${verifiedBadge}${sidebarFriendBadge}`;
            }
            const rowHidden = pubkey !== this.pubkey && typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey, clean);
            if (item.classList.contains('cf-hidden-row') !== rowHidden) {
                item.classList.toggle('cf-hidden-row', rowHidden);
                if (typeof this.updateViewMoreButton === 'function') this.updateViewMoreButton('pmList');
            }
        }

        const suffix = this.getPubkeySuffix(pubkey);
        const verifiedBadge = this.isVerifiedDeveloper(pubkey)
            ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
            : this.isVerifiedBot(pubkey)
                ? '<span class="verified-badge" data-tip="Nymchat Bot">✓</span>'
                : '';
        const flairHtml = this.getFlairForUser(pubkey);
        const avatarSrc = this.getAvatarUrl(pubkey);
        const userShopItems = this.getUserShopItems(pubkey);
        const friendBadge = this.getFriendBadgeHtml(pubkey);
        const safePk = this._safePubkey(pubkey);
        let supporterBadge = userShopItems?.supporter ? this._supporterBadgeMarkup() : '';
        // Shop data may not be loaded yet; keep an on-screen supporter badge until it confirms.
        if (!userShopItems && safePk &&
            document.querySelector(`.message[data-pubkey="${safePk}"] .author-clickable .supporter-badge`)) {
            supporterBadge = this._supporterBadgeMarkup();
        }
        const authorSig = `${clean}|${suffix}|${flairHtml}|${verifiedBadge}|${supporterBadge}|${friendBadge}`;
        const authorRing = this._ringClass(pubkey, userShopItems);
        document.querySelectorAll(`.message[data-pubkey="${safePk}"] .message-author`).forEach(el => {
            // Update only the inner span to preserve bubble-time and the click handler.
            const clickable = el.querySelector('.author-clickable');
            const avatarHtml = `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${authorRing}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">`;
            if (clickable) {
                if (clickable.dataset.authorSig === authorSig) return;
                clickable.dataset.authorSig = authorSig;
                const existingAvatar = clickable.querySelector('img.avatar-message');
                clickable.innerHTML = `<span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(clean, suffix)}${flairHtml}${verifiedBadge}${supporterBadge}${friendBadge}`;
                if (existingAvatar) clickable.prepend(existingAvatar);
                else clickable.insertAdjacentHTML('afterbegin', avatarHtml);
                if (typeof this._dedupeAuthorBadges === 'function') this._dedupeAuthorBadges(el);
            } else {
                // Fallback: full rewrite for older messages missing the author-clickable wrapper.
                const bubbleTime = el.querySelector('.bubble-time');
                const bubbleHtml = bubbleTime ? bubbleTime.outerHTML : '';
                const existingAvatar = el.querySelector('img.avatar-message');
                el.innerHTML = `${bubbleHtml}<span class="author-clickable"><span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(clean, suffix)}${flairHtml}${verifiedBadge}${supporterBadge}${friendBadge}</span><span class="nym-bracket">&gt;</span>`;
                const newClickable = el.querySelector('.author-clickable');
                if (newClickable) {
                    if (existingAvatar) newClickable.prepend(existingAvatar);
                    else newClickable.insertAdjacentHTML('afterbegin', avatarHtml);
                    newClickable.style.cursor = 'pointer';
                    const msgEl = el.closest('.message');
                    const msgId = msgEl ? msgEl.dataset.messageId : null;
                    const rawContent = msgEl ? msgEl.dataset.rawContent : null;
                    const isPM = msgEl ? !!msgEl.dataset.isPM : false;
                    newClickable.addEventListener('click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this.showContextMenu(e, `${clean}#${suffix}`, pubkey, rawContent, msgId, false, isPM ? msgId : null);
                        return false;
                    });
                }
            }
        });

        this._renderPMHeaderForPubkey(pubkey, clean);

        const notif = document.querySelector(`.notification[data-pubkey="${pubkey}"] .notification-title`);
        if (notif) {
            this.renderNymText(notif, `PM from ${clean}#${suffix}`, [pubkey]);
        }
    },

    _pmSupportTokenStore() {
        const owner = this.pubkey || '';
        if (this._pmSupportTokenCache && this._pmSupportTokenCache.owner === owner) return this._pmSupportTokenCache.map;
        const map = new Map();
        try {
            const raw = JSON.parse(localStorage.getItem(`nym_pm_support_tokens_${owner}`) || '{}');
            for (const [pk, list] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
                if (!/^[0-9a-f]{64}$/.test(pk) || !Array.isArray(list)) continue;
                const clean = list.filter(e => e && typeof e.t === 'string' && /^[0-9a-f]{64}$/.test(e.t) && Number.isFinite(e.ts))
                    .slice(0, this.PM_SUPPORT_TOKENS_PER_PEER);
                if (clean.length) map.set(pk, clean);
            }
        } catch (_) { }
        this._pmSupportTokenCache = { owner, map };
        return map;
    },

    PM_SUPPORT_TOKENS_PER_PEER: 4,
    PM_SUPPORT_TOKEN_PEERS: 256,

    pmSupportTokensFor(pubkey) {
        const list = pubkey ? this._pmSupportTokenStore().get(pubkey) : null;
        return list ? list.map(e => e.t) : [];
    },

    pmSupportTokenFor(pubkey) {
        return this.pmSupportTokensFor(pubkey)[0] || null;
    },

    _notePmSupportToken(peerPubkey, rumor) {
        if (!rumor || rumor.kind !== 14 || !Array.isArray(rumor.tags)) return false;
        if (typeof peerPubkey !== 'string' || !/^[0-9a-f]{64}$/.test(peerPubkey) || peerPubkey === this.pubkey) return false;
        const tag = rumor.tags.find(t => Array.isArray(t) && t[0] === 'nymbot-support' && typeof t[1] === 'string');
        const token = tag ? tag[1].toLowerCase() : '';
        if (!/^[0-9a-f]{64}$/.test(token)) return false;
        const ts = Number.isFinite(rumor.created_at) ? rumor.created_at : 0;
        const map = this._pmSupportTokenStore();
        const prior = map.get(peerPubkey) || [];
        const existing = prior.find(e => e.t === token);
        const next = [{ t: token, ts: Math.max(ts, existing ? existing.ts : 0) }, ...prior.filter(e => e.t !== token)];
        next.sort((a, b) => b.ts - a.ts);
        map.delete(peerPubkey);
        map.set(peerPubkey, next.slice(0, this.PM_SUPPORT_TOKENS_PER_PEER));
        while (map.size > this.PM_SUPPORT_TOKEN_PEERS) {
            let stalest = null;
            let stalestTs = Infinity;
            for (const [pk, list] of map) {
                const newest = list.length ? list[0].ts : 0;
                if (newest < stalestTs) { stalest = pk; stalestTs = newest; }
            }
            map.delete(stalest);
        }
        try {
            localStorage.setItem(`nym_pm_support_tokens_${this.pubkey || ''}`, JSON.stringify(Object.fromEntries(map)));
        } catch (_) { }
        this._refreshPmSupportBadge(peerPubkey);
        return true;
    },

    _pmMeshGlyphHtml(pubkey) {
        if (!/^mesh:/.test(String(pubkey || ''))) return '';
        const label = this.escapeHtml(typeof this.uiText === 'function' ? this.uiText('Bluetooth mesh') : 'Bluetooth mesh');
        return ` <span class="pm-mesh-glyph" role="img" aria-label="${label}" title="${label}"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6.5 6.5 17.5 17.5 12 23 12 1 17.5 6.5 6.5 17.5"/></svg></span>`;
    },

    _pmSupportBadgeHtml(pubkey) {
        return this.pmSupportTokenFor(pubkey) ? '<span class="std-badge pm-support-badge">Nymbot support</span>' : '';
    },

    _refreshPmSupportBadge(pubkey) {
        if (typeof document === 'undefined' || !document.querySelector) return;
        const safePk = this._safePubkey ? this._safePubkey(pubkey) : pubkey;
        this._syncPmSupportBadge(document.querySelector(`.pm-item[data-pubkey="${safePk}"]`));
    },

    _refreshPmSupportBadges() {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        document.querySelectorAll('#pmList .pm-item[data-pubkey]').forEach(row => this._syncPmSupportBadge(row));
    },

    _syncPmSupportBadge(row) {
        const pubkey = row && row.dataset ? row.dataset.pubkey : null;
        const badges = pubkey ? row.querySelector('.channel-badges') : null;
        if (!badges) return;
        const shown = badges.querySelectorAll('.pm-support-badge');
        if (this.pmSupportTokenFor(pubkey)) {
            if (!shown.length) badges.insertAdjacentHTML('afterbegin', this._pmSupportBadgeHtml(pubkey));
        } else {
            shown.forEach(el => el.remove());
        }
    },

    addPMConversation(nym, pubkey, timestamp = Date.now(), anon = false) {
        if (typeof this._nameFromChannels === 'function') this._nameFromChannels(pubkey);
        let baseNym = this.resolveDisplayNym(pubkey, nym);
        const quiet = anon || this._readMarkQuiet(pubkey);

        if (!this.pmConversations.has(pubkey)) {
            if (this.closedPMs.has(pubkey)) {
                this.closedPMs.delete(pubkey);
                if (this.closedPMTimes) this.closedPMTimes.delete(pubkey);
                try { localStorage.setItem('nym_closed_pms', JSON.stringify([...this.closedPMs])); } catch { }
                try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(this.closedPMTimes || new Map()))); } catch { }
                if (quiet) this._pmQuietReopen(pubkey);
                else this._debouncedNostrSettingsSave();
            }

            this.pmConversations.set(pubkey, {
                nym: baseNym,
                lastMessageTime: timestamp
            });

            const pmList = document.getElementById('pmList');
            const item = document.createElement('div');
            item.className = 'pm-item list-item';
            item.setAttribute('role', 'button');
            item.tabIndex = 0;
            item.dataset.pubkey = pubkey;
            item.dataset.lastMessageTime = timestamp;

            const suffix = this.getPubkeySuffix(pubkey);
            const verifiedBadge = this.isVerifiedDeveloper(pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
                : this.isVerifiedBot(pubkey)
                    ? `<span class="verified-badge" data-tip="${this.verifiedBot.title}">✓</span>`
                    : '';

            const userShopItems = this.getUserShopItems(pubkey);
            const flairHtml = this.getFlairForUser(pubkey);
            const friendBadge = this.getFriendBadgeHtml(pubkey);

            const cleanBaseNym = this.parseNymFromDisplay(baseNym);

            const pmAvatarSrc = this.getAvatarUrl(pubkey);
            const safePk = this._safePubkey(pubkey);
            item.innerHTML = `
<img src="${this.escapeHtml(pmAvatarSrc)}" class="avatar-pm${this._ringClass(pubkey, userShopItems)}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">
<span class="pm-name">${window.NymSuffix.sqHtml(cleanBaseNym, suffix)}${flairHtml} ${verifiedBadge}${friendBadge}${this._pmMeshGlyphHtml(pubkey)}</span>
<div class="channel-badges">
${this._pmSupportBadgeHtml(pubkey)}<span class="unread-badge nm-hidden">0</span>
<button class="row-menu-btn" data-action="sidebarRowMenu" aria-label="Conversation menu" title="More" type="button">${NymMenuDotsIcon.svg({ size: 16 })}</button>
</div>
`;
            this._paintPmNickColor(item);
            if (typeof this._meshSetReachGlyph === 'function' && this._mesh && this._mesh.running) {
                this._meshSetReachGlyph(item.querySelector('.channel-badges'), pubkey);
            }
            item.dataset.action = 'openPMItem';
            item.dataset.nym = cleanBaseNym;
            if (typeof this._pmPeerHidden === 'function' && this._pmPeerHidden(pubkey)) item.classList.add('cf-hidden-row');

            this.insertPMInOrder(item, pmList);

            const convKey = this.getPMConversationKey(pubkey);
            const unread = this.unreadCounts.get(convKey) || 0;
            if (unread > 0) this._renderUnreadBadge(convKey, unread);


            this.updateViewMoreButton('pmList');

            // Unknown contacts fetch immediately; known ones go through the throttled refresh.
            if (!quiet && (!this.users.has(pubkey) || /^nym$/i.test(cleanBaseNym))) {
                this.requestUserProfile(pubkey);
            } else if (!quiet && typeof this.refreshUserProfileThrottled === 'function') {
                this.refreshUserProfileThrottled(pubkey);
            }

            // The critical subscription's kind 0 filter covers PM contacts, so rebuild it (debounced) for new ones.
            if (!quiet && typeof this._scheduleCriticalResubscribe === 'function') {
                this._scheduleCriticalResubscribe();
            }
        } else {
            const cached = this.pmConversations.get(pubkey);
            if (cached && cached.nym !== baseNym) {
                this.updatePMNicknameFromProfile(pubkey, baseNym);
            }
            // No ongoing subscription covers this contact's profile updates.
            if (!quiet && typeof this.refreshUserProfileThrottled === 'function') {
                this.refreshUserProfileThrottled(pubkey);
            }
        }
    },

    _nickTint(pubkey) {
        if (!pubkey) return '';
        if (pubkey === this.pubkey) return this.getUserColorClass(pubkey);
        if (typeof this._personMask === 'function' && this._personMask(pubkey)) return '';
        return this.getUserColorClass(pubkey) || '';
    },

    _tintNick(el, pubkey) {
        if (!el) return;
        const want = this._nickTint(pubkey);
        const stale = [...el.classList].filter((cls) => (cls.startsWith('bitchat-user-') || cls === 'bitchat-theme') && cls !== want);
        if (stale.length) el.classList.remove(...stale);
        if (want && !el.classList.contains(want)) el.classList.add(want);
    },

    refreshNickTints() {
        if (this.inPMMode && this.currentPM) {
            const convo = this.pmConversations && this.pmConversations.get(this.currentPM);
            this._renderPMHeaderForPubkey(this.currentPM, convo && convo.nym);
        }
        if (typeof this._cvRefreshColumnTitles === 'function') this._cvRefreshColumnTitles();
        document.querySelectorAll('.group-ctx-member[data-pubkey]:not(.banned) .group-ctx-member-name').forEach((el) => this._tintNick(el, el.parentElement.dataset.pubkey));
        document.querySelectorAll('.call-chat-from[data-pubkey]').forEach((el) => this._tintNick(el, el.dataset.pubkey));
        if (typeof this._refreshCallTitle === 'function') this._refreshCallTitle({ noFetch: true });
    },

    _paintPmNickColor(item) {
        const pk = item && item.dataset ? item.dataset.pubkey : '';
        const name = pk ? item.querySelector('.pm-name') : null;
        if (!name) return;
        const want = this.getUserColorClass(pk);
        const stale = [...name.classList].filter((cls) => (cls.startsWith('bitchat-user-') || cls === 'bitchat-theme') && cls !== want);
        if (stale.length) name.classList.remove(...stale);
        if (want && !name.classList.contains(want)) name.classList.add(want);
    },

    insertPMInOrder(newItem, pmList) {
        this._clearSidebarSkel('pmList');
        const newTime = parseInt(newItem.dataset.lastMessageTime);
        const existingItems = Array.from(pmList.querySelectorAll('.pm-item'));

        let insertBefore = null;
        for (const item of existingItems) {
            const itemTime = parseInt(item.dataset.lastMessageTime || '0');
            if (newTime > itemTime) {
                insertBefore = item;
                break;
            }
        }

        if (insertBefore) {
            pmList.insertBefore(newItem, insertBefore);
        } else {
            pmList.appendChild(newItem);
        }
        if (newItem.dataset && newItem.dataset.pubkey) this._syncPmSupportBadge(newItem);
    },

    async deletePM(pubkey) {
        if (!(await window.showAppConfirm('Delete this PM conversation?', { danger: true, okLabel: 'Delete' }))) return;
        this.deletePMDirect(pubkey);
    },

    _saveClosedPMs() {
        try { localStorage.setItem('nym_closed_pms', JSON.stringify([...this.closedPMs])); } catch { }
        try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(this.closedPMTimes || new Map()))); } catch { }
    },

    deletePMDirect(pubkey) {
        const key = this.getPMConversationKey(pubkey);
        const was = {
            me: this.pubkey,
            chat: this.pmConversations.get(pubkey) || null,
            messages: this.pmMessages.get(key) || null,
            read: this.channelLastRead ? this.channelLastRead.get(key) : undefined,
            unread: (this.unreadCounts && this.unreadCounts.get(key)) || 0,
            open: !this._cvActive && !!this.inPMMode && this.currentPM === pubkey && !this.currentGroup,
            folder: typeof this._sfFolderFor === 'function' ? this._sfFolderFor(pubkey) : '',
            column: typeof this._cvTakeColumn === 'function' ? this._cvTakeColumn(key) : null
        };

        this.pmConversations.delete(pubkey);
        this.pmMessages.delete(key);
        if (typeof this._cacheDelete === 'function') this._cacheDelete('pms', key);
        if (this.channelLastRead) this.channelLastRead.set(key, Math.floor(Date.now() / 1000));
        if (this.unreadCounts) this.unreadCounts.delete(key);
        if (typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);

        this.closedPMs.add(pubkey);
        if (!this.closedPMTimes) this.closedPMTimes = new Map();
        this.closedPMTimes.set(pubkey, Math.floor(Date.now() / 1000));
        this._pmQuietReopenClear(pubkey);
        this._saveClosedPMs();
        this._debouncedNostrSettingsSave(6000, { wanted: true });

        const item = document.getElementById('pmList')?.querySelector(`.pm-item[data-pubkey="${pubkey}"]`);
        if (item) item.remove();
        if (this.inPMMode && this.currentPM === pubkey) this.switchChannel('nymchat', 'nymchat');
        if (typeof this._vcForget === 'function') this._vcForget('pm-' + pubkey);

        if (was.chat && typeof this.showUndoToast === 'function') {
            this.showUndoToast(this.uiText('PM conversation deleted'), () => this._undeletePM(pubkey, was));
        } else {
            this.displaySystemMessage('PM conversation deleted');
        }
    },

    _undeletePM(pubkey, was) {
        if (!was || !was.chat || was.me !== this.pubkey) return;
        const key = this.getPMConversationKey(pubkey);
        this.closedPMs.delete(pubkey);
        if (this.closedPMTimes) this.closedPMTimes.delete(pubkey);
        this._saveClosedPMs();

        if (was.messages && was.messages.length) {
            const have = new Set(was.messages.map(m => m && (m.nymMessageId || m.id)));
            const since = (this.pmMessages.get(key) || []).filter(m => m && !have.has(m.nymMessageId || m.id));
            const list = was.messages.concat(since);
            if (since.length) list.sort((a, b) => this._compareMessages(a, b));
            this.pmMessages.set(key, list);
            if (typeof this.persistPMMessages === 'function') this.persistPMMessages(key);
        }
        if (this.channelLastRead) {
            if (was.read === undefined) this.channelLastRead.delete(key);
            else this.channelLastRead.set(key, was.read);
        }
        if (!this.pmConversations.has(pubkey)) this.addPMConversation(was.chat.nym, pubkey, was.chat.lastMessageTime || Date.now());
        const chat = this.pmConversations.get(pubkey);
        if (chat) Object.assign(chat, was.chat, { lastMessageTime: Math.max(chat.lastMessageTime || 0, was.chat.lastMessageTime || 0) });
        if (was.unread && this.unreadCounts) {
            this.unreadCounts.set(key, Math.max(was.unread, this.unreadCounts.get(key) || 0));
            if (typeof this._renderUnreadBadge === 'function') this._renderUnreadBadge(key, this.unreadCounts.get(key));
            if (typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);
        }
        if (was.folder && typeof this._sfPutBack === 'function') this._sfPutBack(pubkey, was.folder);
        this._debouncedNostrSettingsSave(1500, { wanted: true });

        if (was.column && typeof this._cvPutColumn === 'function' && this._cvActive) this._cvPutColumn(was.column);
        else if (was.open && !this._cvActive) this.openPM(was.chat.nym, pubkey);
    },

    _renderPMHeader(nym, pubkey) {
        const baseNym = this.resolveDisplayNym(pubkey, nym);
        const suffix = this.getPubkeySuffix(pubkey);
        const pmAvatarSrc = this.getAvatarUrl(pubkey);
        const safePk = this._safePubkey(pubkey);
        const flairHtml = this.getFlairForUser(pubkey);
        const ringCls = this._ringPeek(pubkey);
        const friendBadge = this.getFriendBadgeHtml(pubkey);
        const verifiedBadge = this.isVerifiedDeveloper(pubkey)
            ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
            : this.isVerifiedBot(pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedBot.title}">✓</span>`
                : '';
        const tint = this._nickTint(pubkey);
        const supporterMark = this._supporterMarkFor(pubkey);
        const displayNym = `<span class="pm-name-text ${tint}">${this.escapeHtml(window.NymSuffix.shown(baseNym))}</span><span class="nym-suffix ${tint}">#${suffix}</span>${flairHtml}${verifiedBadge}${supporterMark}${friendBadge}`;
        const lastSeenHtml = this._pmLastSeenHtml(pubkey);
        const pmHeaderHtml = `<span class="pm-header-row">${this._pmHeaderAvatarHtml(pubkey, pmAvatarSrc, safePk, ringCls)}${displayNym}</span>${lastSeenHtml}`;

        const _pmHeaderEl = document.getElementById('currentChannel');
        _pmHeaderEl.innerHTML = pmHeaderHtml;
        _pmHeaderEl.dataset.pmHeaderSig = `${tint}|${safePk}|${baseNym}|${suffix}|${flairHtml}|${ringCls}|${verifiedBadge}|${supporterMark}|${friendBadge}`;
        delete _pmHeaderEl.dataset.groupHeaderSig;

        const _pmHeaderRow = _pmHeaderEl.querySelector('.pm-header-row');
        if (_pmHeaderRow) {
            _pmHeaderRow.classList.add('header-clickable');
            _pmHeaderRow.onclick = (e) => this.showContextMenu(e, `${baseNym}#${suffix}`, pubkey, null, null, true);
        }
        const lockSvgPM = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="nm-pms-2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
        if (this.isVerifiedBot(pubkey)) {
            document.getElementById('channelMeta').innerHTML =
                `${lockSvgPM}E2E encrypted · <span id="botCreditMeta">checking credits…</span>`;
            this._showBotControlBar();
            this._refreshBotCreditMeta(this._anonThreadClosing === pubkey || this._anonLaneRead(pubkey));
        } else {
            document.getElementById('channelMeta').innerHTML = `${lockSvgPM}End-to-end encrypted private message`;
            this._hideBotControlBar();
        }

        this._ensurePMHeaderTimer();

        const shareBtn = document.getElementById('shareChannelBtn');
        if (shareBtn) shareBtn.style.display = 'none';
        const favBtn = document.getElementById('favoriteChannelBtn');
        if (favBtn) favBtn.style.display = 'none';
        if (typeof this._refreshCallButtons === 'function') this._refreshCallButtons();
    },

    _anonLaneRead(pubkey) {
        if (typeof this.isVerifiedBot !== 'function' || !this.isVerifiedBot(pubkey) || !this.pmMessages) return false;
        const list = this.pmMessages.get(this.getPMConversationKey(pubkey)) || [];
        const last = list[list.length - 1];
        return !!(last && (last.anonWrap || last.anonSender));
    },

    _flushHeldChannelCloses() {
        const held = this._heldChannelCloses;
        if (!held || !held.size || typeof this.closeChannelSubscription !== 'function') return;
        this._heldChannelCloses = null;
        for (const k of held) this.closeChannelSubscription(k);
    },

    openPM(nym, pubkey) {
        // Warm the peer's ML-KEM key; the standing subscription only covers contacts known at connect.
        if (typeof this.ensurePqAnnouncement === 'function') {
            this.ensurePqAnnouncement(pubkey);
        }
        if (this._cvActive) { this._cvOpenConversation({ type: 'pm', pubkey, nym }); return; }
        // In single view a thread belongs to the conversation on screen.
        if (typeof this._closeThreadViewOnSwitch === 'function') this._closeThreadViewOnSwitch();
        this._saveCurrentDraft();
        const prevChannelKey = this.currentGeohash || this.currentChannel;
        const closing = this._anonThreadClosing === pubkey;
        const quietRead = closing || this._anonLaneRead(pubkey);
        if (!quietRead) this._flushHeldChannelCloses();
        if (prevChannelKey && typeof this.closeChannelSubscription === 'function') {
            if (quietRead) (this._heldChannelCloses || (this._heldChannelCloses = new Set())).add(prevChannelKey);
            else this.closeChannelSubscription(prevChannelKey);
        }
        const samePM = !!(this.inPMMode && this.currentPM === pubkey && !this.currentGroup);
        this.inPMMode = true;
        this.currentPM = pubkey;
        this.currentGroup = null;
        this.currentChannel = null;
        this.currentGeohash = null;
        this.userScrolledUp = false;
        if (this.pendingQuote && !samePM) this.clearQuoteReply();
        if (this.pendingEdit) this.cancelEditMessage();

        if (window.innerWidth <= 1024) {
            this.closeSidebar();
        }

        if (!quietRead && typeof this.refreshUserProfileThrottled === 'function') {
            this.refreshUserProfileThrottled(pubkey);
        }


        this._pushNavigation({ type: 'pm', nym, pubkey });

        this.renderTypingIndicator();

        this._renderPMHeader(nym, pubkey);

        document.querySelectorAll('.channel-item').forEach(item => {
            item.classList.remove('active');
        });
        document.querySelectorAll('.pm-item').forEach(item => {
            item.classList.toggle('active', item.dataset.pubkey === pubkey);
        });
        this.updateViewMoreButton('channelList');
        this.updateViewMoreButton('pmList');

        const conversationKey = this.getPMConversationKey(pubkey);
        this.clearUnreadCount(conversationKey);

        this.loadPMMessages(conversationKey);

        if (!closing) this._sendPmReadReceipts(conversationKey);
        if (!quietRead) this.recordOwnActivity();

        this._restoreDraftForContext();

        this.hideAutocomplete();
        this.hideChannelAutocomplete();
        this.hideEmojiAutocomplete();
        this._focusMessageInput(true);
    },

    loadPMMessages(conversationKey, skipBotWelcome = false, place = null, anonLane = false) {
        const container = document.getElementById('messagesContainer');

        if (container.dataset.lastChannel === conversationKey) {
            const storedCount = (this.pmMessages.get(conversationKey) || []).length;
            const domCount = container.querySelectorAll('.message[data-message-id]').length;
            if (storedCount === 0 || domCount > 0) {
                return;
            }
            // Messages exist but the DOM is empty; fall through to re-render.
        }

        this._clearMessageSkeleton(container);

        this.cacheCurrentContainerDOM();
        container.dataset.lastChannel = conversationKey;

        // Compare against the filtered set so the cached fragment stays aligned.
        const filteredMessages = this.getFilteredPMMessages(conversationKey);
        const cached = this.channelDOMCache.get(conversationKey);

        if (cached && this._tryRestoreCachedDOM(container, cached, conversationKey, filteredMessages, true)) {
            if (typeof this.refreshBotWelcomes === 'function') this.refreshBotWelcomes(true);
            return;
        }

        this.channelDOMCache.delete(conversationKey);

        if (filteredMessages.length === 0) {
            container.innerHTML = '';
            const isBot = this.isVerifiedBot(this.currentPM);
            const renderEmpty = () => {
                this.displaySystemMessage('Start of private message', 'system', { feed: true });
                if (isBot) {
                    // A ?clear-ed chat is empty but not new; don't re-welcome.
                    if (!skipBotWelcome && !this._getBotPmClearedAt()) {
                        this._displayBotWelcomeMessage();
                    }
                    if (!anonLane) this._checkBotCredits(false);
                }
            };
            // Bots greet immediately; other empty chats shimmer first.
            if (isBot) renderEmpty();
            else this._showMessageSkeleton(container, renderEmpty, conversationKey);
            return;
        }

        this.renderMessagesWithVirtualScroll(container, conversationKey, true, true, filteredMessages, place);
    },

    _pmQuietReopenSave() {
        try { localStorage.setItem('nym_pm_quiet_reopens', JSON.stringify(Object.fromEntries(this.pmQuietReopens || new Map()))); } catch { }
    },

    _pmQuietReopen(pubkey) {
        if (!this.pmQuietReopens) this.pmQuietReopens = new Map();
        this.pmQuietReopens.set(pubkey, Math.floor(Date.now() / 1000));
        this._pmQuietReopenSave();
    },

    _pmQuietReopenClear(pubkey) {
        if (this.pmQuietReopens && this.pmQuietReopens.delete(pubkey)) this._pmQuietReopenSave();
    },

    _pmQuietReopenWins(pubkey, times) {
        const at = this.pmQuietReopens && this.pmQuietReopens.get(pubkey);
        if (!at) return false;
        const closedAt = times && typeof times === 'object' ? Number(times[pubkey]) || 0 : 0;
        return closedAt <= at;
    },

    openUserPM(nym, pubkey) {
        if (pubkey === this.pubkey) {
            this.displaySystemMessage("You can't send private messages to yourself");
            return;
        }

        const baseNym = this.stripPubkeySuffix(nym);

        if (this.closedPMs.has(pubkey)) {
            this.closedPMs.delete(pubkey);
            if (this.closedPMTimes) this.closedPMTimes.delete(pubkey);
            try { localStorage.setItem('nym_closed_pms', JSON.stringify([...this.closedPMs])); } catch { }
            try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(this.closedPMTimes || new Map()))); } catch { }
            if (this._readMarkQuiet(pubkey)) this._pmQuietReopen(pubkey);
            else this._debouncedNostrSettingsSave(5000, { wanted: true });
        }

        const closing = this._anonThreadClosing === pubkey;
        this.addPMConversation(baseNym, pubkey, Date.now(), closing);
        this.openPM(baseNym, pubkey);

        const known = this.users.get(pubkey);
        if (!closing && (!known || /^nym$/i.test(this.parseNymFromDisplay(known.nym)))) {
            this.fetchProfileDirect(pubkey);
        }
    },

    async sendEditedPM(newContent, originalMessageId, recipientPubkey, originalNymMessageId, claim) {
        if (/^mesh:/.test(String(recipientPubkey || ''))) return false;
        try {
            if (!this.connected) throw new Error('Not connected to relay');
            if ((this.botAnonSuppressSendTo && this.botAnonSuppressSendTo(recipientPubkey))
                || (typeof this._anonLaneMsg === 'function' && this._anonLaneMsg([originalNymMessageId, originalMessageId]))) {
                this.displaySystemMessage('Editing is off in the anonymous Nymbot chat — an edit would be signed by your real key. Send a new message instead.');
                return false;
            }

            const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
            const now = Math.floor(Date.now() / 1000);
            const nymMessageId = this._generateSharedEventId();

            const rumor = {
                kind: 14,
                created_at: now,
                tags: [
                    ['p', recipientPubkey],
                    ['x', nymMessageId],
                    ['edit', originalNymMessageId || originalMessageId] // Reference the original message
                ],
                content: newContent,
                pubkey: me.pubkey
            };

            const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
                ? now + this.settings.dmTTLSeconds : null;

            if (me.sk || (me.pubkey === this.pubkey && this._signerOps())) {
                // Same rule as the original send; see pqPmPlan (pq.js).
                const plan = this.pqPmPlan(recipientPubkey);
                const recipientKemPk = plan.kemPk;

                if (plan.nym) {
                    const nymWrapped = await this.wrapAsSenderAsync(me, rumor, recipientPubkey, recipientKemPk, plan.pq2, expirationTs, null, recipientKemPk && plan.pq2 ? this._fsKeyOf(recipientPubkey) : null);
                    this.sendDMToRelays(['EVENT', nymWrapped]);
                    this._recordGiftWrapId(nymMessageId, nymWrapped.id);
                    this._depositPMEvent(nymWrapped);
                }

                if (recipientPubkey !== me.pubkey) {
                    const selfKemPk = this.pqSelfKeyFor();
                    const selfCopy = async () => {
                        const selfWrapped = await this.wrapAsSenderAsync(me, rumor, me.pubkey, selfKemPk, this.pqSelfUsesPq2(), expirationTs, null, this._fsKeyOf(me.pubkey));
                        this.sendDMToRelays(['EVENT', selfWrapped]);
                        this._recordGiftWrapId(nymMessageId, selfWrapped.id, true);
                        this._archivePMEvent(selfWrapped);
                    };
                    if (me.sk) await selfCopy();
                    else await selfCopy().catch(() => { });
                }
            }

            // Track edit locally
            const lookupId = originalNymMessageId || originalMessageId;
            this.editedMessages.set(`${this.pubkey}:${lookupId}`, {
                newContent,
                editEventId: nymMessageId,
                senderPubkey: this.pubkey,
                timestamp: new Date(now * 1000),
                editAt: now
            });

            const conversationKey = this.getPMConversationKey(recipientPubkey);
            const msgs = this.pmMessages.get(conversationKey);
            if (msgs) {
                const msg = msgs.find(m => m.nymMessageId === lookupId || m.id === lookupId);
                if (msg) {
                    if (typeof this._noteEdit === 'function') this._noteEdit(msg, newContent, now);
                    const wasHidden = typeof this.isContentHidden === 'function' && this.isContentHidden(msg);
                    msg.content = newContent;
                    msg.isEdited = true;
                    msg.editAt = now;
                    msg.editId = nymMessageId;
                    this.persistPMMessages(conversationKey);
                    this.updateMessageInDOM(lookupId, newContent);
                    if (typeof this._applyEditVisibility === 'function') this._applyEditVisibility(lookupId, msg, conversationKey, wasHidden);
                    return true;
                }
            }

            this.updateMessageInDOM(lookupId, newContent);

            return true;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to edit message: {error}', { error: error.message }));
            return false;
        }
    },

    async cmdPM(args) {
        if (!args) {
            this.displaySystemMessage('Usage: /pm nym, /pm nym#xxxx, or /pm [pubkey]');
            return;
        }

        const targetInput = args.trim();
        const hit = this.lookupNymOrReport(targetInput);
        if (hit && hit.ambiguous) return;
        if (!hit) {
            this.displaySystemMessage(this.uiText(`User {targetInput} not found`, { targetInput: targetInput.replace(/^@/, '') }));
            return;
        }

        const targetPubkey = hit.pubkey;
        if (targetPubkey === this.pubkey) {
            this.displaySystemMessage("You can't send private messages to yourself");
            return;
        }

        this.openUserPM(hit.nym || this.getNymFromPubkey(targetPubkey), targetPubkey);
    },

    openNewPMModal() {
        this._newPMRecipients = [];
        this._addMembersGroupId = null;
        this._newGroupAvatar = null;
        this._newGroupBanner = null;
        document.getElementById('pmRecipientChips').innerHTML = '';
        document.getElementById('pmRecipientInput').value = '';
        document.getElementById('pmSuggestions').style.display = 'none';
        document.getElementById('pmGroupNameInput').value = '';
        document.getElementById('newGroupDescInput').value = '';
        if (typeof updateFieldCharCount === 'function') {
            updateFieldCharCount(document.getElementById('pmGroupNameInput'));
            updateFieldCharCount(document.getElementById('newGroupDescInput'));
        }
        const allowInvitesEl = document.getElementById('newGroupAllowInvites');
        if (allowInvitesEl) allowInvitesEl.checked = true;
        document.getElementById('pmInitialMessage').value = '';
        document.getElementById('pmInitialMessage').closest('.form-group').style.display = '';
        document.getElementById('pmStartBtn').disabled = true;
        document.getElementById('pmStartBtn').textContent = 'Start';
        this._resetNewGroupMediaPreview();
        this._toggleNewGroupFields();
        this._updateNewPMModalTitle();
        this._updateAddMembersSpots();
        document.getElementById('newPMModal').classList.add('active');
        setTimeout(() => {
            document.getElementById('pmRecipientInput').focus();
            this._showRecentlySeenSuggestions('');
        }, 80);
        if (window.innerWidth <= 1024) this.closeSidebar();
    },

    openAddMembersModal(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.openNewPMModal();
        this._addMembersGroupId = groupId;
        document.getElementById('pmInitialMessage').closest('.form-group').style.display = 'none';
        document.getElementById('pmStartBtn').textContent = 'Add';
        this._toggleNewGroupFields();
        this._updateNewPMModalTitle();
        this._updateAddMembersSpots();
    },

    _addMembersRemaining() {
        const group = this._addMembersGroupId ? this.groupConversations.get(this._addMembersGroupId) : null;
        if (!group) return null;
        return Math.max(0, (this.MAX_GROUP_MEMBERS || 100) - (group.members || []).length);
    },

    _updateAddMembersSpots() {
        const el = document.getElementById('pmAddMembersSpots');
        if (!el) return;
        const remaining = this._addMembersRemaining();
        if (remaining === null) {
            el.textContent = '';
            el.classList.add('nm-hidden');
            return;
        }
        const left = Math.max(0, remaining - this._newPMRecipients.length);
        const label = typeof this._gx === 'function' ? this._gx('{n} spots left', { n: left }) : `${left} spots left`;
        el.textContent = label;
        el.classList.remove('nm-hidden');
    },

    startGroupFromPM(extraPubkey = null) {
        const seeds = [];
        const consider = (pk) => {
            if (!pk || pk === this.pubkey || seeds.includes(pk)) return;
            if (this.isVerifiedBot(pk)) {
                this.displaySystemMessage("Nymbot can only be messaged 1:1, not added to a group chat.");
                return;
            }
            seeds.push(pk);
        };
        if (this.inPMMode && this.currentPM) consider(this.currentPM);
        consider(extraPubkey);
        if (seeds.length === 0) return;
        this.openNewPMModal();
        for (const pk of seeds) {
            this.addNewPMRecipient(pk, this.stripPubkeySuffix(this.getNymFromPubkey(pk)));
        }
        this._updateNewPMModalTitle();
    },

    // Shown only when composing a new group (2+ recipients).
    _toggleNewGroupFields() {
        const groupMode = !this._addMembersGroupId && this._newPMRecipients.length >= 2;
        document.getElementById('pmGroupNameGroup').style.display = groupMode ? 'block' : 'none';
        document.getElementById('newGroupMediaGroup').style.display = groupMode ? 'block' : 'none';
        document.getElementById('newGroupDescGroup').style.display = groupMode ? 'block' : 'none';
        document.getElementById('newGroupAllowInvitesGroup').style.display = groupMode ? 'block' : 'none';
    },

    _updateNewPMModalTitle() {
        const el = document.getElementById('newPMModalTitle');
        if (!el) return;
        if (this._addMembersGroupId) el.textContent = 'Add Members';
        else el.textContent = this._newPMRecipients.length >= 2 ? 'New Group' : 'New Message';
    },

    _resetNewGroupMediaPreview() {
        const banner = document.getElementById('newGroupBannerPreview');
        const avatar = document.getElementById('newGroupAvatarPreview');
        if (banner) {
            banner.style.backgroundImage = '';
            banner.classList.remove('has-image');
        }
        if (avatar) {
            avatar.style.backgroundImage = '';
            avatar.classList.remove('has-image');
        }
    },

    // The uploaded URL is stored until the group is created.
    newGroupPickAvatar() { this._pickNewGroupMedia('avatar'); },
    newGroupPickBanner() { this._pickNewGroupMedia('banner'); },

    _pickNewGroupMedia(kind) {
        const input = document.getElementById(kind === 'avatar' ? 'newGroupAvatarInput' : 'newGroupBannerInput');
        if (!input) return;
        input.onchange = async () => {
            const file = input.files && input.files[0];
            input.value = '';
            if (!file) return;
            try {
                const { url } = await this._uploadFileWithProgress(
                    file,
                    kind === 'avatar' ? 'Uploading group avatar…' : 'Uploading group banner…',
                    {
                        container: document.getElementById('newGroupUploadProgress'),
                        fill: document.getElementById('newGroupProgressFill'),
                        labelEl: document.getElementById('newGroupUploadLabel')
                    }
                );
                const proxied = this.getProxiedMediaUrl(url);
                if (kind === 'avatar') {
                    this._newGroupAvatar = url;
                    const el = document.getElementById('newGroupAvatarPreview');
                    if (el) { el.style.backgroundImage = `url("${proxied}")`; el.classList.add('has-image'); }
                } else {
                    this._newGroupBanner = url;
                    const el = document.getElementById('newGroupBannerPreview');
                    if (el) { el.style.backgroundImage = `url("${proxied}")`; el.classList.add('has-image'); }
                }
            } catch (error) {
                if (!(error && error.name === 'AbortError')) {
                    this.displaySystemMessage(this.uiText('Failed to upload image: {error}', { error: error?.message || error }));
                }
            }
        };
        input.click();
    },

    _showRecentlySeenSuggestions(query) {
        const suggestions = document.getElementById('pmSuggestions');
        if (!suggestions) return;

        const matches = [];
        this.users.forEach((user, pubkey) => {
            if (!user || !user.nym) return;
            if (pubkey === this.pubkey) return;
            if (this.isVerifiedBot && this.isVerifiedBot(pubkey)) return;
            if (this.blockedUsers && this.blockedUsers.has(pubkey)) return;
            if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey, user.nym)) return;
            if (this._newPMRecipients.some(r => r.pubkey === pubkey)) return;
            const name = this.stripPubkeySuffix(user.nym);
            if (query && !name.toLowerCase().includes(query)) return;
            matches.push({ nym: name, pubkey, lastSeen: user.lastSeen || 0 });
        });

        if (matches.length === 0) {
            suggestions.style.display = 'none';
            suggestions.textContent = '';
            return;
        }

        matches.sort((a, b) => b.lastSeen - a.lastSeen);
        const top = matches.slice(0, 10);

        suggestions.textContent = '';
        if (!query) {
            const header = document.createElement('div');
            header.className = 'pm-suggestion-header';
            header.textContent = 'Recently seen users';
            suggestions.appendChild(header);
        }

        for (const m of top) {
            suggestions.appendChild(this._buildPMSuggestionItem(m.pubkey, m.nym));
        }
        suggestions.style.display = 'block';
    },

    _buildPMSuggestionItem(pubkey, nym) {
        const safePk = this._safePubkey(pubkey);
        const item = document.createElement('div');
        item.className = 'pm-suggestion-item';
        item.dataset.pubkey = safePk;
        item.dataset.nym = nym;

        const img = document.createElement('img');
        img.className = 'pm-suggestion-avatar';
        img.dataset.avatarPubkey = safePk;
        img.loading = 'lazy';
        img.alt = '';
        img.src = this.getAvatarUrl(pubkey);

        const nymSpan = document.createElement('span');
        nymSpan.className = 'pm-suggestion-nym';
        nymSpan.innerHTML = window.NymSuffix.sqHtml(nym, this.getPubkeySuffix(pubkey));

        item.appendChild(img);
        item.appendChild(nymSpan);

        item.addEventListener('click', () => this.addNewPMRecipient(safePk, nym));
        return item;
    },

    _buildGroupInviteSuggestionItem(invite) {
        const item = document.createElement('div');
        item.className = 'pm-suggestion-item';

        const icon = document.createElement('span');
        icon.className = 'pm-suggestion-avatar group-suggestion-ico';
        icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'pm-suggestion-nym';
        nameSpan.textContent = this.sanitizeGroupName(invite.n || '') || 'Group';

        const suffixSpan = document.createElement('span');
        suffixSpan.className = 'pm-suggestion-suffix';
        suffixSpan.textContent = 'Join group';

        item.appendChild(icon);
        item.appendChild(nameSpan);
        item.appendChild(suffixSpan);

        item.addEventListener('click', () => {
            closeModal('newPMModal');
            this.requestJoinGroupViaInvite(invite);
        });
        return item;
    },

    onNewPMRecipientInput(value) {
        const suggestions = document.getElementById('pmSuggestions');
        const query = value.trim().replace(/^@/, '').toLowerCase();
        if (!query) {
            this._showRecentlySeenSuggestions('');
            return;
        }

        const invite = this.parseGroupInviteInput(value.trim());
        if (invite) {
            suggestions.textContent = '';
            suggestions.appendChild(this._buildGroupInviteSuggestionItem(invite));
            suggestions.style.display = 'block';
            return;
        }

        const pastedPubkey = this.normalizePubkeyInput(query);
        if (pastedPubkey) {
            const pk = pastedPubkey;
            if (!this._newPMRecipients.some(r => r.pubkey === pk) && pk !== this.pubkey) {
                const renderPubkeySuggestion = () => {
                    const nym = this.stripPubkeySuffix(this.getNymFromPubkey(pk));
                    suggestions.textContent = '';
                    suggestions.appendChild(this._buildPMSuggestionItem(pk, nym));
                    suggestions.style.display = 'block';
                };
                renderPubkeySuggestion();
                if (!this.users.has(pk)) {
                    this.fetchProfileDirect(pk).then(() => {
                        const currentInput = document.getElementById('pmRecipientInput')?.value.trim().replace(/^@/, '').toLowerCase();
                        if (currentInput === pk) renderPubkeySuggestion();
                    }).catch(() => { });
                }
            } else {
                suggestions.style.display = 'none';
            }
            return;
        }

        this._showRecentlySeenSuggestions(query);
    },

    onNewPMRecipientKeydown(event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            const val = event.target.value.trim().replace(/^@/, '');
            if (!val) return;
            const pubkey = this.resolvePubkeyFromNym(val);
            if (pubkey && pubkey !== this.pubkey) {
                this.addNewPMRecipient(pubkey, this.stripPubkeySuffix(this.getNymFromPubkey(pubkey)));
            }
        } else if (event.key === 'Backspace' && !event.target.value && this._newPMRecipients.length > 0) {
            this.removeNewPMRecipient(this._newPMRecipients[this._newPMRecipients.length - 1].pubkey);
        }
    },

    addNewPMRecipient(pubkey, nym) {
        if (this._newPMRecipients.some(r => r.pubkey === pubkey)) return;
        const remaining = this._addMembersRemaining();
        if (remaining !== null && this._newPMRecipients.length >= remaining) return;
        // Nymbot can be messaged 1:1 but never added to a group chat.
        if (this.isVerifiedBot(pubkey) && this._newPMRecipients.length > 0) {
            this.displaySystemMessage("Nymbot can only be messaged 1:1, not added to a group chat.");
            return;
        }
        if (!this.isVerifiedBot(pubkey) && this._newPMRecipients.some(r => this.isVerifiedBot(r.pubkey))) {
            this.displaySystemMessage("Nymbot can only be messaged 1:1, not added to a group chat.");
            return;
        }
        this._newPMRecipients.push({ pubkey, nym });
        this._renderNewPMRecipientChips();
        this._updateAddMembersSpots();
        document.getElementById('pmRecipientInput').value = '';
        document.getElementById('pmSuggestions').style.display = 'none';
        this._toggleNewGroupFields();
        this._updateNewPMModalTitle();
        document.getElementById('pmStartBtn').disabled = false;
        document.getElementById('pmRecipientInput').focus();

        if (!this.users.has(pubkey)) {
            this.fetchProfileDirect(pubkey).then(() => {
                const r = this._newPMRecipients.find(x => x.pubkey === pubkey);
                if (r && this.users.has(pubkey)) {
                    const u = this.users.get(pubkey);
                    r.nym = u ? this.stripPubkeySuffix(u.nym) : r.nym;
                    this._renderNewPMRecipientChips();
                }
            }).catch(() => { });
        }
    },

    removeNewPMRecipient(pubkey) {
        this._newPMRecipients = this._newPMRecipients.filter(r => r.pubkey !== pubkey);
        this._renderNewPMRecipientChips();
        this._updateAddMembersSpots();
        this._toggleNewGroupFields();
        this._updateNewPMModalTitle();
        document.getElementById('pmStartBtn').disabled = this._newPMRecipients.length === 0;
    },

    _renderNewPMRecipientChips() {
        document.getElementById('pmRecipientChips').innerHTML = this._newPMRecipients.map(r => {
            const suffix = this.getPubkeySuffix(r.pubkey);
            const baseNym = this.stripPubkeySuffix(this.parseNymFromDisplay(r.nym));
            return `<span class="pm-recipient-chip"><bdi>${window.NymSuffix.sqHtml(baseNym, suffix)}</bdi><button class="pm-chip-remove" data-action="removeNewPMRecipient" data-pubkey="${r.pubkey}" type="button">×</button></span>`;
        }).join('');
    },

    async startNewPMFromModal() {
        if (this._newPMRecipients.length === 0) return;

        if (this._addMembersGroupId) {
            const groupId = this._addMembersGroupId;
            const recipients = [...this._newPMRecipients];
            this._addMembersGroupId = null;
            closeModal('newPMModal');
            this._updateAddMembersSpots();
            await this.addMembersToGroup(groupId, recipients.map(r => r.pubkey));
            return;
        }

        const initialMsg = document.getElementById('pmInitialMessage').value.trim();
        closeModal('newPMModal');

        if (this._newPMRecipients.length === 1) {
            const { nym, pubkey } = this._newPMRecipients[0];
            this.openUserPM(nym, pubkey);
            if (initialMsg) {
                setTimeout(() => this.sendPM(initialMsg, pubkey), 400);
            }
        } else {
            const groupName = this.sanitizeGroupName(document.getElementById('pmGroupNameInput').value) ||
                this.sanitizeGroupName(this._newPMRecipients.slice(0, 3).map(r => this.stripPubkeySuffix(r.nym)).join(', '));
            const memberPubkeys = this._newPMRecipients.map(r => r.pubkey);
            const groupDesc = this.sanitizeGroupDescription(document.getElementById('newGroupDescInput').value) || null;
            const allowMemberInvites = document.getElementById('newGroupAllowInvites')?.checked !== false;
            const groupOpts = { avatar: this._newGroupAvatar || null, banner: this._newGroupBanner || null, description: groupDesc, allowMemberInvites };
            this._newGroupAvatar = null;
            this._newGroupBanner = null;
            this.displaySystemMessage(this.uiText(`Creating group "{groupName}"...`, { groupName }));
            const groupId = await this.createGroup(groupName, memberPubkeys, groupOpts);
            if (groupId && initialMsg) {
                this.sendGroupMessage(initialMsg, groupId);
            }
        }
    },

    getFilteredPMMessages(conversationKey, subset) {
        const pmMessages = this.pmMessages.get(conversationKey) || [];

        // With threads enabled, replies are hidden from the flat view when the root exists locally.
        const _threadsOn = typeof this.threadsEnabled === 'function' && this.threadsEnabled();

        return (Array.isArray(subset) ? subset : pmMessages).filter(msg => {
            if (_threadsOn && msg.threadRoot && this._hasLocalThreadRoot(pmMessages, msg.threadRoot, true)) return false;
            if (this._botThreadForeign(msg, pmMessages)) return false;
            if (typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(msg)) return false;
            if (typeof this._consumePendingDeletion === 'function' && this._consumePendingDeletion(msg)) return false;
            if (typeof this.isContentHidden === 'function' && this.isContentHidden(msg)) return false;
            if (msg.conversationKey !== conversationKey) return false;
            // Derive the peer from the conversation key so column view renders every PM column correctly.
            if (!msg.isGroup && msg.pubkey !== this.pubkey && this.getPMConversationKey(msg.pubkey) !== conversationKey) return false;
            return true;
        }).sort((a, b) => this._compareMessages(a, b));
    },

    loadOlderPMMessages(conversationKey, targetId) {
        if (this._cvLoadCtx ? this._threadViewOccupies(this._cvLoadCtx.container) : this.activeThread) return false;
        const container = this._cvLoadCtx?.container || document.getElementById('messagesContainer');
        const scroller = this._cvLoadCtx?.scroller || this._getMessagesScroller();
        if (!container || !scroller) return false;

        const currentStart = this.pmRenderedStart.get(conversationKey);
        if (currentStart === undefined || currentStart <= 0) return false;

        const messages = this.getFilteredPMMessages(conversationKey);
        if (messages.length === 0) return false;

        const newStart = this._olderPageStart(messages, currentStart, this.pmLoadMoreSize, targetId);
        if (newStart === currentStart) return false;

        this.pmRenderedStart.set(conversationKey, newStart);
        this.channelDOMCache.delete(conversationKey);

        const olderMessages = messages.slice(newStart, currentStart);
        const scrollTopBefore = scroller.scrollTop;

        this.virtualScroll.suppressAutoScroll = true;
        this._suppressSound = true;
        this._suppressBubbleRewrap = true;
        const frag = document.createDocumentFragment();
        this._bulkContainer = frag;
        this._bulkDomIds = this._bulkDomIdSet();
        this._bulkAppending = true;

        for (let i = 0; i < olderMessages.length; i++) {
            this.displayMessage(olderMessages[i]);
        }

        this._bulkAppending = false;
        this._bulkDomIds = null;
        this._bulkContainer = null;
        this._suppressSound = false;
        this._suppressBubbleRewrap = false;
        this.virtualScroll.suppressAutoScroll = false;

        container.insertBefore(frag, container.firstChild);

        if (newStart === 0 && !container.querySelector('.pm-history-start')) {
            const topNotice = document.createElement('div');
            topNotice.className = 'system-message pm-history-start';
            topNotice.textContent = 'You\'ve reached the edge of this conversation\'s history.';
            container.insertBefore(topNotice, container.firstChild);
        }

        if (!this._olderRegroupLater) this._recomputeAllBubbleGrouping(container);

        scroller.scrollTop = scrollTopBefore;
        requestAnimationFrame(() => { scroller.scrollTop = scrollTopBefore; });

        return true;
    },

    collapsePMToLatest(conversationKey) {
        const container = document.getElementById('messagesContainer');
        if (!container || container.dataset.virtualScrollKey !== conversationKey || (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container))) return false;
        const msgEls = container.querySelectorAll('.message');
        const excess = msgEls.length - this.pmPageSize;
        if (excess <= 0) return false;
        for (let i = 0; i < excess; i++) {
            msgEls[i].remove();
        }

        const messages = this.getFilteredPMMessages(conversationKey);
        const newStart = Math.max(0, messages.length - this.pmPageSize);
        this.pmRenderedStart.set(conversationKey, newStart);
        this.channelDOMCache.delete(conversationKey);

        const existingNotice = container.querySelector('.pm-history-start, .pm-load-older');
        if (newStart === 0) {
            if (!existingNotice) {
                const notice = document.createElement('div');
                notice.className = 'system-message pm-history-start';
                notice.textContent = 'You\'ve reached the edge of this conversation\'s history.';
                container.insertBefore(notice, container.firstChild);
            }
        } else if (existingNotice) {
            existingNotice.remove();
        }
        this._recomputeAllBubbleGrouping(container);
        return true;
    },

    applyGroupChatPMOnlyMode(enabled) {
        if (typeof this._scheduleSidebarTypingSync === 'function') this._scheduleSidebarTypingSync();
        if (enabled) {
            if (typeof this.stopGeoRelayKeepAlive === 'function') this.stopGeoRelayKeepAlive();
            if (this.useRelayProxy) {
                if (this._isAnyPoolOpen()) this._poolSendRelayConfig();
            } else {
                const keepRelays = new Set(this.defaultRelays);
                for (const [url, relay] of this.relayPool) {
                    if (!keepRelays.has(url) && relay.ws && relay.ws.readyState === WebSocket.OPEN) {
                        relay.ws.close();
                        this.relayPool.delete(url);
                    }
                }
                this.currentGeoRelays.clear();
                this.geoRelayConnections.clear();
                this.updateConnectionStatus();
            }
        } else {
            if (this.useRelayProxy) {
                if (this._isAnyPoolOpen()) this._poolSendRelayConfig();
            } else if (!this.settings.lowDataMode) {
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

        const channelsSection = document.querySelector('#channelList')?.closest('.nav-section');
        if (channelsSection) {
            channelsSection.style.display = enabled ? 'none' : '';
        }

        if (enabled) {
            if (this._cvActive && Array.isArray(this._cvColumns)) {
                for (const col of [...this._cvColumns]) {
                    if (col.type === 'channel') this.cvRemoveColumn(col.id);
                }
            }
            this.navigateToLatestPMOrGroup();
        } else {
            const pinned = this.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };
            if (pinned.type === 'geohash' && pinned.geohash) {
                this.switchChannel(pinned.geohash, pinned.geohash);
            } else {
                this.switchChannel('nymchat', 'nymchat');
            }
            this.discoverChannels();
            this.loadJoinedChannelsFromRelays();
        }

        this._syncPresenceSub();
        this.updateUserList();
    },

    navigateToLatestPMOrGroup() {
        const pmList = document.getElementById('pmList');
        if (pmList) {
            const firstItem = Array.from(pmList.querySelectorAll('.pm-item')).find((item) => {
                if (item.classList.contains('cf-hidden-row')) return false;
                const pk = item.dataset ? item.dataset.pubkey : '';
                return !(pk && typeof this._pmPeerHidden === 'function' && this._pmPeerHidden(pk));
            });
            if (firstItem) {
                const groupId = firstItem.dataset.groupId;
                const pubkey = firstItem.dataset.pubkey;
                if (groupId) {
                    this.openGroup(groupId);
                } else if (pubkey) {
                    const nym = firstItem.querySelector('.pm-name')?.textContent || 'Unknown';
                    this.openPM(nym, pubkey);
                }
                return;
            }
        }

        this.showPMOnlyEmptyState();
    },

    showPMOnlyEmptyState() {
        const prevChannelKey = this.currentGeohash || this.currentChannel;
        if (prevChannelKey && typeof this.closeChannelSubscription === 'function') {
            this.closeChannelSubscription(prevChannelKey);
        }
        this.inPMMode = true;
        this.currentPM = null;
        this.currentGroup = null;
        this.currentChannel = null;
        this.currentGeohash = null;

        document.getElementById('currentChannel').innerHTML = '<span class="nm-dim">No conversation selected</span>';
        document.getElementById('channelMeta').textContent = '';

        const shareBtn = document.getElementById('shareChannelBtn');
        if (shareBtn) shareBtn.style.display = 'none';
        const favBtn = document.getElementById('favoriteChannelBtn');
        if (favBtn) favBtn.style.display = 'none';

        document.querySelectorAll('.channel-item').forEach(i => i.classList.remove('active'));
        document.querySelectorAll('.pm-item').forEach(i => i.classList.remove('active'));
        this.updateViewMoreButton('channelList');
        this.updateViewMoreButton('pmList');

        const container = document.getElementById('messagesContainer');
        if (container) {
            container.innerHTML = `
                <div class="nm-pms-3">
                    <div class="nm-pms-4">+</div>
                    <div class="nm-pms-5">No conversations yet</div>
                    <div class="nm-pms-6">Click the <strong>+</strong> button in the Private Messages section to start a new group chat or private message.</div>
                </div>`;
        }
    },

});
