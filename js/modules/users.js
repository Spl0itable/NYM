// users.js - User identities, blocked users/keywords, friends, avatars, banners, wallpaper, uploads

const UPLOAD_HOST_TIMEOUT_MS = 45000;
const UPLOAD_MIN_BYTES_PER_MS = 50;

const BLOSSOM_SERVERS = [
    'https://blossom.band',
    'https://blossom.primal.net',
    'https://nostr.download'
];

Object.assign(NYM.prototype, {

    getUserColorClass(pubkey) {
        if (this.settings.theme !== 'bitchat') return '';
        if (!pubkey) return '';

        if (pubkey === this.pubkey) {
            return 'bitchat-theme';
        }

        if (this.userColors.has(pubkey)) {
            return this.userColors.get(pubkey);
        }

        const colorClass = this.generateUniqueColor(pubkey);
        this.userColors.set(pubkey, colorClass);
        return colorClass;
    },

    generateUniqueColor(pubkey) {
        if (!pubkey) return '';
        let hash = 0;
        for (let i = 0; i < pubkey.length; i++) {
            hash = pubkey.charCodeAt(i) + ((hash << 5) - hash);
        }
        const bucket = Math.abs(hash) % 1000;
        this._ensureBitchatColorSheet();
        return `bitchat-user-h${bucket}`;
    },

    _ensureBitchatColorSheet() {
        if (this._bitchatColorSheet) return;
        const hsl = (i, isLight) => {
            const hue = (i * 360 / 1000) | 0;
            const sat = isLight ? 55 + (i % 35) : 65 + (i % 35);
            const light = isLight ? 25 + (i % 20) : 60 + (i % 25);
            return `hsl(${hue},${sat}%,${light}%)`;
        };
        const lin = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
        const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
        const rgbOf = (h, sat, light) => {
            const S = sat / 100, L = light / 100;
            const k = (n) => (n + h / 30) % 12;
            const a = S * Math.min(L, 1 - L);
            const f = (n) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
            return [f(0), f(8), f(4)];
        };
        const ratio = (x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        const LIGHT_BG = lum([230 / 255, 230 / 255, 224 / 255]);
        const DARK_BG = lum([42 / 255, 42 / 255, 58 / 255]);
        const legible = (i, isLight) => {
            const hue = (i * 360 / 1000) | 0;
            const sat = isLight ? 55 + (i % 35) : 65 + (i % 35);
            let light = isLight ? 25 + (i % 20) : 60 + (i % 25);
            const bg = isLight ? LIGHT_BG : DARK_BG;
            while (light > 0 && light < 100 && ratio(lum(rgbOf(hue, sat, light)), bg) < 4.6) light += isLight ? -1 : 1;
            return `hsl(${hue},${sat}%,${light}%)`;
        };
        const parts = new Array(4000);
        for (let i = 0; i < 1000; i++) {
            const cls = `bitchat-user-h${i}`;
            parts[i] = `.${cls}{color:${hsl(i, false)}!important}`;
            parts[1000 + i] = `body.light-mode .${cls}{color:${hsl(i, true)}!important}`;
            parts[2000 + i] = `body.a11y-contrast .${cls}{color:${legible(i, false)}!important}`;
            parts[3000 + i] = `body.light-mode.a11y-contrast .${cls}{color:${legible(i, true)}!important}`;
        }
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(parts.join(''));
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        this._bitchatColorSheet = sheet;
    },

    isVerifiedDeveloper(pubkey) {
        return pubkey === this.verifiedDeveloper.pubkey;
    },

    isReservedNick(nick) {
        const S = window.NymSuffix;
        return !!S.reservedOf(S.normalize(nick, { pubkey: this.pubkey }));
    },

    _nymOwners() {
        return { nymbot: this.verifiedBot && this.verifiedBot.pubkey, luxas: this.verifiedDeveloper && this.verifiedDeveloper.pubkey };
    },

    receivedNym(raw, pubkey) {
        const S = window.NymSuffix;
        if (!S) return typeof raw === 'string' ? this.stripPubkeySuffix(raw) : '';
        if (!S.normalize(raw, { pubkey })) return '';
        return S.receive(raw, pubkey, this._nymOwners()).nym;
    },

    _receivedName(raw, pubkey) {
        const S = window.NymSuffix;
        if (!S) return { nym: this.receivedNym(raw, pubkey), drop: false };
        const got = S.receive(raw, pubkey, this._nymOwners());
        return { nym: S.normalize(raw, { pubkey }) ? got.nym : '', drop: got.drop };
    },

    _nymbotImpostor(raw, pubkey) {
        return window.NymSuffix.receive(raw, pubkey, this._nymOwners()).drop;
    },

    isVerifiedBot(pubkey) {
        return !!this.verifiedBot && pubkey === this.verifiedBot.pubkey;
    },

    verifyDeveloperNsec(nsec) {
        try {
            const secretKey = this.decodeNsec(nsec);
            const derivedPubkey = window.NostrTools.getPublicKey(secretKey);
            if (derivedPubkey === this.verifiedDeveloper.pubkey) {
                return { valid: true, secretKey, pubkey: derivedPubkey };
            }
            return { valid: false };
        } catch (e) {
            return { valid: false };
        }
    },

    applyDeveloperIdentity(secretKey, pubkey) {
        const switched = this.pubkey !== pubkey;
        this.privkey = secretKey;
        this.pubkey = pubkey;
        if (switched && typeof this.pqResetIdentityState === 'function') this.pqResetIdentityState();
        this.nym = 'Luxas';
        document.getElementById('currentNym').innerHTML = this.formatNymWithPubkey(this.nym, this.pubkey);
        this.updateSidebarAvatar();
    },

    // Accepts an `nsec1…` or a bare 64-char hex key; returns the raw 32 bytes the signer wants.
    decodeNsec(nsec) {
        const hex = this.normalizePrivkeyInput(nsec);
        if (!hex) throw new Error('Failed to decode nsec: expected an nsec1… or a 64-character hex private key');
        const bytes = new Uint8Array(32);
        for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
        return bytes;
    },

    loadBlockedKeywords() {
        // blockedKeywords parses lazily on first access (see the NYM constructor).
        this._scheduleIdle(() => this.updateKeywordList());
    },

    saveBlockedKeywords() {
        this._lsSave('nym_blocked_keywords', JSON.stringify(Array.from(this.blockedKeywords)));
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
    },

    addBlockedKeyword() {
        const input = document.getElementById('newKeywordInput');
        const keyword = input.value.trim().toLowerCase();

        if (keyword) {
            if (typeof this._privacyFitsWith === 'function' && !this._privacyFitsWith('blockedKeywords', keyword)) return;
            this.blockedKeywords.add(keyword);
            this.saveBlockedKeywords();
            this.updateKeywordList();
            input.value = '';

            this._hideRenderedKeywordMatches();

            this._userListSig = '';
            this.updateUserList();

            this.displaySystemMessage(this.uiText(`Blocked keyword: "{keyword}"`, { keyword }));
            if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
        }
    },

    _hideRenderedKeywordMatches() {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.message').forEach(msg => {
            const own = !!this.pubkey && msg.dataset.pubkey === this.pubkey;
            const content = msg.querySelector('.message-content');
            if (this.hasBlockedKeyword(content ? content.textContent : '', own ? '' : (msg.dataset.author || ''), msg.dataset.pubkey || '')) {
                msg.classList.add('blocked');
            }
        });
    },

    removeBlockedKeyword(keyword) {
        this.blockedKeywords.delete(keyword);
        this.saveBlockedKeywords();
        this.updateKeywordList();

        const index = typeof this._messageIndex === 'function' ? this._messageIndex() : null;
        document.querySelectorAll('.message').forEach(msg => {
            const author = msg.dataset.author || '';
            const content = msg.querySelector('.message-content');
            const found = msg.dataset.messageId && index ? index.get(msg.dataset.messageId) : null;
            if (found && typeof this.isContentHidden === 'function') {
                msg.classList.toggle('blocked', this.isContentHidden(found));
                return;
            }

            const cleanAuthor = this.parseNymFromDisplay(author);
            const personHidden = typeof this.isPersonHidden === 'function'
                ? this.isPersonHidden(msg.dataset.pubkey || '', cleanAuthor)
                : this.blockedUsers.has(msg.dataset.pubkey);
            if (content && !personHidden) {
                const contentText = content.textContent.toLowerCase();
                const cleanNick = cleanAuthor.toLowerCase();
                const hasBlockedKeyword = Array.from(this.blockedKeywords).some(kw =>
                    contentText.includes(kw) || (cleanNick && cleanNick.includes(kw))
                );

                if (!hasBlockedKeyword) {
                    msg.classList.remove('blocked');
                }
            }
        });

        this._userListSig = '';
        this.updateUserList();

        this.displaySystemMessage(this.uiText(`Unblocked keyword: "{keyword}"`, { keyword }));
        if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
    },

    updateKeywordList() {
        const list = document.getElementById('keywordList');
        if (!list) return;
        list.textContent = '';
        if (this.blockedKeywords.size === 0) {
            const empty = document.createElement('div');
            empty.className = 'list-empty-msg';
            empty.textContent = 'No blocked keywords';
            list.appendChild(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        this.blockedKeywords.forEach(keyword => {
            const row = document.createElement('div');
            row.className = 'keyword-item';
            const span = document.createElement('span');
            span.textContent = keyword;
            const btn = document.createElement('button');
            btn.className = 'remove-keyword-btn';
            btn.textContent = 'Remove';
            btn.addEventListener('click', () => this.removeBlockedKeyword(keyword));
            row.appendChild(span);
            row.appendChild(btn);
            frag.appendChild(row);
        });
        list.appendChild(frag);
    },

    generateRandomNym() {
        const style = localStorage.getItem('nym_nick_style') || 'fancy';

        const suffix = this.getPubkeySuffix(this.pubkey);

        if (style === 'simple') {
            const randomNum = Math.floor(1000 + Math.random() * 9000);
            return `nym${randomNum}#${suffix}`;
        }

        const adjectives = [
            'quantum', 'neon', 'cyber', 'shadow', 'plasma',
            'echo', 'nexus', 'void', 'flux', 'ghost',
            'phantom', 'stealth', 'cryptic', 'dark', 'neural',
            'binary', 'matrix', 'digital', 'virtual', 'zero',
            'null', 'nym', 'masked', 'hidden', 'cipher',
            'enigma', 'spectral', 'rogue', 'omega', 'alpha',
            'delta', 'sigma', 'vortex', 'turbo', 'razor',
            'blade', 'frost', 'storm', 'glitch', 'pixel',
            'hyper', 'proto', 'nano', 'micro', 'ultra',
            'silent', 'feral', 'lucid', 'primal', 'astral',
            'cobalt', 'onyx', 'crimson', 'obsidian', 'iron',
            'solar', 'lunar', 'stellar', 'cosmic', 'atomic',
            'toxic', 'rogue', 'rapid', 'swift', 'fierce'
        ];

        const nouns = [
            'ghost', 'nomad', 'drift', 'pulse', 'wave',
            'spark', 'node', 'byte', 'mesh', 'link',
            'runner', 'hacker', 'coder', 'agent', 'proxy',
            'daemon', 'virus', 'worm', 'bot', 'droid',
            'reaper', 'shadow', 'wraith', 'specter', 'shade',
            'entity', 'unit', 'core', 'nexus', 'cypher',
            'breach', 'exploit', 'overflow', 'inject', 'root',
            'kernel', 'shell', 'terminal', 'console', 'script',
            'raven', 'wolf', 'viper', 'hawk', 'lynx',
            'phantom', 'signal', 'cipher', 'vector', 'forge',
            'circuit', 'photon', 'glider', 'shard', 'vault',
            'beacon', 'torrent', 'crypt', 'grid', 'orbit'
        ];

        const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
        const noun = nouns[Math.floor(Math.random() * nouns.length)];

        return `${adj}_${noun}#${suffix}`;
    },

    stripPubkeySuffix(nym) {
        if (!nym) return nym;
        return window.NymSuffix.normalize(String(nym).replace(/#[0-9a-f]{4}$/i, ''));
    },

    formatNymWithPubkey(nym, pubkey) {
        const S = window.NymSuffix;
        if (pubkey && /^[0-9a-f]{64}$/i.test(pubkey)) return S.sqPubkeyHtml(S.receive(nym, pubkey, this._nymOwners()).nym, pubkey);
        if (/#[0-9a-f]{4}$/i.test(String(nym))) return S.sqLabelHtml(S.normalizeLabel(String(nym)));
        const base = S.normalize(nym);
        return S.sqRaw(this.escapeHtml(base), '#' + this.escapeHtml(pubkey ? pubkey.slice(-4) : '????'), S.guard(base));
    },

    nymLabelHtml(label) {
        return window.NymSuffix.sqLabelHtml(label);
    },

    nymTextHtml(text, known) {
        return window.NymSuffix.textHtml(text, known === undefined ? this._nymKnown() : known, this._nymLabelsIn(text));
    },

    nymIsolated(name) {
        return '\u2068' + window.NymSuffix.shown(name) + '\u2069';
    },

    nymIsolatedLabel(name, pubkey) {
        return this.nymIsolated(name) + '#' + this.getPubkeySuffix(pubkey);
    },

    renderNymText(el, text, known) {
        return window.NymSuffix.render(el, text, known === undefined ? this._nymKnown() : known, this._nymLabelsIn(text));
    },

    _nymTailIndex(map) {
        if (!map) return null;
        const cache = this._nymTails || (this._nymTails = new WeakMap());
        let idx = cache.get(map);
        if (!idx || idx.size !== map.size) {
            const by = new Map();
            for (const pk of map.keys()) {
                if (typeof pk !== 'string' || pk.length < 4) continue;
                const t = pk.slice(-4).toLowerCase();
                const list = by.get(t);
                if (list) list.push(pk); else by.set(t, [pk]);
            }
            idx = { size: map.size, by };
            cache.set(map, idx);
        }
        return idx.by;
    },

    _nymLabelsIn(text) {
        const S = window.NymSuffix;
        const tails = new Set();
        for (const m of String(text == null ? '' : text).matchAll(/#([0-9a-f]{4})(?![0-9a-z_])/gi)) tails.add(m[1].toLowerCase());
        if (!tails.size) return [];
        const labels = new Set();
        const add = (pk, nym, tail) => {
            if (typeof pk !== 'string' || typeof nym !== 'string' || !nym) return;
            if (/^[0-9a-f]{64}$/i.test(pk)) S.remember(pk);
            const stored = nym.replace(/#[0-9a-f]{4}$/i, '');
            if (stored.trim()) labels.add(stored + '#' + tail);
            labels.add(this.parseNymFromDisplay(nym) + '#' + tail);
        };
        const users = this._nymTailIndex(this.users);
        const convos = this._nymTailIndex(this.pmConversations);
        for (const tail of tails) {
            for (const pk of (users && users.get(tail)) || []) {
                const u = this.users.get(pk);
                if (u) add(pk, u.nym, tail);
            }
            for (const pk of (convos && convos.get(tail)) || []) {
                const c = this.pmConversations.get(pk);
                if (c) add(pk, c.nym, tail);
            }
            if (typeof this.pubkey === 'string' && this.pubkey.slice(-4).toLowerCase() === tail) add(this.pubkey, this.nym, tail);
        }
        return [...labels];
    },

    _nymKnown() {
        const S = window.NymSuffix;
        if (this.pubkey) S.remember(this.pubkey);
        const g = this.inPMMode && this.currentGroup && this.groupConversations ? this.groupConversations.get(this.currentGroup) : null;
        if (g && Array.isArray(g.members)) g.members.forEach((pk) => S.remember(pk));
        return true;
    },

    updateSidebarAvatar() {
        const el = document.getElementById('sidebarAvatar');
        if (el && this.pubkey) {
            if (typeof this._clearNymIdentitySkel === 'function') this._clearNymIdentitySkel();
            const pubkey = this.pubkey;
            el.setAttribute('data-avatar-pubkey', pubkey);
            const src = this.getAvatarUrl(pubkey);
            const fallback = this.generateAvatarSvg(pubkey);
            el.onerror = function () { this.onerror = null; this.src = fallback; };
            if (el.getAttribute('src') !== src) el.src = src;
        }
    },

    getPubkeySuffix(pubkey) {
        if (typeof pubkey !== 'string' || pubkey.length < 4) return '????';
        const tail = pubkey.slice(-4);
        if (!/^[0-9a-f]{4}$/i.test(tail)) return '????';
        if (typeof window !== 'undefined' && window.NymSuffix && /^[0-9a-f]{64}$/i.test(pubkey)) window.NymSuffix.remember(pubkey);
        return tail;
    },

    // 64-char hex pubkey or npub/nprofile, normalized to lowercase hex; null otherwise.
    normalizePubkeyInput(value) {
        const raw = String(value == null ? '' : value)
            .trim()
            .replace(/^nostr:/i, '')
            .replace(/^@/, '');
        if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
        if (!/^(npub|nprofile)1/i.test(raw)) return null;
        const nip19 = window.NostrTools && window.NostrTools.nip19;
        if (!nip19) return null;
        try {
            const decoded = nip19.decode(raw);
            if (decoded.type === 'npub') return String(decoded.data).toLowerCase();
            if (decoded.type === 'nprofile' && decoded.data && decoded.data.pubkey) {
                return String(decoded.data.pubkey).toLowerCase();
            }
        } catch (_) { }
        return null;
    },

    isPubkeyInput(value) {
        return this.normalizePubkeyInput(value) !== null;
    },

    npubFromPubkey(pubkey) {
        if (!/^[0-9a-f]{64}$/i.test(pubkey || '')) return '';
        const nip19 = window.NostrTools && window.NostrTools.nip19;
        if (!nip19) return '';
        try { return nip19.npubEncode(String(pubkey).toLowerCase()); } catch (_) { return ''; }
    },

    // 'npub' (default) or 'hex'; persisted and toggled from the user context menu.
    getPubkeyDisplayFormat() {
        try {
            return localStorage.getItem('nym_pubkey_format') === 'hex' ? 'hex' : 'npub';
        } catch (_) { return 'npub'; }
    },

    setPubkeyDisplayFormat(format) {
        const value = format === 'hex' ? 'hex' : 'npub';
        try { localStorage.setItem('nym_pubkey_format', value); } catch (_) { }
        return value;
    },

    togglePubkeyDisplayFormat() {
        const next = this.setPubkeyDisplayFormat(
            this.getPubkeyDisplayFormat() === 'npub' ? 'hex' : 'npub');
        if (typeof this.notePrefChanged === 'function') this.notePrefChanged('pubkeyFormat');
        return next;
    },

    // Falls back to hex when nostr-tools hasn't loaded or the key isn't encodable.
    formatPubkeyForDisplay(pubkey, format) {
        const hex = String(pubkey == null ? '' : pubkey);
        const want = format || this.getPubkeyDisplayFormat();
        if (want !== 'npub') return hex;
        return this.npubFromPubkey(hex) || hex;
    },

    // Canonical `nsec1…` from either form, so a stored login always reveals the nsec.
    nsecFromPrivkeyInput(value) {
        const hex = this.normalizePrivkeyInput(value);
        if (!hex) return '';
        const nip19 = window.NostrTools && window.NostrTools.nip19;
        if (!nip19) return '';
        const bytes = new Uint8Array(32);
        for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
        try { return nip19.nsecEncode(bytes); } catch (_) { return ''; }
    },

    // nsec or 64-char hex private key, normalized to lowercase hex; null otherwise.
    normalizePrivkeyInput(value) {
        const raw = String(value == null ? '' : value).trim().replace(/^nostr:/i, '');
        if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
        if (!/^nsec1/i.test(raw)) return null;
        const nip19 = window.NostrTools && window.NostrTools.nip19;
        if (!nip19) return null;
        try {
            const decoded = nip19.decode(raw);
            if (decoded.type === 'nsec') {
                const data = decoded.data;
                if (typeof data === 'string') return data.toLowerCase();
                return Array.from(data).map(b => b.toString(16).padStart(2, '0')).join('');
            }
        } catch (_) { }
        return null;
    },

    parseNymFromDisplay(displayNym) {
        const S = window.NymSuffix;
        const raw = String(displayNym == null ? '' : displayNym);
        const base = this.stripPubkeySuffix(raw);
        if (base && S.shown(base).trim()) return base;
        return S.shown(raw).trim() ? S.capBase(raw) : 'nym';
    },

    displayTextFromLabel(displayNym) {
        return window.NymSuffix.labelText(displayNym);
    },

    // Deterministic identicon as a data URI, so no external network requests; cached per seed.
    generateAvatarSvg(seed) {
        const key = String(seed == null ? '' : seed);
        const cache = this._avatarSvgCache;
        const cached = cache.get(key);
        if (cached) {
            cache.delete(key);
            cache.set(key, cached);
            return cached;
        }

        // FNV-1a-ish 32-bit hash, then Mulberry32 PRNG for stable randomness.
        let h = 2166136261 >>> 0;
        for (let i = 0; i < key.length; i++) {
            h ^= key.charCodeAt(i);
            h = Math.imul(h, 16777619) >>> 0;
        }
        let s = h || 1;
        const rand = () => {
            s = (s + 0x6D2B79F5) >>> 0;
            let t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };

        const hue = Math.floor(rand() * 360);
        const sat = 60 + Math.floor(rand() * 25);
        const light = 50 + Math.floor(rand() * 15);
        const fg = `hsl(${hue},${sat}%,${light}%)`;
        const bgHue = (hue + 180) % 360;
        const bg = `hsl(${bgHue},25%,18%)`;

        // 5x5 grid, mirrored horizontally; cells are 16px so the image is 80x80.
        const cell = 16;
        const cols = 5;
        const rows = 5;
        const half = Math.ceil(cols / 2);
        let rects = '';
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < half; x++) {
                if (rand() < 0.5) {
                    rects += `<rect x="${x * cell}" y="${y * cell}" width="${cell}" height="${cell}"/>`;
                    const mirror = cols - 1 - x;
                    if (mirror !== x) {
                        rects += `<rect x="${mirror * cell}" y="${y * cell}" width="${cell}" height="${cell}"/>`;
                    }
                }
            }
        }

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80" shape-rendering="crispEdges"><rect width="80" height="80" fill="${bg}"/><g fill="${fg}">${rects}</g></svg>`;
        const dataUri = 'data:image/svg+xml;base64,' + btoa(svg);
        cache.set(key, dataUri);
        const MAX_AVATAR_CACHE = 5000;
        if (cache.size > MAX_AVATAR_CACHE) {
            const firstKey = cache.keys().next().value;
            if (firstKey !== undefined) cache.delete(firstKey);
        }
        return dataUri;
    },

    getAvatarUrl(pubkey) {
        if (this.isVerifiedBot(pubkey)) return this.verifiedBot.picture;
        const blob = this.avatarBlobCache.get(pubkey);
        if (blob) {
            this.avatarBlobCache.delete(pubkey);
            this.avatarBlobCache.set(pubkey, blob);
            return blob;
        }
        if (this._giNoMedia && this._giNoMedia.has(pubkey)) return this.generateAvatarSvg(pubkey);
        const face = this._meshFaces && this._meshFace('avatar', pubkey);
        if (face) return face.url;
        const custom = this.userAvatars.get(pubkey);
        if (custom) return this._profileMediaUrl(custom) || this.generateAvatarSvg(pubkey);
        return this.generateAvatarSvg(pubkey);
    },

    _mediaIsAvif(url) {
        const MN = window.NymMediaNotes;
        if (!url || !MN) return false;
        return MN.isAvifUrl(url) || !!(this._avifMediaUrls && this._avifMediaUrls.has(url));
    },

    _noteAvifMedia(url) {
        if (!this._avifMediaUrls || this._avifMediaUrls.size > 4000) this._avifMediaUrls = new Set();
        this._avifMediaUrls.add(url);
    },

    async _blobIsAvif(blob) {
        const MN = window.NymMediaNotes;
        if (!blob || !MN) return false;
        if (MN.isAvifType(blob.type)) return true;
        let head = new Uint8Array(0);
        try { head = new Uint8Array(await blob.slice(0, 64).arrayBuffer()); } catch (_) { }
        return MN.isAvifBytes(head);
    },

    _profileMediaUrl(url) {
        if (this._mediaIsAvif(url)) return null;
        if (typeof url !== 'string' || !/^https?:/i.test(url)) return url;
        return this._mediaProxyDown() ? url : this.getProxiedMediaUrl(url);
    },

    _mediaProxyDown() {
        return !!this._mediaProxyDownAt && Date.now() - this._mediaProxyDownAt < 5 * 60 * 1000;
    },

    _fetchProfileMedia(url) {
        const fetchUrl = this.getProxiedMediaUrl(url);
        const viaProxy = fetchUrl !== url;
        const noteDown = (errOrResponse) => {
            if (viaProxy && this._proxyUnreachable(errOrResponse)) this._mediaProxyDownAt = Date.now();
        };
        return this._throttledProxyFetch(fetchUrl, { mode: 'cors' })
            .then(r => {
                if (!r.ok) { noteDown(r); throw new Error(r.status); }
                if (viaProxy) this._mediaProxyDownAt = 0;
                return r.blob();
            }, (err) => { noteDown(err); throw err; });
    },

    _avatarCachePut(pubkey, objectUrl, bytes) {
        const cache = this.avatarBlobCache;
        const prev = cache.get(pubkey);
        if (prev === objectUrl) {
            cache.delete(pubkey);
            cache.set(pubkey, objectUrl);
            return true;
        }
        if (prev) this._avatarCacheDrop(pubkey);
        if (!this._avatarFitsCache(bytes)) return false;
        if (!this._avatarBytes) this._avatarBytes = new Map();
        const size = Math.max(0, Number(bytes) || 0);
        this._avatarBytes.set(pubkey, size);
        this._avatarCacheBytes = (this._avatarCacheBytes || 0) + size;
        cache.set(pubkey, objectUrl);
        this._evictAvatarBlobIfFull(pubkey);
        return true;
    },

    _avatarFitsCache(bytes) {
        return Math.max(0, Number(bytes) || 0) <= 4 * 1024 * 1024;
    },

    _noteAvatarTooBig(pubkey, url) {
        if (!this._avatarTooBig) this._avatarTooBig = new Map();
        const big = this._avatarTooBig;
        big.delete(pubkey);
        big.set(pubkey, url);
        if (big.size > 4000) big.delete(big.keys().next().value);
    },

    _avatarCacheDrop(pubkey) {
        const cache = this.avatarBlobCache;
        if (!cache) return;
        const url = cache.get(pubkey);
        cache.delete(pubkey);
        if (this._avatarBytes && this._avatarBytes.has(pubkey)) {
            this._avatarCacheBytes = Math.max(0, (this._avatarCacheBytes || 0) - this._avatarBytes.get(pubkey));
            this._avatarBytes.delete(pubkey);
        }
        if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
    },

    _evictAvatarBlobIfFull(keep) {
        const BUDGET_BYTES = 32 * 1024 * 1024;
        const MAX_ENTRIES = 5000;
        const cache = this.avatarBlobCache;
        const over = () => (this._avatarCacheBytes || 0) > BUDGET_BYTES || cache.size > MAX_ENTRIES;
        if (!over()) return;
        for (const k of cache.keys()) {
            if (!over()) break;
            if (k === this.pubkey || k === keep) continue;
            this._avatarCacheDrop(k);
        }
    },

    _avatarRetryMs(failures) {
        const n = Math.max(1, Number(failures) || 1);
        return Math.min(10 * 60 * 1000 * Math.pow(3, n - 1), 6 * 60 * 60 * 1000);
    },

    _noteAvatarFailure(pubkey, url, prev) {
        const failed = this._avatarFetchFailed;
        const n = prev && prev.url === url ? (prev.n || 1) + 1 : 1;
        failed.delete(pubkey);
        failed.set(pubkey, { url, at: Date.now(), n });
        if (failed.size > 4000) failed.delete(failed.keys().next().value);
    },

    cacheAvatarImage(pubkey, url) {
        if (this.isVerifiedBot(pubkey)) return Promise.resolve();
        if (this._giNoMedia && this._giNoMedia.has(pubkey)) return Promise.resolve();
        if (this.avatarBlobCache.has(pubkey)) return Promise.resolve();
        if (this._mediaIsAvif(url)) return Promise.resolve();
        if (this._avatarTooBig && this._avatarTooBig.get(pubkey) === url) return Promise.resolve();
        if (this.avatarBlobInflight.has(pubkey)) return this.avatarBlobInflight.get(pubkey);
        if (!this._avatarFetchFailed) this._avatarFetchFailed = new Map();
        const failed = this._avatarFetchFailed.get(pubkey);
        const repeatFailure = !!failed && failed.url === url;
        if (repeatFailure && (Date.now() - failed.at) < this._avatarRetryMs(failed.n)) return Promise.resolve();
        const p = this._fetchProfileMedia(url)
            .then(async (blob) => {
                this._avatarFetchFailed.delete(pubkey);
                if (await this._blobIsAvif(blob)) {
                    this._noteAvifMedia(url);
                    this.updateRenderedAvatars(pubkey, url);
                    return;
                }
                if (!this._avatarFitsCache(blob.size)) {
                    this._noteAvatarTooBig(pubkey, url);
                    this.updateRenderedAvatars(pubkey, url);
                    return;
                }
                if (this._avatarTooBig) this._avatarTooBig.delete(pubkey);
                const objectUrl = URL.createObjectURL(blob);
                this._avatarCachePut(pubkey, objectUrl, blob.size);
                this.updateRenderedAvatars(pubkey, objectUrl);
                if (typeof this.persistAvatarBlob === 'function') {
                    const ts = (this._kind0Ts && this._kind0Ts.get(pubkey)) || null;
                    this.persistAvatarBlob(pubkey, blob, url, ts);
                }
            })
            .catch(() => {
                this._noteAvatarFailure(pubkey, url, failed);
                if (!repeatFailure) this.updateRenderedAvatars(pubkey, url);
            })
            .finally(() => { this.avatarBlobInflight.delete(pubkey); });
        this.avatarBlobInflight.set(pubkey, p);
        return p;
    },

    cacheBannerImage(pubkey, url) {
        if (this.isVerifiedBot(pubkey)) return Promise.resolve();
        if (this._giNoMedia && this._giNoMedia.has(pubkey)) return Promise.resolve();
        if (this.bannerBlobCache.has(pubkey)) return Promise.resolve();
        if (this.bannerBlobInflight.has(pubkey)) return this.bannerBlobInflight.get(pubkey);
        if (this._mediaIsAvif(url)) return Promise.resolve();
        const p = this._fetchProfileMedia(url)
            .then(async (blob) => {
                if (await this._blobIsAvif(blob)) {
                    this._noteAvifMedia(url);
                    if (typeof this.updateRenderedBanner === 'function') this.updateRenderedBanner(pubkey);
                    return;
                }
                const old = this.bannerBlobCache.get(pubkey);
                if (old) URL.revokeObjectURL(old);
                const objectUrl = URL.createObjectURL(blob);
                this.bannerBlobCache.set(pubkey, objectUrl);
                // Go through _applyCtxBanner; setting src alone leaves the <img> hidden if the card opened first.
                if (typeof this.updateRenderedBanner === 'function') {
                    this.updateRenderedBanner(pubkey);
                }
                if (typeof this.persistBannerBlob === 'function') {
                    const ts = (this._kind0Ts && this._kind0Ts.get(pubkey)) || null;
                    this.persistBannerBlob(pubkey, blob, url, ts);
                }
            })
            .catch(() => {
                if (this._mediaProxyDown() && typeof this.updateRenderedBanner === 'function') this.updateRenderedBanner(pubkey);
            })
            .finally(() => { this.bannerBlobInflight.delete(pubkey); });
        this.bannerBlobInflight.set(pubkey, p);
        return p;
    },

    getBannerUrl(pubkey) {
        if (this.isVerifiedBot(pubkey)) return this.verifiedBot.banner;
        const blob = this.bannerBlobCache.get(pubkey);
        if (blob) return blob;
        if (this._giNoMedia && this._giNoMedia.has(pubkey)) return null;
        const face = this._meshFaces && this._meshFace('banner', pubkey);
        if (face) return face.url;
        const banner = this.userBanners.get(pubkey) || null;
        return this._profileMediaUrl(banner);
    },

    getBio(pubkey) {
        return this.userBios.get(pubkey) || '';
    },

    isOwnMediaUrl(url) {
        if (typeof url !== 'string' || !url) return false;
        if (url.startsWith('/')) return !url.startsWith('//');
        if (!/^https?:\/\//i.test(url)) return false;
        try {
            const host = new URL(url).hostname.toLowerCase();
            return host === location.hostname.toLowerCase() || host === 'nymchat.app' || host.endsWith('.nymchat.app');
        } catch (_) {
            return false;
        }
    },

    // Returns a proxied URL for media to hide the user's IP.
    getProxiedMediaUrl(originalUrl) {
        if (this.isOwnMediaUrl(originalUrl)) return originalUrl;
        const base = this._mediaProxyBase();
        if (!base) return originalUrl;
        return `${base}?url=${encodeURIComponent(originalUrl)}`;
    },

    // The emoji flag tells the proxy to apply a long edge-cache TTL.
    getProxiedEmojiUrl(originalUrl) {
        if (this.isOwnMediaUrl(originalUrl)) return originalUrl;
        const base = this._mediaProxyBase();
        if (!base) return originalUrl;
        return `${base}?emoji=1&url=${encodeURIComponent(originalUrl)}`;
    },

    _getBlossomUploadUrl(server) {
        const host = server || BLOSSOM_SERVERS[0];
        const base = this._mediaProxyBase();
        if (base) {
            return `${base}?action=upload&server=${encodeURIComponent(host)}`;
        }
        return `${host.replace(/\/$/, '')}/upload`;
    },

    _getBlossomMirrorUrl(server) {
        const base = this._mediaProxyBase();
        if (base) {
            return `${base}?action=mirror&server=${encodeURIComponent(server)}`;
        }
        return `${server.replace(/\/$/, '')}/mirror`;
    },

    _blossomFetch(url, opts) {
        const base = this._mediaProxyBase();
        if (base && url.startsWith(base)) return this._edgeFetch(url, opts);
        return fetch(url, opts);
    },

    _blossomTypeAllowed(type) {
        const MN = window.NymMediaNotes;
        if (MN && MN.isAvifType(type)) return false;
        return type === 'application/octet-stream' || ['image/', 'video/', 'audio/'].some(p => type.startsWith(p));
    },

    async _signBlossomEvent(hashHex, tType = 'upload') {
        const now = Math.floor(Date.now() / 1000);
        const event = {
            kind: 24242,
            created_at: now,
            tags: [
                ['t', tType],
                ['x', hashHex],
                ['expiration', String(now + 600)]
            ],
            content: tType === 'mirror' ? 'Mirror blob' : 'Uploading blob with SHA-256 hash'
        };
        const NT = window.NostrTools;
        const signed = NT.finalizeEvent(event, NT.generateSecretKey());
        return btoa(JSON.stringify(signed));
    },

    _blossomType(file) {
        return String((file && file.type) || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    },

    async _putToBlossom(file, hashHex, server, signal) {
        const type = this._blossomType(file);
        if (!this._blossomTypeAllowed(type)) {
            const err = new Error('Content type not allowed: ' + type);
            err.status = 415;
            throw err;
        }
        const auth = await this._signBlossomEvent(hashHex, 'upload');
        const resp = await this._blossomFetch(this._getBlossomUploadUrl(server), {
            method: 'PUT',
            headers: {
                'Authorization': `Nostr ${auth}`,
                'Content-Type': type
            },
            body: file,
            signal
        });
        if (!resp.ok) {
            const MN = window.NymMediaNotes;
            const reason = (resp.headers && resp.headers.get('X-Reason')) || '';
            let body = '';
            try { body = await resp.text(); } catch (_) { }
            const err = new Error(MN ? MN.blossomFailureText(resp.status, reason, body) : `HTTP ${resp.status}`);
            err.status = resp.status;
            throw err;
        }
        const data = await resp.json();
        if (!data.url) throw new Error('No URL in response');
        return data.url;
    },

    async _uploadWithFallback(file, hashHex, signal) {
        const MN = window.NymMediaNotes;
        if (MN && file) {
            let head = new Uint8Array(0);
            try { if (typeof file.slice === 'function') head = new Uint8Array(await file.slice(0, 64).arrayBuffer()); } catch (_) { }
            if (MN.isAvifImage({ url: file.name || '', type: file.type || '', head })) {
                const err = new Error('Content type not allowed: image/avif');
                err.status = 415;
                throw err;
            }
        }
        const failures = [];
        if (!this._blossomRejects) this._blossomRejects = new Set();
        const type = this._blossomType(file);
        const candidates = BLOSSOM_SERVERS.filter(s => !this._blossomRejects.has(s + ' ' + type));
        const limitMs = this._uploadHostTimeoutMs || Math.max(UPLOAD_HOST_TIMEOUT_MS, Math.ceil((file && file.size || 0) / UPLOAD_MIN_BYTES_PER_MS));
        const outerReason = () => (signal && signal.reason && signal.reason.name === 'AbortError' ? signal.reason : new DOMException('Aborted', 'AbortError'));
        for (const server of (candidates.length ? candidates : BLOSSOM_SERVERS)) {
            if (signal && signal.aborted) throw outerReason();
            const ctl = new AbortController();
            const onAbort = () => ctl.abort(outerReason());
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            let timedOut = false;
            const timer = setTimeout(() => { timedOut = true; ctl.abort(new DOMException('timeout', 'TimeoutError')); }, limitMs);
            try {
                const url = await this._putToBlossom(file, hashHex, server, ctl.signal);
                return { url, server };
            } catch (e) {
                if (signal && signal.aborted) throw outerReason();
                if (timedOut) {
                    const secs = Math.round(limitMs / 1000);
                    const why = typeof this.uiText === 'function' ? this.uiText('timed out after {s} s') : 'timed out after {s} s';
                    console.warn('[upload] ' + server + ' timed out after ' + secs + ' s');
                    failures.push(server.replace(/^https?:\/\//, '') + ' (' + type + '): ' + why.split('{s}').join(String(secs)));
                    continue;
                }
                if (e && e.name === 'AbortError') throw e;
                const text = (e && e.message) || 'failed';
                const rejects = MN ? MN.blossomRejectsType(e && e.status, text) : (e && e.status === 415);
                if (rejects) this._blossomRejects.add(server + ' ' + type);
                failures.push(server.replace(/^https?:\/\//, '') + ' (' + type + '): ' + text);
            } finally {
                clearTimeout(timer);
                if (signal) signal.removeEventListener('abort', onAbort);
            }
        }
        const err = new Error(failures.length ? failures.join('; ') : 'All Blossom servers failed');
        err.failures = failures;
        throw err;
    },

    _cleanMedia(file) {
        return window.NymMediaStrip ? window.NymMediaStrip.cleanFile(file) : file;
    },

    async _uploadFileWithProgress(file, labelText, opts = {}) {
        const usingGlobalBar = !opts.container;
        const container = opts.container || document.getElementById('uploadProgress');
        const fill = opts.fill || document.getElementById('progressFill');
        const labelEl = opts.labelEl || document.getElementById('uploadProgressLabel');
        const abort = new AbortController();
        if (usingGlobalBar) this._uploadAbort = abort;
        try {
            if (container) container.classList.add('active');
            if (labelEl) labelEl.textContent = labelText || 'Uploading…';
            if (fill) fill.style.width = '15%';
            file = await this._cleanMedia(file);
            const arrayBuffer = await file.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
            if (fill) fill.style.width = '55%';
            const { url, server } = await this._uploadWithFallback(file, hashHex, abort.signal);
            if (fill) fill.style.width = '100%';
            if (opts.registerFallbacks) this._registerMediaFallbacks(url, hashHex, server);
            else this._mirrorBlobBackground(hashHex, url, server).catch(() => { });
            return { url, server, hashHex };
        } finally {
            if (this._uploadAbort === abort) this._uploadAbort = null;
            setTimeout(() => { if (container) container.classList.remove('active'); }, 500);
        }
    },

    imetaTagsForContent(content) {
        if (!content) return [];
        const MN = window.NymMediaNotes;
        const noteTags = MN ? MN.imetaTagsForContent(content, (u) => (this.mediaFallbacks && this.mediaFallbacks.get(u)) || []) : [];
        if (noteTags.length) content = MN.stripMediaNotes(content);
        if (!this.mediaFallbacks || !this.mediaFallbacks.size) return noteTags;
        const tags = noteTags.slice();
        const re = /(https?:\/\/[^\s]+\.(?:jpg|jpeg|png|gif|webp|mp4|webm|ogg|mov|m4a|mp3|aac|opus|wav|oga|flac)(?:\?[^\s]*)?)/gi;
        const seen = new Set();
        let m;
        while ((m = re.exec(content)) !== null) {
            const url = m[1];
            if (seen.has(url)) continue;
            seen.add(url);
            const mirrors = this.mediaFallbacks.get(url);
            if (mirrors && mirrors.length) {
                const tag = ['imeta', `url ${url}`];
                mirrors.forEach(mu => tag.push(`fallback ${mu}`));
                tags.push(tag);
            }
        }
        return tags;
    },

    ingestImetaTags(tags) {
        if (!tags || !tags.length) return;
        if (!this.mediaFallbacks) this.mediaFallbacks = new Map();
        for (const tag of tags) {
            if (!Array.isArray(tag) || tag[0] !== 'imeta') continue;
            let primary = null;
            const fallbacks = [];
            for (let i = 1; i < tag.length; i++) {
                const part = tag[i];
                if (typeof part !== 'string') continue;
                if (part.startsWith('url ')) primary = part.slice(4).trim().split('#nym:')[0];
                else if (part.startsWith('fallback ')) fallbacks.push(part.slice(9).trim());
            }
            if (primary && fallbacks.length) {
                const existing = this.mediaFallbacks.get(primary) || [];
                const merged = Array.from(new Set([...existing, ...fallbacks]));
                this.mediaFallbacks.set(primary, merged);
                if (typeof this._invalidateFormatCtx === 'function') this._invalidateFormatCtx();
            }
        }
    },

    _predictMirrorUrl(server, hashHex, primaryUrl) {
        const base = server.replace(/\/$/, '');
        const m = primaryUrl.match(/\.([a-z0-9]{2,5})(?:\?|$)/i);
        const ext = m ? `.${m[1].toLowerCase()}` : '';
        return `${base}/${hashHex}${ext}`;
    },

    async _mirrorBlobBackground(hashHex, primaryUrl, excludeServer) {
        const remaining = BLOSSOM_SERVERS.filter(s => s !== excludeServer);
        if (!remaining.length) return [];
        const auth = await this._signBlossomEvent(hashHex, 'upload');
        const mirrors = [];
        await Promise.all(remaining.map(async (server) => {
            try {
                const resp = await this._blossomFetch(this._getBlossomMirrorUrl(server), {
                    method: 'PUT',
                    headers: {
                        'Authorization': `Nostr ${auth}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ url: primaryUrl })
                });
                if (!resp.ok) return;
                const data = await resp.json().catch(() => null);
                const url = (data && data.url) ? data.url : this._predictMirrorUrl(server, hashHex, primaryUrl);
                mirrors.push(url);
            } catch (_) { }
        }));
        return mirrors;
    },

    // Fetch missing kind 0 profiles for list UIs so default nyms/avatars get replaced.
    ensureListProfiles(rootEl, pubkeys, onResolved) {
        const list = Array.isArray(pubkeys) ? pubkeys : Array.from(pubkeys || []);
        const wanted = new Set();
        const missing = [];
        for (const pk of list) {
            if (!pk || pk === this.pubkey || wanted.has(pk)) continue;
            wanted.add(pk);
            if (this.hasResolvedNym(pk) && this.userAvatars && this.userAvatars.has(pk)) continue;
            missing.push(pk);
        }
        if (!missing.length) return;
        if (typeof this.fetchProfileDirect !== 'function') {
            for (const pk of missing) { try { this.queueProfileFetch(pk); } catch (_) { } }
            return;
        }
        const look = (pk) => {
            const u = this.users.get(pk);
            return (u ? 'u' + (u.nym || '') : '-') + '|' + ((this.userAvatars && this.userAvatars.get(pk)) || '');
        };
        const before = new Map(missing.map(pk => [pk, look(pk)]));
        Promise.all(missing.map(pk => this.fetchProfileDirect(pk).catch(() => { }))).then(() => {
            const changed = missing.filter(pk => look(pk) !== before.get(pk));
            if (!changed.length) return;
            if (typeof onResolved === 'function') { try { onResolved(changed); } catch (_) { } return; }
            if (!rootEl || !rootEl.isConnected) return;
            const wantedLower = new Set(Array.from(wanted).map(pk => pk.toLowerCase()));
            rootEl.querySelectorAll('[data-pubkey]').forEach(row => {
                const pk = (row.dataset.pubkey || '').toLowerCase();
                if (pk && wantedLower.has(pk)) this._refreshListRowNym(row, pk);
            });
        });
    },

    _refreshListRowNym(row, pubkey) {
        const user = this.users.get(pubkey);
        const baseNym = this.parseNymFromDisplay(user ? user.nym : this.getNymFromPubkey(pubkey));
        // Never clobber an authoritative nym the row already shows.
        if (baseNym === 'nym') return;
        const suffix = this.getPubkeySuffix(pubkey);
        const nameHtml = `${window.NymSuffix.sqHtml(baseNym, suffix)}`;
        const reactorEl = row.querySelector('.reactors-modal-nym');
        if (reactorEl) { reactorEl.innerHTML = nameHtml; return; }
        const ctxEl = row.querySelector('.group-ctx-member-name');
        if (ctxEl) { ctxEl.innerHTML = typeof this._groupCtxNameHtml === 'function' ? this._groupCtxNameHtml(pubkey) : nameHtml; return; }
        const infoEl = row.querySelector('.group-info-nym');
        if (infoEl) {
            const flair = (typeof this.getFlairForUser === 'function' && this.getFlairForUser(pubkey)) || '';
            infoEl.innerHTML = `${nameHtml}${flair}`;
        }
    },

    hasResolvedNym(pubkey) {
        const user = this.users.get(pubkey);
        if (!user || !user.nym) return false;
        const base = this.parseNymFromDisplay(user.nym);
        return (!!base && base.toLowerCase() !== 'nym') || this._kind0Seen(pubkey);
    },

    resolveDisplayNym(pubkey, storedAuthor) {
        const user = pubkey && this.users.get(pubkey);
        if (user && user.nym) {
            const known = this.parseNymFromDisplay(user.nym);
            if (known && (known.toLowerCase() !== 'nym' || this._isChosenNym(pubkey))) return known;
        }
        const convo = pubkey && this.pmConversations && this.pmConversations.get(pubkey);
        if (convo && convo.nym) {
            const known = this.parseNymFromDisplay(convo.nym);
            if (known && known.toLowerCase() !== 'nym') return known;
        }
        const stored = this.parseNymFromDisplay(storedAuthor);
        return stored || 'nym';
    },

    _nameInFuture(ts) {
        return (ts || 0) > Math.floor(Date.now() / 1000) + 600;
    },

    _isPlaceholderNym(nym) {
        const base = this.parseNymFromDisplay(nym == null ? '' : String(nym)).trim();
        return !base || base.toLowerCase() === 'nym';
    },

    _hasKind0(pubkey) {
        return !!(this._kind0Ts && this._kind0Ts.has(pubkey));
    },

    _kind0Seen(pubkey) {
        return !!(this._kind0Names && this._kind0Names.has(pubkey));
    },

    _kind0Named(pubkey) {
        return this._kind0Seen(pubkey) && !!this._kind0Names.get(pubkey);
    },

    _kind0GuardsName(pubkey) {
        return this._hasKind0(pubkey) && (!this._kind0Seen(pubkey) || !this._isPlaceholderNym(this._kind0Names.get(pubkey)));
    },

    _noteKind0Seen(pubkey, name) {
        if (!this._kind0Names) this._kind0Names = new Map();
        this._kind0Names.set(pubkey, name || '');
    },

    _isChosenNym(pubkey) {
        const user = this.users && this.users.get(pubkey);
        return !!user && this._isPlaceholderNym(user.nym) && !!(this._nameSources && this._nameSources.has(pubkey));
    },

    _kind0Name(profile) {
        if (!profile) return '';
        return [profile.name, profile.username, profile.display_name]
            .find(v => typeof v === 'string' && window.NymSuffix.normalize(v).length > 0) || '';
    },

    _nameSourceWins(pubkey, src, ts, nym) {
        if (this._nameInFuture(ts)) return false;
        const placeholder = nym !== undefined && this._isPlaceholderNym(nym);
        if (src !== 'kind0' && placeholder && this._kind0GuardsName(pubkey)) {
            if ((ts || 0) > ((this._kind0Ts && this._kind0Ts.get(pubkey)) || 0) && typeof this._refetchKind0 === 'function') this._refetchKind0(pubkey);
            return false;
        }
        const rec = this._nameSources && this._nameSources.get(pubkey);
        if (!rec) return true;
        if (src === 'kind0' && rec.ph && !placeholder) return true;
        return (ts || 0) > rec.ts;
    },

    _noteNameSource(pubkey, src, ts, nym) {
        if (this._nameInFuture(ts)) return;
        if (!this._nameSources) this._nameSources = new Map();
        const ph = src !== 'kind0' && nym !== undefined && this._isPlaceholderNym(nym);
        this._nameSources.set(pubkey, { src, ts: ts || 0, ph });
    },

    _nameAtFor(pubkey, nym) {
        const rec = this._nameSources && this._nameSources.get(pubkey);
        if (!rec) return undefined;
        const base = this.parseNymFromDisplay(nym);
        if (!base || (this._isPlaceholderNym(base) && !rec.ph)) return undefined;
        return rec.ts;
    },

    _propagateNymChange(pubkey, nym, prevBase) {
        const nextBase = this.parseNymFromDisplay(nym);
        if (!nextBase || nextBase === prevBase || (this._isPlaceholderNym(nextBase) && !this._isChosenNym(pubkey))) return;
        this.updateStoredNymsForPubkey(pubkey, nextBase);
        if (typeof this.updatePMNicknameFromProfile === 'function') {
            this.updatePMNicknameFromProfile(pubkey, nextBase);
        }
        if (pubkey === this.pubkey) {
            if (this._isPlaceholderNym(this.nym)) this.nym = nextBase;
            if (typeof this._paintOwnNym === 'function') this._paintOwnNym();
        } else if (typeof this.updateGroupMembershipDisplay === 'function') {
            this.updateGroupMembershipDisplay(pubkey);
        }
        if (typeof this.updateRenderedProfileCard === 'function') this.updateRenderedProfileCard(pubkey);
    },

    _notePresenceName(pubkey, nym, ts) {
        const user = this.users.get(pubkey);
        if (!user || !nym || !this._nameSourceWins(pubkey, 'presence', ts, nym)) return;
        const prevBase = this.parseNymFromDisplay(user.nym);
        user.nym = nym;
        this._noteNameSource(pubkey, 'presence', ts, nym);
        this._propagateNymChange(pubkey, nym, prevBase);
        this.updateUserList();
    },

    _noteTaggedName(pubkey, raw, ts) {
        return this._noteLearnedName(pubkey, this.receivedNym(raw, pubkey), ts, 'message');
    },

    _noteMeshName(pubkey, raw, ts) {
        const S = window.NymSuffix;
        if (!S || typeof S.receiveMesh !== 'function' || !/^[0-9a-f]{64}$/.test(String(pubkey || ''))) return false;
        return this._noteLearnedName(pubkey, S.receiveMesh(raw, pubkey, this._nymOwners()), ts, 'mesh');
    },

    _noteLearnedName(pubkey, nym, ts, src) {
        if (!pubkey || !nym || pubkey === this.pubkey) return false;
        if (this._isPlaceholderNym(nym) && this._kind0GuardsName(pubkey)) return false;
        if (!this._nameSourceWins(pubkey, src, ts, nym)) return false;
        const user = this.users.get(pubkey);
        if (user) {
            const prevBase = this.parseNymFromDisplay(user.nym);
            user.nym = nym;
            this._noteNameSource(pubkey, src, ts, nym);
            this._propagateNymChange(pubkey, nym, prevBase);
            return true;
        }
        this.users.set(pubkey, { nym, pubkey, lastSeen: 0, status: 'offline', channels: new Set() });
        this._noteNameSource(pubkey, src, ts, nym);
        this._propagateFirstName(pubkey, nym);
        return true;
    },

    _chanNameEpoch() {
        const del = this.deletedEventIds && typeof this.deletedEventIds.size === 'number' ? this.deletedEventIds.size : 0;
        return ((this._cfVersion || 0) - (this._cfHoldBumps || 0)) + ':' + del;
    },

    _storedChannelNames(pubkeys) {
        const out = new Map();
        if (!this.messages || typeof this.messages.values !== 'function') return out;
        const epoch = this._chanNameEpoch();
        if (!this._chanNameScan) this._chanNameScan = new Map();
        const want = new Set();
        for (const pk of pubkeys || []) {
            if (!pk || pk === this.pubkey || out.has(pk) || want.has(pk)) continue;
            const cached = this._chanNameScan.get(pk);
            if (cached && cached.v === epoch) out.set(pk, cached.hit);
            else want.add(pk);
        }
        if (!want.size) return out;
        const F = window.NymContentFilter;
        const ctx = F && typeof this._cfCtx === 'function' && typeof this._cfView === 'function' ? Object.create(this._cfCtx()) : null;
        if (ctx) ctx.gated = (m) => m._spamGated === true;
        const hidden = ctx ? (m) => F.hidden(ctx, this._cfView(m), m) : (m) => !!(this.blockedUsers && this.blockedUsers.has(m.pubkey));
        const newest = new Map();
        for (const list of this.messages.values()) {
            if (!Array.isArray(list)) continue;
            const done = new Set();
            for (let i = list.length - 1; i >= 0 && done.size < want.size; i--) {
                const m = list[i];
                if (!m || !want.has(m.pubkey) || done.has(m.pubkey) || m.isOwn || m.isPM || m.isGroup || m.isMesh) continue;
                if (hidden(m)) continue;
                done.add(m.pubkey);
                const at = Math.floor(m._originalCreatedAt || m.created_at || 0);
                const top = newest.get(m.pubkey);
                if (!top || at > top.at) newest.set(m.pubkey, { author: m.author, at });
            }
        }
        for (const pk of want) {
            const top = newest.get(pk);
            const nym = top && typeof top.author === 'string' ? this.receivedNym(this.parseNymFromDisplay(top.author), pk) : '';
            const hit = nym && !this._isPlaceholderNym(nym) ? { nym, at: top.at } : null;
            this._chanNameScan.set(pk, { v: epoch, hit });
            out.set(pk, hit);
        }
        const cap = Math.max(2000, want.size);
        while (this._chanNameScan.size > cap) this._chanNameScan.delete(this._chanNameScan.keys().next().value);
        return out;
    },

    _storedChannelName(pubkey) {
        if (!pubkey || pubkey === this.pubkey) return null;
        return this._storedChannelNames([pubkey]).get(pubkey) || null;
    },

    _nameFromChannels(pubkey) {
        if (!pubkey || pubkey === this.pubkey) return false;
        const user = this.users && this.users.get(pubkey);
        if (user && !this._isPlaceholderNym(user.nym)) return false;
        const hit = this._storedChannelName(pubkey);
        return !!hit && this._noteTaggedName(pubkey, hit.nym, hit.at);
    },

    _propagateFirstName(pubkey, nym) {
        if (this._isPlaceholderNym(nym) && !this._isChosenNym(pubkey)) return;
        if (this.pmConversations && this.pmConversations.has(pubkey)) {
            this._propagateNymChange(pubkey, nym, null);
        } else if (typeof this.updateGroupMembershipDisplay === 'function') {
            this.updateGroupMembershipDisplay(pubkey);
        }
    },

    updateStoredNymsForPubkey(pubkey, baseNym) {
        if (!pubkey || !baseNym) return;
        const clean = this.parseNymFromDisplay(baseNym);
        if (!clean || (clean.toLowerCase() === 'nym' && !this._isChosenNym(pubkey))) return;
        const display = `${clean}#${this.getPubkeySuffix(pubkey)}`;
        const judge = typeof this.isContentHidden === 'function' && pubkey !== this.pubkey;
        const deltas = new Map();
        let flipped = false;
        const at = this._nameAtFor(pubkey, display);
        const sweep = (store, persist, channels) => {
            if (!store || typeof store.forEach !== 'function') return;
            store.forEach((list, key) => {
                if (!Array.isArray(list)) return;
                const lastRead = (channels && this.channelLastRead && this.channelLastRead.get(key)) || 0;
                let touched = false;
                let stamped = false;
                for (const m of list) {
                    if (!m || m.pubkey !== pubkey) continue;
                    if (!channels && m.nameAt !== at && (m.author === display || m.nameAt !== undefined || at !== undefined)) {
                        m.nameAt = at;
                        stamped = true;
                    }
                    if (m.author === display) continue;
                    const was = judge ? this.isContentHidden(m) : false;
                    m.author = display;
                    touched = true;
                    if (typeof this._unreadStale === 'function') this._unreadStale();
                    if (!judge) continue;
                    const now = this.isContentHidden(m);
                    if (now === was) continue;
                    flipped = true;
                    if (!channels || m.isOwn || m.slowHeld || m._spamGated || (m.created_at || 0) <= lastRead) continue;
                    deltas.set(key, (deltas.get(key) || 0) + (now ? -1 : 1));
                }
                if (!touched && !stamped) return;
                if (touched && this.channelDOMCache) this.channelDOMCache.delete(key);
                if (typeof persist === 'function') {
                    try { persist.call(this, key); } catch (_) { }
                }
            });
        };
        sweep(this.messages, this.persistChannelMessages, true);
        sweep(this.pmMessages, this.persistPMMessages, false);
        const safePk = this._safePubkey(pubkey);
        if (safePk) {
            document.querySelectorAll(`.message[data-pubkey="${safePk}"]`).forEach(el => {
                el.dataset.author = display;
            });
        }
        if (!flipped) return;
        for (const [key, delta] of deltas) {
            if (!key.startsWith('#') || !this.unreadCounts) continue;
            const next = Math.max(0, (this.unreadCounts.get(key) || 0) + delta);
            if (typeof this._setUnreadCount === 'function') this._setUnreadCount(key, next);
            else this.unreadCounts.set(key, next);
            if (typeof this._renderUnreadBadge === 'function') this._renderUnreadBadge(key, next);
        }
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged({ force: true });
        if (typeof this._refreshRenderedVisibility === 'function') this._refreshRenderedVisibility(pubkey);
    },

    updateRenderedAvatars(pubkey, avatarUrl) {
        const safePk = this._safePubkey(pubkey);
        if (!safePk) return;
        if (this._giNoMedia && this._giNoMedia.has(pubkey)) return;
        if (this.isVerifiedBot(pubkey)) avatarUrl = this.verifiedBot.picture;
        else avatarUrl = this._profileMediaUrl(avatarUrl) || this.generateAvatarSvg(pubkey);
        if (!this._avatarUpdateQueue) this._avatarUpdateQueue = new Map();
        this._avatarUpdateQueue.set(safePk, { url: avatarUrl, pubkey });
        if (this._avatarUpdateRaf) return;
        this._avatarUpdateRaf = true;
        this._frameOrTimer(() => this._flushAvatarUpdates());
    },

    _flushAvatarUpdates() {
        this._avatarUpdateRaf = null;
        const queue = this._avatarUpdateQueue || new Map();
        const rings = this._ringPatchQueue || new Set();
        if (queue.size === 0 && rings.size === 0) return;
        this._avatarUpdateQueue = new Map();
        this._ringPatchQueue = new Set();
        const fallbackCache = new Map();
        const fallbackFor = (pk) => {
            let f = fallbackCache.get(pk);
            if (f === undefined) { f = this.generateAvatarSvg(pk); fallbackCache.set(pk, f); }
            return f;
        };
        const ringCache = new Map();
        const ringFor = (pk) => {
            let r = ringCache.get(pk);
            if (r === undefined) { r = typeof this._ringPeek === 'function' ? this._ringPeek(pk) : ''; ringCache.set(pk, r); }
            return r;
        };
        const ringSurfaces = this._RING_SURFACES;
        if (rings.size && typeof this._refreshGroupCtxFlair === 'function') this._refreshGroupCtxFlair(rings);
        document.querySelectorAll('img[data-avatar-pubkey]').forEach(img => {
            const pk = img.getAttribute('data-avatar-pubkey');
            if (rings.has(pk) && ringSurfaces && img.getAttribute('data-ring') !== 'off' && img.matches(ringSurfaces)) this._setRingClass(img, ringFor(pk));
            const entry = queue.get(pk);
            if (!entry) return;
            // Skip rows already showing this URL to avoid canceling an in-flight load (spurious error swap).
            if (img.getAttribute('src') === entry.url) return;
            const fallback = fallbackFor(pk);
            img.onerror = function () { this.onerror = null; this.src = fallback; };
            img.src = entry.url;
        });
        const ctxImg = document.getElementById('ctxAvatarImg');
        const ctxPk = this.contextMenuData ? this._safePubkey(this.contextMenuData.pubkey) : null;
        if (ctxImg && ctxPk && rings.has(ctxPk) && !this.contextMenuData.masked) this._setRingClass(ctxImg, ringFor(ctxPk));
        if (ctxImg && ctxPk && queue.has(ctxPk)) {
            const entry = queue.get(ctxPk);
            if (ctxImg.getAttribute('src') !== entry.url) {
                const fallback = fallbackFor(ctxPk);
                ctxImg.onerror = function () { this.onerror = null; this.src = fallback; };
                ctxImg.src = entry.url;
            }
        }
    },

    async _profileImageFile(file) {
        const MN = window.NymMediaNotes;
        if (!MN || !MN.profileImageType || !file || typeof file.slice !== 'function') return file;
        let head = new Uint8Array(0);
        try { head = new Uint8Array(await file.slice(0, 16).arrayBuffer()); } catch (_) { }
        const type = MN.profileImageType(head, file.name, file.type);
        if (type === file.type) return file;
        return new File([file], file.name || 'image', { type });
    },

    async uploadAvatar(file, opts) {
        try {
            file = await this._cleanMedia(await this._profileImageFile(file));
            const arrayBuffer = await file.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

            const { url, server } = await this._uploadWithFallback(file, hashHex);

            this._avatarCacheDrop(this.pubkey);

            this.userAvatars.set(this.pubkey, url);
            this.cacheAvatarImage(this.pubkey, url);
            this._lsSave('nym_avatar_url', url);
            this.updateSidebarAvatar();
            this.updateRenderedAvatars(this.pubkey, url);
            if (!this._profileEditHeld(opts)) {
                await this.saveToNostrProfile();
                this.publishAvatarUpdate(url);
            }

            this._mirrorBlobBackground(hashHex, url, server).catch(() => { });
            return url;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to upload avatar: {error}', { error: error.message }));
            return null;
        }
    },

    removeAvatar(opts) {
        this._avatarCacheDrop(this.pubkey);
        this.userAvatars.delete(this.pubkey);
        if (typeof this.deleteCachedAvatar === 'function') this.deleteCachedAvatar(this.pubkey);
        localStorage.removeItem('nym_avatar_url');
        this.updateSidebarAvatar();
        this.updateRenderedAvatars(this.pubkey, this.getAvatarUrl(this.pubkey));
        if (this._profileEditHeld(opts)) return;
        this.saveToNostrProfile();
        this.publishAvatarUpdate('');
    },

    _profileEditHeld(opts) {
        return !!(opts && typeof opts.hold === 'function' && opts.hold());
    },

    async uploadBanner(file, opts) {
        try {
            file = await this._cleanMedia(await this._profileImageFile(file));
            const arrayBuffer = await file.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

            const { url, server } = await this._uploadWithFallback(file, hashHex);

            const oldBlob = this.bannerBlobCache.get(this.pubkey);
            if (oldBlob) URL.revokeObjectURL(oldBlob);
            this.bannerBlobCache.delete(this.pubkey);
            this.userBanners.set(this.pubkey, url);
            this.cacheBannerImage(this.pubkey, url);
            this._lsSave('nym_banner_url', url);
            if (!this._profileEditHeld(opts)) await this.saveToNostrProfile();

            this._mirrorBlobBackground(hashHex, url, server).catch(() => { });
            return url;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to upload banner: {error}', { error: error.message }));
            return null;
        }
    },

    removeBanner(opts) {
        const oldBlob = this.bannerBlobCache.get(this.pubkey);
        if (oldBlob) { URL.revokeObjectURL(oldBlob); this.bannerBlobCache.delete(this.pubkey); }
        this.userBanners.delete(this.pubkey);
        localStorage.removeItem('nym_banner_url');
        if (this._profileEditHeld(opts)) return;
        this.saveToNostrProfile();
    },

    async uploadWallpaper(file) {
        const minWidth = 1920;
        const minHeight = 1080;

        const MN = window.NymMediaNotes;
        if (MN && file) {
            let head = new Uint8Array(0);
            try { if (typeof file.slice === 'function') head = new Uint8Array(await file.slice(0, 64).arrayBuffer()); } catch (_) { }
            if (MN.isAvifImage({ url: file.name || '', type: file.type || '', head })) {
                this.displaySystemMessage(this.uiText('Failed to upload wallpaper: {error}', { error: 'Content type not allowed: image/avif' }));
                return null;
            }
        }

        const validSize = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(img.src);
                resolve(img.width >= minWidth && img.height >= minHeight);
            };
            img.onerror = () => {
                URL.revokeObjectURL(img.src);
                resolve(false);
            };
            img.src = URL.createObjectURL(file);
        });

        if (!validSize) {
            this.displaySystemMessage(this.uiText(`Wallpaper image must be at least {minWidth}x{minHeight} pixels.`, { minWidth, minHeight }));
            return null;
        }

        try {
            file = await this._cleanMedia(file);
            const arrayBuffer = await file.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

            const { url, server } = await this._uploadWithFallback(file, hashHex);
            await this._persistWallpaperBlob(file, url);
            this._setWallpaperBlobUrl(file);
            this._wallpaperCachedUrl = url;
            this._mirrorBlobBackground(hashHex, url, server).catch(() => { });
            return url;
        } catch (error) {
            this.displaySystemMessage(this.uiText('Failed to upload wallpaper: {error}', { error: error.message }));
            return null;
        }
    },

    applyWallpaper(type, customUrl) {
        const layer = document.getElementById('wallpaperLayer');
        if (!layer) return;

        const presets = ['geometric', 'circuit', 'dots', 'waves', 'topography', 'hexagons', 'diamonds'];

        let targetClass = '';
        let targetImage = '';
        if (presets.includes(type)) {
            targetClass = `wallpaper-pattern-${type}`;
        } else if (type === 'custom' && (this.wallpaperBlobUrl || (customUrl && !this._mediaIsAvif(customUrl)))) {
            targetClass = 'has-custom-wallpaper';
            const isLight = document.body.classList.contains('light-mode');
            const overlay = isLight
                ? 'rgba(245, 245, 242, 0.85)'
                : 'rgba(10, 10, 15, 0.82)';
            const src = this.wallpaperBlobUrl || customUrl;
            targetImage = `linear-gradient(${overlay}, ${overlay}), url('${src}')`;
        }

        const currentClass = [...layer.classList].find(c => c.startsWith('wallpaper-pattern-') || c === 'has-custom-wallpaper') || '';
        if (currentClass === targetClass && layer.style.backgroundImage === targetImage) return;

        presets.forEach(p => layer.classList.remove(`wallpaper-pattern-${p}`));
        layer.classList.remove('has-custom-wallpaper');
        layer.style.backgroundImage = targetImage;
        if (targetClass) layer.classList.add(targetClass);
    },

    saveWallpaper(type, customUrl) {
        this._lsSave('nym_wallpaper_type', type);
        if (type === 'custom' && customUrl) {
            this._lsSave('nym_wallpaper_custom_url', customUrl);
        } else {
            localStorage.removeItem('nym_wallpaper_custom_url');
            this._clearWallpaperCache();
        }
    },

    loadWallpaper() {
        const type = localStorage.getItem('nym_wallpaper_type') || 'geometric';
        const customUrl = localStorage.getItem('nym_wallpaper_custom_url') || '';
        const custom = type === 'custom' && !!customUrl;
        if (!custom || (this.wallpaperBlobUrl && this._wallpaperCachedUrl === customUrl)) {
            this.applyWallpaper(type, customUrl);
        }
        if (custom) {
            this._ensureWallpaperCached(customUrl);
        }
        return { type, customUrl };
    },

    async _persistWallpaperBlob(blob, url) {
        try {
            await this._cachePut('meta', { key: 'customWallpaper', blob, url });
        } catch (_) { }
    },

    _setWallpaperBlobUrl(blob) {
        if (this.wallpaperBlobUrl) URL.revokeObjectURL(this.wallpaperBlobUrl);
        this.wallpaperBlobUrl = URL.createObjectURL(blob);
    },

    _clearWallpaperCache() {
        try { this._cacheDelete('meta', 'customWallpaper'); } catch (_) { }
        if (this.wallpaperBlobUrl) {
            URL.revokeObjectURL(this.wallpaperBlobUrl);
            this.wallpaperBlobUrl = null;
        }
        this._wallpaperCachedUrl = null;
    },

    async _ensureWallpaperCached(customUrl) {
        if (this.wallpaperBlobUrl && this._wallpaperCachedUrl === customUrl) return;
        if (this._wallpaperCacheLoading === customUrl) return;
        this._wallpaperCacheLoading = customUrl;
        try {
            const entry = await this._cacheGetOne('meta', 'customWallpaper');
            if (entry && entry.blob && entry.url === customUrl) {
                if (await this._blobIsAvif(entry.blob)) {
                    this._noteAvifMedia(customUrl);
                    this._clearWallpaperCache();
                    return;
                }
                if (this._wallpaperCachedUrl !== customUrl) {
                    this._setWallpaperBlobUrl(entry.blob);
                }
            } else {
                if (this._mediaIsAvif(customUrl)) return;
                const res = await fetch(customUrl);
                if (!res.ok) return;
                const blob = await res.blob();
                if (await this._blobIsAvif(blob)) {
                    this._noteAvifMedia(customUrl);
                    if ((localStorage.getItem('nym_wallpaper_type') || '') === 'custom') this.applyWallpaper('custom', customUrl);
                    return;
                }
                await this._persistWallpaperBlob(blob, customUrl);
                this._setWallpaperBlobUrl(blob);
            }
            this._wallpaperCachedUrl = customUrl;
        } catch (_) {
        } finally {
            if (this._wallpaperCacheLoading === customUrl) {
                this._wallpaperCacheLoading = null;
            }
            if ((localStorage.getItem('nym_wallpaper_type') || '') === 'custom') {
                this.applyWallpaper('custom', customUrl);
            }
        }
    },

    async uploadImage(fileOrFiles) {
        const files = Array.isArray(fileOrFiles) || fileOrFiles instanceof FileList
            ? Array.from(fileOrFiles)
            : [fileOrFiles];
        if (!files.length) return;

        const MAX_UPLOAD_SIZE = 50 * 1024 * 1024;
        for (const f of files) {
            if (f.size > MAX_UPLOAD_SIZE) {
                const isVid = f.type.startsWith('video/');
                this.displaySystemMessage(this.uiText(isVid ? 'Video files must be under 50MB. "{name}" is {size}MB.' : 'Image files must be under 50MB. "{name}" is {size}MB.', { name: f.name || 'file', size: (f.size / (1024 * 1024)).toFixed(1) }));
                return;
            }
        }

        if (!this.mediaFallbacks) this.mediaFallbacks = new Map();

        if (!this.inPMMode && typeof this.sendImagesOverMesh === 'function' && typeof this.meshShouldCarry === 'function'
            && this.meshShouldCarry(this.currentGeohash || this.currentChannel)) {
            await this.sendImagesOverMesh(files);
            return;
        }

        const records = typeof this.addComposerAttachments === 'function'
            ? this.addComposerAttachments(files) : [];
        if (typeof this._refreshComposerOffsets === 'function') this._refreshComposerOffsets();

        const abortCtrl = new AbortController();
        this._uploadAbort = abortCtrl;
        const signal = abortCtrl.signal;

        try {
            for (const rec of records) {
                if (signal.aborted) break;
                if (rec.status === 'failed') continue;
                await this._uploadOneAttachment(rec, signal);
            }
        } finally {
            if (this._uploadAbort === abortCtrl) this._uploadAbort = null;
        }
    },

    // Never throws: a failure marks only this tile retryable.
    async _uploadOneAttachment(rec, signal) {
        if (!rec || !rec.file) return;
        this.updateComposerAttachment(rec.id, { status: 'uploading', error: '' });
        const UA = window.NymUploadActivity;
        this._endAttachmentActivity(rec);
        rec.activity = UA && typeof this.beginChatActivity === 'function'
            ? this.beginChatActivity(UA.kindForMime(rec.file.type)) : null;
        try {
            const upload = typeof this.prepareAttachmentUpload === 'function'
                ? await this.prepareAttachmentUpload(rec) : await this._cleanMedia(rec.file);
            const arrayBuffer = await upload.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
            const hashHex = Array.from(new Uint8Array(hashBuffer))
                .map(b => b.toString(16).padStart(2, '0')).join('');
            const { url, server } = await this._uploadWithFallback(upload, hashHex, signal);
            this.updateComposerAttachment(rec.id, {
                status: 'done', url, hashHex, server, error: '',
                uploadedAs: { hd: !!rec.wantHd, once: !!rec.wantOnce, secret: rec.secret || null, mime: rec.onceMime || '', size: rec.onceSize || 0 },
            });
            if (!rec.wantOnce) this._registerMediaFallbacks(url, hashHex, server);
            if (typeof this.attachmentStale === 'function' && this.attachmentStale(rec)) {
                this.retryComposerAttachment(rec.id);
            }
        } catch (error) {
            if (error && error.name === 'AbortError') {
                if (typeof this.removeComposerAttachment === 'function') {
                    this.removeComposerAttachment(rec.id);
                }
                return;
            }
            this.updateComposerAttachment(rec.id, {
                status: 'failed',
                error: (error && error.message) ? String(error.message).slice(0, 120) : 'Upload failed',
            });
        } finally {
            this._endAttachmentActivity(rec);
        }
    },

    _endAttachmentActivity(rec) {
        if (!rec || rec.activity == null) return;
        const token = rec.activity;
        rec.activity = null;
        if (typeof this.endChatActivity === 'function') this.endChatActivity(token);
    },

    async retryComposerAttachment(id) {
        const rec = typeof this.composerAttachmentById === 'function'
            ? this.composerAttachmentById(id) : null;
        if (!rec || rec.status === 'uploading') return;
        const abortCtrl = new AbortController();
        const prev = this._uploadAbort;
        this._uploadAbort = abortCtrl;
        try {
            await this._uploadOneAttachment(rec, abortCtrl.signal);
        } finally {
            if (this._uploadAbort === abortCtrl) this._uploadAbort = prev || null;
        }
    },

    // Predicted + real mirrors, so a dead primary host doesn't take the message's media down.
    _registerMediaFallbacks(url, hashHex, server) {
        if (!this.mediaFallbacks) this.mediaFallbacks = new Map();
        if (typeof this._ldMarkOpen === 'function') this._ldMarkOpen(url);
        const predicted = BLOSSOM_SERVERS
            .filter(s => s !== server)
            .map(s => this._predictMirrorUrl(s, hashHex, url));
        if (predicted.length) {
            this.mediaFallbacks.set(url, predicted);
            if (typeof this._invalidateFormatCtx === 'function') this._invalidateFormatCtx();
        }
        this._mirrorBlobBackground(hashHex, url, server)
            .then(mirrors => {
                if (mirrors && mirrors.length) {
                    const existing = this.mediaFallbacks.get(url) || [];
                    this.mediaFallbacks.set(url, Array.from(new Set([...mirrors, ...existing])));
                    if (typeof this._invalidateFormatCtx === 'function') this._invalidateFormatCtx();
                }
            })
            .catch(() => { });
    },

    cancelUpload() {
        if (this._uploadAbort) {
            const reason = new DOMException('Upload cancelled', 'AbortError');
            reason.userCancelled = true;
            try { this._uploadAbort.abort(reason); } catch (_) { }
        }
        if (typeof this.clearComposerAttachments === 'function') {
            this.clearComposerAttachments();
        }
        if (typeof this._refreshComposerOffsets === 'function') this._refreshComposerOffsets();
    },

    getNymFromPubkey(pubkey) {
        const user = this.users.get(pubkey);
        const userNym = user ? this.parseNymFromDisplay(user.nym) : '';
        if (userNym && (!this._isPlaceholderNym(userNym) || this._isChosenNym(pubkey))) return `${userNym}#${this.getPubkeySuffix(pubkey)}`;

        const pmConvo = this.pmConversations && this.pmConversations.get(pubkey);
        if (pmConvo && pmConvo.nym) {
            const cleanNym = this.parseNymFromDisplay(pmConvo.nym);
            return `${cleanNym}#${this.getPubkeySuffix(pubkey)}`;
        }

        return `${userNym || 'nym'}#${this.getPubkeySuffix(pubkey)}`;
    },

    getNymHtmlFromPubkey(pubkey) {
        return this.dimNymSuffix(this.getNymFromPubkey(pubkey));
    },

    dimNymSuffix(text) {
        const s = String(text == null ? '' : text);
        const m = s.match(/^([\s\S]*?)#([0-9a-f]{4})$/i);
        return m ? window.NymSuffix.sqHtml(m[1], m[2]) : this.escapeHtml(s);
    },

    // Returns 'hidden' when the user opted out of broadcasting status; callers suppress the indicator.
    getEffectiveUserStatus(pubkey) {
        if (!pubkey) return 'offline';
        // Reflect our own hidden broadcast back to us so disabling clearly works.
        if (pubkey === this.pubkey && typeof this._awayEnsureRestored === 'function') this._awayEnsureRestored();
        if (pubkey === this.pubkey && this.settings && this.settings.showStatus === false) return 'hidden';
        if (pubkey === this.pubkey) return this.awayMessages && this.awayMessages.has(pubkey) ? 'away' : 'online';
        // A friend sharing their real status privately ("Friends only") overrides the public 'hidden'.
        const sharesWithUs = this.friendsSharingStatus && this.friendsSharingStatus.has(pubkey);
        if (!sharesWithUs && this.statusHiddenUsers && this.statusHiddenUsers.has(pubkey)) return 'hidden';
        if (this.verifiedBotPubkeys && this.verifiedBotPubkeys.has(pubkey)) return 'online';
        const user = this.users.get(pubkey);
        const now = Date.now();
        const isRecent = this._seenActive(user ? user.lastSeen : 0, now);
        if ((this.awayMessages && this.awayMessages.has(pubkey)) || (user && user.status === 'away')) {
            return pubkey === this.pubkey || isRecent || this._seenActive(user ? user.awayAt : 0, now) ? 'away' : 'offline';
        }
        return isRecent ? 'online' : 'offline';
    },

    _noteAwayAt(user, status, atMs, nowMs) {
        if (!user) return;
        if (status !== 'away') { delete user.awayAt; return; }
        const at = Math.min(typeof atMs === 'number' && atMs > 0 ? atMs : 0, nowMs);
        if (at > (user.awayAt || 0)) user.awayAt = at;
    },

    _seenActive(atMs, nowMs) {
        const L = (typeof self !== 'undefined' && self.NymLastSeen) || null;
        const at = (typeof atMs === 'number' && atMs > 0) ? atMs : 0;
        return L ? L.isActive(at, nowMs) : (at > 0 && nowMs - at < 300000);
    },

    handleFriendPresenceRumor(rumor, pubkey) {
        if (!pubkey || pubkey === this.pubkey) return;
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return;
        // Only honor presence from known users or friends so strangers can't inject themselves as online.
        if (!this.isFriend?.(pubkey) && !this.users.has(pubkey)) return;
        const statusTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'status');
        const status = statusTag ? statusTag[1] : null;
        if (!status || status === 'hidden') return;

        if (!this.friendsSharingStatus) this.friendsSharingStatus = new Set();
        this.friendsSharingStatus.add(pubkey);
        if (this.statusHiddenUsers) this.statusHiddenUsers.delete(pubkey);

        const awayTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'away');
        if (status === 'away' && awayTag) {
            this.awayMessages.set(pubkey, awayTag[1]);
        } else if (status === 'online') {
            this.awayMessages.delete(pubkey);
        }

        const now = Date.now();
        const L = (typeof self !== 'undefined' && self.NymLastSeen) || null;
        const seenFrom = (prev) => L ? L.mergePresence(prev, status, (rumor.created_at || 0) * 1000, now) : Math.min(prev, now);
        const nymTag = (rumor.tags || []).find(t => Array.isArray(t) && t[0] === 'n' && t[1]);
        const rumorSec = Math.floor(rumor.created_at || 0);
        if (this.users.has(pubkey)) {
            const user = this.users.get(pubkey);
            user.status = status;
            user.lastSeen = seenFrom(user.lastSeen || 0);
            this._noteAwayAt(user, status, (rumor.created_at || 0) * 1000, now);
            if (nymTag && this._nameSourceWins(pubkey, 'presence', rumorSec, nymTag[1])) {
                const prevBase = this.parseNymFromDisplay(user.nym);
                user.nym = this.receivedNym(nymTag[1], pubkey) || 'nym';
                this._noteNameSource(pubkey, 'presence', rumorSec, nymTag[1]);
                this._propagateNymChange(pubkey, user.nym, prevBase);
            }
        } else {
            this.users.set(pubkey, {
                nym: nymTag ? this.receivedNym(nymTag[1], pubkey) || 'nym' : this.getNymFromPubkey(pubkey),
                pubkey,
                lastSeen: seenFrom(0),
                status,
                channels: new Set()
            });
            this._noteAwayAt(this.users.get(pubkey), status, (rumor.created_at || 0) * 1000, now);
            if (nymTag) this._noteNameSource(pubkey, 'presence', rumorSec, nymTag[1]);
            if (nymTag) this._propagateFirstName(pubkey, this.receivedNym(nymTag[1], pubkey) || 'nym');
        }
        this.updateUserList();
        if (this.inPMMode && this.currentPM === pubkey && typeof this.refreshPMHeaderStatus === 'function') {
            this.refreshPMHeaderStatus();
        }
    },

    handlePresenceEvent(event) {
        const nymTag = event.tags.find(t => t[0] === 'n');
        const statusTag = event.tags.find(t => t[0] === 'status');
        const awayTag = event.tags.find(t => t[0] === 'away');
        const avatarUpdateTag = event.tags.find(t => t[0] === 'avatar-update');

        if (!statusTag) return;

        const pubkey = event.pubkey;
        const status = statusTag[1];
        const nym = nymTag ? this.receivedNym(nymTag[1], pubkey) || null : null;
        const eventTime = event.created_at || 0;

        if (pubkey === this.pubkey) return;
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return;

        if (!this.presenceTimestamps) this.presenceTimestamps = new Map();
        const lastTimestamp = this.presenceTimestamps.get(pubkey) || 0;
        if (eventTime < lastTimestamp) {
            this._notePresenceName(pubkey, nym, eventTime);
            return;
        }
        this.presenceTimestamps.set(pubkey, eventTime);
        if (!this.presenceStatuses) this.presenceStatuses = new Map();
        this.presenceStatuses.set(pubkey, status);

        // Kind 30078 is redelivered on every resubscribe; only a real URL change may bust the cache (avoids flicker).
        if (avatarUpdateTag) {
            const newAvatarUrl = avatarUpdateTag[1];
            const prevUrl = this.userAvatars.get(pubkey);
            const clearCachedAvatar = () => {
                this._avatarCacheDrop(pubkey);
                if (typeof this.deleteCachedAvatar === 'function') this.deleteCachedAvatar(pubkey);
            };

            if (newAvatarUrl) {
                if (newAvatarUrl !== prevUrl) {
                    clearCachedAvatar();
                    this.userAvatars.set(pubkey, newAvatarUrl);
                    this.cacheAvatarImage(pubkey, newAvatarUrl);
                    this.updateRenderedAvatars(pubkey, newAvatarUrl);
                } else if (!this.avatarBlobCache.has(pubkey)) {
                    this.cacheAvatarImage(pubkey, newAvatarUrl);
                }
            } else if (prevUrl || this.avatarBlobCache.has(pubkey)) {
                clearCachedAvatar();
                this.userAvatars.delete(pubkey);
                this.updateRenderedAvatars(pubkey, this.getAvatarUrl(pubkey));
            }
        }

        const shopUpdateTag = event.tags.find(t => t[0] === 'shop-update');
        if (shopUpdateTag && typeof this.invalidateShopCache === 'function') {
            this.invalidateShopCache(pubkey);
        }

        if (!this.statusHiddenUsers) this.statusHiddenUsers = new Set();
        if (status === 'hidden') {
            // "Friends only" friends broadcast 'hidden' but share real status privately; don't hide those.
            if (!(this.friendsSharingStatus && this.friendsSharingStatus.has(pubkey))) {
                this.statusHiddenUsers.add(pubkey);
            }
            this.awayMessages.delete(pubkey);
        } else {
            this.statusHiddenUsers.delete(pubkey);
        }

        if (status === 'away' && awayTag) {
            this.awayMessages.set(pubkey, awayTag[1]);
        } else if (status === 'online') {
            this.awayMessages.delete(pubkey);
        }

        const known = this.users.has(pubkey);
        const nameWins = !!nym && this._nameSourceWins(pubkey, 'presence', eventTime, nym);
        const L = (typeof self !== 'undefined' && self.NymLastSeen) || null;
        const activeMs = L ? L.presenceActivityMs(status, eventTime * 1000) : 0;
        if (activeMs > 0) {
            this.recordUserActivity(pubkey, activeMs);
            if (!known && nameWins && this.users.has(pubkey)) {
                this.users.get(pubkey).nym = nym;
                this._noteNameSource(pubkey, 'presence', eventTime, nym);
                this._propagateFirstName(pubkey, nym);
            }
        }

        if (known) {
            const user = this.users.get(pubkey);
            // Visibility is tracked in statusHiddenUsers so the user stays listed, just without a status dot.
            if (status !== 'hidden') user.status = status;
            this._noteAwayAt(user, status, eventTime * 1000, Date.now());
            if (nameWins) {
                const prevBase = this.parseNymFromDisplay(user.nym);
                user.nym = nym;
                this._noteNameSource(pubkey, 'presence', eventTime, nym);
                this._propagateNymChange(pubkey, nym, prevBase);
            }
            this.updateUserList();
        }
        if (this.inPMMode && this.currentPM === pubkey && typeof this.refreshPMHeaderStatus === 'function') {
            this.refreshPMHeaderStatus();
        }
    },

    updateUserPresence(nym, pubkey, channel, geohash, createdAt, named = true) {
        const channelKey = geohash || channel;
        const nameSec = createdAt ? Math.floor(createdAt) : Math.floor(Date.now() / 1000);

        // Use created_at so historical messages don't falsely mark users as online.
        const eventTime = createdAt ? createdAt * 1000 : Date.now();

        const isRecent = this._seenActive(eventTime, Date.now());
        let baseStatus;
        if (this.awayMessages.has(pubkey)) {
            baseStatus = 'away';
        } else if (isRecent) {
            baseStatus = 'online';
        } else {
            baseStatus = 'offline';
        }

        if (!this.users.has(pubkey)) {
            this.users.set(pubkey, {
                nym: nym,
                pubkey: pubkey,
                lastSeen: eventTime,
                status: baseStatus,
                channels: new Set([channelKey]),
                postedIn: new Set([String(channelKey).toLowerCase()])
            });
            if (named) this._noteNameSource(pubkey, 'message', nameSec, nym);
            if (named) this._propagateFirstName(pubkey, nym);
        } else {
            const user = this.users.get(pubkey);
            if (eventTime > user.lastSeen) {
                user.lastSeen = eventTime;
                user.status = baseStatus;
            }
            if (named && this._nameSourceWins(pubkey, 'message', nameSec, nym)) {
                const prevBase = this.parseNymFromDisplay(user.nym);
                user.nym = nym;
                this._noteNameSource(pubkey, 'message', nameSec, nym);
                this._propagateNymChange(pubkey, nym, prevBase);
            }
            if (!user.channels) user.channels = new Set();
            user.channels.add(channelKey);
            if (!user.postedIn) user.postedIn = new Set();
            user.postedIn.add(String(channelKey).toLowerCase());
        }

        if (!this.channelUsers.has(channelKey)) {
            this.channelUsers.set(channelKey, new Set());
        }
        this.channelUsers.get(channelKey).add(pubkey);

        if (this.users.size > 10000) this._evictStaleUsers();

        this.updateUserList();
    },

    handleGeoPresenceEvent(event) {
        const G = (typeof self !== 'undefined' && self.NymGeoPresence) || null;
        if (!G || !event) return;
        if (!this._geoPresenceTracker) this._geoPresenceTracker = G.createTracker();
        const pk = event.pubkey;
        const now = Date.now();
        const known = this.users.get(pk);
        const excluded = (this.blockedUsers && this.blockedUsers.has(pk)) || this._userListHidden(pk, known && known.nym ? known.nym : '');
        const own = [this.pubkey];
        const verdict = this._geoPresenceTracker.ingest(event, { nowMs: now, verified: true, own, excluded: excluded ? [pk] : [] });
        if (!verdict.ok) return;
        const channel = verdict.channel;
        const status = this.presenceStatuses ? this.presenceStatuses.get(pk) : null;
        const statusAtMs = this.presenceTimestamps ? (this.presenceTimestamps.get(pk) || 0) * 1000 : 0;
        const act = G.activity({ geoAtMs: verdict.atMs, nowMs: now, prevSeenMs: known ? known.lastSeen || 0 : 0, status: status || null, statusAtMs });
        if (!act.counts) return;
        this.recordUserActivity(pk, act.seenMs, { quiet: true });
        const user = this.users.get(pk);
        if (!user) return;
        if (!known) {
            if (!this._presenceOnlyUsers) this._presenceOnlyUsers = new Set();
            this._presenceOnlyUsers.add(pk);
        }
        if (!user.channels) user.channels = new Set();
        const joined = !this._seenIn(user, channel, now);
        user.channels.add(channel);
        this._noteChannelSeen(user, channel, verdict.atMs, now);
        if (!this.channelUsers.has(channel)) this.channelUsers.set(channel, new Set());
        this.channelUsers.get(channel).add(pk);
        const open = this.inPMMode ? '' : String(this.currentGeohash || this.currentChannel || '').toLowerCase();
        if (channel !== open) this._scheduleGeoPresenceUi();
        else {
            if (joined) this._scheduleChannelMetaCount();
            this.updateUserList();
        }
        this._sweepPresenceOnlyUsers(now);
    },

    _scheduleChannelMetaCount() {
        if (this._channelMetaQueued) return;
        this._channelMetaQueued = true;
        const run = () => {
            this._channelMetaQueued = false;
            this._writeChannelMetaCount();
        };
        if (typeof queueMicrotask === 'function') queueMicrotask(run);
        else Promise.resolve().then(run);
    },

    _writeChannelMetaCount() {
        if (this.inPMMode) return;
        const key = this.currentGeohash || this.currentChannel;
        const now = Date.now();
        const pmOnly = this._pmOnlyPubkeys();
        let n = this._selfCountedIn(key, now) ? 1 : 0;
        this.users.forEach((user, pubkey) => {
            if (pubkey !== this.pubkey && this._userListGate(user, pubkey, pmOnly) && this.getEffectiveUserStatus(pubkey) !== 'hidden' && this._onlineIn(user, key, now)) n++;
        });
        this._channelOnlineCount = n;
        const meta = typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById('channelMeta') : null;
        if (meta) meta.textContent = `${this.abbreviateNumber(n)} online ${n === 1 ? 'nym' : 'nyms'}`;
    },

    _pmOnlyPubkeys() {
        if (!this.settings || !this.settings.groupChatPMOnlyMode) return null;
        const out = new Set();
        if (this.pmConversations) this.pmConversations.forEach((_c, pk) => out.add(pk));
        if (this.groupConversations) {
            this.groupConversations.forEach(g => {
                if (g && g.members) g.members.forEach(pk => out.add(pk));
            });
        }
        return out;
    },

    _userListGate(user, pubkey, pmOnly) {
        if (!user || !user.nym) return false;
        if (this._userListHidden(pubkey, user.nym)) return false;
        if (pmOnly && !pmOnly.has(pubkey)) return false;
        return true;
    },

    _nonPresenceKeys() {
        const out = new Set();
        const add = (pk) => { if (typeof pk === 'string' && pk) out.add(pk); };
        add(this.pubkey);
        add(this.currentPM);
        const each = (c) => { if (c && typeof c.forEach === 'function') c.forEach((_v, k) => add(typeof k === 'string' ? k : _v)); };
        each(this.friends);
        each(this.blockedUsers);
        each(this.verifiedBotPubkeys);
        if (this.pmConversations) this.pmConversations.forEach((_c, pk) => add(pk));
        if (this.groupConversations) {
            this.groupConversations.forEach(g => {
                if (g && g.members) g.members.forEach(pk => add(pk));
            });
        }
        return out;
    },

    _sweepPresenceOnlyUsers(nowMs) {
        const set = this._presenceOnlyUsers;
        if (!set || !set.size) return;
        const G = (typeof self !== 'undefined' && self.NymGeoPresence) || null;
        const every = G && typeof G.wideConfig === 'function' ? G.wideConfig().sweepMs : 60000;
        if (nowMs - (this._presenceOnlySweptAt || 0) < every) return;
        this._presenceOnlySweptAt = nowMs;
        let keep = null;
        let removed = 0;
        for (const pk of set) {
            const user = this.users.get(pk);
            if (!user) { set.delete(pk); continue; }
            if (!keep) keep = this._nonPresenceKeys();
            if (keep.has(pk) || (user.postedIn && user.postedIn.size > 0)) { set.delete(pk); continue; }
            if (this._seenActive(user.lastSeen, nowMs)) continue;
            let live = false;
            if (user.channelSeen) user.channelSeen.forEach((at) => { if (this._seenActive(at, nowMs)) live = true; });
            if (live) continue;
            set.delete(pk);
            this._dropUser(pk, user);
            removed++;
        }
        if (removed > 0) {
            this._userListSig = '';
            this.updateUserList();
        }
    },

    _dropUser(pk, user) {
        this.users.delete(pk);
        this._tailIndex = null;
        if (this._nameSources) this._nameSources.delete(pk);
        if (this.userColors) this.userColors.delete(pk);
        if (!this.channelUsers) return;
        if (user && user.channels) {
            user.channels.forEach((ch) => {
                const members = this.channelUsers.get(ch);
                if (!members) return;
                members.delete(pk);
                if (!members.size) this.channelUsers.delete(ch);
            });
        } else {
            this.channelUsers.forEach(members => members.delete(pk));
        }
    },

    _noteChannelSeen(user, key, atMs, nowMs) {
        if (!user || !key) return;
        if (!user.channelSeen) user.channelSeen = new Map();
        const m = user.channelSeen;
        for (const [k, at] of m) {
            if (!this._seenActive(at, nowMs)) m.delete(k);
        }
        const at = Math.min(typeof atMs === 'number' ? atMs : 0, nowMs);
        if (!this._seenActive(at, nowMs)) return;
        const k = String(key).toLowerCase();
        if (at > (m.get(k) || 0)) m.set(k, at);
    },

    _seenIn(user, key, nowMs) {
        if (!user || !user.channelSeen || !key) return false;
        return this._seenActive(user.channelSeen.get(String(key).toLowerCase()) || 0, nowMs);
    },

    _onlineIn(user, key, nowMs) {
        if (!user || !key) return false;
        if (this._seenIn(user, key, nowMs)) return true;
        return !!(user.postedIn && user.postedIn.has(String(key).toLowerCase())) && this._seenActive(user.lastSeen, nowMs);
    },

    _selfCountedIn(key, nowMs) {
        if (!key || !this.pubkey || (this.settings && this.settings.showStatus === false)) return false;
        const counts = !(this.settings && this.settings.channelCounts === false);
        const open = this.inPMMode ? '' : String(this.currentGeohash || this.currentChannel || '').toLowerCase();
        return (counts && open === String(key).toLowerCase()) || this._onlineIn(this.users.get(this.pubkey), key, nowMs);
    },

    _selfUserRow() {
        return this.users.get(this.pubkey) || { nym: this.nym || '', pubkey: this.pubkey, status: 'online', lastSeen: Date.now(), channels: new Set() };
    },

    _scheduleGeoPresenceUi() {
        this._geoPresenceUiDirty = true;
        if (this._geoPresenceUiTimer) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        const G = self.NymGeoPresence;
        this._geoPresenceUiTimer = setTimeout(() => {
            this._geoPresenceUiTimer = null;
            this._flushGeoPresenceUi();
        }, G.wideConfig().uiFlushMs);
    },

    _flushGeoPresenceUi() {
        if (!this._geoPresenceUiDirty) return;
        this._geoPresenceUiDirty = false;
        this.updateUserList();
    },

    // E.g. after a read receipt, so lurkers who only view messages still appear online.
    recordUserActivity(pubkey, atMs, opts) {
        if (!pubkey || pubkey === this.pubkey) return;
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return;
        if (!(opts && opts.quiet) && this._presenceOnlyUsers) this._presenceOnlyUsers.delete(pubkey);
        const now = Date.now();
        const at = (typeof atMs === 'number' && atMs > 0) ? atMs : now;
        const L = (typeof self !== 'undefined' && self.NymLastSeen) || null;
        const recent = (seen) => this._seenActive(seen, now);
        const user = this.users.get(pubkey);
        if (user) {
            const next = L ? L.merge(user.lastSeen || 0, at, now) : Math.min(Math.max(user.lastSeen || 0, at), now);
            if (next === user.lastSeen) return;
            user.lastSeen = next;
            const away = this.awayMessages && this.awayMessages.has(pubkey);
            if (!away && user.status !== 'away' && recent(next)) user.status = 'online';
        } else {
            const seen = L ? L.merge(0, at, now) : Math.min(at, now);
            this.users.set(pubkey, {
                nym: this.getNymFromPubkey(pubkey),
                pubkey: pubkey,
                lastSeen: seen,
                status: recent(seen) ? 'online' : 'offline',
                channels: new Set()
            });
        }
        if (opts && opts.quiet) return;
        this.updateUserList();
        if (this.inPMMode && this.currentPM === pubkey && typeof this.refreshPMHeaderStatus === 'function') {
            this.refreshPMHeaderStatus();
        }
    },

    updateUserList() {
        if (this._userListRafPending) return;
        this._userListRafPending = true;
        this._frameOrTimer(() => {
            this._userListRafPending = false;
            this._doUpdateUserList();
        });
    },

    _userListHidden(pubkey, nym) {
        if (!pubkey || pubkey === this.pubkey) return false;
        if (this.blockedUsers && this.blockedUsers.has(pubkey)) return true;
        return typeof this.isPersonHidden === 'function' && this.isPersonHidden(pubkey, nym);
    },

    _doUpdateUserList() {
        const userListContent = document.getElementById('userListContent');
        if (!userListContent) return;

        const currentChannelKey = this.currentGeohash || this.currentChannel;
        const now = Date.now();

        const pmOnlyPubkeys = this._pmOnlyPubkeys();

        const themeBitchat = this.settings.theme === 'bitchat';
        const verifiedBotSet = this.verifiedBotPubkeys;

        const candidates = [];
        let activeCount = 0;
        let channelUserCount = this._selfCountedIn(currentChannelKey, now) ? 1 : 0;
        if (this.pubkey && this.getEffectiveUserStatus(this.pubkey) !== 'hidden') activeCount++;

        this.users.forEach((user, pubkey) => {
            if (!this._userListGate(user, pubkey, pmOnlyPubkeys)) return;

            const isRecent = this._seenActive(user.lastSeen, now);
            const effectiveStatus = this.getEffectiveUserStatus(pubkey);
            const statusHidden = effectiveStatus === 'hidden';
            if (pubkey !== this.pubkey && !statusHidden && effectiveStatus !== 'offline' && (isRecent || verifiedBotSet.has(pubkey))) {
                activeCount++;
            }
            const listed = pubkey === this.pubkey || verifiedBotSet.has(pubkey) || (statusHidden ? isRecent : effectiveStatus !== 'offline');

            if (pubkey !== this.pubkey && !statusHidden && this._onlineIn(user, currentChannelKey, now)) {
                channelUserCount++;
            }

            if (!listed) return;
            const sortKey = this.parseNymFromDisplay(user.nym).toLowerCase();
            candidates.push({ user, pubkey, effectiveStatus, sortKey, statusHidden });
        });
        if (this.pubkey && this.nym && this.users.size && !this.users.has(this.pubkey)) {
            const effectiveStatus = this.getEffectiveUserStatus(this.pubkey);
            candidates.push({ user: this._selfUserRow(), pubkey: this.pubkey, effectiveStatus, sortKey: this.parseNymFromDisplay(this.nym).toLowerCase(), statusHidden: effectiveStatus === 'hidden' });
        }

        const statusRank = s => s === 'online' ? 0 : (s === 'away' ? 1 : 2);
        candidates.sort((a, b) => {
            const r = statusRank(a.effectiveStatus) - statusRank(b.effectiveStatus);
            if (r !== 0) return r;
            return a.sortKey < b.sortKey ? -1 : (a.sortKey > b.sortKey ? 1 : 0);
        });

        const displayUsers = candidates;
        const M = typeof this._sbModel === 'function' ? this._sbModel() : null;
        const first = M ? M.FIRST : 20;
        const saved = this.listExpansionStates ? this.listExpansionStates.get('userListContent') : 0;
        const shown = typeof saved === 'number' && saved > first ? saved : first;
        const totalCount = displayUsers.length;
        const win = M ? M.window(totalCount, shown)
            : { shown, visible: Math.min(totalCount, shown), hidden: 0, buttons: [] };
        if (this.listExpansionStates) {
            if (win.shown > first) this.listExpansionStates.set('userListContent', win.shown);
            else this.listExpansionStates.delete('userListContent');
        }
        const renderCap = win.visible;
        const renderUsers = renderCap < totalCount ? displayUsers.slice(0, renderCap) : displayUsers;

        const isLight = themeBitchat && document.body.classList.contains('light-mode');
        const sigParts = [
            themeBitchat ? (isLight ? 'bl' : 'bd') : 'n',
            totalCount, renderCap, String(win.shown),
        ];
        for (let i = 0; i < renderUsers.length; i++) {
            const c = renderUsers[i];
            sigParts.push(c.pubkey, c.effectiveStatus[0], c.sortKey, c.statusHidden ? 'h' : 'v');
        }
        const sig = sigParts.join('|');

        if (sig !== this._userListSig) {
            this._userListSig = sig;
            this._renderUserListItems(userListContent, renderUsers, themeBitchat);
        }

        this._updateUserListViewMoreButton(win);

        const userListTitle = document.querySelector('#userList .nav-title-text');
        if (userListTitle) {
            userListTitle.textContent = `Nyms (${this.abbreviateNumber(activeCount)} online)`;
        }

        if (!this.inPMMode) {
            const meta = document.getElementById('channelMeta');
            if (meta) meta.textContent = `${this.abbreviateNumber(channelUserCount)} online ${channelUserCount === 1 ? 'nym' : 'nyms'}`;
            this._channelOnlineCount = channelUserCount;
        }

        this.refreshAutocompleteIfOpen();
        if (typeof this.refreshPMHeaderStatus === 'function') this.refreshPMHeaderStatus();
    },

    _renderUserListItems(container, displayUsers, themeBitchat) {
        // Hold the boot shimmer until real nyms arrive.
        if (displayUsers.length === 0 && !(this.users && this.users.size) && container.querySelector('.sidebar-skeleton')) return;

        const existing = new Map();
        const itemEls = container.querySelectorAll('.user-item[data-pubkey]');
        for (let i = 0; i < itemEls.length; i++) {
            existing.set(itemEls[i].dataset.pubkey, itemEls[i]);
        }

        const rows = [];
        for (let i = 0; i < displayUsers.length; i++) {
            const { user, pubkey, effectiveStatus, statusHidden } = displayUsers[i];
            const you = pubkey === this.pubkey;
            const safePk = this._safePubkey(pubkey);
            if (!safePk) continue;

            const baseNym = this.parseNymFromDisplay(user.nym);
            const userColorClass = themeBitchat ? this.getUserColorClass(pubkey) : '';
            const avatarSrc = this.getAvatarUrl(pubkey);
            const isDev = this.isVerifiedDeveloper(pubkey);
            const isBot = !isDev && this.verifiedBotPubkeys.has(pubkey);
            const shopItems = this.getUserShopItems ? this.getUserShopItems(pubkey) : null;
            const ring = this._ringClass ? this._ringClass(pubkey, shopItems) : '';
            const flairKey = this._userFlairKey ? this._userFlairKey(pubkey, shopItems, ring) : '';
            const isFriend = this.isFriend(pubkey) ? 1 : 0;
            const fp = `${effectiveStatus}|${baseNym}|${userColorClass}|${avatarSrc}|${isDev?1:0}${isBot?1:0}|${flairKey}|${statusHidden?'h':'v'}|f${isFriend}${you ? '|y' : ''}`;

            let el = existing.get(safePk);
            if (el) {
                existing.delete(safePk);
                if (el._fp !== fp) {
                    this._updateUserItem(el, { baseNym, effectiveStatus, userColorClass, avatarSrc, pubkey: safePk, isDev, isBot, statusHidden, ring, you });
                    el._fp = fp;
                }
            } else {
                el = this._createUserItem({ baseNym, effectiveStatus, userColorClass, avatarSrc, pubkey: safePk, isDev, isBot, statusHidden, ring, you });
                el._fp = fp;
            }
            rows.push(el);
        }

        existing.forEach(el => el.remove());
        container.querySelectorAll(':scope > .sidebar-skeleton').forEach(el => el.remove());
        this._placeUserRows(container, rows);

        if (!container._delegated) {
            container._delegated = true;
            const handler = (e) => {
                const item = e.target.closest && e.target.closest('.user-item[data-pubkey]');
                if (!item || !container.contains(item)) return;
                const pk = item.dataset.pubkey;
                if (!pk) return;
                const baseNym = item.dataset.nym || '';
                const suffix = this.getPubkeySuffix(pk);
                this.showContextMenu(e, `${baseNym}#${suffix}`, pk, null, null, true);
            };
            container.addEventListener('click', handler);
            container.addEventListener('contextmenu', handler);
        }
    },

    _placeUserRows(container, rows) {
        const want = new Map();
        for (let i = 0; i < rows.length; i++) want.set(rows[i], i);
        let ref = container.firstChild;
        for (let i = 0; i < rows.length; i++) {
            const el = rows[i];
            if (ref === el) { ref = el.nextSibling; continue; }
            if (ref && ref.nextSibling === el && want.get(ref) > i) { ref = el.nextSibling; continue; }
            container.insertBefore(el, ref);
        }
    },

    _createUserItem({ baseNym, effectiveStatus, userColorClass, avatarSrc, pubkey, isDev, isBot, statusHidden, ring, you }) {
        const item = document.createElement('div');
        item.className = userColorClass ? `user-item list-item ${userColorClass}` : 'user-item list-item';
        item.dataset.pubkey = pubkey;
        item.dataset.nym = baseNym;

        const wrap = document.createElement('span');
        wrap.className = statusHidden ? 'user-avatar-wrap no-status' : 'user-avatar-wrap';

        const img = document.createElement('img');
        img.className = 'avatar-user-list' + (ring || '');
        img.alt = '';
        img.loading = 'lazy';
        img.dataset.avatarPubkey = pubkey;
        img.src = avatarSrc;
        const fallback = this.generateAvatarSvg(pubkey);
        img.onerror = () => { img.onerror = null; img.src = fallback; };
        wrap.appendChild(img);

        const dot = document.createElement('span');
        dot.className = `user-status-dot status-${effectiveStatus}`;
        wrap.appendChild(dot);

        item.appendChild(wrap);

        const label = document.createElement('span');
        if (userColorClass) label.className = userColorClass;
        this._fillUserLabel(label, baseNym, pubkey, isDev, isBot, you);
        item.appendChild(label);
        return item;
    },

    _updateUserItem(el, { baseNym, effectiveStatus, userColorClass, avatarSrc, pubkey, isDev, isBot, statusHidden, ring, you }) {
        el.className = userColorClass ? `user-item list-item ${userColorClass}` : 'user-item list-item';
        el.dataset.nym = baseNym;

        let wrap = el.querySelector('.user-avatar-wrap');
        if (!wrap) {
            const oldImg = el.querySelector('img.avatar-user-list');
            if (oldImg) oldImg.remove();
            wrap = document.createElement('span');
            wrap.className = 'user-avatar-wrap';
            const img = document.createElement('img');
            img.className = 'avatar-user-list';
            img.alt = '';
            img.loading = 'lazy';
            img.dataset.avatarPubkey = pubkey;
            img.src = avatarSrc;
            const fallback = this.generateAvatarSvg(pubkey);
            img.onerror = () => { img.onerror = null; img.src = fallback; };
            wrap.appendChild(img);
            const dot = document.createElement('span');
            dot.className = `user-status-dot status-${effectiveStatus}`;
            wrap.appendChild(dot);
            el.insertBefore(wrap, el.firstChild);
        }

        wrap.classList.toggle('no-status', !!statusHidden);
        const img = wrap.querySelector('img.avatar-user-list');
        if (img) {
            if (img.getAttribute('src') !== avatarSrc) img.src = avatarSrc;
            img.classList.remove('status-online', 'status-away', 'status-offline');
            if (typeof this._setRingClass === 'function') this._setRingClass(img, ring || '');
        }
        let dot = wrap.querySelector('.user-status-dot');
        if (!dot) {
            for (const child of Array.from(wrap.children)) {
                if (child !== img) child.remove();
            }
            dot = document.createElement('span');
            wrap.appendChild(dot);
        }
        dot.className = `user-status-dot status-${effectiveStatus}`;
        const oldStatusSpan = el.querySelector('.user-status');
        if (oldStatusSpan) oldStatusSpan.remove();
        let label = el.lastElementChild;
        if (label && label.classList && label.classList.contains('user-avatar-wrap')) {
            label = null;
        }
        if (label) {
            label.className = userColorClass || '';
            label.textContent = '';
            this._fillUserLabel(label, baseNym, pubkey, isDev, isBot, you);
        }
    },

    _fillUserLabel(label, baseNym, pubkey, isDev, isBot, you) {
        label.insertAdjacentHTML('beforeend', window.NymSuffix.sqHtml(baseNym, this.getPubkeySuffix(pubkey)));

        const flairHtml = this.getFlairForUser(pubkey);
        if (flairHtml) {
            const tmpl = document.createElement('template');
            tmpl.innerHTML = flairHtml;
            label.appendChild(tmpl.content);
        }

        if (isDev || isBot) {
            label.appendChild(document.createTextNode(' '));
            const badge = document.createElement('span');
            badge.className = 'verified-badge';
            badge.dataset.tip = isDev ? this.verifiedDeveloper.title : 'Nymchat Bot';
            badge.textContent = '✓';
            label.appendChild(badge);
        }

        const friendHtml = this.getFriendBadgeHtml(pubkey);
        if (friendHtml) {
            const tmpl = document.createElement('template');
            tmpl.innerHTML = friendHtml;
            label.appendChild(tmpl.content);
        }

        if (you) {
            const tag = document.createElement('span');
            tag.className = 'group-ctx-you';
            tag.textContent = this.uiText('you');
            label.appendChild(tag);
        }
    },

    _userFlairKey(pubkey, shopItems, ring) {
        const items = shopItems !== undefined ? shopItems : (this.getUserShopItems && this.getUserShopItems(pubkey));
        const ringKey = ring !== undefined ? ring : (this._ringClass ? this._ringClass(pubkey, items) : '');
        if (!items || !items.flair) return ringKey ? '|' + ringKey : '';
        return (Array.isArray(items.flair) ? items.flair.join(',') : items.flair) + (ringKey ? '|' + ringKey : '');
    },

    _evictStaleUsers() {
        const TARGET = 8000;
        const STALE_AGE = 24 * 60 * 60 * 1000;
        const now = Date.now();
        if (this.users.size <= TARGET) return;

        const candidates = [];
        this.users.forEach((u, pk) => {
            if (pk === this.pubkey) return;
            if (this.friends && this.friends.has(pk)) return;
            const age = now - (u.lastSeen || 0);
            if (age > STALE_AGE) candidates.push({ pk, age });
        });
        candidates.sort((a, b) => b.age - a.age);

        let removed = 0;
        const target = this.users.size - TARGET;
        for (let i = 0; i < candidates.length && removed < target; i++) {
            const pk = candidates[i].pk;
            this._dropUser(pk, null);
            if (this._presenceOnlyUsers) this._presenceOnlyUsers.delete(pk);
            removed++;
        }
        if (removed > 0) this._userListSig = '';
    },

    _updateUserListViewMoreButton(win) {
        if (typeof this._sbMoreRow === 'function') this._sbMoreRow('userListContent', win);
    },

    unblockByPubkey(pubkey) {
        this.blockedUsers.delete(pubkey);
        this.saveBlockedUsers();
        this.showMessagesFromUnblockedUser(pubkey);

        this.displaySystemMessage(`Unblocked <span data-no-i18n>${this.getNymHtmlFromPubkey(pubkey)}</span>`, 'system', { html: true });
        this.updateUserList();
        this.updateBlockedList();
        if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
    },

    toggleBlockUserByPubkey(pubkey) {
        if (!pubkey) return;
        if (this.blockedUsers.has(pubkey)) {
            this.unblockByPubkey(pubkey);
            return;
        }
        if (typeof this._privacyFitsWith === 'function' && !this._privacyFitsWith('blockedUsers', pubkey)) return;
        this.blockedUsers.add(pubkey);
        this.saveBlockedUsers();
        this.hideMessagesFromBlockedUser(pubkey);

        this.displaySystemMessage(`Blocked <span data-no-i18n>${this.getNymHtmlFromPubkey(pubkey)}</span>`, 'system', { html: true });
        this.updateUserList();
        this.updateBlockedList();
        if (typeof nostrSettingsSave === 'function') nostrSettingsSave();
    },

    loadBlockedUsers() {
        this._scheduleIdle(() => this.updateBlockedList());
    },

    saveBlockedUsers() {
        const saved = this._lsSave('nym_blocked', JSON.stringify(Array.from(this.blockedUsers)));
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
        return saved;
    },

    updateBlockedList() {
        const list = document.getElementById('blockedList');
        if (!list) return;
        list.textContent = '';
        const msg = document.createElement('div');
        msg.className = 'list-empty-msg';
        if (this.blockedUsers.size === 0) {
            msg.textContent = 'No blocked users';
            list.appendChild(msg);
        } else {
            msg.textContent = 'Loading...';
            list.appendChild(msg);
            this.loadBlockedUsersAsync(list);
        }
    },

    async loadBlockedUsersAsync(listElement) {
        if (!this.nymCache) {
            this.nymCache = {};
        }

        const blockedArray = Array.from(this.blockedUsers);
        const uncachedPubkeys = blockedArray.filter(pk => !this.nymCache[pk]);

        if (uncachedPubkeys.length > 0) {
            await this.fetchMetadataForBlockedUsers(uncachedPubkeys);
        }

        listElement.textContent = '';
        const frag = document.createDocumentFragment();
        blockedArray.forEach(pubkey => {
            const safePk = this._safePubkey(pubkey) || (/^mesh:[0-9a-f]{16}$/i.test(pubkey) ? pubkey : '');
            if (!safePk) return;
            const row = document.createElement('div');
            row.className = 'blocked-item';
            const span = document.createElement('span');
            span.innerHTML = this.getNymHtmlFromPubkey(pubkey);
            const btn = document.createElement('button');
            btn.className = 'unblock-btn';
            btn.textContent = 'Unblock';
            btn.addEventListener('click', () => this.unblockByPubkey(safePk));
            row.appendChild(span);
            row.appendChild(btn);
            frag.appendChild(row);
        });
        listElement.appendChild(frag);
    },

    async fetchMetadataForBlockedUsers(pubkeys) {
        pubkeys = (pubkeys || []).filter((pk) => !!this._safePubkey(pk));
        if (pubkeys.length === 0) return;

        if (this._getApiHost && this._getApiHost()) {
            try { if (typeof this._fetchProfilesFromD1 === 'function') await this._fetchProfilesFromD1(pubkeys); } catch (_) { }
            return;
        }

        return new Promise((resolve) => {
            const subId = "blocked-meta-" + Math.random().toString(36).substring(7);
            let receivedCount = 0;
            let messageHandlers = [];

            let releasedSlot = false;
            const cleanup = () => {
                messageHandlers.forEach(handler => {
                    const index = this.relayMessageHandlers?.indexOf(handler);
                    if (index > -1) {
                        this.relayMessageHandlers.splice(index, 1);
                    }
                });
                try { this.closeFewRelaysSub(subId); } catch (_) { }
                if (!releasedSlot && typeof this._oneShotReqDone === 'function') {
                    releasedSlot = true;
                    this._oneShotReqDone();
                }
            };

            const timeout = setTimeout(() => {
                cleanup();
                resolve();
            }, 2500);

            const handleMessage = (msg, relayUrl) => {
                if (!Array.isArray(msg)) return false;

                const [type, ...data] = msg;

                if (type === 'EVENT' && data[0] === subId) {
                    const event = data[1];
                    if (event && event.kind === 0) {
                        try {
                            const metadata = JSON.parse(event.content);
                            const name = metadata.name || metadata.display_name || metadata.displayName;
                            if (name) {
                                this.nymCache[event.pubkey] = name;
                            }
                            receivedCount++;

                            if (receivedCount >= pubkeys.length) {
                                clearTimeout(timeout);
                                cleanup();
                                resolve();
                            }
                        } catch (e) {
                        }
                    }
                } else if (type === 'EOSE' && data[0] === subId) {
                    clearTimeout(timeout);
                    cleanup();
                    resolve();
                }

                return false;
            };

            if (!this.relayMessageHandlers) {
                this.relayMessageHandlers = [];
            }
            this.relayMessageHandlers.push(handleMessage);
            messageHandlers.push(handleMessage);

            const subscription = [
                "REQ",
                subId,
                {
                    kinds: [0],
                    authors: pubkeys
                }
            ];

            const fire = () => this.sendRequestToFewRelays(subscription);
            if (typeof this._oneShotReqAcquire === 'function') this._oneShotReqAcquire(fire);
            else fire();
        });
    },

    loadFriends() {
        this._scheduleIdle(() => this.updateFriendsList());
    },

    saveFriends() {
        const saved = this._lsSave('nym_friends', JSON.stringify(Array.from(this.friends)));
        if (typeof this._contentFiltersChanged === 'function') this._contentFiltersChanged();
        return saved;
    },

    _lsSave(key, value) {
        try {
            localStorage.setItem(key, value);
            return true;
        } catch (e) {
            return false;
        }
    },

    isFriend(pubkey) {
        return this.friends.has(pubkey);
    },

    getFriendBadgeHtml(pubkey) {
        if (!pubkey || pubkey === this.pubkey || !this.isFriend(pubkey)) return '';
        return '<span class="friend-badge" title="Friend"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" class="nm-usr-1"><circle cx="6" cy="5" r="2.5" /><path d="M 1.5 14 C 1.5 10.5 3.5 9 6 9 C 8.5 9 10.5 10.5 10.5 14" /><line x1="13" y1="6" x2="13" y2="10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /><line x1="11" y1="8" x2="15" y2="8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg></span>';
    },

    async toggleFriend(target) {
        // A public key in either form (npub or hex), otherwise a nym.
        let targetPubkey = this.normalizePubkeyInput(target);
        if (!targetPubkey) {
            targetPubkey = await this.findUserPubkey(target);
            if (!targetPubkey) return;
        }

        const nymHtml = this.getNymHtmlFromPubkey(targetPubkey);

        if (this.friends.has(targetPubkey)) {
            this.friends.delete(targetPubkey);
            if (typeof this._unreadStale === 'function') this._unreadStale();
            this.saveFriends();
            this.displaySystemMessage(`Removed <span data-no-i18n>${nymHtml}</span> from friends`, 'system', { html: true });
        } else {
            if (typeof this._privacyFitsWith === 'function' && !this._privacyFitsWith('friends', targetPubkey)) return;
            this.friends.add(targetPubkey);
            if (typeof this._unreadStale === 'function') this._unreadStale();
            this.saveFriends();
            this.displaySystemMessage(`Added <span data-no-i18n>${nymHtml}</span> as a friend`, 'system', { html: true });
        }

        this.updateFriendsList();
        this._refreshFriendBadgesFor(targetPubkey);
        if (typeof this.reapplyImageBlur === 'function') this.reapplyImageBlur();
        if (typeof nostrSettingsSave === 'function') {
            try { Promise.resolve(nostrSettingsSave()).catch(() => { }); } catch (_) { }
        }
    },

    removeFriendByPubkey(pubkey) {
        this.friends.delete(pubkey);
        if (typeof this._unreadStale === 'function') this._unreadStale();
        this.saveFriends();

        this.displaySystemMessage(`Removed <span data-no-i18n>${this.getNymHtmlFromPubkey(pubkey)}</span> from friends`, 'system', { html: true });
        this.updateFriendsList();
        this._refreshFriendBadgesFor(pubkey);
        if (typeof this.reapplyImageBlur === 'function') this.reapplyImageBlur();
        if (typeof this._saveSettingsOrHold === 'function') this._saveSettingsOrHold();
    },

    _refreshFriendBadgesFor(pubkey) {
        if (!pubkey) return;

        this._userListSig = '';
        if (typeof this.updateUserList === 'function') this.updateUserList();

        if (typeof this.updatePMNicknameFromProfile === 'function') {
            const known = this.users.get(pubkey);
            const profileName = known && known.nym ? this.parseNymFromDisplay(known.nym) : null;
            if (profileName) {
                this.updatePMNicknameFromProfile(pubkey, profileName);
            } else {
                this._toggleFriendBadgeInMessages(pubkey);
            }
        } else {
            this._toggleFriendBadgeInMessages(pubkey);
        }

        if (typeof this._renderPMHeaderForPubkey === 'function') {
            this._renderPMHeaderForPubkey(pubkey);
        }
    },

    _toggleFriendBadgeInMessages(pubkey) {
        const safePk = this._safePubkey(pubkey);
        if (!safePk) return;
        const isFriend = this.isFriend(pubkey);
        document.querySelectorAll(`.message[data-pubkey="${safePk}"] .author-clickable`).forEach(clickable => {
            const existing = clickable.querySelector('.friend-badge');
            if (isFriend && !existing) {
                clickable.insertAdjacentHTML('beforeend', this.getFriendBadgeHtml(pubkey));
            } else if (!isFriend && existing) {
                existing.remove();
            }
            // Drop the cached signature so a later profile rewrite isn't skipped.
            if (clickable.dataset.authorSig) delete clickable.dataset.authorSig;
        });
    },

    updateFriendsList() {
        const list = document.getElementById('friendsList');
        if (!list) return;
        list.textContent = '';
        const msg = document.createElement('div');
        msg.className = 'list-empty-msg';
        if (this.friends.size === 0) {
            msg.textContent = 'No friends added';
            list.appendChild(msg);
        } else {
            msg.textContent = 'Loading...';
            list.appendChild(msg);
            this.loadFriendsListAsync(list);
        }
    },

    async loadFriendsListAsync(listElement) {
        if (!this.nymCache) {
            this.nymCache = {};
        }

        const friendsArray = Array.from(this.friends);
        const uncachedPubkeys = friendsArray.filter(pk => !this.nymCache[pk]);

        if (uncachedPubkeys.length > 0) {
            await this.fetchMetadataForBlockedUsers(uncachedPubkeys);
        }

        listElement.textContent = '';
        const frag = document.createDocumentFragment();
        friendsArray.forEach(pubkey => {
            const safePk = this._safePubkey(pubkey);
            if (!safePk) return;
            const row = document.createElement('div');
            row.className = 'blocked-item';
            const span = document.createElement('span');
            span.innerHTML = this.getNymHtmlFromPubkey(pubkey);
            const btn = document.createElement('button');
            btn.className = 'unblock-btn';
            btn.textContent = 'Remove';
            btn.addEventListener('click', () => this.removeFriendByPubkey(safePk));
            row.appendChild(span);
            row.appendChild(btn);
            frag.appendChild(row);
        });
        listElement.appendChild(frag);
    },

    escapeHtml(text) {
        const map = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#x27;',
        };
        return String(text).replace(/[&<>"']/g, m => map[m]);
    },

    mentionSuffixHtml(text) {
        return window.NymSuffix.textHtml(text);
    },

    // Scheme guard for anything that becomes an href or an external open.
    safeUrl(url) {
        const F = window.NymFormat;
        if (F && typeof F.safeUrl === 'function') return F.safeUrl(url);
        if (typeof url !== 'string') return '';
        return /^https?:\/\//i.test(url.replace(/[\u0000-\u0020]/g, '')) ? url : '';
    },

    _safePubkey(pk) {
        if (typeof pk !== 'string') return '';
        return /^[0-9a-f]{64}$/i.test(pk) ? pk.toLowerCase() : '';
    },

    abbreviateNumber(n) {
        if (n < 1000) return String(n);
        if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'k';
        return (n / 1000000).toFixed(1) + 'M';
    },

    nickUsers() {
        const out = [];
        if (this.users) this.users.forEach((u, pk) => out.push({ pubkey: pk, nym: u && u.nym }));
        return out;
    },

    _nickAuthors() {
        const out = [];
        const seen = new Set();
        const take = (msg) => {
            if (!msg || !msg.pubkey || !msg.author || seen.has(msg.pubkey)) return;
            seen.add(msg.pubkey);
            out.push({ pubkey: msg.pubkey, nym: this.stripPubkeySuffix(msg.author) });
        };
        if (this.messages) this.messages.forEach((list) => (list || []).forEach(take));
        if (this.pmMessages) this.pmMessages.forEach((list) => (list || []).forEach(take));
        return out;
    },

    lookupNym(input, opts) {
        const NP = window.NymNickParse;
        const raw = String(input == null ? '' : input).trim();
        if (!raw || !NP) return null;
        const asPubkey = this.normalizePubkeyInput(raw);
        if (asPubkey) return { pubkey: asPubkey, nym: '' };
        const hit = NP.resolveTarget(raw, this.nickUsers());
        if (hit || !(opts && opts.authors)) return hit;
        return NP.resolveTarget(raw, this._nickAuthors());
    },

    reportAmbiguousNym(hit) {
        if (!hit || !hit.ambiguous) return;
        const matchList = hit.ambiguous.map((m) => this.formatNymWithPubkey(m.nym, m.pubkey)).join(', ');
        this.displaySystemMessage(`Multiple users found with nym "<span data-no-i18n>${this.escapeHtml(hit.name)}</span>": <span data-no-i18n>${matchList}</span>`, 'system', { html: true, feed: true });
        this.displaySystemMessage('Please specify using the #xxxx suffix or full pubkey', 'system', { feed: true });
    },

    lookupNymOrReport(input, opts) {
        const hit = this.lookupNym(input, opts);
        if (hit && hit.ambiguous) {
            this.reportAmbiguousNym(hit);
            return { ambiguous: true };
        }
        return hit;
    },

    async findUserPubkey(input) {
        const hit = this.lookupNymOrReport(input, { authors: true });
        if (hit && hit.ambiguous) return null;
        if (!hit) {
            const cleanInput = String(input == null ? '' : input).trim().replace(/^@/, '');
            this.displaySystemMessage(this.uiText(`User {cleanInput} not found. Try using the full nym#xxxx format if you know their pubkey suffix.`, { cleanInput }));
            return null;
        }
        return hit.pubkey;
    },

});

const NYM_PLACEHOLDER_NICK = 'pseudonymous';

function nymUsableNick(value) {
    if (typeof value !== 'string') return false;
    const base = value.replace(/#[0-9a-f]{4}$/i, '').trim();
    return base !== '' && base.toLowerCase() !== NYM_PLACEHOLDER_NICK;
}

function nymOwnSuffix(value, pubkey) {
    if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) return value;
    return value.replace(/#[0-9a-f]{4}$/i, '#' + pubkey.slice(-4).toLowerCase());
}

Object.defineProperty(NYM.prototype, 'nym', {
    configurable: true,
    get() {
        return nymUsableNick(this._nymValue) ? nymOwnSuffix(this._nymValue, this.pubkey) : null;
    },
    set(value) {
        if (value === null || value === undefined) {
            this._nymValue = null;
            return;
        }
        if (nymUsableNick(value)) this._nymValue = value;
    }
});

NYM.prototype.isUsableNym = nymUsableNick;

