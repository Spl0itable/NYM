(function () {
    const S = () => window.NymScruple;
    const K = () => window.NymScrupleToken;
    const NAME = 'nym_scruple_';
    const QUICK_IN = [1e6, 1e7, 1e8, 1e9];
    const QUICK_ZAP = [1e5, 1e6, 1e7, 1e8];
    const COUNTS = [1, 3, 5, 10];
    const BUSY_MS = 30 * 1000;
    const SENT_MS = 5 * 60 * 1000;
    const ERRORS = {
        net: "Couldn't reach the mint. Check your connection and try again.",
        mint: 'The mint refused: {reason}',
        setup: 'Pick a mint first.',
        address: "That isn't a mint address. It starts with https://",
        amount: 'Enter an amount in XSL.',
        least: 'The smallest amount is {n} XSL.',
        most: 'The largest amount is {n} XSL.',
        full: 'The pocket holds at most {cap} XSL. Cash some out first.',
        short: 'Not enough in the pocket.',
        shortNeed: 'Not enough in the pocket. This needs {need} XSL with the fee.',
        have: 'This ecash is already in your pocket.',
        spent: 'Someone already claimed this ecash.',
        pending: "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
        slow: "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
        moving: 'Part of this money is on the move. Try again when it has arrived.',
        retry: "That didn't go through. Try again.",
        missing: "The mint doesn't know this ecash.",
        network: 'This ecash belongs to another Scruple network.',
        'locked-token': 'This ecash is locked to one key. Open it in the wallet it was made for.',
        token: "This isn't valid ecash.",
        badmint: 'The mint sent a wrong answer. Pick another mint.',
        inuse: 'This mint still holds money or has something in progress.',
        words: "These 24 words aren't right. Check the spelling and the order.",
        notempty: 'Empty the pocket first. Restoring replaces it.',
        storage: "This device couldn't save the pocket. Free some space and try again.",
        locked: "The pocket can't be opened right now. Reopen Nymchat and try again.",
        payout: 'Enter a Scruple address.',
        exact: "You're offline and don't hold the right coins for that. You can send {n} XSL now.",
        crash: "This device couldn't do the calculation. Reopen Nymchat and try again."
    };
    const STATES = {
        sent: 'Not claimed yet', claimed: 'Claimed', back: 'You took it back', added: 'In your pocket',
        spent: 'Already claimed', waiting: 'Waiting for internet'
    };
    const LOG = { top: 'Topped up', in: 'Received', out: 'Sent', zap: 'Zapped', back: 'Taken back', late: 'Too late, already claimed', pay: 'Cashed out', found: 'Restored' };
    const LESS = ['out', 'pay', 'zap'];
    const ZAPS_OPEN = 'People can zap your channel messages with Scruple, and everyone can see that you take it. You can turn this off under Zaps.';

    Object.assign(NYM.prototype, {
        _scruplePocket() {
            const pk = this.pubkey;
            if (!/^[0-9a-f]{64}$/.test(String(pk || '')) || !S() || !K() || typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') return null;
            if (this._scruple && this._scruple.pk === pk) return this._scruple.pocket;
            const io = this._pocketIo(NAME + pk, ERRORS.storage);
            if (!this._scrupleEngine) this._scrupleEngine = new (S().Engine)(() => new Worker('/js/scruple-worker.js#/js/vendor/scruple-engine.wasm'));
            const pocket = new (S().ScruplePocket)({
                load: io.load, save: io.save, lock: io.lock, engine: this._scrupleEngine,
                call: async (url, method, body, signal) => { await io.saved(); return this._scrupleCall(url, method, body, signal); },
                changed: () => this._scrupleChanged(),
                working: () => { if (this._scrupleWorking) this._scrupleWorking(); }
            });
            this._scruple = { pk, pocket, pull: io.pull };
            return pocket;
        },

        async _scrupleCall(url, method, body, signal) {
            const at = /^(https:\/\/.+?)(\/v1\/.*)$/.exec(url);
            const base = typeof this._getProxyBaseUrl === 'function' && this._getProxyBaseUrl();
            if (!at || !base) throw new Error('net');
            const opts = { method: method || 'GET', signal, cache: 'no-store' };
            if (body) Object.assign(opts, { body, headers: { 'Content-Type': 'application/json' } });
            const resp = await this._edgeFetch(`${base}?action=scruple&mint=${encodeURIComponent(at[1])}&path=${encodeURIComponent(at[2])}`, opts);
            if (resp.headers.get('X-Scruple-Mint') !== '1') throw new Error('net');
            return { status: resp.status, body: await resp.text() };
        },

        _scrupleView() {
            const p = this._scruplePocket();
            return p ? p.view() : { ready: false, balance: 0, moving: 0, feds: [], pending: [], sent: [], pieces: [], waiting: [], log: [] };
        },

        _xslText(n) {
            return K().amountText(n);
        },

        _xsl(n) {
            return this._vt('{n} XSL', { n: this._xslText(n) });
        },

        _scrupleError(e) {
            const code = e && e.code;
            if (code === 'mint') return e.reason ? this._vt(ERRORS.mint, { reason: e.reason }) : this._vt(ERRORS.retry);
            if (code === 'full') return this._vt(ERRORS.full, { cap: this._xslText(e.cap || S().CAP) });
            if (code === 'short' && e.need) return this._vt(ERRORS.shortNeed, { need: this._xslText(e.need) });
            if (code === 'exact' || code === 'least' || code === 'most') return this._vt(ERRORS[code], { n: this._xslText(e.n) });
            return this._vt((code && ERRORS[code]) || ERRORS.retry);
        },

        _scrupleChanged() {
            if (this._scrupleSoon) return;
            this._scrupleSoon = setTimeout(() => {
                this._scrupleSoon = 0;
                document.querySelectorAll('.sc-card[data-scruple]').forEach((el) => this._scruplePaint(el));
                if (this._ecashRepaint) this._ecashRepaint();
                if (typeof this._scrupleOpenZaps === 'function') this._scrupleOpenZaps();
            }, 60);
        },

        _scrupleLook(raw) {
            const pocket = this._scruplePocket();
            try { return pocket ? pocket.look(raw) : null; } catch (_) { return null; }
        },

        _scruplePaint(el) {
            const label = el.querySelector('.ln-card-expiry');
            const btn = el.querySelector('.ln-card-pay');
            const r = label && btn && this._scrupleLook(el.getAttribute('data-scruple'));
            if (!r) return;
            const done = ['claimed', 'back', 'added', 'spent'].includes(r.status);
            el.classList.toggle('expired', done);
            el.dataset.scrupleStatus = r.status;
            btn.disabled = done;
            btn.textContent = this._vt(r.status === 'new' && r.usable ? 'Claim' : 'Open');
            if (r.status !== 'new') label.textContent = this._vt(STATES[r.status]);
            else label.innerHTML = `<bdi>${this.escapeHtml(K().mintLabel(r.token).split('/')[0])}</bdi>`;
        },

        _scrupleObserve() {
            const run = (root) => {
                if (!root || root.nodeType !== 1) return;
                if (root.matches('.sc-card[data-scruple]')) this._scruplePaint(root);
                const list = root.getElementsByClassName('sc-card');
                for (let i = 0; i < list.length; i++) this._scruplePaint(list[i]);
            };
            run(document.body);
            new MutationObserver((muts) => {
                for (const m of muts) for (const n of m.addedNodes) run(n);
            }).observe(document.body, { childList: true, subtree: true });
        },

        async _scrupleSync(opts) {
            const pocket = this._scruplePocket();
            const v = this._scrupleView();
            if (!pocket || v.locked || (!v.ready && !v.waiting.length) || this._scrupleSyncing || navigator.onLine === false) return;
            this._scrupleSyncing = true;
            try {
                const r = await pocket.sync(opts || { sent: true });
                if (r.got > 0) this._ecashSay('{amount} arrived in your Scruple pocket.', { amount: this._xsl(r.got) }, 'success');
            } catch (_) { } finally { this._scrupleSyncing = false; }
            if (typeof this._scrupleSendTips === 'function') this._scrupleSendTips();
        },

        scrupleStart() {
            if (this._scrupleOn) return;
            this._scrupleOn = true;
            this._scrupleObserve();
            let last = 0;
            const turn = () => {
                const pocket = this._scruplePocket();
                if (!pocket || document.visibilityState !== 'visible') return;
                let busy = false;
                try { busy = pocket.busy(); } catch (_) { return; }
                const wait = busy ? BUSY_MS : this._scrupleView().sent.length ? SENT_MS : 0;
                if (!wait || Date.now() - last < wait) return;
                last = Date.now();
                this._scrupleSync();
            };
            setInterval(turn, 10 * 1000);
            window.addEventListener('online', () => setTimeout(() => { last = 0; turn(); }, 1500));
            document.addEventListener('visibilitychange', turn);
            window.addEventListener('storage', async (e) => {
                if (!this._scruple || e.key !== NAME + this._scruple.pk) return;
                try { await this._scruple.pull(); } catch (_) { }
                this._scrupleChanged();
            });
            turn();
            if (typeof this._scrupleZapsStart === 'function') this._scrupleZapsStart();
        },

        _scrupleLeaveLine() {
            const v = this._scrupleView();
            const held = v.balance + v.moving + v.sent.concat(v.pieces).reduce((n, x) => n + x.amount, 0);
            return held ? this._vt('Your Scruple pocket holds {amount}. It is deleted too. Without its 24 words that money is lost.', { amount: this._xsl(held) }) : '';
        },

        async scrupleCardOpen(el) {
            const host = el.closest('[data-scruple]');
            const raw = host && host.getAttribute('data-scruple');
            const r = raw && this._scrupleLook(raw);
            if (!r) return;
            if (r.status !== 'new' || !r.usable || !r.known || !el.classList.contains('ln-card-pay')) { this.openScruple({ to: 'token', raw }); return; }
            el.disabled = true;
            el.textContent = this._vt('Claiming…');
            await this._scrupleClaim(raw, false);
            if (host.isConnected) this._scruplePaint(host);
        },

        async _scrupleClaim(raw, trust) {
            const pocket = this._scruplePocket();
            try {
                const r = await pocket.receive(raw, { trust });
                if (r.waiting) this._ecashSay("{amount} kept for when you're online. It isn't yours until the mint confirms it.", { amount: this._xsl(r.amount) });
                else this._ecashSay('{amount} added to your Scruple pocket.', { amount: this._xsl(r.got) }, 'success');
                return { ok: true };
            } catch (e) {
                const text = this._scrupleError(e);
                if (e.code !== 'unknown') this._ecashSay(text);
                return { ok: false, text, code: e.code };
            }
        },

        openPocket(start) {
            if (!this._ecashPocket() || document.getElementById('ecashModal')) return;
            const e = this._ecashView(), s = this._scrupleView();
            const on = (v) => !!(v.ready || v.locked);
            const send = start && start.to === 'send';
            const only = !this._scruplePocket() ? 'btc' : on(e) !== on(s) ? (on(e) ? 'btc' : 'xsl') : send && on(e) && !!e.balance !== !!s.balance ? (e.balance ? 'btc' : 'xsl') : '';
            if (only === 'btc') this.openEcash(start);
            else if (only === 'xsl') this.openScruple(start);
            else this._pocketChoose(this._pocketSheet(), start);
        },

        _pocketChoose(kit, start, hub) {
            const { t, make, paint, text, close } = kit;
            const e = this._ecashView(), s = this._scrupleView();
            const fresh = !e.ready && !s.ready;
            const again = () => this._pocketChoose(kit, start, hub);
            const option = (id, icon, title, sub, amount, run) => {
                const b = make('button', 'pk-choice');
                b.type = 'button';
                b.id = id;
                const mark = make('span', 'pk-icon');
                mark.innerHTML = icon;
                const words = make('span', 'ec-row-text');
                words.append(make('span', 'wl-title', title), make('span', 'ec-row-sub', sub));
                b.append(mark, words, make('span', 'wl-sats', amount));
                b.onclick = run;
                return b;
            };
            const list = make('div', 'pk-choices');
            const btc = option('pocketBitcoin', window.NymFormat.BTC_ICON, t('Bitcoin'), t(fresh ? 'Counted in sats. Add money and cash out over Lightning.' : 'Ecash counted in sats'), e.ready ? this._ecashSats(e.balance) : '',
                () => this.openEcash(Object.assign({}, start, { kit, hub: fresh ? hub : again, pick: again })));
            btc.classList.add('pk-btc');
            const xsl = option('pocketScruple', K().ICON, t('Scruple'), t(fresh ? 'Counted in XSL, made to withstand quantum computers. Add money with a Scruple transaction. New and less tested.' : 'Ecash counted in XSL'), s.ready ? this._xsl(s.balance) : '',
                () => this.openScruple(Object.assign({}, start, { kit, hub: fresh ? hub : again, pick: again })));
            xsl.classList.add('pk-xsl');
            list.append(btc, xsl);
            const zap = start && start.zap;
            paint(t('Ecash pocket'), [
                text(fresh ? 'Ecash is digital cash for private chats and zaps, even over the mesh without internet. Which money do you want in your pocket?' : start && start.to === 'send' ? 'Which money do you want to send?' : 'Which pocket do you want to open?'),
                zap ? text('To {name}', { name: zap.name }) : null, list,
                fresh ? text('You can open the other one later.') : null
            ], [hub ? kit.back(hub) : close]);
        },

        openScruple(start) {
            const pocket = this._scruplePocket();
            const given = start && start.kit;
            if (!pocket || (!given && document.getElementById('ecashModal'))) return;
            const kit = given || this._pocketSheet();
            const { t, o, open, make, text, button, paint, close, drawQr, field, copyBtn, enter, row, list, when, big } = kit;
            kit.fault = (e) => this._scrupleError(e);
            this._scrupleWorking = () => {
                const el = open() && o.box.querySelector('#ecashStatus');
                if (el && o.box.querySelector('.send-btn:disabled')) el.textContent = t('Working on it. This can take 10 seconds or more.');
            };
            const xsl = (n) => this._xsl(n);
            const num = (n) => this._xslText(n);
            const whole = (n) => new Intl.NumberFormat().format(n);
            const zap = start && start.zap;
            const target = zap || this._ecashTarget();
            const back = (run) => kit.back(run || (() => home()));
            const hub = () => (start && start.hub ? [back(start.hub)] : []);
            const offline = () => navigator.onLine === false;
            const amountField = (id) => field(id, t('Amount in XSL'), { type: 'text', inputMode: 'decimal', maxLength: 20 });
            const amountOf = (i) => {
                const n = K().parseAmount(i.value);
                if (!Number.isSafeInteger(n) || n < 1) throw { code: 'amount' };
                return n;
            };
            const quicks = (values, a) => {
                const box = make('div', 'ec-quick');
                values.forEach((n) => box.appendChild(button({ cls: 'icon-btn ec-small', text: num(n), run: () => { a.i.value = num(n); a.i.focus(); } })));
                return box;
            };
            const fedName = (id) => (pocket.view().feds.find((f) => f.id === id) || K().KNOWN.find((k) => k.id === id) || { name: '' }).name;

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
                pocket.known.forEach((k) => g.appendChild(pick(k.id, k.name, k.urls[0].replace(/^https?:\/\//, ''))));
                g.append(pick('own', t('Another mint'), t('Type its address')), own);
                own.classList.toggle('nm-hidden', chosen !== 'own');
                return { g, value: () => { const c = g.querySelector('input[name="ecashMint"]:checked'); return c && c.value !== 'own' ? c.value : own.value; } };
            };

            const setup = (note) => {
                const m = mintPicker(pocket.known[0].id);
                const ui = paint(t('Scruple pocket'), [
                    note ? make('p', 'nm-vault-text ec-note', note) : null,
                    text('A small pocket of Scruple (XSL) for private chats and zaps, even over the mesh without internet.'),
                    text('Scruple ecash is issued by a mint that several keepers run together. They hold the real Scruple and you hold its coins. If enough of them fail or refuse, the money is gone. Nymchat does not run any mint and cannot get money back.'),
                    text("This is new, and outside experts haven't checked it yet. Only keep what you can afford to lose."),
                    text(ZAPS_OPEN),
                    make('div', 'form-label', t('Choose who holds your money')), m.g,
                    text('The pocket stays on this device and holds up to {cap} XSL.', { cap: num(S().CAP) })
                ], [
                    start && (start.pick || start.hub) ? back(start.pick || start.hub) : Object.assign({}, close, { text: t('Cancel') }),
                    { id: 'ecashRestoreGo', text: t('Restore'), run: () => restore(() => setup(note)) },
                    { id: 'scrupleStart', text: t('Start'), cls: 'send-btn', run: () => ui.run(async () => {
                        ui.status(t('Asking the mint…'));
                        await pocket.addMint(m.value());
                        try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) { }
                        if (open()) home(note);
                    }) }
                ]);
            };

            const home = (note) => {
                const v = pocket.view();
                if (v.locked) { paint(t('Scruple pocket'), [text(ERRORS.locked)], [...hub(), close]); return; }
                if (!v.ready) { setup(note); return; }
                const held = v.feds.filter((f) => f.balance > 0);
                const grid = make('div', 'ec-grid');
                [
                    { id: 'ecashSend', text: t('Send'), run: () => send(), off: !v.balance && !v.pieces.length },
                    { id: 'ecashReceive', text: t('Receive'), run: () => receive() },
                    { id: 'ecashTopUp', text: t('Top up'), run: () => topUp() },
                    { id: 'ecashCashOut', text: t('Cash out'), run: () => cashOut(), off: !v.balance }
                ].forEach((b) => grid.appendChild(button(Object.assign({ cls: 'icon-btn' }, b))));
                const nudge = v.balance && !v.backedUp ? make('div', 'ec-nudge') : null;
                if (nudge) nudge.append(make('span', '', t('If this device is lost, only 24 words can bring this money back.')), button({ id: 'ecashBackUp', cls: 'icon-btn ec-small', text: t('Write them down'), run: () => words() }));
                const doing = v.pending.map((p) => {
                    if (p.kind === 'top') {
                        return row(t('Top up {amount}', { amount: xsl(p.amount) }), p.paid ? seenText(p) : t('Waiting for your payment'), [{ text: t('Show'), run: () => topUpWait(p) }]
                            .concat(p.paid ? [] : [{ text: t('Cancel'), run: (e) => { e.currentTarget.disabled = true; pocket.cancelTopUp(p.id).catch(() => { }); } }]));
                    }
                    if (p.kind === 'out') return row(t('Cashing out {amount}', { amount: xsl(p.amount) }), t(p.sent ? 'Waiting for the Scruple network' : 'Waiting for the mint'));
                    return row(t(p.kind === 'send' ? 'Exchanging {amount}' : 'Receiving {amount}', { amount: xsl(p.amount) }), t('Waiting for the mint'));
                }).concat(v.waiting.map((w) => row(t('Receiving {amount}', { amount: xsl(w.amount) }), t('Not confirmed yet'), w.busy ? [] : [{ text: t('Remove'), run: async () => {
                    if (await this._vaultConfirm(t("Remove this ecash? If nobody claimed it yet, you lose it."), { title: t('Remove ecash'), okLabel: t('Remove'), danger: true })) pocket.forget(w.id).catch(() => { });
                } }])));
                const sent = v.sent.map((x) => row(xsl(x.amount), t('Sent {time}', { time: when(x.at) }), [
                    copyBtn('', x.token),
                    { text: t('Take back'), run: (e) => { e.currentTarget.disabled = true; takeBack(x.id); } }
                ]));
                const log = v.log.slice(0, 8).map((l) => row(
                    t(LOG[l.k] || 'Received'), when(l.at) + (l.fee ? ' · ' + t('fee {amount}', { amount: xsl(l.fee) }) : ''),
                    []).appendChild(make('span', 'ec-row-n', (LESS.includes(l.k) ? '−' : l.k === 'late' ? '' : '+') + xsl(l.amount))).parentNode);
                const links = make('div', 'ec-links');
                [
                    { id: 'ecashOffline', text: t('For offline'), run: () => pieces() },
                    { id: 'ecashZaps', text: t('Zaps'), run: () => zaps() },
                    { id: 'ecashMints', text: t('Mints'), run: () => mints() },
                    { id: 'ecashWords', text: t('24 words'), run: () => words() },
                    { id: 'ecashRestore', text: t('Restore'), run: () => restore() },
                    { id: 'ecashOther', text: t('Bitcoin pocket'), run: () => this.openEcash({ kit, hub: start && start.hub }) }
                ].forEach((b) => links.append(button(Object.assign({ cls: 'ec-link' }, b))));
                const scroll = o.box.querySelector('.modal-body') ? o.box.querySelector('.modal-body').scrollTop : 0;
                const ui = paint(t('Scruple pocket'), [
                    big(xsl(v.balance), held.length > 1 ? t('Held by {n} mints', { n: whole(held.length) }) : t('Held by {mint}', { mint: fedName(held.length ? held[0].id : v.main) })),
                    v.moving ? make('p', 'form-hint nm-vault-text ec-note', t('{amount} more is on the move and can be spent when it arrives.', { amount: xsl(v.moving) })) : null,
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

            const seenText = (p) => (p.need ? t('Payment seen, {seen} of {need} confirmations', { seen: whole(Math.min(p.seen || 0, p.need)), need: whole(p.need) }) : t('Payment seen, waiting for confirmations'));

            const takeBack = async (id) => {
                this._ecashSay('Taking it back…');
                try {
                    const r = await pocket.takeBack(id);
                    if (r.gone) this._ecashSay(ERRORS.spent);
                    else this._ecashSay('You took back {amount}.', { amount: xsl(r.got) }, 'success');
                } catch (e) { this._ecashSay(this._scrupleError(e)); }
                if (open()) home();
            };

            const send = () => {
                const v = pocket.view();
                const a = amountField('ecashAmount');
                const n = field('ecashNote', t('Note (optional)'), { type: 'text', maxLength: K().NOTE_MAX });
                if (zap) n.i.value = start.note || '';
                const ready = offline() ? pocket.offlineAmounts() : [];
                const quick = offline() ? (ready.length ? quicks(ready.slice(-8), a) : null) : zap ? quicks(QUICK_ZAP.filter((x) => x <= v.balance), a) : null;
                let config = null;
                const how = make('div', 'form-group ec-mints nm-hidden');
                how.setAttribute('role', 'radiogroup');
                how.setAttribute('aria-label', t('Who can see it'));
                const way = (value, title, sub, on) => {
                    const l = make('label', 'ec-mint');
                    const i = make('input');
                    i.type = 'radio';
                    i.name = 'scrupleWay';
                    i.value = value;
                    i.checked = on;
                    const w = make('span', 'ec-row-text');
                    w.append(make('span', 'ec-row-main', title), make('span', 'ec-row-sub', sub));
                    l.append(i, w);
                    return l;
                };
                const quiet = zap ? text(this._zapSeenLine(zap)) : null;
                const publicly = () => { const c = config && how.querySelector('input[name="scrupleWay"]:checked'); return !!c && c.value === 'public'; };
                const go = () => ui.run(async () => {
                    const amount = amountOf(a.i);
                    if (amount > v.balance && !v.pieces.some((p) => p.amount === amount)) throw { code: 'short' };
                    const note = n.i.value.trim();
                    if (publicly()) {
                        if (offline()) throw { code: 'net' };
                        await this._scruplePublicZap(zap, config, amount, note);
                        zapped(amount);
                        return;
                    }
                    const r = await pocket.send(amount, note || (zap ? t(zap.messageId ? 'Zap for your message' : 'Zap for you') : ''), { offline: offline() });
                    if (target && await this._ecashDeliver(target, r.token)) {
                        if (zap) { this._scruplePrivateZap(zap, r); zapped(amount); } else o.close();
                        return;
                    }
                    if (open()) made(r, target ? "The message didn't go out. Your money is safe: copy the ecash and send it another way, or take it back." : '');
                });
                const zapped = (amount) => {
                    o.close();
                    this._ecashSay('You zapped {name} {amount}.', { name: zap.name, amount: xsl(amount) }, 'success');
                    window.nymHaptic && window.nymHaptic('medium');
                };
                enter(a.i, go);
                enter(n.i, go);
                const ui = paint(t(zap ? 'Zap with Scruple' : 'Send ecash'), [
                    big(xsl(v.balance), t('In your pocket')), target ? text('To {name}', { name: target.name }) : null, a.g, quick, n.g, how, quiet,
                    offline() ? text(ready.length ? "You're offline, so you can only send the amounts above." : "You're offline and have no coins ready to send. Get some ready when you're online.") : null,
                    target && target.group ? text('In a group, the first person to claim it gets it.') : null,
                    target ? null : text('You get a line of text to copy. Whoever claims it first has the money.')
                ], [start && start.to === 'send' ? Object.assign({}, close, { text: t('Cancel') }) : back(), { id: 'ecashSendGo', text: t(zap ? 'Zap' : target ? 'Send' : 'Make ecash'), cls: 'send-btn', run: go }]);
                a.i.focus();
                if (zap && zap.public && typeof this.scrupleConfigOf === 'function') {
                    this.scrupleConfigOf(zap.pm).then((c) => {
                        if (!c || !ui.here() || !c.mints.some((m) => v.feds.some((f) => f.id === m.fed && f.balance))) return;
                        config = c;
                        how.append(
                            way('public', t('On their message'), t('Everyone in the channel sees the zap and who sent it.'), true),
                            way('private', t('In private'), t('Only they see it, in a private message.'), false));
                        how.classList.remove('nm-hidden');
                        quiet.remove();
                    });
                }
            };

            const made = (r, note) => {
                const box = make('textarea', 'form-input ec-token');
                box.readOnly = true;
                box.rows = 4;
                box.value = r.token;
                box.setAttribute('aria-label', t('Ecash'));
                box.onclick = () => box.select();
                const qr = make('div', 'ec-qr');
                paint(t('Ecash'), [big(xsl(r.amount), fedName(r.fed)), note ? text(note) : null, qr, box], [back(), Object.assign(copyBtn('ecashCopy', r.token), { cls: 'send-btn' })]);
                drawQr(qr, r.token);
            };

            const receive = () => {
                const f = field('ecashPaste', t('Paste ecash here'), { rows: 4, placeholder: 'scashA…' });
                paint(t('Receive ecash'), [f.g, text('Ecash someone sends you in a chat has its own Claim button. Paste here when it came from somewhere else.')], [
                    back(),
                    { id: 'ecashReceiveGo', text: t('Next'), cls: 'send-btn', run: () => {
                        const raw = f.i.value.trim();
                        if (!K().decode(raw)) { o.box.querySelector('#ecashStatus').textContent = t(ERRORS.token); return; }
                        token(raw, true);
                    } }
                ]);
                f.i.focus();
            };

            const token = (raw, inside) => {
                let r = null;
                try { r = pocket.look(raw); } catch (e) { paint(t('Ecash'), [make('p', 'form-hint nm-vault-text', this._scrupleError(e))], [close]); return; }
                if (!r) { paint(t('Ecash'), [text(ERRORS.token)], [close]); return; }
                const tk = r.token;
                const leave = inside ? back() : close;
                const copy = copyBtn('ecashCopy', tk.token);
                const parts = [big(xsl(tk.amount), K().mintLabel(tk)), tk.note ? make('p', 'nm-vault-text ec-note', tk.note) : null];
                if (r.status !== 'new') {
                    parts.push(text(STATES[r.status]));
                    paint(t('Ecash'), parts, r.status === 'sent' ? [leave, copy, { id: 'ecashTakeBack', text: t('Take back'), cls: 'send-btn', run: (e) => { e.currentTarget.disabled = true; takeBack(r.id); } }] : [leave]);
                    return;
                }
                if (!r.usable) {
                    parts.push(text(ERRORS['locked-token']));
                    paint(t('Ecash'), parts, [leave, copy]);
                    return;
                }
                if (!r.known) {
                    parts.push(K().known(tk.fed)
                        ? text('This money is held by {mint}.', { mint: K().mintLabel(tk) })
                        : text('This money is held by {mint}. Nymchat has not checked this mint. If it shuts down or refuses to pay, the money is gone.', { mint: K().mintLabel(tk) }));
                    if (!pocket.view().ready) parts.push(text("Claiming it opens a Scruple pocket on this device. Scruple ecash is new, and outside experts haven't checked it yet, so only keep what you can afford to lose."), text(ZAPS_OPEN));
                }
                const ui = paint(t('Claim ecash?'), parts, [leave, copy, { id: 'ecashClaim', text: t('Claim'), cls: 'send-btn', run: async () => {
                    ui.lock(true);
                    ui.status(t('Claiming…'));
                    const done = await this._scrupleClaim(tk.token, true);
                    if (!open()) return;
                    if (done.ok) { if (inside) home(); else o.close(); } else { ui.lock(false); ui.status(done.text); }
                } }]);
            };

            const topUp = () => {
                const v = pocket.view();
                const main = v.feds.find((f) => f.main);
                const a = amountField('ecashAmount');
                const go = () => ui.run(async () => {
                    const r = await pocket.topUp(amountOf(a.i));
                    if (open()) topUpWait(r);
                });
                enter(a.i, go);
                const ui = paint(t('Top up'), [
                    text('You send Scruple from any wallet to an address, and {mint} gives you ecash for it. It arrives after the network confirms it, which takes a while.', { mint: fedName(v.main) }),
                    a.g, quicks(QUICK_IN, a), main && main.minIn ? text('At least {amount}.', { amount: xsl(main.minIn) }) : null
                ], [back(), { id: 'ecashTopUpGo', text: t('Next'), cls: 'send-btn', run: go }]);
                a.i.focus();
            };

            const topUpWait = (r) => {
                const uri = `scruple:${r.address}?amount=${K().amountText(r.amount, 'en-US').replace(/,/g, '')}`;
                const qr = make('div', 'ec-qr');
                const ui = paint(t('Top up'), [
                    big(xsl(r.amount), t('Send exactly this much to the address below')), qr, make('div', 'zap-invoice', r.address),
                    r.expires ? text('Use this address only once, before {time}.', { time: new Date(r.expires).toLocaleString() }) : text('Use this address only once.'),
                    text('You can close this. The money shows up in your pocket by itself.')
                ], [back(), copyBtn('ecashCopy', r.address, 'Copy address'), { id: 'ecashWallet', text: t('Open wallet'), cls: 'send-btn', run: () => { if (!this._ecashOpenLink(uri)) this._ecashSay('No Scruple wallet found. Copy the address instead.'); } }]);
                drawQr(qr, uri);
                (async () => {
                    while (ui.here()) {
                        let s = null;
                        if (document.visibilityState === 'visible') try { s = await pocket.checkTopUp(r.id); } catch (_) { }
                        if (!ui.here()) return;
                        if (s && s.done) {
                            if (s.got) this._ecashSay('{amount} added to your Scruple pocket.', { amount: xsl(s.got) }, 'success');
                            home(s.over === 'EXPIRED' ? t('This address ran out. Start a new top-up.') : '');
                            return;
                        }
                        if (s && s.paid) ui.status(seenText(s));
                        await new Promise((next) => setTimeout(next, 10000));
                    }
                })();
            };

            const cashOut = () => {
                const v = pocket.view();
                const from = v.feds.reduce((x, f) => (f.balance > x.balance ? f : x));
                const to = field('ecashTo', t('Scruple address'), { type: 'text', placeholder: 'xsl1…' });
                const a = amountField('ecashAmount');
                a.g.appendChild(button({ id: 'ecashAll', cls: 'icon-btn ec-small', text: t('Everything'), run: () => { a.i.value = num(pocket.mostOut(from.id)); a.i.focus(); } }));
                const go = () => ui.run(async () => {
                    const amount = amountOf(a.i);
                    const address = to.i.value.trim().replace(/^scruple:/i, '').split('?')[0];
                    if (amount < from.minOut) throw { code: 'least', n: from.minOut };
                    if (amount > from.maxOut) throw { code: 'most', n: from.maxOut };
                    if (amount > pocket.mostOut(from.id)) throw { code: 'short', need: amount + from.outFee };
                    try { await pocket.checkAddress(address); } catch (e) { throw e.code === 'address' || e.code === 'network' ? { code: 'payout' } : e; }
                    if (open()) review(address, amount, from);
                });
                enter(to.i, go);
                enter(a.i, go);
                const ui = paint(t('Cash out'), [big(xsl(v.balance), t('In your pocket')), to.g, a.g, from.minOut ? text('At least {amount}.', { amount: xsl(from.minOut) }) : null], [back(), { id: 'ecashCashOutGo', text: t('Next'), cls: 'send-btn', run: go }]);
                to.i.focus();
            };

            const review = (address, amount, from) => {
                const ui = paint(t('Cash out'), [
                    big(xsl(amount), t('To this Scruple address')), make('div', 'zap-invoice', address),
                    text('Fee: up to {amount}.', { amount: xsl(from.outFee) }),
                    text("Your change can't be spent until the Scruple network confirms the payment, which takes a while.")
                ], [back(() => cashOut()), { id: 'ecashPay', text: t('Cash out'), cls: 'send-btn', run: () => ui.run(async () => {
                    await pocket.cashOut(address, amount, from.id);
                    this._ecashSay('{amount} is on its way to the address.', { amount: xsl(amount) }, 'success');
                    if (open()) home();
                }) }]);
            };

            const pieces = () => {
                const v = pocket.view();
                const groups = new Map();
                v.pieces.forEach((p) => groups.set(p.amount, (groups.get(p.amount) || []).concat(p)));
                const rows = [...groups].sort((x, y) => x[0] - y[0]).map(([amount, all]) => row(xsl(amount), t('{n} ready', { n: whole(all.length) }), [
                    { text: t('Put back'), run: (e) => { e.currentTarget.disabled = true; ui.run(async () => { await pocket.takeBack(all[0].id); if (open()) pieces(); }); } }
                ]));
                const a = amountField('ecashAmount');
                const c = field('ecashCount', t('How many'), { type: 'text', inputMode: 'numeric', maxLength: 2, value: '3' });
                const box = make('div', 'ec-quick');
                COUNTS.forEach((n) => box.appendChild(button({ cls: 'icon-btn ec-small', text: whole(n), run: () => { c.i.value = String(n); } })));
                const go = () => ui.run(async () => {
                    const n = Math.min(S().PIECES_MAX, Math.max(1, parseInt(c.i.value, 10) || 1));
                    const made = await pocket.prepare(amountOf(a.i), n);
                    if (!open()) return;
                    pieces();
                    if (made < n) o.box.querySelector('#ecashStatus').textContent = t('Made {n}. The rest did not go through.', { n: made });
                });
                enter(a.i, go);
                const ui = paint(t('For offline'), [
                    text("Without internet you can only send coins you already hold in the right size. Make some now, and send them over the mesh when you're offline."),
                    ...rows, a.g, c.g, box, text('Each one takes about 10 seconds to make.')
                ], [back(), { id: 'ecashPiecesGo', text: t('Get ready'), cls: 'send-btn', run: go }]);
            };

            const zaps = () => {
                const on = pocket.view().pub;
                const ui = paint(t('Zaps'), [
                    text(on ? 'People can zap your channel messages with Scruple. Everyone sees the zap on your message.' : 'Let people zap your channel messages with Scruple. Everyone sees the zap on your message.'),
                    text('This publishes a key for your zaps, so everyone can see that you take Scruple. Zaps in private chats work without it.')
                ], [back(), { id: 'scruplePublic', text: t(on ? 'Turn off' : 'Turn on'), cls: on ? 'icon-btn' : 'send-btn', run: () => ui.run(async () => {
                    await this.scrupleSetPublic(!on);
                    if (open()) zaps();
                }) }]);
            };

            const mints = () => {
                const v = pocket.view();
                const rows = v.feds.map((f) => row(f.name, [String(f.url).replace(/^https?:\/\//, ''), xsl(f.balance), f.main ? t('Used for top-ups') : ''].filter(Boolean).join(' · '), f.main ? [] : [
                    { text: t('Use'), run: async () => { await pocket.setMain(f.id); mints(); } },
                    { text: t('Remove'), run: () => ui.run(async () => { await pocket.removeMint(f.id); mints(); }) }
                ]));
                const f = field('ecashMintUrl', t('Add a mint'), { type: 'url', placeholder: 'https://' });
                const go = () => ui.run(async () => { await pocket.addMint(f.i.value, { main: false }); if (open()) mints(); });
                enter(f.i, go);
                const ui = paint(t('Mints'), [text('Each mint holds the money for its own coins. A mint sees the amounts but not who you send to. In the browser, Nymchat passes your requests on, so the mint does not see your internet address.'), ...rows, f.g], [back(), { id: 'ecashMintAdd', text: t('Add'), cls: 'send-btn', run: go }]);
            };

            const words = async () => {
                const ui = paint(t('Your 24 words'), [], [back()]);
                const got = await ui.run(() => pocket.words());
                if (!got || !ui.here()) return;
                const ol = make('ol', 'ec-words');
                ol.setAttribute('data-no-i18n', '');
                got.split(' ').forEach((w) => ol.appendChild(make('li', '', w)));
                const own = pocket.view().feds.filter((f) => !K().known(f.id)).map((f) => f.url).join('\n');
                paint(t('Your 24 words'), [
                    text('Write these on paper, in this order. Anyone who sees them can take the money.'), ol,
                    own ? text('Write down the mint address too. You need both to get the money back.') : null, own ? make('p', 'form-hint nm-vault-text ec-urls', own) : null
                ], [back(), { id: 'ecashWordsDone', text: t('I wrote them down'), cls: 'send-btn', run: async () => { await pocket.markBackedUp(); if (open()) home(); } }]);
            };

            const restore = (from) => {
                const f = field('ecashPhrase', t('Your 24 words'), { rows: 4 });
                const m = field('ecashMintUrl', t('Mint address (only if you used another mint)'), { type: 'url', placeholder: 'https://' });
                const ui = paint(t('Restore pocket'), [f.g, m.g, text('Do not use the same 24 words on two devices at once. The two pockets would get in each other\'s way, and money can get lost.')], [back(from || (() => home())), { id: 'ecashRestoreDo', text: t('Restore'), cls: 'send-btn', run: () => ui.run(async () => {
                    ui.status(t('Looking for your money…'));
                    const got = await pocket.restore(f.i.value, m.i.value.trim());
                    this._ecashSay('Found {amount}.', { amount: xsl(got.got) }, 'success');
                    if (open()) home();
                }) }]);
                f.i.focus();
            };

            const v = pocket.view();
            const to = start && start.to;
            if (to === 'token') token(start.raw);
            else if (to === 'send' && v.ready && (v.balance || v.pieces.length)) send();
            else home(zap ? t('Add money to your Scruple pocket, then zap {name} again.', { name: zap.name }) : '');
            if (v.ready) this._scrupleSync();
        }
    });

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        let tries = 0;
        const boot = () => {
            const n = window.nym;
            if (n && n.pubkey) n.scrupleStart();
            else if (++tries < 1200) setTimeout(boot, 500);
        };
        setTimeout(boot, 500);
    }
})();
