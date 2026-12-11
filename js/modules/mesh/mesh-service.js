// mesh-service.js - the mesh above the radio

(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const P = () => G.NymMeshProtocol;
    const C = () => G.NymMeshCrypto;
    const S = () => G.NymMeshSync;
    const X = () => G.NymMeshCourier;
    const E = () => G.NymMeshExtras;
    const RX = () => G.NymMeshRouteExchange;
    const capNick = (n, peer) => (typeof n === 'string' && n && G.NymSuffix && typeof G.NymSuffix.receiveMesh === 'function' ? G.NymSuffix.receiveMesh(n, peer && peer.nostrLinkVerified ? peer.nostrPubkey : '') : n);

    const GHOST_FLAG_KEY = 'nym_mesh_ghost_mode';
    const GHOST_ROTATE_MS = 15 * 60 * 1000;
    const GHOST_MAX_EPOCHS = 8;

    const randomHex = (n) => P().toHex(crypto.getRandomValues(new Uint8Array(n)));

    // Ghost Mode: every announce identifier is replaced together and rotated on a jittered epoch, so nothing links.
    class GhostMode {
        constructor(onRotate) {
            this.onRotate = onRotate || (() => Promise.resolve());
            this.enabled = false;
            this.epochs = [];
            this.timer = null;
        }
        get current() { return this.epochs[0] || null; }
        get pubkeys() { return this.epochs.map(e => e.nostrPubkey).filter(Boolean); }
        get secretKeys() { return this.epochs.map(e => e.nostrPrivkey).filter(Boolean); }

        async enable() {
            if (this.enabled) return;
            this.enabled = true;
            try { localStorage.setItem(GHOST_FLAG_KEY, '1'); } catch (_) { }
            await this._newEpoch();
            this._arm();
        }

        async disable() {
            this.enabled = false;
            try { localStorage.setItem(GHOST_FLAG_KEY, '0'); } catch (_) { }
            if (this.timer) { clearTimeout(this.timer); this.timer = null; }
            // Drop every key with the mode: it must leave no trail.
            this.epochs = [];
            await this.onRotate();
        }

        // Fresh identity; deliberately doesn't fire onRotate since the caller awaits this before starting.
        async restore() {
            let was = false;
            try { was = localStorage.getItem(GHOST_FLAG_KEY) === '1'; } catch (_) { }
            if (!was || this.enabled) return;
            this.enabled = true;
            this.epochs = [await this._mint()];
            this._arm();
        }

        async rotateNow() {
            if (!this.enabled) return;
            await this._newEpoch();
            this._arm();
        }

        async _mint() {
            const T = G.NostrTools;
            const nostrPrivkey = T.generateSecretKey();
            return {
                identity: await C().MeshIdentity.ephemeral(),
                nostrPrivkey,
                nostrPubkey: T.getPublicKey(nostrPrivkey),
                // Random, not key-derived, so the two can't be linked if either leaks.
                nickname: 'ghost#' + randomHex(2),
                startedAt: Date.now(),
            };
        }

        async _newEpoch() {
            this.epochs = [await this._mint(), ...this.epochs].slice(0, GHOST_MAX_EPOCHS);
            await this.onRotate();
        }

        // Jittered so a rotation cannot be recognized by its period.
        _arm() {
            if (this.timer) clearTimeout(this.timer);
            const jitter = Math.floor(Math.random() * (GHOST_ROTATE_MS / 4));
            this.timer = setTimeout(async () => {
                if (!this.enabled) return;
                await this._newEpoch();
                this._arm();
            }, GHOST_ROTATE_MS + jitter);
        }
    }

    class MeshService {
        constructor(opts) {
            opts = opts || {};
            this.nickname = opts.nickname || (() => 'nym');
            this.nostrLink = opts.nostrLink || (() => null);
            this.onPublicMessage = opts.onPublicMessage || (() => { });
            this.onPrivateMessage = opts.onPrivateMessage || (() => { });
            this.onReaction = opts.onReaction || null;
            this.onNymShare = opts.onNymShare || (() => { });
            this.acksPrivateMessage = opts.acksPrivateMessage || null;
            this.onReceipt = opts.onReceipt || (() => { });
            this.onFile = opts.onFile || (() => { });
            this.onPeersChanged = opts.onPeersChanged || (() => { });
            this.onGhostChanged = opts.onGhostChanged || (() => { });
            // The bridge verifies carried events before publishing or displaying: a gateway is a postbox, not an author.
            this.onNostrCarrier = opts.onNostrCarrier || null;
            // Completed ping probes, for the mesh diagnostics panel.
            this.onPingResult = opts.onPingResult || null;
            // Persisted because a private half lost on reload is mail that can never be opened.
            this.onPrekeysChanged = opts.onPrekeysChanged || null;
            this.onRouteLink = opts.onRouteLink || null;
            this._routeSent = new Set();
            this.log = opts.log || (() => { });

            this.identity = null;
            this.realIdentity = null;
            this.noise = null;
            this.seen = new (P().SeenPackets)();
            // Reconciled with neighbors so peers out of range or in another partition still get it.
            this.gossip = new (S().GossipSync)({ refuses: (p) => this._dropsPublicPacket(p) });
            this._gossipDirty = false;
            // Sealed mail carried for peers who were out of range when it was sent.
            this.couriers = new (X().CourierStore)();
            // Sealing to a prekey the recipient deletes after use makes courier mail forward secret.
            this.prekeys = new (E().LocalPrekeys)();
            // ownerStaticKeyHex -> verified bundle
            this.peerPrekeys = new Map();
            // nonceHex -> { peerID, sentAt, ttl }
            this.pendingPings = new Map();
            this.reassembler = new (P().FragmentReassembler)();
            this.peers = new Map();
            this.signingPins = new Map();
            this.skewedPeers = new Map();
            this.syncAskedAt = 0;
            this.peerStateSentTo = new Set();
            this.pendingPlaintext = new Map();
            this.pendingEncrypted = new Map();
            this.channelKeys = new Map();
            this.running = false;
            this.announceTimer = null;
            this.cleanupTimer = null;

            this.ghost = new GhostMode(async () => {
                await this._applyIdentity();
                this.onGhostChanged(this.ghostEnabled);
            });

            // Injectable so the mesh can be exercised without a radio.
            this.transport = opts.transport || new (G.NymMeshTransport.WebBluetoothTransport)({
                onFrame: (f) => this._onFrame(f),
                onLinkChange: () => this.onPeersChanged(),
                log: this.log,
            });
            if (opts.transport) {
                opts.transport.onFrame = (f) => this._onFrame(f);
                opts.transport.onLinkChange = () => this.onPeersChanged();
            }
        }

        get ghostEnabled() { return this.ghost.enabled; }
        get peerID() { return this.identity ? this.identity.peerID : null; }
        get linkCount() { return this.transport.linkCount; }
        get linkList() { return this.transport.linkList; }
        get peerList() { return [...this.peers.values()]; }

        static isSupported() { return G.NymMeshTransport.isSupported(); }
        static cryptoSupported() { return C().cryptoSupported(); }

        async start() {
            if (this.running) return;
            this.realIdentity = await C().MeshIdentity.loadOrCreate();
            // Settle a persisted Ghost session first so a restart never announces the real identity.
            await this.ghost.restore();
            await this._applyIdentity();
            this.running = true;
            await this.transport.start();
            this._scheduleAnnounce();
            this.cleanupTimer = setInterval(() => this._cleanupStalePeers(), 30000);
            // GossipSync owns the per-peer schedule; this tick is its heartbeat.
            this.syncTimer = setInterval(() => { this._gossipTick().catch(() => { }); }, 5000);
            await this._broadcastAnnounce();
            // Broadcast and gossiped so senders can seal to a deleted-after-use key while we are away.
            this.publishPrekeyBundle().catch(() => { });
            this.onGhostChanged(this.ghostEnabled);
        }

        async stop() {
            if (!this.running) return;
            this.running = false;
            try {
                await this._send(await this._buildPacket({
                    type: P().MsgType.leave,
                    payload: P().utf8.encode(this.identity.peerID),
                    sign: true,
                }));
            } catch (_) { }
            if (this.announceTimer) clearTimeout(this.announceTimer);
            if (this._announceSoonTimer) { clearTimeout(this._announceSoonTimer); this._announceSoonTimer = null; }
            if (this.cleanupTimer) clearInterval(this.cleanupTimer);
            if (this.syncTimer) clearInterval(this.syncTimer);
            await this.transport.stop();
            this.noise = this.identity ? new (C().NoiseSessionManager)(this.identity) : null;
            this.seen.clear();
            this.reassembler.clear();
            this.peers.clear();
            this.pendingPlaintext.clear();
            this.pendingEncrypted.clear();
            this.peerStateSentTo.clear();
            // A nonce held across a restart would complete against a stale reply.
            this.pendingPings.clear();
            this._routeSent.clear();
            this.onPeersChanged();
        }

        async addPeer() {
            const name = await this.transport.addPeer();
            await this._broadcastAnnounce();
            return name;
        }

        forgetPeer(id) { return this.transport.forgetPeer(id); }

        async setGhostMode(on) {
            if (on) await this.ghost.enable();
            else await this.ghost.disable();
            this.onGhostChanged(this.ghostEnabled);
        }

        // Swaps the announced identity (real vs ghost epoch) and resets every
        // session keyed to the old one.
        async _applyIdentity() {
            const epoch = this.ghost.enabled ? this.ghost.current : null;
            this.identity = epoch ? epoch.identity : this.realIdentity;
            this.noise = new (C().NoiseSessionManager)(this.identity);
            this.peers.clear();
            this.pendingEncrypted.clear();
            this.peerStateSentTo.clear();
            this._routeSent.clear();
            this.onPeersChanged();
            if (this.running) await this._broadcastAnnounce();
        }

        _displayNickname() {
            const epoch = this.ghost.enabled ? this.ghost.current : null;
            return epoch ? epoch.nickname : this.nickname();
        }

        // Ghost Mode uses the epoch's throwaway key so nothing resolves to the user's npub.
        async _nostrLinkValue() {
            const epoch = this.ghost.enabled ? this.ghost.current : null;
            if (!epoch) return this.nostrLink();
            try {
                const T = G.NostrTools;
                const msgHex = await C().NostrLink.messageHex(this.identity.staticPublic);
                const sig = T._schnorr.sign(P().fromHex(msgHex), epoch.nostrPrivkey);
                return C().NostrLink.build(epoch.nostrPubkey, P().toHex(sig));
            } catch (_) {
                return null;
            }
        }

        // The reply carries the launch TTL, so the hop count falls out; the unguessable nonce prevents spoofed replies.
        async ping(peerID, ttl) {
            const recipient = P().fromHex(peerID);
            if (!recipient || recipient.length !== 8) return false;
            const launch = ttl === undefined ? P().MeshConst.messageTtl : ttl;
            const nonce = crypto.getRandomValues(new Uint8Array(E().PING_NONCE_LENGTH));
            const payload = E().encodePing(nonce, launch);
            if (!payload) return false;
            const key = P().toHex(nonce);
            this.pendingPings.set(key, { peerID, sentAt: Date.now(), ttl: launch });
            try {
                await this._send(await this._buildPacket({
                    type: P().MsgType.ping, payload, recipientID: recipient, ttl: launch,
                }));
                return true;
            } catch (_) {
                this.pendingPings.delete(key);
                return false;
            }
        }

        // Echoes the nonce with our own launch TTL so the far end can measure the return path too.
        async _handlePing(packet, senderPeerID) {
            const probe = E().decodePing(packet.payload);
            if (!probe) return;
            const recipient = P().fromHex(senderPeerID);
            if (!recipient || recipient.length !== 8) return;
            const ttl = P().MeshConst.messageTtl;
            const reply = E().encodePing(probe.nonce, ttl);
            if (!reply) return;
            try {
                await this._send(await this._buildPacket({
                    type: P().MsgType.pong, payload: reply, recipientID: recipient, ttl,
                }));
            } catch (_) { }
        }

        // An unknown nonce is a stale reply or a guess; drop it silently.
        _handlePong(packet, senderPeerID) {
            const reply = E().decodePing(packet.payload);
            if (!reply) return;
            const key = P().toHex(reply.nonce);
            const pending = this.pendingPings.get(key);
            if (!pending) return;
            this.pendingPings.delete(key);
            if (pending.peerID !== senderPeerID) return;
            const rtt = Date.now() - pending.sentAt;
            const hops = E().hopCount(reply.originTtl, packet.ttl);
            this.log(`pong from ${senderPeerID} rtt=${rtt}ms hops=${hops === null ? '?' : hops}`);
            if (this.onPingResult) {
                try { this.onPingResult({ peerID: senderPeerID, roundTripMs: rtt, hops }); } catch (_) { }
            }
        }

        // One peer with signal serves the room; we sign first so the gateway can't alter or forge it.
        async carryToGateway(gatewayPeerID, geohash, event) {
            const recipient = P().fromHex(gatewayPeerID);
            if (!recipient || recipient.length !== 8) return false;
            const payload = E().encodeCarrier(E().CARRIER_DIRECTION.toGateway,
                geohash, P().utf8.encode(JSON.stringify(event)));
            if (!payload) return false;
            try {
                await this._send(await this._buildPacket({
                    type: P().MsgType.nostrCarrier, payload, recipientID: recipient,
                }));
                return true;
            } catch (_) { return false; }
        }

        // So mesh-only peers can read a geohash channel, not only write to it.
        async broadcastFromGateway(geohash, event) {
            const payload = E().encodeCarrier(E().CARRIER_DIRECTION.fromGateway,
                geohash, P().utf8.encode(JSON.stringify(event)));
            if (!payload) return false;
            try {
                await this._send(await this._buildPacket({
                    type: P().MsgType.nostrCarrier, payload,
                    recipientID: P().BROADCAST_RECIPIENT,
                }));
                return true;
            } catch (_) { return false; }
        }

        _handleNostrCarrier(packet, senderPeerID, directedToUs) {
            const carrier = E().decodeCarrier(packet.payload);
            if (!carrier) return;
            const D = E().CARRIER_DIRECTION;
            const outbound = carrier.direction === D.toGateway || carrier.direction === D.toBridge;
            if (outbound ? !directedToUs : !P().isBroadcast(packet)) return;
            this.log(`nostr carrier dir=${carrier.direction} geo=${carrier.geohash} from ${senderPeerID}`);
            // The bridge verifies the signature; a gateway relays, it does not vouch.
            if (this.onNostrCarrier) {
                try { this.onNostrCarrier(carrier, senderPeerID); } catch (_) { }
            }
        }

        // Broadcast and gossip-synced so bundles reach senders while we're away; verifiable offline.
        async publishPrekeyBundle() {
            if (!this.identity) return false;
            // Never while ghosted: mayDeposit refuses ghost mail at both ends, so the bundle could only leak.
            if (this.ghostEnabled) return false;
            if (await this.prekeys.replenish()) await this._savePrekeys();
            const available = this.prekeys.available;
            if (!available.length) return false;
            const bundle = {
                noiseStaticPublicKey: this.identity.staticPublic,
                prekeys: available.map(k => ({ id: k.id, publicKey: k.publicKey })),
                generatedAtMs: Date.now(),
                signature: new Uint8Array(E().PREKEY_SIGNATURE_LENGTH),
            };
            bundle.signature = await this.identity.sign(E().prekeySignableBytes(bundle));
            const payload = E().encodePrekeyBundle(bundle);
            if (!payload) return false;
            try {
                const pkt = await this._buildPacket({
                    type: P().MsgType.prekeyBundle, payload,
                    recipientID: P().BROADCAST_RECIPIENT,
                });
                await this._send(pkt);
                // Our own bundle never comes back on the air, so file it here.
                await this._rememberOwnPublic(pkt);
                return true;
            } catch (_) { return false; }
        }

        // Verified against the owner's announce-bound signing key, or anyone could harvest mail with fake prekeys.
        async _handlePrekeyBundle(packet, senderPeerID) {
            const bundle = E().decodePrekeyBundle(packet.payload);
            if (!bundle) return;
            const ownerHex = P().toHex(bundle.noiseStaticPublicKey);
            // The signing key comes from the owner's verified announce, not the packet: the carrier isn't the author.
            const ownerPeerID = await C().derivePeerID(bundle.noiseStaticPublicKey);
            const owner = this.peers.get(ownerPeerID);
            if (!owner || !owner.isVerified || !owner.signingPublicKey) {
                this.log('prekey bundle from unknown/unverified owner — dropped');
                return;
            }
            const existing = this.peerPrekeys.get(ownerHex);
            // Older bundles are refused so a replay can't resurrect deleted keys.
            if (existing && existing.generatedAtMs >= bundle.generatedAtMs) return;
            const ok = await C().ed25519Verify(owner.signingPublicKey, bundle.signature,
                E().prekeySignableBytes(bundle));
            if (!ok) {
                this.log('prekey bundle signature FAILED — dropped');
                return;
            }
            this.peerPrekeys.set(ownerHex, bundle);
            this.log(`prekey bundle from ${ownerPeerID}: ${bundle.prekeys.length} key(s)`);
        }

        async _savePrekeys() {
            if (!this.onPrekeysChanged) return;
            try { this.onPrekeysChanged(await this.prekeys.encode()); } catch (_) { }
        }

        // Without it a restart would orphan mail sealed to those keys.
        async restorePrekeys(raw) {
            try { await this.prekeys.decode(raw); } catch (_) { }
        }

        // Last-resort delivery; returns couriers used (0 when refused, e.g. by mayDeposit for ghost conversations).
        async depositWithCouriers(recipientStaticKey, payload, copies) {
            const ghosted = !!this.ghostEnabled;
            const pinned = this.isGhostPinned
                ? !!this.isGhostPinned(P().toHex(recipientStaticKey || new Uint8Array(0))) : false;
            if (!X().mayDeposit({
                isGhostPinned: pinned,
                isGhostMode: ghosted,
                hasRecipientStaticKey: !!recipientStaticKey && recipientStaticKey.length === 32,
            })) {
                this.log('courier deposit refused (ghost/no key)');
                return 0;
            }
            const now = Date.now();
            // Prefer a one-time prekey (forward secret) and fall back to the static key when none is known.
            const bundle = this.peerPrekeys.get(P().toHex(recipientStaticKey));
            const prekey = bundle ? this.prekeys.chooseFrom(bundle.prekeys) : null;
            let sealed;
            try {
                sealed = await X().sealCourier(payload,
                    prekey ? prekey.publicKey : recipientStaticKey,
                    this.identity.staticPrivate, this.identity.staticPublic,
                    prekey ? X().prekeyPrologue(prekey.id) : null);
            } catch (err) {
                this.log('courier seal failed: ' + (err && err.message));
                return 0;
            }
            const bytes = X().encodeEnvelope({
                // The tag always derives from the identity key so the recipient can recognize mail for retired prekeys.
                recipientTag: await X().recipientTagFor(recipientStaticKey, X().epochDayFor(now)),
                expiryMs: now + X().MAX_LIFETIME_MS,
                ciphertext: sealed,
                copies: copies === undefined ? 4 : copies,
                prekeyId: prekey ? prekey.id : undefined,
            });
            if (!bytes) return 0;
            // Awaited, or mayCourier's "not the recipient" guard would silently never fire.
            const recipientPeerID = await C().derivePeerID(recipientStaticKey);
            let handed = 0;
            for (const peer of this.peers.values()) {
                if (handed >= this.couriers.maxCouriersPerDeposit) break;
                if (!X().mayCourier({
                    isVerified: peer.isVerified,
                    isSelf: peer.peerID === this.identity.peerID,
                    isRecipient: recipientPeerID && peer.peerID === recipientPeerID,
                })) continue;
                try {
                    await this._send(await this._buildPacket({
                        type: P().MsgType.courierEnvelope,
                        payload: bytes,
                        recipientID: P().fromHex(peer.peerID),
                        ttl: 0,
                    }));
                    handed++;
                } catch (_) {
                    // A courier that will not take it is not a failure.
                }
            }
            this.log(`courier deposit: ${handed} carrier(s)`);
            return handed;
        }

        /// An envelope arrived: either it is ours — open and deliver it — or it
        /// is somebody else's mail we have been asked to carry.
        async _handleCourierEnvelope(packet, senderPeerID) {
            const envelope = X().decodeEnvelope(packet.payload);
            if (!envelope) return;
            const now = Date.now();
            if (now >= envelope.expiryMs) return;

            // Only the recipient can open it; if the v2 prekey isn't ours (or lapsed) we just carry it.
            const pkId = envelope.prekeyId;
            const pkPriv = pkId === undefined ? null : this.prekeys.privateKeyFor(pkId);
            const pkPub = pkId === undefined ? null : this.prekeys.publicKeyFor(pkId);
            try {
                if (pkId !== undefined && (!pkPriv || !pkPub)) throw new Error('not our prekey');
                const opened = await X().openCourier(envelope.ciphertext,
                    pkPriv || this.identity.staticPrivate,
                    pkPub || this.identity.staticPublic,
                    pkId === undefined ? null : X().prekeyPrologue(pkId));
                if (pkId !== undefined && this.prekeys.markConsumed(pkId)) {
                    // First open: republish the shrunken batch; the private half survives a grace window for spray-and-wait copies.
                    await this._savePrekeys();
                    this.publishPrekeyBundle().catch(() => { });
                }
                // The sender's static key is authenticated by the seal's `ss` DH.
                const originPeerID = await C().derivePeerID(opened.senderStaticKey);
                this.log(`courier envelope OPENED from ${originPeerID} (carried by ${senderPeerID})`);
                await this._dispatchNoisePayload(originPeerID, opened.payload, true);
                return;
            } catch (_) {
                // Not ours. That is the ordinary case — carry it.
            }

            const key = P().toHex((await C().sha256(envelope.ciphertext)).subarray(0, 16));
            if (this.couriers.accept(envelope, key)) {
                this.log(`carrying courier envelope (copies=${envelope.copies})`);
                this.couriers.markHandedTo(key, senderPeerID);
            }
        }

        // Hand them mail we carry for them, and a share of anything with budget to spread.
        async _courierEncounter(peer) {
            if (!this.couriers.size) return;
            const recipient = P().fromHex(peer.peerID);
            if (!recipient || recipient.length !== 8) return;
            const now = Date.now();

            if (peer.noisePublicKey && peer.noisePublicKey.length === 32) {
                const tags = await X().candidateTagsFor(peer.noisePublicKey, now);
                for (const [key, held] of this.couriers.forTags(tags)) {
                    const bytes = X().encodeEnvelope(held.envelope);
                    if (!bytes) continue;
                    try {
                        await this._send(await this._buildPacket({
                            type: P().MsgType.courierEnvelope,
                            payload: bytes, recipientID: recipient, ttl: 0,
                        }));
                        // Delivered: stop carrying it; the sender's own retries cover a failed open.
                        this.couriers.drop(key);
                        this.log(`courier delivered to ${peer.peerID}`);
                    } catch (_) { }
                }
            }

            // Spray only to verified peers: telling an unverified radio we carry mail tells a stranger.
            if (!X().mayCourier({ isVerified: peer.isVerified, isSelf: false, isRecipient: false })) return;
            for (const [key, held] of this.couriers.sprayableTo(peer.peerID)) {
                const share = X().sprayShare(held.envelope.copies);
                if (share <= 0) continue;
                const bytes = X().encodeEnvelope({ ...held.envelope, copies: share });
                if (!bytes) continue;
                try {
                    await this._send(await this._buildPacket({
                        type: P().MsgType.courierEnvelope,
                        payload: bytes, recipientID: recipient, ttl: 0,
                    }));
                    this.couriers.setCopies(key, X().keepShare(held.envelope.copies));
                    this.couriers.markHandedTo(key, peer.peerID);
                } catch (_) { }
            }
        }

        // The inbound path drops self-echoes, so our own sends must be filed here to be served later.
        async _rememberOwnPublic(packet) {
            if (!P().isBroadcast(packet) || !S().isSyncable(packet.type)) return;
            if (await this.gossip.onPublicPacketSeen(packet, P().isBroadcast)) {
                this._gossipDirty = true;
            }
        }

        // Directed with TTL 0 so neighbors answer and it's never flooded mesh-wide.
        async _gossipTick() {
            if (!this.running) return;
            if (this.gossip.prune()) this._gossipDirty = true;
            // Mail we are carrying expires too — someone else's message is not
            // worth holding forever.
            this.couriers.prune();
            // Forward secrecy happens here: until pruned, privateKeyFor only declines to use a consumed key.
            if (this.prekeys.prune()) await this._savePrekeys();
            if (this._gossipDirty) {
                this._gossipDirty = false;
                if (this.onGossipArchiveChanged) {
                    try { this.onGossipArchiveChanged(this._encodeGossipArchive()); } catch (_) { }
                }
            }
            for (const peerID of [...this.peers.keys()]) {
                if (!this.gossip.shouldAsk(peerID)) continue;
                this.gossip.markAsked(peerID);
                const recipient = P().fromHex(peerID);
                if (!recipient || recipient.length !== 8) continue;
                this.syncAskedAt = Date.now();
                try {
                    await this._send(await this._buildPacket({
                        type: P().MsgType.requestSync,
                        payload: this.gossip.buildRequest(),
                        recipientID: recipient,
                        ttl: 0,
                    }));
                } catch (_) {
                    // A failed sync round costs history, never the session.
                }
            }
        }

        // Responses go out directed with TTL 0 so replayed messages don't re-enter the flood.
        async _handleRequestSync(packet, senderPeerID, linkId) {
            if (!this.gossip.shouldAnswer(senderPeerID)) return;
            const request = S().decodeRequestSync(packet.payload);
            if (!request) return;
            this.gossip.markAnswered(senderPeerID);
            const missing = this.gossip.packetsMissingFrom(request);
            if (!missing.length) return;
            this.log(`sync -> ${senderPeerID}: ${missing.length} packet(s)`);
            for (const pkt of missing) {
                try {
                    await this._send(P().makePacket({ ...pkt, ttl: 0, isRSR: true }), null, linkId);
                } catch (_) {
                    // One packet failing must not abandon the round.
                }
            }
        }

        _encodeGossipArchive() {
            const rows = [];
            for (const v of this.gossip.messageList) {
                const bytes = P().encodePacket(v.packet, false);
                if (!bytes) continue;
                rows.push(btoa(String.fromCharCode(...bytes)));
            }
            return JSON.stringify(rows);
        }

        // Signed public broadcasts only, so stored as-is.
        async restoreGossipArchive(raw) {
            if (!raw) return;
            let rows;
            try { rows = JSON.parse(raw); } catch (_) { return; }
            if (!Array.isArray(rows)) return;
            for (const row of rows) {
                if (typeof row !== 'string') continue;
                try {
                    const bin = atob(row);
                    const bytes = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                    const pkt = await P().decodePacketAsync(bytes);
                    if (pkt && this._dropsPublicPacket(pkt)) {
                        this._gossipDirty = true;
                        await this.gossip.noteRefused(pkt);
                        continue;
                    }
                    if (pkt) await this.gossip.onPublicPacketSeen(pkt, P().isBroadcast);
                } catch (_) {
                    // One unreadable row costs one message.
                }
            }
        }

        async _buildPacket(o) {
            const packet = P().makePacket({
                version: P().versionForPayload(o.payload.length),
                type: o.type,
                senderID: this.identity.peerIdBytes,
                recipientID: o.recipientID || null,
                timestamp: Date.now(),
                payload: o.payload,
                ttl: o.ttl === undefined ? P().MeshConst.messageTtl : o.ttl,
            });
            if (o.sign) {
                const signable = P().packetSigningBytes(packet);
                if (signable) packet.signature = await this.identity.sign(signable);
            }
            return packet;
        }

        async _send(packet, exceptLinkId, onlyLinkId) {
            const parts = P().fragmentPacket(packet);
            const T = P().MsgType;
            for (let i = 0; i < parts.length; i++) {
                const t = parts[i].type;
                const bytes = P().encodePacket(parts[i], t === T.noiseHandshake || t === T.noiseEncrypted);
                if (!bytes) continue;
                if (onlyLinkId && typeof this.transport.sendTo === 'function') await this.transport.sendTo(onlyLinkId, bytes);
                else await this.transport.broadcast(bytes, exceptLinkId);
                // Pace fragments so a peer's bounded send queue doesn't drop them.
                if (i + 1 < parts.length) await new Promise(r => setTimeout(r, P().MeshConst.interFragmentDelayMs));
            }
        }

        async _broadcastAnnounce() {
            if (!this.identity) return;
            const payload = P().encodeAnnouncement({
                nickname: this._displayNickname(),
                noisePublicKey: this.identity.staticPublic,
                signingPublicKey: this.identity.signPublic,
                capabilities: P().encodeCapabilities(P().CAP_PRIVATE_MEDIA),
                nostrLink: await this._nostrLinkValue(),
            });
            if (!payload) return;
            await this._send(await this._buildPacket({
                type: P().MsgType.announce,
                payload,
                recipientID: P().BROADCAST_RECIPIENT,
                sign: true,
            }));
        }

        _scheduleAnnounce() {
            if (this.announceTimer) clearTimeout(this.announceTimer);
            const K = P().MeshConst;
            const base = this.peers.size > 0 ? K.announceIntervalMs : K.announceIntervalIdleMs;
            const jitter = Math.floor((Math.random() * 2 - 1) * K.announceJitterMs);
            this.announceTimer = setTimeout(async () => {
                if (!this.running) return;
                await this._broadcastAnnounce();
                this._scheduleAnnounce();
            }, Math.max(5000, base + jitter));
        }

        // [channel] null is bitchat's #mesh chat; returns the id the outbox tags as `nymmesh` for dedup.
        async sendPublicMessage(content, channel) {
            if (!this.running) throw new Error('mesh not running');
            const msgId = randomHex(8);
            if (channel) {
                const key = this.channelKeys.get(C().channelWireName(channel));
                const payload = P().encodeBitchatMessage(key ? {
                    id: msgId,
                    sender: this._displayNickname(),
                    content: '',
                    timestampMs: Date.now(),
                    senderPeerID: this.identity.peerID,
                    channel: C().channelWireName(channel),
                    isEncrypted: true,
                    encryptedContent: await C().channelEncrypt(key, content),
                } : {
                    id: msgId,
                    sender: this._displayNickname(),
                    content,
                    timestampMs: Date.now(),
                    senderPeerID: this.identity.peerID,
                    channel,
                });
                const chanPacket = await this._buildPacket({
                    type: P().MsgType.nymChannelMessage,
                    payload,
                    recipientID: P().BROADCAST_RECIPIENT,
                    sign: true,
                });
                await this._send(chanPacket);
                await this._rememberOwnPublic(chanPacket);
                return msgId;
            }
            // bitchat's public mesh chat carries raw UTF-8, not a TLV; the nickname comes from the announce.
            const meshPacket = await this._buildPacket({
                type: P().MsgType.message,
                payload: P().utf8.encode(content),
                recipientID: P().BROADCAST_RECIPIENT,
                sign: true,
            });
            await this._send(meshPacket);
            await this._rememberOwnPublic(meshPacket);
            if (!G.BitchatReact) return null;
            return G.BitchatReact.meshStableId(P().toHex(meshPacket.senderID), meshPacket.timestamp, content);
        }

        /// Sends a private message to [peerID], handshaking first if needed.
        async sendPrivateMessage(peerID, content) {
            if (!this.running) throw new Error('mesh not running');
            const chunks = this._chunk(content);
            const ids = [];
            for (const chunk of chunks) {
                const id = randomHex(8);
                ids.push(id);
                const body = P().encodePrivateMessage(id, chunk);
                if (!body) continue;
                await this._sendOrQueueEncrypted(peerID, P().encodeNoisePayload(P().NoisePayloadType.privateMessage, body));
            }
            return ids[0];
        }

        fileFits(fileName, mimeType, bytes, peerID) {
            const payload = P().encodeFilePacket({ fileName, mimeType, content: bytes });
            if (!payload || !this.identity) return false;
            const body = peerID
                ? new Uint8Array(P().encodeNoisePayload(P().NoisePayloadType.fileTransfer, payload).length + 20)
                : payload;
            const probe = P().makePacket({
                version: P().versionForPayload(body.length),
                type: peerID ? P().MsgType.noiseEncrypted : P().MsgType.fileTransfer,
                senderID: this.identity.peerIdBytes,
                recipientID: peerID ? P().fromHex(peerID) : P().BROADCAST_RECIPIENT,
                timestamp: Date.now(),
                payload: body,
                signature: peerID ? null : new Uint8Array(64),
                ttl: P().MeshConst.messageTtl,
            });
            return P().fragmentPacket(probe).length > 0;
        }

        async sendFileBroadcast(fileName, mimeType, bytes) {
            if (!this.running) throw new Error('mesh not running');
            const payload = P().encodeFilePacket({ fileName, mimeType, content: bytes });
            if (!payload) return false;
            const packet = await this._buildPacket({
                type: P().MsgType.fileTransfer,
                payload,
                recipientID: P().BROADCAST_RECIPIENT,
                sign: true,
            });
            if (!P().fragmentPacket(packet).length) return false;
            await this._send(packet);
            return true;
        }

        async sendFileToPeer(peerID, fileName, mimeType, bytes) {
            if (!this.running) throw new Error('mesh not running');
            if (!this.fileFits(fileName, mimeType, bytes, peerID)) return false;
            const payload = P().encodeFilePacket({ fileName, mimeType, content: bytes });
            if (!payload) return false;
            await this._sendOrQueueEncrypted(peerID, P().encodeNoisePayload(P().NoisePayloadType.fileTransfer, payload));
            return true;
        }

        _handleFile(packet, senderPeerID, direct) {
            const file = P().decodeFilePacket(packet.payload);
            if (!file) return;
            const peer = this._touchPeer(senderPeerID);
            this.onFile({
                senderPeerID,
                senderNickname: (peer && peer.nickname) || senderPeerID,
                senderNostrPubkey: peer && peer.nostrPubkey,
                fileName: file.fileName,
                mimeType: file.mimeType,
                bytes: file.content,
                isDirect: !!direct,
                timestampMs: packet.timestamp,
            });
        }

        _chunk(content) {
            const bytes = P().utf8.encode(content);
            const max = P().PM_MAX_CONTENT_BYTES;
            if (bytes.length <= max) return [content];
            const out = [];
            let start = 0;
            while (start < bytes.length) {
                let end = Math.min(start + max, bytes.length);
                // Don't split a multi-byte character.
                while (end > start && end < bytes.length && (bytes[end] & 0xC0) === 0x80) end--;
                out.push(P().utf8d.decode(bytes.subarray(start, end)));
                start = end;
            }
            return out;
        }

        async _sendOrQueueEncrypted(peerID, plaintext) {
            if (!this.noise.isEstablished(peerID)) {
                const queue = this.pendingPlaintext.get(peerID) || [];
                queue.push(plaintext);
                this.pendingPlaintext.set(peerID, queue);
                await this._startHandshake(peerID);
                return;
            }
            const ct = this.noise.encrypt(peerID, plaintext);
            await this._send(await this._buildPacket({
                type: P().MsgType.noiseEncrypted,
                payload: ct,
                recipientID: P().fromHex(peerID),
            }));
        }

        async _startHandshake(peerID) {
            if (this.noise.isEstablished(peerID) || this.noise.isHandshaking(peerID)) return;
            if (typeof this.noise.canInitiate === 'function' && !this.noise.canInitiate(peerID)) return;
            this.peerStateSentTo.delete(peerID);
            const msg = await this.noise.initiateHandshake(peerID);
            await this._send(await this._buildPacket({
                type: P().MsgType.noiseHandshake,
                payload: msg,
                recipientID: P().fromHex(peerID),
            }));
        }

        async _sendAuthenticatedPeerState(peerID) {
            if (this.peerStateSentTo.has(peerID) || !this.noise.isEstablished(peerID)) return;
            this.peerStateSentTo.add(peerID);
            const body = P().encodeAuthenticatedPeerState({
                capabilities: P().encodeCapabilities(P().CAP_PRIVATE_MEDIA),
                signingPublicKey: this.identity.signPublic,
            });
            if (!body) return;
            await this._sendOrQueueEncrypted(peerID, P().encodeNoisePayload(P().NoisePayloadType.authenticatedPeerState, body));
        }

        _freshEnough(packet) {
            const now = Date.now();
            const skew = 120000;
            if (packet.isRSR) return now - this.syncAskedAt <= 30000 && packet.timestamp <= now + skew;
            if (Math.abs(now - packet.timestamp) <= skew) return true;
            if (packet.type === P().MsgType.announce) this._noteSkew(P().toHex(packet.senderID), now);
            return false;
        }

        _noteSkew(peerID, now) {
            this.skewedPeers.set(peerID, now);
            for (const [id, t] of this.skewedPeers) if (now - t > 600000) this.skewedPeers.delete(id);
            if (this.skewedPeers.size >= 3 && now - (this._skewLoggedAt || 0) > 600000) {
                this._skewLoggedAt = now;
                this.log(`clock skew: announces from ${this.skewedPeers.size} peers are more than 120 s off this device's clock`);
            }
        }

        async _verifiedFrom(packet, senderPeerID) {
            const peer = this.peers.get(senderPeerID);
            const key = peer && peer.isVerified ? (peer.authSigningPublicKey || peer.signingPublicKey) : null;
            if (!key || !packet.signature) return false;
            for (const pre of P().packetSigningPreimages(packet)) {
                if (await C().ed25519Verify(key, packet.signature, pre)) return true;
            }
            return false;
        }

        async _flushPending(peerID) {
            const queue = this.pendingPlaintext.get(peerID);
            if (!queue) return;
            this.pendingPlaintext.delete(peerID);
            for (const plaintext of queue) {
                await this._sendOrQueueEncrypted(peerID, plaintext);
            }
        }

        // receiving
        async _onFrame(frame) {
            const packet = await P().decodePacketAsync(frame.data);
            if (!packet) return;
            try {
                await this._processPacket(packet, frame.linkId, frame.rssi);
            } catch (err) {
                this.log('packet error: ' + (err && err.message));
            }
        }

        async _processPacket(packet, linkId, rssi, alreadyRelayed) {
            const senderPeerID = P().toHex(packet.senderID);
            if (senderPeerID === this.identity.peerID) return;
            if (!this._freshEnough(packet)) return true;

            const key = P().SeenPackets.keyFor(packet.type, packet.senderID, packet.timestamp, packet.payload);
            if (!this.seen.checkAndAdd(key)) return;

            const T = P().MsgType;
            const mine = this.identity.peerID;
            const directedToUs = !!packet.recipientID && !P().isBroadcast(packet) &&
                P().toHex(packet.recipientID) === mine;
            const forUs = !packet.recipientID || P().isBroadcast(packet) || directedToUs;

            let withheld = false, unverified = false;
            switch (packet.type) {
                case T.announce: unverified = !(await this._handleAnnounce(packet, senderPeerID, rssi)); break;
                case T.message:
                    withheld = this._handlePublicMessage(packet, senderPeerID);
                    unverified = !withheld && !(await this._verifiedFrom(packet, senderPeerID));
                    break;
                case T.nymChannelMessage:
                    withheld = await this._handleChannelMessage(packet, senderPeerID);
                    unverified = !withheld && !(await this._verifiedFrom(packet, senderPeerID));
                    break;
                case T.nymReaction: this._handleNymReaction(packet, senderPeerID); break;
                case T.fileTransfer:
                    if (forUs) this._handleFile(packet, senderPeerID, directedToUs);
                    if (P().isBroadcast(packet)) unverified = !(await this._verifiedFrom(packet, senderPeerID));
                    break;
                case T.leave: if (await this._verifiedFrom(packet, senderPeerID)) this._removePeer(senderPeerID); break;
                case T.noiseHandshake: if (forUs) await this._handleHandshake(senderPeerID, packet.payload); break;
                case T.noiseEncrypted: if (forUs) await this._handleEncrypted(senderPeerID, packet.payload); break;
                case T.fragment: withheld = await this._handleFragment(packet, linkId, rssi); break;
                case T.courierEnvelope:
                    // Directed mail: deliver if ours, else carry it.
                    if (forUs) await this._handleCourierEnvelope(packet, senderPeerID);
                    break;
                case T.requestSync:
                    // Local-only by design: answered by the peer that heard it, never relayed.
                    if (forUs) await this._handleRequestSync(packet, senderPeerID, linkId);
                    break;
                case T.ping: if (forUs) await this._handlePing(packet, senderPeerID); break;
                case T.pong: if (forUs) this._handlePong(packet, senderPeerID); break;
                case T.prekeyBundle:
                    // Broadcast and gossiped so bundles reach senders while the owner is away.
                    await this._handlePrekeyBundle(packet, senderPeerID);
                    break;
                case T.nostrCarrier:
                    // A mesh-only peer asking us to publish, or a gateway relaying what the relays said.
                    if (forUs) this._handleNostrCarrier(packet, senderPeerID, directedToUs);
                    break;
                default: break;
            }

            // Directed packets are refused inside: the store is public history only.
            if (!unverified && P().isBroadcast(packet) && S().isSyncable(packet.type)) {
                if (await this.gossip.onPublicPacketSeen(packet, P().isBroadcast)) {
                    this._gossipDirty = true;
                }
            }

            // Never relay packets addressed only to us, back down the arrival hop, or reassembled (fragments already were).
            if (!withheld && !unverified && !alreadyRelayed && !directedToUs && !packet.isRSR && Math.min(packet.ttl, P().MeshConst.messageTtl) > 1 &&
                packet.type !== T.leave && P().isRelayableType(packet.type)) {
                this._scheduleRelay(packet, linkId);
            }
            return withheld || unverified;
        }

        _scheduleRelay(packet, linkId) {
            const K = P().MeshConst;
            const delay = K.relayJitterMinMs + Math.floor(Math.random() * (K.relayJitterMaxMs - K.relayJitterMinMs));
            setTimeout(() => {
                if (!this.running) return;
                const relayed = P().makePacket({
                    version: packet.version, type: packet.type, senderID: packet.senderID,
                    recipientID: packet.recipientID, timestamp: packet.timestamp,
                    payload: packet.payload, signature: packet.signature,
                    ttl: Math.min(packet.ttl, P().MeshConst.messageTtl) - 1, route: packet.route,
                    wireCompressed: packet.wireCompressed,
                });
                this._send(relayed, linkId).catch(() => { });
            }, delay);
        }

        async _handleFragment(packet, linkId, rssi) {
            const fragment = P().decodeFragment(packet.payload);
            if (!fragment || fragment.originalType === P().MsgType.fragment) return true;
            const full = this.reassembler.accept(fragment, packet.senderID);
            if (!full) return false;
            const inner = await P().decodePacketAsync(full);
            if (!inner || inner.type !== fragment.originalType) return true;
            if (inner.isRSR && !packet.isRSR) return true;
            if (packet.isRSR) inner.isRSR = true;
            return !!(await this._processPacket(inner, linkId, rssi, true)) || this._dropsPublicPacket(inner);
        }

        async _handleAnnounce(packet, senderPeerID, rssi) {
            const ann = P().decodeAnnouncement(packet.payload);
            if (!ann || !packet.signature) return false;
            if (packet.isRSR && Date.now() - packet.timestamp > 900000) return false;
            if (!(await C().matchesClaimedPeerID(senderPeerID, ann.noisePublicKey))) return false;
            const noiseHex = P().toHex(ann.noisePublicKey);
            const pin = this.signingPins.get(noiseHex);
            if (pin && !P().bytesEqual(pin, ann.signingPublicKey)) {
                this.log(`announce from ${senderPeerID} with a different signing key refused`);
                return false;
            }
            let verified = false;
            for (const pre of P().packetSigningPreimages(packet)) {
                if (await C().ed25519Verify(ann.signingPublicKey, packet.signature, pre)) { verified = true; break; }
            }
            if (!verified) return false;
            if (!pin) this._pinSigningKey(noiseHex, ann.signingPublicKey);

            let peer = this.peers.get(senderPeerID);
            const isNew = !peer;
            if (!peer) { peer = { peerID: senderPeerID }; this.peers.set(senderPeerID, peer); }
            peer.noisePublicKey = ann.noisePublicKey;
            peer.signingPublicKey = ann.signingPublicKey;
            peer.isVerified = true;
            peer.rssi = rssi;
            peer.lastSeen = Date.now();
            peer.directNeighbors = ann.directNeighbors || null;
            peer.bridgeGeohash = ann.bridgeGeohash || null;
            peer.capabilities = P().decodeCapabilities(ann.capabilities);

            if (ann.nostrLink) {
                const linked = await C().NostrLink.verify(ann.nostrLink, ann.noisePublicKey);
                if (linked) { peer.nostrPubkey = linked; peer.nostrLinkVerified = true; }
            }
            peer.nickname = capNick(ann.nickname, peer);
            this.onPeersChanged();
            // Browsers can't advertise, so answer a new announce promptly or the link stays one-way.
            if (isNew) this._announceSoon();
            // Meeting a peer is when mail can move.
            this._courierEncounter(peer).catch(() => { });
            if (this.pendingPlaintext.has(senderPeerID)) this._startHandshake(senderPeerID).catch(() => { });
            return true;
        }

        _pinSigningKey(noiseHex, key) {
            this.signingPins.delete(noiseHex);
            this.signingPins.set(noiseHex, key);
            while (this.signingPins.size > 2000) this.signingPins.delete(this.signingPins.keys().next().value);
        }

        // Debounced + jittered so a room announcing at once produces one reply, not a storm.
        _announceSoon() {
            if (this._announceSoonTimer) return;
            this._announceSoonTimer = setTimeout(async () => {
                this._announceSoonTimer = null;
                if (!this.running) return;
                await this._broadcastAnnounce();
                this._scheduleAnnounce();
            }, 150 + Math.floor(Math.random() * 500));
        }

        _dropsPublic(content) {
            const V = G.NymBitchatVerify;
            return !!V && V.isBitchatVerifyContent(content);
        }

        _dropsPublicPacket(packet) {
            const T = P().MsgType;
            if (packet.type === T.message) return this._dropsPublic(P().utf8d.decode(packet.payload));
            if (packet.type !== T.nymChannelMessage) return false;
            const msg = P().decodeBitchatMessage(packet.payload);
            return !!msg && !msg.isEncrypted && this._dropsPublic(msg.content);
        }

        _handleNymReaction(packet, senderPeerID) {
            const d = packet.payload;
            if (!this.onReaction || !d || !d.length) return;
            let off = 1;
            const read = () => {
                if (off >= d.length) return null;
                const len = d[off++];
                if (off + len > d.length) return null;
                const out = P().utf8d.decode(d.subarray(off, off + len));
                off += len;
                return out;
            };
            const targetId = read();
            const emoji = read();
            if (!targetId || !emoji) return;
            const nick = read() || '';
            const peer = this._touchPeer(senderPeerID);
            try {
                this.onReaction({
                    senderPeerID,
                    senderNostrPubkey: peer && peer.nostrPubkey,
                    targetId,
                    emoji,
                    isRemove: (d[0] & 0x01) !== 0,
                    reactorNick: nick || (peer && peer.nickname) || '',
                });
            } catch (_) { }
        }

        _handlePublicMessage(packet, senderPeerID) {
            const content = P().utf8d.decode(packet.payload);
            if (!content) return false;
            if (this._dropsPublic(content)) return true;
            const peer = this._touchPeer(senderPeerID);
            this.onPublicMessage({
                senderPeerID,
                senderNickname: (peer && peer.nickname) || senderPeerID,
                senderNostrPubkey: peer && peer.nostrPubkey,
                content,
                timestampMs: packet.timestamp,
                channel: null,
            });
            return false;
        }

        async setChannelPassword(channel, password) {
            if (!password) return;
            const wire = C().channelWireName(channel);
            this.channelKeys.set(wire, await C().channelKey(password, wire));
        }

        hasChannelKey(channel) {
            return this.channelKeys.has(C().channelWireName(channel));
        }

        leaveChannel(channel) {
            this.channelKeys.delete(C().channelWireName(channel));
        }

        async _handleChannelMessage(packet, senderPeerID) {
            const msg = P().decodeBitchatMessage(packet.payload);
            if (!msg || !msg.channel) return false;
            if (msg.isEncrypted) {
                const key = this.channelKeys.get(C().channelWireName(msg.channel));
                if (!key || !msg.encryptedContent) return false;
                try { msg.content = await C().channelDecrypt(key, msg.encryptedContent); } catch (_) { return false; }
            }
            if (this._dropsPublic(msg.content)) return true;
            const peer = this._touchPeer(senderPeerID);
            this.onPublicMessage({
                // The sender's outbox republishes this as a `['nymmesh', id]` tag so receivers can drop the Nostr copy.
                id: msg.id || null,
                senderPeerID,
                senderNickname: capNick(msg.sender, peer) || (peer && peer.nickname) || senderPeerID,
                senderNostrPubkey: peer && peer.nostrPubkey,
                content: msg.content,
                timestampMs: msg.timestampMs || packet.timestamp,
                channel: msg.channel,
            });
            return false;
        }

        async _handleHandshake(senderPeerID, payload) {
            try {
                if (payload.length === 32 && this.noise.incomingLimited(senderPeerID)) return;
                if (!this.noise.isEstablished(senderPeerID) || payload.length === 32) this.peerStateSentTo.delete(senderPeerID);
                const response = await this.noise.handleHandshake(senderPeerID, payload);
                if (response) {
                    await this._send(await this._buildPacket({
                        type: P().MsgType.noiseHandshake,
                        payload: response,
                        recipientID: P().fromHex(senderPeerID),
                    }));
                }
                if (this.noise.isEstablished(senderPeerID)) {
                    await this._sendAuthenticatedPeerState(senderPeerID);
                    await this._flushPending(senderPeerID);
                    await this._drainPendingEncrypted(senderPeerID);
                }
            } catch (_) {
                // Handshake failed or the peerID binding was rejected.
            }
        }

        async _handleEncrypted(senderPeerID, payload) {
            if (!this.noise.isEstablished(senderPeerID)) {
                // Still handshaking: hold the frame rather than dropping it.
                const q = this.pendingEncrypted.get(senderPeerID) || [];
                q.push(payload);
                this.pendingEncrypted.set(senderPeerID, q);
                return;
            }
            let plaintext;
            try { plaintext = this.noise.decrypt(senderPeerID, payload); } catch (_) { return; }
            await this._dispatchNoisePayload(senderPeerID, plaintext);
        }

        // Shared by live sessions and the courier path, so mail behaves exactly like over-the-air messages.
        async _dispatchNoisePayload(senderPeerID, plaintext, viaCourier) {
            const envelope = P().decodeNoisePayload(plaintext);
            if (!envelope) return;
            const NP = P().NoisePayloadType;
            if (envelope.type === NP.authenticatedPeerState) {
                if (!viaCourier) await this._handleAuthenticatedPeerState(senderPeerID, envelope.data);
                return;
            }

            if (envelope.type === NP.privateMessage) {
                const pm = P().decodePrivateMessage(envelope.data);
                if (!pm) return;
                const peer = this._touchPeer(senderPeerID);
                const msg = {
                    senderPeerID,
                    senderNickname: (peer && peer.nickname) || senderPeerID,
                    senderNostrPubkey: peer && peer.nostrPubkey,
                    messageId: pm.messageID,
                    content: pm.content,
                    timestampMs: Date.now(),
                };
                this.onPrivateMessage(msg);
                let ack = true;
                if (typeof this.acksPrivateMessage === 'function') {
                    try { ack = this.acksPrivateMessage(msg) !== false; } catch (_) { ack = true; }
                }
                if (ack) {
                    await this._sendOrQueueEncrypted(senderPeerID,
                        P().encodeNoisePayload(NP.delivered, P().utf8.encode(pm.messageID)));
                }
            } else if (envelope.type === NP.fileTransfer) {
                const file = P().decodeFilePacket(envelope.data);
                if (!file) return;
                const peer = this._touchPeer(senderPeerID);
                this.onFile({
                    senderPeerID,
                    senderNickname: (peer && peer.nickname) || senderPeerID,
                    senderNostrPubkey: peer && peer.nostrPubkey,
                    fileName: file.fileName,
                    mimeType: file.mimeType,
                    bytes: file.content,
                    isDirect: true,
                    timestampMs: Date.now(),
                });
            } else if (RX() && envelope.type === RX().TYPE) {
                await this._handleRouteExchange(senderPeerID, envelope.data);
            } else if (envelope.type === NP.nymShare) {
                this.onNymShare({ senderPeerID, payload: plaintext });
            } else if (envelope.type === NP.delivered || envelope.type === NP.readReceipt) {
                this.onReceipt({
                    fromPeerID: senderPeerID,
                    messageId: P().utf8d.decode(envelope.data),
                    isRead: envelope.type === NP.readReceipt,
                });
            }
        }

        async _handleAuthenticatedPeerState(senderPeerID, data) {
            const state = P().decodeAuthenticatedPeerState(data);
            if (!state) return;
            const session = this.noise.session(senderPeerID);
            const noiseKey = session && session.remoteStaticPublicKey;
            if (!noiseKey) return;
            this._pinSigningKey(P().toHex(noiseKey), state.signingPublicKey);
            const peer = this.peers.get(senderPeerID);
            if (peer) {
                peer.authSigningPublicKey = state.signingPublicKey;
                peer.supportsPrivateMedia = (P().decodeCapabilities(state.capabilities) & P().CAP_PRIVATE_MEDIA) !== 0;
            }
            await this._sendAuthenticatedPeerState(senderPeerID);
        }

        async _drainPendingEncrypted(peerID) {
            const q = this.pendingEncrypted.get(peerID);
            if (!q) return;
            this.pendingEncrypted.delete(peerID);
            for (const payload of q) await this._handleEncrypted(peerID, payload);
        }

        async sendNymShare(peerID, link) {
            const body = P().utf8.encode(String(link || ''));
            if (!peerID || body.length < 1 || body.length > 1024) return false;
            const data = new Uint8Array(3 + body.length);
            data[0] = 0x01;
            data[1] = (body.length >>> 8) & 255;
            data[2] = body.length & 255;
            data.set(body, 3);
            await this._sendOrQueueEncrypted(peerID, P().encodeNoisePayload(P().NoisePayloadType.nymShare, data));
            return true;
        }

        routeExchangeSent(peerID) {
            return this._routeSent.has(peerID);
        }

        async sendRouteExchange(peerID, payload) {
            const rx = RX();
            if (!rx || !this.running || this.ghostEnabled || typeof payload !== 'string' || !peerID) return false;
            if (this._routeSent.has(peerID)) return false;
            this._routeSent.add(peerID);
            try {
                await this._sendOrQueueEncrypted(peerID, P().encodeNoisePayload(rx.TYPE, P().utf8.encode(payload)));
                return true;
            } catch (_) {
                this._routeSent.delete(peerID);
                return false;
            }
        }

        verifyRouteBinding(peerID, text) {
            const rx = RX();
            if (!rx) return null;
            const parsed = rx.parse(text);
            if (!parsed) return null;
            const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
            const session = this.noise && typeof this.noise.session === 'function' ? this.noise.session(peerID) : null;
            const peer = this.peers.get(peerID);
            const noiseKey = (session && session.remoteStaticPublicKey) || (peer && peer.noisePublicKey) || null;
            if (!same(noiseKey, parsed.noisePublicKey)) return null;
            if (!peer || !same(peer.signingPublicKey, parsed.signingPublicKey)) return null;
            return parsed;
        }

        async _handleRouteExchange(senderPeerID, data) {
            const parsed = this.verifyRouteBinding(senderPeerID, P().utf8d.decode(data));
            if (!parsed) {
                this.log(`route exchange from ${senderPeerID} refused`);
                return;
            }
            if (this.onRouteLink) {
                try { await this.onRouteLink({ peerID: senderPeerID, pubkey: parsed.pubkey, via: 'route' }); } catch (_) { }
            }
        }

        linkPeer(peerID, pubkey) {
            const peer = this.peers.get(peerID);
            if (!peer || !/^[0-9a-f]{64}$/.test(String(pubkey || ''))) return false;
            peer.nostrPubkey = pubkey;
            peer.nostrLinkVerified = true;
            peer.linkedByRoute = true;
            this.onPeersChanged();
            return true;
        }

        async sendReadReceipt(peerID, messageId) {
            await this._sendOrQueueEncrypted(peerID,
                P().encodeNoisePayload(P().NoisePayloadType.readReceipt, P().utf8.encode(messageId)));
        }

        _touchPeer(peerID) {
            const peer = this.peers.get(peerID);
            if (!peer) return null;
            peer.lastSeen = Date.now();
            return peer;
        }

        _removePeer(peerID) {
            this._routeSent.delete(peerID);
            if (this.peers.delete(peerID)) {
                this.noise.remove(peerID);
                this.onPeersChanged();
            }
        }

        _cleanupStalePeers() {
            const cutoff = Date.now() - P().MeshConst.stalePeerTimeoutMs;
            let changed = false;
            for (const [id, peer] of this.peers) {
                if ((peer.lastSeen || 0) < cutoff) { this.peers.delete(id); this.noise.remove(id); this._routeSent.delete(id); changed = true; }
            }
            if (changed) this.onPeersChanged();
        }
    }

    G.NymMeshService = { MeshService, GhostMode, GHOST_FLAG_KEY };
})();
