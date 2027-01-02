const GROUP_ROLE_EVENTS = {
    'group-promote-admin': {
        tag: 'admin', list: 'admins', grant: true, ownerOnly: true,
        log: 'promote-admin', verb: 'promoted to admin',
        title: 'Promoted in', body: 'made you an admin.'
    },
    'group-revoke-admin': {
        tag: 'admin', list: 'admins', grant: false, ownerOnly: true,
        log: 'revoke-admin', verb: "'s admin role was revoked",
        title: 'Admin removed in', body: 'revoked your admin role.'
    },
    'group-promote-mod': {
        tag: 'mod', list: 'mods', grant: true, ownerOnly: false,
        log: 'promote', verb: 'promoted to moderator',
        title: 'Promoted in', body: 'made you a moderator.'
    },
    'group-revoke-mod': {
        tag: 'mod', list: 'mods', grant: false, ownerOnly: false,
        log: 'revoke', verb: "'s moderator role was revoked",
        title: 'Moderator removed in', body: 'revoked your moderator role.'
    }
};

const CONTROL_ANSWERS = {
    resyncMaxAgeSec: 3600,
    joinMaxAgeSec: 86400,
    answeredKeepSec: 86400,
    answeredMax: 64,
    jitterMs: 3000,
    settleMs: 2500,
    settleJitterMs: 1000,
    settleRounds: 5
};

