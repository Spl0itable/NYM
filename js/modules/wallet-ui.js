(function () {
    const N = () => window.NymNwc;
    const NAME = 'nym_nwc_';
    const AHEAD_MS = 24 * 60 * 60 * 1000;
    const ERRORS = {
        net: "Couldn't reach your wallet. Check your connection and try again.",
        late: "Your wallet didn't answer. Check that it is online and try again.",
        lost: "Couldn't reach your wallet. Check your connection and try again.",
        short: 'Not enough in your Lightning wallet.',
        quota: 'This is over the spending limit you set for this link in your wallet app.',
        refused: "Your wallet doesn't let Nymchat do this. Change what the link may do in your wallet app.",
        unlinked: 'Your wallet no longer accepts this link. Make a new one and link it again.',
        slow: 'Your wallet is busy. Try again in a moment.',
        cannot: "Your wallet can't do this over the link.",
        failed: "Your wallet couldn't do that. Try again.",
        link: "This isn't a wallet link. It starts with nostr+walletconnect://"
    };

    Object.assign(NYM.prototype, {
        _nwcError(e) {
            if (e && e.code === 'failed' && e.reason) return this._vt('Your wallet refused: {reason}', { reason: e.reason });
            return this._vt(ERRORS[e && e.code] || ERRORS.failed);
        },

        async _nwcRow(raw) {
            try {
                if (raw === undefined) raw = localStorage.getItem(NAME + this.pubkey);
                if (!raw) return null;
                const r = JSON.parse(String(raw).startsWith('enc:v1:') ? await this._vaultDecrypt(raw) : raw);
                return { uri: String(r.uri || ''), name: String(r.name || ''), at: Number.isSafeInteger(r.at) && r.at > 0 ? r.at : 0 };
            } catch (_) { return null; }
        },

        async _nwcStore(pk, row) {
            const vault = typeof this.vaultEnabled === 'function' && this.vaultEnabled();
            if (vault && !this._vaultKey) return false;
            const text = JSON.stringify(row);
            const kept = vault ? await this._vaultEncrypt(text) : text;
            if (this.pubkey !== pk) return false;
            try { localStorage.setItem(NAME + pk, kept); } catch (_) { return false; }
            return true;
        },

        async _nwcNext() {
            const mine = await this._nwcRow();
            return Math.max(Date.now(), mine ? mine.at + 1 : 0);
        },

        _nwcSync() {
            if (typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(0, { wanted: true });
        },

        async walletSyncPayload() {
            const row = await this._nwcRow();
            return row && row.at ? row : null;
        },

        async walletApplySynced(got) {
            const pk = this.pubkey;
            if (!got || typeof got !== 'object' || !N() || !Number.isSafeInteger(got.at) || got.at <= 0 || got.at > Date.now() + AHEAD_MS) return;
            const uri = String(got.uri || '');
            if (uri && !N().parse(uri)) return;
            const mine = await this._nwcRow();
            if (this.pubkey !== pk || (mine && mine.at >= got.at)) return;
            if (!uri && !mine) return;
            if (!(await this._nwcStore(pk, { uri, name: String(got.name || '').slice(0, 40), at: got.at }))) return;
            if (this._nwc) this._nwc.client.close();
            this._nwc = null;
            if (this.currentZapInvoice && !this._nwcPaying) this._payPanel(this.currentZapInvoice);
        },

        async _nwcWallet() {
            const pk = this.pubkey;
            if (!/^[0-9a-f]{64}$/.test(String(pk || '')) || !N()) return null;
            const name = NAME + pk;
            let raw = null;
            try { raw = localStorage.getItem(name); } catch (_) { }
            const held = this._nwc;
            if (held && held.pk === pk && held.raw === raw) return held;
            if (held) { held.client.close(); this._nwc = null; }
            if (!raw) return null;
            try {
                const row = await this._nwcRow(raw);
                const link = row && N().parse(row.uri);
                if (!link || this.pubkey !== pk) return null;
                this._nwc = { pk, raw, link, name: String(row.name || ''), client: this._nwcClient(link) };
                return this._nwc;
            } catch (_) { return null; }
        },

        _nwcClient(link) {
            const NwcClient = N().NwcClient;
            return new NwcClient(link, {
                socket: (url) => new WebSocket(url),
                route: (url) => (typeof this._getProxiedRelayUrl === 'function' && url.startsWith('wss:') ? this._getProxiedRelayUrl(url) : url)
            });
        },

        _nwcName(w) {
            return (w && w.name) || this._vt('Lightning wallet');
        },

        async nwcLink(uri) {
            const pk = this.pubkey;
            const link = N().parse(uri);
            if (!link) throw new (N().NwcError)('link');
            const client = this._nwcClient(link);
            let name = '';
            try { name = await client.name(); } finally { client.close(); }
            if (this.pubkey !== pk) throw new (N().NwcError)('failed');
            if (!(await this._nwcStore(pk, { uri: String(uri).trim(), name, at: await this._nwcNext() }))) throw new (N().NwcError)('failed');
            this._nwcSync();
            return this._nwcWallet();
        },

        async nwcUnlink() {
            const pk = this.pubkey;
            if (this._nwc) this._nwc.client.close();
            this._nwc = null;
            const at = await this._nwcNext();
            window.nymSecretRemove(NAME + pk);
            await this._nwcStore(pk, { uri: '', name: '', at });
            this._nwcSync();
        },

        async _payPanel(invoice) {
            const panel = document.getElementById('zapPay');
            const other = document.getElementById('zapOther');
            if (!panel || !other) return;
            const show = (id, on) => document.getElementById(id).classList.toggle('nm-hidden', !on);
            const inv = window.NymLnInvoice.decode(invoice.pr);
            const w = await this._nwcWallet();
            if (this.currentZapInvoice && this.currentZapInvoice.pr !== invoice.pr) return;
            const v = typeof this._ecashView === 'function' ? this._ecashView() : { ready: false };
            const sats = inv && inv.sats;
            const nwc = !!(w && sats), pocket = !!(v.ready && sats && v.balance >= sats);
            show('zapNwcBtn', nwc);
            document.getElementById('zapNwcBtn').textContent = this._vt('Pay {sats} with {wallet}', { sats: this._ecashSats(sats || 0), wallet: this._nwcName(w) });
            document.getElementById('zapPocketBtn').textContent = this._vt('Pay from ecash pocket ({sats})', { sats: this._ecashSats(v.balance || 0) });
            document.getElementById('zapPocketBtn').className = nwc ? 'icon-btn zap-pay-btn' : 'send-btn zap-pay-btn';
            show('zapPocketBtn', pocket);
            show('zapQrBtn', nwc || pocket);
            if (nwc || pocket) this._payOther(false);
            show('zapLinkBtn', !w && !!N());
            show('zapOther', !(nwc || pocket));
            panel.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        },

        _payOther(on) {
            const done = document.getElementById('zapPaidBtn');
            if (done) done.classList.toggle('nm-hidden', !on);
        },

        zapShowQr() {
            this._payOther(true);
            document.getElementById('zapOther').classList.remove('nm-hidden');
            document.getElementById('zapQrBtn').classList.add('nm-hidden');
        },

        _payStatus(text, busy, paid) {
            const el = document.getElementById('zapStatus');
            if (!el) return;
            el.style.display = 'block';
            el.className = 'zap-status' + (busy ? ' checking' : paid ? ' paid' : '');
            el.textContent = '';
            if (busy) {
                const spin = document.createElement('span');
                spin.className = 'loader';
                el.append(spin, ' ');
            }
            el.append(text);
        },

        async nwcPayInvoice() {
            const invoice = this.currentZapInvoice;
            const w = await this._nwcWallet();
            if (!invoice || !w || this._nwcPaying) return;
            const here = () => !!(this.currentZapInvoice && this.currentZapInvoice.pr === invoice.pr);
            const lock = (on) => document.querySelectorAll('#zapPay button').forEach((b) => { b.disabled = on; });
            this._nwcPaying = true;
            lock(true);
            this._payStatus(this._vt('Paying…'), true);
            try {
                const r = await w.client.pay(invoice.pr);
                if (r.paid) this._invoicePaid(invoice.pr);
                else if (here()) {
                    document.getElementById('zapInvoiceDisplay').style.display = 'none';
                    this._payStatus(this._vt("Your wallet hasn't confirmed yet. The payment may still go through, so check your wallet before you pay again."));
                }
            } catch (e) {
                if (here()) { lock(false); this._payStatus(this._nwcError(e)); }
                else this._ecashSay(this._nwcError(e));
            } finally { this._nwcPaying = false; }
        },

        _invoicePaid(pr) {
            const invoice = this.currentZapInvoice;
            if (!invoice || invoice.pr !== pr) { this._ecashSay('Paid.', null, 'success'); return; }
            document.getElementById('zapInvoiceDisplay').style.display = 'none';
            const credits = this.currentZapTarget && this.currentZapTarget.isBotCreditPurchase;
            if (this.currentShopInvoice || credits) {
                this._payStatus(this._vt('Paid. Waiting for confirmation…'), true);
                return;
            }
            if (this.currentZapTarget) { this.handleZapPaymentSuccess(invoice.amount); return; }
            this._payStatus(this._vt('Paid.'), false, true);
            setTimeout(() => { if (this.currentZapInvoice === invoice) this.closeZapModal(); }, 1500);
        },

        async zapWithEcash() {
            const t = this.currentZapTarget;
            if (!t || t.isBotCreditPurchase) return;
            const comment = (document.getElementById('zapComment').value || '').trim();
            const custom = parseInt(document.getElementById('zapCustomAmount').value, 10) || 0;
            this.closeZapModal();
            this.openEcashZap(t.messageId, t.recipientPubkey, t.recipientNym, comment, custom);
        },

        ecashCanZap(pubkey) {
            return !!(pubkey && pubkey !== this.pubkey && typeof this._ecashPocket === 'function' && this._ecashPocket()
                && !(typeof this.isVerifiedBot === 'function' && this.isVerifiedBot(pubkey))
                && !(this.blockedUsers && this.blockedUsers.has(pubkey))
                && !this._ecashTooLongFor(pubkey));
        },

        openEcashZap(messageId, pubkey, nym, comment, amount) {
            if (!this.ecashCanZap(pubkey)) return false;
            const base = typeof this.stripPubkeySuffix === 'function' ? this.stripPubkeySuffix(nym || '') : nym;
            const name = (base || this.getNymFromPubkey(pubkey)) + (/^mesh:/.test(pubkey) || !window.NymSuffix ? '' : window.NymSuffix.suffixOf(pubkey));
            this.openEcash({ to: 'send', zap: { pm: pubkey, name, messageId: messageId || null }, note: comment || '', amount: amount || 0 });
            return true;
        }
    });
})();
