(function () {
    const HEX64 = /^[0-9a-f]{64}$/i;
    const MODAL_ID = 'forwardMessageModal';
    const R = () => window.NymForwardRecents;

    function recentKey(desc) {
        if (!desc) return '';
        if (desc.type === 'channel') return '#' + String(desc.geohash || desc.channel || '').toLowerCase();
        if (desc.type === 'pm') return 'pm-' + String(desc.pubkey || '').toLowerCase();
        if (desc.type === 'group') return 'group-' + String(desc.groupId || '');
        return '';
    }

    Object.assign(NYM.prototype, {
        forwardAvailableFor(m, key) {
            if (!m || !HEX64.test(String(m.id || '')) || !m.pubkey || m.isSystem === true || m.isPM) return false;
            if (typeof this._ctSurfaceForKey !== 'function' || this._ctSurfaceForKey(key) !== 'channel') return false;
            if (typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(key)) return false;
            return typeof this.neventForMessage === 'function';
        },

        forwardTargets(sourceKey) {
            const out = [];
            const src = String(sourceKey || '').replace(/^#/, '').toLowerCase();
            const hidden = (desc, inc) => typeof this._cvDescHidden === 'function' && this._cvDescHidden(desc, inc);
            if (this.channels && !(this.settings && this.settings.groupChatPMOnlyMode)) {
                for (const [, ch] of this.channels) {
                    if (!ch) continue;
                    const name = String(ch.geohash || ch.channel || '');
                    if (!name || name.toLowerCase() === src) continue;
                    const desc = { type: 'channel', channel: ch.channel, geohash: ch.geohash || '' };
                    if (hidden(desc, true)) continue;
                    const geo = typeof this.channelGeohashKey === 'function' ? !!this.channelGeohashKey(ch.channel, ch.geohash) : false;
                    out.push({
                        label: '#' + name,
                        icon: typeof this._channelGlyphSvg === 'function' ? this._channelGlyphSvg(geo, 16) : '#',
                        desc,
                    });
                }
            }
            if (this.pmConversations) {
                for (const [pubkey, conv] of this.pmConversations) {
                    if (!HEX64.test(String(pubkey || ''))) continue;
                    const nym = (conv && conv.nym) || '';
                    const desc = { type: 'pm', pubkey, nym };
                    if (hidden(desc, true)) continue;
                    if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey, nym)) continue;
                    const src = typeof this.getAvatarUrl === 'function' ? this.getAvatarUrl(pubkey) : '';
                    const base = nym && typeof this.stripPubkeySuffix === 'function' ? this.stripPubkeySuffix(nym) : nym;
                    const suffix = window.NymSuffix && typeof window.NymSuffix.suffixOf === 'function' ? window.NymSuffix.suffixOf(pubkey) : '';
                    out.push({
                        label: nym ? base + suffix : this._ct('Private message'),
                        html: nym && typeof this.formatNymWithPubkey === 'function' ? this.formatNymWithPubkey(nym, pubkey) : '',
                        icon: `<img class="avatar-pm" src="${this.escapeHtml(src)}" data-avatar-pubkey="${this.escapeHtml(pubkey)}" alt="" width="20" height="20">`,
                        desc,
                    });
                }
            }
            if (this.groupConversations) {
                for (const [groupId, g] of this.groupConversations) {
                    if (!groupId || !g) continue;
                    const gsrc = g.avatar && !(typeof this._groupMetaHidden === 'function' && this._groupMetaHidden(g, 'avatar'))
                        && typeof this._profileMediaUrl === 'function' ? this._profileMediaUrl(g.avatar) : null;
                    out.push({
                        label: typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || this._ct('Group')),
                        icon: gsrc ? `<img class="avatar-pm" src="${this.escapeHtml(gsrc)}" alt="" width="20" height="20">` : '◧',
                        desc: { type: 'group', groupId },
                    });
                }
            }
            return out;
        },

        forwardReference(m, key) {
            if (!m || !HEX64.test(String(m.id || ''))) return '';
            const hints = typeof this._nostrRefRelayHints === 'function' ? this._nostrRefRelayHints() : [];
            const name = String(key || '').replace(/^#/, '');
            const kind = m.isPoll ? m.eventKind : (name && typeof this.channelWire === 'function' ? this.channelWire(name).kind : undefined);
            const ref = this.neventForMessage(m.id, m.pubkey || '', hints, kind);
            return ref ? 'nostr:' + ref : '';
        },

        openForwardPicker(id) {
            const found = typeof this._ctFindMessage === 'function' ? this._ctFindMessage(id) : null;
            if (!found || !this.forwardAvailableFor(found.msg, found.key)) {
                this._ctNotice(this._ct('This message is no longer available.'));
                return false;
            }
            const text = this.forwardReference(found.msg, found.key);
            if (!text) return false;
            const { modal, body } = this._ctModal(MODAL_ID, this._ct('Forward message'));
            modal.classList.add('fwd-modal');
            body.classList.add('fwd-body');
            body.innerHTML = `<input type="text" class="form-input fwd-search" placeholder="${this.escapeHtml(this._ct('Search conversations…'))}" autocomplete="off">`
                + '<div class="fwd-list" role="listbox"></div>';
            const input = body.querySelector('.fwd-search');
            const list = body.querySelector('.fwd-list');
            const rows = this.forwardTargets(found.key);
            for (const r of rows) r.key = recentKey(r.desc);
            let recents = [];
            const makeRow = (r) => {
                const row = document.createElement('button');
                row.type = 'button';
                row.className = 'fwd-row';
                row.setAttribute('role', 'option');
                row.innerHTML = `<span class="fwd-row-icon">${r.icon}</span><span class="fwd-row-label">${r.html || this.escapeHtml(r.label)}</span>`;
                row.addEventListener('click', () => this.forwardTo(r.desc, text));
                return row;
            };
            const render = (q) => {
                const f = String(q || '').trim().toLowerCase();
                list.innerHTML = '';
                const picked = !f && R() ? R().pick(recents, rows.map((r) => r.key), '#' + String(found.key || '').replace(/^#/, '').toLowerCase()) : [];
                const top = picked.map((k) => rows.find((r) => r.key === k)).filter(Boolean);
                const shown = rows.filter((r) => (!f || r.label.toLowerCase().includes(f)) && !top.includes(r));
                if (!shown.length && !top.length) {
                    list.innerHTML = `<div class="ct-empty">${this.escapeHtml(this._ct('No conversations'))}</div>`;
                    return;
                }
                if (top.length) {
                    const head = document.createElement('div');
                    head.className = 'fwd-head';
                    head.textContent = this._ct('Recent');
                    list.appendChild(head);
                    for (const r of top) {
                        const wrap = document.createElement('div');
                        wrap.className = 'fwd-recent';
                        wrap.appendChild(makeRow(r));
                        const rm = document.createElement('button');
                        rm.type = 'button';
                        rm.className = 'fwd-remove';
                        rm.innerHTML = '&#x2715;';
                        const label = this._ct('Remove {name} from recent', { name: r.label });
                        rm.setAttribute('aria-label', label);
                        rm.addEventListener('click', (e) => {
                            e.stopPropagation();
                            recents = R().remove(recents, r.key);
                            this._fwdRecentsUpdate((items) => R().remove(items, r.key));
                            render(input.value);
                            input.focus();
                        });
                        wrap.appendChild(rm);
                        list.appendChild(wrap);
                    }
                    if (shown.length) {
                        const sep = document.createElement('div');
                        sep.className = 'fwd-sep';
                        list.appendChild(sep);
                    }
                }
                for (const r of shown) list.appendChild(makeRow(r));
            };
            render('');
            input.addEventListener('input', () => render(input.value));
            this._fwdRecentsLoad().then((items) => {
                if (!items || !items.length || !list.isConnected) return;
                recents = items;
                render(input.value);
            });
            setTimeout(() => { if (input.isConnected) input.focus(); }, 30);
            return true;
        },

        forwardTo(desc, text) {
            if (!desc || !text) return false;
            this._ctCloseModal(MODAL_ID);
            const rk = recentKey(desc);
            if (rk && R()) this._fwdRecentsUpdate((items) => R().add(items, rk, Date.now()));
            if (typeof window !== 'undefined' && window.innerWidth <= 1024 && typeof this.closeSidebar === 'function') this.closeSidebar();
            if (desc.type === 'channel') this.switchChannel(desc.channel, desc.geohash || '');
            else if (desc.type === 'pm') this.openPM(desc.nym || this.resolveDisplayNym(desc.pubkey, ''), desc.pubkey);
            else if (desc.type === 'group') this.openGroup(desc.groupId);
            else return false;
            const place = () => {
                const input = document.getElementById('messageInput');
                if (!input) return;
                const key = typeof this._getInputContextKey === 'function' ? this._getInputContextKey() : '';
                if (!this._inputDrafts) this._inputDrafts = new Map();
                const draft = String((key && this._inputDrafts.get(key)) || input.value || '').replace(/\s+$/, '');
                const next = draft.includes(text) ? draft : (draft ? draft + '\n' + text : text);
                if (key) {
                    this._inputDrafts.set(key, next);
                    this._activeDraftKey = key;
                }
                if (input.value !== next) input.value = next;
                if (typeof this.autoResizeTextarea === 'function') this.autoResizeTextarea(input);
                if (typeof this.handleInputChange === 'function') this.handleInputChange(next);
                try {
                    input.focus();
                    if (typeof input.setSelectionRange === 'function') input.setSelectionRange(next.length, next.length);
                } catch (_) { }
            };
            place();
            requestAnimationFrame(place);
            this._ctNotice(this._ct('Ready to forward. Add a note if you like, then send.'));
            return true;
        },

        _fwdRecentsName() {
            return R() && this.pubkey ? R().KEYS.state + this.pubkey : '';
        },

        _fwdRecentsOn() {
            return typeof this.rememberSearches !== 'function' || this.rememberSearches();
        },

        async _fwdRecentsRead(name) {
            let raw = null;
            try { raw = localStorage.getItem(name); } catch (_) { return null; }
            if (raw && String(raw).startsWith('enc:v1:')) {
                if (!this._vaultKey || typeof this._vaultDecrypt !== 'function') return null;
                try { raw = await this._vaultDecrypt(raw); } catch (_) { return null; }
            }
            return R().decode(raw);
        },

        async _fwdRecentsLoad() {
            const name = this._fwdRecentsName();
            if (!name || !this._fwdRecentsOn()) return [];
            return (await this._fwdRecentsRead(name)) || [];
        },

        _fwdRecentsUpdate(fn) {
            const name = this._fwdRecentsName();
            if (!name || !this._fwdRecentsOn()) return Promise.resolve(false);
            const run = async () => {
                const items = await this._fwdRecentsRead(name);
                if (!items || this._fwdRecentsName() !== name || !this._fwdRecentsOn()) return false;
                const next = fn(items);
                if (next === items) return false;
                if (!next.length) {
                    try { localStorage.removeItem(name); } catch (_) { }
                    return true;
                }
                let json = R().encode(next);
                if (typeof this.vaultEnabled === 'function' && this.vaultEnabled()) {
                    if (!this._vaultKey || typeof this._vaultEncrypt !== 'function') return false;
                    try { json = await this._vaultEncrypt(json); } catch (_) { return false; }
                }
                if (this._fwdRecentsName() !== name || !this._fwdRecentsOn()) return false;
                try { localStorage.setItem(name, json); } catch (_) { return false; }
                return true;
            };
            this._fwdRecentsChain = (this._fwdRecentsChain || Promise.resolve()).then(run, run).catch(() => false);
            return this._fwdRecentsChain;
        },

        _fwdRecentsClear() {
            const name = this._fwdRecentsName();
            if (!name) return;
            this._fwdRecentsChain = (this._fwdRecentsChain || Promise.resolve()).then(() => {
                try { localStorage.removeItem(name); } catch (_) { }
            }, () => { }).catch(() => { });
        },
    });
})();
