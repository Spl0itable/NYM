Object.assign(NYM.prototype, {

    _genCallId() {
        return 'call-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('') + Date.now().toString(36);
    },

    _nymForPubkey(pubkey) {
        const resolved = typeof this.resolveDisplayNym === 'function'
            ? this.resolveDisplayNym(pubkey, '') : '';
        if (resolved && resolved.toLowerCase() !== 'nym') return resolved;
        const u = this.users && this.users.get(pubkey);
        if (u && u.nym) return typeof this.parseNymFromDisplay === 'function' ? this.parseNymFromDisplay(u.nym) : u.nym;
        return (pubkey || '').slice(0, 8);
    },

    _callPeerName(pubkey, hint) {
        const convo = this.pmConversations && this.pmConversations.get(pubkey);
        const stored = convo ? '' : (hint || '');
        const raw = typeof this.resolveDisplayNym === 'function' ? this.resolveDisplayNym(pubkey, stored) : stored;
        return typeof this.parseNymFromDisplay === 'function' ? this.parseNymFromDisplay(raw) : (raw || 'nym');
    },

    _callMissedToast(pubkey, hint, isGroup, groupId) {
        const info = { type: 'call', pubkey, isGroup: !!isGroup, groupId: groupId || null };
        if (typeof this._clNotifLocked === 'function' && this._clNotifLocked(info)) {
            this.displaySystemMessage(this._clRedactText().body);
            return;
        }
        this.displaySystemMessage(this.uiText('Missed call from {name}', { name: this.nymIsolatedLabel(this._callPeerName(pubkey, hint), pubkey) }));
    },

    _ringTileFace(pubkey) {
        const mask = typeof this._personMask === 'function' ? this._personMask(pubkey) : '';
        if (mask) {
            return { src: typeof this._maskedAvatar === 'function' ? this._maskedAvatar(pubkey) : '', html: this.escapeHtml(mask) };
        }
        let src = '';
        let html = '';
        try { src = this.getAvatarUrl(pubkey); } catch (_) { src = ''; }
        try { html = this._callNymHtml(pubkey); } catch (_) { html = ''; }
        return { src, html };
    },

    // `self` renders a plain "You" with no decorations.
    _callNymHtml(pubkey, opts) {
        opts = opts || {};
        if (opts.self || pubkey === this.pubkey) return 'You';
        const base = this.stripPubkeySuffix(opts.name || this._nymForPubkey(pubkey));
        const suffix = this.getPubkeySuffix(pubkey);
        const flairHtml = (typeof this.getFlairForUser === 'function' && this.getFlairForUser(pubkey)) || '';
        const isDev = typeof this.isVerifiedDeveloper === 'function' && this.isVerifiedDeveloper(pubkey);
        const isBot = !isDev && typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pubkey);
        const verifiedBadge = (isDev || isBot)
            ? `<span class="verified-badge" data-tip="${this.escapeHtml(isDev ? this.verifiedDeveloper.title : 'Nymchat Bot')}">✓</span>`
            : '';
        const shop = typeof this.getUserShopItems === 'function' ? this.getUserShopItems(pubkey) : null;
        const supporterBadge = (shop && shop.supporter)
            ? this._supporterBadgeMarkup()
            : '';
        const friendHtml = (typeof this.getFriendBadgeHtml === 'function' && this.getFriendBadgeHtml(pubkey)) || '';
        return `${window.NymSuffix.sqHtml(base, suffix, 'call-nym-base')}${flairHtml}${verifiedBadge}${supporterBadge}${friendHtml}`;
    },

    // profileOnly trims the message-only actions that don't apply during a call.
    showCallUserMenu(e, pubkey) {
        if (!pubkey || pubkey === this.pubkey) return;
        if (typeof this.showContextMenu !== 'function') return;
        this.showContextMenu(e, this._nymForPubkey(pubkey), pubkey, null, null, true);
    },

    _refreshCallButtons() {
        const a = document.getElementById('audioCallBtn');
        const v = document.getElementById('videoCallBtn');
        if (!a || !v) return;
        const show = !!(this.inPMMode && (this.currentPM || this.currentGroup));
        a.classList.toggle('nm-call-hidden', !show);
        v.classList.toggle('nm-call-hidden', !show);
        const rejoin = show && !this.currentPM && this.canRejoinGroupCall(this.currentGroup);
        const rj = document.getElementById('rejoinCallBtn');
        if (rj) rj.classList.toggle('nm-call-hidden', !rejoin);
        const ui = (s) => typeof this.uiText === 'function' ? this.uiText(s) : s;
        const al = ui(rejoin ? 'Rejoin with camera off' : 'Start audio call');
        const vl = ui(rejoin ? 'Rejoin with camera on' : 'Start video call');
        if (a.getAttribute('aria-label') !== al) a.setAttribute('aria-label', al);
        if (v.getAttribute('aria-label') !== vl) v.setAttribute('aria-label', vl);
    },

    initiateAudioCall() { this.startCall('audio'); },
    initiateVideoCall() { this.startCall('video'); },

    async _getLocalMedia(kind) {
        try {
            const constraints = kind === 'video'
                ? { audio: true, video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } }
                : { audio: true, video: false };
            return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (e) {
            this.displaySystemMessage(this.uiText(kind === 'video' ? 'Could not access camera/microphone: {error}' : 'Could not access microphone: {error}', { error: e.message || e.name || e }));
            return null;
        }
    },

    async startCall(kind) {
        const offline = !this.connected;
        if (!this.pubkey || (offline && !this._callMeshOn())) {
            this.displaySystemMessage('Must be connected to start a call');
            return;
        }
        if (this.activeCall || this.incomingCall || this._callStarting) {
            this.displaySystemMessage('Already in a call');
            return;
        }

        let isGroup = false, groupId = null, targets;
        if (this.inPMMode && this.currentPM) {
            if (this.isVerifiedBot(this.currentPM)) {
                this.displaySystemMessage(kind === 'video'
                    ? 'You wish you could see my sexy body ദ്ദി(ᵔᗜᵔ)'
                    : 'You wish you could hear my sexy voice ദ്ദി(ᵔᗜᵔ)');
                return;
            }
            targets = [this.currentPM];
        } else if (this.currentGroup) {
            const g = this.groupConversations.get(this.currentGroup);
            if (!g) return;
            if (this.canRejoinGroupCall(this.currentGroup)) return this.rejoinGroupCall(this.currentGroup, kind);
            isGroup = true;
            groupId = this.currentGroup;
            targets = g.members.filter(pk => pk !== this.pubkey && !(this.blockedUsers && this.blockedUsers.has(pk)));
            if (!targets.length) {
                this.displaySystemMessage('No one to call in this group');
                return;
            }
        } else {
            return;
        }
        if (offline && !targets.some(pk => this._callMeshPeer(pk))) {
            this.displaySystemMessage('You are offline and nobody you are calling is in range of the Bluetooth mesh');
            return;
        }

        this._callStarting = true;
        let stream;
        try { stream = await this._getLocalMedia(kind); } finally { this._callStarting = false; }
        if (!stream) return;
        if (this.activeCall || this.incomingCall) {
            stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
            return;
        }

        const callId = this._genCallId();
        this.activeCall = {
            callId, kind, isGroup, groupId,
            localStream: stream,
            status: 'outgoing',
            peers: new Map(),
            members: [this.pubkey, ...targets],
            muted: false,
            cameraOff: false,
            facingMode: 'user',
            startedAt: 0,
            timerInterval: null,
            ringTimeout: null
        };
        this._initCallExtras(this.activeCall);
        this._watchLocalTracks(this.activeCall);
        if (typeof this._chBegin === 'function') this._chBegin(this.activeCall, 'out', isGroup ? '' : targets[0]);

        this._warmCallRelays(callId);
        this._broadcastCallSignal(targets, { type: 'invite', callId, kind, isGroup, groupId, members: this.activeCall.members });
        if (!offline) this._ringWakes(targets);
        this._showCallOverlay();
        this._setCallStatus(isGroup ? 'Ringing group…' : 'Calling…');
        this._startRingback();

        this.activeCall.ringTimeout = setTimeout(() => {
            if (this.activeCall && this.activeCall.callId === callId && this.activeCall.status === 'outgoing') {
                this._broadcastCallSignal(targets, { type: 'cancel', callId });
                this.displaySystemMessage('No answer');
                this._endCall();
            }
        }, 45000);
    },

    async _sendCallSignal(targetPubkey, payload) {
        if (this._callPeerBlocked(targetPubkey)) return;
        const near = this._callMeshPeer(targetPubkey);
        if (near) {
            payload = { ...payload, sid: this._genCallId() };
            this._mesh.sendCallSignal(near.peerID, { ...payload, nym: this.nym, t: Math.floor(Date.now() / 1000) }).catch(() => { });
            if (!this.connected) return;
        }
        if (!this._canSendGiftWraps()) {
            console.error('Call signal error: gift-wrap signing unavailable');
            return;
        }
        try {
            const now = Math.floor(Date.now() / 1000);
            const expiresAt = now + this._callSignalTtl(payload && payload.type);
            const rumor = {
                kind: this.CALL_SIGNALING_KIND,
                created_at: now,
                tags: [['p', targetPubkey], ['expiration', String(expiresAt)]],
                content: JSON.stringify({ ...payload, nym: this.nym }),
                pubkey: this.pubkey
            };
            const groupId = this._callSignalGroupId(payload && payload.callId);
            await this._sendGiftWrapsAsync([targetPubkey], rumor, expiresAt, groupId);
        } catch (e) {
            console.error('Call signal error:', e);
        }
    },

    _WAKE_MAX: 300,
    _WAKE_TTL_MS: 60 * 86400000,

    _shouldShareWake(acceptCalls, isFriend, registered) {
        if (!registered) return false;
        if (acceptCalls === 'disabled') return false;
        if (acceptCalls === 'friends' && !isFriend) return false;
        return true;
    },

    _parseWake(v) {
        if (typeof v !== 'string') return null;
        const w = v.trim().toLowerCase();
        return /^[0-9a-f]{64}$/.test(w) ? w : null;
    },

    _wakeBook() {
        if (this._wakes) return this._wakes;
        let map = {};
        try { map = JSON.parse(localStorage.getItem('nym_call_wakes') || '{}') || {}; } catch (_) { map = {}; }
        this._wakes = map;
        return map;
    },

    _rememberWake(peer, value) {
        const wake = this._parseWake(value);
        if (!wake || !peer || !this.pubkey) return;
        const map = this._wakeBook();
        const key = this.pubkey + ':' + peer;
        const now = Date.now();
        map[key] = { w: wake, t: now };
        const keys = Object.keys(map).filter(k => map[k] && now - map[k].t <= this._WAKE_TTL_MS)
            .sort((a, b) => map[b].t - map[a].t);
        const kept = {};
        keys.slice(0, this._WAKE_MAX).forEach(k => { kept[k] = map[k]; });
        this._wakes = kept;
        try { localStorage.setItem('nym_call_wakes', JSON.stringify(kept)); } catch (_) { }
    },

    _wakeFor(peer) {
        if (!peer || !this.pubkey) return null;
        const r = this._wakeBook()[this.pubkey + ':' + peer];
        if (!r || Date.now() - r.t > this._WAKE_TTL_MS) return null;
        return this._parseWake(r.w);
    },

    _ringWakes(targets) {
        if (typeof fetch !== 'function') return;
        targets.forEach(pk => {
            if (this.blockedUsers && this.blockedUsers.has(pk)) return;
            const wake = this._wakeFor(pk);
            if (!wake) return;
            try {
                fetch('/ring/ring', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ wake }),
                    credentials: 'omit',
                    keepalive: true
                }).catch(() => { });
            } catch (_) { }
        });
    },

    _CALL_INVITE_TTL_SEC: 86400,
    _CALL_SIGNAL_TTL_SEC: 600,

    _callSignalTtl(type) {
        return type === 'invite' ? this._CALL_INVITE_TTL_SEC : this._CALL_SIGNAL_TTL_SEC;
    },

    _callSignalExpired(tags, nowSec) {
        if (!Array.isArray(tags)) return false;
        const tag = tags.find(t => Array.isArray(t) && t[0] === 'expiration');
        if (!tag) return false;
        const exp = Number(tag[1]);
        if (!Number.isFinite(exp) || !/^\d+$/.test(String(tag[1]))) return false;
        return nowSec > exp;
    },

    _callSignalGroupId(callId) {
        const ac = this.activeCall;
        if (ac && ac.isGroup && ac.groupId && (!callId || ac.callId === callId)) return ac.groupId;
        const inc = this.incomingCall;
        if (inc && inc.isGroup && inc.groupId && (!callId || inc.callId === callId)) return inc.groupId;
        return null;
    },

    _callPeerBlocked(pubkey) {
        return !!pubkey && pubkey !== this.pubkey && !!this.blockedUsers && this.blockedUsers.has(pubkey);
    },

    _broadcastCallSignal(targets, payload) {
        targets.forEach(t => { if (!this._callPeerBlocked(t)) this._sendCallSignal(t, payload); });
    },

    handleCallSignalingEvent(event) {
        const sender = event.pubkey;
        if (sender === this.pubkey) return;
        if (this.blockedUsers && this.blockedUsers.has(sender)) return;
        if (this._callSignalExpired(event.tags, Math.floor(Date.now() / 1000))) return;
        let data;
        try { data = JSON.parse(event.content); } catch (e) { return; }
        if (!data || this._callSignalSeen(sender, data.sid)) return;
        if (data.wake !== undefined) this._rememberWake(sender, data.wake);
        switch (data.type) {
            case 'invite': this._onCallInvite(sender, data, event); break;
            case 'accept': this._onCallAccept(sender, data); break;
            case 'reject': this._onCallReject(sender, data); break;
            case 'cancel': this._onCallCancel(sender, data); break;
            case 'hangup': this._onCallHangup(sender, data); break;
            case 'offer': this._onCallOffer(sender, data); break;
            case 'answer': this._onCallAnswer(sender, data); break;
            case 'ice': this._onCallIce(sender, data); break;
            case 'share': this._onCallShare(sender, data); break;
            case 'video': this._onCallVideo(sender, data); break;
            case 'mute': this._onCallMute(sender, data); break;
            case 'present-state': this._onPresentState(sender, data); break;
            case 'present-request': this._onPresentRequest(sender, data); break;
            case 'reaction': this._onCallReaction(sender, data); break;
            case 'chat': this._onCallChat(sender, data); break;
            case 'chat-reaction': this._onCallChatReaction(sender, data); break;
            case 'chat-typing': this._onCallChatTyping(sender, data); break;
            case 'chat-read': this._onCallChatRead(sender, data); break;
        }
    },

    // Records persist 24h to match the notification window.
    _CALL_SEEN_TTL_SEC: 86400,
    // Higher rank wins on merge so an answered status isn't lost to a synced pending one.
    _CALL_STATUS_RANK: { seen: 0, pending: 1, missed: 2, declined: 3, answered: 4 },

    _getSeenCalls() {
        if (this._seenCalls) return this._seenCalls;
        let map = {};
        try { map = JSON.parse(localStorage.getItem('nym_seen_calls') || '{}') || {}; } catch (_) { map = {}; }
        this._seenCalls = map;
        return map;
    },

    // Normalize a stored value (legacy number or {t,s}) to {t,s} or null.
    _normCallRecord(v) {
        if (typeof v === 'number') return { t: v, s: 'seen' };
        if (v && typeof v === 'object' && typeof v.t === 'number') return { t: v.t, s: v.s || 'seen' };
        return null;
    },

    _seenCallsForSync() {
        const map = this._getSeenCalls();
        const ids = Object.keys(map).sort((a, b) => {
            const ra = this._normCallRecord(map[a]), rb = this._normCallRecord(map[b]);
            return (rb ? rb.t : 0) - (ra ? ra.t : 0);
        }).slice(0, 100);
        const out = {};
        ids.forEach(id => { const r = this._normCallRecord(map[id]); if (r) out[id] = r; });
        return out;
    },

    _hasSeenCall(callId) {
        if (!callId) return false;
        return Object.prototype.hasOwnProperty.call(this._getSeenCalls(), callId);
    },

    _callStatus(callId) {
        const r = this._normCallRecord(this._getSeenCalls()[callId]);
        return r ? r.s : null;
    },

    _persistSeenCalls(map) {
        const cutoff = Math.floor(Date.now() / 1000) - this._CALL_SEEN_TTL_SEC;
        for (const id in map) {
            const r = this._normCallRecord(map[id]);
            if (!r || r.t < cutoff) delete map[id];
        }
        try { localStorage.setItem('nym_seen_calls', JSON.stringify(map)); } catch (_) { }
    },

    _markCallSeen(callId, status, wanted) {
        if (!callId) return;
        const map = this._getSeenCalls();
        const rank = this._CALL_STATUS_RANK;
        const next = status || 'pending';
        const existing = this._normCallRecord(map[callId]);
        const keep = existing && (rank[existing.s] || 0) > (rank[next] || 0) ? existing.s : next;
        map[callId] = { t: Math.floor(Date.now() / 1000), s: keep };
        this._persistSeenCalls(map);
        if (typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(5000, wanted ? { wanted: true } : undefined);
    },

    // Merge seen-call maps from other devices so calls handled elsewhere aren't re-rung or shown as missed.
    _mergeSeenCalls(incoming) {
        if (!incoming || typeof incoming !== 'object') return;
        const map = this._getSeenCalls();
        const cutoff = Math.floor(Date.now() / 1000) - this._CALL_SEEN_TTL_SEC;
        const rank = this._CALL_STATUS_RANK;
        const nowAnswered = [];
        for (const id in incoming) {
            const r = this._normCallRecord(incoming[id]);
            if (!r || r.t < cutoff) continue;
            const cur = this._normCallRecord(map[id]);
            if (!cur) {
                map[id] = { t: r.t, s: r.s };
                if (r.s === 'answered') nowAnswered.push(id);
                continue;
            }
            const s = (rank[r.s] || 0) > (rank[cur.s] || 0) ? r.s : cur.s;
            map[id] = { t: Math.max(cur.t, r.t), s };
            if (s === 'answered' && cur.s !== 'answered') nowAnswered.push(id);
        }
        this._persistSeenCalls(map);
        if (nowAnswered.length && typeof this._retractMissedCallNotification === 'function') {
            nowAnswered.forEach(id => this._retractMissedCallNotification(id));
        }
        if (typeof this._chAnsweredElsewhere === 'function') nowAnswered.forEach(id => this._chAnsweredElsewhere(id));
    },

    _recordMissedCall(callerPubkey, callerNym, kind, callId, isGroup, groupId, whenMs) {
        if (!callerPubkey || !callId) return;
        const niceKind = kind === 'video' ? 'video' : 'audio';
        const baseTitle = this._callPeerName(callerPubkey, callerNym || this._nymForPubkey(callerPubkey));
        let body = `Missed ${niceKind} call`;
        if (isGroup && groupId && this.groupConversations) {
            const g = this.groupConversations.get(groupId);
            if (g && g.name) body += ` in ${typeof this._groupLabel === 'function' ? this._groupLabel(g) : g.name}`;
        }
        const channelInfo = {
            type: 'call',
            pubkey: callerPubkey,
            callKind: niceKind,
            isGroup: !!isGroup,
            groupId: groupId || null,
            eventId: `missed-call-${callId}`,
            stableId: true,
            nym: baseTitle
        };
        if (typeof this._addNotificationToHistory === 'function') {
            this._addNotificationToHistory(baseTitle, body, channelInfo, whenMs || Date.now());
        }
        if (typeof this._chMissed === 'function') this._chMissed(callId, callerPubkey, niceKind, isGroup, groupId, whenMs);
    },

    _onCallInvite(sender, data, event) {
        if (this._hasSeenCall(data.callId)) return;
        const linkJoin = typeof this._gtLinkJoinMatches === 'function' && this._gtLinkJoinMatches(sender, data);

        const glare = this._callGlare(sender, data);

        const pref = (this.settings && this.settings.acceptCalls) || 'enabled';
        if (pref === 'disabled' && !linkJoin && !glare) return;
        if (pref === 'friends' && !this.isFriend(sender) && !linkJoin && !glare) return;
        if (this.blockedUsers && this.blockedUsers.has(sender)) return;
        if (this._callerHidden(sender, data.nym)) return;

        // Stale invites within the seen-call window are logged as missed calls rather than dropped.
        const createdAt = event && event.created_at ? event.created_at : 0;
        const ageSec = createdAt ? (Math.floor(Date.now() / 1000) - createdAt) : 0;
        if (ageSec > 60) {
            if (ageSec <= this._CALL_SEEN_TTL_SEC) {
                this._markCallSeen(data.callId, 'missed');
                this._recordMissedCall(sender, data.nym, data.kind, data.callId, data.isGroup, data.groupId, createdAt * 1000);
            }
            return;
        }
        this._markCallSeen(data.callId, 'pending');

        if (glare === 'keep') return;
        if (glare === 'yield') this._endCall();

        if (this.activeCall || this.incomingCall) {
            this._markCallSeen(data.callId, 'missed');
            this._sendCallSignal(sender, { type: 'reject', callId: data.callId, reason: 'busy' });
            const busyNym = data.nym || this._nymForPubkey(sender);
            this._callMissedToast(sender, busyNym, data.isGroup, data.groupId);
            this._recordMissedCall(sender, busyNym, data.kind, data.callId, data.isGroup, data.groupId);
            return;
        }

        const isGroup = !!data.isGroup;
        const groupId = data.groupId || null;
        const members = [sender, this.pubkey];
        if (isGroup && (groupId || linkJoin)) {
            const g = groupId && this.groupConversations && this.groupConversations.get(groupId);
            const roster = (g && Array.isArray(g.members) && g.members.length) ? g.members : null;
            const claimed = Array.isArray(data.members) ? data.members : [];
            claimed.forEach(pk => {
                if (pk && pk !== sender && pk !== this.pubkey && !members.includes(pk) &&
                    (!roster || roster.includes(pk))) {
                    members.push(pk);
                }
            });
        }

        this.incomingCall = {
            callId: data.callId,
            kind: data.kind === 'video' ? 'video' : 'audio',
            isGroup,
            groupId,
            from: sender,
            nym: data.nym || this._nymForPubkey(sender),
            members,
            acceptedPeers: new Set(),
            timeout: null,
            chAt: Date.now()
        };
        if (linkJoin || glare === 'yield') {
            if (linkJoin) this._gtLinkJoin = null;
            this.acceptCall();
            return;
        }
        this._showIncomingCallUI();
        this._startRingtone();
        this.incomingCall.timeout = setTimeout(() => {
            if (this.incomingCall && this.incomingCall.callId === data.callId) {
                const inc = this.incomingCall;
                this._stopRingtone();
                this._hideIncomingCallUI();
                this.incomingCall = null;
                this._markCallSeen(inc.callId, 'missed');
                this._callMissedToast(inc.from, inc.nym, inc.isGroup, inc.groupId);
                this._recordMissedCall(inc.from, inc.nym, inc.kind, inc.callId, inc.isGroup, inc.groupId);
            }
        }, 45000);
    },

    _callMask(pubkey, nym) {
        if (!pubkey || pubkey === this.pubkey || typeof this._personMask !== 'function') return '';
        const mask = this._personMask(pubkey);
        if (mask) return mask;
        return typeof nym === 'string' && nym ? this._personMask(pubkey, this.parseNymFromDisplay(nym)) : '';
    },

    _callerHidden(pubkey, nym) {
        if (!pubkey || pubkey === this.pubkey || typeof this.isPersonHidden !== 'function') return false;
        if (this.isPersonHidden(pubkey)) return true;
        return typeof nym === 'string' && !!nym && this.isPersonHidden(pubkey, nym);
    },

    _dropIncomingCall(inc) {
        if (!inc || this.incomingCall !== inc) return;
        this._stopRingtone();
        if (inc.timeout) clearTimeout(inc.timeout);
        this._hideIncomingCallUI();
        this._markCallSeen(inc.callId, 'declined');
        this.incomingCall = null;
        if (typeof this._callStateChanged === 'function') this._callStateChanged();
    },

    _callsRefreshForFilters() {
        const inc = this.incomingCall;
        if (inc && !inc.accepting && this._callerHidden(inc.from, inc.nym)) this._dropIncomingCall(inc);
        this._refilterCallChat();
        const live = this.activeCall;
        const blockedIn = live ? Array.from(new Set(live.members.concat(Array.from(live.peers.keys())))).filter((pk) => this._callPeerBlocked(pk)) : [];
        for (const pk of blockedIn) if (this.activeCall === live) this._onUserBlockedForCall(pk);
        const ac = this.activeCall;
        if (!ac) return;
        this._renderCallChatTyping();
        if (ac.chatReaders && typeof ac.chatReaders.forEach === 'function') {
            ac.chatReaders.forEach((_readers, mid) => this._renderCallChatReceipt(mid));
        }
        if (ac.chatReactions) Object.keys(ac.chatReactions).forEach((mid) => this._renderCallChatReactions(mid));
        if (typeof document !== 'undefined' && document.getElementById('callGrid')) this._renderCallGrid();
    },

    _callChatHidden(pubkey, text) {
        const F = window.NymContentFilter;
        if (!F || typeof this._cfCtx !== 'function' || !pubkey || pubkey === this.pubkey) return false;
        const nym = typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pubkey) : '';
        return F.hidden(this._cfCtx(), { pubkey, content: String(text || ''), nym: this._cfNym(nym) });
    },

    _refilterCallChat() {
        const list = document.getElementById('callChatMessages');
        const ac = this.activeCall;
        if (!list || !ac || !Array.isArray(ac.chatLog)) return;
        const byMid = new Map(ac.chatLog.map((m) => [m.mid, m]));
        Array.from(list.children).forEach((r) => {
            const m = r.dataset ? byMid.get(r.dataset.mid) : null;
            if (!m || m.isSelf) return;
            r.classList.toggle('call-chat-filter-hidden', this._callChatHidden(m.pubkey, m.text));
        });
    },

    _callGlare(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.isGroup || data.isGroup || ac.status !== 'outgoing' || ac.gtLinkId || data.link) return null;
        if (!data.callId || ac.callId === data.callId) return null;
        if (ac.members.find(pk => pk !== this.pubkey) !== sender) return null;
        return ac.callId < data.callId ? 'keep' : 'yield';
    },

    async acceptCall() {
        const inc = this.incomingCall;
        if (!inc || inc.accepting) return;
        inc.accepting = true;
        this._stopRingtone();
        if (inc.timeout) clearTimeout(inc.timeout);
        this._hideIncomingCallUI();

        const relays = this._warmCallRelays(inc.callId);
        const stream = await this._getLocalMedia(inc.kind);
        if (stream) await this._callRelaysSoon(relays);
        if (this.incomingCall !== inc) {
            if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
            return;
        }
        this._markCallSeen(inc.callId, stream ? 'answered' : 'declined', true);
        if (!stream) {
            this._sendCallSignal(inc.from, { type: 'reject', callId: inc.callId, reason: 'media' });
            if (typeof this._chDeclined === 'function') this._chDeclined(inc);
            this.incomingCall = null;
            this._callStateChanged();
            return;
        }

        const earlyPeers = Array.from(inc.acceptedPeers || []);
        this.activeCall = {
            callId: inc.callId,
            kind: inc.kind,
            isGroup: inc.isGroup,
            groupId: inc.groupId,
            localStream: stream,
            status: 'connecting',
            peers: new Map(),
            members: inc.members.slice(),
            muted: false,
            cameraOff: false,
            facingMode: 'user',
            startedAt: 0,
            timerInterval: null,
            ringTimeout: null
        };
        this._initCallExtras(this.activeCall);
        this._watchLocalTracks(this.activeCall);
        if (typeof this._chBegin === 'function') this._chBegin(this.activeCall, 'in', inc.from, inc.chAt);
        this.incomingCall = null;

        this._showCallOverlay();
        this._setCallStatus('Connecting…');
        this._armCallWatchdog(this.activeCall);

        const others = this.activeCall.members.filter(pk => pk !== this.pubkey && !this._callPeerBlocked(pk));
        this._broadcastCallSignal(others, { type: 'accept', callId: this.activeCall.callId });

        this._connectToPeer(inc.from);
        earlyPeers.forEach(pk => { if (pk !== this.pubkey && pk !== inc.from && !this._callPeerBlocked(pk)) this._connectToPeer(pk); });
    },

    rejectCall() {
        const inc = this.incomingCall;
        if (!inc) return;
        this._stopRingtone();
        if (inc.timeout) clearTimeout(inc.timeout);
        this._markCallSeen(inc.callId, 'declined', true);
        this._hideIncomingCallUI();
        this._sendCallSignal(inc.from, { type: 'reject', callId: inc.callId, reason: 'declined' });
        if (typeof this._chDeclined === 'function') this._chDeclined(inc);
        this.incomingCall = null;
    },

    _isCallParticipant(call, sender) {
        return !!(call && Array.isArray(call.members) && call.members.includes(sender));
    },

    _onCallAccept(sender, data) {
        if (this.activeCall && this.activeCall.callId === data.callId) {
            if (!this._isCallParticipant(this.activeCall, sender)) return;
            if (this.activeCall.status === 'outgoing') {
                this.activeCall.status = 'connecting';
                this._stopRingback();
                if (this.activeCall.ringTimeout) clearTimeout(this.activeCall.ringTimeout);
                this._setCallStatus('Connecting…');
                this._armCallWatchdog(this.activeCall);
            }
            this._connectToPeer(sender);
            return;
        }
        if (this.incomingCall && this.incomingCall.callId === data.callId) {
            if (!this._isCallParticipant(this.incomingCall, sender)) return;
            this.incomingCall.acceptedPeers.add(sender);
        }
    },

    _onCallReject(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId) return;
        if (!this._isCallParticipant(ac, sender)) return;
        if (!ac.isGroup) {
            this.displaySystemMessage(data.reason === 'busy' ? 'User is busy' : 'Call declined');
            this._endCall();
            return;
        }
        if (!ac.declined) ac.declined = new Set();
        ac.declined.add(sender);
        if (ac.status !== 'outgoing') return;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        if (others.length && others.every(pk => ac.declined.has(pk))) {
            this.displaySystemMessage('Everyone declined the call');
            this._endCall();
        }
    },

    _watchLocalTracks(ac) {
        if (!ac || !ac.localStream) return;
        ac.localStream.getTracks().forEach(t => this._watchLocalTrack(ac, t));
    },

    _watchLocalTrack(ac, track) {
        if (!track) return;
        track.onended = () => this._onLocalTrackEnded(ac, track);
    },

    _onLocalTrackEnded(ac, track) {
        if (this.activeCall !== ac || !ac.localStream.getTracks().includes(track)) return;
        if (track.kind === 'audio') {
            this.displaySystemMessage('Microphone access was lost, so the call ended');
            this.hangupCall();
            return;
        }
        ac.localStream.removeTrack(track);
        if (!ac.sharing) {
            ac.peers.forEach(entry => { if (entry.videoSender) { try { entry.videoSender.replaceTrack(null); } catch (e) { } } });
        }
        ac.cameraOff = true;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'video', callId: ac.callId, on: false });
        this.displaySystemMessage('Camera access was lost. The call continues with audio.');
        this._updateCallVideoBtn();
        this._updateCameraSwitchBtn();
        this._renderCallGrid();
    },

    _onCallCancel(sender, data) {
        if (this.incomingCall && this.incomingCall.callId === data.callId) {
            if (sender !== this.incomingCall.from) return;
            const inc = this.incomingCall;
            this._stopRingtone();
            if (inc.timeout) clearTimeout(inc.timeout);
            this._markCallSeen(inc.callId, 'missed');
            this._hideIncomingCallUI();
            this.incomingCall = null;
            this._callMissedToast(inc.from, inc.nym, inc.isGroup, inc.groupId);
            this._recordMissedCall(inc.from, inc.nym, inc.kind, inc.callId, inc.isGroup, inc.groupId);
        }
    },

    _onCallHangup(sender, data) {
        this._onLeftCallHangup(sender, data);
        const inc = this.incomingCall;
        if (inc && inc.callId === data.callId && !inc.isGroup && sender === inc.from) {
            this._onCallCancel(sender, data);
            return;
        }
        if (!this.activeCall || this.activeCall.callId !== data.callId) return;
        if (!this._isCallParticipant(this.activeCall, sender)) return;
        this._removePeer(sender);
        if (!this.activeCall.isGroup) {
            this.displaySystemMessage('Call ended');
            this._endCall();
        } else if (this.activeCall.peers.size === 0) {
            this.displaySystemMessage('Call ended');
            this.hangupCall();
        } else {
            this._renderCallGrid();
        }
    },

    _connectToPeer(peerPubkey) {
        if (!this.activeCall || peerPubkey === this.pubkey) return;
        if (this._callPeerBlocked(peerPubkey)) return;
        if (this.activeCall.peers.has(peerPubkey)) return;

        const pc = new RTCPeerConnection({ iceServers: this._callIceServers() });
        const early = this.activeCall.earlyIce && this.activeCall.earlyIce.get(peerPubkey);
        if (early) this.activeCall.earlyIce.delete(peerPubkey);
        const entry = {
            pc,
            stream: new MediaStream(),
            pendingCandidates: early || [],
            haveRemote: false,
            videoSender: null,
            audioSender: null,
            muted: !!(this.activeCall.mutedPeers && this.activeCall.mutedPeers.has(peerPubkey)),
            nym: this._nymForPubkey(peerPubkey)
        };
        if (this.activeCall.peerVideo && this.activeCall.peerVideo.has(peerPubkey)) entry.videoOn = this.activeCall.peerVideo.get(peerPubkey);
        this.activeCall.peers.set(peerPubkey, entry);

        this.activeCall.localStream.getTracks().forEach(t => {
            const sender = pc.addTrack(t, this.activeCall.localStream);
            if (t.kind === 'video') entry.videoSender = sender;
            if (t.kind === 'audio') entry.audioSender = sender;
        });
        if (this.activeCall.muted) this._sendCallSignal(peerPubkey, { type: 'mute', callId: this.activeCall.callId, on: true });
        if (this.activeCall.sharing && this.activeCall.screenStream) {
            const st = this.activeCall.screenStream.getVideoTracks()[0];
            if (st) {
                try {
                    if (entry.videoSender) entry.videoSender.replaceTrack(st);
                    else entry.videoSender = pc.addTrack(st, this.activeCall.screenStream);
                } catch (e) { }
            }
            this._sendCallSignal(peerPubkey, { type: 'share', callId: this.activeCall.callId, on: true });
        }
        if (this.activeCall.kind === 'video') {
            this._sendCallSignal(peerPubkey, { type: 'video', callId: this.activeCall.callId, on: !this.activeCall.cameraOff && this.activeCall.localStream.getVideoTracks().length > 0 });
        }
        if (this._isCallMod() && (this.activeCall.shareRestricted || this.activeCall.presenter)) {
            this._sendCallSignal(peerPubkey, { type: 'present-state', callId: this.activeCall.callId, restricted: !!this.activeCall.shareRestricted, presenter: this.activeCall.presenter || null });
        }

        pc.onicecandidate = (e) => {
            if (e.candidate && this.activeCall) {
                this._sendCallSignal(peerPubkey, { type: 'ice', callId: this.activeCall.callId, candidate: e.candidate });
            }
        };
        pc.ontrack = (e) => {
            entry.stream = (e.streams && e.streams[0]) ? e.streams[0] : entry.stream;
            this._renderCallGrid();
        };
        pc.onconnectionstatechange = () => {
            const ac = this.activeCall;
            if (!ac || ac.peers.get(peerPubkey) !== entry) return;
            if (pc.connectionState === 'connected') this._onCallPeerUp(ac, entry);
            else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') this._onCallPeerDown(ac, peerPubkey, entry);
        };

        this._renderCallGrid();

        if (this.pubkey < peerPubkey) this._makeOffer(peerPubkey);
        this._tuneCallSenders(this.activeCall);
    },

    _CALL_RETRY_MS: 7000,
    _CALL_STATS_MS: 1000,
    _CALL_SPEAKING_LEVEL: 0.02,
    _CALL_WEAK_LOSS: 0.08,
    _CALL_WEAK_RTT: 0.8,

    _onCallPeerUp(ac, entry) {
        this._stopCallRetry(entry);
        if (!ac.isGroup) this._clearCallWatchdog(ac);
        const back = entry.lost;
        entry.lost = false;
        this._onPeerConnected();
        this._watchCallStats(ac);
        this._tuneCallSenders(ac);
        if (back) {
            this._setCallStatus(this._callTimerText());
            this._renderCallGrid();
        }
    },

    _onCallPeerDown(ac, peerPubkey, entry) {
        const again = entry.lost;
        entry.lost = true;
        entry.speaking = false;
        if (!ac.isGroup) this._armCallWatchdog(ac);
        else if (!entry.dropTimer) entry.dropTimer = setTimeout(() => this._dropLostCallPeer(ac, peerPubkey, entry), this._CALL_LOST_MS);
        if (again) return;
        const offers = this.pubkey < peerPubkey;
        if (offers) this._makeOffer(peerPubkey, { iceRestart: true });
        clearInterval(entry.retryTimer);
        entry.retryTimer = setInterval(() => {
            if (this.activeCall !== ac || ac.peers.get(peerPubkey) !== entry || !entry.lost) { this._stopCallRetry(entry); return; }
            this._makeOffer(peerPubkey, { iceRestart: true }, offers);
        }, this._CALL_RETRY_MS);
        if (ac.status === 'active') this._setCallStatus(this._callTimerText());
        this._renderCallGrid();
    },

    _stopCallRetry(entry) {
        if (entry.retryTimer) { clearInterval(entry.retryTimer); entry.retryTimer = null; }
        if (entry.dropTimer) { clearTimeout(entry.dropTimer); entry.dropTimer = null; }
    },

    _dropLostCallPeer(ac, peerPubkey, entry) {
        entry.dropTimer = null;
        if (this.activeCall !== ac || ac.peers.get(peerPubkey) !== entry || !entry.lost) return;
        this._removePeer(peerPubkey);
        if (!ac.peers.size && ac.status === 'active' && Date.now() - ac.startedAt > 45000) {
            this.displaySystemMessage('Call connection lost');
            this.hangupCall();
            return;
        }
        this._renderCallGrid();
    },

    _callNetworkChanged() {
        if (!this.activeCall) return;
        clearTimeout(this._callNetTimer);
        this._callNetTimer = setTimeout(() => {
            const ac = this.activeCall;
            if (ac) ac.peers.forEach((_e, pk) => this._makeOffer(pk, { iceRestart: true }));
        }, 800);
    },

    _watchCallNetwork(on) {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
        if (on && !this._callNetWatch) {
            this._callNetWatch = () => this._callNetworkChanged();
            window.addEventListener('online', this._callNetWatch);
            if (conn && typeof conn.addEventListener === 'function') conn.addEventListener('change', this._callNetWatch);
        } else if (!on && this._callNetWatch) {
            window.removeEventListener('online', this._callNetWatch);
            if (conn && typeof conn.removeEventListener === 'function') conn.removeEventListener('change', this._callNetWatch);
            this._callNetWatch = null;
            clearTimeout(this._callNetTimer);
        }
    },

    _CALL_CAPS: Object.freeze({
        camera: [[1, 2000000, 30, 1], [2, 1000000, 30, 1], [4, 500000, 24, 2], [6, 300000, 20, 2], [Infinity, 150000, 15, 4]],
        screen: [[1, 2500000, 15, 1], [4, 1200000, 10, 1], [Infinity, 600000, 8, 1]]
    }),

    _callSendCap(peers, sharing) {
        return this._CALL_CAPS[sharing ? 'screen' : 'camera'].find(c => peers <= c[0]);
    },

    _tuneCallSenders(ac) {
        if (!ac || this.activeCall !== ac) return;
        const cap = this._callSendCap(ac.peers.size, ac.sharing);
        const apply = (sender, set) => {
            if (!sender || typeof sender.getParameters !== 'function') return;
            try {
                const p = sender.getParameters();
                if (!p.encodings || !p.encodings.length) return;
                p.encodings.forEach(set);
                const done = sender.setParameters(p);
                if (done && done.catch) done.catch(() => { });
            } catch (e) { }
        };
        ac.peers.forEach(entry => {
            apply(entry.videoSender, e => { e.maxBitrate = cap[1]; e.maxFramerate = cap[2]; e.scaleResolutionDownBy = cap[3]; });
            apply(entry.audioSender, e => { e.maxBitrate = 48000; });
        });
    },

    _callLinkSample(report) {
        const out = { received: 0, lost: 0, rtt: 0, level: 0 };
        report.forEach(v => {
            if (v.type === 'inbound-rtp') {
                out.received += v.packetsReceived || 0;
                out.lost += v.packetsLost || 0;
                if ((v.kind || v.mediaType) === 'audio' && v.audioLevel > out.level) out.level = v.audioLevel;
            } else if (v.type === 'candidate-pair' && v.nominated && (!v.state || v.state === 'succeeded') && v.currentRoundTripTime > out.rtt) {
                out.rtt = v.currentRoundTripTime;
            }
        });
        return out;
    },

    _callLinkWeak(before, now) {
        if (now.rtt > this._CALL_WEAK_RTT) return true;
        if (!before) return false;
        const got = now.received - before.received;
        const lost = now.lost - before.lost;
        return got >= 0 && lost > 0 && got + lost >= 20 && lost / (got + lost) > this._CALL_WEAK_LOSS;
    },

    _watchCallStats(ac) {
        if (this.activeCall !== ac || ac.statsTimer) return;
        ac.statsTimer = setInterval(() => this._pollCallStats(ac), this._CALL_STATS_MS);
    },

    async _pollCallStats(ac) {
        if (this.activeCall !== ac || ac.polling) return;
        ac.polling = true;
        try {
            for (const [pk, entry] of Array.from(ac.peers.entries())) {
                if (entry.lost || entry.pc.connectionState !== 'connected' || typeof entry.pc.getStats !== 'function') continue;
                let now;
                try { now = this._callLinkSample(await entry.pc.getStats()); } catch (e) { continue; }
                if (this.activeCall !== ac || ac.peers.get(pk) !== entry) return;
                entry.weakRuns = this._callLinkWeak(entry.sample, now) ? (entry.weakRuns || 0) + 1 : 0;
                entry.weak = entry.weakRuns >= 2 || (!!entry.weak && entry.weakRuns > 0);
                entry.sample = now;
                const speaking = !entry.muted && now.level > this._CALL_SPEAKING_LEVEL;
                if (speaking === !!entry.speaking) continue;
                entry.speaking = speaking;
                this._markCallTile(pk, entry);
            }
        } finally { ac.polling = false; }
    },

    _markCallTile(pubkey, entry) {
        const grid = typeof document !== 'undefined' && document.getElementById('callGrid');
        const tile = grid && grid.querySelector(`[data-tile="pk-${this._safePubkey(pubkey)}"]`);
        if (!tile) return;
        tile.classList.toggle('speaking', !!entry.speaking);
        tile.classList.toggle('muted', !!entry.muted);
        tile.classList.toggle('lost', !!entry.lost);
    },

    _onCallMute(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !this._isCallParticipant(ac, sender)) return;
        if (!ac.mutedPeers) ac.mutedPeers = new Set();
        if (data.on === true) ac.mutedPeers.add(sender); else ac.mutedPeers.delete(sender);
        const entry = ac.peers.get(sender);
        if (!entry) return;
        entry.muted = data.on === true;
        if (entry.muted) entry.speaking = false;
        this._markCallTile(sender, entry);
    },

    _callSignalSeen(sender, sid) {
        if (typeof sid !== 'string' || !sid) return false;
        if (!this._callSids) this._callSids = new Set();
        const key = sender + '/' + sid;
        if (this._callSids.has(key)) return true;
        this._callSids.add(key);
        if (this._callSids.size > 600) this._callSids.delete(this._callSids.values().next().value);
        return false;
    },

    _callMeshOn() {
        const mesh = this._mesh;
        return !!(mesh && mesh.running && !mesh.ghostEnabled && typeof mesh.sendCallSignal === 'function');
    },

    _callMeshPeer(pubkey) {
        if (!this._callMeshOn() || !this.meshReachableNow(pubkey)) return null;
        const peer = this._mesh.peerList.find(p => p && p.nostrPubkey === pubkey);
        return peer && peer.nostrLinkVerified && ((peer.nymCaps || 0) & 0x10) ? peer : null;
    },

    _onMeshCallSignal(m) {
        const mesh = this._mesh;
        if (!mesh || mesh.ghostEnabled) return;
        const peer = mesh.peerList.find(p => p && p.peerID === m.senderPeerID);
        if (!peer || !peer.nostrLinkVerified || !peer.nostrPubkey) return;
        const t = Number(m.signal.t);
        this.handleCallSignalingEvent({
            pubkey: peer.nostrPubkey,
            created_at: Number.isFinite(t) && t > 0 ? Math.floor(t) : Math.floor(Date.now() / 1000),
            tags: [],
            content: JSON.stringify(m.signal)
        });
    },

    _callIceServers() {
        const r = this._callRelays;
        const ac = this.activeCall;
        return r && ac && r.callId === ac.callId && r.list.length && Date.now() < r.until ? [...this.p2pIceServers, ...r.list] : this.p2pIceServers;
    },

    _callRelayTag(callId) {
        const sum = window.NostrTools._sha256(new TextEncoder().encode('nymchat-call:' + callId));
        return Array.from(sum, b => b.toString(16).padStart(2, '0')).join('');
    },

    _cleanCallRelays(list) {
        const out = [];
        for (const s of Array.isArray(list) ? list : []) {
            if (!s || typeof s !== 'object') continue;
            const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(u => typeof u === 'string' && /^turns?:\S+$/.test(u));
            if (urls.length && typeof s.username === 'string' && typeof s.credential === 'string') out.push({ urls, username: s.username, credential: s.credential });
        }
        return out;
    },

    _warmCallRelays(callId) {
        if (!callId || !this.connected || !this.pubkey || typeof this._storageApiRequest !== 'function') return Promise.resolve();
        let r = this._callRelays;
        if (!r || r.callId !== callId) {
            this._dropCallRelays();
            r = this._callRelays = { callId, list: [], until: 0, next: 0, loading: null, timer: null };
        }
        if (r.loading || Date.now() < r.next) return r.loading || Promise.resolve();
        r.loading = (async () => {
            const had = r.list.length > 0;
            let wait = 30000;
            try {
                const d = await this._storageApiRequest('call-ice', { call: this._callRelayTag(callId) });
                const list = this._cleanCallRelays(d && d.iceServers);
                const ttl = Math.max(60, Number(d && d.ttl) || 0) * 1000;
                wait = list.length ? ttl / 2 : 600000;
                if (list.length) {
                    r.list = list;
                    r.until = Date.now() + ttl - 30000;
                }
            } catch (e) { }
            r.loading = null;
            r.next = Date.now() + wait;
            if (this._callRelays !== r) return;
            r.timer = setTimeout(() => {
                r.next = 0;
                if (this.activeCall && this.activeCall.callId === callId) this._warmCallRelays(callId);
            }, wait);
            const ac = this.activeCall;
            if (!r.list.length || !ac || ac.callId !== callId) return;
            ac.peers.forEach(entry => { try { entry.pc.setConfiguration({ iceServers: this._callIceServers() }); } catch (e) { } });
            if (had) this._moveRelayedPeers(ac);
        })();
        return r.loading;
    },

    _callRelaysSoon(loading) {
        return Promise.race([loading, new Promise(done => setTimeout(done, this._CALL_RELAYS_WAIT_MS))]);
    },

    _CALL_RELAYS_WAIT_MS: 1500,

    _dropCallRelays() {
        const r = this._callRelays;
        if (r && r.timer) clearTimeout(r.timer);
        this._callRelays = null;
    },

    async _moveRelayedPeers(ac) {
        for (const [pk, entry] of Array.from(ac.peers.entries())) {
            if (entry.lost || entry.pc.connectionState !== 'connected' || typeof entry.pc.getStats !== 'function') continue;
            let relayed = false;
            try {
                const report = await entry.pc.getStats();
                report.forEach(v => {
                    if (v.type !== 'candidate-pair' || !v.nominated || (v.state && v.state !== 'succeeded')) return;
                    const local = report.get(v.localCandidateId);
                    if (local && local.candidateType === 'relay') relayed = true;
                });
            } catch (e) { }
            if (this.activeCall !== ac) return;
            if (relayed) this._makeOffer(pk, { iceRestart: true });
        }
    },

    async _holdCallScreen(on) {
        const want = !!on && typeof navigator !== 'undefined' && !!navigator.wakeLock && document.visibilityState === 'visible';
        this._callScreenWanted = want;
        if (!want) {
            const held = this._callScreenLock;
            this._callScreenLock = null;
            if (held) { try { await held.release(); } catch (e) { } }
            return;
        }
        if (this._callScreenLock || this._callScreenAsking) return;
        this._callScreenAsking = true;
        try {
            const lock = await navigator.wakeLock.request('screen');
            if (!this._callScreenWanted) { lock.release().catch(() => { }); return; }
            this._callScreenLock = lock;
            lock.addEventListener('release', () => { if (this._callScreenLock === lock) this._callScreenLock = null; });
        } catch (e) { } finally { this._callScreenAsking = false; }
    },

    _syncCallScreen() {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
        const ac = this.activeCall;
        if (ac && !this._callScreenWatch) {
            this._callScreenWatch = () => this._syncCallScreen();
            document.addEventListener('visibilitychange', this._callScreenWatch);
        } else if (!ac && this._callScreenWatch) {
            document.removeEventListener('visibilitychange', this._callScreenWatch);
            this._callScreenWatch = null;
        }
        this._holdCallScreen(!!ac && (ac.kind === 'video' || ac.sharing || ac.sharingPeers.size > 0));
    },

    async _makeOffer(peerPubkey, opts, force) {
        const ac = this.activeCall;
        const entry = ac && ac.peers.get(peerPubkey);
        if (!entry) return;
        if (opts && opts.iceRestart && entry.pc.signalingState !== 'stable' && !(force && entry.pc.signalingState === 'have-local-offer')) return;
        try {
            this._askForVideo(ac, entry);
            const offer = await entry.pc.createOffer(opts || undefined);
            await entry.pc.setLocalDescription(offer);
            if (this.activeCall !== ac) return;
            this._sendCallSignal(peerPubkey, { type: 'offer', callId: ac.callId, sdp: entry.pc.localDescription });
        } catch (e) {
            console.error('Make offer error:', e);
        }
    },

    _askForVideo(ac, entry) {
        if (ac.kind !== 'video') return;
        if (entry.pc.getTransceivers().some(t => t.receiver && t.receiver.track && t.receiver.track.kind === 'video')) return;
        entry.pc.addTransceiver('video', { direction: 'recvonly' });
    },

    async _onCallOffer(sender, data) {
        if (!this.activeCall || this.activeCall.callId !== data.callId) return;
        if (!this._isCallParticipant(this.activeCall, sender)) return;
        if (!this.activeCall.peers.has(sender)) this._connectToPeer(sender);
        const entry = this.activeCall.peers.get(sender);
        if (!entry) return;
        const text = data.sdp && data.sdp.sdp;
        if (this._sdpStale(entry.remoteSdp, text)) return;
        const collision = this._offerCollision(sender, entry.pc.signalingState);
        if (collision === 'ignore') {
            if (entry.pc.signalingState === 'have-local-offer') {
                const held = entry.heldOffer;
                if (!held || !this._sdpStale(this._sdpOrigin(held.sdp && held.sdp.sdp), text)) entry.heldOffer = data;
            }
            return;
        }
        try {
            if (collision === 'rollback') {
                await entry.pc.setLocalDescription({ type: 'rollback' });
                entry.renegotiate = true;
            }
            await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            entry.haveRemote = true;
            this._noteRemoteSdp(entry, text);
            await this._flushCandidates(sender);
            const answer = await entry.pc.createAnswer();
            await entry.pc.setLocalDescription(answer);
            this._sendCallSignal(sender, { type: 'answer', callId: this.activeCall.callId, sdp: entry.pc.localDescription });
            if (entry.renegotiate) {
                entry.renegotiate = false;
                this._makeOffer(sender);
            }
        } catch (e) {
            console.error('Handle offer error:', e);
        }
    },

    _offerCollision(peerPubkey, signalingState) {
        if (signalingState === 'stable' || signalingState === 'have-remote-offer') return 'answer';
        if (signalingState === 'have-local-offer') return this.pubkey < peerPubkey ? 'ignore' : 'rollback';
        return 'ignore';
    },

    _sdpOrigin(sdp) {
        const m = /^o=\S+ (\S+) (\d+) /m.exec(typeof sdp === 'string' ? sdp : '');
        return m ? { id: m[1], version: m[2] } : null;
    },

    _sdpStale(seen, sdp) {
        const o = this._sdpOrigin(sdp);
        if (!o || !seen || seen.id !== o.id) return false;
        try { return BigInt(o.version) <= BigInt(seen.version); } catch (e) { return false; }
    },

    _noteRemoteSdp(entry, sdp) {
        const o = this._sdpOrigin(sdp);
        if (o && !this._sdpStale(entry.remoteSdp, sdp)) entry.remoteSdp = o;
    },

    _takeHeldOffer(sender, entry) {
        const held = entry.heldOffer;
        entry.heldOffer = null;
        if (!held || !this.activeCall || this.activeCall.peers.get(sender) !== entry) return;
        if (!entry.remoteSdp || !this._sdpOrigin(held.sdp && held.sdp.sdp)) return;
        this._onCallOffer(sender, held);
    },

    async _onCallAnswer(sender, data) {
        if (!this._isCallParticipant(this.activeCall, sender)) return;
        const entry = this.activeCall && this.activeCall.peers.get(sender);
        if (!entry) return;
        if (entry.pc.signalingState === 'stable') return;
        let applied = false;
        try {
            await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            entry.haveRemote = true;
            this._noteRemoteSdp(entry, data.sdp && data.sdp.sdp);
            applied = true;
            await this._flushCandidates(sender);
        } catch (e) {
            console.error('Handle answer error:', e);
        }
        if (applied) this._takeHeldOffer(sender, entry);
    },

    async _onCallIce(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !data.candidate) return;
        if (!this._isCallParticipant(ac, sender)) return;
        const entry = ac.peers.get(sender);
        if (!entry) {
            if (!ac.earlyIce) ac.earlyIce = new Map();
            const list = ac.earlyIce.get(sender) || [];
            if (list.length < 64) list.push(data.candidate);
            ac.earlyIce.set(sender, list);
            return;
        }
        if (entry.haveRemote) {
            try { await entry.pc.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) { }
        } else {
            entry.pendingCandidates.push(data.candidate);
        }
    },

    async _flushCandidates(peerPubkey) {
        const entry = this.activeCall && this.activeCall.peers.get(peerPubkey);
        if (!entry) return;
        for (const c of entry.pendingCandidates) {
            try { await entry.pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) { }
        }
        entry.pendingCandidates = [];
    },

    _removePeer(peerPubkey) {
        if (!this.activeCall) return;
        const entry = this.activeCall.peers.get(peerPubkey);
        if (entry) {
            this._stopCallRetry(entry);
            try { entry.pc.close(); } catch (e) { }
            this.activeCall.peers.delete(peerPubkey);
            this._tuneCallSenders(this.activeCall);
        }
        this._clearCallChatTyping(peerPubkey);
    },

    _onPeerConnected() {
        if (!this.activeCall) return;
        this._stopRingback();
        if (this.activeCall.status !== 'active') {
            this.activeCall.status = 'active';
            this._startCallTimer();
        }
    },

    _CALL_LOST_MS: 30000,

    _armCallWatchdog(ac) {
        if (!ac || ac.isGroup || ac.lostTimer) return;
        ac.lostTimer = setTimeout(() => {
            ac.lostTimer = null;
            if (this.activeCall !== ac) return;
            for (const entry of ac.peers.values()) {
                if (entry.pc.connectionState === 'connected') return;
            }
            this.displaySystemMessage(!this.connected && ac.status !== 'active'
                ? 'Could not connect. Without internet, calls here need both of you on the same Wi-Fi or hotspot.'
                : 'Call connection lost');
            this.hangupCall();
        }, this._CALL_LOST_MS);
    },

    _clearCallWatchdog(ac) {
        if (ac && ac.lostTimer) { clearTimeout(ac.lostTimer); ac.lostTimer = null; }
    },

    hangupCall() {
        if (!this.activeCall) return;
        const left = this.activeCall;
        const live = Array.from(left.peers.entries()).filter(([pk, e]) => e.pc.connectionState === 'connected' && !this._callPeerBlocked(pk)).map(([pk]) => pk);
        if (left.isGroup && left.groupId && left.status !== 'outgoing' && live.length > 0) {
            this._setLeftGroupCall({
                callId: left.callId, groupId: left.groupId, kind: left.kind,
                members: left.members.slice(), remaining: new Set(live), at: Date.now()
            });
        }
        const targets = this.activeCall.members.filter(pk => pk !== this.pubkey && !this._callPeerBlocked(pk));
        if (this.activeCall.status === 'outgoing') this._broadcastCallSignal(targets, { type: 'cancel', callId: this.activeCall.callId });
        this._broadcastCallSignal(targets, { type: 'hangup', callId: this.activeCall.callId });
        this._endCall();
    },

    _endCall() {
        const ac = this.activeCall;
        if (ac) {
            if (typeof this._chFinish === 'function') this._chFinish(ac);
            if (ac.ringTimeout) clearTimeout(ac.ringTimeout);
            if (ac.timerInterval) clearInterval(ac.timerInterval);
            if (ac.statsTimer) clearInterval(ac.statsTimer);
            this._clearCallWatchdog(ac);
            ac.peers.forEach(entry => { this._stopCallRetry(entry); try { entry.pc.close(); } catch (e) { } });
            ac.peers.clear();
            if (ac.chatTypers) { ac.chatTypers.forEach(e => { if (e.timeout) clearTimeout(e.timeout); }); ac.chatTypers.clear(); }
            if (this._callTypingStopTimer) { clearTimeout(this._callTypingStopTimer); this._callTypingStopTimer = null; }
            this._callTypingThrottle = 0;
            if (ac.localStream) ac.localStream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
            if (ac.screenStream) ac.screenStream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
        }
        this.activeCall = null;
        this._dropCallRelays();
        this._stopRingtone();
        this._stopRingback();
        this._hideCallOverlay();
        this._watchCallNetwork(false);
        this._syncCallScreen();
        this._callStateChanged();
    },

    _callStateChanged() {
        this._refreshCallButtons();
        if (typeof this._chCallStateChanged === 'function') this._chCallStateChanged();
    },

    _REJOIN_WINDOW_MS: 3 * 60 * 60 * 1000,

    _setLeftGroupCall(r) {
        const prev = this._leftGroupCall;
        if (prev && prev.expiry) clearTimeout(prev.expiry);
        this._leftGroupCall = r || null;
        if (!r) return;
        r.expiry = setTimeout(() => {
            r.expiry = null;
            if (this._leftGroupCall !== r || Date.now() - r.at <= this._REJOIN_WINDOW_MS) return;
            this._leftGroupCall = null;
            this._callStateChanged();
        }, Math.max(0, r.at + this._REJOIN_WINDOW_MS + 1000 - Date.now()));
    },

    canRejoinGroupCall(groupId) {
        const r = this._leftGroupCall;
        if (!r || !groupId || r.groupId !== groupId || this.activeCall || this.incomingCall) return false;
        if (!this.groupConversations || !this.groupConversations.has(groupId)) return false;
        if (!r.remaining.size || Date.now() - r.at > this._REJOIN_WINDOW_MS) return false;
        return Array.from(r.remaining).some((pk) => !this._callPeerBlocked(pk));
    },

    _callGroupRemoved(groupId) {
        const r = this._leftGroupCall;
        if (!r || r.groupId !== groupId) return;
        this._setLeftGroupCall(null);
        this._callStateChanged();
    },

    _onLeftCallHangup(sender, data) {
        const r = this._leftGroupCall;
        if (!r || r.callId !== data.callId) return;
        r.remaining.delete(sender);
        if (!r.remaining.size) {
            this._setLeftGroupCall(null);
            this._callStateChanged();
        }
    },

    async rejoinGroupCall(groupId, want) {
        const gid = groupId || this.currentGroup;
        if (!this.canRejoinGroupCall(gid) || this._callStarting) return;
        const r = this._leftGroupCall;
        const camera = want === 'video' || want === 'audio' ? want === 'video' : r.kind === 'video';
        this._callStarting = true;
        let stream;
        const relays = this._warmCallRelays(r.callId);
        try {
            stream = await this._getLocalMedia(camera ? 'video' : 'audio');
            if (stream) await this._callRelaysSoon(relays);
        } finally { this._callStarting = false; }
        if (!stream) return;
        if (this.activeCall || this.incomingCall || this._leftGroupCall !== r) {
            stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
            return;
        }
        this._setLeftGroupCall(null);
        this.activeCall = {
            callId: r.callId,
            kind: camera ? 'video' : r.kind,
            isGroup: true,
            groupId: r.groupId,
            localStream: stream,
            status: 'connecting',
            peers: new Map(),
            members: r.members.slice(),
            muted: false,
            cameraOff: !camera && r.kind === 'video',
            facingMode: 'user',
            startedAt: 0,
            timerInterval: null,
            ringTimeout: null
        };
        const ac = this.activeCall;
        this._initCallExtras(ac);
        this._watchLocalTracks(ac);
        this._showCallOverlay();
        this._setCallStatus('Connecting…');
        const others = ac.members.filter(pk => pk !== this.pubkey && !this._callPeerBlocked(pk));
        this._broadcastCallSignal(others, { type: 'accept', callId: r.callId });
        r.remaining.forEach(pk => {
            if (this._callPeerBlocked(pk)) return;
            this._connectToPeer(pk);
            if (camera && r.kind !== 'video' && !(this.pubkey < pk)) this._makeOffer(pk);
        });
        ac.lostTimer = setTimeout(() => {
            ac.lostTimer = null;
            if (this.activeCall !== ac || ac.status === 'active') return;
            this.displaySystemMessage('Call ended');
            this.hangupCall();
        }, this._CALL_LOST_MS);
        this._callStateChanged();
    },

    toggleCallMute() {
        if (!this.activeCall) return;
        this.activeCall.muted = !this.activeCall.muted;
        this.activeCall.localStream.getAudioTracks().forEach(t => { t.enabled = !this.activeCall.muted; });
        const btn = document.getElementById('callMuteBtn');
        if (btn) {
            btn.classList.toggle('active', this.activeCall.muted);
            btn.title = this.activeCall.muted ? 'Unmute microphone' : 'Mute microphone';
        }
        const ac = this.activeCall;
        const mine = document.querySelector('#callGrid [data-tile="local"]');
        if (mine) mine.classList.toggle('muted', ac.muted);
        this._syncCallMini();
        this._broadcastCallSignal(ac.members.filter(pk => pk !== this.pubkey), { type: 'mute', callId: ac.callId, on: ac.muted });
    },

    async toggleCallVideo() {
        const ac = this.activeCall;
        if (!ac) return;
        if (!ac.localStream.getVideoTracks().length) {
            await this._upgradeCallToVideo();
            return;
        }
        ac.cameraOff = !ac.cameraOff;
        ac.localStream.getVideoTracks().forEach(t => { t.enabled = !ac.cameraOff; });
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'video', callId: ac.callId, on: !ac.cameraOff });
        this._updateCallVideoBtn();
        this._renderCallGrid();
    },

    async _getCameraTrack() {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
            });
            const track = stream.getVideoTracks()[0] || null;
            stream.getTracks().forEach(t => { if (t !== track) { try { t.stop(); } catch (e) { } } });
            return track;
        } catch (e) {
            this.displaySystemMessage(this.uiText('Could not access camera: {error}', { error: e.message || e.name || e }));
            return null;
        }
    },

    async _upgradeCallToVideo() {
        const ac = this.activeCall;
        if (!ac || ac.upgradingVideo) return;
        ac.upgradingVideo = true;
        let track;
        try { track = await this._getCameraTrack(); } finally { ac.upgradingVideo = false; }
        if (!track) return;
        if (this.activeCall !== ac) { try { track.stop(); } catch (e) { } return; }
        this._watchLocalTrack(ac, track);
        ac.localStream.addTrack(track);
        ac.kind = 'video';
        ac.cameraOff = false;
        ac.facingMode = 'user';
        ac.peers.forEach((entry, pk) => {
            if (entry.videoSender) {
                if (!ac.sharing) { try { entry.videoSender.replaceTrack(track); } catch (e) { } }
                return;
            }
            try {
                entry.videoSender = entry.pc.addTrack(track, ac.localStream);
                this._makeOffer(pk);
            } catch (e) { }
        });
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'video', callId: ac.callId, on: true });
        this._onCallKindChanged();
    },

    _onCallVideo(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId) return;
        if (!this._isCallParticipant(ac, sender)) return;
        const on = data.on === true;
        if (!ac.peerVideo) ac.peerVideo = new Map();
        ac.peerVideo.set(sender, on);
        const entry = ac.peers.get(sender);
        if (entry) entry.videoOn = on;
        if (on && ac.kind !== 'video') {
            ac.kind = 'video';
            this._onCallKindChanged();
            return;
        }
        this._renderCallGrid();
    },

    _onCallKindChanged() {
        this._refreshCallTitle();
        this._updateCallVideoBtn();
        this._updateCameraSwitchBtn();
        this._tuneCallSenders(this.activeCall);
        this._renderCallGrid();
    },

    _updateCallVideoBtn() {
        const btn = document.getElementById('callVideoBtn');
        const ac = this.activeCall;
        if (!btn || !ac) return;
        const hasCam = ac.localStream.getVideoTracks().length > 0;
        const off = !hasCam || ac.cameraOff;
        btn.classList.remove('nm-call-hidden');
        btn.classList.toggle('active', hasCam && ac.cameraOff);
        const label = off ? 'Turn on camera' : 'Turn off camera';
        btn.title = typeof this.uiText === 'function' ? this.uiText(label) : label;
        btn.setAttribute('aria-label', btn.title);
    },

    async switchCamera() {
        const ac = this.activeCall;
        if (!ac || ac.kind !== 'video' || ac.sharing || ac.switchingCamera) return;
        ac.switchingCamera = true;
        this._updateCallControls();
        const next = ac.facingMode === 'environment' ? 'user' : 'environment';
        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: next } }
            });
        } catch (e) {
            ac.switchingCamera = false;
            this._updateCallControls();
            this.displaySystemMessage(this.uiText('Could not switch camera: {error}', { error: e.message || e.name || e }));
            return;
        }
        if (!this.activeCall || this.activeCall !== ac) { stream.getTracks().forEach(t => t.stop()); return; }
        const newTrack = stream.getVideoTracks()[0];
        this._watchLocalTrack(ac, newTrack);
        if (!newTrack) { stream.getTracks().forEach(t => t.stop()); ac.switchingCamera = false; this._updateCallControls(); return; }
        newTrack.enabled = !ac.cameraOff;
        const oldTrack = ac.localStream.getVideoTracks()[0];
        if (oldTrack) { ac.localStream.removeTrack(oldTrack); try { oldTrack.stop(); } catch (e) { } }
        ac.localStream.addTrack(newTrack);
        if (!ac.sharing) {
            ac.peers.forEach(entry => { if (entry.videoSender) { try { entry.videoSender.replaceTrack(newTrack); } catch (e) { } } });
        }
        ac.facingMode = next;
        ac.switchingCamera = false;
        this._updateCallControls();
        this._renderCallGrid();
    },

    async _updateCameraSwitchBtn() {
        const btn = document.getElementById('callSwitchCamBtn');
        if (!btn) return;
        const ac = this.activeCall;
        let show = !!(ac && ac.kind === 'video');
        if (show && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
            try {
                const devices = await navigator.mediaDevices.enumerateDevices();
                show = devices.filter(d => d.kind === 'videoinput').length > 1;
            } catch (e) { }
        }
        if (!this.activeCall || this.activeCall !== ac) return;
        btn.classList.toggle('nm-call-hidden', !show);
    },

    _callSinkSupported() {
        return typeof HTMLMediaElement !== 'undefined' && !!HTMLMediaElement.prototype
            && typeof HTMLMediaElement.prototype.setSinkId === 'function';
    },

    async _callAudioOutputs() {
        if (!this._callSinkSupported()) return [];
        const md = navigator.mediaDevices;
        if (!md || typeof md.enumerateDevices !== 'function') return [];
        try {
            const devices = await md.enumerateDevices();
            return devices.filter(d => d.kind === 'audiooutput' && d.deviceId)
                .map(d => ({ deviceId: d.deviceId, label: d.label || '' }));
        } catch (e) {
            return [];
        }
    },

    async _updateCallOutputBtn() {
        const btn = document.getElementById('callOutputBtn');
        if (!btn) return;
        const ac = this.activeCall;
        const outs = ac ? await this._callAudioOutputs() : [];
        if (this.activeCall !== ac) return;
        btn.classList.toggle('nm-call-hidden', outs.length < 2);
        if (outs.length < 2) this._closeCallOutputMenu();
        if (ac && !this._callDeviceWatch && navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
            this._callDeviceWatch = () => { if (this.activeCall) this._updateCallOutputBtn(); };
            try { navigator.mediaDevices.addEventListener('devicechange', this._callDeviceWatch); } catch (e) { }
        }
    },

    _applyCallSink(video) {
        if (!video || !this._callSinkId || typeof video.setSinkId !== 'function') return Promise.resolve();
        return video.setSinkId(this._callSinkId).catch(() => { });
    },

    async selectCallAudioOutput(deviceId) {
        if (!deviceId || !this._callSinkSupported()) return;
        this._callSinkId = deviceId;
        const vids = Array.from(document.querySelectorAll('#callGrid .call-tile:not([data-tile="local"]) video'));
        await Promise.all(vids.map(v => this._applyCallSink(v)));
        this._closeCallOutputMenu();
    },

    async toggleCallOutputMenu() {
        const menu = document.getElementById('callOutputMenu');
        if (!menu) return;
        if (menu.classList.contains('active')) { this._closeCallOutputMenu(); return; }
        this._closeCallReactions();
        this._closePresenterMenu();
        const outs = await this._callAudioOutputs();
        const ui = (t) => (typeof this.uiText === 'function' ? this.uiText(t) : t);
        menu.innerHTML = '';
        const head = document.createElement('div');
        head.className = 'call-presenter-head';
        head.textContent = ui('Audio output');
        menu.appendChild(head);
        const current = this._callSinkId || 'default';
        outs.forEach((o, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'call-output-option' + (o.deviceId === current ? ' selected' : '');
            b.dataset.action = 'selectCallOutput';
            b.dataset.deviceId = o.deviceId;
            b.textContent = o.label || ui('Speaker') + ' ' + (i + 1);
            menu.appendChild(b);
        });
        menu.classList.add('active');
    },

    _closeCallOutputMenu() {
        const menu = document.getElementById('callOutputMenu');
        if (menu) menu.classList.remove('active');
    },

    _callTitleHtml(opts) {
        if (!this.activeCall) return '';
        const fetch = !(opts && opts.noFetch);
        const kind = this.activeCall.kind === 'video' ? 'Video call' : 'Audio call';
        const prefix = `<span class="call-title-kind">${kind} ·</span>`;
        if (this.activeCall.isGroup) {
            const g = this.activeCall.groupId && this.groupConversations.get(this.activeCall.groupId);
            const name = g ? (typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || 'Group')) : 'Group call';
            const others = (g && Array.isArray(g.members)) ? g.members.filter(pk => pk !== this.pubkey) : [];
            const avatars = others.slice(0, 4).map(pk => (this._callMask(pk)
                ? `<img src="${this.escapeHtml(this._maskedAvatar(pk))}" class="avatar-message group-header-avatar" alt="" decoding="async" loading="lazy">`
                : `<img src="${this.escapeHtml(this.getAvatarUrl(pk))}" class="avatar-message group-header-avatar" data-avatar-pubkey="${this._safePubkey(pk)}" alt="" decoding="async" loading="lazy">`)
            ).join('');
            const groupSvg = `<svg class="group-chat-icon group-header-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
            const fetchable = others.slice(0, 4).filter(pk => !(this.blockedUsers && this.blockedUsers.has(pk)));
            if (fetch && fetchable.length && typeof this.ensureListProfiles === 'function') this.ensureListProfiles(null, fetchable, () => this._refreshCallTitle({ noFetch: true }));
            return `${prefix}<span class="group-header-row call-title-id"><span class="group-header-icon">${groupSvg}</span>${avatars}<span class="group-name-text ${others.length ? 'nm-grp-ml8' : ''}">${this.escapeHtml(name)}</span></span>`;
        }
        const peer = this.activeCall.members.find(pk => pk !== this.pubkey);
        if (fetch && peer && typeof this.ensureListProfiles === 'function') this.ensureListProfiles(null, [peer], () => this._refreshCallTitle({ noFetch: true }));
        const avatar = `<img src="${this.escapeHtml(this.getAvatarUrl(peer))}" class="avatar-message call-title-avatar${this._callMask(peer) ? '' : (typeof this._ringPeek === 'function' ? this._ringPeek(peer) : '')}" data-avatar-pubkey="${this._safePubkey(peer)}" alt="" decoding="async" loading="lazy">`;
        return `${prefix}<span class="call-title-id">${avatar}<span class="call-title-nym ${typeof this._nickTint === 'function' ? this._nickTint(peer) : ''}">${this._callNymHtml(peer)}</span></span>`;
    },

    _refreshCallTitle(opts) {
        const title = document.getElementById('callTitle');
        if (title && this.activeCall) title.innerHTML = this._callTitleHtml(opts);
    },

    _showCallOverlay() {
        const ov = document.getElementById('callOverlay');
        if (!ov || !this.activeCall) return;
        ov.classList.remove('minimized');
        ov.classList.add('active');
        this._syncCallMini();
        const title = document.getElementById('callTitle');
        if (title) title.innerHTML = this._callTitleHtml();
        this._updateCallVideoBtn();
        const muteBtn = document.getElementById('callMuteBtn');
        if (muteBtn) { muteBtn.classList.remove('active'); muteBtn.title = 'Mute microphone'; }
        const chatMsgs = document.getElementById('callChatMessages');
        if (chatMsgs) chatMsgs.innerHTML = '';
        const chatInput = document.getElementById('callChatInput');
        if (chatInput) chatInput.value = '';
        this._renderCallChatTyping();
        this._hideCallMentionAutocomplete();
        this._setupCallChatInteractions();
        ['callChatPanel', 'callReactionsBar', 'callPresenterMenu'].forEach(id => {
            const el = document.getElementById(id); if (el) el.classList.remove('active');
        });
        this._updateCallControls();
        this._updateCameraSwitchBtn();
        this._updateCallOutputBtn();
        this._watchCallNetwork(true);
        this._renderCallGrid();
    },

    minimizeCall() {
        const ov = document.getElementById('callOverlay');
        if (!ov || !this.activeCall || !ov.classList.contains('active')) return;
        ['callChatPanel', 'callReactionsBar', 'callPresenterMenu', 'callOutputMenu'].forEach(id => {
            const el = document.getElementById(id); if (el) el.classList.remove('active');
        });
        this._hideCallMentionAutocomplete();
        ov.classList.remove('active');
        ov.classList.add('minimized');
        this._syncCallMini();
    },

    restoreCall() {
        const ov = document.getElementById('callOverlay');
        if (!ov || !this.activeCall || (ov.classList.contains('active') && !ov.classList.contains('minimized'))) return;
        ov.classList.remove('minimized');
        ov.classList.add('active');
        this._syncCallMini();
        this._renderCallGrid();
    },

    _syncCallMini() {
        const bar = document.getElementById('callMini');
        if (!bar) return;
        const ov = document.getElementById('callOverlay');
        const on = !!(this.activeCall && ov && ov.classList.contains('minimized'));
        bar.classList.toggle('active', on);
        if (!on) return;
        const ac = this.activeCall;
        const who = document.getElementById('callMiniWho');
        if (who) who.innerHTML = this._callTitleHtml().replace(/^<span class="call-title-kind">.*?<\/span>/, '');
        const status = document.getElementById('callStatus');
        const time = document.getElementById('callMiniStatus');
        if (time && status) time.textContent = status.textContent;
        const mute = document.getElementById('callMiniMute');
        if (mute) {
            mute.classList.toggle('active', !!ac.muted);
            mute.setAttribute('aria-label', ac.muted ? 'Unmute microphone' : 'Mute microphone');
        }
        const unread = document.getElementById('callMiniUnread');
        if (unread) {
            unread.textContent = ac.chatUnread > 9 ? '9+' : String(ac.chatUnread || '');
            unread.classList.toggle('nm-call-hidden', !ac.chatUnread);
        }
    },

    _hideCallOverlay() {
        const ov = document.getElementById('callOverlay');
        if (ov) ov.classList.remove('active', 'minimized');
        this._syncCallMini();
        this._hideCallMentionAutocomplete();
        const grid = document.getElementById('callGrid');
        if (grid) grid.innerHTML = '';
        ['callChatPanel', 'callReactionsBar', 'callPresenterMenu', 'callOutputMenu'].forEach(id => {
            const el = document.getElementById(id); if (el) el.classList.remove('active');
        });
        if (this._callDeviceWatch && navigator.mediaDevices && typeof navigator.mediaDevices.removeEventListener === 'function') {
            try { navigator.mediaDevices.removeEventListener('devicechange', this._callDeviceWatch); } catch (e) { }
        }
        this._callDeviceWatch = null;
        const fly = document.getElementById('callReactionsFly');
        if (fly) fly.innerHTML = '';
    },

    _renderCallGrid() {
        const grid = document.getElementById('callGrid');
        if (!grid || !this.activeCall) return;

        const isBlocked = (pk) => !!(this.blockedUsers && this.blockedUsers.has(pk));

        const desired = new Set(['local']);
        this.activeCall.peers.forEach((_e, pk) => { if (!isBlocked(pk)) desired.add('pk-' + this._safePubkey(pk)); });
        Array.from(grid.children).forEach(ch => { if (!desired.has(ch.dataset.tile)) grid.removeChild(ch); });

        const localStream = this.activeCall.sharing && this.activeCall.screenStream ? this.activeCall.screenStream : this.activeCall.localStream;
        this._ensureTile('local', 'You', localStream, true, this.pubkey, this.activeCall.sharing);
        this.activeCall.peers.forEach((entry, pk) => {
            if (isBlocked(pk)) return;
            this._ensureTile('pk-' + this._safePubkey(pk), entry.nym, entry.stream, false, pk, this.activeCall.sharingPeers.has(pk));
        });

        this.activeCall.peers.forEach((entry, pk) => this._markCallTile(pk, entry));
        this._syncCallScreen();
        const tiles = Array.from(grid.children);
        grid.dataset.count = String(tiles.length);
        const mine = tiles.find((t) => t.dataset.tile === 'local');
        if (mine) mine.classList.toggle('muted', !!this.activeCall.muted);
        const showing = tiles.some((t) => t.classList.contains('presenting') && !t.classList.contains('no-video'));
        grid.classList.toggle('showing', showing);
        grid.classList.toggle('duo', !showing && !this.activeCall.isGroup && this.activeCall.kind === 'video' && tiles.length === 2);
    },

    _ensureTile(id, label, stream, isLocal, pubkey, sharing) {
        const grid = document.getElementById('callGrid');
        if (!grid) return;
        let tile = grid.querySelector(`[data-tile="${id}"]`);
        if (!tile) {
            tile = document.createElement('div');
            tile.className = 'call-tile';
            tile.dataset.tile = id;
            const video = document.createElement('video');
            video.autoplay = true;
            video.playsInline = true;
            const turned = () => tile.classList.toggle('portrait', video.videoHeight > video.videoWidth);
            video.addEventListener('loadedmetadata', turned);
            video.addEventListener('resize', turned);
            if (isLocal) video.muted = true;
            else this._applyCallSink(video);
            const av = document.createElement('img');
            av.className = 'call-tile-avatar';
            av.alt = '';
            const name = document.createElement('div');
            name.className = 'call-tile-name';
            const badge = document.createElement('div');
            badge.className = 'call-tile-badge';
            badge.textContent = 'Presenting';
            const mic = document.createElement('div');
            mic.className = 'call-tile-mic';
            mic.title = 'Microphone off';
            mic.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.9-.7"/><path d="M19 10v1a7 7 0 0 1-.9 3.4M5 10v1a7 7 0 0 0 11 5.7M12 18v4"/></svg>';
            const lost = document.createElement('div');
            lost.className = 'call-tile-lost';
            lost.textContent = 'Reconnecting…';
            tile.appendChild(video);
            tile.appendChild(av);
            tile.appendChild(name);
            tile.appendChild(badge);
            tile.appendChild(mic);
            tile.appendChild(lost);
            grid.appendChild(tile);
        }
        const video = tile.querySelector('video');
        if (video.srcObject !== stream) video.srcObject = stream || null;
        const mask = !isLocal && pubkey && typeof this._personMask === 'function' ? this._personMask(pubkey) : '';
        const av = tile.querySelector('.call-tile-avatar');
        if (mask) {
            delete av.dataset.avatarPubkey;
            av.src = typeof this._maskedAvatar === 'function' ? this._maskedAvatar(pubkey) : '';
            if (typeof this._setRingClass === 'function') this._setRingClass(av, '');
        } else {
            if (pubkey) av.dataset.avatarPubkey = this._safePubkey(pubkey);
            av.src = this.getAvatarUrl(pubkey);
            if (typeof this._setRingClass === 'function') this._setRingClass(av, isLocal || !pubkey ? '' : this._ringPeek(pubkey));
        }
        const nameEl = tile.querySelector('.call-tile-name');
        nameEl.innerHTML = isLocal ? 'You' : (mask ? this.escapeHtml(mask) : this._callNymHtml(pubkey));
        if (mask) {
            nameEl.classList.remove('call-clickable-nym');
            delete nameEl.dataset.action;
            delete nameEl.dataset.pubkey;
        } else if (!isLocal && pubkey) {
            nameEl.classList.add('call-clickable-nym');
            nameEl.dataset.action = 'callNickMenu';
            nameEl.dataset.pubkey = pubkey;
            if (typeof this.ensureListProfiles === 'function') {
                this.ensureListProfiles(null, [pubkey], () => {
                    const el = document.querySelector(`[data-tile="${id}"] .call-tile-name`);
                    if (el) el.innerHTML = this._callNymHtml(pubkey);
                });
            }
        }
        tile.classList.toggle('presenting', !!sharing);

        const peerEntry = !isLocal && pubkey ? this.activeCall.peers.get(pubkey) : null;
        const peerOff = !!(peerEntry && peerEntry.videoOn === false);
        const hasVideo = stream && stream.getVideoTracks().length > 0
            && (sharing || (this.activeCall.kind === 'video' && !(isLocal && this.activeCall.cameraOff) && !peerOff));
        tile.classList.toggle('no-video', !hasVideo);
    },

    _showIncomingCallUI() {
        const inc = this.incomingCall;
        if (!inc) return;
        const name = document.getElementById('incomingCallName');
        if (name) {
            if (inc.from) name.innerHTML = this._callNymHtml(inc.from);
            else name.textContent = inc.nym || 'Someone';
        }
        const sub = document.getElementById('incomingCallSub');
        if (sub) sub.textContent = `Incoming ${inc.kind === 'video' ? 'video' : 'audio'} call${inc.isGroup ? ' (group)' : ''}`;
        const av = document.getElementById('incomingCallAvatar');
        if (av) {
            if (inc.from) av.dataset.avatarPubkey = this._safePubkey(inc.from);
            av.src = this.getAvatarUrl(inc.from);
        }
        if (inc.from && typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(null, [inc.from], () => {
                const nameEl = document.getElementById('incomingCallName');
                if (nameEl && this.incomingCall && this.incomingCall.from === inc.from) {
                    nameEl.innerHTML = this._callNymHtml(inc.from);
                }
            });
        }
        const modal = document.getElementById('incomingCallModal');
        if (modal) modal.classList.add('active');
        if (typeof this._chCallStateChanged === 'function') this._chCallStateChanged();
    },

    _hideIncomingCallUI() {
        const modal = document.getElementById('incomingCallModal');
        if (modal) modal.classList.remove('active');
        if (typeof this._chCallStateChanged === 'function') this._chCallStateChanged();
    },

    _startRingtone() {
        try {
            this._ringCtx = new (window.AudioContext || window.webkitAudioContext)();
            const ctx = this._ringCtx;
            const playBeep = () => {
                if (!this._ringCtx) return;
                const o = ctx.createOscillator();
                const g = ctx.createGain();
                o.connect(g);
                g.connect(ctx.destination);
                o.frequency.value = 480;
                g.gain.value = 0.07;
                o.start();
                o.stop(ctx.currentTime + 0.4);
            };
            playBeep();
            this._ringInterval = setInterval(playBeep, 2000);
        } catch (e) { }
    },

    _stopRingtone() {
        if (this._ringInterval) { clearInterval(this._ringInterval); this._ringInterval = null; }
        if (this._ringCtx) { try { this._ringCtx.close(); } catch (e) { } this._ringCtx = null; }
    },

    _RINGBACK: Object.freeze({ tones: [440, 480], onMs: 2000, periodMs: 6000, gain: 0.05 }),

    _startRingback() {
        this._stopRingback();
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            const ctx = new AC();
            this._ringbackCtx = ctx;
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume().catch(() => { });
            const R = this._RINGBACK;
            const burst = () => {
                if (this._ringbackCtx !== ctx) return;
                const t = ctx.currentTime;
                const on = R.onMs / 1000;
                const g = ctx.createGain();
                g.gain.setValueAtTime(0, t);
                g.gain.linearRampToValueAtTime(R.gain, t + 0.03);
                g.gain.setValueAtTime(R.gain, t + on - 0.03);
                g.gain.linearRampToValueAtTime(0, t + on);
                g.connect(ctx.destination);
                for (const f of R.tones) {
                    const o = ctx.createOscillator();
                    o.frequency.value = f;
                    o.connect(g);
                    o.start(t);
                    o.stop(t + on);
                }
            };
            burst();
            this._ringbackInterval = setInterval(burst, R.periodMs);
        } catch (e) { }
    },

    _stopRingback() {
        if (this._ringbackInterval) { clearInterval(this._ringbackInterval); this._ringbackInterval = null; }
        if (this._ringbackCtx) { try { this._ringbackCtx.close(); } catch (e) { } this._ringbackCtx = null; }
    },

    _startCallTimer() {
        if (!this.activeCall) return;
        this.activeCall.startedAt = Date.now();
        if (this.activeCall.timerInterval) clearInterval(this.activeCall.timerInterval);
        this.activeCall.timerInterval = setInterval(() => this._setCallStatus(this._callTimerText()), 1000);
        this._setCallStatus(this._callTimerText());
    },

    _callTimerText() {
        if (!this.activeCall || !this.activeCall.startedAt) return 'Connecting…';
        const s = Math.floor((Date.now() - this.activeCall.startedAt) / 1000);
        const m = Math.floor(s / 60);
        const time = `${m}:${String(s % 60).padStart(2, '0')}`;
        const live = Array.from(this.activeCall.peers.values());
        if (live.length && live.every(e => e.lost)) return 'Reconnecting…';
        if (!this.activeCall.isGroup && live.some(e => e.weak)) return this.uiText('{time} · weak connection', { time });
        return time;
    },

    _setCallStatus(t) {
        const el = document.getElementById('callStatus');
        if (el) el.textContent = t;
        const mini = document.getElementById('callMiniStatus');
        if (mini) mini.textContent = t;
    },

    _initCallExtras(ac) {
        ac.sharing = false;
        ac.screenStream = null;
        ac.sharingPeers = new Set();
        ac.shareRestricted = false;
        ac.presenter = null;
        ac.chatLog = [];
        ac.chatUnread = 0;
        ac.chatReactions = {};
        ac.chatTypers = new Map();
        ac.chatReaders = new Map();
        ac.sentChatReads = new Set();
        ac.presentRequests = new Set();
    },

    _isCallMod() {
        const ac = this.activeCall;
        return !!(ac && ac.isGroup && this._canModerate(ac.groupId, this.pubkey));
    },

    canShareScreen() {
        const ac = this.activeCall;
        if (!ac) return false;
        if (!ac.isGroup) return true;
        if (this._canModerate(ac.groupId, this.pubkey)) return true;
        if (!ac.shareRestricted) return true;
        return ac.presenter === this.pubkey;
    },

    async toggleScreenShare() {
        const ac = this.activeCall;
        if (!ac) return;
        if (ac.sharing) { this._stopScreenShare(); return; }
        if (!this.canShareScreen()) { this.requestToPresent(); return; }
        await this._startScreenShare();
    },

    async _startScreenShare() {
        const ac = this.activeCall;
        if (!ac || ac.sharing) return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
            this.displaySystemMessage('Screen sharing is not supported on this device');
            return;
        }
        let stream;
        try {
            stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        } catch (e) { return; }
        if (!this.activeCall || this.activeCall !== ac) { stream.getTracks().forEach(t => t.stop()); return; }
        const track = stream.getVideoTracks()[0];
        if (!track) { stream.getTracks().forEach(t => t.stop()); return; }
        ac.screenStream = stream;
        ac.sharing = true;
        ac.peers.forEach((entry, pk) => {
            if (entry.videoSender) {
                try { entry.videoSender.replaceTrack(track); } catch (e) { }
            } else {
                try {
                    entry.videoSender = entry.pc.addTrack(track, stream);
                    this._makeOffer(pk);
                } catch (e) { }
            }
        });
        track.addEventListener('ended', () => this._stopScreenShare());
        try { track.contentHint = 'detail'; } catch (e) { }
        this._tuneCallSenders(ac);
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'share', callId: ac.callId, on: true });
        this._updateCallControls();
        this._renderCallGrid();
    },

    _stopScreenShare() {
        const ac = this.activeCall;
        if (!ac || !ac.sharing) return;
        const cam = ac.localStream ? (ac.localStream.getVideoTracks()[0] || null) : null;
        ac.peers.forEach(entry => { if (entry.videoSender) { try { entry.videoSender.replaceTrack(cam); } catch (e) { } } });
        if (ac.screenStream) ac.screenStream.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
        ac.screenStream = null;
        ac.sharing = false;
        this._tuneCallSenders(ac);
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'share', callId: ac.callId, on: false });
        this._updateCallControls();
        this._renderCallGrid();
    },

    _onCallShare(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !this._isCallParticipant(ac, sender)) return;
        if (data.on) ac.sharingPeers.add(sender); else ac.sharingPeers.delete(sender);
        this._renderCallGrid();
    },

    requestToPresent() {
        const ac = this.activeCall;
        if (!ac || !ac.isGroup) return;
        const mods = ac.members.filter(pk => pk !== this.pubkey && this._canModerate(ac.groupId, pk));
        if (!mods.length) { this.displaySystemMessage('No moderator available to grant presenting'); return; }
        this._broadcastCallSignal(mods, { type: 'present-request', callId: ac.callId });
        this.displaySystemMessage('Requested to present');
    },

    _onPresentRequest(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !this._isCallMod() || !this._isCallParticipant(ac, sender)) return;
        ac.presentRequests.add(sender);
        const mask = this._callMask(sender, data.nym);
        this.displaySystemMessage(this.uiText('{name} requested to present', { name: mask ? this.nymIsolated(mask) : this.nymIsolatedLabel(data.nym ? this.parseNymFromDisplay(data.nym) : this._nymForPubkey(sender), sender) }));
        this._renderPresenterMenu();
        this._updateCallControls();
    },

    _broadcastPresentState() {
        const ac = this.activeCall;
        if (!ac) return;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'present-state', callId: ac.callId, restricted: !!ac.shareRestricted, presenter: ac.presenter || null });
    },

    _onPresentState(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !ac.isGroup) return;
        if (!this._canModerate(ac.groupId, sender)) return;
        const wasPresenter = ac.presenter === this.pubkey;
        ac.shareRestricted = !!data.restricted;
        ac.presenter = data.presenter || null;
        this._enforceShareRestriction();
        if (!wasPresenter && ac.presenter === this.pubkey) this.displaySystemMessage('You can now share your screen');
        this._updateCallControls();
        this._renderPresenterMenu();
    },

    setScreenShareRestricted(on) {
        const ac = this.activeCall;
        if (!ac || !this._isCallMod()) return;
        ac.shareRestricted = !!on;
        this._broadcastPresentState();
        this._enforceShareRestriction();
        this._renderPresenterMenu();
        this._updateCallControls();
    },

    toggleScreenShareRestricted() {
        const ac = this.activeCall;
        if (!ac) return;
        this.setScreenShareRestricted(!ac.shareRestricted);
    },

    assignPresenter(pubkey) {
        const ac = this.activeCall;
        if (!ac || !this._isCallMod()) return;
        ac.presenter = pubkey || null;
        if (pubkey) ac.presentRequests.delete(pubkey);
        this._broadcastPresentState();
        this._renderPresenterMenu();
        this._updateCallControls();
    },

    _enforceShareRestriction() {
        const ac = this.activeCall;
        if (ac && ac.sharing && !this.canShareScreen()) this._stopScreenShare();
    },

    _callReactionDefaults() { return ['👍', '❤️', '😂', '😮', '👏', '🎉', '🙌', '🔥']; },

    _callReactionBarEmojis() {
        const out = [];
        const seen = new Set();
        const known = (e) => {
            if (typeof e !== 'string') return false;
            const m = e.match(/^:([a-zA-Z0-9_]+):$/);
            return !m || (this.customEmojis && this.customEmojis.has(m[1]) && !this.isCustomEmojiBlocked(m[1]));
        };
        const add = (e) => { if (e && known(e) && !seen.has(e)) { seen.add(e); out.push(e); } };
        (Array.isArray(this.recentEmojis) ? this.recentEmojis : []).forEach(add);
        this._callReactionDefaults().forEach(add);
        return out.slice(0, 8);
    },

    _renderCallReactionsBar() {
        const bar = document.getElementById('callReactionsBar');
        if (!bar) return;
        bar.innerHTML = '';
        this._callReactionBarEmojis().forEach(em => {
            const b = document.createElement('button');
            b.className = 'call-react-btn';
            b.type = 'button';
            b.dataset.action = 'sendCallReaction';
            b.dataset.emoji = em;
            b.innerHTML = this.renderReactionEmoji(em);
            bar.appendChild(b);
        });
        const more = document.createElement('button');
        more.className = 'call-react-btn call-react-more';
        more.type = 'button';
        more.dataset.action = 'openCallReactionPicker';
        more.title = 'More emoji';
        more.textContent = '＋';
        bar.appendChild(more);
    },

    openCallReactionPicker() {
        const btn = document.getElementById('callReactBtn');
        if (!btn || typeof this.showEnhancedReactionPicker !== 'function') return;
        this._closeCallReactions();
        this.showEnhancedReactionPicker(null, btn, (emoji) => this.sendCallReaction(emoji));
    },

    sendCallReaction(emoji) {
        const ac = this.activeCall;
        if (!ac || !emoji) return;
        if (typeof this.addToRecentEmojis === 'function') this.addToRecentEmojis(emoji);
        const tags = typeof this.customEmojiTagsForContent === 'function' ? this.customEmojiTagsForContent(emoji) : [];
        const payload = { type: 'reaction', callId: ac.callId, emoji };
        if (tags.length) payload.emojiTags = tags;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, payload);
        this._showFlyReaction(emoji, 'You');
        this._closeCallReactions();
    },

    _onCallReaction(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !this.isValidReactionEmoji(data.emoji)) return;
        if (!this._isCallParticipant(ac, sender)) return;
        if (this._callerHidden(sender)) return;
        if (data.emojiTags && typeof this.ingestEmojiTags === 'function') this.ingestEmojiTags(data.emojiTags);
        this._showFlyReaction(String(data.emoji), null, sender);
    },

    _showFlyReaction(emoji, who, pubkey) {
        const layer = document.getElementById('callReactionsFly');
        if (!layer) return;
        const el = document.createElement('div');
        el.className = 'call-react-fly-item';
        el.style.left = (8 + Math.random() * 74) + '%';
        const e = document.createElement('span');
        e.className = 'call-react-emoji';
        e.innerHTML = this.renderReactionEmoji(String(emoji).slice(0, 64));
        const w = document.createElement('span');
        w.className = 'call-react-who';
        if (pubkey && pubkey !== this.pubkey) w.innerHTML = this._callNymHtml(pubkey);
        else w.textContent = who || '';
        el.appendChild(e);
        el.appendChild(w);
        layer.appendChild(el);
        setTimeout(() => { try { layer.removeChild(el); } catch (_) { } }, 3200);
    },

    sendCallChat() {
        const ac = this.activeCall;
        const input = document.getElementById('callChatInput');
        if (!ac || !input) return;
        if (this._callMentionActive()) { this._selectCallMention(); return; }
        const text = input.value.trim();
        if (!text) return;
        input.value = '';
        this._hideCallMentionAutocomplete();
        this._sendCallTypingStop();
        const mid = this._genCallId();
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'chat', callId: ac.callId, text: text.slice(0, 2000), mid });
        this._appendCallChat(this.pubkey, text, true, mid);
    },

    handleCallChatKeydown(e) {
        if (!e) return;
        if (this._callMentionActive()) {
            if (e.key === 'ArrowDown') { e.preventDefault(); this._navigateCallMention(1); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); this._navigateCallMention(-1); return; }
            if (e.key === 'Escape') { e.preventDefault(); this._hideCallMentionAutocomplete(); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this._selectCallMention(); return; }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.sendCallChat();
        }
    },

    _onCallChat(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !data.text) return;
        if (!this._isCallParticipant(ac, sender)) return;
        if (this.blockedUsers && this.blockedUsers.has(sender)) return;
        const chatText = String(data.text).slice(0, 2000);
        this._clearCallChatTyping(sender);
        this._appendCallChat(sender, chatText, false, data.mid);
        if (this._callChatHidden(sender, chatText)) return;
        const panel = document.getElementById('callChatPanel');
        if (!panel || !panel.classList.contains('active')) {
            ac.chatUnread = (ac.chatUnread || 0) + 1;
            this._updateCallControls();
        } else {
            this._sendCallChatRead(sender, data.mid);
        }
    },

    _sendCallTypingSignal() {
        const ac = this.activeCall;
        if (!ac) return;
        if (!this.isTypingIndicatorAllowedFor(ac.isGroup ? 'group' : 'pm')) return;
        const now = Date.now();
        if (now - (this._callTypingThrottle || 0) < 3000) {
            this._armCallTypingStop();
            return;
        }
        this._callTypingThrottle = now;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'chat-typing', callId: ac.callId, status: 'start' });
        this._armCallTypingStop();
    },

    _armCallTypingStop() {
        if (this._callTypingStopTimer) clearTimeout(this._callTypingStopTimer);
        this._callTypingStopTimer = setTimeout(() => this._sendCallTypingStop(), 4000);
    },

    _sendCallTypingStop() {
        if (this._callTypingStopTimer) { clearTimeout(this._callTypingStopTimer); this._callTypingStopTimer = null; }
        this._callTypingThrottle = 0;
        const ac = this.activeCall;
        if (!ac) return;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'chat-typing', callId: ac.callId, status: 'stop' });
    },

    _onCallChatTyping(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !sender || sender === this.pubkey) return;
        if (!this._isCallParticipant(ac, sender)) return;
        if (!this.isTypingIndicatorAllowedFor(ac.isGroup ? 'group' : 'pm')) return;
        if (this.blockedUsers && this.blockedUsers.has(sender)) return;
        if (!ac.chatTypers) ac.chatTypers = new Map();
        if (data.status !== 'stop' && this._callerHidden(sender)) return;
        if (data.status === 'stop') {
            const entry = ac.chatTypers.get(sender);
            if (entry && entry.timeout) clearTimeout(entry.timeout);
            ac.chatTypers.delete(sender);
        } else {
            const existing = ac.chatTypers.get(sender);
            if (existing && existing.timeout) clearTimeout(existing.timeout);
            const timeout = setTimeout(() => {
                if (ac.chatTypers) ac.chatTypers.delete(sender);
                this._renderCallChatTyping();
            }, 5000);
            ac.chatTypers.set(sender, { timeout });
        }
        this._renderCallChatTyping();
    },

    _renderCallChatTyping() {
        const el = document.getElementById('callChatTyping');
        const ac = this.activeCall;
        if (!el) return;
        const typers = ac && ac.chatTypers ? Array.from(ac.chatTypers.keys()).filter((pk) => !this._callerHidden(pk)) : [];
        if (!typers.length) {
            el.classList.remove('active');
            el.innerHTML = '';
            return;
        }
        const fmt = (pk) => this._callNymHtml(pk);
        let html;
        if (typers.length === 1) html = `${fmt(typers[0])} is typing`;
        else if (typers.length === 2) html = `${fmt(typers[0])} and ${fmt(typers[1])} are typing`;
        else html = `${typers.length} people are typing`;
        el.innerHTML = html;
        el.classList.add('active');
    },

    _clearCallChatTyping(pubkey) {
        const ac = this.activeCall;
        if (!ac || !ac.chatTypers) return;
        const entry = ac.chatTypers.get(pubkey);
        if (entry && entry.timeout) clearTimeout(entry.timeout);
        ac.chatTypers.delete(pubkey);
        this._renderCallChatTyping();
    },

    // Broadcast to all members so the sender records us as a reader; non-senders ignore unknown mids.
    _sendCallChatRead(senderPubkey, mid) {
        const ac = this.activeCall;
        if (!ac || !mid || !senderPubkey || senderPubkey === this.pubkey) return;
        if (!this.isReadReceiptAllowedFor(ac.isGroup ? 'group' : 'pm')) return;
        if (!ac.sentChatReads) ac.sentChatReads = new Set();
        if (ac.sentChatReads.has(mid)) return;
        ac.sentChatReads.add(mid);
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, { type: 'chat-read', callId: ac.callId, mid });
    },

    _flushCallChatReads() {
        const ac = this.activeCall;
        if (!ac || !Array.isArray(ac.chatLog)) return;
        for (const m of ac.chatLog) {
            if (m.isSelf || !m.pubkey || !m.mid || this._callChatHidden(m.pubkey, m.text)) continue;
            this._sendCallChatRead(m.pubkey, m.mid);
        }
    },

    _onCallChatRead(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !data.mid || !sender || sender === this.pubkey) return;
        if (!this._isCallParticipant(ac, sender)) return;
        const mine = ac.chatLog.find(m => m.mid === data.mid && m.isSelf);
        if (!mine) return;
        if (!ac.chatReaders) ac.chatReaders = new Map();
        if (!ac.chatReaders.has(data.mid)) ac.chatReaders.set(data.mid, new Map());
        ac.chatReaders.get(data.mid).set(sender, this._nymForPubkey(sender));
        this._renderCallChatReceipt(data.mid);
    },

    _renderCallChatReceipt(mid) {
        const ac = this.activeCall;
        if (!ac) return;
        const row = this._callChatRow(mid);
        if (!row) return;
        const el = row.querySelector('.call-chat-receipt, .call-chat-readers');
        if (!el) return;
        const readers = ac.chatReaders && ac.chatReaders.get(mid);
        if (ac.isGroup) {
            const has = this._syncReaderAvatars(el, readers);
            if (has && !el._readerLongPressBound) {
                this._bindCallReaderLongPress(el, mid);
                el._readerLongPressBound = true;
            }
        } else {
            const read = !!(readers && readers.size > 0);
            el.className = 'call-chat-receipt delivery-status ' + (read ? 'read' : 'sent');
            el.title = read ? 'Read' : 'Sent';
            el.innerHTML = this.deliveryTicksHtml(read ? 'read' : 'sent');
        }
    },

    _bindCallReaderLongPress(el, mid) {
        let timer = null;
        const start = (e) => {
            if (e.type === 'mousedown' && e.button !== 0) return;
            e.stopPropagation();
            timer = setTimeout(() => {
                timer = null;
                window.nymHaptic && window.nymHaptic('selection');
                const ac = this.activeCall;
                const readers = ac && ac.chatReaders && ac.chatReaders.get(mid);
                if (readers && readers.size) {
                    this._showReadersModalFromMap(readers, el);
                    if (this.readersModal) this.readersModal.style.zIndex = '10060';
                }
            }, 500);
        };
        const cancel = (e) => { if (e) e.stopPropagation(); if (timer) { clearTimeout(timer); timer = null; } };
        el.addEventListener('mousedown', start);
        el.addEventListener('touchstart', start, { passive: false });
        el.addEventListener('mouseup', cancel);
        el.addEventListener('mouseleave', cancel);
        el.addEventListener('touchend', cancel);
        el.addEventListener('touchcancel', cancel);
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); cancel(e); });
        el.style.cursor = 'pointer';
    },

    _appendCallChat(pubkey, text, isSelf, mid) {
        const ac = this.activeCall;
        mid = mid || this._genCallId();
        if (ac) ac.chatLog.push({ pubkey, text, isSelf, mid });
        const list = document.getElementById('callChatMessages');
        if (!list) return;
        const row = document.createElement('div');
        row.className = 'call-chat-msg' + (isSelf ? ' self' : '');
        row.dataset.mid = mid;
        if (pubkey) row.dataset.pk = pubkey;
        const shop = pubkey && typeof this.getUserShopItems === 'function' ? this.getUserShopItems(pubkey) : null;
        if (shop) {
            if (shop.style) { row.classList.add(shop.style); }
            if (shop.supporter) row.classList.add('supporter-style');
            if (Array.isArray(shop.cosmetics) && shop.cosmetics.includes('cosmetic-aura-gold')) row.classList.add('cosmetic-aura-gold');
        }
        const n = document.createElement('span');
        n.className = `call-chat-from ${isSelf || typeof this._nickTint !== 'function' ? '' : this._nickTint(pubkey)}`.trim();
        n.innerHTML = this._callNymHtml(pubkey, { self: isSelf });
        if (!isSelf && pubkey) {
            n.classList.add('call-clickable-nym');
            n.dataset.action = 'callNickMenu';
            n.dataset.pubkey = pubkey;
        }
        const t = document.createElement('span');
        t.className = 'call-chat-text';
        t.innerHTML = this._formatCallChatText(text);
        const reacts = document.createElement('div');
        reacts.className = 'call-chat-reactions';
        const reactBtn = document.createElement('button');
        reactBtn.className = 'call-chat-react-btn';
        reactBtn.type = 'button';
        reactBtn.title = 'React';
        reactBtn.dataset.action = 'callChatReact';
        reactBtn.dataset.mid = mid;
        reactBtn.textContent = '＋';
        row.appendChild(n);
        row.appendChild(t);
        row.appendChild(reacts);
        row.appendChild(reactBtn);
        if (isSelf) {
            const receipt = document.createElement('span');
            receipt.className = ac && ac.isGroup ? 'call-chat-readers' : 'call-chat-receipt delivery-status sent';
            receipt.dataset.mid = mid;
            if (!(ac && ac.isGroup)) { receipt.title = 'Sent'; receipt.innerHTML = this.deliveryTicksHtml('sent'); }
            row.appendChild(receipt);
        }
        if (pubkey && this.blockedUsers && this.blockedUsers.has(pubkey)) {
            row.classList.add('call-chat-blocked-hidden');
        }
        if (!isSelf && this._callChatHidden(pubkey, text)) row.classList.add('call-chat-filter-hidden');
        list.appendChild(row);
        list.scrollTop = list.scrollHeight;
    },

    // Match on the raw text and escape segments individually so the regex can't split an HTML entity.
    _formatCallChatText(text) {
        const raw = String(text == null ? '' : text);
        let out = '';
        let last = 0;
        for (const m of window.NymNickParse.mentions(raw)) {
            out += this.escapeHtml(raw.slice(last, m.start));
            out += `<span class="nm-mention">@${window.NymSuffix.sqHtml(m.name, m.suffix || '')}</span>`;
            last = m.end;
        }
        out += this.escapeHtml(raw.slice(last));
        return out;
    },

    _callChatRow(mid) {
        const list = document.getElementById('callChatMessages');
        if (!list) return null;
        return Array.from(list.children).find(r => r.dataset && r.dataset.mid === mid) || null;
    },

    callChatReact(e, node) {
        if (!this.activeCall || !node) return;
        const row = node.closest ? node.closest('.call-chat-msg') : null;
        if (row) this._showCallChatQuickReact(row, e);
    },

    _callQuickEmojis() {
        const defaults = ['👍', '❤️', '😂', '🔥', '👎', '😮'];
        const out = [];
        const seen = new Set();
        const known = (e) => {
            if (typeof e !== 'string') return false;
            const m = e.match(/^:([a-zA-Z0-9_]+):$/);
            return !m || (this.customEmojis && this.customEmojis.has(m[1]) && !this.isCustomEmojiBlocked(m[1]));
        };
        const add = (e) => { if (e && known(e) && !seen.has(e)) { seen.add(e); out.push(e); } };
        (Array.isArray(this.recentEmojis) ? this.recentEmojis : []).forEach(add);
        defaults.forEach(add);
        return out.slice(0, 6);
    },

    _showCallChatQuickReact(row, e) {
        const ac = this.activeCall;
        if (!ac || !row) return;
        const mid = row.dataset.mid;
        const pubkey = row.dataset.pk;
        const isSelf = row.classList.contains('self');
        document.querySelectorAll('.quick-react-popup, .quick-context-menu').forEach(el => el.remove());

        const popup = document.createElement('div');
        popup.className = 'quick-react-popup call-quick-react active';
        popup.style.position = 'fixed';
        popup.style.zIndex = '10050';
        popup.innerHTML = this._callQuickEmojis().map(emoji => {
            const cm = typeof emoji === 'string' && emoji.match(/^:([a-zA-Z0-9_]+):$/);
            if (cm && this.customEmojis && this.customEmojis.has(cm[1])) {
                return `<button class="quick-react-emoji" data-emoji=":${this.escapeHtml(cm[1])}:">${this.renderCustomEmojiImg(cm[1])}</button>`;
            }
            return `<button class="quick-react-emoji" data-emoji="${this.escapeHtml(emoji)}">${this.escapeHtml(emoji)}</button>`;
        }).join('')
            + `<button class="quick-react-expand" data-qr="more" title="More reactions"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6 L8 10 L12 6"/></svg></button>`
            + (!isSelf && pubkey ? `<button class="quick-react-expand" data-qr="menu" title="User options"><svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="3" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="8" cy="13" r="1.4"/></svg></button>` : '');

        popup.style.visibility = 'hidden';
        document.body.appendChild(popup);
        const w = popup.offsetWidth, h = popup.offsetHeight;
        popup.style.visibility = '';
        const rect = row.getBoundingClientRect();
        const cx = (e && e.clientX) || (rect.left + rect.width / 2);
        const cy = (e && e.clientY) || rect.top;
        popup.style.left = Math.max(8, Math.min(cx - w / 2, window.innerWidth - w - 8)) + 'px';
        popup.style.top = Math.max(8, cy - h - 10) + 'px';

        const openedAt = Date.now();
        const close = () => {
            popup.remove();
            document.removeEventListener('mousedown', onOutside, true);
            document.removeEventListener('touchstart', onOutside, true);
        };
        const onOutside = (ev) => {
            if (popup.contains(ev.target)) return;
            if (Date.now() - openedAt < 300) return;
            close();
        };

        const bind = (btn, fn) => {
            btn.addEventListener('click', fn);
            btn.addEventListener('touchend', fn);
        };
        popup.querySelectorAll('.quick-react-emoji').forEach(btn => {
            bind(btn, (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                this._toggleCallChatReaction(mid, btn.dataset.emoji);
                close();
            });
        });
        popup.querySelectorAll('.quick-react-expand').forEach(btn => {
            bind(btn, (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (btn.dataset.qr === 'menu') { close(); this.showCallUserMenu(ev, pubkey); return; }
                const left = popup.style.left, top = popup.style.top;
                close();
                const tmp = document.createElement('button');
                tmp.style.cssText = `position:fixed;left:${left};top:${top};opacity:0;pointer-events:none;`;
                document.body.appendChild(tmp);
                if (typeof this.showEnhancedReactionPicker === 'function') {
                    this.showEnhancedReactionPicker(null, tmp, (emoji) => this._toggleCallChatReaction(mid, emoji));
                }
                setTimeout(() => tmp.remove(), 100);
            });
        });

        // Defer attaching outside-close so the opening gesture doesn't trip it.
        setTimeout(() => {
            document.addEventListener('mousedown', onOutside, true);
            document.addEventListener('touchstart', onOutside, true);
        }, 0);
    },

    // Bound once; the message list is delegated so it covers future rows.
    _setupCallChatInteractions() {
        if (this._callChatInteractionsBound) return;
        const list = document.getElementById('callChatMessages');
        if (!list) return;
        this._callChatInteractionsBound = true;
        let timer = null, fired = false, sx = 0, sy = 0;
        const MOVE = 10;
        const skip = (t) => t.closest('.call-chat-react-btn, .call-chat-reaction, .call-clickable-nym, .call-chat-readers');
        const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
        list.addEventListener('touchstart', (ev) => {
            const row = ev.target.closest('.call-chat-msg');
            if (!row || skip(ev.target)) return;
            const t = ev.touches && ev.touches[0];
            if (!t) return;
            fired = false; sx = t.clientX; sy = t.clientY;
            cancel();
            timer = setTimeout(() => {
                timer = null; fired = true;
                window.nymHaptic && window.nymHaptic('selection');
                this._showCallChatQuickReact(row, { clientX: sx, clientY: sy });
            }, 500);
        }, { passive: true });
        list.addEventListener('touchmove', (ev) => {
            if (!timer) return;
            const t = ev.touches && ev.touches[0];
            if (!t) return;
            if (Math.abs(t.clientX - sx) > MOVE || Math.abs(t.clientY - sy) > MOVE) cancel();
        }, { passive: true });
        list.addEventListener('touchend', (ev) => {
            cancel();
            if (fired) { ev.preventDefault(); fired = false; }
        });
        list.addEventListener('touchcancel', cancel);
    },

    callChatReactBadge(node) {
        if (!node) return;
        this._toggleCallChatReaction(node.dataset.mid, node.dataset.emoji);
    },

    _toggleCallChatReaction(mid, emoji) {
        const ac = this.activeCall;
        if (!ac || !mid || !emoji) return;
        const map = ac.chatReactions[mid] || (ac.chatReactions[mid] = {});
        const set = map[emoji] || (map[emoji] = new Set());
        let op;
        if (set.has(this.pubkey)) {
            set.delete(this.pubkey);
            if (!set.size) delete map[emoji];
            op = 'remove';
        } else {
            set.add(this.pubkey);
            op = 'add';
            if (typeof this.addToRecentEmojis === 'function') this.addToRecentEmojis(emoji);
        }
        const payload = { type: 'chat-reaction', callId: ac.callId, mid, emoji, op };
        const tags = typeof this.customEmojiTagsForContent === 'function' ? this.customEmojiTagsForContent(emoji) : [];
        if (tags.length) payload.emojiTags = tags;
        const others = ac.members.filter(pk => pk !== this.pubkey);
        this._broadcastCallSignal(others, payload);
        this._renderCallChatReactions(mid);
    },

    _onCallChatReaction(sender, data) {
        const ac = this.activeCall;
        if (!ac || ac.callId !== data.callId || !data.mid || !this.isValidReactionEmoji(data.emoji)) return;
        if (!this._isCallParticipant(ac, sender)) return;
        if (this.blockedUsers && this.blockedUsers.has(sender)) return;
        if (data.emojiTags && !this._callerHidden(sender) && typeof this.ingestEmojiTags === 'function') this.ingestEmojiTags(data.emojiTags);
        const map = ac.chatReactions[data.mid] || (ac.chatReactions[data.mid] = {});
        const set = map[data.emoji] || (map[data.emoji] = new Set());
        if (data.op === 'remove') {
            set.delete(sender);
            if (!set.size) delete map[data.emoji];
        } else {
            set.add(sender);
        }
        this._renderCallChatReactions(data.mid);
    },

    _renderCallChatReactions(mid) {
        const ac = this.activeCall;
        if (!ac) return;
        const row = this._callChatRow(mid);
        if (!row) return;
        const cont = row.querySelector('.call-chat-reactions');
        if (!cont) return;
        cont.innerHTML = '';
        const map = ac.chatReactions[mid];
        if (!map) return;
        let hasAny = false;
        Object.keys(map).forEach(emoji => {
            const set = map[emoji];
            if (!set || !set.size) return;
            const shown = Array.from(set).filter((pk) => pk === this.pubkey || !this._callerHidden(pk));
            if (!shown.length || (typeof this._emojiStringBlocked === 'function' && this._emojiStringBlocked(emoji))) return;
            hasAny = true;
            const badge = document.createElement('button');
            badge.type = 'button';
            badge.className = 'call-chat-reaction' + (set.has(this.pubkey) ? ' self' : '');
            badge.dataset.action = 'callChatReactBadge';
            badge.dataset.mid = mid;
            badge.dataset.emoji = emoji;
            badge.innerHTML = this.renderReactionEmoji(emoji) + `<span class="call-chat-reaction-count">${shown.length}</span>`;
            cont.appendChild(badge);
        });
        if (hasAny) {
            const addBtn = document.createElement('span');
            addBtn.className = 'add-reaction-btn';
            addBtn.title = 'Add reaction';
            addBtn.setAttribute('role', 'button');
            addBtn.setAttribute('aria-label', typeof this.uiText === 'function' ? this.uiText('Add reaction') : 'Add reaction');
            addBtn.tabIndex = 0;
            addBtn.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                addBtn.click();
            });
            addBtn.innerHTML = '<svg viewBox="0 0 20 20" class="nm-react-1"><path fill-rule="evenodd" clip-rule="evenodd" d="M15.5 1a.75.75 0 0 1 .75.75v2h2a.75.75 0 0 1 0 1.5h-2v2a.75.75 0 0 1-1.5 0v-2h-2a.75.75 0 0 1 0-1.5h2v-2A.75.75 0 0 1 15.5 1m-13 10a6.5 6.5 0 0 1 7.166-6.466.75.75 0 0 0 .152-1.493 8 8 0 1 0 7.14 7.139.75.75 0 0 0-1.492.152A7 7 0 0 1 15.5 11a6.5 6.5 0 1 1-13 0m4.25-.5a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5m4.5 0a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5M9 15c1.277 0 2.553-.724 3.06-2.173.148-.426-.209-.827-.66-.827H6.6c-.452 0-.808.4-.66.827C6.448 14.276 7.724 15 9 15"></path></svg>';
            addBtn.onclick = (e) => {
                e.stopPropagation();
                if (typeof this.showEnhancedReactionPicker === 'function') {
                    this.showEnhancedReactionPicker(null, addBtn, (emoji) => this._toggleCallChatReaction(mid, emoji));
                }
            };
            cont.appendChild(addBtn);
        }
    },

    toggleCallChat() {
        const panel = document.getElementById('callChatPanel');
        if (!panel) return;
        const open = panel.classList.toggle('active');
        if (open && this.activeCall) {
            this.activeCall.chatUnread = 0;
            this._updateCallControls();
            this._flushCallChatReads();
            const input = document.getElementById('callChatInput');
            if (input) setTimeout(() => { try { input.focus(); } catch (_) { } }, 30);
        }
        this._closeCallReactions();
        this._closePresenterMenu();
    },

    toggleCallReactions() {
        const bar = document.getElementById('callReactionsBar');
        if (!bar) return;
        if (!bar.classList.contains('active')) this._renderCallReactionsBar();
        bar.classList.toggle('active');
        this._closePresenterMenu();
    },

    _closeCallReactions() {
        const bar = document.getElementById('callReactionsBar');
        if (bar) bar.classList.remove('active');
    },

    toggleCallPresenterMenu() {
        const menu = document.getElementById('callPresenterMenu');
        if (!menu) return;
        const open = menu.classList.toggle('active');
        if (open) this._renderPresenterMenu();
        this._closeCallReactions();
    },

    _closePresenterMenu() {
        const menu = document.getElementById('callPresenterMenu');
        if (menu) menu.classList.remove('active');
    },

    _updateCallControls() {
        const ac = this.activeCall;
        this._syncCallMini();

        const switchBtn = document.getElementById('callSwitchCamBtn');
        if (switchBtn) {
            switchBtn.disabled = !!(ac && (ac.sharing || ac.switchingCamera));
            switchBtn.title = ac && ac.facingMode === 'environment' ? 'Switch to front camera' : 'Switch to rear camera';
        }

        const shareBtn = document.getElementById('callShareBtn');
        if (shareBtn) {
            shareBtn.classList.toggle('nm-call-hidden', !ac);
            shareBtn.classList.toggle('active', !!(ac && ac.sharing));
            const allowed = this.canShareScreen();
            if (ac && ac.sharing) shareBtn.title = 'Stop sharing screen';
            else shareBtn.title = allowed ? 'Share screen' : 'Request to present';
            shareBtn.classList.toggle('request-mode', !!(ac && !ac.sharing && !allowed));
        }

        const chatBtn = document.getElementById('callChatBtn');
        if (chatBtn) {
            const badge = chatBtn.querySelector('.call-btn-badge');
            const n = ac ? (ac.chatUnread || 0) : 0;
            if (badge) {
                badge.textContent = n > 9 ? '9+' : String(n);
                badge.classList.toggle('nm-call-hidden', n <= 0);
            }
        }

        const presenterBtn = document.getElementById('callPresenterBtn');
        if (presenterBtn) {
            const show = this._isCallMod();
            presenterBtn.classList.toggle('nm-call-hidden', !show);
            const badge = presenterBtn.querySelector('.call-btn-badge');
            const n = ac ? ac.presentRequests.size : 0;
            if (badge) {
                badge.textContent = n > 9 ? '9+' : String(n);
                badge.classList.toggle('nm-call-hidden', n <= 0);
            }
        }
    },

    _renderPresenterMenu() {
        const menu = document.getElementById('callPresenterMenu');
        const ac = this.activeCall;
        if (!menu || !ac) return;
        if (!this._isCallMod()) { menu.classList.remove('active'); menu.innerHTML = ''; return; }

        const refocus = !!(document.activeElement && document.activeElement.id === 'callPresenterRestrict');
        menu.innerHTML = '';

        const restrictRow = document.createElement('label');
        restrictRow.className = 'setting-toggle-row call-presenter-restrict';
        const rl = document.createElement('span');
        rl.className = 'form-label';
        rl.id = 'callPresenterRestrictLabel';
        rl.textContent = 'Only the presenter can share';
        const sw = document.createElement('span');
        sw.className = 'nym-switch';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.id = 'callPresenterRestrict';
        cb.setAttribute('role', 'switch');
        cb.setAttribute('aria-labelledby', rl.id);
        cb.checked = !!ac.shareRestricted;
        cb.dataset.action = 'toggleScreenShareRestricted';
        cb.dataset.panelToggle = 'shareRestricted';
        const track = document.createElement('span');
        track.className = 'nym-switch-track';
        track.setAttribute('aria-hidden', 'true');
        const thumb = document.createElement('span');
        thumb.className = 'nym-switch-thumb';
        track.appendChild(thumb);
        sw.appendChild(cb);
        sw.appendChild(track);
        restrictRow.appendChild(rl);
        restrictRow.appendChild(sw);
        menu.appendChild(restrictRow);
        if (refocus) cb.focus();

        const reqs = Array.from(ac.presentRequests).filter(pk => ac.members.includes(pk));
        if (reqs.length) {
            const h = document.createElement('div');
            h.className = 'call-presenter-head';
            h.textContent = 'Requests';
            menu.appendChild(h);
            reqs.forEach(pk => menu.appendChild(this._presenterRow(pk, true)));
        }

        const head = document.createElement('div');
        head.className = 'call-presenter-head';
        head.textContent = 'Participants';
        menu.appendChild(head);
        ac.members.forEach(pk => menu.appendChild(this._presenterRow(pk, false)));
    },

    _presenterRow(pk, isRequest) {
        const ac = this.activeCall;
        const row = document.createElement('div');
        row.className = 'call-presenter-row';
        const name = document.createElement('span');
        name.className = 'call-presenter-name';
        name.textContent = (pk === this.pubkey ? 'You' : (this._callMask(pk) || this._nymForPubkey(pk))) + (ac.presenter === pk ? ' · presenter' : '');
        row.appendChild(name);
        if (ac.presenter === pk) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'call-presenter-action clear';
            btn.textContent = 'Clear';
            btn.dataset.action = 'clearCallPresenter';
            row.appendChild(btn);
        } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'call-presenter-action';
            btn.textContent = isRequest ? 'Approve' : 'Make presenter';
            btn.dataset.action = 'makeCallPresenter';
            btn.dataset.pubkey = pk;
            row.appendChild(btn);
        }
        return row;
    },

    _callMentionParticipants() {
        const ac = this.activeCall;
        if (!ac) return [];
        return ac.members.filter(pk => pk !== this.pubkey && !this._callerHidden(pk));
    },

    _callMentionActive() {
        const dd = document.getElementById('callMentionAutocomplete');
        return !!(dd && dd.classList.contains('active'));
    },

    handleCallChatInput(e) {
        const input = (e && e.target) || document.getElementById('callChatInput');
        if (!input) return;
        const cursor = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
        const before = input.value.substring(0, cursor);
        const m = before.match(/(?:^|\s)@([^\s@]*)$/);
        if (m) this._showCallMentionAutocomplete(m[1]);
        else this._hideCallMentionAutocomplete();
        if (input.value.trim()) this._sendCallTypingSignal();
    },

    _showCallMentionAutocomplete(search) {
        const dd = document.getElementById('callMentionAutocomplete');
        if (!dd) return;
        const s = (search || '').toLowerCase();
        const matches = this._callMentionParticipants().map(pk => {
            const base = this.stripPubkeySuffix(this._nymForPubkey(pk));
            const suffix = this.getPubkeySuffix(pk);
            return { pk, base, suffix, searchable: `${base}#${suffix}`.toLowerCase() };
        }).filter(u => u.searchable.includes(s))
            .sort((a, b) => a.searchable.localeCompare(b.searchable))
            .slice(0, 8);
        if (!matches.length) { this._hideCallMentionAutocomplete(); return; }
        dd.innerHTML = '';
        matches.forEach((u, i) => {
            const item = document.createElement('div');
            item.className = 'call-mention-item' + (i === 0 ? ' selected' : '');
            item.dataset.action = 'selectCallMention';
            item.dataset.pubkey = u.pk;
            const img = document.createElement('img');
            img.className = 'avatar-message' + (typeof this._ringPeek === 'function' ? this._ringPeek(u.pk) : '');
            img.alt = '';
            img.loading = 'lazy';
            img.src = this.getAvatarUrl(u.pk);
            const strong = document.createElement('strong');
            strong.innerHTML = '@' + this._callNymHtml(u.pk);
            item.appendChild(img);
            item.appendChild(strong);
            dd.appendChild(item);
        });
        dd.classList.add('active');
        this._callMentionIndex = 0;
    },

    _hideCallMentionAutocomplete() {
        const dd = document.getElementById('callMentionAutocomplete');
        if (dd) { dd.classList.remove('active'); dd.innerHTML = ''; }
        this._callMentionIndex = -1;
    },

    _navigateCallMention(direction) {
        const items = document.querySelectorAll('#callMentionAutocomplete .call-mention-item');
        if (!items.length) return;
        items.forEach(el => el.classList.remove('selected'));
        let idx = (typeof this._callMentionIndex === 'number') ? this._callMentionIndex : -1;
        idx += direction;
        if (idx < 0) idx = items.length - 1;
        if (idx >= items.length) idx = 0;
        this._callMentionIndex = idx;
        items[idx].classList.add('selected');
        items[idx].scrollIntoView({ block: 'nearest' });
    },

    _selectCallMention() {
        const selected = document.querySelector('#callMentionAutocomplete .call-mention-item.selected')
            || document.querySelector('#callMentionAutocomplete .call-mention-item');
        if (selected) this._insertCallMention(selected.dataset.pubkey);
    },

    selectCallMention(node) {
        if (node && node.dataset) this._insertCallMention(node.dataset.pubkey);
    },

    _insertCallMention(pubkey) {
        const input = document.getElementById('callChatInput');
        if (!input || !pubkey) return;
        const base = this.stripPubkeySuffix(this._nymForPubkey(pubkey));
        const cursor = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
        const fit = window.NymNickParse.insertMention(input.value, cursor, base, pubkey);
        if (!fit) { this._hideCallMentionAutocomplete(); return; }
        input.value = fit.value;
        const pos = fit.caret;
        try { input.selectionStart = input.selectionEnd = pos; } catch (_) { }
        input.focus();
        this._hideCallMentionAutocomplete();
    },

    // Invoked from the shared block/unblock paths so blocking updates the live call.
    _onUserBlockedForCall(pubkey) {
        const inc = this.incomingCall;
        if (inc && pubkey && inc.from === pubkey && !inc.accepting) this._dropIncomingCall(inc);
        const ac = this.activeCall;
        if (!ac || !pubkey) return;
        this._hideCallChatFrom(pubkey, true);
        this._clearCallChatTyping(pubkey);
        const inCall = ac.members.includes(pubkey) || (ac.peers && ac.peers.has(pubkey));
        if (!inCall) return;
        if (!ac.isGroup) {
            this.displaySystemMessage(this.uiText('Left the call — you blocked {name}', { name: this.nymIsolatedLabel(this._nymForPubkey(pubkey), pubkey) }));
            this.hangupCall();
            return;
        }
        this._removePeer(pubkey);
        ac.members = ac.members.filter(pk => pk !== pubkey);
        this._renderCallGrid();
        this._updateCallControls();
    },

    _onUserUnblockedForCall(pubkey) {
        if (!this.activeCall || !pubkey) return;
        this._hideCallChatFrom(pubkey, false);
    },

    _hideCallChatFrom(pubkey, hide) {
        const list = document.getElementById('callChatMessages');
        if (!list) return;
        Array.from(list.children).forEach(r => {
            if (r.dataset && r.dataset.pk === pubkey) r.classList.toggle('call-chat-blocked-hidden', hide);
        });
    },

});
