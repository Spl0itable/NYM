(function () {
    const S = () => window.NymUnifiedSearch;
    const MODAL_ID = 'unifiedSearchModal';
    const SEARCH_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path></svg>';
    const HISTORY_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>';

    Object.assign(NYM.prototype, {
        _us(key, vars) {
            let s = S().STRINGS[key] || key;
            s = typeof this.uiText === 'function' ? this.uiText(s) : s;
            if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
            return s;
        },

        _usLocked(key) {
            try { return typeof this.isConversationLocked === 'function' && !!this.isConversationLocked(key); } catch (_) { return false; }
        },

        _usCurrentKey() {
            if (this.inPMMode && this.currentGroup) return this.getGroupConversationKey(this.currentGroup);
            if (this.inPMMode && this.currentPM) return this.getPMConversationKey(this.currentPM);
            return this.currentGeohash ? '#' + this.currentGeohash : (this.currentChannel || '');
        },

        _usItem(key, m) {
            if (!this._usItems) this._usItems = new WeakMap();
            let it = this._usItems.get(m);
            const at = (m.created_at || 0) * 1000;
            const F = window.NymContentFilter;
            const text = F && typeof this._cfCtx === 'function' ? F.stripBlockedQuotes(this._cfCtx(), m.content || '', Array.isArray(m.quoted) ? m.quoted : []) : (m.content || '');
            if (it && it.text === text && it.key === key && it.at === at) return it;
            it = { id: m.id, key, at, text, msg: m, folded: null };
            this._usItems.set(m, it);
            return it;
        },

        _usVisibilitySig() {
            const size = (x) => (x && typeof x.size === 'number' ? x.size : 0);
            const packs = typeof this.activeFilterPacks === 'function' ? this.activeFilterPacks().join(',') : '';
            const gates = typeof this._clientGatesActive === 'function' && this._clientGatesActive() ? 1 : 0;
            const minute = Math.floor(Date.now() / 60000);
            return [size(this.deletedEventIds), size(this.blockedUsers), size(this.blockedKeywords), [...(this.blockedKeywords || [])].join('\u0001'), size(this._quiet), size(this.friends), size(this.autoMutedPubkeys), this._cfVersion || 0, packs, gates, minute].join('|');
        },

        _usVisible(it) {
            const m = it.msg;
            if (!m) return true;
            if (this.deletedEventIds && (this.deletedEventIds.has(m.id) || (m.nymMessageId && this.deletedEventIds.has(m.nymMessageId)))) return false;
            if (typeof this._isMessageDeleted === 'function' && this._isMessageDeleted(m)) return false;
            if (typeof this.isContentHidden === 'function') {
                if (this.isContentHidden(m)) return false;
            } else if (!m.isOwn && this.blockedUsers && this.blockedUsers.has(m.pubkey)) {
                return false;
            }
            if (typeof this._ctHidden === 'function' && this._ctHidden(m)) return false;
            return true;
        },

        _usPeerHidden(key) {
            const k = String(key || '');
            if (!k.startsWith('pm-')) return false;
            const peer = k.slice(3).split('-').find((p) => p && p !== this.pubkey) || '';
            if (!peer) return false;
            if (typeof this._pmPeerHidden === 'function') return this._pmPeerHidden(peer);
            return !!(this.blockedUsers && this.blockedUsers.has(peer));
        },

        _usListedChannels() {
            const P = window.NymPublicStream;
            const listed = new Map();
            if (P && P.DEFAULT_CHANNEL) listed.set(P.DEFAULT_CHANNEL, { channel: P.DEFAULT_CHANNEL, geohash: P.DEFAULT_CHANNEL });
            for (const [key, ch] of (this.channels || new Map())) listed.set(key, ch);
            return listed;
        },

        _usCorpus() {
            const channels = [];
            const seen = new Set();
            const blocked = new Set([...(this.blockedChannels || [])].concat([...(this.hiddenChannels || [])]).map((k) => String(k || '').toLowerCase()));
            const F = window.NymContentFilter;
            const cf = F && typeof this._cfCtx === 'function' ? this._cfCtx() : null;
            const hid = cf ? new Set(Array.from(cf.blockedChannels || []).concat(Array.from(cf.hiddenChannels || [])).map(F.channelKey)) : blocked;
            const hiddenCh = (k) => hid.has(k);
            const activity = this.channelLastActivity || new Map();
            const nymHidden = (pk, nym) => (typeof this.isPersonHidden === 'function'
                ? this.isPersonHidden(pk, nym || '')
                : typeof this.hasBlockedKeyword === 'function' && this.hasBlockedKeyword('', nym || '', pk));
            for (const [key, ch] of this._usListedChannels()) {
                const k = String(key || '').toLowerCase();
                if (!k || hiddenCh(k) || seen.has(k)) continue;
                const storage = ch && ch.geohash ? '#' + ch.geohash : k;
                if (this._usLocked(storage)) continue;
                seen.add(k);
                const geo = typeof this.isValidGeohash === 'function' && this.isValidGeohash(k) && !!(ch && ch.geohash);
                channels.push({ key: k, name: k, kind: geo ? 'geohash' : 'channel', joined: true, at: activity.get(geo ? '#' + k : k) || activity.get('#' + k) || 0, channel: (ch && ch.channel) || k, geohash: (ch && ch.geohash) || '' });
            }
            for (const [gh, buckets] of (this._geohashD1Activity || new Map())) {
                const k = String(gh || '').toLowerCase();
                if (!k || seen.has(k) || hiddenCh(k) || !S().isGeohash(k)) continue;
                seen.add(k);
                let sum = 0;
                for (const n of (Array.isArray(buckets) ? buckets : [])) sum += Number(n) || 0;
                channels.push({ key: k, name: k, kind: 'geohash', joined: false, at: sum });
            }
            for (const [gid, g] of (this.groupConversations || new Map())) {
                if (!gid || this._usLocked(this.getGroupConversationKey(gid))) continue;
                channels.push({ key: gid, name: g ? (typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || this._ct('Group'))) : this._ct('Group'), kind: 'group', joined: true, at: (g && g.lastMessageTime) || 0 });
            }
            const nyms = [];
            const people = new Set();
            if (!this._usNpubs) this._usNpubs = new Map();
            const npub = (pk) => {
                let v = this._usNpubs.get(pk);
                if (v === undefined) { v = typeof this.npubFromPubkey === 'function' ? this.npubFromPubkey(pk) : ''; this._usNpubs.set(pk, v); }
                return v;
            };
            const blockedUsers = this.blockedUsers || new Set();
            const friends = this.friends || new Set();
            for (const [pk, u] of (this.users || new Map())) {
                if (!pk || blockedUsers.has(pk) || people.has(pk)) continue;
                if (pk !== this.pubkey && nymHidden(pk, (u && u.nym) || '')) continue;
                people.add(pk);
                nyms.push({ pubkey: pk, nym: this.stripPubkeySuffix((u && u.nym) || ''), npub: npub(pk), friend: friends.has(pk), at: (u && u.lastSeen) || 0 });
            }
            for (const [pk, p] of (this.pmConversations || new Map())) {
                if (!pk || blockedUsers.has(pk) || people.has(pk)) continue;
                if (nymHidden(pk, (p && p.nym) || '')) continue;
                if (this._usLocked(this.getPMConversationKey(pk))) continue;
                people.add(pk);
                nyms.push({ pubkey: pk, nym: this.stripPubkeySuffix((p && p.nym) || ''), npub: npub(pk), friend: friends.has(pk), at: 0 });
            }
            const blockedRooms = new Set([...blocked].map((k) => '#' + k).concat([...blocked]));
            const messages = (each) => {
                for (const store of [this.messages, this.pmMessages]) {
                    if (!store || typeof store.forEach !== 'function') continue;
                    for (const [key, list] of store) {
                        if (!Array.isArray(list) || !list.length) continue;
                        if (blockedRooms.has(key) || this._usLocked(key)) continue;
                        if (this._usPeerHidden(key)) continue;
                        for (const m of list) {
                            if (!m || !m.content) continue;
                            each(this._usItem(key, m));
                        }
                    }
                }
            };
            return { channels, nyms, messages };
        },

        _usRun() {
            const st = this._usState;
            if (!st) return null;
            const scope = st.scoped ? st.scope : '';
            const lower = (it) => {
                if (it.folded === null) it.folded = S().fold(it.text);
                return it.folded;
            };
            const sig = this._usVisibilitySig();
            const visible = (it) => {
                if (it.visSig !== sig || it.visText !== it.text) {
                    it.vis = this._usVisible(it);
                    it.visSig = sig;
                    it.visText = it.text;
                }
                return it.vis;
            };
            return S().search(st.query, this._usCorpus(), { limits: st.limits, scope, lower, visible });
        },

        _usHighlight(text, ranges, dims) {
            const esc = (s) => this.escapeHtml(s);
            const hits = ranges || [];
            const dim = dims || [];
            const clamp = (v) => Math.max(0, Math.min(text.length, v));
            const cuts = new Set([0, text.length]);
            for (const r of hits.concat(dim)) { cuts.add(clamp(r[0])); cuts.add(clamp(r[1])); }
            const at = [...cuts].sort((a, b) => a - b);
            const inside = (list, a, b) => list.some((r) => r[0] <= a && b <= r[1]);
            let out = '';
            for (let i = 0; i + 1 < at.length; i++) {
                const a = at[i];
                const b = at[i + 1];
                if (b <= a) continue;
                let piece = esc(text.slice(a, b));
                if (inside(dim, a, b)) piece = '<span class="nym-suffix">' + piece + '</span>';
                if (inside(hits, a, b)) piece = '<mark class="us-hit">' + piece + '</mark>';
                out += piece;
            }
            return out;
        },

        _usAvatarImg(pubkey, cls) {
            const safe = this._safePubkey(pubkey);
            return `<img src="${this.escapeHtml(this.getAvatarUrl(pubkey))}" class="${cls}" data-avatar-pubkey="${safe}" alt="" decoding="async" loading="lazy">`;
        },

        _usConvHtml(key) {
            const k = String(key || '');
            let inner = '';
            if (k.startsWith('pm-')) {
                const peer = this._ctPeerFromKey(k);
                if (peer) inner = this._usAvatarImg(peer, 'avatar-pm');
            } else if (k.startsWith('group-')) {
                const gid = k.slice(6);
                const g = this.groupConversations && this.groupConversations.get(gid);
                if (g && typeof this._groupAvatarHtml === 'function') inner = this._groupAvatarHtml(gid, Array.isArray(g.members) ? g.members : []);
            }
            if (!inner && !k.startsWith('pm-')) inner = k.startsWith('group-') && typeof this._groupGlyphSvg === 'function' ? this._groupGlyphSvg() : this._channelGlyphSvg(this._channelKeyIsGeohash(k), 18);
            return `<span class="us-conv" aria-hidden="true">${inner}</span>`;
        },

        _usGlyphHtml(key) {
            const k = String(key || '');
            let inner = this._channelGlyphSvg(this._channelKeyIsGeohash(k), 18);
            if (k.startsWith('pm-')) inner = '<svg class="us-glyph-pm" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="4" width="12" height="9" rx="1"/><path d="M 2 5 L 8 9 L 14 5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            else if (k.startsWith('group-') && typeof this._groupGlyphSvg === 'function') inner = this._groupGlyphSvg('us-glyph-group');
            return `<span class="us-conv us-glyph" aria-hidden="true">${inner}</span>`;
        },

        _usNymHtml(base, pubkey, tokens) {
            const suffix = '#' + this.getPubkeySuffix(pubkey);
            const label = base + suffix;
            const ranges = S().highlight(label, tokens || []);
            const slice = (from, to) => {
                const rs = [];
                for (const r of ranges) {
                    const a = Math.max(r[0], from);
                    const b = Math.min(r[1], to);
                    if (b > a) rs.push([a - from, b - from]);
                }
                return this._usHighlight(label.slice(from, to), rs);
            };
            return window.NymSuffix.sqRaw(slice(0, base.length), slice(base.length, label.length), window.NymSuffix.guard(base));
        },

        _usEnsureModal() {
            let modal = document.getElementById(MODAL_ID);
            if (modal) return modal;
            modal = document.createElement('div');
            modal.className = 'modal us-modal';
            modal.id = MODAL_ID;
            modal.setAttribute('data-sheet', '');
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-labelledby', 'usTitle');
            modal.innerHTML = `<div class="modal-content us-content">
                <button class="modal-close" type="button" data-action="closeUnifiedSearch" aria-label=""></button>
                <div class="modal-header us-header" id="usTitle"></div>
                <div class="us-field">
                    <span class="us-field-icon">${SEARCH_SVG}</span>
                    <input type="search" id="usInput" class="us-input" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="usResults" aria-autocomplete="list">
                    <button type="button" class="us-viewed" id="usViewed" aria-haspopup="dialog">${HISTORY_SVG}</button>
                </div>
                <div class="us-scope nm-hidden" id="usScope" role="radiogroup"></div>
                <div class="us-count" id="usCount" aria-live="polite"></div>
                <div class="us-results" id="usResults" role="listbox"></div>
            </div>`;
            modal.addEventListener('click', (e) => { if (e.target === modal) this.closeUnifiedSearch(); });
            document.body.appendChild(modal);
            const input = modal.querySelector('#usInput');
            input.addEventListener('input', () => this._usOnInput(input.value));
            input.addEventListener('keydown', (e) => this._usKey(e));
            modal.querySelector('#usViewed').addEventListener('click', () => {
                this.closeUnifiedSearch();
                this.openViewedChats();
            });
            modal.querySelector('#usResults').addEventListener('mousedown', (e) => {
                if (e.target.closest && e.target.closest('[data-us-remove], .us-row.us-recent, .us-row.us-clearHistory')) e.preventDefault();
            });
            modal.querySelector('#usResults').addEventListener('click', (e) => {
                const rm = e.target.closest && e.target.closest('[data-us-remove]');
                if (rm) { e.stopPropagation(); this._usRemoveRecent(parseInt(rm.dataset.usRemove, 10)); return; }
                const row = e.target.closest && e.target.closest('[data-us-idx]');
                if (row) this._usActivate(parseInt(row.dataset.usIdx, 10));
            });
            modal.querySelector('#usScope').addEventListener('click', (e) => {
                const b = e.target.closest && e.target.closest('[data-us-scope]');
                if (!b || !this._usState) return;
                this._usState.scoped = b.dataset.usScope === 'chat';
                this._usState.limits = Object.assign({}, S().CONFIG.pages);
                this._usState.active = -1;
                this._usRender();
            });
            return modal;
        },

        openUnifiedSearch(opts) {
            const o = opts || {};
            const modal = this._usEnsureModal();
            const scope = o.scope || '';
            this._usReturnFocus = document.activeElement;
            this._usState = { query: o.query || '', scope, scoped: !!scope, limits: Object.assign({}, S().CONFIG.pages), active: -1, rows: [] };
            modal.querySelector('.modal-close').setAttribute('aria-label', this._us('close'));
            modal.querySelector('.modal-close').innerHTML = '&#x2715;';
            modal.querySelector('#usTitle').textContent = this._us('title');
            const input = modal.querySelector('#usInput');
            input.placeholder = this._us('placeholder');
            input.setAttribute('aria-label', this._us('placeholder'));
            input.value = o.query || '';
            const clock = modal.querySelector('#usViewed');
            clock.hidden = !!scope || typeof this.openViewedChats !== 'function';
            if (!clock.hidden) clock.setAttribute('aria-label', this._vc('title'));
            modal.classList.add('active');
            if (!this._usEscBound) {
                this._usEscBound = true;
                document.addEventListener('keydown', (e) => {
                    if (e.key !== 'Escape') return;
                    const m = document.getElementById(MODAL_ID);
                    if (!m || !m.classList.contains('active')) return;
                    const dlg = document.getElementById('appDialogModal');
                    if (dlg && dlg.classList.contains('active')) return;
                    if (m.classList.contains('is-sheet') && window.nymSheets) return;
                    e.preventDefault();
                    this.closeUnifiedSearch();
                }, true);
            }
            if (typeof this._shLoad === 'function') this._shLoad();
            this._usRender();
            setTimeout(() => { try { input.focus(); } catch (_) { } }, 30);
        },

        closeUnifiedSearch() {
            clearTimeout(this._usTimer);
            const modal = document.getElementById(MODAL_ID);
            if (modal) modal.classList.remove('active');
            const back = this._usReturnFocus;
            this._usReturnFocus = null;
            if (back && back.isConnected && typeof back.focus === 'function') { try { back.focus(); } catch (_) { } }
        },

        _usOnInput(value) {
            clearTimeout(this._usTimer);
            this._usTimer = setTimeout(() => {
                if (!this._usState) return;
                this._usState.query = value;
                this._usState.limits = Object.assign({}, S().CONFIG.pages);
                this._usState.active = -1;
                this._usRender();
            }, S().CONFIG.debounceMs);
        },

        _usKey(e) {
            const st = this._usState;
            if (!st) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!st.rows.length) return;
                const d = e.key === 'ArrowDown' ? 1 : -1;
                st.active = st.active < 0 ? (d > 0 ? 0 : st.rows.length - 1) : Math.max(0, Math.min(st.rows.length - 1, st.active + d));
                this._usPaintActive();
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                const input = document.getElementById('usInput');
                if (input && input.value !== st.query) {
                    clearTimeout(this._usTimer);
                    st.query = input.value;
                    st.limits = Object.assign({}, S().CONFIG.pages);
                    st.active = -1;
                    this._usRender();
                }
                const i = st.active >= 0 ? st.active : st.rows.findIndex((r) => r.kind !== 'recent' && r.kind !== 'clearHistory');
                if (i >= 0 && i < st.rows.length) { this._usActivate(i); return; }
                if (typeof this._shRecord === 'function') this._shRecord(input ? input.value : st.query);
                return;
            }
            if (e.key === 'Delete' || e.key === 'Backspace') {
                const input = document.getElementById('usInput');
                const row = st.rows[st.active];
                if (!row || row.kind !== 'recent' || (e.key === 'Backspace' && input && input.value !== '')) return;
                e.preventDefault();
                this._usRemoveRecent(st.active);
            }
        },

        _usPaintActive() {
            const st = this._usState;
            const input = document.getElementById('usInput');
            document.querySelectorAll('#usResults [data-us-idx]').forEach((el) => {
                const on = parseInt(el.dataset.usIdx, 10) === st.active;
                el.classList.toggle('active', on);
                el.setAttribute('aria-selected', on ? 'true' : 'false');
                if (on && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
            });
            if (input) {
                if (st.active >= 0) input.setAttribute('aria-activedescendant', 'usOpt' + st.active);
                else input.removeAttribute('aria-activedescendant');
            }
        },

        _usRender() {
            const st = this._usState;
            const box = document.getElementById('usResults');
            const countEl = document.getElementById('usCount');
            const scopeEl = document.getElementById('usScope');
            if (!st || !box) return;
            const esc = (s) => this.escapeHtml(String(s == null ? '' : s));
            if (st.scope) {
                const info = this._ctChatInfo(st.scope);
                scopeEl.classList.remove('nm-hidden');
                scopeEl.innerHTML = `<button type="button" role="radio" class="us-chip${st.scoped ? '' : ' on'}" data-us-scope="all" aria-checked="${st.scoped ? 'false' : 'true'}">${esc(this._us('scopeAll'))}</button>`
                    + `<button type="button" role="radio" class="us-chip${st.scoped ? ' on' : ''}" data-us-scope="chat" aria-checked="${st.scoped ? 'true' : 'false'}">${esc(this._us('scopeChat', { chat: info.n }))}</button>`;
            } else {
                scopeEl.classList.add('nm-hidden');
                scopeEl.innerHTML = '';
            }
            const r = this._usRun();
            this._usLast = r;
            const q = r.query;
            st.rows = [];
            const row = (kind, data, label, inner) => {
                const i = st.rows.length;
                st.rows.push(Object.assign({ kind }, data));
                return `<div class="us-row us-${kind}" role="option" id="usOpt${i}" data-us-idx="${i}" data-us-id="${esc(data.rid || '')}" aria-selected="false" aria-label="${esc(label)}">${inner}</div>`;
            };
            const more = (group, shown, total) => row('more', { group, rid: 'more-' + group }, this._us('showMore'), `<span class="us-more">${esc(this._us('showMore'))} (${total - shown})</span>`);
            const groupHtml = (id, title, total, body) => `<div class="us-group" role="group" aria-labelledby="usG${id}"><div class="us-group-title" id="usG${id}" role="presentation"><span>${esc(title)}</span>${total == null ? '' : ' · ' + total}</div>${body}</div>`;
            const H = window.NymSearchHistory;
            const remembered = H && typeof this._shItems === 'function' && typeof this.rememberSearches === 'function' && this.rememberSearches() ? this._shItems() : [];
            const recentRow = (e, tokens) => {
                const i = st.rows.length;
                return row('recent', { q: e.q, rid: 'recent-' + e.q }, this._sh('recentRow', { q: e.q }),
                    `<span class="us-conv us-glyph" aria-hidden="true">${HISTORY_SVG}</span><span class="us-name">${this._usHighlight(e.q, S().highlight(e.q, tokens))}</span><button type="button" class="us-remove" tabindex="-1" aria-label="${esc(this._sh('remove', { q: e.q }))}" data-us-remove="${i}">&#x2715;</button>`);
            };
            if (!q.text) {
                countEl.textContent = '';
                const recent = H && remembered.length ? H.recent(remembered) : [];
                if (recent.length) {
                    let body = '';
                    for (const e of recent) body += recentRow(e, []);
                    body += row('clearHistory', { rid: 'clear-history' }, this._sh('clearAll'), `<span class="us-more">${esc(this._sh('clearAll'))}</span>`);
                    box.innerHTML = groupHtml('r', this._sh('recent'), null, body) + `<div class="us-state-hint us-recent-foot">${esc(this._us('emptyHint'))}</div>`;
                } else {
                    box.innerHTML = `<div class="us-state" id="usEmpty">${SEARCH_SVG}<div class="us-state-title">${esc(this._us('empty'))}</div><div class="us-state-hint">${esc(this._us('emptyHint'))}</div></div>`;
                }
                if (st.active >= st.rows.length) st.active = st.rows.length - 1;
                this._usPaintActive();
                return;
            }
            let html = '';
            const suggested = H && remembered.length ? H.suggest(remembered, st.query) : [];
            if (suggested.length) {
                let body = '';
                for (const e of suggested) body += recentRow(e, [q.text]);
                html += groupHtml('r', this._sh('recent'), null, body);
            }
            const empty = !r.channels.total && !r.join && !r.nyms.total && !r.messages.total;
            if (empty) {
                countEl.textContent = '';
                const hint = q.text.length < S().CONFIG.minMessageChars ? `<div class="us-state-hint">${esc(this._us('shortMessages'))}</div>` : '';
                box.innerHTML = html + `<div class="us-state" id="usNoResults">${SEARCH_SVG}<div class="us-state-title">${esc(this._us('noResults', { q: st.query.trim() }))}</div>${hint}</div>`;
                if (st.active >= st.rows.length) st.active = st.rows.length - 1;
                this._usPaintActive();
                return;
            }
            countEl.textContent = this._us('resultCount', { n: r.channels.total + r.nyms.total + r.messages.total });
            if (r.channels.total || r.join) {
                let body = '';
                for (const it of r.channels.items) {
                    const label = it.kind === 'group' ? it.name : (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(it.key) ? window.NymMeshChannel.LABEL : '#' + it.name);
                    const sub = it.kind === 'group' ? this._us('group') : (it.joined ? this._us('joined') : this._us('notJoined'));
                    body += row('channel', { item: it, rid: 'channel-' + it.kind + '-' + it.key }, label + ', ' + sub,
                        `${this._usConvHtml(it.kind === 'group' ? 'group-' + it.key : (it.kind === 'geohash' ? '#' + it.key : it.key))}<span class="us-name">${this._usHighlight(label, S().highlight(label, q.nameTokens))}</span><span class="us-sub">${esc(sub)}</span>`);
                }
                if (r.channels.total > r.channels.items.length) body += more('channels', r.channels.items.length, r.channels.total);
                if (r.join) {
                    const label = r.join.geohash ? this._us('joinGeohash', { name: r.join.key }) : this._us('joinChannel', { name: r.join.key });
                    const place = r.join.geohash && typeof this._geoPlaceLabel === 'function' ? this._geoPlaceLabel(r.join.key) : '';
                    body += row('join', { join: r.join, rid: 'join-' + r.join.key }, place ? label + ', ' + place : label, `<span class="us-icon">+</span><span class="us-name us-join">${esc(label)}</span>${r.join.geohash ? `<span class="us-sub" data-geo-place="${esc(r.join.key)}">${esc(place)}</span>` : ''}`);
                }
                html += groupHtml('c', this._us('channels'), r.channels.total, body);
            }
            if (r.nyms.total) {
                let body = '';
                for (const it of r.nyms.items) {
                    const label = it.nym + '#' + this.getPubkeySuffix(it.pubkey);
                    body += row('nym', { item: it, rid: 'nym-' + it.pubkey }, it.friend ? label + ', ' + this._us('friend') : label,
                        `<span class="us-conv">${this._usAvatarImg(it.pubkey, 'avatar-user-list')}</span><span class="us-name">${this._usNymHtml(it.nym, it.pubkey, q.nameTokens)}</span>${it.friend ? `<span class="us-sub">${esc(this._us('friend'))}</span>` : ''}`);
                }
                if (r.nyms.total > r.nyms.items.length) body += more('nyms', r.nyms.items.length, r.nyms.total);
                html += groupHtml('n', this._us('nyms'), r.nyms.total, body);
            }
            if (r.messages.total) {
                let body = '';
                for (const it of r.messages.items) {
                    const m = it.msg;
                    const sender = this._ctDisplayNym(m.pubkey, m.author);
                    const senderBase = this.stripPubkeySuffix(sender);
                    const info = this._ctChatInfo(it.key, m);
                    const chat = info.t === 'dm' ? this._us('dm', { name: info.n }) : info.n;
                    const when = this._formatFullTimestamp(it.at);
                    const snip = S().snippet(it.text, q.tokens);
                    body += row('message', { item: it, rid: 'message-' + it.key + '-' + it.id }, `${sender}, ${chat}, ${when}: ${snip.text}`,
                        `${this._usGlyphHtml(it.key)}<div class="us-body"><div class="us-meta"><span class="us-sender">${m.pubkey ? this._usNymHtml(senderBase, m.pubkey, []) : esc(sender)}</span><span class="us-dot">·</span><span class="us-chat">${info.t === 'dm' ? this.nymTextHtml(chat, [info.n]) : esc(chat)}</span><span class="us-when">${esc(when)}</span></div><div class="us-snippet">${this._usHighlight(snip.text, snip.ranges, window.NymLayoutModel ? window.NymLayoutModel.mentionSuffixRanges(snip.text) : [])}</div></div>`);
                }
                if (r.messages.total > r.messages.items.length) body += more('messages', r.messages.items.length, r.messages.total);
                html += groupHtml('m', this._us('messages'), r.messages.total, body);
            }
            box.innerHTML = html;
            if (st.active >= st.rows.length) st.active = st.rows.length - 1;
            this._usPaintActive();
        },

        _usActivate(i) {
            const st = this._usState;
            const row = st && st.rows[i];
            if (!row) return;
            if (row.kind === 'more') {
                const step = S().CONFIG.steps[row.group];
                st.limits = Object.assign({}, st.limits, { [row.group]: st.limits[row.group] + step });
                st.active = i;
                this._usRender();
                return;
            }
            if (row.kind === 'recent') { this._usRunRecent(row.q); return; }
            if (row.kind === 'clearHistory') {
                if (typeof this._shClear === 'function') this._shClear();
                st.active = -1;
                this._usRender();
                this._shAnnounce(this._sh('cleared'));
                const input = document.getElementById('usInput');
                if (input) { try { input.focus(); } catch (_) { } }
                return;
            }
            if (typeof this._shRecord === 'function') {
                const input = document.getElementById('usInput');
                this._shRecord(input ? input.value : st.query);
            }
            this.closeUnifiedSearch();
            if (row.kind === 'channel') {
                const it = row.item;
                if (it.kind === 'group') { this.openGroup(it.key); return; }
                const geo = it.kind === 'geohash' ? it.key : '';
                if (!it.joined) {
                    this.addChannel(it.key, geo);
                    if (this.userJoinedChannels) this.userJoinedChannels.add(it.key);
                    if (typeof this.saveUserChannels === 'function') this.saveUserChannels();
                    this.switchChannel(it.key, geo);
                    return;
                }
                this.switchChannel(it.channel || it.key, it.geohash || geo);
                return;
            }
            if (row.kind === 'join') {
                const j = row.join;
                this.addChannel(j.key, j.key);
                this.switchChannel(j.key, j.key);
                if (this.userJoinedChannels) this.userJoinedChannels.add(j.key);
                if (typeof this.saveUserChannels === 'function') this.saveUserChannels();
                return;
            }
            if (row.kind === 'nym') {
                const it = row.item;
                const fake = { preventDefault() { }, stopPropagation() { }, clientX: 0, clientY: 0, target: document.body };
                const suffix = this.getPubkeySuffix(it.pubkey);
                this.showContextMenu(fake, `${it.nym}#${suffix}`, it.pubkey, null, null, true);
                return;
            }
            if (row.kind === 'message') this.unifiedSearchJump(row.item.key, row.item.msg);
        },

        _usRunRecent(q) {
            const st = this._usState;
            if (!st) return;
            clearTimeout(this._usTimer);
            const input = document.getElementById('usInput');
            if (input) {
                input.value = q;
                try { input.setSelectionRange(q.length, q.length); } catch (_) { }
                try { input.focus(); } catch (_) { }
            }
            st.query = q;
            st.limits = Object.assign({}, S().CONFIG.pages);
            st.active = -1;
            if (typeof this._shRecord === 'function') this._shRecord(q);
            this._usRender();
        },

        _usRemoveRecent(i) {
            const st = this._usState;
            const row = st && st.rows[i];
            if (!row || row.kind !== 'recent' || typeof this._shRemove !== 'function') return;
            if (!this._shRemove(row.q)) return;
            const keep = st.active;
            this._usRender();
            st.active = keep < 0 ? -1 : Math.min(keep, st.rows.length - 1);
            this._usPaintActive();
            this._shAnnounce(this._sh('removed'));
            const input = document.getElementById('usInput');
            if (input) { try { input.focus(); } catch (_) { } }
        },

        _usSwitchTo(key) {
            if (key.startsWith('pm-')) {
                const peer = this._ctPeerFromKey(key);
                if (!peer) return false;
                this.openPM(this.resolveDisplayNym(peer, ''), peer);
                return true;
            }
            if (key.startsWith('group-')) {
                this.openGroup(key.slice(6));
                return true;
            }
            const name = key.replace(/^#/, '');
            if (!name) return false;
            this.switchChannel(name, key.startsWith('#') ? name : '');
            return true;
        },

        _usThreadCtx(key) {
            if (key.startsWith('group-')) return { type: 'group', groupId: key.slice(6), storageKey: key, isPM: true };
            if (key.startsWith('pm-')) {
                const peer = this._ctPeerFromKey(key);
                return { type: 'pm', pubkey: peer, nym: this.getNymFromPubkey(peer), storageKey: key, isPM: true };
            }
            const name = key.replace(/^#/, '');
            const geo = key.startsWith('#') ? name : '';
            return { type: 'channel', channel: name, geohash: geo, storageKey: key, isPM: false };
        },

        _usLeaveThread() {
            this.closeThreadView({ nav: false });
            if (this._threadTail && typeof this._threadAttachTail === 'function') this._threadAttachTail(this._threadTail, true);
            const h = this.navigationHistory;
            const at = h && h[this.navigationIndex];
            if (!at || at.type !== 'thread' || this.navigationIndex <= 0) return;
            this.navigationIndex--;
            this.navigationHistory = h.slice(0, this.navigationIndex + 1);
            try { history.replaceState(this._navState(), ''); } catch { }
            if (typeof this._updateNavButtons === 'function') this._updateNavButtons();
        },

        _usJumpPlan(key, msg) {
            const isPM = key.startsWith('pm-') || key.startsWith('group-');
            const store = isPM ? this.pmMessages : this.messages;
            const list = (store && store.get(key)) || [];
            const rootKey = msg.threadRoot || '';
            const threadsOn = typeof this.threadsEnabled === 'function' && this.threadsEnabled() && typeof this.openThreadView === 'function';
            if (msg.isPoll) return S().jumpPlan({ shown: !!this._pollInChat(msg.id, key) });
            const root = rootKey ? (list.find((x) => x && !x.threadRoot && this.threadKeyForMessage(x) === rootKey)
                || (typeof this._threadPollRoot === 'function' ? this._threadPollRoot(list, rootKey, isPM) : null)) : null;
            const same = (x) => !!x && (x === msg || x.id === msg.id);
            const pool = root && threadsOn ? this._threadRepliesFor(root) : (isPM ? this.getFilteredPMMessages(key) : this.getFilteredMessages(key));
            return S().jumpPlan({ reply: !!rootKey, threadsOn, rootHere: !!root, shown: pool.some(same) });
        },

        _usHoldPlace(key) {
            const col = this._cvActive && typeof this._cvColumnForKey === 'function' ? this._cvColumnForKey(key) : null;
            if (col) col._atBottom = false;
            for (const entry of this._usNavEntries(key)) { entry.landed = true; entry.scrolled = true; }
            return col;
        },

        _usNavEntries(key) {
            const thread = typeof this._tnFor === 'function' ? this._tnFor(key) : null;
            const chat = typeof this._cnEntries === 'function' ? this._cnEntries().get(key) : null;
            return [thread, chat].filter(Boolean);
        },

        _usShowRendered(key, id) {
            if (this._usNavEntries(key).some((e) => e.landing)) return false;
            if (typeof this._threadRevealReply === 'function') this._threadRevealReply(id);
            const els = typeof this.findMessageElementsAnywhere === 'function' ? this.findMessageElementsAnywhere(id) : [];
            const shown = els.filter((el) => el && el.isConnected && el.getClientRects().length > 0);
            const col = this._usHoldPlace(key);
            const home = col && (col.el || col.listEl);
            const el = (home && shown.find((x) => home.contains(x))) || shown[0];
            if (!el) return false;
            this._readerJumpTo(el);
            el.classList.add('message-scroll-flash');
            setTimeout(() => el.classList.remove('message-scroll-flash'), 1600);
            return true;
        },

        _usFlashWhenRendered(key, id, attempts = 12) {
            requestAnimationFrame(() => {
                if (this._usShowRendered(key, id)) return;
                if (attempts > 1) { this._usFlashWhenRendered(key, id, attempts - 1); return; }
                this.displaySystemMessage(this._us('gone'));
            });
        },

        _usLand(key, msg, isPM, domId, tries = 12) {
            const col = this._cvActive && typeof this._cvColumnForKey === 'function' ? this._cvColumnForKey(key) : null;
            if (this._cvActive && !(col && col.listEl && col.listEl.querySelector('[data-message-id]')) && tries > 1) {
                requestAnimationFrame(() => this._usLand(key, msg, isPM, domId, tries - 1));
                return;
            }
            this._usRenderUpTo(key, msg, isPM);
            this._usFlashWhenRendered(key, domId);
        },

        _usRenderUpTo(key, msg, isPM) {
            const col = this._cvActive && typeof this._cvColumnForKey === 'function' ? this._cvColumnForKey(key) : null;
            if (this._cvActive && !(col && col.listEl)) return;
            this._usHoldPlace(key);
            if (msg.isPoll) {
                const box = col ? col.listEl : document.getElementById('messagesContainer');
                if (box) this._pollRevealRow(box, key, msg.id);
                return;
            }
            if (col) this._cvLoadCtx = { container: col.listEl, scroller: col.scrollerEl };
            try {
                if (!col && !isPM && typeof this._chWinJumpTo === 'function') this._chWinJumpTo(key, msg.id);
                const shown = isPM ? this.getFilteredPMMessages(key) : this.getFilteredMessages(key);
                const idx = shown.findIndex((x) => x === msg || x.id === msg.id);
                const startMap = isPM ? this.pmRenderedStart : this.channelRenderedStart;
                if (idx < 0 || !startMap) return;
                let safety = 200;
                while (safety-- > 0) {
                    if ((startMap.get(key) || 0) <= idx) break;
                    const advanced = isPM ? this.loadOlderPMMessages(key, msg.id) : this.loadOlderChannelMessages(key, msg.id);
                    if (!advanced) break;
                }
            } finally {
                if (col) this._cvLoadCtx = null;
            }
        },

        unifiedSearchJump(key, msg) {
            if (!key || !msg) return;
            const isPM = key.startsWith('pm-') || key.startsWith('group-');
            const domId = (msg.isPM && msg.nymMessageId) ? msg.nymMessageId : msg.id;
            const plan = this._usJumpPlan(key, msg);
            if (window.innerWidth <= 1024 && typeof this.closeSidebar === 'function') this.closeSidebar();
            if (this._cvActive || this._usCurrentKey() !== key) this._usSwitchTo(key);
            if (plan.open === 'thread') {
                requestAnimationFrame(() => {
                    this.openThreadView(msg.threadRoot, this._usThreadCtx(key));
                    this._usFlashWhenRendered(key, domId);
                });
                return;
            }
            if (this.activeThread && typeof this.closeThreadView === 'function') this._usLeaveThread();
            if (!plan.highlight) {
                this.displaySystemMessage(this._us('gone'));
                return;
            }
            requestAnimationFrame(() => this._usLand(key, msg, isPM, domId));
        },

        cmdSearch(args) {
            this.openUnifiedSearch({ scope: this._usCurrentKey(), query: String(args || '').trim() });
        },
    });

    if (typeof window !== 'undefined' && window.NYM_ACTIONS) {
        const nym = () => window.nym;
        Object.assign(window.NYM_ACTIONS, {
            openUnifiedSearch: function () { nym().openUnifiedSearch(); },
            openUnifiedSearchAndCloseSidebar: function () { const n = nym(); if (typeof n.closeSidebar === 'function') n.closeSidebar(); n.openUnifiedSearch(); },
            closeUnifiedSearch: function () { nym().closeUnifiedSearch(); },
        });
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('keydown', (e) => {
            const K = window.NymShortcuts;
            if (K) {
                if (K.match({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, mac: K.isMac() }) !== 'search') return;
            } else {
                if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
                if (String(e.key || '').toLowerCase() !== 'k') return;
            }
            const n = window.nym;
            if (!n || typeof n.openUnifiedSearch !== 'function') return;
            e.preventDefault();
            const m = document.getElementById(MODAL_ID);
            if (m && m.classList.contains('active')) {
                const input = document.getElementById('usInput');
                if (input) { input.focus(); input.select(); }
                return;
            }
            n.openUnifiedSearch();
        }, true);
    }
})();
