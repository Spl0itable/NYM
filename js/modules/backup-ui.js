(function () {
    const B = () => window.NymBackupFile;
    const MODAL = 'backupFileModal';

    const api = {
        _bkSource() {
            const pk = this.pubkey;
            const ls = (k) => { try { return localStorage.getItem(k) || ''; } catch (_) { return ''; } };
            const base = typeof this.stripPubkeySuffix === 'function' ? this.stripPubkeySuffix(this.nym || '') : (this.nym || '');
            const settings = JSON.parse(JSON.stringify(this._buildSettingsPayload()));
            return {
                profile: {
                    name: typeof this._ownNymPending === 'function' && this._ownNymPending() ? '' : base,
                    about: (this.userBios && this.userBios.get(pk)) || ls('nym_bio'),
                    picture: (this.userAvatars && this.userAvatars.get(pk)) || ls('nym_avatar_url'),
                    banner: (this.userBanners && this.userBanners.get(pk)) || ls('nym_banner_url'),
                    lud16: this.lightningAddress || '',
                },
                settings,
                folders: typeof this._sfState === 'function' ? window.NymFolders.publishable(this._sfState()) : null,
                saved: typeof this._savedLoad === 'function' ? this._savedLoad() : null,
                pins: typeof this._pinState === 'function' ? this._pinState() : null,
            };
        },

        async backupFileText(password) {
            return B().seal(B().pack(this._bkSource(), Date.now()), password);
        },

        _bkError(e) {
            const t = {
                'not-a-backup': 'This is not a Nymchat backup file.',
                'too-large': 'This file is too large to be a Nymchat backup.',
                newer: 'This backup was made with a newer version of Nymchat. Update the app and try again.',
                damaged: 'This backup file is damaged.',
                'wrong-password': 'Wrong password, or the file is damaged.',
                'short-password': 'Use at least 12 characters.',
            };
            return this._ct(t[e && e.code] || 'Something went wrong. Please try again.');
        },

        _bkBody(title) {
            const { modal, body } = this._ctModal(MODAL, title);
            this._bkRun = (this._bkRun || 0) + 1;
            body.classList.add('bk-body');
            body.innerHTML = '';
            const run = this._bkRun;
            return { modal, body, live: () => this._bkRun === run && modal.classList.contains('active') };
        },

        _bkField(id, label, auto) {
            const esc = (s) => this.escapeHtml(String(s));
            return `<div class="form-group"><label class="form-label" for="${id}">${esc(label)}</label><input type="password" class="form-input" id="${id}" autocomplete="${auto}"></div>`;
        },

        _bkBusy(body, on) {
            body.querySelectorAll('button, input').forEach((el) => { el.disabled = on; });
        },

        openBackupExport() {
            const esc = (s) => this.escapeHtml(String(s));
            const { body, live } = this._bkBody(this._ct('Export backup'));
            body.innerHTML = `<p class="ct-note">${esc(this._ct('In the file: your profile, friends, blocked people and words, settings, channels, columns, folders, pinned chats and saved messages.'))}</p>
                <p class="ct-note">${esc(this._ct('Not in the file: your private key, your messages, your groups, your ecash and linked wallet, PINs, Nymbot credits and shop items.'))}</p>
                ${this._bkField('bkPw', this._ct('Choose a password'), 'new-password')}
                ${this._bkField('bkPw2', this._ct('Confirm password'), 'new-password')}
                <p class="ct-note">${esc(this._ct('You need this password to open the file. Nobody can recover it for you.'))}</p>
                <p class="ct-note bk-status" id="bkStatus" role="status"></p>
                <div class="bk-actions"><button type="button" class="send-btn" id="bkGo">${esc(this._ct('Save file'))}</button></div>`;
            const pw = body.querySelector('#bkPw'), pw2 = body.querySelector('#bkPw2'), status = body.querySelector('#bkStatus');
            const go = async () => {
                if (!B().passwordOk(pw.value)) { status.textContent = this._ct('Use at least 12 characters.'); pw.focus(); return; }
                if (pw.value !== pw2.value) { status.textContent = this._ct('The two entries do not match.'); pw2.focus(); return; }
                status.textContent = this._ct('Encrypting...');
                this._bkBusy(body, true);
                try {
                    const text = await this.backupFileText(pw.value);
                    if (!live()) return;
                    this._ctDownload(new Blob([text], { type: 'application/json' }), B().fileName(Date.now(), this._ctOffsetMin()));
                    this._ctCloseModal(MODAL);
                    this._bkDone(this._ct('Backup saved.'));
                } catch (e) {
                    if (!live()) return;
                    this._bkBusy(body, false);
                    status.textContent = this._bkError(e);
                }
            };
            body.querySelector('#bkGo').addEventListener('click', go);
            body.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }));
            pw.focus();
        },

        pickBackupFile() {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.className = 'nm-hidden';
            input.id = 'backupFileInput';
            const old = document.getElementById(input.id);
            if (old) old.remove();
            document.body.appendChild(input);
            input.addEventListener('change', async () => {
                const f = input.files && input.files[0];
                input.remove();
                if (!f) return;
                if (f.size > B().MAX_FILE) { this.openBackupImport(null, { code: 'too-large' }); return; }
                let text = '';
                try { text = await f.text(); } catch (_) { }
                this.openBackupImport(text);
            });
            input.click();
        },

        openBackupImport(text, error) {
            const esc = (s) => this.escapeHtml(String(s));
            const { body, live } = this._bkBody(this._ct('Import backup'));
            const bad = error || (() => { try { B().check(text); return null; } catch (e) { return e; } })();
            if (bad) {
                body.innerHTML = `<p class="ct-note bk-status" role="status">${esc(this._bkError(bad))}</p>
                    <div class="bk-actions"><button type="button" class="send-btn" data-action="backupImport">${esc(this._ct('Choose another file'))}</button></div>`;
                return;
            }
            body.innerHTML = `${this._bkField('bkPw', this._ct('Backup password'), 'off')}
                <p class="ct-note bk-status" id="bkStatus" role="status"></p>
                <div class="bk-actions"><button type="button" class="send-btn" id="bkGo">${esc(this._ct('Open'))}</button></div>`;
            const pw = body.querySelector('#bkPw'), status = body.querySelector('#bkStatus');
            const go = async () => {
                if (!pw.value) { pw.focus(); return; }
                status.textContent = this._ct('Opening...');
                this._bkBusy(body, true);
                try {
                    const payload = await B().open(text, pw.value);
                    if (live()) this._bkReview(payload);
                } catch (e) {
                    if (!live()) return;
                    this._bkBusy(body, false);
                    status.textContent = this._bkError(e);
                    pw.select();
                    pw.focus();
                }
            };
            body.querySelector('#bkGo').addEventListener('click', go);
            pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
            pw.focus();
        },

        _bkPartRows(payload) {
            const s = B().summary(payload);
            const n = (count, one, many) => this._ct(count === 1 ? one : many, { count });
            const rows = {
                profile: [this._ct('Profile'), this._ct('Nickname, bio, pictures and Lightning address. Replaces the ones you have now.')],
                people: [this._ct('Friends and blocks'), [n(s.friends, '{count} friend', '{count} friends'), n(s.blocked, '{count} blocked person', '{count} blocked people'), n(s.keywords, '{count} blocked word', '{count} blocked words')].join(' · ')],
                settings: [this._ct('Settings'), this._ct('Theme, privacy, notifications, emoji and relays. Replaces the ones you have now.')],
                channels: [this._ct('Channels and columns'), n(s.channels, '{count} channel', '{count} channels')],
                chats: [this._ct('Folders, pins and saved messages'), [n(s.folders, '{count} folder', '{count} folders'), n(s.pins, '{count} pinned chat', '{count} pinned chats'), n(s.saved, '{count} saved message', '{count} saved messages')].join(' · ')],
            };
            return B().partsIn(payload).map((k) => ({ k, title: rows[k][0], text: rows[k][1] }));
        },

        _bkReview(payload) {
            const esc = (s) => this.escapeHtml(String(s));
            const { body, live } = this._bkBody(this._ct('Import backup'));
            const rows = this._bkPartRows(payload);
            const when = payload.at ? new Date(payload.at).toLocaleDateString() : '';
            body.innerHTML = `<p class="ct-note">${when ? esc(this._ct('Made on {date}.', { date: when })) + ' ' : ''}${esc(this._ct('Choose what to bring into the identity you use now:'))} <span data-no-i18n>${this.formatNymWithPubkey(this.nym, this.pubkey)}</span></p>
                <div class="bk-parts">${rows.map((r) => `<label class="bk-part"><input type="checkbox" data-part="${r.k}" checked><span class="bk-part-text"><span class="bk-part-title">${esc(r.title)}</span><span class="form-hint">${esc(r.text)}</span></span></label>`).join('')}</div>
                <p class="ct-note">${esc(this._ct('Friends, blocks, channels and saved messages are added to the ones you have. To get back into your groups, ask someone in them to add you.'))}</p>
                <p class="ct-note bk-status" id="bkStatus" role="status"></p>
                <div class="bk-actions"><button type="button" class="send-btn" id="bkGo">${esc(this._ct('Import'))}</button></div>`;
            const go = body.querySelector('#bkGo');
            const parts = () => [...body.querySelectorAll('[data-part]')].filter((x) => x.checked).map((x) => x.dataset.part);
            if (!rows.length) body.querySelector('#bkStatus').textContent = this._ct('This backup is empty.');
            const sync = () => { go.disabled = !parts().length; };
            body.querySelectorAll('[data-part]').forEach((x) => x.addEventListener('change', sync));
            sync();
            go.addEventListener('click', async () => {
                const chosen = parts();
                if (!chosen.length) return;
                body.querySelector('#bkStatus').textContent = this._ct('Importing...');
                this._bkBusy(body, true);
                for (const id of ['settingsModal', 'nickEditModal']) {
                    const m = document.getElementById(id);
                    if (m && m.classList.contains('active') && typeof closeModal === 'function') closeModal(id);
                }
                try {
                    await this.applyBackup(payload, chosen);
                } catch (e) {
                    if (live()) { this._bkBusy(body, false); body.querySelector('#bkStatus').textContent = this._bkError(e); }
                    return;
                }
                this._ctCloseModal(MODAL);
                this._bkDone(this._ct('Backup imported.'));
            });
        },

        async applyBackup(payload, chosen) {
            const now = Date.now();
            const plan = B().plan(payload, now, chosen, {
                self: this.pubkey,
                settings: this._setListsForSync(),
                groups: this.groupConversations ? [...this.groupConversations.keys()] : [],
            });
            if (Object.keys(plan.settings).length && typeof applyNostrSettings === 'function') await applyNostrSettings(plan.settings, { accepted: true });
            if (plan.folders && typeof this.applySyncedFolders === 'function') this.applySyncedFolders(plan.folders);
            if (plan.saved && typeof this.applySyncedSaved === 'function') this.applySyncedSaved(plan.saved);
            if (plan.pins && typeof this.applySyncedPinned === 'function') this.applySyncedPinned(plan.pins);
            await this._bkApplyProfile(plan.profile);
            if (typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(500, { wanted: true });
            return plan;
        },

        async _bkApplyProfile(p) {
            if (!p || !Object.keys(p).length) return;
            const ls = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { } };
            const pk = this.pubkey;
            const name = p.name ? window.NymSuffix.normalize(p.name, { pubkey: pk }) : '';
            const named = !!name && !this.isReservedNick(name);
            if (named && name !== this.nym) await this.cmdNick(name, { defer: true });
            if (p.about) { this.userBios.set(pk, p.about); ls('nym_bio', p.about); }
            if (p.picture) { this.userAvatars.set(pk, p.picture); ls('nym_avatar_url', p.picture); if (typeof this.cacheAvatarImage === 'function') this.cacheAvatarImage(pk, p.picture); }
            if (p.banner) { this.userBanners.set(pk, p.banner); ls('nym_banner_url', p.banner); }
            if (p.lud16) {
                this.lightningAddress = p.lud16;
                this._lnStore(p.lud16, true);
                if (typeof this.updateLightningAddressDisplay === 'function') this.updateLightningAddressDisplay();
                this.notePrefChanged('lightningAddress');
            }
            this.updateSidebarAvatar();
            await this.saveToNostrProfile({ chosenName: named });
        },

        _bkDone(text) {
            if (typeof this.showToast === 'function') this.showToast(text, { kind: 'info' });
            else this._ctNotice(text);
        },
    };

    if (typeof NYM !== 'undefined') Object.assign(NYM.prototype, api);
    window.NymBackupUi = api;
    window.NYM_ACTIONS = window.NYM_ACTIONS || {};
    Object.assign(window.NYM_ACTIONS, {
        backupExport: function () { window.nym.openBackupExport(); },
        backupImport: function () { window.nym.pickBackupFile(); },
    });
})();
