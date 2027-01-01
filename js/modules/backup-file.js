(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const FORMAT = 'nymchat-backup';
    const VERSION = 1;
    const KDF = 'PBKDF2-SHA256';
    const ITERATIONS = 600000;
    const AAD = 'nymchat-backup:1';
    const MIN_PASSWORD = 12;
    const MAX_FILE = 5 * 1024 * 1024;
    const MAX_LIST = 5000;

    const PEOPLE = Object.freeze(['friends', 'blockedUsers', 'blockedKeywords']);
    const CHANNELS = Object.freeze(['userJoinedChannels', 'pinnedChannels', 'hiddenChannels', 'blockedChannels', 'pinnedLandingChannel', 'columnsLayout', 'sidebarSectionOrder', 'hideNonPinned', 'sortByProximity']);
    const SETTINGS = Object.freeze([
        'acceptCalls', 'acceptPMs', 'addedRelays', 'appVerifiedFilter', 'autoscroll', 'backgroundConnectivity', 'backgroundConnectivityChosen',
        'blockedEmojiPacks', 'blockedRelays', 'blurOthersImages', 'botMaxRuns', 'botProModel', 'cachePMs', 'channelCounts',
        'chatLayout', 'chatViewMode', 'colorMode', 'colorfulMessages', 'columnsWallpaper', 'coverTraffic', 'dateFormat',
        'dmForwardSecrecyEnabled', 'dmTTLSeconds', 'emojiCategoryFavorites', 'emojiPackFavorites', 'eventToasts', 'favoriteGifs',
        'filterPacks', 'firstMsgFilter', 'gesturesEnabled', 'groupChatPMOnlyMode', 'groupNotifyMentionsOnly', 'hidePreviews', 'highContrast',
        'hoverActions', 'keepCallHistory', 'keepServerHistory', 'largeTargets', 'lowDataMode', 'meshCover', 'meshGateway', 'meshPrefer',
        'meshWifi', 'nickStyle', 'notificationsEnabled', 'notifyFriendsOnly', 'powDifficulty', 'pubkeyFormat', 'readReceiptsEnabled',
        'readReceiptsScope', 'recentEmojis', 'showStatus', 'showTimestamps', 'sidebarChannelsMode', 'sound', 'spamFilterAggressive',
        'spamFilterEnabled', 'streetDetail', 'strictForwardSecrecy', 'swipeLeftAction', 'swipeReactEmoji', 'swipeRightAction',
        'swipeThreshold', 'syncMLSHistory', 'textSize', 'theme', 'threadNotifyMentionsOnly', 'threadsEnabled', 'timeFormat',
        'translateFavoriteLanguages', 'translateLanguage', 'transparencyEnabled', 'typingIndicatorsEnabled', 'typingIndicatorsScope',
        'uiLanguage', 'voiceSpeed', 'wallpaperCustomUrl', 'wallpaperType',
    ]);
    const LISTS = Object.freeze({
        friends: '', blockedUsers: '', blockedKeywords: '', userJoinedChannels: '', pinnedChannels: '', hiddenChannels: '', blockedChannels: '',
        translateFavoriteLanguages: '', emojiPackFavorites: '', emojiCategoryFavorites: '', favoriteGifs: 'url', blockedEmojiPacks: 'coord',
    });
    const STAMPS = Object.freeze({
        addedRelays: 'addedRelays', colorfulMessages: 'colorfulMessages', firstMsgFilter: 'spamFilter', hidePreviews: 'hidePreviews',
        highContrast: 'highContrast', keepCallHistory: 'keepCallHistory', largeTargets: 'largeTargets', pubkeyFormat: 'pubkeyFormat',
        sidebarChannelsMode: 'sidebarChannelsMode', spamFilterAggressive: 'spamFilter', spamFilterEnabled: 'spamFilter',
        swipeReactEmoji: 'swipeReactEmoji', voiceSpeed: 'voiceSpeed',
    });
    const PROFILE = Object.freeze({ name: 80, about: 1000, picture: 2048, banner: 2048, lud16: 320 });
    const PARTS = Object.freeze(['profile', 'people', 'settings', 'channels', 'chats']);
    const RX_PK = /^[0-9a-f]{64}$/;

    const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    const fail = (code) => { const e = new Error(code); e.code = code; return e; };

    function b64(bytes) {
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return btoa(s);
    }

    function unb64(text) {
        if (typeof text !== 'string') return null;
        try {
            const s = atob(text);
            const out = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
            return out;
        } catch (_) { return null; }
    }

    function passwordOk(password) {
        return typeof password === 'string' && Array.from(password).length >= MIN_PASSWORD;
    }

    async function keyFrom(password, salt) {
        const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveKey']);
        return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    }

    async function seal(payload, password, fixed) {
        if (!passwordOk(password)) throw fail('short-password');
        const salt = (fixed && fixed.salt) || crypto.getRandomValues(new Uint8Array(16));
        const iv = (fixed && fixed.iv) || crypto.getRandomValues(new Uint8Array(12));
        const key = await keyFrom(password, salt);
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(AAD) }, key, new TextEncoder().encode(JSON.stringify(payload)));
        return JSON.stringify({ format: FORMAT, v: VERSION, kdf: KDF, iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(data)) });
    }

    function readFile(text) {
        if (typeof text !== 'string') throw fail('not-a-backup');
        if (text.length > MAX_FILE) throw fail('too-large');
        let o;
        try { o = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { throw fail('not-a-backup'); }
        if (!isObj(o) || o.format !== FORMAT) throw fail('not-a-backup');
        if (typeof o.v === 'number' && o.v > VERSION) throw fail('newer');
        const salt = unb64(o.salt), iv = unb64(o.iv), data = unb64(o.data);
        if (o.v !== VERSION || o.kdf !== KDF || o.iterations !== ITERATIONS || !salt || salt.length !== 16 || !iv || iv.length !== 12 || !data || data.length < 17) throw fail('damaged');
        return { salt, iv, data };
    }

    async function open(text, password) {
        const f = readFile(text);
        if (typeof password !== 'string' || !password) throw fail('wrong-password');
        const key = await keyFrom(password, f.salt);
        let plain;
        try {
            plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: f.iv, additionalData: new TextEncoder().encode(AAD) }, key, f.data);
        } catch (_) { throw fail('wrong-password'); }
        let o;
        try { o = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)); } catch (_) { throw fail('damaged'); }
        if (!isObj(o) || typeof o.v !== 'number') throw fail('damaged');
        if (o.v > VERSION) throw fail('newer');
        return clean(o);
    }

    function cleanList(name, list, self) {
        const field = LISTS[name];
        const people = name === 'friends' || name === 'blockedUsers';
        const seen = new Set();
        const out = [];
        for (const el of Array.isArray(list) ? list : []) {
            const key = field ? (isObj(el) ? el[field] : null) : el;
            if (typeof key !== 'string' || !key || key.length > 2048 || seen.has(key)) continue;
            if (people && (!RX_PK.test(key) || key === self)) continue;
            seen.add(key);
            out.push(el);
            if (out.length >= MAX_LIST) break;
        }
        return out;
    }

    function cleanProfile(p) {
        const out = {};
        if (!isObj(p)) return out;
        for (const k of Object.keys(PROFILE)) {
            const v = typeof p[k] === 'string' ? p[k].trim() : '';
            if (!v || v.length > PROFILE[k]) continue;
            if ((k === 'picture' || k === 'banner') && !/^https?:\/\//i.test(v)) continue;
            out[k] = v;
        }
        return out;
    }

    function pick(src, keys, self) {
        const out = {};
        if (!isObj(src)) return out;
        for (const k of keys) {
            const v = src[k];
            if (v === undefined || v === null) continue;
            if (k in LISTS) {
                const list = cleanList(k, v, self);
                if (list.length) out[k] = list;
            } else if (k === 'blockedRelays') {
                if (isObj(v) && isObj(v.items) && Object.keys(v.items).length) out[k] = Object.assign({}, v, { removed: {} });
            } else out[k] = v;
        }
        return out;
    }

    function stripped(state, gone) {
        if (!isObj(state)) return null;
        const out = Object.assign({}, state);
        for (const k of gone) if (k in out) out[k] = {};
        return out;
    }

    function clean(o) {
        const out = { v: VERSION, at: typeof o.at === 'number' && o.at > 0 ? Math.floor(o.at) : 0, profile: cleanProfile(o.profile), people: pick(o.people, PEOPLE), channels: pick(o.channels, CHANNELS), settings: pick(o.settings, SETTINGS) };
        const folders = stripped(o.folders, ['removed', 'deleted']);
        const saved = stripped(o.saved, ['removed']);
        const pins = stripped(o.pins, ['removed']);
        if (folders && isObj(folders.folders) && Object.keys(folders.folders).length) out.folders = folders;
        if (saved && Array.isArray(saved.items) && saved.items.length) out.saved = saved;
        if (pins && isObj(pins.items) && Object.keys(pins.items).length) out.pins = pins;
        return out;
    }

    function pack(src, nowMs) {
        const s = isObj(src.settings) ? src.settings : {};
        return clean({ v: VERSION, at: nowMs, profile: src.profile, people: s, channels: s, settings: s, folders: src.folders, saved: src.saved, pins: src.pins });
    }

    function summary(p) {
        const n = (v) => (Array.isArray(v) ? v.length : 0);
        const joined = new Set([].concat(p.channels.userJoinedChannels || [], p.channels.pinnedChannels || []));
        return {
            at: p.at,
            name: p.profile.name || '',
            profile: Object.keys(p.profile).length,
            friends: n(p.people.friends),
            blocked: n(p.people.blockedUsers),
            keywords: n(p.people.blockedKeywords),
            channels: joined.size,
            settings: Object.keys(p.settings).length,
            folders: p.folders ? Object.keys(p.folders.folders).length : 0,
            saved: p.saved ? p.saved.items.length : 0,
            pins: p.pins ? Object.keys(p.pins.items).length : 0,
        };
    }

    function partsIn(p) {
        const s = summary(p);
        const has = {
            profile: s.profile > 0,
            people: Object.keys(p.people).length > 0,
            settings: s.settings > 0,
            channels: Object.keys(p.channels).length > 0,
            chats: s.folders + s.saved + s.pins > 0,
        };
        return PARTS.filter((k) => has[k]);
    }

    function plan(p, now, chosen, ctx) {
        const c = isObj(ctx) ? ctx : {};
        const self = c.self || '';
        const want = new Set(chosen || partsIn(p));
        const cur = isObj(c.settings) ? c.settings : {};
        const src = Object.assign({}, want.has('people') ? p.people : null, want.has('channels') ? p.channels : null, want.has('settings') ? p.settings : null);
        const settings = {};
        for (const k of Object.keys(src)) {
            if (k in LISTS) settings[k] = cleanList(k, (Array.isArray(cur[k]) ? cur[k] : []).concat(src[k]), self);
            else if (k === 'columnsLayout') {
                const groups = Array.isArray(c.groups) ? c.groups : [];
                if (!Array.isArray(src[k])) continue;
                const cols = src[k].filter((d) => isObj(d) && (d.type !== 'group' || groups.indexOf(d.groupId) >= 0) && !(d.type === 'pm' && d.pubkey === self));
                if (cols.length) settings[k] = cols;
            } else settings[k] = src[k];
            if (STAMPS[k]) settings[STAMPS[k] + 'Ts'] = now;
        }
        const out = { profile: want.has('profile') ? Object.assign({}, p.profile) : {}, settings };
        if (want.has('chats')) for (const k of ['folders', 'saved', 'pins']) if (p[k]) out[k] = p[k];
        return out;
    }

    function fileName(nowMs, offsetMin) {
        const d = new Date(nowMs + (offsetMin || 0) * 60000).toISOString().slice(0, 10);
        return `nymchat-backup-${d}.json`;
    }

    G.NymBackupFile = { FORMAT, VERSION, ITERATIONS, MIN_PASSWORD, MAX_FILE, PEOPLE, CHANNELS, SETTINGS, LISTS, STAMPS, PARTS, passwordOk, check: (text) => { readFile(text); }, seal, open, pack, clean, summary, partsIn, plan, fileName };
})();
