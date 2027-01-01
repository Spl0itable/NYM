// settings.js - User settings: load/save, sync to Nostr, theme/color mode, image blur

const INDICATOR_SCOPES = ['disabled', 'pms', 'groups', 'pms-groups', 'everywhere'];

// Settings key -> modal section, for per-section gift wraps; unmapped keys fall through to "misc".
const NYM_SETTINGS_SECTION_KEYS = {
    appearance: ['theme', 'sound', 'autoscroll', 'showTimestamps', 'timeFormat', 'dateFormat',
        'blurOthersImages', 'chatLayout', 'chatViewMode', 'columnsLayout', 'nickStyle', 'colorMode',
        'wallpaperType', 'wallpaperCustomUrl', 'textSize', 'transparencyEnabled', 'columnsWallpaper',
        'sidebarSectionOrder', 'uiLanguage', 'colorfulMessages', 'colorfulMessagesTs', 'pubkeyFormat',
        'pubkeyFormatTs', 'largeTargets', 'largeTargetsTs', 'highContrast', 'highContrastTs', 'sidebarChannelsMode',
        'sidebarChannelsModeTs', 'streetDetail'],
    privacy: ['blockedUsers', 'friends', 'blockedKeywords', 'blockedChannels', 'blockedEmojiPacks', 'blockedRelays', 'addedRelays', 'hiddenChannels',
        'lightningAddress', 'dmForwardSecrecyEnabled', 'dmTTLSeconds', 'readReceiptsEnabled',
        'readReceiptsScope', 'typingIndicatorsEnabled', 'typingIndicatorsScope', 'acceptPMs',
        'acceptCalls', 'showStatus', 'channelCounts', 'powDifficulty', 'appVerifiedFilter', 'filterPacks',
        'encryptAtRestPreferred', 'remotePanic', 'spamFilterEnabled', 'spamFilterAggressive', 'firstMsgFilter', 'spamFilterTs'],
    messaging: ['groupChatPMOnlyMode', 'threadsEnabled', 'translateLanguage', 'translateFavoriteLanguages',
        'emojiPackFavorites', 'emojiCategoryFavorites', 'favoriteGifs', 'recentEmojis',
        'gesturesEnabled', 'swipeLeftAction', 'swipeRightAction', 'swipeThreshold',
        'swipeReactEmoji', 'swipeReactEmojiTs', 'hoverActions', 'notificationsEnabled', 'groupNotifyMentionsOnly',
        'threadNotifyMentionsOnly', 'notifyFriendsOnly', 'eventToasts',
        'syncMLSHistory', 'seenCalls', 'hidePreviews', 'hidePreviewsTs', 'voiceSpeed', 'voiceSpeedTs',
        'keepCallHistory', 'keepCallHistoryTs'],
    channels: ['pinnedChannels', 'userJoinedChannels', 'sortByProximity', 'pinnedLandingChannel',
        'hideNonPinned', 'closedPMs', 'leftGroups', 'closedPMTimes',
        'leftGroupTimes', 'leftGroupRoles'],
    data: ['lowDataMode', 'cachePMs', 'tutorialSeen', 'botPmWelcomed', 'botPmClearedAt', 'botMaxRuns', 'botAnonEnabled', 'botProModel', 'reportedTargets',
        'coverTraffic', 'keepServerHistory', 'strictForwardSecrecy', 'meshPrefer', 'meshGateway', 'meshCover', 'meshWifi']
};

const NYM_SETTINGS_NEVER_SYNCED = new Set(['connectionMode', 'relayUrl', 'relayDirectMode', 'relayDirectAck', 'relayFallbackNoticeOff', 'meshEnabled', 'meshGhostMode', 'ghostMode', 'attestAuthority', 'sidebarSectionCollapsed', 'settingsSectionsCollapsed', 'settingsSectionsSplit', 'globalEmojiBlocks', 'globalEmojiBlockUrls', 'aiConsent', 'aiTranslateConsent', 'autoEphemeral', 'vault', 'screenSecurity', 'incognitoKeyboard', 'syncDevice', 'pqDeviceId', 'backgroundConnectivity', 'backgroundConnectivityChosen', 'backgroundConnectivityTs', 'backgroundConnectivityFp', 'rememberSearches']);

// Sealed classically, never to the root-derived key (a circular lock). Spec §5.1.
const NYM_PQ_ROOT_CATEGORY = 'nymchat-pq-root';
const NYM_WALLET_CATEGORY = 'nymchat-wallet';
const SETTINGS_DELTA_OVERLAP_MS = 120000;
const SETTINGS_HAVE_MAX = 5000;
const READ_STATE_CHANNELS_MAX = 2000;
const READ_STATE_SEEN_MAX = 300;
const READ_STATE_RECENT_MS = 47 * 60 * 60 * 1000;
const READ_STATE_HEAL_TRIES = 3;
const READ_STATE_PULL_GAP_MS = 15000;

const NYM_PREF_STAMPS_KEY = 'nym_pref_sync_ts';
const NYM_SET_STAMPS_KEY = 'nym_set_sync';
const NYM_COLUMNS_SET_KEY = 'nym_columns_set';
const NYM_SETTINGS_DIRTY_KEY = 'nym_settings_dirty';
const NYM_SETTINGS_SYNCED_AT_KEY = 'nym_settings_synced_at';
const NYM_PRIVACY_ROW = Object.freeze({
    d1Bytes: 65535,
    listBytes: 61440,
    keys: Object.freeze(['blockedUsers', 'friends', 'blockedKeywords', 'blockedChannels', 'hiddenChannels']),
    full: 'Your block lists are full. Remove some blocked users, friends, keywords or channels to make room.',
    tooLarge: 'Your block lists are too large to sync to your other devices. Remove some to sync them again.',
});
const NYM_PREF_SYNC_DEBOUNCE_MS = 1500;
const NYM_PREF_SYNC_HOLD_MAX_MS = 30000;

// pq2 framing for the size budget: `pq2.` plus a fixed 1088-byte ML-KEM ciphertext, base64url.
const PQ2_PREFIX_LEN = 4;
const ML_KEM_CIPHERTEXT_BYTES = 1088;

function _normalizeIndicatorScope(value, fallback = 'pms-groups') {
    if (value === true || value === 'true') return 'everywhere';
    if (value === false || value === 'false') return 'disabled';
    if (typeof value === 'string' && INDICATOR_SCOPES.includes(value)) return value;
    return fallback;
}

