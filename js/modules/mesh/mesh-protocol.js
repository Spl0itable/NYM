// mesh-protocol.js - bitchat wire format for the Bluetooth mesh.

(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const MeshConst = {
        serviceUuid: 'f47b5e2d-4a9e-4c5a-9b3f-8e1d2c3a4b5c',
        characteristicUuid: 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d',
        messageTtl: 7,
        // Web Bluetooth caps a GATT write at 512 bytes; 480 + 16 padding = 496 still fits. Send-side only.
        fragmentSizeThreshold: 480,
        maxFragmentSize: 469,
        maxFrameBytes: 512,
        seenPacketCapacity: 1000,
        seenPacketTtlMs: 5 * 60 * 1000,
        stalePeerTimeoutMs: 3 * 60 * 1000,
        announceIntervalMs: 30 * 1000,
        announceJitterMs: 8 * 1000,
        announceIntervalIdleMs: 90 * 1000,
        announceIntervalUnknownMs: 12 * 1000,
        greetAfterMs: [0, 400, 1500, 5000, 12000],
        answerGapMs: 3000,
        answersPerLink: 3,
        fragmentTimeoutMs: 30 * 1000,
        relayJitterMinMs: 10,
        relayJitterMaxMs: 220,
        interFragmentDelayMs: 20,
    };

    const MsgType = {
        announce: 0x01,
        message: 0x02,
        leave: 0x03,
        // Store-and-forward envelope, opaque to the carrier (mesh-courier.js).
        courierEnvelope: 0x04,
        noiseHandshake: 0x10,
        noiseEncrypted: 0x11,
        fragment: 0x20,
        requestSync: 0x21,
        fileTransfer: 0x22,
        // Signed one-time prekeys, gossiped mesh-wide so courier mail can be sealed to a key its owner deletes.
        prekeyBundle: 0x24,
        boardPost: 0x23,
        groupMessage: 0x25,
        // Directed echo request / reply — mesh diagnostics.
        ping: 0x26,
        pong: 0x27,
        // Gateway mode: a signed Nostr event ferried between a mesh-only peer and one with internet.
        nostrCarrier: 0x28,
        voiceFrame: 0x29,
        crewBeacon: 0x2E,
        nymProfileRequest: 0x50,
        nymProfileResponse: 0x51,
        nymTyping: 0x52,
        nymReaction: 0x53,
        nymChannelMessage: 0x54,
        nymEvent: 0x55,
        nymEventSync: 0x56,
    };

    const NoisePayloadType = {
        privateMessage: 0x01,
        readReceipt: 0x02,
        delivered: 0x03,
        fileTransfer: 0x20,
        authenticatedPeerState: 0x21,
        reaction: 0x70,
        nymShare: 0x71,
        nymCall: 0x73,
    };

    const BROADCAST_RECIPIENT = new Uint8Array(8).fill(0xFF);

    // byte helpers
    const toHex = (b) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    function fromHex(h) {
        const clean = String(h || '').replace(/[^0-9a-fA-F]/g, '');
        const out = new Uint8Array(clean.length >> 1);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
        return out;
    }
    const utf8 = new TextEncoder();
    const utf8d = new TextDecoder('utf-8', { fatal: false });
    const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

    class Writer {
        constructor(capacity) { this.buf = new Uint8Array(capacity || 512); this.pos = 0; }
        _ensure(n) {
            if (this.pos + n <= this.buf.length) return;
            let len = this.buf.length * 2;
            while (len < this.pos + n) len *= 2;
            const next = new Uint8Array(len);
            next.set(this.buf.subarray(0, this.pos));
            this.buf = next;
        }
        u8(v) { this._ensure(1); this.buf[this.pos++] = v & 0xFF; }
        u16(v) { this._ensure(2); this.buf[this.pos++] = (v >>> 8) & 0xFF; this.buf[this.pos++] = v & 0xFF; }
        u32(v) { this._ensure(4); this.buf[this.pos++] = (v >>> 24) & 0xFF; this.buf[this.pos++] = (v >>> 16) & 0xFF; this.buf[this.pos++] = (v >>> 8) & 0xFF; this.buf[this.pos++] = v & 0xFF; }
        // Millisecond timestamps exceed 2^32, so the high word uses division (>>> truncates to 32 bits).
        u64(v) {
            this._ensure(8);
            const hi = Math.floor(v / 4294967296);
            const lo = v >>> 0;
            this.buf[this.pos++] = (hi >>> 24) & 0xFF; this.buf[this.pos++] = (hi >>> 16) & 0xFF;
            this.buf[this.pos++] = (hi >>> 8) & 0xFF; this.buf[this.pos++] = hi & 0xFF;
            this.buf[this.pos++] = (lo >>> 24) & 0xFF; this.buf[this.pos++] = (lo >>> 16) & 0xFF;
            this.buf[this.pos++] = (lo >>> 8) & 0xFF; this.buf[this.pos++] = lo & 0xFF;
        }
        bytes(src) { this._ensure(src.length); this.buf.set(src, this.pos); this.pos += src.length; }
        bytesFixed(src, size) {
            this._ensure(size);
            const n = Math.min(src.length, size);
            this.buf.set(src.subarray(0, n), this.pos);
            for (let i = n; i < size; i++) this.buf[this.pos + i] = 0;
            this.pos += size;
        }
        toBytes() { return this.buf.slice(0, this.pos); }
    }

    class Reader {
        constructor(buf) { this.buf = buf; this.offset = 0; }
        u8() { return this.buf[this.offset++]; }
        u16() { const v = (this.buf[this.offset] << 8) | this.buf[this.offset + 1]; this.offset += 2; return v; }
        u32() {
            const b = this.buf, o = this.offset;
            const v = ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
            this.offset += 4; return v;
        }
        u64() {
            const hi = this.u32(), lo = this.u32();
            return hi * 4294967296 + lo;
        }
        take(n) { const out = this.buf.slice(this.offset, this.offset + n); this.offset += n; return out; }
        get remaining() { return this.buf.length - this.offset; }
    }

    // PKCS#7 privacy padding 
    const MessagePadding = {
        blockSizes: [256, 512, 768, 1024, 1280, 1536, 1792, 2048],
        signingBlockSizes: [256, 512, 1024, 2048],
        optimalBlockSize(dataSize) {
            for (const b of MessagePadding.blockSizes) if (dataSize <= b) return b;
            return dataSize;
        },
        signingBlockSize(dataSize) {
            const total = dataSize + 16;
            for (const b of MessagePadding.signingBlockSizes) if (total <= b) return b;
            return dataSize;
        },
        unpaddedCount(data) {
            if (!data.length) return null;
            const n = data[data.length - 1];
            if (n <= 0 || n > data.length) return null;
            for (let i = data.length - n; i < data.length; i++) if (data[i] !== n) return null;
            return data.length - n;
        },
        pad(data, targetSize) {
            if (data.length >= targetSize) return data;
            const need = targetSize - data.length;
            if (need <= 0 || need > 255) return data;
            const out = new Uint8Array(targetSize);
            out.set(data);
            out.fill(need, data.length);
            return out;
        },
        unpad(data) {
            const count = MessagePadding.unpaddedCount(data);
            return count === null ? data : data.slice(0, count);
        },
    };

    // packet
    const HEADER_V1 = 14, HEADER_V2 = 16;
    const SENDER_ID_SIZE = 8, RECIPIENT_ID_SIZE = 8, SIGNATURE_SIZE = 64;
    const MAX_PAYLOAD = 10 * 1024 * 1024;
    const FLAG_HAS_RECIPIENT = 0x01, FLAG_HAS_SIGNATURE = 0x02,
        FLAG_IS_COMPRESSED = 0x04, FLAG_HAS_ROUTE = 0x08, FLAG_IS_RSR = 0x10;

    const headerSize = (v) => (v === 1 ? HEADER_V1 : HEADER_V2);

    const MAX_FRAMED_FILE_BYTES = 1024 * 1024 + 18 + 0xFFFF * 2 + HEADER_V2 + SENDER_ID_SIZE + RECIPIENT_ID_SIZE + SIGNATURE_SIZE;
    const MAX_FRAME_OVERHEAD = HEADER_V2 + SENDER_ID_SIZE + RECIPIENT_ID_SIZE + 1 + 255 * SENDER_ID_SIZE + 4 + SIGNATURE_SIZE + 255;
    const BITCHAT_TYPES = new Set([0x01, 0x02, 0x03, 0x04, 0x10, 0x11, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2E]);
    const NYM_TYPES = new Set([0x50, 0x51, 0x52, 0x53, 0x54, 0x55]);

    function maxPayloadBytes(type) {
        switch (type) {
            case 0x11: case 0x22: return MAX_FRAMED_FILE_BYTES;
            case 0x02: case 0x25: return 128 * 1024;
            case 0x04: case 0x28: case 0x55: return 64 * 1024;
            case 0x21: case 0x56: return 8 * 1024;
            case 0x20: return 1280;
            case 0x01: case 0x03: case 0x10: case 0x23: case 0x24: case 0x26: case 0x27: case 0x29: case 0x2C: case 0x2D: case 0x2E: return 4 * 1024;
            case 0x51: return 512 * 1024;
            default: return 128 * 1024;
        }
    }
    const maxDeflateRatio = (type) => (type === 0x11 || type === 0x22 ? 32 : 1032);
    const maxFrameBytes = (type) => maxPayloadBytes(type) + MAX_FRAME_OVERHEAD;
    const isRelayableType = (type) => BITCHAT_TYPES.has(type) || NYM_TYPES.has(type);

    function makePacket(o) {
        return {
            version: o.version || 1,
            type: o.type,
            senderID: o.senderID,
            recipientID: o.recipientID || null,
            timestamp: o.timestamp,
            payload: o.payload,
            signature: o.signature || null,
            ttl: o.ttl,
            route: o.route || null,
            isRSR: !!o.isRSR,
            wireCompressed: o.wireCompressed || null,
        };
    }

    const versionForPayload = (n) => (n > 0xFFFF ? 2 : 1);

    const isBroadcast = (p) => !p.recipientID || bytesEqual(p.recipientID, BROADCAST_RECIPIENT);

    function encodePacket(packet, padding) {
        if (padding === undefined) padding = true;
        const payload = packet.payload;
        if (payload.length > MAX_PAYLOAD) return null;

        const version = packet.version;
        const hasRecipient = !!packet.recipientID;
        const hasSignature = !!packet.signature;
        const hasRoute = version >= 2 && packet.route && packet.route.length > 0;
        const routeBytes = hasRoute ? 1 + Math.min(packet.route.length, 255) * SENDER_ID_SIZE : 0;
        const compressed = packet.wireCompressed && packet.wireCompressed.length ? packet.wireCompressed : null;
        if (compressed && payload.length > (version >= 2 ? 0xFFFFFFFF : 0xFFFF)) return null;
        const body = compressed || payload;
        const bodyLength = body.length + (compressed ? (version >= 2 ? 4 : 2) : 0);
        const capacity = headerSize(version) + SENDER_ID_SIZE +
            (hasRecipient ? RECIPIENT_ID_SIZE : 0) + routeBytes + bodyLength +
            (hasSignature ? SIGNATURE_SIZE : 0) + 16;

        const w = new Writer(Math.max(capacity, 512));
        w.u8(version);
        w.u8(packet.type);
        w.u8(packet.ttl);
        w.u64(packet.timestamp);

        let flags = 0;
        if (hasRecipient) flags |= FLAG_HAS_RECIPIENT;
        if (hasSignature) flags |= FLAG_HAS_SIGNATURE;
        if (hasRoute) flags |= FLAG_HAS_ROUTE;
        if (compressed) flags |= FLAG_IS_COMPRESSED;
        if (packet.isRSR) flags |= FLAG_IS_RSR;
        w.u8(flags);

        if (version >= 2) w.u32(bodyLength);
        else { if (bodyLength > 0xFFFF) return null; w.u16(bodyLength); }

        w.bytesFixed(packet.senderID, SENDER_ID_SIZE);
        if (hasRecipient) w.bytesFixed(packet.recipientID, RECIPIENT_ID_SIZE);
        if (hasRoute) {
            const count = Math.min(packet.route.length, 255);
            w.u8(count);
            for (let i = 0; i < count; i++) w.bytesFixed(packet.route[i], SENDER_ID_SIZE);
        }
        if (compressed) { if (version >= 2) w.u32(payload.length); else w.u16(payload.length); }
        w.bytes(body);
        if (hasSignature) w.bytesFixed(packet.signature, SIGNATURE_SIZE);

        const result = w.toBytes();
        return padding ? MessagePadding.pad(result, MessagePadding.optimalBlockSize(result.length)) : result;
    }

    function unsignedEncoding(packet) {
        return encodePacket(makePacket({
            version: packet.version,
            type: packet.type,
            senderID: packet.senderID,
            recipientID: packet.recipientID,
            timestamp: packet.timestamp,
            payload: packet.payload,
            signature: null,
            ttl: 0,
            route: packet.route,
            isRSR: false,
            wireCompressed: packet.wireCompressed,
        }), false);
    }

    // No signature, TTL zeroed (it mutates on relay), padded; matches bitchat's toBinaryDataForSigning.
    function packetSigningBytes(packet) {
        const unsigned = unsignedEncoding(packet);
        return unsigned ? MessagePadding.pad(unsigned, MessagePadding.signingBlockSize(unsigned.length)) : null;
    }

    function packetSigningPreimages(packet) {
        const unsigned = unsignedEncoding(packet);
        if (!unsigned) return [];
        const old = MessagePadding.pad(unsigned, MessagePadding.signingBlockSize(unsigned.length));
        const stride = MessagePadding.pad(unsigned, MessagePadding.optimalBlockSize(unsigned.length));
        return stride.length === old.length ? [old] : [old, stride];
    }

    function decodePacket(data, opts) {
        const strict = !!(opts && opts.strict);
        const direct = decodePacketCore(data, strict);
        if (direct) return direct;
        const count = MessagePadding.unpaddedCount(data);
        if (count === null) return null;
        return decodePacketCore(data.subarray(0, count), strict);
    }

    function decodePacketCore(raw, strict) {
        try {
            if (raw.length < HEADER_V1 + SENDER_ID_SIZE) return null;
            const r = new Reader(raw);
            const version = r.u8();
            if (version !== 1 && version !== 2) return null;
            const type = r.u8();
            const ttl = r.u8();
            const timestamp = r.u64();
            const flags = r.u8();
            const hasRecipient = (flags & FLAG_HAS_RECIPIENT) !== 0;
            const hasSignature = (flags & FLAG_HAS_SIGNATURE) !== 0;
            const isCompressed = (flags & FLAG_IS_COMPRESSED) !== 0;
            const hasRoute = version >= 2 && (flags & FLAG_HAS_ROUTE) !== 0;
            const isRSR = (flags & FLAG_IS_RSR) !== 0;

            const payloadLength = version >= 2 ? r.u32() : r.u16();
            if (payloadLength > MAX_FRAMED_FILE_BYTES) return null;
            const typeCap = maxPayloadBytes(type);

            let expected = headerSize(version) + SENDER_ID_SIZE + payloadLength;
            if (hasRecipient) expected += RECIPIENT_ID_SIZE;
            let routeCount = 0;
            if (hasRoute) {
                let routeOffset = r.offset + SENDER_ID_SIZE;
                if (hasRecipient) routeOffset += RECIPIENT_ID_SIZE;
                if (raw.length >= routeOffset + 1) routeCount = raw[routeOffset];
                expected += 1 + routeCount * SENDER_ID_SIZE;
            }
            if (hasSignature) expected += SIGNATURE_SIZE;
            if (raw.length < expected) return null;

            const senderID = r.take(SENDER_ID_SIZE);
            const recipientID = hasRecipient ? r.take(RECIPIENT_ID_SIZE) : null;

            let route = null;
            if (hasRoute) {
                const count = r.u8();
                if (count > 0) {
                    route = [];
                    for (let i = 0; i < count; i++) route.push(r.take(SENDER_ID_SIZE));
                }
            }

            // Inflation is async in the browser, so decodePacketAsync expands the compressed bytes.
            let payload, compressed = null;
            if (isCompressed) {
                const lenFieldBytes = version >= 2 ? 4 : 2;
                if (payloadLength < lenFieldBytes) return null;
                const originalSize = version >= 2 ? r.u32() : r.u16();
                if (originalSize <= 0 || originalSize > typeCap) return null;
                const compressedSize = payloadLength - lenFieldBytes;
                if (compressedSize <= 0 || compressedSize > typeCap) return null;
                if (originalSize > compressedSize * maxDeflateRatio(type)) return null;
                compressed = { originalSize, bytes: r.take(compressedSize) };
                payload = new Uint8Array(0);
            } else {
                if (payloadLength > typeCap) return null;
                payload = r.take(payloadLength);
            }
            const signature = hasSignature ? r.take(SIGNATURE_SIZE) : null;
            if (strict && r.offset !== raw.length) return null;

            const packet = makePacket({ version, type, senderID, recipientID, timestamp, payload, signature, ttl, route, isRSR });
            if (compressed) packet._compressed = compressed;
            return packet;
        } catch (_) {
            return null;
        }
    }

    async function inflateRaw(bytes, maxBytes = MAX_PAYLOAD) {
        if (typeof DecompressionStream === 'undefined') return null;
        if (!(maxBytes > 0) || maxBytes > MAX_PAYLOAD) maxBytes = MAX_PAYLOAD;
        let r = null;
        try {
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            r = stream.getReader();
            const chunks = [];
            let total = 0;
            for (;;) {
                const { done, value } = await r.read();
                if (done) break;
                total += value.byteLength;
                if (total > maxBytes) {
                    try { await r.cancel(); } catch (_) {}
                    return null;
                }
                chunks.push(value);
            }
            const out = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
                out.set(c, offset);
                offset += c.byteLength;
            }
            return out;
        } catch (_) {
            if (r) { try { await r.cancel(); } catch (_) {} }
            return null;
        }
    }

    // Use on the receive path; decodePacket alone leaves compressed packets with an empty payload.
    async function decodePacketAsync(data, opts) {
        const packet = decodePacket(data, opts);
        if (!packet || !packet._compressed) return packet;
        const { originalSize, bytes } = packet._compressed;
        const expanded = await inflateRaw(bytes, originalSize);
        if (!expanded || expanded.length !== originalSize) return null;
        packet.payload = expanded;
        packet.wireCompressed = bytes;
        delete packet._compressed;
        return packet;
    }

    // identity announcement TLV 
    const TLV_NICKNAME = 0x01, TLV_NOISE_PUB = 0x02, TLV_SIGNING_PUB = 0x03,
        TLV_NEIGHBORS = 0x04, TLV_CAPABILITIES = 0x05, TLV_BRIDGE_GEOHASH = 0x06, TLV_NOSTR_LINK = 0x50, TLV_NYM_CAPS = 0x51, TLV_LAN = 0x52;

    function encodeAnnouncement(a) {
        const nick = utf8.encode(a.nickname);
        if (nick.length > 255 || a.noisePublicKey.length > 255 || a.signingPublicKey.length > 255) return null;
        const w = new Writer(256);
        const tlv = (t, v) => { w.u8(t); w.u8(v.length); w.bytes(v); };
        tlv(TLV_NICKNAME, nick);
        tlv(TLV_NOISE_PUB, a.noisePublicKey);
        tlv(TLV_SIGNING_PUB, a.signingPublicKey);
        const neighbors = (a.directNeighbors || []).slice(0, 10);
        if (neighbors.length && neighbors.every(n => n.length === 8)) {
            const v = new Uint8Array(neighbors.length * 8);
            neighbors.forEach((n, i) => v.set(n, i * 8));
            tlv(TLV_NEIGHBORS, v);
        }
        if (a.capabilities && a.capabilities.length <= 255) tlv(TLV_CAPABILITIES, a.capabilities);
        const bridge = a.bridgeGeohash ? utf8.encode(a.bridgeGeohash) : null;
        if (bridge && bridge.length && bridge.length <= 12) tlv(TLV_BRIDGE_GEOHASH, bridge);
        if (a.nostrLink && a.nostrLink.length <= 255) tlv(TLV_NOSTR_LINK, a.nostrLink);
        if (a.nymCaps) tlv(TLV_NYM_CAPS, new Uint8Array([a.nymCaps & 255]));
        if (a.lan && a.lan.length === 6) tlv(TLV_LAN, a.lan);
        for (const t of (a.unknownTlvs || [])) tlv(t.type, t.value);
        return w.toBytes();
    }

    function decodeAnnouncement(data) {
        let offset = 0;
        const out = { nickname: null, noisePublicKey: null, signingPublicKey: null, capabilities: null, nostrLink: null, directNeighbors: null, bridgeGeohash: null, nymCaps: 0, lan: null, unknownTlvs: [] };
        while (offset + 2 <= data.length) {
            const type = data[offset], length = data[offset + 1];
            offset += 2;
            if (offset + length > data.length) return null;
            const value = data.slice(offset, offset + length);
            offset += length;
            if (type === TLV_NICKNAME) out.nickname = utf8d.decode(value);
            else if (type === TLV_NOISE_PUB) out.noisePublicKey = value;
            else if (type === TLV_SIGNING_PUB) out.signingPublicKey = value;
            else if (type === TLV_CAPABILITIES) out.capabilities = value;
            else if (type === TLV_NEIGHBORS) {
                if (value.length && value.length % 8 === 0) {
                    out.directNeighbors = [];
                    for (let i = 0; i < value.length; i += 8) out.directNeighbors.push(value.slice(i, i + 8));
                }
            } else if (type === TLV_BRIDGE_GEOHASH) {
                if (value.length <= 12) out.bridgeGeohash = utf8d.decode(value);
            } else if (type === TLV_NOSTR_LINK) out.nostrLink = value;
            else if (type === TLV_NYM_CAPS) out.nymCaps = value.length ? value[0] : 0;
            else if (type === TLV_LAN) out.lan = value.length === 6 ? value : null;
            else out.unknownTlvs.push({ type, value });
        }
        if (!out.nickname || !out.noisePublicKey || !out.signingPublicKey) return null;
        return out;
    }

    const CAP_PRIVATE_MEDIA = 0x100;

    function encodeCapabilities(raw) {
        const out = [];
        let v = Math.max(0, Math.floor(raw || 0));
        for (let i = 0; i < 8; i++) { out.push(v % 256); v = Math.floor(v / 256); }
        while (out.length > 1 && out[out.length - 1] === 0) out.pop();
        return new Uint8Array(out);
    }

    function decodeCapabilities(bytes) {
        if (!bytes || !bytes.length) return 0;
        let v = 0;
        for (let i = Math.min(bytes.length, 8) - 1; i >= 0; i--) v = v * 256 + bytes[i];
        return v;
    }

    function encodeAuthenticatedPeerState(s) {
        const caps = s.capabilities;
        if (!caps || !caps.length || caps.length > 8 || !s.signingPublicKey || s.signingPublicKey.length !== 32) return null;
        const out = new Uint8Array(1 + 2 + caps.length + 2 + 32);
        out[0] = 0x01;
        out[1] = 0x01; out[2] = caps.length; out.set(caps, 3);
        out[3 + caps.length] = 0x02; out[4 + caps.length] = 32; out.set(s.signingPublicKey, 5 + caps.length);
        return out;
    }

    function decodeAuthenticatedPeerState(data) {
        if (!data || !data.length || data[0] !== 0x01) return null;
        let off = 1, capabilities = null, signingPublicKey = null;
        while (off < data.length) {
            if (off + 2 > data.length) return null;
            const type = data[off], len = data[off + 1];
            off += 2;
            if (off + len > data.length) return null;
            const value = data.slice(off, off + len);
            off += len;
            if (type === 0x01) {
                if (capabilities || !len || len > 8) return null;
                if (toHex(encodeCapabilities(decodeCapabilities(value))) !== toHex(value)) return null;
                capabilities = value;
            } else if (type === 0x02) {
                if (signingPublicKey || len !== 32) return null;
                signingPublicKey = value;
            }
        }
        if (!capabilities || !signingPublicKey) return null;
        return { capabilities, signingPublicKey };
    }

    // BitchatMessage TLV (named/encrypted channel messages) 
    const MSG_FLAG_RELAY = 0x01, MSG_FLAG_PRIVATE = 0x02, MSG_FLAG_ORIG_SENDER = 0x04,
        MSG_FLAG_RECIPIENT_NICK = 0x08, MSG_FLAG_SENDER_PEER = 0x10,
        MSG_FLAG_MENTIONS = 0x20, MSG_FLAG_CHANNEL = 0x40, MSG_FLAG_ENCRYPTED = 0x80;

    function encodeBitchatMessage(m) {
        const w = new Writer(256);
        let flags = 0;
        if (m.isRelay) flags |= MSG_FLAG_RELAY;
        if (m.isPrivate) flags |= MSG_FLAG_PRIVATE;
        if (m.originalSender != null) flags |= MSG_FLAG_ORIG_SENDER;
        if (m.recipientNickname != null) flags |= MSG_FLAG_RECIPIENT_NICK;
        if (m.senderPeerID != null) flags |= MSG_FLAG_SENDER_PEER;
        if (m.mentions && m.mentions.length) flags |= MSG_FLAG_MENTIONS;
        if (m.channel != null) flags |= MSG_FLAG_CHANNEL;
        if (m.isEncrypted) flags |= MSG_FLAG_ENCRYPTED;
        w.u8(flags);
        w.u64(m.timestampMs);
        const p8 = (s) => { const b = utf8.encode(s); w.u8(b.length); w.bytes(b); };
        p8(m.id);
        p8(m.sender);
        const body = (m.isEncrypted && m.encryptedContent) ? m.encryptedContent : utf8.encode(m.content || '');
        w.u16(body.length); w.bytes(body);
        if (m.originalSender != null) p8(m.originalSender);
        if (m.recipientNickname != null) p8(m.recipientNickname);
        if (m.senderPeerID != null) p8(m.senderPeerID);
        if (m.mentions && m.mentions.length) {
            const list = m.mentions.slice(0, 255);
            w.u8(list.length);
            for (const x of list) p8(x);
        }
        if (m.channel != null) p8(m.channel);
        return w.toBytes();
    }

    function decodeBitchatMessage(data) {
        try {
            if (data.length < 13) return null;
            const r = new Reader(data);
            const flags = r.u8();
            const isEncrypted = (flags & MSG_FLAG_ENCRYPTED) !== 0;
            const timestampMs = r.u64();
            const str8 = () => { const n = r.u8(); if (r.remaining < n) return null; return utf8d.decode(r.take(n)); };
            const id = str8(); if (id === null) return null;
            const sender = str8(); if (sender === null) return null;
            const contentLength = r.u16();
            if (r.remaining < contentLength) return null;
            let content = '', encryptedContent = null;
            if (isEncrypted) encryptedContent = r.take(contentLength);
            else content = utf8d.decode(r.take(contentLength));
            const originalSender = (flags & MSG_FLAG_ORIG_SENDER) ? str8() : null;
            const recipientNickname = (flags & MSG_FLAG_RECIPIENT_NICK) ? str8() : null;
            const senderPeerID = (flags & MSG_FLAG_SENDER_PEER) ? str8() : null;
            let mentions = null;
            if ((flags & MSG_FLAG_MENTIONS) && r.remaining > 0) {
                const count = r.u8();
                mentions = [];
                for (let i = 0; i < count && r.remaining > 0; i++) {
                    const v = str8(); if (v === null) break;
                    mentions.push(v);
                }
            }
            const channel = (flags & MSG_FLAG_CHANNEL) && r.remaining > 0 ? str8() : null;
            return { id, sender, content, timestampMs, isEncrypted, encryptedContent, originalSender, recipientNickname, senderPeerID, mentions, channel };
        } catch (_) { return null; }
    }

    // fragments 
    const FRAGMENT_HEADER_SIZE = 13, FRAGMENT_ID_SIZE = 8;

    function encodeFragment(f) {
        const out = new Uint8Array(FRAGMENT_HEADER_SIZE + f.data.length);
        out.set(f.fragmentID, 0);
        out[8] = (f.index >> 8) & 0xFF; out[9] = f.index & 0xFF;
        out[10] = (f.total >> 8) & 0xFF; out[11] = f.total & 0xFF;
        out[12] = f.originalType & 0xFF;
        out.set(f.data, FRAGMENT_HEADER_SIZE);
        return out;
    }

    function decodeFragment(payload) {
        if (payload.length < FRAGMENT_HEADER_SIZE) return null;
        return {
            fragmentID: payload.slice(0, FRAGMENT_ID_SIZE),
            index: (payload[8] << 8) | payload[9],
            total: (payload[10] << 8) | payload[11],
            originalType: payload[12],
            data: payload.slice(FRAGMENT_HEADER_SIZE),
        };
    }

    function fragmentPacket(packet) {
        if (packet.type === MsgType.fragment) return [packet];
        const full = encodePacket(packet, false);
        if (!full) return [];
        if (full.length <= MeshConst.fragmentSizeThreshold) return [packet];

        const hasRoute = packet.route && packet.route.length > 0;
        const overhead = (hasRoute ? 15 : 13) + 8 +
            (packet.recipientID ? 8 : 0) +
            (hasRoute ? 1 + packet.route.length * 8 : 0) +
            FRAGMENT_HEADER_SIZE + 16;
        let maxDataSize = Math.min(MeshConst.fragmentSizeThreshold - overhead, MeshConst.maxFragmentSize);
        if (maxDataSize <= 0) return [];

        const fragmentID = crypto.getRandomValues(new Uint8Array(FRAGMENT_ID_SIZE));
        const chunks = [];
        for (let offset = 0; offset < full.length; offset += maxDataSize) {
            chunks.push(full.slice(offset, Math.min(offset + maxDataSize, full.length)));
        }
        if (chunks.length > 256) return [];

        return chunks.map((chunk, i) => makePacket({
            version: hasRoute ? 2 : 1,
            type: MsgType.fragment,
            senderID: packet.senderID,
            recipientID: packet.recipientID,
            timestamp: packet.timestamp,
            payload: encodeFragment({ fragmentID, index: i, total: chunks.length, originalType: packet.type, data: chunk }),
            ttl: packet.ttl,
            route: packet.route,
            isRSR: packet.isRSR,
        }));
    }

    const FRAGMENT_MAX_TOTAL = 10000;
    const FRAGMENT_BUDGET_BYTES = 16 * 1024 * 1024;

    class FragmentReassembler {
        constructor() { this.assemblies = new Map(); this.bytes = 0; }
        accept(fragment, senderID) {
            this._evict();
            if (fragment.total < 1 || fragment.index < 0 || fragment.index >= fragment.total || fragment.total > FRAGMENT_MAX_TOTAL) return null;
            if (fragment.originalType === MsgType.fragment) return null;
            const key = (senderID ? toHex(senderID) : '') + ':' + toHex(fragment.fragmentID);
            let a = this.assemblies.get(key);
            if (!a) { a = { total: fragment.total, originalType: fragment.originalType, startedAt: Date.now(), chunks: new Map(), bytes: 0 }; this.assemblies.set(key, a); }
            if (a.total !== fragment.total || a.originalType !== fragment.originalType) return null;
            if (a.chunks.has(fragment.index)) return null;
            if (a.bytes + fragment.data.length > maxFrameBytes(a.originalType)) { this._drop(key); return null; }
            a.chunks.set(fragment.index, fragment.data);
            a.bytes += fragment.data.length;
            this.bytes += fragment.data.length;
            if (this.bytes > FRAGMENT_BUDGET_BYTES) {
                for (const k of [...this.assemblies.keys()]) {
                    if (this.bytes <= FRAGMENT_BUDGET_BYTES) break;
                    if (k !== key) this._drop(k);
                }
                if (this.bytes > FRAGMENT_BUDGET_BYTES) { this._drop(key); return null; }
            }
            if (a.chunks.size !== a.total) return null;
            let size = 0;
            for (let i = 0; i < a.total; i++) {
                const c = a.chunks.get(i);
                if (!c) return null;
                size += c.length;
            }
            const out = new Uint8Array(size);
            let pos = 0;
            for (let i = 0; i < a.total; i++) { const c = a.chunks.get(i); out.set(c, pos); pos += c.length; }
            this._drop(key);
            return out;
        }
        _drop(key) {
            const a = this.assemblies.get(key);
            if (!a) return;
            this.bytes -= a.bytes;
            this.assemblies.delete(key);
        }
        _evict() {
            const now = Date.now();
            for (const [k, a] of this.assemblies) {
                if (now - a.startedAt > MeshConst.fragmentTimeoutMs) this._drop(k);
            }
        }
        clear() { this.assemblies.clear(); this.bytes = 0; }
    }

    // dedup 
    class SeenPackets {
        constructor(capacity, ttlMs) {
            this.capacity = capacity || MeshConst.seenPacketCapacity;
            this.ttl = ttlMs || MeshConst.seenPacketTtlMs;
            this.seen = new Map();
        }
        // Identity-bearing fields only; TTL mutates on relay, so relayed copies dedup against the original.
        static keyFor(packet) {
            const { type, senderID, timestamp, payload, recipientID, route, signature } = packet;
            let h1 = 0x811c9dc5, h2 = 0x01000193;
            const mix = (b) => {
                h1 = (h1 ^ b) >>> 0; h1 = Math.imul(h1, 0x01000193) >>> 0;
                h2 = (h2 + b) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
            };
            mix(type);
            for (const b of senderID) mix(b);
            mix((timestamp >>> 24) & 0xFF); mix((timestamp >>> 16) & 0xFF);
            mix((timestamp >>> 8) & 0xFF); mix(timestamp & 0xFF);
            for (const b of payload) mix(b);
            const field = (bytes) => {
                mix(bytes ? 1 : 0);
                if (!bytes) return;
                for (let i = 24; i >= 0; i -= 8) mix((bytes.length >>> i) & 0xFF);
                for (const b of bytes) mix(b);
            };
            mix(packet.version || 1);
            field(recipientID);
            mix(route ? route.length + 1 : 0);
            for (const hop of route || []) field(hop);
            field(signature);
            field(signature && packet.wireCompressed);
            return h1.toString(16) + ':' + h2.toString(16) + ':' + payload.length;
        }
        checkAndAdd(key) {
            this._evict();
            const existing = this.seen.get(key);
            if (existing !== undefined && Date.now() - existing < this.ttl) return false;
            this.seen.delete(key);
            this.seen.set(key, Date.now());
            while (this.seen.size > this.capacity) this.seen.delete(this.seen.keys().next().value);
            return true;
        }
        _evict() {
            const now = Date.now();
            for (const [k, t] of this.seen) {
                if (now - t >= this.ttl) this.seen.delete(k); else break;
            }
        }
        clear() { this.seen.clear(); }
    }

    // noise payload envelope 
    function encodeNoisePayload(type, data) {
        const out = new Uint8Array(1 + data.length);
        out[0] = type & 0xFF;
        out.set(data, 1);
        return out;
    }
    function decodeNoisePayload(bytes) {
        if (!bytes.length) return null;
        return { type: bytes[0], data: bytes.slice(1) };
    }

    const PM_TLV_ID = 0x00, PM_TLV_CONTENT = 0x01, PM_TLV_EXTENDED = 0x02;
    const PM_MAX_CONTENT_BYTES = 255, PM_MAX_LONG_BYTES = 16384;

    function encodePrivateMessage(messageID, content, long) {
        const id = utf8.encode(messageID), body = utf8.encode(content);
        if (id.length > 255 || body.length > (long ? PM_MAX_LONG_BYTES : PM_MAX_CONTENT_BYTES)) return null;
        const w = new Writer(id.length + body.length + 5);
        w.u8(PM_TLV_ID); w.u8(id.length); w.bytes(id);
        if (body.length > PM_MAX_CONTENT_BYTES) { w.u8(PM_TLV_EXTENDED); w.u8(body.length >> 8); w.u8(body.length & 255); }
        else { w.u8(PM_TLV_CONTENT); w.u8(body.length); }
        w.bytes(body);
        return w.toBytes();
    }

    function decodePrivateMessage(data) {
        let offset = 0, messageID = null, content = null;
        while (offset + 2 <= data.length) {
            const type = data[offset];
            let length = data[offset + 1];
            offset += 2;
            if (type === PM_TLV_EXTENDED) {
                if (offset >= data.length) return null;
                length = (length << 8) | data[offset++];
            }
            if (offset + length > data.length) return null;
            const value = data.slice(offset, offset + length);
            offset += length;
            if (type === PM_TLV_ID) messageID = utf8d.decode(value);
            else if (type === PM_TLV_CONTENT || type === PM_TLV_EXTENDED) content = utf8d.decode(value);
            else return null;
        }
        if (messageID === null || content === null) return null;
        return { messageID, content };
    }

    const FILE_TLV_NAME = 0x01, FILE_TLV_SIZE = 0x02, FILE_TLV_MIME = 0x03, FILE_TLV_CONTENT = 0x04;

    function encodeFilePacket(f) {
        const name = utf8.encode(String(f.fileName || ''));
        const mime = utf8.encode(String(f.mimeType || ''));
        const content = f.content;
        if (name.length > 0xFFFF || mime.length > 0xFFFF || !content) return null;
        const w = new Writer(name.length + mime.length + content.length + 20);
        w.u8(FILE_TLV_NAME); w.u16(name.length); w.bytes(name);
        w.u8(FILE_TLV_SIZE); w.u16(4); w.u32(content.length);
        w.u8(FILE_TLV_MIME); w.u16(mime.length); w.bytes(mime);
        w.u8(FILE_TLV_CONTENT); w.u32(content.length); w.bytes(content);
        return w.toBytes();
    }

    function decodeFilePacket(data) {
        let offset = 0, fileName = null, mimeType = null;
        const chunks = [];
        let sawContent = false;
        const read = (n) => {
            if (offset + n > data.length) return null;
            let v = 0;
            for (let i = 0; i < n; i++) v = (v * 256) + data[offset++];
            return v;
        };
        while (offset < data.length) {
            const type = data[offset++];
            let len;
            if (type === FILE_TLV_CONTENT) {
                const snap = offset;
                const canonical = read(4);
                if (canonical !== null && offset + canonical <= data.length) len = canonical;
                else { offset = snap; len = read(2); }
            } else {
                len = read(2);
            }
            if (len === null || offset + len > data.length) return null;
            const value = data.slice(offset, offset + len);
            offset += len;
            if (type === FILE_TLV_NAME) fileName = utf8d.decode(value);
            else if (type === FILE_TLV_MIME) mimeType = utf8d.decode(value);
            else if (type === FILE_TLV_CONTENT) { chunks.push(value); sawContent = true; }
        }
        if (!sawContent) return null;
        let total = 0;
        for (const c of chunks) total += c.length;
        const content = new Uint8Array(total);
        let pos = 0;
        for (const c of chunks) { content.set(c, pos); pos += c.length; }
        return { fileName: fileName || 'file', mimeType: mimeType || 'application/octet-stream', content };
    }

    G.NymMeshProtocol = {
        MeshConst, MsgType, NoisePayloadType, BROADCAST_RECIPIENT,
        toHex, fromHex, bytesEqual, utf8, utf8d, Writer, Reader,
        MessagePadding, makePacket, versionForPayload, isBroadcast, encodePacket, decodePacket, decodePacketAsync,
        inflateRaw, packetSigningBytes, packetSigningPreimages,
        maxPayloadBytes, maxDeflateRatio, maxFrameBytes, isRelayableType, MAX_FRAMED_FILE_BYTES,
        encodeAnnouncement, decodeAnnouncement,
        CAP_PRIVATE_MEDIA, encodeCapabilities, decodeCapabilities,
        encodeAuthenticatedPeerState, decodeAuthenticatedPeerState,
        encodeBitchatMessage, decodeBitchatMessage,
        encodeFragment, decodeFragment, fragmentPacket, FragmentReassembler,
        SeenPackets,
        encodeNoisePayload, decodeNoisePayload,
        encodePrivateMessage, decodePrivateMessage, PM_MAX_CONTENT_BYTES, PM_MAX_LONG_BYTES,
        encodeFilePacket, decodeFilePacket,
    };
})();
