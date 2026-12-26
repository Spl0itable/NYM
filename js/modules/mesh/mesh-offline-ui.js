(function () {
    const V = () => window.NymMeshEvents;
    const N = () => window.NymMeshNotices;
    const K = () => window.NymMeshLinks;
    const P = () => window.NymMeshProtocol;
    const DB_NAME = 'nym-mesh-store';
    const GATEWAY_KEY = 'nym_mesh_gateway';
    const COVER_KEY = 'nym_mesh_cover';
    const GW_SUB = 'mesh-gw-';
    const GW_MAX_PEERS = 8;
    const UPLINK_PER_MINUTE = 90;
    const SAVE_MS = 1500;
    const PACK_NAME = 'nymchat-mail.nympack';
    const LIFETIME_LABELS = ['1 hour', '6 hours', '24 hours', '7 days'];

    let dbPromise = null;
    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve) => {
            let req;
            try { req = indexedDB.open(DB_NAME, 1); } catch (_) { resolve(null); return; }
            req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
            req.onsuccess = () => { req.result.onversionchange = () => { req.result.close(); dbPromise = null; }; resolve(req.result); };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        });
        return dbPromise;
    }
    async function kv(mode, run) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction('kv', mode);
                const r = run(tx.objectStore('kv'));
                tx.oncomplete = () => resolve(r.result);
                tx.onerror = tx.onabort = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }

    const icon = (inner, size) => `<svg viewBox="0 0 24 24" width="${size || 16}" height="${size || 16}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
    const ICONS = {
        sos: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><path d="M12 9v4M12 17h.01"></path>',
        pin: '<path d="M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V17h14v-1.8a2 2 0 0 0-1.1-1.8l-1.8-.9A2 2 0 0 1 15 10.8V7h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"></path>',
        qr: '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><path d="M14 14h3v3M21 14v.01M14 21h.01M21 17v4h-4"></path>',
        out: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"></path>',
        in: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"></path>',
        close: '<path d="M18 6 6 18M6 6l12 12"></path>',
        nav: '<path d="M12 2 19 21l-7-4-7 4z"></path>',
    };
    const el = (tag, cls, text) => {
        const d = document.createElement(tag);
        if (cls) d.className = cls;
        if (text !== undefined) d.textContent = text;
        return d;
    };

    Object.assign(NYM.prototype, {
        _meshSave(kind) {
            if (!this._meshSaveDue) this._meshSaveDue = new Set();
            this._meshSaveDue.add(kind);
            if (this._meshSaveTimer) return;
            this._meshSaveTimer = setTimeout(() => { this._meshSaveTimer = null; this._meshSaveNow(); }, SAVE_MS);
        },

        async _meshSaveNow() {
            const mesh = this._mesh;
            const due = this._meshSaveDue;
            this._meshSaveDue = null;
            if (!mesh || !due || this._panicking) return;
            const rows = {
                events: () => mesh.events.export(),
                notices: () => mesh.exportNotices(),
                courier: () => mesh.couriers.export(),
            };
            for (const kind of due) if (rows[kind]) await kv('readwrite', (s) => s.put(rows[kind](), kind));
        },

        _meshForgetStores() {
            clearTimeout(this._meshSaveTimer);
            this._meshSaveTimer = null;
            this._meshSaveDue = null;
            if (this._mesh && this._mesh.events) this._mesh.events.clear();
            try { indexedDB.deleteDatabase(DB_NAME); } catch (_) { }
        },

        async _meshRestoreStores() {
            const mesh = this._mesh;
            if (!mesh || this._meshStoresRestored) return;
            this._meshStoresRestored = true;
            const [events, notices, courier] = await Promise.all(['events', 'notices', 'courier'].map((k) => kv('readonly', (s) => s.get(k))));
            mesh.events.restore(events);
            await mesh.restoreNotices(notices);
            mesh.couriers.restore(courier);
        },

        meshGatewayOn() {
            try { return localStorage.getItem(GATEWAY_KEY) !== '0'; } catch (_) { return true; }
        },

        setMeshGateway(on) {
            try { localStorage.setItem(GATEWAY_KEY, on ? '1' : '0'); } catch (_) { }
            if (this._mesh && this._mesh.running) this._mesh._broadcastAnnounce().catch(() => { });
            this._meshGatewayTick();
        },

        meshCoverOn() {
            try { return localStorage.getItem(COVER_KEY) === '1'; } catch (_) { return false; }
        },

        setMeshCover(on) {
            try { if (on) localStorage.setItem(COVER_KEY, '1'); else localStorage.removeItem(COVER_KEY); } catch (_) { }
            if (this._mesh && this._mesh.coverChanged) this._mesh.coverChanged();
        },

        _meshCarriesEvents() {
            const m = this._mesh;
            return !!(m && m.running && !m.ghostEnabled && m.linkCount > 0 && m.eventCarriers && m.eventCarriers.length);
        },

        _meshOfferEvent(ev, tier) {
            const mesh = this._mesh;
            if (!mesh || !mesh.running || !mesh.events || mesh.ghostEnabled || tier === 2 || !ev || !ev.sig) return;
            if (!V().CARRIED_KINDS.has(ev.kind) || V().refusal(ev, Date.now())) return;
            if (typeof this._anonLaneEvent === 'function' && this._anonLaneEvent(ev)) return;
            const online = this._anyRelayOpen();
            if (online) {
                const offline = mesh.eventCarriers.filter((p) => !(p.nymCaps & V().CAP_INTERNET));
                if (!offline.length) return;
                const to = ev.kind === V().KIND_WRAP ? V().tagOf(ev, 'p') : null;
                if (to && this.users && this.users.has(to) && !offline.some((p) => p.nostrPubkey === to)) return;
            }
            mesh.offerEvent(ev).then((n) => {
                if (n && !online) this._meshNoteCarried(ev.id);
            }).catch(() => { });
        },

        _meshNoteCarried(eventId) {
            const dom = this._queuedSends && this._queuedSends.get(eventId);
            if (!dom) return;
            if (!this._meshCarriedDoms) this._meshCarriedDoms = new Set();
            this._meshCarriedDoms.add(dom);
            if (this._meshCarriedDoms.size > 500) this._meshCarriedDoms.delete(this._meshCarriedDoms.values().next().value);
            this._paintQueued(dom, true);
        },

        async _meshVerifyCarried(ev) {
            if (typeof this._bridgeBlocked === 'function' && this._bridgeBlocked(ev)) return false;
            if (typeof this._encryptedBlobDrop === 'function' && this._encryptedBlobDrop(ev)) return false;
            return !!(await this._verifyRelayEventAsync(ev));
        },

        _onMeshNymEvent(ev) {
            this.handleRelayMessage(['EVENT', 'mesh-event', ev], 'mesh');
            this._meshUplink(ev);
            this._meshQueueRender();
        },

        _meshUplink(ev) {
            if (!this.connected || !this.meshGatewayOn() || !this._anyRelayOpen()) return false;
            if (!this._meshUplinked) this._meshUplinked = new Set();
            if (this._meshUplinked.has(ev.id)) return false;
            const now = Date.now();
            this._meshUplinkAt = (this._meshUplinkAt || []).filter((t) => now - t < 60000);
            if (this._meshUplinkAt.length >= UPLINK_PER_MINUTE) {
                if (!this._meshUplinkRetry) this._meshUplinkRetry = setTimeout(() => { this._meshUplinkRetry = null; this._meshUplinkAll(); }, 30000);
                return false;
            }
            this._meshUplinkAt.push(now);
            this._meshUplinked.add(ev.id);
            while (this._meshUplinked.size > 5000) this._meshUplinked.delete(this._meshUplinked.values().next().value);
            if (ev.kind === V().KIND_WRAP) this.sendDMToRelays(['EVENT', ev], { tier: 1 });
            else this.broadcastEvent(['EVENT', ev]);
            this._meshLogLine('published a carried event');
            return true;
        },

        _meshUplinkAll() {
            const mesh = this._mesh;
            if (!mesh || !mesh.events) return;
            for (const r of [...mesh.events.rows.values()]) if (!r.own) this._meshUplink(r.ev);
        },

        _meshGatewayTick() {
            const mesh = this._mesh;
            const want = new Set();
            const online = !!(mesh && mesh.running && mesh.eventCarriers && !mesh.ghostEnabled && this.connected && this.meshGatewayOn());
            if (online) {
                for (const p of mesh.eventCarriers) {
                    if (want.size >= GW_MAX_PEERS) break;
                    if (p.nymCaps & V().CAP_INTERNET || !p.nostrLinkVerified || !p.nostrPubkey || p.nostrPubkey === this.pubkey) continue;
                    if (this.blockedUsers && this.blockedUsers.has(p.nostrPubkey)) continue;
                    want.add(p.nostrPubkey);
                }
            }
            if (!this._meshGwSubs) this._meshGwSubs = new Map();
            for (const [pk, id] of [...this._meshGwSubs]) {
                if (want.has(pk)) continue;
                this._meshGwSubs.delete(pk);
                try { this.closeFewRelaysSub(id); } catch (_) { }
            }
            for (const pk of want) {
                if (this._meshGwSubs.has(pk)) continue;
                const id = GW_SUB + pk.slice(0, 8) + Math.random().toString(36).slice(2, 8);
                this._meshGwSubs.set(pk, id);
                this.sendRequestToFewRelays(['REQ', id, { kinds: [1059], '#p': [pk], since: Math.floor(Date.now() / 1000) - 3 * 86400, limit: 60 }]);
                this._meshLogLine('fetching messages for someone nearby without internet');
            }
        },

        _meshGatewayMessage(msg) {
            const ev = msg[0] === 'EVENT' ? msg[2] : null;
            const mesh = this._mesh;
            if (!ev || !mesh || !mesh.running || !this._meshGwSubs) return;
            const pk = V().tagOf(ev, 'p');
            if (this._meshGwSubs.get(pk) !== msg[1] || mesh.events.has(ev.id)) return;
            this._meshVerifyCarried(ev).then((ok) => {
                if (!ok) return;
                if (!this._meshUplinked) this._meshUplinked = new Set();
                this._meshUplinked.add(ev.id);
                return mesh.addCarriedEvent(ev);
            }).catch(() => { });
        },

        _meshOfflineEdge(connected) {
            if (this._mesh && this._mesh.running) this._mesh._broadcastAnnounce().catch(() => { });
            if (connected) setTimeout(() => this._meshUplinkAll(), 4000);
            this._meshGatewayTick();
        },

        _meshQueueRender() {
            if (this._meshRenderTimer || !this._meshPageOpen) return;
            this._meshRenderTimer = setTimeout(() => { this._meshRenderTimer = null; this._renderMeshPanel(); }, 400);
        },

        _meshNoticeAuthor(n) {
            const mesh = this._mesh;
            const hex = P().toHex(n.authorKey);
            if (mesh && mesh.ownsNotice(n)) return { own: true, name: this.uiText('You'), suffix: '', pubkey: this.pubkey };
            const peer = mesh ? mesh.peerList.find((p) => p.signingPublicKey && P().toHex(p.signingPublicKey) === hex) : null;
            const pk = this._meshLinkedKey(peer);
            const name = window.NymSuffix && typeof window.NymSuffix.receiveMesh === 'function' ? window.NymSuffix.receiveMesh(n.nickname || '', pk || '') : n.nickname;
            return { own: false, name: name || this.uiText('Someone nearby'), suffix: pk ? '#' + this.getPubkeySuffix(pk) : '', pubkey: pk };
        },

        _meshNoticeHidden(n) {
            const a = this._meshNoticeAuthor(n);
            if (a.own) return false;
            if (this._meshHiddenNotices && this._meshHiddenNotices.has(P().toHex(n.id))) return true;
            if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(a.pubkey || '', n.nickname || '')) return true;
            return typeof this.isContentHidden === 'function' && this.isContentHidden({ id: 'mesh-notice-' + P().toHex(n.id), content: n.content, author: n.nickname || '', pubkey: a.pubkey || '', isOwn: false });
        },

        _meshNoticeList() {
            const mesh = this._mesh;
            return mesh && mesh.notices ? mesh.notices.list.filter((n) => !this._meshNoticeHidden(n)) : [];
        },

        _meshNoticeAge(n) {
            const min = Math.max(0, Math.round((Date.now() - n.createdAt) / 60000));
            if (min < 1) return this.uiText('Just now');
            if (min < 60) return this.uiText('{count} min ago', { count: min });
            if (min < 1440) return this.uiText('{count} h ago', { count: Math.round(min / 60) });
            return this.uiText('{count} d ago', { count: Math.round(min / 1440) });
        },

        _meshPlaceText(place) {
            const me = this._meshMyPlace;
            if (!me) return place.lat.toFixed(5) + ', ' + place.lon.toFixed(5);
            const m = N().distanceMeters(me, place);
            const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
            const dir = dirs[Math.round(N().bearingDegrees(me, place) / 45) % 8];
            return (m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km') + ' ' + dir;
        },

        _onMeshNotices() {
            this._renderMeshNoticeStrip();
            this._meshQueueRender();
        },

        _meshMayAlert(n) {
            const now = Date.now();
            const by = P().toHex(n.authorKey);
            const recent = (this._meshAlerts || []).filter((a) => now - a.at < 300000);
            this._meshAlerts = recent;
            if (recent.length >= 6 || recent.filter((a) => a.by === by).length >= 2) return false;
            recent.push({ at: now, by });
            return true;
        },

        _onMeshNoticeArrived(n) {
            if (n.kind !== N().KIND_POST || this._meshNoticeHidden(n)) return;
            const a = this._meshNoticeAuthor(n);
            if (a.own || !N().isUrgent(n) || !this._meshMayAlert(n)) return;
            const sos = N().parseSos(n.content);
            const who = a.name + a.suffix;
            const title = sos ? this.uiText('SOS from {name}', { name: who }) : this.uiText('Urgent notice from {name}', { name: who });
            const text = sos ? sos.text : N().noticeWords(n.content);
            this.showToast(sos ? this.uiText('SOS from {name}: {text}', { name: who, text }) : this.uiText('Urgent notice from {name}: {text}', { name: who, text }), { kind: 'error', action: this.uiText('Open'), onAction: () => this.openMeshPanel() });
            if (document.hidden && typeof this.showNotification === 'function') {
                this.showNotification(title, text, { type: 'channel', channel: window.NymMeshChannel.KEY, geohash: window.NymMeshChannel.KEY, id: '#' + window.NymMeshChannel.KEY, eventId: 'mesh-notice-' + P().toHex(n.id), stableId: true }, n.createdAt);
            }
        },

        async _meshLocate() {
            const p = typeof this._gtPosition === 'function' ? await this._gtPosition() : { error: 'none' };
            if (!p.error) { this._meshMyPlace = { lat: p.lat, lon: p.lon, acc: p.acc }; this._meshQueueRender(); }
            return p;
        },

        _meshStripShown() {
            return !this.inPMMode && typeof this.isBluetoothMeshChannel === 'function' && this.isBluetoothMeshChannel(this.currentGeohash || this.currentChannel);
        },

        _renderMeshNoticeStrip() {
            const strip = document.getElementById('meshNoticeStrip');
            if (!strip) return;
            const list = this._meshStripShown() ? this._meshNoticeList() : [];
            strip.hidden = !list.length;
            if (!list.length) return;
            const n = list[0];
            const a = this._meshNoticeAuthor(n);
            strip.classList.toggle('urgent', N().isUrgent(n));
            strip.innerHTML = icon(N().parseSos(n.content) ? ICONS.sos : ICONS.pin, 14);
            strip.append(el('b', '', a.name + a.suffix), el('span', '', N().noticeWords(n.content.replace(N().SOS_MARK, '')).trim()));
            if (list.length > 1) strip.append(el('i', '', '+' + (list.length - 1)));
        },

        _meshOfflineHtml(peers, running) {
            const esc = (s) => this.escapeHtml(String(s == null ? '' : s));
            const u = (s, args) => esc(this.uiText(s, args));
            const mesh = this._mesh;
            const section = (title) => `<div class="nav-title mesh-sec"><span class="nav-title-text">${title}</span></div>`;
            const tile = (i) => `<span class="channel-tile" aria-hidden="true">${icon(ICONS[i], 12)}</span>`;
            const act = (id, i, name, sub) => `<div class="mesh-row mesh-tappable" role="button" tabindex="0" data-action="${id}">${tile(i)}<span class="mesh-row-text"><span class="mesh-row-name">${name}</span><span class="mesh-row-sub">${sub}</span></span></div>`;
            const toggle = (id, action, title, sub, on) => `<div class="mesh-power">
                        <div class="mesh-power-text">
                            <div class="mesh-power-title">${u(title)}</div>
                            <div class="mesh-power-sub">${u(sub)}</div>
                        </div>
                        <label class="nym-switch" title="${u(title)}">
                            <input type="checkbox" role="switch" id="${id}" data-on-change="${action}" aria-label="${u(title)}"${on ? ' checked' : ''}>
                            <span class="nym-switch-track" aria-hidden="true"><span class="nym-switch-thumb"></span></span>
                        </label>
                    </div>`;
            const list = this._meshNoticeList();
            const rows = list.map((n) => {
                const a = this._meshNoticeAuthor(n);
                const sos = N().parseSos(n.content);
                const place = N().noticePlace(n.content);
                const id = P().toHex(n.id);
                const who = window.NymSuffix.sqHtml(a.name, a.suffix);
                const go = place ? `<button type="button" class="mesh-place" data-action="meshOpenPlace" data-lat="${place.lat}" data-lon="${place.lon}">${icon(ICONS.nav, 12)}<span>${esc(this._meshPlaceText(place))}</span></button>` : '';
                return `<div class="mesh-notice${N().isUrgent(n) ? ' urgent' : ''}" data-notice-id="${id}">
                    <div class="mesh-notice-top"><span class="mesh-notice-who">${who}</span><span class="mesh-notice-age">${esc(this._meshNoticeAge(n))}</span>
                    <button type="button" class="mesh-icon-btn" data-action="${a.own ? 'meshWithdrawNotice' : 'meshHideNotice'}" data-notice-id="${id}" aria-label="${u(a.own ? 'Remove notice' : 'Hide notice')}">${icon(ICONS.close, 14)}</button></div>
                    <div class="mesh-notice-text">${sos ? '<b>SOS</b> ' : ''}${esc(N().noticeWords(sos ? sos.text : n.content))}</div>${go}</div>`;
            }).join('');
            const carrying = mesh && mesh.events ? [...mesh.events.rows.values()].filter((r) => !r.own).length + mesh.couriers.size : 0;
            const helpers = running && mesh.eventCarriers ? mesh.eventCarriers.filter((p) => p.nymCaps & V().CAP_INTERNET).length : 0;
            const box = running && peers.some((p) => (p.nymCaps || 0) & V().CAP_BOX);
            const map = running && peers.length && typeof mesh.meshEdges === 'function' ? section(u('Mesh map')) + this._meshMapHtml(peers) : '';
            return {
                notices: section(u('Notices nearby')) + rows +
                    act('meshOpenSos', 'sos', u('Send an SOS'), u('Alerts every phone in reach, with your place')) +
                    act('meshOpenNotice', 'pin', u('Pin a notice'), u('Stays up to 7 days, also for late arrivals')),
                map,
                carry: section(u('Messages without internet')) +
                    `<p class="mesh-hint">${u(helpers ? 'Someone nearby has internet and is passing your messages on.' : box ? 'There is a drop box nearby. It keeps messages for up to 6 days and hands them on to people who pass by.' : 'Private messages and groups travel from phone to phone until they arrive.')}</p>` +
                    toggle('meshGatewaySwitch', 'meshToggleGateway', 'Share my internet with the mesh', 'Delivers sealed messages for people nearby who are offline', this.meshGatewayOn()) +
                    toggle('meshCoverSwitch', 'meshToggleCover', 'Decoy traffic', 'Sends fake messages to Nymchat phones nearby and passes yours through them, so nobody listening can tell when you write. Uses more battery.', this.meshCoverOn()) +
                    act('meshExportPack', 'out', u('Save a mail pack'), carrying ? esc(this.uiText('Carrying {count} for others', { count: carrying })) : u('A file of sealed messages to hand over any way you like')) +
                    act('meshImportPack', 'in', u('Open a mail pack'), u('Reads your messages and carries the rest')),
                link: act('meshOpenLink', 'qr', u('Link phones by code'), u('Over the same Wi-Fi or hotspot, no internet needed')),
            };
        },

        _meshMapHtml(peers) {
            const mesh = this._mesh;
            const size = 280;
            const names = new Map(peers.map((p) => [p.peerID, p.nickname || p.peerID.slice(0, 6)]));
            const shown = new Set([mesh.peerID, ...peers.map((p) => p.peerID)]);
            const edges = mesh.meshEdges().filter((e) => shown.has(e.a) && shown.has(e.b));
            const at = new Map(window.NymMeshTopology.layoutMap(mesh.peerID, [...shown].slice(0, 40), edges, size).map((d) => [d.id, d]));
            const esc = (s) => this.escapeHtml(String(s));
            const lines = edges.filter((e) => at.has(e.a) && at.has(e.b)).map((e) => {
                const a = at.get(e.a), b = at.get(e.b);
                return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"${e.mutual ? '' : ' class="weak"'}></line>`;
            }).join('');
            const dots = [...at.values()].map((d) => {
                const self = d.id === mesh.peerID;
                const name = self ? this.uiText('You') : names.get(d.id) || d.id.slice(0, 6);
                const p = self ? null : peers.find((x) => x.peerID === d.id);
                const net = p && p.nymCaps & V().CAP_INTERNET;
                return `<g class="${self ? 'me' : ''}${net ? ' net' : ''}"><circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="${self ? 9 : 7}"></circle><text x="${d.x.toFixed(1)}" y="${(d.y + 20).toFixed(1)}">${esc(Array.from(name).slice(0, 12).join(''))}</text></g>`;
            }).join('');
            const ys = [...at.values()].map((d) => d.y);
            const top = Math.min(...ys) - 24;
            const tall = Math.max(...ys) + 36 - top;
            return `<div class="mesh-map"><svg viewBox="0 ${top.toFixed(1)} ${size} ${tall.toFixed(1)}" role="img" aria-label="${esc(this.uiText('Map of who hears whom'))}">${lines}${dots}</svg></div>`;
        },

        meshOpenPlace(lat, lon) {
            const a = Number(lat), b = Number(lon);
            if (!Number.isFinite(a) || !Number.isFinite(b)) return;
            if (!this._meshMyPlace) { this._meshLocate().catch(() => { }); }
            if (typeof this.showGeohashExplorer !== 'function') return;
            this.showGeohashExplorer();
            const fly = (tries) => {
                if (this.geohashMap && this.geohashMap.flyToPoint) this.geohashMap.flyToPoint(a, b, 12);
                else if (tries) setTimeout(() => fly(tries - 1), 250);
            };
            setTimeout(() => fly(20), 300);
        },

        meshWithdrawNotice(id) {
            if (this._mesh) this._mesh.withdrawNotice(id).then(() => this._onMeshNotices());
        },

        meshHideNotice(id) {
            if (!this._meshHiddenNotices) this._meshHiddenNotices = new Set();
            this._meshHiddenNotices.add(id);
            this._onMeshNotices();
        },

        async _meshPost(o) {
            const mesh = this._meshService();
            if (!mesh.running) await this.startMesh();
            const n = await mesh.postNotice(o);
            this.showToast(this.uiText(!n ? 'Could not post the notice.' : mesh.linkCount ? 'Sent across the mesh.' : 'Saved. It goes out when a phone comes into range.'), { kind: n ? 'success' : 'error' });
            this._onMeshNotices();
            return n;
        },

        _meshField(body, label, max) {
            const wrap = el('div', 'form-group');
            const input = el('textarea', 'form-textarea');
            input.rows = 3;
            input.maxLength = max;
            input.placeholder = label;
            input.setAttribute('aria-label', label);
            wrap.append(input);
            body.append(wrap);
            return input;
        },

        _meshCheck(body, label, on) {
            const wrap = el('label', 'app-dialog-checkbox');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = on;
            wrap.append(box, el('span', '', label));
            body.append(wrap);
            return box;
        },

        openMeshNotice() {
            const { modal, body } = this._shareModal('meshNoticeModal', 'Pin a notice');
            body.textContent = '';
            const input = this._meshField(body, this.uiText('What should people nearby know?'), 500);
            let life = 2;
            const chips = el('div', 'share-chips');
            LIFETIME_LABELS.forEach((label, i) => {
                const b = el('button', '', this.uiText(label));
                b.type = 'button';
                b.setAttribute('aria-pressed', String(i === life));
                b.addEventListener('click', () => { life = i; chips.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', String(j === life))); });
                chips.append(b);
            });
            const urgent = this._meshCheck(body, this.uiText('Urgent: alert everyone who gets it'), false);
            const go = el('button', 'send-btn', this.uiText('Post notice'));
            go.type = 'button';
            go.id = 'meshNoticePost';
            go.addEventListener('click', async () => {
                if (!input.value.trim()) { input.focus(); return; }
                go.disabled = true;
                const n = await this._meshPost({ content: input.value, lifetimeMs: N().LIFETIMES_MS[life], urgent: urgent.checked });
                go.disabled = false;
                if (n) window.closeModal('meshNoticeModal');
            });
            body.append(chips, el('div', 'share-hint', this.uiText('Anyone nearby can read this. It is signed with your mesh key.')), go);
            modal.classList.add('active');
            setTimeout(() => input.focus(), 60);
        },

        openMeshSos() {
            const { modal, body } = this._shareModal('meshSosModal', 'Send an SOS');
            body.textContent = '';
            body.append(el('div', 'share-note share-warning', this.uiText('This alerts every phone in reach of the mesh. It does not call emergency services.')));
            const input = this._meshField(body, this.uiText('What do you need? (optional)'), 280);
            const place = this._meshCheck(body, this.uiText('Include my location'), true);
            const status = el('div', 'share-scan-status');
            status.setAttribute('role', 'status');
            const go = el('button', 'send-btn danger', this.uiText('Send SOS'));
            go.type = 'button';
            go.id = 'meshSosSend';
            go.addEventListener('click', async () => {
                go.disabled = true;
                let uri = '';
                if (place.checked) {
                    status.textContent = this.uiText('Getting your location…');
                    const p = await this._meshLocate();
                    if (p.error) status.textContent = this.uiText('Could not get your location. Sending without it.');
                    else uri = 'geo:' + p.lat.toFixed(5) + ',' + p.lon.toFixed(5) + ';u=' + Math.max(1, Math.round(p.acc || 1));
                }
                const n = await this._meshPost({ content: N().sosText(input.value, uri), lifetimeMs: N().LIFETIMES_MS[2], urgent: true });
                go.disabled = false;
                if (n) window.closeModal('meshSosModal');
            });
            body.append(status, go);
            modal.classList.add('active');
        },

        async meshExportPack() {
            const mesh = this._meshService();
            if (!mesh.identity) { await this.startMesh(); }
            const pack = await mesh.exportPack();
            if (!pack.count) { this.showToast(this.uiText('Nothing to carry yet.'), { kind: 'info' }); return; }
            const file = new File([pack.bytes], PACK_NAME, { type: 'application/octet-stream' });
            if (navigator.canShare && navigator.canShare({ files: [file] }) && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
                try { await navigator.share({ files: [file] }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
            }
            const url = URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = url;
            a.download = PACK_NAME;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
        },

        meshImportPack() {
            const input = document.createElement('input');
            input.type = 'file';
            input.addEventListener('change', async () => {
                const f = input.files && input.files[0];
                if (f) await this._meshTakePack(new Uint8Array(await f.arrayBuffer()));
            });
            input.click();
        },

        async _meshTakePack(bytes) {
            const mesh = this._meshService();
            if (!mesh.identity) { await this.startMesh(); }
            const got = await mesh.importPack(bytes);
            const n = got ? got.events + got.notices + got.courier : 0;
            this.showToast(got ? this.uiText(n ? '{count} new items from the mail pack.' : 'Nothing new in this mail pack.', { count: n }) : this.uiText('This is not a mail pack.'), { kind: got ? 'success' : 'error' });
            this._onMeshNotices();
            return got;
        },

        openMeshLink() {
            const rtc = this._meshRtc();
            const { modal, body } = this._shareModal('meshLinkModal', 'Link phones by code');
            body.textContent = '';
            if (!rtc) { body.append(el('div', 'share-refusal', this.uiText('This browser cannot link phones.'))); modal.classList.add('active'); return; }
            body.append(el('div', 'share-note', this.uiText('Put both phones on the same Wi-Fi, or turn on the hotspot on one and join it with the other. No internet is needed.')));
            const row = el('div', 'share-actions');
            const show = this._shareButton('Show my code');
            show.id = 'meshLinkShow';
            show.addEventListener('click', () => this._meshLinkHost());
            const scan = this._shareButton('Scan a code');
            scan.id = 'meshLinkScan';
            scan.addEventListener('click', () => this._meshLinkScan(K().OFFER));
            row.append(show, scan);
            body.append(row);
            modal.classList.add('active');
        },

        _meshRtc() {
            const t = this._meshService().transport;
            return t && t.rtc ? t.rtc : null;
        },

        async _meshPrimeCamera() {
            try {
                const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
                return () => s.getTracks().forEach((t) => t.stop());
            } catch (_) { return () => { }; }
        },

        async _meshShowCode(text, words, next) {
            const { modal, body } = this._shareModal('meshLinkModal', 'Link phones by code');
            body.textContent = '';
            const card = el('div', 'share-qr-card');
            const canvas = document.createElement('canvas');
            canvas.id = 'meshLinkQr';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', this.uiText('Code to link phones'));
            card.append(canvas);
            body.append(card, el('div', 'share-note', words));
            if (next) body.append(next);
            modal.classList.add('active');
            try { await window.loadScriptOnce(window.NYM_CDN.qrcode); } catch (_) { return; }
            if (await window.NymShareQr.draw(canvas, text, { cssWidth: 260, dpr: window.devicePixelRatio || 1 })) canvas.dataset.qrText = text;
        },

        async _meshLinkHost() {
            if (!this._meshService().running) await this.startMesh();
            const done = await this._meshPrimeCamera();
            let code = null;
            try { code = await this._meshRtc().createOffer(); } catch (_) { code = null; }
            done();
            if (!code) { this.showToast(this.uiText('No Wi-Fi or hotspot found. Join one and try again.'), { kind: 'error' }); return; }
            const next = this._shareButton('Scan their code');
            next.id = 'meshLinkNext';
            next.addEventListener('click', () => this._meshLinkScan(K().ANSWER));
            await this._meshShowCode(code, this.uiText('Let the other phone scan this, then scan the code it shows.'), next);
        },

        _meshLinkScan(kind) {
            window.closeModal('meshLinkModal');
            this.openShareScanner((text) => this.meshTakeCode(text, kind));
        },

        async meshTakeCode(text, kind) {
            const s = K().decodeSignal(text);
            if (!s || (kind !== undefined && s.kind !== kind)) { this.showToast(this.uiText('That is not a link code.'), { kind: 'error' }); return false; }
            if (!this._meshService().running) await this.startMesh();
            const rtc = this._meshRtc();
            try {
                if (s.kind === K().ANSWER) {
                    const id = await rtc.acceptAnswer(text);
                    if (id) this._meshAwaitLink(id);
                    return !!id;
                }
                const done = await this._meshPrimeCamera();
                const r = await rtc.acceptOffer(text);
                done();
                if (!r) throw new Error('no answer');
                this._meshAwaitLink(r.linkId);
                await this._meshShowCode(r.code, this.uiText('Now let the first phone scan this code.'));
                return true;
            } catch (_) {
                this.showToast(this.uiText('Could not link. Check both phones are on the same Wi-Fi or hotspot.'), { kind: 'error' });
                return false;
            }
        },

        _meshAwaitLink(id) {
            const rtc = this._meshRtc();
            const started = Date.now();
            const tick = () => {
                const l = rtc.links.get(id);
                if (l && l.open) {
                    window.closeModal('meshLinkModal');
                    this.showToast(this.uiText('Phones linked.'), { kind: 'success' });
                    this._mesh._broadcastAnnounce().catch(() => { });
                    return;
                }
                if (!l || Date.now() - started > 46000) {
                    this.showToast(this.uiText('Could not link. Check both phones are on the same Wi-Fi or hotspot.'), { kind: 'error' });
                    return;
                }
                setTimeout(tick, 250);
            };
            tick();
        },
    });
})();
