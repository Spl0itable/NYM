(function () {
    const E = () => window.NymEcash;
    const K = () => window.NymCashuToken;
    const NAME = 'nym_ecash_';
    const ERRORS = {
        net: "Couldn't reach the mint. Check your connection and try again.",
        mint: 'The mint refused: {reason}',
        setup: 'Pick a mint first.',
        address: "That isn't a mint address. It starts with https://",
        amount: 'Enter an amount in sats.',
        full: 'The pocket holds at most {cap} sats. Cash some out first.',
        short: 'Not enough in the pocket.',
        shortNeed: 'Not enough in the pocket. This needs {need} sats with the fee.',
        have: 'This ecash is already in your pocket.',
        spent: 'Someone already claimed this ecash.',
        pending: "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
        retry: "That didn't go through. Try again.",
        recount: 'Some of this money was already spent from another copy of the pocket. The balance is right again now.',
        forged: "This ecash is fake: the mint didn't sign it.",
        'locked-token': 'This ecash is locked to one key. Open it in the wallet it was made for.',
        unit: "This ecash isn't in sats, so the pocket can't hold it. Open it in another wallet.",
        newer: "This mint uses a newer kind of ecash that Nymchat can't read yet.",
        nosats: "This mint doesn't handle sats.",
        token: "This isn't valid ecash.",
        badmint: 'The mint sent a wrong answer. Pick another mint.',
        small: 'This amount is smaller than the fee.',
        inuse: 'This mint still holds money or has something in progress.',
        words: "These 12 words aren't right. Check the spelling and the order.",
        notempty: 'Empty the pocket first. Restoring replaces it.',
        storage: "This device couldn't save the pocket. Free some space and try again.",
        locked: "The pocket can't be opened right now. Reopen Nymchat and try again.",
        address2: 'Enter a Lightning invoice or an address like name@example.com.',
        invoice: 'This invoice has expired or has no amount.',
        exact: "You're offline and don't hold the right coins for that. You can send {n} sats now."
    };
    const STATES = {
        sent: 'Not claimed yet', claimed: 'Claimed', back: 'You took it back', added: 'In your pocket',
        spent: 'Already claimed', waiting: 'Waiting for internet'
    };

    Object.assign(NYM.prototype, {
        _pocketIo(name, saveFailed) {
            const box = { tail: Promise.resolve(), seen: null, bad: false };
            const vault = () => typeof this.vaultEnabled === 'function' && this.vaultEnabled();
            const mem = () => this._vaultMem || (this._vaultMem = new Map());
            const pull = async () => {
                await box.tail;
                if (!vault() || !this._vaultKey) return;
                const raw = localStorage.getItem(name);
                if (raw === box.seen) return;
                if (raw === null) mem().delete(name);
                else mem().set(name, raw.startsWith('enc:v1:') ? await this._vaultDecrypt(raw) : raw);
                box.seen = raw;
            };
            return {
                pull,
                saved: () => box.tail,
                load: () => {
                    const raw = localStorage.getItem(name);
                    if (!vault()) return raw;
                    if (raw === null && !(this._vaultMem && this._vaultMem.has(name))) return null;
                    if (!this._vaultMem || !this._vaultMem.has(name)) return raw;
                    return this._vaultMem.get(name);
                },
                save: (json) => {
                    if (json === null) { window.nymSecretRemove(name); box.seen = null; return true; }
                    if (!vault()) {
                        try { localStorage.setItem(name, json); return true; } catch (_) { return false; }
                    }
                    if (!this._vaultKey) return false;
                    mem().set(name, json);
                    box.tail = box.tail.then(async () => {
                        let key, blob;
                        do { key = this._vaultKey; blob = await this._vaultEncWith(key, json); } while (this._vaultKey && this._vaultKey !== key);
                        localStorage.setItem(name, blob);
                        box.seen = blob;
                    }).catch(() => { box.bad = true; });
                    return true;
                },
                lock: (fn) => {
                    const run = async () => {
                        await pull();
                        try { return await fn(); } finally {
                            await box.tail;
                            if (box.bad) { box.bad = false; this._ecashSay(saveFailed); }
                        }
                    };
                    return navigator.locks && navigator.locks.request ? navigator.locks.request(name, run) : run();
                }
            };
        },

        _ecashPocket() {
            const pk = this.pubkey;
            if (!/^[0-9a-f]{64}$/.test(String(pk || '')) || !E()) return null;
            if (this._ecash && this._ecash.pk === pk) return this._ecash.pocket;
            const io = this._pocketIo(NAME + pk, ERRORS.storage);
            const pocket = new (E().EcashPocket)({
                load: io.load, save: io.save, lock: io.lock,
                fetch: async (url, opts) => { await io.saved(); return fetch(url, opts); },
                changed: () => this._ecashChanged()
            });
            this._ecash = { pk, pocket, pull: io.pull };
            return pocket;
        },

        _ecashView() {
            const p = this._ecashPocket();
            return p ? p.view() : { ready: false, balance: 0, mints: [], pending: [], sent: [], waiting: [], log: [] };
        },

        _ecashSay(text, vars, kind) {
            const line = this._vt(text, vars);
            if (typeof this.showToast === 'function') this.showToast(line, kind ? { kind } : {});
            else this.displaySystemMessage(line);
        },

        _ecashSats(n) {
            return n === 1 ? this._vt('1 sat') : this._vt('{n} sats', { n: window.NymLnInvoice ? window.NymLnInvoice.formatSats(n) : String(n) });
        },

        _ecashError(e) {
            const code = e && e.code;
            if (code === 'mint') return e.reason ? this._vt(ERRORS.mint, { reason: e.reason }) : this._vt(ERRORS.retry);
            if (code === 'full') return this._vt(ERRORS.full, { cap: window.NymLnInvoice.formatSats(e.cap) });
            if (code === 'short' && e.need) return this._vt(ERRORS.shortNeed, { need: window.NymLnInvoice.formatSats(e.need) });
            if (code === 'exact') return this._vt(ERRORS.exact, { n: window.NymLnInvoice.formatSats(e.n) });
            return this._vt((code && ERRORS[code]) || ERRORS.retry);
        },

        _ecashChanged() {
            if (this._ecashSoon) return;
            this._ecashSoon = setTimeout(() => {
                this._ecashSoon = 0;
                document.querySelectorAll('.ec-card[data-ecash]').forEach((el) => this._ecashPaint(el));
                if (this._ecashRepaint) this._ecashRepaint();
            }, 60);
        },

        async _ecashPaint(el) {
            const pocket = this._ecashPocket();
            const label = el.querySelector('.ln-card-expiry');
            const btn = el.querySelector('.ln-card-pay');
            if (!pocket || !label || !btn) return;
            let r = null;
            try { r = await pocket.look(el.getAttribute('data-ecash')); } catch (_) { }
            if (!r) return;
            const usable = r.token.unit === 'sat' && !r.token.locked && !r.token.newer;
            const done = ['claimed', 'back', 'added', 'spent'].includes(r.status);
            el.classList.toggle('expired', done);
            el.dataset.ecashStatus = r.status;
            btn.disabled = done;
            btn.textContent = this._vt(r.status === 'new' && usable ? 'Claim' : 'Open');
            if (r.status !== 'new') label.textContent = this._vt(STATES[r.status]);
            else label.innerHTML = `<bdi>${this.escapeHtml(K().mintLabel(r.token.mint).split('/')[0])}</bdi>`;
        },

        _ecashObserve() {
            const run = (root) => {
                if (!root || root.nodeType !== 1) return;
                if (root.matches('.ec-card[data-ecash]')) this._ecashPaint(root);
                const list = root.getElementsByClassName('ec-card');
                for (let i = 0; i < list.length; i++) this._ecashPaint(list[i]);
            };
            run(document.body);
            new MutationObserver((muts) => {
                for (const m of muts) for (const n of m.addedNodes) run(n);
            }).observe(document.body, { childList: true, subtree: true });
        },

        async _ecashSync(opts) {
            const pocket = this._ecashPocket();
            const v = this._ecashView();
            if (!pocket || v.locked || (!v.ready && !v.waiting.length) || this._ecashSyncing || navigator.onLine === false) return;
            this._ecashSyncing = true;
            try {
                const r = await pocket.sync(opts || { sent: true });
                if (r.got > 0) this._ecashSay('{sats} arrived in your ecash pocket.', { sats: this._ecashSats(r.got) }, 'success');
            } catch (_) { } finally { this._ecashSyncing = false; }
        },

        ecashStart() {
            if (this._ecashOn) return;
            this._ecashOn = true;
            this._ecashObserve();
            let last = 0;
            const turn = () => {
                const pocket = this._ecashPocket();
                if (!pocket || document.visibilityState !== 'visible') return;
                let busy = false;
                try { busy = pocket.busy(); } catch (_) { return; }
                const v = this._ecashView();
                if (!busy && !(v.sent.length && Date.now() - last > 5 * 60 * 1000)) return;
                last = Date.now();
                this._ecashSync();
            };
            setInterval(turn, 20 * 1000);
            window.addEventListener('online', () => setTimeout(turn, 1500));
            document.addEventListener('visibilitychange', turn);
            window.addEventListener('storage', async (e) => {
                if (!this._ecash || e.key !== NAME + this._ecash.pk) return;
                try { await this._ecash.pull(); } catch (_) { }
                this._ecashChanged();
            });
            turn();
        },

        _ecashLeaveLine() {
            const v = this._ecashView();
            const held = v.balance + v.sent.reduce((n, x) => n + x.amount, 0);
            return [
                held ? this._vt('Your ecash pocket holds {sats}. It is deleted too. Without its 12 words that money is lost.', { sats: this._ecashSats(held) }) : '',
                this._scrupleLeaveLine()
            ].filter(Boolean).join(' ');
        },

        _ecashTarget() {
            if (!this.inPMMode) return null;
            const threadRoot = typeof this._threadRootForSend === 'function' ? (this._threadRootForSend() || null) : null;
            if (this.currentGroup) {
                const g = this.groupConversations && this.groupConversations.get(this.currentGroup);
                return g ? { group: this.currentGroup, name: g.name || this._vt('Group'), threadRoot } : null;
            }
            if (!this.currentPM || (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(this.currentPM))) return null;
            const conv = this.pmConversations && this.pmConversations.get(this.currentPM);
            const nym = (typeof this.getNymFromPubkey === 'function' && this.getNymFromPubkey(this.currentPM)) || (conv && conv.nym) || this._vt('Private message');
            const base = typeof this.stripPubkeySuffix === 'function' ? this.stripPubkeySuffix(nym) : nym;
            const mesh = /^mesh:/.test(this.currentPM);
            return { pm: this.currentPM, name: base + (mesh || !window.NymSuffix ? '' : window.NymSuffix.suffixOf(this.currentPM)), threadRoot };
        },

        _ecashMeshPeer(pm) {
            const only = /^mesh:([0-9a-f]{16})$/.exec(String(pm || ''));
            if (only) return only[1];
            return !this.connected && typeof this.meshPmPeerId === 'function' ? this.meshPmPeerId(pm) : null;
        },

        ecashBlockedHere() {
            return !!this.inPMMode && !this.currentGroup && this._ecashTooLongFor(this.currentPM);
        },

        _ecashTooLongFor(pm) {
            const peer = this._ecashMeshPeer(pm);
            return !!(peer && this._mesh && !this._mesh.takesLongText(peer));
        },

        async _ecashDeliver(target, token) {
            const opts = target.threadRoot ? { threadRoot: target.threadRoot } : {};
            try {
                if (target.group) return (await this.sendGroupMessage(token, target.group, opts)) !== false;
                const peer = this._ecashMeshPeer(target.pm);
                if (peer) return (await this.sendPMOverMesh(token, target.pm, peer)) !== false;
                return (await this.sendPM(token, target.pm, opts)) !== false;
            } catch (_) { return false; }
        },

        _ecashPrivateZap(zap, sats) {
            if (!zap.messageId || (!zap.inGroup && !zap.inChat)) return;
            const key = 'c:' + window.NymCashuToken.hex(crypto.getRandomValues(new Uint8Array(32)));
            this._recordMessageZap(zap.messageId, this.pubkey, sats, key, true, true);
            const tags = [['e', zap.messageId], ['p', zap.pm], ['k', zap.inGroup ? '14' : '1059'], ['ecash', String(sats), key]];
            if (zap.inGroup) {
                const group = this.groupConversations.get(zap.inGroup);
                if (group) this._wrapPrivateZap(group.members, [['g', zap.inGroup], ...tags], zap.inGroup).catch(() => { });
            } else this._wrapPrivateZap([this.pubkey, zap.inChat], tags).catch(() => { });
        },

        handlePrivateEcashZap(rumor, sender, wrapId) {
            const tag = (name) => ((rumor && rumor.tags) || []).find((t) => Array.isArray(t) && t[0] === name && t[1]) || [];
            const [, amount, key] = tag('ecash');
            if (!amount) return false;
            const sats = Number(amount), e = tag('e')[1];
            if (!e || !Number.isSafeInteger(sats) || sats < 1 || sats > window.NymEcash.CAP || !/^c:[0-9a-f]{64}$/.test(String(key || ''))) return true;
            const own = sender === this.pubkey;
            if (!own && ((this.blockedUsers && this.blockedUsers.has(sender)) || !this._sharesPrivateChat(sender))) return true;
            const live = Date.now() - (rumor.created_at || 0) * 1000 <= 10000;
            if (this._recordMessageZap(e, sender, sats, key, live, true) && !own && tag('p')[1] === this.pubkey) {
                this._notifyZapToOurMessage(e, sats, sender, { id: wrapId || '', created_at: rumor.created_at, wrapped: true });
            }
            return true;
        },

        _ecashOpenLink(uri) {
            if (window.nymOpenExternal) return window.nymOpenExternal(uri) !== false;
            return !!window.open(uri, '_blank');
        },

        async ecashCardOpen(el) {
            const host = el.closest('[data-ecash]');
            const raw = host && host.getAttribute('data-ecash');
            const pocket = this._ecashPocket();
            if (!raw || !pocket) return;
            let r = null;
            try { r = await pocket.look(raw); } catch (e) { this._ecashSay(this._ecashError(e)); return; }
            if (!r) return;
            const usable = r.token.unit === 'sat' && !r.token.locked && !r.token.newer;
            if (r.status !== 'new' || !usable || !r.known || !el.classList.contains('ln-card-pay')) { this.openEcash({ to: 'token', raw }); return; }
            el.disabled = true;
            el.textContent = this._vt('Claiming…');
            await this._ecashClaim(raw, false);
            if (host.isConnected) this._ecashPaint(host);
        },

        async _ecashClaim(raw, trust) {
            const pocket = this._ecashPocket();
            try {
                const r = await pocket.receive(raw, { trust });
                if (r.waiting) {
                    this._ecashSay(r.checked
                        ? "{sats} kept for when you're online. The mint's signature is real, but until the mint confirms it, the sender could still spend it first."
                        : "{sats} kept for when you're online. It isn't yours until the mint confirms it.", { sats: this._ecashSats(r.amount) });
                } else this._ecashSay('{sats} added to your ecash pocket.', { sats: this._ecashSats(r.got) }, 'success');
                return { ok: true };
            } catch (e) {
                const text = this._ecashError(e);
                if (e.code !== 'unknown') this._ecashSay(text);
                return { ok: false, text, code: e.code };
            }
        },

        async _ecashInvoiceFor(address, sats) {
            const inv = await this.fetchLightningInvoice(address, sats, '', { plain: true });
            return inv.pr;
        },

        _pocketSheet() {
            const kit = {};
            const fault = (e) => kit.fault(e);
            const t = (s, v) => this._vt(s, v);
            const o = this._vaultOverlay();
            o.box.parentNode.setAttribute('data-sheet', '');
            o.box.parentNode.id = 'ecashModal';
            const open = () => o.box.isConnected;
            let repaint = null;
            const onRepaint = (fn) => { repaint = fn; };
            this._ecashRepaint = () => {
                if (!open()) { this._ecashRepaint = null; return; }
                if (repaint) repaint();
            };
            const make = (tag, cls, text) => {
                const el = document.createElement(tag);
                if (cls) el.className = cls;
                if (text != null) el.textContent = text;
                return el;
            };
            const text = (s, v) => make('p', 'form-hint nm-vault-text', t(s, v));
            const button = (b) => {
                const el = make('button', b.cls || 'icon-btn', b.text);
                el.type = 'button';
                if (b.id) el.id = b.id;
                if (b.close) el.setAttribute('data-sheet-close', '');
                if (b.off) el.disabled = true;
                el.onclick = b.run;
                return el;
            };
            const paint = (title, parts, buttons) => {
                repaint = null;
                const grab = o.box.querySelector(':scope > .sheet-grabber');
                o.box.textContent = '';
                if (grab) o.box.appendChild(grab);
                o.box.appendChild(make('div', 'modal-header', title));
                const body = make('div', 'modal-body');
                parts.filter(Boolean).forEach((p) => body.appendChild(p));
                const status = make('p', 'form-hint nm-vault-status');
                status.id = 'ecashStatus';
                status.setAttribute('role', 'status');
                body.appendChild(status);
                o.box.appendChild(body);
                const bar = make('div', 'modal-actions nm-vault-manage-actions');
                buttons.forEach((b) => bar.appendChild(button(b)));
                o.box.appendChild(bar);
                const view = {
                    body,
                    here: () => open() && body.isConnected,
                    status: (m) => { status.textContent = m || ''; },
                    lock: (on) => { o.box.querySelectorAll('button:not([data-sheet-close]), input, textarea').forEach((el) => { el.disabled = on; }); },
                    run: async (fn) => {
                        view.status('');
                        view.lock(true);
                        try { return await fn(); } catch (e) {
                            if (view.here()) { view.lock(false); view.status(fault(e)); }
                            else if (open()) this._ecashSay(fault(e));
                            return undefined;
                        }
                    }
                };
                return view;
            };
            const close = { id: 'ecashClose', text: t('Close'), close: true, run: o.close };
            const back = (run) => ({ id: 'ecashBack', text: t('Back'), run });
            const drawQr = async (box, value) => {
                try {
                    if (typeof QRCode === 'undefined') await window.loadScriptOnce(window.NYM_CDN.qrcode);
                    new QRCode(box, { text: value, width: 200, height: 200, colorDark: '#000000', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.L });
                } catch (_) { box.remove(); }
            };
            const field = (id, label, opts) => {
                const g = make('div', 'form-group');
                const l = make('label', 'form-label', label);
                l.htmlFor = id;
                const i = make(opts && opts.rows ? 'textarea' : 'input', 'form-input');
                i.id = id;
                i.autocomplete = 'off';
                i.spellcheck = false;
                Object.assign(i, opts || {});
                g.append(l, i);
                return { g, i };
            };
            const copyBtn = (id, value, label) => ({ id, text: t(label || 'Copy'), run: (e) => {
                const el = e.currentTarget;
                navigator.clipboard.writeText(value).then(() => { el.textContent = t('Copied'); }).catch(() => { });
            } });
            const enter = (i, fn) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && i.tagName !== 'TEXTAREA') { e.preventDefault(); fn(); } });
            const row = (main, sub, buttons) => {
                const r = make('div', 'ec-row');
                const words = make('div', 'ec-row-text');
                words.append(make('div', 'ec-row-main', main), make('div', 'ec-row-sub', sub));
                r.appendChild(words);
                const acts = make('div', 'ec-row-acts');
                (buttons || []).forEach((b) => acts.appendChild(button(Object.assign({ cls: 'icon-btn ec-small' }, b))));
                r.appendChild(acts);
                return r;
            };
            const list = (title, rows) => {
                if (!rows.length) return null;
                const g = make('div', 'form-group ec-list');
                g.appendChild(make('div', 'form-label', title));
                rows.forEach((r) => g.appendChild(r));
                return g;
            };
            const when = (ms) => (window.NymFormat ? window.NymFormat.formatTimestamp(Math.floor(ms / 1000), 'R') : new Date(ms).toLocaleString());
            const big = (value, sub) => {
                const b = make('div', 'ec-balance');
                b.append(make('div', 'ec-balance-n', value));
                if (sub) b.append(make('div', 'ec-balance-sub', sub));
                return b;
            };
            return Object.assign(kit, { t, o, open, make, text, button, paint, onRepaint, close, back, drawQr, field, copyBtn, enter, row, list, when, big });
        },

        openEcash(start) {
            const pocket = this._ecashPocket();
            const given = start && start.kit;
            if (!pocket || (!given && document.getElementById('ecashModal'))) return;
            const sats = (n) => this._ecashSats(n);
            const fault = (e) => (window.NymNwc && e instanceof window.NymNwc.NwcError ? this._nwcError(e) : this._ecashError(e));
            const kit = given || this._pocketSheet();
            kit.fault = fault;
            const { t, o, open, make, text, button, paint, close, drawQr, field, copyBtn, enter, row, list, when, big } = kit;
            const zap = start && start.zap;
            const target = zap || this._ecashTarget();
            const back = (run) => kit.back(run || (() => home()));
            const up = (start && start.hub) || (start && start.to === 'wallet' ? () => wallet() : null);
            const hub = () => (up ? [back(up)] : []);
            const other = () => this._scrupleView();
            const title = () => t(other().ready ? 'Bitcoin pocket' : 'Ecash pocket');
            const amountField = (id) => field(id, t('Amount in sats'), { type: 'text', inputMode: 'numeric', maxLength: 7 });
            const amountOf = (i) => {
                const n = Number(i.value.replace(/[^0-9]/g, ''));
                if (!Number.isSafeInteger(n) || n < 1) throw { code: 'amount' };
                return n;
            };
            const mintName = (url) => {
                const m = pocket.view().mints.find((x) => x.url === url) || E().SUGGESTED.find((x) => x.url === url);
                return (m && m.name) || K().mintLabel(url);
            };

            const mintPicker = (chosen) => {
                const g = make('div', 'form-group ec-mints');
                g.setAttribute('role', 'radiogroup');
                g.setAttribute('aria-label', t('Mint'));
                const own = make('input', 'form-input');
                own.id = 'ecashMintUrl';
                own.type = 'url';
                own.placeholder = 'https://';
                own.autocomplete = 'off';
                own.setAttribute('aria-label', t('Mint address'));
                const pick = (value, name, sub) => {
                    const l = make('label', 'ec-mint');
                    const i = make('input');
                    i.type = 'radio';
                    i.name = 'ecashMint';
                    i.value = value;
                    i.checked = value === chosen;
                    i.addEventListener('change', () => own.classList.toggle('nm-hidden', g.querySelector('input[name="ecashMint"]:checked').value !== 'own'));
                    const w = make('span', 'ec-row-text');
                    w.append(make('span', 'ec-row-main', name), make('span', 'ec-row-sub', sub));
                    l.append(i, w);
                    return l;
                };
                E().SUGGESTED.forEach((m) => g.appendChild(pick(m.url, m.name, K().mintLabel(m.url))));
                g.append(pick('own', t('Another mint'), t('Type its address')), own);
                own.classList.toggle('nm-hidden', chosen !== 'own');
                return { g, value: () => { const c = g.querySelector('input[name="ecashMint"]:checked'); return c && c.value !== 'own' ? c.value : own.value; } };
            };

            const setup = (note) => {
                const m = mintPicker(E().SUGGESTED[0].url);
                const ui = paint(title(), [
                    note ? make('p', 'nm-vault-text ec-note', note) : null,
                    text('A small pocket of digital cash for sending sats in private chats, even over the mesh without internet.'),
                    text('Ecash is issued by a mint. The mint holds the real bitcoin and you hold its coins, so only keep what you would carry in cash. If the mint shuts down, the money is gone. Nymchat does not run any mint and cannot get money back.'),
                    make('div', 'form-label', t('Choose who holds your money')), m.g,
                    text('The pocket stays on this device and holds up to {cap} sats.', { cap: window.NymLnInvoice.formatSats(E().CAP) })
                ], [
                    start && start.pick ? back(start.pick) : up ? back(up) : Object.assign({}, close, { text: t('Cancel') }),
                    { id: 'ecashRestoreGo', text: t('Restore'), run: () => restore(() => setup(note)) },
                    { id: 'ecashStart', text: t('Start'), cls: 'send-btn', run: () => ui.run(async () => {
                        await pocket.addMint(m.value());
                        try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) { }
                        if (open()) home(note);
                    }) }
                ]);
            };

            const openInvoice = (p) => topUpWait({ id: p.id, pr: p.pr, amount: p.amount });

            const home = (note) => {
                const v = pocket.view();
                if (v.locked) { paint(title(), [text(ERRORS.locked)], [...hub(), close]); return; }
                if (!v.ready) { setup(note); return; }
                const held = v.mints.filter((m) => m.balance > 0);
                const grid = make('div', 'ec-grid');
                [
                    { id: 'ecashSend', text: t('Send'), run: () => send(), off: !v.balance },
                    { id: 'ecashReceive', text: t('Receive'), run: () => receive() },
                    { id: 'ecashTopUp', text: t('Top up'), run: () => topUp() },
                    { id: 'ecashCashOut', text: t('Cash out'), run: () => cashOut(), off: !v.balance }
                ].forEach((b) => grid.appendChild(button(Object.assign({ cls: 'icon-btn' }, b))));
                const nudge = v.balance && !v.backedUp ? make('div', 'ec-nudge') : null;
                if (nudge) nudge.append(make('span', '', t('If this device is lost, only 12 words can bring this money back.')), button({ id: 'ecashBackUp', cls: 'icon-btn ec-small', text: t('Write them down'), run: () => words() }));
                const doing = v.pending.map((p) => (p.kind === 'mint'
                    ? row(t('Top up {sats}', { sats: sats(p.amount) }), t('Waiting for your payment'), [{ text: t('Show'), run: () => openInvoice(p) }, { text: t('Cancel'), run: (e) => { e.currentTarget.disabled = true; pocket.cancelTopUp(p.id).catch(() => { }); } }])
                    : row(p.kind === 'melt' ? t('Paying {sats}', { sats: sats(p.amount) }) : t('Exchanging {sats}', { sats: sats(p.amount) }), t('Waiting for the mint'))))
                    .concat(v.waiting.map((w) => row(t('Receiving {sats}', { sats: sats(w.amount) }), t(w.checked ? 'Not confirmed yet, signature checked' : 'Not confirmed yet'), w.busy ? [] : [{ text: t('Remove'), run: async () => {
                        if (await this._vaultConfirm(t("Remove this ecash? If nobody claimed it yet, you lose it."), { title: t('Remove ecash'), okLabel: t('Remove'), danger: true })) pocket.forget(w.id).catch(() => { });
                    } }])));
                const sent = v.sent.map((x) => row(sats(x.amount), t('Sent {time}', { time: when(x.at) }), [
                    copyBtn('', x.token),
                    { text: t('Take back'), run: async (e) => { e.currentTarget.disabled = true; await takeBack(x.id); } }
                ]));
                const names = { top: 'Topped up', in: 'Received', out: 'Sent', back: 'Taken back', late: 'Too late, already claimed', pay: 'Paid', found: 'Restored' };
                const log = v.log.slice(0, 8).map((l) => row(
                    t(names[l.k] || 'Received') + (l.k === 'pay' && l.to ? ' · ' + l.to : ''), when(l.at) + (l.fee ? ' · ' + t('fee {sats}', { sats: sats(l.fee) }) : ''),
                    []).appendChild(make('span', 'ec-row-n', (l.k === 'out' || l.k === 'pay' ? '−' : l.k === 'late' ? '' : '+') + sats(l.amount))).parentNode);
                const links = make('div', 'ec-links');
                links.append(button({ id: 'ecashMints', cls: 'ec-link', text: t('Mints'), run: () => mints() }), button({ id: 'ecashWords', cls: 'ec-link', text: t('12 words'), run: () => words() }), button({ id: 'ecashRestore', cls: 'ec-link', text: t('Restore'), run: () => restore() }));
                if (this._scruplePocket()) links.append(button({ id: 'ecashOther', cls: 'ec-link', text: t('Scruple pocket'), run: () => this.openScruple({ kit, hub: up }) }));
                const scroll = o.box.querySelector('.modal-body') ? o.box.querySelector('.modal-body').scrollTop : 0;
                const ui = paint(title(), [
                    big(sats(v.balance), held.length > 1 ? t('Held by {n} mints', { n: held.length }) : t('Held by {mint}', { mint: mintName(held.length ? held[0].url : v.main) })),
                    grid, nudge, list(t('In progress'), doing), list(t('Sent, not claimed yet'), sent), list(t('Activity'), log), links
                ], [...hub(), close]);
                ui.body.scrollTop = scroll;
                if (note) ui.status(note);
                kit.onRepaint(() => {
                    const id = o.box.contains(document.activeElement) ? document.activeElement.id : '';
                    home();
                    const again = id && document.getElementById(id);
                    if (again) again.focus();
                });
                return ui;
            };

            const takeBack = async (id) => {
                try {
                    const r = await pocket.takeBack(id);
                    this._ecashSay(r.waiting ? "You're offline. Nymchat takes it back when you're online, unless someone claims it first." : 'You took back {sats}.', { sats: sats(r.got || 0) }, r.waiting ? '' : 'success');
                } catch (e) {
                    this._ecashSay(this._ecashError(e));
                }
                if (open()) home();
            };

            const canSendNow = (n) => {
                if (navigator.onLine !== false || pocket.canSendOffline(n)) return;
                let best = 0;
                for (const m of Object.values(pocket._peek().mints)) {
                    let left = n, used = 0;
                    for (const p of [...m.notes].sort((a, b) => b.a - a.a)) if (p.a <= left && used < 16) { left -= p.a; used++; }
                    best = Math.max(best, n - left);
                }
                throw { code: best ? 'exact' : 'net', n: best };
            };

            const send = () => {
                const v = pocket.view();
                const a = amountField('ecashAmount');
                const n = field('ecashNote', t('Note (optional)'), { type: 'text', maxLength: K().NOTE_MAX });
                if (zap) {
                    a.i.value = start.amount ? String(start.amount) : '';
                    n.i.value = start.note || '';
                }
                const quick = zap ? make('div', 'ec-quick') : null;
                if (quick) [21, 100, 500, 1000].filter((x) => x <= v.balance).forEach((x) => quick.appendChild(button({ cls: 'icon-btn ec-small', text: window.NymLnInvoice.formatSats(x), run: () => { a.i.value = String(x); a.i.focus(); } })));
                const go = () => ui.run(async () => {
                    const amount = amountOf(a.i);
                    if (amount > v.balance) throw { code: 'short' };
                    canSendNow(amount);
                    let r;
                    try { r = await pocket.send(amount, n.i.value.trim() || (zap ? t(zap.messageId ? 'Zap for your message' : 'Zap for you') : '')); } catch (e) {
                        if (e.code === 'net' && pocket.view().pending.some((o) => o.kind === 'swap')) throw { code: 'pending' };
                        throw e;
                    }
                    if (target && await this._ecashDeliver(target, r.token)) {
                        o.close();
                        if (zap) {
                            this._ecashPrivateZap(zap, amount);
                            this._ecashSay('You zapped {name} {sats}.', { name: zap.name, sats: sats(amount) }, 'success');
                            window.nymHaptic && window.nymHaptic('medium');
                        }
                        return;
                    }
                    if (open()) made(r, target ? "The message didn't go out. Your money is safe: copy the ecash and send it another way, or take it back." : '');
                });
                enter(a.i, go);
                enter(n.i, go);
                const ui = paint(t(zap ? 'Zap with ecash' : 'Send ecash'), [
                    big(sats(v.balance), t('In your pocket')), target ? text('To {name}', { name: target.name }) : null, a.g, quick, n.g,
                    zap ? text(this._zapSeenLine(zap)) : null,
                    target && target.group ? text('In a group, the first person to claim it gets it.') : null,
                    target ? null : text('You get a line of text to copy. Whoever claims it first has the money.')
                ], [start && start.to === 'send' ? Object.assign({}, close, { text: t('Cancel') }) : back(), { id: 'ecashSendGo', text: t(zap ? 'Zap' : target ? 'Send' : 'Make ecash'), cls: 'send-btn', run: go }]);
                a.i.focus();
            };

            const made = (r, note) => {
                const box = make('textarea', 'form-input ec-token');
                box.readOnly = true;
                box.rows = 4;
                box.value = r.token;
                box.setAttribute('aria-label', t('Ecash'));
                box.onclick = () => box.select();
                paint(t('Ecash'), [big(sats(r.amount), mintName(r.mint)), note ? text(note) : null, box], [back(), Object.assign(copyBtn('ecashCopy', r.token), { cls: 'send-btn' })]);
            };

            const receive = () => {
                const f = field('ecashPaste', t('Paste ecash here'), { rows: 4, placeholder: 'cashuB…' });
                paint(t('Receive ecash'), [f.g, text('Ecash someone sends you in a chat has its own Claim button. Paste here when it came from somewhere else.')], [
                    back(),
                    { id: 'ecashReceiveGo', text: t('Next'), cls: 'send-btn', run: async () => {
                        const raw = f.i.value.trim();
                        if (!K().decode(raw)) { o.box.querySelector('#ecashStatus').textContent = t(ERRORS.token); return; }
                        await token(raw, true);
                    } }
                ]);
                f.i.focus();
            };

            const token = async (raw, inside) => {
                let r = null;
                try { r = await pocket.look(raw); } catch (e) { paint(t('Ecash'), [make('p', 'form-hint nm-vault-text', this._ecashError(e))], [close]); return; }
                const tk = r.token;
                const usable = tk.unit === 'sat' && !tk.locked && !tk.newer;
                const n = window.NymLnInvoice.formatSats(tk.amount);
                const leave = inside ? back() : close;
                const others = [copyBtn('ecashCopy', tk.token), { id: 'ecashWallet', text: t('Open in wallet'), run: () => { if (!this._ecashOpenLink('cashu:' + tk.token)) this._ecashSay('No wallet found for ecash. Copy it and paste it into one.'); } }];
                const parts = [big(tk.unit === 'sat' ? sats(tk.amount) : n + ' ' + tk.unit, K().mintLabel(tk.mint)), tk.note ? make('p', 'nm-vault-text ec-note', tk.note) : null];
                if (r.status !== 'new') {
                    const mine = r.status === 'sent' ? pocket.view().sent.find((x) => x.id === r.key) : null;
                    parts.push(text(STATES[r.status]));
                    paint(t('Ecash'), parts, mine ? [leave, copyBtn('ecashCopy', tk.token), { id: 'ecashTakeBack', text: t('Take back'), cls: 'send-btn', run: async (e) => { e.currentTarget.disabled = true; await takeBack(mine.id); } }] : [leave]);
                    return;
                }
                if (!usable) {
                    parts.push(text(tk.unit !== 'sat' ? ERRORS.unit : tk.locked ? ERRORS['locked-token'] : ERRORS.newer));
                    paint(t('Ecash'), parts, [leave, ...others]);
                    return;
                }
                if (!r.known) {
                    parts.push(text('This money is held by {mint}. Nymchat has not checked this mint. If it shuts down or refuses to pay, the money is gone.', { mint: K().mintLabel(tk.mint) }));
                    if (!pocket.view().ready) parts.push(text('Claiming it opens an ecash pocket on this device. You can cash it out to any Lightning wallet.'));
                }
                const ui = paint(t('Claim ecash?'), parts, [leave, ...others, { id: 'ecashClaim', text: t('Claim'), cls: 'send-btn', run: async () => {
                    ui.lock(true);
                    const done = await this._ecashClaim(tk.token, true);
                    if (!open()) return;
                    if (done.ok) { if (inside) home(); else o.close(); } else { ui.lock(false); ui.status(done.text); }
                } }]);
            };

            const topUp = () => {
                const v = pocket.view();
                const a = amountField('ecashAmount');
                const quick = make('div', 'ec-quick');
                [500, 1000, 5000, 10000].forEach((n) => quick.appendChild(button({ cls: 'icon-btn ec-small', text: window.NymLnInvoice.formatSats(n), run: () => { a.i.value = String(n); a.i.focus(); } })));
                const go = () => ui.run(async () => {
                    const r = await pocket.topUp(amountOf(a.i));
                    if (open()) topUpWait(r);
                });
                enter(a.i, go);
                const ui = paint(t('Top up'), [text('You pay a Lightning invoice from any wallet, and {mint} gives you ecash for it.', { mint: mintName(v.main) }), a.g, quick], [back(), { id: 'ecashTopUpGo', text: t('Next'), cls: 'send-btn', run: go }]);
                a.i.focus();
            };

            const linkedPay = (ui, w, pr, after) => ui.run(async () => {
                ui.status(t('Paying…'));
                const r = await w.client.pay(pr);
                if (!open()) return;
                if (r.paid) after(r);
                else ui.status(t("Your wallet hasn't confirmed yet. The payment may still go through, so check your wallet before you pay again."));
            });

            const topUpWait = async (r) => {
                const w = await this._nwcWallet();
                if (!open()) return;
                const qr = make('div', 'ec-qr');
                const code = make('div', 'zap-invoice', r.pr);
                const copy = copyBtn('ecashCopy', r.pr, 'Copy invoice');
                const byHand = w ? button({ id: 'ecashByHand', cls: 'ec-link zap-link-btn', text: t('Pay with another wallet'), run: () => {
                    [qr, code, document.getElementById('ecashCopy')].forEach((el) => el.classList.remove('nm-hidden'));
                    byHand.remove();
                } }) : null;
                if (w) {
                    copy.cls = 'icon-btn nm-hidden';
                    [qr, code].forEach((el) => el.classList.add('nm-hidden'));
                }
                const ui = paint(t('Top up'), [big(sats(r.amount), t(w ? 'To your ecash pocket' : 'Pay this invoice from your wallet')), byHand, qr, code], [
                    back(), copy,
                    w ? { id: 'ecashLinkedPay', text: t('Pay with {wallet}', { wallet: this._nwcName(w) }), cls: 'send-btn', run: () => linkedPay(ui, w, r.pr, () => { ui.status(t('Paid. Waiting for confirmation…')); }) } :
                    { id: 'ecashWallet', text: t('Open wallet'), cls: 'send-btn', run: () => { if (!this._ecashOpenLink('lightning:' + r.pr)) this._ecashSay('No Lightning wallet found to open the invoice. Copy it manually to pay.'); } }
                ]);
                drawQr(qr, r.pr);
                (async () => {
                    while (ui.here()) {
                        await new Promise((next) => setTimeout(next, 3000));
                        if (!ui.here()) return;
                        let s = null;
                        try { s = await pocket.checkTopUp(r.id); } catch (_) { }
                        if (!ui.here() || !s || !s.paid) continue;
                        this._ecashSay('{sats} added to your ecash pocket.', { sats: sats(r.amount) }, 'success');
                        home();
                        return;
                    }
                })();
            };

            const cashOut = async () => {
                const v = pocket.view();
                const w = await this._nwcWallet();
                if (!open()) return;
                let mine = !!w;
                const to = field('ecashTo', t('Lightning invoice or address'), { type: 'text', value: this.lightningAddress || '' });
                const a = amountField('ecashAmount');
                const isAddress = () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.i.value.trim());
                const sync = () => { a.g.classList.toggle('nm-hidden', !mine && !isAddress()); to.g.classList.toggle('nm-hidden', mine); };
                const invoiceFor = (n) => (mine ? w.client.invoice(n, t('From my ecash pocket')) : this._ecashInvoiceFor(to.i.value.trim(), n));
                const swap = w ? button({ id: 'ecashOtherWay', cls: 'ec-link', text: t('Send it somewhere else'), run: () => { mine = !mine; swap.textContent = t(mine ? 'Send it somewhere else' : 'Send it to {wallet}', { wallet: this._nwcName(w) }); where.classList.toggle('nm-hidden', !mine); sync(); } }) : null;
                const where = w ? text('To {name}', { name: this._nwcName(w) }) : null;
                to.i.addEventListener('input', sync);
                const all = button({ id: 'ecashAll', cls: 'icon-btn ec-small', text: t('Everything'), run: () => ui.run(async () => {
                    const best = v.mints.reduce((x, m) => (m.balance > x.balance ? m : x));
                    const addr = mine ? this._nwcName(w) : to.i.value.trim();
                    let n = best.balance;
                    for (let i = 0; i < 5 && n > 0; i++) {
                        try {
                            const q = await pocket.quote(await invoiceFor(n), best.url);
                            if (open()) review(q, addr);
                            return;
                        } catch (e) {
                            if (e.code !== 'short') throw e;
                            n -= Math.max(1, (e.need || n) - best.balance);
                        }
                    }
                    throw { code: 'small' };
                }) });
                a.g.appendChild(all);
                const go = () => ui.run(async () => {
                    const s = to.i.value.trim();
                    let pr = '';
                    if (mine || isAddress()) {
                        const n = amountOf(a.i);
                        if (n > v.balance) throw { code: 'short' };
                        try { pr = await invoiceFor(n); } catch (e) { ui.lock(false); ui.status(mine ? fault(e) : e.message); return; }
                    } else {
                        const inv = window.NymLnInvoice.decode(s.replace(/^lightning:/i, ''));
                        if (!inv) throw { code: 'address2' };
                        if (inv.sats == null || window.NymLnInvoice.expired(inv.expiresAt)) throw { code: 'invoice' };
                        pr = inv.pr;
                    }
                    const q = await pocket.quote(pr);
                    if (open()) review(q, mine ? this._nwcName(w) : isAddress() ? s : '');
                });
                enter(to.i, go);
                enter(a.i, go);
                const ui = paint(t('Cash out'), [big(sats(v.balance), t('In your pocket')), where, to.g, a.g, swap], [back(), { id: 'ecashCashOutGo', text: t('Next'), cls: 'send-btn', run: go }]);
                sync();
            };

            const review = (q, to) => {
                const inv = window.NymLnInvoice.decode(q.pr);
                const ui = paint(t('Pay from pocket'), [
                    big(sats(q.amount), to || (inv && inv.note) || t('Lightning invoice')),
                    text('Fee: up to {sats}. What the payment does not use comes back to your pocket.', { sats: sats(q.reserve + q.inFee) })
                ], [start && start.to === 'pay' ? Object.assign({}, close, { text: t('Cancel') }) : back(), { id: 'ecashPay', text: t('Pay'), cls: 'send-btn', run: () => ui.run(async () => {
                    ui.status(t('Paying…'));
                    const r = await pocket.pay(Object.assign({ to }, q));
                    if (r.failed) throw { code: 'retry' };
                    this._ecashSay(r.paid ? 'Paid {sats} from your ecash pocket.' : 'The payment is on its way. The pocket shows when it arrives.', { sats: sats(q.amount) }, r.paid ? 'success' : '');
                    if (open()) { if (start && start.to === 'pay') o.close(); else home(); }
                    if (r.paid && start && start.to === 'pay' && this.currentZapInvoice && this.currentZapInvoice.pr === q.pr) this._invoicePaid(q.pr);
                }) }]);
            };

            const payInvoice = async (pr) => {
                const ui = paint(t('Pay from pocket'), [text('Asking the mint…')], [close]);
                try { const q = await pocket.quote(pr); if (open()) review(q, ''); } catch (e) { if (open()) ui.status(this._ecashError(e)); }
            };

            const mints = () => {
                const v = pocket.view();
                const rows = v.mints.map((m) => row(m.name, [K().mintLabel(m.url), sats(m.balance), m.main ? t('Used for top-ups') : ''].filter(Boolean).join(' · '), m.main ? [] : [
                    { text: t('Use'), run: async () => { await pocket.setMain(m.url); mints(); } },
                    { text: t('Remove'), run: () => ui.run(async () => { await pocket.removeMint(m.url); mints(); }) }
                ]));
                const f = field('ecashMintUrl', t('Add a mint'), { type: 'url', placeholder: 'https://' });
                const go = () => ui.run(async () => { await pocket.addMint(f.i.value, { main: false }); if (open()) mints(); });
                enter(f.i, go);
                const ui = paint(t('Mints'), [text('Each mint holds the money for its own coins. A mint can see your internet address and the amounts, but not who you send to. Use Tor or a VPN to hide your address.'), ...rows, f.g], [back(), { id: 'ecashMintAdd', text: t('Add'), cls: 'send-btn', run: go }]);
            };

            const words = () => {
                const ol = make('ol', 'ec-words');
                ol.setAttribute('data-no-i18n', '');
                pocket.words().split(' ').forEach((w) => ol.appendChild(make('li', '', w)));
                const urls = pocket.view().mints.map((m) => m.url).join('\n');
                const at = make('p', 'form-hint nm-vault-text ec-urls', urls);
                paint(t('Your 12 words'), [
                    text('Write these on paper, in this order. Anyone who sees them can take the money.'), ol,
                    text('Write down the mint address too. You need both to get the money back.'), at
                ], [back(), { id: 'ecashWordsDone', text: t('I wrote them down'), cls: 'send-btn', run: async () => { await pocket.markBackedUp(); if (open()) home(); } }]);
            };

            const restore = (from) => {
                const f = field('ecashPhrase', t('Your 12 words'), { rows: 3 });
                const m = field('ecashMintUrl', t('Mint address'), { type: 'url', value: pocket.view().main || E().SUGGESTED[0].url });
                const ui = paint(t('Restore pocket'), [f.g, m.g, text('Do not use the same 12 words on two devices at once. The two pockets would get in each other\'s way.')], [back(from || (() => home())), { id: 'ecashRestoreDo', text: t('Restore'), cls: 'send-btn', run: () => ui.run(async () => {
                    ui.status(t('Looking for your money…'));
                    const got = await pocket.restore(f.i.value, m.i.value);
                    this._ecashSay('Found {sats}.', { sats: sats(got.got) }, 'success');
                    if (open()) home();
                }) }]);
            };

            const card = (title, sub, amount, buttons) => {
                const c = make('section', 'wl-card');
                const head = make('div', 'wl-head');
                const words = make('div', 'ec-row-text');
                words.append(make('div', 'wl-title', title), make('div', 'ec-row-sub', sub));
                head.appendChild(words);
                const n = make('div', 'wl-sats', amount || '');
                head.appendChild(n);
                const acts = make('div', 'wl-acts');
                buttons.forEach((b) => acts.appendChild(button(b)));
                c.append(head, acts);
                return { c, n };
            };

            const wallet = async (note) => {
                const w = await this._nwcWallet();
                if (!open()) return;
                const v = pocket.view();
                const ln = w
                    ? card(this._nwcName(w), t('Your linked Lightning wallet'), '…', [
                        { id: 'walletPay', text: t('Pay'), run: () => lnPay(w) },
                        { id: 'walletReceive', text: t('Receive'), run: () => lnReceive(w) },
                        { id: 'walletUnlink', text: t('Unlink'), run: async () => {
                            if (!(await this._vaultConfirm(t('Nymchat can no longer pay from this wallet on any of your devices. Your money stays in it. Remove the link in your wallet app too.'), { title: t('Unlink wallet'), okLabel: t('Unlink'), danger: true }))) return;
                            await this.nwcUnlink();
                            if (open()) wallet();
                        } }
                    ])
                    : card(t('Lightning wallet'), t('Link your own wallet to zap, buy Nymbot credits and shop items, and pay invoices in one tap, with no code to scan.'), '', [{ id: 'walletLink', text: t('Link a wallet'), cls: 'send-btn', run: () => link() }]);
                const sc = other();
                const cards = [];
                if (v.ready || v.locked) {
                    cards.push(card(title(), v.locked ? t(ERRORS.locked) : t('Cash for private chats and zaps, even over the mesh'), v.locked ? '' : sats(v.balance),
                        v.locked ? [] : [{ id: 'walletPocket', text: t('Open'), run: () => home() }]));
                }
                if (sc.ready || sc.locked) {
                    cards.push(card(t('Scruple pocket'), sc.locked ? t(ERRORS.locked) : t('Cash for private chats and zaps, even over the mesh'), sc.locked ? '' : this._xsl(sc.balance),
                        sc.locked ? [] : [{ id: 'walletScruple', text: t('Open'), run: () => this.openScruple({ kit, hub: () => wallet() }) }]));
                }
                if (!cards.length) {
                    cards.push(card(t('Ecash pocket'), t('Digital cash for private chats and zaps, even over the mesh without internet.'), '',
                        [{ id: 'walletPocket', text: t('Set up'), run: () => (this._scruplePocket() ? this._pocketChoose(kit, {}, () => wallet()) : setup()) }]));
                } else if (!v.ready && !v.locked) {
                    cards.push(card(t('Bitcoin pocket'), t('Ecash counted in sats'), '', [{ id: 'walletPocket', text: t('Set up'), run: () => setup() }]));
                } else if (!sc.ready && !sc.locked && this._scruplePocket()) {
                    cards.push(card(t('Scruple pocket'), t('Ecash counted in XSL'), '', [{ id: 'walletScruple', text: t('Set up'), run: () => this.openScruple({ kit, hub: () => wallet() }) }]));
                }
                const ui = paint(t('Wallet'), [ln.c, ...cards.map((x) => x.c)], [close]);
                if (note) ui.status(note);
                if (w) w.client.balance().then((n) => { ln.n.textContent = sats(n); }, (e) => {
                    ln.n.textContent = '';
                    if (e.code !== 'cannot' && e.code !== 'refused' && ui.here()) ui.status(this._nwcError(e));
                });
            };

            const link = () => {
                const f = field('nwcUri', t('Wallet link'), { rows: 3, placeholder: 'nostr+walletconnect://…' });
                const from = start && start.to === 'link';
                const ui = paint(t('Link a Lightning wallet'), [
                    text('In your wallet app, make a Nostr Wallet Connect (NWC) link and paste it here. Alby Hub, Coinos, Primal, Zeus and others have it.'), f.g,
                    text('Give the link a spending limit in your wallet app. The link syncs to your other devices, encrypted with your key, and Nymchat only pays when you tap a pay button.')
                ], [from ? Object.assign({}, close, { text: t('Cancel') }) : back(() => wallet()), { id: 'nwcLinkGo', text: t('Link'), cls: 'send-btn', run: () => ui.run(async () => {
                    ui.status(t('Asking your wallet…'));
                    await this.nwcLink(f.i.value);
                    this._ecashSay('Wallet linked.', null, 'success');
                    if (!open()) return;
                    if (!from) { wallet(); return; }
                    o.close();
                    if (this.currentZapInvoice) this._payPanel(this.currentZapInvoice);
                }) }]);
                f.i.focus();
            };

            const lnPay = (w) => {
                const to = field('ecashTo', t('Lightning invoice or address'), { type: 'text' });
                const a = amountField('ecashAmount');
                const isAddress = () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.i.value.trim());
                const sync = () => a.g.classList.toggle('nm-hidden', !isAddress());
                to.i.addEventListener('input', sync);
                const go = () => ui.run(async () => {
                    const s = to.i.value.trim();
                    let inv = null;
                    if (isAddress()) {
                        const n = amountOf(a.i);
                        let pr = '';
                        try { pr = await this._ecashInvoiceFor(s, n); } catch (e) { ui.lock(false); ui.status(e.message); return; }
                        inv = window.NymLnInvoice.decode(pr);
                    } else inv = window.NymLnInvoice.decode(s);
                    if (!inv) throw { code: 'address2' };
                    if (inv.sats == null || window.NymLnInvoice.expired(inv.expiresAt)) throw { code: 'invoice' };
                    if (!open()) return;
                    const view = paint(t('Pay'), [big(sats(inv.sats), isAddress() ? s : inv.note || t('Lightning invoice')), text('From {wallet}', { wallet: this._nwcName(w) })], [
                        back(() => lnPay(w)), { id: 'walletPayGo', text: t('Pay'), cls: 'send-btn', run: () => linkedPay(view, w, inv.pr, () => {
                            this._ecashSay('Paid {sats} from {wallet}.', { sats: sats(inv.sats), wallet: this._nwcName(w) }, 'success');
                            wallet();
                        }) }
                    ]);
                });
                enter(to.i, go);
                enter(a.i, go);
                const ui = paint(t('Pay'), [to.g, a.g], [back(() => wallet()), { id: 'walletPayNext', text: t('Next'), cls: 'send-btn', run: go }]);
                sync();
                to.i.focus();
            };

            const lnReceive = (w) => {
                const a = amountField('ecashAmount');
                const go = () => ui.run(async () => {
                    const n = amountOf(a.i);
                    const pr = await w.client.invoice(n, '');
                    if (!open()) return;
                    const qr = make('div', 'ec-qr');
                    const view = paint(t('Receive'), [big(sats(n), t('To {name}', { name: this._nwcName(w) })), qr, make('div', 'zap-invoice', pr)], [back(() => wallet()), Object.assign(copyBtn('ecashCopy', pr, 'Copy invoice'), { cls: 'send-btn' })]);
                    drawQr(qr, pr);
                    while (view.here()) {
                        await new Promise((next) => setTimeout(next, 3000));
                        if (!view.here() || !(await w.client.settled(pr)) || !view.here()) continue;
                        this._ecashSay('{sats} arrived in {wallet}.', { sats: sats(n), wallet: this._nwcName(w) }, 'success');
                        wallet();
                    }
                });
                enter(a.i, go);
                const ui = paint(t('Receive'), [a.g], [back(() => wallet()), { id: 'walletReceiveGo', text: t('Next'), cls: 'send-btn', run: go }]);
                a.i.focus();
            };

            const v = pocket.view();
            const to = start && start.to;
            if (to === 'token') token(start.raw);
            else if (to === 'pay') payInvoice(start.pr);
            else if (to === 'wallet') wallet();
            else if (to === 'link') link();
            else if (to === 'send' && v.ready && v.balance) send();
            else home(zap ? t('Add money to your ecash pocket, then zap {name} again.', { name: zap.name }) : '');
            if (v.ready) this._ecashSync();
        }
    });

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        let tries = 0;
        const boot = () => {
            const n = window.nym;
            if (n && n.pubkey) n.ecashStart();
            else if (++tries < 1200) setTimeout(boot, 500);
        };
        setTimeout(boot, 500);
    }
})();