Object.assign(NYM.prototype, {

    isIndicatorAllowedFor(scope, context) {
        const s = _normalizeIndicatorScope(scope);
        if (s === 'disabled') return false;
        if (s === 'everywhere') return true;
        if (s === 'pms') return context === 'pm';
        if (s === 'groups') return context === 'group';
        if (s === 'pms-groups') return context === 'pm' || context === 'group';
        return true;
    },

    isReadReceiptAllowedFor(context) {
        return this.isIndicatorAllowedFor(this.settings?.readReceiptsScope, context);
    },

    isTypingIndicatorAllowedFor(context) {
        return this.isIndicatorAllowedFor(this.settings?.typingIndicatorsScope, context);
    },

    _dropThrowawayLeftovers() {
        const self = this.pubkey || '';
        const rx = /^(nym_ephemeral_keys_|nym_groups_|nym_left_groups_|nym_last_pm_sync_|nym_nickname_|nym_image_blur_|nym_pq_link_prompt_|nym_pm_support_tokens_|nym_botanon_|nym_nwc_|nym_locked_chats:|nym_locked_pending:|nym_pinned_chats:|nym_pinned_pending:|nym_scheduled_cache:|nym_seen_marks:|nym_seen_first:|nym_unread_mentions:|nym_sidebar_folders_pending:|nym_viewed_chats:|nym_forward_recents:|nym_search_history:)([0-9a-f]{64})$/;
        const old = new Set();
        const drop = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                const m = k ? rx.exec(k) : null;
                if (m && m[2] !== self) { drop.push(k); old.add(m[2]); }
            }
        } catch (_) { }
        try {
            const A = window.NymAccounts;
            const cur = A && typeof A.activeOf === 'function' ? A.activeOf(A.read()) : null;
            if (cur && /^[0-9a-f]{64}$/.test(cur.pubkey || '') && cur.pubkey !== self) old.add(cur.pubkey);
        } catch (_) { }
        for (const k of drop) { try { localStorage.removeItem(k); } catch (_) { } }
        if (!old.size) return;
        const names = (v) => { for (const p of old) if (String(v || '').includes(p)) return true; return false; };
        for (const k of ['nym_attest_badge', 'nym_shop_active_cache']) {
            try { if (names(localStorage.getItem(k))) localStorage.removeItem(k); } catch (_) { }
        }
        try {
            const raw = localStorage.getItem('nym_channel_last_read');
            const marks = raw ? JSON.parse(raw) : null;
            if (marks && typeof marks === 'object' && !Array.isArray(marks)) {
                let hit = false;
                for (const k of Object.keys(marks)) if (names(k)) { delete marks[k]; hit = true; }
                if (hit) localStorage.setItem('nym_channel_last_read', JSON.stringify(marks));
            }
        } catch (_) { }
        if (typeof this._cacheDropNaming === 'function') this._cacheDropNaming([...old]);
    },

    async saveSyncedSettings() {
        if (!this.pubkey) return;

        try {
            await this._publishEncryptedSettings(this._buildSettingsPayload());
        } catch (error) {
        }
    },

    _serialiseNotificationsForSync() {
        try {
            if (!Array.isArray(this.notificationHistory) || this.notificationHistory.length === 0) return [];
            const cutoff = Date.now() - 24 * 60 * 60 * 1000;
            return this.notificationHistory
                .filter(n => n && n.timestamp > cutoff && !(n.channelInfo && n.channelInfo.type === 'group-invite'))
                .slice(-100)
                .map(n => {
                    const out = {
                        title: n.title,
                        body: typeof n.body === 'string' ? n.body.slice(0, 240) : '',
                        timestamp: n.timestamp,
                        receivedAt: (typeof n.receivedAt === 'number' && n.receivedAt > 0) ? n.receivedAt : undefined,
                        senderNym: n.senderNym,
                        senderPubkey: n.senderPubkey,
                        channelInfo: n.channelInfo || null,
                        eventId: n.eventId || n.channelInfo?.eventId || undefined,
                        viewed: !!n.viewed
                    };
                    if (!n.channelInfo) {
                        for (const k of ['type', 'route', 'threadRoot']) if (typeof n[k] === 'string' && n[k]) out[k] = n[k];
                        const keys = typeof this._notifQuoted === 'function' ? this._notifQuoted(n) : [];
                        if (keys.length) out.quoted = keys;
                    }
                    const ci = n.channelInfo;
                    if (n.stableId === true && out.eventId && !(ci && ci.stableId === true && ci.eventId === out.eventId)) out.stableId = true;
                    if (n.locked === true) out.locked = true;
                    return out;
                });
        } catch (_) { return []; }
    },

    _closedPMsForSync() {
        const keep = (pk) => !/^mesh:/.test(String(pk || ''));
        return {
            closedPMs: Array.from(this.closedPMs || []).filter(keep),
            closedPMTimes: this.closedPMTimes ? Object.fromEntries([...this.closedPMTimes].filter(([pk]) => keep(pk))) : {},
        };
    },

    _buildSettingsPayload() {
        return this._withSetStamps(this._withPrefStamps({
            v: 2,
            theme: this.settings.theme,
            sound: this.settings.sound,
            autoscroll: this.settings.autoscroll,
            showTimestamps: this.settings.showTimestamps,
            timeFormat: this.settings.timeFormat,
            dateFormat: this.settings.dateFormat || 'default',
            sortByProximity: this.settings.sortByProximity,
            blurOthersImages: this.blurOthersImages,
            pinnedChannels: Array.from(this.pinnedChannels),
            blockedChannels: Array.from(this.blockedChannels),
            blockedEmojiPacks: typeof this._emojiBlockSyncPayload === 'function' ? this._emojiBlockSyncPayload() : [],
            reportedTargets: typeof this._reportedForSync === 'function' ? this._reportedForSync() : {},
            userJoinedChannels: Array.from(this.userJoinedChannels),
            hiddenChannels: Array.from(this.hiddenChannels || []),
            blockedUsers: Array.from(this.blockedUsers || []),
            friends: Array.from(this.friends || []),
            blockedKeywords: Array.from(this.blockedKeywords || []),
            blockedRelays: typeof this._blockedRelaysForSync === 'function' ? this._blockedRelaysForSync() : { items: {}, removed: {} },
            lightningAddress: this.lightningAddress,
            dmForwardSecrecyEnabled: !!this.settings.dmForwardSecrecyEnabled,
            dmTTLSeconds: this.settings.dmTTLSeconds || 86400,
            readReceiptsEnabled: _normalizeIndicatorScope(this.settings.readReceiptsScope) !== 'disabled',
            readReceiptsScope: _normalizeIndicatorScope(this.settings.readReceiptsScope),
            typingIndicatorsEnabled: _normalizeIndicatorScope(this.settings.typingIndicatorsScope) !== 'disabled',
            typingIndicatorsScope: _normalizeIndicatorScope(this.settings.typingIndicatorsScope),
            pinnedLandingChannel: this.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' },
            chatLayout: this.settings.chatLayout || 'irc',
            chatViewMode: this.settings.chatViewMode === 'columns' ? 'columns' : 'single',
            columnsWallpaper: this.settings.columnsWallpaper === true,
            columnsLayout: this._colListForSync(),
            nickStyle: this.settings.nickStyle || 'fancy',
            colorMode: localStorage.getItem('nym_color_mode') || 'auto',
            wallpaperType: localStorage.getItem('nym_wallpaper_type') || 'geometric',
            wallpaperCustomUrl: localStorage.getItem('nym_wallpaper_custom_url') || '',
            powDifficulty: (typeof normalizePowDifficulty === 'function')
                ? normalizePowDifficulty(localStorage.getItem('nym_pow_difficulty'))
                : parseInt(localStorage.getItem('nym_pow_difficulty') || '0', 10),
            appVerifiedFilter: (typeof normalizeAppVerifiedFilter === 'function')
                ? normalizeAppVerifiedFilter(localStorage.getItem('nym_app_verified_filter'))
                : (localStorage.getItem('nym_app_verified_filter') || 'off'),
            filterPacks: Array.isArray(this.filterPacks) ? this.filterPacks : [],
            hideNonPinned: localStorage.getItem('nym_hide_non_pinned') === 'true',
            textSize: this.settings.textSize || parseInt(localStorage.getItem('nym_text_size') || '15', 10),
            transparencyEnabled: this.settings.transparencyEnabled === true && localStorage.getItem('nym_transparency_enabled') === 'true',
            lowDataMode: this.settings.lowDataMode || localStorage.getItem('nym_low_data_mode') === 'true',
            groupChatPMOnlyMode: this.settings.groupChatPMOnlyMode || false,
            threadsEnabled: this.settings.threadsEnabled !== false,
            botAnonEnabled: typeof this.botAnonEnabled === 'function' ? this.botAnonEnabled() : false,
            translateLanguage: this.settings.translateLanguage || '',
            translateFavoriteLanguages: this._getTranslateFavorites(),
            uiLanguage: this.settings.uiLanguage || '',
            emojiPackFavorites: this._getEmojiPackFavorites(),
            emojiCategoryFavorites: this._getDefaultCategoryFavorites(),
            ...(this._getFavoriteGifs().length ? { favoriteGifs: this._getFavoriteGifs().slice(0, 100) } : {}),
            recentEmojis: this.sanitizeRecentEmojis(this.recentEmojis),
            ...(typeof this.meshSettingsForSync === 'function' ? this.meshSettingsForSync() : {}),
            ...(typeof this.coverTrafficOn === 'function' ? { coverTraffic: this.coverTrafficOn() } : {}),
            ...(typeof this.serverHistoryChoice === 'function' ? { keepServerHistory: this.serverHistoryChoice(), strictForwardSecrecy: this.fsStrict() } : {}),
            gesturesEnabled: this.settings.gesturesEnabled !== false,
            swipeLeftAction: this.settings.swipeLeftAction || 'quote',
            swipeRightAction: this.settings.swipeRightAction || 'translate',
            swipeThreshold: this.settings.swipeThreshold || 60,
            hoverActions: window.NymMessageActions.normalizeHoverActions(this.settings.hoverActions),
            ...(localStorage.getItem('nym_swipe_react_emoji')
                ? {
                    swipeReactEmoji: localStorage.getItem('nym_swipe_react_emoji'),
                    swipeReactEmojiTs: parseInt(localStorage.getItem('nym_swipe_react_emoji_ts') || '0', 10) || 0,
                }
                : {}),
            sidebarSectionOrder: this._getSidebarSectionOrder(),
            notificationsEnabled: this.notificationsEnabled !== false,
            groupNotifyMentionsOnly: this.groupNotifyMentionsOnly || false,
            threadNotifyMentionsOnly: this.threadNotifyMentionsOnly || false,
            notifyFriendsOnly: this.notifyFriendsOnly || false,
            ...(typeof this.eventToastSettingsForSync === 'function' && this.eventToastSettingsForSync()
                ? { eventToasts: this.eventToastSettingsForSync() }
                : {}),
            ...this._closedPMsForSync(),
            leftGroups: Array.from(this.leftGroups || []),
            leftGroupTimes: this.leftGroupTimes ? Object.fromEntries(this.leftGroupTimes) : {},
            leftGroupRoles: typeof this._giLeftRolesForSync === 'function' ? this._giLeftRolesForSync() : {},
            acceptPMs: this.settings.acceptPMs || 'enabled',
            acceptCalls: this.settings.acceptCalls || 'enabled',
            seenCalls: this._seenCallsForSync(),
            syncMLSHistory: this.settings.syncMLSHistory !== false,
            showStatus: this.settings.showStatus === false ? false : (this.settings.showStatus === 'friends' ? 'friends' : true),
            channelCounts: this.settings.channelCounts !== false,
            cachePMs: this.settings.cachePMs !== false,
            tutorialSeen: localStorage.getItem('nym_tutorial_seen') === 'true',
            botPmWelcomed: localStorage.getItem('nym_botpm_welcomed') === 'true',
            botPmClearedAt: this._getBotPmClearedAt() || 0,
            botMaxRuns: typeof this.botMaxRuns === 'function' ? this.botMaxRuns() : 0,
            botProModel: localStorage.getItem('nym_botpm_pro_model') || '',
            streetDetail: localStorage.getItem('nym_street_detail') !== '0',
            encryptAtRestPreferred: localStorage.getItem('nym_encrypt_at_rest_pref') === '1',
            remotePanic: typeof this.remotePanicEnabled === 'function' ? this.remotePanicEnabled() : false,
            ...this._stampedPrefsForSync()
        }));
    },

    _setListsForSync() {
        return {
            blockedUsers: Array.from(this.blockedUsers || []),
            friends: Array.from(this.friends || []),
            blockedKeywords: Array.from(this.blockedKeywords || []),
            blockedChannels: Array.from(this.blockedChannels || []),
            hiddenChannels: Array.from(this.hiddenChannels || []),
            pinnedChannels: Array.from(this.pinnedChannels || []),
            userJoinedChannels: Array.from(this.userJoinedChannels || []),
            translateFavoriteLanguages: typeof this._getTranslateFavorites === 'function' ? this._getTranslateFavorites() : [],
            emojiPackFavorites: typeof this._getEmojiPackFavorites === 'function' ? this._getEmojiPackFavorites() : [],
            emojiCategoryFavorites: typeof this._getDefaultCategoryFavorites === 'function' ? this._getDefaultCategoryFavorites() : [],
            favoriteGifs: typeof this._getFavoriteGifs === 'function' ? this._getFavoriteGifs().slice(0, 100) : [],
            blockedEmojiPacks: typeof this._emojiBlockSyncPayload === 'function' ? this._emojiBlockSyncPayload() : [],
        };
    },

    _setStates() {
        try {
            const raw = JSON.parse(localStorage.getItem(NYM_SET_STAMPS_KEY) || 'null');
            return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        } catch (_) { return {}; }
    },

    _setStatesSave(states) {
        try { localStorage.setItem(NYM_SET_STAMPS_KEY, JSON.stringify(states)); } catch (_) { }
    },

    _withSetStamps(payload) {
        const M = window.NymSyncMerge;
        if (!M || typeof M.setObserve !== 'function' || !payload) return payload;
        const lists = this._setListsForSync();
        const prev = this._setStates();
        const now = Date.now();
        const next = {};
        for (const name of Object.keys(M.SETS)) next[name] = M.setObserve(prev[name], name, lists[name] || [], now);
        if (JSON.stringify(next) !== JSON.stringify(prev)) this._setStatesSave(next);
        Object.assign(payload, M.setWires(Object.assign({}, lists, payload), next));
        if (typeof M.colObserve === 'function' && Array.isArray(payload.columnsLayout)) {
            const prevCol = this._colState();
            const col = M.colObserve(prevCol, payload.columnsLayout, now, 0, this._prefStamps().columnsLayout || 0);
            if (JSON.stringify(col) !== JSON.stringify(prevCol)) this._colStateSave(col);
            payload[M.COL_WIRE] = M.colWire(col, payload.columnsLayout, payload.columnsLayoutTs || 0);
        }
        return payload;
    },

    _colListForSync() {
        if (Array.isArray(this.columnsLayout)) return this.columnsLayout;
        try {
            const v = JSON.parse(localStorage.getItem('nym_columns_layout') || '[]');
            return Array.isArray(v) ? v : [];
        } catch (_) { return []; }
    },

    _colState() {
        try {
            const raw = JSON.parse(localStorage.getItem(NYM_COLUMNS_SET_KEY) || 'null');
            return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
        } catch (_) { return null; }
    },

    _colEnsure() {
        const M = window.NymSyncMerge;
        if (!M || typeof M.colObserve !== 'function' || this._colState()) return;
        this._colStateSave(M.colObserve(null, this._colListForSync(), Date.now(), 0, this._prefStamps().columnsLayout || 0));
    },

    _colNote(list) {
        const M = window.NymSyncMerge;
        if (!M || typeof M.colObserve !== 'function') return;
        const prev = this._colState();
        const next = M.colObserve(prev, list, Date.now(), 0, this._prefStamps().columnsLayout || 0);
        if (JSON.stringify(next) !== JSON.stringify(prev)) this._colStateSave(next);
    },

    _colStateSave(state) {
        try { localStorage.setItem(NYM_COLUMNS_SET_KEY, JSON.stringify(state)); } catch (_) { }
    },

    _colNoteReset(now) {
        const M = window.NymSyncMerge;
        if (!M || typeof M.colObserve !== 'function') return;
        const at = now > 0 ? now : Date.now();
        this._colStateSave(M.colObserve(this._colState(), [], at, at, at));
    },

    _setStatesAdopt(states, behind) {
        const M = window.NymSyncMerge;
        if (!M || !states) return;
        const lists = this._setListsForSync();
        const cur = this._setStates();
        const now = Date.now();
        for (const name of Object.keys(states)) cur[name] = M.setAdopt(states[name], name, lists[name] || [], now);
        this._setStatesSave(cur);
        if (!behind) return;
        const lookup = this._settingsSectionLookup || (this._splitSettingsBySection({}), this._settingsSectionLookup) || {};
        if (this._publishedSectionJson) {
            for (const name of Object.keys(states)) {
                const section = lookup[name];
                if (section) delete this._publishedSectionJson[`nymchat-settings-${section}`];
            }
        }
        setTimeout(() => { if (!this._settingsSaveTimer) this._debouncedNostrSettingsSave(2000, { wanted: true }); }, 0);
    },

    _withPrefStamps(payload) {
        const M = window.NymSyncMerge;
        if (!M || !payload) return payload;
        const ts = this._prefStamps();
        for (const name of Object.keys(M.STAMPED)) {
            if (!M.STAMPED[name].some((k) => k in payload)) continue;
            payload[name + 'Ts'] = ts[name] > 0 ? ts[name] : 0;
            payload[name + 'Fp'] = M.prefFp(payload, M.STAMPED[name]);
        }
        return payload;
    },

    _prefStamps() {
        const M = window.NymSyncMerge;
        let m;
        try {
            const raw = JSON.parse(localStorage.getItem(NYM_PREF_STAMPS_KEY) || '{}');
            m = M ? M.tsMapNorm(raw) : {};
        } catch (_) { m = {}; }
        return this._withEarlierPrefChoices(m);
    },

    _withEarlierPrefChoices(m) {
        try {
            if (!(m.botProModel > 0) && localStorage.getItem('nym_botpm_pro_model')) m.botProModel = 1;
            if (!(m.streetDetail > 0) && localStorage.getItem('nym_street_detail') === '0') m.streetDetail = 1;
            for (const [name, key] of [['coverTraffic', 'nym_cover_traffic'], ['keepServerHistory', 'nym_keep_server_history'], ['strictForwardSecrecy', 'nym_fs_strict'], ['meshPrefer', 'nym_mesh_prefer'], ['meshGateway', 'nym_mesh_gateway'], ['meshCover', 'nym_mesh_cover']]) {
                if (!(m[name] > 0) && localStorage.getItem(key) !== null) m[name] = 1;
            }
            if (!(m.columnsLayout > 0)) {
                const cols = JSON.parse(localStorage.getItem('nym_columns_layout') || '[]');
                if (Array.isArray(cols) && cols.length) m.columnsLayout = 1;
            }
        } catch (_) { }
        return m;
    },

    _prefStampSet(name, ts) {
        const m = this._prefStamps();
        if (ts > 0) m[name] = Math.floor(ts); else delete m[name];
        try { localStorage.setItem(NYM_PREF_STAMPS_KEY, JSON.stringify(m)); } catch (_) { }
    },

    notePrefChanged(names) {
        if (this._applyingRemoteSettings) return;
        const now = Date.now();
        for (const name of [].concat(names)) if (name) this._prefStampSet(name, now);
        try { localStorage.setItem(NYM_SETTINGS_DIRTY_KEY, '1'); } catch (_) { }
        this.paintSettingsSync();
        this._debouncedNostrSettingsSave(NYM_PREF_SYNC_DEBOUNCE_MS, { wanted: true });
    },

    flushSettingsSave() {
        const inflight = this._settingsPublishInflight;
        const held = this._settingsSaveHeldSince > 0 ? this._settingsSaveHeldSince : 0;
        if (!this._settingsSaveTimer && !held) return inflight ? inflight.then(() => true, () => false) : Promise.resolve(false);
        const queued = this._settingsSaveTimer && this._settingsSaveSince > 0 ? this._settingsSaveSince : 0;
        const since = held && queued ? Math.min(held, queued) : (held || queued);
        if (this._settingsSaveTimer) clearTimeout(this._settingsSaveTimer);
        this._settingsSaveTimer = null;
        this._settingsSaveDue = 0;
        this._settingsSaveSince = 0;
        this._settingsSaveHeldSince = 0;
        if (typeof nostrSettingsSave !== 'function') return Promise.resolve(false);
        return Promise.resolve(inflight).catch(() => { }).then(() => nostrSettingsSave({ flush: true, since })).then(() => true, () => false);
    },

    _holdSettingsSave(since) {
        const at = since > 0 ? since : Date.now();
        if (!(this._settingsSaveHeldSince > 0) || at < this._settingsSaveHeldSince) this._settingsSaveHeldSince = at;
        try { localStorage.setItem(NYM_SETTINGS_DIRTY_KEY, '1'); } catch (_) { }
        this.paintSettingsSync();
        return true;
    },

    _holdSettingsSaveForReplay(since) {
        if (!(this._restoreFromD1Depth > 0)) return false;
        return this._holdSettingsSave(since);
    },

    _flushHeldSettingsSave() {
        const since = this._settingsSaveHeldSince;
        if (!(since > 0) || this._restoreFromD1Depth > 0 || this._applyingRemoteSettings) return;
        this._settingsSaveHeldSince = 0;
        this._debouncedNostrSettingsSave(NYM_PREF_SYNC_DEBOUNCE_MS, { since });
    },

    _forgetPublishedPrefs(names) {
        const M = window.NymSyncMerge;
        if (!M) return;
        const lookup = this._settingsSectionLookup || (this._splitSettingsBySection({}), this._settingsSectionLookup);
        const tags = new Set();
        for (const name of [].concat(names)) {
            const keys = M.STAMPED[name];
            const section = keys && lookup ? lookup[keys[0]] : null;
            if (section) tags.add(`nymchat-settings-${section}`);
        }
        for (const dTag of tags) {
            if (this._publishedSectionJson) delete this._publishedSectionJson[dTag];
            if (typeof this._d1Category === 'function') {
                Promise.resolve(this._d1Category(dTag)).then((category) => this._clearSettingsContentHashes([category]), () => { });
            }
        }
    },

    _voiceSpeedWire(raw) {
        const v = Number(raw);
        return String([1, 1.5, 2].indexOf(v) >= 0 ? v : 1);
    },

    _stampedPrefsForSync() {
        const ls = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
        const ts = this._prefStamps();
        return {
            spamFilterEnabled: ls('nym_spam_filter_enabled') !== 'false',
            spamFilterAggressive: ls('nym_spam_filter_aggressive') !== 'false',
            firstMsgFilter: ls('nym_first_msg_filter') !== 'false',
            spamFilterTs: ts.spamFilter || 0,
            hidePreviews: ls('nym_hide_previews') === '1',
            hidePreviewsTs: ts.hidePreviews || 0,
            colorfulMessages: ls('nym_colorful_messages') === '1',
            colorfulMessagesTs: ts.colorfulMessages || 0,
            pubkeyFormat: ls('nym_pubkey_format') === 'hex' ? 'hex' : 'npub',
            pubkeyFormatTs: ts.pubkeyFormat || 0,
            voiceSpeed: this._voiceSpeedWire(ls('nym_voice_speed')),
            voiceSpeedTs: ts.voiceSpeed || 0,
            keepCallHistory: ls('nym_keep_call_history') !== 'off',
            keepCallHistoryTs: ts.keepCallHistory || 0,
            largeTargets: ls('nym_large_targets') === '1',
            largeTargetsTs: ts.largeTargets || 0,
            highContrast: ls('nym_high_contrast') === '1',
            highContrastTs: ts.highContrast || 0,
            sidebarChannelsMode: ls('nym_sidebar_channels_mode') === 'stream' ? 'stream' : 'list',
            sidebarChannelsModeTs: ts.sidebarChannelsMode || 0,
            ...(typeof this._addedRelaysForSync === 'function'
                ? { addedRelays: this._addedRelaysForSync(), addedRelaysTs: ts.addedRelays || 0 }
                : {})
        };
    },

    setSpamFilter(opts) {
        const o = opts || {};
        if (typeof o.enabled === 'boolean') this.spamFilterEnabled = o.enabled;
        if (typeof o.aggressive === 'boolean') this.spamFilterAggressive = o.aggressive;
        this._persistSpamFilter();
        this._syncSpamFilterUi();
        this.notePrefChanged('spamFilter');
        this._spamFilterChanged();
    },

    setFirstMsgFilter(on) {
        this.firstMsgFilter = on !== false;
        try { localStorage.setItem('nym_first_msg_filter', this.firstMsgFilter ? 'true' : 'false'); } catch (_) { }
        this._syncSpamFilterUi();
        this.notePrefChanged('spamFilter');
        if (typeof this._fmRefreshView === 'function') this._fmRefreshView();
    },

    _spamFilterChanged() {
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged({ force: true });
        if (typeof this._refreshRenderedVisibility === 'function') this._refreshRenderedVisibility();
    },

    _syncSpamFilterUi() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const on = this.spamFilterEnabled !== false;
        const sel = document.getElementById('spamFilterToggle');
        if (sel) sel.checked = on;
        const agg = document.getElementById('spamFilterAggressiveToggle');
        if (agg) {
            agg.checked = this.spamFilterAggressive !== false;
            agg.disabled = !on;
        }
        const first = document.getElementById('firstMsgFilterToggle');
        if (first) first.checked = this.firstMsgFilter !== false;
    },

    _persistSpamFilter() {
        try {
            localStorage.setItem('nym_spam_filter_enabled', this.spamFilterEnabled === false ? 'false' : 'true');
            localStorage.setItem('nym_spam_filter_aggressive', this.spamFilterAggressive === false ? 'false' : 'true');
        } catch (_) { }
    },

    _applyStampedPrefs(s) {
        const M = window.NymSyncMerge;
        if (!M || !s || typeof s !== 'object') return false;
        const stamps = this._prefStamps();
        let skipped = false;
        const ls = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { } };
        const stamped = (name, keys, valid, set) => {
            if (!keys.some((k) => k in s)) return;
            if (!valid()) return;
            const remote = s[name + 'Ts'];
            if (!M.prefTake(stamps[name], remote)) { skipped = true; return; }
            try { set(); } catch (_) { }
            this._prefStampSet(name, typeof remote === 'number' && isFinite(remote) ? remote : 0);
        };
        stamped('spamFilter', ['spamFilterEnabled', 'spamFilterAggressive', 'firstMsgFilter'],
            () => typeof s.spamFilterEnabled === 'boolean' || typeof s.spamFilterAggressive === 'boolean' || typeof s.firstMsgFilter === 'boolean', () => {
                if (typeof s.spamFilterEnabled === 'boolean') this.spamFilterEnabled = s.spamFilterEnabled;
                if (typeof s.spamFilterAggressive === 'boolean') this.spamFilterAggressive = s.spamFilterAggressive;
                const firstWas = this.firstMsgFilter;
                if (typeof s.firstMsgFilter === 'boolean') {
                    this.firstMsgFilter = s.firstMsgFilter;
                    ls('nym_first_msg_filter', s.firstMsgFilter ? 'true' : 'false');
                }
                this._persistSpamFilter();
                this._syncSpamFilterUi();
                this._spamFilterChanged();
                if (firstWas !== this.firstMsgFilter && typeof this._fmRefreshView === 'function') this._fmRefreshView();
            });
        stamped('hidePreviews', ['hidePreviews'], () => typeof s.hidePreviews === 'boolean', () => {
            if (window.NymLayout && typeof window.NymLayout.setHidePreviews === 'function') window.NymLayout.setHidePreviews(s.hidePreviews);
            else ls('nym_hide_previews', s.hidePreviews ? '1' : null);
        });
        stamped('colorfulMessages', ['colorfulMessages'], () => typeof s.colorfulMessages === 'boolean', () => {
            if (window.NymLayout && typeof window.NymLayout.setColorful === 'function') window.NymLayout.setColorful(s.colorfulMessages);
            else ls('nym_colorful_messages', s.colorfulMessages ? '1' : null);
        });
        stamped('pubkeyFormat', ['pubkeyFormat'], () => s.pubkeyFormat === 'hex' || s.pubkeyFormat === 'npub', () => {
            ls('nym_pubkey_format', s.pubkeyFormat);
        });
        stamped('voiceSpeed', ['voiceSpeed'], () => (typeof s.voiceSpeed === 'string' || typeof s.voiceSpeed === 'number') && [1, 1.5, 2].indexOf(Number(s.voiceSpeed)) >= 0, () => {
            ls('nym_voice_speed', this._voiceSpeedWire(s.voiceSpeed));
            if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function' && window.NymMediaNotes) {
                document.querySelectorAll('.nym-voice-speed').forEach((b) => { b.textContent = window.NymMediaNotes.speedLabel(Number(s.voiceSpeed)); });
            }
        });
        stamped('keepCallHistory', ['keepCallHistory'], () => typeof s.keepCallHistory === 'boolean', () => {
            if (typeof this.setKeepCallHistory === 'function') this.setKeepCallHistory(s.keepCallHistory, { fromSync: true, ts: s.keepCallHistoryTs });
            else ls('nym_keep_call_history', s.keepCallHistory ? null : 'off');
        });
        stamped('largeTargets', ['largeTargets'], () => typeof s.largeTargets === 'boolean', () => {
            if (window.NymLayout && typeof window.NymLayout.setLargeTargets === 'function') window.NymLayout.setLargeTargets(s.largeTargets);
            else ls('nym_large_targets', s.largeTargets ? '1' : null);
        });
        stamped('highContrast', ['highContrast'], () => typeof s.highContrast === 'boolean', () => {
            if (window.NymLayout && typeof window.NymLayout.setHighContrast === 'function') window.NymLayout.setHighContrast(s.highContrast);
            else ls('nym_high_contrast', s.highContrast ? '1' : null);
        });
        stamped('sidebarChannelsMode', ['sidebarChannelsMode'], () => s.sidebarChannelsMode === 'list' || s.sidebarChannelsMode === 'stream', () => {
            if (typeof this.setPublicMode === 'function') this.setPublicMode(s.sidebarChannelsMode, { fromSync: true });
            else ls('nym_sidebar_channels_mode', s.sidebarChannelsMode);
        });
        stamped('addedRelays', ['addedRelays'], () => Array.isArray(s.addedRelays), () => {
            if (typeof this.applySyncedAddedRelays === 'function') this.applySyncedAddedRelays(s.addedRelays);
        });
        return skipped;
    },

    // Lowercased UUID is regex-safe.
    _groupSyncDTag(prefix, groupId) {
        return `${prefix}-${String(groupId).toLowerCase()}`;
    },

    // Relays only see this digest, so members' self-sync wraps don't share a d-tag exposing group membership.
    async _syncOuterDTag(dTag) {
        const data = new TextEncoder().encode(`${this.pubkey}:${dTag}`);
        const buf = await crypto.subtle.digest('SHA-256', data);
        const b = new Uint8Array(buf);
        let s = '';
        for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
        return s;
    },

    // Opaque so the row key can't be joined across members to reveal group membership.
    async _d1Category(dTag) {
        return `nymchat-${await this._syncOuterDTag('d1:' + dTag)}`;
    },

    // Clear the ephemeral keys (security-relevant) but keep history wraps so the user's backlog stays in D1.
    _clearGroupSyncData(groupId) {
        try { this._saveSettingsBlobToD1(this._groupSyncDTag('nymchat-keys', groupId), JSON.stringify({})); } catch (_) { }
    },

    _splitSettingsBySection(settingsData) {
        const map = NYM_SETTINGS_SECTION_KEYS;
        const lookup = this._settingsSectionLookup || (this._settingsSectionLookup = (() => {
            const o = {};
            for (const [section, keys] of Object.entries(map)) for (const k of keys) o[k] = section;
            const M = window.NymSyncMerge;
            if (M) {
                for (const name of Object.keys(M.STAMPED)) {
                    const section = o[M.STAMPED[name][0]];
                    if (!section) continue;
                    o[name + 'Ts'] = section;
                    o[name + 'Fp'] = section;
                }
                for (const name of Object.keys(M.SETS || {})) if (o[name]) o[name + M.SET_SUFFIX] = o[name];
                if (M.COL_WIRE && o.columnsLayout) o[M.COL_WIRE] = o.columnsLayout;
            }
            return o;
        })());
        const out = {};
        for (const [key, val] of Object.entries(settingsData)) {
            if (NYM_SETTINGS_NEVER_SYNCED.has(key)) continue;
            const section = lookup[key] || 'misc';
            (out[section] || (out[section] = { v: settingsData.v || 2 }))[key] = val;
        }
        return out;
    },

    // Coalesces rapid state changes (e.g. incoming group messages) into a single Nostr publish.
    _settingsSyncNoteFor() {
        let n = this._settingsSyncNote;
        if (!n || n.pk !== this.pubkey) {
            let at = 0;
            try { at = Number(localStorage.getItem(NYM_SETTINGS_SYNCED_AT_KEY)) || 0; } catch (_) { }
            n = this._settingsSyncNote = { pk: this.pubkey, at, busy: false, saveFailed: false, loadFailed: false };
        }
        return n;
    },

    _noteSettingsSync(change) {
        const n = Object.assign(this._settingsSyncNoteFor(), change);
        if (change.at) { try { localStorage.setItem(NYM_SETTINGS_SYNCED_AT_KEY, String(change.at)); } catch (_) { } }
        this.paintSettingsSync();
        return n;
    },

    settingsSyncKind() {
        const n = this._settingsSyncNoteFor();
        let dirty = false;
        try { dirty = localStorage.getItem(NYM_SETTINGS_DIRTY_KEY) === '1'; } catch (_) { }
        const locked = !!this._settingsRestoreUnreadable && typeof this.pqRootLocked === 'function' && this.pqRootLocked();
        return window.NymLayoutModel.syncKind({
            durable: !!this.pubkey && typeof isNostrLoggedIn === 'function' && isNostrLoggedIn(),
            locked,
            online: typeof navigator === 'undefined' || navigator.onLine !== false,
            busy: n.busy,
            failed: n.saveFailed || n.loadFailed || !!this._settingsRestoreUnreadable,
            dirty,
            at: n.at,
        });
    },

    settingsSyncText(kind, now) {
        if (kind === 'locked') return this.uiText('Link this device to sync your settings');
        if (kind === 'offline') return this.uiText('Offline. Settings will sync when you reconnect.');
        if (kind === 'busy') return this.uiText('Syncing settings…');
        if (kind === 'error') return this.uiText("Couldn't sync settings. Tap to try again.");
        if (kind === 'waiting') return this.uiText('Changes waiting to sync');
        if (kind === 'never') return this.uiText('Settings not synced yet');
        const at = this._settingsSyncNoteFor().at;
        if (now - at < 60000) return this.uiText('Settings synced just now');
        return this.uiText('Settings synced {time} ago', { time: window.NymLayoutModel.relativeTime(now, at, (s) => this.uiText(s)) });
    },

    paintSettingsSync() {
        if (!this._settingsPanelOpen() || !window.NymLayoutModel) return;
        const row = document.getElementById('settingsSyncStatus');
        if (!row) return;
        const kind = this.settingsSyncKind();
        row.classList.toggle('nm-hidden', kind === 'off');
        row.dataset.kind = kind;
        const label = row.querySelector('.settings-sync-text');
        const text = kind === 'off' ? '' : this.settingsSyncText(kind, Date.now());
        if (label && label.textContent !== text) label.textContent = text;
    },

    settingsSyncOpened() {
        this.paintSettingsSync();
        if (this._settingsSyncTick) clearInterval(this._settingsSyncTick);
        this._settingsSyncTick = setInterval(() => {
            if (this._settingsPanelOpen()) { this.paintSettingsSync(); return; }
            clearInterval(this._settingsSyncTick);
            this._settingsSyncTick = null;
        }, 5000);
        const kind = this.settingsSyncKind();
        if (this._settingsHydrated && (kind === 'error' || (kind === 'ok' && Date.now() - this._settingsSyncNoteFor().at > 60000))) this.settingsSyncNow();
    },

    async settingsSyncNow() {
        const kind = this.settingsSyncKind();
        if (kind === 'off' || kind === 'busy') return;
        if (kind === 'locked' && typeof window.openSettingsAt === 'function') { window.openSettingsAt('pqRootLink'); return; }
        this._noteSettingsSync({ busy: true });
        try {
            const unread = !!this._settingsRestoreUnreadable;
            await this.settingsLoadFromD1(unread ? undefined : { delta: true });
            let dirty = false;
            try { dirty = localStorage.getItem(NYM_SETTINGS_DIRTY_KEY) === '1'; } catch (_) { }
            if (this._settingsHydrated && (dirty || this._settingsSyncNoteFor().saveFailed)) {
                if (this._settingsSaveTimer) clearTimeout(this._settingsSaveTimer);
                this._settingsSaveTimer = null;
                this._settingsSaveDue = 0;
                this._settingsSaveSince = 0;
                if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
                return;
            }
        } catch (_) { }
        this._noteSettingsSync({ busy: false });
    },

    _settingsPanelOpen() {
        if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return false;
        const modal = document.getElementById('settingsModal');
        return !!(modal && modal.classList && typeof modal.classList.contains === 'function' && modal.classList.contains('active'));
    },

    _debouncedNostrSettingsSave(delayMs = 5000, opts) {
        if (this._applyingRemoteSettings) return;
        if (this._restoreFromD1Depth > 0) {
            if (opts && opts.wanted) this._holdSettingsSaveForReplay();
            return;
        }
        const now = Date.now();
        let since = this._settingsSaveTimer && this._settingsSaveSince ? this._settingsSaveSince : now;
        if (opts && opts.since > 0 && opts.since < since) since = opts.since;
        const hold = this._settingsPanelOpen();
        const wait = hold ? NYM_PREF_SYNC_HOLD_MAX_MS : delayMs;
        const due = (hold ? since : now) + wait;
        if (this._settingsSaveTimer && this._settingsSaveDue) {
            if (hold && this._settingsSaveDue === due) return;
            if (!hold && this._settingsSaveDue < due && (this._settingsSaveDelay || 0) < delayMs) return;
        }
        if (this._settingsSaveTimer) clearTimeout(this._settingsSaveTimer);
        this._settingsSaveSince = since;
        this._settingsSaveDue = due;
        this._settingsSaveDelay = wait;
        this._settingsSaveTimer = setTimeout(() => {
            const first = this._settingsSaveSince;
            this._settingsSaveTimer = null;
            this._settingsSaveDue = 0;
            this._settingsSaveSince = 0;
            if (this._holdSettingsSaveForReplay(first)) return;
            if (this._applyingRemoteSettings) { this._holdSettingsSave(first); return; }
            if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        }, Math.max(0, due - now));
    },

    _saveSettingsOrHold() {
        if (this._applyingRemoteSettings || this._holdSettingsSaveForReplay()) return;
        if (!this._settingsPanelOpen()) {
            if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
            return;
        }
        try { localStorage.setItem(NYM_SETTINGS_DIRTY_KEY, '1'); } catch (_) { }
        this.paintSettingsSync();
        this._debouncedNostrSettingsSave(NYM_PREF_SYNC_DEBOUNCE_MS);
    },

    // Flushes one reconcile save if a save was suppressed while loading.
    _markSettingsHydrated() {
        if (this._settingsHydrated) return;
        this._settingsHydrated = true;
        let dirty = false;
        try { dirty = localStorage.getItem(NYM_SETTINGS_DIRTY_KEY) === '1'; } catch (_) { }
        if (this._settingsSavePending || dirty) {
            this._settingsSavePending = false;
            if (this._settingsPanelOpen()) this._debouncedNostrSettingsSave(NYM_PREF_SYNC_DEBOUNCE_MS, { wanted: true });
            else if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
        } else {
            // Snapshot so a no-op background save won't re-publish and trigger a self-echo reload.
            try {
                const sections = this._splitSettingsBySection(this._buildSettingsPayload());
                this._publishedSectionJson = {};
                for (const [section, payload] of Object.entries(sections)) {
                    this._publishedSectionJson[`nymchat-settings-${section}`] = JSON.stringify(payload);
                }
            } catch (_) { }
        }
        if (Array.isArray(this._onHydratedCbs)) {
            const cbs = this._onHydratedCbs;
            this._onHydratedCbs = null;
            for (const cb of cbs) { try { cb(); } catch (_) { } }
        }
        if (typeof this.maybePromptEncryptAtRest === 'function') {
            setTimeout(() => { try { this.maybePromptEncryptAtRest(); } catch (_) { } }, 2500);
        }
        if (window.NymKeyBackup) setTimeout(() => { window.NymKeyBackup.remindOldBackup().catch(() => { }); }, 6000);
    },

    // Device-spanning flags (tutorial seen, bot welcome sent) must apply before onboarding decides.
    _onSettingsHydrated(cb) {
        if (typeof cb !== 'function') return;
        if (this._settingsHydrated) { try { cb(); } catch (_) { } return; }
        if (!this._onHydratedCbs) this._onHydratedCbs = [];
        this._onHydratedCbs.push(cb);
    },

    // Hydration waits for the applied settings so device-spanning flags land before the tutorial decides.
    _flushSettingsLoadBuffer(subId) {
        const buf = (this._settingsLoadBuffer && subId) ? this._settingsLoadBuffer.get(subId) : null;
        if (buf) this._settingsLoadBuffer.delete(subId);
        // Sections are authoritative; legacy blob only when none exist; apply oldest-to-newest.
        let tagged = (buf && buf.byTag) ? Object.entries(buf.byTag) : [];
        if (tagged.some(([t]) => t !== 'nymchat-settings')) {
            tagged = tagged.filter(([t]) => t !== 'nymchat-settings');
        }
        tagged.sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
        if (tagged.length && buf.newestTs && buf.newestTs > (this._lastSettingsSyncTs || 0)) {
            this._lastSettingsSyncTs = buf.newestTs;
            try { localStorage.setItem('nym_last_settings_sync_ts', String(buf.newestTs)); } catch (_) { }
            if (typeof applyNostrSettings === 'function') {
                (async () => { for (const [, sec] of tagged) await applyNostrSettings(sec.settings, { rowTs: (sec.ts || 0) * 1000 }); })()
                    .catch(() => { })
                    .finally(() => this._markSettingsHydrated());
                return;
            }
        }
        this._markSettingsHydrated();
    },

    _buildGroupConversationsSync() {
        if (!this.groupConversations || this.groupConversations.size === 0) return null;
        const data = {};
        for (const [groupId, group] of this.groupConversations) {
            data[groupId] = this._groupSyncEntryOf(group);
        }
        return data;
    },

    // No per-group cap: history is time-bucketed into month-sized gift wraps at publish time.
    _buildGroupHistorySync() {
        if (!this.pmMessages || this.pmMessages.size === 0) return null;
        const data = {};
        for (const [convKey, messages] of this.pmMessages) {
            if (convKey.startsWith('group-') && messages.length > 0) {
                const shown = messages.filter(m => m && (m.isOwn || m.pubkey === this.pubkey || !(this.blockedUsers && this.blockedUsers.has(m.pubkey))));
                if (!shown.length) continue;
                data[convKey] = shown.map(m => ({
                    id: m.id,
                    pubkey: m.pubkey,
                    content: m.content,
                    created_at: m.created_at,
                    isOwn: m.isOwn,
                    groupId: m.groupId,
                    nymMessageId: m.nymMessageId
                }));
            }
        }
        return Object.keys(data).length > 0 ? data : null;
    },

    // YYYYMM bucket id for a unix-seconds timestamp.
    _historyBucketId(tsSeconds) {
        const d = new Date((tsSeconds || 0) * 1000);
        return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    },

    _nip44PaddedLen(len) {
        if (len <= 32) return 32;
        const nextPower = 1 << (Math.floor(Math.log2(len - 1)) + 1);
        const chunk = nextPower <= 256 ? 32 : nextPower / 8;
        return chunk * (Math.floor((len - 1) / chunk) + 1);
    },

    // NIP-44 v2 payload length: base64(version | nonce | ciphertext | mac).
    _nip44PayloadLen(plaintextBytes) {
        const raw = 1 + 32 + (2 + this._nip44PaddedLen(plaintextBytes)) + 32;
        return Math.ceil(raw / 3) * 4;
    },

    // Exact: prefix + base64url 1088-byte KEM ciphertext + dot + base64url AEAD (inner + 16-byte tag).
    _pq2PayloadLen(innerLen) {
        const b64u = (n) => Math.ceil(n * 4 / 3);
        return PQ2_PREFIX_LEN + b64u(ML_KEM_CIPHERTEXT_BYTES) + 1 + b64u(innerLen + 16);
    },

    // pq2 adds ~1.5 KB and inflates both layers by a third, so budget against it or shards overflow.
    _wrappedSizeForRumor(rumorBytes, pq2 = false) {
        const SEAL_OVERHEAD = 200;   // kind/created_at/tags/pubkey/id/sig
        const WRAP_OVERHEAD = 320;   // same, plus the p/d/k tags added here
        const layer = (n) => pq2
            ? this._pq2PayloadLen(this._nip44PayloadLen(n))
            : this._nip44PayloadLen(n);
        const sealJson = layer(rumorBytes) + SEAL_OVERHEAD;
        return layer(sealJson) + WRAP_OVERHEAD + 10;
    },

    // Largest rumor whose wrapped event still clears the relay gate; memoized.
    _maxRumorBytesForWrap(limit = 65000, pq2 = false) {
        if (!this._maxRumorCache) this._maxRumorCache = {};
        const key = `${limit}:${pq2 ? 2 : 0}`;
        const hit = this._maxRumorCache[key];
        if (hit) return hit;
        let lo = 32, hi = 64 * 1024, best = 32;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (this._wrappedSizeForRumor(mid, pq2) <= limit) { best = mid; lo = mid + 1; }
            else hi = mid - 1;
        }
        this._maxRumorCache[key] = best;
        return best;
    },

    // Whether a self-addressed wrap published now will carry the pq2 layer.
    _selfWrapUsesPq2() {
        return !!(typeof this.pqSelfKeyFor === 'function' && this.pqSelfKeyFor()
            && typeof this.pqSelfUsesPq2 === 'function' && this.pqSelfUsesPq2());
    },

    _privacyListsBytes(lists) {
        const o = {};
        for (const k of NYM_PRIVACY_ROW.keys) o[k] = Array.from((lists && lists[k]) || []);
        return new TextEncoder().encode(JSON.stringify(o)).length;
    },

    _privacyFitsWith(field, value) {
        const lists = {
            blockedUsers: this.blockedUsers, friends: this.friends, blockedKeywords: this.blockedKeywords,
            blockedChannels: this.blockedChannels, hiddenChannels: this.hiddenChannels,
        };
        const cur = lists[field];
        if (cur && typeof cur.has === 'function' && cur.has(value)) return true;
        lists[field] = Array.from(cur || []).concat([value]);
        if (this._privacyListsBytes(lists) <= NYM_PRIVACY_ROW.listBytes) return true;
        this.displaySystemMessage(typeof this.uiText === 'function' ? this.uiText(NYM_PRIVACY_ROW.full) : NYM_PRIVACY_ROW.full);
        return false;
    },

    _settingsOversizeText(dTag) {
        if (dTag === 'nymchat-settings-privacy') return NYM_PRIVACY_ROW.tooLarge;
        const F = window.NymFolders, L = window.NymChatLock;
        if (F && dTag === F.KEYS.dTag) return F.STRINGS.capSize;
        if (L && dTag === L.KEYS.lockedDTag) return L.STRINGS.lockFull;
        return '';
    },

    _settingsRowOversize(dTag) {
        if (this._publishedSectionJson) delete this._publishedSectionJson[dTag];
        const text = this._settingsOversizeText(dTag);
        if (!text) return;
        if (!this._oversizeNoticed) this._oversizeNoticed = new Set();
        if (this._oversizeNoticed.has(dTag)) return;
        this._oversizeNoticed.add(dTag);
        this.displaySystemMessage(typeof this.uiText === 'function' ? this.uiText(text) : text);
    },

    async _publishCategoryWrap(payload, dTag, createdAt, trimFns, serverOnly) {
        const RUMOR_OVERHEAD = 256;
        const MAX_RUMOR_BYTES =
            this._maxRumorBytesForWrap(65000, this._selfWrapUsesPq2());
        const encoder = new TextEncoder();
        const rumorByteSize = (p) => {
            const json = JSON.stringify(p);
            return encoder.encode(JSON.stringify(json)).length + RUMOR_OVERHEAD;
        };

        const M = window.NymSyncMerge;
        const shed = M && typeof M.setShed === 'function' && Object.keys(M.SETS).some((n) => payload[n + M.SET_SUFFIX]);
        const over = rumorByteSize(payload) > MAX_RUMOR_BYTES;
        const d1Bytes = (p) => encoder.encode(JSON.stringify(Object.assign({}, p, { __cat: dTag }))).length;
        const keep = over && d1Bytes(payload) <= NYM_PRIVACY_ROW.d1Bytes;
        const before = shed && !keep ? JSON.parse(JSON.stringify(payload)) : null;
        if (shed) trimFns = (Array.isArray(trimFns) ? trimFns : []).concat([M.setShed]);
        if (!keep && Array.isArray(trimFns) && trimFns.length) {
            let guard = 0;
            while (rumorByteSize(payload) > MAX_RUMOR_BYTES && guard++ < 500) {
                let trimmed = false;
                for (const fn of trimFns) {
                    if (fn(payload)) { trimmed = true; break; }
                }
                if (!trimmed) break;
            }
        }

        if (before) payload = M.setRealign(before, payload);

        const fits = !keep && rumorByteSize(payload) <= MAX_RUMOR_BYTES;
        const relay = fits && !serverOnly;
        if (!fits && !keep && d1Bytes(payload) > NYM_PRIVACY_ROW.d1Bytes) {
            console.warn(`[NostrSync] ${dTag} exceeds NIP-44 plaintext limit after trimming; skipping publish`);
            this._settingsRowOversize(dTag);
            return false;
        }

        // Skip byte-identical republishes so unchanged sections don't flood relays with sync wraps.
        if (!this._publishedSectionJson) this._publishedSectionJson = {};
        const finalJson = JSON.stringify(payload);
        if (this._publishedSectionJson[dTag] === finalJson) return false;

        // Mark as published only after it succeeds, so a failed write is retried.
        const ok = await this._publishWrappedNostrEvent(payload, dTag, createdAt, relay ? undefined : { skipRelay: true });
        if (!ok) {
            delete this._publishedSectionJson[dTag];
            return false;
        }
        this._publishedSectionJson[dTag] = finalJson;
        // Only ping other devices when something changed.
        return ok !== 'same';
    },

    // A write replaces the whole row, so carry forward keys this client doesn't know about.
    _mergeUnknownSectionKeys(dTag, payload) {
        const prev = this._lastInboundSections && this._lastInboundSections[dTag];
        if (!prev || typeof prev !== 'object') return payload;
        const out = { ...payload };
        const M = window.NymSyncMerge;
        const sets = (M && M.SETS) || {};
        const suffix = (M && M.SET_SUFFIX) || 'Set';
        for (const [k, v] of Object.entries(prev)) {
            if (k === 'v' || k === '__cat' || NYM_SETTINGS_NEVER_SYNCED.has(k)) continue;
            if (k in sets || (k.endsWith(suffix) && k.slice(0, -suffix.length) in sets)) continue;
            if (!(k in out)) out[k] = v;
        }
        return out;
    },

    _publishGroupKeysRow(groupId, now) {
        const ek = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId);
        if (!ek) return Promise.resolve(false);
        const trimEphemeralPrevKeys = (p) => {
            const map = p.groupEphemeralKeys || {};
            const entry = Object.values(map)[0];
            const prev = entry?.self?.prev;
            if (!Array.isArray(prev) || prev.length === 0) return false;
            const dropCount = Math.max(1, Math.ceil(prev.length * 0.25));
            entry.self.prev = prev.slice(0, prev.length - dropCount);
            if (entry.self.prev.length === 0) delete entry.self.prev;
            return true;
        };
        const trimMemberKeyTs = (p) => {
            const entry = Object.values(p.groupEphemeralKeys || {})[0];
            if (!entry || !entry.memberKeyTs) return false;
            const GN = window.NymGroupInvited;
            const next = GN && typeof GN.trimKeyTs === 'function' ? GN.trimKeyTs(entry.memberKeyTs, group && group.invited) : {};
            if (Object.keys(next).length) entry.memberKeyTs = next;
            else delete entry.memberKeyTs;
            return true;
        };
        const entry = this._serializeEphemeralKeys(ek);
        const group = this.groupConversations?.get(groupId);
        if (group && Array.isArray(group.members) && entry.members) {
            const memberSet = new Set(group.members);
            for (const realPk of Object.keys(entry.members)) {
                if (!memberSet.has(realPk)) {
                    delete entry.members[realPk];
                    if (entry.memberKeyTs) delete entry.memberKeyTs[realPk];
                }
            }
        }
        return this._publishCategoryWrap(
            { groupEphemeralKeys: { [groupId]: entry } },
            this._groupSyncDTag('nymchat-keys', groupId),
            now,
            [trimEphemeralPrevKeys, trimMemberKeyTs]
        );
    },

    _syncMintedGroupKey(groupId) {
        if (!this.pubkey || !groupId) return Promise.resolve(false);
        if (typeof isNostrLoggedIn === 'function' && !isNostrLoggedIn()) return Promise.resolve(false);
        if (this._settingsRestoreUnreadable) return Promise.resolve(false);
        if (!this._settingsHydrated) {
            this._settingsSavePending = true;
            return Promise.resolve(false);
        }
        if (this.leftGroups && this.leftGroups.has(groupId)) return Promise.resolve(false);
        const ek = this.groupEphemeralKeys && this.groupEphemeralKeys.get(groupId);
        if (!ek || !ek.self || !ek.self.current) return Promise.resolve(false);
        const sent = { self: { current: { pk: ek.self.current.pk }, prev: (ek.self.prev || []).map((k) => ({ pk: k.pk })) } };
        const now = Math.floor(Date.now() / 1000);
        return this._publishGroupKeysRow(groupId, now).then((ok) => {
            if (ok !== false && typeof this._noteD1Self === 'function') this._noteD1Self(groupId, sent);
            if (ok === true && typeof this._publishSettingsChangedPing === 'function') this._publishSettingsChangedPing(['groupKeys'], now).catch(() => { });
            return ok;
        }).catch(() => false);
    },

    _publishEncryptedSettings(settingsData) {
        const run = this._publishEncryptedSettingsNow(settingsData);
        run.catch(() => this._noteSettingsSync({ busy: false, saveFailed: true }));
        this._settingsPublishInflight = run;
        const done = () => { if (this._settingsPublishInflight === run) this._settingsPublishInflight = null; };
        run.then(done, done);
        return run;
    },

    async _publishEncryptedSettingsNow(settingsData) {
        // In-memory state is defaults when stored settings were unreadable; writing would destroy them.
        if (this._settingsRestoreUnreadable) return;
        // An early save on a fresh device would clobber D1/relay with defaults before the load lands.
        if (!this._settingsHydrated) {
            this._settingsSavePending = true;
            return;
        }
        const now = Math.floor(Date.now() / 1000);

        // Category data is published separately, never bundled into core settings.
        delete settingsData.groupEphemeralKeys;
        delete settingsData.groupConversations;
        delete settingsData.groupMessageHistory;
        delete settingsData.notificationHistory;
        delete settingsData.notificationLastReadTime;

        if (now > (this._lastSettingsSyncTs || 0)) {
            this._lastSettingsSyncTs = now;
            try { localStorage.setItem('nym_last_settings_sync_ts', String(now)); } catch (_) { }
        }

        this._noteSettingsSync({ busy: true });
        const settingsChanged = [];
        const sections = this._splitSettingsBySection(settingsData);
        for (const [section, rawPayload] of Object.entries(sections)) {
            const dTag = `nymchat-settings-${section}`;
            const payload = this._mergeUnknownSectionKeys(dTag, rawPayload);
            // Bound: the trimmer reads channelLastActivity to decide what to drop.
            const trimFns = section === 'channels'
                ? [this._trimChannelsReadState.bind(this)]
                : null;
            if (await this._publishCategoryWrap(payload, dTag, now, trimFns)) {
                settingsChanged.push(section);
            }
        }
        if (Object.keys(sections).every((section) => this._publishedSectionJson && this._publishedSectionJson[`nymchat-settings-${section}`])) {
            try { localStorage.removeItem(NYM_SETTINGS_DIRTY_KEY); } catch (_) { }
            this._noteSettingsSync(Object.assign({ busy: false, saveFailed: false }, settingsChanged.length ? { at: Date.now() } : {}));
        } else {
            this._noteSettingsSync({ busy: false, saveFailed: true });
        }
        await this._publishSettingsChangedPing(settingsChanged, now);

        // Published per group as nymchat-keys-<groupId> so one big group can't exceed the NIP-44 cap.
        if (this.groupEphemeralKeys && this.groupEphemeralKeys.size > 0) {
            for (const groupId of this.groupEphemeralKeys.keys()) {
                if (this.leftGroups && this.leftGroups.has(groupId)) continue;
                try {
                    await this._publishGroupKeysRow(groupId, now);
                } catch (_) { }
            }
        }

        const changed = [];
        const anonPayload = typeof this.botAnonSyncPayload === 'function' ? this.botAnonSyncPayload() : null;
        if (anonPayload) {
            try {
                const wrap = { botAnon: anonPayload };
                if (await this._publishCategoryWrap(wrap, 'nymchat-botanon', now, [])) changed.push('botanon');
                if (this._publishedSectionJson && this._publishedSectionJson['nymchat-botanon'] === JSON.stringify(wrap)) {
                    this.botAnonMarkSynced(anonPayload.current.pk);
                }
            } catch (_) { }
        }

        if (typeof this.walletSyncPayload === 'function') {
            try {
                const last = this._lastInboundSections && this._lastInboundSections[NYM_WALLET_CATEGORY];
                if (last) await this.walletApplySynced(last.wallet);
                const wallet = await this.walletSyncPayload();
                if (wallet && await this._publishCategoryWrap({ wallet }, NYM_WALLET_CATEGORY, now, [], true)) changed.push('wallet');
            } catch (_) { }
        }

        try {
            const groupConversations = this._buildGroupConversationsSync();
            if (groupConversations) {
                const trimGroupModLogs = (p) => {
                    let trimmed = false;
                    for (const g of Object.values(p.groupConversations || {})) {
                        if (g && Array.isArray(g.modLog) && g.modLog.length > 0) {
                            g.modLog = g.modLog.slice(Math.ceil(g.modLog.length / 2));
                            trimmed = true;
                        }
                    }
                    return trimmed;
                };
                const BUDGET = Math.floor(
                    this._maxRumorBytesForWrap(65000, this._selfWrapUsesPq2()) * 0.628);
                const entryBytes = (g) => JSON.stringify(g).length + 80;
                const inline = {};
                const oversized = [];
                for (const [groupId, g] of Object.entries(groupConversations)) {
                    if (entryBytes(g) > BUDGET) oversized.push([groupId, g]);
                    else inline[groupId] = g;
                }
                if (Object.keys(inline).length) {
                    await this._publishCategoryWrap({ groupConversations: inline },
                        'nymchat-groups', now, [trimGroupModLogs]);
                }
                for (const [groupId, g] of oversized) {
                    const base = this._groupSyncDTag('nymchat-groups', groupId);
                    const members = Array.isArray(g.members) ? g.members : [];
                    const at = g.memberAt || {};
                    const claims = g.memberClaimAt || {};
                    const inv = g.invited || {};
                    const head = { ...g, members: [], memberAt: {}, memberClaimAt: {} };
                    delete head.invited;
                    const perShard = Math.max(1,
                        Math.floor((BUDGET - entryBytes(head)) / (Object.keys(claims).length ? 230 : 150)));
                    let shard = 0;
                    for (let i = 0; i < members.length; i += perShard) {
                        const chunk = members.slice(i, i + perShard);
                        const chunkAt = {};
                        for (const pk of chunk) if (at[pk] !== undefined) chunkAt[pk] = at[pk];
                        const chunkClaims = {};
                        for (const pk of chunk) if (claims[pk] !== undefined) chunkClaims[pk] = claims[pk];
                        const chunkInv = {};
                        for (const pk of chunk) if (inv[pk] !== undefined) chunkInv[pk] = inv[pk];
                        const invPart = Object.keys(chunkInv).length ? { invited: chunkInv } : {};
                        const payload = shard === 0
                            ? { ...head, members: chunk, memberAt: chunkAt, memberClaimAt: chunkClaims, ...invPart }
                            : { members: chunk, memberAt: chunkAt, memberClaimAt: chunkClaims, ...invPart };
                        await this._publishCategoryWrap(
                            { groupConversations: { [groupId]: payload } },
                            `${base}-${shard}`, now, [trimGroupModLogs]);
                        shard++;
                    }
                }
            }
        } catch (_) { }

        // nymchat-history-<groupId>-<YYYYMM>-<shard>: month buckets packed into byte-bounded shards.
        try {
            const groupMessageHistory = this._fsRowSkip('nymchat-history-') ? null : this._buildGroupHistorySync();
            if (groupMessageHistory) {
                // The rumor carries JSON escaped; 0.628 of the (PQ-dependent) rumor ceiling leaves room for escaping.
                const SHARD_BUDGET = Math.floor(
                    this._maxRumorBytesForWrap(65000, this._selfWrapUsesPq2()) * 0.628);
                // Last-resort guard if a single message is itself enormous.
                const trimOldestHistory = (p) => {
                    const hist = p.groupMessageHistory || {};
                    const k = Object.keys(hist)[0];
                    const arr = k && hist[k];
                    if (!Array.isArray(arr) || arr.length <= 1) return false;
                    const next = arr.slice(Math.max(1, Math.ceil(arr.length * 0.1)));
                    if (next.length === 0) delete hist[k]; else hist[k] = next;
                    return true;
                };
                for (const [convKey, arr] of Object.entries(groupMessageHistory)) {
                    const groupId = convKey.startsWith('group-') ? convKey.slice(6) : convKey;
                    const base = this._groupSyncDTag('nymchat-history', groupId);
                    const buckets = {};
                    for (const m of arr) {
                        const b = this._historyBucketId(m.created_at);
                        (buckets[b] || (buckets[b] = [])).push(m);
                    }
                    for (const [bucket, msgs] of Object.entries(buckets)) {
                        // Sort ascending so shard boundaries are stable across saves.
                        msgs.sort((a, b) => (a.created_at - b.created_at)
                            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                        let shard = 0, shardMsgs = [], shardBytes = 0;
                        const flush = async () => {
                            if (!shardMsgs.length) return;
                            await this._publishCategoryWrap(
                                { groupMessageHistory: { [convKey]: shardMsgs } },
                                `${base}-${bucket}-${shard}`, now, [trimOldestHistory]);
                            shard++; shardMsgs = []; shardBytes = 0;
                        };
                        for (const m of msgs) {
                            const sz = JSON.stringify(m).length + 4;
                            if (shardBytes + sz > SHARD_BUDGET && shardMsgs.length) await flush();
                            shardMsgs.push(m); shardBytes += sz;
                        }
                        await flush();
                    }
                }
            }
        } catch (_) { }

        // Notification history + seen keys -> nymchat-notifications.
        try {
            const notificationHistory = this._fsRowSkip('nymchat-notifications') ? [] : this._serialiseNotificationsForSync();
            const lastRead = this.notificationLastReadTime || 0;
            this._pruneSeenNotificationKeys();
            const seenNotifications = (this.seenNotificationKeys && this.seenNotificationKeys.size > 0)
                ? Object.fromEntries(this.seenNotificationKeys)
                : null;
            if (notificationHistory.length > 0 || lastRead > 0 || seenNotifications) {
                const trimOldestNotifications = (p) => {
                    const arr = p.notificationHistory;
                    if (!Array.isArray(arr) || arr.length <= 1) return false;
                    p.notificationHistory = arr.slice(Math.max(1, Math.ceil(arr.length * 0.1)));
                    return true;
                };
                const trimOldestSeen = (p) => {
                    const o = p.seenNotifications;
                    const keys = o ? Object.keys(o) : [];
                    if (keys.length <= 1) return false;
                    keys.sort((a, b) => o[a] - o[b]);
                    for (const k of keys.slice(0, Math.max(1, Math.ceil(keys.length * 0.25)))) delete o[k];
                    return true;
                };
                const payload = { notificationHistory, notificationLastReadTime: lastRead };
                if (seenNotifications) payload.seenNotifications = seenNotifications;
                await this._publishCategoryWrap(
                    payload, 'nymchat-notifications', now, [trimOldestNotifications, trimOldestSeen]);
            }
        } catch (_) { }

        try {
            if (await this._publishCallsRow(now)) changed.push('calls');
        } catch (_) { }
        try {
            const gt = typeof this._buildGroupToolsSync === 'function' ? this._buildGroupToolsSync() : null;
            if (gt) {
                const trimGroupTools = (p) => {
                    const r = p.groupTools.rsvps;
                    const ids = Object.keys(r || {});
                    if (ids.length > 1) {
                        for (const id of ids.slice(Math.max(1, Math.floor(ids.length * 0.75)))) delete r[id];
                        return true;
                    }
                    const gone = p.groupTools.reminders && p.groupTools.reminders.removed;
                    const keys = Object.keys(gone || {});
                    if (keys.length) { for (const k of keys) delete gone[k]; return true; }
                    return false;
                };
                if (await this._publishCategoryWrap({ groupTools: gt }, 'nymchat-grouptools', now, [trimGroupTools])) changed.push('grouptools');
            }
        } catch (_) { }

        if (typeof this._sfJoinSettingsPing === 'function') await this._sfJoinSettingsPing(changed, now);
        await this._publishSettingsChangedPing(changed, now);
    },

    async _publishCallsRow(now) {
        const calls = typeof this._chSyncPayload === 'function' ? this._chSyncPayload() : null;
        if (!calls) return false;
        if (!calls.on) {
            if (!this._chDeletePending && !this._hasSyncRow('nymchat-calls')) return false;
            const gone = await this._deleteSettingsCategory('nymchat-calls');
            if (gone) this._chDeletePending = false;
            return gone;
        }
        const trimOldestCalls = (p) => {
            const arr = p.callHistory && p.callHistory.items;
            if (!Array.isArray(arr) || arr.length <= 1) return false;
            p.callHistory.items = arr.slice(0, Math.max(1, Math.floor(arr.length * 0.9)));
            return true;
        };
        return this._publishCategoryWrap({ callHistory: calls }, 'nymchat-calls', now, [trimOldestCalls]);
    },

    async _deleteSettingsCategory(dTag) {
        if (!this.pubkey || !this._getApiHost || !this._getApiHost()) return false;
        try {
            const category = await this._d1Category(dTag);
            await this._storageApiRequest('settings-delete', { category });
            try { localStorage.removeItem(`nym_settings_hash_${this.pubkey}_${category}`); } catch (_) { }
            if (this._lastInboundSections) delete this._lastInboundSections[dTag];
            if (this._publishedSectionJson) delete this._publishedSectionJson[dTag];
            return true;
        } catch (_) {
            return false;
        }
    },

    _hasSyncRow(dTag) {
        return !!((this._lastInboundSections && this._lastInboundSections[dTag])
            || (this._publishedSectionJson && this._publishedSectionJson[dTag]));
    },

    _applySyncExtras(s) {
        if (!s || typeof s !== 'object') return;
        if (s.threadLastRead && typeof s.threadLastRead === 'object') this._applyThreadLastReadSync(s.threadLastRead);
        if (s.reportedTargets && typeof s.reportedTargets === 'object' && typeof this._applyReportedSync === 'function') this._applyReportedSync(s.reportedTargets);
        if (s.seenMarks && typeof s.seenMarks === 'object') this._applySeenMarksSync(s.seenMarks);
        if (s.callHistory && typeof s.callHistory === 'object' && typeof this._chApplySynced === 'function') this._chApplySynced(s.callHistory);
        if (s.groupTools && typeof s.groupTools === 'object' && typeof this._applyGroupToolsSync === 'function') this._applyGroupToolsSync(s.groupTools);
    },

    _threadReadsForSync() {
        const M = window.NymSyncMerge;
        if (!M || typeof this._threadLastReadMap !== 'function') return {};
        return M.tsMapNorm(Object.fromEntries(this._threadLastReadMap()), M.CAPS.threadLastRead);
    },

    _threadReadFromSync(key) {
        const i = typeof key === 'string' ? key.indexOf('|') : -1;
        if (i < 0 || typeof this._readMarkFromSync !== 'function') return key;
        return this._readMarkFromSync(key.slice(0, i)) + key.slice(i);
    },

    _applyThreadLastReadSync(raw) {
        const M = window.NymSyncMerge;
        if (!M || typeof this._threadLastReadMap !== 'function') return;
        const cur = this._threadReadsForSync();
        const cutoff = Math.floor(Date.now() / 1000) - 48 * 60 * 60;
        const wire = {};
        for (const [k, v] of Object.entries(raw || {})) {
            if (typeof v !== 'number') continue;
            const key = this._threadReadFromSync(k);
            if (!(wire[key] >= v)) wire[key] = v;
        }
        const merged = M.tsMapMerge(cur, wire, M.CAPS.threadLastRead);
        const next = {};
        for (const [k, v] of Object.entries(merged)) if (v > cutoff || cur[k] === v) next[k] = v;
        if (JSON.stringify(M.tsMapNorm(next)) === JSON.stringify(cur)) return;
        this.threadLastRead = new Map(Object.entries(next));
        try { localStorage.setItem('nym_thread_last_read', JSON.stringify(next)); } catch (_) { }
        let changed = false;
        if (typeof this._notifThreadRootOf === 'function' && typeof this._notificationConvKey === 'function') {
            for (const n of (this.notificationHistory || [])) {
                if (!n || n.viewed) continue;
                const root = this._notifThreadRootOf(n.channelInfo);
                const key = this._notificationConvKey(n.channelInfo);
                const t = root && key ? next[`${key}|${root}`] : 0;
                if (!t || Math.floor((n.timestamp || 0) / 1000) > t) continue;
                n.viewed = true;
                if (typeof this._rememberNotificationSeen === 'function') this._rememberNotificationSeen(n, false, true);
                changed = true;
            }
        }
        if (changed) {
            try {
                this._saveSeenNotificationKeys();
                this._saveNotificationHistory();
                this._updateNotificationBadge();
                if (typeof this._refreshNotificationsModalIfOpen === 'function') this._refreshNotificationsModalIfOpen();
            } catch (_) { }
        }
        if (typeof this._refreshThreadNewMarks === 'function') { try { this._refreshThreadNewMarks(); } catch (_) { } }
    },

    _seenMarksForSync() {
        const N = window.NymChatNav;
        if (!N || typeof this._cnMarkStore !== 'function') return {};
        return N.markStoreNorm(this._cnMarkStore());
    },

    _seenMarksFromSync(raw) {
        const M = window.NymSyncMerge;
        if (!M) return {};
        let out = {};
        for (const [k, v] of Object.entries(M.marksMerge({}, raw))) {
            const key = typeof this._readMarkFromSync === 'function' ? this._readMarkFromSync(k) : k;
            out = M.marksMerge(out, { [key]: v });
        }
        return out;
    },

    _applySeenMarksSync(raw) {
        const M = window.NymSyncMerge;
        const N = window.NymChatNav;
        if (!M || !N || typeof this._cnMarkStore !== 'function') return;
        const cur = this._seenMarksForSync();
        const merged = M.marksMerge(cur, this._seenMarksFromSync(raw));
        if (JSON.stringify(merged) === JSON.stringify(cur)) return;
        const store = this._cnMarkStore();
        for (const k of Object.keys(store)) delete store[k];
        Object.assign(store, merged);
        try { localStorage.setItem(this._cnMarkKey(), JSON.stringify(merged)); } catch (_) { }
        if (typeof this._cnMentions !== 'function') return;
        let state = this._cnMentions();
        const keys = [];
        for (const k of Object.keys(merged)) {
            if (typeof this._cnContextFor === 'function' && this._cnContextFor(k)) continue;
            const next = N.mentionMark(state, k, merged[k], Date.now());
            if (N.mentionCount(next, k) !== N.mentionCount(state, k)) { state = next; keys.push(k); }
        }
        if (keys.length) this._cnSetMentions(state, keys);
    },

    _onSettingsChangedPing(ping, rumorTs) {
        if (!ping || typeof ping !== 'object') return;
        if (ping.src && ping.src === this._syncInstanceId()) return;

        const ts = Number(ping.ts) || rumorTs || 0;
        const src = typeof ping.src === 'string' ? ping.src : '';
        const sameDevice = !!src && src.split('.')[0] === this._syncDeviceId();
        const sync = this._settingsSync;
        if (sameDevice && ts && sync && sync.pk === this.pubkey && sync.fullOk && sync.fullAt > 0
            && ts * 1000 < sync.fullAt - SETTINGS_DELTA_OVERLAP_MS) return;
        if (!this._syncPingSeen) this._syncPingSeen = new Map();
        const seenKey = src || '?';
        const seq = Number.isSafeInteger(ping.n) && ping.n > 0 ? ping.n : 0;
        const last = this._syncPingSeen.get(seenKey);
        if (ts && last && (seq > 0 && last.n > 0 ? seq <= last.n : ts <= last.ts)) return;
        this._syncPingSeen.delete(seenKey);
        this._syncPingSeen.set(seenKey, { ts: last ? Math.max(ts, last.ts) : ts, n: last ? Math.max(seq, last.n) : seq });
        while (this._syncPingSeen.size > 200) this._syncPingSeen.delete(this._syncPingSeen.keys().next().value);

        if (this._syncPingTimer) clearTimeout(this._syncPingTimer);
        const pull = async () => {
            if (this._applyingRemoteSettings) {
                this._syncPingTimer = setTimeout(pull, 1200);
                return;
            }
            this._syncPingTimer = null;
            try {
                if (typeof this.settingsLoadFromD1 === 'function') {
                    const earlier = this._settingsLoadInFlight;
                    if (earlier && earlier.promise) await earlier.promise.catch(() => { });
                    await this.settingsLoadFromD1({ delta: true });
                }
            } catch (_) {
                // A failed pull just leaves the next scheduled read to catch up.
            }
        };
        this._syncPingTimer = setTimeout(pull, 1200);
    },

    // Session-scoped id so a device ignores the echo of its own ping.
    _syncInstanceId() {
        if (!this.__syncInstanceId) {
            this.__syncInstanceId = this._syncDeviceId() + '.' + Math.random().toString(36).slice(2, 10) +
                Date.now().toString(36);
        }
        return this.__syncInstanceId;
    },

    _syncDeviceId() {
        if (this.__syncDeviceId) return this.__syncDeviceId;
        let id = null;
        try { id = localStorage.getItem('nym_sync_device'); } catch (_) { }
        if (typeof id !== 'string' || !/^[a-z0-9]{8,40}$/.test(id)) {
            id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
            try { localStorage.setItem('nym_sync_device', id); } catch (_) { }
        }
        this.__syncDeviceId = id;
        return id;
    },

    async _publishSettingsChangedPing(sections, createdAt) {
        if (!Array.isArray(sections) || sections.length === 0) return;
        if (!this.pubkey) return;
        try {
            await this._publishWrappedNostrEvent(
                { src: this._syncInstanceId(), sections, ts: createdAt, n: (this._syncPingSeq = (this._syncPingSeq || 0) + 1) },
                'nymchat-sync-ping',
                createdAt,
                { skipD1: true }
            );
        } catch (_) {
            // Best-effort: on failure the other device waits for its next D1 read.
        }
    },

    // Trim auto-growing state so the payload fits instead of being skipped.
    _trimChannelsReadState(p) {
        const joined = p.userJoinedChannels;
        const longest = () => {
            let at = -1, bytes = 0;
            if (Array.isArray(joined)) joined.forEach((c, i) => { const b = new TextEncoder().encode(String(c)).length; if (b > bytes) { bytes = b; at = i; } });
            return { at, bytes };
        };
        const big = longest();
        if (big.bytes > 1024) {
            p.userJoinedChannels = joined.filter((_, i) => i !== big.at);
            return true;
        }
        if (Array.isArray(joined) && joined.length > 20) {
            const activity = this.channelLastActivity instanceof Map
                ? this.channelLastActivity
                : new Map();
            const ordered = [...joined].sort(
                (a, b) => (activity.get(a) || 0) - (activity.get(b) || 0));
            const drop = new Set(ordered.slice(0, Math.max(1, Math.floor(ordered.length * 0.25))));
            p.userJoinedChannels = joined.filter(c => !drop.has(c));
            return true;
        }

        if (p.leftGroupRoles && typeof p.leftGroupRoles === 'object' && Object.keys(p.leftGroupRoles).length) {
            p.leftGroupRoles = {};
            return true;
        }
        const pairs = [['closedPMs', 'closedPMTimes'], ['leftGroups', 'leftGroupTimes']];
        for (const [setKey, timeKey] of pairs) {
            const arr = p[setKey];
            const times = (p[timeKey] && typeof p[timeKey] === 'object' && !Array.isArray(p[timeKey]))
                ? p[timeKey] : null;
            if (Array.isArray(arr) && arr.length > 30) {
                const ordered = [...arr].sort(
                    (a, b) => (Number(times?.[a]) || 0) - (Number(times?.[b]) || 0));
                const drop = new Set(ordered.slice(0, Math.max(1, Math.floor(ordered.length * 0.25))));
                p[setKey] = arr.filter(x => !drop.has(x));
                // Keep the companion map in step so it cannot outlive its set.
                if (times) for (const k of drop) delete times[k];
                return true;
            }
        }

        for (const key of ['closedPMTimes', 'leftGroupTimes']) {
            const m = p[key];
            if (m && typeof m === 'object' && !Array.isArray(m)) {
                const entries = Object.entries(m);
                if (entries.length > 30) {
                    entries.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
                    const drop = Math.max(1, Math.floor(entries.length * 0.25));
                    for (let i = 0; i < drop; i++) delete m[entries[i][0]];
                    return true;
                }
            }
        }
        if (big.at >= 0) {
            p.userJoinedChannels = joined.filter((_, i) => i !== big.at);
            return true;
        }
        return false;
    },

    _sendWrappedIfFits(wrapped, dTag, tier) {
        if (JSON.stringify(['EVENT', wrapped]).length > 65000) {
            console.warn(`[NostrSync] ${dTag} wrapped event too large for relays; skipping publish`);
            return;
        }
        this.sendDMToRelays(['EVENT', wrapped], { tier });
    },

    // Returns whether settings reached a durable source; false leaves the section dirty for retry.
    _fsRowSkip(dTag) {
        return typeof this.fsRowPlan === 'function' && this.fsRowPlan(dTag) === 'skip';
    },

    async _publishWrappedNostrEvent(payload, dTag, createdAt, opts = {}) {
        if (!opts.skipRelay && typeof this.fsRowPlan === 'function' && this.fsRowPlan(dTag)) opts = Object.assign({}, opts, { skipRelay: true });
        const NT = window.NostrTools;
        const now = createdAt || Math.floor(Date.now() / 1000);
        // Pings aren't written to D1; awaited because D1 is authoritative in proxy-pool mode.
        let d1Ok = false;
        if (!opts.skipD1) {
            try { d1Ok = await this._saveSettingsBlobToD1(dTag, JSON.stringify(payload), true); }
            catch (_) { d1Ok = false; }
        } else {
            d1Ok = true;
        }
        // Durable means the source this client reads back from: D1 under proxy mode, the relay wrap in direct mode.
        const d1Available = !!(this._getApiHost && this._getApiHost());
        const durable = () => (d1Available ? d1Ok : true);
        if (opts.skipRelay) return d1Ok;
        if (d1Ok === 'same') {
            if (this.useRelayProxy) return 'same';
            d1Ok = true;
        }
        const tier = dTag === 'nymchat-sync-ping' ? 0 : (/^nymchat-(history|keys|groups)\b/.test(dTag) ? 2 : 1);

        const rumor = {
            kind: 30078,
            created_at: now,
            tags: [['d', dTag]],
            content: JSON.stringify(payload),
            pubkey: this.pubkey
        };
        rumor.id = NT.getEventHash(rumor);

        const enc = new TextEncoder();
        const rumorJson = JSON.stringify(rumor);
        if (enc.encode(rumorJson).length > 65535) {
            console.warn(`[NostrSync] ${dTag} payload exceeds NIP-44 plaintext limit; skipping publish`);
            return d1Ok;
        }

        const outerTags = [['p', this.pubkey], ['d', await this._syncOuterDTag(dTag)], ['k', 'nym-sync']];

        if (this.privkey) {
            const extraTags = outerTags.slice(1);
            const selfKemPk = typeof this.pqSelfKeyFor === 'function' ? this.pqSelfKeyFor() : null;
            if (selfKemPk) {
                const pq2 = this.pqSelfUsesPq2();
                const wrapped = await this._settingsCryptoCall(pq2 ? 'pq2Nip59Wrap' : 'pqNip59Wrap', [rumor, this.privkey, this.pubkey, selfKemPk, null, extraTags]);
                if (wrapped && JSON.stringify(['EVENT', wrapped]).length <= 65000) {
                    this.sendDMToRelays(['EVENT', wrapped], { tier });
                    return durable();
                }
                if (wrapped) {
                    console.warn(`[NostrSync] ${dTag} too large for a post-quantum wrap; falling back to NIP-44`);
                }
            }

            const wrapped = await this._settingsCryptoCall('nip59Wrap', [rumor, this.privkey, this.pubkey, null, extraTags]);
            if (!wrapped) {
                console.warn(`[NostrSync] ${dTag} sealed payload exceeds NIP-44 plaintext limit; skipping publish`);
                return d1Ok;
            }
            this._sendWrappedIfFits(wrapped, dTag, tier);
            return durable();
        }

        const signer = this._signerOps();
        if (!signer) return d1Ok;

        const sealContent = await signer.encrypt(this.pubkey, rumorJson);
        const sealUnsigned = { kind: 13, content: sealContent, created_at: this.randomNow(), tags: [] };
        const seal = await signer.sign(sealUnsigned);
        const sealJson = JSON.stringify(seal);
        if (enc.encode(sealJson).length > 65535) {
            console.warn(`[NostrSync] ${dTag} sealed payload exceeds NIP-44 plaintext limit; skipping publish`);
            return d1Ok;
        }
        const ephSk = NT.generateSecretKey();
        const wrapWith = (content) => NT.finalizeEvent({ kind: 1059, content, created_at: this.randomNow(), tags: outerTags }, ephSk);
        const selfKemPk = typeof this.pqSelfKeyFor === 'function' ? this.pqSelfKeyFor() : null;
        if (selfKemPk) {
            const pqWrapped = wrapWith(window.NymCrypto.pq2Encrypt(sealJson, ephSk, this.pubkey, selfKemPk));
            if (JSON.stringify(['EVENT', pqWrapped]).length <= 65000) {
                this.sendDMToRelays(['EVENT', pqWrapped], { tier });
                return durable();
            }
            console.warn(`[NostrSync] ${dTag} too large for a post-quantum wrap; falling back to NIP-44`);
        }
        const wrapped = wrapWith(NT.nip44.encrypt(sealJson, NT.nip44.getConversationKey(ephSk, this.pubkey)));
        this._sendWrappedIfFits(wrapped, dTag, tier);
        return durable();
    },

    // Encrypts to self via local nsec, NIP-07 or NIP-46; post-quantum where possible (harvest-now-decrypt-later).
    _settingsCryptoCall(op, args) {
        const NC = window.NymCrypto;
        const run = () => {
            try { return NC[op](...args); } catch (_) { return null; }
        };
        if (typeof this._cryptoCall !== 'function') return Promise.resolve(run());
        return this._cryptoCall(op, args, run).catch(run);
    },

    async _encryptSettingsBlob(plaintext, opts) {
        const NT = window.NostrTools;
        const NC = window.NymCrypto;
        // Not a fallback: for the root category this is required (spec §5.1).
        const classicalOnly = !!(opts && opts.classical);
        const selfKemPk = (!classicalOnly && typeof this.pqSelfKeyFor === 'function')
            ? this.pqSelfKeyFor() : null;
        const usePq2 = !!selfKemPk && typeof this.pqSelfUsesPq2 === 'function'
            && this.pqSelfUsesPq2();
        try {
            if (this.privkey) {
                if (selfKemPk) {
                    const blob = await this._settingsCryptoCall(usePq2 ? 'pq2Encrypt' : 'pqEncrypt', [plaintext, this.privkey, this.pubkey, selfKemPk]);
                    if (blob) return blob;
                }
                const ck = NT.nip44.getConversationKey(this.privkey, this.pubkey);
                return NT.nip44.encrypt(plaintext, ck);
            }
            // Signer logins: NIP-44 from the signer, then our own ML-KEM layer around it.
            const inner = await this._signerEncryptToSelf(plaintext);
            if (inner == null) return null;
            if (!usePq2) return inner;
            try {
                return NC.pq2Seal(inner, this.pubkey, this.pubkey, selfKemPk);
            } catch (_) { return inner; }
        } catch (_) { }
        return null;
    },

    async _signerEncryptToSelf(plaintext) {
        const signer = this._signerOps();
        return signer ? await signer.encrypt(this.pubkey, plaintext) : null;
    },

    // Reads both formats; the prefix says which, so no migration is needed.
    async _decryptSettingsBlob(ciphertext) {
        const NT = window.NostrTools;
        const NC = window.NymCrypto;
        try {
            // The layered format first: it is the only one a signer can open.
            if (NC && NC.isPq2Payload(ciphertext)) {
                const keys = typeof this.pqSelfKeys === 'function' ? this.pqSelfKeys() : null;
                const cands = typeof this.pqSelfCandidates === 'function'
                    ? this.pqSelfCandidates()
                    : [];
                const tried = cands.length
                    ? cands
                    : (keys ? [{ kemSk: keys.secretKey, kemPk: keys.publicKey }] : []);
                for (const c of tried) {
                    if (!c.kemSk) continue;
                    const inner = await this._settingsCryptoCall('pq2Open', [ciphertext, this.pubkey, this.pubkey, { kemSk: c.kemSk, kemPk: c.kemPk }]);
                    if (inner == null) continue;
                    try {
                        if (this.privkey) {
                            return NT.nip44.decrypt(inner,
                                NT.nip44.getConversationKey(this.privkey, this.pubkey));
                        }
                        return await this._signerDecryptFromSelf(inner);
                    } catch (_) { }
                }
                return null;
            }
            if (this.privkey) {
                if (NC && NC.isPqPayload(ciphertext)) {
                    // Try every epoch we hold keys for; pre-rotation blobs need the older keypair.
                    const keys = typeof this.pqSelfKeys === 'function' ? this.pqSelfKeys() : null;
                    const candidates = typeof this.pqUnwrapCandidates === 'function'
                        ? this.pqUnwrapCandidates([this.privkey])
                        : (keys ? [{ sk: this.privkey, kemSk: keys.secretKey, kemPk: keys.publicKey }] : []);
                    for (const c of candidates) {
                        if (!c.kemSk) continue;
                        const plain = await this._settingsCryptoCall('pqDecrypt', [ciphertext, this.pubkey, c]);
                        if (plain != null) return plain;
                    }
                    return null;
                }
                const ck = NT.nip44.getConversationKey(this.privkey, this.pubkey);
                return NT.nip44.decrypt(ciphertext, ck);
            }
            return await this._signerDecryptFromSelf(ciphertext);
        } catch (_) { }
        return null;
    },

    async _signerDecryptFromSelf(ciphertext) {
        const signer = this._signerOps();
        return signer ? await signer.decrypt(this.pubkey, ciphertext) : null;
    },

    // SHA-256 hex of a string (used to gate redundant settings writes).
    async _sha256Hex(str) {
        try {
            const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
            return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
        } catch (_) {
            return null;
        }
    },

    // pq root recovery wraps. docs/PQ-ROOT-SPEC.md §5–§7.

    PQ_ROOT_CATEGORY: NYM_PQ_ROOT_CATEGORY,

    // Checked by d-tag, before it is hashed into an opaque D1 column.
    _isPqRootCategory(dTag) {
        return dTag === NYM_PQ_ROOT_CATEGORY;
    },

    // Decided without decrypting: a row we cannot read is still proof a root exists.
    async _pqRootRowPresent(cats) {
        return !!(await this._pqRootRowBlob(cats));
    },

    async _pqRootRowBlob(cats) {
        if (!cats || typeof cats !== 'object') return null;
        let hashed = null;
        try { hashed = await this._d1Category(NYM_PQ_ROOT_CATEGORY); } catch (_) { }
        for (const name of [hashed, NYM_PQ_ROOT_CATEGORY]) {
            if (!name) continue;
            const entry = cats[name];
            if (entry && typeof entry.blob === 'string' && entry.blob) return entry.blob;
        }
        return null;
    },

    // Runs spec §6 against the root record; `adopted` signals retrying the rows sealed to the root.
    async _pqRootApplyFromDecoded(decoded, rowPresent, rowBlob) {
        if (typeof this.pqRootEnsure !== 'function') return { found: false, adopted: false };
        let record = null;
        // Lifted out of `decoded`: key material, not a settings payload.
        for (let i = decoded.length - 1; i >= 0; i--) {
            if (decoded[i] && decoded[i].realCat === NYM_PQ_ROOT_CATEGORY) {
                record = decoded[i].payload;
                decoded.splice(i, 1);
            }
        }
        const status = this.pqRootEnsure(record, rowPresent);
        // The boot notice fired before settings arrived, so tell the user now.
        if (status === 'locked' || status === 'generated') {
            if (typeof this.maybeShowPqUpgradeNotice === 'function') {
                try { this.maybeShowPqUpgradeNotice(); } catch (_) { }
            }
        }
        // Only §6.4 writes, plus repairing a missing record row; a locked device must never publish one.
        const NC = window.NymCrypto;
        const hybridRow = status === 'adopted' && typeof rowBlob === 'string' && !!NC
            && ((typeof NC.isPqPayload === 'function' && NC.isPqPayload(rowBlob))
                || (typeof NC.isPq2Payload === 'function' && NC.isPq2Payload(rowBlob)));
        if (status === 'generated' || status === 'publish-record' || hybridRow) {
            try { await this.pqRootPublishRecord(); } catch (_) { }
        }
        // The boot announcement went out without a key; publish the real one.
        if (status === 'adopted' || status === 'generated' || status === 'publish-record') {
            try { await this.publishPqAnnouncement(); } catch (_) { }
        }
        return {
            // A row we could not open still counts: the branch below destroys rows when it believes nothing opened.
            found: !!record || !!rowPresent,
            adopted: status === 'adopted' || status === 'generated' || status === 'publish-record'
        };
    },

    // _saveSettingsBlobToD1 forces the record classical.
    async pqRootPublishRecord(wraps) {
        if (typeof this.pqRootBuildRecord !== 'function') return false;
        const carried = Array.isArray(wraps) ? wraps : this.pqRootRecordWraps();
        const record = this.pqRootBuildRecord(carried);
        if (!record) return false;
        // Keep the in-memory copy in step so a later wrap builds on this one.
        this._pqRootRecord = record;
        return this._saveSettingsBlobToD1(NYM_PQ_ROOT_CATEGORY, JSON.stringify(record));
    },

    // The passkey-PRF seam (spec §5): the UI passes the raw PRF output; nothing else crosses this line.
    async pqRootSetPrf(prfOutput) {
        const root = typeof this.pqRoot === 'function' ? this.pqRoot() : null;
        if (!root) throw new Error('This device does not hold the post-quantum root.');
        const wrap = await window.NymCrypto.pqRootWrapPrf(root, prfOutput);
        const kept = this.pqRootRecordWraps().filter(w => w && w.kind !== 'prf');
        return this.pqRootPublishRecord(kept.concat([wrap]));
    },

    async pqRootUnlockWithPrf(prfOutput) {
        return this._pqRootUnlockWith('prf',
            (w) => window.NymCrypto.pqRootUnwrapPrf(w, prfOutput));
    },

    async _pqRootUnlockWith(kind, open) {
        const wraps = typeof this.pqRootRecordWraps === 'function' ? this.pqRootRecordWraps() : [];
        for (const w of wraps) {
            if (!w || w.kind !== kind) continue;
            let root = null;
            try { root = await open(w); } catch (_) { continue; }
            if (!root) continue;
            if (!this.pqRootAdopt(root)) continue;
            this._settingsRestoreUnreadable = false;
            return true;
        }
        return false;
    },

    pqRootLinkVerdict(code) {
        const NC = window.NymCrypto;
        let bytes;
        try { bytes = NC.pqRootDecode(String(code || '').trim()); } catch (_) { return 'invalid'; }
        const rec = this._pqRootRecord;
        if (rec && rec.fp && NC.pqRootFingerprint(bytes) !== rec.fp) return 'mismatch';
        return 'ok';
    },

    // Checked against the record's fingerprint so a code from another identity is refused.
    pqRootLinkWithCode(code) {
        const NC = window.NymCrypto;
        let bytes;
        try { bytes = NC.pqRootDecode(String(code || '').trim()); } catch (_) { return false; }
        const rec = this._pqRootRecord;
        if (rec && rec.fp && NC.pqRootFingerprint(bytes) !== rec.fp) return false;
        if (!this.pqRootAdopt(bytes)) return false;
        this._settingsRestoreUnreadable = false;
        this._pqRootSettled = true;
        if (typeof this._pqRootClearRetry === 'function') this._pqRootClearRetry();
        if (!rec && this._pqRootRowUnreadable) {
            this._pqRootRowUnreadable = false;
            this._pqRootPendingPublish = this.pqRootPublishRecord([]).catch(() => false);
        }
        return true;
    },

    async pqRootReplaceWithCode(code) {
        const NC = window.NymCrypto;
        let bytes;
        try { bytes = NC.pqRootDecode(String(code || '').trim()); } catch (_) { return false; }
        if (!this.pubkey || !this.pqRootAdopt(bytes)) return false;
        this._pqRootRecord = null;
        this._pqRootRowUnreadable = false;
        this._pqRootSettled = true;
        this._settingsRestoreUnreadable = false;
        if (typeof this._pqRootClearRetry === 'function') this._pqRootClearRetry();
        try {
            const category = await this._d1Category(NYM_PQ_ROOT_CATEGORY);
            this._clearSettingsContentHashes([category]);
        } catch (_) { }
        const written = await this.pqRootPublishRecord([]);
        if (!written) return false;
        try { await this.publishPqAnnouncement(); } catch (_) { }
        await this.reloadSettingsAfterPqLink();
        return true;
    },

    // Drops content hashes first so a byte-identical republish under the new key isn't skipped.
    async reloadSettingsAfterPqLink() {
        if (this._pqRootPendingPublish) {
            try { await this._pqRootPendingPublish; } catch (_) { }
            this._pqRootPendingPublish = null;
        }
        try {
            for (const k of Object.keys(localStorage)) {
                if (k.startsWith(`nym_settings_hash_${this.pubkey}_`)) {
                    try { localStorage.removeItem(k); } catch (_) { }
                }
            }
        } catch (_) { }
        this._settingsRestoreUnreadable = false;
        try { await this.settingsLoadFromD1(); } catch (_) { }
        if (typeof this._pmCursorResetAfterLink === 'function') this._pmCursorResetAfterLink();
    },

    async _saveSettingsBlobToD1(dTag, plaintext, tellSame) {
        if (!this.pubkey) return false;
        // See _publishEncryptedSettings: never write over rows we could not read.
        if (this._settingsRestoreUnreadable) return false;
        try {
            // The real category rides in the encrypted blob so the D1 column can be an opaque hash.
            let toStore = plaintext;
            try {
                const obj = JSON.parse(plaintext);
                if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                    obj.__cat = dTag;
                    toStore = JSON.stringify(obj);
                }
            } catch (_) { }

            const category = await this._d1Category(dTag);
            const classical = this._isPqRootCategory(dTag);
            // The mode is in the hash basis so a policy flip forces a rewrite.
            const mode = (!classical && typeof this.pqSelfKeyFor === 'function' && this.pqSelfKeyFor())
                ? 'pq' : 'c';
            const hash = await this._sha256Hex(`${this.pubkey}|${mode}|${toStore}`);
            const hashKey = `nym_settings_hash_${this.pubkey}_${category}`;
            if (hash) {
                let lastHash = null;
                try { lastHash = localStorage.getItem(hashKey); } catch (_) { }
                if (lastHash === hash) return tellSame ? 'same' : true; // unchanged — nothing to write
            }
            const blob = await this._encryptSettingsBlob(toStore, { classical });
            if (!blob) return false;
            const resp = await this._storageApiRequest('settings-set', { category, blob, contentHash: hash || undefined });
            if (hash && resp) {
                try { localStorage.setItem(hashKey, hash); } catch (_) { }
            }
            if (resp && Number.isFinite(resp.updatedAt)) this._settingsNoteOwnWrite(dTag, category, resp.updatedAt, toStore);
            return true;
        } catch (_) {
            return false;
        }
    },

    _readMarkQuiet(key) {
        if (this._readAnonHeld && this._readAnonHeld.has(key)) return true;
        if (this._anonLaneNewest(key)) return true;
        if (typeof this.botAnonEnabled !== 'function' || !this.botAnonEnabled() || typeof this.isVerifiedBot !== 'function') return false;
        const head = String(key || '').split('|')[0];
        return (head.match(/[0-9a-f]{64}/g) || []).some((pk) => pk !== this.pubkey && this.isVerifiedBot(pk));
    },

    _readAnonHold(key, anon) {
        if (!this._readAnonHeld) this._readAnonHeld = new Set();
        if (anon) this._readAnonHeld.add(key);
        else this._readAnonHeld.delete(key);
        return !!anon;
    },

    _readBotList(key) {
        if (typeof this.isVerifiedBot !== 'function' || !this.pmMessages) return null;
        const head = String(key || '').split('|')[0];
        if (!(head.match(/[0-9a-f]{64}/g) || []).some((pk) => pk !== this.pubkey && this.isVerifiedBot(pk))) return null;
        const list = this.pmMessages.get(head);
        return Array.isArray(list) ? list : null;
    },

    _anonLaneNewest(key) {
        const list = this._readBotList(key);
        const last = list ? list[list.length - 1] : null;
        return !!(last && (last.anonSender || last.anonWrap));
    },

    _anonLaneAdvance(key, lo, covered, atOf) {
        const list = this._readBotList(key);
        if (!Array.isArray(list)) return false;
        for (let i = list.length - 1; i >= 0; i--) {
            const m = list[i];
            if (!m) continue;
            if ((atOf ? atOf(m) : (m.created_at || 0)) < lo) break;
            if (covered(m) && (m.anonSender || m.anonWrap)) return true;
        }
        return false;
    },

    _readStateLoud(payload) {
        const strip = (o) => {
            const out = {};
            for (const [k, v] of Object.entries(o || {})) if (!this._readMarkQuiet(k)) out[k] = v;
            return out;
        };
        const p = payload || {};
        return JSON.stringify([strip(p.channelLastRead), strip(p.threadLastRead), strip(p.seenMarks)]);
    },

    _seenNotifsForSync() {
        const M = window.NymSyncMerge;
        if (!M || !this.seenNotificationKeys || !this.seenNotificationKeys.size) return {};
        const cutoff = Date.now() - READ_STATE_RECENT_MS;
        const out = {};
        for (const [k, v] of this.seenNotificationKeys) if (v > cutoff) out[k] = v;
        return M.tsMapNorm(out, READ_STATE_SEEN_MAX);
    },

    _readStateAhead(payload, remote) {
        const M = window.NymSyncMerge;
        const p = payload || {};
        const r = remote || {};
        if (!M) return this._readStateLoud(p) === this._readStateLoud(r) ? [] : [['*', 0]];
        const mapped = (raw, fn) => {
            const out = {};
            for (const [k, v] of Object.entries(raw || {})) {
                if (typeof v !== 'number') continue;
                const key = fn(k);
                if (!(out[key] >= v)) out[key] = v;
            }
            return out;
        };
        const convKey = (k) => (typeof this._readMarkFromSync === 'function' ? this._readMarkFromSync(k) : k);
        const ahead = [];
        const compare = (tag, local, other, cap, skip) => {
            const merged = M.tsMapMerge(other, local, cap);
            for (const [k, v] of Object.entries(local || {})) {
                if (!(v > (other[k] || 0)) || merged[k] === undefined || skip(k, v)) continue;
                ahead.push([tag + k, v]);
            }
        };
        const now = Date.now();
        const threadCutoff = Math.floor((now - READ_STATE_RECENT_MS) / 1000);
        const seenCutoff = now - READ_STATE_RECENT_MS;
        const derived = this._seenKeysDerived;
        compare('c:', p.channelLastRead, mapped(r.channelLastRead, convKey), READ_STATE_CHANNELS_MAX, (k) => this._readMarkQuiet(k));
        compare('t:', p.threadLastRead, mapped(r.threadLastRead, (k) => this._threadReadFromSync(k)), M.CAPS.threadLastRead,
            (k, v) => v <= threadCutoff || this._readMarkQuiet(k));
        compare('s:', p.seenNotifications, mapped(r.seenNotifications, (k) => k), READ_STATE_SEEN_MAX,
            (k, v) => v <= seenCutoff || !!(derived && derived.has(k)));
        const marks = this._seenMarksFromSync(r.seenMarks);
        const merged = M.marksMerge(marks, p.seenMarks || {});
        for (const [k, m] of Object.entries(p.seenMarks || {})) {
            const top = merged[k];
            const was = marks[k];
            if (!top || !m || this._readMarkQuiet(k)) continue;
            if (was && was.at === top.at && was.ids.length === top.ids.length) continue;
            ahead.push(['m:' + k, top.at * 1000 + top.ids.length]);
        }
        return ahead;
    },

    async _readStateLanded(row) {
        const pubkey = this.pubkey;
        if (!pubkey || !row || typeof row !== 'object') return;
        this._readStateSent = row;
        this._readStateJson = JSON.stringify(row);
        try {
            const category = await this._d1Category('nymchat-readstate');
            if (this.pubkey !== pubkey) return;
            localStorage.removeItem(`nym_settings_hash_${pubkey}_${category}`);
        } catch (_) { }
        const payload = this._readStatePayload();
        if (!payload) return;
        if (!this._readStateHealed) this._readStateHealed = new Map();
        let heal = false;
        for (const [k, v] of this._readStateAhead(payload, row)) {
            const was = this._readStateHealed.get(k);
            const tries = was && was.v === v ? was.n : 0;
            if (tries >= READ_STATE_HEAL_TRIES) continue;
            this._readStateHealed.set(k, { v, n: tries + 1 });
            heal = true;
        }
        if (heal) this._syncReadStateToD1();
    },

    _readStatePayload() {
        const threadLastRead = this._threadReadsForSync();
        const seenMarks = this._seenMarksForSync();
        const seenNotifications = this._seenNotifsForSync();
        let entries = [];
        for (const [k, v] of (this.channelLastRead || [])) {
            if (typeof k === 'string' && typeof v === 'number' && v > 0) entries.push([k, v]);
        }
        const seen = Object.keys(seenNotifications).length > 0;
        if (entries.length === 0 && !Object.keys(threadLastRead).length && !Object.keys(seenMarks).length && !seen) return null;
        // Bound the payload: keep the most-recently-read conversations.
        if (entries.length > READ_STATE_CHANNELS_MAX) {
            if (typeof this._readStateKept === 'function') entries = this._readStateKept(entries, READ_STATE_CHANNELS_MAX);
            else {
                entries.sort((a, b) => b[1] - a[1]);
                entries.length = READ_STATE_CHANNELS_MAX;
            }
        }
        const channelLastRead = {};
        for (const [k, v] of entries) channelLastRead[k] = v;
        const payload = { channelLastRead, threadLastRead, seenMarks };
        if (seen) payload.seenNotifications = seenNotifications;
        return payload;
    },

    pullReadState() {
        const sync = this._settingsSync;
        if (!this.pubkey || !sync || sync.pk !== this.pubkey || !(sync.fullOk || sync.answered)) return Promise.resolve(false);
        if (!this._getApiHost || !this._getApiHost()) return Promise.resolve(false);
        const now = Date.now();
        if (this._readStatePulledAt && now - this._readStatePulledAt < (sync.fullOk ? READ_STATE_PULL_GAP_MS : 60000)) return Promise.resolve(false);
        this._readStatePulledAt = now;
        return this.settingsLoadFromD1({ delta: true }).then(() => true, () => false);
    },

    _syncReadStateToD1(immediate = false, key) {
        if (!this.pubkey || this._anonThreadClosing) return;
        if (!this._getApiHost || !this._getApiHost()) return;
        if (key && this._readMarkQuiet(key)) return;
        const flush = () => {
            this._readStateSyncTimer = null;
            if (this._readStateKnown === false) {
                if (!immediate) this._readStateSyncTimer = setTimeout(flush, 5000);
                return;
            }
            const own = this._readStatePayload();
            if (!own) return;
            const payload = this._mergeUnknownSectionKeys('nymchat-readstate', own);
            const json = JSON.stringify(payload);
            if (json === this._readStateJson) return;
            if (this._readStateSent && !this._readStateAhead(payload, this._readStateSent).length) return;
            this._saveSettingsBlobToD1('nymchat-readstate', json).then((ok) => {
                if (!ok) return;
                this._readStateJson = json;
                this._readStateSent = payload;
                this._publishSettingsChangedPing(['readstate'], Math.floor(Date.now() / 1000));
            }).catch(() => { });
        };
        if (immediate) {
            if (this._readStateSyncTimer) { clearTimeout(this._readStateSyncTimer); this._readStateSyncTimer = null; }
            flush();
            return;
        }
        if (this._readStateSyncTimer) return;
        this._readStateSyncTimer = setTimeout(flush, 5000);
    },

    // Returns 'loaded', 'empty' (no rows), or 'failed' (no answer or unreadable; saving stays off).
    settingsLoadFromD1(opts) {
        const pubkey = this.pubkey;
        if (!pubkey) return Promise.resolve('failed');
        const mode = opts && opts.delta ? 'delta' : (opts && opts.root ? 'root' : 'full');
        const inflight = this._settingsLoadInFlight;
        if (inflight && inflight.pubkey === pubkey) {
            if (inflight.mode === 'full' || inflight.mode === mode) return inflight.promise;
            return inflight.promise.catch(() => { }).then(() => this.settingsLoadFromD1(opts));
        }
        this._settingsDeltaCalls = false;
        const promise = this._settingsLoadFromD1Run(pubkey, mode).then(async (r) => {
            if (this.pubkey === pubkey && mode !== 'root') {
                this._noteSettingsSync(r === 'failed' ? { loadFailed: true } : { loadFailed: false, at: Date.now() });
            }
            const reconcile = r === 'loaded' || r === 'empty' || (r === 'delta' && this._settingsDeltaCalls);
            if (reconcile && this.pubkey === pubkey && typeof this._chReconcileRow === 'function') {
                try { await this._chReconcileRow(this._loadedCallsRow); } catch (_) { }
            }
            if (this.pubkey === pubkey && typeof this._pmRetryHeld === 'function') this._pmRetryHeld().catch(() => { });
            return r;
        }).finally(() => {
            if (this._settingsLoadInFlight && this._settingsLoadInFlight.promise === promise) {
                this._settingsLoadInFlight = null;
            }
        });
        this._settingsLoadInFlight = { pubkey, promise, mode };
        return promise;
    },

    _settingsSyncState(pubkey) {
        let st = this._settingsSync;
        if (!st || st.pk !== pubkey) {
            st = { pk: pubkey, cursor: null, fullOk: false, hasSections: false, have: null };
            this._settingsSync = st;
        }
        return st;
    },

    _settingsHaveFor(pubkey) {
        const st = this._settingsSyncState(pubkey);
        if (st.have) return st.have;
        const rec = typeof this._pmCursorMetaFor === 'function' ? this._pmCursorMetaFor('settingsHave', pubkey) : null;
        const out = {};
        if (rec && rec.map && typeof rec.map === 'object') {
            for (const [k, v] of Object.entries(rec.map)) {
                if (typeof k === 'string' && k.startsWith('nymchat-') && Number.isFinite(v)) out[k] = v;
            }
        }
        st.have = out;
        return out;
    },

    _settingsHaveCommit(pubkey, have, convKeys) {
        const st = this._settingsSyncState(pubkey);
        st.have = have;
        if (typeof this.persistPMMessages === 'function') {
            for (const k of convKeys) this.persistPMMessages(k);
        }
        const keys = Object.keys(have).slice(0, SETTINGS_HAVE_MAX);
        const map = {};
        for (const k of keys) map[k] = have[k];
        if (typeof this._pmMetaCommit === 'function') this._pmMetaCommit({ key: 'settingsHave', pk: pubkey, map });
    },

    _settingsNoteOwnWrite(dTag, category, updatedAt, json) {
        const pubkey = this.pubkey;
        if (!pubkey || typeof category !== 'string') return;
        const sync = this._settingsSyncState(pubkey);
        this._settingsNoteKnown(sync, { [category]: { updatedAt } });
        if (typeof dTag === 'string' && dTag.startsWith('nymchat-history-') && sync.fullOk) {
            const have = Object.assign({}, this._settingsHaveFor(pubkey));
            have[category] = updatedAt;
            let convKeys = [];
            try { convKeys = this._settingsHistoryConvKeys(JSON.parse(json)); } catch (_) { convKeys = []; }
            this._settingsHaveCommit(pubkey, have, convKeys);
        }
    },

    _settingsHistoryConvKeys(payload) {
        const h = payload && payload.groupMessageHistory;
        return h && typeof h === 'object' ? Object.keys(h).filter((k) => typeof k === 'string' && k.startsWith('group-')) : [];
    },

    async _settingsLoadFromD1Run(pubkey, mode) {
        const sync = this._settingsSyncState(pubkey);
        if (mode === 'root' && !sync.answered) mode = 'full';
        const wantDelta = mode === 'delta' && sync.fullOk && Number.isFinite(sync.cursor);
        let req = { app: 'nymchat' };
        let sentHave = null;
        if (mode === 'root') {
            const names = [NYM_PQ_ROOT_CATEGORY];
            try {
                const hashed = await this._d1Category(NYM_PQ_ROOT_CATEGORY);
                if (typeof hashed === 'string' && hashed && hashed !== NYM_PQ_ROOT_CATEGORY) names.unshift(hashed);
            } catch (_) { }
            req = { categories: names };
        } else if (wantDelta) {
            req.since = Math.max(0, sync.cursor - SETTINGS_DELTA_OVERLAP_MS);
            const near = {};
            for (const [cat, at] of Object.entries(sync.known || {})) if (at > req.since) near[cat] = at;
            if (Object.keys(near).length) req.have = near;
        } else if (mode !== 'plain') {
            if (!this._settingsSyncState(pubkey).have && typeof this.hydrateGate === 'function') {
                await Promise.race([this.hydrateGate(), new Promise((r) => setTimeout(r, 5000))]);
                if (this.pubkey !== pubkey) return 'failed';
            }
            const have = this._settingsHaveFor(pubkey);
            if (have && Object.keys(have).length) { req.have = have; sentHave = have; }
        }
        if (mode !== 'root' && !wantDelta) sync.reqAt = Date.now();
        let data;
        try {
            data = await this._storageApiRequest('settings-get', req);
        } catch (_) {
            return 'failed';
        }
        if (this.pubkey !== pubkey) return 'failed';
        const cats = data && data.categories;
        if (!cats || typeof cats !== 'object') return 'failed';
        const serverCursor = data && typeof data.cursor === 'number' && Number.isFinite(data.cursor) ? data.cursor : null;
        if (wantDelta && serverCursor !== null) return this._settingsApplyDelta(pubkey, cats, serverCursor);
        if (mode === 'root' && serverCursor !== null) return this._settingsApplyRoot(pubkey, cats);
        sync.answered = true;

        this._loadedCallsRow = null;
        // Real category rides inside the blob as __cat; legacy rows fall back to the cleartext column.
        const decoded = [];
        let storedBlobs = 0;
        let stubs = 0;
        const pending = [];
        const decodeOne = async ([cat, entry]) => {
            try {
                const plain = await this._decryptSettingsBlob(entry.blob);
                if (!plain) return false;
                const payload = JSON.parse(plain);
                if (!payload || typeof payload !== 'object') return false;
                const realCat = typeof payload.__cat === 'string' ? payload.__cat : cat;
                delete payload.__cat;
                // Kept so a later write can carry forward unknown keys (_mergeUnknownSectionKeys).
                if (!this._lastInboundSections) this._lastInboundSections = {};
                this._lastInboundSections[realCat] = { ...payload };
                if (realCat === 'nymchat-calls') this._loadedCallsRow = (payload.callHistory && typeof payload.callHistory === 'object') ? payload.callHistory : {};
                decoded.push({ cat, realCat, payload, updatedAt: entry.updatedAt || 0 });
                return true;
            } catch (_) { return false; }
        };

        if (this._lastInboundSections) delete this._lastInboundSections['nymchat-calls'];
        const stubbed = {};
        for (const [cat, entry] of Object.entries(cats)) {
            if (entry && entry.same === 1 && sentHave && Object.prototype.hasOwnProperty.call(sentHave, cat)) {
                stubs++;
                stubbed[cat] = sentHave[cat];
                continue;
            }
            if (!entry || !entry.blob) continue;
            storedBlobs++;
            if (!await decodeOne([cat, entry])) pending.push([cat, entry]);
        }
        if (this.pubkey !== pubkey) return 'failed';
        if (stubs && !storedBlobs) return this._settingsLoadFromD1Run(pubkey, 'plain');

        // Other categories may be sealed to the root key; adopt the classical root row, then retry failures.
        const rootRow = await this._pqRootApplyFromDecoded(
            decoded, await this._pqRootRowPresent(cats), await this._pqRootRowBlob(cats));
        if (rootRow.adopted && pending.length) {
            const retry = pending.splice(0, pending.length);
            for (const e of retry) { if (!await decodeOne(e)) pending.push(e); }
        }

        if (storedBlobs === 0) {
            // A fresh account has to be able to save, so this is not a failure.
            this._settingsRestoreUnreadable = false;
            this._settingsNoteFull(pubkey, serverCursor, false, decoded, stubbed, cats);
            return 'empty';
        }

        // The root row still counts as "something opened".
        if (decoded.length === 0 && !rootRow.found) {
            // With a local nsec, unopenable rows are final; let the next save replace them.
            if (this.privkey) {
                this._settingsRestoreUnreadable = false;
                this._clearSettingsContentHashes(Object.keys(cats));
                console.warn(`[NostrSync] ${storedBlobs} stored settings categories cannot be decrypted `
                    + 'with this identity; they will be replaced on the next save');
                return 'empty';
            }
            // A signer may be slow or locked, so this is transient; keep saving off.
            this._settingsRestoreUnreadable = true;
            console.warn(`[NostrSync] ${storedBlobs} stored settings categories could not be decrypted; `
                + 'saving is disabled until a load succeeds so they are not overwritten');
            return 'failed';
        }

        // Something opened, so whatever blocked an earlier attempt is over.
        this._settingsRestoreUnreadable = false;

        // Rows sealed to an unreachable root are recoverable by linking, so keep saving off.
        if (pending.length && typeof this.pqRootLocked === 'function' && this.pqRootLocked()) {
            this._settingsRestoreUnreadable = true;
            console.warn(`[NostrSync] ${pending.length} settings categories are sealed to a `
                + 'post-quantum root this device does not hold; saving is disabled until it is linked');
        }

        const isCore = (c) => c === 'nymchat-settings' || c.startsWith('nymchat-settings-');

        // Non-core additive categories first so lists exist before core settings.
        for (const d of decoded) {
            if (isCore(d.realCat)) continue;
            try { await applyNostrSettingsAdditive(d.payload); } catch (_) { }
            if (d.realCat === 'nymchat-readstate') await this._readStateLanded(d.payload);
            if (d.realCat === NYM_WALLET_CATEGORY && typeof this.walletApplySynced === 'function') {
                try { await this.walletApplySynced(d.payload.wallet); } catch (_) { }
            }
        }

        if (!pending.length && !decoded.some((d) => d.realCat === 'nymchat-readstate')) await this._readStateLanded({});

        // Apply sections oldest-to-newest; legacy monolithic blob only when no sections exist.
        const coreEntries = decoded.filter(d => isCore(d.realCat));
        const sectionEntries = coreEntries
            .filter(d => d.realCat !== 'nymchat-settings')
            .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        const toApply = sectionEntries.length
            ? sectionEntries
            : coreEntries.filter(d => d.realCat === 'nymchat-settings');
        // Per-section on purpose: it merges lists by union.
        let coreApplied = 0, newestCoreTs = 0;
        const merged = {};
        for (const d of toApply) {
            try {
                await applyNostrSettingsAdditive(d.payload);
                // Sections are disjoint (bar `v`), so a newest-last merge equals applying them in order.
                Object.assign(merged, window.NymSyncMerge ? window.NymSyncMerge.setRowStamp(window.NymSyncMerge.prefRowStamp(d.payload, d.updatedAt), d.updatedAt) : d.payload);
                coreApplied++;
                const ts = d.updatedAt ? Math.floor(d.updatedAt / 1000) : Math.floor(Date.now() / 1000);
                if (ts > newestCoreTs) newestCoreTs = ts;
            } catch (_) { }
        }
        // One apply, not one per section: applyNostrSettings is the costliest boot-path call.
        if (coreApplied > 0) {
            try { await applyNostrSettings(merged); } catch (_) { coreApplied = 0; }
        }

        // Non-core rows were read, so a save carries them forward.
        if (coreApplied === 0) {
            this._settingsNoteFull(pubkey, pending.length ? null : serverCursor, sectionEntries.length > 0, decoded, stubbed, cats);
            return 'empty';
        }
        if (newestCoreTs > (this._lastSettingsSyncTs || 0)) {
            this._lastSettingsSyncTs = newestCoreTs;
            try { localStorage.setItem('nym_last_settings_sync_ts', String(newestCoreTs)); } catch (_) { }
        }
        // D1 had real settings and we applied them, so saving is safe from here.
        this._markSettingsHydrated();
        this._settingsNoteFull(pubkey, pending.length ? null : serverCursor, sectionEntries.length > 0, decoded, stubbed, cats);
        return 'loaded';
    },

    _settingsNoteKnown(sync, cats) {
        if (!sync.known) sync.known = {};
        for (const [cat, entry] of Object.entries(cats || {})) {
            const at = entry && Number(entry.updatedAt);
            if (!Number.isFinite(at)) continue;
            delete sync.known[cat];
            sync.known[cat] = at;
        }
        const keys = Object.keys(sync.known);
        for (let i = 0; i < keys.length - SETTINGS_HAVE_MAX; i++) delete sync.known[keys[i]];
    },

    _settingsNoteFull(pubkey, serverCursor, hasSections, decoded, stubbed, cats) {
        if (this.pubkey !== pubkey) return;
        const sync = this._settingsSyncState(pubkey);
        sync.hasSections = !!hasSections;
        sync.known = {};
        if (serverCursor === null) {
            sync.fullOk = false;
            sync.cursor = null;
            return;
        }
        sync.fullOk = true;
        sync.fullAt = sync.reqAt || 0;
        sync.cursor = serverCursor;
        this._settingsNoteKnown(sync, cats);
        const have = Object.assign({}, stubbed);
        const convKeys = new Set();
        for (const d of decoded) {
            if (typeof d.realCat !== 'string' || !d.realCat.startsWith('nymchat-history-')) continue;
            have[d.cat] = d.updatedAt || 0;
            for (const k of this._settingsHistoryConvKeys(d.payload)) convKeys.add(k);
        }
        this._settingsHaveCommit(pubkey, have, [...convKeys]);
    },

    async _settingsApplyRoot(pubkey, cats) {
        const present = await this._pqRootRowPresent(cats);
        if (this.pubkey !== pubkey) return 'failed';
        if (!present) return this._settingsLoadFromD1Run(pubkey, 'full');
        const decoded = [];
        for (const [cat, entry] of Object.entries(cats)) {
            if (!entry || !entry.blob) continue;
            try {
                const plain = await this._decryptSettingsBlob(entry.blob);
                const payload = plain ? JSON.parse(plain) : null;
                if (!payload || typeof payload !== 'object') continue;
                const realCat = typeof payload.__cat === 'string' ? payload.__cat : cat;
                delete payload.__cat;
                if (realCat === NYM_PQ_ROOT_CATEGORY) decoded.push({ cat, realCat, payload, updatedAt: entry.updatedAt || 0 });
            } catch (_) { }
        }
        if (this.pubkey !== pubkey) return 'failed';
        const opened = decoded.length > 0;
        const rootRow = await this._pqRootApplyFromDecoded(decoded, present, await this._pqRootRowBlob(cats));
        if (this.pubkey !== pubkey) return 'failed';
        if (rootRow.adopted || (opened && !this._settingsSyncState(pubkey).fullOk)) {
            return this._settingsLoadFromD1Run(pubkey, 'full');
        }
        return 'root';
    },

    async _settingsApplyDelta(pubkey, cats, serverCursor) {
        const sync = this._settingsSyncState(pubkey);
        const decoded = [];
        let callsRow = null;
        let rootHashed = null;
        try { rootHashed = await this._d1Category(NYM_PQ_ROOT_CATEGORY); } catch (_) { }
        for (const [cat, entry] of Object.entries(cats)) {
            if (!entry || !entry.blob) continue;
            if (cat === rootHashed || cat === NYM_PQ_ROOT_CATEGORY) return this._settingsLoadFromD1Run(pubkey, 'full');
            let payload = null;
            try {
                const plain = await this._decryptSettingsBlob(entry.blob);
                payload = plain ? JSON.parse(plain) : null;
            } catch (_) { payload = null; }
            if (!payload || typeof payload !== 'object') return this._settingsLoadFromD1Run(pubkey, 'full');
            const realCat = typeof payload.__cat === 'string' ? payload.__cat : cat;
            delete payload.__cat;
            if (realCat === NYM_PQ_ROOT_CATEGORY) return this._settingsLoadFromD1Run(pubkey, 'full');
            if (!this._lastInboundSections) this._lastInboundSections = {};
            this._lastInboundSections[realCat] = { ...payload };
            if (realCat === 'nymchat-calls') callsRow = (payload.callHistory && typeof payload.callHistory === 'object') ? payload.callHistory : {};
            decoded.push({ cat, realCat, payload, updatedAt: entry.updatedAt || 0 });
            if (realCat.startsWith('nymchat-settings-')) {
                if (this._publishedSectionJson) delete this._publishedSectionJson[realCat];
                this._clearSettingsContentHashes([cat]);
            }
        }
        if (this.pubkey !== pubkey) return 'failed';
        if (callsRow) {
            this._loadedCallsRow = callsRow;
            this._settingsDeltaCalls = true;
        }
        const isCore = (c) => c === 'nymchat-settings' || c.startsWith('nymchat-settings-');
        for (const d of decoded) {
            if (isCore(d.realCat)) continue;
            try { await applyNostrSettingsAdditive(d.payload); } catch (_) { }
            if (d.realCat === 'nymchat-readstate') await this._readStateLanded(d.payload);
            if (d.realCat === NYM_WALLET_CATEGORY && typeof this.walletApplySynced === 'function') {
                try { await this.walletApplySynced(d.payload.wallet); } catch (_) { }
            }
        }
        const sections = decoded
            .filter((d) => isCore(d.realCat) && (d.realCat !== 'nymchat-settings' || !sync.hasSections))
            .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        const merged = {};
        let applied = 0;
        let newestCoreTs = 0;
        for (const d of sections) {
            try {
                await applyNostrSettingsAdditive(d.payload);
                Object.assign(merged, window.NymSyncMerge ? window.NymSyncMerge.setRowStamp(window.NymSyncMerge.prefRowStamp(d.payload, d.updatedAt), d.updatedAt) : d.payload);
                applied++;
                const ts = d.updatedAt ? Math.floor(d.updatedAt / 1000) : 0;
                if (ts > newestCoreTs) newestCoreTs = ts;
            } catch (_) { }
        }
        if (applied) {
            try { await applyNostrSettings(merged); } catch (_) { }
            if (newestCoreTs > (this._lastSettingsSyncTs || 0)) {
                this._lastSettingsSyncTs = newestCoreTs;
                try { localStorage.setItem('nym_last_settings_sync_ts', String(newestCoreTs)); } catch (_) { }
            }
        }
        if (this.pubkey !== pubkey) return 'failed';
        if (serverCursor > (sync.cursor || 0)) sync.cursor = serverCursor;
        this._settingsNoteKnown(sync, cats);
        const have = Object.assign({}, this._settingsHaveFor(pubkey));
        const convKeys = new Set();
        let historyChanged = false;
        for (const d of decoded) {
            if (typeof d.realCat !== 'string' || !d.realCat.startsWith('nymchat-history-')) continue;
            have[d.cat] = d.updatedAt || 0;
            historyChanged = true;
            for (const k of this._settingsHistoryConvKeys(d.payload)) convKeys.add(k);
        }
        if (historyChanged) this._settingsHaveCommit(pubkey, have, [...convKeys]);
        return 'delta';
    },

    // Unreadable rows invalidate the hash gate, which could skip the recovering write.
    _clearSettingsContentHashes(categories) {
        if (!this.pubkey || !Array.isArray(categories)) return;
        for (const category of categories) {
            try { localStorage.removeItem(`nym_settings_hash_${this.pubkey}_${category}`); } catch (_) { }
        }
    },

    toggleNotificationsEnabled(enabled) {
        this.notificationsEnabled = enabled;
        try { localStorage.setItem('nym_notifications_enabled', String(enabled)); } catch (_) { }
        this._updateNotificationBadge();
        this.notePrefChanged('notificationsEnabled');
    },

    setNotificationSound(sound) {
        if (!sound) return;
        this.settings.sound = sound;
        try { localStorage.setItem('nym_sound', sound); } catch (_) { }
        const settingsSelect = document.getElementById('soundSelect');
        if (settingsSelect) settingsSelect.value = sound;
        const panelSelect = document.getElementById('notifSoundSelect');
        if (panelSelect) panelSelect.value = sound;
        this._lastSoundPlayedAt = 0;
        if (typeof this.playSound === 'function') this.playSound(sound);
        this.notePrefChanged('sound');
    },

    toggleNotifyFriendsOnly(enabled) {
        this.notifyFriendsOnly = enabled;
        try { localStorage.setItem('nym_notify_friends_only', String(enabled)); } catch (_) { }
        this.notePrefChanged('notifyFriendsOnly');
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
    },

    applyTheme(theme) {
        const prev = this._appliedTheme;
        const changed = prev !== theme;
        const recolour = changed && (prev === undefined || prev === 'bitchat' || theme === 'bitchat');
        this._appliedTheme = theme;
        if (changed) this._switchWithoutFades();
        document.body.classList.toggle('theme-ghost', theme === 'ghost');
        document.body.classList.toggle('theme-bitchat', theme === 'bitchat');
        document.body.classList.toggle('theme-green', theme === 'bitchat' || theme === 'matrix');

        const isLight = document.body.classList.contains('light-mode');

        const themes = {
            matrix: {
                dark: {
                    primary: '#00ff00',
                    secondary: '#00ffff',
                    text: '#00ff00',
                    textDim: '#00BD00',
                    textBright: '#00ffaa',
                    lightning: '#f7931a'
                },
                light: {
                    primary: '#007a00',
                    secondary: '#007a7a',
                    text: '#006600',
                    textDim: '#477247',
                    textBright: '#004d00',
                    lightning: '#c47a15'
                }
            },
            amber: {
                dark: {
                    primary: '#ffb000',
                    secondary: '#ffd700',
                    text: '#ffb000',
                    textDim: '#cc8800',
                    textBright: '#ffcc00',
                    lightning: '#ffa500'
                },
                light: {
                    primary: '#8b5f00',
                    secondary: '#8a7200',
                    text: '#7a5500',
                    textDim: '#756848',
                    textBright: '#5a3a00',
                    lightning: '#b87300'
                }
            },
            cyber: {
                dark: {
                    primary: '#ff00ff',
                    secondary: '#00ffff',
                    text: '#ff00ff',
                    textDim: '#DB16DB',
                    textBright: '#ff66ff',
                    lightning: '#ffaa00',
                    fieldPlaceholder: '#e64ce6'
                },
                light: {
                    primary: '#990099',
                    secondary: '#007a7a',
                    text: '#880088',
                    textDim: '#885588',
                    textBright: '#660066',
                    lightning: '#b87300'
                }
            },
            hacker: {
                dark: {
                    primary: '#00ffff',
                    secondary: '#00ff00',
                    text: '#00ffff',
                    textDim: '#01c2c2',
                    textBright: '#66ffff',
                    lightning: '#00ff88'
                },
                light: {
                    primary: '#007a7a',
                    secondary: '#007a00',
                    text: '#006666',
                    textDim: '#467070',
                    textBright: '#004d4d',
                    lightning: '#009955'
                }
            },
            ghost: {
                dark: {
                    primary: '#ffffff',
                    secondary: '#cccccc',
                    text: '#ffffff',
                    textDim: '#cccccc',
                    textBright: '#ffffff',
                    lightning: '#dddddd'
                },
                light: {
                    primary: '#333333',
                    secondary: '#555555',
                    text: '#222222',
                    textDim: '#696969',
                    textBright: '#000000',
                    lightning: '#999999'
                }
            },
            bitchat: {
                dark: {
                    primary: '#00ff00',
                    secondary: '#00ffff',
                    text: '#e8e8e8',
                    textDim: '#cccccc',
                    textBright: '#00ffaa',
                    lightning: '#f7931a'
                },
                light: {
                    primary: '#007a00',
                    secondary: '#007a7a',
                    text: '#222222',
                    textDim: '#666666',
                    textBright: '#004d00',
                    lightning: '#c47a15'
                }
            }
        };

        const mode = isLight ? 'light' : 'dark';
        const selectedTheme = themes[theme] && themes[theme][mode];
        const want = new Map();
        if (selectedTheme) {
            Object.entries(selectedTheme).forEach(([key, value]) => {
                want.set(`--${key.replace(/([A-Z])/g, '-$1').toLowerCase()}`, String(value));
            });
            // Wallpaper patterns tint themselves from these RGB components.
            const rgb = this._hexToRgb(selectedTheme.primary);
            if (rgb) {
                want.set('--wp-r', String(rgb.r));
                want.set('--wp-g', String(rgb.g));
                want.set('--wp-b', String(rgb.b));
            }
        }

        ['--primary', '--secondary', '--text', '--text-dim', '--text-bright', '--lightning', '--field-placeholder'].forEach(v => {
            document.documentElement.style.removeProperty(v);
            if (!want.has(v)) document.body.style.removeProperty(v);
        });
        want.forEach((value, cssVar) => {
            if (document.body.style.getPropertyValue(cssVar) !== value) document.body.style.setProperty(cssVar, value);
        });
        if (window.NymNameContrast) {
            window.NymNameContrast.apply(document.body, {
                primary: selectedTheme ? selectedTheme.primary : this.themeToken('--primary'),
                secondary: selectedTheme ? selectedTheme.secondary : this.themeToken('--secondary'),
                isLight,
                ghost: theme === 'ghost'
            });
        }
        if (recolour) this.refreshMessages();
        this._emitThemeChange();
    },

    _switchWithoutFades() {
        const body = document.body;
        if (!body || typeof requestAnimationFrame !== 'function' || typeof setTimeout !== 'function') return;
        if (!body.classList.contains('theme-swap')) body.classList.add('theme-swap');
        const seq = (this._themeSwapSeq || 0) + 1;
        this._themeSwapSeq = seq;
        let framed = false;
        const end = () => {
            if (this._themeSwapSeq === seq) body.classList.remove('theme-swap');
        };
        requestAnimationFrame(() => {
            framed = true;
            setTimeout(end, 0);
        });
        setTimeout(() => setTimeout(() => {
            if (!framed && !document.hidden) end();
        }, 1000), 0);
    },

    onThemeChange(fn) {
        if (typeof fn !== 'function') return () => { };
        if (!this._themeListeners) this._themeListeners = new Set();
        this._themeListeners.add(fn);
        return () => { this._themeListeners.delete(fn); };
    },

    _emitThemeChange() {
        if (!this._themeListeners) return;
        for (const fn of [...this._themeListeners]) {
            try { fn(); } catch (_) { }
        }
    },

    themeToken(name, fallback) {
        const v = getComputedStyle(document.body).getPropertyValue(name).trim();
        return v || fallback || '';
    },

    themeSignature() {
        return (this._appliedTheme || '') + (document.body.classList.contains('light-mode') ? ':l' : ':d');
    },

    themeRoots() {
        const roots = [document];
        if (this.channelDOMCache) {
            for (const c of this.channelDOMCache.values()) {
                if (c && c.fragment) roots.push(c.fragment);
            }
        }
        return roots;
    },

    _hexToRgb(hex) {
        if (typeof hex !== 'string') return null;
        let h = hex.trim().replace(/^#/, '');
        if (h.length === 3) h = h.split('').map(c => c + c).join('');
        if (!/^[0-9a-f]{6}$/i.test(h)) return null;
        return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16)
        };
    },

    getColorMode() {
        return localStorage.getItem('nym_color_mode') || 'auto';
    },

    resolveColorMode() {
        const mode = this.getColorMode();
        if (mode === 'light') return 'light';
        if (mode === 'dark') return 'dark';
        return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    },

    applyColorMode(mode) {
        const resolved = mode || this.resolveColorMode();
        if (document.body.classList.contains('light-mode') !== (resolved === 'light')) this._switchWithoutFades();
        if (resolved === 'light') {
            document.body.classList.add('light-mode');
        } else {
            document.body.classList.remove('light-mode');
        }
        this.applyTheme(this.settings.theme);

        this.loadWallpaper();

        const themeColor = resolved === 'light' ? '#f5f5f2' : '#000000';
        const metaTheme = document.querySelector('meta[name="theme-color"]');
        if (metaTheme) {
            metaTheme.content = themeColor;
        }

        // Keep the Flutter shell's native status bar in sync with the app theme.
        try {
            if (window.FlutterTheme && typeof window.FlutterTheme.postMessage === 'function') {
                window.FlutterTheme.postMessage(JSON.stringify({
                    backgroundColor: themeColor,
                    isLightMode: resolved === 'light'
                }));
            }
        } catch (_) {}
    },

    setupColorModeListener() {
        this._colorModeMediaQuery = window.matchMedia('(prefers-color-scheme: light)');
        this._colorModeHandler = () => {
            if (this.getColorMode() === 'auto') {
                this.applyColorMode();
            }
        };
        this._colorModeMediaQuery.addEventListener('change', this._colorModeHandler);
    },

    loadSettings() {
        for (const k of ['nym_auto_translate', 'nym_auto_translate_channels', 'nym_auto_translate_pms', 'nym_auto_translate_groups']) {
            try { localStorage.removeItem(k); } catch (_) { }
        }
        let pinnedLandingChannel;
        try {
            const saved = localStorage.getItem('nym_pinned_landing_channel');
            pinnedLandingChannel = saved ? JSON.parse(saved) : { type: 'geohash', geohash: 'nymchat' };
        } catch (e) {
            pinnedLandingChannel = { type: 'geohash', geohash: 'nymchat' };
        }
        // Migrate the legacy default channel key to the renamed default.
        if (pinnedLandingChannel && pinnedLandingChannel.geohash === 'nym') {
            pinnedLandingChannel = { type: 'geohash', geohash: 'nymchat' };
            try { localStorage.setItem('nym_pinned_landing_channel', JSON.stringify(pinnedLandingChannel)); } catch (_) { }
        }

        // Migrate legacy sound values to their relabeled equivalents.
        const savedSound = localStorage.getItem('nym_sound') || 'beep';
        const sound = { icq: 'uhoh', msn: 'msnding' }[savedSound] || savedSound;

        return {
            theme: localStorage.getItem('nym_theme') || 'bitchat',
            sound: sound,
            autoscroll: localStorage.getItem('nym_autoscroll') !== 'false',
            showTimestamps: localStorage.getItem('nym_timestamps') !== 'false',
            sortByProximity: localStorage.getItem('nym_sort_proximity') === 'true',
            timeFormat: localStorage.getItem('nym_time_format') || '12hr',
            dateFormat: localStorage.getItem('nym_date_format') || 'default',
            dmForwardSecrecyEnabled: localStorage.getItem('nym_dm_fwdsec_enabled') === 'true',
            dmTTLSeconds: parseInt(localStorage.getItem('nym_dm_ttl_seconds') || '86400', 10),
            readReceiptsScope: _normalizeIndicatorScope(
                localStorage.getItem('nym_read_receipts_scope'),
                localStorage.getItem('nym_read_receipts_enabled') === 'false' ? 'disabled' : 'everywhere'
            ),
            typingIndicatorsScope: _normalizeIndicatorScope(
                localStorage.getItem('nym_typing_indicators_scope'),
                localStorage.getItem('nym_typing_indicators_enabled') === 'false' ? 'disabled' : 'everywhere'
            ),
            pinnedLandingChannel: pinnedLandingChannel,
            nickStyle: localStorage.getItem('nym_nick_style') || 'fancy',
            chatLayout: localStorage.getItem('nym_chat_layout') || 'bubbles',
            chatViewMode: localStorage.getItem('nym_chat_view_mode') === 'columns' ? 'columns' : 'single',
            columnsWallpaper: localStorage.getItem('nym_columns_wallpaper') === 'true',
            lowDataMode: localStorage.getItem('nym_low_data_mode') === 'true',
            textSize: parseInt(localStorage.getItem('nym_text_size') || '15', 10),
            transparencyEnabled: localStorage.getItem('nym_transparency_enabled') === 'true',
            groupChatPMOnlyMode: localStorage.getItem('nym_groupchat_pm_only_mode') === 'true',
            threadsEnabled: localStorage.getItem('nym_threads_enabled') !== 'false',
            translateLanguage: localStorage.getItem('nym_translate_language') || '',
            uiLanguage: localStorage.getItem('nym_ui_language') || '',
            gesturesEnabled: localStorage.getItem('nym_gestures_enabled') !== 'false',
            swipeLeftAction: localStorage.getItem('nym_swipe_left_action') || 'quote',
            swipeRightAction: localStorage.getItem('nym_swipe_right_action') || 'translate',
            swipeThreshold: parseInt(localStorage.getItem('nym_swipe_threshold') || '60', 10),
            swipeReactEmoji: localStorage.getItem('nym_swipe_react_emoji') || '❤️',
            hoverActions: (() => {
                try { return window.NymMessageActions.normalizeHoverActions(JSON.parse(localStorage.getItem('nym_hover_actions') || 'null')); } catch (_) { return window.NymMessageActions.normalizeHoverActions(null); }
            })(),
            acceptPMs: localStorage.getItem('nym_accept_pms') || 'enabled',
            acceptCalls: localStorage.getItem('nym_accept_calls') || 'enabled',
            cachePMs: localStorage.getItem('nym_cache_pms') !== 'false', // default true
            syncMLSHistory: localStorage.getItem('nym_sync_mls_history') !== 'false', // default true
            channelCounts: localStorage.getItem('nym_channel_counts') !== 'false',
            showStatus: (() => {
                const v = localStorage.getItem('nym_show_status');
                return v === 'false' ? false : (v === 'friends' ? 'friends' : true); // default true
            })()
        };
    },

    loadImageBlurSettings() {
        // Per-pubkey key first, then the global key (ephemeral pubkeys change each session); true, false, or 'friends'.
        if (this.pubkey) {
            const saved = localStorage.getItem(`nym_image_blur_${this.pubkey}`);
            if (saved !== null) {
                if (saved === 'friends') return 'friends';
                return saved === 'true';
            }
        }
        const global = localStorage.getItem('nym_image_blur');
        if (global !== null) {
            if (global === 'friends') return 'friends';
            return global === 'true';
        }
        return true;
    },

    saveImageBlurSettings() {
        // Always save a global key so ephemeral users keep their preference.
        const val = String(this.blurOthersImages);
        try { localStorage.setItem('nym_image_blur', val); } catch (_) { }
        if (this.pubkey) {
            try { localStorage.setItem(`nym_image_blur_${this.pubkey}`, val); } catch (_) { }
        }
    },

    reapplyImageBlur() {
        document.querySelectorAll('.message img').forEach(img => {
            if (img.classList.contains('custom-emoji')) return;
            if (img.classList.contains('avatar-message') || img.classList.contains('nostr-card-avatar')) return;
            const messageEl = img.closest('.message');
            if (!messageEl) return;
            const card = img.closest('[data-img-author]');
            const pubkey = card ? card.dataset.imgAuthor : messageEl.dataset.pubkey;
            const own = card ? !!pubkey && pubkey === this.pubkey : messageEl.classList.contains('self');
            if (this._blursImagesFrom(pubkey, own)) {
                img.classList.add('blurred');
            } else {
                img.classList.remove('blurred');
            }
        });
    },

});

