// mesh-transport.js - Web Bluetooth transport for the mesh.

(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const P = () => G.NymMeshProtocol;

    const CONNECT_MS = 20000, WRITE_MS = 4000, SILENT_MS = 75000, SILENT_LIMIT_MS = 240000, TEND_MS = 20000;
    const RETRY_MS = [15, 40, 90, 180, 350];
    const LOST_BEFORE_DEAD = 3;

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const within = (promise, ms) => {
        let t;
        return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error('timed out')), ms); })])
            .finally(() => clearTimeout(t));
    };

    function isSupported() {
        return typeof navigator !== 'undefined' &&
            !!navigator.bluetooth &&
            typeof navigator.bluetooth.requestDevice === 'function';
    }

    class WebBluetoothTransport {
        constructor(opts) {
            opts = opts || {};
            this.onFrame = opts.onFrame || (() => { });
            this.onLinkChange = opts.onLinkChange || (() => { });
            this.log = opts.log || (() => { });
            this.links = new Map();
            this.watched = new Set();
            this.started = false;
            this._retryAt = new Map();
            this._failStreak = new Map();
        }

        get linkCount() {
            let n = 0;
            for (const l of this.links.values()) if (l.characteristic) n++;
            return n;
        }

        get linkList() {
            return [...this.links.values()].map(l => ({
                id: l.id,
                name: l.device.name || l.id.slice(0, 8),
                connected: !!l.characteristic,
            }));
        }

        async start() {
            if (this.started) return;
            this.started = true;
            this._tendTimer = setInterval(() => this._tend(), TEND_MS);
            await this.reconnectKnown();
        }

        async stop() {
            this.started = false;
            clearInterval(this._tendTimer);
            for (const link of this.links.values()) {
                try { if (link.device.gatt && link.device.gatt.connected) link.device.gatt.disconnect(); } catch (_) { }
            }
            this.links.clear();
            this.onLinkChange();
        }

        // Chrome exposes previously granted devices without a prompt.
        async reconnectKnown() {
            if (!navigator.bluetooth.getDevices) return;
            let devices = [];
            try { devices = await navigator.bluetooth.getDevices(); } catch (_) { return; }
            for (const device of devices) {
                this._track(device);
                this._watch(device);
                this._connect(device).catch(() => { });
            }
        }

        // Must be called from a user gesture: the chooser is browser UI.
        async addPeer() {
            const service = P().MeshConst.serviceUuid;
            const device = await navigator.bluetooth.requestDevice({
                filters: [{ services: [service] }],
                optionalServices: [service],
            });
            this._track(device);
            this._watch(device);
            await this._connect(device);
            return device.name || device.id;
        }

        async forgetPeer(id) {
            const link = this.links.get(id);
            if (!link) return;
            try { if (link.device.gatt && link.device.gatt.connected) link.device.gatt.disconnect(); } catch (_) { }
            try { if (link.device.forget) await link.device.forget(); } catch (_) { }
            this.links.delete(id);
            this.onLinkChange();
        }

        _track(device) {
            if (this.links.has(device.id)) return;
            this.links.set(device.id, { id: device.id, device, characteristic: null });
            device.addEventListener('gattserverdisconnected', () => {
                const link = this.links.get(device.id);
                if (link) link.characteristic = null;
                this.log('link down: ' + (device.name || device.id));
                this.onLinkChange();
                this._scheduleReconnect(device);
            });
        }

        // An advertisement means the peer is back in range; reconnect without waiting on a timer.
        _watch(device) {
            if (this.watched.has(device.id) || !device.watchAdvertisements) return;
            this.watched.add(device.id);
            device.addEventListener('advertisementreceived', (e) => {
                const link = this.links.get(device.id);
                if (link) link.rssi = e.rssi;
                if (this.started && (!link || !link.characteristic)) {
                    this._connect(device).catch(() => { });
                }
            });
            device.watchAdvertisements().catch(() => this.watched.delete(device.id));
        }

        _scheduleReconnect(device) {
            if (!this.started) return;
            const streak = (this._failStreak.get(device.id) || 0) + 1;
            this._failStreak.set(device.id, streak);
            clearTimeout(this._retryAt.get(device.id));
            const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(streak, 5))) * (0.6 + Math.random() * 0.8);
            this._retryAt.set(device.id, setTimeout(() => {
                this._retryAt.delete(device.id);
                if (this.started) this._connect(device).catch(() => { });
            }, delay));
        }

        async _connect(device) {
            if (!this.started || !device.gatt) return;
            const link = this.links.get(device.id);
            if (!link || link.connecting || link.characteristic) return;
            link.connecting = true;
            try {
                const server = device.gatt.connected ? device.gatt : await within(device.gatt.connect(), CONNECT_MS);
                const service = await within(server.getPrimaryService(P().MeshConst.serviceUuid), CONNECT_MS);
                const characteristic = await within(service.getCharacteristic(P().MeshConst.characteristicUuid), CONNECT_MS);
                this._listen(link, characteristic);
                await within(characteristic.startNotifications(), CONNECT_MS);
                if (!this.started || this.links.get(device.id) !== link) return;
                link.characteristic = characteristic;
                link.heardAt = Date.now();
                link.lost = 0;
                this._failStreak.delete(device.id);
                this.log('link up: ' + (device.name || device.id));
                this.onLinkChange(device.id);
            } catch (err) {
                this.log('connect failed (' + (device.name || device.id) + '): ' + (err && err.message));
                if (device.gatt.connected) { try { device.gatt.disconnect(); } catch (_) { } }
                this._scheduleReconnect(device);
                throw err;
            } finally {
                link.connecting = false;
            }
        }

        async sendTo(linkId, bytes) {
            return this.broadcast(bytes, null, linkId);
        }

        // [exceptLinkId] suppresses the hop a relayed packet arrived on.
        async broadcast(bytes, exceptLinkId, onlyLinkId) {
            const targets = [];
            for (const link of this.links.values()) {
                if (!link.characteristic) continue;
                if (exceptLinkId && link.id === exceptLinkId) continue;
                if (onlyLinkId && link.id !== onlyLinkId) continue;
                targets.push(link);
            }
            await Promise.all(targets.map((link) => this._queueWrite(link, bytes)));
            return targets.length > 0;
        }

        _queueWrite(link, bytes) {
            const run = () => this._write(link, bytes);
            link.writing = (link.writing || Promise.resolve()).then(run, run);
            return link.writing;
        }

        async _write(link, bytes) {
            const target = link.characteristic;
            for (let i = 0; target && link.characteristic === target; i++) {
                try {
                    await within(target.writeValueWithoutResponse ? target.writeValueWithoutResponse(bytes) : target.writeValue(bytes), WRITE_MS);
                    link.lost = 0;
                    return;
                } catch (err) {
                    const gone = !link.device.gatt || !link.device.gatt.connected;
                    if (!gone && i < RETRY_MS.length) { await wait(RETRY_MS[i]); continue; }
                    link.lost = (link.lost || 0) + 1;
                    if ((gone || link.lost >= LOST_BEFORE_DEAD) && link.characteristic === target) {
                        this.log('write failed: ' + (err && err.message));
                        this._linkDown(link);
                    }
                    return;
                }
            }
        }

        _linkDown(link) {
            link.characteristic = null;
            this.onLinkChange();
            if (link.device.gatt && link.device.gatt.connected) {
                try { link.device.gatt.disconnect(); return; } catch (_) { }
            }
            this._scheduleReconnect(link.device);
        }

        dropLink(id) {
            const link = this.links.get(id);
            if (link && link.characteristic) this._linkDown(link);
        }

        _tend() {
            const now = Date.now();
            for (const link of this.links.values()) {
                if (!link.characteristic) continue;
                const silent = now - (link.heardAt || now);
                if (silent >= SILENT_LIMIT_MS) this._linkDown(link);
                else if (silent >= SILENT_MS) this._refresh(link).catch(() => { });
            }
        }

        async _refresh(link) {
            if (link.connecting || !link.device.gatt || !link.device.gatt.connected) return;
            const old = link.characteristic;
            try {
                const service = await within(link.device.gatt.getPrimaryService(P().MeshConst.serviceUuid), CONNECT_MS);
                const next = await within(service.getCharacteristic(P().MeshConst.characteristicUuid), CONNECT_MS);
                await within(next.startNotifications(), CONNECT_MS);
                if (link.characteristic !== old) return;
                if (next !== old) this._listen(link, next);
                link.characteristic = next;
                this.onLinkChange(link.id);
            } catch (err) {
                this.log('quiet link gone: ' + (err && err.message));
                if (link.characteristic === old) this._linkDown(link);
            }
        }

        _listen(link, characteristic) {
            characteristic.addEventListener('characteristicvaluechanged', (e) => {
                const v = e.target.value;
                if (!v) return;
                link.heardAt = Date.now();
                const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice();
                this.onFrame({ data: bytes, linkId: link.id, rssi: link.rssi || 0 });
            });
        }
    }

    G.NymMeshTransport = { isSupported, WebBluetoothTransport };
})();
