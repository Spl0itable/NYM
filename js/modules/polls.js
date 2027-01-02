// polls.js - Poll creation, voting, display, channel poll list

Object.assign(NYM.prototype, {

    async publishPoll(question, options) {
        if (this.inPMMode && typeof this.publishDmPoll === 'function') return this.publishDmPoll(question, options);
        const channel = this.currentGeohash || this.currentChannel;
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(channel)) {
            this.displaySystemMessage(this.uiText("Polls need the internet. They can't be created over the Bluetooth mesh."));
            return false;
        }
        if (!this.connected || !channel) {
            this.displaySystemMessage('Not connected or no channel selected.');
            return false;
        }

        const pubkey = this.pubkey;
        const nym = this.nym;
        await this._pollBadgeReady();

        let signedEvent = null;
        if (this.pubkey === pubkey) {
            const now = Math.floor(Date.now() / 1000);
            const tags = [
                ['d', `nym-poll-${this._pollUniqueId()}`],
                ['t', 'nym-poll'],
                ...this._nTags(pubkey, nym),
                ['g', channel],
                ['poll_question', question],
            ];
            options.forEach((opt, i) => {
                tags.push(['poll_option', String(i), opt]);
            });
            tags.push(this._channelExpiryTag(now));
            signedEvent = await this._signPollEvent({
                kind: 30078,
                created_at: now,
                tags: tags,
                content: question,
                pubkey
            });
        }
        if (!signedEvent || this.pubkey !== pubkey) {
            this.displaySystemMessage(this.uiText("Couldn't send the poll. Try again."));
            return false;
        }

        const poll = {
            question,
            options: options.map((text, i) => ({ index: i, text })),
            votes: new Map(),
            pubkey,
            nym,
            geohash: channel,
            created_at: signedEvent.created_at
        };
        this._storePoll(signedEvent.id, poll);
        this._pollRevealChannel(channel);
        this.displayPollMessage(signedEvent.id, nym, pubkey, question, poll.options, new Map(), signedEvent.created_at, true, channel);

        this.sendToRelay(["EVENT", signedEvent]);
        this.ensureGeoRelayDelivery(signedEvent, channel);
        return true;
    },

    async votePoll(pollId, optionIndex) {
        if (!this.connected) {
            this.displaySystemMessage('Not connected to relay.');
            return;
        }

        const poll = this.polls.get(pollId);
        if (!poll) return;
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(poll.geohash)) return;
        if (!poll.options.some(o => o.index === optionIndex)) return;

        if (poll.votes.has(this.pubkey)) {
            this.displaySystemMessage('You have already voted on this poll.');
            return;
        }
        if (Number(this._channelExpiryTag(poll.created_at || 0)[1]) < Math.floor(Date.now() / 1000)) {
            this._showChannelPollClosed(pollId);
            return;
        }

        if (!this._pollVotesInFlight) this._pollVotesInFlight = new Set();
        if (this._pollVotesInFlight.has(pollId)) return;
        this._pollVotesInFlight.add(pollId);
        try {
            await this._sendPollVote(pollId, poll, optionIndex);
        } finally {
            this._pollVotesInFlight.delete(pollId);
        }
    },

    async _sendPollVote(pollId, poll, optionIndex) {
        const pubkey = this.pubkey;
        const nym = this.nym;
        await this._pollBadgeReady();
        if (this.pubkey !== pubkey || poll.votes.has(pubkey)) return;

        const now = Math.floor(Date.now() / 1000);
        const signedEvent = await this._signPollEvent({
            kind: 30078,
            created_at: now,
            tags: [
                ['d', `nym-poll-vote-${pollId}`],
                ['t', 'nym-poll-vote'],
                ['e', pollId],
                ...this._nTags(pubkey, nym),
                ['g', poll.geohash],
                ['response', String(optionIndex)],
                this._channelExpiryTag(poll.created_at || 0)
            ],
            content: '',
            pubkey
        });
        if (!signedEvent || this.pubkey !== pubkey) {
            this.displaySystemMessage(this.uiText('Not sent'));
            return;
        }
        if (!poll.votes.has(pubkey)) poll.votes.set(pubkey, optionIndex);
        this._pollsTouched();
        this.updatePollDisplay(pollId);

        this.sendToRelay(["EVENT", signedEvent]);
        this.ensureGeoRelayDelivery(signedEvent, poll.geohash);
    },

    async _pollBadgeReady() {
        if (typeof this.awaitAttestBadge !== 'function') return;
        try { await this.awaitAttestBadge(6000); } catch (_) { }
    },

    async _signPollEvent(event) {
        try {
            const signed = await this.signEvent(event);
            return signed && typeof signed.id === 'string' ? signed : null;
        } catch (_) {
            return null;
        }
    },

    _pollUniqueId() {
        const bytes = new Uint8Array(4);
        crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    },

    _storePoll(pollId, poll) {
        this.polls.set(pollId, poll);
        this._pollsTouched();
        if (this.polls.size <= 1000) return;
        for (const [id, old] of this.polls) {
            if (this.polls.size <= 1000) return;
            if (id !== pollId && old.pubkey !== this.pubkey) this.polls.delete(id);
        }
    },

    _pollsTouched() {
        if (typeof this._persistChannelCovered === 'function') this._persistChannelCovered();
    },

    _pollCacheRows() {
        const floor = Math.floor(Date.now() / 1000) - (this.CHANNEL_EVENT_TTL_SEC || 86400);
        const rows = [];
        let room = 20000;
        const held = Array.from(this.polls || []).filter(([, p]) => p && p.created_at > floor)
            .sort((a, b) => b[1].created_at - a[1].created_at);
        for (const [id, p] of held) {
            if (rows.length >= 200 || room <= 0) break;
            const votes = Array.from(p.votes || []).slice(0, room);
            room -= votes.length;
            rows.push({ id, pk: p.pubkey, n: p.nym || '', g: p.geohash, t: p.created_at, q: p.question, o: (p.options || []).map((x) => [x.index, x.text]), v: votes });
        }
        return rows;
    },

    _pollCacheRestore(rows) {
        if (!Array.isArray(rows) || !(this.polls instanceof Map)) return 0;
        const hex = /^[0-9a-f]{64}$/i;
        const now = Math.floor(Date.now() / 1000);
        const floor = now - (this.CHANNEL_EVENT_TTL_SEC || 86400);
        let added = 0;
        for (const r of rows) {
            if (!r || typeof r.id !== 'string' || !hex.test(r.id) || typeof r.pk !== 'string' || !hex.test(r.pk)) continue;
            if (typeof r.q !== 'string' || typeof r.g !== 'string' || !r.g || !Number.isFinite(r.t) || r.t <= floor || !Array.isArray(r.o)) continue;
            const options = r.o.filter((o) => Array.isArray(o) && Number.isInteger(o[0]) && typeof o[1] === 'string').map((o) => ({ index: o[0], text: o[1] }));
            if (options.length < 2) continue;
            const known = new Set(options.map((o) => o.index));
            let poll = this.polls.get(r.id);
            const fresh = !poll;
            if (fresh && this._pollGone(r.id, r.pk)) continue;
            if (fresh) {
                poll = { question: r.q, options, votes: new Map(), pubkey: r.pk, nym: typeof r.n === 'string' && r.n ? r.n : 'nym', geohash: r.g, created_at: r.t };
                this.polls.set(r.id, poll);
                added++;
            }
            for (const v of Array.isArray(r.v) ? r.v : []) {
                if (Array.isArray(v) && typeof v[0] === 'string' && hex.test(v[0]) && known.has(v[1]) && !poll.votes.has(v[0])) poll.votes.set(v[0], v[1]);
            }
            this._pollReplayVotes(r.id);
            if (fresh) this._pollLanded(r.id);
        }
        return added;
    },

    _pollReplayVotes(pollId) {
        const poll = this.polls.get(pollId);
        const held = this.pendingPollVotes instanceof Map ? this.pendingPollVotes.get(pollId) : null;
        if (!poll || !held) return;
        for (const vote of held) {
            if (poll.options.some((o) => o.index === vote.optionIndex) && !poll.votes.has(vote.pubkey)) poll.votes.set(vote.pubkey, vote.optionIndex);
        }
        this.pendingPollVotes.delete(pollId);
    },

    _pollGone(pollId, pubkey) {
        if (this.deletedEventIds && (this.deletedEventIds.has(pollId)
            || (typeof this._authorDeletionKey === 'function' && this.deletedEventIds.has(this._authorDeletionKey(pubkey, pollId))))) return true;
        return typeof this._consumePendingDeletion === 'function' && this._consumePendingDeletion({ id: pollId, pubkey });
    },

    _pollStoreKey(channel) {
        const seen = this._pollStorageKey(channel);
        if (seen) return seen;
        const exact = `#${channel}`;
        return this.messages && this.messages.has(exact) ? exact : `#${this._pollChannelKey(channel)}`;
    },

    _pollMessage(pollId) {
        const poll = typeof pollId === 'string' && this.polls instanceof Map ? this.polls.get(pollId) : null;
        if (!poll || this._pollHidden(poll)) return null;
        if (!(this._pollMessages instanceof WeakMap)) this._pollMessages = new WeakMap();
        let m = this._pollMessages.get(poll);
        if (!m) {
            const at = Math.floor(poll.created_at) || 0;
            m = {
                id: pollId, pubkey: poll.pubkey, author: poll.nym || 'nym', content: this._pollQuoteText(pollId) || poll.question,
                created_at: at, _originalCreatedAt: at, _ms: at * 1000, _seq: 0, timestamp: new Date(at * 1000),
                channel: poll.geohash, geohash: poll.geohash, isHistorical: true, isPoll: true, eventKind: 30078,
            };
            this._pollMessages.set(poll, m);
        }
        m.isOwn = poll.pubkey === this.pubkey;
        m._storageKey = this._pollStoreKey(poll.geohash);
        return m;
    },

    _pollInChat(pollId, key) {
        const poll = this.polls instanceof Map ? this.polls.get(pollId) : null;
        return poll && this._pollChannelKey(poll.geohash) === this._pollChannelKey(String(key || '').replace(/^#/, '')) ? this._pollMessage(pollId) : null;
    },

    _pollThreadRoot(list, rootId) {
        const near = Array.isArray(list) ? list.find((m) => m && (m.geohash || m.channel)) : null;
        return near ? this._pollInChat(rootId, near.geohash || near.channel) : null;
    },

    _pollLanded(pollId) {
        if (typeof this.threadsEnabled !== 'function' || !this.threadsEnabled()) return;
        const m = this._pollMessage(pollId);
        const list = m && this.messages ? this.messages.get(m._storageKey) : null;
        if (!Array.isArray(list) || !list.some((x) => x && x.threadRoot === pollId)) return;
        this._pollThreadsMoved(m._storageKey, list);
        this._refreshThreadIndicators(pollId, m);
    },

    _pollThreadsMoved(key, list) {
        this._threadCountCache = null;
        if (typeof this._unreadDrop === 'function') this._unreadDrop(list);
        if (this.channelDOMCache) this.channelDOMCache.delete(key);
        if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(key);
    },

    _pollDrop(pollId) {
        const poll = this.polls instanceof Map ? this.polls.get(pollId) : null;
        if (!poll) return false;
        const key = this._pollStoreKey(poll.geohash);
        this.polls.delete(pollId);
        this._pollsTouched();
        const list = this.messages ? this.messages.get(key) : null;
        if (!Array.isArray(list) || !list.some((x) => x && x.threadRoot === pollId)) return false;
        this._pollThreadsMoved(key, list);
        return true;
    },

    _pollQuoteText(sourceId, raw) {
        const P = window.NymDmPolls;
        if (!P || typeof P.quoteText !== 'function') return null;
        const held = typeof sourceId === 'string' && sourceId && this.polls instanceof Map ? this.polls.get(sourceId) : null;
        if (held) return P.quoteText(held.question, (held.options || []).map((o) => o.text));
        const dm = P.parsePoll(raw);
        return dm ? P.quoteText(dm.question, dm.options) : null;
    },

    _quotedPollId(desc, channel, authorOk) {
        const P = window.NymDmPolls;
        if (!P || !desc || !(this.polls instanceof Map)) return null;
        const want = this._pollChannelKey(String(channel || '').replace(/^#/, ''));
        let best = null;
        for (const [id, poll] of this.polls) {
            if (this._pollChannelKey(poll.geohash) !== want || !authorOk(poll.nym, poll.pubkey)) continue;
            const score = P.quoteMatch(desc.needle, poll.question);
            if (!score || this._pollHidden(poll)) continue;
            if (!best || score > best.score || (score === best.score && poll.created_at > best.poll.created_at)) best = { id, poll, score };
        }
        return best ? best.id : null;
    },

    _pollRow(container, pollId) {
        return container.querySelector(`.poll-message[data-poll-id="${this._cssEscapePollId(pollId)}"]`);
    },

    _pollRevealRow(container, key, pollId) {
        const poll = this.polls.get(pollId);
        if (!poll) return null;
        const shown = this._pollRow(container, pollId);
        if (shown) return shown;
        const list = this.getFilteredMessages(key);
        let at = list.length - 1;
        while (at > 0 && this._orderAt(list[at]) > poll.created_at) at--;
        if (at >= 0) this._revealStoredRow(container, key, false, at, list[at].id);
        this._renderPollsIn(container, key);
        if (!this._pollRow(container, pollId)) {
            this.displayPollMessage(pollId, this.resolveDisplayNym(poll.pubkey, poll.nym), poll.pubkey, poll.question, poll.options, this._pollVotes(poll), poll.created_at, poll.pubkey === this.pubkey, poll.geohash, container);
        }
        return this._pollRow(container, pollId);
    },

    async _pollFetchChannel(key) {
        const name = this._pollChannelKey(String(key || '').replace(/^#/, ''));
        if (!name || typeof this._channelRestoreGroupFromD1 !== 'function') return false;
        if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(name)) return false;
        if (!(this._pollFetchedAt instanceof Map)) this._pollFetchedAt = new Map();
        if ((this._pollFetchedAt.get(name) || 0) > Date.now() - 60000) return false;
        this._pollFetchedAt.set(name, Date.now());
        try {
            const ok = await this._channelRestoreGroupFromD1([name], 1);
            if (!ok) this._pollFetchedAt.delete(name);
            return ok;
        } catch (_) {
            this._pollFetchedAt.delete(name);
            return false;
        }
    },

    _pollChannelKey(channel) {
        return String(channel || '').toLowerCase();
    },

    _pollStorageKey(channel) {
        if (this._cvActive) {
            if (typeof this._cvListForKey !== 'function') return null;
            for (const col of this._cvColumns || []) {
                if (col.type === 'channel' && this._pollChannelKey(col.geohash || col.channel) === this._pollChannelKey(channel)) return col.key;
            }
            return null;
        }
        if (this.inPMMode) return null;
        if (this._pollChannelKey(this.currentGeohash || this.currentChannel) !== this._pollChannelKey(channel)) return null;
        return this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
    },

    _pollListFor(channel) {
        const key = channel ? this._pollStorageKey(channel) : null;
        if (!key) return null;
        const container = this._cvActive ? this._cvListForKey(key) : document.getElementById('messagesContainer');
        if (!container) return null;
        if (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container)) return null;
        return { container, key };
    },

    _pollRevealChannel(channel) {
        const key = this._pollStorageKey(channel);
        if (!key) return;
        const at = this.activeThread;
        if (at && at.ctx && at.ctx.storageKey === key && typeof this.closeThreadView === 'function') this.closeThreadView();
        if (!this._cvActive && typeof this._chWinDetached === 'function' && this._chWinDetached(key)) this.collapseChannelToLatest(key);
    },

    _pollInWindow(container, key, createdAt) {
        const start = this.channelRenderedStart ? this.channelRenderedStart.get(key) : 0;
        const detached = typeof this._chWinDetached === 'function' && this._chWinDetached(key);
        if (!(start > 0) && !detached) return true;
        const rows = Array.from(container.querySelectorAll('.message[data-created-at]')).filter((el) => !el.classList.contains('poll-message'));
        if (!rows.length) return true;
        if (start > 0 && createdAt < (parseInt(rows[0].dataset.createdAt, 10) || 0)) return false;
        return !(detached && createdAt > (parseInt(rows[rows.length - 1].dataset.createdAt, 10) || 0));
    },

    _cssEscapePollId(pollId) {
        const s = String(pollId || '');
        return (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
            ? CSS.escape(s)
            : s.replace(/[^0-9a-fA-F_-]/g, '\\$&');
    },

    _showChannelPollClosed(pollId) {
        this.displaySystemMessage(this.uiText('This poll is closed.'));
        document.querySelectorAll(`.poll-container[data-poll-id="${this._cssEscapePollId(pollId)}"]`).forEach((container) => {
            if (container.classList.contains('poll-closed')) return;
            container.classList.add('poll-closed');
            const header = container.querySelector('.poll-header');
            if (!header) return;
            const tag = document.createElement('span');
            tag.className = 'poll-closed-tag';
            tag.textContent = this.uiText('Closed');
            header.appendChild(tag);
        });
    },

    _pollHidden(poll) {
        if (!poll) return true;
        const F = window.NymContentFilter;
        if (!F || typeof this._cfCtx !== 'function') {
            return !!(poll.pubkey && poll.pubkey !== this.pubkey && this.blockedUsers && this.blockedUsers.has(poll.pubkey));
        }
        const text = [poll.question || ''].concat((poll.options || []).map((o) => (o && o.text) || '')).join('\n');
        return F.hidden(this._cfCtx(), { pubkey: poll.pubkey || '', content: text, nym: this._cfNym(poll.nym || '') });
    },

    _pollVotes(poll) {
        const out = new Map();
        if (!poll || !poll.votes) return out;
        poll.votes.forEach((idx, pk) => {
            if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(pk)) return;
            out.set(pk, idx);
        });
        return out;
    },

    _refreshChannelPollsForFilters() {
        if (typeof document === 'undefined' || !this.polls) return;
        document.querySelectorAll('.poll-container[data-poll-id]').forEach((el) => {
            if (el.dataset.dmPoll) return;
            const poll = this.polls.get(el.dataset.pollId);
            if (!poll || this._pollHidden(poll)) {
                const row = el.closest('.message') || el;
                row.remove();
            }
        });
        this.renderChannelPolls();
    },

    _pollParse(event) {
        const tags = event && Array.isArray(event.tags) ? event.tags : [];
        const questionTag = tags.find(t => t[0] === 'poll_question');
        const optionTags = tags.filter(t => t[0] === 'poll_option');
        const geohashTag = tags.find(t => t[0] === 'g');
        if (!questionTag || typeof questionTag[1] !== 'string' || optionTags.length < 2 || optionTags.length > 20) return null;
        const options = [];
        const seenIdx = new Set();
        for (const t of optionTags) {
            const idx = Number(t[1]);
            if (!Number.isInteger(idx) || idx < 0 || idx >= 20 || seenIdx.has(idx) || typeof t[2] !== 'string') return null;
            seenIdx.add(idx);
            options.push({ index: idx, text: t[2] });
        }
        const geohash = geohashTag && typeof geohashTag[1] === 'string' ? geohashTag[1] : '';
        return geohash ? { question: questionTag[1], options, geohash } : null;
    },

    _pollEventText(event) {
        if (!event || event.kind !== 30078 || !Array.isArray(event.tags) || !event.tags.some((t) => Array.isArray(t) && t[0] === 't' && t[1] === 'nym-poll')) return '';
        const parsed = this._pollParse(event);
        const P = window.NymDmPolls;
        return parsed && P && typeof P.quoteText === 'function' ? P.quoteText(parsed.question, parsed.options.map((o) => o.text)) : '';
    },

    handlePollEvent(event) {
        if (!event || typeof event.id !== 'string' || !/^[0-9a-f]{64}$/i.test(event.id)) return;
        if (!Array.isArray(event.tags) || this.polls.has(event.id)) return;
        if (this._eventExpired(event) || this._pollGone(event.id, event.pubkey)) return;

        const parsed = this._pollParse(event);
        if (!parsed) return;
        const { question, options, geohash } = parsed;
        const nymTag = event.tags.find(t => t[0] === 'n');
        const nym = nymTag ? this.receivedNym(nymTag[1], event.pubkey) || 'nym' : 'nym';

        const poll = {
            question,
            options,
            votes: new Map(),
            pubkey: event.pubkey,
            nym,
            geohash,
            created_at: event.created_at
        };
        this._storePoll(event.id, poll);

        this._pollReplayVotes(event.id);

        if (this._pollHidden(poll)) return;
        this._pollLanded(event.id);
        const at = this._pollListFor(geohash);
        if (at && this._pollInWindow(at.container, at.key, event.created_at)) {
            this.displayPollMessage(event.id, nym, event.pubkey, question, options, this._pollVotes(poll), event.created_at, event.pubkey === this.pubkey, geohash);
        }
    },

    handlePollVoteEvent(event) {
        if (this.processedPollVoteIds.has(event.id)) return;
        this.processedPollVoteIds.add(event.id);

        if (this._eventExpired(event)) return;

        if (this.processedPollVoteIds.size > 3000) {
            const arr = Array.from(this.processedPollVoteIds);
            this.processedPollVoteIds = new Set(arr.slice(-2000));
        }

        const eTag = event.tags.find(t => t[0] === 'e');
        const responseTag = event.tags.find(t => t[0] === 'response');
        if (!eTag || !responseTag) return;

        const pollId = eTag[1];
        if (typeof pollId !== 'string' || !/^[0-9a-f]{64}$/i.test(pollId)) return;
        const optionIndex = Number(responseTag[1]);
        if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= 20) return;

        const poll = this.polls.get(pollId);
        if (!poll) {
            if (!this.pendingPollVotes.has(pollId)) {
                if (this.pendingPollVotes.size >= 500) {
                    const oldest = this.pendingPollVotes.keys().next().value;
                    if (oldest !== undefined) this.pendingPollVotes.delete(oldest);
                }
                this.pendingPollVotes.set(pollId, []);
            }
            const pending = this.pendingPollVotes.get(pollId);
            if (pending.length < 500) {
                pending.push({ pubkey: event.pubkey, optionIndex });
            }
            return;
        }

        if (!poll.options.some(o => o.index === optionIndex)) return;
        if (poll.votes.has(event.pubkey)) return;

        poll.votes.set(event.pubkey, optionIndex);
        this._pollsTouched();
        this.updatePollDisplay(pollId);
    },

    displayPollMessage(pollId, nym, pubkey, question, options, votes, created_at, isOwn, channel, list = null) {
        const at = list ? null : this._pollListFor(channel || this.currentGeohash || this.currentChannel);
        const container = list || (at && at.container);
        if (!container || container.querySelector(`.poll-message[data-poll-id="${this._cssEscapePollId(pollId)}"]`)) return;
        if ((container._skelTimer || container._emptyNote) && typeof this._clearMessageSkeleton === 'function') this._clearMessageSkeleton(container);
        const messageEl = document.createElement('div');
        const pollUserShopItems = this.getUserShopItems(pubkey);
        const pollClasses = ['message', 'poll-message'];
        if (isOwn) pollClasses.push('self');
        if (pollUserShopItems?.style) pollClasses.push(pollUserShopItems.style);
        if (pollUserShopItems?.supporter) pollClasses.push('supporter-style');
        if (Array.isArray(pollUserShopItems?.cosmetics) &&
            pollUserShopItems.cosmetics.includes('cosmetic-aura-gold')) {
            pollClasses.push('cosmetic-aura-gold');
        }
        messageEl.className = pollClasses.join(' ');
        messageEl.dataset.messageId = pollId;
        messageEl.dataset.pollId = pollId;
        messageEl.dataset.pubkey = pubkey;
        messageEl.dataset.author = this.resolveDisplayNym(pubkey, nym);
        const pollText = this._pollQuoteText(pollId) || question;
        messageEl.dataset.rawContent = pollText;
        const threads = typeof this.threadsEnabled === 'function' && this.threadsEnabled() && !container.classList.contains('thread-view-active');

        const avatarSrc = this.getAvatarUrl(pubkey);
        const suffix = this.getPubkeySuffix(pubkey);
        const baseNym = this.resolveDisplayNym(pubkey, nym);

        const pollCreatedAt = Math.floor(created_at) || 0;
        const timestamp = new Date(pollCreatedAt * 1000);
        const displayTimestamp = new Date(this._stableClampMs(pollId, timestamp.getTime()));
        messageEl.dataset.timestamp = displayTimestamp.getTime();
        messageEl.dataset.createdAt = pollCreatedAt;
        messageEl.dataset.ms = pollCreatedAt * 1000;
        messageEl.dataset.seq = 0;

        const timeStr = displayTimestamp.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            hour12: this.settings?.timeFormat === '12hr'
        });

        const userShopItems = this.getUserShopItems(pubkey);
        const flairHtml = this.getFlairForUser(pubkey);
        const supporterBadge = userShopItems?.supporter ?
            this._supporterBadgeMarkup() : '';
        const verifiedBadge = this.isVerifiedDeveloper(pubkey)
            ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
            : this.isVerifiedBot(pubkey)
                ? '<span class="verified-badge" data-tip="Nymchat Bot">✓</span>'
                : '';
        const userColorClass = this.getUserColorClass(pubkey);

        const totalVotes = votes.size;
        const hasVoted = votes.has(this.pubkey);

        let optionsHtml = options.map(opt => {
            const optVotes = Array.from(votes.entries()).filter(([, idx]) => idx === opt.index);
            const count = optVotes.length;
            const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;

            const voterAvatars = optVotes.slice(0, 8).map(([vpk]) => {
                const sk = this._safePubkey(vpk);
                const vAvatar = this.getAvatarUrl(vpk);
                const vNym = this.getNymFromPubkey(vpk);
                const vSuffix = this.getPubkeySuffix(vpk);
                return `<img src="${this.escapeHtml(vAvatar)}" class="poll-voter-avatar" data-avatar-pubkey="${sk}" title="${this.escapeHtml(vNym)}" alt="" decoding="async" loading="lazy">`;
            }).join('');
            const extraCount = count > 8 ? `<span class="poll-voter-extra">+${count - 8}</span>` : '';

            const selectedClass = hasVoted && votes.get(this.pubkey) === opt.index ? ' poll-option-selected' : '';

            const safePollId = this.escapeHtml(pollId);
            return `
                <div class="poll-option${selectedClass}" data-poll-id="${safePollId}" data-option-index="${opt.index}" data-action="votePoll">
                    <div class="poll-option-bar" data-pct="${pct}"></div>
                    <div class="poll-option-content">
                        <span class="poll-option-text">${this.escapeHtml(opt.text)}</span>
                        <span class="poll-option-pct">${totalVotes > 0 ? pct + '%' : ''}</span>
                    </div>
                    <div class="poll-voters">${voterAvatars}${extraCount}</div>
                </div>
            `;
        }).join('');

        const fullTimestamp = displayTimestamp.toLocaleString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: this.settings?.timeFormat === '12hr'
        });

        const safePk = this._safePubkey(pubkey);
        const safePollId = this.escapeHtml(pollId);
        const displayAuthor = `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${this._ringClass(pubkey, userShopItems)}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy"><span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(baseNym, suffix)}${flairHtml}`;

        const hoverButtons = this._canHover() && typeof this._hoverBarHtml === 'function'
            ? this._hoverBarHtml(pollId, { content: true, threadable: threads }) : '';

        messageEl.innerHTML = `
            <span class="message-time clickable-timestamp" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp">${timeStr}</span>
            <span class="message-author ${isOwn ? 'self' : ''} ${userColorClass}"><span class="bubble-time clickable-timestamp" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp">${timeStr}</span><span class="author-clickable">${displayAuthor}${verifiedBadge}${supporterBadge}</span><span class="nym-bracket">&gt;</span></span>
            <div class="message-content">
                <div class="poll-container" data-poll-id="${safePollId}">
                    <div class="poll-header">📊 Poll</div>
                    <div class="poll-question">${this.escapeHtml(question)}</div>
                    <div class="poll-options">${optionsHtml}</div>
                    <div class="poll-footer" data-action="showPollVoters" data-poll-id="${safePollId}">${totalVotes} vote${totalVotes !== 1 ? 's' : ''}</div>
                </div>
                <span class="bubble-time-inner clickable-timestamp" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp"><span class="bubble-time-text">${document.body.classList.contains('chat-bubbles') ? this._formatRelativeTime(displayTimestamp.getTime()) : timeStr}</span></span>${hoverButtons}
            </div>
        `;
        messageEl.querySelectorAll('.poll-option-bar[data-pct]').forEach(b => { b.style.width = b.dataset.pct + '%'; });

        const authorClickable = messageEl.querySelector('.author-clickable');
        if (authorClickable) {
            authorClickable.style.cursor = 'pointer';
            authorClickable.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.showContextMenu(e, `${baseNym}#${suffix}`, pubkey, pollText, pollId);
                return false;
            });
        }

        if (threads) {
            const root = this._pollMessage(pollId);
            const replies = root ? this._threadReplyCountFor(root) : 0;
            if (replies > 0) {
                this._appendThreadIndicator(messageEl, root, replies);
                this._sweepInlineThreadReplies(root);
            }
        }

        // In bubble mode messages sit inside .message-group-stack, so insert against the target's parent.
        {
            const existingMessages = Array.from(container.querySelectorAll('[data-created-at]'));
            const msgMs = pollCreatedAt * 1000;

            let insertBefore = null;
            for (const existing of existingMessages) {
                if (existing === messageEl) continue;
                const existingCreatedAt = parseInt(existing.dataset.createdAt) || 0;
                const existingMs = parseInt(existing.dataset.ms) || (existingCreatedAt * 1000);
                if (msgMs < existingMs) {
                    insertBefore = existing;
                    break;
                }
                if (msgMs === existingMs) {
                    const existingSeq = parseInt(existing.dataset.seq) || 0;
                    if (0 < existingSeq) {
                        insertBefore = existing;
                        break;
                    }
                }
            }

            if (insertBefore && insertBefore.parentNode) {
                insertBefore.parentNode.insertBefore(messageEl, insertBefore);
            } else {
                container.appendChild(messageEl);
            }
        }

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(messageEl, [pubkey, ...votes.keys()]);
        }

        // In bubble layout polls need their own .message-group wrapper to get the side avatar.
        if (!this._suppressBubbleRewrap
            && typeof this._rewrapBubbleGroups === 'function'
            && document.body.classList.contains('chat-bubbles')) {
            this._rewrapBubbleGroups(container);
        }

        if (!this._cvActive && !list) this._scheduleScrollToBottom(isOwn && Date.now() - pollCreatedAt * 1000 < 15000);
    },

    updatePollDisplay(pollId) {
        const poll = this.polls.get(pollId);
        if (!poll) return;
        document.querySelectorAll(`.poll-container[data-poll-id="${this._cssEscapePollId(pollId)}"]`)
            .forEach((container) => this._updatePollCard(container, poll));
    },

    _updatePollCard(container, poll) {
        const votes = this._pollVotes(poll);
        const totalVotes = votes.size;
        const hasVoted = votes.has(this.pubkey);

        // Update options in place so existing voter <img> nodes aren't rebuilt (avoids avatar flicker).
        for (const opt of poll.options) {
            const optionEl = container.querySelector(`.poll-option[data-option-index="${Number(opt.index)}"]`);
            if (!optionEl) continue;

            const optVotes = Array.from(votes.entries()).filter(([, idx]) => idx === opt.index);
            const count = optVotes.length;
            const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;

            const bar = optionEl.querySelector('.poll-option-bar');
            if (bar) {
                bar.dataset.pct = pct;
                bar.style.width = pct + '%';
            }
            const pctEl = optionEl.querySelector('.poll-option-pct');
            if (pctEl) pctEl.textContent = totalVotes > 0 ? pct + '%' : '';

            optionEl.classList.toggle('poll-option-selected', hasVoted && votes.get(this.pubkey) === opt.index);

            const votersEl = optionEl.querySelector('.poll-voters');
            if (votersEl) {
                const visibleVoters = optVotes.slice(0, 8).map(([vpk]) => vpk);
                const wantedKeys = visibleVoters.map(vpk => this._safePubkey(vpk));

                const currentImgs = Array.from(votersEl.querySelectorAll('img.poll-voter-avatar'));
                const orderMatches = currentImgs.length === wantedKeys.length
                    && currentImgs.every((img, i) => img.dataset.avatarPubkey === wantedKeys[i]);

                let extraEl = votersEl.querySelector('.poll-voter-extra');

                if (!orderMatches) {
                    const byKey = new Map();
                    for (const img of currentImgs) byKey.set(img.dataset.avatarPubkey, img);
                    for (const img of currentImgs) img.remove();
                    if (extraEl) extraEl.remove();
                    for (let i = 0; i < wantedKeys.length; i++) {
                        const sk = wantedKeys[i];
                        let img = byKey.get(sk);
                        if (!img) {
                            img = document.createElement('img');
                            img.src = this.getAvatarUrl(visibleVoters[i]);
                            img.className = 'poll-voter-avatar';
                            img.dataset.avatarPubkey = sk;
                            img.title = this.getNymFromPubkey(visibleVoters[i]);
                            img.alt = '';
                            img.loading = 'lazy';
                        }
                        votersEl.appendChild(img);
                    }
                }

                if (count > 8) {
                    if (!extraEl || !extraEl.isConnected) {
                        extraEl = document.createElement('span');
                        extraEl.className = 'poll-voter-extra';
                        votersEl.appendChild(extraEl);
                    }
                    extraEl.textContent = `+${count - 8}`;
                } else if (extraEl) {
                    extraEl.remove();
                }
            }
        }

        const pollFooter = container.querySelector('.poll-footer');
        if (pollFooter) pollFooter.textContent = `${totalVotes} vote${totalVotes !== 1 ? 's' : ''}`;

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(container, [...votes.keys()]);
        }
    },

    showPollVotersModal(pollId, anchorEl, ev, override) {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        const poll = override || this.polls.get(pollId);
        const votes = this._pollVotes(poll);
        if (!poll || votes.size === 0) return;

        this.closePollVotersModal();

        const optionLabel = new Map(poll.options.map(o => [o.index, o.text]));
        const MAX_ROWS = 100;
        const entries = Array.from(votes.entries());
        const shown = entries.slice(0, MAX_ROWS);
        const rows = shown.map(([pubkey, optIdx]) => {
            const isYou = pubkey === this.pubkey;
            const knownUser = this.users && this.users.get && this.users.get(pubkey);
            const nym = this.resolveDisplayNym(pubkey, knownUser ? knownUser.nym : '');
            const suffix = this.getPubkeySuffix(pubkey);
            const choice = optionLabel.has(optIdx) ? optionLabel.get(optIdx) : `Option ${optIdx + 1}`;
            const avatar = this.getAvatarUrl(pubkey);
            const sk = this._safePubkey(pubkey);
            return `<div class="reactors-modal-user poll-voters-row" data-pubkey="${pubkey}">
                <img src="${this.escapeHtml(avatar)}" class="poll-voter-avatar" data-avatar-pubkey="${sk}" alt="" decoding="async" loading="lazy">
                <span class="reactors-modal-nym">${window.NymSuffix.sqHtml(nym, suffix)}</span>
                ${isYou ? `<span class="reactors-modal-you">${this.escapeHtml(this.uiText('you'))}</span>` : ''}
                <span class="poll-voters-choice">${this.escapeHtml(choice)}</span>
            </div>`;
        }).join('');
        const overflow = entries.length - shown.length;
        const overflowItem = overflow > 0 ? `<div class="reactors-modal-more">+${overflow} more</div>` : '';

        const modal = document.createElement('div');
        modal.className = 'reactors-modal poll-voters-modal';
        modal.innerHTML = `
            <div class="reactors-modal-header"><span>📊 Voters</span> <span class="reactors-modal-count">${votes.size}</span></div>
            <div class="reactors-modal-list">${rows}${overflowItem}</div>
        `;
        document.body.appendChild(modal);
        this._pollVotersModal = modal;

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(modal, shown.map(([pk]) => pk));
        }

        const rect = anchorEl.getBoundingClientRect();
        const modalRect = modal.getBoundingClientRect();
        let left = rect.left;
        if (left + modalRect.width > window.innerWidth - 10) {
            left = window.innerWidth - modalRect.width - 10;
        }
        if (left < 10) left = 10;
        modal.style.left = left + 'px';
        const spaceAbove = rect.top;
        if (spaceAbove > modalRect.height + 10) {
            modal.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
        } else {
            modal.style.top = (rect.bottom + 6) + 'px';
        }
        modal._anchor = anchorEl;
        if (typeof this._anchoredTrack === 'function') this._anchoredTrack(modal, () => { if (this._pollVotersModal === modal) this.closePollVotersModal(); });

        modal.querySelectorAll('.poll-voters-row').forEach(el => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                const pk = el.dataset.pubkey;
                if (pk && pk !== this.pubkey) {
                    const user = this.users.get(pk);
                    const baseNym = this.resolveDisplayNym(pk, user ? user.nym : '');
                    if (typeof this.openUserPM === 'function') this.openUserPM(baseNym, pk);
                }
                this.closePollVotersModal();
            });
        });

        const onDocClick = (e) => {
            if (!modal.contains(e.target) && e.target !== anchorEl) {
                this.closePollVotersModal();
            }
        };
        setTimeout(() => document.addEventListener('click', onDocClick), 0);
        this._pollVotersModalCloser = () => document.removeEventListener('click', onDocClick);
    },

    closePollVotersModal() {
        if (this._pollVotersModal) {
            if (this._pollVotersModal._anchorRO) this._pollVotersModal._anchorRO.disconnect();
            this._pollVotersModal.remove();
            this._pollVotersModal = null;
        }
        if (this._pollVotersModalCloser) {
            this._pollVotersModalCloser();
            this._pollVotersModalCloser = null;
        }
    },

    renderChannelPolls() {
        if (!this.polls || !this.polls.size) return;
        if (this._cvActive) {
            for (const col of this._cvColumns || []) {
                if (col.type === 'channel' && col.listEl) this._renderPollsIn(col.listEl, col.key);
            }
            return;
        }
        if (this.inPMMode) return;
        const key = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        const container = document.getElementById('messagesContainer');
        if (key && container) this._renderPollsIn(container, key);
    },

    _renderPollsIn(container, key, regroup = true) {
        if (!container || !key || !this.polls || !this.polls.size) return;
        if (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container)) return;
        const channel = this._pollChannelKey(String(key).replace(/^#/, ''));

        const missing = [];
        for (const [pollId, poll] of this.polls) {
            if (this._pollChannelKey(poll.geohash) !== channel) continue;
            if (this._pollHidden(poll)) continue;
            const card = container.querySelector(`.poll-container[data-poll-id="${this._cssEscapePollId(pollId)}"]`);
            if (card) this._updatePollCard(card, poll);
            else if (this._pollInWindow(container, key, poll.created_at)) missing.push([pollId, poll]);
        }
        if (missing.length === 0) return;

        missing.sort((a, b) => a[1].created_at - b[1].created_at);

        const prevSuppress = this._suppressBubbleRewrap;
        this._suppressBubbleRewrap = true;
        try {
            for (const [pollId, poll] of missing) {
                const nym = this.resolveDisplayNym(poll.pubkey, poll.nym);
                const isOwn = poll.pubkey === this.pubkey;
                this.displayPollMessage(pollId, nym, poll.pubkey, poll.question, poll.options, this._pollVotes(poll), poll.created_at, isOwn, poll.geohash, container);
            }
        } finally {
            this._suppressBubbleRewrap = prevSuppress;
        }

        if (regroup && typeof this._rewrapBubbleGroups === 'function'
            && document.body.classList.contains('chat-bubbles')) {
            this._rewrapBubbleGroups(container);
        }
    },

});
