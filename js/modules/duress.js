(function () {
    const A = () => window.NymAccounts;
    const VAULT_NAMES = ['nym_vault_enabled', 'nym_vault_method', 'nym_vault_salt', 'nym_vault_check'];
    const LOOK_KEYS = ['nym_theme', 'nym_color_mode', 'nym_text_size', 'nym_transparency_enabled', 'nym_ui_language',
        'nym_translate_language', 'nym_time_format', 'nym_date_format', 'nym_timestamps', 'nym_chat_layout', 'nym_nick_style'];
    const PASS_ID = 'pass';
    const PASS_MS = 60000;
    const SHOWN_KEY = 'nym_second_pin';
    const PIN_MIN = 4;

    Object.assign(NYM.prototype, {
        duressCovered() {
            const N = A();
            return !!(N && typeof N.inDecoy === 'function' && N.inDecoy(N.read()));
        },

        duressReady() {
            return this.vaultEnabled() && !this._vaultIsWebAuthn(this.vaultMethod());
        },

        duressState() {
            const N = A();
            if (!N || typeof N.read !== 'function') return { on: false, mode: 1, id: '', nym: '' };
            if (this.duressCovered()) {
                let mode = 0;
                try { mode = Number(localStorage.getItem(SHOWN_KEY)) || 0; } catch (_) { mode = 0; }
                return { on: mode > 0, mode: mode || 1, id: '', nym: '', shown: true };
            }
            const d = N.decoysOf(N.read())[0];
            return d ? { on: true, mode: d.decoy, id: d.id, nym: this._acctLabel(d), pubkey: d.pubkey } : { on: false, mode: 1, id: '', nym: '' };
        },

        async _duressOpens(id, pin) {
            const N = A();
            const v = await N.stashKeys(id, VAULT_NAMES);
            if (!v || v.nym_vault_enabled !== '1' || !v.nym_vault_salt || !v.nym_vault_check) return null;
            if (this._vaultIsWebAuthn(v.nym_vault_method)) return null;
            try {
                const key = await this._deriveKeyFromPassword(String(pin), this._vb64d(v.nym_vault_salt));
                return (await this._vaultDecWith(key, v.nym_vault_check)) === 'nymchat-vault-ok' ? key : null;
            } catch (_) { return null; }
        },

        async _duressFind(pin) {
            const N = A();
            if (!N || typeof N.read !== 'function' || !pin) return null;
            const idx = N.read();
            const cur = N.activeOf(idx);
            const others = cur && cur.decoy ? N.realsOf(idx) : N.decoysOf(idx);
            if (!cur || !others.length) return null;
            const home = cur.decoy ? cur.returnTo : '';
            others.sort((x, y) => (y.id === home) - (x.id === home));
            const keys = await Promise.all(others.map((a) => this._duressOpens(a.id, pin)));
            const at = keys.findIndex(Boolean);
            return at < 0 ? null : { idx, cur, target: others[at], key: keys[at] };
        },

        async duressMatches(pin) {
            if (this.duressCovered()) return false;
            return !!(await this._duressFind(pin));
        },

        async duressTry(pin) {
            const N = A();
            const hit = await this._duressFind(pin);
            if (!hit) return false;
            const { idx, cur, target, key } = hit;
            const erase = !cur.decoy && target.decoy === N.DECOY_ERASE;
            const r = N.plan(idx, erase ? { type: 'decoyErase', id: target.id } : { type: 'switch', id: target.id, unread: cur.unread });
            if (!r.ok) return false;
            if (!cur.decoy) await N.carryPut(PASS_ID, { id: target.id, key, at: Date.now() });
            for (const w of (this._acctWatchers || new Map()).values()) { try { w.stop(); } catch (_) { } }
            let res = null;
            try { res = await N.apply(r, idx, { before: () => N.freeze() }); } catch (_) { res = null; }
            if (!res || !res.ok) {
                N.thaw();
                await N.carryDel(PASS_ID);
                return false;
            }
            if (erase) {
                for (const name of res.dbs || []) { try { indexedDB.deleteDatabase(name); } catch (_) { } }
                try { await caches.delete('nym-media-v1'); } catch (_) { }
                try { this._meshForgetStores?.(); } catch (_) { }
            }
            try { if (typeof this._resetAppBadge === 'function') this._resetAppBadge(); } catch (_) { }
            try { if (typeof this._notifCloseShown === 'function') await Promise.race([this._notifCloseShown(), new Promise((r2) => setTimeout(r2, 800))]); } catch (_) { }
            try { sessionStorage.clear(); } catch (_) { }
            try { history.replaceState(null, '', location.pathname); } catch (_) { }
            location.reload();
            return true;
        },

        async _duressTakePass() {
            const N = A();
            if (!N || typeof N.carryTake !== 'function') return null;
            let pass = null;
            try { pass = await N.carryTake(PASS_ID); } catch (_) { pass = null; }
            if (!pass || pass.id !== N.pageId || !pass.key || Math.abs(Date.now() - Number(pass.at)) > PASS_MS) return null;
            return pass.key;
        },

        async duressSetUp(o) {
            const N = A();
            const pin = String((o && o.pin) || '');
            const mode = o && o.erase ? N.DECOY_ERASE : N.DECOY_HIDE;
            if (this.duressCovered()) {
                try { localStorage.setItem(SHOWN_KEY, String(mode)); } catch (_) { }
                return true;
            }
            if (!this.duressReady()) throw this._vaultErr('Turn on identity encryption with a password or PIN first.');
            if (pin.length < PIN_MIN) throw this._vaultErr('Use at least 4 characters.');
            const idx = N.read();
            const taken = await Promise.all([this._verifyPassword(pin)].concat(N.realsOf(idx).filter((a) => a.id !== N.pageId).map((a) => this._duressOpens(a.id, pin))));
            if (taken.some(Boolean)) throw this._vaultErr('Choose a PIN that is different from your real one.');
            const T = window.NostrTools;
            const sk = T.generateSecretKey();
            const pubkey = T.getPublicKey(sk);
            const nsec = T.nip19.nsecEncode(sk);
            if (typeof sk.fill === 'function') sk.fill(0);
            const base = String((o && o.nym) || '').trim().replace(/#[0-9a-f]{4}$/i, '').slice(0, 20) || 'nym';
            const nym = base + '#' + pubkey.slice(-4);
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const key = await this._deriveKeyFromPassword(pin, salt);
            const data = {
                nym_nostr_login_method: 'nsec',
                nym_nostr_login_pubkey: pubkey,
                nym_nostr_login_npub: T.nip19.npubEncode(pubkey),
                nym_nostr_login_nsec: await this._vaultEncWith(key, nsec),
                nym_nostr_login_profile: JSON.stringify({ name: nym, avatar: null }),
                nym_vault_enabled: '1',
                nym_vault_method: 'password',
                nym_vault_salt: this._vb64(salt),
                nym_vault_check: await this._vaultEncWith(key, 'nymchat-vault-ok'),
                nym_encrypt_at_rest_pref: '1',
                nym_tutorial_seen: 'true',
                nym_pq_notice_quiet: '1',
                nym_botpm_welcomed: 'true',
                [window.NymDecoyChats.KEY]: '{}',
            };
            data['nym_nickname_' + pubkey] = nym;
            for (const k of LOOK_KEYS) {
                try { const v = localStorage.getItem(k); if (v != null) data[k] = v; } catch (_) { }
            }
            const r = N.plan(idx, { type: 'decoy', id: N.randomId(), now: Date.now(), pubkey, method: 'nsec', nym, mode });
            if (!r.ok) throw this._vaultErr(r.error === 'cap' ? 'Remove an identity first to make room for the decoy.' : 'The duress PIN could not be saved. Try again.');
            const res = await N.addDecoy(r, data);
            if (!res || !res.ok) throw this._vaultErr('The duress PIN could not be saved. Try again.');
            this._acctRenderButton?.();
            return true;
        },

        async duressSetMode(erase) {
            const N = A();
            const mode = erase ? N.DECOY_ERASE : N.DECOY_HIDE;
            if (this.duressCovered()) {
                try { localStorage.setItem(SHOWN_KEY, String(mode)); } catch (_) { }
                return true;
            }
            const r = N.plan(N.read(), { type: 'decoyMode', mode });
            return !!r.ok && !!(await N.apply(r, N.read()))?.ok;
        },

        async duressTurnOff() {
            const N = A();
            if (this.duressCovered()) {
                try { localStorage.removeItem(SHOWN_KEY); } catch (_) { }
                return true;
            }
            const r = N.plan(N.read(), { type: 'decoyOff' });
            if (!r.ok) return true;
            return !!(await this._acctGo(r));
        },

        async duressTidy() {
            const N = A();
            if (!N || typeof N.read !== 'function' || N.frozen || this.duressCovered()) return;
            const idx = N.read();
            if (!N.decoysOf(idx).length || !N.pageId) return;
            if (this.duressReady()) return;
            for (const a of N.realsOf(idx)) {
                if (a.id === N.pageId) continue;
                const v = await N.stashKeys(a.id, VAULT_NAMES);
                if (!v) return;
                if (v.nym_vault_enabled === '1' && !this._vaultIsWebAuthn(v.nym_vault_method)) return;
            }
            await this.duressTurnOff();
        },

        async duressChats() {
            const D = window.NymDecoyChats;
            if (!D || !this.pubkey || !this._pmCacheHydrated || this._pmCacheOff() || this._duressChatsRun === this.pubkey) return;
            this._duressChatsRun = this.pubkey;
            let state = null;
            try { state = JSON.parse(localStorage.getItem(D.KEY) || 'null'); } catch (_) { state = null; }
            const covered = this.duressCovered();
            if (!state && !covered) return;
            this._loadGroupConversations();
            if (!state) {
                const bot = this.verifiedBot && this.getPMConversationKey(this.verifiedBot.pubkey);
                if (this.groupConversations.size || [...this.pmMessages.keys()].some((k) => k !== bot)) return;
                state = {};
            }
            const now = Date.now();
            const save = (st) => { if (covered) localStorage.setItem(D.KEY, JSON.stringify(st)); else localStorage.removeItem(D.KEY); };
            const someone = () => {
                const pubkey = window.NostrTools.getPublicKey(window.NostrTools.generateSecretKey());
                const nym = String(this.generateRandomNym()).replace(/#[0-9a-f]{4}$/i, '') + '#' + pubkey.slice(-4);
                this.users.set(pubkey, { nym, pubkey, lastSeen: 0, status: 'offline', channels: new Set() });
                if (typeof this.persistProfile === 'function') this.persistProfile(pubkey);
                return { pubkey, nym };
            };
            const me = { pubkey: this.pubkey, nym: this.nym };
            const say = (key, lines, from, extra) => {
                const list = (this.pmMessages.get(key) || []).slice();
                for (const l of lines) {
                    const p = l.who ? from(l.who) : me;
                    const id = this._generateSharedEventId();
                    list.push(Object.assign({
                        id, nymMessageId: id, author: p.nym, pubkey: p.pubkey, content: this.uiText(l.text),
                        created_at: Math.floor(l.at / 1000), _ms: l.at, _seq: ++this._msgSeq, timestamp: new Date(l.at),
                        isOwn: p === me, isPM: true, conversationKey: key, eventKind: 1059, isHistorical: true, senderVerified: true
                    }, extra, p === me ? { deliveryStatus: extra.isGroup ? 'sent' : 'read' } : {}));
                }
                list.sort((a, b) => this._compareMessages(a, b));
                this.pmMessages.set(key, list);
                this.channelLastRead.set(key, list[list.length - 1].created_at);
                this.persistPMMessages(key);
            };
            const chat = (p, lines) => {
                say(this.getPMConversationKey(p.pubkey), lines, () => p, { conversationPubkey: p.pubkey });
                const last = lines[lines.length - 1].at;
                this.addPMConversation(p.nym, p.pubkey, last);
                this.movePMToTop(p.pubkey, last);
            };
            const roll = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
            if (!state.v) {
                const plan = D.first(now, roll);
                for (const c of plan.people) chat(someone(), c.lines);
                for (const r of plan.rooms) {
                    const others = Array.from({ length: r.others }, someone);
                    const nonce = this._generateSharedEventId();
                    const id = this._groupGenesisId(others[0].pubkey, nonce);
                    const last = r.lines[r.lines.length - 1].at;
                    this.addGroupConversation(id, this.uiText(r.name), others.map((p) => p.pubkey).concat(me.pubkey), last,
                        { createdBy: others[0].pubkey, genesisOwner: others[0].pubkey, genesisNonce: nonce, memberAt: Math.floor(r.lines[0].at / 1000) });
                    say(this.getGroupConversationKey(id), r.lines, (n) => others[n - 1], { isGroup: true, groupId: id, conversationPubkey: null });
                }
                this._saveGroupConversations();
                save(plan.state);
            } else {
                const known = [];
                for (const list of this.pmMessages.values()) {
                    const m = Array.isArray(list) && list.find((x) => x && !x.isGroup && x.conversationPubkey && x.pubkey === x.conversationPubkey);
                    if (m) known.push({ pubkey: m.pubkey, nym: m.author });
                }
                const more = D.next(state, now, roll, known.length);
                if (!more) return;
                if (more.lines.length) chat(known[more.to], more.lines);
                save(more.state);
            }
            this._persistUnreadCounts(true);
            this.recomputeAllUnreadCounts();
        },

        async duressOpenNames() {
            const N = A();
            if (!N || this.duressCovered()) return [];
            const out = [];
            for (const a of N.realsOf(N.read())) {
                if (a.id === N.pageId) continue;
                const v = await N.stashKeys(a.id, VAULT_NAMES);
                if (v && !(v.nym_vault_enabled === '1' && !this._vaultIsWebAuthn(v.nym_vault_method))) out.push(this._acctLabel(a));
            }
            return out;
        },

        async openDuressSettings(opts) {
            const o = this._vaultOverlay();
            o.box.parentNode.setAttribute('data-sheet', '');
            o.box.parentNode.id = 'duressModal';
            const t = (s, v) => this._vt(s, v);
            const make = (tag, cls, text) => {
                const el = document.createElement(tag);
                if (cls) el.className = cls;
                if (text != null) el.textContent = text;
                return el;
            };
            const paint = (parts, buttons) => {
                o.box.textContent = '';
                o.box.appendChild(make('div', 'modal-header', t('Duress PIN')));
                const body = make('div', 'modal-body');
                parts.forEach((p) => body.appendChild(p));
                const status = make('p', 'form-hint nm-vault-status');
                status.id = 'duressStatus';
                status.setAttribute('role', 'status');
                body.appendChild(status);
                o.box.appendChild(body);
                const bar = make('div', 'modal-actions nm-vault-manage-actions');
                for (const b of buttons) {
                    const el = make('button', b.cls || 'icon-btn', b.text);
                    el.type = 'button';
                    el.id = b.id;
                    if (b.close) el.setAttribute('data-sheet-close', '');
                    el.onclick = b.run;
                    bar.appendChild(el);
                }
                o.box.appendChild(bar);
                return { status: (m) => { status.textContent = m ? t(m) : ''; }, lock: (on) => { o.box.querySelectorAll('button, input, select').forEach((el) => { el.disabled = on; }); } };
            };
            const text = (s, v) => make('p', 'form-hint nm-vault-text', t(s, v));
            const field = (id, label, type) => {
                const g = make('div', 'form-group');
                const l = make('label', 'form-label', t(label));
                l.htmlFor = id;
                const i = make('input', 'form-input');
                i.id = id;
                i.type = type;
                i.autocomplete = type === 'password' ? 'new-password' : 'off';
                g.append(l, i);
                return { g, i };
            };
            const modeField = (mode) => {
                const g = make('div', 'form-group');
                const l = make('label', 'form-label', t('When the duress PIN is used'));
                l.htmlFor = 'duressMode';
                const s = make('select', 'form-select');
                s.id = 'duressMode';
                [['1', 'Hide my real identities'], ['2', 'Erase my real identities']].forEach(([v, label]) => {
                    const op = make('option', '', t(label));
                    op.value = v;
                    s.appendChild(op);
                });
                s.value = String(mode);
                const h = make('div', 'form-hint');
                const say = () => {
                    h.textContent = s.value === '2'
                        ? t('Their keys, messages and settings are deleted from this device right away. Back up your nsec first, or you lose them for good.')
                        : t('They stay encrypted on this device, out of sight. Enter your real PIN on the unlock screen to get back.');
                };
                s.addEventListener('change', say);
                say();
                g.append(l, s, h);
                return { g, s };
            };
            const close = { id: 'duressClose', text: t('Close'), close: true, run: o.close };

            const needVault = () => {
                const parts = [
                    text('A duress PIN opens a decoy identity instead of yours. Use it when someone makes you unlock Nymchat.'),
                    text('It takes two steps. First you turn on identity encryption with a PIN or password, so there is an unlock screen. Then you choose the duress PIN.')
                ];
                if (this.vaultEnabled()) parts.push(text('You unlock with a passkey or biometrics now. A duress PIN needs something to type, so you turn that off first and then choose a PIN or password.'));
                paint(parts, [Object.assign({}, close, { text: t('Cancel') }), {
                    id: 'duressVault', text: t('Next'), cls: 'send-btn', run: () => { o.close(); this.openVaultSettings({ forDuress: true }); }
                }]);
            };

            const setup = async () => {
                const nym = field('duressNym', 'Decoy nym', 'text');
                nym.i.maxLength = 20;
                nym.i.value = String(this.generateRandomNym()).replace(/#[0-9a-f]{4}$/i, '');
                const pin = field('duressPin', 'Duress PIN', 'password');
                const pin2 = field('duressPin2', 'Confirm', 'password');
                const mode = modeField(1);
                const parts = [
                    text(opts && opts.step === 2
                        ? 'Step 2 of 2: choose the duress PIN. It opens a decoy identity instead of yours. Use it when someone makes you unlock Nymchat.'
                        : 'A second PIN that opens a decoy identity instead of yours. Use it when someone makes you unlock Nymchat.'),
                    nym.g, pin.g, pin2.g, mode.g
                ];
                if (!this.duressCovered()) parts.push(text('The decoy opens with a few made-up private chats and groups, so it does not look empty.'));
                const open = await this.duressOpenNames();
                if (open.length) parts.push(text('These identities open without a PIN, so the duress PIN can\'t protect them while they are active: {names}', { names: open.join(', ') }));
                parts.push(text('This fools someone looking through your phone. It does not fool a forensic lab.'));
                let busy = false;
                const go = async () => {
                    if (busy) return;
                    if (pin.i.value.length < PIN_MIN) { ui.status('Use at least 4 characters.'); return; }
                    if (pin.i.value !== pin2.i.value) { ui.status('The two entries do not match.'); return; }
                    busy = true;
                    ui.status('');
                    ui.lock(true);
                    try {
                        await this.duressSetUp({ nym: nym.i.value, pin: pin.i.value, erase: mode.s.value === '2' });
                        manage(true);
                    } catch (e) {
                        ui.lock(false);
                        ui.status(e && e.vaultText ? e.vaultText : 'The duress PIN could not be saved. Try again.');
                    }
                    busy = false;
                };
                const ui = paint(parts, [Object.assign({}, close, { text: t('Cancel') }), { id: 'duressSave', text: t('Turn on'), cls: 'send-btn', run: go }]);
                pin2.i.onkeydown = (e) => { if (e.key === 'Enter') go(); };
            };

            const manage = (fresh) => {
                const st = this.duressState();
                const mode = modeField(st.mode);
                const parts = [];
                if (fresh) parts.push(text('The duress PIN is on.'));
                if (st.shown) parts.push(text('A second PIN that opens a decoy identity instead of yours. Use it when someone makes you unlock Nymchat.'));
                else {
                    parts.push(text('Your duress PIN opens {nym}. Your real identities don\'t show anywhere while it is open.', { nym: st.nym }));
                    parts.push(text('The chats in it are made up, and anyone who knows Nymchat well could recognise them. Open the decoy now and then and chat as it, so it looks lived in. To change its PIN, open it and use Identity Encryption. To get back, enter your real PIN on the unlock screen, or in the key field if the decoy is signed out.'));
                }
                parts.push(mode.g);
                mode.s.addEventListener('change', async () => {
                    if (!(await this.duressSetMode(mode.s.value === '2'))) ui.status('The duress PIN could not be saved. Try again.');
                });
                const buttons = [close, {
                    id: 'duressOff', text: t('Turn off'), cls: 'icon-btn acct-danger', run: async () => {
                        if (!st.shown && !(await this._vaultConfirm(t('This deletes {nym} and its messages from this device.', { nym: st.nym }), { title: t('Turn off the duress PIN?'), okLabel: t('Turn off'), danger: true }))) return;
                        await this.duressTurnOff();
                        o.close();
                    }
                }];
                if (!st.shown) buttons.push({ id: 'duressOpen', text: t('Open decoy'), cls: 'send-btn', run: () => { o.close(); this.acctSwitch(st.id); } });
                const ui = paint(parts, buttons);
            };

            if (this.duressState().on) manage(false);
            else if (this.duressReady()) await setup();
            else needVault();
        }
    });
})();
