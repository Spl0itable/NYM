(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const T = () => G.NostrTools;

    const INFO = 13194;
    const REQUEST = 23194;
    const RESPONSE = 23195;
    const OPEN_MS = 8000;
    const INFO_MS = 4000;
    const ASK_MS = 20000;
    const PAY_MS = 60000;
    const IDLE_MS = 60000;
    const RELAYS_MAX = 4;
    const CODES = {
        INSUFFICIENT_BALANCE: 'short', QUOTA_EXCEEDED: 'quota', RESTRICTED: 'refused', UNAUTHORIZED: 'unlinked',
        RATE_LIMITED: 'slow', NOT_IMPLEMENTED: 'cannot', UNSUPPORTED_ENCRYPTION: 'cannot', PAYMENT_FAILED: 'failed'
    };

    class NwcError extends Error {
        constructor(code, reason) {
            super(code);
            this.code = code;
            this.reason = reason || '';
        }
    }
    const fail = (code, reason) => { throw new NwcError(code, reason); };
    const bytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
    const hex64 = (s) => /^[0-9a-f]{64}$/.test(s);

    function relayOk(raw) {
        let u;
        try { u = new URL(raw); } catch (_) { return false; }
        if (u.username || u.password) return false;
        return u.protocol === 'wss:' || (u.protocol === 'ws:' && (u.hostname.endsWith('.onion') || u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
    }

    function parse(raw) {
        const m = /^nostr\+?walletconnect:(?:\/\/)?([0-9a-f]{64})\/?\?([^#\s]+)$/i.exec(String(raw || '').trim());
        if (!m) return null;
        const q = new URLSearchParams(m[2]);
        const wallet = m[1].toLowerCase();
        const secret = String(q.get('secret') || '').toLowerCase();
        const relays = [...new Set(q.getAll('relay').map((r) => r.trim()))].filter(relayOk).slice(0, RELAYS_MAX);
        if (!hex64(secret) || !relays.length) return null;
        try { if (T().getPublicKey(bytes(secret)) === wallet) return null; } catch (_) { return null; }
        const lud16 = String(q.get('lud16') || '').trim();
        return { wallet, secret, relays, lud16: /^[^\s@]{1,64}@[a-z0-9.-]{1,190}$/i.test(lud16) ? lud16 : '' };
    }

    class NwcClient {
        constructor(link, io) {
            this.link = link;
            this.io = io;
            this.sk = bytes(link.secret);
            this.pk = T().getPublicKey(this.sk);
            this.waiting = new Map();
            this.conn = null;
            this.info = null;
        }

        _dial(url) {
            return new Promise((done, stop) => {
                let ws;
                try { ws = this.io.socket(url); } catch (_) { stop(new NwcError('net')); return; }
                const timer = setTimeout(() => { try { ws.close(); } catch (_) { } stop(new NwcError('net')); }, OPEN_MS);
                ws.onopen = () => { clearTimeout(timer); done(ws); };
                ws.onerror = ws.onclose = () => { clearTimeout(timer); stop(new NwcError('net')); };
            });
        }

        async _connect() {
            for (const relay of this.link.relays) {
                for (const url of [...new Set([this.io.route ? this.io.route(relay) : relay, relay])]) {
                    let ws;
                    try { ws = await this._dial(url); } catch (_) { continue; }
                    const c = { ws, sub: 'nwc' + Math.random().toString(36).slice(2, 10), info: null };
                    const known = new Promise((next) => { c.info = next; });
                    ws.onmessage = (e) => this._heard(c, e.data);
                    ws.onerror = null;
                    ws.onclose = () => this._lost(c);
                    this.conn = c;
                    ws.send(JSON.stringify(['REQ', c.sub, { kinds: [RESPONSE], authors: [this.link.wallet], '#p': [this.pk], since: Math.floor(Date.now() / 1000) - 30 }]));
                    if (!this.info) {
                        ws.send(JSON.stringify(['REQ', c.sub + 'i', { kinds: [INFO], authors: [this.link.wallet], limit: 1 }]));
                        await Promise.race([known, new Promise((next) => setTimeout(next, INFO_MS))]);
                        if (this.conn !== c) continue;
                    }
                    return c;
                }
            }
            return fail('net');
        }

        async _ready() {
            if (this.conn && this.conn.ws.readyState === 1) return this.conn;
            if (!this.dialing) this.dialing = this._connect().finally(() => { this.dialing = null; });
            return this.dialing;
        }

        _lost(c) {
            if (this.conn !== c) return;
            this.conn = null;
            c.info();
            for (const [id, w] of this.waiting) if (w.conn === c) { this.waiting.delete(id); w.stop(new NwcError('lost')); }
        }

        _heard(c, raw) {
            let m;
            try { m = JSON.parse(raw); } catch (_) { return; }
            if (!Array.isArray(m)) return;
            if (m[0] === 'EOSE' && m[1] === c.sub + 'i') { c.info(); return; }
            if (m[0] === 'OK' && m[2] === false) {
                const w = this.waiting.get(m[1]);
                if (w) { this.waiting.delete(m[1]); w.stop(new NwcError('net', String(m[3] || ''))); }
                return;
            }
            if (m[0] !== 'EVENT' || !m[2]) return;
            const ev = m[2];
            if (ev.pubkey !== this.link.wallet || !Array.isArray(ev.tags)) return;
            if (ev.kind === INFO) {
                if (!T().verifyEvent(ev)) return;
                const enc = ev.tags.find((t) => t[0] === 'encryption');
                this.info = { methods: String(ev.content || '').split(/\s+/).filter(Boolean), nip44: !!enc && String(enc[1]).split(/\s+/).includes('nip44_v2') };
                c.info();
                return;
            }
            if (ev.kind !== RESPONSE) return;
            const about = ev.tags.find((t) => t[0] === 'e');
            const w = about && this.waiting.get(about[1]);
            if (!w || !T().verifyEvent(ev)) return;
            Promise.resolve(this._open(ev.content, w.nip44)).then((plain) => {
                const r = JSON.parse(plain);
                if (r.result_type && r.result_type !== w.method) return;
                if (!this.waiting.delete(ev.tags.find((t) => t[0] === 'e')[1])) return;
                if (r.error) w.stop(new NwcError(CODES[r.error.code] || 'failed', String(r.error.message || '').slice(0, 200)));
                else w.done(r.result || {});
            }).catch(() => { });
        }

        _seal(text, v2) {
            const t = T();
            return v2 ? t.nip44.encrypt(text, t.nip44.getConversationKey(this.sk, this.link.wallet)) : t.nip04.encrypt(this.sk, this.link.wallet, text);
        }

        _open(text, v2) {
            const t = T();
            return v2 ? t.nip44.decrypt(text, t.nip44.getConversationKey(this.sk, this.link.wallet)) : t.nip04.decrypt(this.sk, this.link.wallet, text);
        }

        async ask(method, params, ms = ASK_MS) {
            const c = await this._ready();
            if (this.info && this.info.methods.length && !this.info.methods.includes(method)) fail('cannot');
            const v2 = !!(this.info && this.info.nip44);
            const content = await this._seal(JSON.stringify({ method, params: params || {} }), v2);
            const now = Math.floor(Date.now() / 1000);
            const tags = [['p', this.link.wallet], ['expiration', String(now + Math.ceil(ms / 1000))]];
            if (v2) tags.push(['encryption', 'nip44_v2']);
            const ev = T().finalizeEvent({ kind: REQUEST, created_at: now, tags, content }, this.sk);
            clearTimeout(this.idle);
            return new Promise((done, stop) => {
                const timer = setTimeout(() => { if (this.waiting.delete(ev.id)) stop(new NwcError('late')); this._rest(); }, ms);
                const end = (fn) => (x) => { clearTimeout(timer); this._rest(); fn(x); };
                this.waiting.set(ev.id, { method, conn: c, nip44: v2, done: end(done), stop: end(stop) });
                try { c.ws.send(JSON.stringify(['EVENT', ev])); } catch (_) { this.waiting.delete(ev.id); end(stop)(new NwcError('net')); }
            });
        }

        _rest() {
            clearTimeout(this.idle);
            this.idle = setTimeout(() => { if (!this.waiting.size) this.close(); }, IDLE_MS);
        }

        close() {
            clearTimeout(this.idle);
            const c = this.conn;
            if (!c) return;
            this._lost(c);
            try { c.ws.close(); } catch (_) { }
        }

        async balance() {
            const r = await this.ask('get_balance');
            if (!Number.isFinite(r.balance) || r.balance < 0) fail('failed');
            return Math.floor(r.balance / 1000);
        }

        async name() {
            try { return String((await this.ask('get_info')).alias || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40); } catch (e) {
                if (e.code === 'cannot' || e.code === 'refused') return '';
                throw e;
            }
        }

        async pay(pr) {
            try {
                const r = await this.ask('pay_invoice', { invoice: pr }, PAY_MS);
                return { paid: true, fee: Number.isFinite(r.fees_paid) ? Math.ceil(r.fees_paid / 1000) : 0 };
            } catch (e) {
                if (e.code !== 'late' && e.code !== 'lost') throw e;
                return { paid: await this.settled(pr) };
            }
        }

        async settled(pr) {
            try {
                const r = await this.ask('lookup_invoice', { invoice: pr });
                return r.state ? r.state === 'settled' : !!r.settled_at;
            } catch (_) { return false; }
        }

        async invoice(sats, note) {
            const r = await this.ask('make_invoice', { amount: sats * 1000, description: note || '' });
            const inv = G.NymLnInvoice && G.NymLnInvoice.decode(String(r.invoice || ''));
            if (!inv || inv.sats !== sats) fail('failed');
            return inv.pr;
        }
    }

    G.NymNwc = { NwcClient, NwcError, parse };
})();
