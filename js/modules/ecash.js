(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const C = () => G.NymCashu;
    const T = () => G.NymCashuToken;

    const CAP = 100000;
    const UNIT = 'sat';
    const KEYS_FOR_MS = 60 * 60 * 1000;
    const SETTLE_MS = 45 * 1000;
    const QUOTE_GRACE_S = 24 * 3600;
    const LOG_MAX = 60;
    const SCAN = 100;
    const BLANKS_MAX = 20;
    const SUGGESTED = [
        { url: 'https://mint.minibits.cash/Bitcoin', name: 'Minibits' },
        { url: 'https://mint.cubabitcoin.org', name: 'Cuba Bitcoin' }
    ];

    class EcashError extends Error {
        constructor(code, extra) {
            super(code);
            this.code = code;
            Object.assign(this, extra || {});
        }
    }
    const fail = (code, extra) => { throw new EcashError(code, extra); };
    const sum = (list) => list.reduce((n, p) => n + p.a, 0);
    const invoiceSats = (pr) => { const inv = G.NymLnInvoice ? G.NymLnInvoice.decode(pr) : null; return inv && inv.sats != null ? Math.ceil(inv.sats) : null; };
    const bare = (p) => ({ amount: p.a, id: p.id, secret: p.s, C: p.c });
    const sameNotes = (a, b) => a.some((x) => b.some((y) => x.s === y.s));

    function paidOf(q) {
        if (typeof q.amount_paid === 'number') return { paid: q.amount_paid > 0, issued: q.amount_paid > 0 && q.amount_issued >= q.amount_paid };
        const state = q.state || (q.paid ? 'PAID' : 'UNPAID');
        return { paid: state === 'PAID' || state === 'ISSUED', issued: state === 'ISSUED' };
    }

    class EcashPocket {
        constructor(io) {
            this.io = io;
            this.now = io.now || (() => Date.now());
            this.fetch = io.fetch;
            this.state = null;
            this._tail = Promise.resolve();
            this._seed = null;
        }

        _peek() {
            let s = null;
            try { s = JSON.parse(this.io.load() || 'null'); } catch (_) { fail('locked'); }
            if (s && s.v !== 1) fail('locked');
            return s;
        }

        _read() {
            this.state = this._peek();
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

        view() {
            let s = null;
            try { s = this._peek(); } catch (_) { return { ready: false, locked: true, balance: 0, mints: [], pending: [], sent: [], waiting: [], log: [] }; }
            if (!s) return { ready: false, balance: 0, mints: [], pending: [], sent: [], waiting: [], log: [] };
            const mints = Object.keys(s.mints).map((url) => ({ url, name: s.mints[url].name || T().mintLabel(url), main: url === s.main, balance: sum(s.mints[url].notes) }));
            return {
                ready: !!s.main, main: s.main, backedUp: !!s.backedUp, balance: mints.reduce((n, m) => n + m.balance, 0), mints,
                pending: s.ops.filter((o) => o.why !== 'receive').map((o) => ({ id: o.id, kind: o.k, mint: o.mint, amount: o.amount, pr: o.k === 'mint' ? o.pr : '', expires: o.exp || 0 })),
                sent: s.sent.filter((x) => !x.done).map((x) => ({ id: x.id, token: x.token, amount: x.amount, at: x.at, mint: x.mint })),
                waiting: s.ops.filter((o) => o.why === 'receive' && !s.wait.some((x) => x.id === o.key))
                    .map((o) => ({ id: o.key, amount: sum(o.ins), mint: o.mint, at: o.at, checked: !!o.sound, busy: true }))
                    .concat(s.wait.map((x) => ({ id: x.id, amount: x.amount, mint: x.mint, at: x.at, checked: x.ok }))),
                log: s.log
            };
        }

        _log(kind, amount, mint, extra) {
            this.state.log.unshift(Object.assign({ k: kind, amount, mint, at: this.now() }, extra || {}));
            this.state.log.length = Math.min(this.state.log.length, LOG_MAX);
        }

        async _seedBytes() {
            if (!this._seed || this._seed.words !== this.state.words) this._seed = { words: this.state.words, bytes: await C().seedOf(this.state.words) };
            return this._seed.bytes;
        }

        async _call(mint, path, body, timeout) {
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), timeout || 20000);
            let res, data;
            try {
                res = await this.fetch(mint + '/v1/' + path, Object.assign({ signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer' },
                    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}));
                data = await res.json();
            } catch (_) { fail('net', { mint }); } finally { clearTimeout(timer); }
            if (res.ok && data && typeof data === 'object') return data;
            if (res.status >= 400 && res.status < 500 && data && (data.detail || data.code)) {
                fail('mint', { mint, reason: typeof data.detail === 'string' ? data.detail.slice(0, 200) : '', number: Number(data.code) || 0 });
            }
            return fail('net', { mint });
        }

        async _keysets(mint, all, forMs = KEYS_FOR_MS) {
            const m = this.state.mints[mint];
            if (!all && m.at && this.now() - m.at < forMs && this._active(m)) return m;
            const list = (await this._call(mint, 'keysets')).keysets;
            if (!Array.isArray(list)) fail('net', { mint });
            const mine = list.filter((k) => k && k.unit === UNIT && typeof k.id === 'string');
            for (const k of mine) {
                if (!/^(00[0-9a-f]{14}|01[0-9a-f]{64})$/.test(k.id)) continue;
                const had = m.sets[k.id];
                if (had) {
                    had.on = k.active !== false;
                    if (Number(k.input_fee_ppk) === had.fee || k.id.startsWith('00')) had.fee = Number(k.input_fee_ppk) || 0;
                    continue;
                }
                if (k.active === false && !m.notes.some((p) => p.id === k.id) && !all) continue;
                if (this._setTaken(mint, k.id)) fail('badmint', { mint });
                const got = (await this._call(mint, 'keys/' + k.id)).keysets;
                const full = Array.isArray(got) && got.find((x) => x.id === k.id);
                if (!full || !full.keys) continue;
                const set = { id: k.id, unit: UNIT, input_fee_ppk: Number(k.input_fee_ppk) || 0, final_expiry: Number(k.final_expiry) || 0, keys: full.keys };
                if (C().keysetId(set) !== k.id) continue;
                m.sets[k.id] = { fee: set.input_fee_ppk, on: k.active !== false, end: set.final_expiry, keys: C().usableKeys(full.keys) };
            }
            for (const id of Object.keys(m.sets)) if (!mine.some((k) => k.id === id)) m.sets[id].on = false;
            m.at = this.now();
            this._save();
            if (!this._active(m)) fail(mine.some((k) => k.active !== false && /^0[2-9a-f]/.test(k.id)) ? 'newer' : 'nosats', { mint });
            return m;
        }

        _setTaken(mint, id) {
            const old = this.state.old || {};
            return Object.entries(this.state.mints).some(([url, m]) => url !== mint && m.sets[id])
                || Object.keys(old).some((url) => url !== mint && id in old[url]);
        }

        async _info(mint) {
            const m = this.state.mints[mint];
            if (typeof m.change === 'boolean') return;
            const info = await this._call(mint, 'info');
            const nuts = info.nuts || {};
            if (typeof info.name === 'string') m.name = info.name.replace(/[\x00-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ').trim().slice(0, 40);
            m.change = !!(nuts['8'] && nuts['8'].supported);
            this._save();
        }

        _active(m) {
            return Object.keys(m.sets).filter((id) => m.sets[id].on)
                .sort((a, b) => (m.sets[a].fee - m.sets[b].fee) || (a < b ? 1 : -1))[0] || '';
        }

        _fee(m) {
            return (id) => (m.sets[id] ? m.sets[id].fee : 0);
        }

        _denoms(m, id) {
            return Object.keys(m.sets[id].keys).map(Number).sort((a, b) => a - b);
        }

        _reserve(m, id, amounts) {
            const from = m.next[id] || 0;
            m.next[id] = from + amounts.length;
            return { id, from, amounts };
        }

        async _blinded(outs) {
            return outs ? C().outputs(await this._seedBytes(), outs.id, outs.from, outs.amounts) : [];
        }

        _collect(m, blinded, sigs, blank) {
            const set = m.sets[blinded[0] && blinded[0].msg.id];
            return sigs.map((sig, i) => {
                if (!blank && sig.amount !== blinded[i].msg.amount) fail('badmint');
                try { return C().finish(blinded[i], sig, set.keys); } catch (_) { return fail('badmint'); }
            });
        }

        async _restore(mint, blinded) {
            if (!blinded.length) return [];
            const r = await this._call(mint, 'restore', { outputs: blinded.map((b) => b.msg) });
            const sigs = r.signatures || r.promises || [];
            const outs = r.outputs || [];
            const found = [];
            outs.forEach((o, i) => {
                const b = blinded.find((x) => x.msg.B_ === o.B_);
                if (b && sigs[i]) found.push([b, sigs[i]]);
            });
            return found;
        }

        _matched(blinded, found) {
            const sigs = blinded.map((b) => (found.find((f) => f[0] === b) || [])[1]);
            return sigs.every((sig, i) => sig && sig.amount === blinded[i].msg.amount) ? sigs : null;
        }

        async _states(mint, notes) {
            const out = [];
            for (let i = 0; i < notes.length; i += SCAN) {
                const part = notes.slice(i, i + SCAN);
                const ys = part.map((p) => C().secretPoint(p.s).toHex(true));
                const rows = (await this._call(mint, 'checkstate', { Ys: ys })).states;
                if (!Array.isArray(rows)) fail('net', { mint });
                for (const y of ys) out.push((rows.find((r) => r.Y === y) || {}).state || 'UNKNOWN');
            }
            return out;
        }

        _drop(op) {
            this.state.ops = this.state.ops.filter((o) => o.id !== op.id);
        }

        _add(mint, notes) {
            const m = this.state.mints[mint];
            for (const p of notes) if (!m.notes.some((x) => x.s === p.s)) m.notes.push(p);
        }

        _take(mint, notes) {
            const m = this.state.mints[mint];
            m.notes = m.notes.filter((p) => !notes.some((x) => x.s === p.s));
        }

        _op(op) {
            op.id = this.now().toString(36) + Math.random().toString(36).slice(2, 8);
            op.at = this.now();
            this.state.ops.push(op);
            this._save();
            return op;
        }

        _finishSwap(op, notes) {
            this._drop(op);
            const mine = [], away = [];
            notes.forEach((p, i) => ((op.give || []).includes(i) ? away : mine).push(p));
            this._add(op.mint, mine);
            const done = { got: sum(mine) };
            if (op.why === 'receive') {
                this.state.wait = this.state.wait.filter((w) => w.id !== op.wait);
                const own = this.state.sent.find((x) => !x.done && sameNotes(x.notes, op.ins));
                if (own) { own.done = 'back'; own.notes = []; own.token = ''; }
                this._log(own ? 'back' : 'in', done.got, op.mint, { key: op.key });
            }
            if (away.length) done.token = this._handOver(op.mint, away, op.note);
            this._save();
            return done;
        }

        _handOver(mint, notes, note) {
            const token = T().encode({ mint, unit: UNIT, note, proofs: notes });
            const amount = sum(notes);
            this.state.sent.unshift({ id: tokenKey(notes), token, notes: notes.map((p) => ({ id: p.id, a: p.a, s: p.s, c: p.c })), amount, at: this.now(), mint });
            const closed = this.state.sent.filter((x) => x.done);
            if (closed.length > LOG_MAX) { const old = closed.slice(LOG_MAX); this.state.sent = this.state.sent.filter((x) => !old.includes(x)); }
            this._log('out', amount, mint, { key: tokenKey(notes) });
            return token;
        }

        async _runSwap(op) {
            const m = this.state.mints[op.mint];
            const blinded = await this._blinded(op.outs);
            try {
                const r = await this._call(op.mint, 'swap', { inputs: op.ins.map(bare), outputs: blinded.map((b) => b.msg) }, 30000);
                if (!Array.isArray(r.signatures) || r.signatures.length !== blinded.length) fail('net', { mint: op.mint });
                return this._finishSwap(op, this._collect(m, blinded, r.signatures));
            } catch (e) {
                if (e.code !== 'net' && e.code !== 'mint') throw e;
                return this._settleSwap(op, e, blinded);
            }
        }

        async _settleSwap(op, error, blinded) {
            const m = this.state.mints[op.mint];
            blinded = blinded || await this._blinded(op.outs);
            const found = await this._restore(op.mint, blinded);
            const sigs = this._matched(blinded, found);
            if (sigs) return this._finishSwap(op, this._collect(m, blinded, sigs));
            const states = await this._states(op.mint, op.ins);
            if (states.some((s) => s !== 'SPENT' && s !== 'UNSPENT')) fail('pending');
            const sure = error && error.code === 'mint';
            if (states.every((s) => s === 'UNSPENT') && !sure && this.now() - op.at < SETTLE_MS) fail('pending');
            this._drop(op);
            if (op.why === 'receive') {
                if (states.includes('SPENT')) {
                    this.state.wait = this.state.wait.filter((w) => w.id !== op.wait);
                    const own = this.state.sent.find((x) => !x.done && sameNotes(x.notes, op.ins));
                    if (own) { own.done = 'claimed'; own.notes = []; own.token = ''; }
                    this._log('late', sum(op.ins), op.mint, { key: op.key });
                } else if (!sure && !this.state.wait.some((w) => w.id === op.key)) {
                    this._hold(op.mint, op.key, T().encode({ mint: op.mint, unit: UNIT, proofs: op.ins }), sum(op.ins), op.sound);
                }
            } else this._add(op.mint, op.ins.filter((p, i) => states[i] === 'UNSPENT'));
            if (found.length || (error && error.number === 11003)) m.next[op.outs.id] += SCAN;
            this._save();
            if (states.includes('SPENT')) {
                if (op.why !== 'receive') { await this._rescan(op.mint, 1); }
                fail(op.why === 'receive' ? 'spent' : 'recount');
            }
            throw error && error.code === 'mint' ? error : new EcashError('retry');
        }

        _hold(mint, key, token, amount, sound) {
            this.state.wait.unshift({ id: key, token, amount, mint, at: this.now(), ok: !!sound });
        }

        async _swap(mint, ins, opts) {
            const m = await this._keysets(mint, false, SETTLE_MS);
            const id = this._active(m);
            const denoms = this._denoms(m, id);
            const total = sum(ins) - C().feeOf(ins, this._fee(m));
            const give = opts.give || 0;
            if (total <= 0 || total < give) fail('small');
            const taken = new Set(ins.map((p) => p.s));
            const held = m.notes.filter((p) => !taken.has(p.s)).map((p) => p.a);
            const parts = (give ? C().split(give, denoms) : []).map((a) => [a, true])
                .concat((total > give ? C().spread(total - give, held, denoms) : []).map((a) => [a, false]))
                .sort((a, b) => a[0] - b[0]);
            const outs = this._reserve(m, id, parts.map((p) => p[0]));
            this._take(mint, ins);
            const op = this._op({ k: 'swap', why: opts.why, mint, ins, outs, amount: give || total, give: parts.map((p, i) => (p[1] ? i : -1)).filter((i) => i >= 0), note: opts.note || '', wait: opts.wait || '', key: opts.key || '', sound: !!opts.sound });
            return this._runSwap(op);
        }

        async _rescan(mint, limit) {
            const m = await this._keysets(mint, true);
            const seed = await this._seedBytes();
            let added = 0;
            const known = await this._states(mint, m.notes);
            m.notes = m.notes.filter((p, i) => known[i] !== 'SPENT');
            const out = this.state.sent.flatMap((x) => x.notes || []);
            const busy = this.state.ops.flatMap((o) => o.ins || []).concat(out);
            for (const id of Object.keys(m.sets)) {
                const last = m.next[id] || 0;
                let empty = 0, at = limit ? Math.max(0, last - SCAN * limit) : 0, top = last;
                while (limit ? at < last : empty < 3) {
                    const blinded = await C().outputs(seed, id, at, new Array(SCAN).fill(1));
                    const found = await this._restore(mint, blinded);
                    empty = found.length ? 0 : empty + 1;
                    const notes = [];
                    for (const [b, sig] of found) {
                        top = Math.max(top, at + blinded.indexOf(b) + 1);
                        try { notes.push(C().finish(b, sig, m.sets[id].keys)); } catch (_) { }
                    }
                    const states = await this._states(mint, notes);
                    const mine = notes.filter((p, i) => states[i] === 'UNSPENT' && !busy.some((x) => x.s === p.s) && !m.notes.some((x) => x.s === p.s));
                    added += sum(mine);
                    this._add(mint, mine);
                    at += SCAN;
                }
                m.next[id] = top;
            }
            this._save();
            return added;
        }

        _start(mint) {
            if (!this.state) this.state = { v: 1, words: C().newPhrase(), backedUp: false, main: '', mints: {}, ops: [], sent: [], wait: [], log: [] };
            if (!this.state.mints[mint]) this.state.mints[mint] = { name: '', sets: {}, notes: [], next: (this.state.old || {})[mint] || {}, at: 0 };
        }

        _room(extra) {
            const held = Object.values(this.state.mints).reduce((n, m) => n + sum(m.notes), 0);
            if (held + extra > CAP) fail('full', { cap: CAP });
        }

        async addMint(raw, { main = true } = {}) {
            const mint = T().mintUrl(raw);
            if (!mint) fail('address');
            return this._lock(async () => {
                this._read();
                const before = this.state ? JSON.stringify(this.state) : null;
                const known = !!(this.state && this.state.mints[mint]);
                this._start(mint);
                const undo = () => { this.state = before ? JSON.parse(before) : null; if (!known) this.io.save(before); if (this.io.changed) this.io.changed(); };
                try {
                    await this._keysets(mint, true);
                    try { await this._info(mint); } catch (_) { }
                } catch (e) { undo(); throw e; }
                if (main || !this.state.main) this.state.main = mint;
                this._save();
                return mint;
            });
        }

        async setMain(mint) {
            return this._lock(async () => { this._read(); if (this.state.mints[mint]) { this.state.main = mint; this._save(); } });
        }

        async removeMint(mint) {
            return this._lock(async () => {
                const s = this._read();
                const m = s && s.mints[mint];
                if (!m) return;
                if (m.notes.length || s.main === mint || s.ops.some((o) => o.mint === mint) || s.wait.some((w) => w.mint === mint) || s.sent.some((x) => !x.done && x.mint === mint)) fail('inuse');
                s.old = Object.assign({}, s.old, { [mint]: m.next });
                delete s.mints[mint];
                this._save();
            });
        }

        async topUp(amount, mint) {
            return this._lock(async () => {
                this._need();
                const url = mint || this.state.main;
                if (!Number.isSafeInteger(amount) || amount < 1) fail('amount');
                this._room(amount);
                await this._keysets(url);
                const q = await this._call(url, 'mint/quote/bolt11', { amount, unit: UNIT });
                if (typeof q.quote !== 'string' || typeof q.request !== 'string') fail('net', { mint: url });
                const asked = invoiceSats(q.request);
                if (asked !== null && asked > amount) fail('badmint', { mint: url });
                const op = this._op({ k: 'mint', mint: url, quote: q.quote, pr: q.request, amount, exp: Number(q.expiry) || 0 });
                return { id: op.id, pr: op.pr, amount, expires: op.exp };
            });
        }

        async _settleMint(op) {
            const m = this.state.mints[op.mint];
            const q = await this._call(op.mint, 'mint/quote/bolt11/' + encodeURIComponent(op.quote));
            const { paid, issued } = paidOf(q);
            if (!paid) {
                if (op.exp && this.now() / 1000 > op.exp + QUOTE_GRACE_S) { this._drop(op); this._save(); }
                return { paid: false };
            }
            if (!op.outs) {
                if (issued) { this._drop(op); this._save(); return { paid: true }; }
                await this._keysets(op.mint);
                const id = this._active(m);
                op.outs = this._reserve(m, id, C().spread(op.amount, m.notes.map((p) => p.a), this._denoms(m, id)));
                this._save();
            }
            const blinded = await this._blinded(op.outs);
            let sigs = null, clash = false;
            if (!issued) {
                try { sigs = (await this._call(op.mint, 'mint/bolt11', { quote: op.quote, outputs: blinded.map((b) => b.msg) }, 30000)).signatures; } catch (e) {
                    if (e.code === 'mint' && (e.number === 12001 || e.number === 12002)) { op.outs = null; m.at = 0; this._save(); fail('retry'); }
                    if (e.code !== 'net' && e.code !== 'mint') throw e;
                    clash = e.number === 11003;
                }
            }
            if (!Array.isArray(sigs) || sigs.length !== blinded.length) {
                const found = await this._restore(op.mint, blinded);
                sigs = this._matched(blinded, found);
                if (!sigs) {
                    if (issued) { this._drop(op); this._save(); }
                    else if (clash || found.length) { m.next[op.outs.id] += SCAN; op.outs = null; this._save(); fail('retry'); }
                    fail('pending');
                }
            }
            const notes = this._collect(m, blinded, sigs);
            this._drop(op);
            this._add(op.mint, notes);
            this._log('top', op.amount, op.mint);
            this._save();
            return { paid: true, got: op.amount };
        }

        async checkTopUp(id) {
            return this._lock(async () => {
                this._read();
                const op = this.state && this.state.ops.find((o) => o.id === id);
                return op ? this._settleMint(op) : { paid: true };
            });
        }

        async cancelTopUp(id) {
            return this._lock(async () => {
                this._read();
                const op = this.state && this.state.ops.find((o) => o.id === id && o.k === 'mint');
                if (!op || op.outs) return;
                try { if ((await this._settleMint(op)).paid) return; } catch (_) { return; }
                this._drop(op);
                this._save();
            });
        }

        _need() {
            this._read();
            if (!this.state || !this.state.main) fail('setup');
        }

        canSendOffline(amount) {
            const s = this._peek();
            return !!s && Object.keys(s.mints).some((u) => C().exact(s.mints[u].notes, amount));
        }

        async send(amount, note, mint) {
            return this._lock(async () => {
                this._need();
                if (!Number.isSafeInteger(amount) || amount < 1) fail('amount');
                const s = this.state;
                const order = mint ? [mint] : [s.main, ...Object.keys(s.mints).filter((u) => u !== s.main)];
                const text = String(note || '').slice(0, T().NOTE_MAX);
                for (const url of order) {
                    const notes = C().exact(s.mints[url].notes, amount);
                    if (!notes || notes.length > 16) continue;
                    this._take(url, notes);
                    const token = this._handOver(url, notes, text);
                    this._save();
                    return { token, amount, mint: url };
                }
                for (const url of order) {
                    const m = s.mints[url];
                    if (sum(m.notes) < amount) continue;
                    const ins = C().pick(m.notes, amount, this._fee(m));
                    if (!ins) continue;
                    const r = await this._swap(url, ins, { why: 'send', give: amount, note: text });
                    return { token: r.token, amount, mint: url };
                }
                return fail('short');
            });
        }

        async look(raw) {
            const t = T().decode(raw);
            if (!t) return null;
            const key = tokenKey(t.proofs);
            const s = this._peek();
            const mine = s && s.sent.find((x) => x.id === key);
            const entry = s && s.log.find((l) => l.key === key && l.k !== 'out');
            const waiting = s && s.wait.some((w) => w.id === key);
            const busy = s && s.ops.some((o) => o.k === 'swap' && o.key === key);
            return {
                token: t, key, known: !!(s && s.mints[t.mint]), mine: !!mine,
                status: entry ? ({ late: 'spent', back: 'back' }[entry.k] || 'added') : mine && mine.done ? mine.done : waiting || busy ? 'waiting' : mine ? 'sent' : 'new'
            };
        }

        _usable(t) {
            if (!t) fail('token');
            if (t.unit !== UNIT) fail('unit');
            if (t.locked) fail('locked-token');
            if (t.newer) fail('newer');
        }

        async receive(raw, { trust = false } = {}) {
            const t = T().decode(raw);
            this._usable(t);
            const key = tokenKey(t.proofs);
            return this._lock(async () => {
                this._read();
                if (this.state && this.state.log.some((l) => l.key === key && (l.k === 'in' || l.k === 'back'))) fail('have');
                if (this.state && this.state.ops.some((o) => o.key === key)) fail('pending');
                if (!(this.state && this.state.mints[t.mint]) && !trust) fail('unknown', { mint: t.mint });
                this._start(t.mint);
                if (!this.state.main) this.state.main = t.mint;
                this._room(t.amount);
                const m = this.state.mints[t.mint];
                try {
                    await this._keysets(t.mint);
                    const ins = this._full(m, t.proofs) || (await this._keysets(t.mint, true), this._full(m, t.proofs));
                    if (!ins) fail('token');
                    const sound = this._sound(m, t.proofs);
                    const r = await this._swap(t.mint, ins, { why: 'receive', key, wait: key, sound });
                    return { got: r.got, mint: t.mint };
                } catch (e) {
                    const started = this.state.ops.find((o) => o.key === key);
                    if (started && (e.code === 'net' || e.code === 'pending')) return { waiting: true, checked: started.sound, amount: t.amount, mint: t.mint };
                    if (e.code !== 'net') throw e;
                    let w = this.state.wait.find((x) => x.id === key);
                    if (!w) {
                        this._hold(t.mint, key, t.token, t.amount, this._sound(m, t.proofs));
                        w = this.state.wait[0];
                        this._save();
                    }
                    return { waiting: true, checked: w.ok, amount: t.amount, mint: t.mint };
                }
            });
        }

        _sound(m, proofs) {
            const full = this._full(m, proofs);
            if (!full || !full.every((p) => p.d && m.sets[p.id].keys[p.a])) return false;
            if (!full.every((p) => C().verifyProof(p, m.sets[p.id].keys[p.a]))) fail('forged');
            return true;
        }

        async forget(id) {
            return this._lock(async () => {
                if (!this._read()) return;
                this.state.wait = this.state.wait.filter((w) => w.id !== id);
                this._save();
            });
        }

        _full(m, proofs) {
            const ids = Object.keys(m.sets);
            const out = [];
            for (const p of proofs) {
                const hit = ids.filter((id) => id === p.id || (p.id.length === 16 && p.id.startsWith('01') && id.startsWith(p.id)));
                if (hit.length !== 1) return null;
                out.push(Object.assign({}, p, { id: hit[0] }));
            }
            return out;
        }

        async takeBack(id) {
            const now = this._peek();
            const x = now && now.sent.find((s) => s.id === id && !s.done);
            if (!x) return { gone: true };
            return this.receive(x.token);
        }

        async quote(pr, mint) {
            return this._lock(async () => {
                this._need();
                const s = this.state;
                const due = invoiceSats(pr);
                let last = null;
                for (const url of mint ? [mint] : [s.main, ...Object.keys(s.mints).filter((u) => u !== s.main)]) {
                    const m = s.mints[url];
                    if (!m.notes.length) continue;
                    try {
                        const q = await this._call(url, 'melt/quote/bolt11', { request: pr, unit: UNIT });
                        const amount = Number(q.amount), reserve = Number(q.fee_reserve) || 0;
                        if (typeof q.quote !== 'string' || !Number.isSafeInteger(amount) || amount < 1 || reserve < 0) fail('net', { mint: url });
                        if (due !== null && amount > due + 1) fail('badmint', { mint: url });
                        await this._keysets(url);
                        const ins = C().cover(m.notes, amount + reserve, this._fee(m));
                        const row = { mint: url, quote: q.quote, pr, amount, reserve, exp: Number(q.expiry) || 0, inFee: ins ? C().feeOf(ins, this._fee(m)) : 0 };
                        if (ins) return row;
                        last = new EcashError('short', { need: amount + reserve });
                    } catch (e) { last = e; }
                }
                throw last || new EcashError('short');
            });
        }

        async pay(q) {
            return this._lock(async () => {
                this._need();
                if (this.state.ops.some((o) => o.k === 'melt' && o.pr === q.pr)) fail('pending');
                const m = await this._keysets(q.mint);
                await this._info(q.mint);
                const fee = this._fee(m);
                const need = q.amount + q.reserve;
                let ins = C().cover(m.notes, need, fee);
                if (!ins) fail('short');
                if (!m.change && sum(ins) > need + C().feeOf(ins, fee)) {
                    await this._swap(q.mint, ins, { why: 'split' });
                    ins = C().cover(m.notes, need, fee);
                    if (!ins) fail('short');
                }
                const back = sum(ins) - q.amount - C().feeOf(ins, fee);
                const id = this._active(m);
                const blanks = back > 0 && m.change ? Math.min(BLANKS_MAX, Math.max(1, Math.ceil(Math.log2(back + 1)))) : 0;
                const outs = blanks ? this._reserve(m, id, new Array(blanks).fill(1)) : null;
                this._take(q.mint, ins);
                const op = this._op({ k: 'melt', mint: q.mint, quote: q.quote, pr: q.pr, amount: q.amount, ins, outs, to: String(q.to || '').slice(0, 80) });
                const blinded = await this._blinded(outs);
                let r;
                try {
                    r = await this._call(q.mint, 'melt/bolt11', Object.assign({ quote: q.quote, inputs: ins.map(bare) }, blanks ? { outputs: blinded.map((b) => Object.assign({}, b.msg, { amount: 0 })) } : {}), 90000);
                } catch (e) {
                    if (e.code !== 'net' && e.code !== 'mint') throw e;
                    return this._settleMelt(op, e);
                }
                if (r.state === 'PAID' || r.paid === true) return this._paid(op, r, blinded);
                return this._settleMelt(op, null);
            });
        }

        async _paid(op, r, blinded) {
            const m = this.state.mints[op.mint];
            let change = [];
            const sigs = Array.isArray(r.change) ? r.change : null;
            if (op.outs) {
                blinded = blinded || await this._blinded(op.outs);
                if (sigs) change = this._collect(m, blinded, sigs.slice(0, blinded.length), true);
                else change = (await this._restore(op.mint, blinded)).map(([b, sig]) => C().finish(b, sig, m.sets[op.outs.id].keys));
            }
            this._drop(op);
            this._add(op.mint, change);
            const cost = sum(op.ins) - sum(change);
            this._log('pay', op.amount, op.mint, { fee: cost - op.amount, to: op.to });
            this._save();
            return { paid: true, amount: op.amount, fee: cost - op.amount };
        }

        async _settleMelt(op, error) {
            const q = await this._call(op.mint, 'melt/quote/bolt11/' + encodeURIComponent(op.quote));
            const state = q.state || (q.paid ? 'PAID' : 'UNPAID');
            if (state === 'PAID') return this._paid(op, q);
            if (state !== 'UNPAID' && state !== 'FAILED') return { pending: true };
            const states = await this._states(op.mint, op.ins);
            if (states.some((s) => s !== 'SPENT' && s !== 'UNSPENT')) return { pending: true };
            const sure = error && error.code === 'mint';
            if (!sure && this.now() - op.at < SETTLE_MS) return { pending: true };
            this._drop(op);
            this._add(op.mint, op.ins.filter((p, i) => states[i] === 'UNSPENT'));
            this._save();
            if (states.includes('SPENT')) { await this._rescan(op.mint, 1); fail('recount'); }
            if (!error) return { failed: true };
            throw error;
        }

        busy() {
            const s = this._peek();
            return !!s && (s.ops.length > 0 || s.wait.length > 0);
        }

        async sync({ sent = true } = {}) {
            return this._lock(async () => {
                if (!this._read()) return { got: 0 };
                const s = this.state;
                let got = 0;
                const quiet = async (fn) => { try { return await fn(); } catch (e) { if (!e.code) throw e; return null; } };
                for (const op of [...s.ops]) {
                    const r = await quiet(() => (op.k === 'mint' ? this._settleMint(op) : op.k === 'melt' ? this._settleMelt(op, null) : this._settleSwap(op, null)));
                    if (r && r.got && (op.k === 'mint' || op.why === 'receive')) got += r.got;
                }
                for (const w of [...this.state.wait]) {
                    if (this.state.ops.some((o) => o.key === w.id)) continue;
                    const t = T().decode(w.token);
                    const m = this.state.mints[w.mint];
                    const r = await quiet(async () => {
                        await this._keysets(w.mint);
                        const ins = this._full(m, t.proofs) || (await this._keysets(w.mint, true), this._full(m, t.proofs));
                        if (!ins) { this.state.wait = this.state.wait.filter((x) => x !== w); this._log('late', w.amount, w.mint, { key: w.id }); this._save(); return null; }
                        return this._swap(w.mint, ins, { why: 'receive', key: w.id, wait: w.id });
                    });
                    if (r && r.got) got += r.got;
                }
                if (sent) {
                    for (const url of Object.keys(this.state.mints)) {
                        const m = this.state.mints[url];
                        if (m.notes.length) await quiet(() => this._keysets(url));
                        const open = this.state.sent.filter((x) => !x.done && x.mint === url);
                        if (open.length) {
                            await quiet(async () => {
                                const states = await this._states(url, open.map((x) => x.notes[0]));
                                open.forEach((x, i) => { if (states[i] === 'SPENT') { x.done = 'claimed'; x.notes = []; x.token = ''; } });
                                this._save();
                            });
                        }
                        const old = m.notes.filter((p) => m.sets[p.id] && !m.sets[p.id].on);
                        if (old.length) await quiet(() => this._swap(url, old, { why: 'renew' }));
                    }
                }
                return { got };
            });
        }

        words() {
            const s = this._peek();
            return s ? s.words : '';
        }

        async markBackedUp() {
            return this._lock(async () => { if (this._read()) { this.state.backedUp = true; this._save(); } });
        }

        async restore(phrase, raw) {
            const words = C().cleanPhrase(phrase);
            if (!C().phraseOk(words)) fail('words');
            const mint = T().mintUrl(raw);
            if (!mint) fail('address');
            return this._lock(async () => {
                const s = this._read();
                if (s && s.words !== words && (Object.values(s.mints).some((m) => m.notes.length) || s.ops.length || s.wait.length || s.sent.some((x) => !x.done))) fail('notempty');
                const before = s ? JSON.stringify(s) : null;
                if (s && s.words !== words) { for (const u of Object.keys(s.mints)) s.mints[u].next = {}; s.old = {}; s.words = words; }
                this._start(mint);
                this.state.words = words;
                try {
                    const got = await this._rescan(mint, 0);
                    this.state.backedUp = true;
                    if (!this.state.main) this.state.main = mint;
                    if (got) this._log('found', got, mint);
                    this._save();
                    return { got };
                } catch (e) {
                    this.state = before ? JSON.parse(before) : null;
                    this.io.save(before);
                    throw e;
                }
            });
        }
    }

    function tokenKey(proofs) {
        const NT = (G.window || G).NostrTools;
        return T().hex(NT._sha256(new TextEncoder().encode(proofs.map((p) => p.s).sort().join('|')))).slice(0, 16);
    }

    G.NymEcash = { EcashPocket, EcashError, CAP, SUGGESTED, tokenKey };
})();
