(function () {
    const PAGE = 60;
    const ID = 'channelContextMenu';
    const BACK = 'channel:';
    const SECTIONS = [['friends', 'Friends'], ['online', 'Online'], ['away', 'Away']];
    const PIN = '<path d="M12 2 L14.9 8.6 L22 9.3 L16.5 14 L18.2 21 L12 17.3 L5.8 21 L7.5 14 L2 9.3 L9.1 8.6 Z"></path>';
    const COMPASS = '<circle cx="12" cy="12" r="10"></circle><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"></polygon>';
    const SHARE = '<circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"></line><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"></line>';
    const el = (id) => document.getElementById(id);
    const icon = (p) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="nm-ico8" aria-hidden="true">${p}</svg>`;

    Object.assign(NYM.prototype, {
        peopleChannelKey() {
            if (this.inPMMode) return '';
            const key = String(this.currentGeohash || this.currentChannel || '').toLowerCase();
            if (!key || (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(key))) return '';
            return key;
        },

        channelPeople(key) {
            const now = Date.now();
            const pmOnly = this._pmOnlyPubkeys();
            const out = { friends: [], online: [], away: [], total: 0 };
            const add = (user, pubkey) => {
                const status = this.getEffectiveUserStatus(pubkey);
                if (status === 'hidden') return;
                const group = pubkey !== this.pubkey && this.isFriend(pubkey) ? 'friends' : (status === 'away' ? 'away' : 'online');
                out[group].push({ user, pubkey, effectiveStatus: status === 'away' ? 'away' : 'online', statusHidden: false, you: pubkey === this.pubkey, sortKey: this.parseNymFromDisplay(user.nym).toLowerCase() });
                out.total++;
            };
            this.users.forEach((user, pubkey) => {
                if (pubkey !== this.pubkey && this._userListGate(user, pubkey, pmOnly) && this._onlineIn(user, key, now)) add(user, pubkey);
            });
            if (this._selfCountedIn(key, now)) add(this._selfUserRow(), this.pubkey);
            const rank = (p) => (p.effectiveStatus === 'away' ? 1 : 0);
            for (const [k] of SECTIONS) out[k].sort((a, b) => rank(a) - rank(b) || (a.sortKey < b.sortKey ? -1 : (a.sortKey > b.sortKey ? 1 : 0)));
            return out;
        },

        showChannelContextMenu(key) {
            const menu = el(ID);
            const k = String(key || this.peopleChannelKey() || '').toLowerCase();
            if (!menu || !k || k !== this.peopleChannelKey()) return;
            const fresh = this._channelCtxKey !== k || !menu.classList.contains('active');
            this._channelCtxKey = k;
            if (fresh) {
                this._channelCtxShown = {};
                if (typeof this.closeGroupContextMenu === 'function') this.closeGroupContextMenu();
                if (el('contextMenu') && el('contextMenu').classList.contains('active')) this.closeContextMenu();
            }
            this._renderChannelPeople();
            if (fresh) menu.scrollTop = 0;
            el(ID + 'Overlay').classList.add('active');
            menu.classList.add('active');
            if (typeof this._msgSheetNarrow === 'function' && this._msgSheetNarrow()) this._channelSheetMount();
            else this._channelSheetUnmount();
        },

        closeChannelContextMenu() {
            if (typeof this._menuLayerHold === 'function' && this._menuLayerHold(ID, () => this.closeChannelContextMenu())) return;
            const menu = el(ID);
            if (!menu || !menu.classList.contains('active')) return;
            menu.classList.remove('active');
            el(ID + 'Overlay').classList.remove('active');
            this._channelSheetUnmount();
        },

        toggleChannelPeople() {
            const menu = el(ID);
            if (menu && menu.classList.contains('active')) this.closeChannelContextMenu();
            else this.showChannelContextMenu();
        },

        _refreshChannelPeople() {
            const menu = el(ID);
            if (!menu || !menu.classList.contains('active')) return;
            if (this._channelCtxKey !== this.peopleChannelKey()) { this.closeChannelContextMenu(); return; }
            this._renderChannelPeople();
        },

        _renderChannelPeople() {
            const key = this._channelCtxKey;
            const geo = this.channelGeohashKey(this.currentChannel, this.currentGeohash);
            const people = this.channelPeople(key);
            const glyph = el('chCtxIcon');
            if (glyph.dataset.kind !== (geo ? 'geo' : 'name')) {
                glyph.dataset.kind = geo ? 'geo' : 'name';
                glyph.innerHTML = this._channelGlyphSvg(!!geo, 34);
            }
            el('chCtxName').textContent = '#' + (geo || this.sanitizeChannelName(this.currentChannel));
            const place = document.querySelector('#currentChannel .channel-location');
            el('chCtxPlace').textContent = place ? place.textContent.replace(/\s+/g, ' ').trim() : '';
            const count = this.abbreviateNumber(people.total);
            el('chCtxCount').textContent = people.total === 1 ? this.uiText('{count} online nym', { count }) : this.uiText('{count} online nyms', { count });
            this._renderChannelCtxActions(geo);

            const list = el('chCtxPeople');
            for (const [k, title] of SECTIONS) {
                let sec = list.querySelector(`[data-people="${k}"]`);
                if (!sec) {
                    sec = document.createElement('div');
                    sec.dataset.people = k;
                    sec.innerHTML = '<div class="group-ctx-section-title"></div><div class="ch-ctx-rows"></div><button type="button" class="view-more-btn ch-ctx-more"></button>';
                    const rows = sec.children[1];
                    rows._delegated = true;
                    rows.addEventListener('click', (e) => this._openChannelPerson(e));
                    rows.addEventListener('contextmenu', (e) => this._openChannelPerson(e));
                    sec.lastElementChild.addEventListener('click', () => {
                        this._channelCtxShown[k] = (this._channelCtxShown[k] || PAGE) + PAGE;
                        this._renderChannelPeople();
                    });
                    list.appendChild(sec);
                }
                const all = people[k];
                const shown = Math.min(all.length, this._channelCtxShown[k] || PAGE);
                sec.classList.toggle('nm-hidden', !all.length);
                sec.children[0].textContent = `${this.uiText(title)} · ${all.length}`;
                this._renderUserListItems(sec.children[1], all.slice(0, shown), this.settings.theme === 'bitchat');
                sec.lastElementChild.textContent = this.uiText('View {n} more...', { n: this.abbreviateNumber(Math.max(0, all.length - shown)) });
                sec.lastElementChild.classList.toggle('nm-hidden', shown >= all.length);
            }
            const others = people.total - (people.online.concat(people.away).some((p) => p.pubkey === this.pubkey) ? 1 : 0);
            const none = el('chCtxNone');
            none.textContent = this.uiText('No one else is here right now');
            none.classList.toggle('nm-hidden', others > 0);
        },

        _renderChannelCtxActions(geo) {
            const fav = !!(this.pinnedChannels && this.pinnedChannels.has(this._channelCtxKey));
            const locked = this._channelCtxKey === 'nymchat';
            const rows = [];
            if (!locked) rows.push(['channelCtxFavorite', PIN, fav ? this.uiText('Unfavorite channel') : this.uiText('Favorite channel')]);
            rows.push(['channelCtxShare', SHARE, this.uiText('Share channel')]);
            if (geo) rows.push(['channelCtxExplore', COMPASS, this.uiText('Open in explorer')]);
            const box = el('chCtxActions');
            const sig = rows.map((r) => r[0] + r[2]).join('|');
            if (box.dataset.sig === sig) return;
            box.dataset.sig = sig;
            box.innerHTML = rows.map(([action, svg, label]) => `<div class="context-menu-item" data-action="${action}">${icon(svg)}${this.escapeHtml(label)}</div>`).join('');
        },

        _openChannelPerson(e) {
            const row = e.target.closest && e.target.closest('.user-item[data-pubkey]');
            if (!row) return;
            e.preventDefault();
            e.stopPropagation();
            const pubkey = row.dataset.pubkey;
            const back = BACK + this._channelCtxKey;
            this.closeChannelContextMenu();
            this.showContextMenu(e, `${row.dataset.nym || ''}#${this.getPubkeySuffix(pubkey)}`, pubkey, null, null, true, null, back);
        },

        _channelSheetMount() {
            const menu = el(ID);
            let wrap = el('channelSheetModal');
            if (!wrap) {
                wrap = document.createElement('div');
                wrap.className = 'modal user-sheet-modal';
                wrap.id = 'channelSheetModal';
                wrap.setAttribute('data-sheet', '');
                wrap.setAttribute('data-sheet-expand', '');
                wrap.setAttribute('role', 'dialog');
                wrap.setAttribute('aria-label', this.uiText('People in this channel'));
                wrap.innerHTML = `<div class="modal-content user-sheet"><button type="button" class="modal-close user-sheet-close" data-sheet-close aria-label="${this.escapeHtml(this.uiText('Close'))}">✕</button></div>`;
                document.body.appendChild(wrap);
                wrap.querySelector('.user-sheet-close').onclick = () => this.closeChannelContextMenu();
            }
            if (!this._channelSheetHome) {
                this._channelSheetHome = document.createComment('channel-sheet-home');
                menu.before(this._channelSheetHome);
            }
            const panel = wrap.querySelector('.user-sheet');
            if (menu.parentNode !== panel) panel.appendChild(menu);
            menu.classList.add('in-sheet');
            menu.querySelector('.context-menu-avatar-header').setAttribute('data-sheet-handle', '');
            el(ID + 'Overlay').classList.remove('active');
            wrap.classList.add('active');
        },

        _channelSheetUnmount() {
            const wrap = el('channelSheetModal');
            const menu = el(ID);
            if (wrap) wrap.classList.remove('active');
            if (!menu || !this._channelSheetHome) return;
            if (menu.parentNode !== this._channelSheetHome.parentNode) this._channelSheetHome.after(menu);
            menu.classList.remove('in-sheet');
            menu.querySelector('.context-menu-avatar-header').removeAttribute('data-sheet-handle');
        },
    });

    for (const name of ['_doUpdateUserList', '_writeChannelMetaCount']) {
        const orig = NYM.prototype[name];
        NYM.prototype[name] = function () {
            const r = orig.apply(this, arguments);
            try { this._refreshChannelPeople(); } catch (_) { }
            return r;
        };
    }

    const back = NYM.prototype.ctxBackToGroup;
    NYM.prototype.ctxBackToGroup = function () {
        const to = this._ctxBackToGroup;
        if (typeof to !== 'string' || !to.startsWith(BACK)) return back.apply(this, arguments);
        this.closeContextMenu();
        this.showChannelContextMenu(to.slice(BACK.length));
    };

    const A = (window.NYM_ACTIONS = window.NYM_ACTIONS || {});
    A.toggleChannelPeople = function () { window.nym.toggleChannelPeople(); };
    A.closeChannelContextMenu = function () { window.nym.closeChannelContextMenu(); };
    A.channelCtxFavorite = function () { window.nym.toggleFavoriteCurrentChannel(); window.nym._refreshChannelPeople(); };
    A.channelCtxShare = function () { window.nym.closeChannelContextMenu(); window.nym.shareChannel(); };
    A.channelCtxExplore = function () {
        const n = window.nym;
        const gh = n.channelGeohashKey(n.currentChannel, n.currentGeohash);
        n.closeChannelContextMenu();
        if (gh) n.showGeohashExplorer(gh);
    };
})();
