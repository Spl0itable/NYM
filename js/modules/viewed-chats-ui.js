(function () {
    const V = () => window.NymViewedChats;
    const MODAL_ID = 'viewedChatsModal';
    const CLOCK_SVG = '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>';

    Object.assign(NYM.prototype, {
        _vc(key, vars) {
            const s = V().STRINGS[key] || key;
            return typeof this.uiText === 'function' ? this.uiText(s, vars) : s;
        },

        _vcOn() {
            return typeof this.rememberSearches !== 'function' || this.rememberSearches();
        },

        _vcName() {
            return V() && this.pubkey ? V().KEYS.state + this.pubkey : '';
        },

        async _vcRead(name) {
            let raw = null;
            try { raw = localStorage.getItem(name); } catch (_) { return null; }
            if (raw && String(raw).startsWith('enc:v1:')) {
                if (!this._vaultKey || typeof this._vaultDecrypt !== 'function') return null;
                try { raw = await this._vaultDecrypt(raw); } catch (_) { return null; }
            }
            return V().decode(raw);
        },

        _vcSerial(run) {
            this._vcChain = (this._vcChain || Promise.resolve()).then(run, run).catch(() => false);
            return this._vcChain;
        },

        _vcUpdate(fn) {
            const name = this._vcName();
            if (!name || !this._vcOn()) return Promise.resolve(false);
            return this._vcSerial(async () => {
                const items = await this._vcRead(name);
                if (!items || this._vcName() !== name || !this._vcOn()) return false;
                const next = fn(items);
                if (next === items) return false;
                if (!next.length) {
                    localStorage.removeItem(name);
                    return true;
                }
                let json = V().encode(next);
                if (typeof this.vaultEnabled === 'function' && this.vaultEnabled()) {
                    if (!this._vaultKey || typeof this._vaultEncrypt !== 'function') return false;
                    json = await this._vaultEncrypt(json);
                }
                if (this._vcName() !== name || !this._vcOn()) return false;
                localStorage.setItem(name, json);
                return true;
            });
        },

        _vcLoad() {
            const name = this._vcName();
            if (!name || !this._vcOn()) return Promise.resolve([]);
            return this._vcSerial(async () => (await this._vcRead(name)) || []).then((r) => r || []);
        },

        _vcKeyOf(entry) {
            if (!entry) return '';
            if (entry.type === 'pm') return entry.pubkey ? 'pm-' + entry.pubkey : '';
            if (entry.type === 'group') return entry.groupId ? 'group-' + entry.groupId : '';
            if (entry.type === 'channel') return entry.geohash || entry.channel ? '#' + (entry.geohash || entry.channel) : '';
            return '';
        },

        _vcLocked(key) {
            if (typeof this.isConversationLocked !== 'function') return false;
            if (key.startsWith('pm-')) return !!this.isConversationLocked(this.getPMConversationKey(key.slice(3)));
            if (key.startsWith('group-')) return !!this.isConversationLocked(this.getGroupConversationKey(key.slice(6)));
            const name = key.slice(1);
            const geo = typeof this.isValidGeohash === 'function' && this.isValidGeohash(name);
            return !!this.isConversationLocked(name) || (geo && !!this.isConversationLocked(key));
        },

        _vcRecord(entry) {
            const key = V() && V().normalize(this._vcKeyOf(entry));
            if (!key || this._vcLocked(key)) return Promise.resolve(false);
            const at = Date.now();
            return this._vcUpdate((items) => V().add(items, key, at));
        },

        _vcForget(key) {
            return V() ? this._vcUpdate((items) => V().remove(items, key)) : Promise.resolve(false);
        },

        _vcClear() {
            const name = this._vcName();
            if (!name) return Promise.resolve(false);
            return this._vcSerial(() => { localStorage.removeItem(name); return true; });
        },

        _vcCurrent() {
            if (this._cvActive) return '';
            if (this.inPMMode) return this._vcKeyOf(this.currentGroup ? { type: 'group', groupId: this.currentGroup } : { type: 'pm', pubkey: this.currentPM });
            return this._vcKeyOf({ type: 'channel', channel: this.currentChannel, geohash: this.currentGeohash });
        },

        _vcVisible(key, cf) {
            if (this._vcLocked(key)) return false;
            if (key.startsWith('pm-')) {
                const pk = key.slice(3);
                if (this.closedPMs && this.closedPMs.has(pk) && !(this.pmConversations && this.pmConversations.has(pk))) return false;
                return !(typeof this._usPeerHidden === 'function' && this._usPeerHidden(key));
            }
            if (key.startsWith('group-')) return !!(this.groupConversations && this.groupConversations.has(key.slice(6)));
            if (this.settings && this.settings.groupChatPMOnlyMode) return false;
            return !(cf && window.NymContentFilter.channelHidden(cf, key.slice(1)));
        },

        _vcShown(items) {
            const cf = window.NymContentFilter && typeof this._cfCtx === 'function' ? this._cfCtx() : null;
            const hidden = [...(this.blockedChannels || [])].concat([...(this.hiddenChannels || [])]).map((k) => '#' + String(k || '').replace(/^#/, ''));
            return V().pick(items, this._vcCurrent(), hidden).filter((e) => this._vcVisible(e.k, cf));
        },

        _vcInfo(key) {
            const esc = (s) => this.escapeHtml(String(s == null ? '' : s));
            if (key.startsWith('pm-')) {
                const pk = key.slice(3);
                const conv = this.pmConversations && this.pmConversations.get(pk);
                const base = this.stripPubkeySuffix(this._ctDisplayNym(pk, (conv && conv.nym) || ''));
                return { label: base + '#' + this.getPubkeySuffix(pk), html: this._usNymHtml(base, pk, []), icon: `<span class="us-conv" aria-hidden="true">${this._usAvatarImg(pk, 'avatar-pm')}</span>`, sub: this._vc('dm') };
            }
            if (key.startsWith('group-')) {
                const g = this.groupConversations.get(key.slice(6));
                const label = (typeof this._groupLabel === 'function' ? this._groupLabel(g) : g && g.name) || this._vc('group');
                return { label, html: esc(label), icon: this._usConvHtml(key), sub: this._vc('group') };
            }
            const name = key.slice(1);
            const geo = typeof this.isValidGeohash === 'function' && this.isValidGeohash(name);
            const mesh = typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(name);
            const label = mesh ? window.NymMeshChannel.LABEL : key;
            const sub = geo ? (typeof this._geoPlaceLabel === 'function' ? this._geoPlaceLabel(name) : '') : this._vc('channel');
            return { label, html: esc(label), icon: this._usConvHtml(geo ? key : name), sub, geo: geo ? name : '', channel: true };
        },

        _vcEnsureModal() {
            let modal = document.getElementById(MODAL_ID);
            if (modal) return modal;
            modal = document.createElement('div');
            modal.className = 'modal us-modal vc-modal';
            modal.id = MODAL_ID;
            modal.setAttribute('data-sheet', '');
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-labelledby', 'vcTitle');
            modal.innerHTML = `<div class="modal-content us-content">
                <button class="modal-close" type="button" data-vc-close>&#x2715;</button>
                <div class="modal-header us-header" id="vcTitle"></div>
                <div class="us-count" id="vcStatus" aria-live="polite"></div>
                <div class="us-results" id="vcResults"></div>
            </div>`;
            modal.addEventListener('click', (e) => {
                const t = e.target;
                if (t === modal || t.closest('[data-vc-close]')) { this.closeViewedChats(); return; }
                const rm = t.closest('[data-vc-remove]');
                if (rm) { this._vcRemoveRow(rm.dataset.vcRemove); return; }
                if (t.closest('[data-vc-clear]')) { this._vcClear().then(() => this._vcRender(this._vc('cleared'))); return; }
                const row = t.closest('[data-vc-open]');
                if (row) this._vcOpen(row.dataset.vcOpen);
            });
            document.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape' || !modal.classList.contains('active')) return;
                if (modal.classList.contains('is-sheet') && window.nymSheets) return;
                e.preventDefault();
                this.closeViewedChats();
            }, true);
            document.body.appendChild(modal);
            return modal;
        },

        async openViewedChats() {
            if (!V()) return;
            const modal = this._vcEnsureModal();
            this._vcReturnFocus = document.activeElement;
            modal.querySelector('.modal-close').setAttribute('aria-label', this._vc('close'));
            modal.querySelector('#vcTitle').textContent = this._vc('title');
            await this._vcRender('');
            modal.classList.add('active');
            const first = modal.querySelector('.vc-open') || modal.querySelector('.modal-close');
            setTimeout(() => { try { first.focus(); } catch (_) { } }, 30);
        },

        closeViewedChats() {
            const modal = document.getElementById(MODAL_ID);
            if (modal) modal.classList.remove('active');
            const back = this._vcReturnFocus;
            this._vcReturnFocus = null;
            if (back && back.isConnected && typeof back.focus === 'function') { try { back.focus(); } catch (_) { } }
        },

        async _vcRender(status) {
            const items = this._vcShown(await this._vcLoad());
            const box = document.getElementById('vcResults');
            if (!box) return;
            document.getElementById('vcStatus').textContent = status || '';
            const esc = (s) => this.escapeHtml(String(s == null ? '' : s));
            if (!items.length) {
                const on = this._vcOn();
                box.innerHTML = `<div class="us-state" id="vcEmpty">${CLOCK_SVG}<div class="us-state-title">${esc(this._vc(on ? 'empty' : 'off'))}</div><div class="us-state-hint">${esc(this._vc(on ? 'emptyHint' : 'offHint'))}</div></div>`;
                return;
            }
            const now = Date.now();
            box.innerHTML = items.map((e) => {
                const it = this._vcInfo(e.k);
                const when = window.NymLayoutModel.relativeTime(now, e.at, (s) => this.uiText(s));
                return `<div class="us-row vc-row" data-vc-key="${esc(e.k)}">`
                    + `<button type="button" class="vc-open" data-vc-open="${esc(e.k)}">${it.icon}`
                    + `<span class="vc-text"><span class="us-name${it.channel ? ' vc-channel' : ''}" data-no-i18n>${it.html}</span><span class="us-sub vc-place"${it.geo ? ` data-geo-place="${esc(it.geo)}"` : ''}>${esc(it.sub)}</span></span>`
                    + `<span class="us-when">${esc(when)}</span></button>`
                    + `<button type="button" class="us-remove" data-vc-remove="${esc(e.k)}" aria-label="${esc(this._vc('remove', { chat: it.label }))}">&#x2715;</button></div>`;
            }).join('')
                + `<button type="button" class="us-more vc-clear" data-vc-clear>${esc(this._vc('clear'))}</button>`
                + `<div class="us-state-hint us-recent-foot">${esc(this._vc('foot'))}</div>`;
        },

        async _vcRemoveRow(key) {
            const rows = Array.from(document.querySelectorAll('#vcResults .vc-row'));
            const at = rows.findIndex((r) => r.dataset.vcKey === key);
            await this._vcUpdate((items) => V().remove(items, key));
            await this._vcRender(this._vc('removed'));
            const left = document.querySelectorAll('#vcResults .us-remove');
            const next = left[Math.min(at, left.length - 1)] || document.querySelector('#' + MODAL_ID + ' .modal-close');
            if (next) next.focus();
        },

        _vcOpen(key) {
            this._vcReturnFocus = null;
            this.closeViewedChats();
            if (key.startsWith('pm-')) {
                const pk = key.slice(3);
                const conv = this.pmConversations && this.pmConversations.get(pk);
                this.openUserPM(this.stripPubkeySuffix(this._ctDisplayNym(pk, (conv && conv.nym) || '')), pk);
                return;
            }
            if (key.startsWith('group-')) {
                this.openGroup(key.slice(6));
                return;
            }
            const name = key.slice(1);
            const entry = this._usListedChannels().get(name);
            if (entry) {
                this.switchChannel(entry.channel || name, entry.geohash || '');
                return;
            }
            this.addChannel(name, name);
            this.switchChannel(name, name);
            if (this.userJoinedChannels) this.userJoinedChannels.add(name);
            if (typeof this.saveUserChannels === 'function') this.saveUserChannels();
        },
    });
})();
