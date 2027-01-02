const _RX_WHITESPACE = /\s/g;
const _RX_FORMAT_TRIGGERS = /[^\x20-\x7E\n]|[*_~`#>@:;/\\&<>"]/;
const _EMOJI_UNIT = '(?:[\\u{1F1E0}-\\u{1F1FF}]{2})|(?:[#*0-9]\\u{FE0F}?\\u{20E3})|(?:(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic})(?:\\u{FE0F}|\\u{FE0E})?(?:[\\u{1F3FB}-\\u{1F3FF}])?(?:\\u{200D}(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic})(?:\\u{FE0F}|\\u{FE0E})?(?:[\\u{1F3FB}-\\u{1F3FF}])?)*)(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?';
const _RX_EMOJI_ONLY = new RegExp(`^(?:${_EMOJI_UNIT}){1,6}$`, 'u');

const WOT_SPAM_GATE = false;

Object.assign(NYM.prototype, {

    // Nostr created_at has second resolution, so NYM clients add an 'ms' tag; falls back to the second boundary.
    _messageMs(m) {
        if (m && Number.isFinite(m._ms) && m._ms > 0) return m._ms;
        return (m && m.created_at || 0) * 1000;
    },

    // Capped at now to absorb clock skew.
    _extractEventMs(eventOrRumor, createdAtSec) {
        const tags = eventOrRumor && eventOrRumor.tags;
        if (Array.isArray(tags)) {
            const t = tags.find(x => Array.isArray(x) && x[0] === 'ms');
            if (t) {
                const v = Number(t[1]);
                if (Number.isFinite(v) && v > 0) return Math.min(v, Date.now());
            }
        }
        return (createdAtSec || 0) * 1000;
    },

    _stableClampMs(id, tsMs) {
        if (!Number.isFinite(tsMs)) return tsMs;
        const now = Date.now();
        if (tsMs <= now) return tsMs;
        if (!id) return now;
        if (!this._eventTimeCeilings) this._eventTimeCeilings = new Map();
        const prev = this._eventTimeCeilings.get(id);
        if (Number.isFinite(prev) && prev > 0) return prev;
        this._eventTimeCeilings.set(id, now);
        if (typeof this._persistDedupSets === 'function') this._persistDedupSets();
        return now;
    },

    // True only for an authentic 'ms' tag, not the floor-to-second fallback.
    _hasRealMsTag(m) {
        if (!m || !Number.isFinite(m._ms) || m._ms <= 0) return false;
        const base = (m.created_at || 0) * 1000;
        return m._ms > base;
    },

    // Seconds first so one peer's missing 'ms' tag can't flip order; ms only when both carry it, else arrival seq.
    _compareMessages(a, b) {
        const sa = this._orderAt(a);
        const sb = this._orderAt(b);
        if (sa !== sb) return sa - sb;
        const ma = this._orderMs(a);
        const mb = this._orderMs(b);
        if (Number.isFinite(ma) && ma > sa * 1000 && Number.isFinite(mb) && mb > sb * 1000) {
            const dm = ma - mb;
            if (dm !== 0) return dm;
        }
        return (a._seq || 0) - (b._seq || 0);
    },

    _rowTimeFormat(kind, at) {
        const h12 = this.settings.timeFormat === '12hr';
        const key = kind + (h12 ? ':12:' : ':24:') + (at && typeof at.getTimezoneOffset === 'function' ? at.getTimezoneOffset() : new Date().getTimezoneOffset());
        if (!this._rowTimeFormats) this._rowTimeFormats = new Map();
        let f = this._rowTimeFormats.get(key);
        if (!f) {
            f = new Intl.DateTimeFormat('en-US', kind === 'full'
                ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: h12 }
                : { hour: '2-digit', minute: '2-digit', hour12: h12 });
            this._rowTimeFormats.set(key, f);
        }
        return f;
    },

    _orderAt(m) {
        if (m && Number.isFinite(m._anchorAt)) return m._anchorAt;
        return (m && m.created_at) || 0;
    },

    _orderMs(m) {
        if (m && Number.isFinite(m._anchorMs)) return m._anchorMs;
        return m ? m._ms : undefined;
    },

    _orderMsForDom(m) {
        if (m && Number.isFinite(m._anchorMs)) return m._anchorMs;
        return this._messageMs(m);
    },

    _insertMessageSorted(arr, msg) {
        let lo = 0, hi = arr.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (this._compareMessages(arr[mid], msg) <= 0) lo = mid + 1;
            else hi = mid;
        }
        const idx = this._msgIndex ? this._msgIndex.get(arr) : null;
        const fresh = !!idx && !idx.clash && this._msgIndexFresh(idx, arr);
        arr.splice(lo, 0, msg);
        this._msgIndexAdded(idx, fresh, arr, msg);
        return lo;
    },

    _msgListAdd(arr, msg) {
        const idx = this._msgIndex ? this._msgIndex.get(arr) : null;
        const fresh = !!idx && !idx.clash && this._msgIndexFresh(idx, arr);
        arr.push(msg);
        arr.sort((a, b) => this._compareMessages(a, b));
        this._msgIndexAdded(idx, fresh, arr, msg);
    },

    _msgIndexAdded(idx, fresh, arr, msg) {
        if (typeof this._unreadNoteAdd === 'function') this._unreadNoteAdd(arr, msg, idx, fresh);
        this._trimNoteAdd(arr, msg);
        if (!idx) return;
        if (fresh) {
            this._msgIndexPut(idx, msg);
            this._msgIndexMark(idx, arr);
        }
        if (!fresh || idx.clash) this._msgIndex.delete(arr);
    },

    _msgIndexFresh(idx, arr) {
        const n = arr.length;
        return idx.n === n && idx.first === arr[0] && idx.last === arr[n - 1];
    },

    _msgIndexMark(idx, arr) {
        idx.n = arr.length;
        idx.first = arr[0];
        idx.last = arr[arr.length - 1];
    },

    _msgIndexKey(idx, k, m) {
        if (!k) return;
        const had = idx.map.get(k);
        if (had && had !== m) idx.clash = true;
        idx.map.set(k, m);
    },

    _msgIndexPut(idx, m) {
        if (!m) return;
        this._msgIndexKey(idx, m.id, m);
        this._msgIndexKey(idx, m.nymMessageId, m);
        const root = m.threadRoot;
        if (root && idx.replies) idx.replies.set(root, (idx.replies.get(root) || 0) + 1);
    },

    _msgIndexRekey(arr, m) {
        const idx = this._msgIndex ? this._msgIndex.get(arr) : null;
        if (typeof this._unreadDrop === 'function') this._unreadDrop(arr);
        if (!idx || !m) return;
        if (!idx.clash && this._msgIndexFresh(idx, arr)) this._msgIndexKey(idx, m.nymMessageId, m);
        else this._msgIndex.delete(arr);
    },

    _msgIndexOf(arr) {
        if (!Array.isArray(arr)) return null;
        if (!this._msgIndex) this._msgIndex = new WeakMap();
        const had = this._msgIndex.get(arr);
        if (had && this._msgIndexFresh(had, arr)) return had;
        const idx = { n: 0, first: undefined, last: undefined, map: new Map(), replies: new Map(), clash: false };
        for (const m of arr) this._msgIndexPut(idx, m);
        this._msgIndexMark(idx, arr);
        this._msgIndex.set(arr, idx);
        return idx;
    },

    _msgIndexCarry(from, to, dropped) {
        if (!this._msgIndex || from === to) return;
        const idx = this._msgIndex.get(from);
        this._msgIndex.delete(from);
        if (!idx || idx.clash || !this._msgIndexFresh(idx, from)) return;
        if (!Array.isArray(dropped) || to.length + dropped.length !== from.length) return;
        for (const i of dropped) {
            const m = from[i];
            if (!m) continue;
            if (m.id && idx.map.get(m.id) === m) idx.map.delete(m.id);
            if (m.nymMessageId && idx.map.get(m.nymMessageId) === m) idx.map.delete(m.nymMessageId);
            const root = m.threadRoot;
            if (root && idx.replies) {
                const c = (idx.replies.get(root) || 0) - 1;
                if (c > 0) idx.replies.set(root, c);
                else idx.replies.delete(root);
            }
        }
        this._msgIndexMark(idx, to);
        this._msgIndex.set(to, idx);
    },

    _msgListHas(arr, id) {
        const idx = id ? this._msgIndexOf(arr) : null;
        if (!idx || idx.clash) return Array.isArray(arr) && arr.some(m => m.id === id);
        const m = idx.map.get(id);
        return !!m && m.id === id;
    },

    _localThreadRoot(arr, id, byNymId) {
        const root = this._storedThreadRoot(arr, id, byNymId);
        return root || byNymId || !id || typeof this._pollThreadRoot !== 'function' ? root : this._pollThreadRoot(arr, id);
    },

    _storedThreadRoot(arr, id, byNymId) {
        const idx = this._msgIndexOf(arr);
        if (!idx || !id) return null;
        const keyOf = (m) => (byNymId ? (m.nymMessageId || m.id) : m.id);
        if (idx.clash) {
            for (const m of arr) if (m && !m.threadRoot && keyOf(m) === id) return m;
            return null;
        }
        const m = idx.map.get(id);
        return m && !m.threadRoot && keyOf(m) === id ? m : null;
    },

    _hasLocalThreadRoot(arr, id, byNymId) {
        const root = this._localThreadRoot(arr, id, byNymId);
        return !!root && (typeof this._threadRootShown !== 'function' || this._threadRootShown(root));
    },

    hasBlockedKeyword(text, nickname, pubkey) {
        const F = window.NymContentFilter;
        return !!F && F.textBlocked(this._cfCtx(), text, this._cfNym(nickname), pubkey);
    },

    _cfNym(nickname) {
        if (!nickname) return '';
        const s = String(nickname);
        return s.indexOf('<') === -1 && s.indexOf('&') === -1 ? s : this.parseNymFromDisplay(s);
    },

    _cfCtx() {
        if (this._cfCtxObj) return this._cfCtxObj;
        const n = this;
        const gates = () => typeof n._clientGatesActive === 'function' && n._clientGatesActive();
        this._cfCtxObj = {
            get self() { return n.pubkey || ''; },
            get blockedUsers() { return n.blockedUsers; },
            get keywords() { return n.blockedKeywords; },
            get blockedChannels() { return n.blockedChannels; },
            get hiddenChannels() { return n.hiddenChannels; },
            get friendsOnly() { return !!n.notifyFriendsOnly; },
            get packs() { return typeof n.activeFilterPacks === 'function' && n.activeFilterPacks().length > 0; },
            friend: (pk) => typeof n.isFriend === 'function' && n.isFriend(pk),
            bot: (pk) => typeof n.isVerifiedBot === 'function' && n.isVerifiedBot(pk),
            pack: (text, nym) => typeof n.hasFilterPackMatch === 'function' && n.hasFilterPackMatch(text, nym),
            muted: (pk) => gates() && typeof n.isAutoMuted === 'function' && n.isAutoMuted(pk),
            nymOf: (pk) => n._cfNym(typeof n.getNymFromPubkey === 'function' ? n.getNymFromPubkey(pk) : ''),
            deleted: (m) => n._cfDeleted(m),
            quiet: (m) => typeof n._quietMessage === 'function' && n._quietMessage(m),
            spam: (m) => (m.isPM || gates()) && typeof n.isSpamMessage === 'function' && n.isSpamMessage(m.content),
            gated: (m) => m._spamGated === true || n._fmHeld(m),
            held: (pk) => n._fmHeldPk(pk)
        };
        return this._cfCtxObj;
    },

    _personMask(pubkey, nym) {
        const F = window.NymContentFilter;
        if (!F || typeof F.personMask !== 'function' || !pubkey || pubkey === this.pubkey) return '';
        const name = nym !== undefined && nym !== null ? nym
            : (typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pubkey) : '');
        const mask = F.personMask(this._cfCtx(), pubkey, this._cfNym(name));
        if (!mask) return '';
        const label = mask === 'blocked' ? 'Blocked user' : 'Hidden member';
        return typeof this.uiText === 'function' ? this.uiText(label) : label;
    },

    _maskedAvatar(pubkey) {
        return typeof this.generateAvatarSvg === 'function' ? this.generateAvatarSvg(pubkey) : '';
    },

    _trimClosedLists() {
        const currentKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        this.messages.forEach((messages, channel) => {
            if (channel === currentKey || messages.length <= this.channelMessageLimit) return;
            const kept = this._storeTrim(messages, this.channelMessageLimit, (m) => m.id, true);
            if (kept !== messages) this.messages.set(channel, kept);
        });
        const pmKey = this.currentPM ? this.getPMConversationKey(this.currentPM) : null;
        const groupKey = this.currentGroup ? this.getGroupConversationKey(this.currentGroup) : null;
        this.pmMessages.forEach((messages, convKey) => {
            if (convKey === pmKey || convKey === groupKey || messages.length <= this.pmStorageLimit) return;
            const kept = this._storeTrim(messages, this.pmStorageLimit, undefined, true);
            if (kept !== messages) this.pmMessages.set(convKey, kept);
        });
    },

    _storeTrim(list, limit, keyOf, carry) {
        if (!Array.isArray(list)) return list;
        const max = Number(limit) || 0;
        const F = window.NymContentFilter;
        let kept;
        let dropped;
        let general = false;
        if (!F || typeof F.storeOverflow !== 'function') {
            if (!(max > 0) || list.length <= max) return list;
            kept = list.slice(-max);
            dropped = Array.from({ length: list.length - kept.length }, (_, i) => i);
        } else if (this._noBlockedUsers()) {
            if (list.length <= max) return list;
            const cut = list.length - max;
            kept = list.slice(cut);
            dropped = Array.from({ length: cut }, (_, i) => i);
        } else {
            const quick = carry ? this._trimBlockedQuick(list, max, F) : null;
            if (quick && quick.same) return list;
            if (quick) {
                let k2 = list.slice(0, quick.at).concat(list.slice(quick.at + 1));
                let d2 = [quick.at];
                if (typeof keyOf === 'function' && typeof this._withPinnedThreadRoots === 'function') {
                    const pin = this._trimQuickPin(list, quick.at, keyOf);
                    if (pin === null) {
                        const t = k2;
                        k2 = this._withPinnedThreadRoots(list, k2, keyOf);
                        if (k2 !== t) d2 = [];
                    } else if (pin) {
                        k2 = [list[quick.at], ...k2];
                        d2 = [];
                    }
                }
                if (typeof this._unreadCarry === 'function') this._unreadCarry(list, k2, d2);
                this._msgIndexCarry(list, k2, d2);
                if (d2.length) this._trimMemoSet(k2, max, F, quick.at, max);
                return k2;
            }
            const drop = F.storeOverflow(this._cfCtx(), list.map((m) => ({ pubkey: m ? m.pubkey : '', own: !!(m && m.isOwn) })), max, F.BLOCKED_KEEP);
            if (!drop.length) {
                if (carry) this._trimMemoSet(list, max, F, 0);
                return list;
            }
            general = true;
            const gone = new Set(drop);
            kept = list.filter((_, i) => !gone.has(i));
            dropped = [...gone];
        }
        if (typeof keyOf === 'function' && typeof this._withPinnedThreadRoots === 'function') {
            const trimmed = kept;
            const fast = carry && this._prefixPinnedRoots(list, kept, keyOf);
            kept = fast || this._withPinnedThreadRoots(list, kept, keyOf);
            if (kept !== trimmed) {
                general = false;
                const back = new Set(kept.slice(0, kept.length - trimmed.length));
                dropped = dropped.filter((i) => !back.has(list[i]));
            }
        }
        if (carry) {
            if (typeof this._unreadCarry === 'function') this._unreadCarry(list, kept, dropped);
            this._msgIndexCarry(list, kept, dropped);
            if (general) this._trimMemoSet(kept, max, F, 0);
        }
        return kept;
    },

    _trimSig() {
        const b = this.blockedUsers;
        return (this.pubkey || '') + '|' + (b && typeof b.size === 'number' ? b.size : (Array.isArray(b) ? b.length : 0)) + '|' + (this._cnFilterEpoch || 0) + '|' + (this._cfVersion || 0);
    },

    _trimIsBlocked(m, ctx, F) {
        const pk = m && typeof m.pubkey === 'string' ? m.pubkey : '';
        return !!pk && !(m && m.isOwn) && !(this.pubkey && pk === this.pubkey) && F.userBlocked(ctx, pk);
    },

    _trimMemoSet(arr, max, F, from, shown) {
        if (!this._trimMemo) this._trimMemo = new WeakMap();
        const idx = this._msgIndex ? this._msgIndex.get(arr) : null;
        if (!idx || idx.clash || !this._msgIndexFresh(idx, arr)) { this._trimMemo.delete(arr); return; }
        const ctx = this._cfCtx();
        let at = from;
        while (at < arr.length && this._trimIsBlocked(arr[at], ctx, F)) at++;
        let count = shown;
        if (count === undefined) {
            count = 0;
            for (let i = at; i < arr.length; i++) if (!this._trimIsBlocked(arr[i], ctx, F)) count++;
        }
        this._trimMemo.set(arr, { idx, max, sig: this._trimSig(), refs: this.blockedUsers, n: arr.length, at, oldest: arr[at] || null, shown: count, added: null, multi: false });
    },

    _trimNoteAdd(arr, msg) {
        const memo = this._trimMemo ? this._trimMemo.get(arr) : null;
        if (!memo) return;
        if (memo.added) memo.multi = true;
        else memo.added = msg;
    },

    _trimBlockedQuick(list, max, F) {
        const memo = this._trimMemo ? this._trimMemo.get(list) : null;
        if (!memo) return null;
        this._trimMemo.delete(list);
        const idx = this._msgIndex ? this._msgIndex.get(list) : null;
        if (!idx || idx !== memo.idx || idx.clash || !this._msgIndexFresh(idx, list) || memo.max !== max || memo.multi || !memo.added) return null;
        if (memo.sig !== this._trimSig() || memo.refs !== this.blockedUsers || list.length !== memo.n + 1 || !memo.oldest) return null;
        const ctx = this._cfCtx();
        if (this._trimIsBlocked(memo.added, ctx, F) || list[memo.at] !== memo.oldest) return null;
        const shown = memo.shown + 1;
        if (shown <= max) {
            this._trimMemo.set(list, Object.assign(memo, { n: list.length, shown, added: null }));
            return { same: true };
        }
        return { at: memo.at };
    },

    _trimQuickPin(list, at, keyOf) {
        const idx = this._msgIndex ? this._msgIndex.get(list) : null;
        if (!idx || idx.clash || !idx.replies || !this._msgIndexFresh(idx, list)) return null;
        const d = list[at];
        const k = d ? keyOf(d) : '';
        if (!k) return null;
        const replies = (idx.replies.get(k) || 0) - (d.threadRoot === k ? 1 : 0);
        if (replies <= 0) return false;
        const c = idx.map.get(k);
        if (c && c !== d && keyOf(c) === k) return false;
        return c === d || !c ? true : null;
    },

    _noBlockedUsers() {
        const b = this.blockedUsers;
        return !b || (b instanceof Set ? b.size === 0 : (Array.isArray(b) && b.length === 0));
    },

    _prefixPinnedRoots(list, kept, keyOf) {
        const cut = list.length - kept.length;
        if (cut <= 0 || kept[0] !== list[cut] || kept[kept.length - 1] !== list[list.length - 1]) return null;
        const idx = this._msgIndex ? this._msgIndex.get(list) : null;
        if (!idx || idx.clash || !idx.replies || !this._msgIndexFresh(idx, list)) return null;
        const gone = new Set();
        const lost = new Map();
        for (let i = 0; i < cut; i++) {
            const m = list[i];
            if (!m) continue;
            gone.add(m);
            const root = m.threadRoot;
            if (root) lost.set(root, (lost.get(root) || 0) + 1);
        }
        const pinned = [];
        const seen = new Set();
        for (let i = 0; i < cut; i++) {
            const m = list[i];
            if (!m) continue;
            const k = keyOf(m);
            if (!k || seen.has(k)) continue;
            seen.add(k);
            if ((idx.replies.get(k) || 0) - (lost.get(k) || 0) <= 0) continue;
            const c = idx.map.get(k);
            if (c && !gone.has(c) && keyOf(c) === k) continue;
            pinned.push(m);
        }
        return pinned.length ? [...pinned, ...kept] : kept;
    },

    _cfDeleted(m) {
        if (!m) return true;
        if (m.deleted || m.isDeleted || m._hidden) return true;
        const del = this.deletedEventIds;
        if (del && (del.has(m.id) || (m.nymMessageId && del.has(m.nymMessageId)))) return true;
        return typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(m);
    },

    _cfView(m) {
        return {
            pubkey: m.pubkey || '',
            content: typeof m.content === 'string' ? m.content : null,
            nym: this._cfNym(m.author),
            own: !!m.isOwn || (!!this.pubkey && m.pubkey === this.pubkey),
            system: false,
            mesh: !!m.isMesh,
            people: Array.isArray(m.people) ? m.people : [],
            quoted: this._quotedOf(m)
        };
    },

    _botAskerOf(event) {
        if (!event || !Array.isArray(event.tags) || typeof this.isVerifiedBot !== 'function' || !this.isVerifiedBot(event.pubkey)) return undefined;
        const out = [];
        const t = event.tags.find((x) => Array.isArray(x) && x[0] === 'asker' && typeof x[1] === 'string' && /^[0-9a-f]{64}$/i.test(x[1]));
        if (t) out.push(t[1].toLowerCase());
        for (const x of event.tags) {
            if (out.length >= 26) break;
            if (!Array.isArray(x) || x[0] !== 'about' || typeof x[1] !== 'string' || !/^[0-9a-f]{64}$/i.test(x[1])) continue;
            const pk = x[1].toLowerCase();
            if (!out.includes(pk)) out.push(pk);
        }
        return out.length ? out : undefined;
    },

    _quotedOf(m) {
        return m && Array.isArray(m.quoted) ? m.quoted : [];
    },

    _quotedFromTags(tags) {
        const out = [];
        for (const t of Array.isArray(tags) ? tags : []) {
            if (!Array.isArray(t) || t[0] !== 'quote_pk' || typeof t[1] !== 'string') continue;
            const pk = t[1].toLowerCase();
            if (/^[0-9a-f]{64}$/.test(pk) && !out.includes(pk)) out.push(pk);
            if (out.length >= 4) break;
        }
        return out;
    },

    _shownContent(m) {
        const F = window.NymContentFilter;
        const s = m && typeof m.content === 'string' ? m.content : '';
        if (!F || s.indexOf('>') === -1 || typeof this._cfCtx !== 'function') return s;
        return F.stripBlockedQuotes(this._cfCtx(), s, this._quotedOf(m));
    },

    _shownTextFor(text, sourceId) {
        const s = typeof text === 'string' ? text : '';
        if (s.indexOf('>') === -1) return s;
        const src = sourceId ? this._messageIndex().get(sourceId) : null;
        return this._shownContent({ content: s, quoted: this._quotedOf(src) });
    },

    _editedContent(edit, text) {
        const next = typeof text === 'string' ? text : '';
        if (!edit || next === edit.content) return null;
        return (edit.head || '') + next;
    },

    async _copyMessageText(content, messageId) {
        const text = this._shownTextFor(content, messageId);
        if (!text) return false;
        await navigator.clipboard.writeText(text);
        return true;
    },

    _noteQuoteSource(author, sourceId) {
        const a = String(author || '').trim().toLowerCase();
        if (!a || !sourceId) return;
        const src = this._messageIndex().get(sourceId) || (this.polls instanceof Map ? this.polls.get(sourceId) : null);
        const pk = src && typeof src.pubkey === 'string' ? src.pubkey.toLowerCase() : '';
        if (!src || src.isOwn || !/^[0-9a-f]{64}$/.test(pk) || pk === String(this.pubkey || '').toLowerCase()) return;
        const F = window.NymContentFilter;
        const sfx = F ? F.nymSuffix(a) : '';
        if (!sfx || pk.slice(-4) !== sfx) return;
        if (!this._quoteSources) this._quoteSources = new Map();
        this._quoteSources.delete(a);
        this._quoteSources.set(a, pk);
        while (this._quoteSources.size > 50) this._quoteSources.delete(this._quoteSources.keys().next().value);
    },

    quoteTagsForContent(content) {
        const F = window.NymContentFilter;
        if (!F || !this._quoteSources || !this._quoteSources.size || typeof content !== 'string' || content.indexOf('>') === -1) return [];
        const out = [];
        for (const author of F.quoteAuthors(content)) {
            const pk = this._quoteSources.get(String(author).trim().toLowerCase());
            if (pk && !out.some((t) => t[1] === pk)) out.push(['quote_pk', pk]);
            if (out.length >= 4) break;
        }
        return out;
    },

    isContentHidden(m) {
        if (!m) return true;
        const F = window.NymContentFilter;
        if (!F) return !m.isOwn && !!(this.blockedUsers && this.blockedUsers.has(m.pubkey));
        return F.hidden(this._cfCtx(), this._cfView(m), m);
    },

    isPersonHidden(pubkey, nym) {
        const F = window.NymContentFilter;
        const pk = pubkey || '';
        if (!F) return !!(pk && pk !== this.pubkey && this.blockedUsers && this.blockedUsers.has(pk));
        const name = nym !== undefined && nym !== null ? nym
            : (pk && typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pk) : '');
        return F.personHidden(this._cfCtx(), pk, this._cfNym(name));
    },

    _pruneBlockedQuotes() {
        if (this.channelDOMCache && typeof this.channelDOMCache.clear === 'function') this.channelDOMCache.clear();
        const F = window.NymContentFilter;
        if (!F || typeof document === 'undefined') return;
        const ctx = this._cfCtx();
        let idx = null;
        document.querySelectorAll('.message blockquote > .quote-author').forEach((a) => {
            const sfx = a.querySelector('.nym-suffix');
            if (!sfx) return;
            const row = typeof a.closest === 'function' ? a.closest('.message') : null;
            const id = row && row.dataset ? row.dataset.messageId : '';
            if (id && !idx) idx = this._messageIndex();
            const quoted = id ? this._quotedOf(idx.get(id)) : [];
            if (F.quoteBlocked(ctx, 'q' + String(sfx.textContent || '').trim(), quoted) && a.parentElement) a.parentElement.remove();
        });
    },

    _contentFiltersActive() {
        const F = window.NymContentFilter;
        return !!F && F.activeFilters(this._cfCtx());
    },

    _cfListSig(list) {
        const last = list[list.length - 1];
        const size = (v) => (v && typeof v.size === 'number' ? v.size : 0);
        return [list.length, last ? (last.id || '') + ':' + (typeof last.content === 'string' ? last.content.length : 0) : '',
            this._cfVersion || 0, this._cfEditEpoch || 0, size(this.deletedEventIds), size(this.blockedUsers), size(this.blockedKeywords),
            size(this.friends), size(this.autoMutedPubkeys), Math.floor(Date.now() / 60000),
            typeof this._clientGatesActive === 'function' && this._clientGatesActive() ? 1 : 0,
            this.spamFilterEnabled === false ? 0 : 1, this.spamFilterAggressive === false ? 0 : 1].join('|');
    },

    _visibleCount(list) {
        const F = window.NymContentFilter;
        if (!Array.isArray(list)) return 0;
        if (!F) return list.length;
        const sig = this._cfListSig(list);
        if (!this._visibleCountMemo) this._visibleCountMemo = new WeakMap();
        const hit = this._visibleCountMemo.get(list);
        if (hit && hit.sig === sig) return hit.n;
        const ctx = this._cfCtx();
        let n = 0;
        for (const m of list) {
            if (m && !F.hidden(ctx, this._cfView(m), m)) n++;
        }
        this._visibleCountMemo.set(list, { sig, n });
        return n;
    },

    _visibleAtLeast(list, n) {
        if (!Array.isArray(list)) return !(n > 0);
        const F = window.NymContentFilter;
        if (!F || list.length < n) return list.length >= n;
        const ctx = this._cfCtx();
        let k = 0;
        for (let i = list.length - 1; i >= 0 && k < n; i--) {
            const m = list[i];
            if (m && !F.hidden(ctx, this._cfView(m), m)) k++;
        }
        return k >= n;
    },

    _blockedOverCap(list) {
        const F = window.NymContentFilter;
        const cap = F && F.BLOCKED_KEEP ? F.BLOCKED_KEEP : 200;
        if (!Array.isArray(list) || list.length <= cap || !this.blockedUsers || !this.blockedUsers.size) return false;
        let n = 0;
        for (const m of list) {
            if (m && !m.isOwn && m.pubkey !== this.pubkey && this.blockedUsers.has(m.pubkey) && ++n > cap) return true;
        }
        return false;
    },

    _messageIndex() {
        const idx = new Map();
        if (this.messages) {
            for (const list of this.messages.values()) {
                if (!Array.isArray(list)) continue;
                for (const m of list) if (m && m.id && !idx.has(m.id)) idx.set(m.id, m);
            }
        }
        if (this.pmMessages) {
            for (const list of this.pmMessages.values()) {
                if (!Array.isArray(list)) continue;
                for (const m of list) {
                    if (!m) continue;
                    if (m.id) idx.set(m.id, m);
                    if (m.nymMessageId) idx.set(m.nymMessageId, m);
                }
            }
        }
        return idx;
    },

    _refreshRenderedVisibility(pubkey) {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
        const safe = pubkey && typeof this._safePubkey === 'function' ? this._safePubkey(pubkey) : '';
        if (pubkey && !safe) return;
        const rows = document.querySelectorAll(safe ? `.message[data-pubkey="${safe}"]` : '.message');
        if (!rows || !rows.length) return;
        const idx = this._messageIndex();
        for (const el of Array.from(rows)) {
            const id = el && el.dataset ? el.dataset.messageId : '';
            const m = id ? idx.get(id) : null;
            if (m) el.classList.toggle('blocked', this.isContentHidden(m));
        }
    },

    _previewMessage(list) {
        const F = window.NymContentFilter;
        if (!Array.isArray(list) || !F) return null;
        const sig = this._cfListSig(list);
        if (!this._previewMemo) this._previewMemo = new WeakMap();
        const hit = this._previewMemo.get(list);
        if (hit && hit.sig === sig) return hit.m;
        const i = F.lastVisible(this._cfCtx(), list, (m) => this._cfView(m));
        const m = i >= 0 ? list[i] : null;
        this._previewMemo.set(list, { sig, m });
        return m;
    },

    _previewBody(text, quoted) {
        const F = window.NymContentFilter;
        const s = typeof text === 'string' ? text : '';
        const clean = F && s ? F.stripBlockedQuotes(this._cfCtx(), s, quoted) : s;
        return typeof this._notifPreviewText === 'function' ? this._notifPreviewText(clean) : clean;
    },

    _keepsBlockedGroupControl(type) {
        const F = window.NymContentFilter;
        return !!F && F.keepsBlockedGroupControl(type || '');
    },

    _keepsBlockedChatRumor(rumor) {
        const F = window.NymContentFilter;
        if (!F || !rumor) return false;
        const tags = Array.isArray(rumor.tags) ? rumor.tags : [];
        const type = tags.find((t) => Array.isArray(t) && t[0] === 'type' && t[1]);
        return F.keepsBlockedChat(rumor.kind, type ? type[1] : '');
    },

    _keepsBlockedGroupRumor(rumor) {
        const tags = (rumor && Array.isArray(rumor.tags)) ? rumor.tags : [];
        if (!tags.some((t) => Array.isArray(t) && t[0] === 'g' && t[1])) return false;
        const type = tags.find((t) => Array.isArray(t) && t[0] === 'type' && t[1]);
        return this._keepsBlockedGroupControl(type ? type[1] : '');
    },

    _extractQuoteChain(quoteContext) {
        const conversation = [];
        if (!quoteContext || !quoteContext.text) return conversation;
        const rawText = quoteContext.fullText || quoteContext.text;
        const lines = rawText.split('\n');
        let currentAuthor = null;
        let currentText = [];
        const NP = window.NymNickParse;
        for (const line of lines) {
            const head = NP && /^>/.test(line) ? NP.quoteHeader(line) : null;
            if (head) {
                if (currentAuthor !== null) {
                    conversation.push({ author: currentAuthor, text: currentText.join('\n').trim() });
                }
                currentAuthor = (head.author + (head.suffix ? '#' + head.suffix : '')).trim();
                currentText = [head.body];
            } else if (line.startsWith('>') && currentAuthor !== null) {
                currentText.push(line.replace(/^>\s?/, ''));
            } else if (currentAuthor !== null) {
                conversation.push({ author: currentAuthor, text: currentText.join('\n').trim() });
                currentAuthor = null;
                currentText = [];
            }
        }
        if (currentAuthor !== null) {
            conversation.push({ author: currentAuthor, text: currentText.join('\n').trim() });
        }
        const nonQuotedText = lines.filter(l => !l.startsWith('>')).join('\n').trim();
        const quotedAuthor = typeof quoteContext.author === 'string' ? quoteContext.author.trim() : '';
        if (nonQuotedText && quotedAuthor && (conversation.length === 0 || conversation[conversation.length - 1].text !== nonQuotedText)) {
            conversation.push({ author: quotedAuthor, text: nonQuotedText });
        }
        // Strip the wire envelope from Nymbot's own turns, or the model imitates it.
        if (typeof this._stripBotEnvelope === 'function') {
            for (const entry of conversation) {
                if (/^nymbot(?:#[a-f0-9]{4})?$/i.test((entry.author || '').trim())) {
                    entry.text = this._stripBotEnvelope(entry.text).trim();
                }
            }
        }
        return conversation.filter(e => e.text);
    },

    // Re-sort if PoW mining shifted created_at relative to messages that arrived meanwhile.
    _replaceOptimisticMessage(tempId, signedEvent, storageKey, isPM) {
        const arr = isPM ? this.pmMessages.get(storageKey) : this.messages.get(storageKey);
        if (!arr) return;
        const idx = arr.findIndex(m => m && m.id === tempId);
        if (idx < 0) return;
        const msg = arr[idx];
        if (!isPM && typeof this._claimChannelCopy === 'function') this._claimChannelCopy(signedEvent);
        const oldCreated = msg.created_at || 0;
        msg.id = signedEvent.id;
        if (this._msgIndex) this._msgIndex.delete(arr);
        msg.created_at = signedEvent.created_at;
        msg.timestamp = new Date(signedEvent.created_at * 1000);
        delete msg._optimistic;
        // The signed event is where the PoW target first exists.
        if (typeof this._powTargetFromEvent === 'function') {
            const ownPowTarget = this._powTargetFromEvent(signedEvent);
            if (typeof ownPowTarget === 'number') msg.powTarget = ownPowTarget;
        }

        const idSet = isPM ? null : this.channelMessageIds && this.channelMessageIds.get(storageKey);
        if (idSet) idSet.add(signedEvent.id);
        if (typeof this._indexMessage === 'function') this._indexMessage(storageKey, msg);
        if (this.processedMessageEventIds) this.processedMessageEventIds.add(signedEvent.id);
        if (this.renderedMessageIds) {
            this.renderedMessageIds.delete(tempId);
            this.renderedMessageIds.add(signedEvent.id);
        }

        if (oldCreated !== msg.created_at) {
            arr.splice(idx, 1);
            if (typeof this._insertMessageSorted === 'function') {
                this._insertMessageSorted(arr, msg);
            } else {
                arr.push(msg);
            }
        }

        const el = document.querySelector(`[data-message-id="${tempId.replace(/"/g, '\\"')}"]`);
        if (el) {
            el.dataset.messageId = signedEvent.id;
            el.dataset.createdAt = String(signedEvent.created_at || 0);
            el.classList.remove('optimistic-pending');
            if (typeof msg.powTarget === 'number') el.dataset.powTarget = String(msg.powTarget);

            if (oldCreated !== msg.created_at && typeof this._findDomInsertionPoint === 'function') {
                const container = el.parentNode;
                if (container) {
                    const insertBefore = this._findDomInsertionPoint(container, msg.created_at, msg._ms || msg.created_at * 1000, msg._seq || 0);
                    if (insertBefore !== el && insertBefore !== el.nextSibling) {
                        if (insertBefore) container.insertBefore(el, insertBefore);
                        else container.appendChild(el);
                    }
                }
            }

            if (this._canHover() && !el.querySelector('.msg-hover-buttons')) {
                const contentEl = el.querySelector(':scope > .message-content');
                if (contentEl && typeof this._hoverBarHtml === 'function') {
                    const threadable = typeof this.threadsEnabled === 'function' && this.threadsEnabled();
                    contentEl.insertAdjacentHTML('beforeend', this._hoverBarHtml(signedEvent.id, { content: !!(msg && msg.content), threadable }));
                }
            }
        }
    },

    _notSentHtml() {
        return `<span class="not-sent" role="status">${this.escapeHtml(this.uiText(window.NymComposer ? window.NymComposer.STRINGS.notSent : 'Not sent'))}</span>`;
    },

    _markOptimisticFailed(tempId, storageKey, err) {
        const list = storageKey && this.messages && typeof this.messages.get === 'function' ? this.messages.get(storageKey) : null;
        const msg = Array.isArray(list) ? list.find((m) => m && m.id === tempId) : null;
        if (msg && msg.isOwn && !msg.isPM) {
            msg.deliveryStatus = 'failed';
            if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(storageKey);
        }
        document.querySelectorAll(`.message[data-message-id="${tempId.replace(/"/g, '\\"')}"]`).forEach((el) => {
            el.classList.add('optimistic-failed');
            if (!msg || msg.deliveryStatus !== 'failed' || el.querySelector(':scope > .not-sent, :scope > .delivery-status.failed')) return;
            el.querySelectorAll(':scope > .channel-readers').forEach((r) => r.remove());
            el.insertAdjacentHTML('beforeend', (typeof this._channelRetryMarkHtml === 'function' && this._channelRetryMarkHtml(msg)) || this._notSentHtml());
        });
        if (typeof this.displaySystemMessage === 'function') {
            this.displaySystemMessage(this.uiText('Failed to send message: {error}', { error: (err && err.message) || err }));
        }
    },

    trackMessage(pubkey, channel, isHistorical = false) {
        if (isHistorical) return;

        const now = Date.now();
        const channelKey = channel;

        if (!this.floodTracking.has(channelKey)) {
            this.floodTracking.set(channelKey, new Map());
        }
        const channelTracking = this.floodTracking.get(channelKey);

        if (!channelTracking.has(pubkey)) {
            channelTracking.set(pubkey, {
                count: 1,
                firstMessageTime: now,
                blocked: false
            });
        } else {
            const tracking = channelTracking.get(pubkey);
            if (now - tracking.firstMessageTime > 2000) {
                tracking.count = 1;
                tracking.firstMessageTime = now;
                tracking.blocked = false;
            } else {
                tracking.count++;
                if (tracking.count > 10 && !tracking.blocked) {
                    tracking.blocked = true;
                    tracking.blockedUntil = now + 900000;
                }
            }
        }
    },

    _hashContent(s) {
        // FNV-1a 32-bit
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
        }
        return h >>> 0;
    },

    CAMPAIGN_WINDOW_MS: 900000,
    CAMPAIGN_ALLOWANCE: 3,
    CAMPAIGN_MIN_LENGTH: 24,
    CAMPAIGN_MIN_SHINGLES: 8,
    CAMPAIGN_SIMILARITY: 0.6,
    CAMPAIGN_MAX_CLUSTERS: 2000,
    CAMPAIGN_MAX_HITS: 64,
    AUTO_MUTE_MS: 86400000,

    _campaignTokens(content) {
        if (typeof content !== 'string') return [];
        const out = [];
        const words = content.toLowerCase().split(/\s+/);
        for (let w of words) {
            if (!w) continue;
            if (/^(https?:\/\/|www\.)/.test(w)) {
                w = w.replace(/[?#].*$/, '').replace(/[^\p{L}\p{N}\/]+$/u, '');
                if (w) out.push(w);
                continue;
            }
            w = w.replace(/^[^\p{L}\p{N}@#]+|[^\p{L}\p{N}]+$/gu, '');
            if (!w || w[0] === '@' || /\p{N}/u.test(w)) continue;
            out.push(w);
        }
        return out;
    },

    _campaignShingles(tokens) {
        const set = new Set();
        if (tokens.length === 1) {
            set.add(this._hashContent(tokens[0]));
            return set;
        }
        for (let i = 0; i + 1 < tokens.length; i++) {
            set.add(this._hashContent(tokens[i] + ' ' + tokens[i + 1]));
        }
        return set;
    },

    _campaignState() {
        if (!this._campaign) {
            this._campaign = { clusters: new Set(), byKey: new Map(), byShingle: new Map() };
        }
        return this._campaign;
    },

    _campaignMatch(key, shingles) {
        const st = this._campaignState();
        const exact = st.byKey.get(key);
        if (exact) return exact;
        if (shingles.size < this.CAMPAIGN_MIN_SHINGLES) return null;
        const votes = new Map();
        for (const s of shingles) {
            const owners = st.byShingle.get(s);
            if (!owners) continue;
            for (const c of owners) votes.set(c, (votes.get(c) || 0) + 1);
        }
        let best = null, bestScore = 0;
        for (const [c, v] of votes) {
            if (c.shingles.size < this.CAMPAIGN_MIN_SHINGLES) continue;
            const score = v / (shingles.size + c.shingles.size - v);
            if (score > bestScore) { bestScore = score; best = c; }
        }
        return bestScore >= this.CAMPAIGN_SIMILARITY ? best : null;
    },

    _campaignDrop(cluster) {
        const st = this._campaignState();
        st.clusters.delete(cluster);
        for (const k of cluster.keys) {
            if (st.byKey.get(k) === cluster) st.byKey.delete(k);
        }
        for (const s of cluster.shingles) {
            const owners = st.byShingle.get(s);
            if (!owners) continue;
            owners.delete(cluster);
            if (owners.size === 0) st.byShingle.delete(s);
        }
    },

    _campaignEvict(now) {
        const st = this._campaignState();
        const idle = this.CAMPAIGN_WINDOW_MS * 2;
        for (const c of st.clusters) {
            if (now - c.last >= idle) this._campaignDrop(c);
        }
        if (st.clusters.size < this.CAMPAIGN_MAX_CLUSTERS) return;
        let oldest = null;
        for (const c of st.clusters) {
            if (!oldest || c.last < oldest.last) oldest = c;
        }
        if (oldest) this._campaignDrop(oldest);
    },

    checkCampaign(content, pubkey, createdAtMs, now) {
        const none = { flood: false };
        const tokens = this._campaignTokens(content);
        const text = tokens.join(' ');
        if (text.length < this.CAMPAIGN_MIN_LENGTH) return none;
        const t = typeof now === 'number' ? now : Date.now();
        const created = typeof createdAtMs === 'number' && createdAtMs > 0 ? createdAtMs : t;
        const key = this._hashContent(text);
        const shingles = this._campaignShingles(tokens);
        const st = this._campaignState();

        let cluster = this._campaignMatch(key, shingles);
        if (!cluster) {
            if (st.clusters.size >= this.CAMPAIGN_MAX_CLUSTERS) this._campaignEvict(t);
            cluster = { keys: new Set(), shingles, hits: [], last: t };
            st.clusters.add(cluster);
            for (const s of shingles) {
                let owners = st.byShingle.get(s);
                if (!owners) { owners = new Set(); st.byShingle.set(s, owners); }
                owners.add(cluster);
            }
        }
        if (!cluster.keys.has(key)) {
            cluster.keys.add(key);
            st.byKey.set(key, cluster);
        }
        cluster.last = t;

        const W = this.CAMPAIGN_WINDOW_MS;
        const hits = cluster.hits.filter(h => t - h.at <= W);
        hits.push({ pubkey: pubkey || '', at: t, created });
        if (hits.length > this.CAMPAIGN_MAX_HITS) hits.splice(0, hits.length - this.CAMPAIGN_MAX_HITS);
        cluster.hits = hits;

        let copies = 0;
        for (const h of hits) {
            if (Math.abs(h.at - t) > W && Math.abs(h.created - created) > W) continue;
            copies++;
        }
        return { flood: copies > this.CAMPAIGN_ALLOWANCE };
    },

    isAutoMuted(pubkey) {
        if (!pubkey || !this.autoMutedPubkeys) return false;
        const until = this.autoMutedPubkeys.get(pubkey);
        if (until === undefined) return false;
        if (Date.now() < until) return true;
        this.autoMutedPubkeys.delete(pubkey);
        return false;
    },

    autoMute(pubkey) {
        if (!pubkey || pubkey === this.pubkey) return false;
        if (this.isFriend?.(pubkey)) return false;
        if (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pubkey)) return false;
        if (!this.autoMutedPubkeys) this.autoMutedPubkeys = new Map();
        const fresh = !this.isAutoMuted(pubkey);
        this.autoMutedPubkeys.set(pubkey, Date.now() + this.AUTO_MUTE_MS);
        if (!fresh) return false;
        if (typeof this.hideMessagesFromBlockedUser === 'function') this.hideMessagesFromBlockedUser(pubkey);
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
        if (typeof this._persistDedupSets === 'function') this._persistDedupSets();
        return true;
    },
    isFlooding(pubkey, channel) {
        const channelTracking = this.floodTracking.get(channel);
        if (!channelTracking) return false;

        const tracking = channelTracking.get(pubkey);
        if (!tracking) return false;

        if (tracking.blocked) {
            const now = Date.now();
            if (now < tracking.blockedUntil) {
                return true;
            } else {
                tracking.blocked = false;
                tracking.blockedUntil = null;
            }
        }

        return false;
    },

    _trackPubkeyMessage(pubkey, eventId, silent) {
        if (!WOT_SPAM_GATE || !pubkey || !eventId || this.trustedPubkeys.has(pubkey)) return;
        let ids = this.pubkeyMsgIds.get(pubkey);
        if (!ids) {
            ids = new Set();
            this.pubkeyMsgIds.set(pubkey, ids);
            if (this.pubkeyMsgIds.size > 20000) {
                this.pubkeyMsgIds.delete(this.pubkeyMsgIds.keys().next().value);
            }
        }
        ids.add(eventId);
        if (ids.size >= 2) {
            this.pubkeyMsgIds.delete(pubkey);
            this.trustedPubkeys.add(pubkey);
            if (this.trustedPubkeys.size > 50000) {
                this.trustedPubkeys.delete(this.trustedPubkeys.values().next().value);
            }
            // Trust survives reloads via the meta store.
            if (typeof this._persistDedupSets === 'function') this._persistDedupSets();
            if (!silent) this._revealGatedPubkey(pubkey);
        }
    },

    _emojiSourceHidden(pubkey, nym, content, opts) {
        const pk = typeof pubkey === 'string' ? pubkey : '';
        if (!pk || pk === this.pubkey) return false;
        if (this.blockedUsers && this.blockedUsers.has(pk)) return true;
        const o = opts || {};
        const author = nym || (typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pk) : '');
        if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(pk, author)) return true;
        const probe = {
            id: typeof o.id === 'string' ? o.id : '', pubkey: pk, author, content: typeof content === 'string' ? content : '', isPM: o.pm === true,
            quoted: Array.isArray(o.quoted) ? o.quoted : [], people: Array.isArray(o.people) ? o.people : []
        };
        if (typeof this.isContentHidden === 'function') {
            if (this.isContentHidden(probe)) return true;
            if (o.msg && typeof o.msg === 'object' && !o.msg.isOwn && this.isContentHidden(o.msg)) return true;
        }
        return o.pm !== true && this._wotGated(pk);
    },

    _channelEmojiHidden(event, nym) {
        if (!event || typeof event !== 'object' || event.pubkey === this.pubkey) return false;
        const tags = Array.isArray(event.tags) ? event.tags : [];
        const editTag = tags.find((t) => Array.isArray(t) && t[0] === 'edit' && typeof t[1] === 'string' && t[1]);
        const content = typeof this._channelDisplayContent === 'function' ? this._channelDisplayContent(event) : (typeof event.content === 'string' ? event.content : '');
        if (typeof this._quietMessage === 'function' && (this._quietMessage({ pubkey: event.pubkey, id: event.id }) || (editTag && this._quietMessage({ pubkey: event.pubkey, id: editTag[1] })))) return true;
        return this._emojiSourceHidden(event.pubkey, nym, content, {
            id: editTag ? editTag[1] : (typeof event.id === 'string' ? event.id : ''),
            quoted: typeof this._quotedFromTags === 'function' ? this._quotedFromTags(tags) : [],
            people: typeof this._botAskerOf === 'function' ? this._botAskerOf(event) : undefined
        });
    },

    _holdEmojiTags(msg, tags) {
        if (!msg || !Array.isArray(tags)) return;
        const held = Array.isArray(msg.heldTags) ? msg.heldTags.slice() : [];
        for (const t of tags) {
            if (held.length >= 24) break;
            if (!Array.isArray(t) || (t[0] !== 'emoji' && t[0] !== 'imeta') || !t.every((x) => typeof x === 'string')) continue;
            const sig = JSON.stringify(t);
            if (!held.some((h) => JSON.stringify(h) === sig)) held.push(t.slice(0, 8));
        }
        if (held.length) msg.heldTags = held;
    },

    _releaseHeldTags() {
        const stores = [[this.messages, 'channel'], [this.pmMessages, 'pm']];
        for (const [store, kind] of stores) {
            if (!store || typeof store.forEach !== 'function') continue;
            store.forEach((list, key) => {
                if (!Array.isArray(list)) return;
                let released = false;
                for (const m of list) {
                    if (!m || !Array.isArray(m.heldTags) || !m.heldTags.length) continue;
                    if (this._emojiSourceHidden(m.pubkey, m.isPM ? '' : (m.author || ''), m.content, { pm: !!m.isPM, msg: m })) continue;
                    if (typeof this.ingestEmojiTags === 'function') this.ingestEmojiTags(m.heldTags);
                    if (typeof this.ingestImetaTags === 'function') this.ingestImetaTags(m.heldTags);
                    delete m.heldTags;
                    released = true;
                }
                if (!released) return;
                if (kind === 'pm' && typeof this.persistPMMessages === 'function') this.persistPMMessages(key);
                else if (kind === 'channel' && typeof this.persistChannelMessages === 'function') this.persistChannelMessages(key);
            });
        }
    },

    _wotGated(pubkey) {
        return WOT_SPAM_GATE && !!pubkey && pubkey !== this.pubkey && this._clientGatesActive() &&
            !this.isFriend(pubkey) && !this.nymchatPubkeys.has(pubkey) && this._isPubkeyGated(pubkey);
    },

    _isPubkeyGated(pubkey) {
        if (this.verifiedDeveloper && pubkey === this.verifiedDeveloper.pubkey) return false;
        if (this.verifiedBotPubkeys && this.verifiedBotPubkeys.has(pubkey)) return false;
        return !this.trustedPubkeys.has(pubkey);
    },

    _markNymchatPubkey(pubkey) {
        if (!pubkey || this.nymchatPubkeys.has(pubkey)) return;
        this.nymchatPubkeys.add(pubkey);
        if (this.nymchatPubkeys.size > 5000) {
            this.nymchatPubkeys = new Set(Array.from(this.nymchatPubkeys).slice(-4000));
        }
        if (typeof this._persistDedupSets === 'function') this._persistDedupSets();
        this._revealGatedPubkey(pubkey);
    },

    _revealGatedPubkey(pubkey) {
        const currentKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        this.messages.forEach((msgs, key) => {
            let hadGated = false;
            let maxTime = 0;
            for (const m of msgs) {
                if (m.pubkey === pubkey && m._spamGated) {
                    m._spamGated = false;
                    hadGated = true;
                    const t = (m.created_at || 0) * 1000;
                    if (t > maxTime) maxTime = t;
                }
            }
            if (!hadGated) return;
            if (typeof this._unreadStale === 'function') this._unreadStale();
            if (maxTime > (this.channelLastActivity.get(key) || 0)) {
                this.channelLastActivity.set(key, maxTime);
            }
            if (!this.inPMMode && key === currentKey) {
                for (const m of msgs) {
                    if (m.pubkey === pubkey) this.displayMessage(m);
                }
                if (typeof this.clearUnreadCount === 'function') this.clearUnreadCount(key);
            } else {
                this.channelDOMCache.delete(key);
                if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(key);
            }
            if (this.geohashMap && key.startsWith('#') &&
                this.isValidGeohash && this.isValidGeohash(key.substring(1))) {
                this._scheduleGeohashMapUpdate();
            }
        });
    },

    _fm() {
        if (!this._fmGate && typeof window !== 'undefined' && window.NymFirstMsg) this._fmGate = window.NymFirstMsg.create();
        return this._fmGate || null;
    },

    _fmExempt(pk) {
        if (!pk || pk === this.pubkey) return true;
        if (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pk)) return true;
        if (this.verifiedDeveloper && pk === this.verifiedDeveloper.pubkey) return true;
        if (typeof this.isFriend === 'function' && this.isFriend(pk)) return true;
        if (typeof this.attestedTier === 'function' && this.attestedTier(pk)) return true;
        if (this.pmConversations && typeof this.pmConversations.has === 'function' && this.pmConversations.has(pk)) return true;
        if (this._anonOwnKeys && this._anonOwnKeys.has(pk)) return true;
        return typeof this._unreadOwnKeys === 'function' && this._unreadOwnKeys().has(pk);
    },

    _fmHeldPk(pk) {
        if (this.firstMsgFilter !== true || typeof pk !== 'string' || !pk) return false;
        const g = this._fm();
        if (!g || g.isKnown(pk)) return false;
        return !this._fmExempt(pk);
    },

    _fmHeld(m) {
        if (this.firstMsgFilter !== true || !m || m.isOwn || m.isPM || m.isGroup || m.isMesh || m.isNotice || m.nymClient) return false;
        if (!m.geohash && !m.channel) return false;
        return this._fmHeldPk(m.pubkey);
    },

    _fmNymchatEvent(event, verify) {
        const M = typeof window !== 'undefined' ? window.NymFirstMsg : null;
        if (!M || !event || typeof event.pubkey !== 'string') return false;
        let verified = !!(typeof this.attestedTier === 'function' && this.attestedTier(event.pubkey));
        if (!verified && verify && typeof this.verifyAttestBadge === 'function' && Array.isArray(event.tags)) {
            const name = this.ATTEST_BADGE_TAG || 'nymattest';
            const t = event.tags.find((x) => Array.isArray(x) && x[0] === name);
            verified = !!(t && typeof t[1] === 'string' && this.verifyAttestBadge(t[1], event.pubkey));
        }
        return M.nymchatSender(event.tags, verified, typeof this.validatedPowBits === 'function' ? this.validatedPowBits(event) : 0);
    },

    _fmNote(pk, id, at, room, nymchat) {
        const g = this._fm();
        if (!g) return;
        const nym = nymchat === true || !!(typeof this.attestedTier === 'function' && this.attestedTier(pk));
        const r = g.admit(pk, id, at, nym);
        if (r === 'first' || r === 'promoted' || r === 'nymchat') this._fmSave();
        if (r === 'first') this._fmNoteRoom(pk, room);
        if (r !== 'promoted' && !(r === 'nymchat' && this._fmRooms && this._fmRooms.has(pk))) return;
        this._cfVersion = (this._cfVersion || 0) + 1;
        this._cfHoldBumps = (this._cfHoldBumps || 0) + 1;
        this._fmQueueReveal(pk);
    },

    _fmNoteRoom(pk, room) {
        if (!pk || !room) return;
        if (!this._fmRooms) this._fmRooms = new Map();
        let set = this._fmRooms.get(pk);
        if (!set) {
            set = new Set();
            this._fmRooms.set(pk, set);
            const g = this._fm();
            const max = g ? g.limits.pendingMax : 2000;
            if (this._fmRooms.size > max) {
                for (const k of Array.from(this._fmRooms.keys())) {
                    if (this._fmRooms.size <= max) break;
                    if (k !== pk && !(g && g.isPending(k))) this._fmRooms.delete(k);
                }
                while (this._fmRooms.size > max) this._fmRooms.delete(this._fmRooms.keys().next().value);
            }
        }
        set.add(room);
    },

    _fmHeldAt(key) {
        if (this.firstMsgFilter !== true || !this.messages) return 0;
        const list = this.messages.get(key);
        if (!Array.isArray(list)) return 0;
        let at = 0;
        for (const m of list) {
            if (!m || !this._fmHeld(m)) continue;
            const t = Math.max(m.created_at || 0, m._originalCreatedAt || 0);
            if (t > at) at = t;
        }
        return at;
    },

    _fmCovers(key, ms) {
        if (!(ms > 0)) return false;
        const at = this._fmHeldAt(key);
        return at > 0 && at * 1000 >= ms;
    },

    _fmQueueReveal(pk) {
        if (!this._fmRevealSet) this._fmRevealSet = new Set();
        this._fmRevealSet.add(pk);
        if (!this._fmRevealTimer) this._fmRevealTimer = setTimeout(() => this._fmReveal(), 250);
    },

    _fmReveal() {
        this._fmRevealTimer = null;
        const pks = this._fmRevealSet;
        this._fmRevealSet = null;
        if (!pks || !pks.size) return;
        const keys = this._fmShow(pks);
        if (!keys.length) return;
        let here = false;
        let geo = false;
        for (const key of keys) {
            if (typeof this.persistChannelMessages === 'function') this.persistChannelMessages(key);
            if (typeof this._cnRenderMentionBadge === 'function') this._cnRenderMentionBadge(key);
            if (typeof this._cnUpdateFabs === 'function') this._cnUpdateFabs(key);
            if (this.geohashMap && this.isValidGeohash && this.isValidGeohash(key.slice(1))) geo = true;
            if (typeof this._channelIsOnScreen === 'function' && this._channelIsOnScreen(key)) { here = true; continue; }
            if (this._cvActive && typeof this._cvListForKey === 'function' && this._cvListForKey(key)) here = true;
            if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(key);
        }
        if (here && typeof this._refreshAllThreadIndicators === 'function') this._refreshAllThreadIndicators();
        if (geo && typeof this._scheduleGeohashMapUpdate === 'function') this._scheduleGeohashMapUpdate();
        if (typeof this._psSchedule === 'function') this._psSchedule();
    },

    _fmShow(pks) {
        const out = [];
        if (!this.messages) return out;
        const cur = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
        let rooms = null;
        if (pks) {
            rooms = new Set();
            for (const pk of pks) {
                const set = this._fmRooms && this._fmRooms.get(pk);
                if (!set) { rooms = null; break; }
                for (const k of set) rooms.add(k);
            }
            for (const pk of pks) if (this._fmRooms) this._fmRooms.delete(pk);
        }
        const visit = (msgs, key) => {
            if (!Array.isArray(msgs) || !msgs.length) return;
            const hits = [];
            for (const m of msgs) {
                if (m && !m.isOwn && (!pks || pks.has(m.pubkey)) && !this.isContentHidden(m)) hits.push(m);
            }
            if (!hits.length) return;
            out.push(key);
            if (pks && key.startsWith('#') && this.channels && !this.channels.has(key.slice(1))
                && typeof this.addChannelToList === 'function'
                && !(typeof this.isChannelBlocked === 'function' && this.isChannelBlocked(key.slice(1), key.slice(1)))) {
                this.addChannelToList(key.slice(1), key.slice(1));
            }
            if (pks && this.channelLastActivity) {
                let newest = 0;
                for (const m of hits) newest = Math.max(newest, (m.created_at || 0) * 1000);
                if (newest > (this.channelLastActivity.get(key) || 0)) {
                    this.channelLastActivity.set(key, newest);
                    if (typeof this._scheduleChannelSort === 'function') this._scheduleChannelSort();
                }
                if (typeof this.updateUserPresence === 'function') {
                    for (const m of hits) {
                        if (m.pubkey && m.pubkey !== this.pubkey) this.updateUserPresence(m.author, m.pubkey, m.channel, m.geohash, m.created_at);
                    }
                }
            }
            const open = this._cvActive
                ? !!(typeof this._cvListForKey === 'function' && this._cvListForKey(key))
                : (!this.inPMMode && key === cur);
            if (!open) {
                if (this.channelDOMCache && typeof this.channelDOMCache.delete === 'function') this.channelDOMCache.delete(key);
                return;
            }
            const drawn = (id) => typeof document !== 'undefined' && typeof document.querySelector === 'function'
                && /^[0-9a-zA-Z_-]+$/.test(String(id || '')) && !!document.querySelector(`.message[data-message-id="${id}"]`);
            for (const m of hits) {
                if (drawn(m.id)) continue;
                m.isHistorical = true;
                this.displayMessage(m);
            }
        };
        if (rooms) {
            for (const k of rooms) visit(this.messages.get(k), k);
        } else {
            this.messages.forEach(visit);
        }
        return out;
    },

    _fmSave(now) {
        if (this._cacheDisabled || typeof this._cachePut !== 'function') return;
        if (this._fmSaveTimer) {
            if (!now) return;
            clearTimeout(this._fmSaveTimer);
        }
        const run = () => {
            this._fmSaveTimer = null;
            const g = this._fm();
            if (!g) return;
            g.prune(Math.floor(Date.now() / 1000));
            this._cachePut('meta', { key: 'firstMsgGate', data: g.toJSON() });
        };
        if (now) run();
        else this._fmSaveTimer = setTimeout(run, 15000);
    },

    _fmHydrate(keys) {
        const g = this._fm();
        if (!g) return;
        const nowSec = Math.floor(Date.now() / 1000);
        const seen = [];
        const rooms = [];
        for (const key of keys || []) {
            for (const m of (this.messages && this.messages.get(key)) || []) {
                if (!m || m.isOwn || !m.pubkey || m.pubkey === this.pubkey || !m.id || m.isPM || m.isGroup) continue;
                seen.push(m);
                rooms.push(key);
            }
        }
        const saved = this._fmSaved;
        this._fmSaved = null;
        if (this._fmLoaded || (saved && typeof saved === 'object')) {
            if (!this._fmLoaded) g.load(saved);
            for (const m of seen) g.admit(m.pubkey, m.id, m.created_at, m.nymClient === true);
            for (let i = 0; i < seen.length; i++) if (g.isPending(seen[i].pubkey)) this._fmNoteRoom(seen[i].pubkey, rooms[i]);
        } else {
            g.seed(seen.map((m) => m.pubkey), nowSec);
            if (this.trustedPubkeys) g.seed(Array.from(this.trustedPubkeys), nowSec);
        }
        this._fmLoaded = true;
        g.prune(nowSec);
        this._cfVersion = (this._cfVersion || 0) + 1;
        this._cfHoldBumps = (this._cfHoldBumps || 0) + 1;
        this._fmSave(true);
    },

    _fmRefreshView() {
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged({ force: true });
        if (this.geohashMap && typeof this._scheduleGeohashMapUpdate === 'function') this._scheduleGeohashMapUpdate();
        if (typeof this._refreshRenderedVisibility === 'function') this._refreshRenderedVisibility();
        this._fmShow(null);
        if (typeof this._psSchedule === 'function') this._psSchedule();
    },

    _bitchatActionFor(message) {
        const A = window.NymBitchatActions;
        const content = message && message.content;
        if (!A || typeof content !== 'string' || content.trimStart().charCodeAt(0) !== 42) return null;
        let sender = null;
        if (message.isOwn) sender = this.nym;
        else if (message.isPM) {
            const u = this.users && this.users.get(message.pubkey);
            const convo = this.pmConversations && this.pmConversations.get(message.conversationPubkey || message.pubkey);
            const known = (u && u.nym) || (convo && convo.nym) || null;
            sender = known && !(typeof this._isPlaceholderNym === 'function' && this._isPlaceholderNym(known)) ? this.parseNymFromDisplay(known) : null;
        } else sender = message.author;
        const parsed = A.parse(content, { sender, isPM: !!message.isPM });
        if (!parsed) return null;
        const me = typeof this._wireNym === 'function' ? this._wireNym(this.pubkey, this.nym) : A.stripSuffix(this.nym);
        const oneToOne = !!message.isPM && !message.isGroup;
        parsed.mentioned = !message.isOwn && !oneToOne && A.mentions(parsed.target, { me, suffix: this.pubkey ? this.pubkey.slice(-4) : '', isPM: oneToOne });
        parsed.targetPubkey = parsed.target ? A.resolve(parsed.target, {
            bySuffix: (name, sfx) => {
                const pk = typeof this._mentionPubkey === 'function' ? this._mentionPubkey(name, sfx) : null;
                return pk ? { pubkey: pk } : null;
            },
            participants: /#[0-9a-f]{4}$/i.test(parsed.target) ? [] : this._emoteParticipants(message)
        }) : null;
        return parsed;
    },

    _emoteParticipants(message) {
        const out = [];
        const seen = new Set();
        const add = (pk, nym) => {
            if (typeof pk !== 'string' || !nym || seen.has(pk)) return;
            seen.add(pk);
            out.push({ pubkey: pk, nym: String(nym) });
        };
        const known = (pk) => { const u = this.users && this.users.get(pk); return u && u.nym; };
        if (this.pubkey && this.nym) add(this.pubkey, this.nym);
        if (message.isPM && !message.isGroup && message.conversationPubkey) add(message.conversationPubkey, known(message.conversationPubkey));
        const list = typeof this._threadListForMessage === 'function' ? this._threadListForMessage(message) : null;
        if (Array.isArray(list)) {
            for (let i = list.length - 1, n = 0; i >= 0 && n < 1000; i--, n++) {
                const m = list[i];
                if (m && m.pubkey) add(m.pubkey, m.author || known(m.pubkey));
            }
        }
        return out;
    },

    _emoteActorHtml(message, nameHtml) {
        const pk = String(message.pubkey || '');
        if (!/^[0-9a-f]{64}$/i.test(pk)) return nameHtml;
        return `<span class="nm-mention nm-actor" data-mention-pubkey="${this.escapeHtml(pk.toLowerCase())}">${nameHtml}</span>`;
    },

    isMentioned(content) {
        const NP = window.NymNickParse;
        if (!content || !this.nym || !NP) return false;
        const r = NP.selfMention(content, NP.baseOf({ nym: this.nym, pubkey: this.pubkey }), this.pubkey, (name, sfx) => !!this._mentionPubkey(name, sfx));
        if (r.mentioned || r.quoted) return true;
        const A = window.NymBitchatActions;
        return !!(A && content.trimStart().charCodeAt(0) === 42 && A.targetsMe(content, { me: NP.baseOf({ nym: this.nym, pubkey: this.pubkey }), suffix: this.pubkey ? this.pubkey.slice(-4) : '' }));
    },

    isDuplicateMessage(message) {
        const displayChannel = message.geohash ? `#${message.geohash}` : message.channel;
        const channelMessages = this.messages.get(displayChannel) || [];
        return channelMessages.some(m =>
            m.id === message.id ||
            (m.content === message.content &&
                m.pubkey === message.pubkey &&
                Math.abs(m.timestamp - message.timestamp) < 2000)
        );
    },

    _noteOwnHidden(message) {
        if (!message || message._cfNoticed || message.isHistorical) return;
        const ms = typeof this._messageMs === 'function' ? this._messageMs(message) : (message.created_at || 0) * 1000;
        if (!message._optimistic && !(ms > 0 && Date.now() - ms < 30000)) return;
        if (!this.hasBlockedKeyword(message.content, '', message.pubkey)) return;
        message._cfNoticed = true;
        const tx = (t, v) => (typeof this._gx === 'function' ? this._gx(t, v) : (v ? t.replace('{reason}', v.reason) : t));
        this.displaySystemMessage(tx('Your message {reason} and was hidden locally. It was still sent.', { reason: tx('matched one of your blocked keywords') }));
    },

    _countArrivedUnread(storageKey, message, exists) {
        if (!message || exists) return;
        if (this._unreadRootLanded(storageKey, message)) {
            if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(storageKey);
            return;
        }
        if (message.isOwn) return;
        if (typeof this._unreadOwnKey === 'function' && this._unreadOwnKey(message.pubkey)) return;
        if (this.isContentHidden(message)) return;
        const lastRead = (this.channelLastRead && this.channelLastRead.get(storageKey)) || 0;
        if ((message.created_at || 0) <= lastRead) return;
        if (message.isHistorical) {
            if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(storageKey);
            return;
        }
        this.updateUnreadCount(storageKey, message.created_at);
    },

    _unreadRootLanded(storageKey, message) {
        if (!message.id || !(typeof this.threadsEnabled === 'function' && this.threadsEnabled())) return false;
        const list = this.messages && this.messages.get(storageKey);
        if (!Array.isArray(list) || list.length < 2) return false;
        const memo = this._unreadMemo ? this._unreadMemo.get(list) : null;
        const idx = memo && typeof this._msgIndexOf === 'function' ? this._msgIndexOf(list) : null;
        if (memo && memo.view && idx && memo.idx === idx) return memo.view.track.roots.has(message.id);
        for (const m of list) if (m && m !== message && m.threadRoot === message.id) return true;
        return false;
    },

    _applyPendingEdit(message) {
        if (!message || !this.editedMessages) return false;
        const editLookupId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
        const pendingEdit = (message.pubkey && this.editedMessages.get(`${message.pubkey}:${editLookupId}`))
            || this.editedMessages.get(editLookupId);
        if (!pendingEdit || pendingEdit.senderPubkey !== message.pubkey) return;
        const editAt = pendingEdit.editAt || (pendingEdit.timestamp ? Math.floor(pendingEdit.timestamp.getTime() / 1000) : 0);
        const T = window.NymChatTools;
        const cand = { text: pendingEdit.newContent, at: editAt, id: pendingEdit.editEventId || '' };
        const verdict = T ? T.editVerdict(T.editHead(message), cand, message.created_at) : 'apply';
        if (verdict === 'invalid' || verdict === 'same') return false;
        if (verdict === 'stale') {
            if (typeof this._noteStaleEdit === 'function') this._noteStaleEdit(message, cand.text, cand.at);
            return false;
        }
        if (typeof this._noteEdit === 'function' && message.content !== pendingEdit.newContent) {
            this._noteEdit(message, pendingEdit.newContent, editAt);
        }
        message.content = pendingEdit.newContent;
        message.isEdited = true;
        message.editAt = cand.at;
        message.editId = cand.id;
        if (typeof this._noteStaleEdit === 'function' && Array.isArray(pendingEdit.stale)) {
            for (const s of pendingEdit.stale) {
                if (T && T.editVerdict(null, s, message.created_at) === 'invalid') continue;
                this._noteStaleEdit(message, s.text, s.at);
            }
        }
        return true;
    },

    _copyEditState(from, to) {
        to.content = from.content;
        to.isEdited = true;
        to.editAt = from.editAt;
        to.editId = from.editId;
    },

    _syncEditCopies(key, message) {
        const T = window.NymChatTools;
        const list = this.messages.get(key);
        if (!T || !list || !message.id) return;
        const idx = typeof this._msgIndexOf === 'function' ? this._msgIndexOf(list) : null;
        const hit = idx && !idx.clash ? idx.map.get(message.id) : list.find((m) => m && m !== message && m.id === message.id);
        const stored = hit && hit !== message && hit.id === message.id && hit.pubkey === message.pubkey ? hit : null;
        if (!stored) return;
        if (T.newerCopy(message, stored)) this._copyEditState(stored, message);
        else if (T.newerCopy(stored, message)) {
            this._copyEditState(message, stored);
            this.persistChannelMessages(key);
            this.updateMessageInDOM(stored.id, stored.content);
        }
    },

    _placeMessageEl(container, messageEl, message, _dedupeId) {
        if (this._bulkAppending) {
            (this._bulkContainer || container).appendChild(messageEl);
            if (this._bulkDomIds) this._bulkDomIds.add(_dedupeId);
        } else {
            const msgCreatedAt = this._orderAt(message);
            const msgOrderMs = this._orderMs(message);
            const msgHasMs = Number.isFinite(msgOrderMs) && msgOrderMs > msgCreatedAt * 1000;
            const msgMs = msgHasMs ? msgOrderMs : 0;
            const msgSeq = message._seq || 0;

            const lastTimestamped = this._lastTimestampedEl(container);
            if (!lastTimestamped || this._msgSortsAfter(lastTimestamped, msgCreatedAt, msgHasMs, msgMs, msgSeq)) {
                container.appendChild(messageEl);
            } else {
                const allTimestamped = container.querySelectorAll('[data-created-at]');
                let insertBefore = null;
                for (let i = allTimestamped.length - 1; i >= 0; i--) {
                    const cursor = allTimestamped[i];
                    if (this._msgSortsAfter(cursor, msgCreatedAt, msgHasMs, msgMs, msgSeq)) break;
                    insertBefore = cursor;
                }

                if (insertBefore && insertBefore.parentNode) {
                    insertBefore.parentNode.insertBefore(messageEl, insertBefore);
                } else {
                    container.appendChild(messageEl);
                }
            }
        }
    },

    displayMessage(message) {
        if (this.deletedEventIds.has(message.id) ||
            (message.nymMessageId && this.deletedEventIds.has(message.nymMessageId)) ||
            (typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(message))) {
            return;
        }
        if (typeof this._consumePendingDeletion === 'function' && this._consumePendingDeletion(message)) {
            return;
        }

        if (this._applyPendingEdit(message) && message.isPM && message.conversationKey && !message._threadRender) {
            this.persistPMMessages(message.conversationKey);
        }

        if (message.blocked) {
            return;
        }

        if (typeof this._ctHidden === 'function' && this._ctHidden(message)) {
            return;
        }

        // Column view routes each message to its own column; null means no open column for it.
        let _cvContainer = null;

        // Thread panel rendering: the message is already stored and routed (threads.js).
        const _threadRender = message._threadRender === true;
        const _threadTarget = _threadRender ? this._threadRenderTarget : null;
        if (_threadRender && !_threadTarget) return;

        if (_threadRender) {
            // Storage and view routing are skipped in thread render mode.
        } else if (message.isPM) {
            if (this._cvActive) {
                _cvContainer = this._cvListForKey(message.conversationKey);
                if (!_cvContainer) return;
            } else if (message.isGroup) {
                if (!this.inPMMode || this.currentGroup !== message.groupId) return;
                if (message.conversationKey !== this.getGroupConversationKey(this.currentGroup)) return;
            } else {
                if (!this.inPMMode || this.currentPM !== message.conversationPubkey) return;
                const currentConversationKey = this.getPMConversationKey(this.currentPM);
                if (message.conversationKey !== currentConversationKey) return;
            }
        } else {
            const storageKey = message.geohash ? `#${message.geohash}` : message.channel;

            const isGated = WOT_SPAM_GATE && this._clientGatesActive() && !message.isOwn && !this.isFriend(message.pubkey) &&
                !this.nymchatPubkeys.has(message.pubkey) &&
                this._isPubkeyGated(message.pubkey);

            if (!this.messages.has(storageKey)) {
                this.messages.set(storageKey, []);
            }

            const exists = this._msgListHas(this.messages.get(storageKey), message.id);
            if (exists) this._syncEditCopies(storageKey, message);
            const arrivedHidden = !message.isOwn && this.isContentHidden(message);
            if (!exists) {
                const msgTime = (message.created_at || 0) * 1000;
                const prevActivity = this.channelLastActivity.get(storageKey) || 0;
                if (!isGated && msgTime > prevActivity && !this.isContentHidden(message)) {
                    this.channelLastActivity.set(storageKey, msgTime);
                    if (typeof this._persistUnreadCounts === 'function') {
                        this._persistUnreadCounts();
                    }
                    if (typeof this._scheduleChannelSort === 'function') {
                        this._scheduleChannelSort();
                    }
                }

                // Binary insert by created_at, 'ms' stamp, then arrival sequence; no full re-sort per event.
                this._insertMessageSorted(this.messages.get(storageKey), message);

                const messages = this.messages.get(storageKey);
                const blockedArrival = !message.isOwn && this.blockedUsers && this.blockedUsers.has(message.pubkey);
                if (messages && (messages.length > this.channelMessageLimit || (blockedArrival && this._blockedOverCap(messages)))) {
                    const kept = this._storeTrim(messages, this.channelMessageLimit, m => m.id, true);
                    this.messages.set(storageKey, kept);
                    if (kept !== messages) {
                        this._chWinDropTrimmed(storageKey, messages, kept);
                        if (typeof this._applyPublicUnread === 'function' && (this.unreadCounts.get(storageKey) || 0) > 0) this._applyPublicUnread(storageKey);
                    }
                }

                if (typeof this._maybeRefreshZapNotif === 'function') {
                    this._maybeRefreshZapNotif(message.id);
                }

                this.persistChannelMessages(storageKey);

                if (!arrivedHidden && this.geohashMap && message.geohash && this.isValidGeohash && this.isValidGeohash(message.geohash)) {
                    this._scheduleGeohashMapUpdate();
                }
            }

            if (isGated) {
                message._spamGated = true;
                if (!exists && this._unreadRootLanded(storageKey, message) && typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(storageKey);
                return;
            }

            if (!exists && !arrivedHidden && typeof this._psSchedule === 'function') this._psSchedule();

            if (this._cvActive) {
                _cvContainer = this._cvListForKey(storageKey);
                if (!_cvContainer) {
                    this._countArrivedUnread(storageKey, message, exists);
                    return;
                }
                const seen = !arrivedHidden && this._cvMarkColumnRead(storageKey);
                if (!seen) {
                    this._countArrivedUnread(storageKey, message, exists);
                } else if (!this._bulkContainer && !message.isOwn && !message.isHistorical && message.geohash &&
                    message.id && /^[0-9a-f]{64}$/i.test(message.id) && this._channelReceiptOk(message) &&
                    typeof this.sendChannelReadReceipt === 'function') {
                    this.sendChannelReadReceipt(message.id, message.pubkey, message.geohash);
                }
            } else if (this.inPMMode) {
                // Leave the cached DOM alone; loadChannelMessages appends trailing new messages on switch back.
                this._countArrivedUnread(storageKey, message, exists);
                return;
            } else {
                const currentKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
                if (storageKey !== currentKey) {
                    // Same partial-cache strategy as the PM branch; no invalidation needed.
                    this._countArrivedUnread(storageKey, message, exists);
                    return;
                }
                // A collapsed thread reply is off screen, so it must not advance the read watermark.
                if (document.hidden) {
                    this._countArrivedUnread(storageKey, message, exists);
                } else if (!arrivedHidden && typeof this._markChannelRead === 'function' && message.created_at &&
                    !(typeof this._threadReplyHidden === 'function' && this._threadReplyHidden(message))) {
                    this._markChannelRead(storageKey, message.created_at);
                }

                // Public read receipts (kind 24421) only for messages the user can actually see.
                const canBeSeen = !document.hidden && !this.userScrolledUp && (!this._bulkContainer || this._bulkFill);
                if (canBeSeen && !message.isOwn && !message.isHistorical && message.geohash &&
                    message.id && /^[0-9a-f]{64}$/i.test(message.id) && this._channelReceiptOk(message) &&
                    typeof this.sendChannelReadReceipt === 'function') {
                    this.sendChannelReadReceipt(message.id, message.pubkey, message.geohash);
                }
            }
        }

        if (this.isContentHidden(message)) {
            if (message.isOwn && !_threadRender) this._noteOwnHidden(message);
            return;
        }

        // Thread replies update the root's reply row instead; replies with no local root render normally (threads.js).
        if (!_threadRender && message.threadRoot &&
            typeof this.threadsEnabled === 'function' && this.threadsEnabled() &&
            this._threadRootExistsFor(message)) {
            this._onThreadReplyArrived(message);
            return;
        }

        // Group messages use the shared nymMessageId so multi-relay duplicates are caught.
        const _dedupeId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
        if (_threadRender) {
            if (_threadTarget.querySelector(`[data-message-id="${_dedupeId}"]`)) return;
        } else if (this._bulkDomIds ? this._bulkDomIds.has(_dedupeId) : document.querySelector(`[data-message-id="${_dedupeId}"]`)) {
            return;
        }

        const container = _threadTarget || _cvContainer || document.getElementById('messagesContainer');

        if (!_threadRender && !_cvContainer && !this._bulkAppending && !message.isPM && !this.inPMMode &&
            this._chWinDetached(container.dataset.virtualScrollKey) && this._chWinHolds(container.dataset.virtualScrollKey, message)) {
            return;
        }

        if (!_threadRender && !_cvContainer && !this._bulkAppending && !message.isPM && !this.inPMMode && this._chWinAbove(container, message)) {
            return;
        }

        // An open thread view owns its container; conversation messages stay stored-only until it closes.
        if (!_threadRender && typeof this._threadViewOccupies === 'function' &&
            this._threadViewOccupies(container)) {
            return;
        }

        // Only the incremental path needs to clear the shimmer or "no messages" note.
        if (!this._bulkAppending && (container._skelTimer || container._emptyNote)) this._clearMessageSkeleton(container);

        if (message.isNotice) {
            const noticeEl = document.createElement('div');
            noticeEl.className = 'system-message group-notice';
            noticeEl.dataset.messageId = _dedupeId;
            noticeEl.dataset.timestamp = message.timestamp.getTime();
            noticeEl.dataset.createdAt = this._orderAt(message);
            noticeEl.dataset.ms = this._orderMsForDom(message);
            noticeEl.dataset.seq = message._seq || 0;
            const named = (message.people || []).filter((pk) => typeof pk === 'string' && pk && pk !== this.pubkey);
            const shown = this.localizeCommandTokensIn(message.content || '');
            if (named.length) {
                noticeEl.dataset.people = named.join(',');
                noticeEl._feedLine = { content: shown, html: false, names: this._feedNames(named, false) };
                this._paintFeedLine(noticeEl);
            } else {
                this.renderNymText(noticeEl, shown);
            }
            this._placeMessageEl(container, noticeEl, message, _dedupeId);
            return;
        }

        // Clamp timestamp to now so messages never appear in the future.
        const _clampedMs = this._stableClampMs(message.id, message.timestamp.getTime());
        const displayTimestamp = _clampedMs === message.timestamp.getTime()
            ? message.timestamp : new Date(_clampedMs);

        const time = this.settings.showTimestamps ?
            this._rowTimeFormat('time', displayTimestamp).format(displayTimestamp) : '';

        const shopBlind = !!message._optimistic && message.pubkey !== this.pubkey;
        const userShopItems = shopBlind ? null : this.getUserShopItems(message.pubkey);
        const flairHtml = shopBlind ? '' : this.getFlairForUser(message.pubkey);
        const ringCls = shopBlind ? '' : this._ringClass(message.pubkey, userShopItems);
        const ringOff = shopBlind ? ' data-ring="off"' : '';
        const supporterBadge = userShopItems?.supporter ?
            this._supporterBadgeMarkup() : '';
        const friendBadge = !message.isOwn && this.isFriend(message.pubkey)
            ? '<span class="friend-badge" title="Friend"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" class="nm-msg-1"><circle cx="6" cy="5" r="2.5" /><path d="M 1.5 14 C 1.5 10.5 3.5 9 6 9 C 8.5 9 10.5 10.5 10.5 14" /><line x1="13" y1="6" x2="13" y2="10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /><line x1="11" y1="8" x2="15" y2="8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg></span>'
            : '';

        const messageEl = document.createElement('div');
        let deferFormat = false;

        // Own filtered messages get a system notice, since they were still sent to relays.
        const keywordHit = this.hasBlockedKeyword(message.content, message.isOwn ? '' : message.author, message.pubkey);
        const clientGates = this._clientGatesActive();
        const spamHit = clientGates && this.isSpamMessage(message.content);
        if (message.isOwn) {
            if (keywordHit || this.blockedUsers.has(message.pubkey)) {
                const reason = keywordHit ? 'matched one of your blocked keywords' : 'matched a block rule';
                this.displaySystemMessage(this.uiText(`Your message {reason} and was hidden locally. It was still sent.`, { reason }));
                return;
            }
            if (spamHit) {
                const escContent = this.escapeHtml(message.content);
                const html = `Your message was flagged by the spam filter and not shown to anyone but yourself. <button class="spam-false-positive-btn" data-action="reportSpamFalsePositive" data-spam-content="${escContent}">Report false positive</button>`;
                this.displaySystemMessage(html, 'system', { html: true, feed: true });
            }
        } else if (this.blockedUsers.has(message.pubkey) || keywordHit || spamHit) {
            return;
        }

        // Flood check is per channel, skipping PMs and historical messages.
        const channelToCheck = message.geohash || message.channel;
        if (clientGates && !message.isPM && !message.isHistorical && this.isFlooding(message.pubkey, channelToCheck)) {
            messageEl.className = 'message flooded';
        }

        const isMentioned = !message.isOwn && this.isMentioned(message.content);

        const bitchatAction = message.content.startsWith('/me ') ? null : this._bitchatActionFor(message);
        if (message.content.startsWith('/me ') || bitchatAction) {
            const actionMentioned = bitchatAction ? bitchatAction.mentioned : message.isPM
                ? (typeof this._gtGroupRowMentioned === 'function' && this._gtGroupRowMentioned(message))
                : isMentioned;
            messageEl.className = actionMentioned ? 'system-message me-message mentioned' : 'system-message me-message';
            messageEl.dataset.messageId = _dedupeId;
            messageEl.dataset.timestamp = displayTimestamp.getTime();
            messageEl.dataset.createdAt = this._orderAt(message);
            messageEl.dataset.ms = this._orderMsForDom(message);
            messageEl.dataset.seq = message._seq || 0;
            if (message.isGroup && message.groupId) messageEl.dataset.groupId = message.groupId;

            const cleanAuthor = this.resolveDisplayNym(message.pubkey, message.author);
            const authorFlairHtml = shopBlind ? '' : this.getFlairForUser(message.pubkey);
            const actionAvatarSrc = this.getAvatarUrl(message.pubkey);
            const safePk = this._safePubkey(message.pubkey);
            // Dim the suffix as everywhere else a nym is shown.
            const authorWithFlair = `<img src="${this.escapeHtml(actionAvatarSrc)}" class="avatar-message${ringCls}"${ringOff} data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">${this._emoteActorHtml(message, window.NymSuffix.sqHtml(cleanAuthor, this.getPubkeySuffix(message.pubkey)))}${authorFlairHtml}`;

            const actionContent = message.content.substring(4);

            // Mentions get avatar + flair from the formatter's ctx.mentionInfo pass.
            const formattedAction = bitchatAction ? window.NymBitchatActions.textHtml(bitchatAction, (t) => this.escapeHtml(t)) : this.formatMessage(actionContent);

            messageEl.innerHTML = `* ${authorWithFlair} ${formattedAction} *`;
        } else {
            const classes = ['message'];

            if (message.isOwn) {
                classes.push('self');
            } else if (message.isPM) {
                classes.push('pm');
                if (typeof this._gtGroupRowMentioned === 'function' && this._gtGroupRowMentioned(message)) classes.push('mentioned');
            } else if (isMentioned) {
                classes.push('mentioned');
            }

            if (userShopItems?.style) {
                classes.push(userShopItems.style);
            }
            if (userShopItems?.supporter) {
                classes.push('supporter-style');
            }
            if (Array.isArray(userShopItems?.cosmetics)) {
                userShopItems.cosmetics.forEach(c => {
                    if (c && c !== 'cosmetic-redacted') classes.push(c);
                });
            }

            messageEl.className = classes.join(' ');
            // PMs use nymMessageId as the stable shared key; gift wrap ids differ per recipient.
            messageEl.dataset.messageId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
            messageEl.dataset.author = this.resolveDisplayNym(message.pubkey, message.author);
            messageEl.dataset.pubkey = message.pubkey;
            messageEl.dataset.rawContent = message.content;
            messageEl.dataset.timestamp = displayTimestamp.getTime();
            messageEl.dataset.createdAt = this._orderAt(message);
            messageEl.dataset.ms = this._orderMsForDom(message);
            messageEl.dataset.seq = message._seq || 0;
            if (message.isPM) messageEl.dataset.isPM = '1';
            // NIP-13 committed target; a missing attribute means no nonce tag, distinct from a mined target.
            if (typeof message.powTarget === 'number') {
                messageEl.dataset.powTarget = String(message.powTarget);
            }
            if (message.isGroup && message.groupId) messageEl.dataset.groupId = message.groupId;

            const authorClass = message.isOwn ? 'self' : '';
            const userColorClass = this.getUserColorClass(message.pubkey);

            const verifiedBadge = message.senderVerified === false ? ''
                : this.isVerifiedDeveloper(message.pubkey)
                ? `<span class="verified-badge" data-tip="${this.verifiedDeveloper.title}">✓</span>`
                : (message.isBot || this.isVerifiedBot(message.pubkey))
                    ? '<span class="verified-badge" data-tip="Nymchat Bot">✓</span>'
                    : '';

            let _lockVerified = '';
            let _lockExtraClass = '';
            let _lockTitle = '';
            let _lockSvgInner = '';
            let _sv = message.senderVerified;
            if (typeof _sv === 'boolean') {
                if (message.isPM && message.nymMessageId) this._recordMsgVerification(message.nymMessageId, _sv);
            } else if (message.isPM && message.nymMessageId) {
                const _remembered = this._lookupMsgVerification(message.nymMessageId);
                if (typeof _remembered === 'boolean') _sv = _remembered;
            }
            if (_sv === true) {
                _lockVerified = 'true';
                _lockTitle = 'Cryptographically verified sender — tap for details';
                _lockSvgInner = '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><path d="M8.5 16.5l2.5 2.5 4.5-4.5"></path>';
            } else if (_sv === false) {
                _lockVerified = 'false';
                _lockExtraClass = ' unverified';
                _lockTitle = 'Unverified sender — tap for details';
                _lockSvgInner = '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><path d="M9.5 14l5 5"></path><path d="M14.5 14l-5 5"></path>';
            } else if (message.isPM) {
                _lockVerified = 'unknown';
                _lockExtraClass = ' unknown';
                _lockTitle = 'Sender verification unknown — tap for details';
                _lockSvgInner = '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><path d="M9.6 14.6a2.4 2.4 0 0 1 3.6 2c0 1-1.2 1.4-1.2 2.4"></path><path d="M12 21.2v.01"></path>';
            }
            const mkLock = (layoutClass) => _lockVerified === '' ? '' :
                `<span class="crypto-verified-badge ${layoutClass}${_lockExtraClass}" data-action="showVerificationInfo" data-verified="${_lockVerified}" title="${_lockTitle}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${_lockSvgInner}</svg></span>`;
            if (_lockVerified !== '') messageEl.dataset.senderVerified = _lockVerified;

            // Separate badge: the lock is authentication, the shield confidentiality, and they are orthogonal.
            const _pqState = this._pqBadgeState(message);
            if (_pqState) messageEl.dataset.pqEncrypted = _pqState;
            const mkPqBadge = (layoutClass) => this._pqBadgeSpan(_pqState, layoutClass);
            const meshGlyph = (layoutClass) => typeof this._meshGlyphSpan === 'function' ? this._meshGlyphSpan(message, layoutClass) : '';

            // PMs use nymMessageId (UUID) as the shared reaction key, so accept those too.
            const isValidEventId = (message.isPM && message.nymMessageId)
                || (message.id && /^[0-9a-f]{64}$/i.test(message.id));
            const reactionMsgId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
            const canHover = this._canHover();

            const hoverButtons = isValidEventId && canHover && typeof this._hoverBarHtml === 'function'
                ? this._hoverBarHtml(reactionMsgId, {
                    content: !!message.content,
                    threadable: !!(typeof this.threadsEnabled === 'function' && this.threadsEnabled() && !_threadRender),
                })
                : '';

            const _botAuthored = !!(message.isBot || this.isVerifiedBot(message.pubkey));
            const _shown = this._shownContent(message);
            const _longHead = _botAuthored || typeof this._pmLongHead !== 'function' ? null : this._pmLongHead(message, _shown);
            const preformatted = _botAuthored || _longHead != null ? null : (this._fmtCache && this._fmtCache.get(_shown));
            let formattedContent;
            if (_longHead != null) {
                formattedContent = this._pmLongHtml(message, _shown, _longHead);
            } else if (preformatted != null) {
                formattedContent = preformatted;
            } else if (!_botAuthored && this._shouldDeferLiveFormat(message)) {
                formattedContent = this._placeholderContentHtml(_shown);
                deferFormat = true;
            } else {
                formattedContent = this.formatMessageWithQuotes(_shown, 0, _botAuthored, this._quotedOf(message));
            }
            if (_botAuthored) formattedContent = this._botFinishHtml(formattedContent, message);

            const baseNym = this.resolveDisplayNym(message.pubkey, message.author);
            const avatarSrc = this.getAvatarUrl(message.pubkey);
            const safePk2 = this._safePubkey(message.pubkey);
            const displayAuthorBase = `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${ringCls}"${ringOff} data-avatar-pubkey="${safePk2}" alt="" decoding="async" loading="lazy"><span class="nym-bracket">&lt;</span>${window.NymSuffix.sqHtml(baseNym, this.getPubkeySuffix(message.pubkey))}${flairHtml}`;
            let displayAuthor = displayAuthorBase; // string used in HTML
            let authorExtraClass = '';
            if (Array.isArray(userShopItems?.cosmetics) && userShopItems.cosmetics.includes('cosmetic-redacted')) {
                authorExtraClass = 'cosmetic-redacted';
            }

            const escapedAuthorBase = this.escapeHtml(baseNym);
            const authorWithHtml = window.NymSuffix.sqHtml(baseNym, this.getPubkeySuffix(message.pubkey));

            const fullTimestamp = this._rowTimeFormat('full', displayTimestamp).format(displayTimestamp);

            let deliveryCheckmark = '';
            const channelRetryMark = !message.isPM && typeof this._channelRetryMarkHtml === 'function' ? this._channelRetryMarkHtml(message) : '';
            if (channelRetryMark) {
                deliveryCheckmark = channelRetryMark;
            } else if (message.isOwn && !message.isPM && message.deliveryStatus === 'failed') {
                deliveryCheckmark = this._notSentHtml();
            } else if (message.isOwn && !message.isPM && message.geohash &&
                message.id && /^[0-9a-f]{64}$/i.test(message.id) &&
                typeof this._buildChannelReadersHtml === 'function') {
                const avatarHtml = this._buildChannelReadersHtml(message);
                deliveryCheckmark = `<span class="channel-readers" data-msg-id="${message.id}">${avatarHtml}</span>`;
            } else if (message.isOwn && message.isPM) {
                if (message.isGroup && message.nymMessageId) {
                    const avatarHtml = this._buildGroupReadersHtml(message);
                    const sendingHtml = message.deliveryStatus === 'sending'
                        ? `<span class="delivery-status sending" title="${this.escapeHtml(this.uiText('Sending'))}">${this.deliveryTicksHtml('sending')}</span>`
                        : message.deliveryStatus === 'failed'
                            ? `<span class="delivery-status failed nm-pointer" title="${this.escapeHtml(this.uiText('Failed to send - click to retry'))}" data-retry-event-id="${this.escapeHtml(String(message.id || ''))}">!</span>` : '';
                    deliveryCheckmark = `${sendingHtml}<span class="group-readers" data-nym-msg-id="${message.nymMessageId}">${avatarHtml}</span>`;
                } else if (message.deliveryStatus) {
                    if (message.deliveryStatus === 'read') {
                        deliveryCheckmark = `<span class="delivery-status read" title="Read">${this.deliveryTicksHtml('read')}</span>`;
                    } else if (message.deliveryStatus === 'delivered') {
                        deliveryCheckmark = `<span class="delivery-status delivered" title="Delivered">${this.deliveryTicksHtml('delivered')}</span>`;
                    } else if (message.deliveryStatus === 'failed') {
                        deliveryCheckmark = `<span class="delivery-status failed nm-pointer" title="${this.escapeHtml(this.uiText('Failed to send - click to retry'))}" data-retry-event-id="${message.id}">!</span>`;
                    } else if (message.deliveryStatus === 'sent') {
                        deliveryCheckmark = `<span class="delivery-status sent" title="Sent">${this.deliveryTicksHtml('sent')}</span>`;
                    } else if (message.deliveryStatus === 'sending') {
                        deliveryCheckmark = `<span class="delivery-status sending" title="${this.escapeHtml(this.uiText('Sending'))}">${this.deliveryTicksHtml('sending')}</span>`;
                    }
                }
            }

            let messageContentHtml;
            if (message.isFileOffer && message.fileOffer) {
                const offer = message.fileOffer;
                const safeOfferId = this.escapeHtml(offer.offerId);
                const fileCategory = this.getFileTypeCategory(String(offer.name || ''), typeof offer.type === 'string' ? offer.type : '');
                const isOwnOffer = message.isOwn;
                const isUnseeded = this.p2pUnseededOffers.has(offer.offerId) || (isOwnOffer && !this.p2pPendingFiles.has(offer.offerId) && !this.torrentSeeds.has(offer.offerId));
                const isTorrent = !!offer.magnetURI;

                let statusHtml;
                if (isOwnOffer) {
                    if (isUnseeded) {
                        statusHtml = `
                            <div class="file-offer-unseeded">
                                <div class="file-offer-unseeded-dot"></div>
                                <span>No longer seeding</span>
                            </div>
                        `;
                    } else {
                        statusHtml = `
                            <div class="file-offer-seeding">
                                <div class="file-offer-seeding-dot"></div>
                                <span>Seeding - available for download</span>
                                <button class="file-offer-stop-btn" data-action="stopSeeding" data-offer-id="${safeOfferId}" title="Stop seeding">Stop</button>
                            </div>
                        `;
                    }
                } else if (isUnseeded) {
                    statusHtml = `
                        <div class="file-offer-unseeded">
                            <div class="file-offer-unseeded-dot"></div>
                            <span>No longer available</span>
                        </div>
                    `;
                } else {
                    statusHtml = `
                        <div class="file-offer-actions">
                            ${isTorrent ? `
                                <button class="file-offer-btn torrent-btn" data-action="downloadTorrent" data-offer-id="${safeOfferId}">Download (Torrent)</button>
                            ` : `
                                <button class="file-offer-btn" data-action="requestP2PFile" data-offer-id="${safeOfferId}">Download</button>
                            `}
                        </div>
                        <div class="file-offer-progress nm-hidden" id="progress-${safeOfferId}">
                            <div class="file-offer-progress-bar">
                                <div class="file-offer-progress-fill" id="progress-fill-${safeOfferId}"></div>
                            </div>
                            <div class="file-offer-progress-text" id="progress-text-${safeOfferId}">Connecting...</div>
                        </div>
                    `;
                }

                messageContentHtml = `
                    <div class="file-offer${isTorrent ? ' torrent' : ''}" data-offer-id="${safeOfferId}">
                        <div class="file-offer-header">
                            <div class="file-offer-icon ${fileCategory}">
                                <svg viewBox="0 0 24 24" stroke-width="2">
                                    <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path>
                                    <polyline points="13 2 13 9 20 9"></polyline>
                                </svg>
                            </div>
                            <div class="file-offer-info">
                                <div class="file-offer-name" title="${this.escapeHtml(offer.name)}">${this.escapeHtml(offer.name)}</div>
                                <div class="file-offer-meta">${this.formatFileSize(offer.size)} • ${this.escapeHtml(offer.type || 'Unknown type')}${isTorrent ? ' • Torrent' : ''}</div>
                            </div>
                        </div>
                        ${statusHtml}
                    </div>
                `;
            } else if (message.meshFile && typeof this._meshFileCardHtml === 'function') {
                messageContentHtml = this._meshFileCardHtml(message.meshFile);
            } else {
                messageContentHtml = (typeof this._gtCardHtml === 'function' && this._gtCardHtml(message)) || formattedContent;
            }

            // Emoji-only: 1-6 emoji with optional whitespace, no other text.
            const emojiOnlyClass = !message.isFileOffer &&
                (this.isEmojiOnly(message.content) || this.isCustomEmojiOnly(message.content)) ? ' emoji-only' : '';

            const bubbleTime = time || this._rowTimeFormat('time', displayTimestamp).format(displayTimestamp);
            const isBubbleLayout = document.body.classList.contains('chat-bubbles');
            const bubbleTimeText = isBubbleLayout ? this._formatRelativeTime(displayTimestamp.getTime()) : bubbleTime;

            const isEdited = message.isEdited;
            const editedBubble = isEdited ? '<span class="edited-indicator" title="This message has been edited" role="button" tabindex="0" data-action="showEditHistory">(edited)</span> ' : '';
            const editedIRC = isEdited ? '<span class="edited-indicator edited-indicator-irc" title="This message has been edited" role="button" tabindex="0" data-action="showEditHistory">(edited)</span>' : '';
            const keptBubble = typeof this._keptBadgeHtml === 'function' ? this._keptBadgeHtml(message, false) : '';
            const keptIRC = typeof this._keptBadgeHtml === 'function' ? this._keptBadgeHtml(message, true) : '';

            messageEl.innerHTML = `
    ${time ? `<span class="message-time clickable-timestamp ${this.settings.timeFormat === '12hr' ? 'time-12hr' : ''}" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp">${time}${mkLock('crypto-lock-irc')}${mkPqBadge('crypto-lock-irc')}${meshGlyph('crypto-lock-irc')}</span>` : ''}
    <span class="message-author ${authorClass} ${userColorClass} ${authorExtraClass}"><span class="bubble-time clickable-timestamp" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp">${bubbleTime}</span><span class="author-clickable">${displayAuthor}${verifiedBadge}${supporterBadge}${friendBadge}</span><span class="nym-bracket">&gt;</span></span>
    <span class="message-content ${userColorClass}${emojiOnlyClass}">${messageContentHtml}<span class="bubble-time-inner clickable-timestamp" data-full-time="${fullTimestamp}" title="${fullTimestamp}" data-action="showFullTimestamp">${keptBubble}${editedBubble}<span class="bubble-time-text">${bubbleTimeText}</span>${mkLock('crypto-lock-bubble')}${mkPqBadge('crypto-lock-bubble')}${meshGlyph('crypto-lock-bubble')}</span>${hoverButtons}</span>
    ${keptIRC}${editedIRC}
    ${deliveryCheckmark}
`;

            if (message.isOwn && typeof this._isQueuedDomId === 'function' && this._isQueuedDomId(messageEl.dataset.messageId)) {
                this._paintQueuedEl(messageEl, true);
            }

            const authorClickable = messageEl.querySelector('.author-clickable');
            if (authorClickable) {
                authorClickable.style.cursor = 'pointer';
                authorClickable.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const ctxReactionId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
                    this.showContextMenu(e, `${baseNym}#${this.getPubkeySuffix(message.pubkey)}`, message.pubkey, message.content, message.id, false, ctxReactionId);
                    return false;
                });
            }

            // Reply-count row for thread roots, under the reactions/zaps row (threads.js).
            if (!_threadRender && !message.threadRoot &&
                typeof this.threadsEnabled === 'function' && this.threadsEnabled() &&
                typeof this._threadReplyCountFor === 'function') {
                const _threadCount = this._threadReplyCountFor(message);
                if (_threadCount > 0) {
                    this._appendThreadIndicator(messageEl, message, _threadCount);
                    // Replies that rendered inline before their root arrived belong in the thread now, so remove them.
                    if (typeof this._sweepInlineThreadReplies === 'function') {
                        this._sweepInlineThreadReplies(message);
                    }
                }
            }
        }


        if (message.pubkey === this.pubkey) {
            // Use cached values if shop items haven't loaded yet.
            const activeStyle = this.activeMessageStyle || this.localActiveStyle;
            const activeFlair = this.activeFlair || this.localActiveFlair;

            if (activeStyle) {
                messageEl.classList.add(activeStyle);
            }
            if (this.userPurchases.has('supporter-badge') && this.supporterBadgeActive !== false) {
                messageEl.classList.add('supporter-style');
            }
            if (this.activeCosmetics && this.activeCosmetics.size > 0) {
                this.activeCosmetics.forEach(c => {
                    if (c === 'cosmetic-redacted') {
                        const auth = messageEl.querySelector('.message-author');
                        if (auth) auth.classList.add('cosmetic-redacted');

                        const contentEl = messageEl.querySelector('.message-content');
                        if (contentEl && !contentEl.classList.contains('cosmetic-redacted-message')) {
                            setTimeout(() => this._blankRedactedContent(messageEl, contentEl), 10000);
                        }
                    } else if (c) {
                        messageEl.classList.add(c);
                    }
                });
            }
        }

        if (message.pubkey !== this.pubkey && userShopItems?.cosmetics) {
            userShopItems.cosmetics.forEach(c => {
                if (c === 'cosmetic-redacted') {
                    const auth = messageEl.querySelector('.message-author');
                    if (auth) auth.classList.add('cosmetic-redacted');

                    const contentEl = messageEl.querySelector('.message-content');
                    if (contentEl && !contentEl.classList.contains('cosmetic-redacted-message')) {
                        setTimeout(() => this._blankRedactedContent(messageEl, contentEl), 10000);
                    }
                }
            });
        }


        this._placeMessageEl(container, messageEl, message, _dedupeId);

        if (!_threadRender && !_cvContainer && typeof this._announceNewMessage === 'function') this._announceNewMessage(message, messageEl);
        this._updateBubbleGrouping(messageEl);
        if (message.isPM && typeof this._botRunDecorate === 'function') this._botRunDecorate(messageEl, message);

        // Restore a manual translation, since a re-render drops it and nothing re-issues it.
        if (typeof this._reapplyManualTranslation === 'function') this._reapplyManualTranslation(messageEl);

        if (!this._bulkAppending && !this._suppressBubbleRewrap && !message.isHistorical &&
            this._isBubbleGroupedWithPrev(messageEl) &&
            document.body.classList.contains('chat-bubbles')) {
            messageEl.classList.add('bubble-snap');
            setTimeout(() => {
                messageEl.classList.remove('bubble-snap');
                const wrapper = messageEl.closest('.message-group');
                if (wrapper) this._syncAllAvatarOffsets([wrapper]);
            }, 320);
        }

        if (document.body.classList.contains('chat-bubbles')) {
            this._ensureBubbleRelativeTimer();
        }

        // Force-scroll on own sends; reverse-column pinning only holds when already at the bottom.
        if (message.isOwn && !message.isPM && !message.isHistorical && !_threadRender && !this._bulkAppending) {
            this._scheduleScrollToBottom(true);
        }


        if (message.isOwn && message.isGroup && message.nymMessageId) {
            const readersEl = messageEl.querySelector('.group-readers');
            if (readersEl && !readersEl._readerLongPressBound) {
                this._bindReaderLongPress(readersEl, message.nymMessageId);
                readersEl._readerLongPressBound = true;
            }
        } else if (message.isOwn && !message.isPM && message.geohash &&
            message.id && /^[0-9a-f]{64}$/i.test(message.id) &&
            typeof this._bindChannelReaderLongPress === 'function') {
            const readersEl = messageEl.querySelector('.channel-readers');
            if (readersEl && !readersEl._readerLongPressBound) {
                this._bindChannelReaderLongPress(readersEl, message.id);
                readersEl._readerLongPressBound = true;
            }
        }

        const reactionRow = messageEl.classList.contains('message');
        if (this.reactions && reactionRow && typeof this._updateMessageReactionsEl === 'function') {
            const reactionMsgId = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
            if (reactionMsgId && (this.reactions.has(reactionMsgId) || (this._bitchatRx && this._bitchatRx.has(reactionMsgId)))) {
                this._updateMessageReactionsEl(reactionMsgId, messageEl);
            }
        }

        // Skip per-insert pruning during bulk render, which would make channel switching quadratic.
        if (!this._bulkAppending && !_threadRender) {
            const domMessages = container.querySelectorAll('[data-message-id]');
            const pruneCol = this._cvActive && Array.isArray(this._cvColumns)
                ? this._cvColumns.find((c) => c.listEl === container) : null;
            const readingUp = pruneCol ? pruneCol._atBottom === false : this.userScrolledUp;
            const domLimit = readingUp
                ? (message.isPM ? this.pmStorageLimit : this.channelMessageLimit)
                : (message.isPM ? this.pmDomNodeLimit : this.channelDomNodeLimit);
            if (domMessages.length > domLimit) {
                const toRemove = domMessages.length - domLimit;
                for (let i = 0; i < toRemove; i++) {
                    this._revokeNodeBlobs(domMessages[i]);
                    domMessages[i].remove();
                }
                const startMap = message.isPM ? this.pmRenderedStart : this.channelRenderedStart;
                if (startMap) {
                    const renderKey = pruneCol ? pruneCol.key : message.isPM
                        ? (this.currentGroup
                            ? this.getGroupConversationKey(this.currentGroup)
                            : (this.currentPM ? this.getPMConversationKey(this.currentPM) : null))
                        : (this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel);
                    if (renderKey != null) {
                        const cur = startMap.get(renderKey);
                        if (typeof cur === 'number') startMap.set(renderKey, cur + toRemove);
                    }
                }
                const firstAfterPrune = container.querySelector('[data-message-id]');
                if (firstAfterPrune) this._settleBubbleHeadAfterPrune(container, firstAfterPrune);
            }
        }

        // Migrate reactions keyed by event id before nymMessageId was known.
        if (message.isPM && message.nymMessageId && message.nymMessageId !== message.id) {
            if (this._migrateReactionKey(message.id, message.nymMessageId)) {
                this.updateMessageReactions(message.nymMessageId);
                if (reactionRow && !messageEl.isConnected) this._updateMessageReactionsEl(message.nymMessageId, messageEl);
            }
        }

        const zapKey = (message.isPM && message.nymMessageId) ? message.nymMessageId : message.id;
        if (zapKey && reactionRow && this.zaps.has(zapKey) && typeof this._updateMessageZapsEl === 'function') {
            this._updateMessageZapsEl(zapKey, messageEl);
        }


        // Silent for historical, own, bot, bulk and thread re-renders; live thread replies sound via _onThreadReplyArrived.
        if (!_threadRender && !this._suppressSound && !message.isHistorical && !message.isOwn && !message.isBot && this.settings.sound
            && !(this._sendAsQuiet instanceof Set && this._sendAsQuiet.has(message.id))) {
            if (isMentioned || message.isPM) {
                this.playSound(this.settings.sound);
            }
        }

        if (deferFormat) {
            this._queueLiveFormat(message, messageEl);
        } else {
            this._finalizeMessageContent(messageEl, message);
        }
        if (typeof this._maybeTranslateBotWelcomePM === 'function') this._maybeTranslateBotWelcomePM(messageEl, message);
    },

    _attachMediaFallbacks(root) {
        if (!root) return;
        const imgs = root.querySelectorAll('img[data-media-fallbacks]');
        imgs.forEach(img => {
            if (img._fbBound) return;
            img._fbBound = true;
            const list = (img.getAttribute('data-media-fallbacks') || '').split('|').filter(Boolean);
            let idx = 0;
            img.addEventListener('error', () => {
                if (idx >= list.length) return;
                img.classList.remove('img-loaded');
                img.src = list[idx++];
            });
        });
        const vids = root.querySelectorAll('.video-container[data-media-fallbacks]');
        vids.forEach(container => {
            if (container._fbBound) return;
            container._fbBound = true;
            const list = (container.getAttribute('data-media-fallbacks') || '').split('|').filter(Boolean);
            let idx = 0;
            const video = container.querySelector('video');
            const source = container.querySelector('source');
            if (!video || !source) return;
            const tryNext = () => {
                if (idx >= list.length) return;
                const next = list[idx++];
                source.src = next;
                const btn = container.querySelector('.video-expand-btn');
                if (btn) btn.setAttribute('data-video-src', next);
                video.load();
            };
            source.addEventListener('error', tryNext);
            video.addEventListener('error', tryNext);
        });
    },

    _makeReadMoreBtn(inner) {
        const btn = document.createElement('button');
        btn.className = 'read-more-btn';
        btn.textContent = this.uiText('Read more');
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isExpanded = inner.classList.toggle('truncated-expanded');
            btn.textContent = this.uiText(isExpanded ? 'Show less' : 'Read more');
        });
        return btn;
    },

    // The char-count threshold only flags candidates; collapse is height-based.
    _settleReadMore(targets) {
        for (const t of targets) {
            if (t.inner.clientHeight > 0 && t.inner.scrollHeight <= t.inner.clientHeight + 2) {
                t.btn.remove();
                t.host.classList.remove('has-truncation');
                t.inner.classList.add('truncated-expanded');
            }
        }
    },

    // Returns the truncation target for [_settleReadMore], or null when there is nothing to collapse.
    _collapseWithReadMore(host) {
        const nodes = Array.from(host.childNodes);
        if (!nodes.length) return null;
        const inner = document.createElement('span');
        inner.className = 'truncated-inner';
        nodes.forEach(n => inner.appendChild(n));
        const btn = this._makeReadMoreBtn(inner);
        host.appendChild(inner);
        host.appendChild(btn);
        host.classList.add('has-truncation');
        return { inner, btn, host };
    },

    _condensePollQuote(bq, limit) {
        const P = window.NymDmPolls;
        if (!P || typeof P.isQuote !== 'function') return false;
        const nodes = Array.from(bq.childNodes).filter((n) => !(n.nodeType === 1 && n.classList.contains('quote-author')));
        const textOf = (list) => list.map((n) => n.textContent || '').join('');
        if (!/^\s*(?:📊\s*Poll|\[Poll\])/u.test(textOf(nodes))) return false;
        const isBreak = (n) => n.nodeType === 1 && /^(?:BR|OL|UL|DIV|P)$/.test(n.tagName);
        let at = nodes.findIndex(isBreak);
        if (at >= 0 && /^\s*📊\s*Poll\s*$/u.test(textOf(nodes.slice(0, at)))) {
            const next = nodes.findIndex((n, i) => i > at && isBreak(n) && textOf(nodes.slice(at, i)).trim());
            at = next;
        }
        const rest = at >= 0 ? nodes.slice(at) : this._splitPollQuoteLine(nodes);
        while (rest.length && (rest[0].nodeName === 'BR' || (rest[0].nodeType === 3 && !rest[0].data.trim()))) rest.shift().remove();
        if (!textOf(rest).trim()) return false;
        if ((bq.textContent || '').length - textOf(rest).length > limit) return false;
        const inner = document.createElement('span');
        inner.className = 'truncated-inner poll-quote-rest';
        rest.forEach((n) => inner.appendChild(n));
        bq.appendChild(inner);
        bq.appendChild(this._makeReadMoreBtn(inner));
        bq.classList.add('has-truncation', 'poll-quote');
        return true;
    },

    _splitPollQuoteLine(nodes) {
        const all = nodes.slice();
        if (!/ 1\. [^]* 2\. /.test(all.map((n) => n.textContent || '').join(''))) return [];
        let first = -1;
        let want = 1;
        for (let i = 0; i < all.length; i++) {
            const node = all[i];
            const at = node.nodeType === 3 ? node.data.indexOf(` ${want}. `) : -1;
            if (at < 0) continue;
            const tail = node.splitText(at);
            tail.data = tail.data.slice(1);
            all.splice(i + 1, 0, tail);
            if (first < 0) first = i + 1;
            else {
                const br = document.createElement('br');
                tail.parentNode.insertBefore(br, tail);
                all.splice(i + 1, 0, br);
            }
            want++;
        }
        return first < 0 ? [] : all.slice(first);
    },

    _readMoreThreshold() {
        if (!this._readMoreMq && typeof window.matchMedia === 'function') this._readMoreMq = window.matchMedia('(max-width: 768px)');
        const narrow = this._readMoreMq ? this._readMoreMq.matches : window.innerWidth <= 768;
        return narrow ? 400 : 600;
    },

    // Passes that need the formatted HTML in the DOM; runs inline or after the worker swap.
    _finalizeMessageContent(messageEl, message) {
        const truncateThreshold = this._readMoreThreshold();
        const truncationTargets = [];
        if (!message.isFileOffer && message.content) {
            const contentEl = messageEl.querySelector('.message-content') || messageEl;
            const bubbleTimeInner = contentEl.querySelector(':scope > .bubble-time-inner');

            const makeReadMoreBtn = (inner) => this._makeReadMoreBtn(inner);

            contentEl.querySelectorAll(':scope > blockquote').forEach(bq => {
                if (this._condensePollQuote(bq, truncateThreshold)) return;
                if ((bq.textContent || '').length > truncateThreshold) {
                    const inner = document.createElement('span');
                    inner.className = 'truncated-inner';
                    while (bq.firstChild) inner.appendChild(bq.firstChild);
                    bq.appendChild(inner);
                    const btn = makeReadMoreBtn(inner);
                    bq.appendChild(btn);
                    bq.classList.add('has-truncation');
                    truncationTargets.push({ inner, btn, host: bq });
                }
            });

            const replyText = message.content
                .split('\n')
                .filter(line => !line.startsWith('>'))
                .join('\n')
                .trim();
            if (replyText.length > truncateThreshold) {
                const replyNodes = [];
                Array.from(contentEl.childNodes).forEach(node => {
                    if (node === bubbleTimeInner) return;
                    if (node.nodeType === 1 && node.tagName === 'BLOCKQUOTE') return;
                    if (node.nodeType === 1 && node.classList.contains('msg-hover-buttons')) return;
                    replyNodes.push(node);
                });
                if (replyNodes.length) {
                    const inner = document.createElement('span');
                    inner.className = 'truncated-inner';
                    replyNodes.forEach(n => inner.appendChild(n));
                    const btn = makeReadMoreBtn(inner);
                    if (bubbleTimeInner) {
                        contentEl.insertBefore(inner, bubbleTimeInner);
                        contentEl.insertBefore(btn, bubbleTimeInner);
                    } else {
                        contentEl.appendChild(inner);
                        contentEl.appendChild(btn);
                    }
                    contentEl.classList.add('has-truncation');
                    truncationTargets.push({ inner, btn, host: contentEl });
                }
            }
        }

        this._settleReadMore(truncationTargets);
        if (truncationTargets.length && !messageEl.isConnected) messageEl.dataset.settleReadMore = '1';

        if (this._blursImagesFrom(message.pubkey, message.isOwn)) {
            // Blur posted media only, never the inline avatar chips (custom emoji are handled in CSS).
            messageEl.querySelectorAll('img:not(.avatar-message)').forEach(img => img.classList.add('blurred'));
        }

        this._primeMessageVideos(messageEl);

        this._settleMessageImages(messageEl);
        this._attachLinkPreviews(messageEl);
        if (typeof this._attachNostrCards === 'function') this._attachNostrCards(messageEl, message);
        this._attachMediaFallbacks(messageEl);
    },

    // iOS Safari: explicitly load videos inserted via innerHTML, with a blob fallback when Range (206) is unsupported.
    _primeMessageVideos(root) {
        const videos = root.querySelectorAll('video.message-video');
        if (videos.length > 0) {
            videos.forEach(vid => {
                const source = vid.querySelector('source');
                if (source) {
                    const blobFallback = async () => {
                        if (vid.dataset.blobLoaded) return;
                        vid.dataset.blobLoaded = 'true';
                        try {
                            const resp = await fetch(source.src);
                            const blob = await resp.blob();
                            const blobUrl = URL.createObjectURL(blob);
                            vid.dataset.blobSrc = blobUrl;
                            vid.removeAttribute('src');
                            source.src = blobUrl;
                            source.type = 'video/mp4';
                            vid.load();
                        } catch (e) {
                            console.warn('Video blob fallback failed:', e);
                        }
                    };
                    source.addEventListener('error', blobFallback, { once: true });
                    vid.addEventListener('error', blobFallback, { once: true });
                }
                vid.load();
            });
        }
    },

    _blursImagesFrom(pubkey, own) {
        if (own) return false;
        return this.blurOthersImages === true ||
            (this.blurOthersImages === 'friends' && !(typeof this.isFriend === 'function' && this.isFriend(pubkey)));
    },

    _settleMessageImages(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        const dims = typeof window !== 'undefined' && window.NymImgDims instanceof Map ? window.NymImgDims : null;
        root.querySelectorAll('img.msg-img:not(.img-loaded):not(.nym-local-media)').forEach(img => {
            const key = img.getAttribute('src');
            if (!key) return;
            img._nymDimKey = key;
            if (img.complete && img.naturalWidth > 0) {
                img.classList.add('img-loaded');
                return;
            }
            const d = dims && dims.get(key);
            if (!d || img.closest('.nostr-card-body')) return;
            img.style.setProperty('--msg-img-w', d[0] + 'px');
            img.style.setProperty('--msg-img-h', d[1] + 'px');
            img.style.setProperty('--msg-img-ar', d[0] + ' / ' + d[1]);
            img.classList.add('img-sized');
        });
    },

    // Defer to the worker only for live, heavy, sizeable content.
    _shouldDeferLiveFormat(message) {
        if (this._bulkAppending) return false;
        const content = message.content;
        if (!content || content.length < 120) return false;
        if (message.isFileOffer || message.thinking) return false;
        if (content.startsWith('/me ')) return false;
        if (typeof this._gtCardHtml === 'function' && this._gtCardHtml(message)) return false;
        if (!_RX_FORMAT_TRIGGERS.test(content)) return false;
        return !!this._getFormatWorker();
    },

    // Safe stand-in shown until the worker result swaps in.
    _placeholderContentHtml(content) {
        return this.escapeHtml(content).replace(/\n/g, '<br>');
    },

    _queueLiveFormat(message, messageEl) {
        const content = message.content;
        const shown = this._shownContent(message);
        messageEl.dataset.fmtPending = '1';
        const finishInline = () => {
            let html;
            try { html = this.formatMessageWithQuotes(shown, 0, false, this._quotedOf(message)); }
            catch (_) { html = this._placeholderContentHtml(shown); }
            this._swapMessageContent(messageEl, message, html, content);
        };
        if (!this._getFormatWorker()) { finishInline(); return; }
        const items = [{ key: shown, content: shown, quoteInfo: this._resolveQuoteInfo(shown), mentionInfo: this._resolveMentionInfo(shown) }];
        this._workerFormatBatch(items, this._buildFormatCtx()).then(results => {
            const html = results && results[0] ? results[0].html : null;
            if (html != null) this._swapMessageContent(messageEl, message, html, content);
            else finishInline();
        }).catch(() => { try { finishInline(); } catch (_) { } });
    },

    // No-ops if the node was removed or the message edited while the worker ran.
    _swapMessageContent(messageEl, message, formattedHtml, originalContent) {
        if (!messageEl || messageEl.dataset.fmtPending !== '1') return;
        delete messageEl.dataset.fmtPending;
        if (!messageEl.isConnected || message.content !== originalContent || formattedHtml == null) return;
        const contentEl = messageEl.querySelector('.message-content');
        if (!contentEl) return;
        const boundary = contentEl.querySelector(':scope > .bubble-time-inner');
        let n = contentEl.firstChild;
        while (n && n !== boundary) { const next = n.nextSibling; contentEl.removeChild(n); n = next; }
        contentEl.classList.remove('has-truncation');
        const tpl = document.createElement('template');
        tpl.innerHTML = formattedHtml;
        contentEl.insertBefore(tpl.content, boundary || null);
        this._finalizeMessageContent(messageEl, message);
        if (typeof this._maybeTranslateBotWelcomePM === 'function') this._maybeTranslateBotWelcomePM(messageEl, message);
    },

    formatMessageWithQuotes(content, depth = 0, commonMark = false, quoted) {
        const F = window.NymContentFilter;
        if (F && !depth && typeof content === 'string' && content.indexOf('>') !== -1) {
            content = F.stripBlockedQuotes(this._cfCtx(), content, Array.isArray(quoted) ? quoted : []);
        }
        return window.NymFormat.formatWithQuotes(content, Object.assign(this._mainFormatCtx(content), { commonMark }), depth);
    },

    _mentionPersonHidden(pubkey) {
        if (!pubkey || pubkey === this.pubkey) return false;
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return true;
        const F = window.NymContentFilter;
        if (!F || typeof this._cfCtx !== 'function') return false;
        const nym = typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pubkey) : '';
        return F.textBlocked(this._cfCtx(), '', this._cfNym(nym), pubkey);
    },

    _suffixUsers(sfx) {
        const key = String(sfx || '').toLowerCase();
        const out = [];
        if (!/^[0-9a-f]{4}$/.test(key) || !this.users) return out;
        let idx = this._tailIndex;
        if (!idx || idx.users !== this.users || idx.size !== this.users.size) {
            const by = new Map();
            this.users.forEach((u, pk) => {
                if (typeof pk !== 'string' || pk.length < 4) return;
                const t = pk.slice(-4).toLowerCase();
                const list = by.get(t);
                if (list) list.push(pk); else by.set(t, [pk]);
            });
            idx = this._tailIndex = { users: this.users, size: this.users.size, by };
        }
        const list = idx.by.get(key);
        if (!list) return out;
        for (const pk of list) {
            const u = this.users.get(pk);
            if (u) out.push({ pubkey: pk, nym: u.nym });
        }
        return out;
    },

    _mentionPubkey(name, sfx) {
        const NP = window.NymNickParse;
        if (!NP) return null;
        const hit = NP.resolveMention(name, sfx, this._suffixUsers(sfx));
        if (hit && hit.pubkey) return hit.pubkey;
        if (hit || !this.pubkey || !this.nym || NP.tailOf(this.pubkey) !== String(sfx || '').toLowerCase()) return null;
        const own = NP.resolveMention(name, sfx, [{ pubkey: this.pubkey, nym: this.nym }]);
        return own && own.pubkey ? own.pubkey : null;
    },

    // Main-thread only (needs this.users); keyed by name#suffix -> { avatar, flair } in ctx.mentionInfo.
    _resolveMentionInfo(content) {
        const NF = window.NymFormat;
        const NP = window.NymNickParse;
        if (!content || content.indexOf('@') === -1 || !NF || !NP
            || typeof NF.extractMentions !== 'function') return null;
        const out = {};
        let any = false;
        const note = (name, sfx) => {
            const key = NF.mentionKey(name, sfx);
            if (key in out) return out[key].known;
            any = true;
            const pubkey = this._mentionPubkey(name, sfx);
            if (!pubkey || this._mentionPersonHidden(pubkey)) { out[key] = { avatar: '', flair: '', known: !!pubkey }; return !!pubkey; }
            const safePk = this._safePubkey(pubkey) || '';
            const avatarSrc = this.getAvatarUrl(pubkey);
            const flair = this.getFlairForUser(pubkey) || '';
            out[key] = {
                avatar: `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${this._ringPeek(pubkey)}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">`,
                flair,
                known: true
            };
            return true;
        };
        for (const m of NF.extractMentions(content)) note(m.name, m.suffix);
        for (const m of NP.mentions(content, note)) if (m.suffix) note(m.name, m.suffix);
        return any ? out : null;
    },

    _revokeNodeBlobs(node) {
        if (!node || !node.querySelectorAll) return;
        node.querySelectorAll('video[data-blob-src]').forEach(v => {
            URL.revokeObjectURL(v.dataset.blobSrc);
            delete v.dataset.blobSrc;
        });
    },

    _renderBotThinkingHtml(thinking) {
        const body = this.escapeHtml(String(thinking)).replace(/\n/g, '<br>');
        return `<details class="bot-think"><summary>💭 Reasoning</summary><div class="bot-think-body">${body}</div></details>`;
    },

    formatMessage(content) {
        if (typeof this.noteMissingCustomEmojiIn === 'function') this.noteMissingCustomEmojiIn(content);
        return window.NymFormat.format(content, this._mainFormatCtx(content));
    },

    isEmojiOnly(content) {
        if (!content) return false;
        const stripped = content.replace(_RX_WHITESPACE, '');
        return _RX_EMOJI_ONLY.test(stripped);
    },

    expandImage(src, context) {
        const gallery = context && Array.isArray(context.gallery) && context.gallery.length > 1 ? context.gallery : null;
        if (gallery) {
            this.openMediaViewer(gallery.map((s) => ({ src: s, kind: 'image' })), context.index || 0);
        } else {
            this.openMediaViewer([{ src, kind: 'image' }], 0);
        }
    },

    expandVideo(src) {
        this.openMediaViewer([{ src, kind: 'video' }], 0);
    },

    openMediaViewer(items, index, opts) {
        const list = (items || []).filter((it) => it && it.src);
        if (!list.length) return;
        const o = opts || {};
        const modal = document.getElementById('imageModal');
        const wasOpen = modal.classList.contains('active');
        window._imageModalGallery = {
            items: list.map((it) => Object.assign({}, it)),
            index: Math.max(0, Math.min(list.length - 1, Number(index) || 0)),
            onReveal: typeof o.onReveal === 'function' ? o.onReveal : null,
        };
        if (!wasOpen) this._viewerReturnFocus = o.returnFocus || document.activeElement;
        this._viewerShow();
        modal.classList.add('active');
        if (!wasOpen) {
            const close = document.getElementById('imageModalCloseBtn');
            if (close) { try { close.focus({ preventScroll: true }); } catch (_) { close.focus(); } }
        }
    },

    viewerStep(delta) {
        const g = window._imageModalGallery;
        if (!g || !g.items || g.items.length < 2) return false;
        const next = g.index + delta;
        if (next < 0 || next >= g.items.length) return false;
        g.index = next;
        this._viewerShow();
        return true;
    },

    viewerRevealSpoiler() {
        const g = window._imageModalGallery;
        const it = g && g.items[g.index];
        if (!it || !it.spoiler || it.revealed) return;
        it.revealed = true;
        if (g.onReveal) { try { g.onReveal(it); } catch (_) { } }
        this._viewerShow();
    },

    _viewerClosed() {
        this._viewerPreloaded = [];
        const back = this._viewerReturnFocus;
        this._viewerReturnFocus = null;
        const target = typeof back === 'function' ? back() : back;
        if (target && target.isConnected && typeof target.focus === 'function') {
            try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        }
    },

    _viewerResetVideo() {
        const modalVid = document.getElementById('modalVideo');
        try { modalVid.pause(); } catch (_) { }
        if (modalVid.dataset.ownBlob) {
            URL.revokeObjectURL(modalVid.dataset.ownBlob);
            delete modalVid.dataset.ownBlob;
            delete modalVid.dataset.blobLoaded;
        }
        modalVid.removeAttribute('src');
        while (modalVid.firstChild) modalVid.firstChild.remove();
        modalVid.classList.add('nm-hidden');
        modalVid.style.display = 'none';
        return modalVid;
    },

    _viewerShow() {
        const g = window._imageModalGallery;
        const it = g && g.items[g.index];
        if (!it) return;
        const modalImg = document.getElementById('modalImage');
        const spoiler = document.getElementById('modalSpoiler');
        if (window.resetImageModalZoom) window.resetImageModalZoom();
        const modalVid = this._viewerResetVideo();
        if (spoiler) spoiler.classList.add('nm-hidden');
        if (it.spoiler && !it.revealed) {
            modalImg.style.display = 'none';
            modalImg.removeAttribute('src');
            if (spoiler) {
                spoiler.textContent = typeof this.uiText === 'function' ? this.uiText('Spoiler, tap to reveal') : 'Spoiler, tap to reveal';
                spoiler.classList.remove('nm-hidden');
            }
        } else if (it.kind === 'video') {
            modalImg.style.display = 'none';
            modalImg.removeAttribute('src');
            this._viewerLoadVideo(modalVid, it.src);
        } else {
            modalImg.src = it.src;
            modalImg.style.display = '';
        }
        if (typeof window.updateImageModalGalleryNav === 'function') window.updateImageModalGalleryNav();
        this._viewerPreload();
    },

    _viewerPreload() {
        const g = window._imageModalGallery;
        const out = [];
        if (g && g.items.length > 1) {
            for (const d of [1, -1]) {
                const it = g.items[g.index + d];
                if (!it || it.kind === 'video' || (it.spoiler && !it.revealed)) continue;
                const im = new Image();
                im.decoding = 'async';
                im.src = it.src;
                out.push(it.src);
            }
        }
        this._viewerPreloaded = out;
    },

    _viewerLoadVideo(modalVid, src) {
        const ext = src.split('.').pop().split('?')[0].toLowerCase();
        const mimeTypes = { mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', mov: 'video/mp4' };
        const mimeType = mimeTypes[ext] || 'video/mp4';

        if (src.startsWith('blob:')) {
            modalVid.src = src;
        } else {
            const source = document.createElement('source');
            source.src = src;
            source.type = mimeType;
            modalVid.appendChild(source);

            const blobFallback = async () => {
                if (modalVid.dataset.blobLoaded === src) return;
                modalVid.dataset.blobLoaded = src;
                try {
                    const resp = await fetch(src);
                    const blob = await resp.blob();
                    if (source.parentNode !== modalVid) return;
                    modalVid.removeAttribute('src');
                    while (modalVid.firstChild) modalVid.firstChild.remove();
                    const ownBlob = URL.createObjectURL(blob);
                    modalVid.dataset.ownBlob = ownBlob;
                    modalVid.src = ownBlob;
                    modalVid.load();
                } catch (e) {
                    console.warn('Modal video blob fallback failed:', e);
                }
            };
            source.addEventListener('error', blobFallback, { once: true });
            modalVid.addEventListener('error', blobFallback, { once: true });
        }

        modalVid.load();
        modalVid.classList.remove('nm-hidden');
        modalVid.style.display = '';
    },

    displaySystemMessage(content, type = 'system', { html = false, feed = false, kind = null, people = null } = {}) {
        const named = Array.isArray(people) ? people.filter((pk) => typeof pk === 'string' && pk && pk !== this.pubkey) : [];
        if (named.length && !feed && this._feedPeopleHidden(named)) return;
        if (type !== 'action' && !feed && typeof this.showToast === 'function') {
            this.showToast(content, { html, kind });
            return;
        }
        const container = (this._cvActive && this._cvFocusedListEl && this._cvFocusedListEl())
            || document.getElementById('messagesContainer');
        const messageEl = document.createElement('div');
        messageEl.className = type === 'action' ? 'action-message' : 'system-message';
        const shown = this.localizeCommandTokensIn(content, html);
        if (named.length) {
            messageEl.dataset.people = named.join(',');
            messageEl._feedLine = { content: shown, html, names: this._feedNames(named, html) };
            this._paintFeedLine(messageEl);
        } else if (html) {
            messageEl.innerHTML = shown;
        } else {
            this.renderNymText(messageEl, shown);
        }
        container.appendChild(messageEl);

        if (!this._cvActive || container === document.getElementById('messagesContainer')) {
            this._scheduleScrollToBottom();
        }
    },

    _feedPeopleHidden(people) {
        return typeof this.isPersonHidden === 'function' && people.some((pk) => this.isPersonHidden(pk));
    },

    _feedNames(people, html) {
        const out = {};
        for (const pk of people) {
            const names = [];
            const plain = typeof this.getNymFromPubkey === 'function' ? this.getNymFromPubkey(pk) : '';
            if (plain) names.push(String(plain));
            if (html && typeof this.getNymHtmlFromPubkey === 'function') {
                const h = this.getNymHtmlFromPubkey(pk);
                if (h) names.push(String(h));
            }
            out[pk] = names.sort((a, b) => b.length - a.length);
        }
        return out;
    },

    _paintFeedLine(el) {
        const line = el && el._feedLine;
        if (!line) return;
        let text = String(line.content || '');
        for (const pk of Object.keys(line.names || {})) {
            const mask = this._personMask(pk);
            if (!mask) continue;
            const shown = line.html ? this.escapeHtml(mask) : mask;
            for (const name of line.names[pk]) {
                if (name) text = text.split(name).join(shown);
            }
        }
        if (line.html) el.innerHTML = text;
        else this.renderNymText(el, text);
    },

    _refreshFeedLinesForFilters() {
        const boxes = [document.getElementById('messagesContainer')].concat(
            typeof document.querySelectorAll === 'function' ? Array.from(document.querySelectorAll('.cv-messages')) : []);
        for (const box of boxes) {
            if (!box || !box.children) continue;
            for (const el of Array.from(box.children)) {
                if (!el || !el._feedLine) continue;
                el.classList.remove('cf-hidden-row');
                this._paintFeedLine(el);
            }
        }
    },

    _channelReceiptOk(message) {
        return !!message && !message._spamGated && !this.isContentHidden(message) &&
            !(typeof this._threadReplyHidden === 'function' && this._threadReplyHidden(message));
    },

    _getMessagesScroller() {
        return document.getElementById('messagesScroller');
    },

    _readerTrack(sc) {
        if (!sc || sc._readerTracked) return;
        sc._readerTracked = true;
        const input = () => { sc._readerInputAt = Date.now(); };
        for (const type of ['wheel', 'touchmove']) sc.addEventListener(type, input, { passive: true });
        sc.addEventListener('pointerdown', () => { sc._readerHeld = true; input(); }, { passive: true });
        sc.addEventListener('scroll', () => {
            if (Math.abs(sc.scrollTop) < 2) {
                sc._readerAway = false;
                return;
            }
            if (sc._readerHeld || Date.now() - Math.max(sc._readerInputAt || 0, this._readerKeyAt || 0) < 1000) sc._readerAway = true;
        }, { passive: true });
        if (this._readerDocBound || typeof document === 'undefined') return;
        this._readerDocBound = true;
        const keys = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' ']);
        document.addEventListener('keydown', (e) => {
            const t = e && e.target;
            if (!e || !keys.has(e.key) || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')))) return;
            this._readerKeyAt = Date.now();
        }, { capture: true, passive: true });
        const release = () => {
            for (const el of document.querySelectorAll('#messagesScroller, .cv-scroller')) el._readerHeld = false;
        };
        window.addEventListener('pointerup', release, { capture: true, passive: true });
        window.addEventListener('pointercancel', release, { capture: true, passive: true });
    },

    _readerAwayOn(sc) {
        if (!sc) return false;
        if (sc._readerAway || this._readerJumping(sc) || (sc._rowHeld && this._rowHoldLive(sc._rowHeld))) return true;
        return Math.abs(sc.scrollTop) >= 2 && (!!sc._readerHeld || Date.now() - Math.max(sc._readerInputAt || 0, this._readerKeyAt || 0) < 400);
    },

    _readerReset(sc) {
        if (!sc) return;
        sc._readerAway = false;
        sc._readerInputAt = 0;
        sc._readerJumpUntil = 0;
        sc._readerJumpSeq = (sc._readerJumpSeq || 0) + 1;
    },

    _readerJumping(sc) {
        return !!sc && sc._readerJumpUntil > Date.now();
    },

    _readerJumpTo(el) {
        if (!el) return;
        const sc = typeof el.closest === 'function' ? el.closest('#messagesScroller, .cv-scroller') : null;
        if (sc) this._readerJumpHold(sc, el);
        this._readerJumpAim(el, 'smooth');
    },

    _readerJumpAim(el, behavior) {
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior, block: 'center' });
    },

    _readerJumpFind(sc, el, id) {
        if (el && el.isConnected) return el;
        if (!id || typeof sc.querySelector !== 'function') return null;
        const safe = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(id)) : String(id).replace(/"/g, '\\"');
        return sc.querySelector('.message[data-message-id="' + safe + '"]');
    },

    _readerJumpOff(sc, el) {
        if (!el || typeof el.getBoundingClientRect !== 'function' || typeof sc.getBoundingClientRect !== 'function') return 0;
        const s = sc.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        if (!(s.height > 0) || !(r.height > 0)) return 0;
        const d = r.top - (s.top + Math.max(0, s.height - r.height) / 2);
        if (Math.abs(d) <= Math.max(24, s.height * 0.15)) return 0;
        if (d > 0 && sc.scrollTop >= -1) return 0;
        if (d < 0 && Math.abs(sc.scrollTop) >= sc.scrollHeight - sc.clientHeight - 1) return 0;
        return d;
    },

    _readerJumpHold(sc, el) {
        const seq = (sc._readerJumpSeq || 0) + 1;
        sc._readerJumpSeq = seq;
        if (sc._rowHeld) this._rowHoldEnd(sc._rowHeld, false);
        const start = Date.now();
        sc._readerJumpUntil = start + 3000;
        if (sc === this._getMessagesScroller()) this.userScrolledUp = true;
        const col = Array.isArray(this._cvColumns) ? this._cvColumns.find((c) => c.scrollerEl === sc) : null;
        if (col) col._atBottom = false;
        const id = el && el.dataset ? el.dataset.messageId : null;
        const input = sc._readerInputAt || 0;
        const key = this._readerKeyAt || 0;
        let last = sc.scrollTop;
        let still = 0;
        let aims = 0;
        const tick = () => {
            if (sc._readerJumpSeq !== seq) return;
            const now = sc.scrollTop;
            still = Math.abs(now - last) < 1 ? still + 1 : 0;
            last = now;
            const user = !!sc._readerHeld || (sc._readerInputAt || 0) !== input || (this._readerKeyAt || 0) !== key;
            const target = user ? null : this._readerJumpFind(sc, el, id);
            if (!user && Date.now() < sc._readerJumpUntil) {
                if (still >= 3 && aims < 8 && target && this._readerJumpOff(sc, target)) {
                    aims++;
                    still = 0;
                    this._readerJumpAim(target, 'smooth');
                }
                if (still < 6) {
                    requestAnimationFrame(tick);
                    return;
                }
            }
            if (target && this._readerJumpOff(sc, target)) this._readerJumpAim(target, 'auto');
            sc._readerJumpUntil = 0;
            if (Math.abs(sc.scrollTop) >= 2) sc._readerAway = true;
            if (typeof Event === 'function' && typeof sc.dispatchEvent === 'function') sc.dispatchEvent(new Event('scroll'));
        };
        requestAnimationFrame(tick);
    },

    _rowHoldList(sc, row) {
        let el = row;
        while (el && el.parentElement && el.parentElement !== sc) el = el.parentElement;
        return el && el.parentElement === sc ? el : null;
    },

    _rowHold(row, key, live) {
        const sc = row && row.closest ? row.closest('.messages-container') : null;
        if (!sc || !row.dataset || !row.dataset.messageId || typeof ResizeObserver === 'undefined') return;
        let h = this._rowHeld;
        if (h && h.sc !== sc) {
            this._rowHoldEnd(h, true);
            h = null;
        }
        if (!h) {
            h = { sc, keys: new Map(), bottom: Math.abs(sc.scrollTop) < 24 && !this._readerAwayOn(sc), moved: false, list: null, row: null, id: '', top: 0, depth: 0 };
            h.ro = new ResizeObserver(() => this._rowHoldKeep(h));
            h.ro.observe(sc);
            h.mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => this._rowHoldSettle(h));
            if (h.mo) h.mo.observe(sc, { childList: true, subtree: true });
            h.onScroll = () => this._rowHoldScrolled(h);
            sc.addEventListener('scroll', h.onScroll, { passive: true });
            this._rowHeld = h;
            sc._rowHeld = h;
        }
        h.keys.set(key, typeof live === 'function' ? live : null);
        if (key === 'hover' && h.row && [...h.keys.keys()].some((k) => k !== 'hover')) return;
        this._rowHoldAnchor(h, row);
    },

    _rowHoldAnchor(h, row) {
        const list = this._rowHoldList(h.sc, row);
        if (!list) return;
        if (h.list !== list) {
            if (h.list) h.ro.unobserve(h.list);
            h.list = list;
            h.ro.observe(list);
        }
        const lit = !!(h.row && h.row !== row && h.row.classList.contains('long-press-highlight'));
        h.row = row;
        h.id = row.dataset.messageId;
        if (lit) row.classList.add('long-press-highlight');
        h.top = row.getBoundingClientRect().top;
        h.depth = list.getBoundingClientRect().bottom - h.top;
    },

    _rowHoldRow(h) {
        if (h.row && h.row.isConnected && h.sc.contains(h.row)) return h.row;
        const id = window.CSS && CSS.escape ? CSS.escape(h.id) : h.id;
        const row = h.sc.querySelector('.message[data-message-id="' + id + '"]');
        if (!row) return null;
        const top = h.top;
        this._rowHoldAnchor(h, row);
        h.top = top;
        h.stale = true;
        return row;
    },

    _rowHoldLive(h) {
        if (!h || h.ended) return false;
        for (const [k, live] of [...h.keys]) {
            if (live && !live()) h.keys.delete(k);
        }
        if (h.keys.size) return true;
        this._rowHoldEnd(h, true);
        return false;
    },

    _rowHoldKeep(h) {
        if (!this._rowHoldLive(h)) return;
        const row = this._rowHoldRow(h);
        if (!row || !h.list) return;
        const top = row.getBoundingClientRect().top;
        h.depth = h.list.getBoundingClientRect().bottom - top;
        h.stale = false;
        const d = top - h.top;
        if (Math.abs(d) >= 1) h.sc.scrollTop += d;
    },

    _rowHoldSettle(h) {
        if (h.settling || h.ended) return;
        h.settling = true;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            h.settling = false;
            this._rowHoldKeep(h);
        }));
    },

    _rowHoldScrolled(h) {
        if (h.ended) return;
        const row = this._rowHoldRow(h);
        if (!row || !h.list) return;
        const top = row.getBoundingClientRect().top;
        const depth = h.list.getBoundingClientRect().bottom - top;
        if (h.stale) {
            h.depth = depth;
            h.stale = false;
            return;
        }
        if (Math.abs(depth - h.depth) >= 0.5 || Math.abs(top - h.top) < 2) return;
        h.top = top;
        if (h.sc._readerHeld || Date.now() - Math.max(h.sc._readerInputAt || 0, this._readerKeyAt || 0) < 1000) h.moved = true;
    },

    _rowRelease(key, stay) {
        const h = this._rowHeld;
        if (!h || !h.keys.has(key)) return;
        h.keys.delete(key);
        if (stay) h.moved = true;
        if (!h.keys.size) this._rowHoldEnd(h, true);
    },

    _rowHoldEnd(h, catchUp) {
        if (!h || h.ended) return;
        h.ended = true;
        h.ro.disconnect();
        if (h.mo) h.mo.disconnect();
        h.sc.removeEventListener('scroll', h.onScroll);
        if (h.sc._rowHeld === h) h.sc._rowHeld = null;
        if (this._rowHeld === h) this._rowHeld = null;
        if (!catchUp || !h.bottom || h.moved || !h.sc.isConnected) return;
        this._readerReset(h.sc);
        if (h.sc === this._getMessagesScroller()) this.userScrolledUp = false;
        h.sc.scrollTop = 0;
    },

    _readerPlace(container, sc) {
        const a = this._scrollAnchorFor(container);
        if (!a || a.sc !== sc || !a.el.dataset.messageId) return null;
        return { id: a.el.dataset.messageId, edge: a.edge - sc.getBoundingClientRect().top };
    },

    _readerRestore(container, sc, place) {
        if (!container || !sc || !place) return;
        const el = container.querySelector('[data-message-id="' + (window.CSS && CSS.escape ? CSS.escape(place.id) : place.id) + '"]');
        if (!el) return;
        const delta = el.getBoundingClientRect().bottom - sc.getBoundingClientRect().top - place.edge;
        if (Math.abs(delta) >= 1) sc.scrollTop += delta;
        if (Math.abs(sc.scrollTop) >= 2) sc._readerAway = true;
    },

    // Batches multiple scroll requests into one rAF frame.
    _scheduleScrollToBottom(force = false) {
        if (!force && (!this.settings.autoscroll || this.userScrolledUp)) return;
        if (!force && this.virtualScroll.suppressAutoScroll) return;
        if (force) {
            this._scrollRAFForce = true;
            this._readerReset(this._getMessagesScroller());
        }
        if (this._scrollRAF) return;

        this._scrollRAF = requestAnimationFrame(() => {
            this._scrollRAF = null;
            const forced = !!this._scrollRAFForce;
            this._scrollRAFForce = false;
            const scroller = this._getMessagesScroller();
            if (!forced && this._readerAwayOn(scroller)) return;
            const h = this._rowHeld;
            if (forced && h && h.sc === scroller) this._rowHoldEnd(h, false);
            // Reverse-column flex: scrollTop is 0 at the bottom and negative scrolling up.
            if (scroller) scroller.scrollTop = 0;
        });
    },

    _applyBubbleGroupingTo(el) {
        if (!el || !el.classList || !el.dataset || !el.dataset.pubkey) return;
        if (el.classList.contains('poll-message')) {
            el.classList.remove('bubble-grouped');
            return;
        }
        const groupWindowMs = 5 * 60 * 1000;
        const prev = el.previousElementSibling;
        const samePrev = prev
            && prev.dataset
            && prev.dataset.pubkey === el.dataset.pubkey
            && !prev.classList.contains('poll-message')
            && !!el.dataset.messageId
            && !!prev.dataset.messageId;
        const ts = parseInt(el.dataset.timestamp) || 0;
        const prevTs = prev ? (parseInt(prev.dataset.timestamp) || 0) : 0;
        const inWindow = samePrev && ts && prevTs && Math.abs(ts - prevTs) <= groupWindowMs && this._sameDayRows(prev, el);
        el.classList.toggle('bubble-grouped', !!inWindow);
    },

    _sameDayRows(a, b) {
        const D = typeof window !== 'undefined' ? window.NymDayLabels : null;
        if (!D || !a || !b || !a.dataset || !b.dataset) return true;
        const now = Math.floor(Date.now() / 1000);
        return D.dayKey(parseInt(a.dataset.createdAt) || 0, now) === D.dayKey(parseInt(b.dataset.createdAt) || 0, now);
    },

    _updateBubbleGrouping(messageEl) {
        if (!messageEl) return;
        if (this._suppressBubbleRewrap) {
            this._applyBubbleGroupingTo(messageEl);
            this._applyBubbleGroupingTo(messageEl.nextElementSibling);
            return;
        }
        // In column view, regroup the focused column's list rather than the single-view container.
        const container = messageEl.closest('.messages-list') ||
            (messageEl.parentNode === null ? document.getElementById('messagesContainer') : null);
        if (container && this._appendToTailBubbleGroup(container, messageEl)) return;
        if (container && this._regroupAround(container, messageEl)) return;
        if (container) {
            if (!this._bubbleRegroupQueue) this._bubbleRegroupQueue = new Set();
            this._bubbleRegroupQueue.add(container);
            if (!this._bubbleRegroupRAF) {
                this._bubbleRegroupRAF = requestAnimationFrame(() => {
                    this._bubbleRegroupRAF = null;
                    const queued = this._bubbleRegroupQueue;
                    this._bubbleRegroupQueue = null;
                    if (queued) for (const c of queued) {
                        if (c && c.isConnected) this._recomputeAllBubbleGrouping(c);
                    }
                });
            }
            return;
        }
        this._applyBubbleGroupingTo(messageEl);
        this._applyBubbleGroupingTo(messageEl.nextElementSibling);
    },

    _appendToTailBubbleGroup(container, el) {
        if (el.parentNode !== container || container.lastElementChild !== el) return false;
        if (this._bubbleRegroupQueue && this._bubbleRegroupQueue.has(container)) return false;
        if (!el.dataset || !el.dataset.pubkey || !el.dataset.messageId) return false;
        if (!document.body.classList.contains('chat-bubbles')) {
            this._applyBubbleGroupingTo(el);
            return true;
        }
        if (el.classList.contains('blocked-user-message')) return true;
        const prev = el.previousElementSibling;
        let stack = null;
        if (prev && prev.classList.contains('message-group')) {
            const s = prev.querySelector(':scope > .message-group-stack');
            const last = s && s.lastElementChild;
            if (last && !last.classList.contains('poll-message') && !el.classList.contains('poll-message') &&
                last.dataset.pubkey === el.dataset.pubkey) {
                const ts = parseInt(el.dataset.timestamp) || 0;
                const lastTs = parseInt(last.dataset.timestamp) || 0;
                if (ts && lastTs && Math.abs(ts - lastTs) <= 5 * 60 * 1000) stack = s;
            }
        } else if (prev && prev.classList.contains('message') && prev.dataset.messageId &&
            !prev.classList.contains('blocked-user-message')) {
            return false;
        }
        let wrapper;
        if (stack) {
            wrapper = stack.parentNode;
            stack.appendChild(el);
        } else {
            wrapper = this._createMessageGroupWrapper(el);
            container.insertBefore(wrapper, el);
            wrapper.querySelector(':scope > .message-group-stack').appendChild(el);
        }
        this._applyBubbleGroupingTo(el);
        this._syncAllAvatarOffsets([wrapper]);
        return true;
    },

    _regroupAround(container, el) {
        if (!document.body.classList.contains('chat-bubbles')) return false;
        if (this._bubbleRegroupQueue && this._bubbleRegroupQueue.has(container)) return false;
        if (!el.dataset || !el.dataset.pubkey || !el.dataset.messageId) return false;
        const isGroup = (n) => !!(n && n.classList && n.classList.contains('message-group'));
        let top = el;
        if (el.parentNode !== container) {
            const w = el.parentNode && el.parentNode.parentNode;
            if (!isGroup(w) || w.parentNode !== container) return false;
            top = w;
        }
        const range = [];
        if (isGroup(top.previousElementSibling)) range.push(top.previousElementSibling);
        range.push(top);
        if (isGroup(top.nextElementSibling)) range.push(top.nextElementSibling);
        const anchor = range[range.length - 1].nextSibling;
        const msgs = [];
        const salvaged = new Map();
        for (const node of range) {
            if (!isGroup(node)) { msgs.push(node); continue; }
            const stack = node.querySelector(':scope > .message-group-stack');
            if (this._groupResizeObserver && stack) this._groupResizeObserver.unobserve(stack);
            const img = node.querySelector(':scope > .message-group-avatar > img.avatar-bubble');
            const pk = node.dataset.pubkey || '';
            if (pk && img) { if (!salvaged.has(pk)) salvaged.set(pk, []); salvaged.get(pk).push(img); }
            if (stack) msgs.push(...Array.from(stack.children));
        }
        for (const node of range) if (isGroup(node)) node.remove();
        const frag = document.createDocumentFragment();
        const wrappers = [];
        let group = null, lastPk = null, lastTs = 0;
        for (const m of msgs) {
            const isMsg = m.classList && m.classList.contains('message') && m.dataset.pubkey && m.dataset.messageId;
            if (!isMsg || m.classList.contains('blocked-user-message')) {
                frag.appendChild(m);
                group = null; lastPk = null; lastTs = 0;
                continue;
            }
            const ts = parseInt(m.dataset.timestamp) || 0;
            const pk = m.dataset.pubkey;
            const isPoll = m.classList.contains('poll-message');
            const inWindow = !isPoll && pk === lastPk && lastTs && ts && Math.abs(ts - lastTs) <= 5 * 60 * 1000;
            if (!inWindow || !group) {
                const bin = salvaged.get(pk);
                group = this._createMessageGroupWrapper(m, bin && bin.length ? bin.shift() : null);
                frag.appendChild(group);
                wrappers.push(group);
            }
            group.querySelector(':scope > .message-group-stack').appendChild(m);
            if (isPoll) { group = null; lastPk = null; lastTs = 0; } else { lastPk = pk; lastTs = ts; }
        }
        container.insertBefore(frag, anchor);
        for (const m of msgs) this._applyBubbleGroupingTo(m);
        this._syncAllAvatarOffsets(wrappers);
        return true;
    },

    _settleBubbleHeadAfterPrune(container, firstEl) {
        for (const wrapper of Array.from(container.querySelectorAll(':scope > .message-group'))) {
            const stack = wrapper.querySelector(':scope > .message-group-stack');
            if (stack && stack.firstElementChild) continue;
            if (this._groupResizeObserver && stack) this._groupResizeObserver.unobserve(stack);
            wrapper.remove();
        }
        this._applyBubbleGroupingTo(firstEl);
        const wrapper = firstEl.parentNode && firstEl.parentNode.parentNode;
        if (wrapper && wrapper.classList && wrapper.classList.contains('message-group')) this._syncAllAvatarOffsets([wrapper]);
    },

    _lastTimestampedEl(container) {
        for (let child = container.lastElementChild; child; child = child.previousElementSibling) {
            if (child.dataset && child.dataset.createdAt !== undefined) return child;
            const nested = child.querySelectorAll('[data-created-at]');
            if (nested.length) return nested[nested.length - 1];
        }
        return null;
    },

    _msgSortsAfter(cursor, msgCreatedAt, msgHasMs, msgMs, msgSeq) {
        const existingCreatedAt = parseInt(cursor.dataset.createdAt) || 0;
        if (msgCreatedAt > existingCreatedAt) return true;
        if (msgCreatedAt < existingCreatedAt) return false;
        const existingMsRaw = parseInt(cursor.dataset.ms) || 0;
        const existingHasMs = existingMsRaw > existingCreatedAt * 1000;
        if (msgHasMs && existingHasMs) {
            if (msgMs > existingMsRaw) return true;
            if (msgMs < existingMsRaw) return false;
        }
        const existingSeq = parseInt(cursor.dataset.seq) || 0;
        return msgSeq >= existingSeq;
    },

    _isBubbleGroupedWithPrev(el) {
        if (!el || !el.dataset || !el.dataset.pubkey || !el.dataset.messageId) return false;
        if (el.classList.contains('poll-message') || el.classList.contains('blocked-user-message')) return false;
        let prev = el.previousElementSibling;
        if (prev && prev.classList && prev.classList.contains('message-group')) {
            const stack = prev.querySelector(':scope > .message-group-stack');
            prev = stack ? stack.lastElementChild : null;
        }
        if (!prev || !prev.dataset || prev.dataset.pubkey !== el.dataset.pubkey) return false;
        if (!prev.dataset.messageId || prev.classList.contains('poll-message') ||
            prev.classList.contains('blocked-user-message')) return false;
        const ts = parseInt(el.dataset.timestamp) || 0;
        const prevTs = parseInt(prev.dataset.timestamp) || 0;
        return !!(ts && prevTs && Math.abs(ts - prevTs) <= 5 * 60 * 1000 && this._sameDayRows(prev, el));
    },

    _scrollAnchorFor(container) {
        const sc = container.parentElement && container.parentElement.classList.contains('messages-container') ? container.parentElement : null;
        if (!sc || Math.abs(sc.scrollTop) < 2) return null;
        const rows = container.querySelectorAll('.message[data-message-id]');
        if (!rows.length) return null;
        const viewTop = sc.getBoundingClientRect().top;
        let lo = 0, hi = rows.length - 1, hit = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (rows[mid].getBoundingClientRect().bottom > viewTop) { hit = mid; hi = mid - 1; } else lo = mid + 1;
        }
        if (hit < 0) return null;
        const el = rows[hit];
        return { sc, el, edge: el.getBoundingClientRect().bottom };
    },

    _recomputeAllBubbleGrouping(container) {
        if (!container) return;
        this._rewrapBubbleGroups(container);
        this._applyAllBubbleGrouping(container);
    },

    _applyAllBubbleGrouping(container) {
        const messages = container.querySelectorAll('[data-message-id]');
        for (let i = 0; i < messages.length; i++) {
            this._applyBubbleGroupingTo(messages[i]);
        }
    },

    _rewrapBubbleGroups(container) {
        if (!container) return;
        const isBubble = document.body.classList.contains('chat-bubbles');

        const wrappers = Array.from(container.children).filter(c => c.classList && c.classList.contains('message-group'));
        const salvagedAvatars = new Map();
        for (const wrapper of wrappers) {
            // Unobserve before teardown, since its messages are re-parented.
            if (this._groupResizeObserver) {
                const oldStack = wrapper.querySelector(':scope > .message-group-stack');
                if (oldStack) this._groupResizeObserver.unobserve(oldStack);
            }
            const pk = wrapper.dataset.pubkey || '';
            const avatarImg = wrapper.querySelector(':scope > .message-group-avatar > img.avatar-bubble');
            if (pk && avatarImg) {
                let bin = salvagedAvatars.get(pk);
                if (!bin) { bin = []; salvagedAvatars.set(pk, bin); }
                bin.push(avatarImg);
            }
            const stack = wrapper.querySelector(':scope > .message-group-stack');
            if (stack) {
                const msgs = Array.from(stack.children);
                for (const m of msgs) container.insertBefore(m, wrapper);
            }
            wrapper.remove();
        }

        if (!isBubble) return;

        const groupWindowMs = 5 * 60 * 1000;
        const children = Array.from(container.children);
        let currentGroup = null;
        let lastPubkey = null;
        let lastTs = 0;
        let lastEl = null;

        for (const child of children) {
            const isMessage = child.classList && child.classList.contains('message')
                && child.dataset && child.dataset.pubkey && child.dataset.messageId;
            if (!isMessage) {
                currentGroup = null;
                lastPubkey = null;
                lastTs = 0;
                continue;
            }
            if (child.classList.contains('blocked-user-message')) {
                currentGroup = null;
                lastPubkey = null;
                lastTs = 0;
                continue;
            }
            const ts = parseInt(child.dataset.timestamp) || 0;
            const pk = child.dataset.pubkey;
            // Polls render as standalone bubbles and never merge with adjacent messages.
            const isPoll = child.classList.contains('poll-message');
            const sameAuthor = !isPoll && pk === lastPubkey;
            const inWindow = sameAuthor && lastTs && ts && Math.abs(ts - lastTs) <= groupWindowMs && this._sameDayRows(lastEl, child);

            if (!inWindow || !currentGroup) {
                const bin = salvagedAvatars.get(pk);
                const reusableImg = (bin && bin.length) ? bin.shift() : null;
                currentGroup = this._createMessageGroupWrapper(child, reusableImg);
                container.insertBefore(currentGroup, child);
            }
            currentGroup.querySelector(':scope > .message-group-stack').appendChild(child);
            if (isPoll) {
                currentGroup = null;
                lastPubkey = null;
                lastTs = 0;
            } else {
                lastPubkey = pk;
                lastTs = ts;
                lastEl = child;
            }
        }

        if (!this._groupResizeObserver) this._syncAllAvatarOffsets(container.querySelectorAll(':scope > .message-group'));
    },

    // Batched read-then-write so N groups cost one reflow instead of N.
    _syncAllAvatarOffsets(wrappers) {
        const writes = [];
        for (const wrapper of wrappers) {
            const avatarBox = wrapper.querySelector(':scope > .message-group-avatar');
            const stack = wrapper.querySelector(':scope > .message-group-stack');
            if (!avatarBox || !stack) continue;
            const lastMsg = stack.lastElementChild;
            if (lastMsg && lastMsg.classList.contains('bubble-snap')) continue;
            const contentEl = lastMsg && lastMsg.querySelector(':scope > .message-content');
            if (!contentEl) { writes.push({ avatarBox, below: 0 }); continue; }
            const below = wrapper.getBoundingClientRect().bottom - contentEl.getBoundingClientRect().bottom;
            writes.push({ avatarBox, below });
        }
        for (const w of writes) {
            w.avatarBox.style.marginBottom = w.below > 0 ? w.below + 'px' : '';
        }
    },

    _createMessageGroupWrapper(firstMessageEl, reusableAvatarImg = null) {
        const wrapper = document.createElement('div');
        wrapper.className = 'message-group';
        const pubkey = firstMessageEl.dataset.pubkey || '';
        wrapper.dataset.pubkey = pubkey;
        if (firstMessageEl.classList.contains('self')) wrapper.classList.add('group-self');
        if (firstMessageEl.classList.contains('pm')) wrapper.classList.add('group-pm');

        const avatarBox = document.createElement('div');
        avatarBox.className = 'message-group-avatar';
        const safePk = this._safePubkey(pubkey);
        let img;
        if (reusableAvatarImg) {
            img = reusableAvatarImg;
        } else {
            img = document.createElement('img');
            img.className = 'avatar-bubble';
            img.alt = '';
            img.loading = 'lazy';
            if (safePk) img.dataset.avatarPubkey = safePk;
            img.src = this.getAvatarUrl(pubkey);
            const fallback = this.generateAvatarSvg(safePk);
            img.onerror = function () { this.onerror = null; this.src = fallback; };
        }
        const authorImg = firstMessageEl.querySelector('.message-author img.avatar-message, :scope > img.avatar-message');
        if (authorImg && authorImg.getAttribute('data-ring') === 'off') img.setAttribute('data-ring', 'off');
        else img.removeAttribute('data-ring');
        this._setRingClass(img, authorImg ? [...authorImg.classList].filter((c) => c === 'shop-ring' || c.startsWith('shop-ring-')).join(' ') : '');
        avatarBox.appendChild(img);
        avatarBox.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const stackEl = wrapper.querySelector(':scope > .message-group-stack');
            const lastMsg = stackEl && stackEl.lastElementChild;
            if (!lastMsg) return;
            const author = lastMsg.dataset.author || '';
            const content = lastMsg.dataset.rawContent || '';
            const msgId = lastMsg.dataset.messageId || '';
            this.showContextMenu(e, author, pubkey, content, msgId, false, msgId);
        });

        const stack = document.createElement('div');
        stack.className = 'message-group-stack';

        wrapper.appendChild(avatarBox);
        wrapper.appendChild(stack);

        // One shared ResizeObserver for every group instead of one per group.
        const sharedRo = this._ensureGroupResizeObserver();
        if (sharedRo) sharedRo.observe(stack);

        return wrapper;
    },

    _ensureGroupResizeObserver() {
        if (this._groupResizeObserver || typeof ResizeObserver === 'undefined') {
            return this._groupResizeObserver || null;
        }
        this._groupResizeObserver = new ResizeObserver((entries) => {
            const wrappers = [];
            const seen = new Set();
            for (const entry of entries) {
                const wrapper = entry.target.parentElement; // stack -> message-group
                if (wrapper && wrapper.classList && wrapper.classList.contains('message-group')
                    && !seen.has(wrapper)) {
                    seen.add(wrapper);
                    wrappers.push(wrapper);
                }
            }
            if (wrappers.length) this._syncAllAvatarOffsets(wrappers);
        });
        return this._groupResizeObserver;
    },

    _quoteSourceOf(author, sourceId, pubkey) {
        if (typeof sourceId !== 'string' || !sourceId) return null;
        const want = typeof pubkey === 'string' ? pubkey.toLowerCase() : '';
        const F = window.NymContentFilter;
        const T = window.NymChatTools;
        const sfx = F && typeof F.nymSuffix === 'function' ? F.nymSuffix(String(author || '').trim().toLowerCase()) : '';
        let hit = null;
        for (const store of [this.messages, this.pmMessages]) {
            if (!store || typeof store.forEach !== 'function') continue;
            store.forEach((list) => {
                if (!Array.isArray(list)) return;
                for (const m of list) {
                    if (!m || (m.id !== sourceId && m.nymMessageId !== sourceId)) continue;
                    const pk = typeof m.pubkey === 'string' ? m.pubkey.toLowerCase() : '';
                    if (want ? pk !== want : (sfx && /^[0-9a-f]{64}$/.test(pk) && pk.slice(-4) !== sfx)) continue;
                    if (!hit || (T && typeof T.newerCopy === 'function' && T.newerCopy(hit, m))) hit = m;
                }
            });
        }
        return hit;
    },

    _quoteSourceGone(src, sourceId, pubkey, author) {
        if (src) return typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(src);
        const del = this.deletedEventIds;
        if (!sourceId || !del || typeof del.has !== 'function') return false;
        if (del.has(sourceId)) return true;
        if (typeof pubkey === 'string' && pubkey) return del.has(`${pubkey}:${sourceId}`) || del.has(`${pubkey.toLowerCase()}:${sourceId}`);
        const F = window.NymContentFilter;
        const sfx = F && typeof F.nymSuffix === 'function' ? F.nymSuffix(String(author || '').trim().toLowerCase()) : '';
        if (!sfx || typeof del.forEach !== 'function') return false;
        const tail = ':' + sourceId;
        let hit = false;
        del.forEach((k) => {
            if (!hit && typeof k === 'string' && k.length === 64 + tail.length && k.endsWith(tail) && k.slice(60, 64).toLowerCase() === sfx) hit = true;
        });
        return hit;
    },

    _quoteNote(text) {
        if (typeof this.showToast === 'function') this.showToast(text);
        else if (typeof this.displaySystemMessage === 'function') this.displaySystemMessage(text);
    },

    _refreshPendingQuote() {
        const q = this.pendingQuote;
        if (!q || !q.sourceId) return true;
        const src = this._quoteSourceOf(q.author, q.sourceId, q.pubkey);
        if (this._quoteSourceGone(src, q.sourceId, q.pubkey, q.author)) {
            this.clearQuoteReply();
            this._quoteNote(this.uiText('The message you were quoting was deleted, so the quote was removed.'));
            return false;
        }
        if (src && src.isEdited === true && typeof src.content === 'string' && src.content && src.content !== q.raw) {
            this._setQuote(q.author, src.content, q.sourceId, false, q.pubkey);
        }
        return true;
    },

    setQuoteReply(author, text, sourceId, pubkey) {
        return this._setQuote(author, text, sourceId, true, pubkey);
    },

    _setQuote(author, text, sourceId, focus, pubkey) {
        if (window.NymNickParse) author = window.NymNickParse.headerName(author);
        const src = this._quoteSourceOf(author, sourceId, pubkey);
        const pk = typeof pubkey === 'string' && pubkey ? pubkey : (src && typeof src.pubkey === 'string' ? src.pubkey : '');
        if (this._quoteSourceGone(src, sourceId, pk, author)) {
            if (this.pendingQuote && this.pendingQuote.sourceId === sourceId) this.clearQuoteReply();
            this._quoteNote(this.uiText('That message was deleted, so it can\'t be quoted.'));
            return false;
        }
        if (src && src.isEdited === true && typeof src.content === 'string' && src.content) text = src.content;
        const raw = typeof text === 'string' ? text : '';
        text = this._shownTextFor(raw, sourceId);
        const pollText = typeof this._pollQuoteText === 'function' ? this._pollQuoteText(sourceId, raw) : null;
        if (pollText) text = pollText;
        // Strip all nested quotes; keep only the last message being quoted.
        const MAX_NESTED = 1;
        const strippedLines = [];
        for (const line of text.split('\n')) {
            let depth = 0;
            let tmp = line;
            while (tmp.startsWith('>')) {
                depth++;
                tmp = tmp.substring(1).trimStart();
            }
            if (depth < MAX_NESTED) {
                strippedLines.push(line);
            }
        }
        let strippedText = strippedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (window.NymMediaNotes && strippedText.indexOf('#nym:') !== -1) {
            strippedText = window.NymMediaNotes.previewText(strippedText);
            text = window.NymMediaNotes.previewText(text);
        }
        this.pendingQuote = { author, text: strippedText, fullText: text, sourceId: typeof sourceId === 'string' ? sourceId : '', raw, pubkey: pk };
        if (typeof sourceId === 'string' && sourceId) this._noteQuoteSource(author, sourceId);
        const preview = document.getElementById('quotePreview');
        const authorEl = document.getElementById('quotePreviewAuthor');
        const textEl = document.getElementById('quotePreviewText');
        const split = window.NymSuffix.split(author);
        if (split) {
            const base = split.base;
            const suffix = split.suffix;
            const sfx = suffix.slice(1).toLowerCase();
            const pubkey = pk && pk.slice(-4).toLowerCase() === sfx ? pk : this._mentionPubkey(base, sfx);
            let avatarHtml = '', flairHtml = '';
            if (pubkey) {
                const safePk = this._safePubkey(pubkey) || '';
                flairHtml = this.getFlairForUser(pubkey) || '';
                avatarHtml = `<img src="${this.escapeHtml(this.getAvatarUrl(pubkey))}" class="avatar-message${this._ringPeek(pubkey)}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">`;
            }
            authorEl.innerHTML = `${avatarHtml}${window.NymSuffix.sqHtml(base, suffix)}${flairHtml}`;
        } else {
            authorEl.textContent = author;
        }
        // Strip markdown/HTML, keep shortcodes so they can render as images.
        const cleanText = this._notifPreviewText(pollText ? strippedText.split('\n')[0] : strippedText).replace(/<[^>]*>/g, '').replace(/[*_~`>#]/g, '');
        const truncated = cleanText.length > 120 ? cleanText.substring(0, 120) + '...' : cleanText;
        textEl.innerHTML = this.renderCustomEmojiInEscapedText(this.escapeHtml(truncated));
        preview.style.display = 'flex';
        const input = document.getElementById('messageInput');
        if (typeof this.refreshComposerPrimary === 'function') this.refreshComposerPrimary();
        this._refreshComposerOffsets();
        if (focus) input.focus();
        return true;
    },

    clearQuoteReply() {
        this.pendingQuote = null;
        const preview = document.getElementById('quotePreview');
        if (preview) preview.style.display = 'none';
        if (typeof this.refreshComposerPrimary === 'function') this.refreshComposerPrimary();
        this._refreshComposerOffsets();
    },

    startEditMessage(contextData) {
        const { messageId, content: raw, pubkey } = contextData;
        if (!messageId || !raw || pubkey !== this.pubkey) return;
        if (this.polls instanceof Map && this.polls.has(messageId)) return;
        if (typeof this._anonLaneMsg === 'function' && this._anonLaneMsg(messageId)) {
            this.displaySystemMessage(this.uiText('Editing is off in the anonymous Nymbot chat — an edit would be signed by your real key. Send a new message instead.'));
            return;
        }
        const content = this._shownTextFor(raw, messageId);
        const head = content !== raw && raw.endsWith(content) ? raw.slice(0, raw.length - content.length) : '';

        let isPM = false;
        let isGroup = false;
        let groupId = null;
        let conversationKey = null;
        let nymMessageId = null;

        if (this.inPMMode && this.currentGroup) {
            isPM = true;
            isGroup = true;
            groupId = this.currentGroup;
            conversationKey = this.getGroupConversationKey(this.currentGroup);
            const msgs = this.pmMessages.get(conversationKey);
            if (msgs) {
                const msg = msgs.find(m => m.nymMessageId === messageId || m.id === messageId);
                if (msg) nymMessageId = msg.nymMessageId;
            }
        } else if (this.inPMMode && this.currentPM) {
            isPM = true;
            conversationKey = this.getPMConversationKey(this.currentPM);
            const msgs = this.pmMessages.get(conversationKey);
            if (msgs) {
                const msg = msgs.find(m => m.nymMessageId === messageId || m.id === messageId);
                if (msg) nymMessageId = msg.nymMessageId;
            }
        }

        this.pendingEdit = { messageId, content, head, pubkey, isPM, isGroup, groupId, conversationKey, nymMessageId };

        this.clearQuoteReply();

        const preview = document.getElementById('editPreview');
        const textEl = document.getElementById('editPreviewText');
        const cleanText = content.replace(/<[^>]*>/g, '').replace(/[*_~`>#]/g, '');
        textEl.textContent = cleanText.length > 120 ? cleanText.substring(0, 120) + '...' : cleanText;
        preview.style.display = 'flex';

        const input = document.getElementById('messageInput');
        input.value = content;
        input.focus();
        this.autoResizeTextarea(input);
    },

    cancelEditMessage() {
        this.pendingEdit = null;
        const preview = document.getElementById('editPreview');
        if (preview) preview.style.display = 'none';
        const input = document.getElementById('messageInput');
        input.value = '';
        this.autoResizeTextarea(input);
        if (typeof this.refreshComposerPrimary === 'function') this.refreshComposerPrimary();
    },

    async publishEditedChannelMessage(newContent, originalEventId, claim) {
        try {
            const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
            const channelKey = this.currentGeohash || 'nymchat';
            const wire = this.channelWire(channelKey);

            const now = Math.floor(Date.now() / 1000);
            const tags = [
                ...this._nTags(me.pubkey, me.nym),
                [wire.tag, channelKey],
                ['edit', originalEventId]
            ];

            let event = {
                kind: wire.kind,
                created_at: now,
                tags: tags,
                content: newContent,
                pubkey: me.pubkey
            };

            const editDifficulty = this._effectivePowDifficulty();
            if (editDifficulty > 0) {
                event = await this._minePow(event, editDifficulty);
            }

            const signedEvent = await this.signEvent(event);

            this.editedMessages.set(`${this.pubkey}:${originalEventId}`, {
                newContent,
                editEventId: signedEvent.id,
                senderPubkey: this.pubkey,
                timestamp: new Date(now * 1000),
                editAt: now
            });

            const touched = [];
            this.messages.forEach((msgs, key) => {
                const msg = msgs.find(m => m.id === originalEventId);
                if (msg) {
                    if (typeof this._noteEdit === 'function') this._noteEdit(msg, newContent, now);
                    const wasHidden = typeof this.isContentHidden === 'function' && this.isContentHidden(msg);
                    msg.content = newContent;
                    msg.isEdited = true;
                    msg.editAt = now;
                    msg.editId = signedEvent.id;
                    this.persistChannelMessages(key);
                    touched.push([msg, key, wasHidden]);
                }
            });

            this.updateMessageInDOM(originalEventId, newContent);
            if (typeof this._applyEditVisibility === 'function') for (const [msg, key, wasHidden] of touched) this._applyEditVisibility(originalEventId, msg, key, wasHidden);

            if (typeof this._anyRelayOpen === 'function' && !this._anyRelayOpen()) this._noteQueuedSend(signedEvent.id, originalEventId);
            this.sendToRelay(['EVENT', signedEvent]);

            if (wire.isGeohash) this.ensureGeoRelayDelivery(signedEvent, channelKey);

            if (this.activeCosmetics && this.activeCosmetics.has('cosmetic-redacted')) {
                const redactAs = claim || { pubkey: me.pubkey, nym: me.nym };
                setTimeout(() => { this.publishDeletionEvent(signedEvent.id, wire.kind, redactAs); }, 600000);
            }

            return true;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to edit message: {error}', { error: error.message }));
            return false;
        }
    },

    updateMessageInDOM(messageId, newContent) {
        for (const msgEl of this.findMessageElementsAnywhere(messageId)) {
            delete msgEl.dataset.fmtPending;

            const prevRaw = msgEl.dataset.rawContent;
            msgEl.dataset.rawContent = newContent;

            const contentEl = msgEl.querySelector('.message-content');
            if (contentEl && contentEl.classList.contains('cosmetic-redacted-message')) {
                this._dropEditedFinish(msgEl, newContent, prevRaw);
            } else if (contentEl) {
                const bubbleTimeEl = contentEl.querySelector('.bubble-time-inner');
                const hoverButtonsEl = contentEl.querySelector('.msg-hover-buttons');
                const editedMsg = this._messageIndex().get(messageId);
                const editBotAuthored = !!(msgEl.dataset.pubkey && typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(msgEl.dataset.pubkey));
                let formattedContent = this.formatMessageWithQuotes(this._shownContent({ content: newContent, quoted: this._quotedOf(editedMsg) }), 0, editBotAuthored, this._quotedOf(editedMsg));
                if (editBotAuthored) formattedContent = this._botFinishHtml(formattedContent, editedMsg);
                if (bubbleTimeEl) {
                    if (!bubbleTimeEl.querySelector('.edited-indicator')) {
                        const bubbleEdited = document.createElement('span');
                        bubbleEdited.className = 'edited-indicator';
                        bubbleEdited.title = 'This message has been edited';
                        bubbleEdited.dataset.action = 'showEditHistory';
                        bubbleEdited.setAttribute('role', 'button');
                        bubbleEdited.tabIndex = 0;
                        bubbleEdited.textContent = '(edited)';
                        bubbleTimeEl.insertBefore(bubbleEdited, bubbleTimeEl.firstChild);
                        bubbleTimeEl.insertBefore(document.createTextNode(' '), bubbleEdited.nextSibling);
                    }
                    contentEl.innerHTML = formattedContent + bubbleTimeEl.outerHTML + (hoverButtonsEl ? hoverButtonsEl.outerHTML : '');
                } else {
                    contentEl.innerHTML = formattedContent + (hoverButtonsEl ? hoverButtonsEl.outerHTML : '');
                }
                this._refinishEditedContent(msgEl, contentEl, editedMsg, newContent, prevRaw);
            }

            if (!msgEl.querySelector('.edited-indicator-irc')) {
                const ircIndicator = document.createElement('span');
                ircIndicator.className = 'edited-indicator edited-indicator-irc';
                ircIndicator.title = 'This message has been edited';
                ircIndicator.dataset.action = 'showEditHistory';
                ircIndicator.setAttribute('role', 'button');
                ircIndicator.tabIndex = 0;
                ircIndicator.textContent = '(edited)';
                if (contentEl && contentEl.nextSibling) {
                    msgEl.insertBefore(ircIndicator, contentEl.nextSibling);
                } else {
                    msgEl.appendChild(ircIndicator);
                }
            }
        }
        if (this.pendingQuote) this._refreshPendingQuote();
    },

    _refinishEditedContent(msgEl, contentEl, editedMsg, newContent, prevRaw) {
        contentEl.classList.remove('has-truncation');
        contentEl.classList.toggle('emoji-only', this.isEmojiOnly(newContent) || this.isCustomEmojiOnly(newContent));
        this._dropEditedFinish(msgEl, newContent, prevRaw);
        const author = msgEl.querySelector('.message-author');
        const base = editedMsg || { pubkey: msgEl.dataset.pubkey, isOwn: !!(author && author.classList.contains('self')) || msgEl.dataset.pubkey === this.pubkey };
        this._finalizeMessageContent(msgEl, Object.assign({}, base, { content: newContent }));
    },

    _dropEditedFinish(msgEl, newContent, prevRaw) {
        delete msgEl.dataset.previewsAttached;
        delete msgEl.dataset.nostrCardsAttached;
        msgEl._finishGen = (msgEl._finishGen || 0) + 1;
        if (prevRaw !== newContent && typeof this._dropManualTranslation === 'function') this._dropManualTranslation(msgEl);
    },

    _blankRedactedContent(messageEl, contentEl) {
        contentEl.classList.add('cosmetic-redacted-message');
        contentEl.textContent = '';
        messageEl._finishGen = (messageEl._finishGen || 0) + 1;
        if (typeof this._dropManualTranslation === 'function') this._dropManualTranslation(messageEl);
    },

    _botFinishHtml(html, message) {
        const out = window.NymSuffix.dimHtml(this.localizeCommandTokensIn(html, true), '*');
        return message && message.thinking ? this._renderBotThinkingHtml(message.thinking) + out : out;
    },

    _readMoreTargetsOf(row) {
        const targets = [];
        row.querySelectorAll('.truncated-inner:not(.truncated-expanded)').forEach((inner) => {
            const host = inner.parentElement;
            const btn = host && host.querySelector(':scope > .read-more-btn');
            if (btn) targets.push({ inner, btn, host });
        });
        return targets;
    },

    _getSwipeActionConfig(action) {
        const ACTIONS = {
            quote: {
                icon: '<svg viewBox="0 0 24 24"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>',
                run: (msgEl) => {
                    if (!msgEl.dataset.pubkey) return;
                    const baseNym = this.stripPubkeySuffix(msgEl.dataset.author || 'nym');
                    const suffix = this.getPubkeySuffix(msgEl.dataset.pubkey);
                    const authorText = `${baseNym}#${suffix}`;
                    const cleanContent = msgEl.dataset.rawContent || msgEl.querySelector('.message-content')?.textContent.replace(/\d{1,2}:\d{2}\s*(AM|PM)?\s*$/i, '').trim();
                    if (cleanContent) this.setQuoteReply(authorText, cleanContent, msgEl.dataset.messageId, msgEl.dataset.pubkey);
                }
            },
            translate: {
                icon: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="m12.87 15.07-2.54-2.51.03-.03A17.52 17.52 0 0 0 14.07 6H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7 1.62-4.33L19.12 17h-3.24z"/></svg>',
                run: (msgEl) => {
                    const messageId = msgEl.dataset.messageId;
                    const shown = msgEl.querySelector('.message-content');
                    const content = msgEl.dataset.rawContent || (shown ? this._extractNonQuotedText(shown) : '');
                    if (content) this.translateMessage(content, messageId);
                }
            },
            copy: {
                icon: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="14" rx="1"></rect><path d="M5 16V4a1 1 0 0 1 1-1h10"></path></svg>',
                run: async (msgEl) => {
                    const content = msgEl.dataset.rawContent || msgEl.querySelector('.message-content')?.textContent.replace(/\d{1,2}:\d{2}\s*(AM|PM)?\s*$/i, '').trim();
                    if (!content) return;
                    try {
                        if (!(await this._copyMessageText(content, msgEl.dataset.messageId))) return;
                        this.displaySystemMessage('Message copied to clipboard');
                    } catch (_) {
                        this.displaySystemMessage('Failed to copy message');
                    }
                }
            },
            react: {
                icon: (() => {
                    const emoji = (this.settings && this.settings.swipeReactEmoji) || '❤️';
                    const m = typeof emoji === 'string' && emoji.match(/^:([a-zA-Z0-9_]+):$/);
                    if (m && this.customEmojis && this.customEmojis.has(m[1])) {
                        const img = this.renderCustomEmojiImg(m[1], 'swipe-react-emoji-img');
                        if (img) return img;
                    }
                    return `<span class="swipe-react-emoji">${this.escapeHtml(emoji)}</span>`;
                })(),
                run: (msgEl) => {
                    const messageId = msgEl.dataset.messageId;
                    if (!messageId) return;
                    const emoji = (this.settings && this.settings.swipeReactEmoji) || '❤️';
                    if (typeof this.sendReaction === 'function') {
                        this.sendReaction(messageId, emoji);
                    }
                }
            },
            zap: {
                icon: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M13 2 L4 14 H10 L10 22 L20 10 H14 Z"/></svg>',
                run: async (msgEl) => {
                    const messageId = msgEl.dataset.messageId;
                    const targetPubkey = msgEl.dataset.pubkey;
                    if (!messageId || !targetPubkey) return;
                    if (this._zapAnonLaneBlocked(messageId)) return;
                    if (targetPubkey === this.pubkey) {
                        this.displaySystemMessage('Cannot zap your own message');
                        return;
                    }
                    const baseNym = this.stripPubkeySuffix(msgEl.dataset.author || 'nym');
                    this.displaySystemMessage(this.uiText(`Checking if @{baseNym} can receive zaps...`, { baseNym }));
                    try {
                        const lnAddress = await this.fetchLightningAddressForUser(targetPubkey);
                        if (lnAddress) {
                            this.showZapModal(messageId, targetPubkey, baseNym);
                        } else if (!this._zapWithoutLightning(messageId, targetPubkey, baseNym)) {
                            this.displaySystemMessage(this.uiText(`@{baseNym} cannot receive zaps (no lightning address set)`, { baseNym }));
                        }
                    } catch (_) {
                        this.displaySystemMessage(this.uiText(`Failed to check if @{baseNym} can receive zaps`, { baseNym }));
                    }
                }
            },
            slap: {
                icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M 1 8 Q 3 4 8 4 Q 11 4 13 6 L 15 4.5 L 15 11.5 L 13 10 Q 11 12 8 12 Q 3 12 1 8 Z" /><circle cx="5" cy="7.5" r="0.7" fill="currentColor" /><path d="M 9 6.5 Q 10 8 9 9.5" stroke-linecap="round" /></svg>',
                run: (msgEl) => {
                    const targetPubkey = msgEl.dataset.pubkey;
                    if (!targetPubkey || targetPubkey === this.pubkey) return;
                    if (typeof this.cmdSlap === 'function') this.cmdSlap(targetPubkey);
                }
            },
            hug: {
                icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="6" cy="5" r="2" /><circle cx="10" cy="5" r="2" /><path d="M 2 14 C 2 10 4 9 6 9 C 7 9 7.5 9.5 8 10 C 8.5 9.5 9 9 10 9 C 12 9 14 10 14 14" stroke-linecap="round" stroke-linejoin="round" /><path d="M 4 11.5 Q 8 9 12 11.5" stroke-linecap="round" /></svg>',
                run: (msgEl) => {
                    const targetPubkey = msgEl.dataset.pubkey;
                    if (!targetPubkey || targetPubkey === this.pubkey) return;
                    if (typeof this.cmdHug === 'function') this.cmdHug(targetPubkey);
                }
            },
            none: { icon: '', run: () => {} }
        };
        return ACTIONS[action] || null;
    },

    _swipeFacts(msgEl) {
        const contentEl = msgEl.querySelector('.message-content');
        const pk = msgEl.dataset.pubkey || '';
        const id = msgEl.dataset.messageId || '';
        return {
            id: !!id,
            content: !!(msgEl.dataset.rawContent || (contentEl && contentEl.textContent.trim())),
            author: !!pk,
            self: !!pk && pk === this.pubkey,
            anonLane: !!(id && typeof this._zapAnonLane === 'function' && this._zapAnonLane(id)),
        };
    },

    setupSwipeToReply(container = document.getElementById('messagesContainer')) {
        if (!container) return;

        let startX = 0;
        let startY = 0;
        let currentEl = null;
        let avatarEl = null;
        let direction = 0;
        let isSwiping = false;
        let swipeDistance = 0;
        let thresholdHapticFired = false;

        const getActions = () => {
            const enabled = this.settings && this.settings.gesturesEnabled !== false;
            return {
                enabled,
                left: enabled ? (this.settings?.swipeLeftAction || 'quote') : 'none',
                right: enabled ? (this.settings?.swipeRightAction || 'translate') : 'none',
                threshold: window.NymMessageActions.swipeThresholdPx(parseInt(this.settings?.swipeThreshold || 60, 10) || 60)
            };
        };

        // Bubble layout: find the sibling avatar when the swiped message is last in its stack.
        const findGroupAvatar = (msgEl) => {
            const stack = msgEl.parentElement;
            if (!stack || !stack.classList.contains('message-group-stack')) return null;
            if (stack.lastElementChild !== msgEl) return null;
            const group = stack.parentElement;
            if (!group || !group.classList.contains('message-group')) return null;
            return group.querySelector(':scope > .message-group-avatar');
        };

        container.addEventListener('touchstart', (e) => {
            const cfg = getActions();
            if (!cfg.enabled) return;
            const msgEl = e.target.closest('.message');
            if (!msgEl || !msgEl.dataset.messageId) return;
            if (e.touches.length > 1) { currentEl = null; return; }

            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            currentEl = msgEl;
            avatarEl = findGroupAvatar(msgEl);
            direction = 0;
            isSwiping = false;
            swipeDistance = 0;
            thresholdHapticFired = false;
        }, { passive: true });

        const EDGE_ZONE = 50;
        const RIGHT_EDGE_ZONE = 20;
        const SWIPE_START_THRESHOLD = 16;
        const SCROLL_SLOP = 18;

        const swipeFacts = (msgEl) => this._swipeFacts(msgEl);

        container.addEventListener('touchmove', (e) => {
            if (!currentEl) return;
            if (e.touches.length > 1) {
                if (!isSwiping) currentEl = null;
                return;
            }
            const cfg = getActions();

            const dx = e.touches[0].clientX - startX;
            const absDx = Math.abs(dx);
            const dy = Math.abs(e.touches[0].clientY - startY);

            if (!isSwiping && dy > SCROLL_SLOP && absDx <= dy * 1.5) {
                currentEl = null;
                return;
            }
            if (!isSwiping && absDx > SWIPE_START_THRESHOLD && absDx > dy * 1.5) {
                direction = dx < 0 ? -1 : 1;
                if ((direction > 0 && startX < EDGE_ZONE) || (direction < 0 && startX > window.innerWidth - RIGHT_EDGE_ZONE)) {
                    currentEl = null;
                    return;
                }
                const action = direction < 0 ? cfg.left : cfg.right;
                if (!action || !this._getSwipeActionConfig(action)
                    || !window.NymMessageActions.swipeActionApplies(action, swipeFacts(currentEl))) {
                    currentEl = null;
                    return;
                }
                isSwiping = true;
            }
            if (!isSwiping) return;

            e.preventDefault();
            swipeDistance = Math.min(Math.max(0, direction * dx), window.NymMessageActions.FOLLOW_CAP);
            const signed = direction < 0 ? -swipeDistance : swipeDistance;
            currentEl.style.transform = `translateX(${signed}px)`;
            currentEl.style.transition = 'none';
            if (avatarEl) {
                avatarEl.style.transform = `translateX(${signed}px)`;
                avatarEl.style.transition = 'none';
            }

            const isRightSwipeWithAvatar = direction > 0 && !!avatarEl;
            const indicatorClass = direction < 0
                ? 'swipe-reply-indicator'
                : 'swipe-reply-indicator swipe-reply-indicator-left' +
                    (isRightSwipeWithAvatar ? ' swipe-reply-indicator-past-avatar' : '');
            let indicator = currentEl.querySelector('.swipe-reply-indicator');
            if (!indicator) {
                indicator = document.createElement('div');
                indicator.className = indicatorClass;
                const action = direction < 0 ? cfg.left : cfg.right;
                const actionCfg = this._getSwipeActionConfig(action);
                indicator.innerHTML = actionCfg ? actionCfg.icon : '';
                currentEl.appendChild(indicator);
            } else {
                indicator.className = indicatorClass;
            }
            const pastThreshold = swipeDistance >= cfg.threshold;
            indicator.classList.toggle('visible', pastThreshold);
            if (pastThreshold && !thresholdHapticFired) {
                thresholdHapticFired = true;
                window.nymHaptic && window.nymHaptic('selection');
            } else if (!pastThreshold) {
                thresholdHapticFired = false;
            }
        }, { passive: false });

        const handleTouchEnd = () => {
            if (!currentEl) return;
            const cfg = getActions();

            if (isSwiping && swipeDistance >= cfg.threshold) {
                const action = direction < 0 ? cfg.left : cfg.right;
                const actionCfg = this._getSwipeActionConfig(action);
                if (actionCfg) actionCfg.run(currentEl);
            }

            currentEl.style.transition = 'transform 0.25s ease-out';
            currentEl.style.transform = '';
            if (avatarEl) {
                avatarEl.style.transition = 'transform 0.25s ease-out';
                avatarEl.style.transform = '';
            }

            const indicator = currentEl.querySelector('.swipe-reply-indicator');
            if (indicator) {
                setTimeout(() => indicator.remove(), 250);
            }

            currentEl = null;
            avatarEl = null;
            direction = 0;
            isSwiping = false;
            swipeDistance = 0;
        };

        container.addEventListener('touchend', handleTouchEnd, { passive: true });
        container.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    },

    setupMessageCopy() {
        if (this._messageCopyBound) return;
        this._messageCopyBound = true;
        document.addEventListener('copy', (e) => {
            if (!e.clipboardData) return;
            const text = this.messageSelectionText(window.getSelection());
            if (text === null) return;
            e.preventDefault();
            e.clipboardData.setData('text/plain', text);
        });
    },

    messageSelectionText(sel) {
        if (!sel || sel.isCollapsed || sel.rangeCount !== 1) return null;
        const range = sel.getRangeAt(0);
        const common = range.commonAncestorContainer;
        const root = common.nodeType === 1 ? common : common.parentElement;
        if (!root || root.closest('.message')) return null;
        const msgs = [...root.querySelectorAll('.message')].filter((m) => range.intersectsNode(m));
        if (!msgs.length) return null;
        const parts = [];
        try {
            for (const m of msgs) {
                const c = m.querySelector('.message-content');
                if (!c || !range.intersectsNode(c)) continue;
                const r = document.createRange();
                r.selectNodeContents(c);
                const meta = c.querySelector(':scope > .bubble-time-inner');
                if (meta) r.setEndBefore(meta);
                if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
                if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);
                sel.removeAllRanges();
                sel.addRange(r);
                const t = sel.toString();
                if (t) parts.push(t);
            }
        } finally {
            sel.removeAllRanges();
            sel.addRange(range);
        }
        return parts.join('\n');
    },

    setupDoubleClickToReply(container = document.getElementById('messagesContainer')) {
        if (!container) return;

        container.addEventListener('dblclick', (e) => {
            if ('ontouchstart' in window) return;

            const msgEl = e.target.closest('.message');
            if (!msgEl || !msgEl.dataset.messageId) return;

            if (e.target.closest('a') || e.target.closest('.message-author')) return;

            if (!msgEl.dataset.pubkey) return;

            // Build the author from data attributes so flair emoji don't leak into quote text.
            const baseNym = this.stripPubkeySuffix(msgEl.dataset.author || 'nym');
            const suffix = this.getPubkeySuffix(msgEl.dataset.pubkey);
            const authorText = `${baseNym}#${suffix}`;
            const cleanContent = msgEl.dataset.rawContent || msgEl.querySelector('.message-content')?.textContent.replace(/\d{1,2}:\d{2}\s*(AM|PM)?\s*$/i, '').trim();

            if (cleanContent) {
                window.getSelection()?.removeAllRanges();
                this.setQuoteReply(authorText, cleanContent, msgEl.dataset.messageId, msgEl.dataset.pubkey);
            }
        });
    },

    async sendMessage() {
        const input = document.getElementById('messageInput');
        let channelClaim = null;
        let content = input.value.trim();
        if (typeof this.stripBlockedEmoji === 'function') content = this.stripBlockedEmoji(content).trim();

        // Attachment URLs are appended from their tiles; unfinished or failed uploads contribute nothing.
        if (typeof this.composerHasPendingUploads === 'function'
            && this.composerHasPendingUploads()) {
            this.displaySystemMessage('Still uploading — send again once the attachments finish.');
            return;
        }
        const attachmentUrls = typeof this.composerAttachmentUrls === 'function'
            ? this.composerAttachmentUrls() : [];
        if (attachmentUrls.length) {
            content = (content ? content + ' ' : '') + attachmentUrls.join(' ');
        }

        if (this.pendingQuote && !this._refreshPendingQuote()) return;
        if (!content && !this.pendingQuote) return;

        const meshOnly = typeof this.meshShouldCarry === 'function' &&
            this.meshShouldCarry(this.currentGeohash || this.currentChannel);
        const bluetoothChannel = !this.inPMMode && typeof this.isBluetoothMeshChannel === 'function' &&
            this.isBluetoothMeshChannel(this.currentGeohash || this.currentChannel);
        const pmRoute = (this.inPMMode && !this.currentGroup && this.currentPM && typeof this.meshRouteFor === 'function')
            ? this.meshRouteFor({ pubkey: this.currentPM }) : 'nostr';
        const meshPm = (pmRoute !== 'nostr' && typeof this.meshPmPeerId === 'function') ? this.meshPmPeerId(this.currentPM) : null;
        const meshRefusal = (!this.inPMMode && typeof this.meshSendRefused === 'function')
            ? this.meshSendRefused(this.currentGeohash || this.currentChannel) : null;
        if (meshRefusal && !content.startsWith('/')) {
            this.displaySystemMessage(meshRefusal);
            return;
        }
        if (!this.inPMMode && !content.startsWith('/') && typeof this.meshGroupLocked === 'function'
            && this.meshGroupLocked(this.currentGeohash || this.currentChannel)) {
            this.meshPromptGroupPassword(this.currentGeohash || this.currentChannel);
            return;
        }
        if (!this.pendingEdit && this.inPMMode && this.currentGroup && !content.startsWith('/')
            && typeof this._gtGroupSendBlocked === 'function') {
            const blocked = this._gtGroupSendBlocked(content, this.currentGroup);
            if (blocked) {
                this.displaySystemMessage(blocked);
                return;
            }
        }
        if (!meshOnly && !this.attestBadge && !this._attestEnrolling && !this.inPMMode && !content.startsWith('/')
            && typeof this.ensureAttestBadge === 'function') {
            try { this.ensureAttestBadge(); } catch (_) { }
        }

        if (this.pendingEdit) {
            const edit = this.pendingEdit;
            this.cancelEditMessage();
            this._clearComposerForSend(input);

            const edited = this._editedContent(edit, content);
            if (edited === null) {
                return;
            }
            content = edited;

            if (edit.isGroup && edit.groupId) {
                await this.sendEditedGroupMessage(content, edit.messageId, edit.groupId, edit.nymMessageId);
            } else if (edit.isPM && this.currentPM) {
                await this.sendEditedPM(content, edit.messageId, this.currentPM, edit.nymMessageId);
            } else if (!edit.isPM) {
                await this.publishEditedChannelMessage(content, edit.messageId);
            }
            if (window.nymHaptic) window.nymHaptic('light');

            this.sendTypingStop();
            this.sendChannelTypingStop();
            input.focus();
            return;
        }

        const savedQuote = this.pendingQuote ? { author: this.pendingQuote.author, text: this.pendingQuote.text, fullText: this.pendingQuote.fullText } : null;
        const quoteSource = (this.pendingQuote && this.pendingQuote.sourceId) || '';
        const rawInput = content;

        const threadRoot = (typeof this._threadRootForSend === 'function')
            ? this._threadRootForSend() : null;
        // A plain reply in a thread rooted on a Nymbot message continues that conversation.
        const threadBotQuote = (!savedQuote && threadRoot && !this.inPMMode &&
            typeof this._threadBotQuoteContext === 'function')
            ? this._threadBotQuoteContext(threadRoot, this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel)
            : null;

        if (typeof this.aiConsentEnsure === 'function' && !rawInput.startsWith('/')) {
            const needsAi = (this.inPMMode && !this.currentGroup && this.currentPM)
                ? this.aiConsentNeededForPM(rawInput, this.currentPM)
                : (!this.inPMMode && !!this.currentGeohash && !bluetoothChannel && this.aiConsentNeededForChannel(rawInput, savedQuote || threadBotQuote));
            if (needsAi && !(await this.aiConsentEnsure('nymbot'))) {
                this.aiConsentBlocked('nymbot');
                return;
            }
        }

        if (this.pendingQuote) {
            const textLines = this.pendingQuote.text.split('\n');
            const anonQuote = !!(this.pendingQuote.sourceId && typeof this._anonLaneMsg === 'function' && this._anonLaneMsg(this.pendingQuote.sourceId));
            const quoteLine = (anonQuote ? `> ${textLines[0]}` : `> @${window.NymNickParse.headerName(this.pendingQuote.author)}: ${textLines[0]}`) +
                (textLines.length > 1 ? '\n' + textLines.slice(1).map(line => `> ${line}`).join('\n') : '');
            content = content ? `${quoteLine}\n\n${content}` : quoteLine;
            this.clearQuoteReply();
        }

        let meshPmContent = content;
        if (!content.startsWith('/')) {
            if (meshPm) meshPmContent = window.NymNickParse.lineQuote(content, true);
            if (!this.inPMMode && this.currentGeohash) {
                content = meshOnly ? window.NymNickParse.lineQuote(content) : this.channelQuote(content, this.currentGeohash);
            }
        }

        this.commandHistory.push(content);
        this.historyIndex = this.commandHistory.length;
        if (window.nymHaptic) window.nymHaptic('light');

        const flightKey = this._sendFlightKey(content, threadRoot);
        if (flightKey && this._sendInFlight(flightKey, content, threadRoot)) {
            this._clearComposerForSend(input);
            input.focus();
            return;
        }
        this._clearComposerForSend(input);
        if (flightKey) this._sendFlights.add(flightKey);
        try {
            if (content.startsWith('/')) {
                this.handleCommand(content);
            } else {
                if (this.inPMMode && this.currentGroup) {
                    channelClaim = typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null;
                    await this.sendGroupMessage(content, this.currentGroup, { threadRoot, claim: channelClaim });
                } else if (this.inPMMode && this.currentPM && meshPm
                    && (pmRoute !== 'meshFirst' || (typeof this.meshPmFits === 'function' && this.meshPmFits(meshPmContent)))) {
                    await this.sendPMOverMesh(meshPmContent, this.currentPM, meshPm, { failover: true, threadRoot });
                } else if (this.inPMMode && this.currentPM) {
                    channelClaim = typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null;
                    await this.sendPM(content, this.currentPM, { threadRoot, claim: channelClaim, quoteSource });
                } else if (this.currentGeohash) {
                    channelClaim = typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null;
                    // The Bluetooth mesh carries #mesh always, and any channel when the internet route is down.
                    if (meshOnly) {
                        await this._sendChannelOverMesh(content, this.currentGeohash, channelClaim);
                    } else {
                        const baseOpts = channelClaim ? { claim: channelClaim } : null;
                        const pubOpts = typeof this.meshChannelPublishOpts === 'function'
                            ? await this.meshChannelPublishOpts(this.currentGeohash, content, baseOpts) : baseOpts;
                        await this.publishMessage(content, this.currentGeohash, this.currentGeohash, threadRoot, pubOpts);
                    }
                    // Use rawInput for trigger detection, since the quote prepend may hide the prefix.
                    const ownInput = rawInput.replace(/^>.*$/gm, '>');
                    const isBotCmd = rawInput.startsWith('?') || /(^|[^A-Za-z0-9_])@nymbot(?:#[0-9a-f]{4})?(?![A-Za-z0-9_])/i.test(ownInput);
                    const botQuote = savedQuote || threadBotQuote;
                    const isNymbotReply = botQuote && /^nymbot(?:#[a-f0-9]{4})?$/i.test(botQuote.author);
                    if ((isBotCmd || isNymbotReply) && !bluetoothChannel) {
                        this._handleBotCommand(rawInput, this.currentGeohash, botQuote, content, threadRoot, undefined, channelClaim);
                    }
                }
            }
        } finally {
            if (flightKey) this._sendFlights.delete(flightKey);
        }

        this.sendTypingStop(channelClaim);
        this.sendChannelTypingStop(undefined, channelClaim);
        input.focus();
    },

    _clearComposerForSend(input) {
        if (!input) return;
        input.value = '';
        if (typeof this.clearComposerAttachments === 'function') this.clearComposerAttachments();
        this.autoResizeTextarea(input);
        this.hideCommandPalette();
        this.hideAutocomplete();
        this.hideEmojiAutocomplete();
    },

    _sendFlightKey(content, threadRoot) {
        if (!content || content.startsWith('/')) return null;
        let target = '';
        if (this.inPMMode && this.currentGroup) target = 'g:' + this.currentGroup;
        else if (this.inPMMode && this.currentPM) target = 'p:' + this.currentPM;
        else if (this.currentGeohash) target = 'c:' + this.currentGeohash;
        else return null;
        if (!(this._sendFlights instanceof Set)) this._sendFlights = new Set();
        return target + '\n' + (threadRoot || '') + '\n' + content;
    },

    _sendInFlight(key, content, threadRoot) {
        if (this._sendFlights instanceof Set && this._sendFlights.has(key)) return true;
        if (!(this.inPMMode && this.currentPM && !this.currentGroup)) return false;
        const list = this.pmMessages && this.pmMessages.get(this.getPMConversationKey(this.currentPM));
        if (!Array.isArray(list)) return false;
        for (let i = list.length - 1; i >= 0 && i >= list.length - 50; i--) {
            const m = list[i];
            if (m && m.isOwn && m.deliveryStatus === 'sending' && m.content === content && (m.threadRoot || null) === (threadRoot || null)) return true;
        }
        return false;
    },

    hideMessagesFromBlockedUser(pubkey) {
        document.querySelectorAll('.message').forEach(msg => {
            if (msg.dataset.pubkey === pubkey) {
                msg.style.display = 'none';
                msg.classList.add('blocked-user-message');
            }
        });

        document.querySelectorAll('.message-group').forEach(group => {
            if (group.dataset.pubkey === pubkey) {
                group.style.display = 'none';
                group.classList.add('blocked-user-group');
            }
        });

        this.messages.forEach((channelMessages, channel) => {
            channelMessages.forEach(msg => {
                if (msg.pubkey === pubkey) {
                    msg.blocked = true;
                }
            });
        });

        this.pmMessages.forEach((conversationMessages, conversationKey) => {
            conversationMessages.forEach(msg => {
                if (msg.pubkey === pubkey) {
                    msg.blocked = true;
                }
            });
        });

        if (typeof this._onUserBlockedForCall === 'function') this._onUserBlockedForCall(pubkey);
    },

    hideMessagesWithBlockedKeywords() {
        document.querySelectorAll('.message').forEach(msg => {
            const content = msg.querySelector('.message-content');
            const author = msg.dataset.author || '';
            const contentText = content ? content.textContent.toLowerCase() : '';
            const cleanNick = this.parseNymFromDisplay(author).toLowerCase();
            const hasBlocked = Array.from(this.blockedKeywords).some(kw =>
                contentText.includes(kw) || (cleanNick && cleanNick.includes(kw))
            );

            if (hasBlocked) {
                msg.style.display = 'none';
                msg.classList.add('blocked');
            }
        });
    },

    _restorePqVerdicts(pubkey) {
        if (!pubkey || !this.pmMessages || typeof this.pqSealRootVerdict !== 'function') return;
        const touched = new Set();
        const persist = (k) => { if (typeof this.persistPMMessages === 'function') this.persistPMMessages(k); };
        this.pmMessages.forEach((list, key) => {
            if (!Array.isArray(list)) return;
            for (const m of list) {
                if (!m || !m.pqPending || m.isOwn || m.pubkey !== pubkey) continue;
                const id = m.nymMessageId || m.id;
                const v = this.pqSealRootVerdict(pubkey);
                if (v === null && typeof this.pqResolveRootVerdict === 'function') {
                    this.pqResolveRootVerdict(pubkey, id, (x) => {
                        if (!m.pqPending) return;
                        delete m.pqPending;
                        m.pqRoot = x === true;
                        persist(key);
                    });
                } else if (v !== null) {
                    delete m.pqPending;
                    touched.add(key);
                    m.pqRoot = v === true;
                    if (typeof this.refreshMessagePqBadge === 'function') this.refreshMessagePqBadge(id);
                }
            }
        });
        touched.forEach(persist);
    },

    _resumeOwedPqVerdicts() {
        if (!this.pmMessages) return;
        const owed = new Set();
        this.pmMessages.forEach((list) => {
            if (!Array.isArray(list)) return;
            for (const m of list) {
                if (m && m.pqPending && !m.isOwn && m.pubkey && !(this.blockedUsers && this.blockedUsers.has(m.pubkey))) owed.add(m.pubkey);
            }
        });
        owed.forEach((pk) => this._restorePqVerdicts(pk));
    },

    showMessagesFromUnblockedUser(pubkey) {
        this._restorePqVerdicts(pubkey);
        // Unmark stored messages first.
        this.messages.forEach((channelMessages, channel) => {
            channelMessages.forEach(msg => {
                if (msg.pubkey === pubkey) {
                    delete msg.blocked;
                }
            });
        });

        this.pmMessages.forEach((conversationMessages, conversationKey) => {
            conversationMessages.forEach(msg => {
                if (msg.pubkey === pubkey) {
                    delete msg.blocked;
                }
            });
        });

        const personHidden = typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey);
        const index = typeof this._messageIndex === 'function' ? this._messageIndex() : null;
        document.querySelectorAll('.message.blocked-user-message').forEach(msg => {
            if (msg.dataset.pubkey !== pubkey) return;
            const found = msg.dataset.messageId && index ? index.get(msg.dataset.messageId) : null;
            let hidden;
            if (found && typeof this.isContentHidden === 'function') {
                hidden = this.isContentHidden(found);
            } else {
                const content = msg.querySelector('.message-content');
                hidden = personHidden || (!!content && this.hasBlockedKeyword(content.textContent));
            }
            msg.style.display = '';
            msg.classList.remove('blocked-user-message');
            msg.classList.toggle('blocked', hidden);
        });

        document.querySelectorAll('.message-group.blocked-user-group').forEach(group => {
            if (group.dataset.pubkey === pubkey) {
                group.style.display = '';
                group.classList.remove('blocked-user-group');
            }
        });

        if (typeof this._onUserUnblockedForCall === 'function') this._onUserUnblockedForCall(pubkey);
    },

    cacheCurrentContainerDOM() {
        if (this._threadTail && typeof this._threadAttachTail === 'function') this._threadAttachTail(this._threadTail, true);
        const container = document.getElementById('messagesContainer');
        if (!container) return;
        const previousKey = container.dataset.lastChannel;
        if (!previousKey || container.children.length === 0) return;
        if (this._chWinDetached(previousKey)) {
            this.channelWindowEnd.delete(previousKey);
            this.channelDOMCache.delete(previousKey);
            return;
        }

        // Track ids in DOM order to locate the cached slice on restore, robust to truncation and dedup.
        const renderedIds = [];
        const domMsgs = container.querySelectorAll('[data-message-id]');
        for (let i = 0; i < domMsgs.length; i++) {
            const el = domMsgs[i];
            if (el.classList && el.classList.contains('poll-message')) continue;
            if (el.parentElement && el.parentElement.closest('[data-message-id]')) continue;
            const id = el.dataset.messageId;
            if (id) renderedIds.push(id);
        }
        if (renderedIds.length === 0) return;

        const fragment = document.createDocumentFragment();
        while (container.firstChild) {
            fragment.appendChild(container.firstChild);
        }

        const isPM = container.dataset.virtualScrollIsPM === 'true';
        const renderedStart = isPM
            ? this.pmRenderedStart.get(previousKey)
            : this.channelRenderedStart.get(previousKey);

        this.channelDOMCache.set(previousKey, {
            fragment,
            renderedIds,
            isPM,
            renderedStart: (typeof renderedStart === 'number') ? renderedStart : null,
            virtualScrollState: {
                currentStartIndex: this.virtualScroll.currentStartIndex,
                currentEndIndex: this.virtualScroll.currentEndIndex
            }
        });

        if (this.channelDOMCache.size > 5) {
            const oldestKey = this.channelDOMCache.keys().next().value;
            this.channelDOMCache.delete(oldestKey);
        }
    },

    _mentionLookup(mentionEl) {
        const NP = window.NymNickParse;
        if (!mentionEl || !NP) return null;
        const direct = mentionEl.getAttribute('data-mention-pubkey');
        if (direct) return { pubkey: direct };
        const name = mentionEl.getAttribute('data-nym');
        if (name == null) return null;
        const sfx = (mentionEl.getAttribute('data-sfx') || '').toLowerCase();
        if (sfx) return NP.resolveMention(name, sfx, this._suffixUsers(sfx));
        return NP.resolveMention(name, '', typeof this.nickUsers === 'function' ? this.nickUsers() : []);
    },

    _resolveMentionPubkey(mentionEl) {
        const hit = this._mentionLookup(mentionEl);
        return hit && hit.pubkey ? hit.pubkey : null;
    },

    // The clicked message's own column under column view, otherwise the single container.
    _quoteJumpTargetFor(el) {
        const colList = (el && el.closest) ? el.closest('.cv-column-list') : null;
        if (colList) return { container: colList, scroller: colList.closest('.cv-column-scroller') };
        return {
            container: document.getElementById('messagesContainer'),
            scroller: this._getMessagesScroller ? this._getMessagesScroller() : document.getElementById('messagesScroller')
        };
    },

    // The suffix is matched anywhere, since badges and flair (with SVG edition numbers) follow it.
    _parseQuotedAuthor(authorText) {
        const text = String(authorText || '').replace(/^@/, '').replace(/:\s*$/, '').trim();
        const sfxMatch = text.match(/#([0-9a-f]{4})/i);
        return {
            name: text.replace(/#[0-9a-f]{4}.*$/i, '').trim(),
            suffix: sfxMatch ? sfxMatch[1].toLowerCase() : null
        };
    },

    // Read up front so the jump can outlive the element, which closing a thread view re-renders away.
    _quoteJumpDescriptor(blockquoteEl) {
        const authorEl = blockquoteEl.querySelector('.quote-author');
        let authorText = '';
        if (authorEl) {
            const authorClone = authorEl.cloneNode(true);
            authorClone.querySelectorAll('img, svg, .flair-badge, .verified-badge, .supporter-badge, .friend-badge')
                .forEach(n => n.remove());
            authorText = authorClone.textContent || '';
        }
        const parsedAuthor = this._parseQuotedAuthor(authorText);
        const clone = blockquoteEl.cloneNode(true);
        // The author header and truncation toggle are chrome, not quoted text.
        clone.querySelectorAll('.quote-author, .read-more-btn').forEach(n => n.remove());
        clone.querySelectorAll('[data-ln-invoice], [data-ecash], [data-scruple]').forEach(n => { n.textContent = n.getAttribute('data-ln-invoice') || n.getAttribute('data-ecash') || n.getAttribute('data-scruple'); });
        const quotedText = (clone.textContent || '').trim().replace(/\s+/g, ' ');
        if (!quotedText) return null;
        const hostMsg = blockquoteEl.closest('.message');
        return {
            quotedName: parsedAuthor.name,
            quotedSuffix: parsedAuthor.suffix,
            needle: quotedText.slice(0, 200),
            hostKey: hostMsg ? hostMsg.dataset.messageId : null
        };
    },

    // threads.js excludes quotes from the body click, so this is the only thing a quote click does.
    _scrollToQuotedMessage(blockquoteEl) {
        if (!blockquoteEl) return;
        const desc = this._quoteJumpDescriptor(blockquoteEl);
        if (!desc) return;
        const target = this._quoteJumpTargetFor(blockquoteEl);
        if (!target.container) return;
        // Search the thread first, since the flat view collapses thread replies away.
        const inThread = blockquoteEl.closest('.thread-view-active') && this.activeThread;
        if (inThread) {
            const pool = typeof this._threadJumpPool === 'function' ? this._threadJumpPool(blockquoteEl) : null;
            if (this._jumpToQuotedMessage(desc, target, { domOnly: true, pool })) return;
            if (typeof this.closeThreadView === 'function') {
                if (typeof this._usLeaveThread === 'function') this._usLeaveThread();
                else this.closeThreadView();
                const column = target.container.id !== 'messagesContainer';
                requestAnimationFrame(() => this._jumpToQuotedMessage(desc, column && target.container.isConnected ? target : this._quoteJumpTargetFor(null)));
                return;
            }
        }
        this._jumpToQuotedMessage(desc, target);
    },

    // Returns whether it found the message; `domOnly` limits it to rendered rows and stays silent on a miss.
    _jumpToQuotedMessage(desc, target, opts = {}) {
        const container = target && target.container;
        if (!container || !desc) return;
        const { quotedName, quotedSuffix, needle, hostKey } = desc;
        // The needle is rendered text while the haystack is stored source, so both are normalized before comparing.
        const loose = (str) => (str || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        const looseNeedle = loose(needle);
        const scoreHaystack = (haystack) => {
            if (!haystack) return 0;
            if (haystack === needle) return 1000;
            if (haystack.includes(needle)) return 500;
            if (needle.length > 20 && haystack.includes(needle.slice(0, 80))) return 250;
            if (!looseNeedle) return 0;
            const looseHay = loose(haystack);
            if (!looseHay) return 0;
            if (looseHay === looseNeedle) return 900;
            if (looseNeedle.length >= 8 && looseHay.includes(looseNeedle)) return 400;
            if (looseNeedle.length >= 20 && looseHay.includes(looseNeedle.slice(0, 60))) return 200;
            return 0;
        };
        const matchesAuthor = (author, pubkey) => {
            const suffix = (pubkey || '').slice(-4).toLowerCase();
            // A recorded #suffix is the identity, so the displayed nym need not agree.
            if (quotedSuffix) return suffix === quotedSuffix;
            const trimmed = (author || '').trim();
            const baseAuthor = this.stripPubkeySuffix(trimmed);
            if (quotedName && baseAuthor !== quotedName && trimmed !== quotedName) return false;
            return true;
        };
        const stripQuoteLines = (raw) => raw.split(/\r?\n/).filter(l => !l.startsWith('>')).join(' ').replace(/\s+/g, ' ').trim();

        const P = window.NymDmPolls;
        const scoreMessage = (content) => {
            const text = content || '';
            const poll = P && text.indexOf('nympoll:') !== -1 ? P.parsePoll(text) : null;
            if (poll) return P.quoteMatch(needle, poll.question);
            const raw = text.replace(/\s+/g, ' ').trim();
            return raw ? scoreHaystack(stripQuoteLines(text) || raw) : 0;
        };

        const findInDom = () => {
            const candidates = container.querySelectorAll('.message[data-message-id]');
            let bestEl = null;
            let bestScore = -1;
            for (const el of candidates) {
                if (hostKey && el.dataset.messageId === hostKey) continue;
                if (!matchesAuthor(el.dataset.author, el.dataset.pubkey)) continue;
                const score = scoreMessage(el.dataset.rawContent);
                if (score > bestScore) { bestScore = score; bestEl = el; }
            }
            return bestScore > 0 ? bestEl : null;
        };

        const pickIndex = (store) => {
            let targetIdx = -1;
            let bestScore = -1;
            for (let i = 0; i < store.length; i++) {
                const m = store[i];
                if (!m) continue;
                const mKey = (m.isPM && m.nymMessageId) ? m.nymMessageId : m.id;
                if (hostKey && mKey === hostKey) continue;
                if (!matchesAuthor(m.author, m.pubkey)) continue;
                const score = scoreMessage(m.content);
                if (score > bestScore) { bestScore = score; targetIdx = i; }
            }
            return bestScore > 0 ? targetIdx : -1;
        };

        let best = null;
        if (Array.isArray(opts.pool) && typeof this._threadRevealReply === 'function') {
            const hit = opts.pool[pickIndex(opts.pool)];
            const id = hit ? this._threadRowKey(hit) : null;
            if (id && this._threadRevealReply(id)) best = container.querySelector(this._threadSel(id));
        }
        if (!best) best = findInDom();

        if (!best && !opts.domOnly) {
            const isPM = container.dataset.virtualScrollIsPM === 'true';
            const storageKey = this._quoteJumpKey(container);
            if (storageKey) {
                const store = isPM ? this.getFilteredPMMessages(storageKey) : this.getFilteredMessages(storageKey);
                // Search the whole store, since rows scrolled far up are trimmed from the DOM.
                const targetIdx = pickIndex(store);
                if (targetIdx >= 0) {
                    const targetMsg = store[targetIdx];
                    this._revealStoredRow(container, storageKey, isPM, targetIdx, targetMsg.id);
                    // Resolve by id rather than the fuzzy scan, which could lose it to a mismatch.
                    const domId = (targetMsg.isPM && targetMsg.nymMessageId) ? targetMsg.nymMessageId : targetMsg.id;
                    if (domId) {
                        for (const el of container.querySelectorAll('.message[data-message-id]')) {
                            if (el.dataset.messageId === domId) { best = el; break; }
                        }
                    }
                    if (!best) best = findInDom();
                }
                if (!best && !isPM && P && P.isQuote(needle)) {
                    const pollId = this._quotedPollId(desc, storageKey, matchesAuthor);
                    if (pollId) best = this._pollRevealRow(container, storageKey, pollId);
                    else if (!opts.fetched) {
                        this._pollFetchChannel(storageKey).then(() => {
                            if (!container.isConnected || this._quoteJumpKey(container) !== storageKey || container.dataset.virtualScrollIsPM === 'true') return;
                            this._jumpToQuotedMessage(desc, target, { fetched: true });
                        });
                        return true;
                    }
                }
            }
        }

        if (!best) {
            if (!opts.domOnly) this.displaySystemMessage('Original message is not available');
            return false;
        }
        const scroller = target.scroller;
        if (typeof best.scrollIntoView === 'function') {
            this._readerJumpTo(best);
        } else if (scroller) {
            scroller.scrollTop = Math.max(0, best.offsetTop - 100);
        }
        best.classList.add('message-scroll-flash');
        setTimeout(() => best.classList.remove('message-scroll-flash'), 1600);
        return true;
    },

    _quoteJumpKey(container) {
        const key = container.dataset.virtualScrollKey;
        if (key || container.id !== 'messagesContainer' || this._cvActive || this.inPMMode) return key || null;
        return this.currentGeohash ? `#${this.currentGeohash}` : (this.currentChannel || null);
    },

    _revealStoredRow(container, key, isPM, index, id) {
        const startMap = isPM ? this.pmRenderedStart : this.channelRenderedStart;
        const column = container.id !== 'messagesContainer' ? container.closest('.cv-column-scroller') : null;
        const held = this._cvLoadCtx;
        if (column) this._cvLoadCtx = { container, scroller: column };
        try {
            if (!isPM && !column) this._chWinJumpTo(key, id);
            for (let safety = 60; safety > 0 && (startMap.get(key) || 0) > index; safety--) {
                if (!(isPM ? this.loadOlderPMMessages(key, id) : this.loadOlderChannelMessages(key, id))) break;
            }
        } finally {
            this._cvLoadCtx = held;
        }
    },

    findMessageElementsAnywhere(messageId) {
        if (!messageId) return [];
        const sel = `[data-message-id="${String(messageId).replace(/"/g, '\\"')}"]`;
        const top = (el) => !(el.parentElement && el.parentElement.closest(sel));
        const out = Array.from(document.querySelectorAll(sel)).filter(top);
        if (this.channelDOMCache && this.channelDOMCache.size > 0) {
            for (const cached of this.channelDOMCache.values()) {
                if (cached && cached.fragment) out.push(...Array.from(cached.fragment.querySelectorAll(sel)).filter(top));
            }
        }
        return out;
    },

    findMessageElementAnywhere(messageId) {
        if (!messageId) return null;
        const safeId = String(messageId).replace(/"/g, '\\"');
        const live = document.querySelector(`[data-message-id="${safeId}"]`);
        if (live) return live;
        if (this.channelDOMCache && this.channelDOMCache.size > 0) {
            for (const cached of this.channelDOMCache.values()) {
                if (cached && cached.fragment) {
                    const el = cached.fragment.querySelector(`[data-message-id="${safeId}"]`);
                    if (el) return el;
                }
            }
        }
        return null;
    },

    loadChannelMessages(displayName, place = null) {
        const container = document.getElementById('messagesContainer');
        const storageKey = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;

        // Force a re-render if the DOM is empty while stored messages exist.
        if (container.dataset.lastChannel === storageKey) {
            const storedCount = this.getFilteredMessages(storageKey).length;
            const domCount = container.querySelectorAll('.message[data-message-id]').length;
            if (storedCount === 0 || domCount > 0) {
                return;
            }
        }

        if (this._renderAbortKey) {
            this._renderAbortKey = null;
        }

        this._clearMessageSkeleton(container);

        this.cacheCurrentContainerDOM();
        container.dataset.lastChannel = storageKey;

        // Compare against the filtered set so the cached fragment and visible set stay aligned.
        const filteredMessages = this.getFilteredMessages(storageKey);
        const cached = this.channelDOMCache.get(storageKey);

        if (cached && this._tryRestoreCachedDOM(container, cached, storageKey, filteredMessages, false)) {
            this.renderChannelPolls();
            return;
        }

        this.channelDOMCache.delete(storageKey);
        container.innerHTML = '';

        if (filteredMessages.length === 0) {
            // Shimmer first; if nothing loads, settle into a note that clears when a message arrives.
            this._showMessageSkeleton(container, () => this._appendEmptyNote(container, this._channelEmptyText(displayName), true), storageKey);
            this.renderChannelPolls();
            return;
        }

        this.renderMessagesWithVirtualScroll(container, storageKey, true, false, filteredMessages, place);
        this._applyDirectHistoryNote(container);

        this.renderChannelPolls();
    },

    _tryRestoreCachedDOM(container, cached, storageKey, currentMessages, isPM) {
        const renderedIds = cached.renderedIds;
        if (!Array.isArray(renderedIds) || renderedIds.length === 0) return false;

        // If the cached fragment's last message is missing from the filtered array, the cache is stale.
        const lastId = renderedIds[renderedIds.length - 1];
        let lastIdx = -1;
        for (let i = currentMessages.length - 1; i >= 0; i--) {
            const m = currentMessages[i];
            const id = (m.isPM && m.nymMessageId) ? m.nymMessageId : m.id;
            if (id === lastId) { lastIdx = i; break; }
        }
        if (lastIdx === -1) return false;

        // The cached fragment must still be a contiguous tail of the current array.
        const firstId = renderedIds[0];
        const firstExpectedIdx = lastIdx - renderedIds.length + 1;
        if (firstExpectedIdx < 0) return false;
        const firstMsg = currentMessages[firstExpectedIdx];
        const firstMsgId = firstMsg && ((firstMsg.isPM && firstMsg.nymMessageId) ? firstMsg.nymMessageId : firstMsg.id);
        if (firstMsgId !== firstId) return false;

        container.innerHTML = '';
        container.appendChild(cached.fragment);
        this.channelDOMCache.delete(storageKey);
        container.querySelectorAll('[data-settle-read-more]').forEach((row) => {
            delete row.dataset.settleReadMore;
            this._settleReadMore(this._readMoreTargetsOf(row));
        });

        if (cached.virtualScrollState) {
            this.virtualScroll.currentStartIndex = cached.virtualScrollState.currentStartIndex;
            this.virtualScroll.currentEndIndex = cached.virtualScrollState.currentEndIndex;
        }
        container.dataset.virtualScrollKey = storageKey;
        container.dataset.virtualScrollIsPM = isPM ? 'true' : 'false';

        // Keep renderedStart in sync so loadOlderXxxMessages doesn't use a stale offset.
        if (isPM) {
            this.pmRenderedStart.set(storageKey, firstExpectedIdx);
        } else {
            this.channelRenderedStart.set(storageKey, firstExpectedIdx);
        }

        // Partial hit: render trailing messages that arrived while we were away.
        const trailing = currentMessages.slice(lastIdx + 1);
        if (trailing.length > 0) {
            this.virtualScroll.suppressAutoScroll = true;
            this._suppressSound = true;
            this._suppressBubbleRewrap = true;
            this._bulkAppending = true;
            for (let i = 0; i < trailing.length; i++) {
                this.displayMessage(trailing[i]);
            }
            this._bulkAppending = false;
            this._suppressSound = false;
            this._suppressBubbleRewrap = false;
            this.virtualScroll.suppressAutoScroll = false;
        }

        // Recompute grouping now that the cached fragment is back in the live container.
        this._recomputeAllBubbleGrouping(container);

        if (this.settings.autoscroll) {
            this.userScrolledUp = false;
            const scroller = this._getMessagesScroller();
            this._readerReset(scroller);
            if (scroller) {
                scroller.scrollTop = 0;
                requestAnimationFrame(() => {
                    scroller.scrollTop = 0;
                });
            }
        }
        if (typeof this.retranslateVisibleMessages === 'function') this.retranslateVisibleMessages();
        return true;
    },

    getFilteredMessages(storageKey, subset) {
        const messages = this.messages.get(storageKey) || [];

        // Hide thread replies from the flat view only when the root is present locally.
        const _threadsOn = typeof this.threadsEnabled === 'function' && this.threadsEnabled();

        const clientGates = this._clientGatesActive();
        return (Array.isArray(subset) ? subset : messages).filter(msg => this._channelMsgVisible(msg, messages, _threadsOn, clientGates))
            .sort((a, b) => this._compareMessages(a, b));
    },

    _channelMsgVisible(msg, list, threadsOn, gates) {
        if (typeof this._consumePendingDeletion === 'function' && this._consumePendingDeletion(msg)) return false;
        if (!this._channelDrawn(msg, list, threadsOn, gates)) return false;
        return !this.isContentHidden(msg);
    },

    _channelDrawn(msg, messages, threadsOn, clientGates) {
        if (!msg || msg.blocked) return false;
        if (typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(msg)) return false;
        if (typeof this._ctHidden === 'function' && this._ctHidden(msg)) return false;
        if (WOT_SPAM_GATE && clientGates && !msg.isOwn && !this.isFriend(msg.pubkey) &&
            !this.nymchatPubkeys.has(msg.pubkey) && this._isPubkeyGated(msg.pubkey)) {
            return false;
        }
        return !(threadsOn && msg.threadRoot && this._hasLocalThreadRoot(messages, msg.threadRoot));
    },

    _buildMessageSkeleton() {
        const bubble = document.body.classList.contains('chat-bubbles');
        const vh = window.innerHeight || 800;
        const count = Math.min(50, Math.max(8, Math.ceil(vh / (bubble ? 56 : 40)) + 3));
        const sk = document.createElement('div');
        sk.className = 'msg-skeleton';
        sk.setAttribute('aria-hidden', 'true');
        sk.innerHTML = bubble ? this._bubbleSkeletonHtml(count) : this._ircSkeletonHtml(count);
        return sk;
    },

    // IRC rows reuse the real message classes so layout matches exactly.
    _ircSkeletonHtml(count) {
        const pattern = [
            [2, ['skl-3']], [1, ['skl-4', 'skl-2']], [3, ['skl-2']],
            [2, ['skl-3', 'skl-3', 'skl-1']], [1, ['skl-2']], [2, ['skl-4']],
            [3, ['skl-1']], [1, ['skl-3', 'skl-2']], [2, ['skl-2']],
            [2, ['skl-4', 'skl-3']], [1, ['skl-1']], [3, ['skl-3']],
            [2, ['skl-2', 'skl-1']], [1, ['skl-4']]
        ];
        let html = '';
        for (let i = 0; i < count; i++) {
            const [a, lines] = pattern[i % pattern.length];
            html += `<div class="message"><span class="message-time"><span class="sk-bar sk-time"></span></span>` +
                `<span class="message-author"><span class="sk-bar sk-author ska-${a}"></span></span>` +
                `<span class="message-content">${lines.map(w => `<span class="sk-line ${w}"></span>`).join('')}</span></div>`;
        }
        return html;
    },

    // Grouped bubbles with avatars; the first line of each bubble drives its width.
    _bubbleSkeletonHtml(count) {
        const pattern = [
            { self: false, bubbles: [[3, 3], [1, 1]] },
            { self: true, bubbles: [[2, 2]] },
            { self: false, bubbles: [[1, 1]] },
            { self: true, bubbles: [[1, 1], [3, 2], [1, 1]] },
            { self: false, bubbles: [[4, 4]] },
            { self: true, bubbles: [[2, 1]] },
            { self: false, bubbles: [[3, 2], [1, 1]] },
            { self: true, bubbles: [[3, 3]] },
            { self: false, bubbles: [[2, 1]] }
        ];
        let html = '';
        for (let i = 0; i < count; i++) {
            const g = pattern[i % pattern.length];
            const avatar = g.self ? '' : `<div class="message-group-avatar"><div class="sk-avatar"></div></div>`;
            const stack = g.bubbles.map(([base, n], idx) => {
                let lines = '';
                for (let j = 0; j < n; j++) {
                    lines += `<span class="sk-line skb-${Math.max(1, base - j)}"></span>`;
                }
                const grouped = idx > 0 ? ' bubble-grouped' : '';
                return `<div class="message${g.self ? ' self' : ''}${grouped}"><div class="message-content">${lines}</div></div>`;
            }).join('');
            html += `<div class="message-group${g.self ? ' group-self' : ''}">${avatar}<div class="message-group-stack">${stack}</div></div>`;
        }
        return html;
    },

    // settleFn runs once after a grace period if no real message arrived; a message clears everything sooner.
    _showMessageSkeleton(container, settleFn, key) {
        if (!container) return;
        if (container.querySelector('.message[data-message-id]')) return;
        this._clearMessageSkeleton(container);
        container.appendChild(this._buildMessageSkeleton());
        if (!this._emptyFeedsSeen) this._emptyFeedsSeen = new Set();
        const again = !!key && this._emptyFeedsSeen.has(key);
        container._skelTimer = setTimeout(() => {
            container._skelTimer = null;
            const hadReal = !!container.querySelector('.message[data-message-id]');
            const sk = container.querySelector(':scope > .msg-skeleton');
            if (sk) sk.remove();
            if (key) this._emptyFeedsSeen[hadReal ? 'delete' : 'add'](key);
            if (!hadReal && typeof settleFn === 'function') {
                try { settleFn(); } catch (_) { }
            }
        }, again ? 400 : (this._msgSkeletonSettleMs || 3000));
    },

    _clearMessageSkeleton(container) {
        if (!container) return;
        if (container._skelTimer) { clearTimeout(container._skelTimer); container._skelTimer = null; }
        const sk = container.querySelector(':scope > .msg-skeleton');
        if (sk) sk.remove();
        if (container._emptyNote) { container._emptyNote.remove(); container._emptyNote = null; }
    },

    _directHistoryMissing() {
        if (this.useRelayProxy || this.inPMMode || this._cvActive) return false;
        const key = String(this.currentGeohash || this.currentChannel || '').toLowerCase();
        return !!(key && this._archiveUnavailable && this._archiveUnavailable.has(key));
    },

    _channelEmptyText(displayName) {
        if (this._directHistoryMissing()) return this.uiText("Earlier messages aren't available in direct connection mode");
        return `No recent messages in ${displayName}`;
    },

    _applyDirectHistoryNote(container) {
        if (!container) return;
        const existing = container.querySelector(':scope > .msg-history-note');
        if (!this._directHistoryMissing() || !container.querySelector('.message[data-message-id]')) {
            if (existing) existing.remove();
            return;
        }
        if (existing) return;
        const note = document.createElement('div');
        note.className = 'msg-empty-note msg-history-note';
        note.textContent = this.uiText('Earlier messages may be incomplete in direct connection mode');
        container.insertBefore(note, container.firstChild);
    },

    _refreshDirectHistoryNote(names) {
        if (this.inPMMode || this._cvActive) return;
        const key = String(this.currentGeohash || this.currentChannel || '').toLowerCase();
        if (!key || (names && !names.includes(key))) return;
        const container = document.getElementById('messagesContainer');
        if (!container) return;
        if (container._emptyNote) {
            container._emptyNote.querySelector('.msg-empty-text').textContent = this._channelEmptyText(this.currentGeohash ? `#${this.currentGeohash}` : `#${this.currentChannel}`);
            return;
        }
        this._applyDirectHistoryNote(container);
    },

    _emptyChannelActions() {
        const row = document.createElement('div');
        row.className = 'msg-empty-actions';
        const add = (label, run, main) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'msg-empty-action' + (main ? ' primary' : '');
            b.textContent = this.uiText(label);
            b.addEventListener('click', run);
            row.appendChild(b);
        };
        add('Say hi', () => {
            const input = document.getElementById('messageInput');
            if (input) input.focus();
        }, true);
        add('Invite people', () => this.shareChannel());
        add('Explore channels', () => this.showGeohashExplorer());
        return row;
    },

    // Tracked so displayMessage can drop it when a message arrives.
    _appendEmptyNote(container, text, actions = false) {
        if (!container) return;
        if (container.querySelector('.message[data-message-id]')) return;
        if (container._emptyNote) container._emptyNote.remove();
        const note = document.createElement('div');
        note.className = 'msg-empty-note';
        const line = document.createElement('div');
        line.className = 'msg-empty-text';
        line.textContent = text;
        note.appendChild(line);
        if (actions) note.appendChild(this._emptyChannelActions());
        container.appendChild(note);
        container._emptyNote = note;
    },

    // isPM: uses pmMessages with conversationKey instead of messages with storageKey.
    renderMessagesWithVirtualScroll(container, storageKey, scrollToBottom = true, isPM = false, filtered = null, place = null) {
        if ((this._threadTail || this._threadHeld) && typeof this._threadDropHeldIn === 'function') this._threadDropHeldIn(container);
        const messages = Array.isArray(filtered) ? filtered : (isPM ? this.getFilteredPMMessages(storageKey) : this.getFilteredMessages(storageKey));
        const mainScroller = container.id === 'messagesContainer' && !this._cvActive ? this._getMessagesScroller() : null;
        const keep = !scrollToBottom || !mainScroller ? null : (place || (container.dataset.virtualScrollKey === storageKey && this._readerAwayOn(mainScroller)
            ? this._readerPlace(container, mainScroller) : null));
        if (!isPM && this.channelWindowEnd) this.channelWindowEnd.delete(storageKey);

        container.dataset.virtualScrollKey = storageKey;
        container.dataset.virtualScrollIsPM = isPM ? 'true' : 'false';

        container.innerHTML = '';

        if (messages.length === 0) {
            // Columns render through here while still empty; shimmer, then settle into a note.
            this._showMessageSkeleton(container, () => this._appendEmptyNote(container, 'No recent messages'), storageKey);
            if (!isPM && typeof this._renderPollsIn === 'function') this._renderPollsIn(container, storageKey);
            return;
        }

        const pageSize = isPM ? this.pmPageSize : this.channelPageSize;
        let startIdx = messages.length > pageSize ? messages.length - pageSize : 0;
        if (keep) {
            const at = messages.findIndex((m) => ((m && m.isPM && m.nymMessageId) ? m.nymMessageId : (m && m.id)) === keep.id);
            if (at >= 0) startIdx = Math.min(startIdx, Math.max(0, at - 10));
        }
        const pageStart = startIdx;
        const landId = !isPM && !keep && scrollToBottom && mainScroller && !this.activeThread && typeof this._cnLandTarget === 'function' ? this._cnLandTarget(storageKey) : null;
        const land = landId ? this._chLandWindow(messages, startIdx, this._chWinIndex(messages, landId)) : null;
        let endIdx = messages.length;
        if (land) {
            startIdx = land.from;
            endIdx = land.to;
        }
        let renderMessages = startIdx > 0 || endIdx < messages.length ? messages.slice(startIdx, endIdx) : messages;
        (isPM ? this.pmRenderedStart : this.channelRenderedStart).set(storageKey, startIdx);
        if (endIdx < messages.length) this.channelWindowEnd.set(storageKey, messages[endIdx - 1].id);

        const firstRows = scrollToBottom && !keep && !land ? this._entryFirstRows(container, isPM, storageKey, renderMessages) : 0;
        let deferredRows = 0;
        if (firstRows > 0 && renderMessages.length > firstRows) {
            deferredRows = renderMessages.length - firstRows;
            renderMessages = renderMessages.slice(deferredRows);
            (isPM ? this.pmRenderedStart : this.channelRenderedStart).set(storageKey, messages.length - firstRows);
        }

        this.virtualScroll.suppressAutoScroll = true;



        // Suppress notification sounds during bulk rendering of stored messages.
        this._suppressSound = true;
        this._suppressBubbleRewrap = true;
        const prevDomIds = this._bulkDomIds;
        this._bulkDomIds = container.isConnected ? this._bulkDomIdSet() : null;
        this._bulkAppending = true;

        try {
            for (let i = 0; i < renderMessages.length; i++) {
                this.displayMessage(renderMessages[i]);
            }
        } finally {
            this._bulkDomIds = prevDomIds;
        }

        this._bulkAppending = false;
        this._suppressSound = false;
        this._suppressBubbleRewrap = false;
        this.virtualScroll.suppressAutoScroll = false;

        if (land) {
            if (startIdx === 0) this._chEdgeNotice(container);
            this._cnPreplaceDivider(container, storageKey, landId);
        }
        if (!isPM && typeof this._renderPollsIn === 'function') this._renderPollsIn(container, storageKey, false);

        // Regroup after bulk render, since per-insert grouping is fragile to order and late bubble settings.
        this._recomputeAllBubbleGrouping(container);

        this._backfillZapReceiptsForMessages(land ? messages.slice(pageStart) : renderMessages);

        // The reverse-column container keeps the bottom pinned as media loads, so no follow-up is needed.
        if (keep) {
            this._readerRestore(container, mainScroller, keep);
            requestAnimationFrame(() => this._readerRestore(container, mainScroller, keep));
        } else if (scrollToBottom && this.settings.autoscroll) {
            this.userScrolledUp = false;
            const scroller = this._getMessagesScroller();
            this._readerReset(scroller);
            if (scroller) {
                scroller.scrollTop = 0;
                requestAnimationFrame(() => {
                    scroller.scrollTop = 0;
                });
            }
        }
        if (endIdx < messages.length) this.userScrolledUp = true;

        if (deferredRows > 0) this._scheduleEntryFill(container, storageKey, messages, deferredRows, isPM);
    },

    _chLandWindow(messages, start, at) {
        if (at < 0 || at >= start) return null;
        const more = this.channelLoadMoreSize || 50;
        if (at >= start - more) return { from: Math.max(0, start - more), to: messages.length };
        const half = this.channelPageSize || 50;
        return { from: Math.max(0, at - half), to: Math.min(messages.length, at + half) };
    },

    _entryFirstRows(container, isPM, key, list) {
        if (this._cvActive || !container || container.id !== 'messagesContainer') return 0;
        const h = (typeof window !== 'undefined' && window.innerHeight) || 800;
        const n = Math.min((isPM ? this.pmPageSize : this.channelPageSize) || 50, Math.max(12, Math.ceil(h / 32)));
        const entry = key && typeof this._cnEntries === 'function' ? this._cnEntries().get(key) : null;
        if (entry && !entry.landed && entry.mark && entry.mark.at > 0 && Array.isArray(list) && list.length > n
            && this._orderAt(list[list.length - n]) >= entry.mark.at) return 0;
        return n;
    },

    _scheduleEntryFill(container, key, list, count, isPM) {
        const store = isPM ? this.pmMessages : this.messages;
        const starts = isPM ? this.pmRenderedStart : this.channelRenderedStart;
        const raw = store.get(key);
        const len = raw ? raw.length : 0;
        const sig = this._cfListSig(raw || []);
        const to = starts.get(key);
        const rowId = (m) => (m && m.isPM && m.nymMessageId) ? m.nymMessageId : (m && m.id);
        const headId = rowId(list[Math.max(0, to - count)]);
        const firstIds = new Set();
        for (let i = to; i < list.length; i++) firstIds.add(rowId(list[i]));
        const run = () => {
            if (!container.isConnected || container.dataset.virtualScrollKey !== key || !this.inPMMode !== !isPM || this._cvActive || this.activeThread) return;
            if (starts.get(key) !== to || (!isPM && this._chWinDetached(key))) return;
            const cur = store.get(key);
            const fresh = cur === raw && cur && cur.length === len && this._cfListSig(cur) === sig ? list
                : (isPM ? this.getFilteredPMMessages(key) : this.getFilteredMessages(key));
            let at = -1;
            const early = [];
            for (const el of container.querySelectorAll('.message[data-message-id], .group-notice[data-message-id]')) {
                const id = el.dataset.messageId;
                if (firstIds.has(id)) {
                    at = this._chWinIndex(fresh, id);
                    break;
                }
                if (this._chWinIndex(fresh, id) >= 0) early.push(el);
            }
            if (at < 0) return;
            for (const el of early) {
                this._revokeNodeBlobs(el);
                el.remove();
            }
            const head = this._chWinIndex(fresh, headId);
            this._chPrependRows(key, container, fresh, head >= 0 && head <= at ? head : Math.max(0, at - count), at, isPM);
        };
        this._frameOrTimer(run, true);
    },

    _frameOrTimer(fn, afterFrame) {
        const doc = typeof document !== 'undefined' ? document : null;
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            if (doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', onChange);
            fn();
        };
        const onChange = () => { if (doc.hidden) setTimeout(go, 0); };
        if (!doc || doc.hidden || typeof requestAnimationFrame !== 'function') {
            setTimeout(go, 0);
            return;
        }
        if (doc.addEventListener) doc.addEventListener('visibilitychange', onChange);
        requestAnimationFrame(() => { if (afterFrame) setTimeout(go, 0); else go(); });
    },

    _chPrependRows(key, container, messages, from, to, isPM) {
        const scroller = this._getMessagesScroller();
        if (!scroller || from >= to) return false;
        const rows = messages.slice(from, to);
        (isPM ? this.pmRenderedStart : this.channelRenderedStart).set(key, from);
        const anchor = this._chWinAnchor(container, scroller);
        this._chWinHold(scroller);
        this.virtualScroll.suppressAutoScroll = true;
        this._suppressSound = true;
        this._suppressBubbleRewrap = true;
        const frag = document.createDocumentFragment();
        this._bulkContainer = frag;
        this._bulkFill = true;
        this._bulkDomIds = this._bulkDomIdSet();
        this._bulkAppending = true;
        try {
            for (let i = 0; i < rows.length; i++) this.displayMessage(rows[i]);
        } finally {
            this._bulkAppending = false;
            this._bulkDomIds = null;
            this._bulkFill = false;
            this._bulkContainer = null;
            this._suppressSound = false;
            this._suppressBubbleRewrap = false;
            this.virtualScroll.suppressAutoScroll = false;
        }
        const note = container.querySelector(':scope > .msg-history-note');
        container.insertBefore(frag, note ? note.nextSibling : container.firstChild);
        if (!isPM && typeof this._renderPollsIn === 'function') this._renderPollsIn(container, key, false);
        this._recomputeAllBubbleGrouping(container);
        this._chWinRestore(scroller, anchor);
        requestAnimationFrame(() => this._chWinRestore(scroller, anchor));
        return true;
    },

    _olderPageStart(messages, currentStart, size, targetId) {
        let pages = 1;
        if (targetId) {
            for (let i = currentStart - 1; i >= 0; i--) {
                const m = messages[i];
                if (m && (m.id === targetId || m.nymMessageId === targetId)) {
                    pages = Math.max(1, Math.ceil((currentStart - i) / size));
                    break;
                }
            }
        }
        return Math.max(0, currentStart - pages * size);
    },

    _bulkDomIdSet() {
        return new Set(Array.from(document.querySelectorAll('[data-message-id]'), (el) => el.dataset.messageId));
    },

    loadOlderChannelMessages(storageKey, targetId) {
        if (this._cvLoadCtx ? this._threadViewOccupies(this._cvLoadCtx.container) : this.activeThread) return false;
        const container = this._cvLoadCtx?.container || document.getElementById('messagesContainer');
        const scroller = this._cvLoadCtx?.scroller || this._getMessagesScroller();
        if (!container || !scroller) return false;
        const windowed = !this._cvLoadCtx && container.id === 'messagesContainer';
        if (windowed && targetId) {
            const jumped = this._chWinJumpTo(storageKey, targetId);
            if (jumped !== null) return jumped;
        }

        const messages = this.getFilteredMessages(storageKey);
        if (messages.length === 0) return false;

        const currentStart = windowed ? this._chWinStart(storageKey, messages) : this.channelRenderedStart.get(storageKey);
        if (currentStart === undefined || currentStart <= 0) return false;

        const newStart = this._olderPageStart(messages, currentStart, this.channelLoadMoreSize, targetId);
        if (newStart === currentStart) return false;

        this.channelRenderedStart.set(storageKey, newStart);
        this.channelDOMCache.delete(storageKey);

        const olderMessages = messages.slice(newStart, currentStart);
        const scrollTopBefore = scroller.scrollTop;
        const anchor = windowed ? this._chWinAnchor(container, scroller) : null;
        if (windowed) this._chWinHold(scroller);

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

        const stale = newStart > 0 ? container.querySelector(':scope > .channel-history-limit') : null;
        if (stale) stale.remove();
        container.insertBefore(frag, container.firstChild);

        if (newStart === 0 && !container.querySelector('.channel-history-limit')) {
            const notice = document.createElement('div');
            notice.className = 'system-message channel-history-limit';
            notice.textContent = 'You\'ve reached the edge of this channel\'s history.';
            container.insertBefore(notice, container.firstChild);
        }

        if (windowed) this._chWinTrim(storageKey, container, true);
        if (typeof this._renderPollsIn === 'function') this._renderPollsIn(container, storageKey, false);

        if (!this._olderRegroupLater) this._recomputeAllBubbleGrouping(container);

        if (windowed) {
            this._chWinRestore(scroller, anchor);
            requestAnimationFrame(() => this._chWinRestore(scroller, anchor));
            return true;
        }

        scroller.scrollTop = scrollTopBefore;
        requestAnimationFrame(() => { scroller.scrollTop = scrollTopBefore; });

        return true;
    },

    _chWinHolds(key, message) {
        if (message.isOwn) {
            if (!message.isHistorical) this._readerReset(this._getMessagesScroller());
            this.collapseChannelToLatest(key);
            if (!message.isHistorical) this._scheduleScrollToBottom(true);
            return true;
        }
        const list = this.messages.get(key) || [];
        const end = this._chWinIndex(list, this.channelWindowEnd.get(key));
        if (end >= 0 && this._compareMessages(message, list[end]) < 0) return false;
        if (!this._suppressSound && !message.isHistorical && !message.isBot && this.settings.sound && this.isMentioned(message.content)) {
            this.playSound(this.settings.sound);
        }
        return true;
    },

    _chRowSelector: '.message[data-message-id]:not(.poll-message)',

    _chWinIndex(messages, id) {
        if (!id) return -1;
        for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i];
            if (m && (m.id === id || m.nymMessageId === id)) return i;
        }
        return -1;
    },

    _chWinStart(key, messages) {
        const container = document.getElementById('messagesContainer');
        const known = this.channelRenderedStart.get(key);
        if (!container || this._cvActive || container.dataset.virtualScrollKey !== key) return known;
        if (known === 0 && container.querySelector(':scope > .channel-history-limit')) return 0;
        const list = messages || this.getFilteredMessages(key);
        for (const el of container.querySelectorAll('.message[data-message-id]')) {
            const at = this._chWinIndex(list, el.dataset.messageId);
            if (at < 0) continue;
            if (at !== known) this.channelRenderedStart.set(key, at);
            return at;
        }
        return known;
    },

    _chWinAbove(container, message) {
        const key = container && container.id === 'messagesContainer' ? container.dataset.virtualScrollKey : null;
        if (!key || message.isOwn || this._cvActive) return false;
        const first = container.querySelector('.message[data-message-id][data-created-at]');
        if (!first) return false;
        const at = this._orderAt(message);
        const ms = this._orderMs(message);
        const hasMs = Number.isFinite(ms) && ms > at * 1000;
        if (this._msgSortsAfter(first, at, hasMs, hasMs ? ms : 0, message._seq || 0)) return false;
        if (container.querySelectorAll('.message[data-message-id]').length < (this.channelPageSize || 50)) return false;
        const banner = container.querySelector(':scope > .channel-history-limit');
        if (banner) banner.remove();
        this.channelDOMCache.delete(key);
        return true;
    },

    _chWinDropTrimmed(key, before, after) {
        const container = typeof document !== 'undefined' ? document.getElementById('messagesContainer') : null;
        if (!container || this._cvActive || this.inPMMode || container.dataset.virtualScrollKey !== key) return;
        const gone = before.length - after.length;
        let removed = 0;
        for (let i = 0; i < before.length && i < gone + 8; i++) {
            const m = before[i];
            if (!m || this._msgListHas(after, m.id)) continue;
            const el = container.querySelector('.message' + this._cnSelector(m.id));
            if (!el) continue;
            this._chWinPruneRow(container, el);
            removed++;
        }
        if (!removed) return;
        const head = container.querySelector('.message[data-message-id]');
        if (head) this._settleBubbleHeadAfterPrune(container, head);
        this.channelDOMCache.delete(key);
    },

    _chWinReconcile(key, container) {
        const scroller = this._getMessagesScroller();
        if (!scroller || this.activeThread || container.dataset.virtualScrollKey !== key) return false;
        if (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container)) return false;
        let rows = container.querySelectorAll(this._chRowSelector);
        if (!rows.length) return false;
        const list = this.getFilteredMessages(key);
        const first = this._chWinIndex(list, rows[0].dataset.messageId);
        let last = this._chWinIndex(list, rows[rows.length - 1].dataset.messageId);
        if (first < 0 || last < first) return false;
        if (last - first + 1 > rows.length) {
            const have = new Set();
            for (const r of rows) have.add(r.dataset.messageId);
            this._suppressSound = true;
            try {
                for (let i = first + 1; i < last; i++) {
                    const m = list[i];
                    if (m && !have.has(m.id) && !(m.nymMessageId && have.has(m.nymMessageId))) this.displayMessage(m);
                }
            } finally {
                this._suppressSound = false;
            }
            this._chWinTrim(key, container, !!this.userScrolledUp);
            this._recomputeAllBubbleGrouping(container);
            this._chWinDivider(key);
            rows = container.querySelectorAll(this._chRowSelector);
            last = this._chWinIndex(list, rows[rows.length - 1].dataset.messageId);
        }
        const tail = !this._chWinDetached(key) && last >= 0 && last < list.length - 1;
        let trimmed = false;
        if (tail && !this.userScrolledUp) {
            this._chWinFill(container, list.slice(last + 1));
            trimmed = this._chWinTrim(key, container, false);
            this._recomputeAllBubbleGrouping(container);
        } else if (tail) {
            this.channelWindowEnd.set(key, rows[rows.length - 1].dataset.messageId);
            this.userScrolledUp = true;
        }
        const banner = first > 0 ? container.querySelector(':scope > .channel-history-limit') : null;
        if (banner) banner.remove();
        if (!trimmed && first !== this.channelRenderedStart.get(key)) this.channelRenderedStart.set(key, first);
        this.channelDOMCache.delete(key);
        return true;
    },

    _chWinDetached(key) {
        return !!(key && this.channelWindowEnd && this.channelWindowEnd.has(key));
    },

    _chWinAnchor(container, scroller) {
        if (!container || !scroller) return null;
        const top = scroller.getBoundingClientRect().top;
        for (const el of container.querySelectorAll('.message[data-message-id]')) {
            const r = el.getBoundingClientRect();
            if (r.bottom > top) return { el, top: r.top };
        }
        return null;
    },

    _chWinHold(scroller) {
        if (scroller._cnKeep) return;
        scroller.style.overflowAnchor = 'none';
        const token = this._chWinHoldToken = (this._chWinHoldToken || 0) + 1;
        this._frameOrTimer(() => this._frameOrTimer(() => { if (this._chWinHoldToken === token) scroller.style.overflowAnchor = ''; }));
    },

    _chWinRestore(scroller, anchor) {
        if (!scroller || !anchor || scroller._cnKeep || !anchor.el.isConnected) return;
        const delta = anchor.el.getBoundingClientRect().top - anchor.top;
        if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    },

    _chWinPruneRow(container, el) {
        const prev = el.previousElementSibling;
        if (prev && prev.classList.contains('cn-divider')) prev.remove();
        const stack = el.parentElement;
        this._revokeNodeBlobs(el);
        el.remove();
        if (stack && stack !== container && !stack.querySelector('.message')) {
            const group = stack.closest('.message-group');
            const shell = group && group.parentElement === container ? group : stack;
            const before = shell.previousElementSibling;
            if (before && before.classList.contains('cn-divider')) before.remove();
            if (shell.parentElement === container) shell.remove();
        }
    },

    _chWinPrune(container, fromEnd, count) {
        const rows = container.querySelectorAll(this._chRowSelector);
        const n = Math.min(count, rows.length);
        for (let i = 0; i < n; i++) this._chWinPruneRow(container, rows[fromEnd ? rows.length - 1 - i : i]);
        this._chDropEdgePolls(container, fromEnd);
        let edge = fromEnd ? container.lastElementChild : container.firstElementChild;
        while (edge && !edge.matches('.message[data-message-id]') && !edge.querySelector('.message[data-message-id]')) {
            const next = fromEnd ? edge.previousElementSibling : edge.nextElementSibling;
            if (edge.matches('.day-separator, .cn-divider, .channel-history-limit')) edge.remove();
            edge = next;
        }
    },

    _chDropEdgePolls(container, fromEnd) {
        const all = Array.from(container.querySelectorAll('.message[data-message-id]'));
        if (fromEnd) all.reverse();
        for (const el of all) {
            if (!el.classList.contains('poll-message')) return;
            this._chWinPruneRow(container, el);
        }
    },

    _chWinTrim(key, container, fromEnd) {
        const over = container.querySelectorAll(this._chRowSelector).length - (this.channelWindowSize || 150);
        if (over <= 0) return false;
        this._chWinPrune(container, fromEnd, over);
        const rows = container.querySelectorAll(this._chRowSelector);
        if (!rows.length) return true;
        if (fromEnd) {
            this.channelWindowEnd.set(key, rows[rows.length - 1].dataset.messageId);
            this.userScrolledUp = true;
        } else {
            const at = this._chWinIndex(this.getFilteredMessages(key), rows[0].dataset.messageId);
            if (at >= 0) this.channelRenderedStart.set(key, at);
            this._settleBubbleHeadAfterPrune(container, rows[0]);
        }
        this.channelDOMCache.delete(key);
        return true;
    },

    _chWinFill(container, list) {
        this.virtualScroll.suppressAutoScroll = true;
        this._suppressSound = true;
        this._suppressBubbleRewrap = true;
        this._bulkAppending = true;
        try {
            for (let i = 0; i < list.length; i++) this.displayMessage(list[i]);
        } finally {
            this._bulkAppending = false;
            this._suppressSound = false;
            this._suppressBubbleRewrap = false;
            this.virtualScroll.suppressAutoScroll = false;
        }
    },

    _chWinDivider(key) {
        if (typeof this._cnEntries !== 'function' || typeof this._cnPlaceDivider !== 'function') return;
        const entry = this._cnEntries().get(key);
        const container = document.getElementById('messagesContainer');
        if (!entry || !entry.info || !entry.placed || !container || container.querySelector('.cn-divider')) return;
        if (!container.querySelector('.message' + this._cnSelector(entry.info.id))) return;
        this._cnPlaceDivider(key);
    },

    _chWinJumpTo(key, targetId) {
        const container = document.getElementById('messagesContainer');
        if (!container || this.inPMMode || container.dataset.virtualScrollKey !== key) return null;
        const messages = this.getFilteredMessages(key);
        const ti = this._chWinIndex(messages, targetId);
        if (ti < 0) return null;
        const start = this.channelRenderedStart.get(key) || 0;
        const end = this._chWinDetached(key) ? this._chWinIndex(messages, this.channelWindowEnd.get(key)) : messages.length - 1;
        if (end >= 0 && ti <= end && ti >= start - (this.channelLoadMoreSize || 50)) return null;
        const half = this.channelPageSize || 50;
        const from = Math.max(0, ti - half);
        const to = Math.min(messages.length, ti + half);
        this._chWinRender(key, container, messages, from, to);
        const scroller = this._getMessagesScroller();
        const row = container.querySelector('.message' + this._cnSelector(messages[ti].id));
        if (scroller && row) {
            const v = scroller.getBoundingClientRect();
            const r = row.getBoundingClientRect();
            scroller.scrollTop += r.top - (v.top + Math.max(0, (v.height - r.height) / 2));
        }
        return true;
    },

    _chWinRender(key, container, messages, from, to) {
        if ((this._threadTail || this._threadHeld) && typeof this._threadDropHeldIn === 'function') this._threadDropHeldIn(container);
        container.querySelectorAll('[data-message-id]').forEach((el) => this._revokeNodeBlobs(el));
        container.innerHTML = '';
        this.channelDOMCache.delete(key);
        this.channelRenderedStart.set(key, from);
        if (to < messages.length) this.channelWindowEnd.set(key, messages[to - 1].id);
        else this.channelWindowEnd.delete(key);
        this._chWinFill(container, messages.slice(from, to));
        if (from === 0) this._chEdgeNotice(container);
        this._applyDirectHistoryNote(container);
        if (typeof this._renderPollsIn === 'function') this._renderPollsIn(container, key, false);
        this._recomputeAllBubbleGrouping(container);
        if (to < messages.length) this.userScrolledUp = true;
    },

    _chEdgeNotice(container) {
        const notice = document.createElement('div');
        notice.className = 'system-message channel-history-limit';
        notice.textContent = 'You\'ve reached the edge of this channel\'s history.';
        container.insertBefore(notice, container.firstChild);
    },

    loadNewerChannelMessages(storageKey) {
        if (this.activeThread || this.inPMMode || this._cvActive || !this._chWinDetached(storageKey)) return false;
        const container = document.getElementById('messagesContainer');
        const scroller = this._getMessagesScroller();
        if (!container || !scroller || container.dataset.virtualScrollKey !== storageKey) return false;
        const messages = this.getFilteredMessages(storageKey);
        const end = this._chWinIndex(messages, this.channelWindowEnd.get(storageKey));
        if (end < 0) {
            this.channelWindowEnd.delete(storageKey);
            this.renderMessagesWithVirtualScroll(container, storageKey, true);
            return true;
        }
        const next = messages.slice(end + 1, end + 1 + (this.channelLoadMoreSize || 50));
        const anchor = this._chWinAnchor(container, scroller);
        this._chWinHold(scroller);
        this._chWinFill(container, next);
        if (end + next.length >= messages.length - 1) this.channelWindowEnd.delete(storageKey);
        else this.channelWindowEnd.set(storageKey, messages[end + next.length].id);
        this._chWinTrim(storageKey, container, false);
        if (typeof this._renderPollsIn === 'function') this._renderPollsIn(container, storageKey, false);
        this._recomputeAllBubbleGrouping(container);
        this._chWinRestore(scroller, anchor);
        requestAnimationFrame(() => this._chWinRestore(scroller, anchor));
        this._chWinDivider(storageKey);
        this.channelDOMCache.delete(storageKey);
        return true;
    },

    collapseChannelToLatest(storageKey) {
        const container = document.getElementById('messagesContainer');
        if (!container || (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container))) return false;
        if (this._chWinDetached(storageKey)) {
            this.channelWindowEnd.delete(storageKey);
            if (container.dataset.virtualScrollKey !== storageKey) return false;
            this.renderMessagesWithVirtualScroll(container, storageKey, true);
            return true;
        }
        if (container.dataset.virtualScrollKey !== storageKey) return false;
        const msgEls = container.querySelectorAll('.message:not(.poll-message)');
        const excess = msgEls.length - this.channelPageSize;
        if (excess <= 0) return false;
        for (let i = 0; i < excess; i++) {
            this._revokeNodeBlobs(msgEls[i]);
            msgEls[i].remove();
        }
        this._chDropEdgePolls(container, false);

        const messages = this.getFilteredMessages(storageKey);
        const newStart = Math.max(0, messages.length - this.channelPageSize);
        this.channelRenderedStart.set(storageKey, newStart);
        this.channelDOMCache.delete(storageKey);

        const existingNotice = container.querySelector('.channel-history-limit');
        if (newStart === 0) {
            if (!existingNotice) {
                const notice = document.createElement('div');
                notice.className = 'system-message channel-history-limit';
                notice.textContent = 'You\'ve reached the edge of this channel\'s history.';
                container.insertBefore(notice, container.firstChild);
            }
        } else if (existingNotice) {
            existingNotice.remove();
        }
        const head = container.querySelector('[data-message-id]');
        if (head) this._settleBubbleHeadAfterPrune(container, head);
        return true;
    },

    // The view may have opened before hydration populated this.messages, so repaint the full history.
    _refreshActiveViewsAfterHydration(sweep) {
        try {
            const container = document.getElementById('messagesContainer');

            if (this._cvActive && Array.isArray(this._cvColumns)) {
                this._cvReconcileColumns();
                return;
            }

            if (!container || (typeof this._threadViewOccupies === 'function' && this._threadViewOccupies(container))) return;
            const here = () => {
                const sc = this._getMessagesScroller();
                return this._readerAwayOn(sc) ? this._readerPlace(container, sc) : null;
            };

            if (this.inPMMode) {
                const key = this.currentGroup
                    ? this.getGroupConversationKey(this.currentGroup)
                    : (this.currentPM ? this.getPMConversationKey(this.currentPM) : null);
                if (!key) return;
                const stored = (this.pmMessages.get(key) || []).length;
                const domCount = container.querySelectorAll('.message[data-message-id], .me-message[data-message-id], .group-notice[data-message-id]').length;
                if (stored > domCount) {
                    const place = here();
                    container.dataset.lastChannel = '';
                    this.channelDOMCache.delete(key);
                    this.loadPMMessages(key, false, place);
                }
            } else if (this.currentChannel || this.currentGeohash) {
                const key = this.currentGeohash ? `#${this.currentGeohash}` : this.currentChannel;
                const stored = this.getFilteredMessages(key).length;
                const domCount = container.querySelectorAll('.message[data-message-id], .me-message[data-message-id], .group-notice[data-message-id]').length;
                const short = !this.userScrolledUp && !this._chWinDetached(key) && domCount < Math.min(stored, this.channelPageSize || 50);
                if (stored > domCount && (domCount === 0 || short)) {
                    const place = here();
                    container.dataset.lastChannel = '';
                    this.channelDOMCache.delete(key);
                    this.loadChannelMessages(this.currentChannel || `#${this.currentGeohash}`, place);
                } else if (!sweep && domCount) {
                    this._chWinReconcile(key, container);
                }
            }
        } catch (_) { }
    },

    refreshMessages() {
        this.userColors.clear();

        this.cleanupBitchatStyles();

        for (const root of this.themeRoots()) {
            root.querySelectorAll('.message[data-pubkey]').forEach(msg => {
                const colorClass = this.getUserColorClass(msg.dataset.pubkey);
                [msg.querySelector('.message-author'), msg.querySelector('.message-content')].forEach(el => {
                    if (!el) return;
                    const stale = [];
                    el.classList.forEach(cls => {
                        if ((cls.startsWith('bitchat-user-') || cls === 'bitchat-theme') && cls !== colorClass) stale.push(cls);
                    });
                    if (stale.length) el.classList.remove(...stale);
                    if (colorClass && !el.classList.contains(colorClass)) el.classList.add(colorClass);
                });
            });
        }

        document.querySelectorAll('#pmList .pm-item[data-pubkey]').forEach(row => this._paintPmNickColor(row));
        if (typeof this.refreshNickTints === 'function') this.refreshNickTints();
        if (window.NymLayout && typeof window.NymLayout.refreshPreviews === 'function') window.NymLayout.refreshPreviews();

        this.updateUserList();
    },

    _formatRelativeTime(ts) {
        const now = Date.now();
        const diff = Math.max(0, now - ts);
        const s = Math.floor(diff / 1000);
        if (s < 45) return 'now';
        if (s < 90) return '1m ago';
        const m = Math.floor(s / 60);
        if (m < 60) return m + 'm ago';
        const h = Math.floor(m / 60);
        if (h < 24) return h + 'h ago';
        const d = Math.floor(h / 24);
        if (d < 7) return d + 'd ago';
        const date = new Date(ts);
        const sameYear = date.getFullYear() === new Date().getFullYear();
        return date.toLocaleDateString('en-US',
            sameYear ? { month: 'short', day: 'numeric' }
                     : { month: 'short', day: 'numeric', year: 'numeric' });
    },

    _formatFullTimestamp(ts) {
        const date = new Date(ts);
        const hour12 = this.settings.timeFormat === '12hr';
        const timeStr = date.toLocaleTimeString('en-US', {
            hour: '2-digit', minute: '2-digit', second: '2-digit', hour12
        });
        const y = date.getFullYear();
        const mo = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        let dateStr;
        switch (this.settings.dateFormat || 'default') {
            case 'mdy': dateStr = `${mo}/${d}/${y}`; break;
            case 'dmy': dateStr = `${d}/${mo}/${y}`; break;
            case 'ymd': dateStr = `${y}-${mo}-${d}`; break;
            default: dateStr = date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
        }
        return `${dateStr}, ${timeStr}`;
    },

    _refreshBubbleRelativeTimes() {
        if (document.hidden) return;
        if (typeof this._refreshNotificationRelativeTimes === 'function') this._refreshNotificationRelativeTimes();
        if (!document.body.classList.contains('chat-bubbles')) return;
        document.querySelectorAll('.bubble-time-inner > .bubble-time-text').forEach(el => {
            const msgEl = el.closest('[data-timestamp]');
            const ts = msgEl ? parseInt(msgEl.dataset.timestamp) : 0;
            if (!ts) return;
            const next = this._formatRelativeTime(ts);
            if (el.textContent !== next) el.textContent = next;
        });
    },

    _ensureBubbleRelativeTimer() {
        if (this._bubbleRelTimer) return;
        if (typeof this._setManagedInterval === 'function') {
            this._bubbleRelTimer = true;
            this._setManagedInterval('bubble-rel-times', () => this._refreshBubbleRelativeTimes(), 30000);
        }
    },

    showTimestampPopup(anchorEl, fullTime) {
        this.closeTimestampPopup();
        if (!anchorEl || !fullTime) return;

        const modal = document.createElement('div');
        modal.className = 'reactors-modal timestamp-popup';
        const powHtml = this._timestampPopupPowHtml(anchorEl);
        const copyHtml = this._timestampPopupCopyHtml(anchorEl);
        modal.innerHTML =
            `<div class="timestamp-popup-body">${this.escapeHtml(fullTime)}</div>${powHtml}${copyHtml}`;
        document.body.appendChild(modal);
        this.timestampPopup = modal;

        const rect = anchorEl.getBoundingClientRect();
        const right = Math.max(4, window.innerWidth - rect.right);
        const approxHeight = (powHtml ? 130 : 90) + (copyHtml ? 76 : 0);
        const verticalDecl = (rect.top > approxHeight + 20)
            ? `bottom:${window.innerHeight - rect.top + 6}px;`
            : `top:${rect.bottom + 6}px;`;
        modal.style.cssText += `right:${right}px;${verticalDecl}`;

        const onScroll = () => this.closeTimestampPopup();
        this._timestampPopupScrollHandler = onScroll;
        const scroller = document.getElementById('messagesContainer');
        if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    },

    // Returns '' when the row carries no real event id.
    _timestampPopupCopyHtml(anchorEl) {
        const row = anchorEl && anchorEl.closest ? anchorEl.closest('.message') : null;
        if (!row || !row.dataset) return '';
        const id = row.dataset.messageId || '';
        if (!/^[0-9a-f]{64}$/i.test(id)) return '';
        if (typeof this.neventForMessage !== 'function') return '';
        const hints = typeof this._nostrRefRelayHints === 'function'
            ? this._nostrRefRelayHints() : [];
        const nevent = this.neventForMessage(id, row.dataset.pubkey || '', hints);
        if (!nevent) return '';
        return '<div class="timestamp-popup-copy">' +
            `<button type="button" class="timestamp-copy-btn" data-action="copyNostrEventRef" data-nostr-copy="${this.escapeHtml(nevent)}">Copy nevent</button>` +
            `<button type="button" class="timestamp-copy-btn" data-action="copyNostrEventRef" data-nostr-copy="${this.escapeHtml(id)}">Copy event ID</button>` +
            '</div>' +
            // Its own row beneath the copy buttons, so the three labels don't shrink to fit.
            '<div class="timestamp-popup-details">' +
            `<button type="button" class="timestamp-copy-btn timestamp-details-btn" data-action="openEventDetails" data-event-id="${this.escapeHtml(id)}">Show all event details</button>` +
            '</div>';
    },

    // Returns '' when PoW does not apply to this row.
    _timestampPopupPowHtml(anchorEl) {
        const row = anchorEl && anchorEl.closest ? anchorEl.closest('.message') : null;
        if (!row || !row.dataset) return '';
        if (row.dataset.isPM === '1') return '';

        const hasNonce = typeof row.dataset.powTarget === 'string' && row.dataset.powTarget !== '';
        if (!hasNonce) {
            return '<div class="timestamp-popup-pow">' +
                '<span class="pow-label">Proof-of-work</span>' +
                '<span class="pow-none">None</span>' +
                '</div>';
        }

        const bits = (typeof this.powBitsForId === 'function')
            ? this.powBitsForId(row.dataset.messageId || '')
            : 0;
        const target = parseInt(row.dataset.powTarget, 10) || 0;
        const short = target > 0 && bits < target;
        const detail = target > 0
            ? `${bits} bits &middot; target ${target}${short ? ' (below target)' : ''}`
            : `${bits} bits`;
        return '<div class="timestamp-popup-pow">' +
            '<span class="pow-label">Proof-of-work</span>' +
            `<span class="pow-bits${short ? ' pow-short' : ''}">${detail}</span>` +
            '</div>';
    },

    closeTimestampPopup() {
        if (this.timestampPopup) {
            this.timestampPopup.remove();
            this.timestampPopup = null;
        }
        if (this._timestampPopupScrollHandler) {
            const scroller = document.getElementById('messagesContainer');
            if (scroller) scroller.removeEventListener('scroll', this._timestampPopupScrollHandler, { capture: true });
            window.removeEventListener('scroll', this._timestampPopupScrollHandler, { capture: true });
            this._timestampPopupScrollHandler = null;
        }
    },

    showVerificationPopup(anchorEl, verified) {
        this.closeTimestampPopup();
        if (!anchorEl) return;

        const state = (verified === true || verified === 'true') ? 'verified'
            : (verified === 'unknown' ? 'unknown' : 'unverified');
        const title = state === 'verified' ? 'Cryptographically verified'
            : state === 'unknown' ? 'Verification unknown'
                : 'Unverified sender';
        const body = state === 'verified'
            ? "The seal wrapping this message (NIP-17 / NIP-59 kind 13) was signed by the sender's long-term identity key, and that signer matches the author the message claims. The displayed identity is cryptographically authenticated and cannot be forged by a relay or third party."
            : state === 'unknown'
                ? "This message's sender could not be cryptographically verified on this device — its verification seal isn't available (for example, it was restored from saved history). The displayed identity is unconfirmed: don't assume it is authenticated."
                : "This message uses a Bitchat-format seal signed with a throwaway, per-message key that has no binding to any long-term identity. The displayed sender is an unverified, self-asserted claim — treat the identity with caution, as it could be spoofed.";

        const modal = document.createElement('div');
        modal.className = `reactors-modal verification-popup${state === 'verified' ? '' : ' ' + state}`;
        modal.innerHTML = `<div class="verification-popup-title">${this.escapeHtml(title)}</div><div class="verification-popup-body">${this.escapeHtml(body)}</div>`;
        document.body.appendChild(modal);
        this.timestampPopup = modal;

        const rect = anchorEl.getBoundingClientRect();
        const approxHeight = 170;
        const verticalDecl = (rect.top > approxHeight + 20)
            ? `bottom:${window.innerHeight - rect.top + 6}px;`
            : `top:${rect.bottom + 6}px;`;
        modal.style.cssText += verticalDecl;
        const width = modal.offsetWidth || 280;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        modal.style.left = `${left}px`;

        const onScroll = () => this.closeTimestampPopup();
        this._timestampPopupScrollHandler = onScroll;
        const scroller = document.getElementById('messagesContainer');
        if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    },

    // States the limit: confidentiality, not authentication; signatures are still secp256k1.
    showPqPopup(anchorEl, state) {
        this.closeTimestampPopup();
        if (!anchorEl) return;

        const partial = state === 'partial';
        const classical = state === 'classical';
        const legacy = state === 'legacy';
        let title = 'Quantum-resistant encryption';
        let body = "This message's key exchange combined the standard NIP-44 secp256k1 ECDH with ML-KEM-768, a post-quantum key encapsulation mechanism. Both must be broken to recover the message, so it stays confidential against an adversary recording traffic today to decrypt with a future quantum computer. The sender's signature is still secp256k1 — this protects confidentiality, not authentication.";

        if (classical) {
            title = 'Not quantum-resistant';
            body = "This message is end-to-end encrypted with the standard NIP-44 secp256k1 key exchange, and nobody but the participants can read it today. It has no post-quantum layer, so an adversary recording it now could decrypt it with a future quantum computer. Messages sent before either side upgraded stay this way permanently — the ciphertext already exists and cannot be re-sealed. New messages go quantum-resistant automatically once both sides have published a post-quantum key.";
        }

        if (legacy) {
            title = 'Quantum-resistant, legacy key';
            body = "The hybrid exchange ran, but one side's ML-KEM key came from its Nostr identity key rather than from a recovery code. A quantum computer that recovers the identity key recovers this one with it. New messages upgrade automatically once both sides hold a code.";
        }

        if (partial) {
            const row = anchorEl.closest ? anchorEl.closest('.message') : null;
            const id = row && row.dataset ? row.dataset.messageId : null;
            const hit = id && typeof this._findMessageById === 'function' ? this._findMessageById(id) : null;
            const msg = hit && hit.msg;
            const cov = (msg && msg.pqCoverage)
                || (id && typeof this.pqGroupCoverageFor === 'function' ? this.pqGroupCoverageFor(id) : null);
            const detail = cov ? `${cov.pq} of ${cov.total} members` : 'some members';
            title = 'Partly quantum-resistant';
            body = `This message was quantum-resistant to ${detail}. The rest haven't published a post-quantum key, so their copies used standard NIP-44 encryption only — and because those copies carry the same message, treat this one as classically encrypted overall.`;
        }

        const modal = document.createElement('div');
        modal.className = `reactors-modal verification-popup pq-popup${partial ? ' partial' : ''}${legacy ? ' legacy' : ''}${classical ? ' classical' : ''}`;
        modal.innerHTML = `<div class="verification-popup-title">${this.escapeHtml(title)}</div><div class="verification-popup-body">${this.escapeHtml(body)}</div>`;
        document.body.appendChild(modal);
        this.timestampPopup = modal;

        const rect = anchorEl.getBoundingClientRect();
        const approxHeight = 190;
        const verticalDecl = (rect.top > approxHeight + 20)
            ? `bottom:${window.innerHeight - rect.top + 6}px;`
            : `top:${rect.bottom + 6}px;`;
        modal.style.cssText += verticalDecl;
        const width = modal.offsetWidth || 280;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        modal.style.left = `${left}px`;

        const onScroll = () => this.closeTimestampPopup();
        this._timestampPopupScrollHandler = onScroll;
        const scroller = document.getElementById('messagesContainer');
        if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true, capture: true });
        window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    },

    refreshMessageTimestamps() {
        document.querySelectorAll('.message-time').forEach(timeEl => {
            const timestamp = parseInt(timeEl.closest('.message').dataset.timestamp);
            if (timestamp) {
                const date = new Date(timestamp);
                const newTime = date.toLocaleTimeString('en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: this.settings.timeFormat === '12hr'
                });
                const lock = timeEl.querySelector('.crypto-verified-badge');
                timeEl.textContent = newTime;
                if (lock) timeEl.appendChild(lock);

                if (this.settings.timeFormat === '12hr') {
                    timeEl.classList.add('time-12hr');
                } else {
                    timeEl.classList.remove('time-12hr');
                }
            }
        });
    },

    cleanupBitchatStyles() {
        document.querySelectorAll('style[id^="bitchat-user-"]').forEach(style => {
            style.remove();
        });
    },

    // 'full', 'legacy' (nsec-derived PQ key), 'partial' (some group members), 'classical', or '' for none.
    _pqBadgeState(message) {
        if (!message) return '';
        const encrypted = !!(message.isPM || message.isGroup);
        const cov = message.pqCoverage
            || (message.isGroup && message.nymMessageId && typeof this.pqGroupCoverageFor === 'function'
                ? this.pqGroupCoverageFor(message.nymMessageId) : null);
        if (cov && cov.total > 0) {
            if (cov.pq === 0) return encrypted ? 'classical' : '';
            if (cov.pq !== cov.total) return 'partial';
            return message.pqRoot ? 'full' : 'legacy';
        }
        if (message.pqEncrypted) {
            if (message.isGroup) return 'partial';
            return message.pqRoot ? 'full' : 'legacy';
        }
        return encrypted ? 'classical' : '';
    },

    // A silhouette reads at 12px; the orbit distinguishes it from the verified badge without a letterform.
    _pqBadgeSpan(state, layoutClass) {
        if (!state) return '';
        const partial = state === 'partial';
        const classical = state === 'classical';
        const legacy = state === 'legacy';
        const title = partial
            ? 'Partly quantum-resistant — tap for details'
            : legacy
                ? 'Quantum-resistant, legacy key — tap for details'
                : classical
                    ? 'Not quantum-resistant — tap for details'
                    : 'Quantum-resistant encryption — tap for details';
        const cls = partial ? ' partial' : (legacy ? ' legacy' : (classical ? ' classical' : ''));
        // The classical shield keeps the silhouette and swaps the orbit for a slash.
        const inner = classical
            ? '<path d="M12 2.5 20 5.5v6c0 4.5-3.4 7.6-8 9.5-4.6-1.9-8-5-8-9.5v-6z"></path>'
              + '<line x1="5.5" y1="5" x2="18.5" y2="18"></line>'
            : '<path d="M12 2.5 20 5.5v6c0 4.5-3.4 7.6-8 9.5-4.6-1.9-8-5-8-9.5v-6z"></path>'
              + '<ellipse cx="12" cy="12" rx="6.2" ry="2.6" transform="rotate(-32 12 12)"></ellipse>';
        return `<span class="crypto-pq-badge ${layoutClass}${cls}" data-action="showPqInfo" data-pq="${state}" title="${title}">`
            + '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
            + inner
            + '</svg></span>';
    },

    // Wraps are built after the local echo is on screen, so refresh once coverage arrives.
    refreshMessagePqBadge(nymMessageId) {
        if (!nymMessageId) return;
        const rows = document.querySelectorAll(`.message[data-message-id="${CSS.escape(nymMessageId)}"]`);
        if (!rows.length) return;
        const found = typeof this._findMessageById === 'function' ? this._findMessageById(nymMessageId) : null;
        const state = this._pqBadgeState(found && found.msg);
        rows.forEach((row) => {
            row.querySelectorAll('.crypto-pq-badge').forEach(el => el.remove());
            if (!state) { delete row.dataset.pqEncrypted; return; }
            row.dataset.pqEncrypted = state;
            const timeEl = row.querySelector('.message-time');
            if (timeEl) timeEl.insertAdjacentHTML('beforeend', this._pqBadgeSpan(state, 'crypto-lock-irc'));
            const bubbleInner = row.querySelector('.bubble-time-inner');
            if (bubbleInner) bubbleInner.insertAdjacentHTML('beforeend', this._pqBadgeSpan(state, 'crypto-lock-bubble'));
        });
    },

    _verificationLockSpan(verified, layoutClass) {
        const extra = verified ? '' : ' unverified';
        const title = verified ? 'Cryptographically verified sender — tap for details' : 'Unverified sender — tap for details';
        const inner = verified
            ? '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><path d="M8.5 16.5l2.5 2.5 4.5-4.5"></path>'
            : '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><path d="M9.5 14l5 5"></path><path d="M14.5 14l-5 5"></path>';
        return `<span class="crypto-verified-badge ${layoutClass}${extra}" data-action="showVerificationInfo" data-verified="${verified}" title="${title}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg></span>`;
    },

    // Used when a dual-wrapped message's verified copy arrives after the unverified one rendered.
    _setMessageVerifiedDOM(messageId, verified) {
        if (!messageId) return;
        const sel = `[data-message-id="${CSS.escape(String(messageId))}"]`;
        document.querySelectorAll(sel).forEach((el) => {
            if (el.parentElement && el.parentElement.closest(sel)) return;
            el.dataset.senderVerified = String(verified);
            el.querySelectorAll('.crypto-verified-badge').forEach(n => n.remove());
            const timeEl = el.querySelector(':scope > .message-time');
            if (timeEl) timeEl.insertAdjacentHTML('beforeend', this._verificationLockSpan(verified, 'crypto-lock-irc'));
            const bubbleInner = el.querySelector('.bubble-time-inner');
            if (bubbleInner) {
                const txt = bubbleInner.querySelector('.bubble-time-text');
                (txt || bubbleInner).insertAdjacentHTML(txt ? 'afterend' : 'beforeend', this._verificationLockSpan(verified, 'crypto-lock-bubble'));
            }
        });
    },

    MSG_VERIFY_PERSIST_MAX: 2000,

    _msgVerifyKey(id) {
        return id ? String(id).toUpperCase() : '';
    },

    _ensureMsgVerifyLoaded() {
        if (this._msgVerifyLoaded) return;
        this._msgVerifyLoaded = true;
        if (!this._msgVerifyStatus) this._msgVerifyStatus = new Map();
        try {
            const raw = localStorage.getItem('nym_msg_verify_status');
            if (raw) {
                const arr = JSON.parse(raw);
                if (Array.isArray(arr)) {
                    for (const e of arr) {
                        if (Array.isArray(e) && e.length === 2 && e[0]) {
                            this._msgVerifyStatus.set(String(e[0]), !!e[1]);
                        }
                    }
                }
            }
        } catch (_) { }
    },

    _recordMsgVerification(id, verified) {
        if (typeof verified !== 'boolean') return;
        const key = this._msgVerifyKey(id);
        if (!key) return;
        this._ensureMsgVerifyLoaded();
        if (this._msgVerifyStatus.get(key) === verified) return;
        this._msgVerifyStatus.delete(key);
        this._msgVerifyStatus.set(key, verified);
        if (this._msgVerifyStatus.size > 8000) {
            const oldest = this._msgVerifyStatus.keys().next().value;
            this._msgVerifyStatus.delete(oldest);
        }
        clearTimeout(this._msgVerifyPersistTimer);
        this._msgVerifyPersistTimer = setTimeout(() => {
            try {
                const arr = Array.from(this._msgVerifyStatus.entries()).slice(-this.MSG_VERIFY_PERSIST_MAX).map(([k, v]) => [k, v ? 1 : 0]);
                localStorage.setItem('nym_msg_verify_status', JSON.stringify(arr));
            } catch (_) { }
        }, 3000);
    },

    _lookupMsgVerification(id) {
        const key = this._msgVerifyKey(id);
        if (!key) return undefined;
        this._ensureMsgVerifyLoaded();
        return this._msgVerifyStatus.get(key);
    },

    _getHighlightWorker() {
        if (this._hlWorkerFailed) return null;
        if (this._hlWorker) return this._hlWorker;
        if (typeof Worker !== 'function') { this._hlWorkerFailed = true; return null; }
        try {
            const w = new Worker('/js/highlight-worker.js');
            w.onmessage = (e) => this._onHighlightResult(e.data || {});
            w.onerror = () => this._dropHighlightWorker();
            w.onmessageerror = () => this._dropHighlightWorker();
            this._hlWorker = w;
            this._hlSeq = 0;
            this._hlPostSeq = 0;
            this._hlCache = new Map();      // key -> highlighted html
            this._hlKeyIds = new Map();     // key -> Set(domId) awaiting swap
            this._hlInflight = new Set();   // keys currently posted to the worker
            this._hlPosts = new Map();      // postSeq -> key
            return w;
        } catch (_) { this._hlWorkerFailed = true; return null; }
    },

    // Returns a DOM id for the <code> element, or null to highlight inline; identical blocks piggyback.
    _queueHighlight(rawCode, normLang, key) {
        const w = this._getHighlightWorker();
        if (!w) return null;
        const id = ++this._hlSeq;
        let ids = this._hlKeyIds.get(key);
        if (!ids) { ids = new Set(); this._hlKeyIds.set(key, ids); }
        ids.add(id);
        if (!this._hlInflight.has(key)) {
            const seq = ++this._hlPostSeq;
            this._hlPosts.set(seq, key);
            this._hlInflight.add(key);
            try {
                w.postMessage({ seq, code: rawCode, lang: normLang });
            } catch (_) {
                this._hlPosts.delete(seq);
                this._hlInflight.delete(key);
                this._hlKeyIds.delete(key);
                this._dropHighlightWorker();
                return null;
            }
        }
        return id;
    },

    _onHighlightResult(d) {
        const key = this._hlPosts && this._hlPosts.get(d.seq);
        if (key === undefined) return;
        this._hlPosts.delete(d.seq);
        this._hlInflight.delete(key);
        const ids = this._hlKeyIds.get(key);
        this._hlKeyIds.delete(key);
        if (d.html == null) return; // worker couldn't highlight; leave plain text
        this._hlCacheSet(key, d.html);
        if (!ids) return;
        for (const id of ids) {
            const nodes = document.querySelectorAll('code[data-hl-id="' + id + '"]');
            for (const n of nodes) {
                n.innerHTML = d.html;
                n.removeAttribute('data-hl-id');
            }
        }
    },

    _hlCacheSet(key, html) {
        this._hlCache.set(key, html);
        if (this._hlCache.size > 400) {
            let drop = this._hlCache.size - 300;
            for (const k of this._hlCache.keys()) {
                if (drop-- <= 0) break;
                this._hlCache.delete(k);
            }
        }
    },

    _dropHighlightWorker() {
        this._hlWorkerFailed = true;
        try { if (this._hlWorker) this._hlWorker.terminate(); } catch (_) { }
        this._hlWorker = null;
        if (this._hlKeyIds) this._hlKeyIds.clear();
        if (this._hlInflight) this._hlInflight.clear();
        if (this._hlPosts) this._hlPosts.clear();
    },

    _formatCtxRev: 0,

    // Call after mutating customEmojis or mediaFallbacks.
    _invalidateFormatCtx() {
        this._formatCtxRev = (this._formatCtxRev || 0) + 1;
        this._formatCtxCache = null;
    },

    _lnCardText() {
        const src = (window.NymFormat && window.NymFormat.LN_TEXT) || {};
        const out = {};
        for (const k of Object.keys(src)) out[k] = typeof this.uiText === 'function' ? this.uiText(src[k]) : src[k];
        return out;
    },

    _buildFormatCtx() {
        const proxyBase = (typeof this._mediaProxyBase === 'function' ? this._mediaProxyBase() : null) || null;
        const currentChannel = this.currentChannel || null;
        const currentGeohash = this.currentGeohash || null;
        const rev = this._formatCtxRev || 0;
        const locale = (typeof this.getUiLanguage === 'function' && this.getUiLanguage()) || null;
        const spoilerLabel = typeof this.uiText === 'function' ? this.uiText('Spoiler, tap to reveal') : null;
        const verifyLabel = typeof this.uiText === 'function' ? this.uiText('bitchat verification link') : null;

        const lnText = typeof this._lnCardText === 'function' ? this._lnCardText() : {};
        const lowData = !!(this.settings && this.settings.lowDataMode);
        const ldText = lowData && typeof this.uiText === 'function' ? { image: this.uiText('Picture'), video: this.uiText('Video'), hint: this.uiText('Tap to load') } : null;

        const cached = this._formatCtxCache;
        if (cached && cached.rev === rev &&
            cached.ctx.proxyBase === proxyBase &&
            cached.ctx.lowData === lowData &&
            (!ldText || (cached.ctx.ldText && cached.ctx.ldText.hint === ldText.hint && cached.ctx.ldText.image === ldText.image && cached.ctx.ldText.video === ldText.video)) &&
            cached.ctx.currentChannel === currentChannel &&
            cached.ctx.currentGeohash === currentGeohash &&
            cached.ctx.locale === locale &&
            cached.ctx.spoilerLabel === spoilerLabel &&
            cached.ctx.verifyLabel === verifyLabel &&
            Object.keys(lnText).every((k) => cached.ctx.lnText && cached.ctx.lnText[k] === lnText[k])) {
            return cached.ctx;
        }

        const ctx = {
            proxyBase,
            currentChannel,
            currentGeohash,
            customEmojis: (this.customEmojis && this.customEmojis.size) ? Object.fromEntries(this.customEmojis) : null,
            blockedEmoji: (() => {
                const codes = typeof this._blockedEmojiCodes === 'function' ? this._blockedEmojiCodes() : null;
                return codes && codes.size ? Object.fromEntries(Array.from(codes, (c) => [c, 1])) : null;
            })(),
            mediaFallbacks: (this.mediaFallbacks && this.mediaFallbacks.size) ? Object.fromEntries(this.mediaFallbacks) : null,
            locale,
            spoilerLabel,
            verifyLabel,
            lnText,
            lowData,
            ldText,
            ldOpen: lowData && this._ldOpen && this._ldOpen.size ? Object.fromEntries(Array.from(this._ldOpen, (u) => [u, 1])) : null,
        };
        this._formatCtxCache = { rev, ctx };
        return ctx;
    },

    _refreshHeldLabels() {
        const nodes = document.querySelectorAll('.ld-media, .ld-preview-label');
        if (!nodes.length) return;
        const text = this._buildFormatCtx().ldText;
        nodes.forEach((el) => {
            if (el.classList.contains('ld-preview-label')) { el.textContent = this.uiText('Show preview'); return; }
            if (!text) return;
            el.querySelector('.ld-media-label').textContent = el.dataset.ldKind === 'video' ? text.video : text.image;
            el.querySelector('.ld-media-hint').textContent = text.hint;
        });
    },

    _mainFormatCtx(content) {
        const ctx = Object.assign({}, this._buildFormatCtx());
        ctx.emojiMap = this.emojiMap;
        ctx.highlightCode = (rawCode, normLang, trimmed) => this._mainHighlightCode(rawCode, normLang, trimmed);
        if (content != null) {
            ctx.quoteInfo = this._resolveQuoteInfo(content);
            ctx.mentionInfo = this._resolveMentionInfo(content);
        }
        return ctx;
    },

    _mainHighlightCode(rawCode, normLang, trimmed) {
        const hl = window.NymHighlight;
        if (!hl || !normLang) return { codeHtml: trimmed, hlAttr: '' };
        const key = normLang + '\x00' + rawCode;
        const cached = this._hlCache && this._hlCache.get(key);
        if (cached != null) return { codeHtml: cached, hlAttr: '' };
        const id = this._queueHighlight(rawCode, normLang, key);
        if (id === null) return { codeHtml: hl.highlight(rawCode, normLang), hlAttr: '' };
        return { codeHtml: trimmed, hlAttr: ` data-hl-id="${id}"` };
    },

    // Main-thread only (needs this.users); keyed by author -> { avatar, flair } in ctx.quoteInfo.
    _resolveQuoteInfo(content) {
        if (!content || content.indexOf('>') === -1 || !window.NymFormat) return null;
        const authors = window.NymFormat.extractQuoteAuthors(content);
        if (!authors || !authors.length) return null;
        const out = {};
        for (const cleanAuthor of authors) {
            const split = /^([\s\S]*)#([0-9a-f]{4})$/i.exec(cleanAuthor);
            const authorPubkey = split ? this._mentionPubkey(split[1], split[2]) : null;
            if (!authorPubkey) { out[cleanAuthor] = { avatar: '', flair: '' }; continue; }
            const safePk = this._safePubkey(authorPubkey) || '';
            const avatarSrc = this.getAvatarUrl(authorPubkey);
            const flair = this.getFlairForUser(authorPubkey) || '';
            out[cleanAuthor] = {
                avatar: `<img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${this._ringPeek(authorPubkey)}" data-avatar-pubkey="${safePk}" alt="" decoding="async" loading="lazy">`,
                flair
            };
        }
        return out;
    },

    // Returns live worker records, or null when workers are unavailable (caller formats inline).
    _getFormatWorker() {
        if (this._fmtWorkersFailed) return null;
        if (this._fmtWorkers && this._fmtWorkers.length) return this._fmtWorkers;
        if (typeof Worker !== 'function') { this._fmtWorkersFailed = true; return null; }
        const n = Math.max(1, Math.min(navigator.hardwareConcurrency || 2, 3));
        this._fmtWorkers = [];
        this._fmtPending = new Map();
        this._fmtSeq = 0;
        for (let i = 0; i < n; i++) {
            let w;
            try { w = new Worker('/js/format-worker.js'); } catch (_) { continue; }
            const rec = { w, busy: 0 };
            w.onmessage = (e) => this._onFormatResult(e.data || {}, rec);
            w.onerror = () => this._dropFormatWorker(rec);
            w.onmessageerror = () => this._dropFormatWorker(rec);
            try { w.postMessage({ seq: 0, op: 'init', emojiMap: this.emojiMap }); } catch (_) { }
            this._fmtWorkers.push(rec);
        }
        if (!this._fmtWorkers.length) { this._fmtWorkersFailed = true; return null; }
        return this._fmtWorkers;
    },

    _onFormatResult(d, rec) {
        const entry = this._fmtPending && this._fmtPending.get(d.seq);
        if (entry) entry.finish(d.results || null);
    },

    _dropFormatWorker(rec) {
        if (this._fmtWorkers) this._fmtWorkers = this._fmtWorkers.filter(r => r !== rec);
        try { if (rec && rec.w) rec.w.terminate(); } catch (_) { }
        if (this._fmtPending) {
            for (const [, entry] of this._fmtPending) {
                if (entry.rec === rec) entry.finish(null);
            }
        }
        if (!this._fmtWorkers || !this._fmtWorkers.length) this._fmtWorkersFailed = true;
    },

    _workerFormatBatch(items, sharedCtx) {
        const pool = this._getFormatWorker();
        if (!pool) return Promise.resolve(null);
        let rec = pool[0];
        for (const r of pool) if (r.busy < rec.busy) rec = r;
        const seq = ++this._fmtSeq;
        rec.busy++;
        return new Promise((resolve) => {
            const entry = { rec, settled: false };
            entry.finish = (val) => {
                if (entry.settled) return;
                entry.settled = true;
                clearTimeout(entry.timer);
                if (rec.busy > 0) rec.busy--;
                this._fmtPending.delete(seq);
                resolve(val);
            };
            // A silently hung worker must never leave a permanent placeholder.
            entry.timer = setTimeout(() => entry.finish(null), 5000);
            this._fmtPending.set(seq, entry);
            try {
                rec.w.postMessage({ seq, items, ctx: sharedCtx });
            } catch (_) {
                this._dropFormatWorker(rec);
                entry.finish(null);
            }
        });
    },

    // Best-effort; on failure rendering falls back inline.
    async _preformatBatch(contents) {
        const pool = this._getFormatWorker();
        if (!pool) return;
        if (!this._fmtCache) this._fmtCache = new Map();
        const seen = new Set();
        const unique = [];
        for (const c of contents) {
            if (typeof c !== 'string' || !c || seen.has(c) || this._fmtCache.has(c)) continue;
            seen.add(c);
            unique.push(c);
        }
        if (!unique.length) return;

        const sharedCtx = this._buildFormatCtx();
        const CHUNK = 60;
        const jobs = [];
        for (let i = 0; i < unique.length; i += CHUNK) {
            const slice = unique.slice(i, i + CHUNK);
            const items = slice.map(c => ({ key: c, content: c, quoteInfo: this._resolveQuoteInfo(c), mentionInfo: this._resolveMentionInfo(c) }));
            jobs.push(this._workerFormatBatch(items, sharedCtx));
        }
        const batches = await Promise.all(jobs);
        for (const results of batches) {
            if (!results) continue;
            for (const r of results) {
                if (r && r.html != null) this._fmtCache.set(r.key, r.html);
            }
        }
        if (this._fmtCache.size > 1200) {
            let drop = this._fmtCache.size - 800;
            for (const k of this._fmtCache.keys()) {
                if (drop-- <= 0) break;
                this._fmtCache.delete(k);
            }
        }
    },

});
