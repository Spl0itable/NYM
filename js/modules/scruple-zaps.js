(function () {
    const K = () => window.NymScrupleToken;
    const HEX64 = /^[0-9a-f]{64}$/;
    const CHANNEL_KINDS = ['20000', '23333'];
    const FOUND_MS = 10 * 60 * 1000;
    const MISSING_MS = 60 * 1000;
    const ASK_MS = 5000;
    const SEEN_MAX = 2000;
    const TREES_MAX = 24;
    const OPEN_AGAIN_MS = 30 * 60 * 1000;

    const tagOf = (ev, name) => ((ev && ev.tags) || []).find((t) => Array.isArray(t) && t[0] === name && t[1]);

    Object.assign(NYM.prototype, {
        _scrupleZapPlace(messageId) {
            if (!messageId) return {};
            if (this.inPMMode) return { inGroup: this.currentGroup || null, inChat: this.currentGroup ? null : this.currentPM || null };
            const geo = this.currentGeohash || null;
            const mesh = typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(geo || this.currentChannel);
            return { public: !mesh && HEX64.test(messageId), kind: geo ? String(this.channelWire(geo).kind) : '20000', geohash: geo, channel: this.currentChannel || null };
        },

        _zapTargetFor(messageId, pubkey, nym) {
            const base = typeof this.stripPubkeySuffix === 'function' ? this.stripPubkeySuffix(nym || '') : nym;
            const name = (base || this.getNymFromPubkey(pubkey)) + (/^mesh:/.test(pubkey) || !window.NymSuffix ? '' : window.NymSuffix.suffixOf(pubkey));
            return Object.assign({ pm: pubkey, name, messageId: messageId || null }, this._scrupleZapPlace(messageId));
        },

        _zapSeenLine(zap) {
            return zap.messageId && zap.inGroup
                ? 'It goes to them in a private message, even over the mesh. Everyone in this group sees the zap under the message.'
                : 'It goes to them in a private message, even over the mesh. Nobody else sees who you zapped or how much.';
        },

        scrupleCanZap(pubkey) {
            return !!(pubkey && pubkey !== this.pubkey && this._scruplePocket()
                && !(typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pubkey))
                && !(this.blockedUsers && this.blockedUsers.has(pubkey))
                && !this._ecashTooLongFor(pubkey));
        },

        openScrupleZap(messageId, pubkey, nym, comment) {
            if (!this.scrupleCanZap(pubkey)) return false;
            this.openScruple({ to: 'send', zap: this._zapTargetFor(messageId, pubkey, nym), note: comment || '' });
            return true;
        },

        openPocketZap(messageId, pubkey, nym) {
            const btc = typeof this.ecashCanZap === 'function' && this.ecashCanZap(pubkey);
            const xsl = this.scrupleCanZap(pubkey);
            if (!btc && !xsl) return false;
            if (!xsl) return this.openEcashZap(messageId, pubkey, nym);
            if (!btc) return this.openScrupleZap(messageId, pubkey, nym);
            this.openPocket({ to: 'send', zap: this._zapTargetFor(messageId, pubkey, nym) });
            return true;
        },

        zapWithScruple() {
            const z = this.currentZapTarget;
            if (!z || z.isBotCreditPurchase) return;
            const comment = (document.getElementById('zapComment').value || '').trim();
            this.closeZapModal();
            this.openScrupleZap(z.messageId, z.recipientPubkey, z.recipientNym, comment);
        },

        handleScrupleConfig(event) {
            if (!event || event.kind !== K().CONFIG_KIND || !HEX64.test(String(event.pubkey || ''))) return;
            const all = this._scrupleConfigs || (this._scrupleConfigs = new Map());
            const had = all.get(event.pubkey);
            if (had && had.stamp > event.created_at) return;
            all.set(event.pubkey, { stamp: event.created_at, at: Date.now(), config: K().readConfig(event) });
            if (all.size > SEEN_MAX) all.delete(all.keys().next().value);
            const asked = this._scrupleAsked && this._scrupleAsked.get(event.pubkey);
            if (asked) asked.found();
        },

        scrupleConfigOf(pubkey) {
            if (!HEX64.test(String(pubkey || ''))) return Promise.resolve(null);
            const all = this._scrupleConfigs || (this._scrupleConfigs = new Map());
            const asked = this._scrupleAsked || (this._scrupleAsked = new Map());
            const had = all.get(pubkey);
            if (had && Date.now() - had.at < (had.config ? FOUND_MS : MISSING_MS)) return Promise.resolve(had.config);
            if (asked.has(pubkey)) return asked.get(pubkey).wait;
            const ask = {};
            ask.wait = new Promise((done) => {
                const subId = 'sc-cfg-' + Math.random().toString(36).slice(2, 9);
                let timer = 0;
                const end = () => {
                    clearTimeout(timer);
                    asked.delete(pubkey);
                    try { this.sendToRelay(['CLOSE', subId]); } catch (_) { }
                    const now = all.get(pubkey);
                    if (!now) all.set(pubkey, { stamp: 0, at: Date.now(), config: null });
                    else now.at = Date.now();
                    done(now ? now.config : null);
                };
                ask.found = () => { clearTimeout(timer); timer = setTimeout(end, 400); };
                timer = setTimeout(end, ASK_MS);
                try { this.sendToRelay(['REQ', subId, { kinds: [K().CONFIG_KIND], authors: [pubkey], limit: 1 }]); } catch (_) { end(); }
            });
            asked.set(pubkey, ask);
            return ask.wait;
        },

        async scrupleSetPublic(on) {
            if (!this.connected && navigator.onLine === false) throw { code: 'net' };
            if (this._scrupleOpening) await this._scrupleOpening;
            await this._scrupleAnnounce(this._scruplePocket(), on);
        },

        async _scrupleAnnounce(pocket, on) {
            const key = on ? await pocket.publicKey() : '';
            const v = pocket.view();
            const tags = on ? K().configTags(key, v.feds.map((f) => ({ fed: f.id, url: f.url })), []) : [];
            const had = this._scrupleConfigs && this._scrupleConfigs.get(this.pubkey);
            const at = Math.max(Math.floor(Date.now() / 1000), had ? had.stamp + 1 : 0);
            const signed = await this.signEvent({ kind: K().CONFIG_KIND, created_at: at, tags, content: '', pubkey: this.pubkey });
            if (!signed) throw { code: 'retry' };
            this.sendToRelay(['EVENT', signed]);
            this.handleScrupleConfig(signed);
            await pocket.setPublic(on, v.zapMints);
            if (on) this._scrupleCatchTips();
        },

        _scrupleOpenZaps() {
            const pocket = this._scruplePocket();
            if (!pocket || this._scrupleOpening || !this.connected || navigator.onLine === false || document.visibilityState !== 'visible') return;
            const again = this._scrupleOpenAgain;
            if (again && again.pocket === pocket && Date.now() < again.at) return;
            if (!pocket.view().zapsDue) return;
            const run = async () => {
                if (pocket.view().zapsNew) {
                    await this.scrupleConfigOf(this.pubkey);
                    if (this._scruplePocket() !== pocket) return;
                    const had = this._scrupleConfigs.get(this.pubkey);
                    if (had && had.stamp && !had.config) { await pocket.setPublic(false); return; }
                }
                await this._scrupleAnnounce(pocket, true);
            };
            this._scrupleOpening = run().catch(() => { this._scrupleOpenAgain = { pocket, at: Date.now() + OPEN_AGAIN_MS }; }).finally(() => { this._scrupleOpening = null; });
        },

        async _scruplePublicZap(zap, config, amount, note) {
            const pocket = this._scruplePocket();
            await pocket.tip({
                amount, feds: config.mints.map((m) => m.fed), pubkey: config.pubkey, sender: this.pubkey, recipient: zap.pm, event: zap.messageId,
                row: { kind: zap.kind, geohash: zap.geohash || '', channel: zap.channel || '', note: K().cleanNote(note || '') }
            });
            await this._scrupleSendTips();
        },

        async _scrupleSendTips() {
            const pocket = this._scruplePocket();
            if (!pocket || this._scrupleSending || !this.connected) return;
            let rows = [];
            try { rows = pocket.unpublished(); } catch (_) { return; }
            if (!rows.length) return;
            this._scrupleSending = true;
            try {
                for (const r of rows) {
                    if (r.sender !== this.pubkey) continue;
                    const t = K().decode(r.token);
                    if (!t) { await pocket.published(r.token); continue; }
                    const tags = [['scash', r.token], ['salt', r.salt], ['p', r.p], ['u', r.fed], ['amount', String(t.amount)]];
                    if (r.e) tags.push(['e', r.e], ['k', r.kind || '20000']);
                    if (r.geohash) tags.push(['g', r.geohash]);
                    else if (r.channel && r.kind === '23333') tags.push(['d', r.channel]);
                    const signed = await this.signEvent({ kind: K().TIP_KIND, created_at: Math.floor(Date.now() / 1000), tags, content: r.note || '', pubkey: this.pubkey });
                    if (!signed) return;
                    this._scrupleRecord(r.e, this.pubkey, t.amount, 's:' + t.key, true, true);
                    this.sendToRelay(['EVENT', signed]);
                    if (r.geohash && typeof this.ensureGeoRelayDelivery === 'function') this.ensureGeoRelayDelivery(signed, r.geohash);
                    this._zapArchivePush(signed);
                    await this._wrapPrivateZap([r.p], [['e', r.e], ['p', r.p], ['k', r.kind || '20000'], ['scruple', String(t.amount), r.fed, r.token]].filter((x) => x[1]));
                    await pocket.published(r.token);
                }
            } catch (_) { } finally { this._scrupleSending = false; }
        },

        async _wrapPrivateZap(to, tags, groupId) {
            if (!this._canSendGiftWraps()) return false;
            const list = to.filter((pk) => HEX64.test(String(pk || '')) && !(this.botAnonSuppressSendTo && this.botAnonSuppressSendTo(pk)));
            if (!list.length) return false;
            const rumor = { kind: 9735, created_at: Math.floor(Date.now() / 1000), tags, content: '', pubkey: this.pubkey };
            await this._sendGiftWrapsAsync(list, rumor, null, groupId || null, groupId ? undefined : { deposit: true });
            return true;
        },

        _scruplePrivateZap(zap, r) {
            if (!zap.messageId || (!zap.inGroup && !zap.inChat)) return;
            const key = 's:' + (K().decode(r.token) || {}).key;
            this._scrupleRecord(zap.messageId, this.pubkey, r.amount, key, true, true);
            const tags = [['e', zap.messageId], ['p', zap.pm], ['k', zap.inGroup ? '14' : '1059'], ['scruple', String(r.amount), r.fed, '', key]];
            if (zap.inGroup) {
                const group = this.groupConversations.get(zap.inGroup);
                if (group) this._wrapPrivateZap(group.members, [['g', zap.inGroup], ...tags], zap.inGroup).catch(() => { });
            } else this._wrapPrivateZap([this.pubkey, zap.inChat], tags).catch(() => { });
        },

        handlePrivateScrupleZap(rumor, sender, wrapId) {
            const tag = tagOf(rumor, 'scruple');
            if (!tag || !K()) return false;
            const e = (tagOf(rumor, 'e') || [])[1] || '', p = (tagOf(rumor, 'p') || [])[1] || '';
            const amount = Number(tag[1]);
            if (!Number.isSafeInteger(amount) || amount < 1) return true;
            if (this.blockedUsers && this.blockedUsers.has(sender)) return true;
            const event = { id: wrapId || '', created_at: rumor.created_at, wrapped: true };
            if (tag[3]) {
                const t = K().decode(tag[3]);
                if (t && p === this.pubkey && sender !== this.pubkey) this._scrupleTakeTip({ token: t, event: e, from: sender, kind: (tagOf(rumor, 'k') || [])[1] || '' }, event);
                return true;
            }
            const key = String(tag[4] || '');
            if (!e || !/^s:[0-9a-f]{64}$/.test(key) || (sender !== this.pubkey && !this._sharesPrivateChat(sender))) return true;
            const live = Date.now() - (rumor.created_at || 0) * 1000 <= 10000;
            if (this._scrupleRecord(e, sender, amount, key, live, true) && sender !== this.pubkey && p === this.pubkey) this._notifyZapToOurMessage(e, this._xsl(amount), sender, event, true);
            return true;
        },

        async handleScrupleTip(event) {
            if (!K() || !event || event.kind !== K().TIP_KIND) return;
            if (this.blockedUsers && this.blockedUsers.has(event.pubkey)) return;
            const seen = this._scrupleSeen || (this._scrupleSeen = new Set());
            if (seen.has(event.id)) return;
            seen.add(event.id);
            if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
            const tip = K().readTip(event);
            if (!tip) return;
            const onMessage = HEX64.test(tip.event) && (CHANNEL_KINDS.includes(tip.kind) || this._messageIdKnown(tip.event));
            if (onMessage) this._zapArchivePush(event);
            if (tip.to === this.pubkey && tip.from !== this.pubkey) { this._scrupleTakeTip(tip, event); return; }
            if (!onMessage) return;
            const key = 's:' + tip.token.key;
            const live = Date.now() - tip.at * 1000 <= 10000;
            if (tip.from === this.pubkey) { this._scrupleRecord(tip.event, tip.from, tip.amount, key, live, true); return; }
            const config = await this.scrupleConfigOf(tip.to);
            if (config && !K().tipFits(tip, config)) return;
            const real = config ? await this._scrupleInTree(tip, config) : null;
            if (real === false) return;
            this._scrupleRecord(tip.event, tip.from, tip.amount, key, live, real === true);
        },

        async _scrupleTakeTip(tip, event) {
            const pocket = this._scruplePocket();
            if (!pocket) return;
            const going = this._scrupleTaking || (this._scrupleTaking = new Map());
            const key = tip.token.key;
            const settled = () => {
                const r = this._scrupleLook(tip.token.token);
                return r && r.status === 'added';
            };
            const show = (fresh) => {
                const live = Date.now() - (event.created_at || 0) * 1000 <= 10000;
                if (tip.event) this._scrupleRecord(tip.event, tip.from, tip.token.amount, 's:' + key, live, true);
                if (!fresh) return;
                if (tip.event) this._notifyZapToOurMessage(tip.event, this._xsl(tip.token.amount), tip.from, event, true);
                else this._announceProfileZap(tip.from, this._xsl(tip.token.amount), event.id, (event.created_at || 0) * 1000 || Date.now(), true, true);
            };
            if (settled()) { show(false); return; }
            if (going.has(key) || pocket.tookTip(key)) return;
            going.set(key, { tip, event });
            try {
                const r = await pocket.takeTip(tip.token.token);
                going.delete(key);
                if (r.got) show(true);
            } catch (_) { going.set(key, { tip, event, later: true }); }
        },

        _scrupleRetryTips() {
            if (!this._scrupleTaking || navigator.onLine === false) return;
            for (const [key, x] of [...this._scrupleTaking]) {
                if (!x.later) continue;
                this._scrupleTaking.delete(key);
                this._scrupleTakeTip(x.tip, x.event);
            }
        },

        async _scrupleInTree(tip, config) {
            const at = K().known(tip.fed);
            const mint = at ? at.urls : config.mints.filter((m) => m.fed === tip.fed).map((m) => m.url);
            if (!mint.length) return null;
            const trees = this._scrupleTrees || (this._scrupleTrees = new Map());
            for (const note of tip.token.notes) {
                const bucket = Math.floor(note.leaf / K().SUBTREE);
                const name = `${tip.fed}:${note.tree}:${bucket}`;
                let tree = trees.get(name);
                if (!tree || !K().inTree(note, tree)) {
                    tree = null;
                    for (const url of mint.slice(0, 2)) {
                        try {
                            const r = await this._scrupleCall(`${url}/v1/merkle/subtree/${note.tree}/${bucket}`, 'GET');
                            if (r.status !== 200) continue;
                            tree = JSON.parse(r.body);
                            break;
                        } catch (_) { }
                    }
                    if (!tree) return null;
                    trees.set(name, tree);
                    if (trees.size > TREES_MAX) trees.delete(trees.keys().next().value);
                }
                if (!K().inTree(note, tree)) return Array.isArray(tree.leaves) && note.leaf % K().SUBTREE < tree.leaves.length ? false : null;
            }
            return true;
        },

        _scrupleRecord(messageId, from, grains, key, live, verified) {
            if (!messageId || !grains || !key) return false;
            if (!this.zaps.has(messageId)) this.zaps.set(messageId, { receipts: new Set(), amounts: new Map(), unverified: new Map() });
            const all = this.zaps.get(messageId);
            const sc = all.scruple || (all.scruple = { receipts: new Set(), amounts: new Map(), unverified: new Map() });
            if (sc.receipts.has(key)) {
                if (verified && sc.unverified.delete(key)) { this.updateMessageZaps(messageId); return true; }
                return false;
            }
            sc.receipts.add(key);
            if (!verified) sc.unverified.set(key, grains);
            sc.amounts.set(from, (sc.amounts.get(from) || 0) + grains);
            if (this.updateMessageZaps(messageId)) { if (live) this._playZapBurst(messageId, true); } else this._invalidateZapDOMCache(messageId);
            return true;
        },

        _scrupleBadge(all) {
            const sc = all && all.scruple;
            if (!sc) return null;
            const people = [...sc.amounts].filter(([pk]) => !(typeof this.isPersonHidden === 'function' && this.isPersonHidden(pk)));
            if (!people.length) return null;
            const total = people.reduce((n, x) => n + x[1], 0);
            const doubt = [...sc.unverified.values()].reduce((n, x) => n + x, 0);
            const el = document.createElement('span');
            el.className = 'zap-badge scruple-zap-badge';
            el.innerHTML = K().ICON;
            el.append(' ' + this._xslText(total));
            el.title = this._vt('Zapped with Scruple: {amount}', { amount: this._xsl(total) }) + (doubt ? ' · ' + this._vt('{amount} not checked', { amount: this._xsl(doubt) }) : '');
            return el;
        },

        _scrupleCatchTips() {
            if (!this.connected || !this._scrupleView().pub) return;
            const subId = 'sc-tips-' + Math.random().toString(36).slice(2, 9);
            try {
                this.sendToRelay(['REQ', subId, { kinds: [K().TIP_KIND], '#p': [this.pubkey], limit: 100 }]);
                setTimeout(() => { try { this.sendToRelay(['CLOSE', subId]); } catch (_) { } }, 15000);
            } catch (_) { }
        },

        _scrupleZapsStart() {
            let last = 0;
            const turn = () => {
                if (document.visibilityState !== 'visible' || !this.connected || !this._scrupleView().ready) return;
                this._scrupleOpenZaps();
                this._scrupleSendTips();
                this._scrupleRetryTips();
                if (Date.now() - last < 30 * 60 * 1000) return;
                last = Date.now();
                this._scrupleCatchTips();
            };
            setInterval(turn, 60 * 1000);
            setTimeout(turn, 15 * 1000);
        }
    });
})();