if (typeof window !== 'undefined') {
    const SPAM_ACTIONS = (window.NYM_ACTIONS = window.NYM_ACTIONS || {});
    SPAM_ACTIONS.onSpamFilterChange = function (_e, t) {
        const n = window.nym;
        if (n && typeof n.setSpamFilter === 'function') n.setSpamFilter({ enabled: !!(t && t.checked) });
    };
    SPAM_ACTIONS.onFirstMsgFilterChange = function (_e, t) {
        const n = window.nym;
        if (n && typeof n.setFirstMsgFilter === 'function') n.setFirstMsgFilter(!!(t && t.checked));
    };
    SPAM_ACTIONS.onSpamFilterAggressiveChange = function (_e, t) {
        const n = window.nym;
        if (n && typeof n.setSpamFilter === 'function') n.setSpamFilter({ aggressive: !!(t && t.checked) });
    };

    const flushPrefs = () => {
        const n = window.nym;
        if (n && typeof n.flushSettingsSave === 'function') n.flushSettingsSave();
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && typeof window.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPrefs(); });
        window.addEventListener('pagehide', flushPrefs);
        window.addEventListener('beforeunload', flushPrefs);
        const watchSettingsModal = () => {
            const modal = document.getElementById('settingsModal');
            if (!modal || typeof MutationObserver !== 'function') return;
            let open = modal.classList.contains('active');
            new MutationObserver(() => {
                const now = modal.classList.contains('active');
                if (open && !now) flushPrefs();
                open = now;
            }).observe(modal, { attributes: true, attributeFilter: ['class'] });
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchSettingsModal);
        else watchSettingsModal();
    }
}