Object.assign(NYM.prototype, {

    _skToHex(sk) {
        return Array.from(sk).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    _hexToSk(hex) {
        const bytes = new Uint8Array(hex.length / 2);
        for (let i = 0; i < hex.length; i += 2) {
            bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
        }
        return bytes;
    },

    _getGroupEphemeralKeys(groupId) {
        if (!this.groupEphemeralKeys.has(groupId)) {
            this.groupEphemeralKeys.set(groupId, { self: null, members: {} });
        }
        return this.groupEphemeralKeys.get(groupId);
    },

    _ensureSelfEphemeralKey(groupId) {
        const NT = window.NostrTools;
        const ek = this._getGroupEphemeralKeys(groupId);
        if (!ek.self) {
            const sk = NT.generateSecretKey();
            const pk = NT.getPublicKey(sk);
            ek.self = { current: { sk, pk }, prev: [] };
            this._invalidateEphPkCache();
            if (typeof this._scheduleEphemeralSubRefresh === 'function') this._scheduleEphemeralSubRefresh();
        }
        return ek.self.current;
    },

    _isOwnGroupEphemeralPk(groupId, pk) {
        if (!pk) return false;
        const ek = this._getGroupEphemeralKeys(groupId);
        const self = ek && ek.self;
        if (!self) return false;
        if (self.current && self.current.pk === pk) return true;
        return Array.isArray(self.prev) && self.prev.some(k => k && k.pk === pk);
    },

    _rotateSelfEphemeralKey(groupId) {
        const NT = window.NostrTools;
        const ek = this._getGroupEphemeralKeys(groupId);
        if (!ek.self) {
            this._ensureSelfEphemeralKey(groupId);
        }
        if (ek.self.current) {
            ek.self.prev.unshift(ek.self.current);
        }
        if (ek.self.prev.length > this.EPHEMERAL_PREV_KEYS_MAX) {
            ek.self.prev = ek.self.prev.slice(0, this.EPHEMERAL_PREV_KEYS_MAX);
        }
        const nextSk = NT.generateSecretKey();
        const nextPk = NT.getPublicKey(nextSk);
        ek.self.current = { sk: nextSk, pk: nextPk };
        this._invalidateEphPkCache();
        return ek.self.current;
    },

    // Timestamp-ordered so out-of-order relay delivery doesn't overwrite a newer key.
    _updateMemberEphemeralKey(groupId, realPubkey, ephemeralPk, messageTs) {
        const ek = this._getGroupEphemeralKeys(groupId);
        if (!ek._memberKeyTs) ek._memberKeyTs = {};
        const prevTs = ek._memberKeyTs[realPubkey] || 0;
        if ((messageTs || 0) >= prevTs) {
            ek.members[realPubkey] = ephemeralPk;
            ek._memberKeyTs[realPubkey] = messageTs || 0;
        }
    },

    // Returns the member's ephemeral pk if known, otherwise their real pk.
    _getEncryptionPubkey(groupId, realPubkey) {
        const ek = this.groupEphemeralKeys.get(groupId);
        if (!ek) return realPubkey;

        // Self-copy uses our own ephemeral key so the self-addressed wrap doesn't reveal our real pubkey.
        if (realPubkey === this.pubkey && ek.self && ek.self.current) {
            return ek.self.current.pk;
        }

        if (ek.members[realPubkey]) {
            return ek.members[realPubkey];
        }
        return realPubkey;
    },

    // Includes current and previous keys across all groups.
    _getAllKnownEphemeralPubkeys() {
        const pks = new Set();
        for (const [, ek] of this.groupEphemeralKeys) {
            if (ek.self) {
                pks.add(ek.self.current.pk);
                for (const prev of ek.self.prev) {
                    pks.add(prev.pk);
                }
            }
        }
        if (typeof this.botAnonPubkeys === 'function') {
            for (const pk of this.botAnonPubkeys()) pks.add(pk);
        }
        return [...pks];
    },

    _getAllSelfEphemeralPubkeys() {
        const anon = new Set(typeof this.botAnonPubkeys === 'function' ? (this.botAnonPubkeys() || []) : []);
        return this._getAllKnownEphemeralPubkeys().filter((pk) => !anon.has(pk));
    },

    // Ordered ephemeral secret keys to try when unwrapping (p-tag match first).
    _ephemeralCandidateSks(event) {
        const out = [], seen = new Set();
        const pTag = (event.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
        if (pTag) { const sk = this._lookupEphemeralSk(pTag[1]); if (sk) { out.push(sk); seen.add(pTag[1]); } }
        for (const [, ek] of this.groupEphemeralKeys) {
            if (!ek.self) continue;
            for (const key of [ek.self.current, ...ek.self.prev]) {
                if (seen.has(key.pk)) continue;
                seen.add(key.pk);
                out.push(key.sk);
            }
        }
        return out;
    },

    _lookupEphemeralSk(ephemeralPk) {
        if (!this._ephPkCache) this._rebuildEphPkCache();
        const key = this._ephPkCache.get(ephemeralPk);
        return key || null;
    },

    _rebuildEphPkCache() {
        this._ephPkCache = new Map();
        for (const [, ek] of this.groupEphemeralKeys) {
            if (!ek.self) continue;
            this._ephPkCache.set(ek.self.current.pk, ek.self.current.sk);
            for (const prev of ek.self.prev) {
                this._ephPkCache.set(prev.pk, prev.sk);
            }
        }
    },

    _invalidateEphPkCache() {
        this._ephPkCache = null;
    },

    // Only counters and member pubkeys are stored; secret keys are derived on demand.
    _serializeEphemeralKeys(ek) {
        const entry = { members: ek.members };
        if (ek._memberKeyTs) entry.memberKeyTs = ek._memberKeyTs;
        if (ek.self) {
            entry.self = {
                current: { sk: this._skToHex(ek.self.current.sk), pk: ek.self.current.pk },
                prev: ek.self.prev.map(k => ({ sk: this._skToHex(k.sk), pk: k.pk }))
            };
        }
        if (ek.answered && Object.keys(ek.answered).length) {
            const answered = {};
            for (const k of Object.keys(ek.answered).sort()) answered[k] = ek.answered[k];
            entry.answered = answered;
        }
        return entry;
    },

    _deserializeEphemeralEntry(entry) {
        const ek = { members: entry.members || {} };
        if (entry.memberKeyTs) ek._memberKeyTs = entry.memberKeyTs;
        if (entry.answered && typeof entry.answered === 'object') ek.answered = this._ctrlMergeAnswered({}, entry.answered);
        if (entry.self) {
            ek.self = {
                current: { sk: this._hexToSk(entry.self.current.sk), pk: entry.self.current.pk },
                prev: (entry.self.prev || []).map(k => ({ sk: this._hexToSk(k.sk), pk: k.pk }))
            };
        } else {
            ek.self = null;
        }
        return ek;
    },

    // Both devices accumulate all keys so either can decrypt messages sent to any device's ephemeral key.
    _mergeEphemeralKeys(groupId, syncedEntry, opts) {
        if (typeof this._noteD1Self === 'function') this._noteD1Self(groupId, syncedEntry);
        const synced = this._deserializeEphemeralEntry(syncedEntry);
        const local = this.groupEphemeralKeys.get(groupId);

        if (!local) {
            this.groupEphemeralKeys.set(groupId, synced);
            this._invalidateEphPkCache();
            if (typeof this._gnSeen === 'function') this._gnSeen(groupId);
            return;
        }

        if (synced.answered) local.answered = this._ctrlMergeAnswered(local.answered, synced.answered);

        // Keep whichever device saw the more recent message from each member.
        if (!local._memberKeyTs) local._memberKeyTs = {};
        const syncedTs = synced._memberKeyTs || {};
        if (synced.members) {
            for (const [realPk, ephPk] of Object.entries(synced.members)) {
                const localTs = local._memberKeyTs[realPk] || 0;
                const remoteTs = syncedTs[realPk] || 0;
                if (!local.members[realPk] || remoteTs > localTs) {
                    local.members[realPk] = ephPk;
                    local._memberKeyTs[realPk] = remoteTs;
                }
            }
            if (typeof this._gnSeen === 'function') this._gnSeen(groupId);
        }

        if (synced.self) {
            if (!local.self) {
                local.self = synced.self;
            } else {
                const nowS = Math.floor(Date.now() / 1000);
                let minted = this._answerMinted && this._answerMinted.get(groupId);
                if (!this._answerMintedAt) this._answerMintedAt = new Map();
                let meta = this._answerMintedAt.get(groupId);
                if (minted && !meta) { meta = { at: nowS, repaired: false }; this._answerMintedAt.set(groupId, meta); }
                if (minted && !window.NymGroupInvites.settleOpen(meta, nowS)) {
                    this._answerMinted.delete(groupId);
                    this._answerMintedAt.delete(groupId);
                    minted = null;
                }
                const settle = !!(opts && opts.settle) || (!!minted && minted === local.self.current.pk);
                const byPk = new Map();
                for (const k of [local.self.current, ...local.self.prev, synced.self.current, ...synced.self.prev]) {
                    if (k && k.pk && !byPk.has(k.pk)) byPk.set(k.pk, k);
                }
                const view = (s) => ({ current: s.current.pk, prev: s.prev.map((k) => k.pk) });
                const merged = window.NymGroupInvites.settleSelf(view(local.self), view(synced.self), settle, this.EPHEMERAL_PREV_KEYS_MAX);
                local.self.current = byPk.get(merged.current);
                local.self.prev = merged.prev.map((pk) => byPk.get(pk));
                if (settle && minted) {
                    this._answerMinted.set(groupId, local.self.current.pk);
                    if (window.NymGroupInvites.settleDue(meta, view(synced.self), minted, local.self.current.pk, nowS)) {
                        meta.repaired = true;
                        this._repairMintedRowSoon(groupId);
                    }
                }
            }
        }

        this._invalidateEphPkCache();
    },

    // AES-GCM-encrypted under the vault key when enabled; nothing is written while locked, never plaintext over ciphertext.
    _saveEphemeralKeys() {
        if (!this.pubkey) return;
        try {
            const data = {};
            const GI = window.NymGroupInvites;
            const nowS = Math.floor(Date.now() / 1000);
            for (const [groupId, ek] of this.groupEphemeralKeys) {
                data[groupId] = this._serializeEphemeralKeys(ek);
                const keep = GI && this._answerMinted && this._answerMintedAt && this._answerMinted.has(groupId)
                    ? GI.settleKeep(Object.assign({ pk: this._answerMinted.get(groupId) }, this._answerMintedAt.get(groupId)), nowS) : null;
                if (keep) data[groupId].settle = keep;
            }
            const storageKey = `nym_ephemeral_keys_${this.pubkey}`;
            const json = JSON.stringify(data);
            if (typeof this.vaultEnabled === 'function' && this.vaultEnabled()) {
                if (!this._vaultKey) return;
                // Async encrypt: only the latest snapshot wins if writes overlap.
                const seq = (this._ephKeysSaveSeq = (this._ephKeysSaveSeq || 0) + 1);
                this._vaultEncrypt(json).then(blob => {
                    if (seq !== this._ephKeysSaveSeq) return;
                    try { localStorage.setItem(storageKey, blob); } catch (_) { }
                }).catch(() => { });
            } else {
                localStorage.setItem(storageKey, json);
            }
        } catch (_) { }
    },

    async _loadEphemeralKeys() {
        if (!this.pubkey) return;
        try {
            let raw = localStorage.getItem(`nym_ephemeral_keys_${this.pubkey}`);
            if (!raw) return;
            let migrateToEncrypted = false;
            if (String(raw).startsWith('enc:v1:')) {
                if (!(typeof this.vaultEnabled === 'function' && this.vaultEnabled() && this._vaultKey)) return;
                try { raw = await this._vaultDecrypt(raw); } catch (_) { return; }
            } else if (typeof this.vaultEnabled === 'function' && this.vaultEnabled() && this._vaultKey) {
                // A plaintext blob while the vault is on is re-saved encrypted after loading.
                migrateToEncrypted = true;
            }
            const data = JSON.parse(raw);
            const cap = this.EPHEMERAL_PREV_KEYS_MAX || 30;
            let trimmed = false;
            const GI = window.NymGroupInvites;
            const nowS = Math.floor(Date.now() / 1000);
            for (const [groupId, entry] of Object.entries(data)) {
                const keep = GI && entry ? GI.settleKeep(entry.settle, nowS) : null;
                if (keep && !(this._answerMinted && this._answerMinted.has(groupId))) {
                    if (!this._answerMinted) this._answerMinted = new Map();
                    if (!this._answerMintedAt) this._answerMintedAt = new Map();
                    this._answerMinted.set(groupId, keep.pk);
                    this._answerMintedAt.set(groupId, { at: keep.at, repaired: keep.repaired });
                }
                if (entry) delete entry.settle;
                // Load is async, so merge if settings sync already populated this group.
                if (this.groupEphemeralKeys.has(groupId)) {
                    this._mergeEphemeralKeys(groupId, entry);
                    continue;
                }
                const ek = this._deserializeEphemeralEntry(entry);
                if (ek.self && Array.isArray(ek.self.prev) && ek.self.prev.length > cap) {
                    ek.self.prev = ek.self.prev.slice(0, cap);
                    trimmed = true;
                }
                this.groupEphemeralKeys.set(groupId, ek);
            }
            this._invalidateEphPkCache();
            if (trimmed || migrateToEncrypted) this._saveEphemeralKeys();
        } catch (_) { }
    },

    getGroupConversationKey(groupId) {
        return `group-${groupId}`;
    },

    _saveGroupConversations() {
        if (!this.pubkey) return;
        if (typeof this._shareSheetGroupChanged === 'function') this._shareSheetGroupChanged();
        try {
            const data = {};
            for (const [groupId, group] of this.groupConversations) {
                // Snapshot member profiles so nicknames and avatars restore without waiting for relays.
                const memberProfiles = {};
                if (group.members) {
                    for (const pk of group.members) {
                        const user = this.users.get(pk);
                        const picture = window.NymGroupTools.guardPicture(this.userAvatars?.get(pk));
                        if (user || picture) {
                            memberProfiles[pk] = {};
                            if (user?.nym) memberProfiles[pk].name = user.nym;
                            if (picture) memberProfiles[pk].picture = picture;
                        }
                    }
                }
                data[groupId] = {
                    name: group.name,
                    members: group.members,
                    memberProfiles,
                    lastMessageTime: group.lastMessageTime,
                    createdBy: group.createdBy,
                    admins: Array.isArray(group.admins) ? group.admins : [],
                    genesisOwner: group.genesisOwner || null,
                    genesisNonce: group.genesisNonce || null,
                    mods: Array.isArray(group.mods) ? group.mods : [],
                    banned: Array.isArray(group.banned) ? group.banned : [],
                    banner: group.banner || null,
                    avatar: group.avatar || null,
                    description: group.description || null,
                    allowMemberInvites: group.allowMemberInvites !== false,
                    inviteEnabled: group.inviteEnabled === true,
                    inviteEpoch: group.inviteEpoch || 0,
                    metaUpdatedAt: group.metaUpdatedAt || 0,
                    metaUpdatedBy: group.metaUpdatedBy || null,
                    metaBy: this._cleanGroupMetaBy(group.metaBy),
                    metaAdmins: this._groupMetaAdminList(group),
                    lastModTs: group.lastModTs || 0,
                    lastModEventId: group.lastModEventId || null,
                    modTsByTarget: group.modTsByTarget || {},
                    modSeenIds: Array.isArray(group.modSeenIds) ? group.modSeenIds.slice(-100) : [],
                    modDeletedIds: Array.isArray(group.modDeletedIds) ? group.modDeletedIds.slice(-500) : [],
                    shareHistory: group.shareHistory === true,
                    historyReceived: group.historyReceived === true,
                    modLog: Array.isArray(group.modLog) ? group.modLog.slice(-50) : [],
                    memberAt: this._gcMemberAtSnapshot(group),
                    memberClaimAt: this._gcClaimSnapshot(group),
                    memberRemovedAt: this._gcRemovedSnapshot(group),
                    joinedVia: group.joinedVia || null,
                    ...(group.invited && Object.keys(group.invited).length ? { invited: { ...group.invited } } : {}),
                    ...(typeof this._gtGroupSnapshot === 'function' ? this._gtGroupSnapshot(group) : {}),
                };
            }
            localStorage.setItem(`nym_groups_${this.pubkey}`, JSON.stringify(data));
        } catch (_) { }
    },

    _gcMax() {
        return this.MAX_GROUP_MEMBERS || 100;
    },

    _gcSec(v) {
        const n = Math.floor(Number(v));
        return Number.isFinite(n) && n > 0 ? n : 0;
    },

    _gcMemberAtSnapshot(group) {
        const out = {};
        const at = (group && group.memberAt) || {};
        for (const pk of (group && group.members) || []) if (at[pk] !== undefined) out[pk] = at[pk];
        return out;
    },

    _gcClaimSnapshot(group) {
        const out = {};
        const at = (group && group.memberClaimAt) || {};
        for (const pk of (group && group.members) || []) {
            const t = this._gcSec(at[pk]);
            if (t) out[pk] = t;
        }
        return out;
    },

    _gcAdoptClaims(group, map) {
        if (!group) return;
        const src = (map && typeof map === 'object') ? map : {};
        const out = {};
        for (const pk of Array.isArray(group.members) ? group.members : []) {
            const t = this._gcSec(src[pk]);
            if (t) out[pk] = t;
        }
        group.memberClaimAt = out;
    },

    _gcKeepClaims(group, added) {
        const prev = (group.memberClaimAt && typeof group.memberClaimAt === 'object') ? group.memberClaimAt : {};
        const out = {};
        for (const pk of Array.isArray(group.members) ? group.members : []) if (prev[pk] !== undefined) out[pk] = prev[pk];
        group.memberClaimAt = Object.assign(out, added || {});
    },

    _gcClaimOf(group, pk) {
        const at = this._gcSec(group && group.memberAt && group.memberAt[pk]);
        const claim = this._gcSec(group && group.memberClaimAt && group.memberClaimAt[pk]);
        return claim && at ? Math.min(claim, at) : (claim || at);
    },

    _gcRemovedSnapshot(group) {
        const rm = (group && group.memberRemovedAt) || {};
        const entries = Object.entries(rm).filter(([, t]) => typeof t === 'number' && t > 0).sort((a, b) => b[1] - a[1]).slice(0, 200);
        return Object.fromEntries(entries);
    },

    _gcNoteRemoved(group, pubkey, ts) {
        if (!group || !pubkey) return;
        if (!group.memberRemovedAt || typeof group.memberRemovedAt !== 'object') group.memberRemovedAt = {};
        const t = this._gcSec(ts) || Math.floor(Date.now() / 1000);
        if (t > (group.memberRemovedAt[pubkey] || 0)) group.memberRemovedAt[pubkey] = t;
        if (group.memberAt) delete group.memberAt[pubkey];
        if (group.memberClaimAt) delete group.memberClaimAt[pubkey];
    },

    _gcCapApply(group, candidates, who) {
        if (!group.memberAt || typeof group.memberAt !== 'object') group.memberAt = {};
        const banned = new Set(Array.isArray(group.banned) ? group.banned : []);
        const res = window.NymGroupTools.groupBootstrap({
            candidates: (candidates || []).filter(pk => !banned.has(pk)),
            self: this.pubkey,
            owner: (who && who.owner) || null,
            sender: (who && who.sender) || null,
            max: this._gcMax()
        });
        group.members = res.members;
        const keep = new Set(res.members);
        for (const pk of Object.keys(group.memberAt)) if (!keep.has(pk)) delete group.memberAt[pk];
        if (group.memberClaimAt) for (const pk of Object.keys(group.memberClaimAt)) if (!keep.has(pk)) delete group.memberClaimAt[pk];
        return res.refused;
    },

    _gcMerge(group, additions, at, opts = {}) {
        const res = window.NymGroupTools.groupAdmit({
            members: Array.isArray(group.members) ? group.members : [],
            memberAt: (group.memberAt && typeof group.memberAt === 'object') ? group.memberAt : {},
            removedAt: group.memberRemovedAt || {},
            banned: Array.isArray(group.banned) ? group.banned : [],
            candidates: additions || [],
            claimAt: this._gcSec(at),
            now: Math.floor(Date.now() / 1000),
            max: this._gcMax(),
            force: !!opts.force
        });
        group.members = res.members;
        group.memberAt = res.memberAt;
        this._gcKeepClaims(group, res.memberClaimAt);
        return [];
    },

    _gcMergeSynced(groupId, incoming) {
        const g = this.groupConversations.get(groupId);
        if (!g || !incoming) return [];
        const inAt = (incoming.memberAt && typeof incoming.memberAt === 'object') ? incoming.memberAt : {};
        const inRm = (incoming.memberRemovedAt && typeof incoming.memberRemovedAt === 'object') ? incoming.memberRemovedAt : {};
        const inClaim = (incoming.memberClaimAt && typeof incoming.memberClaimAt === 'object') ? incoming.memberClaimAt : {};
        if (!g.memberAt || typeof g.memberAt !== 'object') g.memberAt = {};
        if (!g.memberClaimAt || typeof g.memberClaimAt !== 'object') g.memberClaimAt = {};
        if (!g.memberRemovedAt || typeof g.memberRemovedAt !== 'object') g.memberRemovedAt = {};
        for (const [pk, v] of Object.entries(inRm)) {
            const t = this._gcSec(v);
            if (t > (g.memberRemovedAt[pk] || 0)) g.memberRemovedAt[pk] = t;
        }
        g.members = (g.members || []).filter(pk => pk === this.pubkey || !((g.memberRemovedAt[pk] || 0) > this._gcClaimOf(g, pk)));
        for (const pk of Object.keys(g.memberAt)) if (!g.members.includes(pk)) delete g.memberAt[pk];
        for (const pk of Object.keys(g.memberClaimAt)) if (!g.members.includes(pk)) delete g.memberClaimAt[pk];
        const nowSec = Math.floor(Date.now() / 1000);
        const banned = new Set(Array.isArray(g.banned) ? g.banned : []);
        for (const pk of Array.isArray(incoming.members) ? incoming.members : []) {
            if (!pk || typeof pk !== 'string') continue;
            const known = inAt[pk] !== undefined;
            const t = this._gcSec(inAt[pk]);
            const tc = this._gcSec(inClaim[pk]);
            if (g.members.includes(pk)) {
                if (known && g.memberAt[pk] !== undefined && t < g.memberAt[pk]) g.memberAt[pk] = t;
                if (tc && !(this._gcSec(g.memberClaimAt[pk]) && this._gcSec(g.memberClaimAt[pk]) <= tc)) g.memberClaimAt[pk] = tc;
                continue;
            }
            if (banned.has(pk)) continue;
            const order = tc && t ? Math.min(tc, t) : (tc || t);
            if (g.memberRemovedAt[pk] !== undefined && g.memberRemovedAt[pk] > order) continue;
            if (g.members.length >= this._gcMax()) continue;
            g.members.push(pk);
            g.memberAt[pk] = known ? t : nowSec;
            if (tc) g.memberClaimAt[pk] = tc;
        }
        if (typeof this._gnAdopt === 'function' && this._gnAdopt(g, incoming)) this._gnSeen(groupId);
        return [];
    },

    _gcGuardFields(g) {
        if (!g) return;
        const T = window.NymGroupTools;
        if (typeof g.name === 'string') g.name = T.guardName(g.name) || '';
        if (g.avatar) g.avatar = T.guardUrl(g.avatar) || null;
        if (g.banner) g.banner = T.guardUrl(g.banner) || null;
        if (g.description) g.description = T.guardDescription(g.description) || null;
        g.banned = T.guardBanned(g.banned);
        const roles = T.guardRoles(g.createdBy || null, Array.isArray(g.members) ? g.members : [], g.admins, g.mods);
        g.admins = roles.admins;
        g.mods = roles.mods;
    },

    async _gcSendFullDecline(groupId, joinerPubkey, name) {
        if (!this._canSendGiftWraps()) return;
        const tags = [
            ['p', joinerPubkey],
            ['g', groupId],
            ['subject', String(name || 'Group').slice(0, 80)],
            ['type', 'group-join-declined'],
            ['reason', 'full'],
            ['x', this._generateSharedEventId()]
        ];
        const rumor = { kind: 14, created_at: Math.floor(Date.now() / 1000), tags, content: 'group is full', pubkey: this.pubkey };
        await this._sendGiftWrapsAsync([joinerPubkey], rumor, null);
    },

    async _gcRefuseFullJoin(groupId, joinerPubkey) {
        const group = this.groupConversations.get(groupId);
        const name = (group && group.name) || 'Group';
        this.displaySystemMessage(this._gx("{group} is full, so {nym} couldn't join.", { group: group ? (typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group')) : name, nym: this.getNymFromPubkey(joinerPubkey) }), 'system', { people: [joinerPubkey] });
        await this._gcSendFullDecline(groupId, joinerPubkey, name);
    },

    _gcIsFull(groupId) {
        const g = this.groupConversations.get(groupId);
        return !!g && (g.members || []).length >= this._gcMax();
    },

    _isGroupOwner(groupId, pubkey) {
        const g = this.groupConversations.get(groupId);
        return !!(g && g.createdBy && g.createdBy === pubkey);
    },
    _isGroupAdmin(groupId, pubkey) {
        const g = this.groupConversations.get(groupId);
        return !!(g && Array.isArray(g.admins) && g.admins.includes(pubkey));
    },
    _isGroupMod(groupId, pubkey) {
        const g = this.groupConversations.get(groupId);
        return !!(g && Array.isArray(g.mods) && g.mods.includes(pubkey));
    },
    _canAdminister(groupId, pubkey) {
        return this._isGroupOwner(groupId, pubkey) || this._isGroupAdmin(groupId, pubkey);
    },
    _canModerate(groupId, pubkey) {
        return this._canAdminister(groupId, pubkey) || this._isGroupMod(groupId, pubkey);
    },
    _isGroupBareShell(group) {
        return !!group && !group.createdBy
            && (!Array.isArray(group.members) || group.members.filter(pk => pk !== this.pubkey).length === 0);
    },
    _isGroupPlaceholder(group) {
        if (!this._isGroupBareShell(group)) return false;
        if ((Array.isArray(group.admins) && group.admins.length) || (Array.isArray(group.mods) && group.mods.length)) return false;
        const rm = (group.memberRemovedAt && typeof group.memberRemovedAt === 'object') ? group.memberRemovedAt : {};
        return !Object.keys(rm).some(pk => pk !== this.pubkey);
    },
    _isGroupRosterMember(groupId, pubkey) {
        const g = this.groupConversations.get(groupId);
        if (!g || !pubkey) return false;
        return g.createdBy === pubkey || (Array.isArray(g.members) && g.members.includes(pubkey));
    },
    _groupSenderAdmitted(groupId, pubkey, msgType) {
        const g = this.groupConversations.get(groupId);
        if (!g) return true;
        if (this._isGroupBareShell(g)) return true;
        if (this._isGroupRosterMember(groupId, pubkey)) return true;
        return msgType === 'group-join-request';
    },
    _roleRank(groupId, pubkey) {
        if (this._isGroupOwner(groupId, pubkey)) return 0;
        if (this._isGroupAdmin(groupId, pubkey)) return 1;
        if (this._isGroupMod(groupId, pubkey)) return 2;
        return 3;
    },
    _outranks(groupId, actorPubkey, targetPubkey) {
        return this._roleRank(groupId, actorPubkey) < this._roleRank(groupId, targetPubkey);
    },

    _rosterHash(groupId, members) {
        const NT = window.NostrTools;
        const enc = new TextEncoder();
        const sorted = [...new Set(members || [])].sort();
        const h = NT._sha256(enc.encode(`nym-roster-v1:${groupId}:${sorted.join(',')}`));
        return Array.from(h.slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    _groupRosterHash(groupId) {
        const g = this.groupConversations.get(groupId);
        return g ? this._rosterHash(groupId, g.members) : null;
    },

    _groupGenesisId(genesisOwner, nonceHex) {
        const NT = window.NostrTools;
        const enc = new TextEncoder();
        const h = NT._sha256(enc.encode(`nym-group-v1:${genesisOwner}:${nonceHex}`));
        return Array.from(h).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    _verifyGroupGenesis(groupId, genesisOwner, nonceHex) {
        if (!genesisOwner || !nonceHex) return null;
        if (!/^[0-9a-f]{64}$/.test(genesisOwner) || !/^[0-9a-f]{64}$/.test(nonceHex)) return null;
        try { return this._groupGenesisId(genesisOwner, nonceHex) === groupId; }
        catch (_) { return null; }
    },

    _roleEventAuthorized(groupId, spec, senderPubkey, targetPubkey) {
        if (spec.ownerOnly) return this._isGroupOwner(groupId, senderPubkey);
        if (!this._canAdminister(groupId, senderPubkey)) return false;
        if (this._isGroupOwner(groupId, targetPubkey)) return false;
        if (spec.grant && this._isGroupAdmin(groupId, targetPubkey)) return false;
        return this._isGroupOwner(groupId, senderPubkey)
            || this._outranks(groupId, senderPubkey, targetPubkey)
            || this._isGroupMod(groupId, targetPubkey);
    },

    async _applyGroupRoleEvent(type, rumor, groupId, senderPubkey, isOwn, ctx) {
        const spec = GROUP_ROLE_EVENTS[type];
        const tag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === spec.tag && t[1]);
        if (!tag) return;
        const targetPubkey = window.NymGroupTools.guardPk(tag[1]);
        if (!targetPubkey) return;
        const grp = this.groupConversations.get(groupId);
        if (!grp) return;
        if (spec.grant && !(Array.isArray(grp.members) && grp.members.includes(targetPubkey))) return;
        if (!this._roleEventAuthorized(groupId, spec, senderPubkey, targetPubkey)) return;
        if (this._isStaleModEvent(grp, rumor, targetPubkey)) return;
        this._recordModEvent(grp, rumor, targetPubkey);

        if (!Array.isArray(grp[spec.list])) grp[spec.list] = [];
        if (spec.grant) {
            if (!grp[spec.list].includes(targetPubkey)) grp[spec.list].push(targetPubkey);
            if (spec.list === 'admins' && Array.isArray(grp.mods)) {
                grp.mods = grp.mods.filter(pk => pk !== targetPubkey);
            }
        } else {
            grp[spec.list] = grp[spec.list].filter(pk => pk !== targetPubkey);
        }
        this._appendModLog(grp, { type: spec.log, actor: senderPubkey, target: targetPubkey });
        this.groupConversations.set(groupId, grp);
        this._saveGroupConversations();
        this._debouncedNostrSettingsSave();
        this.updateGroupConversationUI(groupId);
        if (isOwn) return;

        await this._fetchShownProfile(targetPubkey, senderPubkey);
        await this._fetchShownProfile(senderPubkey);
        const targetName = this.getNymFromPubkey(targetPubkey);
        const actorName = this.getNymFromPubkey(senderPubkey);
        if (this.inPMMode && this.currentGroup === groupId) {
            this.displaySystemMessage(this._groupRoleFeedLine(spec, targetName, actorName), 'system', { feed: true, people: [targetPubkey, senderPubkey] });
            this.openGroup(groupId);
        }
        if (targetPubkey !== this.pubkey) return;
        const tsSec = Math.floor(rumor.created_at) || Math.floor(Date.now() / 1000);
        const shownName = grp && grp.name ? grp : { name: this._actorMask(senderPubkey) ? '' : ctx.groupName };
        const title = `${spec.title} ${typeof this._groupLabel === 'function' ? this._groupLabel(shownName) : shownName.name}`;
        const actorMask = this._actorMask(senderPubkey);
        const body = `${actorMask || actorName} ${spec.body}`;
        const info = { type: 'group', groupId, id: ctx.groupConvKey, pubkey: senderPubkey, eventId: ctx.eventId };
        this._selfNotice(title, body, info, tsSec, actorMask);
    },

    _actorMask(pubkey) {
        if (!pubkey || pubkey === this.pubkey) return '';
        return typeof this._personMask === 'function' ? this._personMask(pubkey) : '';
    },

    _selfNotice(title, body, info, tsSec, masked) {
        const ts = (Number(tsSec) || Math.floor(Date.now() / 1000)) * 1000;
        const actor = info && info.pubkey;
        const stranger = !!actor && !!this.notifyFriendsOnly && !(typeof this.isFriend === 'function' && this.isFriend(actor));
        if (masked || stranger) {
            const quiet = Object.assign({}, info || {}, { noBanner: true });
            delete quiet.pubkey;
            this._addNotificationToHistory(title, body, quiet, ts);
            return;
        }
        if ((Math.floor(Date.now() / 1000) - Math.floor(ts / 1000)) > 10) {
            this._addNotificationToHistory(title, body, info, ts);
        } else {
            this.showNotification(title, body, info, ts);
        }
    },
    // Groups created before this setting existed default to allowing member invites.
    _canAddMembers(groupId, pubkey) {
        const g = this.groupConversations.get(groupId);
        if (!g) return false;
        if (this._canModerate(groupId, pubkey)) return true;
        return g.allowMemberInvites !== false;
    },

    _b64uEncode(str) {
        const bytes = new TextEncoder().encode(str);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    _b64uDecode(token) {
        let b64 = token.replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    },

    _groupInvitePayload(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return null;
        if (!group.inviteEnabled) return null;
        if (!this._canAddMembers(groupId, this.pubkey)) return null;
        const payload = { v: 1, g: groupId, n: (group.name || 'Group').slice(0, 80), a: this.pubkey, e: group.inviteEpoch || 0 };
        const cachedSummary = this._gtSummaries && this._gtSummaries.get(groupId);
        if (cachedSummary && cachedSummary.s) payload.s = cachedSummary.s;
        return payload;
    },

    buildGroupInviteLink(groupId) {
        const payload = this._groupInvitePayload(groupId);
        if (!payload) return null;
        const token = window.NymGroupTools ? window.NymGroupTools.encodeInvite(payload) : this._b64uEncode(JSON.stringify(payload));
        const base = window.location.origin + window.location.pathname;
        return `${base}#gjoin=${token}`;
    },

    parseGroupInviteInput(str) {
        if (!str) return null;
        let token = String(str).trim();
        const m = token.match(/[#&?]gjoin=([A-Za-z0-9_-]+)/);
        if (m) token = m[1];
        else if (/^gjoin=/.test(token)) token = token.slice(6);
        if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
        try {
            const obj = JSON.parse(this._b64uDecode(token));
            if (!obj || obj.v !== 1) return null;
            // Group ids are 64-hex for new groups, uppercase UUIDs for legacy ones.
            if (!/^([0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(obj.g || '')) return null;
            if (!/^[0-9a-f]{64}$/i.test(obj.a || '')) return null;
            obj.e = parseInt(obj.e, 10) || 0;
            return obj;
        } catch { return null; }
    },

    async groupCtxCopyInviteLink() {
        const groupId = this._groupCtxGroupId;
        if (!groupId) return;
        if (this._gcIsFull(groupId)) return;
        if (typeof this._gtEnsureSummary === 'function' && this.connected) await this._gtEnsureSummary(groupId);
        const link = this.buildGroupInviteLink(groupId);
        if (!link) {
            this.displaySystemMessage('Invite links are disabled for this group.');
            return;
        }
        try {
            await navigator.clipboard.writeText(link);
            this.displaySystemMessage('Copied group invite link to clipboard');
        } catch {
            this.displaySystemMessage('Failed to copy invite link');
        }
    },

    _clearPendingInvite() {
        try { localStorage.removeItem('nym_pending_group_invite'); } catch (e) { }
    },

    async requestJoinGroupViaInvite(payload) {
        if (!payload) return;
        const groupId = payload.g;
        const approver = payload.a;
        if (this.groupConversations.has(groupId)) {
            this._clearPendingInvite();
            this.openGroup(groupId);
            return;
        }
        if (approver === this.pubkey) {
            this._clearPendingInvite();
            this.displaySystemMessage('That is your own invite link.');
            return;
        }
        const name = this.sanitizeGroupName(payload.n || '') || 'this group';
        if (!this._canSendGiftWraps()) {
            this.displaySystemMessage(this.uiText(`Pick a nym or log in to join "{name}", then you'll be added.`, { name }));
            const setupModal = document.getElementById('setupModal');
            if (setupModal && !setupModal.classList.contains('active')) setupModal.classList.add('active');
            if (typeof window.updateSetupInviteBanner === 'function') window.updateSetupInviteBanner();
            return;
        }
        const ok = typeof this.gtInvitePreview === 'function'
            ? await this.gtInvitePreview(payload)
            : await window.showAppConfirm(`Join "${name}"? A join request will be sent to a group member.`, { title: 'Join Group', okLabel: 'Join' });
        if (!ok) { this._clearPendingInvite(); return; }
        this._clearPendingInvite();

        if (!this._pendingInviteJoins) this._pendingInviteJoins = new Set();
        this._pendingInviteJoins.add(groupId);
        const pendingJoin = typeof this._gtRememberPendingJoin === 'function' ? this._gtRememberPendingJoin(payload) : null;

        const now = Math.floor(Date.now() / 1000);
        const tags = [
            ['p', approver],
            ['g', groupId],
            ['subject', (payload.n || 'Group').slice(0, 80)],
            ['type', 'group-join-request'],
            ['invite_epoch', String(payload.e || 0)],
            ['x', this._generateSharedEventId()]
        ];
        const rumor = { kind: 14, created_at: now, tags, content: 'requested to join via invite link', pubkey: this.pubkey };
        await this._sendGiftWrapsAsync([approver], rumor, null);
        if (pendingJoin && pendingJoin.approval) {
            this.displaySystemMessage(this._gx('Join request sent for "{name}". Waiting for approval from an admin.', { name }));
        } else {
            this.displaySystemMessage(this.uiText(`Join request sent for "{name}". You'll be added once a member is online.`, { name }));
        }
    },

    async handleGroupInviteFromUrl(token) {
        const payload = window.NymGroupTools ? window.NymGroupTools.parseInviteInput(token) : this.parseGroupInviteInput(token);
        if (!payload) {
            this._clearPendingInvite();
            this.displaySystemMessage('Invalid or expired invite link.');
            return;
        }
        await this.requestJoinGroupViaInvite(payload);
    },

    // Auto-admit only when invite links are enabled, the epoch matches, and the joiner is eligible.
    _joinAdmitRank(groupId, joinerPubkey) {
        const group = this.groupConversations.get(groupId);
        if (!group) return -1;
        const candidates = group.members.filter(pk => this._canAddMembers(groupId, pk));
        if (!candidates.includes(this.pubkey)) return -1;
        const NT = window.NostrTools;
        const enc = new TextEncoder();
        const score = (pk) => {
            const h = NT._sha256(enc.encode(`${groupId}:${joinerPubkey}:${pk}`));
            return Array.from(h.slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join('');
        };
        const ordered = candidates
            .map(pk => ({ pk, s: score(pk) }))
            .sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : (a.pk < b.pk ? -1 : 1)))
            .map(e => e.pk);
        return ordered.indexOf(this.pubkey);
    },

    async _maybeRepairRoster(groupId, advertisedHash, senderPubkey) {
        if (!advertisedHash || !this._canSendGiftWraps()) return;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (this._rosterHash(groupId, group.members) === advertisedHash) return;
        const bareShell = this._isGroupPlaceholder(group);
        if (!bareShell && !group.members.includes(senderPubkey)) return;
        if (bareShell && typeof this._gtPendingJoins === 'function' && this._gtPendingJoins()[groupId]
            && !(typeof this._gtPendingJoinFrom === 'function' && this._gtPendingJoinFrom(groupId, senderPubkey))) return;
        if (!this._rosterRepairTs) this._rosterRepairTs = new Map();
        const nowMs = Date.now();
        if ((this._rosterRepairTs.get(groupId) || 0) > nowMs - this.GROUP_ROSTER_REPAIR_COOLDOWN_MS) return;
        this._rosterRepairTs.set(groupId, nowMs);
        if (!this._rosterAsked) this._rosterAsked = new Map();
        this._rosterAsked.set(groupId, { to: senderPubkey, atMs: nowMs });
        const tags = [
            ['p', senderPubkey],
            ['g', groupId],
            ['subject', group.name],
            ['type', 'group-roster-req'],
            ['x', this._generateSharedEventId()]
        ];
        const rumor = { kind: 14, created_at: Math.floor(nowMs / 1000), tags, content: '', pubkey: this.pubkey };
        await this._sendGiftWrapsAsync([senderPubkey], rumor, null, groupId);
    },

    async _replyGroupRoster(groupId, requesterPubkey) {
        const group = this.groupConversations.get(groupId);
        if (!group || !this._canSendGiftWraps()) return;
        if (this.blockedUsers && this.blockedUsers.has(requesterPubkey)) return;
        if (!this._canModerate(groupId, this.pubkey)) return;
        if (!group.members.includes(requesterPubkey)) return;
        if (!this._rosterReplyTs) this._rosterReplyTs = new Map();
        const rlKey = `${groupId}:${requesterPubkey}`;
        const nowMs = Date.now();
        if ((this._rosterReplyTs.get(rlKey) || 0) > nowMs - this.GROUP_ROSTER_REPAIR_COOLDOWN_MS) return;
        this._rosterReplyTs.set(rlKey, nowMs);
        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-roster']);
        if (group.createdBy) tags.push(['owner', group.createdBy]);
        if (Array.isArray(group.admins)) for (const pk of group.admins) tags.push(['admin', pk]);
        if (Array.isArray(group.mods)) for (const pk of group.mods) tags.push(['mod', pk]);
        if (Array.isArray(group.banned)) for (const pk of group.banned) tags.push(['ban', pk]);
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = { kind: 14, created_at: Math.floor(nowMs / 1000), tags, content: '', pubkey: this.pubkey };
        await this._sendGiftWrapsAsync([requesterPubkey], rumor, null, groupId);
    },

    _applyGroupRoster(rumor, groupId, senderPubkey) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const wasBare = this._isGroupBareShell(group);
        const nowSec = Math.floor(Date.now() / 1000);
        const rosterAt = Math.min(Math.floor(rumor.created_at || 0), nowSec);
        const res = window.NymGroupTools.rosterApply({
            group: {
                owner: group.createdBy || null,
                members: Array.isArray(group.members) ? group.members : [],
                memberAt: group.memberAt || {},
                admins: Array.isArray(group.admins) ? group.admins : [],
                mods: Array.isArray(group.mods) ? group.mods : [],
                banned: Array.isArray(group.banned) ? group.banned : [],
                removedAt: group.memberRemovedAt || {}
            },
            self: this.pubkey,
            sender: senderPubkey,
            tags: rumor.tags || [],
            claimAt: rosterAt,
            now: nowSec,
            max: this._gcMax()
        });
        if (!res.applied) return;
        group.members = res.members;
        group.memberAt = res.memberAt;
        this._gcKeepClaims(group, res.memberClaimAt);
        for (const pk of res.removed || []) this._gcNoteRemoved(group, pk, rosterAt);
        group.banned = res.banned;
        group.admins = res.admins;
        group.mods = res.mods;
        if (res.owner && !group.createdBy) group.createdBy = res.owner;
        if (wasBare && group.members.includes(this.pubkey)) {
            if (this._pendingInviteJoins) this._pendingInviteJoins.delete(groupId);
            if (typeof this._gtDropPendingJoin === 'function') this._gtDropPendingJoin(groupId);
        }
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        this._debouncedNostrSettingsSave();
        this.updateGroupConversationUI(groupId);
        if (this.inPMMode && this.currentGroup === groupId) this.openGroup(groupId);
    },

    _joinAnswerVerdict(group, reqEpoch) {
        if (!group || !group.inviteEnabled) return 'drop';
        if ((Number(reqEpoch) || 0) !== (group.inviteEpoch || 0)) return 'drop';
        return group.joinApproval === true ? 'queue' : 'admit';
    },

    async _handleGroupJoinRequest(rumor, groupId, joinerPubkey, opts) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!group.inviteEnabled) return;
        if (!this._canSendGiftWraps()) return;
        if (!this._canAddMembers(groupId, this.pubkey) && group.joinApproval !== true) return;
        const epochTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'invite_epoch');
        const reqEpoch = epochTag ? (parseInt(epochTag[1], 10) || 0) : 0;
        if (reqEpoch !== (group.inviteEpoch || 0)) return;
        if (group.members.includes(joinerPubkey)) return;
        if (Array.isArray(group.banned) && group.banned.includes(joinerPubkey)) return;
        if (group.joinApproval !== true && this.blockedUsers && this.blockedUsers.has(joinerPubkey)) return;
        if (group.joinApproval !== true && this._gcIsFull(groupId)) {
            await this._gcRefuseFullJoin(groupId, joinerPubkey);
            return;
        }
        if (group.joinApproval === true && typeof this._gtQueueJoinRequest === 'function') {
            const reqTs = Math.min(Math.floor(rumor.created_at || 0) || Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
            await this._gtQueueJoinRequest(groupId, joinerPubkey, this.pubkey, reqTs, true);
            return;
        }

        const reqTs = Math.floor(rumor.created_at || 0);
        if (!this._ctrlFresh('join', Math.floor(Date.now() / 1000), reqTs)) return;
        const xTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'x' && t[1]);
        const x = xTag ? xTag[1] : null;
        if (x && this._wasAnswered(groupId, x)) return;
        let rank = -1;
        try { rank = this._joinAdmitRank(groupId, joinerPubkey); } catch (_) { rank = 0; }
        if (rank < 0) rank = 0;
        if (rank > 0) {
            await new Promise(res => setTimeout(res, Math.min(rank, 6) * this.GROUP_ADMIT_BACKOFF_MS));
        }
        const pubkey = this.pubkey;
        await this._settleBeforeAnswer(groupId);
        if (this.pubkey !== pubkey || (x && this._wasAnswered(groupId, x))) return;
        const now = this.groupConversations.get(groupId);
        if (!now || now.members.includes(joinerPubkey)) return;
        if (this.leftGroups && this.leftGroups.has(groupId)) return;
        if (Array.isArray(now.banned) && now.banned.includes(joinerPubkey)) return;
        const verdict = this._joinAnswerVerdict(now, reqEpoch);
        if (verdict === 'drop') return;
        if (verdict === 'queue') {
            if (typeof this._gtQueueJoinRequest === 'function') {
                const queueNow = Math.floor(Date.now() / 1000);
                await this._gtQueueJoinRequest(groupId, joinerPubkey, this.pubkey, Math.min(reqTs || queueNow, queueNow), true);
            }
            return;
        }
        if (!this._canAddMembers(groupId, this.pubkey)) return;
        if (this._gcIsFull(groupId)) {
            await this._gcRefuseFullJoin(groupId, joinerPubkey);
            return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        if (x) {
            const ek = this._getGroupEphemeralKeys(groupId);
            ek.answered = this._ctrlNoteAnswered(ek.answered, x, reqTs > 0 ? reqTs : nowSec, nowSec);
        }
        const minted = !this._holdsGroupKey(groupId);
        const ok = await this.addMemberToGroup(groupId, joinerPubkey,
            { ...(opts || {}), nymMessageId: x ? this._ctrlAdmitId(groupId, joinerPubkey, x) : null });
        if (!ok || this.pubkey !== pubkey) return;
        const self = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId)?.self;
        if (minted && self && self.current) {
            this._noteMinted(groupId, self.current.pk);
            this._settleMintedKey(groupId).catch(() => { });
        } else if (x && opts && opts.replay) {
            this._syncMintedGroupKey(groupId);
        }
    },
    _appendModLog(group, entry) {
        if (!group) return;
        if (!Array.isArray(group.modLog)) group.modLog = [];
        group.modLog.push({ ...entry, ts: Math.floor(Date.now() / 1000) });
        if (group.modLog.length > 50) group.modLog = group.modLog.slice(-50);
    },

    // Uses a per-pubkey key when available, plus a global fallback for early init.
    _saveLeftGroups() {
        const json = JSON.stringify([...this.leftGroups]);
        try { localStorage.setItem('nym_left_groups', json); } catch { }
        if (this.pubkey) {
            try { localStorage.setItem(`nym_left_groups_${this.pubkey}`, json); } catch { }
        }
    },

    _loadLeftGroups() {
        if (!this.pubkey) return;
        try {
            const perUser = localStorage.getItem(`nym_left_groups_${this.pubkey}`);
            if (perUser) {
                const arr = JSON.parse(perUser);
                for (const gid of arr) this.leftGroups.add(gid);
            }
            if (!this.leftGroupTimes) this.leftGroupTimes = new Map();
            const times = localStorage.getItem('nym_left_group_times');
            if (times) {
                const obj = JSON.parse(times);
                for (const [k, v] of Object.entries(obj || {})) {
                    if (typeof v === 'number' && v > 0) this.leftGroupTimes.set(k, v);
                }
            }
        } catch (_) { }
    },

    _loadGroupConversations() {
        if (!this.pubkey) return;
        try {
            const raw = localStorage.getItem(`nym_groups_${this.pubkey}`);
            if (!raw) return;
            const data = JSON.parse(raw);
            let held = false;
            for (const [groupId, group] of Object.entries(data)) {
                if (group && Object.prototype.hasOwnProperty.call(group, 'syncHold')) held = true;
                if (group.memberProfiles) {
                    for (const [pk, profile] of Object.entries(group.memberProfiles)) {
                        if (profile.name && !this.users.has(pk)) {
                            this.users.set(pk, {
                                nym: profile.name,
                                pubkey: pk,
                                lastSeen: 0,
                                status: 'offline',
                                channels: new Set()
                            });
                        }
                        const picture = window.NymGroupTools.guardPicture(profile.picture);
                        if (picture && this.userAvatars && !this.userAvatars.has(pk)) {
                            this.userAvatars.set(pk, picture);
                        }
                    }
                }
                if (!this.groupConversations.has(groupId)) {
                    this.addGroupConversation(groupId, window.NymGroupTools.guardName(group.name) || '', group.members || [], group.lastMessageTime || Date.now(), { createdBy: group.createdBy, memberAtMap: (group.memberAt && typeof group.memberAt === 'object') ? group.memberAt : {} });
                    // Restore role data, which addGroupConversation doesn't merge.
                    const g = this.groupConversations.get(groupId);
                    if (g) {
                        if (group.createdBy) g.createdBy = group.createdBy;
                        g.mods = Array.isArray(group.mods) ? [...group.mods] : [];
                        g.admins = Array.isArray(group.admins) ? group.admins.filter(pk => typeof pk === 'string' && pk) : [];
                        g.banned = Array.isArray(group.banned) ? [...group.banned] : [];
                        if (group.banner) g.banner = group.banner;
                        if (group.avatar) g.avatar = group.avatar;
                        if (group.description) g.description = group.description;
                        if (group.allowMemberInvites === false) g.allowMemberInvites = false;
                        if (group.inviteEnabled === true) g.inviteEnabled = true;
                        if (group.inviteEpoch) g.inviteEpoch = group.inviteEpoch;
                        if (group.metaUpdatedAt) g.metaUpdatedAt = group.metaUpdatedAt;
                        if (typeof group.metaUpdatedBy === 'string' && group.metaUpdatedBy) g.metaUpdatedBy = group.metaUpdatedBy;
                        const metaBy = this._cleanGroupMetaBy(group.metaBy);
                        if (metaBy) g.metaBy = metaBy;
                        this._mergeSyncedMetaAdmins(g, group);
                        if (group.lastModTs) g.lastModTs = group.lastModTs;
                        if (group.lastModEventId) g.lastModEventId = group.lastModEventId;
                        if (group.modTsByTarget && typeof group.modTsByTarget === 'object') g.modTsByTarget = { ...group.modTsByTarget };
                        if (Array.isArray(group.modSeenIds)) g.modSeenIds = [...group.modSeenIds];
                        if (Array.isArray(group.modDeletedIds)) g.modDeletedIds = group.modDeletedIds.filter(id => typeof id === 'string').slice(-500);
                        if (group.shareHistory === true) g.shareHistory = true;
                        if (group.historyReceived === true) g.historyReceived = true;
                        g.modLog = Array.isArray(group.modLog) ? [...group.modLog] : [];
                        if (group.memberRemovedAt && typeof group.memberRemovedAt === 'object') g.memberRemovedAt = { ...group.memberRemovedAt };
                        this._gcAdoptClaims(g, group.memberClaimAt);
                        if (group.joinedVia) g.joinedVia = group.joinedVia;
                        if (typeof this._gtRestoreGroup === 'function') this._gtRestoreGroup(g, group);
                        if (typeof this._gnAdopt === 'function') this._gnAdopt(g, group);
                        this._gcGuardFields(g);
                    }
                }
            }
            if (held) {
                this._saveGroupConversations();
                if (typeof this._debouncedNostrSettingsSave === 'function') this._debouncedNostrSettingsSave(5000, { wanted: true });
            }
        } catch (_) { } finally {
            if (typeof this._noteConvRestore === 'function') this._noteConvRestore('groups');
        }
    },

    handleGroupReaction(rumor, senderPubkey, wrapId) {
        const eTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'e' && t[1]);
        if (!eTag) return;
        const actionTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'action');
        const batchTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'batch' && t[1]);
        if (batchTag) {
            let extra = null;
            try { extra = JSON.parse(batchTag[1]); } catch (_) { extra = null; }
            if (Array.isArray(extra)) {
                for (const it of extra.slice(0, 64)) {
                    if (!it || typeof it !== 'object') continue;
                    if (!/^[0-9a-f]{64}$/i.test(it.e || '') || !this.isValidReactionEmoji(it.c)) continue;
                    this._applyGroupReaction(rumor, senderPubkey, it.e, it.c, it.a === 'remove', wrapId);
                }
            }
        }
        this._applyGroupReaction(rumor, senderPubkey, eTag[1], rumor.content,
            !!(actionTag && actionTag[1] === 'remove'), wrapId);
    },

    _applyGroupReaction(rumor, senderPubkey, messageId, emoji, isRemoval, wrapId) {
        if (!this.isValidReactionEmoji(emoji)) return;

        const actionKey = `${messageId}:${emoji}:${senderPubkey}`;
        const lastAction = this.reactionLastAction.get(actionKey);
        const eventTs = rumor.created_at || 0;
        if (lastAction && lastAction.ts > eventTs) return;
        this.reactionLastAction.set(actionKey, { action: isRemoval ? 'remove' : 'add', ts: eventTs });

        if (isRemoval) {
            const messageReactions = this.reactions.get(messageId);
            if (messageReactions && messageReactions.has(emoji)) {
                messageReactions.get(emoji).delete(senderPubkey);
                if (messageReactions.get(emoji).size === 0) messageReactions.delete(emoji);
                if (messageReactions.size === 0) this.reactions.delete(messageId);
            }
            this.updateMessageReactions(messageId);
            return;
        }

        const reactorNym = this.getNymFromPubkey(senderPubkey);
        if (!this.reactions.has(messageId)) this.reactions.set(messageId, new Map());
        const messageReactions = this.reactions.get(messageId);
        if (!messageReactions.has(emoji)) messageReactions.set(emoji, new Map());
        messageReactions.get(emoji).set(senderPubkey, reactorNym);
        this.updateMessageReactions(messageId);

        if (senderPubkey !== this.pubkey) {
            const groupTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'g' && t[1]);
            const groupId = groupTag ? groupTag[1] : null;
            if (groupId && typeof this._notifyGroupReactionToOurMessage === 'function') {
                this._notifyGroupReactionToOurMessage(messageId, emoji, senderPubkey, groupId, rumor, wrapId);
            }
        }
    },

    handleGroupZap(rumor, senderPubkey, wrapId) {
        if (typeof this.handlePrivateScrupleZap === 'function' && this.handlePrivateScrupleZap(rumor, senderPubkey, wrapId)) return;
        if (typeof this.handlePrivateEcashZap === 'function' && this.handlePrivateEcashZap(rumor, senderPubkey, wrapId)) return;
        const eTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'e' && t[1]);
        const boltTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'bolt11' && t[1]);
        if (!eTag || !boltTag) return;
        const messageId = eTag[1];
        const amount = this.parseAmountFromBolt11(boltTag[1]);
        if (!amount) return;

        const dedupKey = 'b:' + boltTag[1].toLowerCase();
        const existing = this.zaps.get(messageId);
        if (existing && existing.receipts.has(dedupKey)) return;

        const isLive = (Date.now() - ((rumor.created_at || 0) * 1000)) <= 10000;
        this._recordMessageZap(messageId, senderPubkey, amount, dedupKey, isLive, true);

        const pTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'p' && t[1]);
        if (senderPubkey !== this.pubkey && pTag && pTag[1] === this.pubkey) {
            this._notifyZapToOurMessage(messageId, amount, senderPubkey, { id: wrapId || '', created_at: rumor.created_at, wrapped: true });
        }
    },

    _groupSyncEntryOf(group) {
        return {
            name: group.name,
            members: group.members,
            lastMessageTime: group.lastMessageTime,
            createdBy: group.createdBy,
            admins: Array.isArray(group.admins) ? group.admins : [],
            genesisOwner: group.genesisOwner || null,
            genesisNonce: group.genesisNonce || null,
            mods: Array.isArray(group.mods) ? group.mods : [],
            banned: Array.isArray(group.banned) ? group.banned : [],
            banner: group.banner || null,
            avatar: group.avatar || null,
            description: group.description || null,
            allowMemberInvites: group.allowMemberInvites !== false,
            inviteEnabled: group.inviteEnabled === true,
            inviteEpoch: group.inviteEpoch || 0,
            shareHistory: group.shareHistory === true,
            metaUpdatedAt: group.metaUpdatedAt || 0,
            metaUpdatedBy: group.metaUpdatedBy || null,
            metaBy: typeof this._cleanGroupMetaBy === 'function' ? this._cleanGroupMetaBy(group.metaBy) : null,
            metaAdmins: typeof this._groupMetaAdminList === 'function' ? this._groupMetaAdminList(group) : [],
            modLog: Array.isArray(group.modLog) ? group.modLog.slice(-50) : [],
            memberAt: this._gcMemberAtSnapshot(group),
            memberClaimAt: this._gcClaimSnapshot(group),
            memberRemovedAt: this._gcRemovedSnapshot(group),
            ...(group.invited && Object.keys(group.invited).length ? { invited: { ...group.invited } } : {})
        };
    },

    async handleGroupMessage(rumor, event, senderPubkey, isOwn, senderVerified, isPqWrap = false, gap = null, fromD1 = false) {
        const gapStale = !!(gap && gap.stale);
        const groupTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'g' && t[1]);
        if (!groupTag) return;
        const groupId = groupTag[1];
        const groupConvKey = this.getGroupConversationKey(groupId);

        const GT = window.NymGroupTools;
        const gateTypeTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'type' && t[1]);
        if (!isOwn && !this._groupSenderAdmitted(groupId, senderPubkey, gateTypeTag ? gateTypeTag[1] : null)) return;
        const unbansSelf = !!gateTypeTag && gateTypeTag[1] === 'group-unban' && !!this.leftGroups && this.leftGroups.has(groupId)
            && (rumor.tags || []).some(t => Array.isArray(t) && t[0] === 'unban' && t[1] === this.pubkey);
        const pendingFromSender = !isOwn && typeof this._gtPendingJoinFrom === 'function' && this._gtPendingJoinFrom(groupId, senderPubkey);
        if (!isOwn && this.blockedUsers.has(senderPubkey) && !this.groupConversations.has(groupId)
            && !pendingFromSender && !unbansSelf) return;
        if (typeof this._pmBlockedRumor === 'function' && this._pmBlockedRumor(rumor, undefined, senderVerified)) return;
        const giCtx = { unbansSelf, fromD1, isPqWrap, gap, senderVerified };
        if (typeof this._giGate === 'function'
            && !(await this._giGate(rumor, event, senderPubkey, isOwn, giCtx))) return;

        // Sender's next ephemeral pubkey (timing-attack mitigation); future messages to them use it.
        if (!isOwn) {
            const ephTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'ephemeral_pk' && t[1]);
            if (ephTag) {
                this._updateMemberEphemeralKey(groupId, senderPubkey, ephTag[1], rumor.created_at || 0);
                this._saveEphemeralKeys();
                if (!(this.blockedUsers && this.blockedUsers.has(senderPubkey))) this._debouncedNostrSettingsSave(15000);
                if (typeof this._gnSeen === 'function') this._gnSeen(groupId);
            }
        }

        // A group the user is actively joining via invite link bypasses the acceptPMs filter.
        if (!isOwn && this.settings.acceptPMs !== 'enabled' && !this.groupConversations.has(groupId)
            && !pendingFromSender
            && !(this._giAccepting && this._giAccepting.has(groupId))) {
            if (this.settings.acceptPMs === 'disabled') return;
            if (this.settings.acceptPMs === 'friends' && !this.isFriend(senderPubkey)) return;
        }

        const typeTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'type' && t[1]);
        const msgType = typeTag ? typeTag[1] : null;

        const blockedMember = !isOwn && this.blockedUsers.has(senderPubkey);
        if (blockedMember
            && !(typeof this._keepsBlockedGroupControl === 'function' && this._keepsBlockedGroupControl(msgType))
            && !(typeof this._keepsBlockedChatRumor === 'function' && this._keepsBlockedChatRumor(rumor))) {
            return;
        }

        const subjectTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'subject' && t[1]);
        const guardedName = subjectTag ? GT.guardName(subjectTag[1]) : null;
        const groupName = guardedName || 'Group';
        const shownGroupName = () => {
            if (typeof this._groupLabel !== 'function') return groupName;
            const known = this.groupConversations.get(groupId);
            if (known) return this._groupLabel(known);
            const masked = !isOwn && typeof this._actorMask === 'function' && !!this._actorMask(senderPubkey);
            return this._groupLabel({ name: masked ? '' : groupName });
        };

        // Drop messages for left groups unless it's a newer reinvite or unban.
        if (this.leftGroups.has(groupId)) {
            const leftAt = this.leftGroupTimes?.get(groupId) || 0;
            const msgTs = Math.floor(rumor.created_at || 0);
            const isReinviteType = (msgType === 'group-invite' || msgType === 'group-add-member' || msgType === 'group-unban');
            const isJoinReply = (msgType === 'group-join-declined' || msgType === 'group-join-waiting')
                && !!(this._pendingInviteJoins && this._pendingInviteJoins.has(groupId));
            if (!isJoinReply && (!isReinviteType || msgTs <= leftAt)) {
                return;
            }
        }

        if (typeTag && typeTag[1] === 'group-unban') {
            if (isOwn) return;
            const unbanTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'unban' && t[1]);
            const unbannedPubkey = unbanTag ? GT.guardPk(unbanTag[1]) : null;
            if (!unbannedPubkey) return;
            const grpUnban = this.groupConversations.get(groupId);
            if (grpUnban && unbannedPubkey) {
                if (this._isStaleModEvent(grpUnban, rumor, unbannedPubkey)) return;
                if (!this._canModerate(groupId, senderPubkey)) return;
                this._recordModEvent(grpUnban, rumor, unbannedPubkey);
                if (Array.isArray(grpUnban.banned) && grpUnban.banned.includes(unbannedPubkey)) {
                    grpUnban.banned = grpUnban.banned.filter(pk => pk !== unbannedPubkey);
                    this._appendModLog(grpUnban, { type: 'unban', actor: senderPubkey, target: unbannedPubkey });
                    this.groupConversations.set(groupId, grpUnban);
                    this._saveGroupConversations();
                    this._debouncedNostrSettingsSave();
                    this.updateGroupConversationUI(groupId);
                    if (unbannedPubkey !== this.pubkey && this.inPMMode && this.currentGroup === groupId) {
                        await this._fetchShownProfile(unbannedPubkey, senderPubkey);
                        await this._fetchShownProfile(senderPubkey);
                        this.displaySystemMessage(this.uiText(`{unbannedPubkey} was unbanned by {senderPubkey}.`, { unbannedPubkey: this.getNymFromPubkey(unbannedPubkey), senderPubkey: this.getNymFromPubkey(senderPubkey) }), 'system', { feed: true, people: [unbannedPubkey, senderPubkey] });
                    }
                }
            }
            if (unbannedPubkey && unbannedPubkey !== this.pubkey) return;
            if (giCtx.unbanNotice === false) return;
            await this._fetchShownProfile(senderPubkey);
            const unbanMask = this._actorMask(senderPubkey);
            const actorName = unbanMask || this.getNymFromPubkey(senderPubkey);
            const unbanTsSec = Math.floor(rumor.created_at) || Math.floor(Date.now() / 1000);
            const unbanGroup = giCtx.unbanGeneric ? this.uiText('Group') : shownGroupName();
            const unbanTitle = `Unbanned from ${unbanGroup}`;
            const unbanBody = `${actorName} unbanned you from "${unbanGroup}". You may be re-invited.`;
            const unbanChannelInfo = { type: 'group', groupId, id: groupConvKey, pubkey: senderPubkey, eventId: event.id };
            this._selfNotice(unbanTitle, unbanBody, unbanChannelInfo, unbanTsSec, unbanMask);
            return;
        }

        if (rumor.kind === 7) {
            this.handleGroupReaction(rumor, senderPubkey, event && event.id);
            return;
        }

        if (rumor.kind === 9735) {
            this.handleGroupZap(rumor, senderPubkey, event && event.id);
            return;
        }

        // A resync request gets a rate-limited reply carrying our current key; never displayed.
        if (typeTag && typeTag[1] === 'key-resync') {
            const reqTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'resync_req' && t[1] === '1');
            if (reqTag && !isOwn) {
                const reqX = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'x' && t[1]);
                const reqEph = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'ephemeral_pk' && t[1]);
                this._maybeReplyKeyResync(groupId, senderPubkey, { replay: fromD1, ts: Math.floor(rumor.created_at || 0), x: reqX ? reqX[1] : null, announced: reqEph ? reqEph[1] : null });
            }
            return;
        }

        // Owner-controlled history share; never displayed as a bubble.
        if (typeTag && typeTag[1] === 'group-roster-req') {
            if (!isOwn) await this._replyGroupRoster(groupId, senderPubkey);
            return;
        }

        if (typeTag && typeTag[1] === 'group-roster') {
            if (!isOwn) {
                const asked = this._rosterAsked && this._rosterAsked.get(groupId);
                if (GT.rosterSolicited(asked, senderPubkey, Date.now())) {
                    this._rosterAsked.delete(groupId);
                    this._applyGroupRoster(rumor, groupId, senderPubkey);
                }
            }
            return;
        }

        if (typeTag && typeTag[1] === 'group-history') {
            if (!isOwn) this._handleGroupHistoryShare(rumor, groupId, senderPubkey);
            return;
        }

        if (typeTag && typeTag[1] === 'group-leave' && !isOwn) {
            const group = this.groupConversations.get(groupId);
            if (group && (group.members.includes(senderPubkey) || !this._isGroupBareShell(group))) {
                group.members = group.members.filter(pk => pk !== senderPubkey);
                this._gcNoteRemoved(group, senderPubkey, rumor.created_at);
                if (Array.isArray(group.mods)) group.mods = group.mods.filter(pk => pk !== senderPubkey);
                if (Array.isArray(group.admins)) group.admins = group.admins.filter(pk => pk !== senderPubkey);
                this.groupConversations.set(groupId, group);
                this.updateGroupConversationUI(groupId);
                this._saveGroupConversations();
                this._debouncedNostrSettingsSave();
                if (this.inPMMode && this.currentGroup === groupId) {
                    this.openGroup(groupId);
                    await this._fetchShownProfile(senderPubkey);
                    this.displaySystemMessage(`<span data-no-i18n>${this.getNymHtmlFromPubkey(senderPubkey)}</span> left the group.`, 'system', { html: true, feed: true, people: [senderPubkey] });
                }
            }
            return;
        }

        if (typeTag && typeTag[1] === 'group-metadata') {
            this._applyGroupMetadataTags(rumor, groupId, senderPubkey, rumor.created_at || 0, true);
            return;
        }

        if (typeTag && typeTag[1] === 'group-join-request') {
            if (!isOwn) {
                const answering = this._handleGroupJoinRequest(rumor, groupId, senderPubkey, { replay: fromD1 });
                if (fromD1) answering.catch(() => { });
                else await answering;
            }
            return;
        }

        if (msgType && typeof this._dpHandleControl === 'function'
            && this._dpHandleControl(rumor, senderPubkey, groupId, senderVerified)) return;

        if (msgType && typeof this._gtHandleGroupControl === 'function'
            && await this._gtHandleGroupControl(msgType, rumor, groupId, senderPubkey, isOwn)) return;

        let inviteForKnownGroup = false;
        // The group-invite rumor author is always the group creator.
        if (typeTag && typeTag[1] === 'group-invite') {
            // Pre-create with createdBy before _addGroupMessage, or addGroupConversation sets it to null.
            const inviteMembers = GT.pkTags(rumor.tags, 'p');
            const inviteMods = GT.pkTags(rumor.tags, 'mod');
            const inviteAdmins = GT.pkTags(rumor.tags, 'admin');
            const inviteGOwner = GT.guardPk((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'gowner' && t[1])?.[1]);
            const inviteGNonce = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'gnonce' && t[1])?.[1] || null;
            const inviteGenesis = this._verifyGroupGenesis(groupId, inviteGOwner, inviteGNonce);
            if (inviteGenesis === false) return;
            if (inviteGenesis === true && senderPubkey !== inviteGOwner) return;
            const existingInviteGroup = this.groupConversations.get(groupId);
            if (!existingInviteGroup && !isOwn && !pendingFromSender) {
                await this._fetchShownProfile(senderPubkey);
                if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(senderPubkey)) return;
            }
            if (existingInviteGroup) {
                if (existingInviteGroup.genesisOwner && inviteGenesis === true
                    && inviteGOwner !== existingInviteGroup.genesisOwner) return;
                const pendingJoin = typeof this._gtPendingJoins === 'function' && !!this._gtPendingJoins()[groupId];
                const inviteFromOwner = existingInviteGroup.createdBy
                    ? existingInviteGroup.createdBy === senderPubkey
                    : (inviteGenesis === true || (inviteGenesis === null && this._isGroupPlaceholder(existingInviteGroup)
                        && (isOwn || !pendingJoin || pendingFromSender)));
                if (!inviteFromOwner) return;
            }
            inviteForKnownGroup = !!existingInviteGroup && !this.leftGroups.has(groupId);
            if (this.leftGroups.has(groupId)) {
                if (inviteGenesis !== true) return;
                this.leftGroups.delete(groupId);
                if (this.leftGroupTimes) this.leftGroupTimes.delete(groupId);
                this._saveLeftGroups();
                try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(this.leftGroupTimes || new Map()))); } catch { }
                this._debouncedNostrSettingsSave();
            }
            const inviteAvatar = GT.guardUrl((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'avatar' && t[1])?.[1]) || null;
            const inviteBanner = GT.guardUrl((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'banner' && t[1])?.[1]) || null;
            const inviteDesc = GT.guardDescription((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'description' && t[1])?.[1]) || null;
            const inviteAllowInvTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'allow_invites');
            const inviteAllowInvites = inviteAllowInvTag ? inviteAllowInvTag[1] !== '0' : undefined;
            const inviteEnabledTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'invite_enabled');
            const inviteEnabled = inviteEnabledTag ? inviteEnabledTag[1] === '1' : undefined;
            const inviteEpochTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'invite_epoch');
            const inviteEpoch = inviteEpochTag ? (parseInt(inviteEpochTag[1], 10) || 0) : undefined;
            const inviteShareHistTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'share_history');
            const inviteShareHistory = inviteShareHistTag ? inviteShareHistTag[1] === '1' : undefined;
            const inviteMetaBefore = this._groupMetaSnapshot(this.groupConversations.get(groupId));
            if (!this.groupConversations.has(groupId)) {
                this.addGroupConversation(
                    groupId,
                    groupName,
                    inviteMembers,
                    (rumor.created_at || Math.floor(Date.now() / 1000)) * 1000,
                    { memberAt: Math.min(Math.floor(rumor.created_at || 0), Math.floor(Date.now() / 1000)), createdBy: senderPubkey, sender: senderPubkey, mods: [], admins: [],
                      genesisOwner: inviteGenesis === true ? inviteGOwner : null,
                      genesisNonce: inviteGenesis === true ? inviteGNonce : null,
                      avatar: inviteAvatar, banner: inviteBanner, description: inviteDesc, allowMemberInvites: inviteAllowInvites, inviteEnabled, inviteEpoch, shareHistory: inviteShareHistory }
                );
            }
            const grp = this.groupConversations.get(groupId);
            if (grp && !grp.createdBy) {
                grp.createdBy = senderPubkey;
            }
            if (grp && !existingInviteGroup && !grp.joinedVia) grp.joinedVia = senderPubkey;
            if (grp && existingInviteGroup) {
                const inviteBanned = new Set(Array.isArray(grp.banned) ? grp.banned : []);
                this._gcMerge(grp, inviteMembers.filter(pk => !inviteBanned.has(pk)), Math.min(Math.floor(rumor.created_at || 0), Math.floor(Date.now() / 1000)));
            }
            const inviteRoles = grp ? GT.guardRoles(grp.createdBy, grp.members, inviteAdmins, inviteMods) : null;
            if (grp && inviteRoles.mods.length > 0 && (!Array.isArray(grp.mods) || grp.mods.length === 0)) {
                grp.mods = inviteRoles.mods;
            }
            if (grp && inviteRoles.admins.length > 0 && (!Array.isArray(grp.admins) || grp.admins.length === 0)) {
                grp.admins = inviteRoles.admins;
            }
            const inviteMetaFresh = !existingInviteGroup || !((existingInviteGroup.metaUpdatedAt || 0) > Math.floor(rumor.created_at || 0));
            if (grp && inviteMetaFresh && inviteAvatar && !grp.avatar) grp.avatar = inviteAvatar;
            if (grp && inviteMetaFresh && inviteBanner && !grp.banner) grp.banner = inviteBanner;
            if (grp && inviteMetaFresh && inviteDesc && !grp.description) grp.description = inviteDesc;
            if (grp) this._noteGroupMetaBy(grp, inviteMetaBefore, senderPubkey);
            const inviteNotStale = !!grp && !(isOwn && existingInviteGroup) && !((grp.metaUpdatedAt || 0) > Math.floor(rumor.created_at || 0));
            if (inviteNotStale && inviteAllowInvites !== undefined) grp.allowMemberInvites = inviteAllowInvites;
            if (inviteNotStale && inviteEnabled !== undefined) grp.inviteEnabled = inviteEnabled;
            if (inviteNotStale && inviteEpoch !== undefined) grp.inviteEpoch = inviteEpoch;
            if (inviteNotStale && inviteShareHistory !== undefined) grp.shareHistory = inviteShareHistory;
            if (grp && !existingInviteGroup && typeof this._gtApplyMetaTags === 'function') {
                this._gtApplyMetaTags(grp, rumor, Math.floor(rumor.created_at || 0));
            }
            if (grp) {
                this._saveGroupConversations();
                this._debouncedNostrSettingsSave();
                this._processPendingGroupHistory(groupId);
                const invitePk = ((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'ephemeral_pk') || [])[1] || null;
                if (!(isOwn && this._isOwnGroupEphemeralPk(groupId, invitePk))) {
                    const inviteX = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'x' && t[1]);
                    this._announceGroupEphemeralKey(groupId, { replay: fromD1, ts: Math.floor(rumor.created_at || 0), x: inviteX ? inviteX[1] : null }).catch(() => { });
                }
                if (typeof this._gtDropPendingJoin === 'function') this._gtDropPendingJoin(groupId);
            }

            if (!isOwn && !existingInviteGroup && !this.blockedUsers.has(senderPubkey)
                && !(this._giAccepting && this._giAccepting.has(groupId))) {
                await this._fetchShownProfile(senderPubkey);
                const inviterName = this.getNymFromPubkey(senderPubkey);
                const inviteShownName = shownGroupName();
                const inviteBody = `You've been added to group "${inviteShownName}"`;
                const inviteTsSec = Math.floor(rumor.created_at) || Math.floor(Date.now() / 1000);
                const inviteAgeMs = Date.now() - (inviteTsSec * 1000);
                const isHistorical = this._isGiftWrapBacklog(inviteTsSec) || inviteAgeMs > 30000;
                const groupConvKeyForNotif = this.getGroupConversationKey(groupId);
                const inviteChannelInfo = {
                    type: 'group',
                    groupId,
                    id: groupConvKeyForNotif,
                    pubkey: senderPubkey,
                    eventId: event.id,
                    subject: groupName
                };
                if (!isHistorical) {
                    this.showNotification(`Group invite: ${inviteShownName}`, inviteBody, inviteChannelInfo, inviteTsSec * 1000);
                } else {
                    this._addNotificationToHistory(`Group invite: ${inviteShownName}`, inviteBody, inviteChannelInfo, inviteTsSec * 1000);
                }
            }
        }

        if (typeTag && typeTag[1] === 'group-add-member') {
            if (!isOwn && !this.groupConversations.has(groupId) && !pendingFromSender) {
                await this._fetchShownProfile(senderPubkey);
                if (typeof this.isPersonHidden === 'function' && this.isPersonHidden(senderPubkey)) return;
            }
            if (this.leftGroups.has(groupId)) {
                this.leftGroups.delete(groupId);
                if (this.leftGroupTimes) this.leftGroupTimes.delete(groupId);
                this._saveLeftGroups();
                try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(this.leftGroupTimes || new Map()))); } catch { }
            }
            const memberPubkeys = GT.pkTags(rumor.tags, 'p');
            const ownerTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'owner' && t[1]);
            const addMods = GT.pkTags(rumor.tags, 'mod');
            const addAdmins = GT.pkTags(rumor.tags, 'admin');
            const claimedOwner = ownerTag ? GT.guardPk(ownerTag[1]) : null;
            const addAvatar = GT.guardUrl((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'avatar' && t[1])?.[1]) || null;
            const addBanner = GT.guardUrl((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'banner' && t[1])?.[1]) || null;
            const addDesc = GT.guardDescription((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'description' && t[1])?.[1]) || null;
            const addAllowInvTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'allow_invites');
            const addInviteEnabledTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'invite_enabled');
            const addInviteEpochTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'invite_epoch');
            const addShareHistTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'share_history');
            const existingGroup = this.groupConversations.get(groupId);
            const addGOwner = GT.guardPk((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'gowner' && t[1])?.[1]);
            const addGNonce = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'gnonce' && t[1])?.[1] || null;
            const addGenesis = this._verifyGroupGenesis(groupId, addGOwner, addGNonce);
            if (addGenesis === false) return;
            if (existingGroup && existingGroup.genesisOwner && addGenesis === true
                && addGOwner !== existingGroup.genesisOwner) return;
            const senderIsClaimedOwner = !!claimedOwner && claimedOwner === senderPubkey
                && (addGenesis !== true || claimedOwner === addGOwner);
            // Refuse to bootstrap a new group entry from a non-owner, unless joining via an accepted invite link.
            const joiningViaInvite = !!pendingFromSender;
            if (!existingGroup && !senderIsClaimedOwner && !joiningViaInvite) return;
            const pendingShell = !!existingGroup && this._isGroupPlaceholder(existingGroup)
                && typeof this._gtPendingJoins === 'function' && !!this._gtPendingJoins()[groupId];
            if (pendingShell && !isOwn && !joiningViaInvite && addGenesis !== true) return;
            const placeholder = !!existingGroup && this._isGroupPlaceholder(existingGroup);
            if (existingGroup && !placeholder) {
                const isOwnerSender = !!existingGroup.createdBy && existingGroup.createdBy === senderPubkey;
                const isModSender = this._canModerate(groupId, senderPubkey);
                const isMemberSender = Array.isArray(existingGroup.members) && existingGroup.members.includes(senderPubkey);
                const memberInvitesAllowed = existingGroup.allowMemberInvites !== false;
                if (!isOwnerSender && !isModSender && !(isMemberSender && memberInvitesAllowed)) return;
            }
            const trustBootstrap = existingGroup
                ? (existingGroup.createdBy ? existingGroup.createdBy === senderPubkey
                    : (placeholder && (senderIsClaimedOwner || (pendingShell && joiningViaInvite && !!claimedOwner
                        && (addGenesis !== true || claimedOwner === addGOwner)))))
                : (senderIsClaimedOwner || joiningViaInvite);
            const bannedSet = existingGroup && Array.isArray(existingGroup.banned)
                ? new Set(existingGroup.banned) : new Set();
            const addMemberPubkeys = bannedSet.size > 0
                ? memberPubkeys.filter(pk => !bannedSet.has(pk)) : memberPubkeys;
            const existingMembers = existingGroup ? new Set(existingGroup.members) : new Set();
            const newMembers = addMemberPubkeys.filter(pk => !existingMembers.has(pk));
            // Advance re-added members' moderation clocks so a replayed earlier kick can't remove them again.
            if (existingGroup && newMembers.length > 0) {
                const addTs = Math.min(Math.floor(rumor.created_at || 0), Math.floor(Date.now() / 1000) + 300);
                for (const pk of newMembers) this._bumpModTargetTs(existingGroup, pk, addTs);
            }
            const addAt = Math.min(Math.floor(rumor.created_at || 0), Math.floor(Date.now() / 1000));
            const addMetaFresh = !existingGroup || !((existingGroup.metaUpdatedAt || 0) > Math.floor(rumor.created_at || 0));
            const addMetaTrusted = trustBootstrap && addMetaFresh;
            const addMetaBefore = this._groupMetaSnapshot(existingGroup);
            this.addGroupConversation(
                groupId,
                groupName,
                addMemberPubkeys,
                (rumor.created_at || Math.floor(Date.now() / 1000)) * 1000,
                {
                    memberAt: addAt,
                    memberAtMap: existingGroup ? undefined : { [this.pubkey]: addAt },
                    createdBy: trustBootstrap ? claimedOwner : undefined,
                    sender: senderPubkey,
                    mods: [],
                    admins: [],
                    genesisOwner: addGenesis === true ? addGOwner : undefined,
                    genesisNonce: addGenesis === true ? addGNonce : undefined,
                    avatar: addMetaTrusted ? addAvatar : undefined,
                    banner: addMetaTrusted ? addBanner : undefined,
                    description: addMetaTrusted ? addDesc : undefined,
                    allowMemberInvites: addMetaTrusted && addAllowInvTag ? addAllowInvTag[1] !== '0' : undefined,
                    inviteEnabled: addMetaTrusted && addInviteEnabledTag ? addInviteEnabledTag[1] === '1' : undefined,
                    inviteEpoch: addMetaTrusted && addInviteEpochTag ? (parseInt(addInviteEpochTag[1], 10) || 0) : undefined,
                    shareHistory: addMetaTrusted && addShareHistTag ? addShareHistTag[1] === '1' : undefined,
                    nameAuthoritative: !!guardedName && addMetaFresh && (trustBootstrap
                        || (!!existingGroup && existingGroup.createdBy === senderPubkey))
                }
            );
            const grpAdd = this.groupConversations.get(groupId);
            if (grpAdd && !existingGroup && !grpAdd.joinedVia) grpAdd.joinedVia = senderPubkey;
            if (grpAdd) {
                const kept = newMembers.filter(pk => grpAdd.members.includes(pk));
                newMembers.length = 0;
                newMembers.push(...kept);
            }
            if (grpAdd) this._noteGroupMetaBy(grpAdd, addMetaBefore, senderPubkey);
            if (trustBootstrap && grpAdd && !existingGroup && typeof this._gtApplyMetaTags === 'function') {
                this._gtApplyMetaTags(grpAdd, rumor, Math.floor(rumor.created_at || 0));
            }
            const addRoles = trustBootstrap && grpAdd ? GT.guardRoles(grpAdd.createdBy, grpAdd.members, addAdmins, addMods) : null;
            if (addRoles && addRoles.mods.length > 0 && (!Array.isArray(grpAdd.mods) || grpAdd.mods.length === 0)) {
                grpAdd.mods = addRoles.mods;
            }
            if (addRoles && addRoles.admins.length > 0 && (!Array.isArray(grpAdd.admins) || grpAdd.admins.length === 0)) {
                grpAdd.admins = addRoles.admins;
            }
            if (joiningViaInvite && this._pendingInviteJoins) this._pendingInviteJoins.delete(groupId);
            if (typeof this._gtDropPendingJoin === 'function') this._gtDropPendingJoin(groupId);
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave();
            this._processPendingGroupHistory(groupId);
            if (!isOwn && this.inPMMode && this.currentGroup === groupId) {
                this.openGroup(groupId);
                // Rebuild the system message locally, since rumor.content may have stale names.
                const fetchPromises = [];
                for (const pk of newMembers) {
                    fetchPromises.push(this._fetchShownProfile(pk, senderPubkey));
                }
                fetchPromises.push(this._fetchShownProfile(senderPubkey));
                if (fetchPromises.length > 0) await Promise.all(fetchPromises);
                const inviterName = this.getNymFromPubkey(senderPubkey);
                const shownNew = newMembers.slice();
                if (shownNew.length > 0) {
                    const addedNames = shownNew.map(pk => this.getNymFromPubkey(pk)).join(', ');
                    this.displaySystemMessage(this.uiText(`{addedNames} was added by {inviterName}.`, { addedNames, inviterName }), 'system', { feed: true, people: [senderPubkey, ...shownNew] });
                } else if (newMembers.length === 0) {
                    const named = this._gcNamedInLine(String(rumor.content || ''), memberPubkeys.filter(pk => pk !== senderPubkey));
                    if (named.length > 0) {
                        await Promise.all(named.map(pk => this._fetchShownProfile(pk, senderPubkey)));
                        const addedNames = named.map(pk => this.getNymFromPubkey(pk)).join(', ');
                        this.displaySystemMessage(this.uiText(`{addedNames} was added by {inviterName}.`, { addedNames, inviterName }), 'system', { feed: true, people: [senderPubkey, ...named] });
                    }
                }
            }
            return;
        }

        if (typeTag && typeTag[1] === 'group-remove-member') {
            const kickTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'kick' && t[1]);
            if (!kickTag) return;
            const removedPubkey = GT.guardPk(kickTag[1]);
            if (!removedPubkey) return;
            const banTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'ban' && t[1] === '1');
            const grpForCheck = this.groupConversations.get(groupId);
            if (grpForCheck) {
                if (this._isStaleModEvent(grpForCheck, rumor, removedPubkey)) return;
                if (!this._canModerate(groupId, senderPubkey)) return;
                if (!this._isGroupOwner(groupId, senderPubkey)
                    && !this._outranks(groupId, senderPubkey, removedPubkey)) return;
                this._recordModEvent(grpForCheck, rumor, removedPubkey);
            }
            const profileFetches = [];
            profileFetches.push(this._fetchShownProfile(removedPubkey, senderPubkey));
            profileFetches.push(this._fetchShownProfile(senderPubkey));
            if (profileFetches.length > 0) await Promise.all(profileFetches);
            const removedName = this.getNymFromPubkey(removedPubkey);
            const removerMask = this._actorMask(senderPubkey);
            const removerName = removerMask || this.getNymFromPubkey(senderPubkey);
            if (removedPubkey === this.pubkey) {
                const removedFrom = shownGroupName();
                this.leftGroups.add(groupId);
                if (this.leftGroupTimes) {
                    const removedAt = Math.min(Math.floor(rumor.created_at || 0), Math.floor(Date.now() / 1000));
                    if (removedAt > (this.leftGroupTimes.get(groupId) || 0)) this.leftGroupTimes.set(groupId, removedAt);
                    try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(this.leftGroupTimes))); } catch { }
                }
                this._saveLeftGroups();
                const leftOf = this.groupConversations.get(groupId);
                if (leftOf && typeof this._giNoteLeft === 'function') this._giNoteLeft(groupId, { createdBy: leftOf.createdBy, mods: Array.isArray(leftOf.mods) ? leftOf.mods.slice() : [] }).catch(() => { });
                this.groupConversations.delete(groupId);
                if (typeof this._callGroupRemoved === 'function') this._callGroupRemoved(groupId);
                this._saveGroupConversations();
                this._debouncedNostrSettingsSave();
                const gck = this.getGroupConversationKey(groupId);
                this.pmMessages.delete(gck);
                this.channelDOMCache.delete(gck);
                if (typeof this._cacheDelete === 'function') this._cacheDelete('pms', gck);
                document.getElementById('pmList')?.querySelector(`[data-group-id="${groupId}"]`)?.remove();
                this.updateViewMoreButton('pmList');
                const wasOpen = this.currentGroup === groupId;
                if (typeof this._cvTakeColumn === 'function') this._cvTakeColumn(gck);
                if (this.currentGroup === groupId) {
                    this.currentGroup = null;
                    this.inPMMode = false;
                    this.switchChannel(this.currentChannel || 'nymchat', this.currentChannel || 'nymchat');
                }
                if (wasOpen) {
                    this.displaySystemMessage(this.uiText(`You were removed from "{removedFrom}" by {removerName}.`, { removedFrom, removerName }), 'system', removerMask ? { kind: 'info' } : { kind: 'info', people: [senderPubkey] });
                }
                const titleSelf = banTag ? `Banned from ${removedFrom}` : `Removed from ${removedFrom}`;
                const bodySelf = banTag
                    ? `${removerName} banned you. You can be re-invited only by the group owner or a moderator.`
                    : `${removerName} removed you from the group.`;
                const removeSelfChannelInfo = { type: 'group', groupId, id: gck, pubkey: senderPubkey, eventId: event.id };
                const removeSelfTsSec = Math.floor(rumor.created_at) || Math.floor(Date.now() / 1000);
                this._selfNotice(titleSelf, bodySelf, removeSelfChannelInfo, removeSelfTsSec, removerMask);
            } else {
                const grp = this.groupConversations.get(groupId);
                if (grp) {
                    grp.members = grp.members.filter(pk => pk !== removedPubkey);
                    this._gcNoteRemoved(grp, removedPubkey, rumor.created_at);
                    if (Array.isArray(grp.mods)) grp.mods = grp.mods.filter(pk => pk !== removedPubkey);
                    if (Array.isArray(grp.admins)) grp.admins = grp.admins.filter(pk => pk !== removedPubkey);
                    if (banTag) grp.banned = GT.appendBan(grp.banned, removedPubkey);
                    this._appendModLog(grp, { type: 'kick', actor: senderPubkey, target: removedPubkey });
                    this.groupConversations.set(groupId, grp);
                    this._saveGroupConversations();
                    this._debouncedNostrSettingsSave();
                    this.updateGroupConversationUI(groupId);
                    if (!isOwn && this.inPMMode && this.currentGroup === groupId) this.openGroup(groupId);
                    const noticeX = ((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'x' && t[1]) || [])[1] || rumor.id || event.id;
                    this._storeGroupNotice(groupId, {
                        key: noticeX, ts: rumor.created_at, type: banTag ? 'ban' : 'remove', target: removedPubkey, actor: senderPubkey,
                        people: removerMask ? [removedPubkey] : [removedPubkey, senderPubkey], historical: fromD1,
                        content: banTag
                            ? this.uiText('{kickedName} was banned by {kickerName}.', { kickedName: removedName, kickerName: removerName })
                            : this.uiText('{removedName} was removed by {removerName}.', { removedName, removerName })
                    });
                }
            }
            return;
        }

        if (typeTag && GROUP_ROLE_EVENTS[typeTag[1]]) {
            await this._applyGroupRoleEvent(typeTag[1], rumor, groupId, senderPubkey, isOwn, {
                groupName, groupConvKey, eventId: event.id
            });
            return;
        }

        // Current-owner-issued only.
        if (typeTag && typeTag[1] === 'group-transfer-owner') {
            const ownerTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'owner' && t[1]);
            if (!ownerTag) return;
            const newOwner = GT.guardPk(ownerTag[1]);
            if (!newOwner) return;
            const grp = this.groupConversations.get(groupId);
            if (!grp) return;
            if (grp.createdBy !== senderPubkey) return;
            // Ownership transfers keep global ordering: no target pubkey.
            if (this._isStaleModEvent(grp, rumor, null)) return;
            this._recordModEvent(grp, rumor, null);
            const priorOwner = grp.createdBy;
            grp.createdBy = newOwner;
            if (Array.isArray(grp.mods)) grp.mods = grp.mods.filter(pk => pk !== newOwner);
            if (!Array.isArray(grp.admins)) grp.admins = [];
            grp.admins = grp.admins.filter(pk => pk !== newOwner);
            if (priorOwner && grp.members.includes(priorOwner) && !grp.admins.includes(priorOwner)) {
                grp.admins.push(priorOwner);
            }
            this._appendModLog(grp, { type: 'transfer', actor: senderPubkey, target: newOwner });
            this.groupConversations.set(groupId, grp);
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave();
            if (!isOwn) {
                await this._fetchShownProfile(newOwner, senderPubkey);
                await this._fetchShownProfile(senderPubkey);
                const targetName = this.getNymFromPubkey(newOwner);
                const actorName = this.getNymFromPubkey(senderPubkey);
                if (this.inPMMode && this.currentGroup === groupId) {
                    this.displaySystemMessage(this.uiText(`{actorName} transferred group ownership to {targetName}.`, { actorName, targetName }), 'system', { feed: true, people: [senderPubkey, newOwner] });
                    this.openGroup(groupId);
                }
                if (newOwner === this.pubkey) {
                    const transferMask = this._actorMask(senderPubkey);
                    const transferTitle = `Owner of ${shownGroupName()}`;
                    const transferBody = `${transferMask || actorName} transferred group ownership to you.`;
                    const transferChannelInfo = { type: 'group', groupId, id: groupConvKey, pubkey: senderPubkey, eventId: event.id };
                    const transferTsSec = Math.floor(rumor.created_at) || Math.floor(Date.now() / 1000);
                    this._selfNotice(transferTitle, transferBody, transferChannelInfo, transferTsSec, transferMask);
                }
            }
            return;
        }

        if (typeTag && typeTag[1] === 'group-delete-message') {
            const eTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'e' && t[1]);
            if (!eTag) return;
            const targetMessageId = eTag[1];
            const grp = this.groupConversations.get(groupId);
            if (!grp) return;
            if (!this._canModerate(groupId, senderPubkey)) return;
            const targetPkTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'target_pubkey' && t[1]);
            if (targetPkTag && !GT.guardPk(targetPkTag[1])) return;
            const targetMsg = this._findGroupMessage(groupId, targetMessageId, targetPkTag ? targetPkTag[1] : null);
            if (!targetMsg || !targetMsg.pubkey) return;
            const targetAuthor = targetMsg.pubkey;
            if (!this._canModDeleteGroupMessage(groupId, senderPubkey, targetAuthor)) return;
            if (!this._applyGroupMessageDeletion(groupId, targetMessageId, targetAuthor)) return;
            this._appendModLog(grp, { type: 'delete-message', actor: senderPubkey, target: targetAuthor, messageId: targetMessageId });
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave();
            if (!isOwn && this.inPMMode && this.currentGroup === groupId) {
                await this._fetchShownProfile(senderPubkey);
                const actorName = this.getNymFromPubkey(senderPubkey);
                if (targetAuthor) await this._fetchShownProfile(targetAuthor, senderPubkey);
                const authorName = targetAuthor ? this.getNymFromPubkey(targetAuthor) : 'a member';
                this.displaySystemMessage(this.uiText(`{actorName} deleted a message from {authorName}.`, { actorName, authorName }), 'system', { feed: true, people: [senderPubkey, targetAuthor] });
            }
            return;
        }

        const grpForRoster = this.groupConversations.get(groupId);
        const rosterBanned = (grpForRoster && Array.isArray(grpForRoster.banned))
            ? new Set(grpForRoster.banned) : null;
        const memberPubkeys = msgType === 'group-invite'
            ? GT.pkTags(rumor.tags, 'p').filter(pk => !rosterBanned || !rosterBanned.has(pk))
            : [];

        if (!this.pmMessages.has(groupConvKey)) this.pmMessages.set(groupConvKey, []);
        let list = this.pmMessages.get(groupConvKey);

        if (typeof this._msgListHas === 'function' ? this._msgListHas(list, event.id) : list.some(m => m.id === event.id)) return;

        const messageContent = rumor.content;
        const nowSec = Math.floor(Date.now() / 1000);
        const originalGroupTsSec = Math.floor(rumor.created_at) || nowSec;
        let tsSec = originalGroupTsSec;

        // Guard against clock skew: cap at current time.
        if (tsSec > nowSec) tsSec = Math.min(nowSec, Math.floor(this._stableClampMs(event && event.id, tsSec * 1000) / 1000));

        const groupEditTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'edit' && t[1]);
        if (groupEditTag) {
            const originalId = groupEditTag[1];
            if (this.handleIncomingPMEdit(originalId, messageContent, senderPubkey, groupConvKey, senderVerified, tsSec, (rumor && rumor.id) || '') === 'held') this._unmarkHeldEditWrap(event && event.id);
            return;
        }

        const nymMsgId = this.getNymMessageId(rumor);
        if (this._isGroupModDeleted(groupId, event.id, nymMsgId, nymMsgId && `${senderPubkey}:${nymMsgId}`)) return;

        // Content dedup for dual-wrap scenarios.
        let dupGroupMsg = null;
        if (nymMsgId) {
            dupGroupMsg = list.find(m => m.pubkey === senderPubkey && m.nymMessageId === nymMsgId);
        }
        if (!dupGroupMsg) {
            dupGroupMsg = list.find(m => m.pubkey === senderPubkey && m.content === messageContent && Math.abs((m.timestamp?.getTime() / 1000 || 0) - tsSec) < 5);
        }
        if (dupGroupMsg) {
            // Never for our own message: its fan-out copy to us says nothing about other members' keys.
            if (isPqWrap && !dupGroupMsg.pqEncrypted && !dupGroupMsg.isOwn) {
                dupGroupMsg.pqEncrypted = true;
                dupGroupMsg.pqRoot = this.pqSealIsRootSeeded(senderPubkey);
                if (typeof this.refreshMessagePqBadge === 'function') {
                    this.refreshMessagePqBadge(dupGroupMsg.nymMessageId || dupGroupMsg.id);
                }
                this.channelDOMCache.delete(groupConvKey);
                this.persistPMMessages(groupConvKey);
            }
            if (senderVerified === true && dupGroupMsg.senderVerified !== true) {
                dupGroupMsg.senderVerified = true;
                this._setMessageVerifiedDOM(dupGroupMsg.nymMessageId || dupGroupMsg.id, true);
                this._recordMsgVerification(dupGroupMsg.nymMessageId, true);
                this.channelDOMCache.delete(groupConvKey);
                this.persistPMMessages(groupConvKey);
            }
            return;
        }

        if (!isOwn && !blockedMember && !this.users.has(senderPubkey)
            && !(typeof this._profileMissedRecently === 'function' && this._profileMissedRecently(senderPubkey))) {
            const profileFetch = Promise.resolve(this.fetchProfileDirect(senderPubkey)).catch(() => { });
            if (!fromD1 || !this.groupConversations.has(groupId)) await profileFetch;
        }

        const senderName = this.getNymFromPubkey(senderPubkey);

        const groupFileOffer = this.parseFileOfferTag(rumor.tags, senderPubkey);

        const msg = {
            id: event.id,
            author: isOwn ? this.nym : senderName,
            pubkey: senderPubkey,
            content: messageContent,
            created_at: tsSec,
            _originalCreatedAt: originalGroupTsSec,
            _ms: this._extractEventMs(rumor, tsSec),
            _seq: ++this._msgSeq,
            timestamp: new Date(tsSec * 1000),
            isOwn,
            isPM: true,
            isGroup: true,
            groupId,
            conversationKey: groupConvKey,
            conversationPubkey: null,
            eventKind: 1059,
            isHistorical: gapStale || this._isGiftWrapBacklog(tsSec),
            senderVerified,
            // Confidentiality, not authentication; see the Message model.
            pqEncrypted: isPqWrap,
            pqRoot: isPqWrap && this.pqSealRootVerdict(senderPubkey) === true,
            nymMessageId: nymMsgId,
            threadRoot: (typeof this.threadRootFromRumorTags === 'function')
                ? this.threadRootFromRumorTags(rumor.tags) : null,
            isFileOffer: !!groupFileOffer,
            fileOffer: groupFileOffer,
            deliveryStatus: isOwn ? 'sent' : undefined,
            expiresAt: (window.NymChatTools && event && window.NymChatTools.wrapExpiration(event.tags)) || undefined,
            quoted: typeof this._quotedFromTags === 'function' && this._quotedFromTags(rumor.tags).length ? this._quotedFromTags(rumor.tags) : undefined
        };
        if (!isOwn && (blockedMember || (typeof this._emojiSourceHidden === 'function' && this._emojiSourceHidden(senderPubkey, '', messageContent, { pm: true, msg })))) {
            this._holdEmojiTags(msg, rumor.tags);
        } else if (typeof this.ingestImetaTags === 'function') {
            this.ingestImetaTags(rumor.tags);
        }
        if (isPqWrap && !blockedMember) {
            this.pqResolveRootVerdict(senderPubkey, nymMsgId || msg.id,
                (v) => { msg.pqRoot = v; });
        } else if (isPqWrap && !isOwn && this.pqSealRootVerdict(senderPubkey) === null) {
            msg.pqPending = true;
        }
        this._recordMsgVerification(nymMsgId, senderVerified);

        if (typeof this._applyPendingEdit === 'function') this._applyPendingEdit(msg);
        if (typeof this._gtAbsorbLive === 'function' && this._gtAbsorbLive(msg, list)) return;
        if (inviteForKnownGroup) {
            list.sort((a, b) => this._compareMessages(a, b));
            if (typeof this._unreadStale === 'function') this._unreadStale();
        }
        else if (typeof this._msgListAdd === 'function') this._msgListAdd(list, msg);
        else { list.push(msg); list.sort((a, b) => this._compareMessages(a, b)); }
        if (list.length > this.pmStorageLimit || (blockedMember && this._blockedOverCap(list))) list = this._storeTrim(list, this.pmStorageLimit, undefined, true);
        this.pmMessages.set(groupConvKey, list);
        if (typeof this._gtSlowmodeIngest === 'function') this._gtSlowmodeIngest(groupId, list, senderPubkey);
        this.persistPMMessages(groupConvKey);
        if (isOwn) this._applyEarlyReceipt(msg, groupConvKey);
        const groupHidden = !isOwn && ((typeof this.isContentHidden === 'function' && this.isContentHidden(msg)) || !!msg.slowHeld);

        const touchesGroup = !blockedMember && !(groupHidden && !grpForRoster);
        const staleBootstrap = (msgType === 'group-invite' || msgType === 'group-add-member')
            && !!grpForRoster && (grpForRoster.metaUpdatedAt || 0) > Math.floor(rumor.created_at || 0);
        if (touchesGroup) {
            this.addGroupConversation(groupId, groupName, memberPubkeys, groupHidden ? 0 : tsSec * 1000, {
                memberAt: tsSec,
                nameAuthoritative: !!guardedName && !staleBootstrap && !!grpForRoster && grpForRoster.createdBy === senderPubkey,
                nameBy: senderPubkey
            });
        }
        const rhTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'rh' && t[1]);
        if (rhTag && !isOwn && touchesGroup) {
            this._maybeRepairRoster(groupId, rhTag[1], senderPubkey).catch(() => { });
        }
        const metaTsTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'meta_ts' && t[1]);
        if (metaTsTag && touchesGroup) {
            this._applyGroupMetadataTags(rumor, groupId, senderPubkey, parseInt(metaTsTag[1], 10) || 0);
        }
        if (touchesGroup) {
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave(15000);
        }
        if (!groupHidden) this.moveGroupToTop(groupId, tsSec * 1000);
        if (inviteForKnownGroup) return;

        if (!isOwn) {
            const convTypers = this.typingUsers.get(groupConvKey);
            if (convTypers && convTypers.has(senderPubkey)) {
                const entry = convTypers.get(senderPubkey);
                if (entry.timeout) clearTimeout(entry.timeout);
                convTypers.delete(senderPubkey);
                this.renderTypingIndicator();
            }
        }

        const senderBlocked = groupHidden;
        const mentionsAll = typeof this._gtMentionsAll === 'function' && this._gtMentionsAll(msg);
        // A collapsed thread reply is off screen, so it must not advance the read watermark.
        const groupThreadHidden = typeof this._threadReplyHidden === 'function' &&
            this._threadReplyHidden(msg);
        const notifyForGroup = () => {
            if (gapStale) return;
            if (senderBlocked) return;
            if (msgType === 'group-invite') return;
            // Thread replies follow thread notification rules, not the flat group's notify-on-every-message rule.
            if (msg.threadRoot && this.threadsEnabled()) {
                if (this._threadReplySuppressed(msg) && !mentionsAll) return;
                if (!this.isMentioned(messageContent) && !mentionsAll &&
                    !this._threadReplyForMe(msg)) return;
            } else if (this.groupNotifyMentionsOnly && !this.isMentioned(messageContent) && !mentionsAll) {
                return;
            }
            const ageMs = Date.now() - (tsSec * 1000);
            const treatAsHistorical = gap ? tsSec < gap.floorSec : (msg.isHistorical || ageMs > 30000);
            const groupAlert = window.NymNotifyView.alertId({ x: nymMsgId, id: event.id });
            const groupMsgChannelInfo = {
                type: 'group',
                groupId,
                id: groupConvKey,
                pubkey: senderPubkey,
                eventId: groupAlert.eventId,
                ...(groupAlert.stable ? { stableId: true } : {}),
                // Names the thread in the bell footer ("in a thread in <group>").
                ...(msg.threadRoot && this.threadsEnabled()
                    ? { inThread: true, threadRoot: msg.threadRoot } : {}),
                ...(Array.isArray(msg.quoted) && msg.quoted.length ? { quoted: msg.quoted.slice() } : {})
            };
            if (!treatAsHistorical) {
                this.showNotification(`${shownGroupName()}: ${msg.author}`, msg.content, groupMsgChannelInfo, tsSec * 1000);
            } else {
                this._addNotificationToHistory(`${shownGroupName()}: ${msg.author}`, msg.content, groupMsgChannelInfo, tsSec * 1000);
            }
        };
        const groupArrivedUnread = () => {
            const bump = () => this.updateUnreadCount(groupConvKey, msg.created_at);
            return typeof this._cnArrived === 'function' ? this._cnArrived(groupConvKey, msg, bump) : bump();
        };
        if (this.inPMMode && this.currentGroup === groupId && document.hidden) {
            this.displayMessage(msg);
            if (!isOwn && !senderBlocked && !gapStale) {
                groupArrivedUnread();
                notifyForGroup();
            }
        } else if (this.inPMMode && this.currentGroup === groupId) {
            this.displayMessage(msg);
            this._scheduleScrollToBottom();
            if (typeof this._markChannelRead === 'function' && !groupThreadHidden && !groupHidden) {
                this._markChannelRead(groupConvKey, msg.created_at);
            }
            // A reply kept collapsed in the open group notifies as if the group were not open.
            if (!isOwn && groupThreadHidden) notifyForGroup();
            if (!isOwn && !groupHidden && !msg.isHistorical && !document.hidden && !this.userScrolledUp &&
                this._canSendGiftWraps() && nymMsgId) {
                this.sendNymReceipt(nymMsgId, 'read', senderPubkey, 'group', groupId);
                msg.readReceiptSent = true;
                this.recordOwnActivity();
            }
        } else {
            // Column view: render into the group's open column even when it isn't focused.
            const cvShown = this._cvActive && this._cvListForKey(groupConvKey);
            if (cvShown) this.displayMessage(msg);
            if (!isOwn && !senderBlocked && !gapStale) {
                if (!(cvShown && this._cvMarkColumnRead(groupConvKey))) groupArrivedUnread();
                notifyForGroup();
            }
        }
    },

    async createGroup(name, memberPubkeys, opts = {}) {
        if (!this._canSendGiftWraps()) {
            this.displaySystemMessage('Creating groups requires a logged-in account (not pseudonymous mode)');
            return null;
        }
        name = this.sanitizeGroupName(name);

        const allMembers = [...new Set([...memberPubkeys, this.pubkey])];
        if (allMembers.length > this.MAX_GROUP_MEMBERS) {
            this.displaySystemMessage(this.uiText(`Groups are limited to {MAX_GROUP_MEMBERS} members (every message is encrypted separately for each member).`, { MAX_GROUP_MEMBERS: this.MAX_GROUP_MEMBERS }));
            return null;
        }

        const groupNonce = this._generateSharedEventId();
        const groupId = this._groupGenesisId(this.pubkey, groupNonce);
        const now = Math.floor(Date.now() / 1000);
        const nymMessageId = this._generateSharedEventId();
        const inviteContent = `You've been added to group "${name}" (${allMembers.length} members).`;
        const groupAvatar = opts.avatar || null;
        const groupBanner = opts.banner || null;
        const groupDescription = opts.description || null;
        const allowMemberInvites = opts.allowMemberInvites !== false;
        const inviteEnabled = opts.inviteEnabled === true;
        const inviteEpoch = opts.inviteEpoch || 0;

        const tags = allMembers.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', name]);
        tags.push(['type', 'group-invite']);
        tags.push(['owner', this.pubkey]);
        tags.push(['gowner', this.pubkey]);
        tags.push(['gnonce', groupNonce]);
        if (groupAvatar) tags.push(['avatar', groupAvatar]);
        if (groupBanner) tags.push(['banner', groupBanner]);
        if (groupDescription) tags.push(['description', groupDescription]);
        tags.push(['allow_invites', allowMemberInvites ? '1' : '0']);
        tags.push(['invite_enabled', inviteEnabled ? '1' : '0']);
        tags.push(['invite_epoch', String(inviteEpoch)]);
        tags.push(['share_history', opts.shareHistory === true ? '1' : '0']);
        tags.push(['x', nymMessageId]);

        // Include our first ephemeral pk so members can encrypt to it instead of our real pubkey.
        const initialEph = this._ensureSelfEphemeralKey(groupId);
        tags.push(['ephemeral_pk', initialEph.pk]);
        if (typeof this._ensureOwnEphemeralSub === 'function') this._ensureOwnEphemeralSub();

        const rumor = { kind: 14, created_at: now, tags, content: inviteContent, pubkey: this.pubkey };
        const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
            ? now + this.settings.dmTTLSeconds : null;

        await this._sendGiftWrapsAsync(allMembers, rumor, expirationTs, null, { deposit: true });
        this._noteKeyGiven(groupId, allMembers, initialEph.pk, true);
        this._saveEphemeralKeys();

        this.addGroupConversation(groupId, name, allMembers, Date.now(), { createdBy: this.pubkey, avatar: groupAvatar, banner: groupBanner, description: groupDescription, allowMemberInvites, inviteEnabled, inviteEpoch });
        // Ensure createdBy is set even if a relay echo created the entry first.
        const grp = this.groupConversations.get(groupId);
        if (grp && grp.createdBy !== this.pubkey) grp.createdBy = this.pubkey;
        if (typeof this._gnMark === 'function') this._gnMark(groupId, allMembers, now);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.openGroup(groupId);
        return groupId;
    },

    async addMemberToGroup(groupId, newMemberPubkey, opts) {
        if (!this._canSendGiftWraps()) {
            this.displaySystemMessage('Adding members requires a logged-in account');
            return false;
        }
        const group = this.groupConversations.get(groupId);
        if (!group) {
            this.displaySystemMessage('Group not found');
            return false;
        }
        if (!this._canAddMembers(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can add new members to this group.');
            return false;
        }
        if (group.members.includes(newMemberPubkey)) {
            this.displaySystemMessage('User is already in this group');
            return false;
        }
        if (group.members.length >= this.MAX_GROUP_MEMBERS) {
            this.displaySystemMessage(this.uiText(`This group is full ({MAX_GROUP_MEMBERS} members max).`, { MAX_GROUP_MEMBERS: this.MAX_GROUP_MEMBERS }));
            return false;
        }
        // Banlist: only the owner or a moderator can re-admit a banned user.
        if (Array.isArray(group.banned) && group.banned.includes(newMemberPubkey)) {
            if (!this._canModerate(groupId, this.pubkey)) {
                this.displaySystemMessage('That user was removed from this group and can only be re-invited by the group owner or a moderator.');
                return false;
            }
            group.banned = group.banned.filter(pk => pk !== newMemberPubkey);
        }

        const addAt = Math.floor(Date.now() / 1000);
        this._gcMerge(group, [newMemberPubkey], addAt, { force: true });
        if (!group.members.includes(newMemberPubkey)) {
            this.displaySystemMessage(this.uiText(`This group is full ({MAX_GROUP_MEMBERS} members max).`, { MAX_GROUP_MEMBERS: this.MAX_GROUP_MEMBERS }));
            return false;
        }
        this.groupConversations.set(groupId, group);
        if (typeof this._gnMark === 'function') this._gnMark(groupId, [newMemberPubkey], addAt);

        if (!this.users.has(newMemberPubkey)) {
            await this.fetchProfileDirect(newMemberPubkey);
        }

        const now = addAt;
        const nymMessageId = (opts && opts.nymMessageId) || this._generateSharedEventId();
        const newMemberName = this.getNymFromPubkey(newMemberPubkey);
        const inviterName = this.getNymFromPubkey(this.pubkey);
        const addContent = `${newMemberName} was added by ${inviterName}.`;

        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-add-member']);
        if (group.createdBy) tags.push(['owner', group.createdBy]);
        if (group.genesisOwner) tags.push(['gowner', group.genesisOwner]);
        if (group.genesisNonce) tags.push(['gnonce', group.genesisNonce]);
        if (Array.isArray(group.mods)) {
            for (const modPk of group.mods) tags.push(['mod', modPk]);
        }
        if (Array.isArray(group.admins)) {
            for (const adminPk of group.admins) tags.push(['admin', adminPk]);
        }
        if (group.avatar) tags.push(['avatar', group.avatar]);
        if (group.banner) tags.push(['banner', group.banner]);
        if (group.description) tags.push(['description', group.description]);
        tags.push(['allow_invites', group.allowMemberInvites === false ? '0' : '1']);
        tags.push(['invite_enabled', group.inviteEnabled ? '1' : '0']);
        tags.push(['invite_epoch', String(group.inviteEpoch || 0)]);
        tags.push(['share_history', group.shareHistory === true ? '1' : '0']);
        if (typeof this._gtMetaTags === 'function') tags.push(...this._gtMetaTags(group));
        tags.push(['x', nymMessageId]);

        const minted = !this._holdsGroupKey(groupId);
        const eph = this._ensureSelfEphemeralKey(groupId);
        tags.push(['ephemeral_pk', eph.pk]);

        const rumor = { kind: 14, created_at: now, tags, content: addContent, pubkey: this.pubkey };
        const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
            ? now + this.settings.dmTTLSeconds : null;

        // The new member has no ephemeral key yet, so their wrap uses the real pubkey.
        await this._sendGiftWrapsAsync(group.members, rumor, expirationTs, groupId, { newMember: newMemberPubkey });
        this._noteKeyGiven(groupId, group.members, eph.pk, newMemberPubkey);
        this._saveEphemeralKeys();
        if (minted && opts && opts.replay) this._syncMintedGroupKey(groupId);

        if (group.shareHistory === true) {
            try { await this._sendGroupHistoryTo(groupId, newMemberPubkey); } catch (_) { }
        }

        this.updateGroupConversationUI(groupId);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        if (this.inPMMode && this.currentGroup === groupId) {
            this.openGroup(groupId);
            this.displaySystemMessage(this.uiText('{name} was added by {inviter}.', { name: newMemberName, inviter: inviterName }), 'system', { feed: true, people: [newMemberPubkey] });
        }

        return true;
    },

    async addMembersToGroup(groupId, pubkeys) {
        const group = this.groupConversations.get(groupId);
        if (!group) {
            this.displaySystemMessage('Group not found');
            return 0;
        }
        if (!this._canSendGiftWraps()) {
            this.displaySystemMessage('Adding members requires a logged-in account');
            return 0;
        }
        if (!this._canAddMembers(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can add new members to this group.');
            return 0;
        }
        const skipped = [];
        let added = 0;
        for (const pk of [...new Set(pubkeys || [])].filter(Boolean)) {
            const g = this.groupConversations.get(groupId);
            if (!g) break;
            if (!g.members.includes(pk) && g.members.length >= this._gcMax()) {
                skipped.push(pk);
                continue;
            }
            if (await this.addMemberToGroup(groupId, pk)) added++;
        }
        if (skipped.length) {
            const g = this.groupConversations.get(groupId);
            const names = skipped.map(pk => (typeof this._personMask === 'function' && this._personMask(pk)) || this.getNymFromPubkey(pk)).join(', ');
            this.displaySystemMessage(this._gx("{group} is full, so these weren't added: {names}.", { group: g ? (typeof this._groupLabel === 'function' ? this._groupLabel(g) : (g.name || 'Group')) : 'Group', names }));
        }
        return added;
    },

    // Forwarded entries can't carry the original authors' signatures, so the receiver marks them unverified.
    async _sendGroupHistoryTo(groupId, memberPubkey) {
        const group = this.groupConversations.get(groupId);
        if (!group || group.shareHistory !== true) return;
        if (!this._canSendGiftWraps()) return;
        const list = this.pmMessages.get(this.getGroupConversationKey(groupId)) || [];
        const MAX_MSGS = 50;
        const MAX_JSON = 32000; // stay well under the NIP-44 plaintext cap
        const picked = [];
        for (let i = list.length - 1; i >= 0 && picked.length < MAX_MSGS; i--) {
            const m = list[i];
            if (!m || !m.content || m.isFileOffer) continue;
            if (!m.pubkey || !m.nymMessageId) continue;
            if (typeof this.isContentHidden === 'function' && this.isContentHidden(m)) continue;
            picked.push({
                p: m.pubkey,
                c: String(m.content).slice(0, 2000),
                t: Math.floor(m.created_at || 0),
                x: m.nymMessageId
            });
        }
        if (!picked.length) return;
        picked.reverse();
        let payload = picked;
        while (payload.length > 1 && JSON.stringify(payload).length > MAX_JSON) {
            payload = payload.slice(Math.ceil(payload.length / 4));
        }
        const now = Math.floor(Date.now() / 1000);
        const tags = [
            ['p', memberPubkey],
            ['g', groupId],
            ['subject', group.name],
            ['type', 'group-history'],
            ['x', this._generateSharedEventId()]
        ];
        const rumor = { kind: 14, created_at: now, tags, content: JSON.stringify(payload), pubkey: this.pubkey };
        await this._sendGiftWrapsAsync([memberPubkey], rumor, null, groupId);
    },

    // Accepts one blob per group, only from members, and only while our copy of the room is essentially empty.
    _handleGroupHistoryShare(rumor, groupId, senderPubkey) {
        const group = this.groupConversations.get(groupId);
        if (!group) {
            // History can outrun the add-member wrap that creates the group entry, so stash it briefly.
            if (!this._pendingGroupHistory) this._pendingGroupHistory = new Map();
            const nowMs = Date.now();
            for (const [gid, entry] of this._pendingGroupHistory) {
                if (nowMs - entry.stashedAt > 600000) this._pendingGroupHistory.delete(gid);
            }
            if (this._pendingGroupHistory.size < 8 && !this._pendingGroupHistory.has(groupId)) {
                this._pendingGroupHistory.set(groupId, { rumor, senderPubkey, stashedAt: nowMs });
            }
            return;
        }
        if (group.shareHistory !== true) return;
        if (group.historyReceived === true) return;
        const isMemberSender = group.createdBy === senderPubkey
            || (Array.isArray(group.members) && group.members.includes(senderPubkey));
        if (!isMemberSender) return;

        const groupConvKey = this.getGroupConversationKey(groupId);
        if (!this.pmMessages.has(groupConvKey)) this.pmMessages.set(groupConvKey, []);
        const list = this.pmMessages.get(groupConvKey);
        if (list.length > 3) return;

        let entries;
        try { entries = JSON.parse(rumor.content); } catch { return; }
        if (!Array.isArray(entries) || !entries.length) return;
        entries = entries.slice(0, 100);

        const existingIds = new Set(list.map(m => m.nymMessageId).filter(Boolean));
        const unknownPks = new Set();
        let added = 0;
        let shown = 0;
        for (const e of entries) {
            if (!e || typeof e !== 'object') continue;
            if (!/^[0-9a-f]{64}$/i.test(e.p || '')) continue;
            if (typeof e.c !== 'string' || !e.c) continue;
            if (!/^[0-9a-f]{64}$/i.test(e.x || '')) continue;
            if (typeof this._pmBlockState === 'function' && window.NymPmBlock && window.NymPmBlock.textHit(this._pmBlockState(), e.c)) continue;
            if (typeof this._pmBlockedHistoryAuthor === 'function' && this._pmBlockedHistoryAuthor(e.p)) continue;
            if (existingIds.has(e.x)) continue;
            if (this.deletedEventIds && (this.deletedEventIds.has(e.x)
                || this.deletedEventIds.has(`${e.p.toLowerCase()}:${e.x}`))) continue;
            if (this._isGroupModDeleted(groupId, e.x, `${e.p.toLowerCase()}:${e.x}`)) continue;
            const ts = Math.min(Math.floor(e.t || 0) || 0, Math.floor(Date.now() / 1000));
            if (ts <= 0) continue;
            existingIds.add(e.x);
            const senderPk = e.p.toLowerCase();
            if (!this.users.has(senderPk) && !(this.blockedUsers && this.blockedUsers.has(senderPk))) unknownPks.add(senderPk);
            const entry = {
                id: e.x,
                author: this.getNymFromPubkey(senderPk),
                pubkey: senderPk,
                content: e.c.slice(0, 4000),
                created_at: ts,
                _seq: ++this._msgSeq,
                timestamp: new Date(ts * 1000),
                isOwn: senderPk === this.pubkey,
                isPM: true,
                isGroup: true,
                groupId,
                conversationKey: groupConvKey,
                conversationPubkey: null,
                eventKind: 1059,
                isHistorical: true,
                senderVerified: false,
                nymMessageId: e.x
            };
            list.push(entry);
            added++;
            if (entry.isOwn || !(typeof this.isContentHidden === 'function' && this.isContentHidden(entry))) shown++;
        }
        if (!added) return;
        list.sort((a, b) => this._compareMessages(a, b));
        this.pmMessages.set(groupConvKey, list);
        group.historyReceived = true;
        this.channelDOMCache.delete(groupConvKey);
        this.persistPMMessages(groupConvKey);
        this._saveGroupConversations();
        this._debouncedNostrSettingsSave();
        for (const pk of [...unknownPks].slice(0, 20)) {
            try { this.fetchProfileDirect(pk); } catch (_) { }
        }
        if (this.inPMMode && this.currentGroup === groupId) {
            this.openGroup(groupId);
            if (shown > 0) {
                const sharerName = this.getNymFromPubkey(senderPubkey);
                this.displaySystemMessage(this.uiText(`{shown} earlier message{v2} shared by {sharerName}.`, { shown, v2: shown === 1 ? '' : 's', sharerName }), 'system', { feed: true, people: [senderPubkey] });
            }
        }
    },

    // After a long offline gap, send key-resync requests to members' real pubkeys since our ephemeral keys may be stale.

    // Returns the offline gap in seconds since the previous session's marker.
    _initLastOnlineTracking() {
        if (this._lastOnlineTrackingStarted) return this._offlineGapSec || 0;
        this._lastOnlineTrackingStarted = true;
        const nowSec = Math.floor(Date.now() / 1000);
        let stored = 0;
        try { stored = parseInt(localStorage.getItem('nym_last_online_ts'), 10) || 0; } catch (_) { }
        this._offlineGapSec = stored > 0 ? Math.max(0, nowSec - stored) : 0;
        const write = () => {
            try { localStorage.setItem('nym_last_online_ts', String(Math.floor(Date.now() / 1000))); } catch (_) { }
        };
        write();
        this._lastOnlineInterval = setInterval(write, 120000);
        return this._offlineGapSec;
    },

    // Called after DM catch-up; at most once per group per cooldown window.
    async _announceGroupEphemeralKey(groupId, opts) {
        if (!this._canSendGiftWraps()) return;
        let group = this.groupConversations.get(groupId);
        if (!group) return;
        let others = (group.members || []).filter(pk => pk !== this.pubkey);
        if (!others.length) return;
        if (!this._ephAnnounceTs) this._ephAnnounceTs = new Map();
        const nowMs = Date.now();
        if ((this._ephAnnounceTs.get(groupId) || 0) > nowMs - this.GROUP_RESYNC_COOLDOWN_SEC * 1000) return;
        const x = opts && opts.x;
        const wanted = () => this._ctrlWanted('invite', Math.floor(Date.now() / 1000), (opts && opts.ts) || 0, this._holdsGroupKey(groupId));
        if (x && (this._wasAnswered(groupId, x) || !wanted())) return;
        this._ephAnnounceTs.set(groupId, nowMs);
        if (x) {
            const pubkey = this.pubkey;
            await this._settleBeforeAnswer(groupId);
            if (this.pubkey !== pubkey || this._wasAnswered(groupId, x) || !wanted()) return;
            group = this.groupConversations.get(groupId);
            if (!group || (this.leftGroups && this.leftGroups.has(groupId))) return;
            others = (group.members || []).filter(pk => pk !== this.pubkey);
            if (!others.length) return;
        }
        const minted = !this._holdsGroupKey(groupId);
        const eph = this._ensureSelfEphemeralKey(groupId);
        const tags = others.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'key-resync']);
        tags.push(['resync_req', '1']);
        tags.push(['ephemeral_pk', eph.pk]);
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = {
            kind: 14, created_at: Math.floor(nowMs / 1000), tags, content: '', pubkey: this.pubkey
        };
        await this._sendGiftWrapsAsync(others, rumor, null, groupId, { forceRealPk: true });
        if (x || minted) {
            this._noteControlAnswered(groupId, x, (opts && opts.ts) || 0, minted, rumor.pubkey);
            return;
        }
        this._saveEphemeralKeys();
    },

    _repairMintedRowSoon(groupId) {
        if (!this._mintRepairs) this._mintRepairs = new Set();
        if (this._mintRepairs.has(groupId)) return;
        this._mintRepairs.add(groupId);
        setTimeout(() => {
            this._mintRepairs.delete(groupId);
            this._syncMintedGroupKey(groupId);
        }, 0);
    },

    _holdsGroupKey(groupId) {
        const ek = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId);
        return !!(ek && ek.self && ek.self.current);
    },

    async _maybeSendGroupKeyResyncs() {
        try {
            const gap = this._initLastOnlineTracking();
            if (!this.pubkey || !this._canSendGiftWraps()) return;
            if (gap < this.GROUP_RESYNC_OFFLINE_GAP_SEC) return;
            if (!this.groupConversations || this.groupConversations.size === 0) return;
            let cooldowns = {};
            try { cooldowns = JSON.parse(localStorage.getItem('nym_group_resync_ts') || '{}') || {}; } catch (_) { }
            const nowSec = Math.floor(Date.now() / 1000);
            let sentAny = false;
            const minted = [];
            for (const [groupId, group] of this.groupConversations) {
                if (this.leftGroups && this.leftGroups.has(groupId)) continue;
                const others = (group.members || []).filter(pk => pk !== this.pubkey);
                if (!others.length) continue;
                if ((cooldowns[groupId] || 0) > nowSec - this.GROUP_RESYNC_COOLDOWN_SEC) continue;
                cooldowns[groupId] = nowSec;
                if (sentAny || others.length > 8) {
                    await new Promise(res => setTimeout(res,
                        Math.floor(Math.random() * this.GROUP_RESYNC_JITTER_MS)));
                    const still = this.groupConversations.get(groupId);
                    if (!still || (this.leftGroups && this.leftGroups.has(groupId))) continue;
                }
                if (!this._holdsGroupKey(groupId)) minted.push(groupId);
                const eph = this._ensureSelfEphemeralKey(groupId);
                const tags = others.map(pk => ['p', pk]);
                tags.push(['g', groupId]);
                tags.push(['subject', group.name]);
                tags.push(['type', 'key-resync']);
                tags.push(['resync_req', '1']);
                tags.push(['ephemeral_pk', eph.pk]);
                tags.push(['x', this._generateSharedEventId()]);
                const rumor = { kind: 14, created_at: nowSec, tags, content: '', pubkey: this.pubkey };
                await this._sendGiftWrapsAsync(others, rumor, null, groupId, { forceRealPk: true });
                sentAny = true;
            }
            try { localStorage.setItem('nym_group_resync_ts', JSON.stringify(cooldowns)); } catch (_) { }
            if (sentAny) this._saveEphemeralKeys();
            for (const groupId of minted) this._syncMintedGroupKey(groupId);
        } catch (_) { }
    },

    // Wrapped to the key they just advertised; rate-limited per group+requester.
    async _maybeReplyKeyResync(groupId, senderPubkey, opts) {
        try {
            const ts = (opts && opts.ts) || 0;
            const x = (opts && opts.x) || null;
            const nowMs = Date.now();
            if (!this._ctrlFresh('resync', Math.floor(nowMs / 1000), ts)) return;
            if (x && this._wasAnswered(groupId, x)) return;
            const answerable = () => {
                const group = this.groupConversations.get(groupId);
                if (!group || !this._canSendGiftWraps()) return null;
                if (this.blockedUsers && this.blockedUsers.has(senderPubkey)) return null;
                if (this.leftGroups && this.leftGroups.has(groupId)) return null;
                const isMemberSender = group.createdBy === senderPubkey
                    || (Array.isArray(group.members) && group.members.includes(senderPubkey));
                if (!isMemberSender) return null;
                if (!Array.isArray(group.members) || !group.members.includes(this.pubkey)) return null;
                return group;
            };
            if (!answerable()) return;
            if (!this._keyResyncReplyTs) this._keyResyncReplyTs = new Map();
            const rlKey = `${groupId}:${senderPubkey}`;
            if ((this._keyResyncReplyTs.get(rlKey) || 0) > nowMs - 3600000) return;
            this._keyResyncReplyTs.set(rlKey, nowMs);
            const pubkey = this.pubkey;
            await this._settleBeforeAnswer(groupId);
            if (this.pubkey !== pubkey) return;
            if (x && this._wasAnswered(groupId, x)) return;
            if (this._keyAlreadyGiven(groupId, senderPubkey, opts && opts.announced)) { this._keyResyncReplyTs.delete(rlKey); return; }
            const group = answerable();
            if (!group) return;
            const minted = !this._holdsGroupKey(groupId);
            const eph = this._ensureSelfEphemeralKey(groupId);
            const nowSec = Math.floor(Date.now() / 1000);
            const tags = [
                ['p', senderPubkey],
                ['g', groupId],
                ['subject', group.name],
                ['type', 'key-resync'],
                ['ephemeral_pk', eph.pk],
                ['x', this._generateSharedEventId()]
            ];
            const rumor = { kind: 14, created_at: nowSec, tags, content: '', pubkey: this.pubkey };
            await this._sendGiftWrapsAsync([senderPubkey], rumor, null, groupId);
            this._noteControlAnswered(groupId, x, ts, minted, pubkey);
        } catch (_) { }
    },

    _noteKeyGiven(groupId, pubkeys, ephPk, realFor) {
        if (!ephPk || !this.pubkey) return;
        if (!this._ephKeyGiven) this._ephKeyGiven = new Map();
        const at = Date.now();
        for (const pk of pubkeys || []) {
            if (!pk || pk === this.pubkey) continue;
            const to = (realFor === true || realFor === pk) ? pk : this._getEncryptionPubkey(groupId, pk);
            this._ephKeyGiven.set(`${groupId}:${pk}`, { owner: this.pubkey, eph: ephPk, to, at });
        }
    },

    _keyAlreadyGiven(groupId, pk, announced) {
        const given = this._ephKeyGiven && this._ephKeyGiven.get(`${groupId}:${pk}`);
        if (!given || given.owner !== this.pubkey) return false;
        const ek = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId);
        const cur = ek && ek.self && ek.self.current && ek.self.current.pk;
        if (!cur || given.eph !== cur) return false;
        const age = Date.now() - given.at;
        if (!(age >= 0 && age <= 300000)) return false;
        return given.to === pk || (!!announced && given.to === announced);
    },

    _ctrlFresh(kind, nowSec, ts) {
        const limit = kind === 'join' ? CONTROL_ANSWERS.joinMaxAgeSec : CONTROL_ANSWERS.resyncMaxAgeSec;
        if (!(ts > 0)) return false;
        return nowSec - ts <= limit;
    },

    _ctrlWanted(kind, nowSec, ts, held) {
        if (kind === 'invite' && !held) return true;
        return this._ctrlFresh(kind, nowSec, ts);
    },

    _ctrlPickSelf(a, b) {
        return a <= b ? a : b;
    },

    _ctrlAdmitId(groupId, joiner, requestX) {
        const NT = window.NostrTools;
        const h = NT._sha256(new TextEncoder().encode(`nym-join-admit-v1:${groupId}:${joiner}:${requestX}`));
        return Array.from(h).map(b => b.toString(16).padStart(2, '0')).join('');
    },

    _ctrlCapped(m) {
        const byId = (p, q) => (p[0] < q[0] ? -1 : (p[0] > q[0] ? 1 : 0));
        const kept = Object.entries(m)
            .sort((p, q) => (q[1] - p[1]) || byId(p, q))
            .slice(0, CONTROL_ANSWERS.answeredMax)
            .sort(byId);
        const out = {};
        for (const [k, v] of kept) out[k] = v;
        return out;
    },

    _ctrlNoteAnswered(map, x, ts, nowSec) {
        const out = {};
        for (const [k, v] of Object.entries(map || {})) {
            if (typeof v === 'number' && nowSec - v <= CONTROL_ANSWERS.answeredKeepSec) out[k] = v;
        }
        out[x] = Math.max(out[x] || 0, ts);
        return this._ctrlCapped(out);
    },

    _ctrlMergeAnswered(a, b) {
        const out = {};
        for (const src of [a || {}, b || {}]) {
            for (const [k, v] of Object.entries(src)) {
                if (typeof v === 'number') out[k] = Math.max(out[k] || 0, v);
            }
        }
        return this._ctrlCapped(out);
    },

    _wasAnswered(groupId, x) {
        const ek = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId);
        return !!(ek && ek.answered && Object.prototype.hasOwnProperty.call(ek.answered, x));
    },

    _answerDelayMs() {
        return Math.floor(Math.random() * CONTROL_ANSWERS.jitterMs);
    },

    _answerSyncAllowed() {
        if (!this.pubkey || this._settingsRestoreUnreadable) return false;
        if (typeof isNostrLoggedIn === 'function' && !isNostrLoggedIn()) return false;
        if (!this._getApiHost || !this._getApiHost()) return false;
        return typeof this.settingsLoadFromD1 === 'function';
    },

    async _settleBeforeAnswer(groupId) {
        if (!this._answerSyncAllowed() || !this._settingsHydrated) return;
        const pubkey = this.pubkey;
        const wait = this._answerDelayMs(groupId);
        if (wait > 0) await new Promise(res => setTimeout(res, wait));
        if (this.pubkey !== pubkey) return;
        await this._readBeforeAnswer();
    },

    async _readBeforeAnswer() {
        if (!this._answerSyncAllowed() || !this._settingsHydrated) return;
        if (this._answerRead) {
            await this._answerRead;
            return;
        }
        const now = Date.now();
        if (now - (this._answerReadAt || 0) < 1000) return;
        this._answerReadAt = now;
        const run = Promise.resolve().then(() => this.settingsLoadFromD1({ delta: true })).catch(() => { });
        this._answerRead = run;
        try { await run; } finally { if (this._answerRead === run) this._answerRead = null; }
    },

    _noteControlAnswered(groupId, x, ts, minted, pubkey) {
        if (pubkey && this.pubkey !== pubkey) return;
        const ek = this._getGroupEphemeralKeys(groupId);
        const nowSec = Math.floor(Date.now() / 1000);
        if (minted && ek.self && ek.self.current) this._noteMinted(groupId, ek.self.current.pk);
        if (x) ek.answered = this._ctrlNoteAnswered(ek.answered, x, ts > 0 ? ts : nowSec, nowSec);
        this._saveEphemeralKeys();
        if (minted || x) this._syncMintedGroupKey(groupId);
        if (minted) this._settleMintedKey(groupId).catch(() => { });
    },

    _noteMinted(groupId, pk) {
        if (!this._answerMinted) this._answerMinted = new Map();
        if (!this._answerMintedAt) this._answerMintedAt = new Map();
        this._answerMinted.set(groupId, pk);
        this._answerMintedAt.set(groupId, { at: Math.floor(Date.now() / 1000), repaired: false });
        if (typeof this._saveEphemeralKeys === 'function') this._saveEphemeralKeys();
    },

    _settleDelayMs() {
        return CONTROL_ANSWERS.settleMs + Math.floor(Math.random() * CONTROL_ANSWERS.settleJitterMs);
    },

    _heldSelfKeys(groupId) {
        const self = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId)?.self;
        if (!self || !self.current) return [];
        return [self.current.pk, ...(self.prev || []).map((k) => k.pk)];
    },

    _noteD1Self(groupId, entry) {
        const self = entry && entry.self;
        const pk = self && self.current && self.current.pk;
        if (typeof pk !== 'string') return;
        if (!this._d1Self) this._d1Self = new Map();
        const pks = [pk, ...(Array.isArray(self.prev) ? self.prev : []).map((k) => k && k.pk).filter((x) => typeof x === 'string')];
        this._d1Self.set(groupId, { current: pk, pks });
    },

    async _settleMintedKey(groupId) {
        const pubkey = this.pubkey;
        let wrote = true;
        for (let i = 0; i < CONTROL_ANSWERS.settleRounds; i++) {
            await new Promise(res => setTimeout(res, this._settleDelayMs()));
            if (this.pubkey !== pubkey || !this._settingsHydrated || !this._answerSyncAllowed()) return;
            const before = this._heldSelfKeys(groupId);
            try { await this.settingsLoadFromD1({ delta: true }); } catch (_) { }
            if (this.pubkey !== pubkey) return;
            const held = this._heldSelfKeys(groupId);
            const d1 = this._d1Self && this._d1Self.get(groupId);
            const settled = held.every((pk) => before.includes(pk))
                && !!d1 && d1.current === held[0]
                && held.every((pk) => d1.pks.includes(pk));
            if (settled && !wrote) return;
            wrote = !settled;
            if (!settled) this._syncMintedGroupKey(groupId);
        }
    },

    _processPendingGroupHistory(groupId) {
        const pending = this._pendingGroupHistory && this._pendingGroupHistory.get(groupId);
        if (!pending) return;
        this._pendingGroupHistory.delete(groupId);
        try { this._handleGroupHistoryShare(pending.rumor, groupId, pending.senderPubkey); } catch (_) { }
    },

    _canSendGiftWraps() {
        return !!this.privkey || !!this._signerOps();
    },

    _recordGiftWrapId(sharedId, wrappedId, toSelf) {
        if (!sharedId || !wrappedId) return;
        if (toSelf) {
            if (!this._selfWrapIds) this._selfWrapIds = new Set();
            this._selfWrapIds.add(wrappedId);
            while (this._selfWrapIds.size > 5000) this._selfWrapIds.delete(this._selfWrapIds.values().next().value);
        }
        if (!this._giftWrapsForSharedId) this._giftWrapsForSharedId = new Map();
        let set = this._giftWrapsForSharedId.get(sharedId);
        if (!set) {
            set = new Set();
            this._giftWrapsForSharedId.set(sharedId, set);
        }
        set.add(wrappedId);
        if (this._giftWrapsForSharedId.size > 5000) {
            const firstKey = this._giftWrapsForSharedId.keys().next().value;
            this._giftWrapsForSharedId.delete(firstKey);
        }
    },

    // Archive every group rumor, including control events, so a new device can reconstruct group state.
    _isArchivableGroupRumor(rumor) {
        return !!rumor && (rumor.kind === 14 || rumor.kind === 7 || rumor.kind === 9735);
    },

    async _archiveGroupRumorSelf(rumor, expirationTs) {
        try {
            if (!this._isArchivableGroupRumor(rumor)) return;
            if (typeof this._pmArchiveAllowed !== 'function' || !this._pmArchiveAllowed()) return;
            let wrap = null;
            const fs = typeof this.fsKeyFor === 'function' ? this.fsKeyFor(this.pubkey) : null;
            if (fs) {
                wrap = await this.wrapAsSenderAsync({ sk: this.privkey, pubkey: this.pubkey }, rumor, this.pubkey, this.pqSelfKeyFor(), true, expirationTs, null, fs);
            } else if (this.privkey) {
                // Post-quantum whenever we are, or the archive becomes the weakest link.
                const selfKemPk = this.pqSelfKeyFor();
                wrap = selfKemPk
                    ? (this.pqSelfUsesPq2()
                        ? window.NymCrypto.pq2Nip59Wrap(rumor, this.privkey, this.pubkey, selfKemPk, expirationTs)
                        : window.NymCrypto.pqNip59Wrap(rumor, this.privkey, this.pubkey, selfKemPk, expirationTs))
                    : this.nip59WrapEvent(rumor, this.privkey, this.pubkey, expirationTs);
            } else if (this._signerOps()) {
                wrap = await this.signerWrapAsync(rumor, this.pubkey, this.pqSelfKeyFor(), this.pqSelfUsesPq2(), expirationTs);
            }
            if (wrap) this._archivePMEvent(wrap);
        } catch (_) { }
    },

    // opts.forceRealPk wraps to real pubkeys, for key-resync requests where ephemeral keys are suspect.
    _pqWrapKeyFor(pubkey) {
        if (pubkey === this.pubkey) return typeof this.pqSelfKeyFor === 'function' ? this.pqSelfKeyFor() : null;
        return this.pqGroupKeyFor(pubkey);
    },

    _pqWrapUsesPq2(pubkey) {
        if (pubkey === this.pubkey) return this.pqSelfUsesPq2();
        return this.pqGroupUsesPq2(pubkey);
    },

    async _sendGiftWrapsAsync(members, rumor, expirationTs, groupId = null, opts = {}) {
        if (groupId && typeof this._ensureOwnEphemeralSub === 'function') this._ensureOwnEphemeralSub();
        // Archive-only self copy so group messages also hydrate from D1.
        if (groupId) this._archiveGroupRumorSelf(rumor, expirationTs);

        const depositToD1 = (!!groupId || opts.deposit === true) && this._isArchivableGroupRumor(rumor);
        const W = (typeof window !== 'undefined' && window.NymWrapOutbox) || null;
        const rumorType = ((rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'type') || [])[1] || null;
        const resyncReq = (rumor.tags || []).some(t => Array.isArray(t) && t[0] === 'resync_req' && t[1] === '1');
        const tierFor = (pubkey) => (W ? W.wrapTier({
            kind: rumor.kind, type: rumorType, resyncReq, fanout: members.length,
            toNew: !!opts.newMember && pubkey === opts.newMember
        }) : 0);
        if (opts.newMember && members.includes(opts.newMember)) {
            members = [opts.newMember].concat(members.filter(pk => pk !== opts.newMember));
        }

        if (depositToD1 && typeof this.fsFreshenPeers === 'function') await this.fsFreshenPeers(members);
        const senderSk = this.privkey;
        const signer = senderSk ? null : this._signerOps();
        if (!senderSk && !signer) return 0;
        const sharedId = this.getNymMessageId(rumor);
        const selfPk = (opts.claim && opts.claim.pubkey) || this.pubkey;
        let pqCount = 0;
        let rootCount = 0;
        let toOthers = 0;
        const wrapOne = async (pubkey) => {
            try {
                const encryptTo = (groupId && !opts.forceRealPk && !(opts.newMember && pubkey === opts.newMember)) ? this._getEncryptionPubkey(groupId, pubkey) : pubkey;
                const memberKemPk = this._pqWrapKeyFor(pubkey);
                const usePq2 = memberKemPk ? this._pqWrapUsesPq2(pubkey) : false;
                const fs = usePq2 && typeof this.fsKeyFor === 'function' ? this.fsKeyFor(pubkey) : null;
                const wrapped = senderSk
                    ? (memberKemPk
                        ? await this.pqWrapForPeerAsync(usePq2, rumor, senderSk, encryptTo, memberKemPk, expirationTs, null, fs)
                        : await this.nip59WrapEventAsync(rumor, senderSk, encryptTo, expirationTs))
                    : await this.signerWrapAsync(rumor, encryptTo, memberKemPk, usePq2, expirationTs, null, null, fs);
                if (memberKemPk) {
                    pqCount++;
                    if (this.pqPeerIsRootSeeded(pubkey)) rootCount++;
                }
                const tier = tierFor(pubkey);
                if (opts.queuedDom && typeof this._anyRelayOpen === 'function' && !this._anyRelayOpen()) this._noteQueuedSend(wrapped.id, opts.queuedDom);
                this.sendDMToRelays(['EVENT', wrapped], { tier });
                if (pubkey !== selfPk) toOthers++;
                this._recordGiftWrapId(sharedId, wrapped.id);
                if (depositToD1) this._depositPMEvent(wrapped, tier);
            } catch (e) {
                console.warn('[GiftWrap] Wrap failed for', pubkey, e);
            }
        };

        const limit = signer && signer.kind === 'nip46' ? 4 : 8;
        const queue = members.slice();
        const workers = new Array(Math.min(limit, queue.length)).fill(0).map(async () => {
            while (queue.length) await wrapOne(queue.shift());
        });
        await Promise.all(workers);
        if (toOthers && typeof this._redactLater === 'function') this._redactLater(sharedId, opts.claim);
        if (groupId && sharedId) {
            this._recordGroupPqCoverage(sharedId, pqCount, members.length, rootCount);
        }
        return toOthers;
    },

    async sendGroupMessage(content, groupId, options = {}) {
        if (!content || !content.trim()) return false;
        if (!this._canSendGiftWraps()) {
            if (this._signerLogin() && this.nostrLoginMethod === 'nip46') this.displaySystemMessage(this.uiText("Your remote signer isn't connected, so this group message can't be signed. Reconnect it and try again."));
            else if (this._signerLogin()) this.displaySystemMessage(this.uiText("Your browser extension isn't available, so this group message can't be signed. Turn it on or unlock it and try again."));
            else this.displaySystemMessage('Group messages require a logged-in account');
            return false;
        }
        const claim = options.claim || (typeof this._claimChannelKey === 'function' ? this._claimChannelKey() : null);

        if (!this.groupConversations.get(groupId)) return false;
        const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };
        if (typeof this._gtGroupSendBlocked === 'function' && !options.gtChecked) {
            const loc = window.NymGroupTools && window.NymGroupTools.parseLocation(content);
            const liveUpdate = !!(loc && loc.kind !== 'pin' && loc.seq > 0);
            const blocked = liveUpdate ? null : this._gtGroupSendBlocked(content, groupId);
            if (blocked) {
                this.displaySystemMessage(blocked);
                return false;
            }
        }
        const nowMs = Date.now();
        const now = Math.floor(nowMs / 1000);

        const nymMessageId = this._generateSharedEventId();
        const fileOffer = options.fileOffer || null;
        const threadRoot = options.threadRoot || null;
        const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
            ? now + this.settings.dmTTLSeconds : null;

        const groupConvKey = this.getGroupConversationKey(groupId);
        if (!this.pmMessages.has(groupConvKey)) this.pmMessages.set(groupConvKey, []);
        const msg = {
            id: nymMessageId,
            author: me.nym,
            pubkey: me.pubkey,
            content,
            created_at: now,
            _ms: nowMs,
            _seq: ++this._msgSeq,
            timestamp: new Date(now * 1000),
            isOwn: true,
            isPM: true,
            isGroup: true,
            groupId,
            conversationKey: groupConvKey,
            conversationPubkey: null,
            eventKind: 1059,
            nymMessageId,
            threadRoot: threadRoot || undefined,
            expiresAt: expirationTs || undefined,
            senderVerified: true,
            pqEncrypted: false,
            isFileOffer: !!fileOffer,
            fileOffer,
            deliveryStatus: 'sending'
        };

        const groupList = this.pmMessages.get(groupConvKey);
        if (typeof this._msgListAdd === 'function') this._msgListAdd(groupList, msg);
        else { groupList.push(msg); groupList.sort((a, b) => this._compareMessages(a, b)); }
        if (groupList.length > this.pmStorageLimit) this.pmMessages.set(groupConvKey, this._storeTrim(groupList, this.pmStorageLimit, undefined, true));
        this.channelDOMCache.delete(groupConvKey);
        this.moveGroupToTop(groupId);

        if (this.inPMMode && this.currentGroup === groupId) {
            this.displayMessage(msg);
        }

        // Wait for reconnect catch-up so we have the latest ephemeral keys before encrypting.
        await this._dmCatchupReady;

        const group = this.groupConversations.get(groupId);
        if (!group) {
            this._groupSendingDrop(groupConvKey, msg);
            return false;
        }

        const tags = [['rh', this._rosterHash(groupId, group.members)]];
        tags.push(['g', groupId]);
        if (group.name) tags.push(['subject', group.name]);
        tags.push(['x', nymMessageId]);
        this._attachGroupMetaTags(tags, group, groupId);

        // Advertise the next ephemeral key in the rumor so recipients encrypt future messages to it.
        const nextEph = this._rotateSelfEphemeralKey(groupId);
        tags.push(['ephemeral_pk', nextEph.pk]);
        tags.push(['ms', String(nowMs)]);

        // NIP-30: declare any custom emoji shortcodes used in the message.
        tags.push(...this.customEmojiTagsForContent(content));
        if (typeof this.quoteTagsForContent === 'function') tags.push(...this.quoteTagsForContent(content));

        // NIP-92: imeta tags listing Blossom mirror URLs for any media in the message.
        if (typeof this.imetaTagsForContent === 'function') {
            tags.push(...this.imetaTagsForContent(content));
        }

        if (fileOffer) tags.push(['offer', JSON.stringify(fileOffer)]);

        // Thread reply marker (root's shared nymMessageId) inside the encrypted rumor; see threads.js.
        if (threadRoot) tags.push(['nymthread', threadRoot]);

        const rumor = { kind: 14, created_at: now, tags, content, pubkey: me.pubkey };

        this.persistPMMessages(groupConvKey);

        let reached = 0;
        try {
            reached = await this._sendGiftWrapsAsync(group.members, rumor, expirationTs, groupId, { queuedDom: nymMessageId, claim });
        } finally {
            if (!reached && (group.members || []).some((pk) => pk && pk !== me.pubkey)) this._groupSendingFail(groupConvKey, msg);
            else this._groupSendingSettle(groupConvKey, msg);
        }
        const failed = msg.deliveryStatus === 'failed';
        if (!failed) this._noteKeyGiven(groupId, group.members, nextEph.pk);
        // Post-quantum only if every member got a PQ wrap; one classical copy exposes the plaintext.
        const coverage = failed ? null : this.pqGroupCoverageFor(nymMessageId);
        if (coverage) {
            msg.pqEncrypted = coverage.total > 0 && coverage.pq === coverage.total;
            msg.pqRoot = msg.pqEncrypted && coverage.root === coverage.total && this.pqHasRoot();
            msg.pqCoverage = coverage;
            if (typeof this.refreshMessagePqBadge === 'function') {
                this.refreshMessagePqBadge(nymMessageId);
            }
        }
        this._saveEphemeralKeys();
        this._debouncedNostrSettingsSave(2000, { wanted: true });

        // Coalesced so rapid sends don't churn or drop refreshes.
        this._scheduleEphemeralSubRefresh();
        if (failed) return false;

        this.recordOwnActivity('send', claim);

        return true;
    },

    _groupSendingSettle(convKey, msg) {
        if (msg.deliveryStatus !== 'sending') return;
        msg.deliveryStatus = 'sent';
        const el = this.findMessageElementAnywhere(msg.nymMessageId || msg.id);
        const mark = el && el.querySelector('.delivery-status.sending');
        if (mark) mark.remove();
        this.persistPMMessages(convKey);
    },

    _groupSendingFail(convKey, msg) {
        if (msg.deliveryStatus !== 'sending') return;
        msg.deliveryStatus = 'failed';
        this._updateDeliveryStatusEl(msg.nymMessageId || msg.id, 'failed', msg.id);
        this.persistPMMessages(convKey);
    },

    _groupRetryFailed(eventId) {
        const groupId = this.currentGroup;
        if (!groupId || !this.groupConversations.get(groupId)) return false;
        const convKey = this.getGroupConversationKey(groupId);
        const list = this.pmMessages.get(convKey);
        const msg = Array.isArray(list) ? list.find((m) => m && m.id === eventId && m.isOwn && m.deliveryStatus === 'failed') : null;
        if (!msg || msg.pubkey !== this.pubkey) return false;
        this._groupSendingDrop(convKey, msg);
        this.persistPMMessages(convKey);
        this.sendGroupMessage(msg.content, groupId, { threadRoot: msg.threadRoot || null, fileOffer: msg.fileOffer || null });
        return true;
    },

    _groupSendingDrop(convKey, msg) {
        const list = this.pmMessages.get(convKey);
        const idx = Array.isArray(list) ? list.indexOf(msg) : -1;
        if (idx >= 0) {
            list.splice(idx, 1);
            if (this._msgIndex) this._msgIndex.delete(list);
        }
        this.channelDOMCache.delete(convKey);
        const el = this.findMessageElementAnywhere(msg.nymMessageId || msg.id);
        if (el) el.remove();
    },

    // Resolve a nym, nym#suffix, hex pubkey or npub to a hex pubkey.
    resolvePubkeyFromNym(nymInput) {
        const hit = this.lookupNymOrReport(nymInput);
        return hit && hit.pubkey ? hit.pubkey : null;
    },

    _groupLeaveNeedsNewOwner(groupId) {
        const g = this.groupConversations.get(groupId);
        return !!g && this._isGroupOwner(groupId, this.pubkey)
            && Array.isArray(g.members) && g.members.some(pk => pk !== this.pubkey);
    },

    async leaveGroup(groupId, opts = {}) {
        const group = this.groupConversations.get(groupId);
        let leaveAt = Math.floor(Date.now() / 1000);
        if (group && !opts.quiet && this._groupLeaveNeedsNewOwner(groupId)) {
            const next = opts.newOwner;
            if (!next) return false;
            if (next === this.pubkey || !group.members.includes(next)) {
                this.displaySystemMessage(this.uiText("Couldn't transfer ownership, so you're still in the group."));
                return false;
            }
            let handedAt = 0;
            try { handedAt = await this.transferOwner(next, { groupId }); } catch (_) { handedAt = 0; }
            if (!handedAt) {
                this.displaySystemMessage(this.uiText("Couldn't transfer ownership, so you're still in the group."));
                return false;
            }
            leaveAt = Math.max(leaveAt, handedAt + 1);
        }

        if (group && !opts.quiet && this._canSendGiftWraps()) {
            const otherMembers = group.members.filter(pk => pk !== this.pubkey);
            if (otherMembers.length > 0) {
                const now = leaveAt;
                const leaveContent = `${String(this.nym || 'nym').replace(/#[0-9a-f]{4}$/i, '')}#${this.getPubkeySuffix(this.pubkey)} left the group.`;
                const tags = group.members.map(pk => ['p', pk]);
                tags.push(['g', groupId]);
                tags.push(['subject', group.name]);
                tags.push(['type', 'group-leave']);
                tags.push(['x', this._generateSharedEventId()]);
                const rumor = { kind: 14, created_at: now, tags, content: leaveContent, pubkey: this.pubkey };
                await this._sendGiftWrapsAsync(otherMembers, rumor, null, groupId);
            }
        }
        this.leftGroups.add(groupId);
        if (!this.leftGroupTimes) this.leftGroupTimes = new Map();
        this.leftGroupTimes.set(groupId, Math.floor(Date.now() / 1000));
        this._saveLeftGroups();
        if (group && typeof this._giNoteLeft === 'function') this._giNoteLeft(groupId, { createdBy: group.createdBy, mods: Array.isArray(group.mods) ? group.mods.slice() : [] }).catch(() => { });
        try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(this.leftGroupTimes))); } catch { }
        const groupConvKeyForRead = this.getGroupConversationKey(groupId);
        if (this.channelLastRead) this.channelLastRead.set(groupConvKeyForRead, Math.floor(Date.now() / 1000));
        if (this.unreadCounts) this.unreadCounts.delete(groupConvKeyForRead);
        if (typeof this._persistUnreadCounts === 'function') this._persistUnreadCounts(true);

        this.groupEphemeralKeys.delete(groupId);
        this._saveEphemeralKeys();
        if (typeof this._clearGroupSyncData === 'function') this._clearGroupSyncData(groupId);
        if (typeof this._cvTakeColumn === 'function') this._cvTakeColumn(groupConvKeyForRead);

        try { localStorage.removeItem(`nym_groups_${this.pubkey}`); } catch (_) { }
        if (typeof this._vcForget === 'function') this._vcForget('group-' + groupId);
        this.groupConversations.delete(groupId);
        if (typeof this._callGroupRemoved === 'function') this._callGroupRemoved(groupId);
        this._saveGroupConversations();

        const groupConvKey = this.getGroupConversationKey(groupId);
        this.pmMessages.delete(groupConvKey);
        this.channelDOMCache.delete(groupConvKey);
        if (typeof this._cacheDelete === 'function') this._cacheDelete('pms', groupConvKey);
        const pmList = document.getElementById('pmList');
        const item = pmList?.querySelector(`[data-group-id="${groupId}"]`);
        if (item) item.remove();
        if (this.currentGroup === groupId) {
            this.currentGroup = null;
            this.inPMMode = false;
            const fallback = this.currentChannel || 'nymchat';
            this.switchChannel(fallback, fallback);
        }
        this.updateViewMoreButton('pmList');
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        return true;
    },

    async deleteGroup(groupId) {
        if (this._groupLeaveNeedsNewOwner(groupId)) {
            this.groupCtxPickOwnerToLeave(groupId);
            return;
        }
        if (!(await window.showAppConfirm('Leave and delete this group conversation?', { danger: true, okLabel: 'Leave' }))) return;
        this.leaveGroup(groupId);
    },

    // /kick removes membership; the user can be re-invited by anyone.
    async kickFromGroup(pubkey) {
        return this._removeFromGroup(pubkey, { ban: false });
    },

    // Only the owner can re-admit a banned member.
    async banFromGroup(pubkey) {
        return this._removeFromGroup(pubkey, { ban: true });
    },

    async _removeFromGroup(pubkey, { ban }) {
        this.closeContextMenu();
        const groupId = this.currentGroup;
        if (!groupId || !this._canSendGiftWraps()) return;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canModerate(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner, an admin or a moderator can remove members.');
            return;
        }
        if (!group.members.includes(pubkey)) return;
        if (!this._isGroupOwner(groupId, this.pubkey) && !this._outranks(groupId, this.pubkey, pubkey)) {
            this.displaySystemMessage("You can't remove someone at or above your own role.");
            return;
        }

        await this._fetchShownProfile(pubkey);

        const kickedName = this.getNymFromPubkey(pubkey);
        const kickerName = this.getNymFromPubkey(this.pubkey);
        const content = ban
            ? `${kickedName} was banned by ${kickerName}.`
            : `${kickedName} was removed by ${kickerName}.`;
        const now = Math.floor(Date.now() / 1000);
        const nymMessageId = this._generateSharedEventId();

        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-remove-member']);
        tags.push(['kick', pubkey]);
        if (ban) tags.push(['ban', '1']);
        tags.push(['x', nymMessageId]);
        const rumor = { kind: 14, created_at: now, tags, content, pubkey: this.pubkey };

        await this._sendGiftWrapsAsync(group.members, rumor, null, groupId);

        const ek = this.groupEphemeralKeys.get(groupId);
        if (ek) { delete ek.members[pubkey]; this._saveEphemeralKeys(); }
        group.members = group.members.filter(pk => pk !== pubkey);
        this._gcNoteRemoved(group, pubkey, now);
        if (Array.isArray(group.mods)) group.mods = group.mods.filter(pk => pk !== pubkey);
        if (Array.isArray(group.admins)) group.admins = group.admins.filter(pk => pk !== pubkey);
        if (ban) {
            if (!Array.isArray(group.banned)) group.banned = [];
            if (!group.banned.includes(pubkey)) group.banned.push(pubkey);
        }
        this._appendModLog(group, { type: ban ? 'ban' : 'kick', actor: this.pubkey, target: pubkey });
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.updateGroupConversationUI(groupId);
        this.openGroup(groupId);
        const noticeText = ban
            ? this.uiText('{kickedName} was banned by {kickerName}.', { kickedName, kickerName })
            : this.uiText('{kickedName} was removed by {kickerName}.', { kickedName, kickerName });
        this._storeGroupNotice(groupId, {
            key: nymMessageId, ts: now, type: ban ? 'ban' : 'remove', target: pubkey, actor: this.pubkey, people: [pubkey],
            content: noticeText, quiet: true
        });
        this.displaySystemMessage(noticeText, 'system', { feed: true, people: [pubkey] });
    },

    _storeGroupNotice(groupId, n) {
        if (!this.groupConversations.has(groupId) || this.leftGroups.has(groupId)) return null;
        const convKey = this.getGroupConversationKey(groupId);
        const list = this.pmMessages.get(convKey) || [];
        const id = 'notice-' + n.key;
        if (list.some((m) => m.id === id)) return null;
        const sec = Math.floor(n.ts || 0) || Math.floor(Date.now() / 1000);
        const msg = {
            id, isNotice: true, notice: { type: n.type, target: n.target, actor: n.actor }, people: n.people || [],
            content: n.content, author: '', pubkey: '', created_at: sec, timestamp: new Date(sec * 1000),
            isPM: true, isGroup: true, groupId, conversationKey: convKey, isOwn: false, isHistorical: !!n.historical
        };
        if (typeof this._msgListAdd === 'function') this._msgListAdd(list, msg);
        else { list.push(msg); list.sort((a, b) => this._compareMessages(a, b)); }
        this.pmMessages.set(convKey, list);
        this.persistPMMessages(convKey);
        if (!n.quiet && this.inPMMode && this.currentGroup === groupId) this.displayMessage(msg);
        return msg;
    },

    // Owner-only; does not re-invite the user.
    async unbanFromGroup(pubkey) {
        const groupId = this.currentGroup;
        if (!groupId) return;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canModerate(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or a moderator can unban users.');
            return;
        }
        if (!Array.isArray(group.banned) || !group.banned.includes(pubkey)) {
            this.displaySystemMessage('That user is not banned.');
            return;
        }
        group.banned = group.banned.filter(pk => pk !== pubkey);
        this._appendModLog(group, { type: 'unban', actor: this.pubkey, target: pubkey });
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._fetchShownProfile(pubkey);
        const targetName = this.getNymFromPubkey(pubkey);
        const actorName = this.getNymFromPubkey(this.pubkey);
        if (this._canSendGiftWraps()) {
            const now = Math.floor(Date.now() / 1000);
            const recipients = [...new Set([...group.members, pubkey])]
                .filter(pk => pk !== this.pubkey);
            const tags = recipients.map(pk => ['p', pk]);
            tags.push(['g', groupId]);
            tags.push(['subject', group.name]);
            tags.push(['type', 'group-unban']);
            tags.push(['unban', pubkey]);
            tags.push(['x', this._generateSharedEventId()]);
            const rumor = {
                kind: 14,
                created_at: now,
                tags,
                content: `${actorName} unbanned ${targetName} from "${group.name}".`,
                pubkey: this.pubkey
            };
            if (recipients.length) {
                await this._sendGiftWrapsAsync(recipients, rumor, null, groupId);
            }
        }
        this.updateGroupConversationUI(groupId);
        this.displaySystemMessage(this.uiText(`@{targetName} was unbanned. They can be re-invited.`, { targetName }), 'system', { feed: true, people: [pubkey] });
    },

    async promoteModerator(pubkey) { return this._sendGroupRoleChange('group-promote-mod', pubkey); },
    async revokeModerator(pubkey) { return this._sendGroupRoleChange('group-revoke-mod', pubkey); },
    async promoteAdmin(pubkey) { return this._sendGroupRoleChange('group-promote-admin', pubkey); },
    async revokeAdmin(pubkey) { return this._sendGroupRoleChange('group-revoke-admin', pubkey); },

    async _sendGroupRoleChange(type, pubkey) {
        this.closeContextMenu();
        const spec = GROUP_ROLE_EVENTS[type];
        const groupId = this.currentGroup;
        if (!groupId || !this._canSendGiftWraps()) return;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const roleWord = spec.list === 'admins' ? 'admin' : 'moderator';
        if (spec.ownerOnly && !this._isGroupOwner(groupId, this.pubkey)) {
            this.displaySystemMessage(this.uiText(`Only the group owner can {v1} {roleWord}s.`, { v1: spec.grant ? 'assign' : 'revoke', roleWord }));
            return;
        }
        if (!spec.ownerOnly && !this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage(this.uiText(`Only the group owner or an admin can {v1} {roleWord}s.`, { v1: spec.grant ? 'assign' : 'revoke', roleWord }));
            return;
        }
        if (pubkey === this.pubkey) {
            this.displaySystemMessage("You can't change your own role.");
            return;
        }
        if (!group.members.includes(pubkey)) {
            this.displaySystemMessage('That user is not a member of this group.');
            return;
        }
        const holds = Array.isArray(group[spec.list]) && group[spec.list].includes(pubkey);
        if (spec.grant && holds) {
            this.displaySystemMessage(this.uiText(`That user is already {v1} {roleWord}.`, { v1: roleWord === 'admin' ? 'an' : 'a', roleWord }));
            return;
        }
        if (!spec.grant && !holds) {
            this.displaySystemMessage(this.uiText(`That user is not {v1} {roleWord}.`, { v1: roleWord === 'admin' ? 'an' : 'a', roleWord }));
            return;
        }
        if (!this._roleEventAuthorized(groupId, spec, this.pubkey, pubkey)) {
            this.displaySystemMessage(`You can't change that member's role.`);
            return;
        }

        await this._fetchShownProfile(pubkey);
        const targetName = this.getNymFromPubkey(pubkey);
        const actorName = this.getNymFromPubkey(this.pubkey);
        const content = spec.grant
            ? `${targetName} was ${spec.verb} by ${actorName}.`
            : `${targetName}${spec.verb} by ${actorName}.`;
        const now = Math.floor(Date.now() / 1000);

        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', type]);
        tags.push([spec.tag, pubkey]);
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = { kind: 14, created_at: now, tags, content, pubkey: this.pubkey };

        await this._sendGiftWrapsAsync(group.members, rumor, null, groupId);

        if (!Array.isArray(group[spec.list])) group[spec.list] = [];
        if (spec.grant) {
            if (!group[spec.list].includes(pubkey)) group[spec.list].push(pubkey);
            if (spec.list === 'admins' && Array.isArray(group.mods)) {
                group.mods = group.mods.filter(pk => pk !== pubkey);
            }
        } else {
            group[spec.list] = group[spec.list].filter(pk => pk !== pubkey);
        }
        this._appendModLog(group, { type: spec.log, actor: this.pubkey, target: pubkey });
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.updateGroupConversationUI(groupId);
        this.displaySystemMessage(this._groupRoleFeedLine(spec, targetName, actorName), 'system', { feed: true, people: [pubkey] });
    },

    _groupRoleFeedLine(spec, target, actor) {
        const args = { target, actor };
        if (spec.log === 'promote-admin') return this.uiText('{target} was promoted to admin by {actor}.', args);
        if (spec.log === 'revoke-admin') return this.uiText("{target}'s admin role was revoked by {actor}.", args);
        if (spec.log === 'promote') return this.uiText('{target} was promoted to moderator by {actor}.', args);
        return this.uiText("{target}'s moderator role was revoked by {actor}.", args);
    },


    async transferOwner(pubkey, opts = {}) {
        this.closeContextMenu();
        const groupId = opts.groupId || this.currentGroup;
        if (!groupId || !this._canSendGiftWraps()) return 0;
        const group = this.groupConversations.get(groupId);
        if (!group) return 0;
        if (!this._isGroupOwner(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the current owner can transfer ownership.');
            return 0;
        }
        if (!group.members.includes(pubkey)) {
            this.displaySystemMessage('That user is not a member of this group.');
            return 0;
        }
        if (pubkey === this.pubkey) return 0;

        await this._fetchShownProfile(pubkey);
        const targetName = this.getNymFromPubkey(pubkey);
        const actorName = this.getNymFromPubkey(this.pubkey);
        const content = `${actorName} transferred group ownership to ${targetName}.`;
        const now = Math.floor(Date.now() / 1000);

        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-transfer-owner']);
        tags.push(['owner', pubkey]);
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = { kind: 14, created_at: now, tags, content, pubkey: this.pubkey };

        await this._sendGiftWrapsAsync(group.members, rumor, null, groupId);

        const priorOwnerSelf = group.createdBy;
        group.createdBy = pubkey;
        if (Array.isArray(group.mods)) group.mods = group.mods.filter(pk => pk !== pubkey);
        if (!Array.isArray(group.admins)) group.admins = [];
        group.admins = group.admins.filter(pk => pk !== pubkey);
        if (priorOwnerSelf && group.members.includes(priorOwnerSelf) && !group.admins.includes(priorOwnerSelf)) {
            group.admins.push(priorOwnerSelf);
        }
        this._appendModLog(group, { type: 'transfer', actor: this.pubkey, target: pubkey });
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        if (this.inPMMode && this.currentGroup === groupId) {
            this.displaySystemMessage(this.uiText('{actor} transferred group ownership to {target}.', { actor: actorName, target: targetName }), 'system', { feed: true, people: [pubkey] });
        }
        return now;
    },

    async _broadcastGroupMetadata(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group || !this._canSendGiftWraps()) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can change group settings.');
            return;
        }
        // Send only to other members; echoing to ourselves would surface a blank message.
        const others = group.members.filter(pk => pk !== this.pubkey);
        if (!others.length) return;
        const now = group.metaUpdatedAt || Math.floor(Date.now() / 1000);
        const tags = others.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-metadata']);
        tags.push(['banner', group.banner || '']);
        tags.push(['avatar', group.avatar || '']);
        tags.push(['description', group.description || '']);
        tags.push(['allow_invites', group.allowMemberInvites === false ? '0' : '1']);
        tags.push(['invite_enabled', group.inviteEnabled ? '1' : '0']);
        tags.push(['invite_epoch', String(group.inviteEpoch || 0)]);
        tags.push(['share_history', group.shareHistory === true ? '1' : '0']);
        if (typeof this._gtMetaTags === 'function') tags.push(...this._gtMetaTags(group));
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = { kind: 14, created_at: now, tags, content: '', pubkey: this.pubkey };
        await this._sendGiftWrapsAsync(others, rumor, null, groupId);
    },

    _attachGroupMetaTags(tags, group, groupId) {
        if (!group || !this._canAdminister(groupId, this.pubkey)) return;
        if (group.metaUpdatedBy && group.metaUpdatedBy !== this.pubkey) return;
        const metaTs = group.metaUpdatedAt || 0;
        if (!metaTs) return;
        if (Math.floor(Date.now() / 1000) - metaTs > this.GROUP_META_PIGGYBACK_WINDOW) return;
        tags.push(['meta_ts', String(metaTs)]);
        tags.push(['banner', group.banner || '']);
        tags.push(['avatar', group.avatar || '']);
        tags.push(['description', group.description || '']);
        tags.push(['allow_invites', group.allowMemberInvites === false ? '0' : '1']);
        tags.push(['invite_enabled', group.inviteEnabled ? '1' : '0']);
        tags.push(['invite_epoch', String(group.inviteEpoch || 0)]);
        tags.push(['share_history', group.shareHistory === true ? '1' : '0']);
        if (typeof this._gtMetaTags === 'function') tags.push(...this._gtMetaTags(group));
    },

    // Prefer the shared 'x' tag id (identical across members' wraps), falling back to the rumor id.
    _modEventKey(rumor) {
        const xTag = (rumor?.tags || []).find(t => Array.isArray(t) && t[0] === 'x' && t[1]);
        return (xTag && xTag[1]) || (rumor && rumor.id) || null;
    },

    // Ordered per target pubkey, since relays deliver distinct mod events out of order; targetless events keep the global gate.
    _isStaleModEvent(grp, rumor, targetPubkey) {
        if (!grp) return false;
        const key = this._modEventKey(rumor);
        if (key && Array.isArray(grp.modSeenIds) && grp.modSeenIds.includes(key)) return true;
        const ts = Math.floor(rumor.created_at || 0);
        if (targetPubkey) {
            const last = (grp.modTsByTarget && grp.modTsByTarget[targetPubkey]) || 0;
            return ts < last;
        }
        const last = grp.lastModTs || 0;
        if (ts < last) return true;
        const evId = rumor && rumor.id;
        if (ts === last && evId && grp.lastModEventId && evId === grp.lastModEventId) return true;
        return false;
    },

    _recordModEvent(grp, rumor, targetPubkey) {
        if (!grp) return;
        const nowSec = Math.floor(Date.now() / 1000);
        const ts = Math.min(Math.floor(rumor.created_at || 0), nowSec + 300);
        const key = this._modEventKey(rumor);
        if (key) {
            if (!Array.isArray(grp.modSeenIds)) grp.modSeenIds = [];
            if (!grp.modSeenIds.includes(key)) {
                grp.modSeenIds.push(key);
                if (grp.modSeenIds.length > 100) grp.modSeenIds = grp.modSeenIds.slice(-100);
            }
        }
        if (targetPubkey) {
            this._bumpModTargetTs(grp, targetPubkey, ts);
        }
        if (ts >= (grp.lastModTs || 0)) {
            grp.lastModTs = ts;
            const evId = rumor && rumor.id;
            if (evId) grp.lastModEventId = evId;
        }
    },

    // Also used when a member is re-added, so a replayed earlier kick can't remove them again.
    _bumpModTargetTs(grp, targetPubkey, ts) {
        if (!grp || !targetPubkey) return;
        if (!grp.modTsByTarget) grp.modTsByTarget = {};
        if (ts >= (grp.modTsByTarget[targetPubkey] || 0)) {
            grp.modTsByTarget[targetPubkey] = ts;
        }
        const keys = Object.keys(grp.modTsByTarget);
        if (keys.length > 200) {
            // Keep the most recent 200 entries bounded by churn.
            keys.sort((a, b) => grp.modTsByTarget[a] - grp.modTsByTarget[b]);
            for (const k of keys.slice(0, keys.length - 200)) delete grp.modTsByTarget[k];
        }
    },

    _applyGroupMetadataTags(rumor, groupId, senderPubkey, metaTs, deliberate) {
        const grp = this.groupConversations.get(groupId);
        if (!grp) return false;
        const senderIsOwner = grp.createdBy === senderPubkey;
        const senderIsAdmin = Array.isArray(grp.admins) && grp.admins.includes(senderPubkey);
        if (!senderIsOwner && !senderIsAdmin) return false;
        if (!metaTs) return false;
        const curTs = grp.metaUpdatedAt || 0;
        if (metaTs < curTs) return false;
        if (metaTs === curTs && (grp.metaUpdatedBy || '') > senderPubkey) return false;
        const tag = (k) => (rumor.tags || []).find(t => Array.isArray(t) && t[0] === k);
        const subjectTag = tag('subject');
        const bannerTag = tag('banner');
        const avatarTag = tag('avatar');
        const descTag = tag('description');
        const allowInvTag = tag('allow_invites');
        const inviteEnabledTag = tag('invite_enabled');
        const inviteEpochTag = tag('invite_epoch');
        const shareHistTag = tag('share_history');
        const metaBefore = this._groupMetaSnapshot(grp);
        const T = window.NymGroupTools;
        const guarded = {
            name: subjectTag ? T.guardName(subjectTag[1]) : null,
            avatar: avatarTag ? T.guardUrl(avatarTag[1]) : null,
            banner: bannerTag ? T.guardUrl(bannerTag[1]) : null,
            description: descTag ? T.guardDescription(descTag[1]) : null
        };
        let changed = false;
        if (guarded.name && guarded.name !== grp.name) { grp.name = guarded.name; changed = true; }
        if (guarded.banner !== null) {
            const newBanner = guarded.banner || null;
            if (newBanner !== (grp.banner || null)) { grp.banner = newBanner; changed = true; }
        }
        if (guarded.avatar !== null) {
            const newAvatar = guarded.avatar || null;
            if (newAvatar !== (grp.avatar || null)) { grp.avatar = newAvatar; changed = true; }
        }
        if (guarded.description !== null) {
            const newDesc = guarded.description || null;
            if (newDesc !== (grp.description || null)) { grp.description = newDesc; changed = true; }
        }
        if (allowInvTag) {
            const newAllow = allowInvTag[1] !== '0';
            if (newAllow !== (grp.allowMemberInvites !== false)) { grp.allowMemberInvites = newAllow; changed = true; }
        }
        if (inviteEnabledTag) {
            const newEnabled = inviteEnabledTag[1] === '1';
            if (newEnabled !== !!grp.inviteEnabled) { grp.inviteEnabled = newEnabled; changed = true; }
        }
        if (inviteEpochTag) {
            const newEpoch = parseInt(inviteEpochTag[1], 10) || 0;
            if (newEpoch !== (grp.inviteEpoch || 0)) { grp.inviteEpoch = newEpoch; changed = true; }
        }
        if (shareHistTag) {
            const newShare = shareHistTag[1] === '1';
            if (newShare !== (grp.shareHistory === true)) { grp.shareHistory = newShare; changed = true; }
        }
        if (typeof this._gtApplyMetaTags === 'function' && this._gtApplyMetaTags(grp, rumor, metaTs)) changed = true;
        let confirmed = false;
        for (const f of ['name', 'avatar', 'banner', 'description']) {
            const v = guarded[f];
            if (deliberate === true && v && metaBefore[f] && v === metaBefore[f] && this._confirmGroupMetaBy(grp, f, senderPubkey)) confirmed = true;
        }
        if (confirmed && !changed) {
            this.groupConversations.set(groupId, grp);
            this.updateGroupConversationUI(groupId);
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave();
        }
        if (changed) {
            this._stampGroupMeta(grp, senderPubkey, metaTs, metaBefore);
            this.groupConversations.set(groupId, grp);
            this.updateGroupConversationUI(groupId);
            this._saveGroupConversations();
            this._debouncedNostrSettingsSave();
            if (this.inPMMode && this.currentGroup === groupId) this.openGroup(groupId);
        }
        return changed;
    },

    // Single-line: strip control chars, collapse whitespace, cap at 2x nickname length.
    sanitizeGroupName(name) {
        return window.NymGroupTools.guardName(String(name || '')) || '';
    },

    // Multi-line: keep newlines, strip other control chars, cap at user-bio length.
    sanitizeGroupDescription(description) {
        return window.NymGroupTools.guardDescription(String(description || '')) || '';
    },

    async setGroupName(groupId, name) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can rename the group.');
            return;
        }
        const trimmed = this.sanitizeGroupName(name);
        if (!trimmed || trimmed === group.name) return;
        const before = this._groupMetaSnapshot(group);
        group.name = trimmed;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)), before);
        this.groupConversations.set(groupId, group);
        this.updateGroupConversationUI(groupId);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        if (this.inPMMode && this.currentGroup === groupId) this.openGroup(groupId);
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage(this.uiText(`Group renamed to "{trimmed}".`, { trimmed }));
    },

    async setGroupDescription(groupId, description) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can change the description.');
            return;
        }
        const trimmed = this.sanitizeGroupDescription(description) || null;
        if (trimmed === (group.description || null)) return;
        const before = this._groupMetaSnapshot(group);
        group.description = trimmed;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)), before);
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage('Group description updated.');
    },

    async setGroupAllowMemberInvites(groupId, allow) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can change this setting.');
            return;
        }
        const next = !!allow;
        if (next === (group.allowMemberInvites !== false)) return;
        group.allowMemberInvites = next;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)));
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage(next
            ? 'Group members can now add new users.'
            : 'Only the group owner, admins and moderators can add new users now.');
    },

    // Any member who adds someone needs to know this setting, so it propagates.
    async setGroupShareHistory(groupId, enabled) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can change this setting.');
            return;
        }
        const next = !!enabled;
        if (next === (group.shareHistory === true)) return;
        group.shareHistory = next;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)));
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage(next
            ? 'New members will now receive recent chat history when they join.'
            : 'New members will no longer receive chat history.');
    },

    async setGroupInviteEnabled(groupId, enabled) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can change this setting.');
            return;
        }
        const next = !!enabled;
        if (next === !!group.inviteEnabled) return;
        group.inviteEnabled = next;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)));
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage(next
            ? 'Joining via invite link is now enabled.'
            : 'Joining via invite link is now disabled.');
    },

    // Owner-only: rotate the invite epoch to revoke every outstanding link.
    async rotateGroupInviteEpoch(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner or an admin can reset the invite link.');
            return;
        }
        group.inviteEpoch = (group.inviteEpoch || 0) + 1;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)));
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        await this._broadcastGroupMetadata(groupId);
        this.displaySystemMessage('Previous invite links revoked. A new link is now active.');
    },

    async _applyGroupImage(groupId, kind, url) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const before = this._groupMetaSnapshot(group);
        group[kind] = url;
        this._stampGroupMeta(group, this.pubkey, this._nextGroupMetaTs(group, Math.floor(Date.now() / 1000)), before);
        this.groupConversations.set(groupId, group);
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        if (kind === 'avatar') this.updateGroupConversationUI(groupId);
        if (this.inPMMode && this.currentGroup === groupId) this.openGroup(groupId);
        await this._broadcastGroupMetadata(groupId);
    },

    async _setGroupImage(groupId, kind, file) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canAdminister(groupId, this.pubkey)) {
            this.displaySystemMessage(this.uiText(`Only the group owner can change the {kind}.`, { kind }));
            return;
        }
        const MN = window.NymMediaNotes;
        const cap = MN && MN.PROFILE_IMAGE_LIMITS ? MN.PROFILE_IMAGE_LIMITS[kind === 'avatar' ? 'avatar' : 'banner'] : 0;
        if (cap && file && file.size > cap) {
            const text = typeof this.uiText === 'function' ? this.uiText('Image must be under {cap}MB (this image is {actual}MB).') : 'Image must be under {cap}MB (this image is {actual}MB).';
            this.displaySystemMessage(text.split('{cap}').join(String(cap / (1024 * 1024))).split('{actual}').join((file.size / (1024 * 1024)).toFixed(1)));
            return;
        }
        try {
            file = await this._profileImageFile(file);
            const { url } = await this._uploadFileWithProgress(file, `Uploading group ${kind}…`);
            await this._applyGroupImage(groupId, kind, url);
            this.displaySystemMessage(this.uiText(`Group {kind} updated.`, { kind }));
        } catch (error) {
            if (!(error && error.name === 'AbortError')) this.displaySystemMessage(this.uiText('Failed to upload {kind}: {error}', { kind, error: error?.message || error }));
        }
    },

    async _clearGroupImage(groupId, kind) {
        const group = this.groupConversations.get(groupId);
        if (!group || !this._canAdminister(groupId, this.pubkey)) return;
        await this._applyGroupImage(groupId, kind, null);
        this.displaySystemMessage(this.uiText(`Group {kind} removed.`, { kind }));
    },

    uploadGroupBanner(groupId, file) { return this._setGroupImage(groupId, 'banner', file); },
    removeGroupBanner(groupId) { return this._clearGroupImage(groupId, 'banner'); },
    uploadGroupAvatar(groupId, file) { return this._setGroupImage(groupId, 'avatar', file); },
    removeGroupAvatar(groupId) { return this._clearGroupImage(groupId, 'avatar'); },

    async modDeleteGroupMessage(messageId, authorPubkey) {
        this.closeContextMenu();
        const groupId = this.currentGroup;
        if (!groupId || !this._canSendGiftWraps()) return;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (!this._canModerate(groupId, this.pubkey)) {
            this.displaySystemMessage('Only the group owner, an admin or a moderator can delete messages.');
            return;
        }
        if (!messageId) return;
        const msg = this._findGroupMessage(groupId, messageId, authorPubkey || null);
        if (!msg || !msg.pubkey) return;
        authorPubkey = msg.pubkey;
        if (!this._canModDeleteGroupMessage(groupId, this.pubkey, authorPubkey)) {
            this.displaySystemMessage("You can't delete messages from someone at or above your own role.");
            return;
        }

        // nymMessageId is the only id stable across recipients; each has a different gift-wrap id.
        const sharedId = msg.nymMessageId || msg.id;

        const actorName = this.getNymFromPubkey(this.pubkey);
        const authorName = authorPubkey ? this.getNymFromPubkey(authorPubkey) : 'a member';
        const content = `${actorName} deleted a message from ${authorName}.`;
        const now = Math.floor(Date.now() / 1000);

        const tags = group.members.map(pk => ['p', pk]);
        tags.push(['g', groupId]);
        tags.push(['subject', group.name]);
        tags.push(['type', 'group-delete-message']);
        tags.push(['e', sharedId]);
        if (authorPubkey) tags.push(['target_pubkey', authorPubkey]);
        tags.push(['x', this._generateSharedEventId()]);
        const rumor = { kind: 14, created_at: now, tags, content, pubkey: this.pubkey };

        await this._sendGiftWrapsAsync(group.members, rumor, null, groupId);

        this._applyGroupMessageDeletion(groupId, sharedId, authorPubkey);
        this._appendModLog(group, { type: 'delete-message', actor: this.pubkey, target: authorPubkey || null, messageId: sharedId });
        this._saveGroupConversations();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        this.displaySystemMessage(this.uiText('{actor} deleted a message from {author}.', { actor: actorName, author: authorName }), 'system', { feed: true, people: authorPubkey ? [authorPubkey] : [] });
    },

    _findGroupMessage(groupId, messageId, authorPubkey = null) {
        if (!groupId || typeof messageId !== 'string' || !messageId) return null;
        const list = this.pmMessages.get(this.getGroupConversationKey(groupId));
        if (!Array.isArray(list)) return null;
        const matches = list.filter(m => m && (!m.groupId || m.groupId === groupId) && (m.id === messageId || m.nymMessageId === messageId));
        if (authorPubkey) return matches.find(m => m.pubkey === authorPubkey) || null;
        if (matches.length === 0) return null;
        if (matches.some(m => m.pubkey !== matches[0].pubkey)) return null;
        return matches[0];
    },

    _canModDeleteGroupMessage(groupId, actorPubkey, targetPubkey) {
        if (!actorPubkey || !targetPubkey) return false;
        if (!this._canModerate(groupId, actorPubkey)) return false;
        if (this._isGroupOwner(groupId, actorPubkey)) return true;
        if (this._isGroupOwner(groupId, targetPubkey)) return false;
        return this._outranks(groupId, actorPubkey, targetPubkey);
    },

    _isGroupModDeleted(groupId, ...ids) {
        const grp = this.groupConversations.get(groupId);
        if (!grp || !Array.isArray(grp.modDeletedIds) || grp.modDeletedIds.length === 0) return false;
        return ids.some(id => id && grp.modDeletedIds.includes(id));
    },

    _applyGroupMessageDeletion(groupId, messageId, authorPubkey = null) {
        if (!messageId) return null;
        const groupConvKey = this.getGroupConversationKey(groupId);
        const list = this.pmMessages.get(groupConvKey);
        if (!Array.isArray(list)) return null;
        const target = this._findGroupMessage(groupId, messageId, authorPubkey);
        if (!target) return null;
        const idx = list.indexOf(target);
        if (idx === -1) return null;
        const msg = list[idx];
        list.splice(idx, 1);
        if (this._msgIndex) this._msgIndex.delete(list);
        const grp = this.groupConversations.get(groupId);
        if (grp) {
            if (!Array.isArray(grp.modDeletedIds)) grp.modDeletedIds = [];
            const scopedNymId = msg.nymMessageId && msg.pubkey ? `${msg.pubkey}:${msg.nymMessageId}` : null;
            for (const id of [msg.id, scopedNymId]) {
                if (id && !grp.modDeletedIds.includes(id)) grp.modDeletedIds.push(id);
            }
            if (grp.modDeletedIds.length > 500) grp.modDeletedIds = grp.modDeletedIds.slice(-500);
        }
        this.channelDOMCache.delete(groupConvKey);
        if (typeof this.persistPMMessages === 'function') this.persistPMMessages(groupConvKey);
        if (typeof this.refreshUnreadCount === 'function') this.refreshUnreadCount(groupConvKey);
        if (typeof document !== 'undefined' && document.querySelectorAll) {
            const domIds = [...new Set([msg.nymMessageId, msg.id].filter(Boolean))];
            for (const domId of domIds) {
                const sel = `[data-message-id="${(typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(domId) : domId}"]`;
                document.querySelectorAll(sel).forEach(el => {
                    if (el.dataset && el.dataset.groupId === groupId
                        && (!el.dataset.pubkey || el.dataset.pubkey === msg.pubkey)) el.remove();
                });
            }
        }
        return msg;
    },

    addGroupConversation(groupId, name, members, timestamp = Date.now(), opts = {}) {
        const existing = this.groupConversations.get(groupId);
        let allMembers = [...new Set(members)];
        const baseAt = opts.memberAt !== undefined ? this._gcSec(opts.memberAt) : this._gcSec(Math.floor(timestamp / 1000));

        if (!existing) {
            if (this.leftGroups.has(groupId)) return [];
            const map = opts.memberAtMap && typeof opts.memberAtMap === 'object' ? opts.memberAtMap : null;
            const shell = { members: [], memberAt: {}, banned: Array.isArray(opts.banned) ? opts.banned : [] };
            for (const pk of allMembers) shell.memberAt[pk] = map ? this._gcSec(map[pk]) : baseAt;
            this._gcCapApply(shell, allMembers, { owner: opts.createdBy, sender: opts.sender });
            allMembers = shell.members;
            this.groupConversations.set(groupId, {
                name,
                members: allMembers,
                memberAt: shell.memberAt,
                lastMessageTime: timestamp,
                createdBy: opts.createdBy || null,
                admins: Array.isArray(opts.admins) ? [...opts.admins] : [],
                genesisOwner: opts.genesisOwner || null,
                genesisNonce: opts.genesisNonce || null,
                mods: Array.isArray(opts.mods) ? [...opts.mods] : [],
                banned: Array.isArray(opts.banned) ? [...opts.banned] : [],
                banner: opts.banner || null,
                avatar: opts.avatar || null,
                description: opts.description || null,
                allowMemberInvites: opts.allowMemberInvites !== false,
                inviteEnabled: opts.inviteEnabled === true,
                inviteEpoch: opts.inviteEpoch || 0,
                shareHistory: opts.shareHistory === true,
                modLog: [],
                ...(opts.nameBy && name ? { metaBy: { name: opts.nameBy } } : {})
            });
            const pmList = document.getElementById('pmList');
            const item = document.createElement('div');
            item.className = 'pm-item group-item list-item';
            item.setAttribute('role', 'button');
            item.tabIndex = 0;
            item.dataset.groupId = groupId;
            item.dataset.lastMessageTime = timestamp;
            item.innerHTML = this._buildGroupItemHTML(groupId, name, allMembers);
            item.dataset.groupSig = this._groupItemSignature(this.groupConversations.get(groupId));
            item.dataset.action = 'openGroupItem';
            this.insertPMInOrder(item, pmList);

            const convKey = this.getGroupConversationKey(groupId);
            const unread = this.unreadCounts.get(convKey) || 0;
            if (unread > 0) this._renderUnreadBadge(convKey, unread);

            this.updateViewMoreButton('pmList');
            return [];
        } else {
            const capped = {
                members: Array.isArray(existing.members) ? existing.members.slice() : [],
                memberAt: { ...(existing.memberAt || {}) },
                memberClaimAt: { ...(existing.memberClaimAt || {}) },
                memberRemovedAt: existing.memberRemovedAt || {},
                banned: Array.isArray(existing.banned) ? existing.banned : []
            };
            this._gcMerge(capped, allMembers, baseAt);
            const next = {
                ...existing,
                name: opts.nameAuthoritative === false
                    ? (existing.name || name)
                    : (name || existing.name),
                members: capped.members,
                memberAt: capped.memberAt,
                memberClaimAt: capped.memberClaimAt,
                lastMessageTime: Math.max(existing.lastMessageTime || 0, timestamp),
                admins: Array.isArray(existing.admins) ? existing.admins : [],
                mods: Array.isArray(existing.mods) ? existing.mods : [],
                banned: Array.isArray(existing.banned) ? existing.banned : [],
                modLog: Array.isArray(existing.modLog) ? existing.modLog : []
            };
            if (opts.nameBy && next.name !== existing.name && typeof this._adoptGroupMetaBy === 'function') this._adoptGroupMetaBy(next, 'name', opts.nameBy);
            if (!next.createdBy && opts.createdBy) next.createdBy = opts.createdBy;
            if (!next.genesisOwner && opts.genesisOwner) next.genesisOwner = opts.genesisOwner;
            if (!next.genesisNonce && opts.genesisNonce) next.genesisNonce = opts.genesisNonce;
            if (opts.banner !== undefined && opts.banner !== null) next.banner = opts.banner;
            if (opts.avatar !== undefined && opts.avatar !== null) next.avatar = opts.avatar;
            if (opts.description !== undefined && opts.description !== null) next.description = opts.description;
            if (opts.allowMemberInvites !== undefined) next.allowMemberInvites = opts.allowMemberInvites;
            if (opts.inviteEnabled !== undefined) next.inviteEnabled = opts.inviteEnabled;
            if (opts.inviteEpoch !== undefined) next.inviteEpoch = opts.inviteEpoch;
            if (opts.shareHistory !== undefined) next.shareHistory = opts.shareHistory;
            this.groupConversations.set(groupId, next);
            this.updateGroupConversationUI(groupId);
            return [];
        }
    },

    // Proxied URL of a group's custom avatar, or null when none is set.
    _groupMetaFields() {
        return ['name', 'avatar', 'banner', 'description'];
    },

    _cleanGroupMetaBy(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const out = {};
        for (const f of this._groupMetaFields()) {
            if (typeof raw[f] === 'string' && /^[0-9a-f]{64}$/i.test(raw[f])) out[f] = raw[f];
        }
        return out;
    },

    _groupMetaBy(group) {
        if (!group) return {};
        if (!group.metaBy || typeof group.metaBy !== 'object' || Array.isArray(group.metaBy)) {
            const legacy = typeof group.metaUpdatedBy === 'string' ? group.metaUpdatedBy : '';
            group.metaBy = {};
            if (legacy) for (const f of this._groupMetaFields()) if (group[f]) group.metaBy[f] = legacy;
            if (legacy && Object.keys(group.metaBy).length) this._noteMetaAdmin(group, legacy, true);
        }
        return group.metaBy;
    },

    _groupMetaAdminList(group) {
        if (!group || !Array.isArray(group.metaAdmins)) return [];
        const map = group.metaBy && typeof group.metaBy === 'object' && !Array.isArray(group.metaBy) ? group.metaBy : null;
        const held = map ? Object.values(map) : (typeof group.metaUpdatedBy === 'string' ? [group.metaUpdatedBy] : []);
        const out = [];
        for (const pk of group.metaAdmins) {
            if (typeof pk === 'string' && /^[0-9a-f]{64}$/i.test(pk) && held.includes(pk) && !out.includes(pk)) out.push(pk);
        }
        return out.slice(0, 20);
    },

    _noteMetaAdmin(group, pubkey, known) {
        if (!group || typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) return;
        const role = known === true || group.createdBy === pubkey || (Array.isArray(group.admins) && group.admins.includes(pubkey));
        if (!role) return;
        const list = Array.isArray(group.metaAdmins) ? group.metaAdmins.slice() : [];
        if (!list.includes(pubkey)) list.push(pubkey);
        group.metaAdmins = list;
        group.metaAdmins = this._groupMetaAdminList(group);
    },

    _mergeSyncedMetaAdmins(group, data) {
        if (!group || !data || !Array.isArray(data.metaAdmins)) return;
        const list = Array.isArray(group.metaAdmins) ? group.metaAdmins.slice() : [];
        for (const pk of data.metaAdmins) if (typeof pk === 'string' && /^[0-9a-f]{64}$/i.test(pk) && !list.includes(pk)) list.push(pk);
        group.metaAdmins = list;
        group.metaAdmins = this._groupMetaAdminList(group);
    },

    _groupMetaSnapshot(group) {
        const out = {};
        for (const f of this._groupMetaFields()) out[f] = (group && group[f]) || null;
        return out;
    },

    _noteGroupMetaBy(group, before, pubkey) {
        if (!group) return;
        const by = this._groupMetaBy(group);
        for (const f of this._groupMetaFields()) {
            if (((before && before[f]) || null) === (group[f] || null)) continue;
            if (group[f] && pubkey) by[f] = pubkey;
            else delete by[f];
        }
    },

    _adoptGroupMetaBy(group, field, pubkey) {
        if (!group || this._groupMetaFields().indexOf(field) === -1) return;
        const by = this._groupMetaBy(group);
        if (group[field] && typeof pubkey === 'string' && pubkey) by[field] = pubkey;
        else delete by[field];
        if (group[field] && typeof pubkey === 'string' && pubkey) this._noteMetaAdmin(group, pubkey);
    },

    _syncedGroupMetaBy(data, field) {
        const by = data ? this._cleanGroupMetaBy(data.metaBy) : null;
        if (by) return by[field] || '';
        return data && typeof data.metaUpdatedBy === 'string' ? data.metaUpdatedBy : '';
    },

    _nextGroupMetaTs(group, now) {
        return Math.max(now, ((group && group.metaUpdatedAt) || 0) + 1);
    },

    _stampGroupMeta(group, pubkey, ts, before) {
        if (!group) return;
        this._noteGroupMetaBy(group, before || this._groupMetaSnapshot(group), pubkey);
        group.metaUpdatedAt = ts;
        group.metaUpdatedBy = pubkey;
        this._noteMetaAdmin(group, pubkey);
    },

    _groupMetaAdmins(group) {
        if (!group) return [];
        const legacy = !group.metaBy || typeof group.metaBy !== 'object' || Array.isArray(group.metaBy);
        const held = legacy && typeof group.metaUpdatedBy === 'string' && group.metaUpdatedBy ? [group.metaUpdatedBy] : [];
        return [group.createdBy].concat(Array.isArray(group.admins) ? group.admins : [], this._groupMetaAdminList(group), held)
            .filter((pk) => typeof pk === 'string' && pk);
    },

    _groupMetaHidden(group, field) {
        if (!group) return false;
        const map = group.metaBy && typeof group.metaBy === 'object' && !Array.isArray(group.metaBy) ? group.metaBy : null;
        const raw = map ? map[field || 'avatar'] : group.metaUpdatedBy;
        const by = typeof raw === 'string' ? raw : '';
        const admins = this._groupMetaAdmins(group);
        const F = window.NymContentFilter;
        if (F && typeof F.metaHidden === 'function' && typeof this._cfCtx === 'function') return F.metaHidden(this._cfCtx(), by, admins);
        return !!by && by !== this.pubkey && !!this.blockedUsers && this.blockedUsers.has(by) && admins.includes(by);
    },

    _confirmGroupMetaBy(group, field, pubkey) {
        if (!group || !pubkey || this._groupMetaFields().indexOf(field) === -1 || !group[field]) return false;
        const roles = [group.createdBy].concat(Array.isArray(group.admins) ? group.admins : []);
        if (!roles.includes(pubkey)) return false;
        const legacy = !group.metaBy || typeof group.metaBy !== 'object' || Array.isArray(group.metaBy);
        const admins = this._groupMetaAdmins(group);
        const by = this._groupMetaBy(group);
        const cur = typeof by[field] === 'string' ? by[field] : '';
        if (cur === pubkey) return legacy;
        if (!legacy && cur && admins.includes(cur)) return false;
        by[field] = pubkey;
        this._noteMetaAdmin(group, pubkey);
        return true;
    },

    getGroupAvatarUrl(groupId) {
        const g = this.groupConversations.get(groupId);
        if (!g || !g.avatar || this._groupMetaHidden(g, 'avatar')) return null;
        if (typeof this._mediaIsAvif === 'function' && this._mediaIsAvif(g.avatar)) return null;
        return this.getProxiedMediaUrl(g.avatar);
    },

    _groupGlyphSvg(cls) {
        return `<svg class="${cls || 'group-chat-icon'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
    },

    _groupAvatarHtml(groupId, members) {
        const otherMembers = members.filter(pk => pk !== this.pubkey);
        const displayMembers = otherMembers.slice(0, 3);
        const groupSvg = this._groupGlyphSvg();

        const customAvatar = this.getGroupAvatarUrl(groupId);
        return customAvatar
            ? `<div class="group-avatar-wrap"><img src="${this.escapeHtml(customAvatar)}" class="group-custom-avatar" alt="" decoding="async" loading="lazy" data-error-action="groupImgError"></div>`
            : displayMembers.length > 0
                ? `<div class="group-avatar-stack">${displayMembers.map((pk) => {
                    if (this._maskOf(pk)) {
                        return `<img src="${this.escapeHtml(this._maskedAvatar(pk))}" class="group-avatar-stack-img" alt="" decoding="async" loading="lazy">`;
                    }
                    const sk = this._safePubkey(pk);
                    return `<img src="${this.escapeHtml(this.getAvatarUrl(pk))}" class="group-avatar-stack-img" data-avatar-pubkey="${sk}" alt="" decoding="async" loading="lazy">`;
                }).join('')}<span class="group-icon-badge">${groupSvg}</span></div>`
                : `<div class="group-icon-wrap">${groupSvg}</div>`;
    },

    _buildGroupItemHTML(groupId, name, members) {
        name = this._groupLabel(Object.assign({}, this.groupConversations.get(groupId) || {}, { name }));
        const memberCount = typeof this._gnAccepted === 'function' ? this._gnAccepted(groupId, members).length : members.length;
        const avatarStackHtml = this._groupAvatarHtml(groupId, members);

        return `${avatarStackHtml}<span class="pm-name">${this.escapeHtml(name)}<span class="group-member-count"> · ${this.abbreviateNumber(memberCount)}</span></span><div class="channel-badges"><span class="unread-badge nm-hidden">0</span><button class="row-menu-btn" data-action="sidebarRowMenu" aria-label="Conversation menu" title="More" type="button">${NymMenuDotsIcon.svg({ size: 16 })}</button></div>`;
    },

    // Waterfall: each reader's avatar appears only on the latest message they've read.
    updateGroupReaderAvatars(nymMessageId, convKey) {
        // Resolve from the caller so background/column-view groups update correctly.
        if (!convKey && this.inPMMode && this.currentGroup) {
            convKey = this.getGroupConversationKey(this.currentGroup);
        }
        const messages = convKey ? this.pmMessages.get(convKey) : null;
        if (!messages) {
            this._updateSingleGroupReaders(nymMessageId);
            return;
        }

        const displayReaders = this._computeWaterfallReaders(
            messages, this.groupMessageReaders, m => m.nymMessageId);

        for (const msg of messages) {
            if (!msg.isOwn || !msg.nymMessageId || !this.groupMessageReaders.has(msg.nymMessageId)) continue;
            const els = document.querySelectorAll(`.group-readers[data-nym-msg-id="${msg.nymMessageId}"]`);
            for (const el of els) {
                const hasReaders = this._syncReaderAvatars(el, displayReaders.get(msg.nymMessageId));
                if (hasReaders && !el._readerLongPressBound) {
                    this._bindReaderLongPress(el, msg.nymMessageId);
                    el._readerLongPressBound = true;
                }
            }
        }
    },

    _computeWaterfallReaders(messages, readersStore, idOf, scopeOf) {
        const latestReadByReader = new Map();
        const ownMessages = (messages || [])
            .filter(m => m.isOwn && idOf(m) && readersStore.has(idOf(m)))
            .sort((a, b) => this._compareMessages(a, b))
            .reverse(); // newest first

        for (const msg of ownMessages) {
            const readers = readersStore.get(idOf(msg));
            if (!readers) continue;
            const scope = scopeOf ? scopeOf(msg) : '';
            for (const [pk] of readers) {
                if (this._readerHidden(pk, readers.get(pk))) continue;
                const slot = scope ? `${pk}|${scope}` : pk;
                if (!latestReadByReader.has(slot)) latestReadByReader.set(slot, [pk, idOf(msg)]);
            }
        }

        const displayReaders = new Map(); // messageId -> Map(pk -> nym)
        for (const [pk, msgId] of latestReadByReader.values()) {
            if (!displayReaders.has(msgId)) displayReaders.set(msgId, new Map());
            const readers = readersStore.get(msgId);
            const name = this.resolveDisplayNym(pk, (readers && readers.get(pk)) || '');
            displayReaders.get(msgId).set(pk, name);
        }
        return displayReaders;
    },

    _updateSingleGroupReaders(nymMessageId) {
        const el = document.querySelector(`.group-readers[data-nym-msg-id="${nymMessageId}"]`);
        if (!el) return;
        const readers = this._visibleReaders(this.groupMessageReaders.get(nymMessageId));
        if (!readers || readers.size === 0) return;
        this._syncReaderAvatars(el, readers);
        if (!el._readerLongPressBound) {
            this._bindReaderLongPress(el, nymMessageId);
            el._readerLongPressBound = true;
        }
    },

    _refreshGroupReaders() {
        if (!this.inPMMode || !this.currentGroup || typeof this.updateGroupReaderAvatars !== 'function') return;
        this.updateGroupReaderAvatars(null, this.getGroupConversationKey(this.currentGroup));
    },

    _readerHidden(pubkey, nym) {
        return typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey, nym);
    },

    _visibleReaders(readers) {
        if (!readers || typeof readers.forEach !== 'function') return readers;
        const out = new Map();
        readers.forEach((nym, pk) => { if (!this._readerHidden(pk, nym)) out.set(pk, nym); });
        return out;
    },

    _buildGroupReadersHtmlFromMap(rawReaders) {
        const readersMap = this._visibleReaders(rawReaders);
        const MAX_VISIBLE = 3;
        if (!readersMap || readersMap.size === 0) return '';
        const entries = Array.from(readersMap.entries());
        const visible = entries.slice(0, MAX_VISIBLE);
        const overflow = readersMap.size - MAX_VISIBLE;
        const avatarHtml = visible.map(([pk, name]) => {
            const sk = this._safePubkey(pk);
            return `<img src="${this.escapeHtml(this.getAvatarUrl(pk))}" class="group-reader-avatar${(typeof this._ringPeek === 'function' ? this._ringPeek(pk) : '')}" title="Read by ${this.escapeHtml(name)}" data-avatar-pubkey="${sk}" decoding="async" loading="lazy">`;
        }).join('');
        const overflowHtml = overflow > 0
            ? `<span class="group-reader-overflow">+${this.abbreviateNumber(overflow)}</span>`
            : '';
        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(null, visible.map(([pk]) => pk));
        }
        return avatarHtml + overflowHtml;
    },

    _syncReaderAvatars(el, rawReaders) {
        const readersMap = this._visibleReaders(rawReaders);
        const MAX_VISIBLE = 3;
        const entries = readersMap ? Array.from(readersMap.entries()) : [];
        const visible = entries.slice(0, MAX_VISIBLE);
        const overflow = entries.length - MAX_VISIBLE;

        const existing = new Map();
        for (const img of el.querySelectorAll('img.group-reader-avatar')) {
            if (img.dataset.avatarPubkey) existing.set(img.dataset.avatarPubkey, img);
        }

        let prev = null;
        for (const [pk, name] of visible) {
            const sk = this._safePubkey(pk);
            let img = existing.get(sk);
            if (img) {
                existing.delete(sk);
            } else {
                img = document.createElement('img');
                img.className = 'group-reader-avatar';
                img.loading = 'lazy';
                img.dataset.avatarPubkey = sk;
            }
            const src = this.getAvatarUrl(pk);
            if (img.getAttribute('src') !== src) img.src = src;
            if (typeof this._setRingClass === 'function') this._setRingClass(img, this._ringPeek(pk));
            const title = `Read by ${name}`;
            if (img.title !== title) img.title = title;
            const ref = prev ? prev.nextSibling : el.firstChild;
            if (ref !== img) el.insertBefore(img, ref);
            prev = img;
        }
        for (const img of existing.values()) img.remove();

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(null, visible.map(([pk]) => pk));
        }

        let badge = el.querySelector('.group-reader-overflow');
        if (overflow > 0) {
            const text = `+${this.abbreviateNumber(overflow)}`;
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'group-reader-overflow';
            }
            if (badge.textContent !== text) badge.textContent = text;
            const ref = prev ? prev.nextSibling : el.firstChild;
            if (ref !== badge) el.insertBefore(badge, ref);
        } else if (badge) {
            badge.remove();
        }
        return visible.length > 0;
    },

    updateChannelReaderAvatars(messageId, geohash) {
        // Resolve from the caller so background/column-view channels update correctly.
        if (!geohash && !this.inPMMode && this.currentGeohash) {
            geohash = this.currentGeohash;
        }
        const storageKey = geohash ? `#${geohash}` : null;
        const messages = storageKey ? this.messages.get(storageKey) : null;
        if (!messages) {
            this._updateSingleChannelReaders(messageId);
            return;
        }

        const displayReaders = this._computeWaterfallReaders(
            messages, this.channelMessageReaders, m => m.id, this._channelReaderScope(messages));

        for (const msg of messages) {
            if (!msg.isOwn || !msg.id || !this.channelMessageReaders.has(msg.id)) continue;
            const els = document.querySelectorAll(`.channel-readers[data-msg-id="${msg.id}"]`);
            for (const el of els) {
                const hasReaders = this._syncReaderAvatars(el, displayReaders.get(msg.id));
                if (hasReaders && !el._readerLongPressBound) {
                    this._bindChannelReaderLongPress(el, msg.id);
                    el._readerLongPressBound = true;
                }
            }
        }
    },

    _channelReaderScope(messages) {
        if (typeof this.threadsEnabled !== 'function' || !this.threadsEnabled()) return null;
        const held = new Map();
        return (m) => {
            const root = m.threadRoot;
            if (!root || root === m.id) return '';
            if (!held.has(root)) held.set(root, (messages || []).some(x => x && x.id === root));
            return held.get(root) ? root : '';
        };
    },

    _updateSingleChannelReaders(messageId) {
        const el = document.querySelector(`.channel-readers[data-msg-id="${messageId}"]`);
        if (!el) return;
        const readers = this.channelMessageReaders.get(messageId);
        if (!readers || readers.size === 0) return;
        this._syncReaderAvatars(el, readers);
        if (!el._readerLongPressBound) {
            this._bindChannelReaderLongPress(el, messageId);
            el._readerLongPressBound = true;
        }
    },

    _buildChannelReadersHtml(message) {
        const readers = this._waterfallReadersForChannel(message);
        if (!readers || readers.size === 0) return '';
        return this._buildGroupReadersHtmlFromMap(readers);
    },

    // Takes the message so the waterfall uses its own channel, not whichever is focused.
    _waterfallReadersForChannel(message) {
        const messageId = (message && typeof message === 'object') ? message.id : message;
        if (!messageId) return null;
        let storageKey = null;
        if (message && typeof message === 'object' && message.geohash) {
            storageKey = `#${message.geohash}`;
        } else if (this.currentGeohash) {
            storageKey = `#${this.currentGeohash}`;
        }
        const messages = storageKey ? this.messages.get(storageKey) : null;
        if (!messages) return this.channelMessageReaders.get(messageId) || null;
        const displayReaders = this._computeWaterfallReaders(
            messages, this.channelMessageReaders, m => m.id, this._channelReaderScope(messages));
        return displayReaders.get(messageId) || null;
    },

    _bindChannelReaderLongPress(el, messageId) {
        let timer = null;
        const start = (e) => {
            if (e.type === 'mousedown' && e.button !== 0) return;
            e.stopPropagation();
            timer = setTimeout(() => {
                timer = null;
                window.nymHaptic && window.nymHaptic('selection');
                this.showChannelReadersModal(messageId, el);
            }, 500);
        };
        this._hoverModalBind(el, () => this.showChannelReadersModal(messageId, el), 'readersModal');
        const cancel = (e) => { if (e) e.stopPropagation(); if (timer) { clearTimeout(timer); timer = null; } };
        el.addEventListener('mousedown', start);
        el.addEventListener('touchstart', start, { passive: false });
        el.addEventListener('mouseup', cancel);
        el.addEventListener('mouseleave', cancel);
        el.addEventListener('touchend', cancel);
        el.addEventListener('touchcancel', cancel);
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); cancel(e); });
        el.style.cursor = 'pointer';
    },

    showChannelReadersModal(messageId, anchorEl) {
        const readers = this.channelMessageReaders.get(messageId);
        if (!readers || readers.size === 0) return;
        this._showReadersModalFromMap(readers, anchorEl);
    },

    // Up to 3 avatars plus an overflow badge.
    _buildGroupReadersHtml(message) {
        const readers = this._waterfallReadersForGroup(message);
        if (!readers || readers.size === 0) return '';
        return this._buildGroupReadersHtmlFromMap(readers);
    },

    // Takes the message so the waterfall uses its own conversation, not whichever is focused.
    _waterfallReadersForGroup(message) {
        const nymMessageId = (message && typeof message === 'object') ? message.nymMessageId : message;
        if (!nymMessageId) return null;
        let convKey = null;
        if (message && typeof message === 'object') {
            convKey = message.conversationKey ||
                (message.groupId ? this.getGroupConversationKey(message.groupId) : null);
        } else if (this.inPMMode && this.currentGroup) {
            convKey = this.getGroupConversationKey(this.currentGroup);
        }
        const messages = convKey ? this.pmMessages.get(convKey) : null;
        if (!messages) return this.groupMessageReaders.get(nymMessageId) || null;
        const displayReaders = this._computeWaterfallReaders(
            messages, this.groupMessageReaders, m => m.nymMessageId);
        return displayReaders.get(nymMessageId) || null;
    },

    _bindReaderLongPress(el, nymMessageId) {
        let timer = null;
        const start = (e) => {
            if (e.type === 'mousedown' && e.button !== 0) return;
            e.stopPropagation();
            timer = setTimeout(() => {
                timer = null;
                window.nymHaptic && window.nymHaptic('selection');
                this.showReadersModal(nymMessageId, el);
            }, 500);
        };
        this._hoverModalBind(el, () => this.showReadersModal(nymMessageId, el), 'readersModal');
        const cancel = (e) => { if (e) e.stopPropagation(); if (timer) { clearTimeout(timer); timer = null; } };
        el.addEventListener('mousedown', start);
        el.addEventListener('touchstart', start, { passive: false });
        el.addEventListener('mouseup', cancel);
        el.addEventListener('mouseleave', cancel);
        el.addEventListener('touchend', cancel);
        el.addEventListener('touchcancel', cancel);
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); cancel(e); });
        el.style.cursor = 'pointer';
    },

    showReadersModal(nymMessageId, anchorEl) {
        const readers = this.groupMessageReaders.get(nymMessageId);
        if (!readers || readers.size === 0) return;
        this._showReadersModalFromMap(readers, anchorEl);
    },

    _showReadersModalFromMap(rawReaders, anchorEl) {
        const cur = this.readersModal;
        if (cur && cur._hover && cur._anchor === anchorEl) {
            cur._hover = false;
            clearTimeout(cur._hoverClose);
            return;
        }
        this.closeReadersModal();
        const readers = this._visibleReaders(rawReaders);
        if (!readers || readers.size === 0) return;

        const entries = Array.from(readers.entries());
        const userItems = entries.map(([pubkey, nym]) => {
            const isYou = pubkey === this.pubkey;
            const baseNym = this.stripPubkeySuffix(nym);
            const suffix = this.getPubkeySuffix(pubkey);
            const safePk = this._safePubkey(pubkey);
            const avatarSrc = this.escapeHtml(this.getAvatarUrl(pubkey));
            return `<div class="reactors-modal-user readers-modal-user" data-pubkey="${safePk}">
                <img src="${avatarSrc}" class="readers-modal-avatar" data-avatar-pubkey="${safePk}" decoding="async" loading="lazy">
                <span class="reactors-modal-nym">${window.NymSuffix.sqHtml(baseNym, suffix)}</span>
                ${isYou ? `<span class="reactors-modal-you">${this.escapeHtml(this.uiText('you'))}</span>` : ''}
            </div>`;
        }).join('');

        const modal = document.createElement('div');
        modal.className = 'reactors-modal readers-modal';
        modal._anchor = anchorEl;
        modal.innerHTML = `
            <div class="reactors-modal-header">Seen by <span class="reactors-modal-count">${this.abbreviateNumber(readers.size)}</span></div>
            <div class="reactors-modal-list">${userItems}</div>
        `;
        document.body.appendChild(modal);
        this.readersModal = modal;

        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(modal, Array.from(readers.keys()));
        }

        modal.querySelectorAll('.readers-modal-user').forEach((el, i) => {
            el.addEventListener('click', (e) => {
                const [pubkey, nym] = entries[i];
                this.closeReadersModal();
                const baseNym = this.stripPubkeySuffix(nym);
                const suffix = this.getPubkeySuffix(pubkey);
                this.showContextMenu(e, `${baseNym}#${suffix}`, pubkey, null, null, false);
            });
        });

        const rect = anchorEl.getBoundingClientRect();
        const right = Math.max(4, window.innerWidth - rect.right);
        const approxHeight = Math.min(readers.size * 44 + 50, 300);
        const verticalDecl = (rect.top > approxHeight + 20)
            ? `bottom:${window.innerHeight - rect.top + 4}px;`
            : `top:${rect.bottom + 6}px;`;
        modal.style.cssText += `right:${right}px;${verticalDecl}`;
        if (typeof this._anchoredTrack === 'function') this._anchoredTrack(modal, () => { if (this.readersModal === modal) this.closeReadersModal(); });
    },

    closeReadersModal() {
        if (this.readersModal) {
            clearTimeout(this.readersModal._hoverClose);
            if (this.readersModal._anchorRO) this.readersModal._anchorRO.disconnect();
            this.readersModal.remove();
            this.readersModal = null;
        }
    },

    _groupItemSignature(group) {
        if (!group) return '';
        const otherMembers = (group.members || []).filter(pk => pk !== this.pubkey);
        const displayPks = otherMembers.slice(0, 3).map(pk => this._safePubkey(pk) + (this._maskOf(pk) ? '!' : '')).join(',');
        return `${displayPks}|${group.members ? group.members.length : 0}/${group.invited ? Object.keys(group.invited).length : 0}|${(typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group'))}|${this._groupMetaHidden(group, 'avatar') ? '' : (group.avatar || '')}`;
    },

    // Signature for the in-chat group header; changes force a header re-render.
    _groupHeaderSig(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return '';
        const displayPks = group.members.filter(pk => pk !== this.pubkey)
            .slice(0, 4).map(pk => this._safePubkey(pk) + (this._maskOf(pk) ? '!' : ''));
        return `${displayPks.join(',')}|${group.members.length}/${group.invited ? Object.keys(group.invited).length : 0}|${(typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group'))}|${this._groupMetaHidden(group, 'avatar') ? '' : (group.avatar || '')}|${(typeof this._groupDescription === 'function' ? this._groupDescription(group) : (group.description || ''))}`;
    },

    _buildGroupHeaderHtml(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return '';
        const otherMembers = group.members.filter(pk => pk !== this.pubkey);
        const groupSvg = `<svg class="group-chat-icon group-header-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
        const customAvatar = this.getGroupAvatarUrl(groupId);
        let iconPart;
        if (customAvatar) {
            iconPart = `<span class="group-header-custom-wrap"><img src="${this.escapeHtml(customAvatar)}" class="group-header-custom-avatar" alt="" decoding="async" loading="lazy" data-error-action="groupImgError"></span>`;
        } else {
            const displayPks = otherMembers.slice(0, 4).map(pk => this._safePubkey(pk));
            const headerAvatars = displayPks.map((sk, i) => {
                const pk = otherMembers[i];
                if (this._maskOf(pk)) {
                    return `<img src="${this.escapeHtml(this._maskedAvatar(pk))}" class="avatar-message group-header-avatar" alt="" decoding="async" loading="lazy">`;
                }
                return `<img src="${this.escapeHtml(this.getAvatarUrl(pk))}" class="avatar-message group-header-avatar" data-avatar-pubkey="${sk}" alt="" decoding="async" loading="lazy">`;
            }).join('');
            iconPart = `<span class="group-header-icon">${groupSvg}</span>${headerAvatars}`;
            if (typeof this.ensureListProfiles === 'function') {
                this.ensureListProfiles(null, otherMembers.slice(0, 4).filter((pk) => !this._maskOf(pk)));
            }
        }
        const nameCls = (!customAvatar && otherMembers.length > 0) ? 'nm-grp-ml8' : '';
        const memberLabel = `<div class="channel-location"><span class="loc-country">${this.escapeHtml(this.uiText('{n} members', { n: this.abbreviateNumber(typeof this._gnAccepted === 'function' ? this._gnAccepted(groupId, group.members).length : group.members.length) }))}</span></div>`;
        const descLine = window.NymGroupTools ? window.NymGroupTools.descriptionLine((typeof this._groupDescription === 'function' ? this._groupDescription(group) : (group.description || ''))) : '';
        const descHtml = descLine
            ? `<div class="gt-desc-line" role="button" tabindex="0" data-action="gtShowDescription" data-group-id="${this.escapeHtml(groupId)}" title="${this.escapeHtml(descLine)}">${this.escapeHtml(descLine)}</div>`
            : '';
        return `<span class="group-header-row">${iconPart}<span class="group-name-text ${nameCls}">${this.escapeHtml((typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group')))}</span></span>${descHtml}${memberLabel}`;
    },

    _gcNamedInLine(text, roster) {
        const out = [];
        const s = String(text || '').toLowerCase();
        for (const pk of Array.isArray(roster) ? roster : []) {
            if (typeof pk !== 'string' || !/^[0-9a-f]{64}$/i.test(pk) || out.includes(pk)) continue;
            const sfx = '#' + pk.slice(-4).toLowerCase();
            let at = s.indexOf(sfx);
            while (at !== -1) {
                const next = s.charAt(at + sfx.length);
                if (!/[0-9a-f]/.test(next)) {
                    out.push(pk);
                    break;
                }
                at = s.indexOf(sfx, at + 1);
            }
        }
        return out;
    },

    _fetchShownProfile(pubkey, actor) {
        if (!pubkey || (this.users && this.users.has(pubkey))) return Promise.resolve();
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return Promise.resolve();
        if (actor && actor !== this.pubkey && this.blockedUsers && this.blockedUsers.has(actor)) return Promise.resolve();
        return Promise.resolve(this.fetchProfileDirect(pubkey));
    },

    _recordBlockedMemberKey(rumor, senderPubkey, senderVerified) {
        if (senderVerified !== true || !rumor || !senderPubkey || senderPubkey === this.pubkey) return;
        const tags = Array.isArray(rumor.tags) ? rumor.tags : [];
        const g = tags.find(t => Array.isArray(t) && t[0] === 'g' && t[1]);
        const eph = tags.find(t => Array.isArray(t) && t[0] === 'ephemeral_pk' && t[1]);
        if (!g || !eph) return;
        const group = this.groupConversations && this.groupConversations.get(g[1]);
        if (!group || !Array.isArray(group.members) || !group.members.includes(senderPubkey)) return;
        this._updateMemberEphemeralKey(g[1], senderPubkey, eph[1], rumor.created_at || 0);
        this._saveEphemeralKeys();
    },

    _maskOf(pubkey) {
        return typeof this._personMask === 'function' ? this._personMask(pubkey) : '';
    },

    _groupVisibleMembers(group, list) {
        const members = Array.isArray(list) ? list : (group && Array.isArray(group.members) ? group.members : []);
        if (typeof this.isPersonHidden !== 'function') return members.slice();
        return members.filter((pk) => pk === this.pubkey || !this.isPersonHidden(pk));
    },

    _groupLabel(group, fallbackText) {
        const name = group && typeof group.name === 'string' ? group.name.trim() : '';
        const label = typeof fallbackText === 'string' && fallbackText ? fallbackText : 'Group';
        const fallback = typeof this.uiText === 'function' ? this.uiText(label) : label;
        if (!name || (typeof this._groupMetaHidden === 'function' && this._groupMetaHidden(group, 'name'))) return fallback;
        return typeof this.hasBlockedKeyword === 'function' && this.hasBlockedKeyword(name, '', '') ? fallback : name;
    },

    _groupDescription(group) {
        if (this._groupMetaHidden(group, 'description')) return '';
        const d = group && typeof group.description === 'string' ? group.description : '';
        return d && typeof this.hasBlockedKeyword === 'function' && this.hasBlockedKeyword(d, '', '') ? '' : d;
    },

    _refreshGroupLabelsForFilters() {
        if (!this.groupConversations) return;
        for (const groupId of this.groupConversations.keys()) this.updateGroupConversationUI(groupId);
        const groupId = this.inPMMode ? this.currentGroup : null;
        const channelEl = groupId && typeof document !== 'undefined' ? document.getElementById('currentChannel') : null;
        if (channelEl && this.groupConversations.has(groupId)) {
            const sig = this._groupHeaderSig(groupId);
            if (channelEl.dataset.groupHeaderSig !== sig) {
                channelEl.innerHTML = this._buildGroupHeaderHtml(groupId);
                channelEl.dataset.groupHeaderSig = sig;
                this._wireGroupHeaderClick(channelEl, groupId);
            }
        }
    },

    updateGroupConversationUI(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const pmList = document.getElementById('pmList');
        const item = pmList?.querySelector(`[data-group-id="${groupId}"]`);
        if (item) {
            const sig = this._groupItemSignature(group);
            if (item.dataset.groupSig !== sig) {
                item.innerHTML = this._buildGroupItemHTML(groupId, group.name, group.members);
                item.dataset.groupSig = sig;
                // Rebuilding innerHTML resets the unread badge, so restore it.
                const convKey = this.getGroupConversationKey(groupId);
                this._renderUnreadBadge(convKey, this.unreadCounts.get(convKey) || 0);
            }
            item.dataset.action = 'openGroupItem';
        }
    },

    updateGroupMembershipDisplay(memberPubkey) {
        if (!memberPubkey || !this.groupConversations) return;
        for (const [groupId, group] of this.groupConversations.entries()) {
            if (!group || !Array.isArray(group.members)) continue;
            if (!group.members.includes(memberPubkey)) continue;
            this.updateGroupConversationUI(groupId);
            if (this.inPMMode && this.currentGroup === groupId) {
                const channelEl = document.getElementById('currentChannel');
                if (channelEl) {
                    const sig = this._groupHeaderSig(groupId);
                    if (channelEl.dataset.groupHeaderSig !== sig) {
                        channelEl.innerHTML = this._buildGroupHeaderHtml(groupId);
                        channelEl.dataset.groupHeaderSig = sig;
                        this._wireGroupHeaderClick(channelEl, groupId);
                    }
                }
            }
        }
    },

    _wireGroupHeaderClick(channelEl, groupId) {
        const row = channelEl.querySelector('.group-header-row');
        if (!row) return;
        row.classList.add('header-clickable');
        row.onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.showGroupContextMenu(groupId); };
    },

    showGroupContextMenu(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this._groupCtxGroupId = groupId;
        this._groupCtxTransferMode = false;
        const iCanModerate = this._canModerate(groupId, this.pubkey);

        const menu = document.getElementById('groupContextMenu');
        const overlay = document.getElementById('groupContextMenuOverlay');
        if (!menu || !overlay) return;

        const bannerImg = document.getElementById('grpCtxBannerImg');
        const defaultBanner = document.getElementById('grpCtxDefaultBanner');
        menu.classList.add('has-banner');
        if (group.banner && !this._groupMetaHidden(group, 'banner') && !(typeof this._mediaIsAvif === 'function' && this._mediaIsAvif(group.banner))) {
            bannerImg.src = this.getProxiedMediaUrl(group.banner);
            bannerImg.classList.remove('nm-hidden');
            if (defaultBanner) defaultBanner.classList.add('nm-hidden');
            bannerImg.onerror = () => {
                bannerImg.classList.add('nm-hidden');
                if (defaultBanner) defaultBanner.classList.remove('nm-hidden');
            };
        } else {
            bannerImg.classList.add('nm-hidden');
            if (defaultBanner) defaultBanner.classList.remove('nm-hidden');
        }

        const groupSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
        const grpCtxIcon = document.getElementById('grpCtxIcon');
        const customAvatar = this.getGroupAvatarUrl(groupId);
        if (customAvatar) {
            grpCtxIcon.classList.add('has-image');
            grpCtxIcon.innerHTML = `<img src="${this.escapeHtml(customAvatar)}" class="group-ctx-custom-avatar nm-pointer" alt="" decoding="async" data-error-action="groupImgError" data-action="expandImageFromSrcStop">`;
        } else {
            grpCtxIcon.classList.remove('has-image');
            grpCtxIcon.innerHTML = groupSvg;
        }

        document.getElementById('grpCtxName').textContent = (typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group'));
        const capText = (x, a) => (typeof this.uiText === 'function' ? this.uiText(x, a) : x);
        const capMax = this.MAX_GROUP_MEMBERS || 100;
        const capCount = typeof this._gnAccepted === 'function' ? this._gnAccepted(groupId, group.members).length : group.members.length;
        const capFull = group.members.length >= capMax;
        const capEl = document.getElementById('grpCtxMemberCount');
        const capParts = [document.createTextNode(capText('{n}/{max} members', { n: capCount, max: capMax }).split('{n}').join(String(capCount)).split('{max}').join(String(capMax)))];
        const invitedLine = typeof this._gnCountLine === 'function' ? this._gnCountLine(groupId) : '';
        if (invitedLine) capParts.push(document.createTextNode(' · ' + invitedLine));
        if (capFull) {
            const capFullEl = document.createElement('span');
            capFullEl.textContent = capText('Full');
            capParts.push(document.createTextNode(' · '), capFullEl);
        }
        capEl.replaceChildren(...capParts);
        capEl.classList.toggle('group-full', capFull);
        document.getElementById('grpCtxBio').textContent = (typeof this._groupDescription === 'function' ? this._groupDescription(group) : (group.description || ''));

        this._renderGroupCtxActions(groupId);

        const gnView = typeof this._gnView === 'function' ? this._gnView(groupId) : null;
        const gnRank = (pk) => (gnView ? window.NymGroupInvited.STATUS.indexOf(window.NymGroupInvited.statusOf(gnView, pk)) : 0);
        const shownMembers = (iCanModerate ? group.members.slice() : this._groupVisibleMembers(group))
            .filter((pk) => !gnView || gnView.shown.includes(pk) || window.NymGroupInvited.statusOf(gnView, pk) === 'member');
        document.getElementById('grpCtxMembersTitle').textContent = `Members · ${shownMembers.filter((pk) => gnRank(pk) === 0).length}`;
        const sorted = [...shownMembers].sort((a, b) => (gnRank(a) - gnRank(b)) || (this._roleRank(groupId, a) - this._roleRank(groupId, b)));
        document.getElementById('grpCtxMembers').innerHTML = sorted.map(pk => this._groupCtxMemberRowHtml(groupId, pk)).join('');
        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(document.getElementById('grpCtxMembers'), sorted.filter((pk) => !this._maskOf(pk)));
        }

        this._renderGroupBannedList(groupId, iCanModerate);

        menu.scrollTop = 0;
        overlay.classList.add('active');
        menu.classList.add('active');
    },

    _renderGroupCtxActions(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const iAmOwner = this._isGroupOwner(groupId, this.pubkey);
        const iCanAdminister = this._canAdminister(groupId, this.pubkey);
        const capText = (x) => (typeof this.uiText === 'function' ? this.uiText(x) : x);
        const capFull = group.members.length >= (this.MAX_GROUP_MEMBERS || 100);
        const inviteLink = this._canAddMembers(groupId, this.pubkey) ? this.buildGroupInviteLink(groupId) : null;
        const grpCtxInviteLink = document.getElementById('grpCtxInviteLink');
        const grpCtxCopyInvite = document.getElementById('grpCtxCopyInvite');
        if (grpCtxCopyInvite) {
            grpCtxCopyInvite.removeAttribute('aria-disabled');
            grpCtxCopyInvite.classList.remove('disabled');
        }
        if (inviteLink && capFull) {
            if (grpCtxInviteLink) { grpCtxInviteLink.textContent = capText('Group is full'); grpCtxInviteLink.classList.remove('nm-hidden'); }
            if (grpCtxCopyInvite) {
                grpCtxCopyInvite.classList.remove('nm-hidden');
                grpCtxCopyInvite.setAttribute('aria-disabled', 'true');
                grpCtxCopyInvite.classList.add('disabled');
            }
        } else if (inviteLink) {
            if (grpCtxInviteLink) { grpCtxInviteLink.textContent = inviteLink; grpCtxInviteLink.classList.remove('nm-hidden'); }
            if (grpCtxCopyInvite) grpCtxCopyInvite.classList.remove('nm-hidden');
        } else {
            if (grpCtxInviteLink) { grpCtxInviteLink.textContent = ''; grpCtxInviteLink.classList.add('nm-hidden'); }
            if (grpCtxCopyInvite) grpCtxCopyInvite.classList.add('nm-hidden');
        }

        const icon = (p) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" class="nm-ico8">${p}</svg>`;
        const actions = [];
        if (iCanAdminister) {
            actions.push(`<div class="context-menu-item" data-action="groupCtxEditName">${icon('<path d="M 11.5 2.5 L 13.5 4.5 L 5 13 L 2 14 L 3 11 Z" stroke-linejoin="round"/><path d="M 10 4 L 12 6" stroke-linecap="round"/>')}Edit Group Name</div>`);
            actions.push(`<div class="context-menu-item" data-action="groupCtxEditDescription">${icon('<line x1="3" y1="4" x2="13" y2="4" stroke-linecap="round"/><line x1="3" y1="8" x2="13" y2="8" stroke-linecap="round"/><line x1="3" y1="12" x2="9" y2="12" stroke-linecap="round"/>')}Edit Description</div>`);
            actions.push(`<div class="context-menu-item" data-action="groupCtxChangeAvatar">${icon('<circle cx="8" cy="6" r="3"/><path d="M 2.5 14 C 2.5 10.5 5 9 8 9 C 11 9 13.5 10.5 13.5 14" stroke-linecap="round"/>')}Change Avatar</div>`);
            if (group.avatar) actions.push(`<div class="context-menu-item" data-action="groupCtxRemoveAvatar">${icon('<circle cx="8" cy="6" r="3"/><path d="M 2.5 14 C 2.5 10.5 5 9 8 9 C 11 9 13.5 10.5 13.5 14" stroke-linecap="round"/><line x1="3" y1="3" x2="13" y2="13" stroke-linecap="round"/>')}Remove Avatar</div>`);
            actions.push(`<div class="context-menu-item" data-action="groupCtxChangeBanner">${icon('<rect x="2" y="3" width="12" height="10" rx="1"/><circle cx="5.5" cy="6.5" r="1"/><path d="M 2 11 L 6 8 L 9 10 L 12 7 L 14 9" stroke-linejoin="round"/>')}Change Banner</div>`);
            if (group.banner) actions.push(`<div class="context-menu-item" data-action="groupCtxRemoveBanner">${icon('<rect x="2" y="3" width="12" height="10" rx="1"/><line x1="3" y1="3" x2="13" y2="13" stroke-linecap="round"/>')}Remove Banner</div>`);
        }
        if (iAmOwner && group.members.length > 1) {
            actions.push(`<div class="context-menu-item" data-action="groupCtxTransferOwner">${icon('<circle cx="8" cy="5" r="2.5"/><path d="M 2 14 C 2 10 4 9 8 9 C 12 9 14 10 14 14" stroke-linecap="round"/><path d="M 12 4 L 15 4 L 13.5 2 M 15 4 L 13.5 6" stroke-linecap="round" stroke-linejoin="round"/>')}Transfer Ownership</div>`);
        }
        if (iCanAdminister) {
            actions.push(this._groupCtxSwitchHtml('inviteEnabled', 'groupCtxToggleInviteJoin', 'Allow joining via invite link', !!group.inviteEnabled));
            if (group.inviteEnabled) {
                actions.push(`<div class="context-menu-item" data-action="groupCtxResetInviteLink">${icon('<path d="M 13 8 A 5 5 0 1 1 11.5 4.5" stroke-linecap="round"/><path d="M 11.5 2 L 11.5 5 L 8.5 5" stroke-linecap="round" stroke-linejoin="round"/>')}Reset Invite Link</div>`);
            }
        }
        if (iCanAdminister) {
            actions.push(this._groupCtxSwitchHtml('allowMemberInvites', 'groupCtxToggleInvites', 'Allow members to add others', group.allowMemberInvites !== false));
            actions.push(this._groupCtxSwitchHtml('shareHistory', 'groupCtxToggleShareHistory', 'Share history with new members', group.shareHistory === true));
        }
        if (this._canAddMembers(groupId, this.pubkey)) {
            actions.push(`<div class="context-menu-item" data-action="groupCtxAddMembers">${icon('<circle cx="6" cy="5.5" r="2.5"/><path d="M 2 14 C 2 11 4 9.5 6 9.5 C 7 9.5 8 9.8 8.7 10.4" stroke-linecap="round"/><line x1="12" y1="6" x2="12" y2="12" stroke-linecap="round"/><line x1="9" y1="9" x2="15" y2="9" stroke-linecap="round"/>')}Add Members</div>`);
        }
        if (typeof this._gtGroupMenuHtml === 'function') actions.push(this._gtGroupMenuHtml(groupId));
        if (typeof this._ctGroupMenuHtml === 'function') actions.push(this._ctGroupMenuHtml(groupId));
        actions.push(`<div class="context-menu-item danger" data-action="groupCtxLeave">${icon('<path d="M 6 2 L 3 2 C 2.5 2 2 2.5 2 3 L 2 13 C 2 13.5 2.5 14 3 14 L 6 14" stroke-linecap="round" stroke-linejoin="round"/><path d="M 10 11 L 13 8 L 10 5" stroke-linecap="round" stroke-linejoin="round"/><line x1="13" y1="8" x2="6" y2="8" stroke-linecap="round"/>')}Leave Group</div>`);
        document.getElementById('grpCtxActions').innerHTML = actions.join('');
    },

    _groupCtxSwitchHtml(key, action, label, on, opts) {
        const o = opts || {};
        const esc = (v) => this.escapeHtml(String(v));
        const id = esc(key);
        const title = o.title ? ` title="${esc(o.title)}"` : '';
        const extra = o.groupId ? ` data-group-id="${esc(o.groupId)}"` : '';
        return `<label class="setting-toggle-row group-ctx-toggle"${title}><span class="form-label" id="grpCtxSwitchLabel-${id}">${esc(label)}</span><span class="nym-switch"><input type="checkbox" role="switch" id="grpCtxSwitch-${id}" data-action="${action}" data-panel-toggle="group.${key}" aria-labelledby="grpCtxSwitchLabel-${id}"${extra}${on ? ' checked' : ''}${o.disabled ? ' disabled' : ''}><span class="nym-switch-track" aria-hidden="true"><span class="nym-switch-thumb"></span></span></span></label>`;
    },

    _groupCtxRedraw() {
        const menu = document.getElementById('groupContextMenu');
        const groupId = this._groupCtxGroupId;
        if (!menu || !menu.classList.contains('active') || !groupId || !this.groupConversations.has(groupId)) return;
        const box = document.getElementById('grpCtxActions');
        const active = document.activeElement;
        const refocus = active && box && box.contains(active) && active.id ? active.id : null;
        this._renderGroupCtxActions(groupId);
        const el = refocus ? document.getElementById(refocus) : null;
        if (el) el.focus();
    },


    _renderGroupBannedList(groupId, canModerate) {
        const titleEl = document.getElementById('grpCtxBannedTitle');
        const listEl = document.getElementById('grpCtxBanned');
        if (!titleEl || !listEl) return;
        const group = this.groupConversations.get(groupId);
        const banned = (canModerate && group && Array.isArray(group.banned)) ? group.banned : [];
        if (!banned.length) {
            titleEl.classList.add('nm-hidden');
            listEl.innerHTML = '';
            return;
        }
        titleEl.classList.remove('nm-hidden');
        titleEl.textContent = `Banned · ${banned.length}`;
        listEl.innerHTML = banned.map(pk => this._groupCtxBannedRowHtml(pk)).join('');
        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(listEl, banned.filter((pk) => !this._maskOf(pk)));
        }
    },

    _groupCtxBannedRowHtml(pubkey) {
        const safePk = this._safePubkey(pubkey);
        const unban = `<button type="button" class="group-ctx-unban" data-action="groupCtxUnban" data-pubkey="${safePk}">${this.escapeHtml(this.uiText('Unban'))}</button>`;
        return `<div class="group-ctx-member banned" data-pubkey="${safePk}">${this._groupCtxAvatarHtml(pubkey)}<span class="group-ctx-member-name">${this._groupCtxNameHtml(pubkey)}</span>${unban}</div>`;
    },

    _groupCtxAvatarHtml(pubkey) {
        if (this._maskOf(pubkey)) {
            return `<img src="${this.escapeHtml((typeof this._maskedAvatar === 'function' ? this._maskedAvatar(pubkey) : ''))}" class="group-ctx-member-avatar" alt="" decoding="async" loading="lazy">`;
        }
        const ring = typeof this._ringPeek === 'function' ? this._ringPeek(pubkey) : '';
        return `<img src="${this.escapeHtml(this.getAvatarUrl(pubkey))}" class="group-ctx-member-avatar${ring}" data-avatar-pubkey="${this._safePubkey(pubkey)}" alt="" decoding="async" loading="lazy">`;
    },

    _groupCtxNameHtml(pubkey) {
        const mask = this._maskOf(pubkey);
        const flair = mask || typeof this.getFlairForUser !== 'function' ? '' : (this.getFlairForUser(pubkey) || '');
        const you = pubkey === this.pubkey ? `<span class="group-ctx-you">${this.escapeHtml(this.uiText('you'))}</span>` : '';
        return `${window.NymSuffix.sqHtml(mask || this.stripPubkeySuffix(this.getNymFromPubkey(pubkey)), this.getPubkeySuffix(pubkey))}${flair}${you}`;
    },

    _refreshGroupCtxFlair(pubkeys) {
        const menu = document.getElementById('groupContextMenu');
        if (!menu || !menu.classList.contains('active')) return;
        menu.querySelectorAll('.group-ctx-member[data-pubkey]').forEach((row) => {
            const pk = row.dataset.pubkey;
            if (!pubkeys.has(pk)) return;
            const name = row.querySelector('.group-ctx-member-name');
            const html = this._groupCtxNameHtml(pk);
            if (name && name.innerHTML !== html) name.innerHTML = html;
        });
    },

    async groupCtxUnban(pubkey) {
        const groupId = this._groupCtxGroupId;
        if (!groupId) return;
        const prev = this.currentGroup;
        this.currentGroup = groupId;
        try { await this.unbanFromGroup(pubkey); }
        finally { this.currentGroup = prev; }
        this._renderGroupBannedList(groupId, this._canModerate(groupId, this.pubkey));
    },

    _groupCtxMemberRowHtml(groupId, pubkey) {
        const safePk = this._safePubkey(pubkey);
        const mask = this._maskOf(pubkey);
        const baseNym = this.escapeHtml(mask || this.stripPubkeySuffix(this.getNymFromPubkey(pubkey)));
        const isSelf = pubkey === this.pubkey;
        const role = this._isGroupOwner(groupId, pubkey) ? 'Owner'
            : this._isGroupAdmin(groupId, pubkey) ? 'Admin'
                : this._isGroupMod(groupId, pubkey) ? 'Mod' : '';
        const roleBadge = role ? `<span class="group-ctx-role ${role.toLowerCase()}">${this.escapeHtml(this.uiText(role))}</span>` : '';
        const invitedTag = !isSelf && typeof this._gnBadge === 'function' ? this._gnBadge(groupId, pubkey, mask || this.stripPubkeySuffix(this.getNymFromPubkey(pubkey))) : '';
        return `<div class="group-ctx-member" data-action="groupCtxMemberClick" data-pubkey="${safePk}" data-nym="${baseNym}">${this._groupCtxAvatarHtml(pubkey)}<span class="group-ctx-member-name ${typeof this._nickTint === 'function' ? this._nickTint(pubkey) : ''}">${this._groupCtxNameHtml(pubkey)}</span>${invitedTag}${roleBadge}</div>`;
    },

    closeGroupContextMenu() {
        if (typeof this._menuLayerHold === 'function' && this._menuLayerHold('groupContextMenu', () => this.closeGroupContextMenu())) return;
        const menu = document.getElementById('groupContextMenu');
        const overlay = document.getElementById('groupContextMenuOverlay');
        if (menu) menu.classList.remove('active');
        if (overlay) overlay.classList.remove('active');
        this._groupCtxTransferMode = false;
    },

    groupCtxTransferOwner() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this._groupCtxTransferMode = true;
        document.getElementById('grpCtxMembersTitle').textContent = 'Select a member to make owner';
        const others = group.members.filter(pk => pk !== this.pubkey)
            .sort((a, b) => this._roleRank(groupId, a) - this._roleRank(groupId, b));
        document.getElementById('grpCtxMembers').innerHTML = others.map(pk => this._groupCtxMemberRowHtml(groupId, pk)).join('');
    },

    groupCtxPickOwnerToLeave(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        const menu = document.getElementById('groupContextMenu');
        if (!menu || !menu.classList.contains('active') || this._groupCtxGroupId !== groupId) this.showGroupContextMenu(groupId);
        this._groupCtxGroupId = groupId;
        this._groupCtxTransferMode = 'leave';
        const title = document.getElementById('grpCtxMembersTitle');
        title.textContent = this.uiText('Choose the new owner before you leave');
        title.classList.remove('nm-hidden');
        const others = group.members.filter(pk => pk !== this.pubkey)
            .sort((a, b) => this._roleRank(groupId, a) - this._roleRank(groupId, b));
        document.getElementById('grpCtxMembers').innerHTML = others.map(pk => this._groupCtxMemberRowHtml(groupId, pk)).join('');
        if (typeof title.scrollIntoView === 'function') title.scrollIntoView({ block: 'start' });
    },

    // profileOnly=false keeps the group kick/ban/mod actions visible.
    _openMemberFromGroupCtx(pubkey, nym) {
        if (this._groupCtxTransferMode === 'leave') {
            const groupId = this._groupCtxGroupId;
            const group = this.groupConversations.get(groupId);
            this._groupCtxTransferMode = false;
            this.closeGroupContextMenu();
            if (!group) return;
            const label = typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group');
            window.showAppConfirm(this.uiText('Make {name} the new owner and leave {group}?', { name: nym, group: `"${label}"` }), { danger: true, okLabel: 'Leave' })
                .then(ok => { if (ok) this.leaveGroup(groupId, { newOwner: pubkey }); });
            return;
        }
        if (this._groupCtxTransferMode) {
            const groupId = this._groupCtxGroupId;
            this._groupCtxTransferMode = false;
            this.closeGroupContextMenu();
            window.showAppConfirm(`Transfer group ownership to ${nym}? You will lose owner privileges.`, { danger: true, okLabel: 'Transfer' })
                .then(ok => { if (ok) this.transferOwner(pubkey, { groupId }); });
            return;
        }
        const backGroupId = this._groupCtxGroupId;
        this.closeGroupContextMenu();
        const suffix = this.getPubkeySuffix(pubkey);
        const fakeEvent = { preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
        this.showContextMenu(fakeEvent, `${nym}#${suffix}`, pubkey, null, null, false, null, backGroupId);
    },

    ctxBackToGroup() {
        const groupId = this._ctxBackToGroup;
        this.closeContextMenu();
        if (groupId) this.showGroupContextMenu(groupId);
    },

    async groupCtxEditName() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.closeGroupContextMenu();
        const name = await window.showAppPrompt('Enter a new group name:', {
            title: 'Rename Group', okLabel: 'Save', defaultValue: (typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group')) === group.name ? group.name : '', maxLength: 40
        });
        if (name === null) return;
        await this.setGroupName(groupId, name);
    },

    async groupCtxEditDescription() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.closeGroupContextMenu();
        const desc = await window.showAppPrompt('Enter a group description:', {
            title: 'Group Description', okLabel: 'Save', defaultValue: typeof this._groupDescription === 'function' ? this._groupDescription(group) : (group.description || ''), maxLength: 150, multiline: true
        });
        if (desc === null) return;
        await this.setGroupDescription(groupId, desc);
    },

    // Close the group menu once a file is chosen so the upload progress bar is visible.
    _pickGroupImage(groupId, kind) {
        const input = document.getElementById('grpBannerFileInput');
        if (!input) return;
        input.onchange = async () => {
            const file = input.files && input.files[0];
            input.value = '';
            if (!file) return;
            this.closeGroupContextMenu();
            if (kind === 'avatar') await this.uploadGroupAvatar(groupId, file);
            else await this.uploadGroupBanner(groupId, file);
        };
        input.click();
    },

    groupCtxChangeBanner() { this._pickGroupImage(this._groupCtxGroupId, 'banner'); },
    groupCtxChangeAvatar() { this._pickGroupImage(this._groupCtxGroupId, 'avatar'); },

    async groupCtxRemoveBanner() {
        const groupId = this._groupCtxGroupId;
        this.closeGroupContextMenu();
        await this.removeGroupBanner(groupId);
    },

    async groupCtxRemoveAvatar() {
        const groupId = this._groupCtxGroupId;
        this.closeGroupContextMenu();
        await this.removeGroupAvatar(groupId);
    },

    groupCtxAddMembers() {
        const groupId = this._groupCtxGroupId;
        this.closeGroupContextMenu();
        this.openAddMembersModal(groupId);
    },

    groupCtxToggleInvites() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.setGroupAllowMemberInvites(groupId, group.allowMemberInvites === false);
        this._groupCtxRedraw();
    },

    groupCtxToggleShareHistory() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.setGroupShareHistory(groupId, group.shareHistory !== true);
        this._groupCtxRedraw();
    },

    groupCtxToggleInviteJoin() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.setGroupInviteEnabled(groupId, !group.inviteEnabled);
        this._groupCtxRedraw();
    },

    async groupCtxResetInviteLink() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        this.closeGroupContextMenu();
        const ok = await window.showAppConfirm('Reset the invite link? Every link shared so far will stop working.', { title: 'Reset Invite Link', okLabel: 'Reset', danger: true });
        if (ok) this.rotateGroupInviteEpoch(groupId);
    },

    async groupCtxLeave() {
        const groupId = this._groupCtxGroupId;
        const group = this.groupConversations.get(groupId);
        if (!group) return;
        if (this._groupLeaveNeedsNewOwner(groupId)) {
            this.groupCtxPickOwnerToLeave(groupId);
            return;
        }
        this.closeGroupContextMenu();
        const ok = await window.showAppConfirm(`Leave "${(typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group'))}"? You'll stop receiving messages from this group.`, { danger: true, okLabel: 'Leave' });
        if (ok) this.leaveGroup(groupId);
    },

    // Split out of openGroup so column-view focus can show the same header.
    _renderGroupHeader(groupId) {
        const channelEl = document.getElementById('currentChannel');
        if (typeof this._hideBotControlBar === 'function') this._hideBotControlBar();
        channelEl.innerHTML = this._buildGroupHeaderHtml(groupId);
        channelEl.dataset.groupHeaderSig = this._groupHeaderSig(groupId);
        delete channelEl.dataset.pmHeaderSig;
        this._wireGroupHeaderClick(channelEl, groupId);
        const lockSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="nm-grp-2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
        document.getElementById('channelMeta').innerHTML = `${lockSvg}End-to-end encrypted group chat`;
        const shareBtn = document.getElementById('shareChannelBtn');
        if (shareBtn) shareBtn.style.display = 'none';
        const favBtn = document.getElementById('favoriteChannelBtn');
        if (favBtn) favBtn.style.display = 'none';
        if (typeof this._refreshCallButtons === 'function') this._refreshCallButtons();
    },

    openGroup(groupId) {
        const group = this.groupConversations.get(groupId);
        if (!group) return;

        // Groups joined since connecting aren't in the standing subscription, so fetch members' PQ announcements.
        if (typeof this.prefetchPqAnnouncements === 'function') {
            this.prefetchPqAnnouncements(group.members || []);
        }

        if (this._cvActive) { this._cvOpenConversation({ type: 'group', groupId }); return; }
        if (typeof this._closeThreadViewOnSwitch === 'function') this._closeThreadViewOnSwitch();
        this._saveCurrentDraft();
        const prevChannelKey = this.currentGeohash || this.currentChannel;
        if (typeof this._flushHeldChannelCloses === 'function') this._flushHeldChannelCloses();
        if (prevChannelKey && typeof this.closeChannelSubscription === 'function') {
            this.closeChannelSubscription(prevChannelKey);
        }
        const sameGroup = !!(this.inPMMode && this.currentGroup === groupId);
        this.inPMMode = true;
        this.currentPM = null;
        this.currentGroup = groupId;
        this.currentChannel = null;
        this.currentGeohash = null;
        this.userScrolledUp = false;
        if (this.pendingQuote && !sameGroup) this.clearQuoteReply();
        if (this.pendingEdit) this.cancelEditMessage();

        if (window.innerWidth <= 1024) {
            this.closeSidebar();
        }

        this._pushNavigation({ type: 'group', groupId });

        this.renderTypingIndicator();

        this._renderGroupHeader(groupId);

        document.querySelectorAll('.channel-item').forEach(i => i.classList.remove('active'));
        document.querySelectorAll('.pm-item').forEach(i => {
            i.classList.toggle('active', i.dataset.groupId === groupId);
        });
        this.updateViewMoreButton('channelList');
        this.updateViewMoreButton('pmList');

        const groupConvKey = this.getGroupConversationKey(groupId);
        this.clearUnreadCount(groupConvKey);
        this.loadPMMessages(groupConvKey);

        this._markVisibleGroupMessagesRead();

        this._restoreDraftForContext();

        this.hideAutocomplete();
        this.hideChannelAutocomplete();
        this.hideEmojiAutocomplete();
        this._focusMessageInput(true);
    },

    _markVisibleGroupMessagesRead() {
        if (!this.inPMMode || !this.currentGroup) return;
        if (document.hidden || this.userScrolledUp) return;
        if (!this._canSendGiftWraps()) return;
        const groupId = this.currentGroup;
        const messages = this.pmMessages.get(this.getGroupConversationKey(groupId));
        if (!messages || !messages.length) return;
        const byAuthor = new Map();
        for (const m of messages) {
            if (m.isOwn || m.readReceiptSent || m.isHistorical || !m.nymMessageId) continue;
            if (typeof this.isContentHidden === 'function' && this.isContentHidden(m)) continue;
            if (!byAuthor.has(m.pubkey)) byAuthor.set(m.pubkey, []);
            byAuthor.get(m.pubkey).push(m.nymMessageId);
            m.readReceiptSent = true;
        }
        if (!byAuthor.size) return;
        for (const [author, ids] of byAuthor) {
            this.sendNymReceipt(ids, 'read', author, 'group', groupId);
        }
        this.recordOwnActivity();
    },

    moveGroupToTop(groupId, messageTimestamp) {
        const pmList = document.getElementById('pmList');
        const groupItem = pmList?.querySelector(`[data-group-id="${groupId}"]`);
        if (!groupItem) return;

        const ts = messageTimestamp || Date.now();
        const currentTs = parseInt(groupItem.dataset.lastMessageTime || '0');
        const newTs = Math.max(ts, currentTs);
        groupItem.dataset.lastMessageTime = newTs;
        const group = this.groupConversations.get(groupId);
        if (group) group.lastMessageTime = newTs;

        groupItem.remove();
        this.insertPMInOrder(groupItem, pmList);

    },

    async sendEditedGroupMessage(newContent, originalMessageId, groupId, originalNymMessageId, claim) {
        try {
            if (!this._canSendGiftWraps()) {
                this.displaySystemMessage('Group messages require a logged-in account');
                return false;
            }

            const group = this.groupConversations.get(groupId);
            if (!group) return false;
            const me = { sk: this.privkey, pubkey: this.pubkey, nym: this.nym };

            const now = Math.floor(Date.now() / 1000);
            const nymMessageId = this._generateSharedEventId();

            const tags = [['rh', this._rosterHash(groupId, group.members)]];
            tags.push(['g', groupId]);
            tags.push(['subject', group.name]);
            tags.push(['x', nymMessageId]);
            tags.push(['edit', originalNymMessageId || originalMessageId]);

            const rumor = { kind: 14, created_at: now, tags, content: newContent, pubkey: me.pubkey };
            const expirationTs = (this.settings?.dmForwardSecrecyEnabled && this.settings?.dmTTLSeconds > 0)
                ? now + this.settings.dmTTLSeconds : null;

            // Track edit locally
            const lookupId = originalNymMessageId || originalMessageId;
            this.editedMessages.set(`${me.pubkey}:${lookupId}`, {
                newContent,
                editEventId: nymMessageId,
                senderPubkey: me.pubkey,
                timestamp: new Date(now * 1000),
                editAt: now
            });

            const groupConvKey = this.getGroupConversationKey(groupId);
            const msgs = this.pmMessages.get(groupConvKey);
            if (msgs) {
                const msg = msgs.find(m => m.nymMessageId === lookupId || m.id === lookupId);
                if (msg) {
                    if (typeof this._noteEdit === 'function') this._noteEdit(msg, newContent, now);
                    const wasHidden = typeof this.isContentHidden === 'function' && this.isContentHidden(msg);
                    msg.content = newContent;
                    msg.isEdited = true;
                    msg.editAt = now;
                    msg.editId = nymMessageId;
                    this.persistPMMessages(groupConvKey);
                    this.updateMessageInDOM(lookupId, newContent);
                    if (typeof this._applyEditVisibility === 'function') this._applyEditVisibility(lookupId, msg, groupConvKey, wasHidden);
                } else this.updateMessageInDOM(lookupId, newContent);
            } else this.updateMessageInDOM(lookupId, newContent);

            await this._sendGiftWrapsAsync(group.members, rumor, expirationTs, groupId, { claim });
            return true;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to edit message: {error}', { error: error.message }));
            return false;
        }
    },

    async cmdGroup(args) {
        if (!this._canSendGiftWraps()) {
            this.displaySystemMessage('Creating groups requires a logged-in account (not pseudonymous mode)');
            return;
        }
        if (!args) {
            this.displaySystemMessage('Usage: /group @user1 @user2 [GroupName]  — creates a private encrypted group');
            return;
        }

        const parsed = window.NymNickParse.groupArgs(args);
        const memberNyms = parsed.members.map((t) => this.normalizePubkeyInput(t) || t);
        const nameWords = parsed.name ? [parsed.name] : [];

        if (memberNyms.length === 0) {
            this.displaySystemMessage('Usage: /group @user1 @user2 [GroupName]  — at least one user required (@user, user#xxxx, or pubkey)');
            return;
        }

        const resolvedMembers = [];
        for (const memberNym of memberNyms) {
            const hit = this.lookupNymOrReport(memberNym);
            if (hit && hit.ambiguous) return;
            const pubkey = hit && hit.pubkey;
            if (!pubkey) {
                this.displaySystemMessage(this.uiText(`User @{memberNym} not found. They need to be visible in the current channel first.`, { memberNym: memberNym.replace(/^@/, '') }));
                return;
            }
            if (pubkey === this.pubkey) continue; // self is always included
            if (this.isVerifiedBot(pubkey)) {
                this.displaySystemMessage("Nymbot can't be added to group chats. Use ?ask or @Nymbot in a channel instead.");
                return;
            }
            if (!resolvedMembers.includes(pubkey)) resolvedMembers.push(pubkey);
        }

        if (resolvedMembers.length === 0) {
            this.displaySystemMessage('No valid users found to create a group with.');
            return;
        }

        const groupName = nameWords.join(' ').trim();
        const shownName = this._groupLabel({ name: groupName });

        this.displaySystemMessage(this.uiText(`Creating group "{shownName}"...`, { shownName }));
        const groupId = await this.createGroup(groupName, resolvedMembers);
        if (groupId) {
            this.displaySystemMessage(this.uiText(`Group "{shownName}" created with {v2} members`, { shownName, v2: resolvedMembers.length + 1 }));
        }
    },

    cmdGroupInfo() {
        if (!this.inPMMode || !this.currentGroup) {
            this.displaySystemMessage('You must be in a group conversation to use /groupinfo');
            return;
        }
        const group = this.groupConversations.get(this.currentGroup);
        if (!group) return;
        const groupId = this.currentGroup;
        const members = Array.isArray(group.members) ? group.members.slice() : [];
        const infoId = `group-info-${Date.now().toString(36)}`;
        const view = this._groupInfoView(groupId, members);
        const html = `<div class="group-info" id="${infoId}" data-group-id="${this.escapeHtml(groupId)}">${view.html}</div>`;
        this.displaySystemMessage(html, 'system', { html: true, feed: true });
        const el = document.getElementById(infoId);
        if (el) el._groupInfoMembers = members;
        if (typeof this.ensureListProfiles === 'function') {
            this.ensureListProfiles(el, view.fetch);
        }
    },

    _refreshGroupInfoForFilters() {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
        for (const el of Array.from(document.querySelectorAll('.group-info[data-group-id]'))) {
            const groupId = el && el.dataset ? el.dataset.groupId : '';
            const group = groupId ? this.groupConversations.get(groupId) : null;
            if (!group) continue;
            const members = Array.isArray(el._groupInfoMembers) ? el._groupInfoMembers : (Array.isArray(group.members) ? group.members : []);
            const view = this._groupInfoView(groupId, members);
            el.innerHTML = view.html;
            if (typeof this.ensureListProfiles === 'function' && view.fetch.length) this.ensureListProfiles(el, view.fetch);
        }
    },

    _groupInfoView(groupId, members) {
        const group = this.groupConversations.get(groupId) || {};
        const mods = Array.isArray(group.mods) ? group.mods : [];
        const admins = Array.isArray(group.admins) ? group.admins : [];
        const ownerPk = group.createdBy;
        const iCanModerate = typeof this._canModerate === 'function' && this._canModerate(groupId, this.pubkey);
        const shownMembers = iCanModerate ? members.slice() : this._groupVisibleMembers(group, members);
        const sorted = [...shownMembers].sort((a, b) => {
            const rank = (pk) => this._roleRank(groupId, pk);
            const ra = rank(a), rb = rank(b);
            if (ra !== rb) return ra - rb;
            const na = (this.getNymFromPubkey(a) || '').toLowerCase();
            const nb = (this.getNymFromPubkey(b) || '').toLowerCase();
            return na.localeCompare(nb);
        });
        const memberRow = (pk) => {
            const mask = this._maskOf(pk);
            const baseNym = mask || this.parseNymFromDisplay(this.getNymFromPubkey(pk) || '');
            const suffix = this.getPubkeySuffix(pk);
            const safePk = this._safePubkey(pk);
            const avatarSrc = mask ? this._maskedAvatar(pk) : this.getAvatarUrl(pk);
            const avatarKey = mask ? '' : ` data-avatar-pubkey="${safePk}"`;
            const flairHtml = mask ? '' : (this.getFlairForUser(pk) || '');
            const memberRing = mask ? '' : (typeof this._ringPeek === 'function' ? this._ringPeek(pk) : '');
            const labels = [];
            if (pk === ownerPk) labels.push('owner');
            else if (admins.includes(pk)) labels.push('admin');
            else if (mods.includes(pk)) labels.push('mod');
            if (pk === this.pubkey) labels.push('you');
            const labelHtml = labels.length
                ? `<span class="group-info-label">${labels.join(', ')}</span>`
                : '';
            const invitedHtml = typeof this._gnBadge === 'function' ? this._gnBadge(groupId, pk, baseNym) : '';
            return `<div class="group-info-member" data-pubkey="${safePk}"><img src="${this.escapeHtml(avatarSrc)}" class="avatar-message${memberRing}"${avatarKey} alt="" decoding="async" loading="lazy"><span class="group-info-nym">${window.NymSuffix.sqHtml(baseNym, suffix)}${flairHtml}</span>${labelHtml}${invitedHtml}</div>`;
        };
        const membersHtml = sorted.map(memberRow).join('');
        const acceptedCount = typeof this._gnAccepted === 'function' ? this._gnAccepted(groupId, sorted).length : sorted.length;
        const invitedLine = typeof this._gnCountLine === 'function' ? this._gnCountLine(groupId) : '';
        const html = `<div class="group-info-title">Group: "<span data-no-i18n>${this.escapeHtml((typeof this._groupLabel === 'function' ? this._groupLabel(group) : (group.name || 'Group')))}</span>"</div><div class="group-info-count">Members (${acceptedCount})${invitedLine ? ' · ' + this.escapeHtml(invitedLine) : ''}</div><div class="group-info-members">${membersHtml}</div>`;
        return { html, fetch: sorted.filter((pk) => !this._maskOf(pk)) };
    },

    toggleGroupMentionsOnly(enabled) {
        this.groupNotifyMentionsOnly = enabled;
        try { localStorage.setItem('nym_group_notify_mentions_only', String(enabled)); } catch (_) { }
        this.notePrefChanged('groupNotifyMentionsOnly');
    },

    // Thread-scoped twin of toggleGroupMentionsOnly, applying to replies in any thread.
    toggleThreadMentionsOnly(enabled) {
        this.threadNotifyMentionsOnly = enabled;
        try { localStorage.setItem('nym_thread_notify_mentions_only', String(enabled)); } catch (_) { }
        this.notePrefChanged('threadNotifyMentionsOnly');
    },

});
