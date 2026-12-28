(function () {
    const D = () => window.NymDeadSwitch;
    const nowSec = () => Math.floor(Date.now() / 1000);
    const ERRORS = {
        rev: 'The switch was changed on another device. Here is the current one.',
        firing: 'The switch is going off right now.',
        big: 'The message or its list of people is too large.',
        off: "The dead man's switch isn't available right now. Try again later."
    };

    Object.assign(NYM.prototype, {
        _dsRead() {
            try {
                const o = JSON.parse(localStorage.getItem(D().KEY) || 'null');
                return o && o.pk === this.pubkey ? o : { pk: this.pubkey };
            } catch (_) { return { pk: this.pubkey }; }
        },

        _dsWrite(patch) {
            const next = Object.assign(this._dsRead(), patch, { pk: this.pubkey });
            try { localStorage.setItem(D().KEY, JSON.stringify(next)); } catch (_) { }
            return next;
        },

        _dsDate(sec) {
            return new Date(sec * 1000).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
        },

        _dsRemind(due) {
            return this._vt("Your dead man's switch goes off on {date}. Open Nymchat with this identity before then to stop it.", { date: this._dsDate(due) });
        },

        async _dsApi(action, extra) {
            return this._storageApiRequest(action, extra || {});
        },

        async _dsPayload(cfg, due) {
            const out = { at: due, events: [], relays: [], remind: this._dsRemind(due) };
            if (cfg.message) {
                const N = window.NymChatNav;
                const relays = new Set();
                for (const c of cfg.chats) {
                    const built = await this._slBuild(N.scheduleChatKey(c), cfg.text, due, { noExpiry: true });
                    out.events.push(...built.events);
                    built.relays.forEach((r) => relays.add(r));
                }
                out.relays = N.scheduleRelays([...relays]);
            }
            if (cfg.devices) {
                const R = window.NymRemotePanic;
                const T = window.NostrTools;
                const tpl = R.template(due, true);
                const ev = this.privkey ? T.finalizeEvent(tpl, this.privkey) : await this.signEvent({ ...tpl, pubkey: this.pubkey });
                if (!R.markerValid(ev, this.pubkey, (e) => T.verifyEvent(e))) throw new Error('sign');
                out.mark = { at: ev.created_at, id: ev.id, sig: ev.sig };
            }
            return out;
        },

        async _dsOpenNote(sw) {
            if (!sw || !sw.note) return null;
            let json = null;
            try {
                const T = window.NostrTools;
                if (this.privkey) json = T.nip44.decrypt(sw.note, T.nip44.getConversationKey(this.privkey, this.pubkey));
                else { const s = this._signerOps(); json = s ? await s.decrypt(this.pubkey, sw.note) : null; }
            } catch (_) { json = null; }
            return json ? D().noteParse(json) : null;
        },

        deadSwitchChats() {
            const N = window.NymChatNav;
            const out = [];
            for (const r of this.forwardTargets('')) {
                const d = r.desc;
                if (d.type !== 'pm' && d.type !== 'group') continue;
                if (d.type === 'pm' && (d.pubkey === this.pubkey || (typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(d.pubkey)))) continue;
                const chat = d.type === 'pm' ? { t: 'dm', k: d.pubkey.toLowerCase() } : { t: 'group', k: d.groupId };
                if (this._slMeshOnly(N.scheduleChatKey(chat))) continue;
                out.push(Object.assign({ chat }, r));
            }
            return out;
        },

        async deadSwitchCheckIn(force) {
            const pubkey = this.pubkey;
            const mem = this._dsRead();
            const busy = this._panicking || this._deletingAccount || this._remotePanicWiping || this._acctGoing || this._dsBusy;
            if (!D().wantsCheckIn({
                pubkey, last: force ? null : mem.last, now: nowSec(), busy,
                visible: typeof document === 'undefined' || document.visibilityState === 'visible',
                online: typeof navigator === 'undefined' || navigator.onLine !== false
            })) return null;
            this._dsBusy = true;
            try {
                let sw = D().fromServer((await this._dsApi('switch-get')).switch);
                if (this.pubkey !== pubkey) return null;
                if (sw && sw.status === 'armed') {
                    const due = nowSec() + sw.period * D().DAY;
                    let body = { remind: this._dsRemind(due) };
                    if (D().needsResign(sw, due, { local: !!this.privkey, loginAt: this.remotePanicLoginAt() })) {
                        try {
                            const note = sw.count ? await this._dsOpenNote(sw) : null;
                            const known = note ? note.chats.filter((c) => c.t === 'dm' || this.groupConversations.has(c.k)) : [];
                            if (!sw.count || known.length) {
                                body = Object.assign(await this._dsPayload({ message: sw.count > 0, text: note ? note.text : '', chats: known, devices: sw.devices }, due), { rev: sw.rev });
                            }
                        } catch (_) { body = { remind: this._dsRemind(due) }; }
                    }
                    if (this.pubkey !== pubkey) return null;
                    let data;
                    try { data = await this._dsApi('switch-checkin', body); } catch (e) {
                        if (!body.rev) throw e;
                        data = await this._dsApi('switch-checkin', { remind: this._dsRemind(due) });
                    }
                    sw = D().fromServer(data.switch);
                }
                if (this.pubkey !== pubkey) return null;
                this._dsWrite({ last: nowSec(), on: !!(sw && sw.status === 'armed') });
                if (sw && sw.status === 'fired' && mem.told !== sw.firedAt) {
                    this._dsWrite({ told: sw.firedAt });
                    if (typeof this.showToast === 'function') this.showToast(this._vt("Your dead man's switch went off on {date}. It is off now.", { date: this._dsDate(sw.firedAt) }));
                }
                return sw;
            } catch (_) { return null; } finally { this._dsBusy = false; }
        },

        async openDeadSwitchSettings() {
            const o = this._vaultOverlay();
            o.box.parentNode.setAttribute('data-sheet', '');
            o.box.parentNode.id = 'deadSwitchModal';
            const t = (s, v) => this._vt(s, v);
            const make = (tag, cls, text) => {
                const el = document.createElement(tag);
                if (cls) el.className = cls;
                if (text != null) el.textContent = text;
                return el;
            };
            const paint = (parts, buttons) => {
                o.box.textContent = '';
                o.box.appendChild(make('div', 'modal-header', t("Dead man's switch")));
                const body = make('div', 'modal-body');
                parts.forEach((p) => body.appendChild(p));
                const status = make('p', 'form-hint nm-vault-status');
                status.id = 'deadSwitchStatus';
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
                return { status: (m) => { status.textContent = m || ''; }, lock: (on) => { o.box.querySelectorAll('button, input, select, textarea').forEach((el) => { el.disabled = on; }); } };
            };
            const text = (s, v) => make('p', 'form-hint nm-vault-text', t(s, v));
            const close = { id: 'deadSwitchClose', text: t('Close'), close: true, run: o.close };
            const pubkey = this.pubkey;
            const errText = (e) => t((e && ERRORS[e.code]) || "That didn't work. Check your connection and try again.");
            const periodName = (n) => (n === 180 ? t('6 months') : t('{n} days', { n }));

            const tick = (id, label, hint, on) => {
                const g = make('div', 'form-group');
                const l = make('label', 'setting-toggle-row');
                const s = make('span', 'form-label', t(label));
                const sw = make('span', 'nym-switch');
                const i = make('input');
                i.type = 'checkbox';
                i.setAttribute('role', 'switch');
                i.id = id;
                i.checked = on;
                const track = make('span', 'nym-switch-track');
                track.setAttribute('aria-hidden', 'true');
                track.appendChild(make('span', 'nym-switch-thumb'));
                sw.append(i, track);
                l.append(s, sw);
                const h = make('div', 'form-hint', t(hint));
                h.id = id + 'Hint';
                i.setAttribute('aria-describedby', h.id);
                g.append(l, h);
                return { g, i };
            };

            const form = (sw, note) => {
                const local = !!this.privkey;
                const period = make('div', 'form-group');
                const pl = make('label', 'form-label', t('Goes off after'));
                pl.htmlFor = 'deadSwitchPeriod';
                const ps = make('select', 'form-select');
                ps.id = 'deadSwitchPeriod';
                for (const n of D().PERIODS) {
                    const op = make('option', '', periodName(n));
                    op.value = String(n);
                    ps.appendChild(op);
                }
                ps.value = String(sw ? sw.period : D().DEFAULT_PERIOD);
                period.append(pl, ps, make('div', 'form-hint', t('Every time you open Nymchat with this identity and an internet connection, the countdown starts again.')));

                const msg = tick('deadSwitchMessage', 'Send a message', 'Goes to the chats you pick. We can\'t read it, but our server has to know who it is for.', !!(note && note.chats.length));
                const picked = new Set((note ? note.chats : []).map((c) => c.t + c.k));
                const box = make('div', 'form-group ds-message');
                const ta = make('textarea', 'form-input');
                ta.id = 'deadSwitchText';
                ta.maxLength = D().MAX_TEXT;
                ta.rows = 4;
                ta.value = note ? note.text : '';
                ta.setAttribute('aria-label', t('Message'));
                ta.placeholder = t('Message');
                const find = make('input', 'form-input');
                find.type = 'text';
                find.id = 'deadSwitchSearch';
                find.placeholder = t('Search conversations…');
                find.setAttribute('aria-label', find.placeholder);
                find.autocomplete = 'off';
                const list = make('div', 'fwd-list ds-chats');
                const count = make('div', 'form-hint');
                const chats = this.deadSwitchChats();
                const draw = () => {
                    const f = find.value.trim().toLowerCase();
                    list.textContent = '';
                    const rows = chats.filter((r) => !f || r.label.toLowerCase().includes(f));
                    if (!rows.length) list.appendChild(make('div', 'ct-empty', t('No conversations')));
                    for (const r of rows) {
                        const id = r.chat.t + r.chat.k;
                        const row = make('label', 'fwd-row');
                        const c = make('input');
                        c.type = 'checkbox';
                        c.checked = picked.has(id);
                        c.disabled = !c.checked && picked.size >= D().MAX_CHATS;
                        c.addEventListener('change', () => { if (c.checked) picked.add(id); else picked.delete(id); draw(); });
                        const ic = make('span', 'fwd-row-icon');
                        ic.innerHTML = r.icon;
                        const lb = make('span', 'fwd-row-label');
                        lb.innerHTML = r.html || this.escapeHtml(r.label);
                        row.append(c, ic, lb);
                        list.appendChild(row);
                    }
                    count.textContent = t('{n} of {max} chats picked', { n: picked.size, max: D().MAX_CHATS });
                };
                find.addEventListener('input', draw);
                draw();
                box.append(ta, find, list, count);
                const show = () => box.classList.toggle('nm-hidden', !msg.i.checked);
                msg.i.addEventListener('change', show);
                show();
                if (!local) { msg.i.checked = false; msg.i.disabled = true; show(); }

                const data = tick('deadSwitchData', "Delete my data from Nymchat's server", 'Synced settings, your profile and the message backup. Nymbot credits and shop items stay.', !!(sw && sw.data));
                const dev = tick('deadSwitchDevices', 'Erase this identity from my devices', 'Each device erases it the next time it connects. Save your nsec and recovery code first, or you lose the identity for good.', !!(sw && sw.devices));
                const parts = [
                    text("If you stop opening Nymchat, our server does what you choose here. Nymbot sends you two reminders first."),
                    period, msg.g, box
                ];
                if (!local) parts.push(text('Messages need your key on this device, so they are not available with a remote signer or browser extension.'));
                parts.push(data.g, dev.g, text('Using only the mesh without internet does not restart the countdown, and neither does using another identity.'));
                const save = async () => {
                    const f = {
                        period: Number(ps.value), message: msg.i.checked, text: ta.value, data: data.i.checked, devices: dev.i.checked,
                        chats: chats.map((r) => r.chat).filter((c) => picked.has(c.t + c.k)).concat((note ? note.chats : []).filter((c) => picked.has(c.t + c.k)))
                    };
                    f.chats = D().cleanChats(f.chats);
                    const bad = D().formError(f);
                    if (bad) { ui.status(t(bad)); return; }
                    ui.status('');
                    if ((f.data || f.devices) && !(await this._vaultConfirm(t("If you don't open Nymchat for {time}, this happens without asking you again and can't be undone.", { time: periodName(f.period) }), { title: t("Turn on the dead man's switch?"), okLabel: t('Turn on'), danger: true }))) return;
                    ui.lock(true);
                    try {
                        const due = nowSec() + f.period * D().DAY;
                        const body = Object.assign(await this._dsPayload(f, due), { period: f.period, data: f.data, rev: sw ? sw.rev : 0 });
                        if (f.message) body.note = await this._slEncryptNote(D().noteJson(f.text, f.chats));
                        if (this.pubkey !== pubkey) { o.close(); return; }
                        const next = D().fromServer((await this._dsApi('switch-set', body)).switch);
                        this._dsWrite({ last: nowSec(), on: true });
                        view(next, f.message ? { text: f.text, chats: f.chats } : null);
                    } catch (e) {
                        ui.lock(false);
                        if (!local) msg.i.disabled = true;
                        if (e && e.code === 'rev') { await load(errText(e)); return; }
                        ui.status(errText(e));
                    }
                };
                const back = sw ? { id: 'deadSwitchCancel', text: t('Cancel'), run: () => view(sw, note) } : Object.assign({}, close, { text: t('Cancel') });
                const ui = paint(parts, [back, { id: 'deadSwitchSave', text: sw ? t('Save') : t('Turn on'), cls: 'send-btn', run: save }]);
            };

            const view = (sw, note) => {
                const does = make('ul', 'form-hint nm-vault-text ds-does');
                if (sw.count) does.appendChild(make('li', '', note ? t(note.chats.length === 1 ? 'Sends your message to 1 chat' : 'Sends your message to {n} chats', { n: note.chats.length }) : t('Sends your message')));
                if (sw.data) does.appendChild(make('li', '', t("Deletes your data from Nymchat's server")));
                if (sw.devices) does.appendChild(make('li', '', t('Erases this identity from your devices')));
                const ui = paint([text('The switch is on. It goes off on {date} unless you open Nymchat with this identity before then.', { date: this._dsDate(sw.due) }), does], [
                    close,
                    { id: 'deadSwitchOff', text: t('Turn off'), run: async () => {
                        ui.lock(true);
                        try {
                            await this._dsApi('switch-off');
                            this._dsWrite({ on: false });
                            form(null, null);
                        } catch (e) { ui.lock(false); ui.status(errText(e)); }
                    } },
                    { id: 'deadSwitchEdit', text: t('Change'), cls: 'send-btn', run: () => form(sw, note) }
                ]);
                return ui;
            };

            const load = async (msg) => {
                paint([text('Loading…')], [close]);
                let sw;
                try { sw = D().fromServer((await this._dsApi('switch-get')).switch); } catch (e) {
                    paint([text(ERRORS.off)], [close]);
                    return;
                }
                const note = sw && sw.status === 'armed' ? await this._dsOpenNote(sw) : null;
                if (sw && sw.status === 'armed') { const ui = view(sw, note); if (msg) ui.status(msg); return; }
                form(null, null);
                if (sw) o.box.querySelector('.modal-body').prepend(text("Your dead man's switch went off on {date}. It is off now.", { date: this._dsDate(sw.firedAt) }));
            };
            await load('');
        },

        deadSwitchStart() {
            if (this._dsStarted) return;
            this._dsStarted = true;
            setInterval(() => { this.deadSwitchCheckIn(); }, 10 * 60 * 1000);
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.deadSwitchCheckIn(); });
            window.addEventListener('online', () => setTimeout(() => this.deadSwitchCheckIn(), 2000));
            this.deadSwitchCheckIn();
        }
    });

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        let tries = 0;
        const boot = () => {
            const n = window.nym;
            if (n && n.pubkey && n.connected && typeof n._storageApiRequest === 'function') n.deadSwitchStart();
            else if (++tries < 600) setTimeout(boot, 1000);
        };
        setTimeout(boot, 4000);
    }
})();
