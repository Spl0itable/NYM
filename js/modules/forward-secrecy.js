(function () {
    const LS_KEY = 'nym_fs_chain';
    const KEEP_KEY = 'nym_keep_server_history';
    const STRICT_KEY = 'nym_fs_strict';
    const KEEP_DAYS = 14, STRICT_DAYS = 2, SEND_BACK = 8, SEND_AHEAD = 2, MAX_CHAINS = 4;
    const DAY_MS = 86400000;
    const RESYNC_MS = 12 * 3600000, RETRY_MS = 5 * 60000, TICK_MS = 15 * 60000, SETTLE_MS = 10 * 60000;
    const KEEP_FLUSH_MS = 4000, KEEP_BATCH = 50, KEEP_MAX = 600, FRESHEN_MAX = 60;
    const HISTORY_ROW = /^nymchat-(history-|notifications)/;

    const NC = () => window.NymCrypto;

    function trim(chains, today, keep = KEEP_DAYS) {
        const out = [];
        for (const c of chains) {
            if (!NC().fsIsChain(c) || out.some((o) => o.g === c.g)) continue;
            if (c.x && today - c.x > keep) continue;
            out.push(c);
        }
        return out.slice(0, MAX_CHAINS);
    }

    function merge(remote, mine, today) {
        const here = trim(mine || [], today);
        const there = trim(remote || [], today);
        if (!there.length) return here;
        const out = there.map((c) => {
            const own = here.find((m) => m.g === c.g);
            const pick = own && own.d < c.d ? own : c;
            const next = { g: pick.g, d: pick.d, c: pick.c };
            if (c.x) next.x = c.x;
            return next;
        });
        for (const m of here) if (!out.some((c) => c.g === m.g)) out.push({ ...m, x: m.x || today });
        if (out[0].x) delete out[0].x;
        return out.slice(0, MAX_CHAINS);
    }

    function advanceAll(chains, today, keep = KEEP_DAYS) {
        return trim(chains, today, keep).map((c) => NC().fsAdvance(c, today - keep));
    }

    function rowFor(chains, remote, today, keep) {
        return advanceAll(chains, today, keep).map((c) => {
            const there = (remote || []).find((r) => r.g === c.g);
            return there && there.d > c.d && there.d <= today ? NC().fsAdvance(c, there.d) : c;
        });
    }

    const sameChains = (a, b) => a.length === b.length && a.every((c, i) => c.g === b[i].g && c.d === b[i].d && (c.x || 0) === (b[i].x || 0));

    function readPublic(raw) {
        try {
            if (!raw || !Number.isInteger(raw.d) || raw.d < 0 || raw.d >= 1000000 || !/^[0-9a-f]{64}$/.test(raw.x)) return null;
            const k = NC()._b64uDecode(raw.k);
            return k.length === 1184 ? { d: raw.d, k, x: raw.x } : null;
        } catch (_) { return null; }
    }

    window.NymForwardSecrecy = { LS_KEY, KEEP_KEY, STRICT_KEY, KEEP_DAYS, STRICT_DAYS, SEND_BACK, SEND_AHEAD, merge, advanceAll, rowFor, readPublic, sameChains };

    Object.assign(NYM.prototype, {
        _fsMap() {
            let raw = null;
            try { raw = typeof window.nymSecretGet === 'function' ? window.nymSecretGet(LS_KEY) : localStorage.getItem(LS_KEY); } catch (_) { }
            try { const m = JSON.parse(raw || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch (_) { return {}; }
        },

        _fsWriteMap(map) {
            const empty = !Object.keys(map).length;
            try {
                if (empty) { if (typeof window.nymSecretRemove === 'function') window.nymSecretRemove(LS_KEY); else localStorage.removeItem(LS_KEY); }
                else if (typeof window.nymSecretSet === 'function') window.nymSecretSet(LS_KEY, JSON.stringify(map));
                else localStorage.setItem(LS_KEY, JSON.stringify(map));
            } catch (_) { }
        },

        fsChains() {
            if (!this.pubkey) return [];
            if (this._fsMem && this._fsMem.pk === this.pubkey) return this._fsMem.chains;
            const e = this._fsMap()[this.pubkey];
            const chains = NC() && NC().fsIsChain && e && Array.isArray(e.chains) ? e.chains.filter((c) => NC().fsIsChain(c)) : [];
            if (chains.length) this._fsMem = { pk: this.pubkey, chains };
            return chains;
        },

        _fsStore(chains) {
            const map = this._fsMap();
            map[this.pubkey] = { chains };
            this._fsWriteMap(map);
            this._fsMem = { pk: this.pubkey, chains };
            this._fsKeyCache = null;
        },

        fsWipe() {
            this._fsReset();
            this._fsWriteMap({});
        },

        fsForget(pubkey) {
            const map = this._fsMap();
            if (!pubkey || !map[pubkey]) return;
            delete map[pubkey];
            this._fsWriteMap(map);
        },

        _fsReset() {
            this._fsMem = null;
            this._fsKeyCache = null;
            this._fsSyncedPk = null;
            this._fsSyncedAt = 0;
            this._fsTriedAt = 0;
            this._fsKeptIds = null;
            this._fsKeepQueue = null;
            clearTimeout(this._fsKeepTimer);
            this._fsKeepTimer = null;
        },

        fsCan() {
            return !!(NC() && NC().fsNewChain && this.pubkey && this.pqHasRoot && this.pqHasRoot() && this.pqRootSettled() && !this.pqRootLocked()
                && this._pmArchiveAllowed && this._pmArchiveAllowed());
        },

        fsSynced() { return !!this.pubkey && this._fsSyncedPk === this.pubkey; },

        fsToday() {
            const now = Number.isFinite(this._fsSkewMs) ? Date.now() + this._fsSkewMs
                : (typeof this._serverNowSec === 'function' ? this._serverNowSec() * 1000 : Date.now());
            return Math.floor(now / DAY_MS);
        },

        _fsDevicesOk() {
            const a = this._pqSelfAnnouncement;
            const now = Math.floor(Date.now() / 1000);
            const self = this._pqDeviceId();
            const list = typeof this._pqRoster === 'function' ? this._pqRoster() : (a && Array.isArray(a.devices) ? a.devices : []);
            return !list.some((d) => d && d.id !== self && now - (d.ts || 0) < 30 * 86400 && d.fs !== 1);
        },

        fsActive() {
            return this.fsCan() && this.fsChains().length > 0 && this._fsDevicesOk() && !!this.pqSelfKeyFor();
        },

        _fsDay(chain, day) {
            if (day < chain.d) return null;
            const cache = this._fsKeyCache || (this._fsKeyCache = new Map());
            const id = chain.g + ':' + day;
            let k = cache.get(id);
            if (!k) {
                try { k = NC().fsDayKeys(chain, day); } catch (_) { return null; }
                cache.set(id, k);
                if (cache.size > 40) cache.delete(cache.keys().next().value);
            }
            return k;
        },

        fsSelfPublic() {
            if (!this.fsActive()) return null;
            const chain = this.fsChains()[0];
            const k = this._fsDay(chain, Math.max(chain.d, this.fsToday()));
            return k ? { d: k.d, k: k.kemPk, x: k.pk } : null;
        },

        fsAnnounce() {
            const p = this.fsSelfPublic();
            return p ? { d: p.d, k: NC()._b64uEncode(p.k), x: p.x } : null;
        },

        fsKeyFor(pubkey) {
            try {
                if (!pubkey || !NC() || !NC().pq3Seal) return null;
                if (pubkey === this.pubkey) return this.fsSelfPublic();
                if (!this.pqLayeredKeyFor(pubkey)) return null;
                const fs = this._pqEntry(pubkey).fs;
                const today = this.fsToday();
                return fs && fs.d >= today - SEND_BACK && fs.d <= today + SEND_AHEAD ? fs : null;
            } catch (_) { return null; }
        },

        fsPeerStale(pubkey) {
            if (!pubkey || pubkey === this.pubkey) return false;
            const e = this._pqEntry(pubkey);
            return !!(e && e.fs && e.fs.d < this.fsToday() - 1);
        },

        async fsFreshenPeers(pubkeys) {
            const stale = (pubkeys || []).filter((pk) => this.fsPeerStale(pk)).slice(0, FRESHEN_MAX);
            if (stale.length) await Promise.all(stale.map((pk) => Promise.resolve(this.ensurePqAnnouncement(pk)).catch(() => { })));
        },

        fsKeysFor(content) {
            if (!NC() || !NC().isPq3Payload || !NC().isPq3Payload(content)) return null;
            const day = NC().pq3Day(content);
            return day < 0 || day > this.fsToday() + 40 ? [] : this.fsChains().map((c) => this._fsDay(c, day)).filter(Boolean);
        },

        fsMissing(content) {
            const chain = this.fsChains()[0];
            const day = NC().pq3Day(content);
            if (!chain || day < chain.d || day > this.fsToday() + SEND_AHEAD) return false;
            if (Date.now() - (this._fsTriedAt || 0) >= RETRY_MS) this.fsSync(true);
            return true;
        },

        async _fsOpenRow(blob) {
            const plain = await this._decryptSettingsBlob(blob);
            if (!plain) return null;
            try {
                const o = JSON.parse(plain);
                const chains = o && o.v === 1 && Array.isArray(o.chains) ? o.chains.filter((c) => NC().fsIsChain(c)) : [];
                return chains.length ? chains : null;
            } catch (_) { return null; }
        },

        fsSync(force) {
            if (this._fsSyncing) return this._fsSyncing;
            if (!this.fsCan() || !this.pqSelfKeyFor()) return Promise.resolve(false);
            const now = Date.now();
            if (!force && (this.fsSynced() ? now - this._fsSyncedAt < RESYNC_MS : now - (this._fsTriedAt || 0) < RETRY_MS)) return Promise.resolve(this.fsSynced());
            this._fsTriedAt = now;
            const pk = this.pubkey;
            this._fsSyncing = this._fsSyncRun(pk).catch(() => false).finally(() => { this._fsSyncing = null; });
            return this._fsSyncing;
        },

        async _fsSyncRun(pk) {
            if (!this._pqSelfAnnouncement) await Promise.resolve(this.ensurePqAnnouncement(pk)).catch(() => { });
            if (this.pubkey !== pk) return false;
            let got = await this._storageApiRequest('settings-fs-get', {});
            for (let i = 0; i < 4; i++) {
                if (this.pubkey !== pk || !got || !Number.isFinite(got.now)) return false;
                this._fsSkewMs = got.now - Date.now();
                const today = this.fsToday();
                const remote = got.blob ? await this._fsOpenRow(got.blob) : null;
                if (this.pubkey !== pk) return false;
                if (got.blob && !remote && !this.privkey) return false;
                let chains = merge(remote, this.fsChains(), today);
                if (!chains.length) chains = [NC().fsNewChain(today)];
                if (!chains.every((c) => this.fsChains().some((o) => o.g === c.g))) this._fsGained = true;
                this._fsStore(chains);
                const row = rowFor(chains, remote, today, this.fsKeepDays());
                if (remote && sameChains(row, remote)) return this._fsSyncDone(pk);
                const blob = await this._encryptSettingsBlob(JSON.stringify({ v: 1, chains: row }));
                if (!blob || !NC().isPq2Payload(blob) || this.pubkey !== pk) return false;
                got = await this._storageApiRequest('settings-fs-set', { blob, prev: got.updatedAt || 0 });
                if (got && got.ok) return this.pubkey === pk && this._fsSyncDone(pk);
                if (!got || !got.conflict) return false;
            }
            return false;
        },

        _fsSyncDone(pk) {
            const first = this._fsSyncedPk !== pk;
            this._fsSyncedPk = pk;
            this._fsSyncedAt = Date.now();
            if (first) {
                this._fsReadyAt = Date.now();
                this._fsRestoreKeep().catch(() => { });
            }
            if (first || this._fsGained) {
                this._fsGained = false;
                if (typeof this._pmRetryHeld === 'function') this._pmRetryHeld().catch(() => { });
            }
            if (!this._fsTimer) this._fsTimer = setInterval(() => this._fsTick(), TICK_MS);
            this._fsAnnounceIfStale();
            return true;
        },

        _fsAnnounceIfStale() {
            const p = this.fsSelfPublic();
            const a = this._pqSelfAnnouncement;
            if (!p || (a && a.fs && a.fs.d === p.d && a.fs.x === p.x)) return;
            if (a && a.fs && a.fs.d >= p.d && a.fs.x !== p.x && Date.now() - (this._fsTriedAt || 0) >= RETRY_MS) {
                this.fsSync(true);
                return;
            }
            this.publishPqAnnouncement();
        },

        async _fsTick() {
            if (!this.fsSynced() || !this.fsCan()) return;
            await this.fsSync();
            this._fsAnnounceIfStale();
            this._fsAdvance();
            if (!this.keepsServerHistory()) this._fsForgetServer().catch(() => { });
            this._fsFlushKeep();
        },

        _fsAdvance() {
            const done = this._pmPassDone;
            if (!this.fsSynced() || !Number.isFinite(this._fsSkewMs) || Date.now() - (this._fsReadyAt || 0) < SETTLE_MS) return false;
            if (!done || done.pk !== this.pubkey || this._pmD1Missed) return false;
            const today = this.fsToday();
            const chains = this.fsChains();
            const next = advanceAll(chains, today, this.fsKeepDays());
            if (!next.length || sameChains(next, chains)) return false;
            this._fsStore(next);
            return true;
        },

        fsStrict() {
            try { return localStorage.getItem(STRICT_KEY) === 'true'; } catch (_) { return false; }
        },

        fsKeepDays() { return this.fsStrict() ? STRICT_DAYS : KEEP_DAYS; },

        serverHistoryChoice() {
            try { return localStorage.getItem(KEEP_KEY) !== 'false'; } catch (_) { return true; }
        },

        keepsServerHistory() { return !this.fsStrict() && this.serverHistoryChoice(); },

        fsRenderToggles() {
            const strict = this.fsStrict();
            const box = document.getElementById('strictForwardSecrecyToggle');
            if (box) box.checked = strict;
            const keep = document.getElementById('keepServerHistoryToggle');
            if (keep) { keep.checked = this.keepsServerHistory(); keep.disabled = strict; }
            this.fsRenderStatus();
        },

        setKeepsServerHistory(on, fromSync) {
            const kept = this.keepsServerHistory();
            const changed = on !== this.serverHistoryChoice();
            if (changed) {
                try { if (on) localStorage.removeItem(KEEP_KEY); else localStorage.setItem(KEEP_KEY, 'false'); } catch (_) { }
            }
            this.fsRenderToggles();
            if (!changed) return;
            this._fsHistoryChanged(kept);
            if (!fromSync && typeof this.notePrefChanged === 'function') this.notePrefChanged('keepServerHistory');
        },

        _fsHistoryChanged(kept) {
            if (!kept || this.keepsServerHistory()) return;
            this._fsForgetAt = 0;
            this._fsForgetServer().catch(() => { });
        },

        setStrictForwardSecrecy(on, fromSync) {
            const kept = this.keepsServerHistory();
            const changed = on !== this.fsStrict();
            if (changed) {
                try { if (on) localStorage.setItem(STRICT_KEY, 'true'); else localStorage.removeItem(STRICT_KEY); } catch (_) { }
            }
            this.fsRenderToggles();
            if (!changed) return;
            this._fsHistoryChanged(kept);
            this._fsApplyKeepDays().catch(() => { });
            if (fromSync) return;
            if (typeof this.notePrefChanged === 'function') this.notePrefChanged('strictForwardSecrecy');
            if (on) this.setKeepsServerHistory(false);
        },

        async _fsApplyKeepDays() {
            if (this._fsSyncing) await this._fsSyncing;
            this._fsSyncedAt = 0;
            if (await this.fsSync(true)) this._fsAdvance();
        },

        async onStrictForwardSecrecyChange(on) {
            if (on) {
                const t = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
                let body = t('Every device you use will delete each key after two days instead of two weeks. A message that takes more than two days to reach you may not open.');
                if (this.keepsServerHistory()) body += ' ' + this._fsForgetText(t);
                const ok = await window.showAppConfirm(body, { title: t('Turn on strict forward secrecy?'), okLabel: t('Turn on'), danger: true });
                if (!ok) { this.fsRenderToggles(); return; }
            }
            this.setStrictForwardSecrecy(on);
        },

        _fsForgetText(t) {
            let body = t("Your old private messages and saved group history will be deleted from Nymchat's server. They stay on the devices that already have them, but a new device will start empty.");
            if (this.settings && this.settings.cachePMs === false) body += ' ' + t("This device isn't set to keep messages either, so they will be gone when you close Nymchat.");
            return body;
        },

        async onKeepServerHistoryChange(on) {
            if (!on) {
                const t = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
                const ok = await window.showAppConfirm(this._fsForgetText(t), { title: t('Remove history from the server?'), okLabel: t('Remove history'), danger: true });
                if (!ok) {
                    const box = document.getElementById('keepServerHistoryToggle');
                    if (box) box.checked = true;
                    return;
                }
            }
            this.setKeepsServerHistory(on);
        },

        fsRenderStatus() {
            const el = document.getElementById('fsStatus');
            if (!el) return;
            const t = (s) => (typeof this.uiText === 'function' ? this.uiText(s) : s);
            const on = this.fsActive();
            el.classList.toggle('pq-status-active', on);
            el.textContent = on
                ? (this.fsStrict()
                    ? t("Active with other Nymchat users. Messages are locked with a new key every day, and each key is deleted after two days. After that, a saved copy of a message can't be opened, even with your keys.")
                    : t("Active with other Nymchat users. Messages are locked with a new key every day, and each key is deleted after two weeks. After that, a saved copy of a message can't be opened, even with your keys."))
                : (this.fsSynced() && !this._fsDevicesOk()
                    ? t('Waiting for your other devices. Update Nymchat on every device you use and it turns on by itself.')
                    : t('Turns on by itself once this device has your recovery code and has reached the server.'));
        },

        async _fsForgetServer() {
            if (!this._pmArchiveAllowed || !this._pmArchiveAllowed()) return;
            if (Date.now() - (this._fsForgetAt || 0) < DAY_MS) return;
            this._fsForgetAt = Date.now();
            const pk = this.pubkey;
            const before = (this.fsToday() - KEEP_DAYS) * 86400;
            try {
                for (let i = 0; i < 50; i++) {
                    const r = await this._storageApiRequest('pm-forget', { before });
                    if (this.pubkey !== pk || this.keepsServerHistory()) return;
                    if (!r || !r.more) break;
                }
                const have = typeof this._settingsHaveFor === 'function' ? this._settingsHaveFor(pk) : null;
                const rows = Object.keys(have || {}).concat([await this._d1Category('nymchat-notifications')]);
                for (const category of rows) {
                    if (this.pubkey !== pk || this.keepsServerHistory()) return;
                    await this._storageApiRequest('settings-delete', { category });
                }
                this._clearSettingsContentHashes(rows);
                if (typeof this._settingsHaveCommit === 'function') this._settingsHaveCommit(pk, {}, []);
            } catch (_) { this._fsForgetAt = 0; }
        },

        fsRowPlan(dTag) {
            if (!HISTORY_ROW.test(String(dTag))) return '';
            if (!this.keepsServerHistory()) return 'skip';
            return this.fsActive() ? 'server' : '';
        },

        fsNoteSeal(wrap, seal) {
            if (!this._fsSeals) this._fsSeals = new WeakMap();
            this._fsSeals.set(wrap, seal);
        },

        fsKeep(event, seal) {
            if (!event || !NC().isPq3Payload(event.content) || !this._pmArchiveAllowed()) return;
            if (!event.tags.some((t) => t[0] === 'p' && t[1] === this.pubkey)) return;
            const kem = this.pqSelfKeyFor();
            if (!kem) return;
            const done = this._fsKeptIds || (this._fsKeptIds = new Set());
            if (done.has(event.id)) return;
            let from = seal || (this._fsSeals && this._fsSeals.get(event));
            if (!from && this.privkey) {
                const res = NC().unwrapGiftWrap(event, this.pqUnwrapCandidates([this.privkey], event.content));
                from = res && res.seal;
            }
            if (!from) return;
            let kept;
            try { kept = NC().fsKeepWrap(event, from, kem); } catch (_) { return; }
            done.add(event.id);
            if (done.size > 6000) this._fsKeptIds = new Set(Array.from(done).slice(-4000));
            const q = this._fsKeepQueue || (this._fsKeepQueue = []);
            q.push({ id: event.id, event: kept });
            while (q.length > KEEP_MAX) q.shift();
            this._fsPersistKeep();
            this._fsArmKeep();
        },

        _fsArmKeep(ms) {
            if (this._fsKeepTimer) return;
            this._fsKeepTimer = setTimeout(() => { this._fsKeepTimer = null; this._fsFlushKeep(); }, ms || KEEP_FLUSH_MS);
        },

        async _fsPersistKeep() {
            if (typeof this._cachePut !== 'function') return;
            const items = this._fsKeepQueue || [];
            try {
                if (items.length) await this._cachePut('meta', { key: 'fsKeepQueue', pubkey: this.pubkey, items });
                else if (typeof this._cacheDelete === 'function') await this._cacheDelete('meta', 'fsKeepQueue');
            } catch (_) { }
        },

        async _fsRestoreKeep() {
            if (typeof this._cacheGetAll !== 'function') return;
            const pk = this.pubkey;
            const row = ((await this._cacheGetAll('meta')) || []).find((m) => m && m.key === 'fsKeepQueue');
            if (!row || row.pubkey !== pk || this.pubkey !== pk || !Array.isArray(row.items) || !row.items.length) return;
            const q = this._fsKeepQueue || (this._fsKeepQueue = []);
            for (const it of row.items) if (it && it.event && !q.some((x) => x.id === it.id)) q.push(it);
            this._fsArmKeep();
        },

        async _fsFlushKeep() {
            const q = this._fsKeepQueue;
            if (!q || !q.length || this._fsKeepBusy) return;
            if (!this.keepsServerHistory()) { q.length = 0; this._fsPersistKeep(); return; }
            this._fsKeepBusy = true;
            const items = q.slice(0, KEEP_BATCH);
            let ok = false;
            try {
                const r = await this._storageApiRequest('pm-keep', { items });
                ok = !!(r && r.ok);
            } catch (_) { }
            this._fsKeepBusy = false;
            if (this._fsKeepQueue !== q) return;
            if (ok) { q.splice(0, items.length); this._fsPersistKeep(); }
            if (q.length) this._fsArmKeep(ok ? KEEP_FLUSH_MS : 60000);
        },

        fsAlias(event) {
            const o = event && Array.isArray(event.tags) ? event.tags.find((t) => Array.isArray(t) && t[0] === 'o') : null;
            return o && /^[0-9a-f]{64}$/.test(o[1]) ? Object.assign({}, event, { id: o[1] }) : event;
        }
    });
})();
