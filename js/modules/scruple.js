(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const T = () => G.NymScrupleToken;

    const CAP = 100 * 1e8;
    const LOG_MAX = 60;
    const OVER = ['ISSUED', 'EXPIRED', 'DOUBLE_SPEND_DETECTED'];
    const ENDED = ['CONFIRMED', 'REFUNDED', 'EXPIRED'];
    const LOOK_MS = 12 * 3600 * 1000;
    const LATER = ['net', 'pending', 'slow', 'moving'];
    const PIECES_MAX = 10;

    class ScrupleError extends Error {
        constructor(code, extra) {
            super(code);
            this.code = code;
            Object.assign(this, extra || {}, { code });
        }
    }
    const fail = (code, extra) => { throw new ScrupleError(code, extra); };

    class Engine {
        constructor(make, idleMs = 60000) {
            this.make = make;
            this.idleMs = idleMs;
            this.worker = null;
            this.wait = new Map();
            this.open = new Set();
            this.timer = 0;
        }

        send(m) {
            clearTimeout(this.timer);
            if (!this.worker) {
                this.worker = this.make();
                this.worker.onmessage = (ev) => {
                    const done = this.wait.get(ev.data.id);
                    this.wait.delete(ev.data.id);
                    if (ev.data.out && (ev.data.out.done !== undefined || ev.data.out.fail !== undefined)) this.close(ev.data.id);
                    if (done) done(ev.data.out);
                };
                this.worker.onerror = () => this.stop();
            }
            this.open.add(m.id);
            if (m.t === 'end') { this.worker.postMessage(m); this.close(m.id); return Promise.resolve(); }
            return new Promise((done) => { this.wait.set(m.id, done); this.worker.postMessage(m); });
        }

        close(id) {
            this.open.delete(id);
            clearTimeout(this.timer);
            if (!this.open.size) this.timer = setTimeout(() => this.stop(), this.idleMs);
        }

        stop() {
            clearTimeout(this.timer);
            if (this.worker) this.worker.terminate();
            this.worker = null;
            this.open.clear();
            const left = [...this.wait.values()];
            this.wait.clear();
            left.forEach((done) => done({ fail: { code: 'crash' } }));
        }
    }

    class ScruplePocket {
        constructor(io) {
            this.io = io;
            this.now = io.now || (() => Date.now());
            this.net = io.net || 'mainnet';
            this.known = io.known || T().KNOWN;
            this.state = null;
            this._tail = Promise.resolve();
            this._keys = new Map();
            this._seen = { text: null, state: null };
        }

        _peek() {
            let text = null, s = null;
            try {
                text = this.io.load() || null;
                if (text !== null && text === this._seen.text) return this._seen.state;
                s = JSON.parse(text || 'null');
            } catch (_) { fail('locked'); }
            if (s && s.v !== 1) fail('locked');
            this._seen = { text, state: s };
            return s;
        }

        _read() {
            const s = this._peek();
            this.state = s ? JSON.parse(JSON.stringify(s)) : null;
            return this.state;
        }

        _save() {
            if (this.io.save(JSON.stringify(this.state)) === false) fail('storage');
            if (this.io.changed) this.io.changed();
        }

        _lock(fn) {
            const run = () => (this.io.lock ? this.io.lock(fn) : fn());
            const next = this._tail.then(run, run);
            this._tail = next.catch(() => { });
            return next;
        }

        async _run(op, args) {
            const id = ScruplePocket.seq = (ScruplePocket.seq || 0) + 1;
            const calls = new Map(), timers = new Map();
            let queue = [], ring = null, over = false;
            const push = (x) => { queue.push(x); if (ring) { ring(); ring = null; } };
            const send = (t, input) => this.io.engine.send({ t, id, input: Object.assign({ now: this.now() }, input) });
            try {
                let out = await send('begin', { op, args: args || {}, state: this.state ? this.state.wallet : null });
                for (;;) {
                    if (out.save) this._keep(out);
                    if (out.done !== undefined) { over = true; return out.done; }
                    if (out.fail !== undefined) { over = true; fail(out.fail.code || 'retry', out.fail); }
                    for (const d of out.drop || []) {
                        if (calls.has(d)) calls.get(d).abort();
                        calls.delete(d);
                    }
                    for (const c of out.http || []) {
                        const stop = new AbortController();
                        calls.set(c.id, stop);
                        Promise.resolve().then(() => this.io.call(c.url, c.method, c.body, stop.signal)).then(
                            (r) => { if (calls.delete(c.id)) push({ http: { id: c.id, status: r.status, body: r.body } }); },
                            (e) => { if (calls.delete(c.id)) push({ http: { id: c.id, error: String((e && e.message) || e) } }); });
                    }
                    for (const s of out.sleep || []) timers.set(s.id, setTimeout(() => { timers.delete(s.id); push({ woke: s.id }); }, s.ms));
                    if (out.busy) {
                        if (this.io.working) this.io.working(op);
                        out = await send('step', {});
                        continue;
                    }
                    if (!queue.length) await new Promise((next) => { ring = next; });
                    const got = queue;
                    queue = [];
                    out = await send('step', { http: got.filter((x) => x.http).map((x) => x.http), woke: got.filter((x) => x.woke).map((x) => x.woke) });
                }
            } finally {
                calls.forEach((c) => c.abort());
                calls.clear();
                timers.forEach((t) => clearTimeout(t));
                if (!over) this.io.engine.send({ t: 'end', id });
            }
        }

        _keep(out) {
            if (!this.state) this.state = { v: 1, main: '', backedUp: false, zaps: '', zapMints: '', key: '', wallet: '', view: null, log: [], wait: [], ready: [], tips: [], took: [] };
            this.state.wallet = out.save;
            this.state.view = out.view;
            this._save();
        }

        _keyOf(token) {
            if (!this._keys.has(token)) {
                if (this._keys.size > 400) this._keys.clear();
                const t = T().decode(token);
                this._keys.set(token, t ? t.key : '');
            }
            return this._keys.get(token);
        }

        _name(fed, urls) {
            const k = this.known.find((x) => x.id === fed);
            return k ? k.name : String((urls && urls[0]) || '').replace(/^https?:\/\//, '').slice(0, 80);
        }

        _urls(fed, url) {
            const k = this.known.find((x) => x.id === fed);
            return k ? k.urls : url ? [url] : [];
        }

        view() {
            const none = { ready: false, balance: 0, moving: 0, feds: [], pending: [], sent: [], pieces: [], waiting: [], log: [] };
            let s = null;
            try { s = this._peek(); } catch (_) { return Object.assign(none, { locked: true }); }
            if (!s || !s.view) return none;
            const v = s.view;
            const feds = v.feds.map((f) => ({
                id: f.id, name: this._name(f.id, f.urls), url: f.urls[0] || '', urls: f.urls, main: f.id === s.main, balance: f.balance, moving: f.held + f.moving, count: f.notes.length,
                keepers: f.names.length, need: f.need, fee: f.fee, outFee: f.outFee, minIn: f.minIn, maxIn: f.maxIn, minOut: f.minOut, maxOut: f.maxOut
            }));
            const open = v.sent.filter((x) => x.state === 'UNCLAIMED' && !x.locked)
                .map((x) => ({ id: x.id, token: x.token, amount: x.amount, at: x.at * 1000, fed: x.fed }))
                .sort((a, b) => b.at - a.at);
            const zapMints = feds.map((f) => f.id).sort().join(' ');
            return {
                ready: feds.length > 0, main: s.main, backedUp: !!s.backedUp, key: s.key, feds,
                pub: s.zaps !== 'off', zapsNew: !s.zaps, zapsDue: !!s.main && s.zaps !== 'off' && (!s.zaps || s.zapMints !== zapMints), zapMints,
                balance: feds.reduce((n, f) => n + f.balance, 0), moving: feds.reduce((n, f) => n + f.moving, 0),
                pending: v.quotes.filter((q) => !OVER.includes(q.state)).map((q) => ({ id: q.id, kind: 'top', fed: q.fed, amount: q.amount, address: q.address, seen: q.seen, need: q.need, paid: q.state !== 'UNPAID', expires: q.expires * 1000 }))
                    .concat(v.melts.filter((m) => !ENDED.includes(m.state)).map((m) => ({ id: m.id, kind: 'out', fed: m.fed, amount: m.amount, address: m.address, sent: m.state === 'BROADCAST' })))
                    .concat(v.sending.map((x) => ({ id: x.id, kind: 'send', fed: x.fed, amount: x.amount })))
                    .concat(v.receiving.filter((r) => !s.wait.some((w) => w.token === r.token)).map((r) => ({ id: this._keyOf(r.token), kind: 'in', amount: r.amount }))),
                sent: open.filter((x) => !s.ready.includes(x.id)),
                pieces: open.filter((x) => s.ready.includes(x.id)),
                waiting: s.wait.map((w) => ({ id: w.id, amount: w.amount, fed: w.fed, at: w.at, busy: v.receiving.some((r) => r.token === w.token) })),
                log: s.log
            };
        }

        _log(kind, amount, fed, extra) {
            this.state.log.unshift(Object.assign({ k: kind, amount, fed, at: this.now() }, extra || {}));
            this.state.log.length = Math.min(this.state.log.length, LOG_MAX);
        }

        _need() {
            if (!this._read() || !this.state.main) fail('setup');
            return this.state;
        }

        _fed(id) {
            return this.state.view.feds.find((f) => f.id === id);
        }

        _order(fed) {
            const feds = this.state.view.feds;
            return fed ? feds.filter((f) => f.id === fed) : feds.slice().sort((a, b) => (b.id === this.state.main) - (a.id === this.state.main) || b.balance - a.balance);
        }

        async _begin(words) {
            await this._run('create', { network: this.net, cap: CAP, words: words || undefined });
        }

        async addMint(raw, { main = true } = {}) {
            const pick = this.known.find((k) => k.id === raw);
            const url = pick ? '' : this.io.anyUrl ? raw : T().mintUrl(raw);
            if (!pick && !url) fail('address');
            return this._lock(async () => {
                this._read();
                const fresh = !this.state;
                try {
                    if (fresh) await this._begin();
                    const r = await this._run('join', pick ? { urls: pick.urls, fed: pick.id } : { urls: [url] });
                    if (main || !this.state.main) this.state.main = r.fed;
                    this._save();
                    return r.fed;
                } catch (e) {
                    if (fresh) { this.state = null; this.io.save(null); if (this.io.changed) this.io.changed(); }
                    throw e;
                }
            });
        }

        async setMain(fed) {
            return this._lock(async () => { this._need(); if (this._fed(fed)) { this.state.main = fed; this._save(); } });
        }

        async removeMint(fed) {
            return this._lock(async () => {
                this._need();
                if (this.state.main === fed || this.state.wait.some((w) => w.fed === fed)) fail('inuse');
                await this._run('leave', { fed });
            });
        }

        async topUp(amount, fed) {
            return this._lock(async () => {
                this._need();
                const f = this._fed(fed || this.state.main);
                if (!Number.isSafeInteger(amount) || amount < 1) fail('amount');
                if (amount < f.minIn) fail('least', { n: f.minIn });
                if (amount > f.maxIn) fail('most', { n: f.maxIn });
                const held = this.state.view.feds.reduce((n, x) => n + x.balance, 0);
                if (held + amount > CAP) fail('full', { cap: CAP });
                const r = await this._run('topUp', { fed: f.id, amount });
                return { id: r.id, address: r.address, amount: r.amount, fed: f.id };
            });
        }

        async checkTopUp(id) {
            return this._lock(async () => {
                this._need();
                const q = this.state.view.quotes.find((x) => x.id === id);
                return q ? this._settleTop(q) : { done: true };
            });
        }

        async _settleTop(q) {
            const r = await this._run('checkTopUp', { fed: q.fed, id: q.id });
            if (r.state === 'DONE') {
                this._log('top', r.got, q.fed);
                this._save();
                return { done: true, got: r.got };
            }
            if (OVER.includes(r.state)) {
                await this._run('forgetTopUp', { fed: q.fed, id: q.id });
                return { done: true, over: r.state };
            }
            return { done: false, seen: r.seen || 0, need: r.need || 0, paid: r.state !== 'UNPAID' };
        }

        async cancelTopUp(id) {
            return this._lock(async () => {
                this._need();
                const q = this.state.view.quotes.find((x) => x.id === id);
                if (!q || q.state !== 'UNPAID') return;
                try {
                    const r = await this._settleTop(q);
                    if (r.done || r.paid) return;
                } catch (_) { return; }
                await this._run('forgetTopUp', { fed: q.fed, id });
            });
        }

        offlineAmounts() {
            const s = this._peek();
            if (!s || !s.view) return [];
            const out = new Set(this.view().pieces.map((p) => p.amount));
            for (const f of s.view.feds) for (const n of f.notes) out.add(n[1]);
            return [...out].sort((a, b) => a - b);
        }

        _sentToken(r, fed, extra) {
            this._log('out', r.amount, fed, Object.assign({ key: this._keyOf(r.token) }, extra || {}));
            this._save();
            return { id: r.id, token: r.token, amount: r.amount, fed };
        }

        async send(amount, note, { fed, offline } = {}) {
            return this._lock(async () => {
                this._need();
                if (!Number.isSafeInteger(amount) || amount < 1) fail('amount');
                const memo = T().cleanNote(note || '');
                const order = this._order(fed);
                let best = null;
                for (const f of order) {
                    if (f.balance < amount) continue;
                    try { return this._sentToken(await this._run('offline', { fed: f.id, amount, memo }), f.id); } catch (e) {
                        if (e.code !== 'exact') throw e;
                        if (!best || e.n > best.n) best = e;
                    }
                }
                const piece = this.view().pieces.find((p) => p.amount === amount && (!fed || p.fed === fed));
                if (piece && (offline || !order.some((f) => f.balance > amount))) {
                    this.state.ready = this.state.ready.filter((id) => id !== piece.id);
                    return this._sentToken(piece, piece.fed);
                }
                if (offline) {
                    const less = this.offlineAmounts().filter((n) => n < amount).pop() || 0;
                    const n = Math.max(less, best ? best.n : 0);
                    fail(n ? 'exact' : 'net', { n });
                }
                let last = null;
                for (const f of order) {
                    if (f.balance < amount + f.fee) { last = last || new ScrupleError('short', f.balance < amount ? {} : { need: amount + f.fee }); continue; }
                    return this._sentToken(await this._run('send', { fed: f.id, amount, memo }), f.id);
                }
                throw last || new ScrupleError('short');
            });
        }

        async prepare(amount, count) {
            let made = 0;
            for (let i = 0; i < Math.min(count, PIECES_MAX); i++) {
                try {
                    await this._lock(async () => {
                        this._need();
                        const f = this._order().find((x) => x.balance >= amount + x.fee);
                        if (!f) fail('short');
                        const r = await this._run('send', { fed: f.id, amount, memo: '' });
                        this.state.ready.push(r.id);
                        this._save();
                    });
                    made++;
                } catch (e) { if (!made) throw e; break; }
            }
            return made;
        }

        async tip(o) {
            return this._lock(async () => {
                this._need();
                if (!Number.isSafeInteger(o.amount) || o.amount < 1) fail('amount');
                const f = this._order().find((x) => o.feds.includes(x.id) && x.balance >= o.amount + x.fee);
                if (!f) fail('short');
                const row = Object.assign({ at: this.now(), fed: f.id }, o.row, { amount: o.amount, e: o.event || '', p: o.recipient, sender: o.sender });
                this.state.tips.push(row);
                this._save();
                try {
                    const r = await this._run('tip', { fed: f.id, amount: o.amount, pubkey: o.pubkey, sender: o.sender, recipient: o.recipient, event: o.event || '', address: '' });
                    const mine = this.state.tips.find((x) => x.at === row.at && !x.token);
                    if (mine) Object.assign(mine, { token: r.token, salt: r.salt, url: f.urls[0] });
                    this._log('zap', r.amount, f.id, { key: this._keyOf(r.token) });
                    this._save();
                    return mine;
                } catch (e) {
                    if (e.code !== 'pending') {
                        this.state.tips = this.state.tips.filter((x) => x.at !== row.at);
                        this._save();
                    }
                    throw e;
                }
            });
        }

        unpublished() {
            const s = this._peek();
            return s ? s.tips.filter((t) => t.token) : [];
        }

        async published(token) {
            return this._lock(async () => {
                if (!this._read()) return;
                this.state.tips = this.state.tips.filter((t) => t.token !== token);
                this._save();
            });
        }

        _matchTips() {
            const s = this.state;
            const known = new Set(s.log.map((l) => l.key));
            for (const row of s.tips) {
                if (row.token) continue;
                for (const x of s.view.sent) {
                    const salt = (/^tip:([0-9a-f]{64})$/.exec(x.memo || '') || [])[1];
                    if (!x.locked || !salt || x.fed !== row.fed || x.amount !== row.amount || known.has(this._keyOf(x.token))) continue;
                    const tip = T().readTip({ kind: T().TIP_KIND, pubkey: row.sender, tags: [['scash', x.token], ['salt', salt], ['p', row.p], ['u', x.fed], ...(row.e ? [['e', row.e]] : [])] });
                    if (!tip) continue;
                    Object.assign(row, { token: x.token, salt, url: (this._fed(x.fed).urls || [])[0] });
                    this._log('zap', x.amount, x.fed, { key: this._keyOf(x.token) });
                    break;
                }
            }
            if (!s.view.sending.length) s.tips = s.tips.filter((t) => t.token);
        }

        look(raw) {
            const t = T().decode(raw);
            if (!t) return null;
            const s = this._peek();
            const v = s && s.view;
            const mine = v && v.sent.find((x) => this._keyOf(x.token) === t.key);
            const rows = s ? s.log.filter((l) => l.key === t.key) : [];
            const entry = rows.find((l) => l.k !== 'out' && l.k !== 'zap');
            const waiting = s && (s.wait.some((w) => w.id === t.key) || v.receiving.some((r) => this._keyOf(r.token) === t.key));
            const own = !!(s && s.key && t.notes.every((n) => n.to === s.key && !n.timed));
            let status = 'new';
            if (entry) status = { late: 'spent', back: 'back' }[entry.k] || 'added';
            else if (mine && mine.state !== 'UNCLAIMED') status = mine.state === 'RECLAIMED_BY_SELF' ? 'back' : 'claimed';
            else if (waiting) status = 'waiting';
            else if (mine) status = 'sent';
            else if (rows.length) status = 'claimed';
            return { token: t, key: t.key, status, usable: !t.locked || own, known: !!(v && v.feds.some((f) => f.id === t.fed)), mine: !!mine, id: mine ? mine.id : '' };
        }

        async receive(raw, { trust = false, quiet = false } = {}) {
            const t = T().decode(raw);
            if (!t) fail('token');
            return this._lock(async () => {
                this._read();
                const s = this.state;
                if (s && s.log.some((l) => l.key === t.key && (l.k === 'in' || l.k === 'back'))) fail('have');
                if (t.locked && !(s && s.key && t.notes.every((n) => n.to === s.key && !n.timed))) fail('locked-token');
                const member = !!(s && this._fed(t.fed));
                if (!member && !trust) fail('unknown', { fed: t.fed });
                if (!member && !this._urls(t.fed, t.url).length) fail('token');
                if (!s) await this._begin();
                if (!this.state.wait.some((w) => w.id === t.key)) {
                    this.state.wait.unshift({ id: t.key, token: t.token, amount: t.amount, fed: t.fed, url: t.url, at: this.now() });
                    this._save();
                }
                return this._claim(t, quiet);
            });
        }

        async _claim(t, quiet) {
            const gone = () => { this.state.wait = this.state.wait.filter((w) => w.id !== t.key); };
            try {
                const r = await this._run('receive', { token: t.token, join: true, urls: this._urls(t.fed, t.url) });
                gone();
                if (!this.state.main) this.state.main = r.fed;
                this._log('in', r.got, r.fed, { key: t.key });
                this._save();
                return { got: r.got, fed: r.fed };
            } catch (e) {
                if (!this.state) throw e;
                if (LATER.includes(e.code)) {
                    if (quiet) throw e;
                    return { waiting: true, amount: t.amount, fed: t.fed };
                }
                if (e.code !== 'storage' && e.code !== 'crash') {
                    gone();
                    if (e.code === 'spent') this._log('late', t.amount, t.fed, { key: t.key });
                    this._save();
                }
                throw e;
            }
        }

        async forget(id) {
            return this._lock(async () => {
                if (!this._read()) return;
                this.state.wait = this.state.wait.filter((w) => w.id !== id);
                this._save();
            });
        }

        async takeBack(id) {
            return this._lock(async () => {
                this._need();
                const x = this.state.view.sent.find((s) => s.id === id);
                if (!x || x.state !== 'UNCLAIMED') return { gone: true };
                const key = this._keyOf(x.token);
                const r = await this._run('takeBack', { id });
                this.state.ready = this.state.ready.filter((k) => k !== id);
                this._log('back', r.got, x.fed, { key });
                this._save();
                return { got: r.got };
            });
        }

        mostOut(fed) {
            const f = this.view().feds.find((x) => x.id === fed);
            if (!f) return 0;
            const merges = f.count > 4 ? Math.ceil((f.count - 4) / 3) : 0;
            return Math.max(0, Math.min(f.maxOut, f.balance - f.outFee - merges * f.fee));
        }

        async checkAddress(address) {
            return this._run('checkAddress', { network: this.net, address });
        }

        async cashOut(address, amount, fed) {
            return this._lock(async () => {
                this._need();
                if (!Number.isSafeInteger(amount) || amount < 1) fail('amount');
                const f = this._order(fed)[0];
                if (amount < f.minOut) fail('least', { n: f.minOut });
                if (amount > f.maxOut) fail('most', { n: f.maxOut });
                const r = await this._run('cashOut', { fed: f.id, address, amount });
                this._log('pay', amount, f.id, { fee: r.fee, to: address });
                this._save();
                return { id: r.id, state: r.state, fee: r.fee };
            });
        }

        async publicKey() {
            return this._lock(async () => {
                this._need();
                if (!this.state.key) {
                    this.state.key = (await this._run('pubkey')).pubkey;
                    this._save();
                }
                return this.state.key;
            });
        }

        async setPublic(on, mints) {
            return this._lock(async () => {
                this._need();
                this.state.zaps = on ? 'on' : 'off';
                this.state.zapMints = on ? mints === undefined ? this.view().zapMints : mints : '';
                this._save();
            });
        }

        tookTip(key) {
            const s = this._peek();
            return !!s && s.took.includes(key);
        }

        async takeTip(raw) {
            const key = this._keyOf(raw);
            if (!key || this.tookTip(key)) return { got: 0 };
            let got = 0;
            try { got = (await this.receive(raw, { quiet: true })).got || 0; } catch (e) {
                if (!['spent', 'have', 'token', 'locked-token', 'unknown'].includes(e.code)) throw e;
            }
            await this._lock(async () => {
                this._read();
                this.state.took.unshift(key);
                this.state.took.length = Math.min(this.state.took.length, 500);
                this._save();
            });
            return { got };
        }

        busy() {
            const s = this._peek();
            if (!s || !s.view) return false;
            const v = this.view();
            return v.pending.length > 0 || v.waiting.length > 0 || s.tips.length > 0;
        }

        _settled(before, r) {
            const s = this.state, now = s.view;
            const openSent = new Map(before.sent.filter((x) => x.state === 'UNCLAIMED').map((x) => [this._keyOf(x.token), x]));
            let got = 0;
            for (const row of before.receiving) {
                const key = this._keyOf(row.token);
                if (now.receiving.some((x) => x.token === row.token)) continue;
                const own = openSent.get(key);
                const back = own && now.sent.find((x) => x.id === own.id);
                s.wait = s.wait.filter((w) => w.id !== key);
                if (back && back.state === 'CLAIMED_BY_RECIPIENT') continue;
                const t = T().decode(row.token);
                this._log(own ? 'back' : 'in', row.amount, t ? t.fed : '', { key });
                if (!own) got += row.amount;
            }
            let minted = 0;
            for (const id of r.minted) {
                const q = before.quotes.find((x) => x.id === id);
                if (!q) continue;
                this._log('top', q.amount, q.fed);
                minted += q.amount;
            }
            if (r.minted.some((id) => !before.quotes.some((q) => q.id === id)) && !before.sending.length && !before.receiving.length) {
                const more = r.after - r.before - minted;
                if (more > 0) { this._log('top', more, s.main); minted += more; }
            }
            this._matchTips();
            for (const x of r.sent) {
                const key = this._keyOf(x.token);
                if (!s.log.some((l) => l.key === key)) this._log('out', x.amount, (T().decode(x.token) || {}).fed, { key });
            }
            s.ready = s.ready.filter((id) => now.sent.some((x) => x.id === id && x.state === 'UNCLAIMED'));
            return got + minted;
        }

        async sync({ sent = true } = {}) {
            return this._lock(async () => {
                if (!this._read() || !this.state.view) return { got: 0 };
                let got = 0;
                const quiet = async (fn) => { try { return await fn(); } catch (e) { if (!(e instanceof ScrupleError)) throw e; return null; } };
                const v = this.state.view;
                const notes = sent && this.now() - (this.state.looked || 0) > LOOK_MS;
                if (v.sending.length || v.receiving.length || v.melts.length || (sent && v.feds.length)) {
                    const r = await quiet(() => this._run('sync', { sent, notes }));
                    if (r) {
                        got += this._settled(v, r);
                        if (notes) this.state.looked = this.now();
                        this._save();
                        for (const m of this.state.view.melts.filter((x) => ENDED.includes(x.state))) {
                            if (m.state !== 'CONFIRMED') this._log('found', m.amount, m.fed);
                            await quiet(() => this._run('forgetCashOut', { id: m.id }));
                        }
                    }
                }
                for (const q of [...this.state.view.quotes]) {
                    const r = await quiet(() => this._settleTop(q));
                    if (r && r.got) got += r.got;
                }
                for (const w of [...this.state.wait]) {
                    const t = T().decode(w.token);
                    const r = t && await quiet(() => this._claim(t, true));
                    if (r && r.got) got += r.got;
                }
                return { got };
            });
        }

        async words() {
            return this._lock(async () => { this._need(); return (await this._run('words')).words; });
        }

        async markBackedUp() {
            return this._lock(async () => { this._need(); this.state.backedUp = true; this._save(); });
        }

        async restore(words, raw) {
            const clean = String(words || '').trim().toLowerCase().split(/\s+/).join(' ');
            const extra = raw && !this.known.some((k) => k.id === raw) ? (this.io.anyUrl ? raw : T().mintUrl(raw)) : '';
            if (raw && !extra && !this.known.some((k) => k.id === raw)) fail('address');
            return this._lock(async () => {
                const before = this.io.load();
                this._read();
                const v = this.view();
                if (this.state && (v.balance || v.moving || v.pending.length || v.waiting.length || v.sent.length || v.pieces.length)) fail('notempty');
                await this._run('checkWords', { words: clean });
                this.state = null;
                try {
                    const feds = this.known.map((k) => ({ fed: k.id, urls: k.urls })).concat(extra ? [{ urls: [extra] }] : []);
                    const r = await this._run('restore', { network: this.net, words: clean, cap: CAP, feds });
                    this.state.main = this.state.view.feds.length ? (this.state.view.feds.slice().sort((a, b) => b.balance - a.balance)[0].id) : '';
                    this.state.backedUp = true;
                    if (r.found) this._log('found', r.found, this.state.main);
                    this._save();
                    return { got: r.found };
                } catch (e) {
                    this.state = null;
                    this.io.save(before || null);
                    if (this.io.changed) this.io.changed();
                    throw e;
                }
            });
        }
    }

    G.NymScruple = { ScruplePocket, ScrupleError, Engine, CAP, PIECES_MAX };
})();
