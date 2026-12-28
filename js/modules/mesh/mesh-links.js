(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const PREFIX = 'NYMLINK1:';
    const OFFER = 0, ANSWER = 1;
    const MAX_CANDIDATES = 6;
    const GATHER_MS = 2500;
    const OPEN_MS = 45000;
    const BUFFER_LIMIT = 4 * 1024 * 1024;

    const enc = new TextEncoder();
    const dec = new TextDecoder();

    const rtcSupported = () => typeof G.RTCPeerConnection === 'function';

    const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    function unb64(text) {
        try {
            const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
            return Uint8Array.from(bin, (c) => c.charCodeAt(0));
        } catch (_) { return null; }
    }

    function ipBytes(address) {
        const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
        if (v4) {
            const b = v4.slice(1).map(Number);
            return b.every((x) => x < 256) ? new Uint8Array(b) : null;
        }
        if (!/^[0-9a-f:]+$/i.test(address) || !address.includes(':')) return null;
        const halves = address.split('::');
        if (halves.length > 2) return null;
        const words = (s) => (s ? s.split(':') : []);
        const head = words(halves[0]), tail = halves.length > 1 ? words(halves[1]) : [];
        const gap = 8 - head.length - tail.length;
        if (halves.length === 1 ? gap !== 0 : gap < 0) return null;
        const all = [...head, ...Array(gap).fill('0'), ...tail].map((w) => parseInt(w, 16));
        if (all.some((w) => !(w >= 0 && w <= 0xFFFF))) return null;
        const out = new Uint8Array(16);
        all.forEach((w, i) => { out[i * 2] = w >> 8; out[i * 2 + 1] = w & 255; });
        return out;
    }

    function isLocalIp(b) {
        if (b.length === 16) return (b[0] & 0xFE) === 0xFC || (b[0] === 0xFE && (b[1] & 0xC0) === 0x80);
        return b[0] === 10 || (b[0] === 172 && (b[1] & 0xF0) === 16) || (b[0] === 192 && b[1] === 168)
            || (b[0] === 169 && b[1] === 254) || (b[0] === 100 && (b[1] & 0xC0) === 64);
    }

    function ipText(bytes) {
        if (bytes.length === 4) return [...bytes].join('.');
        const w = [];
        for (let i = 0; i < 16; i += 2) w.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
        return w.join(':');
    }

    function candidatesOf(sdp) {
        const out = [];
        const seen = new Set();
        for (const line of sdp.split(/\r?\n/)) {
            const m = /^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/i.exec(line);
            if (!m) continue;
            const ip = ipBytes(m[1]);
            const mdns = !ip && /^[0-9a-f-]{36}\.local$/i.test(m[1]);
            if (ip ? !isLocalIp(ip) : !mdns) continue;
            const bytes = ip || Uint8Array.from(m[1].slice(0, 36).replace(/-/g, '').match(/../g), (h) => parseInt(h, 16));
            const key = m[1] + m[2];
            if (seen.has(key)) continue;
            seen.add(key);
            const kind = ip ? (ip.length === 4 ? 4 : 6) : 7;
            if (kind === 6 && bytes[0] === 0xFE && (bytes[1] & 0xC0) === 0x80) continue;
            out.push({ kind, bytes, port: Number(m[2]) });
        }
        const rank = { 4: 0, 7: 1, 6: 2 };
        return out.sort((a, b) => rank[a.kind] - rank[b.kind]).slice(0, MAX_CANDIDATES);
    }

    function encodeSignal(kind, sdp) {
        const pick = (re) => { const m = re.exec(sdp); return m ? m[1].trim() : null; };
        const ufrag = pick(/^a=ice-ufrag:(.+)$/m), pwd = pick(/^a=ice-pwd:(.+)$/m), print = pick(/^a=fingerprint:sha-256 (.+)$/mi);
        if (!ufrag || !pwd || !print) return null;
        const fp = Uint8Array.from(print.split(':'), (h) => parseInt(h, 16));
        const cands = candidatesOf(sdp);
        if (fp.length !== 32 || !cands.length) return null;
        const u = enc.encode(ufrag), p = enc.encode(pwd);
        const out = [1, kind, u.length, ...u, p.length, ...p, ...fp, cands.length];
        for (const c of cands) out.push(c.kind, ...c.bytes, c.port >> 8, c.port & 255);
        return PREFIX + b64(new Uint8Array(out));
    }

    function decodeSignal(text) {
        const s = String(text || '').trim();
        if (!s.startsWith(PREFIX)) return null;
        const d = unb64(s.slice(PREFIX.length));
        if (!d || d.length < 40 || d[0] !== 1 || d[1] > 1) return null;
        let o = 2;
        const take = (n) => { if (o + n > d.length) throw new Error('short'); const v = d.slice(o, o + n); o += n; return v; };
        try {
            const kind = d[1];
            const ufrag = dec.decode(take(take(1)[0])), pwd = dec.decode(take(take(1)[0]));
            if (!/^[A-Za-z0-9+/]{4,}$/.test(ufrag) || !/^[A-Za-z0-9+/]{22,}$/.test(pwd)) return null;
            const fp = take(32);
            const n = take(1)[0];
            if (!n || n > MAX_CANDIDATES) return null;
            const candidates = [];
            for (let i = 0; i < n; i++) {
                const k = take(1)[0];
                const bytes = take(k === 4 ? 4 : 16);
                const port = take(2);
                let address;
                if (k === 4 || k === 6) {
                    if (!isLocalIp(bytes)) continue;
                    address = ipText(bytes);
                }
                else if (k === 7) address = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') + '.local';
                else return null;
                candidates.push({ address, port: (port[0] << 8) | port[1] });
            }
            if (o !== d.length || !candidates.length) return null;
            return { kind, ufrag, pwd, fingerprint: [...fp].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':'), candidates };
        } catch (_) { return null; }
    }

    function sdpFor(s) {
        const lines = [
            'v=0', 'o=- 4611731400430051336 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS',
            'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
            ...s.candidates.map((c, i) => `a=candidate:${i + 1} 1 udp ${2113937151 - i * 256} ${c.address} ${c.port} typ host generation 0`),
            'a=ice-ufrag:' + s.ufrag, 'a=ice-pwd:' + s.pwd, 'a=fingerprint:sha-256 ' + s.fingerprint,
            'a=setup:' + (s.kind === OFFER ? 'actpass' : 'active'), 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', '',
        ];
        return { type: s.kind === OFFER ? 'offer' : 'answer', sdp: lines.join('\r\n') };
    }

    function gathered(pc) {
        if (pc.iceGatheringState === 'complete') return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(done, GATHER_MS);
            pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') done(); });
        });
    }

    class RtcLinks {
        constructor(opts) {
            opts = opts || {};
            this.onFrame = opts.onFrame || (() => { });
            this.onLinkChange = opts.onLinkChange || (() => { });
            this.log = opts.log || (() => { });
            this.links = new Map();
            this.draft = null;
            this.seq = 0;
        }

        get linkList() { return [...this.links.values()].map((l) => ({ id: l.id, name: l.name, connected: l.open, kind: 'wifi' })); }
        get linkCount() { return [...this.links.values()].filter((l) => l.open).length; }

        _make() {
            const pc = new G.RTCPeerConnection({ iceServers: [] });
            const link = { id: 'wifi-' + (++this.seq), name: 'Wi-Fi link ' + this.seq, pc, dc: null, open: false, timer: null };
            const gone = () => this._drop(link);
            pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') gone(); });
            return link;
        }

        _wire(link, dc) {
            link.dc = dc;
            dc.binaryType = 'arraybuffer';
            const up = () => {
                if (link.open) return;
                link.open = true;
                clearTimeout(link.timer);
                this.log('wifi link up');
                this.onLinkChange();
            };
            dc.addEventListener('open', up);
            dc.addEventListener('close', () => this._drop(link));
            dc.addEventListener('message', (e) => {
                if (e.data instanceof ArrayBuffer && e.data.byteLength <= 256 * 1024) this.onFrame({ data: new Uint8Array(e.data), linkId: link.id, rssi: -40 });
            });
            if (dc.readyState === 'open') up();
        }

        _hold(link) {
            this.links.set(link.id, link);
            link.timer = setTimeout(() => { if (!link.open) this._drop(link); }, OPEN_MS);
        }

        _drop(link) {
            if (!this.links.has(link.id) && this.draft !== link) return;
            clearTimeout(link.timer);
            this.links.delete(link.id);
            if (this.draft === link) this.draft = null;
            const was = link.open;
            link.open = false;
            try { link.pc.close(); } catch (_) { }
            if (was) this.log('wifi link down');
            this.onLinkChange();
        }

        async createOffer() {
            if (this.draft) this._drop(this.draft);
            const link = this._make();
            this.draft = link;
            this._wire(link, link.pc.createDataChannel('nym-mesh', { ordered: true }));
            await link.pc.setLocalDescription(await link.pc.createOffer());
            await gathered(link.pc);
            return encodeSignal(OFFER, link.pc.localDescription.sdp);
        }

        async acceptOffer(text) {
            const s = decodeSignal(text);
            if (!s || s.kind !== OFFER) return null;
            const link = this._make();
            link.pc.addEventListener('datachannel', (e) => this._wire(link, e.channel));
            await link.pc.setRemoteDescription(sdpFor(s));
            await link.pc.setLocalDescription(await link.pc.createAnswer());
            await gathered(link.pc);
            const code = encodeSignal(ANSWER, link.pc.localDescription.sdp);
            if (!code) { this._drop(link); return null; }
            this._hold(link);
            return { code, linkId: link.id };
        }

        async acceptAnswer(text) {
            const s = decodeSignal(text);
            const link = this.draft;
            if (!s || s.kind !== ANSWER || !link) return null;
            this.draft = null;
            this._hold(link);
            await link.pc.setRemoteDescription(sdpFor(s));
            return link.id;
        }

        cancelDraft() { if (this.draft) this._drop(this.draft); }

        async sendTo(id, bytes) {
            const l = this.links.get(id);
            if (!l || !l.open || l.dc.bufferedAmount > BUFFER_LIMIT) return false;
            try { l.dc.send(bytes); return true; } catch (_) { return false; }
        }

        async broadcast(bytes, exceptLinkId) {
            let sent = false;
            for (const id of [...this.links.keys()]) if (id !== exceptLinkId && await this.sendTo(id, bytes)) sent = true;
            return sent;
        }

        async forget(id) { const l = this.links.get(id); if (l) this._drop(l); }
        stop() { this.cancelDraft(); for (const l of [...this.links.values()]) this._drop(l); }
    }

    class MultiTransport {
        constructor(opts) {
            this.log = opts.log || (() => { });
            this.onFrame = opts.onFrame || (() => { });
            this.onLinkChange = opts.onLinkChange || (() => { });
            const T = G.NymMeshTransport;
            const wire = { onFrame: (f) => this.onFrame(f), onLinkChange: (id) => this.onLinkChange(id), log: this.log };
            this.radio = T && T.isSupported() ? new T.WebBluetoothTransport(wire) : null;
            this.rtc = rtcSupported() ? new RtcLinks(wire) : null;
            this.parts = [this.radio, this.rtc].filter(Boolean);
        }
        get linkCount() { return this.parts.reduce((n, p) => n + p.linkCount, 0); }
        get linkList() { return this.parts.flatMap((p) => p.linkList); }
        _owner(id) { return this.rtc && this.rtc.links.has(id) ? this.rtc : this.radio; }
        async start() { if (this.radio) await this.radio.start(); }
        async stop() { if (this.radio) await this.radio.stop(); if (this.rtc) this.rtc.stop(); }
        addPeer() { return this.radio ? this.radio.addPeer() : Promise.reject(new Error('Bluetooth is not available in this browser')); }
        async forgetPeer(id) { const p = this._owner(id); if (p === this.rtc) return p.forget(id); return p ? p.forgetPeer(id) : undefined; }
        async sendTo(id, bytes) { const p = this._owner(id); return p && typeof p.sendTo === 'function' ? p.sendTo(id, bytes) : false; }
        dropLink(id) { const p = this._owner(id); if (p && typeof p.dropLink === 'function') p.dropLink(id); }
        async broadcast(bytes, exceptLinkId) {
            const done = await Promise.all(this.parts.map((p) => p.broadcast(bytes, exceptLinkId).catch(() => false)));
            return done.some(Boolean);
        }
    }

    const isSupported = () => rtcSupported() || !!(G.NymMeshTransport && G.NymMeshTransport.isSupported());

    G.NymMeshLinks = { PREFIX, OFFER, ANSWER, encodeSignal, decodeSignal, sdpFor, ipBytes, ipText, RtcLinks, MultiTransport, isSupported, rtcSupported };
})();
