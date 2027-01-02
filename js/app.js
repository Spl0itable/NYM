(function () {
    const meta = document.querySelector('meta[name="viewport"]');
    const apple = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (meta && apple) meta.content += ', maximum-scale=1';
})();

(function () {
    const state = {
        steps: [],
        idx: 0,
        started: false,
        overlay: null,
        card: null,
        highlight: null,
        elTitle: null,
        elBody: null,
        elProgress: null,
        btnPrev: null,
        btnNext: null,
        btnSkip: null,
        sidebarInitiallyOpen: null,
        _onResize: null,
        _onScroll: null
    };

    function $(sel) { return document.querySelector(sel); }

    function buildSteps() {
        state.steps = [
            {
                title: 'Nymchat Tutorial',
                body: 'A quick look around. You can skip anytime, and ask @Nymbot or use /help in any channel to learn more.',
                selector: null
            },
            {
                title: 'Save your keys',
                body: 'There is no email or password reset, so lost keys cannot be recovered. Tap your name in the menu to see these again.',
                selector: null,
                keys: true
            },
            {
                title: 'Your Nym',
                body: 'Tap here to edit your nickname, avatar, bio and Bitcoin lightning address, see your keys, or log out. In an emergency, hold it for 2 seconds to wipe everything and log out.',
                selector: '.nym-display',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Main Menu',
                body: 'Get message styles and nickname flair in the Shop, and change the theme, privacy and much more in Settings.',
                selector: (window.innerWidth > 1024 ? '.header-actions' : '.sidebar-actions'),
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Channels',
                body: 'Public chats, by topic or by place. Search to find one, or long-press one to favorite it to the top or hide it.',
                selector: '#channelList',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Explore Geohash',
                body: 'Tap the globe to find location channels on a world map and see where people are chatting.',
                selector: '.discover-icon',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Private Messages',
                body: 'End-to-end encrypted chats with one person or a group. Tap + to start one.',
                selector: '#pmList',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Active Nyms',
                body: 'See who is around right now. Tap a nym to message them and more.',
                selector: '#userList',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Connection',
                body: 'Shows whether you are online and how many relays you are connected to. Tap it to see network stats such as speed, events and data used.',
                selector: '.sidebar-footer .status-indicator',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Bluetooth mesh',
                body: 'Tap here to open the mesh page. Turn it on to chat with people around you, even without internet.',
                selector: '#meshStatusRow',
                onBefore: ensureSidebarOpenOnMobile
            },
            {
                title: 'Messages',
                body: 'Long-press a message to react, reply, translate and more, or to edit and delete your own. Tap a nickname to message, mention, zap or block someone.',
                selector: '#messagesContainer',
                onBefore: ensureSidebarClosedOnMobile
            },
            {
                title: 'Say something',
                body: 'Type your message here, add photos, GIFs or emoji, or type /help to see every command.',
                selector: '.input-container',
                onBefore: ensureSidebarClosedOnMobile,
                final: true
            }
        ];
    }

    function ensureSidebarOpenOnMobile() {
        if (window.innerWidth > 1024) return Promise.resolve();

        const sidebar = $('#sidebar');
        const overlay = $('#mobileOverlay');
        if (!sidebar) return Promise.resolve();

        if (sidebar.classList.contains('open')) return Promise.resolve();

        sidebar.classList.add('open');
        overlay && overlay.classList.add('active');

        return new Promise((resolve) => {
            let settled = false;

            const done = () => {
                if (settled) return;
                settled = true;
                sidebar.removeEventListener('transitionend', onEnd);
                clearTimeout(timer);
                setTimeout(() => resolve(), 30);
            };

            const onEnd = (e) => {
                if (e.propertyName === 'transform') {
                    done();
                }
            };

            sidebar.addEventListener('transitionend', onEnd, { once: true });
            // Fallback timeout in case transitionend doesn't fire.
            const timer = setTimeout(done, 400);
        });
    }

    function ensureSidebarClosedOnMobile() {
        if (window.innerWidth > 1024) return Promise.resolve();

        const sidebar = $('#sidebar');
        const overlay = $('#mobileOverlay');
        if (!sidebar) return Promise.resolve();

        if (!sidebar.classList.contains('open')) {
            overlay && overlay.classList.remove('active');
            return Promise.resolve();
        }

        sidebar.classList.remove('open');
        overlay && overlay.classList.remove('active');

        return new Promise((resolve) => {
            let settled = false;

            const done = () => {
                if (settled) return;
                settled = true;
                sidebar.removeEventListener('transitionend', onEnd);
                clearTimeout(timer);
                setTimeout(() => resolve(), 30);
            };

            const onEnd = (e) => {
                if (e.propertyName === 'transform') {
                    done();
                }
            };

            sidebar.addEventListener('transitionend', onEnd, { once: true });
            const timer = setTimeout(done, 400);
        });
    }

    function restoreSidebarAfterTutorial() {
        if (window.innerWidth <= 1024) {
            const sidebar = $('#sidebar');
            const overlay = $('#mobileOverlay');
            if (!sidebar) return;

            const initiallyOpen = !!state.sidebarInitiallyOpen;
            const currentlyOpen = sidebar.classList.contains('open');

            if (initiallyOpen && !currentlyOpen) {
                sidebar.classList.add('open');
                overlay && overlay.classList.add('active');
            } else if (!initiallyOpen && currentlyOpen) {
                sidebar.classList.remove('open');
                overlay && overlay.classList.remove('active');
            }
        }
    }

    function getTargetEl(step) {
        if (!step.selector) return null;
        if (typeof step.selector === 'function') {
            const resolvedSelector = step.selector();
            return resolvedSelector ? $(resolvedSelector) : null;
        }
        return $(step.selector) || null;
    }

    function targetShown(target) {
        if (!target || !target.getBoundingClientRect) return false;
        const rect = target.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function positionStep() {
        const step = state.steps[state.idx];
        const target = getTargetEl(step);
        const highlight = state.highlight;
        const card = state.card;

        highlight.style.display = 'none';
        card.parentElement?.classList.toggle('no-target', !target);
        const ov = card.parentElement ? getComputedStyle(card.parentElement) : null;
        const inset = (k) => (ov ? parseFloat(ov[k]) || 0 : 0);
        const minTop = 12 + inset('paddingTop');
        const maxBottom = window.innerHeight - 12 - inset('paddingBottom');
        const minLeft = 12 + inset('paddingLeft');
        const maxRight = window.innerWidth - 12 - inset('paddingRight');

        if (target && target.getBoundingClientRect) {
            const rect = target.getBoundingClientRect();

            const fullyOutVert = rect.bottom < 0 || rect.top > window.innerHeight;
            const fullyOutHorz = rect.right < 0 || rect.left > window.innerWidth;
            if (fullyOutVert || fullyOutHorz) {
                try {
                    target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                } catch (_) { }
                setTimeout(positionStep, 250);
                return;
            }

            const pad = 8;
            const hlLeft = Math.max(8, rect.left - pad);
            const hlTop = Math.max(8, rect.top - pad);
            const hlWidth = Math.min(window.innerWidth - hlLeft - 8, rect.width + pad * 2);
            const hlHeight = Math.min(window.innerHeight - hlTop - 8, rect.height + pad * 2);

            highlight.style.display = 'block';
            highlight.style.left = `${hlLeft}px`;
            highlight.style.top = `${hlTop}px`;
            highlight.style.width = `${hlWidth}px`;
            highlight.style.height = `${hlHeight}px`;

            card.style.visibility = 'hidden';
            card.style.left = '12px';
            card.style.top = '12px';

            requestAnimationFrame(() => {
                const cRect = card.getBoundingClientRect();
                const spaceBelow = maxBottom - rect.bottom;
                const spaceAbove = rect.top - minTop;

                let top;
                if (spaceBelow > cRect.height + 16) {
                    top = rect.bottom + 12;
                } else if (spaceAbove > cRect.height + 16) {
                    top = rect.top - cRect.height - 12;
                } else {
                    top = Math.min(maxBottom - cRect.height, Math.max(minTop, rect.bottom + 12));
                }

                let left = rect.left + (rect.width - cRect.width) / 2;
                left = Math.max(minLeft, Math.min(left, maxRight - cRect.width));
                top = Math.max(minTop, Math.min(top, maxBottom - cRect.height));

                card.style.left = `${left}px`;
                card.style.top = `${top}px`;
                card.style.visibility = 'visible';
            });
        } else {
            highlight.style.display = 'none';
            card.style.visibility = 'hidden';
            requestAnimationFrame(() => {
                const cRect = card.getBoundingClientRect();
                const left = Math.max(minLeft, Math.min((window.innerWidth - cRect.width) / 2, maxRight - cRect.width));
                const top = Math.max(minTop, Math.min((window.innerHeight - cRect.height) / 2, maxBottom - cRect.height));
                card.style.left = `${left}px`;
                card.style.top = `${top}px`;
                card.style.visibility = 'visible';
            });
        }
    }

    // The nsec and nympq1 code on the keys step; signer logins only have a recovery code to show.
    function renderKeys(show) {
        const panel = document.getElementById('tutorialKeys');
        if (!panel) return;
        const nsecRow = document.getElementById('tutorialNsecRow');
        const pqRow = document.getElementById('tutorialPqRow');
        const note = document.getElementById('tutorialKeysNote');
        const nsecInput = document.getElementById('tutorialNsecValue');
        const pqInput = document.getElementById('tutorialPqValue');

        let nsec = '';
        try {
            if (show && window.nym && nym.privkey && window.NostrTools) {
                nsec = window.NostrTools.nip19.nsecEncode(nym.privkey);
            }
        } catch (_) { nsec = ''; }
        let code = '';
        try {
            if (show && window.nym && typeof nym.pqRootCode === 'function') code = nym.pqRootCode() || '';
            if (code && typeof nym.dismissPqRootReveal === 'function') nym.dismissPqRootReveal();
        } catch (_) { code = ''; }

        clearTimeout(state._keysTimer);
        if (!show || (!nsec && !code)) {
            panel.classList.add('nm-hidden');
            if (nsecInput) nsecInput.value = '';
            if (pqInput) pqInput.value = '';
            if (show) waitForKeys();
            return;
        }
        // A fresh account mints its root while the tour is already up.
        if (!code) waitForKeys();

        panel.classList.remove('nm-hidden');
        nsecRow.classList.toggle('nm-hidden', !nsec);
        pqRow.classList.toggle('nm-hidden', !code);
        if (nsecInput) { nsecInput.value = nsec; nsecInput.type = 'password'; }
        if (pqInput) { pqInput.value = code; pqInput.type = 'password'; }
        const eye = (id) => { const b = document.getElementById(id); if (b) b.textContent = 'Show'; };
        eye('tutorialNsecEye'); eye('tutorialPqEye');
        if (note) {
            note.textContent = nsec && code
                ? 'Save both now and keep them together. The nsec is your identity; the nympq1… code is what lets another device read your quantum-resistant messages. Nobody can send them back to you.'
                : (code
                    ? 'Your signer holds the private key, so there is no nsec to show here. Save this nympq1… recovery code — it is what lets another device read your quantum-resistant messages, and nobody can send it back to you.'
                    : 'Save this now. It is your identity, and nobody can send it back to you.');
        }
    }

    function waitForKeys() {
        if ((state._keysTries = (state._keysTries || 0) + 1) > 20) return;
        state._keysTimer = setTimeout(() => {
            if (!state.started) return;
            const step = state.steps[state.idx];
            if (step && step.keys) renderKeys(true);
        }, 1000);
    }

    function wireKeyButtons() {
        const pair = (eyeId, copyId, inputId) => {
            const eye = document.getElementById(eyeId);
            const copy = document.getElementById(copyId);
            const input = document.getElementById(inputId);
            if (!eye || !copy || !input) return;
            eye.onclick = () => {
                input.type = input.type === 'password' ? 'text' : 'password';
                eye.textContent = input.type === 'password' ? 'Show' : 'Hide';
            };
            copy.onclick = () => {
                if (!input.value) return;
                window.copySecretToClipboard(input.value).then(() => {
                    const orig = copy.textContent;
                    copy.textContent = 'Copied!';
                    setTimeout(() => { copy.textContent = orig; }, 1500);
                }).catch(() => { });
            };
        };
        pair('tutorialNsecEye', 'tutorialNsecCopy', 'tutorialNsecValue');
        pair('tutorialPqEye', 'tutorialPqCopy', 'tutorialPqValue');
    }

    function renderStep() {
        const step = state.steps[state.idx];

        const updateAndPosition = () => {
            state.elTitle.textContent = step.title || 'Nymchat';
            state.elBody.textContent = step.body || '';
            renderKeys(!!step.keys);
            state.elProgress.textContent = `Step ${state.idx + 1} of ${state.steps.length}`;

            state.btnPrev.disabled = state.idx === 0;
            state.btnNext.textContent = (step.final || state.idx === state.steps.length - 1) ? 'Done' : 'Next';

            // Swap in cached translations immediately so there's no flash of English.
            try {
                if (window.nym && typeof nym.i18nApplyNow === 'function') nym.i18nApplyNow(state.card);
            } catch (_) { }

            positionStep();
        };

        if (step.onBefore && typeof step.onBefore === 'function') {
            try {
                const maybe = step.onBefore();
                if (maybe && typeof maybe.then === 'function') {
                    return maybe.then(updateAndPosition);
                }
            } catch (_) {
            }
        }
        updateAndPosition();
    }

    function nextStep() {
        const last = state.steps.length - 1;
        if (state.idx >= last) {
            endTutorial(true);
            return;
        }
        state.idx++;
        skipIfTargetMissingForward();
    }

    function prevStep() {
        if (state.idx <= 0) {
            renderStep();
            return;
        }
        state.idx--;
        skipIfTargetMissingBackward();
    }

    function skipIfTargetMissingForward() {
        let guard = 0;
        while (guard++ < state.steps.length) {
            const step = state.steps[state.idx];
            const target = getTargetEl(step);
            if (!step.selector || targetShown(target)) break;
            if (state.idx >= state.steps.length - 1) break;
            state.idx++;
        }
        renderStep();
    }

    function skipIfTargetMissingBackward() {
        let guard = 0;
        while (guard++ < state.steps.length) {
            const step = state.steps[state.idx];
            const target = getTargetEl(step);
            if (!step.selector || targetShown(target)) break;
            if (state.idx <= 0) break;
            state.idx--;
        }
        renderStep();
    }

    function startTutorial() {
        if (state.started) return;
        if (tourSeen() && !state.forced) return;
        if (!screenClear()) {
            startWhenClear();
            return;
        }

        buildSteps();

        try {
            if (window.nym && typeof nym.i18nPrioritize === 'function' && Array.isArray(state.steps)) {
                const strings = [];
                state.steps.forEach(s => { if (s.title) strings.push(s.title); if (s.body) strings.push(s.body); });
                nym.i18nPrioritize(strings);
            }
        } catch (_) { }

        state.overlay = document.getElementById('tutorialOverlay');
        state.card = document.getElementById('tutorialCard');
        state.highlight = document.getElementById('tutorialHighlight');
        state.elTitle = document.getElementById('tutorialTitle');
        state.elBody = document.getElementById('tutorialBody');
        state.elProgress = document.getElementById('tutorialProgress');
        state.btnPrev = document.getElementById('tutorialPrevBtn');
        state.btnNext = document.getElementById('tutorialNextBtn');
        state.btnSkip = document.getElementById('tutorialSkipBtn');

        state.sidebarInitiallyOpen = document.getElementById('sidebar')?.classList.contains('open');

        state.overlay.classList.add('active');
        state.overlay.style.display = 'flex';
        state.overlay.removeAttribute('aria-hidden');
        state.started = true;
        state.idx = 0;

        state.btnPrev.onclick = prevStep;
        state.btnNext.onclick = () => {
            const isFinal = state.idx === state.steps.length - 1 || state.steps[state.idx].final;
            if (isFinal) endTutorial(true);
            else nextStep();
        };
        state.btnSkip.onclick = () => endTutorial(true);
        wireKeyButtons();
        state._onResize = () => positionStep();
        state._onScroll = () => positionStep();
        window.addEventListener('resize', state._onResize);
        window.addEventListener('scroll', state._onScroll, true);
        document.addEventListener('keydown', keyHandler);

        renderStep();
    }

    function keyHandler(e) {
        if (!state.started) return;
        if (e.key === 'Escape') {
            endTutorial(true);
        } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
            state.btnNext.click();
        } else if (e.key === 'ArrowLeft') {
            state.btnPrev.click();
        }
    }

    function endTutorial(markSeen) {
        if (state.overlay && state.overlay.contains(document.activeElement)) {
            document.activeElement.blur();
        }
        state.overlay?.classList.remove('active');
        if (state.overlay) {
            state.overlay.style.display = 'none';
            state.overlay.setAttribute('aria-hidden', 'true');
        }
        if (state.highlight) state.highlight.style.display = 'none';
        state._keysTries = 0;
        renderKeys(false);

        // Synced so other devices won't re-prompt.
        if (markSeen) {
            try { localStorage.setItem('nym_tutorial_seen', 'true'); } catch (_) { }
            try { if (typeof nostrSettingsSave === 'function') nostrSettingsSave(); } catch (_) { }
        }

        window.removeEventListener('resize', state._onResize);
        window.removeEventListener('scroll', state._onScroll, true);
        document.removeEventListener('keydown', keyHandler);

        restoreSidebarAfterTutorial();

        state.started = false;
    }

    // Every step string, so i18n can pre-translate the lazily rendered tour.
    window.nymTutorialStrings = function () {
        try {
            buildSteps();
            const out = [];
            (state.steps || []).forEach(s => { if (s.title) out.push(s.title); if (s.body) out.push(s.body); });
            return out;
        } catch (_) { return []; }
    };

    function tourSeen() {
        try {
            return !!(window.NymAccounts && typeof window.NymAccounts.tutorialSeen === 'function' ? window.NymAccounts.tutorialSeen((k) => localStorage.getItem(k)) : localStorage.getItem('nym_tutorial_seen') === 'true');
        } catch (_) { return false; }
    }

    function screenClear() {
        if (document.hidden) return false;
        if (document.getElementById('setupModal')?.classList.contains('active')) return false;
        try {
            if (window.nym && typeof nym._etTopDialog === 'function' && nym._etTopDialog()) return false;
            if (window.nym && typeof nym._pqComposerBusy === 'function' && nym._pqComposerBusy()) return false;
        } catch (_) { }
        return true;
    }

    function startWhenClear() {
        clearTimeout(state._clearTimer);
        state._clearTimer = setTimeout(() => startTutorial(), 700);
    }

    window.maybeStartTutorial = function (force = false) {
        if (state.started) return;
        state.forced = !!force;
        if (!force && tourSeen()) return;
        clearTimeout(state._clearTimer);
        state._clearTimer = setTimeout(() => startTutorial(), 300);
    };
})();

class NYM {
    // NYM methods live in js/modules/*, attached via Object.assign and loaded by index.html in dependency order.

    constructor() {
        this.relayPool = new Map();
        this._initRelayTransportMode();
        this.poolSockets = [];
        this.poolSocket = null;
        this.poolConnectedRelays = [];
        this.poolRelayTypes = {};
        this.poolReady = false;
        this._poolReconnecting = false;
        this._poolReconnectRetries = 0;
        this.RELAYS_PER_WORKER = 50;
        this.blacklistedRelays = new Set();
        this.relayStats = {
            eventsPerRelay: new Map(),
            bytesReceived: 0,
            latencyPerRelay: new Map(),
            throughputHistory: [],
            eventsThisSecond: 0,
            totalEvents: 0,
            startTime: Date.now()
        };
        this._relayStatsInterval = null;
        this._relayStatsAnimFrame = null;
        this.writeOnlyRelays = new Set(['wss://sendit.nosflare.com']);
        this.defaultRelays = [
            'wss://sendit.nosflare.com',
            'wss://relay.nymchat.app',
            'wss://relay.damus.io',
            'wss://offchain.pub',
            'wss://relay.primal.net',
            'wss://nos.lol',
            'wss://relay.coinos.io',
            'wss://relay.snort.social',
            'wss://relay.nostr.net',
            'wss://nostr-pub.wellorder.net',
            'wss://relay1.nostrchat.io',
            'wss://nostr-01.yakihonne.com',
            'wss://nostr-02.yakihonne.com',
            'wss://relay.satlantis.io',
            'wss://relay.fountain.fm',
            'wss://nostr.mom',
            'wss://relay.ditto.pub',
            'wss://nostr.bitcoiner.social',
            'wss://nostr.data.haus'
        ];
        this.geoRelays = [];
        this.geoRelayConnections = new Map();
        this.currentGeoRelays = new Set();
        this.geoRelayCount = 5;
        this.allRelayUrls = new Set(this.defaultRelays);
        this._geoRelaysReady = this.fetchGeoRelays();
        this.pendingConnections = new Map();
        this.relayList = [];
        this.maxRelaysForReq = 1000;
        this.relayTimeout = 2000;
        this.eventDeduplication = new Map();
        this._shardLastSeenAt = new Map();
        this._eventTimeCeilings = new Map();
        this._reconnectingShards = new Set();
        this._poolEventBaselines = new Map();
        this.reconnectingRelays = new Set();
        this.blacklistedRelays = new Set();
        this.blacklistTimestamps = new Map();
        this.blacklistDuration = 120000;
        this.pubkey = null;
        this.privkey = null;
        this.nym = null;
        this.pendingSettingsTransfers = [];
        this.dismissedTransferEvents = new Set(JSON.parse(localStorage.getItem('nym_dismissed_transfers') || '[]'));
        this.powDifficulty = 16;
        this.enablePow = false;
        this.appVerifiedFilter = normalizeAppVerifiedFilter(localStorage.getItem('nym_app_verified_filter'));
        this.filterPacks = normalizeFilterPacks(localStorage.getItem('nym_filter_packs'));
        this.nymchatPowFloor = 16;
        this.nymchatVouches = new Set();
        this._lastVouchPublishAt = 0;
        this.spamFilterEnabled = localStorage.getItem('nym_spam_filter_enabled') !== 'false';
        this.spamFilterAggressive = localStorage.getItem('nym_spam_filter_aggressive') !== 'false';
        this.firstMsgFilter = localStorage.getItem('nym_first_msg_filter') !== 'false';
        this.connectionMode = 'ephemeral';
        this.currentChannel = 'nymchat';
        this.currentGeohash = '';
        this.currentPM = null;
        this.navigationHistory = [];
        this.navigationIndex = -1;
        this._navigating = false;
        try { history.replaceState({ _nym_nav: -1 }, ''); } catch { }
        this.messages = new Map();
        this._msgSeq = 0;
        this.channelDOMCache = new Map();
        this.virtualScroll = {
            windowSize: 100,
            currentStartIndex: 0,
            currentEndIndex: 0,
            suppressAutoScroll: false
        };

        this.userScrolledUp = false;
        this._scrollRAF = null;
        this.pmMessages = new Map();
        this.processedPMEventIds = new Set();
        // Session-scoped and deliberately never persisted; see _noteWrapDecrypted.
        this._decryptedWrapIds = new Set();
        this.deletedEventIds = new Set();
        this._pendingDeletions = new Map();
        this.editedMessages = new Map();
        this.pendingEdit = null;
        this.pendingDMs = new Map();
        this.dmRetryInterval = null;
        this.dmRetryCheckMs = 5000;
        this.dmRetryMaxAttempts = 3;
        this.processedMessageEventIds = new Set();
        this.lastPMSyncTime = Math.floor(Date.now() / 1000) - 604800;
        this.bitchatUsers = new Set();
        this.nymUsers = new Set();
        // pubkey -> { pk: Uint8Array, exp, epoch } from kind-30078 'nym-pq' announcements; see js/modules/pq.js.
        this.pqKeys = new Map();
        this.users = new Map();
        this.channelUsers = new Map();
        this.channels = new Map();
        this.pmConversations = new Map();
        this.groupConversations = new Map();
        this.groupEphemeralKeys = new Map();
        this.EPHEMERAL_PREV_KEYS_MAX = 30;
        this.GROUP_META_PIGGYBACK_WINDOW = 7 * 24 * 60 * 60;
        this.MAX_GROUP_MEMBERS = 100;
        // After this long offline, peers' rotating ephemeral keys may have expired off relays, so re-exchange them.
        this.GROUP_RESYNC_OFFLINE_GAP_SEC = 3 * 24 * 60 * 60;
        this.GROUP_RESYNC_COOLDOWN_SEC = 24 * 60 * 60;
        this.GROUP_ADMIT_BACKOFF_MS = 4000;
        this.GROUP_RESYNC_JITTER_MS = 120000;
        this.GROUP_ROSTER_REPAIR_COOLDOWN_MS = 300000;
        this.MAX_SOCKET_QUEUE = 2048;
        this.GROUP_REACTION_BATCH_MS = 1500;
        this.MAX_PM_DEPOSIT_QUEUE = Math.max(600, this.MAX_GROUP_MEMBERS * 3);
        this.PM_DEPOSIT_FLUSH_MS = 4000;
        this.PM_DEPOSIT_FLUSH_JITTER_MS = 1500;
        this.PM_DEPOSIT_BACKLOG_MS = 600;
        this.PM_DEPOSIT_BATCH_MIN = 40;
        this.PM_DEPOSIT_BATCH_MAX = 100;
        this._ephemeralSubIds = [];
        this._dmCatchupReady = Promise.resolve();
        this.currentGroup = null;
        this._newPMRecipients = [];
        this.groupMessageReaders = new Map();
        this.channelMessageReaders = new Map();
        this._msgVerifyStatus = new Map();
        this._unfurlCache = new Map();
        this.unreadCounts = new Map();
        this.channelLastRead = new Map();
        this.channelLastActivity = new Map();
        const defineLazy = (prop, build) => {
            let value;
            Object.defineProperty(this, prop, {
                configurable: true,
                enumerable: true,
                get() { if (value === undefined) value = build(); return value; },
                set(v) { value = v; }
            });
        };
        const lazyStoredSet = (key) => () => {
            try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); }
            catch (_) { return new Set(); }
        };
        const lazyStoredMap = (key) => () => {
            try { return new Map(Object.entries(JSON.parse(localStorage.getItem(key) || '{}'))); }
            catch (_) { return new Map(); }
        };
        defineLazy('blockedUsers', lazyStoredSet('nym_blocked'));
        defineLazy('friends', lazyStoredSet('nym_friends'));
        defineLazy('blockedKeywords', lazyStoredSet('nym_blocked_keywords'));
        defineLazy('blockedChannels', lazyStoredSet('nym_blocked_channels'));
        this.discoveredGeohashes = new Set();
        this.channelSubscriptions = new Map();
        this.channelLoadedFromRelays = new Set();
        this.appRelay = 'wss://relay.nymchat.app';
        this.APP_RELAY_ONLY_CHANNEL = 'nymchat';
        this.APP_RELAY_ONLY_KINDS = new Set([23333, 7, 30078, 24420, 24421]);
        this.settings = this.loadSettings();
        if (this.settings.textSize && this.settings.textSize !== 15) {
            document.documentElement.style.setProperty('--user-text-size', this.settings.textSize + 'px');
        }
        applyTransparency(this.settings.transparencyEnabled === true);
        applyColumnsWallpaper(this.settings.columnsWallpaper === true);
        this.channelSubscriptionBatchSize = 15;
        this.channelMessageLimit = 1000;
        // 24h window matching the D1 channel-get floor and relay `since`; older local history is pruned.
        this.channelHistoryMaxAgeMs = 24 * 60 * 60 * 1000;
        this.channelPageSize = 50;
        this.channelLoadMoreSize = 50;
        this.channelWindowSize = 150;
        this.channelRenderedStart = new Map();
        this.channelWindowEnd = new Map();
        this.pmStorageLimit = 1000;
        this.pmPageSize = 50;
        this.pmLoadMoreSize = 50;
        this.pmRenderedStart = new Map();
        this.channelDomNodeLimit = 200;
        this.pmDomNodeLimit = 200;
        this.pinnedLandingChannel = this.settings.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };
        if (this.settings.groupChatPMOnlyMode) {
            this.currentChannel = null;
            this.currentGeohash = null;
        } else if (this.pinnedLandingChannel.type === 'geohash' && this.pinnedLandingChannel.geohash) {
            this.currentChannel = this.pinnedLandingChannel.geohash;
            this.currentGeohash = this.pinnedLandingChannel.geohash;
        } else {
            this.currentChannel = 'nymchat';
            this.currentGeohash = 'nymchat';
        }
        this.commandHistory = [];
        this.historyIndex = -1;
        this.pendingQuote = null;
        this.connected = false;
        this.initialConnectionInProgress = false;
        this.messageQueue = [];
        this.autocompleteIndex = -1;
        this.channelAutocompleteIndex = -1;
        this.commandPaletteIndex = -1;
        this.gifPicker = null;
        this.gifSearchTimeout = null;
        // Public client-side Giphy key (G-rated GIF search/trending only); ignore in secret scans.
        this.giphyApiKey = 'G6neFEExTMBM0h3hM2QjQg4vG8jMMLa9';
        this.emojiAutocompleteIndex = -1;
        this.commonGeohashes = ['nymchat', '9q', 'w2', 'dr5r', '9q8y', 'u4pr', 'gcpv', 'f2m6', 'xn77', 'tjm5'];
        this.userJoinedChannels = new Set(this.loadUserJoinedChannels());
        this.inPMMode = false;
        this.geohashRegex = /^[0-9bcdefghjkmnpqrstuvwxyz]{1,12}$/;
        defineLazy('pinnedChannels', lazyStoredSet('nym_pinned_channels'));
        defineLazy('hiddenChannels', lazyStoredSet('nym_hidden_channels'));
        this.hideNonPinned = false;
        this.reactions = new Map();
        this.reactionLastAction = new Map();
        this.reactionToggleTracker = new Map();
        this.actionCommandTracker = { timestamps: [], cooldownUntil: 0 };
        this.failedRelays = new Map();
        this.relayRetryDelay = 2 * 60 * 1000;
        this.previouslyConnectedRelays = new Set();
        this.floodTracking = new Map();
        this.nymchatPubkeys = new Set();
        this.pubkeyMsgIds = new Map();
        this.trustedPubkeys = new Set();
        this.activeReactionPicker = null;
        this.activeReactionPickerButton = null;
        this.contextMenuTarget = null;
        this.contextMenuData = null;
        this.p2pConnections = new Map();
        this.p2pDataChannels = new Map();
        this.p2pFileOffers = new Map();
        this.p2pActiveTransfers = new Map();
        this.p2pPendingFiles = new Map();
        this.p2pReceivedChunks = new Map();
        this.p2pSignalingSubscriptions = new Set();
        this.p2pIceServers = [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
            { urls: 'stun:stun.cloudflare.com:3478' }
        ];
        this.P2P_SIGNALING_KIND = 25051;
        this.P2P_FILE_STATUS_KIND = 25052;
        this.CALL_SIGNALING_KIND = 25053;
        this.FRIEND_PRESENCE_KIND = 25054;
        this.friendsSharingStatus = new Set();
        this.activeCall = null;
        this.incomingCall = null;
        this.PRESENCE_KIND = 30078;
        this.POLL_KIND = 30078;
        this.POLL_VOTE_KIND = 30078;
        this.polls = new Map();
        this.pendingPollVotes = new Map();
        this.processedPollVoteIds = new Set();
        this.P2P_CHUNK_SIZE = 16384;
        this.p2pUnseededOffers = new Set();
        this.torrentClient = null;
        this.torrentSeeds = new Map();
        this.awayMessages = new Map();
        this.statusHiddenUsers = new Set();
        this.typingUsers = new Map();
        this._typingThrottleTime = 0;
        this._typingSendInterval = 12000;
        this._typingExpireMs = 15000;
        this._typingExpireMax = 30000;
        this._typingStartDebounce = 1500;
        this._typingStopDelay = 4000;
        this._typingStopTimer = null;
        this.notificationHistory = this._loadNotificationHistory();
        this.seenNotificationKeys = this._loadSeenNotificationKeys();
        this.notificationLastReadTime = parseInt(localStorage.getItem('nym_notification_last_read') || '0');
        this._lastSettingsSyncTs = parseInt(localStorage.getItem('nym_last_settings_sync_ts') || '0', 10) || 0;
        this.notificationsEnabled = localStorage.getItem('nym_notifications_enabled') !== 'false';
        this.groupNotifyMentionsOnly = localStorage.getItem('nym_group_notify_mentions_only') === 'true';
        this.threadNotifyMentionsOnly = localStorage.getItem('nym_thread_notify_mentions_only') === 'true';
        this.notifyFriendsOnly = localStorage.getItem('nym_notify_friends_only') === 'true';
        defineLazy('closedPMs', lazyStoredSet('nym_closed_pms'));
        defineLazy('leftGroups', lazyStoredSet('nym_left_groups'));
        defineLazy('closedPMTimes', lazyStoredMap('nym_closed_pm_times'));
        defineLazy('pmQuietReopens', lazyStoredMap('nym_pm_quiet_reopens'));
        defineLazy('leftGroupTimes', lazyStoredMap('nym_left_group_times'));
        this.recentEmojis = [];
        this._customEmojiCacheLoaded = false;
        {
            const ensureEmojiCache = () => {
                if (this._customEmojiCacheLoaded) return;
                this._customEmojiCacheLoaded = true;
                try { this._loadCustomEmojiCache(); } catch (_) { }
            };
            let emojis = null;
            let packs = null;
            Object.defineProperty(this, 'customEmojis', {
                configurable: true,
                enumerable: true,
                get: () => { if (!emojis) emojis = new Map(); ensureEmojiCache(); return emojis; },
                set: (v) => { emojis = v; }
            });
            Object.defineProperty(this, 'customEmojiPacks', {
                configurable: true,
                enumerable: true,
                get: () => { if (!packs) packs = new Map(); ensureEmojiCache(); return packs; },
                set: (v) => { packs = v; }
            });
        }
        this.userEmojiPackRefs = new Set();
        this._userEmojiListTs = 0;
        this.allEmojis = {
            'smileys': ['😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂', '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😗', '☺️', '😚', '😙', '🥲', '😋', '😛', '😜', '🤪', '😝', '🤑', '🤗', '🤭', '🫢', '🫣', '🤫', '🤔', '🫡', '🤐', '🤨', '😐', '😑', '😶', '🫥', '😏', '😒', '🙄', '😬', '🤥', '😌', '😔', '😪', '🤤', '😴', '😷', '🤒', '🤕', '🤢', '🤮', '🤧', '🥵', '🥶', '🥴', '😵', '😵‍💫', '🤯', '🤠', '🥳', '🥸', '😎', '🤓', '🧐', '😕', '🫤', '😟', '☹️', '🙁', '😮', '😯', '😲', '😳', '🥺', '🥹', '😦', '😧', '😨', '😰', '😥', '😢', '😭', '😱', '😖', '😣', '😞', '😓', '😩', '😫', '🥱', '😤', '😡', '😠', '🤬', '😈', '👿', '💀', '☠️', '💩', '🤡', '👹', '👺', '👻', '👽', '👾', '🤖', '🎃', '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾'],
            'people': ['👶', '🧒', '👦', '👧', '🧑', '👱', '👨', '🧔', '👩', '🧓', '👴', '👵', '🙍', '🙎', '🙅', '🙆', '💁', '🙋', '🧏', '🙇', '🤦', '🤷', '👮', '🕵️', '💂', '🥷', '👷', '🫅', '🤴', '👸', '👳', '👲', '🧕', '🤵', '👰', '🤰', '🫃', '🫄', '🤱', '👼', '🎅', '🤶', '🦸', '🦹', '🧙', '🧚', '🧛', '🧜', '🧝', '🧞', '🧟', '🧌', '💆', '💇', '🚶', '🧍', '🧎', '🏃', '💃', '🕺', '🕴️', '👯', '🧖', '🧗', '🤸', '🏌️', '🏇', '⛷️', '🏂', '🏋️', '🤼', '🤽', '🤾', '🤺', '⛹️', '🧘', '🛀', '🛌', '👭', '👫', '👬', '💏', '💑', '👪', '👨‍👩‍👦', '👨‍👩‍👧', '👨‍👩‍👧‍👦', '👨‍👩‍👦‍👦', '👨‍👩‍👧‍👧', '🗣️', '👤', '👥', '🫂'],
            'gestures': ['👍', '👎', '👌', '🤌', '🤏', '✌️', '🤞', '🫰', '🤟', '🤘', '🤙', '👈', '👉', '👆', '🖕', '👇', '☝️', '🫵', '👋', '🤚', '🖐️', '✋', '🖖', '🫱', '🫲', '🫳', '🫴', '👏', '🙌', '🫶', '👐', '🤲', '🤝', '🙏', '✍️', '💅', '🤳', '💪', '🦾', '🦿', '🦵', '🦶', '👂', '🦻', '👃', '🧠', '🫀', '🫁', '🦷', '🦴', '👀', '👁️', '👅', '👄', '🫦', '💋'],
            'hearts': ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '❤️‍🔥', '❤️‍🩹', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝', '💟', '♥️'],
            'symbols': ['💯', '💢', '💥', '💫', '💦', '💨', '🕳️', '💣', '💬', '👁️‍🗨️', '🗨️', '🗯️', '💭', '💤', '✨', '🌟', '💫', '⭐', '🌠', '🔥', '☄️', '🎆', '🎇', '🎈', '🎉', '🎊', '🎋', '🎍', '🎎', '🎏', '🎐', '🎑', '🧧', '🎀', '🎁', '🎗️', '🎟️', '🎫', '🔮', '🧿', '🪬', '🎮', '🕹️', '🎰', '🎲', '♟️', '🧩', '🧸', '🪅', '🪩', '🪆', '♠️', '♥️', '♦️', '♣️', '🀄', '🃏', '🔇', '🔈', '🔉', '🔊', '📢', '📣', '📯', '🔔', '🔕', '🎵', '🎶', '🎼', '☮️', '✝️', '☪️', '🕉️', '☸️', '✡️', '🔯', '🕎', '☯️', '☦️', '🛐', '⛎', '♈', '♉', '♊', '♋', '♌', '♍', '♎', '♏', '♐', '♑', '♒', '♓', '🆔', '⚛️', '🉑', '☢️', '☣️', '📴', '📳', '🈶', '🈚', '🈸', '🈺', '🈷️', '✴️', '🆚', '💮', '🉐', '㊙️', '㊗️', '🈴', '🈵', '🈹', '🈲', '🅰️', '🅱️', '🆎', '🆑', '🅾️', '🆘', '❌', '⭕', '🛑', '⛔', '📛', '🚫', '💯', '💢', '♨️', '🚷', '🚯', '🚳', '🚱', '🔞', '📵', '🚭', '❗', '❕', '❓', '❔', '‼️', '⁉️', '🔅', '🔆', '〽️', '⚠️', '🚸', '🔱', '⚜️', '🔰', '♻️', '✅', '🈯', '💹', '❇️', '✳️', '❎', '🌐', '💠', 'Ⓜ️', '🌀', '💤', '🏧', '🚾', '♿', '🅿️', '🛗', '🈳', '🈂️', '🛂', '🛃', '🛄', '🛅', '🚹', '🚺', '🚼', '⚧️', '🚻', '🚮', '🎦', '📶', '🈁', '🔣', 'ℹ️', '🔤', '🔡', '🔠', '🆖', '🆗', '🆙', '🆒', '🆕', '🆓', '0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟', '🔢', '#️⃣', '*️⃣', '⏏️', '▶️', '⏸️', '⏯️', '⏹️', '⏺️', '⏭️', '⏮️', '⏩', '⏪', '⏫', '⏬', '◀️', '🔼', '🔽', '➡️', '⬅️', '⬆️', '⬇️', '↗️', '↘️', '↙️', '↖️', '↕️', '↔️', '↩️', '↪️', '⤴️', '⤵️', '🔀', '🔁', '🔂', '🔄', '🔃', '➕', '➖', '➗', '✖️', '🟰', '♾️', '💲', '💱', '™️', '©️', '®️', '〰️', '➰', '➿', '🔚', '🔙', '🔛', '🔝', '🔜', '✔️', '☑️', '🔘', '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '⚫', '⚪', '🟤', '🔺', '🔻', '🔸', '🔹', '🔶', '🔷', '🔳', '🔲', '▪️', '▫️', '◾', '◽', '◼️', '◻️', '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '⬛', '⬜', '🟫', '🔈', '🔉', '🔊', '🔇', '📣', '📢', '🔔', '🔕', '🃏', '🀄', '🎴', '🔁', '🔂', '🔀'],
            'objects': ['⌚', '📱', '📲', '💻', '⌨️', '🖥️', '🖨️', '🖱️', '🖲️', '🕹️', '🗜️', '💽', '💾', '💿', '📀', '📼', '📷', '📸', '📹', '🎥', '📽️', '🎞️', '📞', '☎️', '📟', '📠', '📺', '📻', '🎙️', '🎚️', '🎛️', '⏱️', '⏲️', '⏰', '🕰️', '⌛', '⏳', '📡', '🔋', '🪫', '🔌', '💡', '🔦', '🕯️', '🪔', '🧯', '🛢️', '💸', '💵', '💴', '💶', '💷', '🪙', '💰', '💳', '🪪', '🧾', '💎', '⚖️', '🪜', '🧰', '🪛', '🔧', '🔨', '⚒️', '🛠️', '⛏️', '🪚', '🔩', '⚙️', '🪤', '⛓️', '🧲', '🔫', '💣', '🧨', '🪓', '🔪', '🗡️', '⚔️', '🛡️', '🚬', '⚰️', '🪦', '⚱️', '🏺', '🔮', '📿', '🧿', '🪬', '💈', '⚗️', '🔭', '🔬', '🕳️', '🩻', '🩹', '🩺', '💊', '💉', '🩸', '🌡️', '🧬', '🦠', '🧫', '🧪', '🏷️', '🔖', '🚽', '🪠', '🚿', '🛁', '🛀', '🪥', '🪒', '🧻', '🧼', '🫧', '🪣', '🧽', '🧴', '🛏️', '🛋️', '🪑', '🚪', '🪞', '🪟', '🧹', '🧺', '🧯', '🛒', '🚬', '⚰️', '⚱️', '🗿', '🪧', '🪪'],
            'clothing': ['👓', '🕶️', '🥽', '🥼', '🦺', '👔', '👕', '👖', '🧣', '🧤', '🧥', '🧦', '👗', '👘', '🥻', '🩱', '🩲', '🩳', '👙', '👚', '👛', '👜', '👝', '🛍️', '🎒', '🩴', '👞', '👟', '🥾', '🥿', '👠', '👡', '🩰', '👢', '👑', '👒', '🎩', '🎓', '🧢', '🪖', '⛑️', '📿', '💄', '💍', '💎', '🪭', '🪮'],
            'nature': ['🐵', '🐒', '🦍', '🦧', '🐶', '🐕', '🦮', '🐕‍🦺', '🐩', '🐺', '🦊', '🦝', '🐱', '🐈', '🐈‍⬛', '🦁', '🐯', '🐅', '🐆', '🐴', '🐎', '🦄', '🦓', '🦌', '🫎', '🦬', '🐮', '🐂', '🐃', '🐄', '🐷', '🐖', '🐗', '🐽', '🐏', '🐑', '🐐', '🐪', '🐫', '🦙', '🦒', '🐘', '🦣', '🦏', '🦛', '🐭', '🐁', '🐀', '🐹', '🐰', '🐇', '🐿️', '🦫', '🦔', '🦇', '🐻', '🐻‍❄️', '🐨', '🐼', '🦥', '🦦', '🦨', '🦘', '🦡', '🐾', '🦃', '🐔', '🐓', '🐣', '🐤', '🐥', '🐦', '🐧', '🕊️', '🦅', '🦆', '🦢', '🦉', '🦤', '🪶', '🦩', '🦚', '🦜', '🪽', '🐦‍⬛', '🪿', '🐸', '🐊', '🐢', '🦎', '🐍', '🐲', '🐉', '🦕', '🦖', '🐳', '🐋', '🐬', '🦭', '🐟', '🐠', '🐡', '🦈', '🐙', '🐚', '🪸', '🪼', '🐌', '🦋', '🐛', '🐜', '🐝', '🪲', '🐞', '🦗', '🪳', '🕷️', '🕸️', '🦂', '🦟', '🪰', '🪱', '🦠', '💐', '🌸', '💮', '🏵️', '🌹', '🥀', '🌺', '🌻', '🌼', '🌷', '🪷', '🌱', '🪴', '🌲', '🌳', '🌴', '🌵', '🌾', '🌿', '☘️', '🍀', '🍁', '🍂', '🍃', '🪹', '🪺', '🍄', '🪨', '🪵'],
            'food': ['🍏', '🍎', '🍐', '🍊', '🍋', '🍌', '🍉', '🍇', '🍓', '🫐', '🍈', '🍒', '🍑', '🥭', '🍍', '🥥', '🥝', '🍅', '🍆', '🥑', '🥦', '🥬', '🥒', '🌶️', '🫑', '🌽', '🥕', '🧄', '🧅', '🥔', '🍠', '🫘', '🥐', '🥯', '🍞', '🫓', '🥖', '🥨', '🧀', '🥚', '🍳', '🧈', '🥞', '🧇', '🥓', '🥩', '🍗', '🍖', '🦴', '🌭', '🍔', '🍟', '🍕', '🫔', '🥪', '🥙', '🧆', '🌮', '🌯', '🫕', '🥗', '🥘', '🫙', '🥫', '🍝', '🍜', '🍲', '🍛', '🍣', '🍱', '🥟', '🦪', '🍤', '🍙', '🍚', '🍘', '🍥', '🥠', '🥮', '🍢', '🍡', '🍧', '🍨', '🍦', '🥧', '🧁', '🍰', '🎂', '🍮', '🍭', '🍬', '🍫', '🍿', '🍩', '🍪', '🌰', '🥜', '🍯', '🥛', '🍼', '🫗', '☕', '🫖', '🍵', '🧃', '🥤', '🧋', '🍶', '🍺', '🍻', '🥂', '🍷', '🥃', '🍸', '🍹', '🧉', '🍾', '🧊', '🥄', '🍴', '🍽️', '🥣', '🥡', '🥢', '🫙'],
            'activities': ['⚽', '🏀', '🏈', '⚾', '🥎', '🎾', '🏐', '🏉', '🥏', '🎱', '🪀', '🏓', '🏸', '🏒', '🏑', '🥍', '🏏', '🪃', '🥅', '⛳', '🪁', '🏹', '🎣', '🤿', '🥊', '🥋', '🎽', '🛹', '🛼', '🛷', '⛸️', '🥌', '🎿', '⛷️', '🏂', '🪂', '🏋️', '🤼', '🤸', '🤺', '🤾', '🏌️', '🏇', '🧘', '🏄', '🏊', '🤽', '🚣', '🧗', '🚴', '🚵', '🎪', '🎭', '🎨', '🎬', '🎤', '🎧', '🎼', '🎹', '🥁', '🪘', '🎷', '🎺', '🪗', '🎸', '🪕', '🎻', '🪈', '🎲', '🎯', '🎳', '🎰', '🧩'],
            'travel': ['🚗', '🚕', '🚙', '🚌', '🚎', '🏎️', '🚓', '🚑', '🚒', '🚐', '🛻', '🚚', '🚛', '🚜', '🦯', '🦽', '🦼', '🛴', '🚲', '🛵', '🏍️', '🛺', '🛞', '🚨', '🚔', '🚍', '🚘', '🚖', '🛞', '🚡', '🚠', '🚟', '🚃', '🚋', '🚞', '🚝', '🚄', '🚅', '🚈', '🚂', '🚆', '🚇', '🚊', '🚉', '✈️', '🛫', '🛬', '🛩️', '💺', '🛰️', '🚀', '🛸', '🚁', '🛶', '⛵', '🚤', '🛥️', '🛳️', '⛴️', '🚢', '⚓', '🪝', '⛽', '🚧', '🚦', '🚥', '🚏', '🗺️', '🗿', '🗽', '🗼', '🏰', '🏯', '🏟️', '🎡', '🎢', '🎠', '⛲', '⛱️', '🏖️', '🏝️', '🏜️', '🌋', '⛰️', '🏔️', '🗻', '🏕️', '🛖', '🏠', '🏡', '🏘️', '🏚️', '🏗️', '🏭', '🏢', '🏬', '🏣', '🏤', '🏥', '🏦', '🏨', '🏪', '🏫', '🏩', '💒', '🏛️', '⛪', '🕌', '🕍', '🛕', '🕋', '⛩️', '🛤️', '🛣️', '🗾', '🎑', '🏞️', '🌅', '🌄', '🌠', '🎇', '🎆', '🌇', '🌆', '🏙️', '🌃', '🌌', '🌉', '🌁'],
            'weather': ['☀️', '🌤️', '⛅', '🌥️', '☁️', '🌦️', '🌧️', '⛈️', '🌩️', '🌨️', '❄️', '☃️', '⛄', '🌬️', '💨', '🌪️', '🌫️', '🌈', '☔', '💧', '🌊', '🔥', '🌙', '🌛', '🌜', '🌚', '🌕', '🌖', '🌗', '🌘', '🌑', '🌒', '🌓', '🌔', '🌍', '🌎', '🌏', '🪐', '⭐', '🌟', '✨', '💫', '☄️'],
            'flags': ['🏳️', '🏴', '🏁', '🚩', '🏳️‍🌈', '🏳️‍⚧️', '🏴‍☠️', '🇺🇸', '🇬🇧', '🇨🇦', '🇦🇺', '🇩🇪', '🇫🇷', '🇯🇵', '🇰🇷', '🇨🇳', '🇮🇳', '🇧🇷', '🇲🇽', '🇪🇸', '🇮🇹', '🇷🇺', '🇸🇪', '🇳🇴', '🇩🇰', '🇫🇮', '🇳🇱', '🇧🇪', '🇦🇹', '🇨🇭', '🇵🇱', '🇺🇦', '🇹🇷', '🇬🇷', '🇵🇹', '🇮🇪', '🇿🇦', '🇳🇬', '🇪🇬', '🇰🇪', '🇦🇷', '🇨🇱', '🇨🇴', '🇵🇪', '🇻🇪', '🇹🇭', '🇻🇳', '🇮🇩', '🇵🇭', '🇲🇾', '🇸🇬', '🇳🇿', '🇸🇦', '🇦🇪', '🇮🇱', '🇵🇰', '🇧🇩', '🇭🇰', '🇹🇼', '🇨🇿', '🇭🇺', '🇷🇴', '🇭🇷', '🇷🇸', '🇧🇬', '🇸🇰', '🇸🇮', '🇱🇹', '🇱🇻', '🇪🇪', '🇮🇸', '🇱🇺', '🇲🇹', '🇨🇾', '🇯🇲', '🇹🇹', '🇧🇸', '🇧🇧', '🇵🇷', '🇨🇺', '🇩🇴', '🇭🇹', '🇵🇦', '🇨🇷', '🇬🇹', '🇭🇳', '🇸🇻', '🇳🇮', '🇧🇴', '🇪🇨', '🇺🇾', '🇵🇾', '🇬🇾']
        };
        this.emojiMap = {
            'grinning': '😀', 'smiley': '😃', 'grin': '😄', 'beaming': '😁', 'laughing': '😆',
            'sweat_smile': '😅', 'rofl': '🤣', 'laugh': '😂', 'slightly_smiling': '🙂', 'upside_down': '🙃',
            'wink': '😉', 'smile': '😊', 'innocent': '😇', 'heart_eyes': '🥰', 'love': '😍',
            'star_struck': '🤩', 'kiss': '😘', 'kissing': '😗', 'relaxed': '☺️', 'kissing_closed': '😚',
            'kissing_smiling': '😙', 'holding_tears': '🥲', 'yum': '😋', 'stuck_out': '😛', 'stuck_out_wink': '😜',
            'zany': '🤪', 'stuck_out_closed': '😝', 'money_face': '🤑', 'hug': '🤗', 'shush': '🤭',
            'peeking': '🫣', 'quiet': '🤫', 'thinking': '🤔', 'salute': '🫡', 'zipper': '🤐',
            'raised_eyebrow': '🤨', 'neutral': '😐', 'expressionless': '😑', 'no_mouth': '😶', 'dotted_face': '🫥',
            'smirk': '😏', 'unamused': '😒', 'eye_roll': '🙄', 'grimace': '😬', 'lying': '🤥',
            'relieved': '😌', 'pensive': '😔', 'sleepy': '😪', 'drool': '🤤', 'sleeping': '😴',
            'mask': '😷', 'thermometer': '🤒', 'bandage': '🤕', 'sick': '🤢', 'vomit': '🤮',
            'sneeze': '🤧', 'hot': '🥵', 'cold': '🥶', 'woozy': '🥴', 'dizzy': '😵',
            'spiral_eyes': '😵‍💫', 'mind_blown': '🤯', 'cowboy': '🤠', 'partying': '🥳', 'disguise': '🥸',
            'cool': '😎', 'nerd': '🤓', 'monocle': '🧐', 'confused': '😕', 'diagonal_mouth': '🫤',
            'worried': '😟', 'frowning': '☹️', 'slightly_frowning': '🙁', 'shocked': '😮', 'surprised': '😯',
            'astonished': '😲', 'flushed': '😳', 'pleading': '🥺', 'face_holding_tears': '🥹', 'anguished': '😧',
            'fearful': '😨', 'anxious': '😰', 'sad': '😥', 'cry': '😢', 'sob': '😭',
            'scream': '😱', 'confounded': '😖', 'persevere': '😣', 'disappointed': '😞', 'sweat': '😓',
            'weary': '😩', 'tired': '😫', 'yawn': '🥱', 'triumph': '😤', 'pouting': '😡',
            'angry': '😠', 'rage': '🤬', 'devil': '😈', 'imp': '👿', 'skull': '💀',
            'skull_crossbones': '☠️', 'poop': '💩', 'clown': '🤡', 'ogre': '👹', 'goblin': '👺',
            'ghost': '👻', 'alien': '👽', 'space_invader': '👾', 'robot': '🤖', 'jack': '🎃',
            'cat_smile': '😺', 'cat_grin': '😸', 'cat_joy': '😹', 'cat_love': '😻', 'cat_smirk': '😼',
            'cat_kiss': '😽', 'cat_scream': '🙀', 'cat_cry': '😿', 'cat_angry': '😾',
            'baby': '👶', 'child': '🧒', 'boy': '👦', 'girl': '👧', 'person': '🧑',
            'blond': '👱', 'man': '👨', 'bearded': '🧔', 'woman': '👩', 'older_person': '🧓',
            'old_man': '👴', 'old_woman': '👵', 'frowning_person': '🙍', 'pouting_person': '🙎', 'no_good': '🙅',
            'ok_person': '🙆', 'tipping': '💁', 'raising_hand': '🙋', 'deaf_person': '🧏', 'bowing': '🙇',
            'facepalm': '🤦', 'shrug': '🤷', 'police_officer': '👮', 'detective': '🕵️', 'guard': '💂',
            'ninja': '🥷', 'construction': '👷', 'royalty': '🫅', 'prince': '🤴', 'princess': '👸',
            'turban': '👳', 'skullcap': '👲', 'headscarf': '🧕', 'tuxedo': '🤵', 'bride': '👰',
            'pregnant': '🤰', 'pregnant_man': '🫃', 'pregnant_person': '🫄', 'breast_feeding': '🤱', 'angel': '👼',
            'santa': '🎅', 'mrs_claus': '🤶', 'superhero': '🦸', 'supervillain': '🦹', 'mage': '🧙',
            'fairy': '🧚', 'vampire': '🧛', 'merperson': '🧜', 'elf': '🧝', 'genie': '🧞',
            'zombie': '🧟', 'troll': '🧌', 'massage': '💆', 'haircut': '💇', 'walking': '🚶',
            'standing': '🧍', 'kneeling': '🧎', 'running': '🏃', 'dancer': '💃', 'man_dancing': '🕺',
            'levitate': '🕴️', 'people_dancing': '👯', 'sauna': '🧖', 'climbing': '🧗', 'cartwheeling': '🤸',
            'golfer': '🏌️', 'horse_racing': '🏇', 'skier': '⛷️', 'snowboarder': '🏂', 'weight_lifter': '🏋️',
            'wrestlers': '🤼', 'water_polo': '🤽', 'handball': '🤾', 'fencer': '🤺', 'basketball_player': '⛹️',
            'meditating': '🧘', 'bath': '🛀', 'sleeping_person': '🛌', 'women_holding_hands': '👭', 'couple': '👫',
            'men_holding_hands': '👬', 'kiss_couple': '💏', 'couple_heart': '💑', 'family': '👪',
            'speaking_head': '🗣️', 'silhouette': '👤', 'silhouettes': '👥', 'people_hugging': '🫂',
            'thumbsup': '👍', 'thumbsdown': '👎', 'ok_hand': '👌', 'pinched': '🤌', 'pinch': '🤏',
            'peace': '✌️', 'crossed': '🤞', 'hand_with_fingers': '🫰', 'rock_on': '🤟', 'metal': '🤘',
            'call': '🤙', 'left': '👈', 'right': '👉', 'up': '👆', 'middle_finger': '🖕',
            'down': '👇', 'point': '☝️', 'point_at_you': '🫵', 'wave': '👋', 'backhand': '🤚',
            'fingers_splayed': '🖐️', 'hand': '✋', 'vulcan': '🖖', 'rightward_hand': '🫱', 'leftward_hand': '🫲',
            'palm_down': '🫳', 'palm_up': '🫴', 'clap': '👏', 'raised': '🙌', 'heart_hands': '🫶',
            'open': '👐', 'palms': '🤲', 'handshake': '🤝', 'pray': '🙏', 'writing': '✍️',
            'nail_polish': '💅', 'selfie': '🤳', 'muscle': '💪', 'mechanical_arm': '🦾', 'mechanical_leg': '🦿',
            'leg': '🦵', 'foot': '🦶', 'ear': '👂', 'hearing_aid': '🦻', 'nose': '👃',
            'brain': '🧠', 'anatomical_heart': '🫀', 'lungs': '🫁', 'tooth': '🦷', 'bone': '🦴',
            'eyes': '👀', 'eye': '👁️', 'tongue': '👅', 'lips': '👄', 'biting_lip': '🫦', 'kiss_mark': '💋',
            'heart': '❤️', 'orange_heart': '🧡', 'yellow_heart': '💛', 'green_heart': '💚',
            'blue_heart': '💙', 'purple_heart': '💜', 'black_heart': '🖤', 'white_heart': '🤍',
            'brown_heart': '🤎', 'heart_on_fire': '❤️‍🔥', 'mending_heart': '❤️‍🩹', 'broken': '💔',
            'exclamation_heart': '❣️', 'two_hearts': '💕', 'revolving': '💞', 'heartbeat': '💓',
            'growing': '💗', 'sparkling': '💖', 'cupid': '💘', 'gift_heart': '💝', 'heart_decoration': '💟',
            '100': '💯', 'anger': '💢', 'boom': '💥', 'dizzy_symbol': '💫', 'sweat_drops': '💦',
            'dash': '💨', 'hole': '🕳️', 'bomb': '💣', 'speech': '💬', 'eye_speech': '👁️‍🗨️',
            'left_speech': '🗨️', 'right_anger': '🗯️', 'thought': '💭', 'zzz': '💤',
            'sparkles': '✨', 'stars': '🌟', 'star': '⭐', 'shooting_star': '🌠', 'fire': '🔥',
            'comet': '☄️', 'fireworks': '🎆', 'sparkler': '🎇', 'balloon': '🎈', 'party': '🎉',
            'tada': '🎊', 'tanabata': '🎋', 'pine': '🎍', 'dolls': '🎎', 'carp_streamer': '🎏',
            'wind_chime': '🎐', 'moon_viewing': '🎑', 'red_envelope': '🧧', 'ribbon': '🎀', 'gift': '🎁',
            'reminder_ribbon': '🎗️', 'ticket': '🎟️', 'admission': '🎫', 'crystal_ball': '🔮', 'nazar': '🧿',
            'hamsa': '🪬', 'gaming': '🎮', 'joystick': '🕹️', 'slot': '🎰', 'dice': '🎲',
            'chess': '♟️', 'puzzle': '🧩', 'teddy': '🧸', 'pinata': '🪅', 'mirror_ball': '🪩',
            'nesting_dolls': '🪆', 'spades': '♠️', 'hearts_suit': '♥️', 'diamonds': '♦️', 'clubs': '♣️',
            'mahjong': '🀄', 'joker': '🃏', 'music': '🎵', 'notes': '🎶', 'musical_score': '🎼',
            'warning': '⚠️', 'check': '✅', 'x': '❌', 'question': '❓', 'exclamation': '❗',
            'bangbang': '‼️', 'interrobang': '⁉️', 'lightning': '⚡', 'trophy': '🏆', 'medal': '🥇',
            'silver_medal': '🥈', 'bronze_medal': '🥉', 'sports_medal': '🏅', 'military_medal': '🎖️',
            'copyright': '©️', 'registered': '®️', 'tm': '™️', 'infinity': '♾️',
            'peace_symbol': '☮️', 'cross': '✝️', 'star_crescent': '☪️', 'om': '🕉️', 'wheel_dharma': '☸️',
            'star_david': '✡️', 'yin_yang': '☯️', 'atom': '⚛️', 'radioactive': '☢️', 'biohazard': '☣️',
            'recycle': '♻️',
            'watch': '⌚', 'phone': '📱', 'calling': '📲', 'computer': '💻', 'keyboard': '⌨️',
            'desktop': '🖥️', 'printer': '🖨️', 'mouse': '🖱️', 'trackball': '🖲️', 'cd': '💿',
            'dvd': '📀', 'vhs': '📼', 'camera': '📷', 'camera_flash': '📸', 'video': '📹',
            'movie': '🎥', 'projector': '📽️', 'film': '🎞️', 'telephone': '☎️', 'pager': '📟',
            'fax': '📠', 'tv': '📺', 'radio': '📻', 'microphone': '🎙️', 'level_slider': '🎚️',
            'control_knobs': '🎛️', 'stopwatch': '⏱️', 'timer': '⏲️', 'alarm': '⏰', 'mantelpiece_clock': '🕰️',
            'hourglass': '⌛', 'hourglass_flowing': '⏳', 'satellite_dish': '📡', 'battery': '🔋', 'low_battery': '🪫',
            'plug': '🔌', 'bulb': '💡', 'flashlight': '🔦', 'candle': '🕯️', 'lamp': '🪔',
            'fire_extinguisher': '🧯', 'oil': '🛢️', 'dollar': '💵', 'yen': '💴', 'euro': '💶',
            'pound': '💷', 'coin': '🪙', 'money_bag': '💰', 'credit_card': '💳', 'id_card': '🪪',
            'receipt': '🧾', 'gem': '💎', 'balance': '⚖️', 'ladder': '🪜', 'toolbox': '🧰',
            'screwdriver': '🪛', 'wrench': '🔧', 'hammer': '🔨', 'hammer_wrench': '🛠️', 'pick': '⛏️',
            'saw': '🪚', 'nut_bolt': '🔩', 'gear': '⚙️', 'mousetrap': '🪤', 'chains': '⛓️',
            'magnet': '🧲', 'gun': '🔫', 'firecracker': '🧨', 'axe': '🪓',
            'knife': '🔪', 'dagger': '🗡️', 'crossed_swords': '⚔️', 'shield': '🛡️', 'coffin': '⚰️',
            'headstone': '🪦', 'urn': '⚱️', 'amphora': '🏺', 'barber': '💈', 'alembic': '⚗️',
            'telescope': '🔭', 'microscope': '🔬', 'xray': '🩻', 'adhesive': '🩹', 'stethoscope': '🩺',
            'pill': '💊', 'syringe': '💉', 'drop_blood': '🩸', 'thermometer_obj': '🌡️', 'dna': '🧬',
            'microbe': '🦠', 'petri': '🧫', 'test_tube': '🧪', 'label': '🏷️', 'bookmark': '🔖',
            'toilet': '🚽', 'plunger': '🪠', 'shower': '🚿', 'bathtub': '🛁', 'toothbrush': '🪥',
            'razor': '🪒', 'roll': '🧻', 'soap': '🧼', 'bubbles': '🫧', 'bucket': '🪣',
            'sponge': '🧽', 'lotion': '🧴', 'bed': '🛏️', 'couch': '🛋️', 'chair': '🪑',
            'door': '🚪', 'mirror': '🪞', 'window': '🪟', 'broom': '🧹', 'basket': '🧺',
            'cart': '🛒', 'moai': '🗿', 'placard': '🪧',
            'book': '📖', 'books': '📚', 'newspaper': '📰', 'scroll': '📜', 'memo': '📝',
            'pencil': '✏️', 'pen': '🖊️', 'paintbrush': '🖌️', 'crayon': '🖍️', 'scissors': '✂️',
            'pushpin': '📌', 'paperclip': '📎', 'link': '🔗', 'lock': '🔒', 'unlock': '🔓',
            'key': '🔑', 'old_key': '🗝️', 'mag': '🔍', 'bell': '🔔', 'no_bell': '🔕',
            'speaker': '🔊', 'mute': '🔇',
            'glasses': '👓', 'sunglasses_obj': '🕶️', 'goggles': '🥽', 'lab_coat': '🥼', 'safety_vest': '🦺',
            'necktie': '👔', 'tshirt': '👕', 'jeans': '👖', 'scarf': '🧣', 'gloves': '🧤',
            'coat': '🧥', 'socks': '🧦', 'dress': '👗', 'kimono': '👘', 'sari': '🥻',
            'swimsuit': '🩱', 'briefs': '🩲', 'shorts': '🩳', 'bikini': '👙', 'blouse': '👚',
            'purse': '👛', 'handbag': '👜', 'pouch': '👝', 'shopping': '🛍️', 'backpack': '🎒',
            'thong_sandal': '🩴', 'shoe': '👞', 'sneaker': '👟', 'hiking_boot': '🥾', 'flat_shoe': '🥿',
            'heel': '👠', 'sandal': '👡', 'ballet': '🩰', 'boot': '👢', 'crown': '👑',
            'womans_hat': '👒', 'top_hat': '🎩', 'graduation': '🎓', 'cap': '🧢', 'helmet': '🪖',
            'rescue_helmet': '⛑️', 'lipstick': '💄', 'ring': '💍',
            'monkey_face': '🐵', 'monkey': '🐒', 'gorilla': '🦍', 'orangutan': '🦧', 'dog': '🐶',
            'dog2': '🐕', 'guide_dog': '🦮', 'service_dog': '🐕‍🦺', 'poodle': '🐩', 'wolf': '🐺',
            'fox': '🦊', 'raccoon': '🦝', 'cat': '🐱', 'cat2': '🐈', 'black_cat': '🐈‍⬛',
            'lion': '🦁', 'tiger': '🐯', 'tiger2': '🐅', 'leopard': '🐆', 'horse': '🐴',
            'horse2': '🐎', 'unicorn': '🦄', 'zebra': '🦓', 'deer': '🦌', 'moose': '🫎',
            'bison': '🦬', 'cow': '🐮', 'ox': '🐂', 'water_buffalo': '🐃', 'cow2': '🐄',
            'pig': '🐷', 'pig2': '🐖', 'boar': '🐗', 'pig_nose': '🐽', 'ram': '🐏',
            'sheep': '🐑', 'goat': '🐐', 'camel': '🐪', 'two_hump_camel': '🐫', 'llama': '🦙',
            'giraffe': '🦒', 'elephant': '🐘', 'mammoth': '🦣', 'rhino': '🦏', 'hippo': '🦛',
            'mouse_face': '🐭', 'mouse2': '🐁', 'rat': '🐀', 'hamster': '🐹', 'rabbit': '🐰',
            'rabbit2': '🐇', 'chipmunk': '🐿️', 'beaver': '🦫', 'hedgehog': '🦔', 'bat': '🦇',
            'bear': '🐻', 'polar_bear': '🐻‍❄️', 'koala': '🐨', 'panda': '🐼', 'sloth': '🦥',
            'otter': '🦦', 'skunk': '🦨', 'kangaroo': '🦘', 'badger': '🦡', 'paw_prints': '🐾',
            'turkey': '🦃', 'chicken': '🐔', 'rooster': '🐓', 'hatching_chick': '🐣', 'baby_chick': '🐤',
            'chick': '🐥', 'bird': '🐦', 'penguin': '🐧', 'dove': '🕊️', 'eagle': '🦅',
            'duck': '🦆', 'swan': '🦢', 'owl': '🦉', 'dodo': '🦤', 'feather': '🪶',
            'flamingo': '🦩', 'peacock': '🦚', 'parrot': '🦜', 'wing': '🪽', 'black_bird': '🐦‍⬛',
            'goose': '🪿', 'frog': '🐸', 'crocodile': '🐊', 'turtle': '🐢', 'lizard': '🦎',
            'snake': '🐍', 'dragon_face': '🐲', 'dragon': '🐉', 'sauropod': '🦕', 'trex': '🦖',
            'whale': '🐳', 'whale2': '🐋', 'dolphin': '🐬', 'seal': '🦭', 'fish': '🐟',
            'tropical_fish': '🐠', 'blowfish': '🐡', 'shark': '🦈', 'octopus': '🐙', 'shell': '🐚',
            'coral': '🪸', 'jellyfish': '🪼', 'snail': '🐌', 'butterfly': '🦋', 'bug': '🐛',
            'ant': '🐜', 'bee': '🐝', 'beetle': '🪲', 'ladybug': '🐞', 'cricket': '🦗',
            'cockroach': '🪳', 'spider': '🕷️', 'web': '🕸️', 'scorpion': '🦂', 'mosquito': '🦟',
            'fly': '🪰', 'worm': '🪱', 'bouquet': '💐', 'cherry_blossom': '🌸', 'flower_white': '💮',
            'rosette': '🏵️', 'rose': '🌹', 'wilted': '🥀', 'hibiscus': '🌺', 'sunflower': '🌻',
            'blossom': '🌼', 'tulip': '🌷', 'lotus': '🪷', 'seedling': '🌱', 'potted_plant': '🪴',
            'evergreen': '🌲', 'deciduous': '🌳', 'palm': '🌴', 'cactus': '🌵', 'rice': '🌾',
            'herb': '🌿', 'shamrock': '☘️', 'four_leaf': '🍀', 'maple_leaf': '🍁', 'fallen_leaf': '🍂',
            'leaves': '🍃', 'nest': '🪹', 'nest_eggs': '🪺', 'mushroom': '🍄', 'rock': '🪨', 'wood': '🪵',
            'green_apple': '🍏', 'apple': '🍎', 'pear': '🍐', 'orange': '🍊', 'lemon': '🍋',
            'banana': '🍌', 'watermelon': '🍉', 'grapes': '🍇', 'strawberry': '🍓', 'blueberries': '🫐',
            'melon': '🍈', 'cherry': '🍒', 'peach': '🍑', 'mango': '🥭', 'pineapple': '🍍',
            'coconut': '🥥', 'kiwi': '🥝', 'tomato': '🍅', 'eggplant': '🍆', 'avocado': '🥑',
            'broccoli': '🥦', 'leafy_green': '🥬', 'cucumber': '🥒', 'hot_pepper': '🌶️', 'bell_pepper': '🫑',
            'corn': '🌽', 'carrot': '🥕', 'garlic': '🧄', 'onion': '🧅', 'potato': '🥔',
            'sweet_potato': '🍠', 'beans': '🫘', 'croissant': '🥐', 'bagel': '🥯', 'bread': '🍞',
            'flatbread': '🫓', 'baguette': '🥖', 'pretzel': '🥨', 'cheese': '🧀', 'egg': '🥚',
            'cooking': '🍳', 'butter': '🧈', 'pancakes': '🥞', 'waffle': '🧇', 'bacon': '🥓',
            'steak': '🥩', 'poultry_leg': '🍗', 'meat': '🍖', 'hotdog': '🌭',
            'hamburger': '🍔', 'fries': '🍟', 'pizza': '🍕', 'tamale': '🫔', 'sandwich': '🥪',
            'pita': '🥙', 'falafel': '🧆', 'taco': '🌮', 'burrito': '🌯', 'fondue': '🫕',
            'salad': '🥗', 'stew': '🥘', 'jar': '🫙', 'canned': '🥫', 'spaghetti': '🍝',
            'ramen': '🍜', 'soup': '🍲', 'curry': '🍛', 'sushi': '🍣', 'bento': '🍱',
            'dumpling': '🥟', 'oyster': '🦪', 'shrimp': '🍤', 'rice_ball': '🍙', 'rice_bowl': '🍚',
            'rice_cracker': '🍘', 'fish_cake': '🍥', 'fortune_cookie': '🥠', 'moon_cake': '🥮', 'oden': '🍢',
            'dango': '🍡', 'ice_shaved': '🍧', 'ice_cream': '🍨', 'cone': '🍦', 'pie': '🥧',
            'cupcake': '🧁', 'cake': '🎂', 'birthday': '🎂', 'custard': '🍮', 'lollipop': '🍭',
            'candy': '🍬', 'chocolate': '🍫', 'popcorn': '🍿', 'donut': '🍩', 'cookie': '🍪',
            'chestnut': '🌰', 'peanuts': '🥜', 'honey': '🍯', 'milk': '🥛', 'baby_bottle': '🍼',
            'pouring_liquid': '🫗', 'coffee': '☕', 'teapot': '🫖', 'tea': '🍵', 'juice': '🧃',
            'cup_straw': '🥤', 'boba': '🧋', 'sake': '🍶', 'beer': '🍺', 'beers': '🍻',
            'clinking': '🥂', 'wine': '🍷', 'tumbler': '🥃', 'cocktail': '🍸', 'tropical': '🍹',
            'mate': '🧉', 'champagne': '🍾', 'ice_cube': '🧊', 'spoon': '🥄', 'fork_knife': '🍴',
            'plate': '🍽️', 'bowl_spoon': '🥣', 'takeout': '🥡', 'chopsticks': '🥢',
            'soccer': '⚽', 'basketball': '🏀', 'football': '🏈', 'baseball': '⚾', 'softball': '🥎',
            'tennis': '🎾', 'volleyball': '🏐', 'rugby': '🏉', 'flying_disc': '🥏', 'pool': '🎱',
            'yo_yo': '🪀', 'ping_pong': '🏓', 'badminton': '🏸', 'hockey': '🏒', 'field_hockey': '🏑',
            'lacrosse': '🥍', 'cricket_game': '🏏', 'boomerang': '🪃', 'goal_net': '🥅', 'golf': '⛳',
            'kite': '🪁', 'bow_arrow': '🏹', 'fishing': '🎣', 'diving_mask': '🤿', 'boxing': '🥊',
            'martial_arts': '🥋', 'running_shirt': '🎽', 'skateboard': '🛹', 'roller_skate': '🛼', 'sled': '🛷',
            'ice_skate': '⛸️', 'curling': '🥌', 'ski': '🎿', 'circus': '🎪', 'performing_arts': '🎭',
            'art': '🎨', 'clapper': '🎬', 'microphone2': '🎤', 'headphones': '🎧', 'piano': '🎹',
            'drum': '🥁', 'long_drum': '🪘', 'sax': '🎷', 'trumpet': '🎺', 'accordion': '🪗',
            'guitar': '🎸', 'banjo': '🪕', 'violin': '🎻', 'flute': '🪈', 'dart': '🎯',
            'bowling': '🎳',
            'car': '🚗', 'taxi': '🚕', 'suv': '🚙', 'bus': '🚌', 'trolleybus': '🚎',
            'racing': '🏎️', 'police_car': '🚓', 'ambulance': '🚑', 'firetruck': '🚒', 'minibus': '🚐',
            'pickup_truck': '🛻', 'truck': '🚚', 'articulated': '🚛', 'tractor': '🚜', 'scooter': '🛴',
            'bike': '🚲', 'motor_scooter': '🛵', 'motorcycle': '🏍️', 'auto_rickshaw': '🛺', 'wheel': '🛞',
            'police_light': '🚨', 'oncoming_police': '🚔', 'train': '🚆', 'metro': '🚇', 'tram': '🚊',
            'station': '🚉', 'bullet_train': '🚄', 'high_speed': '🚅', 'monorail': '🚝', 'railway': '🚞',
            'airplane': '✈️', 'departure': '🛫', 'arrival': '🛬', 'small_airplane': '🛩️', 'seat': '💺',
            'satellite': '🛰️', 'rocket': '🚀', 'ufo': '🛸', 'helicopter': '🚁', 'canoe': '🛶',
            'boat': '⛵', 'speedboat': '🚤', 'motor_boat': '🛥️', 'passenger_ship': '🛳️', 'ferry': '⛴️',
            'ship': '🚢', 'anchor': '⚓', 'hook': '🪝', 'fuel_pump': '⛽', 'construction_sign': '🚧',
            'traffic_light': '🚦', 'vertical_traffic': '🚥', 'bus_stop': '🚏', 'world_map': '🗺️',
            'statue_liberty': '🗽', 'tokyo_tower': '🗼', 'castle': '🏰', 'japanese_castle': '🏯',
            'stadium': '🏟️', 'ferris_wheel': '🎡', 'roller_coaster': '🎢', 'carousel': '🎠', 'fountain': '⛲',
            'beach_umbrella': '⛱️', 'beach': '🏖️', 'island': '🏝️', 'desert': '🏜️', 'volcano': '🌋',
            'mountain': '⛰️', 'snow_mountain': '🏔️', 'mount_fuji': '🗻', 'camping': '🏕️', 'hut': '🛖',
            'house': '🏠', 'house_garden': '🏡', 'derelict': '🏚️', 'building_construction': '🏗️', 'factory': '🏭',
            'office': '🏢', 'department_store': '🏬', 'post_office': '🏣', 'hospital': '🏥', 'bank': '🏦',
            'hotel': '🏨', 'convenience': '🏪', 'school': '🏫', 'love_hotel': '🏩', 'wedding': '💒',
            'classical': '🏛️', 'church': '⛪', 'mosque': '🕌', 'synagogue': '🕍', 'hindu_temple': '🛕',
            'kaaba': '🕋', 'shinto_shrine': '⛩️', 'railway_track': '🛤️', 'road': '🛣️',
            'sunrise': '🌅', 'sunrise_city': '🌄', 'night': '🌃', 'milky_way': '🌌', 'bridge_night': '🌉',
            'sun': '☀️', 'sun_clouds': '🌤️', 'partly_cloudy': '⛅', 'sun_behind_cloud': '🌥️', 'cloud': '☁️',
            'sun_rain': '🌦️', 'rain': '🌧️', 'thunder': '⛈️', 'lightning_cloud': '🌩️', 'snow_cloud': '🌨️',
            'snow': '❄️', 'snowman_snow': '☃️', 'snowman': '⛄', 'wind_face': '🌬️', 'wind': '💨',
            'tornado': '🌪️', 'fog': '🌫️', 'rainbow': '🌈', 'umbrella_rain': '☔', 'droplet': '💧',
            'ocean': '🌊', 'moon': '🌙', 'crescent_moon': '🌛', 'last_quarter_face': '🌜', 'new_moon_face': '🌚',
            'full_moon': '🌕', 'waning_gibbous': '🌖', 'last_quarter': '🌗', 'waning_crescent': '🌘',
            'new_moon': '🌑', 'waxing_crescent': '🌒', 'first_quarter': '🌓', 'waxing_gibbous': '🌔',
            'earth_africa': '🌍', 'earth_americas': '🌎', 'earth_asia': '🌏', 'ringed_planet': '🪐',
            'white_flag': '🏳️', 'black_flag': '🏴', 'checkered_flag': '🏁', 'triangular_flag': '🚩',
            'rainbow_flag': '🏳️‍🌈', 'transgender_flag': '🏳️‍⚧️', 'pirate_flag': '🏴‍☠️',
            'us': '🇺🇸', 'gb': '🇬🇧', 'ca': '🇨🇦', 'au': '🇦🇺', 'de': '🇩🇪',
            'fr': '🇫🇷', 'jp': '🇯🇵', 'kr': '🇰🇷', 'cn': '🇨🇳', 'india': '🇮🇳',
            'br': '🇧🇷', 'mx': '🇲🇽', 'es': '🇪🇸', 'it': '🇮🇹', 'ru': '🇷🇺',
            'se': '🇸🇪', 'no': '🇳🇴', 'dk': '🇩🇰', 'fi': '🇫🇮', 'nl': '🇳🇱',
            'ch': '🇨🇭', 'pl': '🇵🇱', 'ua': '🇺🇦', 'tr': '🇹🇷', 'gr': '🇬🇷',
            'pt': '🇵🇹', 'ie': '🇮🇪', 'za': '🇿🇦', 'ng': '🇳🇬', 'eg': '🇪🇬',
            'ar': '🇦🇷', 'th': '🇹🇭', 'vn': '🇻🇳', 'id': '🇮🇩', 'ph': '🇵🇭',
            'sg': '🇸🇬', 'nz': '🇳🇿', 'sa': '🇸🇦', 'ae': '🇦🇪', 'il': '🇮🇱',
            'tw': '🇹🇼', 'hk': '🇭🇰', 'pr': '🇵🇷', 'cu': '🇨🇺', 'jm': '🇯🇲',
            // Aliases restore original shortcodes renamed during expansion.
            'ok': '👌', 'money': '🤑', 'hearts': '💕', 'celebrate': '🙌',
            'sunglasses': '😎', 'nauseous': '🤢', 'cold_sweat': '😰',
            'scream_cat': '🙀', 'exploding': '🤯', 'clock': '🕐', 'sunset': '🌆',
            'joy': '😂', '+1': '👍', '-1': '👎', 'thumbs_up': '👍', 'thumbs_down': '👎',
            'fingers_crossed': '🤞', 'raised_hands': '🙌', 'pray_hands': '🙏',
            'flex': '💪', 'eyes_emoji': '👀', 'tongue_out': '😛', 'lol': '😂',
            'crying': '😭', 'smiling': '😊', 'kissing_heart': '😘', 'winking': '😉',
            'grinning_face': '😀', 'happy': '😊', 'smiley_face': '😃',
            'rolling_eyes': '🙄', 'face_palm': '🤦', 'shrugging': '🤷',
            'clapping': '👏', 'wave_hand': '👋', 'fist': '✊', 'punch': '👊',
            'pointing_up': '☝️', 'pointing_down': '👇', 'pointing_left': '👈', 'pointing_right': '👉',
            'red_heart': '❤️', 'love_heart': '❤️', 'heartbreak': '💔',
            'skull_emoji': '💀', 'poo': '💩', 'hundred': '💯', 'flames': '🔥',
            'sparkle': '✨', 'zap': '⚡', 'snow_emoji': '❄️', 'rain_emoji': '🌧️',
            'sun_emoji': '☀️', 'moon_emoji': '🌙', 'earth': '🌍', 'globe': '🌎',
            'usa': '🇺🇸', 'uk': '🇬🇧', 'canada': '🇨🇦', 'japan': '🇯🇵', 'germany': '🇩🇪',
            'france': '🇫🇷', 'brazil': '🇧🇷', 'mexico': '🇲🇽', 'italy': '🇮🇹',
            'pizza_emoji': '🍕', 'beer_emoji': '🍺', 'coffee_emoji': '☕', 'wine_emoji': '🍷',
            'rocket_emoji': '🚀', 'car_emoji': '🚗', 'airplane_emoji': '✈️',
            'cash': '💵', 'btc': '₿',
            'blush': '😊', 'slight_smile': '🙂', 'stuck_out_tongue': '😛', 'neutral_face': '😐', 'roll_eyes': '🙄', 'tired_face': '😫',
            'dizzy_face': '😵', 'open_mouth': '😮', 'hushed': '😯', 'raised_hand': '✋', 'v': '✌️', 'point_up': '☝️',
            'point_down': '👇', 'point_left': '👈', 'point_right': '👉', 'broken_heart': '💔', 'sparkling_heart': '💖', 'wave2': '🌊'
        };
        this.discoveredChannelsIndex = 0;
        this.swipeStartX = null;
        this.swipeThreshold = 50;
        this.enhancedEmojiModal = null;
        this.loadRecentEmojis();
        this.lightningAddress = null;
        this.userLightningAddresses = new Map();
        this.userAvatars = new Map();
        this.userBanners = new Map();
        this.userBios = new Map();
        this.avatarBlobCache = new Map();
        this.avatarBlobInflight = new Map();
        this._avatarSvgCache = new Map();
        this.bannerBlobCache = new Map();
        this.bannerBlobInflight = new Map();
        this._proxyFetchQueue = [];
        this._proxyFetchActive = 0;
        this._proxyFetchMaxConcurrent = 3;
        this.profileFetchedAt = new Map();
        this._d1ProfileCache = new Map();
        this.D1_PROFILE_CACHE_TTL = 5 * 60 * 1000;
        this.profileFetchQueue = [];
        this.profileFetchTimer = null;
        this.profileFetchBatchDelay = 100;
        this.pendingProfileResolvers = new Map();
        this.localActiveStyle = null;
        this.shopItemsLoaded = false;
        this.zaps = new Map();
        this.currentZapTarget = null;
        this.currentZapInvoice = null;
        this.pendingLightningWaiters = new Map();
        this.zapCheckInterval = null;
        this.zapInvoiceData = null;
        this.listExpansionStates = new Map();
        this.userLocation = null;
        this.userColors = new Map();
        this.blurOthersImages = this.loadImageBlurSettings();
        this.sortByProximity = localStorage.getItem('nym_sort_proximity') === 'true';
        this.verifiedDeveloper = {
            npub: 'npub16jdfqgazrkapk0yrqm9rdxlnys7ck39c7zmdzxtxqlmmpxg04r0sd733sv',
            pubkey: 'd49a9023a21dba1b3c8306ca369bf3243d8b44b8f0b6d1196607f7b0990fa8df',
            title: 'Nymchat Developer'
        };
        this.verifiedBot = {
            pubkey: 'fb242a282d605f5f8141da8087a3ff0c16b255935306b324b578b43c6cf54bb2',
            title: 'Nymchat Bot',
            picture: '/images/nymbot-icon.png',
            banner: '/images/nymbot-banner.png'
        };
        this.verifiedBotPubkeys = new Set([this.verifiedBot.pubkey]);
        this.nymchatPubkeys.add(this.verifiedDeveloper.pubkey);
        this.nymchatPubkeys.add(this.verifiedBot.pubkey);
        // Seed nymbot so it always appears in the sidebar and mention autocomplete.
        this.users.set(this.verifiedBot.pubkey, {
            nym: 'Nymbot',
            pubkey: this.verifiedBot.pubkey,
            lastSeen: Date.now(),
            status: 'online',
            channels: new Set()
        });
        this.userAvatars.set(this.verifiedBot.pubkey, this.verifiedBot.picture);
        this.userBanners.set(this.verifiedBot.pubkey, this.verifiedBot.banner);
        this.isFlutterWebView = /NymchatApp\//i.test(navigator.userAgent);
        this.shopItems = {
            styles: [
                {
                    id: 'style-satoshi',
                    name: 'Satoshi',
                    description: 'Bitcoin-themed orange glow',
                    price: 21420,
                    preview: 'style-preview-satoshi',
                    type: 'message-style',
                    tier: 'legendary',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Satoshi (Bitcoin)">
<title>Satoshi (Bitcoin)</title>
<circle cx="12" cy="12" r="9"/>
<path d="M9.3 6.8V17.2"/>
<path d="M9.3 6.8H13C15 6.8 16.2 7.9 16.2 9.6C16.2 11.3 15 12 13 12H9.3"/>
<path d="M9.3 12H13.4C15.5 12 16.7 13 16.7 14.6C16.7 16.2 15.5 17.2 13.4 17.2H9.3"/>
<path d="M11.2 5V6.8M13 5V6.8"/>
<path d="M11.2 17.2V19M13 17.2V19"/>
</svg>`
                },
                {
                    id: 'style-glitch',
                    name: 'Glitch',
                    description: 'Digital glitch effect',
                    price: 10101,
                    preview: 'style-preview-glitch',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Glitch">
<title>Glitch</title>
<rect x="3" y="5" width="18" height="12" rx="2"/>
<path d="M6 9H11 M13 9H18 M5 12H12 M14 12H17 M7 15H11 M12 15H18"/>
</svg>`
                },
                {
                    id: 'style-aurora',
                    name: 'Aurora',
                    description: 'Neon aurora gradient',
                    price: 2424,
                    preview: 'style-preview-aurora',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Aurora">
<title>Aurora</title>
<path d="M2 15 Q7 12 12 15 T22 15"/>
<path d="M2 12 Q7 9 12 12 T22 12"/>
<path d="M2 9 Q7 6 12 9 T22 9"/>
</svg>`
                },
                {
                    id: 'style-neon',
                    name: 'Neon',
                    description: 'Cyberpunk neon purple',
                    price: 1984,
                    preview: 'style-preview-neon',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Neon">
<title>Neon</title>
<rect x="3.5" y="5" width="17" height="12" rx="3"/>
<path d="M17 8v2 M16 9h2"/>
</svg>`
                },
                {
                    id: 'style-ghost',
                    name: 'Ghost',
                    description: 'Mysterious ethereal fade',
                    price: 666,
                    preview: 'style-preview-ghost',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Ghost">
<title>Ghost</title>
<path d="M12 4c-3.5 0-6 2.6-6 6v5.5c0 .8.7 1.5 1.5 1.5.7 0 1.3-.4 1.9-.9.6.6 1.4.9 2.6.9s2-.3 2.6-.9c.6.5 1.2.9 1.9.9.8 0 1.5-.7 1.5-1.5V10c0-3.4-2.5-6-6-6Z"/>
<circle cx="9.5" cy="11" r="1" fill="currentColor" stroke="none"/>
<circle cx="14.5" cy="11" r="1" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'style-matrix',
                    name: 'Matrix',
                    description: 'Green terminal glow effect',
                    price: 1337,
                    preview: 'style-preview-matrix',
                    type: 'message-style',
                    tier: 'legendary',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Matrix">
<title>Matrix</title>
<rect x="3" y="5" width="18" height="12" rx="2"/>
<path d="M2 19H22"/>
<path d="M7 9V12 M10 8V12 M13 10V13 M16 8.5V13"/>
</svg>`
                },
                {
                    id: 'style-fire',
                    name: 'Fire',
                    description: 'Burning hot flame effect',
                    price: 911,
                    preview: 'style-preview-fire',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Fire">
<title>Fire</title>
<path d="M12 3c3 3 6 6 6 9.5 0 3.6-2.7 6.5-6 6.5s-6-2.9-6-6.5C6 9 9 6 12 3Z"/>
<path d="M12 8c1.9 1.7 3 3.4 3 5 0 1.9-1.3 3.5-3 3.5s-3-1.6-3-3.5c0-1.6 1.1-3.3 3-5Z"/>
</svg>`
                },
                {
                    id: 'style-ice',
                    name: 'Ice',
                    description: 'Cool frozen text effect',
                    price: 777,
                    preview: 'style-preview-ice',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Ice">
<title>Ice</title>
<path d="M12 2V22"/>
<path d="M2 12H22"/>
<path d="M4.9 6.5L19.1 17.5"/>
<path d="M19.1 6.5L4.9 17.5"/>
</svg>`
                },
                {
                    id: 'style-rainbow',
                    name: 'Rainbow',
                    description: 'Violet text with rainbow-arc watermark',
                    price: 2222,
                    preview: 'style-preview-rainbow',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Rainbow">
<title>Rainbow</title>
<path d="M4 16a8 8 0 0 1 16 0"/>
<path d="M6.5 16a5.5 5.5 0 0 1 11 0"/>
<path d="M9 16a3 3 0 0 1 6 0"/>
</svg>`
                },
                {
                    id: 'style-ocean',
                    name: 'Ocean',
                    description: 'Deep sea blue with waves',
                    price: 1500,
                    preview: 'style-preview-ocean',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Ocean">
<title>Ocean</title>
<path d="M2 8 Q5 5 8 8 T14 8 T20 8 T22 8"/>
<path d="M2 13 Q5 10 8 13 T14 13 T20 13 T22 13"/>
<path d="M2 18 Q5 15 8 18 T14 18 T20 18 T22 18"/>
</svg>`
                },
                {
                    id: 'style-sakura',
                    name: 'Sakura',
                    description: 'Soft pink cherry blossoms',
                    price: 3000,
                    preview: 'style-preview-sakura',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Sakura">
<title>Sakura</title>
<path d="M12 12c0-3-1.5-5-3-6 2 0 4 1.2 4 3.5"/>
<path d="M12 12c2.4-1.7 3-4.1 3-6 1.2 1.6 1.4 4-.5 5.4"/>
<path d="M12 12c2.9.6 5.2-.3 6.8-1.5-.4 2-2.3 3.4-4.6 3.1"/>
<path d="M12 12c1.1 2.7.6 5.1-.5 6.9-1.2-1.6-1.3-4 .2-5.6"/>
<path d="M12 12c-2.6 1.5-3.7 3.8-4.1 5.9-1.2-1.7-.9-4 1-5.3"/>
<circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'style-galaxy',
                    name: 'Galaxy',
                    description: 'Cosmic purple starfield',
                    price: 4444,
                    preview: 'style-preview-galaxy',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Galaxy">
<title>Galaxy</title>
<circle cx="12" cy="12" r="5"/>
<ellipse cx="12" cy="12" rx="10" ry="3.5" transform="rotate(-25 12 12)"/>
<circle cx="4" cy="6" r="0.6" fill="currentColor" stroke="none"/>
<circle cx="20" cy="18" r="0.6" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'style-toxic',
                    name: 'Toxic',
                    description: 'Radioactive green hazard glow',
                    price: 1300,
                    preview: 'style-preview-toxic',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Toxic">
<title>Toxic</title>
<circle cx="12" cy="12" r="2.2"/>
<path d="M12 9.8V4.5a7.5 7.5 0 0 0-6.5 3.8l4.6 2.6"/>
<path d="M13.9 13l4.6 2.6A7.5 7.5 0 0 0 18.5 8.3L13.9 11"/>
<path d="M10.1 13l-4.6 2.6A7.5 7.5 0 0 0 12 19.5V14.2"/>
</svg>`
                },
                {
                    id: 'style-gold',
                    name: 'Midas',
                    description: 'Luxurious gold',
                    price: 8888,
                    preview: 'style-preview-gold',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Midas">
<title>Midas</title>
<circle cx="12" cy="12" r="8"/>
<circle cx="12" cy="12" r="5"/>
<path d="M12 9.5v5M10.5 11h2.2a1.2 1.2 0 0 1 0 2.4H10.5"/>
</svg>`
                },
                {
                    id: 'style-vapor',
                    name: 'Vaporwave',
                    description: 'Retro pink and cyan sunset',
                    price: 1995,
                    preview: 'style-preview-vapor',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Vaporwave">
<title>Vaporwave</title>
<path d="M6 11a6 6 0 0 1 12 0"/>
<path d="M7 7.5h10M6.4 9.2h11.2M6 11h12"/>
<path d="M3 15h18M5 18h14M8 21h8"/>
</svg>`
                },
                {
                    id: 'style-blood',
                    name: 'Blood',
                    description: 'Dark crimson blood-drop text',
                    price: 1313,
                    preview: 'style-preview-blood',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Blood">
<title>Blood</title>
<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11Z"/>
<path d="M12 16a2.5 2.5 0 0 1-2.5-2.5"/>
</svg>`
                },
                {
                    id: 'style-royal',
                    name: 'Royal',
                    description: 'Regal purple with gold accents',
                    price: 6000,
                    preview: 'style-preview-royal',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Royal">
<title>Royal</title>
<path d="M4 8l3 9h10l3-9-4.5 3.5L12 6 8.5 11.5Z"/>
<circle cx="4" cy="8" r="1.2" fill="currentColor" stroke="none"/>
<circle cx="20" cy="8" r="1.2" fill="currentColor" stroke="none"/>
<circle cx="12" cy="6" r="1.2" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'style-circuit',
                    name: 'Circuit',
                    description: 'Cyber circuit-board traces',
                    price: 2048,
                    preview: 'style-preview-circuit',
                    type: 'message-style',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Circuit">
<title>Circuit</title>
<rect x="8" y="8" width="8" height="8" rx="1"/>
<path d="M12 8V4M12 20v-4M8 12H4M20 12h-4"/>
<circle cx="12" cy="4" r="1" fill="currentColor" stroke="none"/>
<circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/>
<circle cx="20" cy="12" r="1" fill="currentColor" stroke="none"/>
<circle cx="12" cy="20" r="1" fill="currentColor" stroke="none"/>
</svg>`
                }
            ],
            flair: [
                {
                    id: 'flair-crown',
                    name: 'Crown',
                    description: 'Royal golden crown badge',
                    price: 5000,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.16 1.66 21.69 21.69"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Crown">
<title>Crown</title>
<polyline points="3 9 7 13 12 7 17 13 21 9"/>
<path d="M5 18V13l4 2 3-5 3 5 4-2v5"/>
<path d="M4 18h16"/>
</svg>`
                },
                {
                    id: 'flair-diamond',
                    name: 'Diamond',
                    description: 'Brilliant diamond badge',
                    price: 10000,
                    type: 'nickname-flair',
                    tier: 'legendary',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.16 1.16 21.69 21.69"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Diamond">
<title>Diamond</title>
<polygon points="12 3 19 9 12 21 5 9"/>
<path d="M5 9h14"/>
<path d="M12 3L9 9M12 3L15 9"/>
</svg>`
                },
                {
                    id: 'flair-skull',
                    name: 'Skull',
                    description: 'Badass skull badge',
                    price: 1666,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.46 1.21 21.08 21.08"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Skull">
<title>Skull</title>
<path d="M12 3a8 8 0 0 0-8 8c0 2.6 1.3 4.6 3 5.7V19a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 17 19v-2.3c1.7-1.1 3-3.1 3-5.7a8 8 0 0 0-8-8Z"/>
<circle cx="9" cy="11" r="1.8" fill="currentColor" stroke="none"/>
<circle cx="15" cy="11" r="1.8" fill="currentColor" stroke="none"/>
<path d="M11 15.2 12 13.5l1 1.7Z"/>
<path d="M9.5 20.5v-2.5M12 20.5v-2.5M14.5 20.5v-2.5"/>
</svg>`
                },
                {
                    id: 'flair-star',
                    name: 'Star',
                    description: 'Shining star badge',
                    price: 2500,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0.55 -0.45 22.89 22.89"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Star">
<title>Star</title>
<polygon points="12 2 14.8 8.2 21.5 9 16.5 13.4 17.9 20 12 16.8 6.1 20 7.5 13.4 2.5 9 9.2 8.2"/>
</svg>`
                },
                {
                    id: 'flair-lightning',
                    name: 'Lightning',
                    description: 'Electric lightning bolt badge',
                    price: 2100,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.05 -0.05 24.1 24.1"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Lightning">
<title>Lightning</title>
<polygon points="13 2 6 12 11 12 9 22 18 10 13 10"/>
</svg>`
                },
                {
                    id: 'flair-heart',
                    name: 'Heart',
                    description: 'Loving heart badge',
                    price: 1111,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.36 3.36 19.28 19.28"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Heart">
<title>Heart</title>
<path d="M12 21
    C7 17 4 14 4 10
    C4 7 6 5 9 5
    C11 5 12 7 12 7
    C12 7 13 5 15 5
    C18 5 20 7 20 10
    C20 14 17 17 12 21Z"/>
</svg>`
                },
                {
                    id: 'flair-mask',
                    name: 'Fawkes',
                    description: 'Anonymous mask badge',
                    price: 4200,
                    type: 'nickname-flair',
                    tier: 'legendary',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.36 2.36 19.28 19.28"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Mask">
<title>Mask</title>
<path d="M12 4c-4.4 0-8 1.8-8 4v3c0 4.6 3.6 8.6 8 9
    c4.4-.4 8-4.4 8-9V8c0-2.2-3.6-4-8-4Z"/>
<path d="M7.5 11c.9-1.2 2.7-1.2 3.5 0"/>
<path d="M13 11c.9-1.2 2.7-1.2 3.5 0"/>
<path d="M8 14c1.4 1 2.6 1 4 0c1.4 1 2.6 1 4 0"/>
</svg>`
                },
                {
                    id: 'flair-rocket',
                    name: 'Rocket',
                    description: 'To the moon badge',
                    price: 2300,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0.86 0.61 22.29 22.29"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Rocket">
<title>Rocket</title>
<path d="M12 2.5c2.8 2 4.5 5.2 4.5 9 0 1.6-.3 3.1-.9 4.5H8.4A11 11 0 0 1 7.5 11.5c0-3.8 1.7-7 4.5-9Z"/>
<circle cx="12" cy="10" r="1.8"/>
<path d="M8.4 16 5.5 18l1.8.5L7.5 21l2-1.8"/>
<path d="M15.6 16l2.9 2-1.8.5.2 2.5-2-1.8"/>
</svg>`
                },
                {
                    id: 'flair-shield',
                    name: 'Shield',
                    description: 'Supporter of encryption badge',
                    price: 1900,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.4 1.2 21.2 21.2"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Shield">
<title>Shield</title>
<path d="M12 3l7 3v5c0 5-3.3 8.2-7 9.6C8.3 19.2 5 16 5 11V6l7-3Z"/>
<path d="M12 5v13"/>
</svg>`
                },
                {
                    id: 'flair-flame',
                    name: 'Flame',
                    description: 'Blazing fire badge',
                    price: 1200,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.96 1.46 18.07 18.07"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Flame">
<title>Flame</title>
<path d="M12 3c3 3 5.5 5.6 5.5 9.5A5.5 5.5 0 0 1 6.5 12.5C6.5 9.5 9 7 12 3Z"/>
<path d="M12 9c1.5 1.5 2.5 2.8 2.5 4.3A2.5 2.5 0 0 1 9.5 13c0-1 .6-2 2.5-4Z"/>
</svg>`
                },
                {
                    id: 'flair-snowflake',
                    name: 'Snowflake',
                    description: 'Frosty winter badge',
                    price: 1400,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0.55 0.55 22.89 22.89"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Snowflake">
<title>Snowflake</title>
<g transform="rotate(0 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
<g transform="rotate(60 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
<g transform="rotate(120 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
<g transform="rotate(180 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
<g transform="rotate(240 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
<g transform="rotate(300 12 12)"><path d="M12 12V2.5"/><path d="M12 5 9.9 3M12 5 14.1 3"/><path d="M12 7.6 10.3 6.1M12 7.6 13.7 6.1"/></g>
</svg>`
                },
                {
                    id: 'flair-moon',
                    name: 'Moon',
                    description: 'Mystic crescent moon badge',
                    price: 1600,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.56 2.38 19.06 19.06"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Moon">
<title>Moon</title>
<path d="M20 13.5A8 8 0 1 1 10.5 4a6.5 6.5 0 0 0 9.5 9.5Z"/>
<path d="M17 4.5 17.6 6 19 6.6 17.6 7.2 17 8.7 16.4 7.2 15 6.6 16.4 6Z" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'flair-sun',
                    name: 'Sun',
                    description: 'Radiant sun badge',
                    price: 1500,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.05 -0.05 24.1 24.1"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Sun">
<title>Sun</title>
<circle cx="12" cy="12" r="4"/>
<path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>
</svg>`
                },
                {
                    id: 'flair-leaf',
                    name: 'Leaf',
                    description: 'Natural green leaf badge',
                    price: 900,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="3.57 4.57 16.87 16.87"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Leaf">
<title>Leaf</title>
<path d="M5 19c0-8 5-13 14-13 0 9-5 14-13 14-1 0-1-1-1-1Z"/>
<path d="M5 19C8 15 12 12 16 10"/>
</svg>`
                },
                {
                    id: 'flair-music',
                    name: 'Music',
                    description: 'Melodic music note badge',
                    price: 1100,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="2.66 2.41 18.67 18.67"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Music">
<title>Music</title>
<circle cx="7" cy="17" r="2.5"/>
<circle cx="17" cy="15" r="2.5"/>
<path d="M9.5 17V6l10-2v11"/>
<path d="M9.5 8.5 19.5 6.5"/>
</svg>`
                },
                {
                    id: 'flair-eye',
                    name: 'All-Seeing',
                    description: 'Watchful all-seeing eye badge',
                    price: 1800,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.05 -0.05 24.1 24.1"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="All-Seeing Eye">
<title>All-Seeing Eye</title>
<path d="M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12Z"/>
<circle cx="12" cy="12" r="3"/>
<circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'flair-anchor',
                    name: 'Anchor',
                    description: 'Steadfast anchor badge',
                    price: 1000,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.76 1.26 20.48 20.48"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Anchor">
<title>Anchor</title>
<circle cx="12" cy="5" r="2"/>
<path d="M12 7v13"/>
<path d="M8 11h8"/>
<path d="M5 13a7 7 0 0 0 14 0"/>
</svg>`
                },
                {
                    id: 'flair-gem',
                    name: 'Ruby',
                    description: 'Precious ruby gem badge',
                    price: 3300,
                    type: 'nickname-flair',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.16 1.16 21.69 21.69"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Ruby">
<title>Ruby</title>
<path d="M7 4h10l4 5-9 11L3 9Z"/>
<path d="M3 9h18M7 4 9 9l3 11 3-11 2-5"/>
</svg>`
                }

            ],
            rings: [
                {
                    id: 'ring-satoshi',
                    name: 'Satoshi',
                    description: 'Milled orange-gold coin edge with a ₿ medal at the top',
                    price: 21420,
                    type: 'avatar-ring',
                    tier: 'legendary'
                },
                {
                    id: 'ring-glitch',
                    name: 'Glitch',
                    description: 'Red and cyan rings split off a green core',
                    price: 10101,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-aurora',
                    name: 'Aurora',
                    description: 'Cyan, blue and magenta sweep with an inner glow',
                    price: 2424,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-neon',
                    name: 'Neon',
                    description: 'A magenta neon tube with a hot core and one break',
                    price: 1984,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-ghost',
                    name: 'Ghost',
                    description: 'A pale wisp that thins and fades as it goes round',
                    price: 666,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-matrix',
                    name: 'Matrix',
                    description: 'Green code segments that stream around the ring',
                    price: 1337,
                    type: 'avatar-ring',
                    tier: 'legendary'
                },
                {
                    id: 'ring-fire',
                    name: 'Fire',
                    description: 'Flames that rise up the ring and burn hottest at the top',
                    price: 911,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-ice',
                    name: 'Ice',
                    description: 'Frosted blue band set with white frost crystals',
                    price: 777,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-ocean',
                    name: 'Ocean',
                    description: 'Sky-blue surf rolling over deep water',
                    price: 1500,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-sakura',
                    name: 'Sakura',
                    description: 'A cherry-blossom ring of five notched petals',
                    price: 3000,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-galaxy',
                    name: 'Galaxy',
                    description: 'Violet nebula sweep with star dust and a bright star',
                    price: 4444,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-toxic',
                    name: 'Toxic',
                    description: 'Lime hazard tape with a radioactive glow',
                    price: 1300,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-midas',
                    name: 'Midas',
                    description: 'A polished double band of gold',
                    price: 8888,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-vaporwave',
                    name: 'Vaporwave',
                    description: 'Pink and cyan halves cut like a retro sunset',
                    price: 1995,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-blood',
                    name: 'Blood',
                    description: 'Glossy red that pools at the bottom and drips',
                    price: 1313,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-royal',
                    name: 'Royal',
                    description: 'Purple velvet set with gold studs and a crown',
                    price: 6000,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-circuit',
                    name: 'Circuit',
                    description: 'A teal trace with solder pads and vias',
                    price: 2048,
                    type: 'avatar-ring'
                },
                {
                    id: 'ring-prism',
                    name: 'Prism',
                    description: 'A glass band that throws one spectral flare',
                    price: 11111,
                    type: 'avatar-ring',
                    tier: 'legendary'
                }
            ],
            special: [
                {
                    id: 'supporter-badge',
                    name: 'Nymchat Supporter',
                    description: 'Special supporter badge with golden messages',
                    price: 42069,
                    type: 'supporter',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Trophy">
<title>Trophy</title>
<path d="M7 4h10v6a5 5 0 0 1-10 0V4z"/>
<path d="M7 6H4.5a2.5 2.5 0 0 0 2.5 2.5"/>
<path d="M17 6h2.5a2.5 2.5 0 0 1-2.5 2.5"/>
<path d="M12 15v3"/>
<path d="M9 21h6"/>
<path d="M10 18h4l.5 3h-5z"/>
</svg>`
                },
                {
                    id: 'cosmetic-aura-gold',
                    name: 'Gold Aura',
                    description: 'Golden glow around your messages',
                    price: 3500,
                    type: 'cosmetic',
                    cssClass: 'cosmetic-aura-gold',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Gold Aura">
<title>Gold Aura</title>
<circle cx="12" cy="12" r="8"/>
<circle cx="12" cy="12" r="5"/>
</svg>`
                },
                {
                    id: 'cosmetic-redacted',
                    name: 'Redacted',
                    description: 'Remove each message after 10 seconds',
                    price: 2800,
                    type: 'cosmetic',
                    cssClass: 'cosmetic-redacted',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Redacted">
<title>Redacted</title>
<line x1="4" y1="8" x2="20" y2="8"/>
<line x1="4" y1="12" x2="16" y2="12"/>
<line x1="4" y1="16" x2="18" y2="16"/>
</svg>`
                },
                {
                    id: 'cosmetic-aura-neon',
                    name: 'Neon Aura',
                    description: 'Electric cyan glow around your messages',
                    price: 3200,
                    type: 'cosmetic',
                    cssClass: 'cosmetic-aura-neon',
                    benefits: ['Neon-cyan glow', 'Stands out in any channel'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Neon Aura">
<title>Neon Aura</title>
<rect x="6" y="6" width="12" height="12" rx="3"/>
<path d="M3 9V5a2 2 0 0 1 2-2h4M21 9V5a2 2 0 0 0-2-2h-4M3 15v4a2 2 0 0 0 2 2h4M21 15v4a2 2 0 0 1-2 2h-4"/>
</svg>`
                },
                {
                    id: 'cosmetic-aura-rainbow',
                    name: 'Prism Aura',
                    description: 'Legendary rainbow ring that wraps your whole message',
                    price: 11000,
                    type: 'cosmetic',
                    tier: 'legendary',
                    cssClass: 'cosmetic-aura-rainbow',
                    benefits: ['Full rainbow ring', 'Legendary tier flex'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Prism Aura">
<title>Prism Aura</title>
<path d="M12 4 19 17H5Z"/>
<path d="M2 10.5 9 12.4"/>
<path d="M13.4 12.6 21.5 10.2"/>
<path d="M13.7 13.9 21.5 13.4"/>
<path d="M13.9 15.2 21.5 16.6"/>
<path d="M14.1 16.4 20.5 19.4"/>
</svg>`
                },
                {
                    id: 'cosmetic-frost',
                    name: 'Frostbite',
                    description: 'Frosted-glass message with icy snowflake accents',
                    price: 2600,
                    type: 'cosmetic',
                    cssClass: 'cosmetic-frost',
                    benefits: ['Frosted-glass message backdrop', 'Subtle snowflake pattern'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Frostbite">
<title>Frostbite</title>
<rect x="4" y="6" width="16" height="12" rx="2"/>
<path d="M12 8.5v7M9 10l6 3.5M15 10l-6 3.5"/>
</svg>`
                },
                {
                    id: 'cosmetic-aura-phoenix',
                    name: 'Phoenix Aura',
                    description: 'Legendary rising-flame aura around your messages',
                    price: 12000,
                    type: 'cosmetic',
                    tier: 'legendary',
                    cssClass: 'cosmetic-aura-phoenix',
                    benefits: ['Rising-ember glow', 'Legendary tier flex'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Phoenix Aura">
<title>Phoenix Aura</title>
<path d="M12 6.2a1.7 1.7 0 0 1 1.7-1.7c0 .8-.3 1.4-.9 1.8"/>
<path d="M12 6.8C9 4.2 5.4 4 3 5.8c2 .3 2.9 1.6 2.7 3.3 1.7-1.1 3.4-.8 4.5.8"/>
<path d="M12 6.8C15 4.2 18.6 4 21 5.8c-2 .3-2.9 1.6-2.7 3.3-1.7-1.1-3.4-.8-4.5.8"/>
<path d="M12 7v7"/>
<path d="M12 14c-1.9 1.3-2.5 3.3-1.7 5.2.8-.6 1.2-1.1 1.7-2.1.5 1 .9 1.5 1.7 2.1.8-1.9.2-3.9-1.7-5.2z"/>
</svg>`
                },
                {
                    id: 'cosmetic-aura-cosmic',
                    name: 'Cosmic Aura',
                    description: 'Starfield aura around your messages',
                    price: 5000,
                    type: 'cosmetic',
                    cssClass: 'cosmetic-aura-cosmic',
                    benefits: ['Starfield halo', 'Deep-space glow'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Cosmic Aura">
<title>Cosmic Aura</title>
<circle cx="11" cy="12" r="4.5"/>
<ellipse cx="11" cy="12" rx="9" ry="3" transform="rotate(-22 11 12)"/>
<path d="M19 5.5 19.6 7.1 21.2 7.7 19.6 8.3 19 9.9 18.4 8.3 16.8 7.7 18.4 7.1Z" fill="currentColor" stroke="none"/>
<circle cx="4.5" cy="6" r="0.7" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'cosmetic-bubble-hologram',
                    name: 'Holographic',
                    description: 'Legendary holographic finish on your whole message',
                    price: 13500,
                    type: 'cosmetic',
                    tier: 'legendary',
                    cssClass: 'cosmetic-bubble-hologram',
                    benefits: ['Iridescent holographic bubble', 'Legendary tier flex'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Hologram Bubble">
<title>Holographic</title>
<path d="M5 5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7l-4 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/>
<path d="M8 9.5h8M8 12.5h5"/>
</svg>`
                }
            ],
            limited: [
                {
                    id: 'flair-genesis',
                    name: 'Genesis',
                    description: 'Founders-only numbered emblem. Only 100 will ever exist.',
                    price: 25000,
                    type: 'nickname-flair',
                    tier: 'legendary',
                    maxSupply: 100,
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-0.05 -0.3 24.1 24.1"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Genesis">
<title>Genesis</title>
<path d="M12 2.5 22 21H2Z"/>
</svg>`
                },
                {
                    id: 'style-eclipse',
                    name: 'Eclipse',
                    description: 'A rare eclipse-themed message style. Limited drop of 1,000.',
                    price: 9000,
                    type: 'message-style',
                    maxSupply: 1000,
                    startsAt: 1735689600000,
                    endsAt: 1798761600000,
                    preview: 'style-preview-eclipse',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Eclipse">
<title>Eclipse</title>
<circle cx="12" cy="12" r="8"/>
<path d="M15 5.2a8 8 0 0 1 0 13.6 8 8 0 0 0 0-13.6Z" fill="currentColor" stroke="none"/>
</svg>`
                },
                {
                    id: 'style-crt',
                    name: 'CRT',
                    description: 'A limited drop of 250. Amber-phosphor terminal text with scanlines.',
                    price: 12000,
                    type: 'message-style',
                    tier: 'legendary',
                    maxSupply: 250,
                    startsAt: 1735689600000,
                    endsAt: 1798761600000,
                    preview: 'style-preview-crt',
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="CRT monitor">
<title>CRT</title>
<rect x="3" y="4" width="18" height="13" rx="2"/>
<path d="M8 21h8M12 17v4"/>
<path d="M6 7.5h9M6 10.5h7M6 13.5h5"/>
</svg>`
                }
            ],
            bundles: [
                {
                    id: 'bundle-starter',
                    name: 'Starter Pack',
                    description: 'Flame flair, Ice style and Frostbite cosmetic at a discount.',
                    price: 3000,
                    type: 'bundle',
                    bundle: ['flair-flame', 'style-ice', 'cosmetic-frost'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Starter Pack">
<title>Starter Pack</title>
<path d="M4 8h16v3H4zM5 11h14v9H5zM12 8v12"/>
<path d="M12 8C10 8 8 7 8 5.5S10 4 12 8ZM12 8c2 0 4-1 4-2.5S14 4 12 8Z"/>
</svg>`
                },
                {
                    id: 'bundle-legendary',
                    name: 'Legendary Vault',
                    description: 'All three legendary cosmetics together — best value.',
                    price: 30000,
                    type: 'bundle',
                    bundle: ['cosmetic-aura-phoenix', 'cosmetic-aura-rainbow', 'cosmetic-bubble-hologram'],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Legendary Vault">
<title>Legendary Vault</title>
<path d="M4 9h16v3H4zM5 12h14v8H5zM12 9v11"/>
<path d="M6 9 9 4l3 5 3-5 3 5"/>
</svg>`
                },
                {
                    id: 'bundle-everything',
                    name: 'Everything Pack',
                    description: 'Every message style, flair, avatar ring and special item in one go — the ultimate discount. (Excludes limited numbered editions.)',
                    price: 149999,
                    type: 'bundle',
                    // Components filled in below from the full catalog.
                    bundle: [],
                    icon: `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"
width="1em" height="1em" fill="none" stroke="currentColor"
stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
vector-effect="non-scaling-stroke" role="img" aria-label="Everything Pack">
<title>Everything Pack</title>
<path d="M3 8h18v3H3zM4 11h16v9H4zM12 8v12"/>
<path d="M12 8C9.5 8 7 6.8 7 5S9.5 3 12 8ZM12 8c2.5 0 5-1.2 5-3S14.5 3 12 8Z"/>
<path d="M9 14.5l1.5 1.5L9 17.5M15 14.5l-1.5 1.5 1.5 1.5"/>
</svg>`
                }
            ]
        };

        // Built from the catalog so the Everything Pack can't drift out of sync.
        const _everythingIds = [
            ...this.shopItems.styles,
            ...this.shopItems.flair,
            ...this.shopItems.rings,
            ...this.shopItems.special
        ].filter(it => !it.maxSupply).map(it => it.id);
        const _everything = this.shopItems.bundles.find(b => b.id === 'bundle-everything');
        if (_everything) _everything.bundle = _everythingIds;

        this.userPurchases = new Map();
        this.activeShopTab = 'styles';
        this.activeMessageStyle = null;
        this.activeFlairs = new Set();
        this.otherUsersShopItems = new Map();
        this.shopItemsCache = new Map();
        this.activeCosmetics = new Set();
        this.supporterBadgeActive = true;
        this.loadShopActiveCache();
        this._restoreShopRecordFromCache();
    }

}

// Instantiated in DOMContentLoaded so module methods the constructor calls are on the prototype first.
let nym;

function toggleSidebar() {
    nym.toggleSidebar();
}

function toggleSectionCollapse(sectionId) {
    if (nym && typeof nym.toggleSidebarSectionCollapse === 'function') {
        nym.toggleSidebarSectionCollapse(sectionId);
    }
}

function scrollToBottom() {
    const scroller = document.getElementById('messagesScroller');
    if (!scroller) return;

    nym.userScrolledUp = false;
    nym._readerReset(scroller);
    if (typeof nym._cnUnpin === 'function') nym._cnUnpin(nym._cnSingleKey());

    if (nym._scrollRAF) {
        cancelAnimationFrame(nym._scrollRAF);
        nym._scrollRAF = null;
    }

    const container = document.getElementById('messagesContainer');
    if (nym.activeThread && typeof nym._threadViewOccupies === 'function' && nym._threadViewOccupies(container)) {
        if (typeof nym._threadToLatest === 'function') nym._threadToLatest(container);
        scroller.scrollTop = 0;
        nym._scheduleScrollToBottom(true);
        return;
    }

    if (nym.inPMMode) {
        const convKey = nym.currentGroup
            ? nym.getGroupConversationKey(nym.currentGroup)
            : (nym.currentPM ? nym.getPMConversationKey(nym.currentPM) : null);
        if (convKey && typeof nym.collapsePMToLatest === 'function') {
            nym.collapsePMToLatest(convKey);
        }
    } else {
        const storageKey = nym.currentGeohash ? `#${nym.currentGeohash}` : nym.currentChannel;
        if (storageKey && typeof nym.collapseChannelToLatest === 'function') {
            nym.collapseChannelToLatest(storageKey);
        }
    }

    scroller.scrollTop = 0;
    nym._scheduleScrollToBottom(true);
}

function sendMessage() {
    nym.sendMessage();
}

function previewTextSize(value) {
    const label = document.getElementById('textSizeValue');
    if (label) label.textContent = value + 'px';
    document.documentElement.style.setProperty('--user-text-size', value + 'px');
}

function commitTextSize(value) {
    const size = parseInt(value, 10);
    if (!Number.isFinite(size) || size < 12 || size > 28) return;
    const label = document.getElementById('textSizeValue');
    if (label) label.textContent = size + 'px';
    document.documentElement.style.setProperty('--user-text-size', size + 'px');
    if (nym.settings.textSize === size && localStorage.getItem('nym_text_size') === String(size)) return;
    nym.settings.textSize = size;
    localStorage.setItem('nym_text_size', String(size));
    nym.notePrefChanged('textSize');
}

function resetTextSize() {
    const slider = document.getElementById('textSizeSlider');
    const label = document.getElementById('textSizeValue');
    if (slider) slider.value = 15;
    if (label) label.textContent = '15px';
    document.documentElement.style.setProperty('--user-text-size', '15px');
    nym.settings.textSize = 15;
    localStorage.setItem('nym_text_size', '15');
    nym.notePrefChanged('textSize');
}

function applyTransparency(enabled) {
    if (enabled) {
        document.body.classList.remove('solid-ui');
    } else {
        document.body.classList.add('solid-ui');
    }
}

function applyColumnsWallpaper(enabled) {
    document.body.classList.toggle('columns-wallpaper', !!enabled);
}

function onColumnsWallpaperChange(value) {
    const enabled = value === 'true' || value === true;
    nym.settings.columnsWallpaper = enabled;
    localStorage.setItem('nym_columns_wallpaper', String(enabled));
    applyColumnsWallpaper(enabled);
    nym.notePrefChanged('columnsWallpaper');
}
window.onColumnsWallpaperChange = onColumnsWallpaperChange;
window.applyColumnsWallpaper = applyColumnsWallpaper;

function onThreadsEnabledChange(value) {
    const enabled = value === 'true' || value === true;
    nym.settings.threadsEnabled = enabled;
    localStorage.setItem('nym_threads_enabled', String(enabled));
    if (typeof nym.applyThreadsEnabled === 'function') nym.applyThreadsEnabled();
    nym.notePrefChanged('threadsEnabled');
}
window.onThreadsEnabledChange = onThreadsEnabledChange;

const CACHE_PMS_OFF_CONFIRM = {
    title: 'Stop caching PMs & group chats?',
    body: 'This clears the PMs and group chats cached on this device. They load from the network again instead of appearing instantly at launch.',
    ok: 'Turn off',
};

function resolvePillProximity(on, el) {
    const ask = (nym._proximityAsk || 0) + 1;
    nym._proximityAsk = ask;
    const store = (v) => {
        nym.settings.sortByProximity = v;
        localStorage.setItem('nym_sort_proximity', String(v));
    };
    if (!on) {
        store(false);
        nym.userLocation = null;
        nym.sortChannelsByActivity();
        return true;
    }
    if (nym.userLocation) {
        store(true);
        nym.sortChannelsByActivity();
        return true;
    }
    return new Promise((resolve) => {
        const deny = () => {
            if (nym._proximityAsk !== ask) { resolve(false); return; }
            nym.displaySystemMessage('Location access denied. Proximity sorting disabled.');
            store(false);
            el.checked = false;
            resolve(true);
        };
        const grant = (position) => {
            if (nym._proximityAsk !== ask) { resolve(false); return; }
            nym.userLocation = { lat: position.coords.latitude, lng: position.coords.longitude };
            store(true);
            el.checked = true;
            nym.sortChannelsByActivity();
            nym.displaySystemMessage('Location access granted. Geohash channels sorted by proximity.');
            resolve(true);
        };
        if (!navigator.geolocation) { deny(); return; }
        try { navigator.geolocation.getCurrentPosition(grant, deny); } catch (_) { deny(); }
    });
}

async function resolvePillCachePMs(on, el) {
    const wasOn = nym.settings.cachePMs !== false;
    if (wasOn && !on) {
        const ui = (s) => (typeof nym.uiText === 'function' ? nym.uiText(s) : s);
        el.disabled = true;
        let ok = false;
        try {
            ok = await window.showAppConfirm(ui(CACHE_PMS_OFF_CONFIRM.body), {
                title: ui(CACHE_PMS_OFF_CONFIRM.title),
                okLabel: ui(CACHE_PMS_OFF_CONFIRM.ok),
                danger: true,
            });
        } catch (_) { ok = false; }
        el.disabled = false;
        if (!ok) {
            el.checked = true;
            return false;
        }
    }
    nym.settings.cachePMs = on;
    localStorage.setItem('nym_cache_pms', String(on));
    if (wasOn && !on && typeof nym.clearPMCache === 'function') nym.clearPMCache().catch(() => { });
    return true;
}

const SETTING_PILLS = {
    showTimestamps(on) {
        nym.settings.showTimestamps = on;
        localStorage.setItem('nym_timestamps', String(on));
        nym.refreshMessageTimestamps();
    },
    autoscroll(on) {
        nym.settings.autoscroll = on;
        localStorage.setItem('nym_autoscroll', String(on));
    },
    dmForwardSecrecyEnabled(on) {
        nym.settings.dmForwardSecrecyEnabled = on;
        localStorage.setItem('nym_dm_fwdsec_enabled', String(on));
    },
    appVerifiedFilter(on) {
        const mode = normalizeAppVerifiedFilter(on ? 'on' : 'off');
        nym.appVerifiedFilter = mode;
        localStorage.setItem('nym_app_verified_filter', mode);
    },
    filterPacks() {
        if (typeof nym.setFilterPacks !== 'function') return false;
        nym.setFilterPacks(Array.from(document.querySelectorAll('[data-filter-pack]'))
            .filter((b) => b.checked)
            .map((b) => b.dataset.filterPack));
    },
    gesturesEnabled(on) {
        nym.settings.gesturesEnabled = on;
        localStorage.setItem('nym_gestures_enabled', String(on));
    },
    hideNonPinned(on) {
        nym.hideNonPinned = on;
        localStorage.setItem('nym_hide_non_pinned', String(on));
        nym.applyHiddenChannels();
    },
    groupChatPMOnlyMode(on) {
        const was = nym.settings.groupChatPMOnlyMode;
        nym.settings.groupChatPMOnlyMode = on;
        localStorage.setItem('nym_groupchat_pm_only_mode', String(on));
        if (on !== was) nym.applyGroupChatPMOnlyMode(on);
    },
    lowDataMode(on) {
        const was = nym.settings.lowDataMode;
        nym.settings.lowDataMode = on;
        localStorage.setItem('nym_low_data_mode', String(on));
        if (on !== was) nym.applyLowDataMode(on);
    },
    sortByProximity: resolvePillProximity,
    cachePMs: resolvePillCachePMs,
};

async function onSettingPillChange(el) {
    if (!el || typeof nym === 'undefined' || !nym) return;
    const name = String(el.dataset.settingKey || '').split('.')[0];
    const apply = SETTING_PILLS[name];
    if (!apply) return;
    if ((await apply(!!el.checked, el)) === false) return;
    nym.notePrefChanged(name);
}
window.onSettingPillChange = onSettingPillChange;

const SETTING_INDICATOR_SCOPES = ['disabled', 'pms', 'groups', 'pms-groups', 'everywhere'];
const SETTING_SWIPE_ACTIONS = ['quote', 'translate', 'copy', 'react', 'zap', 'slap', 'hug', 'none'];

function settingIndicatorScope(kind, raw) {
    const scope = SETTING_INDICATOR_SCOPES.includes(raw) ? raw : 'everywhere';
    nym.settings[kind + 'Scope'] = scope;
    nym.settings[kind + 'Enabled'] = scope !== 'disabled';
    localStorage.setItem(kind === 'readReceipts' ? 'nym_read_receipts_scope' : 'nym_typing_indicators_scope', scope);
    localStorage.setItem(kind === 'readReceipts' ? 'nym_read_receipts_enabled' : 'nym_typing_indicators_enabled', String(scope !== 'disabled'));
    if (kind === 'typingIndicators' && typeof nym._scheduleSidebarTypingSync === 'function') nym._scheduleSidebarTypingSync();
}

const SETTING_FIELDS = {
    theme(v) {
        nym.settings.theme = v;
        localStorage.setItem('nym_theme', v);
        nym.applyTheme(v);
    },
    uiLanguage(v) {
        const code = v || '';
        if (typeof nym.applyUiLanguage === 'function') nym.applyUiLanguage(code).catch(() => { });
        if (typeof nym._syncTranslateLanguageToUi === 'function') nym._syncTranslateLanguageToUi(code);
        if (typeof nym._markUiLanguageChosen === 'function') nym._markUiLanguageChosen();
        nym.settings.uiLanguage = code;
        return ['uiLanguage', 'translateLanguage'];
    },
    timeFormat(v) {
        nym.settings.timeFormat = v;
        localStorage.setItem('nym_time_format', v);
        nym.refreshMessageTimestamps();
    },
    dateFormat(v) {
        nym.settings.dateFormat = v || 'default';
        localStorage.setItem('nym_date_format', nym.settings.dateFormat);
        nym.refreshMessageTimestamps();
    },
    nickStyle(v) {
        nym.settings.nickStyle = v;
        localStorage.setItem('nym_nick_style', v);
    },
    powDifficulty(v) {
        const bits = normalizePowDifficulty(v);
        nym.powDifficulty = bits;
        nym.enablePow = bits > 0;
        localStorage.setItem('nym_pow_difficulty', String(bits));
    },
    acceptPMs(v) {
        nym.settings.acceptPMs = v;
        localStorage.setItem('nym_accept_pms', v);
    },
    acceptCalls(v) {
        nym.settings.acceptCalls = v;
        localStorage.setItem('nym_accept_calls', v);
    },
    dmTTLSeconds(v) {
        const ttl = parseInt(v || '86400', 10);
        nym.settings.dmTTLSeconds = isFinite(ttl) && ttl > 0 ? ttl : 86400;
        localStorage.setItem('nym_dm_ttl_seconds', String(nym.settings.dmTTLSeconds));
    },
    channelCounts(v, el) {
        const on = el && el.type === 'checkbox' ? !!el.checked : v !== 'false';
        nym.settings.channelCounts = on;
        localStorage.setItem('nym_channel_counts', String(on));
        if (typeof nym.updateUserList === 'function') nym.updateUserList();
        if (typeof nym._syncGeoPresenceSend === 'function') nym._syncGeoPresenceSend();
    },
    readReceiptsScope(v) { settingIndicatorScope('readReceipts', v); },
    typingIndicatorsScope(v) { settingIndicatorScope('typingIndicators', v); },
    showStatus(v) {
        const showStatus = v === 'false' ? false : (v === 'friends' ? 'friends' : true);
        const prev = nym.settings.showStatus;
        nym.settings.showStatus = showStatus;
        localStorage.setItem('nym_show_status', String(showStatus));
        if (prev !== showStatus) {
            if (typeof nym.publishStatusVisibility === 'function') nym.publishStatusVisibility();
            if (typeof nym.refreshPMHeaderStatus === 'function') nym.refreshPMHeaderStatus();
            if (typeof nym.updateUserList === 'function') nym.updateUserList();
        }
        if (typeof nym._syncGeoPresenceSend === 'function') nym._syncGeoPresenceSend();
    },
    blurOthersImages(v) {
        nym.blurOthersImages = v === 'friends' ? 'friends' : v === 'true';
        nym.saveImageBlurSettings();
        nym.reapplyImageBlur();
    },
    translateLanguage(v) {
        nym.settings.translateLanguage = v;
        localStorage.setItem('nym_translate_language', v);
    },
    sound(v) {
        nym.settings.sound = v;
        localStorage.setItem('nym_sound', v);
        nym._lastSoundPlayedAt = 0;
        nym.playSound(v);
    },
    swipeLeftAction(v) {
        if (!SETTING_SWIPE_ACTIONS.includes(v)) return false;
        nym.settings.swipeLeftAction = v;
        localStorage.setItem('nym_swipe_left_action', v);
    },
    swipeRightAction(v) {
        if (!SETTING_SWIPE_ACTIONS.includes(v)) return false;
        nym.settings.swipeRightAction = v;
        localStorage.setItem('nym_swipe_right_action', v);
    },
    swipeThreshold(v) {
        const t = parseInt(v, 10);
        if (!Number.isFinite(t) || t < 30 || t > 120) return false;
        nym.settings.swipeThreshold = t;
        localStorage.setItem('nym_swipe_threshold', String(t));
    },
    hoverActions(v, el) {
        const A = window.NymMessageActions;
        const slot = parseInt(String((el && el.dataset.settingKey) || '').split('.')[1], 10);
        if (!A || A.HOVER_ACTIONS.indexOf(v) < 0 || !(slot >= 0 && slot < A.HOVER_SLOTS)) return false;
        setHoverActions(A.pickHoverAction(nym.settings.hoverActions, slot, v));
        return ['hoverActions'];
    },
};

function setHoverActions(list) {
    const next = window.NymMessageActions.normalizeHoverActions(list);
    nym.settings.hoverActions = next;
    localStorage.setItem('nym_hover_actions', JSON.stringify(next));
    syncHoverActionsUi();
}

function syncHoverActionsUi() {
    const A = window.NymMessageActions;
    const ui = window.NymMessageActionUi;
    if (!A || typeof nym === 'undefined' || !nym) return;
    const slots = A.normalizeHoverActions(nym.settings && nym.settings.hoverActions);
    const t = (s) => (typeof nym.uiText === 'function' ? (nym.uiText(s) || s) : s);
    const label = (id) => t(id === 'react' ? 'React' : ((ui && ui.LABELS[id]) || id));
    document.querySelectorAll('select[data-setting-key^="hoverActions."]').forEach((sel) => {
        const slot = parseInt(sel.dataset.settingKey.split('.')[1], 10);
        if (sel.options.length !== A.HOVER_ACTIONS.length) {
            sel.innerHTML = '';
            for (const id of A.HOVER_ACTIONS) {
                const o = document.createElement('option');
                o.value = id;
                sel.appendChild(o);
            }
        }
        Array.from(sel.options).forEach((o) => { o.textContent = label(o.value); });
        sel.value = slots[slot] || '';
    });
    const reset = document.getElementById('hoverActionsResetBtn');
    if (reset) reset.disabled = slots.join(' ') === A.HOVER_DEFAULTS.join(' ');
}

function resetHoverActions() {
    if (typeof nym === 'undefined' || !nym || !window.NymMessageActions) return;
    setHoverActions(window.NymMessageActions.HOVER_DEFAULTS.slice());
    nym.notePrefChanged(['hoverActions']);
}
(window.NYM_ACTIONS = window.NYM_ACTIONS || {}).resetHoverActions = function () { resetHoverActions(); };

function onSettingFieldChange(el) {
    if (!el || typeof nym === 'undefined' || !nym) return;
    const name = String(el.dataset.settingKey || '');
    const apply = SETTING_FIELDS[name] || (name.indexOf('.') > 0 ? SETTING_FIELDS[name.split('.')[0]] : null);
    if (!apply) return;
    const stamped = apply(el.value, el);
    if (stamped === false) return;
    nym.notePrefChanged(Array.isArray(stamped) ? stamped : name);
}
window.onSettingFieldChange = onSettingFieldChange;

function onAutoEphemeralChange(el) {
    if (!el) return;
    if (el.value === 'true') {
        localStorage.setItem('nym_auto_ephemeral', 'true');
    } else {
        localStorage.removeItem('nym_auto_ephemeral');
        localStorage.removeItem('nym_auto_ephemeral_nick');
        localStorage.removeItem('nym_auto_ephemeral_channel');
    }
}
window.onAutoEphemeralChange = onAutoEphemeralChange;

function onTransparencyChange(value) {
    const enabled = value === 'true' || value === true;
    nym.settings.transparencyEnabled = enabled;
    localStorage.setItem('nym_transparency_enabled', String(enabled));
    applyTransparency(enabled);
    nym.notePrefChanged('transparencyEnabled');
}

function selectImage() {
    document.getElementById('fileInput').click();
}

function selectP2PFile() {
    document.getElementById('p2pFileInput').click();
}

function closeModal(id) {
    document.getElementById(id).classList.remove('active');
}

function closeImageModal() {
    const modal = document.getElementById('imageModal');
    const wasOpen = modal.classList.contains('active');
    modal.classList.remove('active');
    if (window.resetImageModalZoom) window.resetImageModalZoom();
    window._imageModalGallery = null;
    if (typeof window.updateImageModalGalleryNav === 'function') window.updateImageModalGalleryNav();
    const spoiler = document.getElementById('modalSpoiler');
    if (spoiler) spoiler.classList.add('nm-hidden');
    const modalVid = document.getElementById('modalVideo');
    modalVid.pause();
    if (modalVid.dataset.ownBlob) {
        URL.revokeObjectURL(modalVid.dataset.ownBlob);
        delete modalVid.dataset.ownBlob;
        delete modalVid.dataset.blobLoaded;
    }
    modalVid.removeAttribute('src');
    while (modalVid.firstChild) modalVid.firstChild.remove();
    modalVid.load();
    if (wasOpen && window.nym && typeof window.nym._viewerClosed === 'function') window.nym._viewerClosed();
}

function downloadModalMedia(event) {
    event.stopPropagation();
    const modalImg = document.getElementById('modalImage');
    const modalVid = document.getElementById('modalVideo');
    let src = '';
    let defaultName = 'download';

    if (getComputedStyle(modalImg).display !== 'none' && modalImg.src) {
        src = modalImg.src;
        const ext = src.split('.').pop().split('?')[0].toLowerCase();
        const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
        defaultName = 'image.' + (imageExts.includes(ext) ? ext : 'jpg');
    } else if (getComputedStyle(modalVid).display !== 'none') {
        src = modalVid.src || (modalVid.querySelector('source') && modalVid.querySelector('source').src) || '';
        const ext = src.split('.').pop().split('?')[0].toLowerCase();
        const videoExts = ['mp4', 'webm', 'ogg', 'mov'];
        defaultName = 'video.' + (videoExts.includes(ext) ? ext : 'mp4');
    }

    if (!src) return;

    fetch(src)
        .then(resp => resp.blob())
        .then(blob => {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = defaultName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        })
        .catch(() => {
            window.open(src, '_blank');
        });
}

(function () {
    const MIN_SCALE = 1;
    const MAX_SCALE = 5;
    let img, modal;
    let scale = 1, tx = 0, ty = 0;
    let startScale = 1, startTx = 0, startTy = 0;
    let startDist = 0, startMidX = 0, startMidY = 0;
    let startX = 0, startY = 0;
    let mode = null;
    let moved = false;
    let lastTap = 0;

    function apply(animate) {
        img.classList.toggle('gesture-animating', !!animate);
        img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    }

    function reset(animate) {
        scale = 1; tx = 0; ty = 0;
        if (img) {
            apply(animate);
            modal.style.background = '';
        }
    }
    window.resetImageModalZoom = function () { reset(false); };

    function clampPan() {
        const maxX = Math.max(0, (img.offsetWidth * scale - img.offsetWidth) / 2);
        const maxY = Math.max(0, (img.offsetHeight * scale - img.offsetHeight) / 2);
        tx = Math.min(maxX, Math.max(-maxX, tx));
        ty = Math.min(maxY, Math.max(-maxY, ty));
    }

    function dist(t) {
        return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    }

    function onStart(e) {
        const t = e.touches;
        moved = false;
        if (t.length === 2) {
            mode = 'pinch';
            startScale = scale;
            startTx = tx; startTy = ty;
            startDist = dist(t);
            startMidX = (t[0].clientX + t[1].clientX) / 2;
            startMidY = (t[0].clientY + t[1].clientY) / 2;
        } else if (t.length === 1) {
            startX = t[0].clientX;
            startY = t[0].clientY;
            startTx = tx; startTy = ty;
            mode = scale > MIN_SCALE ? 'pan' : 'swipe';
        }
        img.classList.remove('gesture-animating');
    }

    function onMove(e) {
        const t = e.touches;
        if (mode === 'pinch' && t.length === 2) {
            e.preventDefault();
            moved = true;
            scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, startScale * (dist(t) / startDist)));
            const midX = (t[0].clientX + t[1].clientX) / 2;
            const midY = (t[0].clientY + t[1].clientY) / 2;
            tx = startTx + (midX - startMidX);
            ty = startTy + (midY - startMidY);
            apply(false);
        } else if (mode === 'pan' && t.length === 1) {
            e.preventDefault();
            moved = true;
            tx = startTx + (t[0].clientX - startX);
            ty = startTy + (t[0].clientY - startY);
            apply(false);
        } else if (mode === 'swipe' && t.length === 1) {
            const dx = t[0].clientX - startX;
            const dy = t[0].clientY - startY;
            if (Math.hypot(dx, dy) > 6) moved = true;
            tx = dx; ty = dy;
            const progress = Math.min(1, Math.hypot(dx, dy) / 300);
            modal.style.background = `rgba(0, 0, 0, ${0.4 * (1 - progress)})`;
            apply(false);
        }
    }

    function updateGalleryNavButtons() {
        const prev = document.getElementById('imageModalPrev');
        const next = document.getElementById('imageModalNext');
        const counter = document.getElementById('imageModalCounter');
        if (!prev || !next) return;
        const g = window._imageModalGallery;
        const n = g && g.items ? g.items.length : 0;
        const multi = n > 1;
        prev.classList.toggle('nm-hidden', !multi || g.index <= 0);
        next.classList.toggle('nm-hidden', !multi || g.index >= n - 1);
        if (counter) {
            counter.classList.toggle('nm-hidden', !multi);
            counter.textContent = multi ? (g.index + 1) + ' / ' + n : '';
        }
        const active = document.activeElement;
        if (active && (active === prev || active === next) && active.classList.contains('nm-hidden')) {
            const other = active === prev ? next : prev;
            const fallback = other.classList.contains('nm-hidden') ? document.getElementById('imageModalCloseBtn') : other;
            if (fallback) fallback.focus();
        }
    }
    window.updateImageModalGalleryNav = updateGalleryNavButtons;

    function navigateGallery(delta) {
        const g = window._imageModalGallery;
        if (!g || !window.nym || typeof window.nym.viewerStep !== 'function') return false;
        const next = g.index + delta;
        if (next < 0 || next >= g.items.length) return false;
        scale = 1; tx = 0; ty = 0;
        img.style.transition = 'opacity 0.12s linear, transform 0.18s ease';
        img.style.transform = 'translate(0,0) scale(1)';
        modal.style.background = '';
        const moved = window.nym.viewerStep(delta);
        setTimeout(() => { img.style.transition = ''; }, 200);
        return moved;
    }
    window.navigateImageModalGallery = navigateGallery;

    function onEnd(e) {
        if (mode === 'swipe') {
            const g = window._imageModalGallery;
            const hasGallery = !!(g && g.items && g.items.length > 1);
            const horizontal = Math.abs(tx) > Math.abs(ty);
            if (hasGallery && horizontal) {
                if (Math.abs(tx) > 60) {
                    const delta = tx < 0 ? 1 : -1;
                    if (navigateGallery(delta)) return;
                }
                reset(true);
                return;
            }
            const closeDist = hasGallery ? Math.abs(ty) : Math.hypot(tx, ty);
            if (closeDist > 100) {
                window.closeImageModal();
                return;
            }
            reset(true);
        } else if (mode === 'pinch' || mode === 'pan') {
            if (scale <= MIN_SCALE) {
                reset(true);
            } else {
                clampPan();
                apply(true);
            }
        }
        if (e.touches.length === 0) mode = null;
    }

    function onDoubleTap(e) {
        const now = Date.now();
        if (now - lastTap < 300 && e.changedTouches.length === 1) {
            e.preventDefault();
            if (scale > MIN_SCALE) reset(true);
            else { scale = 2.5; apply(true); }
        }
        lastTap = now;
    }

    function setup() {
        img = document.getElementById('modalImage');
        modal = document.getElementById('imageModal');
        if (!img || !modal) return;
        img.addEventListener('touchstart', onStart, { passive: false });
        img.addEventListener('touchmove', onMove, { passive: false });
        img.addEventListener('touchend', onEnd);
        img.addEventListener('touchcancel', onEnd);
        img.addEventListener('touchend', onDoubleTap, { passive: false });
        img.addEventListener('click', (e) => {
            if (moved || scale > MIN_SCALE) {
                e.stopPropagation();
                moved = false;
            }
        });
        let swipeFrom = null;
        modal.addEventListener('touchstart', (e) => {
            swipeFrom = e.target === img || e.touches.length !== 1 ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }, { passive: true });
        modal.addEventListener('touchend', (e) => {
            const from = swipeFrom;
            swipeFrom = null;
            if (!from || !e.changedTouches.length) return;
            const dx = e.changedTouches[0].clientX - from.x;
            const dy = e.changedTouches[0].clientY - from.y;
            if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) && navigateGallery(dx < 0 ? 1 : -1)) {
                window._nymMediaClickSuppressUntil = Date.now() + 400;
                if (e.cancelable) e.preventDefault();
            }
        });
        document.addEventListener('keydown', (e) => {
            if (!modal.classList.contains('active')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                window.closeImageModal();
                return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const t = e.target;
                if (t && (t.tagName === 'VIDEO' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
                e.preventDefault();
                e.stopPropagation();
                navigateGallery(e.key === 'ArrowRight' ? 1 : -1);
                return;
            }
            if (e.key === 'Tab') {
                const focusable = Array.from(modal.querySelectorAll('button, video[controls]'))
                    .filter((el) => !el.classList.contains('nm-hidden') && getComputedStyle(el).display !== 'none');
                if (!focusable.length) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (!modal.contains(document.activeElement)) {
                    e.preventDefault();
                    first.focus();
                } else if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        }, true);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setup);
    } else {
        setup();
    }
})();

function addPollOption() {
    const container = document.getElementById('pollOptionsContainer');
    const existing = container.querySelectorAll('[data-poll-option]');
    if (existing.length >= 6) {
        document.getElementById('pollAddOptionBtn').style.display = 'none';
        return;
    }
    const row = document.createElement('div');
    row.className = 'poll-option-input-row';
    row.innerHTML = `
        <input type="text" class="form-input" placeholder="Option ${existing.length + 1}" maxlength="100" data-poll-option>
        <button class="poll-remove-option-btn" data-action="removePollOption" title="Remove">✕</button>
    `;
    container.appendChild(row);
    if (existing.length + 1 >= 6) {
        document.getElementById('pollAddOptionBtn').style.display = 'none';
    }
}

function removePollOption(btn) {
    const row = btn && btn.closest('.poll-option-input-row');
    if (row) row.remove();
    const inputs = document.querySelectorAll('#pollOptionsContainer [data-poll-option]');
    inputs.forEach((input, i) => { input.placeholder = `Option ${i + 1}`; });
    if (inputs.length < 6) document.getElementById('pollAddOptionBtn').style.display = '';
}

let pollSubmitting = false;

async function submitPoll() {
    if (pollSubmitting) return;
    const question = document.getElementById('pollQuestion').value.trim();
    if (!question) {
        window.showAppAlert('Please enter a question.');
        return;
    }
    const optionInputs = document.querySelectorAll('[data-poll-option]');
    const options = [];
    optionInputs.forEach(input => {
        const val = input.value.trim();
        if (val) options.push(val);
    });
    if (options.length < 2) {
        window.showAppAlert('Please add at least 2 options.');
        return;
    }
    const direct = nym.inPMMode;
    const btn = document.querySelector('#pollModal [data-action="submitPoll"]');
    if (direct) {
        closeModal('pollModal');
    } else {
        pollSubmitting = true;
        if (btn) btn.disabled = true;
    }
    let sent = false;
    try {
        sent = await nym.publishPoll(question, options);
    } catch (_) {
        nym.displaySystemMessage(nym.uiText("Couldn't send the poll. Try again."));
    } finally {
        if (!direct) {
            pollSubmitting = false;
            if (btn) btn.disabled = false;
        }
    }
    if (sent && !direct) closeModal('pollModal');
    else if (!sent && direct) document.getElementById('pollModal').classList.add('active');
}

const NICK_EDIT_PARTS = ['nickEditPubkeyGroup', 'nickEditNickGroup', 'nickEditAvatarGroup', 'nickEditBannerGroup',
    'nickEditBioGroup', 'nickEditLightningGroup', 'revealPrivkeyGroup', 'keyBackupGroup'];
let nickEditHostWatch = false;

function hostNickEditForm(where) {
    const parts = NICK_EDIT_PARTS.map((id) => document.getElementById(id));
    if (parts.some((p) => !p)) return false;
    const [pub, nick, avatar, banner, bio, ln, keys, backup] = parts;
    if (where === 'settings') {
        const body = document.getElementById('profileKeysBody');
        const actions = document.getElementById('profileKeysActions');
        const transfer = document.getElementById('settingsTransferPubkeyInput');
        const anchor = transfer && transfer.closest('.form-group');
        if (!body || !actions || !anchor) return false;
        [nick, avatar, banner, bio, ln].forEach((p) => body.insertBefore(p, actions));
        body.appendChild(pub);
        body.appendChild(keys);
        anchor.parentNode.insertBefore(backup, anchor);
        const modal = document.getElementById('nickEditModal');
        if (!nickEditHostWatch && modal && typeof MutationObserver === 'function') {
            nickEditHostWatch = true;
            new MutationObserver(() => {
                const settings = document.getElementById('settingsModal');
                if (!modal.classList.contains('active') && settings && settings.classList.contains('active')
                    && !document.getElementById('profileKeysBody').contains(nick)) {
                    hostNickEditForm('settings');
                    fillNickEditForm();
                }
            }).observe(modal, { attributes: true, attributeFilter: ['class'] });
        }
        return true;
    }
    const modalBody = document.querySelector('#nickEditModal .modal-body');
    if (!modalBody) return false;
    parts.forEach((p) => { p.style.display = ''; modalBody.appendChild(p); });
    const backupFile = document.getElementById('nickEditBackupFile');
    if (backupFile) modalBody.appendChild(backupFile);
    return true;
}

function fillNickEditForm() {
    const baseNym = window.NymSuffix.normalize(nym.nym, { pubkey: nym.pubkey });
    document.getElementById('newNickInput').value = baseNym;
    updateFieldCharCount(document.getElementById('newNickInput'));
    const suffix = nym.getPubkeySuffix(nym.pubkey);
    const suffixEl = document.getElementById('nickSuffixDisplay');
    suffixEl.textContent = `#${suffix}`;

    // Copy and the format switch follow the shared npub/hex preference (see users.js).
    const copyBtn = document.getElementById('pubkeySlideoutCopy');
    const formatBtn = document.getElementById('pubkeySlideoutFormat');
    nym._refreshPubkeySlideoutFormat();
    if (copyBtn) {
        copyBtn.onclick = (ev) => {
            ev.stopPropagation();
            navigator.clipboard.writeText(nym.formatPubkeyForDisplay(nym.pubkey));
            const orig = copyBtn.textContent;
            copyBtn.textContent = 'Copied!';
            setTimeout(() => { copyBtn.textContent = orig; }, 1200);
        };
    }
    if (formatBtn) {
        formatBtn.onclick = (ev) => {
            ev.stopPropagation();
            nym.togglePubkeyDisplayFormat();
            nym._refreshPubkeySlideoutFormat();
        };
    }

    const preview = document.getElementById('nickEditAvatarPreview');
    if (preview) {
        preview.src = nym.getAvatarUrl(nym.pubkey);
    }
    const hasCustom = nym.userAvatars.has(nym.pubkey);
    setAvatarUploadState('nickEdit', {
        spinning: false, statusText: '', statusType: '',
        btnText: 'Change photo', btnDisabled: false, showRemove: hasCustom
    });

    const bannerPreview = document.getElementById('nickEditBannerPreview');
    const bannerPlaceholder = document.getElementById('nickEditBannerPlaceholder');
    const bannerUrl = nym.getBannerUrl(nym.pubkey);
    if (bannerUrl) {
        if (bannerPreview) { bannerPreview.src = bannerUrl; bannerPreview.style.display = 'block'; }
        if (bannerPlaceholder) bannerPlaceholder.style.display = 'none';
        setBannerUploadState({
            spinning: false, statusText: '', statusType: '',
            btnText: 'Change banner', btnDisabled: false, showRemove: true
        });
    } else {
        if (bannerPreview) { bannerPreview.src = ''; bannerPreview.style.display = 'none'; }
        if (bannerPlaceholder) bannerPlaceholder.style.display = 'flex';
        setBannerUploadState({
            spinning: false, statusText: '', statusType: '',
            btnText: 'Choose banner', btnDisabled: false, showRemove: false
        });
    }

    const bioInput = document.getElementById('nickEditBioInput');
    if (bioInput) {
        const currentBio = nym.getBio(nym.pubkey);
        bioInput.value = currentBio;
        updateBioCharCount();
    }

    const lnInput = document.getElementById('nickEditLightningInput');
    if (lnInput) {
        lnInput.value = nym.lightningAddress || '';
    }

    const nsecInput = document.getElementById('revealedNsecValue');
    if (nsecInput) { nsecInput.value = ''; nsecInput.type = 'password'; }
    const rootInput = document.getElementById('pqRootValue');
    if (rootInput) { rootInput.value = ''; rootInput.type = 'password'; }
    const linkStatus = document.getElementById('pqRootLinkStatus');
    if (linkStatus) linkStatus.textContent = '';
    const replaceInput = document.getElementById('pqRootReplaceInput');
    if (replaceInput) replaceInput.value = '';
    const replaceStatus = document.getElementById('pqRootReplaceStatus');
    if (replaceStatus) replaceStatus.textContent = '';
    // Extension logins have no nsec but still have a recovery code, so only the nsec half is hidden.
    const signerOnly = nym.nostrLoginMethod === 'extension';
    const nsecBlock = document.getElementById('nsecRevealBlock');
    if (nsecBlock) nsecBlock.style.display = signerOnly ? 'none' : 'block';
    const keySlideout = document.getElementById('privkeySlideout');
    if (keySlideout) keySlideout.classList.toggle('nm-signer-only', signerOnly);
    fillPrivkeySlideout();
}

function editNick() {
    if (profileKeysLive()) commitAllProfileKeys(false);
    hostNickEditForm('modal');
    fillNickEditForm();

    if (window.NymKeyBackup) window.NymKeyBackup.refresh();
    if (window.NymPasskeyBackup) window.NymPasskeyBackup.refresh();

    document.getElementById('nickEditModal').classList.add('active');
}

const profileKeysAuto = { owner: null, base: null, dirty: false, nick: false, refused: null };

function profileKeysInSettings() {
    const body = document.getElementById('profileKeysBody');
    return !!(body && body.contains(document.getElementById('newNickInput')));
}

function profileKeysLive() {
    const settings = document.getElementById('settingsModal');
    return profileKeysInSettings() && !!settings && settings.classList.contains('active');
}

function profileKeysPaneActive() {
    return !!document.querySelector('#settingsModal.st-two-pane .settings-section[data-section-key="profile"].st-active');
}

function profileKeysBlocked() {
    return typeof nym === 'undefined' || !nym || !nym.pubkey || !!nym._panicking || !!nym._remotePanicWiping || !!nym._deletingAccount;
}

function profileKeysOpened() {
    if (profileKeysAuto.dirty) flushProfileKeys();
    profileKeysAuto.dirty = false;
    profileKeysAuto.nick = false;
    profileKeysAuto.refused = null;
    profileKeysAuto.owner = nym.pubkey;
    profileKeysAuto.base = nym._ownProfileState();
}

function profileKeysMark(nick) {
    profileKeysAuto.dirty = true;
    if (nick) profileKeysAuto.nick = true;
}

function profileKeysHold() {
    if (profileKeysBlocked()) return true;
    if (!profileKeysLive() || nym.pubkey !== profileKeysAuto.owner) return false;
    profileKeysMark(false);
    return true;
}

function profileKeysAvatarIn(state) {
    try { return String(JSON.parse(state)[4] || ''); } catch (_) { return ''; }
}

function flushProfileKeys() {
    if (!profileKeysAuto.dirty) return;
    const nick = profileKeysAuto.nick;
    profileKeysAuto.dirty = false;
    profileKeysAuto.nick = false;
    if (profileKeysBlocked() || nym.pubkey !== profileKeysAuto.owner) return;
    const now = nym._ownProfileState();
    if (now === profileKeysAuto.base) return;
    const avatar = profileKeysAvatarIn(now);
    const avatarChanged = avatar !== profileKeysAvatarIn(profileKeysAuto.base);
    profileKeysAuto.base = now;
    if (now === nym._ownProfileSent) {
        if (avatarChanged) nym.publishAvatarUpdate(avatar);
        return;
    }
    const sent = Promise.resolve(nym.saveToNostrProfile(nick ? { chosenName: true } : undefined));
    if (avatarChanged) {
        sent.then(() => {
            if (!profileKeysBlocked()) nym.publishAvatarUpdate(avatar);
        }).catch(() => { });
    }
    if (nick) {
        sent.then(() => {
            if (!profileKeysBlocked()) nym.displaySystemMessage(nym.uiText("Your nym's new nick is now {nym}", { nym: nym.nym }));
        }).catch(() => { });
    }
}

function commitProfileKeysNick(prompt) {
    if (profileKeysBlocked()) return;
    const input = document.getElementById('newNickInput');
    if (!input) return;
    const base = window.NymSuffix.normalize(input.value, { pubkey: nym.pubkey });
    if (!base || base === window.NymSuffix.normalize(nym.nym, { pubkey: nym.pubkey })) return;
    if (nym.isReservedNick(base)) {
        if (!prompt || profileKeysAuto.refused === base) return;
        profileKeysAuto.refused = base;
        commitReservedNick(base);
        return;
    }
    nym.cmdNick(base, { defer: true });
    profileKeysMark(true);
}

async function commitReservedNick(base) {
    const result = await nym.cmdNick(base, { defer: true });
    if (!result) return;
    if (localStorage.getItem('nym_auto_ephemeral') === 'true') {
        localStorage.setItem('nym_auto_ephemeral_nick', base);
        if (result.nsec) nymSecretSet('nym_dev_nsec', nym.nsecFromPrivkeyInput(result.nsec) || result.nsec);
    }
    if (profileKeysBlocked()) return;
    profileKeysOpened();
    if (profileKeysInSettings()) fillNickEditForm();
}

function commitProfileKeysBio() {
    if (profileKeysBlocked()) return;
    const input = document.getElementById('nickEditBioInput');
    if (!input) return;
    const bio = input.value.trim().substring(0, 150);
    if (bio === nym.getBio(nym.pubkey)) return;
    nym.userBios.set(nym.pubkey, bio);
    localStorage.setItem('nym_bio', bio);
    profileKeysMark(false);
}

function commitProfileKeysLightning() {
    if (profileKeysBlocked()) return;
    const input = document.getElementById('nickEditLightningInput');
    if (!input) return;
    const ln = input.value.trim();
    if (ln === (nym.lightningAddress || '')) return;
    nym.lightningAddress = ln || null;
    nym._lnStore(ln, true);
    nym.updateLightningAddressDisplay();
    nym.notePrefChanged('lightningAddress');
    profileKeysMark(false);
}

function commitProfileKeysField(id, prompt) {
    if (id === 'newNickInput') commitProfileKeysNick(prompt);
    else if (id === 'nickEditBioInput') commitProfileKeysBio();
    else if (id === 'nickEditLightningInput') commitProfileKeysLightning();
}

function commitAllProfileKeys(prompt) {
    commitProfileKeysNick(prompt);
    commitProfileKeysBio();
    commitProfileKeysLightning();
}

function leaveProfileKeys() {
    if (profileKeysLive()) commitAllProfileKeys(false);
    flushProfileKeys();
}

function closedProfileKeys() {
    if (!profileKeysInSettings()) return;
    commitAllProfileKeys(false);
    flushProfileKeys();
    if (!profileKeysBlocked()) fillNickEditForm();
}

(function () {
    const FIELDS = ['newNickInput', 'nickEditBioInput', 'nickEditLightningInput'];
    document.addEventListener('focusout', (e) => {
        const t = e.target;
        if (!t || FIELDS.indexOf(t.id) < 0 || !profileKeysLive()) return;
        const rt = e.relatedTarget;
        const modal = document.getElementById('settingsModal');
        commitProfileKeysField(t.id, !!(rt && modal && modal.contains(rt) && !rt.closest('[data-modal-id="settingsModal"]')));
    }, true);
    document.addEventListener('keydown', (e) => {
        const t = e.target;
        if (e.key !== 'Enter' || e.isComposing || !t || (t.id !== 'newNickInput' && t.id !== 'nickEditLightningInput') || !profileKeysLive()) return;
        commitProfileKeysField(t.id, true);
    }, true);
    document.addEventListener('click', (e) => {
        const item = e.target && e.target.closest ? e.target.closest('#settingsNav .settings-nav-item') : null;
        if (item && item.dataset.stKey !== 'profile' && profileKeysPaneActive()) leaveProfileKeys();
    }, true);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') leaveProfileKeys();
    });
    window.addEventListener('pagehide', leaveProfileKeys);
    const watch = () => {
        const modal = document.getElementById('settingsModal');
        if (!modal || typeof MutationObserver !== 'function') return;
        let was = modal.classList.contains('active');
        new MutationObserver(() => {
            const now = modal.classList.contains('active');
            if (was && !now) closedProfileKeys();
            was = now;
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
    else watch();
})();

function updateBioCharCount() {
    const bioInput = document.getElementById('nickEditBioInput');
    const charCount = document.getElementById('nickEditBioCharCount');
    if (!bioInput || !charCount) return;
    const len = bioInput.value.length;
    const max = 150;
    charCount.textContent = `${len}/${max}`;
    charCount.classList.remove('warning', 'limit');
    if (len >= max) {
        charCount.classList.add('limit');
    } else if (len >= max * 0.8) {
        charCount.classList.add('warning');
    }
}

function updateFieldCharCount(input) {
    if (!input) return;
    const counter = document.getElementById(input.dataset.charCount);
    if (!counter) return;
    const nymField = typeof input.hasAttribute === 'function' && input.hasAttribute('data-nym-input') && window.NymSuffix;
    const max = nymField ? window.NymSuffix.MAX : parseInt(input.getAttribute('maxlength') || '0', 10);
    const len = nymField ? window.NymSuffix.count(input.value) : input.value.length;
    counter.textContent = max ? `${len}/${max}` : String(len);
    counter.classList.remove('warning', 'limit');
    if (max) {
        if (len >= max) counter.classList.add('limit');
        else if (len >= max * 0.8) counter.classList.add('warning');
    }
}

async function changeNick() {
    const baseNick = window.NymSuffix.normalize(document.getElementById('newNickInput').value, { pubkey: nym.pubkey });
    const currentBase = window.NymSuffix.normalize(nym.nym, { pubkey: nym.pubkey });

    const nickAlsoChanging = baseNick && baseNick !== currentBase;
    let profileDirty = false;

    const bioInput = document.getElementById('nickEditBioInput');
    if (bioInput) {
        const newBio = bioInput.value.trim().substring(0, 150);
        const currentBio = nym.getBio(nym.pubkey);
        if (newBio !== currentBio) {
            nym.userBios.set(nym.pubkey, newBio);
            localStorage.setItem('nym_bio', newBio);
            profileDirty = true;
        }
    }

    const lnInput = document.getElementById('nickEditLightningInput');
    if (lnInput) {
        const newLn = lnInput.value.trim();
        if (newLn !== (nym.lightningAddress || '')) {
            nym.lightningAddress = newLn || null;
            nym._lnStore(newLn, true);
            nym.updateLightningAddressDisplay();
            nym.notePrefChanged('lightningAddress');
            profileDirty = true;
        }
    }

    if (nickAlsoChanging) {
        // cmdNick publishes the kind 0 profile, including bio and lightning changes.
        closeModal('nickEditModal');
        const cmdResult = await nym.cmdNick(baseNick);
        if (localStorage.getItem('nym_auto_ephemeral') === 'true') {
            localStorage.setItem('nym_auto_ephemeral_nick', baseNick);
            if (cmdResult && cmdResult.nsec) {
                nymSecretSet('nym_dev_nsec', nym.nsecFromPrivkeyInput(cmdResult.nsec) || cmdResult.nsec);
            }
        }
        // If cmdNick was canceled but bio/lightning changed, still publish those.
        if (!cmdResult && profileDirty) {
            await nym.saveToNostrProfile();
        }
        nym.displaySystemMessage("Nym's profile changes saved");
        return;
    }

    await nym.saveToNostrProfile();
    closeModal('nickEditModal');
    nym.displaySystemMessage("Nym's profile changes saved");
}

function randomizeNick() {
    const generated = nym.generateRandomNym();
    const baseName = nym.stripPubkeySuffix(generated);
    document.getElementById('newNickInput').value = baseName;
    updateFieldCharCount(document.getElementById('newNickInput'));
    if (profileKeysLive()) commitProfileKeysNick(false);

    if (!nym.userAvatars.has(nym.pubkey)) {
        const preview = document.getElementById('nickEditAvatarPreview');
        if (preview) {
            preview.src = nym.generateAvatarSvg(baseName);
        }
    }
}

// Pre-generated keypair from setup modal avatar upload (reused in initializeNym).
let setupKeypair = null;
// Uploaded avatar URL from setup modal (applied to profile in initializeNym).
let setupAvatarUrl = null;
let setupBannerUrl = null;

function setAvatarUploadState(prefix, { spinning, statusText, statusType, btnText, btnDisabled, showRemove }) {
    const spinner = document.getElementById(prefix + 'AvatarSpinner');
    const status = document.getElementById(prefix + 'AvatarStatus');
    const uploadBtn = document.getElementById(prefix + 'AvatarUploadBtn');
    const removeBtn = document.getElementById(prefix + 'AvatarRemoveBtn');
    if (spinner) spinner.classList.toggle('active', !!spinning);
    if (status) {
        status.textContent = statusText || '';
        status.className = 'avatar-upload-status' + (statusType ? ' ' + statusType : '');
    }
    if (uploadBtn && btnText !== undefined) {
        uploadBtn.textContent = btnText;
        uploadBtn.disabled = !!btnDisabled;
    }
    if (removeBtn && showRemove !== undefined) {
        removeBtn.style.display = showRemove ? 'inline-flex' : 'none';
    }
}

async function handleSetupAvatarSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    if (file.type && !file.type.startsWith('image/')) {
        setAvatarUploadState('setup', { statusText: 'Please select an image file', statusType: 'error' });
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        setAvatarUploadState('setup', { statusText: 'Image must be under 5MB', statusType: 'error' });
        return;
    }

    const preview = document.getElementById('setupAvatarPreview');

    if (preview) {
        preview.src = URL.createObjectURL(file);
    }

    setAvatarUploadState('setup', {
        spinning: true,
        statusText: 'Uploading avatar...',
        statusType: 'uploading',
        btnText: 'Uploading...',
        btnDisabled: true,
        showRemove: false
    });

    if (!setupKeypair) {
        setupKeypair = await nym.generateKeypair();
    }

    const url = await nym.uploadAvatar(file);

    if (url) {
        setupAvatarUrl = url;
        if (preview) preview.src = url;
        setAvatarUploadState('setup', {
            spinning: false,
            statusText: 'Avatar uploaded successfully',
            statusType: 'success',
            btnText: 'Change photo',
            btnDisabled: false,
            showRemove: true
        });
    } else {
        if (preview) preview.src = nym.generateAvatarSvg(setupKeypair?.pubkey || 'default');
        setAvatarUploadState('setup', {
            spinning: false,
            statusText: 'Upload failed — try again',
            statusType: 'error',
            btnText: 'Choose photo',
            btnDisabled: false,
            showRemove: false
        });
    }

    event.target.value = '';
}

function removeSetupAvatar() {
    setupAvatarUrl = null;
    if (setupKeypair) {
        nym._avatarCacheDrop(nym.pubkey);
        nym.userAvatars.delete(nym.pubkey);
        localStorage.removeItem('nym_avatar_url');
    }
    const preview = document.getElementById('setupAvatarPreview');
    if (preview) preview.src = nym.generateAvatarSvg(setupKeypair?.pubkey || 'default');
    setAvatarUploadState('setup', {
        spinning: false, statusText: '', statusType: '',
        btnText: 'Choose photo', btnDisabled: false, showRemove: false
    });
}

async function handleSetupBannerSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    if (file.type && !file.type.startsWith('image/')) {
        setSetupBannerUploadState({ statusText: 'Please select an image file', statusType: 'error' });
        return;
    }
    if (file.size > 10 * 1024 * 1024) {
        setSetupBannerUploadState({ statusText: 'Image must be under 10MB', statusType: 'error' });
        return;
    }

    const preview = document.getElementById('setupBannerPreview');
    const placeholder = document.getElementById('setupBannerPlaceholder');

    if (preview) {
        preview.src = URL.createObjectURL(file);
        preview.style.display = 'block';
    }
    if (placeholder) placeholder.style.display = 'none';

    setSetupBannerUploadState({
        spinning: true,
        statusText: 'Uploading banner...',
        statusType: 'uploading',
        btnText: 'Uploading...',
        btnDisabled: true,
        showRemove: false
    });

    if (!setupKeypair) {
        setupKeypair = await nym.generateKeypair();
    }

    const url = await nym.uploadBanner(file);

    if (url) {
        setupBannerUrl = url;
        if (preview) preview.src = url;
        setSetupBannerUploadState({
            spinning: false,
            statusText: 'Banner uploaded successfully',
            statusType: 'success',
            btnText: 'Change banner',
            btnDisabled: false,
            showRemove: true
        });
    } else {
        if (preview) { preview.style.display = 'none'; }
        if (placeholder) placeholder.style.display = 'flex';
        setSetupBannerUploadState({
            spinning: false,
            statusText: 'Upload failed — try again',
            statusType: 'error',
            btnText: 'Choose banner',
            btnDisabled: false,
            showRemove: false
        });
    }

    event.target.value = '';
}

function setSetupBannerUploadState({ spinning, statusText, statusType, btnText, btnDisabled, showRemove }) {
    const spinner = document.getElementById('setupBannerSpinner');
    const status = document.getElementById('setupBannerStatus');
    const uploadBtn = document.getElementById('setupBannerUploadBtn');
    const removeBtn = document.getElementById('setupBannerRemoveBtn');
    if (spinner) spinner.classList.toggle('active', !!spinning);
    if (status) {
        status.textContent = statusText || '';
        status.className = 'avatar-upload-status' + (statusType ? ' ' + statusType : '');
    }
    if (uploadBtn && btnText !== undefined) {
        uploadBtn.textContent = btnText;
        uploadBtn.disabled = !!btnDisabled;
    }
    if (removeBtn && showRemove !== undefined) {
        removeBtn.style.display = showRemove ? 'inline-flex' : 'none';
    }
}

function removeSetupBanner() {
    setupBannerUrl = null;
    const preview = document.getElementById('setupBannerPreview');
    const placeholder = document.getElementById('setupBannerPlaceholder');
    if (preview) { preview.src = ''; preview.style.display = 'none'; }
    if (placeholder) placeholder.style.display = 'flex';
    localStorage.removeItem('nym_banner_url');
    setSetupBannerUploadState({
        spinning: false, statusText: '', statusType: '',
        btnText: 'Choose banner', btnDisabled: false, showRemove: false
    });
}

function updateSetupBioCharCount() {
    const input = document.getElementById('setupBioInput');
    const counter = document.getElementById('setupBioCharCount');
    if (input && counter) {
        counter.textContent = input.value.length + '/150';
    }
}

function fillPrivkeySlideout() {
    const nsecInput = document.getElementById('revealedNsecValue');
    if (nsecInput && nym.privkey) {
        try {
            const nsec = window.NostrTools.nip19.nsecEncode(nym.privkey);
            nsecInput.value = nsec;
        } catch (e) {
            nsecInput.value = 'Unable to encode private key';
        }
    } else if (nsecInput) {
        nsecInput.value = 'No private key available (using browser extension)';
    }
    refreshPqRootReveal();
}

// The recovery code sits beside the nsec with the same handling and warning.
function refreshPqRootReveal() {
    const reveal = document.getElementById('pqRootReveal');
    const link = document.getElementById('pqRootLink');
    if (!reveal || !link) return;
    const code = typeof nym.pqRootCode === 'function' ? nym.pqRootCode() : null;
    reveal.classList.toggle('nm-hidden', !code);
    link.classList.toggle('nm-hidden', !!code);
    const linkHint = document.getElementById('pqRootLinkHint');
    if (linkHint) {
        const unreadable = typeof nym.pqRootRowUnreadable === 'function' && nym.pqRootRowUnreadable();
        linkHint.textContent = unreadable
            ? 'This account\u2019s recovery-code record could not be read on this device. Paste your nympq1\u2026 code to restore it for this account.'
            : 'This device has no recovery code yet. Paste the one from a device that already has it \u2014 you will find it in this same panel there \u2014 so both can read the same quantum-resistant messages.';
    }
    if (!code) return;
    const input = document.getElementById('pqRootValue');
    if (input) { input.value = code; input.type = 'password'; }
    const fp = document.getElementById('pqRootFingerprint');
    if (fp) {
        const f = nym.pqRootFingerprint();
        // The fingerprint lets two devices be compared without showing the code.
        fp.textContent = f ? `Fingerprint: ${f}` : '';
    }
}

function togglePqRootVisibility() {
    const input = document.getElementById('pqRootValue');
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
}

function copyPqRoot() {
    const input = document.getElementById('pqRootValue');
    if (!input || !input.value) return;
    window.copySecretToClipboard(input.value).then(() => {
        const btn = document.getElementById('pqRootCopyBtn');
        if (!btn) return;
        const orig = btn.innerHTML;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.innerHTML = orig; }, 2000);
    }).catch(() => { });
}

async function linkPqRoot() {
    const input = document.getElementById('pqRootLinkInput');
    const status = document.getElementById('pqRootLinkStatus');
    if (!input) return;
    const code = (input.value || '').trim();
    if (!code) return;
    const verdict = typeof nym.pqRootLinkVerdict === 'function'
        ? nym.pqRootLinkVerdict(code) : 'invalid';
    if (verdict === 'mismatch') {
        if (status) status.textContent = 'That code does not match this account\u2019s current recovery code.';
        const replace = await window.showAppConfirm(
            'This code does not match the recovery code the account currently uses.\n\n'
            + 'If the current code was created by mistake, you can replace it with this one. '
            + 'Every device on this account will then need this code, and messages sealed to '
            + 'the current code will only stay readable on devices that still hold it.\n\n'
            + 'Replace the account\u2019s recovery code with the one you pasted?',
            { title: 'Replace the recovery code?', okLabel: 'Replace', danger: true });
        if (!replace) return;
        await replacePqRootWith(code, input, status);
        return;
    }
    const ok = verdict === 'ok' && linkPqRootCode(code);
    if (status) {
        status.textContent = ok
            ? 'Linked. This device can now read your quantum-resistant messages.'
            : 'That is not a valid nympq1\u2026 code. Check it and try again.';
    }
    if (!ok) return;
    input.value = '';
}

function linkPqRootCode(code) {
    const ok = typeof nym.pqRootLinkWithCode === 'function'
        && nym.pqRootLinkWithCode(code);
    if (!ok) return false;
    refreshPqRootReveal();
    // Republish so peers encapsulate to the root-seeded key from now on.
    if (typeof nym.publishPqAnnouncement === 'function') {
        try { nym.publishPqAnnouncement(); } catch (_) { }
    }
    // Categories sealed to the root-derived key couldn't be opened until now, so re-read them.
    if (typeof nym.reloadSettingsAfterPqLink === 'function') {
        nym.reloadSettingsAfterPqLink();
    }
    return true;
}

function restorePqRootFromBackup(code) {
    const trimmed = String(code || '').trim();
    const pubkey = nym.pubkey;
    return new Promise((resolve) => {
        const run = () => {
            if (!trimmed || nym.pubkey !== pubkey) { resolve('skipped'); return; }
            const current = typeof nym.pqRootCode === 'function' ? nym.pqRootCode() : null;
            if (current && current === trimmed) { resolve('same'); return; }
            const verdict = typeof nym.pqRootLinkVerdict === 'function'
                ? nym.pqRootLinkVerdict(trimmed) : 'invalid';
            if (verdict !== 'ok') { resolve(verdict); return; }
            resolve(linkPqRootCode(trimmed) ? 'linked' : 'invalid');
        };
        const until = Date.now() + 300000;
        const poll = () => {
            const settled = typeof nym.pqRootSettled !== 'function' || nym.pqRootSettled();
            if (settled || nym.pubkey !== pubkey) { run(); return; }
            if (Date.now() > until) { resolve('skipped'); return; }
            setTimeout(poll, 500);
        };
        poll();
    });
}
window.restorePqRootFromBackup = restorePqRootFromBackup;

async function replacePqRoot() {
    const input = document.getElementById('pqRootReplaceInput');
    const status = document.getElementById('pqRootReplaceStatus');
    if (!input) return;
    const code = (input.value || '').trim();
    if (!code) return;
    const verdict = typeof nym.pqRootLinkVerdict === 'function'
        ? nym.pqRootLinkVerdict(code) : 'invalid';
    if (verdict === 'invalid') {
        if (status) status.textContent = 'That is not a valid nympq1\u2026 code. Check it and try again.';
        return;
    }
    const current = typeof nym.pqRootCode === 'function' ? nym.pqRootCode() : null;
    if (current && current === code) {
        if (status) status.textContent = 'This device already uses that code.';
        return;
    }
    const confirmed = await window.showAppConfirm(
        'This replaces the recovery code this account uses with the one you pasted, on this device '
        + 'and in your synced account record.\n\nEvery other device on this account will then need '
        + 'the pasted code. Messages sealed to the current code stay readable only on devices that '
        + 'still hold it.\n\nReplace the recovery code?',
        { title: 'Replace the recovery code?', okLabel: 'Replace', danger: true });
    if (!confirmed) return;
    await replacePqRootWith(code, input, status);
}

async function replacePqRootWith(code, input, status) {
    if (status) status.textContent = 'Replacing\u2026';
    let ok = false;
    try {
        ok = typeof nym.pqRootReplaceWithCode === 'function'
            && await nym.pqRootReplaceWithCode(code);
    } catch (_) { ok = false; }
    if (status) {
        status.textContent = ok
            ? 'Replaced. This account now uses the code you pasted.'
            : 'The code could not be saved to your account right now. Check your connection and try again.';
    }
    if (!ok) return;
    if (input) input.value = '';
    refreshPqRootReveal();
}

function toggleNsecVisibility() {
    const input = document.getElementById('revealedNsecValue');
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
}

function copyRevealedNsec() {
    const input = document.getElementById('revealedNsecValue');
    if (!input || !input.value) return;
    window.copySecretToClipboard(input.value).then(() => {
        const btn = document.getElementById('nsecCopyBtn');
        if (btn) {
            const orig = btn.innerHTML;
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.innerHTML = orig; }, 2000);
        }
    }).catch(() => { });
}

// Uploads immediately since the keypair exists.
async function handleNickEditAvatarSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    if (file.type && !file.type.startsWith('image/')) {
        setAvatarUploadState('nickEdit', { statusText: 'Please select an image file', statusType: 'error' });
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        setAvatarUploadState('nickEdit', { statusText: 'Image must be under 5MB', statusType: 'error' });
        return;
    }

    const preview = document.getElementById('nickEditAvatarPreview');

    if (preview) {
        preview.src = URL.createObjectURL(file);
    }

    setAvatarUploadState('nickEdit', {
        spinning: true,
        statusText: 'Uploading avatar...',
        statusType: 'uploading',
        btnText: 'Uploading...',
        btnDisabled: true,
        showRemove: false
    });

    const url = await nym.uploadAvatar(file, { hold: profileKeysHold });

    if (url) {
        if (preview) preview.src = url;
        setAvatarUploadState('nickEdit', {
            spinning: false,
            statusText: 'Avatar updated successfully',
            statusType: 'success',
            btnText: 'Change photo',
            btnDisabled: false,
            showRemove: true
        });
    } else {
        if (preview) preview.src = nym.getAvatarUrl(nym.pubkey);
        setAvatarUploadState('nickEdit', {
            spinning: false,
            statusText: 'Upload failed — try again',
            statusType: 'error',
            btnText: 'Change photo',
            btnDisabled: false
        });
    }

    event.target.value = '';
}

function removeNickEditAvatar() {
    nym.removeAvatar({ hold: profileKeysHold });
    const preview = document.getElementById('nickEditAvatarPreview');
    if (preview) {
        preview.src = nym.getAvatarUrl(nym.pubkey);
    }
    setAvatarUploadState('nickEdit', {
        spinning: false, statusText: '', statusType: '',
        btnText: 'Change photo', btnDisabled: false, showRemove: false
    });
}

async function handleNickEditBannerSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    if (file.type && !file.type.startsWith('image/')) {
        setBannerUploadState({ statusText: 'Please select an image file', statusType: 'error' });
        return;
    }
    if (file.size > 10 * 1024 * 1024) {
        setBannerUploadState({ statusText: 'Image must be under 10MB', statusType: 'error' });
        return;
    }

    const preview = document.getElementById('nickEditBannerPreview');
    const placeholder = document.getElementById('nickEditBannerPlaceholder');

    if (preview) {
        preview.src = URL.createObjectURL(file);
        preview.style.display = 'block';
    }
    if (placeholder) placeholder.style.display = 'none';

    setBannerUploadState({
        spinning: true,
        statusText: 'Uploading banner...',
        statusType: 'uploading',
        btnText: 'Uploading...',
        btnDisabled: true,
        showRemove: false
    });

    const url = await nym.uploadBanner(file, { hold: profileKeysHold });

    if (url) {
        if (preview) preview.src = url;
        setBannerUploadState({
            spinning: false,
            statusText: 'Banner uploaded successfully',
            statusType: 'success',
            btnText: 'Change banner',
            btnDisabled: false,
            showRemove: true
        });
    } else {
        if (preview) { preview.style.display = 'none'; }
        if (placeholder) placeholder.style.display = 'flex';
        setBannerUploadState({
            spinning: false,
            statusText: 'Upload failed — try again',
            statusType: 'error',
            btnText: 'Choose banner',
            btnDisabled: false,
            showRemove: false
        });
    }

    event.target.value = '';
}

function setBannerUploadState({ spinning, statusText, statusType, btnText, btnDisabled, showRemove }) {
    const spinner = document.getElementById('nickEditBannerSpinner');
    const status = document.getElementById('nickEditBannerStatus');
    const uploadBtn = document.getElementById('nickEditBannerUploadBtn');
    const removeBtn = document.getElementById('nickEditBannerRemoveBtn');
    if (spinner) spinner.classList.toggle('active', !!spinning);
    if (status) {
        status.textContent = statusText || '';
        status.className = 'avatar-upload-status' + (statusType ? ' ' + statusType : '');
    }
    if (uploadBtn && btnText !== undefined) {
        uploadBtn.textContent = btnText;
        uploadBtn.disabled = !!btnDisabled;
    }
    if (removeBtn && showRemove !== undefined) {
        removeBtn.style.display = showRemove ? 'inline-flex' : 'none';
    }
}

function removeNickEditBanner() {
    nym.removeBanner({ hold: profileKeysHold });
    const preview = document.getElementById('nickEditBannerPreview');
    const placeholder = document.getElementById('nickEditBannerPlaceholder');
    if (preview) { preview.src = ''; preview.style.display = 'none'; }
    if (placeholder) placeholder.style.display = 'flex';
    setBannerUploadState({
        spinning: false, statusText: '', statusType: '',
        btnText: 'Choose banner', btnDisabled: false, showRemove: false
    });
}

let devNsecResolve = null;
let devNsecContext = null;

function showDevNsecModal(context) {
    return new Promise((resolve) => {
        devNsecResolve = resolve;
        devNsecContext = context;
        document.getElementById('devNsecInput').value = '';
        document.getElementById('devNsecError').style.display = 'none';
        document.getElementById('devNsecModal').classList.add('active');
    });
}

function cancelDevNsec() {
    closeModal('devNsecModal');
    if (devNsecResolve) {
        devNsecResolve(null);
        devNsecResolve = null;
    }
}

function verifyDevNsec() {
    const nsec = document.getElementById('devNsecInput').value.trim();
    const result = nym.verifyDeveloperNsec(nsec);
    if (result.valid) {
        document.getElementById('devNsecError').style.display = 'none';
        closeModal('devNsecModal');
        if (devNsecResolve) {
            devNsecResolve({ ...result, nsec });
            devNsecResolve = null;
        }
    } else {
        document.getElementById('devNsecError').style.display = 'block';
    }
}

async function showSettings() {
    nym.updateRelayStatus();
    if (nym.pubkey && hostNickEditForm('settings')) {
        fillNickEditForm();
        profileKeysOpened();
    }
    if (window.NymKeyBackup) window.NymKeyBackup.refresh();
    if (window.NymPasskeyBackup) window.NymPasskeyBackup.refresh();
    const settingsSearchInput = document.getElementById('settingsSearchInput');
    if (settingsSearchInput) settingsSearchInput.value = '';
    window.filterSettings('');
    window.restoreSettingsSectionState();
    if (typeof nym.refreshSpeechModelSettings === 'function') nym.refreshSpeechModelSettings();

    const colorModeGroup = document.getElementById('colorModeGroup');
    if (colorModeGroup) {
        const currentMode = nym.getColorMode();
        colorModeGroup.querySelectorAll('.color-mode-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === currentMode);
            btn.onclick = () => {
                colorModeGroup.querySelectorAll('.color-mode-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                localStorage.setItem('nym_color_mode', btn.dataset.mode);
                nym.applyColorMode();
                nym.notePrefChanged('colorMode');
            };
        });
    }

    const proximityToggle = document.getElementById('proximityToggle');
    if (proximityToggle) {
        proximityToggle.checked = !!nym.settings.sortByProximity;
    }

    const blurSelect = document.getElementById('blurImagesSelect');
    if (blurSelect) {
        blurSelect.value = nym.blurOthersImages === 'friends' ? 'friends' : (nym.blurOthersImages ? 'true' : 'false');
    }

    // Hidden, kept for compatibility.
    const autoEphemeralSelect = document.getElementById('autoEphemeralSelect');
    if (autoEphemeralSelect) {
        const autoEphemeral = localStorage.getItem('nym_auto_ephemeral') === 'true';
        autoEphemeralSelect.value = autoEphemeral ? 'true' : 'false';
    }

    const translateLangSelect = document.getElementById('translateLanguageSelect');
    if (translateLangSelect) {
        translateLangSelect.value = nym.settings.translateLanguage || '';
    }

    if (typeof nym.populateUiLanguageSelect === 'function') nym.populateUiLanguageSelect();
    const uiLangSelect = document.getElementById('uiLanguageSelect');
    if (uiLangSelect) {
        uiLangSelect.value = nym.getUiLanguage ? nym.getUiLanguage() : '';
    }

    const gesturesEnabledToggle = document.getElementById('gesturesEnabledToggle');
    const swipeLeftSelect = document.getElementById('swipeLeftActionSelect');
    const swipeRightSelect = document.getElementById('swipeRightActionSelect');
    const swipeThresholdSelect = document.getElementById('swipeThresholdSelect');
    const swipeLeftGroup = document.getElementById('swipeLeftActionGroup');
    const swipeRightGroup = document.getElementById('swipeRightActionGroup');
    const swipeThresholdGroup = document.getElementById('swipeThresholdGroup');
    const swipeReactEmojiGroup = document.getElementById('swipeReactEmojiGroup');
    const swipeReactEmojiBtn = document.getElementById('swipeReactEmojiBtn');
    const swipeReactEmojiPreview = document.getElementById('swipeReactEmojiPreview');
    if (gesturesEnabledToggle) {
        gesturesEnabledToggle.checked = nym.settings.gesturesEnabled !== false;
    }
    if (swipeLeftSelect) swipeLeftSelect.value = nym.settings.swipeLeftAction || 'quote';
    if (swipeRightSelect) swipeRightSelect.value = nym.settings.swipeRightAction || 'translate';
    if (swipeThresholdSelect) {
        const t = String(nym.settings.swipeThreshold || 60);
        swipeThresholdSelect.value = ['40', '60', '80', '100'].includes(t) ? t : '60';
    }
    syncHoverActionsUi();
    let pendingReactEmoji = nym.settings.swipeReactEmoji || '❤️';
    const renderEmojiPreview = (emoji) => {
        if (!swipeReactEmojiPreview) return;
        const m = typeof emoji === 'string' && emoji.match(/^:([a-zA-Z0-9_]+):$/);
        if (m && nym.customEmojis && nym.customEmojis.has(m[1])) {
            swipeReactEmojiPreview.innerHTML = nym.renderCustomEmojiImg(m[1], 'swipe-react-emoji-preview-img') || nym.escapeHtml(emoji);
        } else {
            swipeReactEmojiPreview.textContent = emoji;
        }
    };
    renderEmojiPreview(pendingReactEmoji);
    const openSwipeReactEmojiPicker = () => {
        if (!swipeReactEmojiBtn || typeof nym.showEnhancedReactionPicker !== 'function') return;
        nym.showEnhancedReactionPicker(null, swipeReactEmojiBtn, (emoji) => {
            pendingReactEmoji = emoji;
            nym.settings.swipeReactEmoji = emoji;
            localStorage.setItem('nym_swipe_react_emoji', emoji);
            localStorage.setItem('nym_swipe_react_emoji_ts', String(Math.floor(Date.now() / 1000)));
            renderEmojiPreview(emoji);
            nym.notePrefChanged([]);
        });
    };
    if (swipeReactEmojiBtn) swipeReactEmojiBtn.onclick = openSwipeReactEmojiPicker;

    const updateSwipeSubsettings = () => {
        const show = !gesturesEnabledToggle || gesturesEnabledToggle.checked;
        if (swipeLeftGroup) swipeLeftGroup.style.display = show ? '' : 'none';
        if (swipeRightGroup) swipeRightGroup.style.display = show ? '' : 'none';
        if (swipeThresholdGroup) swipeThresholdGroup.style.display = show ? '' : 'none';
        const needsEmoji = show && (swipeLeftSelect?.value === 'react' || swipeRightSelect?.value === 'react');
        if (swipeReactEmojiGroup) swipeReactEmojiGroup.style.display = needsEmoji ? '' : 'none';
    };
    updateSwipeSubsettings();
    if (gesturesEnabledToggle) gesturesEnabledToggle.onchange = updateSwipeSubsettings;

    const handleSwipeActionChange = (selectEl) => {
        if (!selectEl) return;
        const prev = selectEl.dataset.prevValue || nym.settings[selectEl.id === 'swipeLeftActionSelect' ? 'swipeLeftAction' : 'swipeRightAction'] || '';
        if (selectEl.value === 'react' && prev !== 'react' && !localStorage.getItem('nym_swipe_react_emoji')) {
            openSwipeReactEmojiPicker();
        }
        selectEl.dataset.prevValue = selectEl.value;
        updateSwipeSubsettings();
    };
    if (swipeLeftSelect) {
        swipeLeftSelect.dataset.prevValue = swipeLeftSelect.value;
        swipeLeftSelect.onchange = () => handleSwipeActionChange(swipeLeftSelect);
    }
    if (swipeRightSelect) {
        swipeRightSelect.dataset.prevValue = swipeRightSelect.value;
        swipeRightSelect.onchange = () => handleSwipeActionChange(swipeRightSelect);
    }

    const nickStyleSelect = document.getElementById('nickStyleSelect');
    if (nickStyleSelect) {
        nickStyleSelect.value = nym.settings.nickStyle || 'fancy';
    }

    const hideNonPinnedToggle = document.getElementById('hideNonPinnedToggle');
    if (hideNonPinnedToggle) {
        hideNonPinnedToggle.checked = !!nym.hideNonPinned;
    }

    nym.updateHiddenChannelsList();
    if (typeof nym.updateFavoriteChannelsList === 'function') nym.updateFavoriteChannelsList();

    const pinnedSearchInput = document.getElementById('pinnedLandingChannelSearch');
    const pinnedValueInput = document.getElementById('pinnedLandingChannelValue');
    const pinnedDropdown = document.getElementById('pinnedLandingChannelDropdown');

    if (pinnedSearchInput && pinnedValueInput && pinnedDropdown) {
        const currentPinned = nym.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };

        const channelOptions = [];

        const geoOption = (group, geohash) => ({
            group,
            get label() {
                const location = nym._geoPlaceLabel(geohash);
                return location ? `#${geohash} (${location})` : `#${geohash}`;
            },
            value: { type: 'geohash', geohash: geohash },
            get searchText() { return (geohash + ' ' + (nym._geoPlaceLabel(geohash) || '')).toLowerCase(); }
        });

        nym.commonGeohashes.forEach(geohash => {
            channelOptions.push(geoOption('Common Geohash Channels', geohash));
        });

        Array.from(nym.channels.entries())
            .filter(([key, val]) => nym.isValidGeohash(key) && !nym.commonGeohashes.includes(key))
            .forEach(([geohash]) => {
                channelOptions.push(geoOption('Joined Geohash Channels', geohash));
            });

        const currentOption = channelOptions.find(opt =>
            JSON.stringify(opt.value) === JSON.stringify(currentPinned)
        );
        if (currentOption) {
            pinnedSearchInput.value = currentOption.label;
            pinnedValueInput.value = JSON.stringify(currentOption.value);
        } else {
            pinnedSearchInput.value = '#nymchat';
            pinnedValueInput.value = JSON.stringify({ type: 'geohash', geohash: 'nymchat' });
        }

        const renderOptions = (filter = '') => {
            const filterLower = filter.toLowerCase().replace(/^#/, '');
            const filtered = filter
                ? channelOptions.filter(opt => opt.searchText.includes(filterLower))
                : channelOptions;

            if (filtered.length === 0) {
                pinnedDropdown.innerHTML = '<div class="nm-app-1">No channels found</div>';
                return;
            }

            const grouped = {};
            filtered.forEach(opt => {
                if (!grouped[opt.group]) grouped[opt.group] = [];
                grouped[opt.group].push(opt);
            });

            let html = '';
            Object.keys(grouped).forEach(groupName => {
                html += `<div class="nm-app-2">${groupName}</div>`;
                grouped[groupName].forEach(opt => {
                    const geoAttr = opt.value && opt.value.type === 'geohash' && nym.isValidGeohash(opt.value.geohash) ? ` data-geohash="${nym.escapeHtml(String(opt.value.geohash).toLowerCase())}"` : '';
                    html += `<div class="channel-dropdown-option nm-app-3"${geoAttr} data-value='${JSON.stringify(opt.value)}'>${nym.escapeHtml(opt.label)}</div>`;
                });
            });

            pinnedDropdown.innerHTML = html;

            pinnedDropdown.querySelectorAll('.channel-dropdown-option').forEach(option => {
                option.addEventListener('mouseenter', function () {
                    this.style.background = 'var(--background)';
                });
                option.addEventListener('mouseleave', function () {
                    this.style.background = 'transparent';
                });
                option.addEventListener('click', function () {
                    commitLanding(this.dataset.value, this.textContent);
                });
            });
        };

        const commitLanding = (raw, label) => {
            let value;
            try { value = JSON.parse(raw); } catch (_) { return; }
            if (!value || value.type !== 'geohash' || typeof value.geohash !== 'string' || !value.geohash) return;
            pinnedSearchInput.value = label;
            pinnedValueInput.value = JSON.stringify(value);
            pinnedDropdown.style.display = 'none';
            if (JSON.stringify(nym.pinnedLandingChannel || null) === JSON.stringify(value)) return;
            nym.pinnedLandingChannel = value;
            nym.settings.pinnedLandingChannel = value;
            localStorage.setItem('nym_pinned_landing_channel', JSON.stringify(value));
            nym.notePrefChanged('pinnedLandingChannel');
        };
        const committedLabel = () => {
            const cur = nym.pinnedLandingChannel || { type: 'geohash', geohash: 'nymchat' };
            const opt = channelOptions.find(o => JSON.stringify(o.value) === JSON.stringify(cur));
            return opt ? opt.label : '#' + (cur.geohash || 'nymchat');
        };

        if (typeof pinnedSearchInput._nymUnbind === 'function') pinnedSearchInput._nymUnbind();
        const onFocus = () => {
            renderOptions(pinnedSearchInput.value);
            pinnedDropdown.style.display = 'block';
        };
        const onInput = () => {
            renderOptions(pinnedSearchInput.value);
            pinnedDropdown.style.display = 'block';
        };
        const onKey = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const first = pinnedDropdown.querySelector('.channel-dropdown-option');
                if (first && pinnedDropdown.style.display !== 'none') commitLanding(first.dataset.value, first.textContent);
            } else if (e.key === 'Escape' && pinnedDropdown.style.display !== 'none') {
                e.stopPropagation();
                pinnedDropdown.style.display = 'none';
                pinnedSearchInput.value = committedLabel();
            }
        };
        const onBlur = () => {
            setTimeout(() => {
                pinnedDropdown.style.display = 'none';
                if (document.activeElement !== pinnedSearchInput) pinnedSearchInput.value = committedLabel();
            }, 200);
        };
        const onDown = (e) => { e.preventDefault(); };
        const settingsModalEl = document.getElementById('settingsModal');
        const onSheetEscape = (e) => {
            if (document.activeElement !== pinnedSearchInput || getComputedStyle(pinnedDropdown).display === 'none') return;
            e.preventDefault();
            pinnedDropdown.style.display = 'none';
            pinnedSearchInput.value = committedLabel();
        };
        pinnedSearchInput.addEventListener('focus', onFocus);
        pinnedSearchInput.addEventListener('input', onInput);
        pinnedSearchInput.addEventListener('keydown', onKey);
        pinnedSearchInput.addEventListener('blur', onBlur);
        pinnedDropdown.addEventListener('mousedown', onDown);
        if (settingsModalEl) settingsModalEl.addEventListener('nym-sheet-escape', onSheetEscape);
        pinnedSearchInput._nymUnbind = () => {
            pinnedSearchInput.removeEventListener('focus', onFocus);
            pinnedSearchInput.removeEventListener('input', onInput);
            pinnedSearchInput.removeEventListener('keydown', onKey);
            pinnedSearchInput.removeEventListener('blur', onBlur);
            pinnedDropdown.removeEventListener('mousedown', onDown);
            if (settingsModalEl) settingsModalEl.removeEventListener('nym-sheet-escape', onSheetEscape);
        };
    }

    const themeSelect = document.getElementById('themeSelect');
    themeSelect.value = nym.settings.theme;

    const soundSelect = document.getElementById('soundSelect');
    soundSelect.value = nym.settings.sound;
    document.getElementById('autoscrollToggle').checked = String(nym.settings.autoscroll) === 'true';
    const threadsToggleEl = document.getElementById('threadsToggle');
    if (threadsToggleEl) threadsToggleEl.checked = nym.settings.threadsEnabled !== false;
    document.getElementById('timestampToggle').checked = String(nym.settings.showTimestamps) === 'true';
    document.getElementById('timeFormatSelect').value = nym.settings.timeFormat;
    const dateFormatSelectEl = document.getElementById('dateFormatSelect');
    if (dateFormatSelectEl) dateFormatSelectEl.value = nym.settings.dateFormat || 'default';

    const dateFormatGroup = document.getElementById('dateFormatGroup');
    if (dateFormatGroup) {
        dateFormatGroup.style.display = nym.settings.showTimestamps ? 'block' : 'none';
    }
    const timeFormatGroup = document.getElementById('timeFormatGroup');
    if (timeFormatGroup) {
        timeFormatGroup.style.display = nym.settings.showTimestamps ? 'block' : 'none';
    }

    nym.updateBlockedList();
    nym.updateFriendsList();
    nym.updateKeywordList();
    nym.updateBlockedChannelsList();
    if (typeof nym.updateBlockedEmojiPacksList === 'function') nym.updateBlockedEmojiPacksList();
    nym.updateBlockedRelaysList();

    const acceptPMsSel = document.getElementById('acceptPMsSelect');
    if (acceptPMsSel) {
        acceptPMsSel.value = nym.settings.acceptPMs || 'enabled';
    }

    const acceptCallsSel = document.getElementById('acceptCallsSelect');
    if (acceptCallsSel) {
        acceptCallsSel.value = nym.settings.acceptCalls || 'enabled';
    }

    // Read-only PQ status line, so users can see why a device receives classical encryption.
    const pqStatus = document.getElementById('pqStatus');
    if (pqStatus) {
        const capable = typeof nym.pqCapable === 'function' && nym.pqCapable();
        // Only root-seeded earns the unqualified "Active".
        const rootHeld = typeof nym.pqHasRoot === 'function' && nym.pqHasRoot();
        const sendOnly = !capable && typeof nym.pqEnabled === 'function' && nym.pqEnabled();

        const peers = typeof nym.pqKnownPeers === 'function' ? nym.pqKnownPeers().length : 0;
        const reach = peers > 0
            ? ` Currently in use with ${peers} contact${peers === 1 ? '' : 's'}.`
            : ' No contact has published a post-quantum key yet, so messages are'
              + ' still going out on standard encryption. This turns on by itself'
              + ' as soon as one does.';
        // Green only when on end to end, matching the mobile apps.
        pqStatus.classList.toggle('pq-status-active', !!(capable && rootHeld));
        pqStatus.innerHTML = (capable && rootHeld)
            ? '<strong>Active</strong> for messages with other Nymchat users.' + reach
            : capable
                ? '<strong>Active, but on the older key:</strong> this device has no nympq1\u2026 recovery code yet. It is set up automatically the first time this account reaches the network \u2014 until then, messages use a key derived from your nsec.' + reach
                : sendOnly
                ? '<strong>Active for messages you send</strong> to other Nymchat users. Messages you receive, and your own synced settings and history, stay on standard encryption until this device has your nympq1\u2026 recovery code.' + reach
                : '<strong>Not available.</strong> Post-quantum encryption needs the ML-KEM implementation, which did not load.';
        const roster = document.getElementById('pqDeviceRoster');
        if (roster) {
            const devices = (capable && typeof nym.pqDeviceRoster === 'function')
                ? nym.pqDeviceRoster() : [];
            roster.textContent = devices.length
                ? 'Devices seen on a post-quantum-capable build: ' + devices.map(d =>
                    (d.isSelf ? 'this device' : 'another device')
                    + (d.ver ? ' (' + d.ver + ')' : '')).join(', ') + '.'
                : '';
        }
        // Only shown when the user can act on it.
        const rootHint = document.getElementById('pqRootSettingsHint');
        if (rootHint) {
            const has = typeof nym.pqHasRoot === 'function' && nym.pqHasRoot();
            rootHint.textContent = has ? ''
                : 'This device has no recovery code yet, so its messages are protected by a key derived from your nsec — which a quantum computer would recover along with the nsec. Paste the nympq1\u2026 code from a device that has one, in View or Edit Nym\u2019s Details.';
        }
    }

    if (typeof nym.fsRenderToggles === 'function') nym.fsRenderToggles();

    const dmEnabledSel = document.getElementById('dmForwardSecrecyToggle');
    const dmTtlSel = document.getElementById('dmTTLSelect');
    const dmTtlGroup = document.getElementById('dmTTLGroup');

    if (dmEnabledSel && dmTtlSel && dmTtlGroup) {
        dmEnabledSel.checked = !!nym.settings.dmForwardSecrecyEnabled;
        dmTtlSel.value = String(nym.settings.dmTTLSeconds || 86400);
        dmTtlGroup.style.display = '';
        dmTtlGroup.classList.toggle('nm-hidden', !nym.settings.dmForwardSecrecyEnabled);

        dmEnabledSel.onchange = () => {
            dmTtlGroup.classList.toggle('nm-hidden', !dmEnabledSel.checked);
        };
    }

    const VALID_INDICATOR_SCOPES = ['disabled', 'pms', 'groups', 'pms-groups', 'everywhere'];
    const readReceiptsSel = document.getElementById('readReceiptsSelect');
    if (readReceiptsSel) {
        const scope = nym.settings.readReceiptsScope;
        readReceiptsSel.value = VALID_INDICATOR_SCOPES.includes(scope) ? scope : 'everywhere';
    }

    const torStatus = document.getElementById('torStatus');
    if (torStatus && typeof nym.checkTor === 'function') {
        nym.checkTor().then((on) => {
            torStatus.hidden = !on;
            torStatus.textContent = on ? nym.uiText('You are connected through Tor.') : '';
        });
    }

    const coverToggle = document.getElementById('coverTrafficToggle');
    if (coverToggle && typeof nym.coverTrafficOn === 'function') coverToggle.checked = nym.coverTrafficOn();
    if (typeof nym._syncMeshSettings === 'function') nym._syncMeshSettings();
    const typingIndicatorsSel = document.getElementById('typingIndicatorsSelect');
    if (typingIndicatorsSel) {
        const scope = nym.settings.typingIndicatorsScope;
        typingIndicatorsSel.value = VALID_INDICATOR_SCOPES.includes(scope) ? scope : 'everywhere';
    }

    const channelCountsToggle = document.getElementById('channelCountsToggle');
    if (channelCountsToggle) channelCountsToggle.checked = nym.settings.channelCounts !== false;

    const showStatusSel = document.getElementById('showStatusSelect');
    if (showStatusSel) {
        showStatusSel.value = nym.settings.showStatus === false ? 'false'
            : (nym.settings.showStatus === 'friends' ? 'friends' : 'true');
    }

    const cachePMsToggle = document.getElementById('cachePMsToggle');
    if (cachePMsToggle) {
        cachePMsToggle.checked = nym.settings.cachePMs !== false;
    }

    initWallpaperUI();

    const currentLayout = nym.settings.chatLayout || 'irc';
    document.querySelectorAll('.layout-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.layout === currentLayout);
    });

    const currentView = nym.settings.chatViewMode === 'columns' ? 'columns' : 'single';
    document.querySelectorAll('.view-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.view === currentView);
    });

    const transparencySel = document.getElementById('transparencySelect');
    if (transparencySel) {
        transparencySel.value = nym.settings.transparencyEnabled === true ? 'true' : 'false';
    }

    const columnsWallpaperToggle = document.getElementById('columnsWallpaperToggle');
    if (columnsWallpaperToggle) {
        columnsWallpaperToggle.checked = nym.settings.columnsWallpaper === true;
    }

    const textSizeSlider = document.getElementById('textSizeSlider');
    const textSizeValue = document.getElementById('textSizeValue');
    if (textSizeSlider) {
        const currentSize = nym.settings.textSize || 15;
        textSizeSlider.value = currentSize;
        if (textSizeValue) textSizeValue.textContent = currentSize + 'px';
    }

    const gcPmOnlyToggle = document.getElementById('groupChatPMOnlyToggle');
    if (gcPmOnlyToggle) {
        gcPmOnlyToggle.checked = !!nym.settings.groupChatPMOnlyMode;
        const geohashSettings = document.querySelectorAll('[data-geohash-setting]');
        geohashSettings.forEach(el => {
            el.style.display = nym.settings.groupChatPMOnlyMode ? 'none' : '';
        });
        gcPmOnlyToggle.onchange = function () {
            const enabled = this.checked;
            geohashSettings.forEach(el => {
                el.style.display = enabled ? 'none' : '';
            });
        };
    }

    const lowDataToggle = document.getElementById('lowDataModeToggle');
    if (lowDataToggle) {
        lowDataToggle.checked = !!nym.settings.lowDataMode;
    }

    const powDifficultySelect = document.getElementById('powDifficultySelect');
    if (powDifficultySelect) {
        powDifficultySelect.value = String(normalizePowDifficulty(localStorage.getItem('nym_pow_difficulty')));
    }

    const appVerifiedToggle = document.getElementById('appVerifiedToggle');
    if (appVerifiedToggle) {
        appVerifiedToggle.checked = normalizeAppVerifiedFilter(localStorage.getItem('nym_app_verified_filter')) === 'on';
    }

    if (typeof nym._syncSpamFilterUi === 'function') nym._syncSpamFilterUi();

    const active = new Set(Array.isArray(nym.filterPacks) ? nym.filterPacks : []);
    document.querySelectorAll('[data-filter-pack]').forEach((box) => {
        box.checked = active.has(box.dataset.filterPack);
    });

    nym.renderPendingSettingsTransfers();

    refreshAppCacheSize();

    document.getElementById('settingsModal').classList.add('active');
    if (typeof nym.settingsSyncOpened === 'function') nym.settingsSyncOpened();
}

// Format a byte count into a short human-readable string (e.g. 1.2 MB).
function formatCacheBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

async function countAppCacheItems() {
    const counts = { profiles: 0, channels: 0, pms: 0, reactions: 0, totalBytes: 0 };
    if (!nym || typeof nym._cacheGetAll !== 'function') return counts;
    try {
        const [profiles, channels, pms, reactions] = await Promise.all([
            nym._cacheGetAll('profiles'),
            nym._cacheGetAll('channels'),
            nym._cacheGetAll('pms'),
            nym._cacheGetAll('reactions')
        ]);
        counts.profiles = profiles.length;
        counts.channels = channels.length;
        counts.pms = pms.length;
        counts.reactions = reactions.length;
        const all = [].concat(profiles, channels, pms, reactions);
        for (const r of all) {
            try { counts.totalBytes += JSON.stringify(r).length; } catch (_) { }
        }
    } catch (_) { }
    return counts;
}

async function probeAppCacheWritable() {
    if (!nym || typeof nym._cachePut !== 'function' || typeof nym._cacheGetAll !== 'function') {
        return { ok: false, reason: 'no cache module' };
    }
    if (nym._cacheDisabled) return { ok: false, reason: 'cache disabled' };
    const marker = `probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
        await nym._cachePut('meta', { key: '__probe__', marker });
        const all = await nym._cacheGetAll('meta');
        const found = all.find(r => r && r.key === '__probe__');
        if (found && found.marker === marker) return { ok: true };
        return { ok: false, reason: 'write did not persist' };
    } catch (e) {
        return { ok: false, reason: (e && e.message) || 'exception' };
    }
}

async function refreshAppCacheSize() {
    const el = document.getElementById('appCacheSizeDisplay');
    if (!el) return;
    el.textContent = 'Calculating…';
    let estimateUsage = 0;
    try {
        if (navigator.storage && typeof navigator.storage.estimate === 'function') {
            const est = await navigator.storage.estimate();
            if (Number.isFinite(est.usage) && est.usage > 0) {
                estimateUsage = est.usage;
            }
        }
    } catch (_) { }

    const counts = await countAppCacheItems();
    const totalItems = counts.profiles + counts.channels + counts.pms + counts.reactions;
    const sizeBytes = estimateUsage > 0 ? estimateUsage : counts.totalBytes;

    if (totalItems === 0 && sizeBytes === 0) {
        const probe = await probeAppCacheWritable();
        if (!probe.ok) {
            el.textContent = nymUiArgs('IndexedDB unavailable ({reason}) — cache disabled in this app', { reason: probe.reason });
        } else {
            el.textContent = 'No cached data on device yet';
        }
        return;
    }

    const sizeStr = formatCacheBytes(sizeBytes);
    const breakdown =
        `${counts.channels} channel${counts.channels === 1 ? '' : 's'}, ` +
        `${counts.pms} PM/group thread${counts.pms === 1 ? '' : 's'}, ` +
        `${counts.profiles} profile${counts.profiles === 1 ? '' : 's'}, ` +
        `${counts.reactions} reaction record${counts.reactions === 1 ? '' : 's'}`;
    el.textContent = `${sizeStr} cached on device — ${breakdown}`;
}


// Clears the on-device app cache only.
async function clearLocalStorageCache() {
    if (!(await window.showAppConfirm('Clear cached channel history, PMs, group chats, profiles, and reactions? This will not log you out or change your settings.', { danger: true, okLabel: 'Clear' }))) {
        return;
    }

    try {
        if (typeof nym.resetCache === 'function') {
            await nym.resetCache();
        }
    } catch (_) { }

    // Mirror the wipe in memory so the UI reflects it without a reload.
    try {
        if (nym.messages && typeof nym.messages.clear === 'function') nym.messages.clear();
        if (nym.pmMessages && typeof nym.pmMessages.clear === 'function') nym.pmMessages.clear();
        if (nym.reactions && typeof nym.reactions.clear === 'function') nym.reactions.clear();
        if (nym._bitchatRx && typeof nym._bitchatRx.clear === 'function') nym._bitchatRx.clear();
        if (nym.userBios && typeof nym.userBios.clear === 'function') nym.userBios.clear();
        if (nym.channelDOMCache && typeof nym.channelDOMCache.clear === 'function') nym.channelDOMCache.clear();
        if (nym.processedPMEventIds && typeof nym.processedPMEventIds.clear === 'function') nym.processedPMEventIds.clear();
        // Reset the decrypted-this-run set, or re-fetched wraps would never be unwrapped again.
        if (nym._decryptedWrapIds && typeof nym._decryptedWrapIds.clear === 'function') nym._decryptedWrapIds.clear();
        if (nym.deletedEventIds && typeof nym.deletedEventIds.clear === 'function') nym.deletedEventIds.clear();
    } catch (_) { }

    try {
        const messagesEl = document.getElementById('messages');
        if (messagesEl) messagesEl.innerHTML = '';
    } catch (_) { }

    nym.displaySystemMessage('Local storage cache cleared. Settings, group memberships, and login preserved.');
    closeModal('settingsModal');
}

async function deleteAccountAndWipe() {
    const ui = (text, vars) => {
        let out = typeof nym.uiText === 'function' ? nym.uiText(text) : text;
        if (vars) for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k]));
        return out;
    };
    const plan = await nym.deleteAccountTargets();
    const total = plan.jobs.length + plan.blocked;
    const parts = [];
    if (total > 1) parts.push(ui('This covers all {n} identities saved on this device.', { n: total }));
    parts.push(ui('On this device: your keys, messages, settings and post-quantum recovery code.'));
    parts.push(ui('On our servers: your synced settings, profile, PM and group archive, Nymbot conversations, scheduled messages, our copy of your public posts, your Nymbot credits and purchase records, reports you filed, and the spam-filter and app-check records about you.'));
    if (plan.blocked === 1) parts.push(ui("1 identity is locked or uses a signer that isn't connected, so its server data can't be deleted from here. Switch to it and delete it first, or continue to remove it from this device only."));
    else if (plan.blocked > 1) parts.push(ui("{n} identities are locked or use a signer that isn't connected, so their server data can't be deleted from here. Switch to each one and delete it first, or continue to remove them from this device only.", { n: plan.blocked }));
    parts.push(ui('Other devices signed in to these identities will also be wiped the next time they connect.'));
    parts.push(ui("Public relays: posts and messages you sent to Nostr relays are kept by the relay operators and can't be deleted by us."));
    parts.push(ui('Key backups you saved to iCloud or Google Drive stay there. Delete them in that service if you no longer want them.'));
    parts.push(ui('Any remaining Nymbot credits will be lost.'));
    const pocket = typeof nym._ecashLeaveLine === 'function' ? nym._ecashLeaveLine() : '';
    if (pocket) parts.push(pocket);
    parts.push(ui('This cannot be undone.'));
    const ok = await window.showAppConfirm(parts.join('\n\n'), {
        title: ui('Delete account data and wipe device?'),
        danger: true,
        okLabel: ui('Delete')
    });
    if (!ok) return;
    try { window.closeModal('settingsModal'); } catch (_) { }
    nym.deleteAccountAndWipe(plan);
}
async function resetSettings() {
    if (!(await window.showAppConfirm('Reset all settings and preferences to defaults? This will reset theme, layout, wallpaper, sound, favorited/hidden/blocked channels, blocked users, and blocked keywords. Your login, group memberships, and PMs will be preserved.', { danger: true, okLabel: 'Reset' }))) {
        return;
    }

    // Keys not listed here (identity, login, groups, PMs, purchases, profile) are preserved.
    const SETTINGS_KEY_EXACT = new Set([
        'nym_theme', 'nym_color_mode',
        'nym_chat_layout',
        'nym_wallpaper_type', 'nym_wallpaper_custom_url',
        'nym_text_size', 'nym_transparency_enabled', 'nym_nick_style', 'nym_show_status',
        'nym_autoscroll', 'nym_timestamps', 'nym_time_format', 'nym_date_format',
        'nym_sound', 'nym_notifications_enabled', 'nym_notify_friends_only',
        'nym_sort_proximity',
        'nym_dm_fwdsec_enabled', 'nym_dm_ttl_seconds',
        'nym_read_receipts_enabled', 'nym_typing_indicators_enabled',
        'nym_accept_pms', 'nym_cache_pms', 'nym_sync_mls_history',
        'nym_groupchat_pm_only_mode', 'nym_low_data_mode',
        'nym_pow_difficulty',
        'nym_pinned_channels', 'nym_pinned_landing_channel',
        'nym_hidden_channels', 'nym_hide_non_pinned',
        'nym_blocked', 'nym_blocked_channels', 'nym_blocked_keywords', 'nym_blocked_emoji_packs',
        'nym_image_blur',
        'nym_group_notify_mentions_only',
        'nym_recent_emojis',
        'nym_user_channels', 'nym_user_joined_channels',
        'nym_relay_url',
        'nym_nav',
        'nym_tutorial_seen', 'nym_botpm_welcomed',
        'nym_notification_history', 'nym_notification_last_read',
        'nym_notification_seen'
    ]);
    const SETTINGS_KEY_PREFIXES = ['nym_image_blur_'];

    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        if (SETTINGS_KEY_EXACT.has(key) || SETTINGS_KEY_PREFIXES.some(p => key.startsWith(p))) {
            keysToRemove.push(key);
        }
    }
    keysToRemove.forEach(key => localStorage.removeItem(key));

    nym.pinnedChannels = new Set();
    nym.hiddenChannels = new Set();
    nym.hideNonPinned = false;
    nym.blockedUsers = new Set();
    nym.blockedChannels = new Set();
    nym.blockedKeywords = new Set();
    if (typeof nym._setBlockedEmojiPacks === 'function') nym._setBlockedEmojiPacks([], { remote: true });
    nym.settings = nym.loadSettings();

    nym.applyColorMode();
    nym.applyWallpaper('none');
    applyMessageLayout('bubbles');
    nym.updateChannelPins();
    nym.applyHiddenChannels();

    nym.displaySystemMessage('Settings reset to defaults. Cache, group memberships, and login preserved.');
    closeModal('settingsModal');
}

const RESET_COLUMNS_CONFIRM = {
    title: 'Reset columns to defaults?',
    body: 'The columns you added and their order are removed on this device and on your other devices.',
    ok: 'Reset',
};

async function resetColumnView() {
    if (typeof nym === 'undefined' || !nym || typeof nym.cvResetColumns !== 'function') return;
    const ui = (t) => (typeof nym.uiText === 'function' ? nym.uiText(t) : t);
    let ok = false;
    try {
        ok = await window.showAppConfirm(ui(RESET_COLUMNS_CONFIRM.body), {
            title: ui(RESET_COLUMNS_CONFIRM.title),
            okLabel: ui(RESET_COLUMNS_CONFIRM.ok),
            danger: true,
        });
    } catch (_) { ok = false; }
    if (ok) nym.cvResetColumns();
}
window.resetColumnView = resetColumnView;

function selectChatView(view) {
    const mode = view === 'columns' ? 'columns' : 'single';
    document.querySelectorAll('.view-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.view === mode);
    });
    nym.settings.chatViewMode = mode;
    localStorage.setItem('nym_chat_view_mode', mode);
    if (typeof nym.applyChatViewMode === 'function') nym.applyChatViewMode(mode);
    nym.notePrefChanged('chatViewMode');
}
window.selectChatView = selectChatView;

function selectMessageLayout(layout) {
    document.querySelectorAll('.layout-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.layout === layout);
    });
    nym.settings.chatLayout = layout;
    localStorage.setItem('nym_chat_layout', layout);
    applyMessageLayout(layout);
    nym.notePrefChanged('chatLayout');
}

function applyMessageLayout(layout) {
    document.body.classList.toggle('chat-bubbles', layout === 'bubbles');
    if (typeof nym !== 'undefined' && typeof nym._recomputeAllBubbleGrouping === 'function') {
        document.querySelectorAll('.messages-list').forEach(list => nym._recomputeAllBubbleGrouping(list));
    }
    if (layout === 'bubbles' && typeof nym !== 'undefined') {
        if (typeof nym._refreshBubbleRelativeTimes === 'function') nym._refreshBubbleRelativeTimes();
        if (typeof nym._ensureBubbleRelativeTimer === 'function') nym._ensureBubbleRelativeTimer();
    } else if (layout !== 'bubbles' && typeof nym !== 'undefined') {
        document.querySelectorAll('.bubble-time-inner > .bubble-time-text').forEach(el => {
            const msgEl = el.closest('[data-timestamp]');
            const ts = msgEl ? parseInt(msgEl.dataset.timestamp) : 0;
            if (!ts) return;
            const d = new Date(ts);
            el.textContent = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: nym.settings.timeFormat === '12hr' });
        });
    }
}

const WALLPAPER_REPLACE_CONFIRM = {
    title: 'Replace your uploaded wallpaper?',
    body: 'Your uploaded image is removed from Nymchat on this device and on your other devices. To use it again, upload it again.',
    ok: 'Replace',
};

function showWallpaperSelection(type) {
    document.querySelectorAll('.wallpaper-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.wallpaper === type);
    });
}

async function selectWallpaper(type) {
    if (type === 'custom') return;
    const fromSync = !!(nym && nym._applyingRemoteSettings);
    const current = localStorage.getItem('nym_wallpaper_type') || 'geometric';
    if (!fromSync && current === 'custom' && localStorage.getItem('nym_wallpaper_custom_url')) {
        const ui = (t) => (typeof nym.uiText === 'function' ? nym.uiText(t) : t);
        let ok = false;
        try {
            ok = await window.showAppConfirm(ui(WALLPAPER_REPLACE_CONFIRM.body), {
                title: ui(WALLPAPER_REPLACE_CONFIRM.title),
                okLabel: ui(WALLPAPER_REPLACE_CONFIRM.ok),
                danger: true,
            });
        } catch (_) { ok = false; }
        if (!ok) { showWallpaperSelection('custom'); return; }
    }
    showWallpaperSelection(type);
    nym.applyWallpaper(type);
    nym.saveWallpaper(type);
    if (!fromSync) nym.notePrefChanged('wallpaperType');
}

function triggerSetupAvatarUpload() {
    document.getElementById('setupAvatarInput').click();
}

function triggerNickEditAvatarUpload() {
    document.getElementById('nickEditAvatarInput').click();
}

function triggerWallpaperUpload() {
    document.getElementById('wallpaperFileInput').click();
}

async function handleWallpaperUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const customOption = document.getElementById('customWallpaperOption');
    const customPreview = document.getElementById('customWallpaperPreview');
    const originalContent = customPreview.innerHTML;
    customPreview.innerHTML = '<span class="nm-app-4">Uploading...</span>';

    const url = await nym.uploadWallpaper(file);

    if (url) {
        customPreview.innerHTML = '';
        customPreview.style.backgroundImage = `url('${nym.wallpaperBlobUrl || url}')`;

        document.querySelectorAll('.wallpaper-option').forEach(opt => {
            opt.classList.toggle('selected', opt.dataset.wallpaper === 'custom');
        });

        nym.applyWallpaper('custom', url);
        nym.saveWallpaper('custom', url);
        nym.notePrefChanged('wallpaperType');
        nym.displaySystemMessage('Wallpaper uploaded and applied.');
    } else {
        customPreview.innerHTML = originalContent;
    }

    event.target.value = '';
}

function initWallpaperUI() {
    const { type, customUrl } = nym.loadWallpaper();

    document.querySelectorAll('.wallpaper-option').forEach(opt => {
        opt.classList.toggle('selected', opt.dataset.wallpaper === type);
    });

    if (type === 'custom' && customUrl) {
        const customPreview = document.getElementById('customWallpaperPreview');
        if (customPreview) {
            customPreview.innerHTML = '';
            customPreview.style.backgroundImage = `url('${nym.wallpaperBlobUrl || customUrl}')`;
        }
    }
}

const NYMCHAT_VERSION = 'v3.76.545';
const NYMCHAT_BUILD = 1199;

function nymUiArgs(template, args) {
    if (typeof nym !== 'undefined' && nym && typeof nym.uiText === 'function') return nym.uiText(template, args);
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (args && Object.prototype.hasOwnProperty.call(args, k) ? String(args[k]) : m));
}

const BUILD_REPO = 'https://github.com/Spl0itable/NYM';

const GOOGLE_WEB_CLIENT_ID = '435441872913-ccmsrqp8nsi3vqm27cptpsld3kqb5i2g.apps.googleusercontent.com';

const APPLE_CLOUDKIT_CONTAINER = 'iCloud.com.nym.bar';

const APPLE_CLOUDKIT_API_TOKEN = 'acdccebf2562364b51337f3b1bba220882b9a13e857f1c2f679072d41f95ff51';

function runBuildVerification() {
    const statusEl = document.getElementById('aboutBuildStatus');
    if (!statusEl || typeof window.verifyRunningBuild !== 'function') return;

    const commitEl = document.getElementById('aboutBuildCommit');
    const hashEl = document.getElementById('aboutBuildHash');
    const provEl = document.getElementById('aboutBuildProvenance');

    statusEl.textContent = 'Verifying…';
    statusEl.className = 'about-build-status checking';

    window.verifyRunningBuild().then((r) => {
        const shortCommit = (r.commit || '').slice(0, 7);
        const shortHash = (r.bundleHash || '').slice(0, 12);
        const known = r.commit && r.commit !== 'unknown';

        if (commitEl && known) {
            commitEl.href = BUILD_REPO + '/commit/' + r.commit;
            commitEl.textContent = 'commit ' + shortCommit;
        }
        if (provEl && known) provEl.href = BUILD_REPO + '/commit/' + r.commit + '/checks';
        if (hashEl) {
            hashEl.textContent = shortHash ? '#' + shortHash : '';
            hashEl.title = r.bundleHash || '';
        }

        if (r.ok && r.officialHost) {
            statusEl.textContent = '✓ Verified (' + r.verified + '/' + r.total + ')';
            statusEl.className = 'about-build-status ok';
        } else if (r.ok) {
            statusEl.textContent = '⚠ Verified build · not the official app';
            statusEl.className = 'about-build-status checking';
        } else if (!r.filesOk) {
            statusEl.textContent = r.strayScripts > 0
                ? '✗ Mismatch (' + r.verified + '/' + r.total + ') · unrecognised inline script'
                : '✗ Mismatch (' + r.verified + '/' + r.total + ')';
            statusEl.className = 'about-build-status bad';
        } else if (r.anchored === false) {
            statusEl.textContent = '✗ Unofficial build (' + r.verified + '/' + r.total + ')';
            statusEl.className = 'about-build-status bad';
        } else {
            statusEl.textContent = '⚠ Provenance unreachable (' + r.verified + '/' + r.total + ')';
            statusEl.className = 'about-build-status checking';
        }
    }).catch(() => {
        statusEl.textContent = 'Unavailable offline';
        statusEl.className = 'about-build-status checking';
    });
}

function fmtCanaryDate(ms) {
    if (!ms) return '';
    try { return new Date(ms).toISOString().slice(0, 10); } catch (_) { return ''; }
}

const CANARY_RELAY_HINTS = ['wss://sendit.nosflare.com', 'wss://relay.damus.io', 'wss://nos.lol'];

function runCanaryCheck() {
    const statusEl = document.getElementById('aboutCanaryStatus');
    if (!statusEl || typeof window.checkWarrantCanary !== 'function') return;

    const noteEl = document.getElementById('aboutCanaryNote');
    const dateEl = document.getElementById('aboutCanaryDate');
    const sigEl = document.getElementById('aboutCanarySig');
    const eventEl = document.getElementById('aboutCanaryEvent');
    const anchorEl = document.getElementById('aboutCanaryAnchor');

    statusEl.textContent = 'Checking…';
    statusEl.className = 'about-canary-status checking';
    if (noteEl) noteEl.textContent = '';
    if (dateEl) dateEl.textContent = '';
    if (sigEl) { sigEl.textContent = ''; sigEl.className = 'about-canary-sig'; }
    if (eventEl) { eventEl.textContent = ''; eventEl.removeAttribute('href'); }
    if (anchorEl) { anchorEl.textContent = ''; anchorEl.removeAttribute('href'); }

    window.checkWarrantCanary().then((c) => {
        if (c.state === 'gone') {
            statusEl.textContent = '⚠ Canary removed';
            statusEl.className = 'about-canary-status gone';
            if (noteEl) noteEl.textContent = 'The signed canary is no longer published. Treat this as a serious warning.';
            return;
        }
        if (dateEl) {
            const upd = fmtCanaryDate(c.updatedAt);
            const due = fmtCanaryDate(c.dueBy);
            dateEl.textContent = (upd ? 'updated ' + upd : '') + (due ? ' · due ' + due : '');
        }
        if (sigEl) {
            if (c.sig === 'valid') { sigEl.textContent = 'signature ✓'; sigEl.className = 'about-canary-sig ok'; }
            else if (c.sig === 'invalid') { sigEl.textContent = 'signature ✗'; sigEl.className = 'about-canary-sig bad'; }
            else { sigEl.textContent = 'unsigned'; sigEl.className = 'about-canary-sig'; }
        }
        if (eventEl && c.id) {
            let ref = c.id;
            try {
                const NT = window.NostrTools;
                if (NT && NT.nip19 && typeof NT.nip19.neventEncode === 'function') {
                    ref = NT.nip19.neventEncode({ id: c.id, author: c.pubkey || undefined, relays: CANARY_RELAY_HINTS });
                }
            } catch (_) { }
            eventEl.textContent = 'nostr event';
            eventEl.href = 'https://njump.me/' + ref;
        }
        if (anchorEl && c.btcBlock && c.btcBlock.height) {
            anchorEl.textContent = 'btc block ' + c.btcBlock.height;
            anchorEl.href = 'https://mempool.space/block/' + (c.btcBlock.hash || '');
        }
        if (c.state === 'forged') {
            statusEl.textContent = '✗ Signature invalid';
            statusEl.className = 'about-canary-status forged';
            if (noteEl) noteEl.textContent = 'The canary signature does not match the Nymchat develper key. Do not trust this canary.';
            return;
        }
        if (c.state === 'ok') {
            statusEl.textContent = '✓ All clear';
            statusEl.className = 'about-canary-status ok';
            if (noteEl) noteEl.textContent = c.statement || 'No secret government requests have been received.';
        } else {
            statusEl.textContent = c.overdue ? '✗ Update overdue' : '✗ Not all clear';
            statusEl.className = 'about-canary-status stale';
            if (noteEl) noteEl.textContent = 'The canary has not been refreshed on schedule — a silenced request (NSL/FISA order) cannot be ruled out.';
        }
    }).catch(() => {
        statusEl.textContent = 'Unavailable offline';
        statusEl.className = 'about-canary-status checking';
    });
}

function showAbout(prefill) {
    const modal = document.getElementById('aboutModal');
    if (!modal) return;

    const verEl = document.getElementById('aboutVersion');
    if (verEl) verEl.textContent = NYMCHAT_VERSION;

    runBuildVerification();
    runCanaryCheck();

    const relayEl = document.getElementById('aboutRelayCount');
    if (relayEl) relayEl.textContent = String(nym.relayPool.size);

    const nymEl = document.getElementById('aboutNym');
    if (nymEl) nymEl.textContent = nym.nym || 'Not set';

    const status = document.getElementById('aboutContactStatus');
    if (status) {
        status.textContent = '';
        status.style.color = '';
    }

    const typeEl = document.getElementById('aboutContactType');
    const msgEl = document.getElementById('aboutContactMessage');
    if (prefill && typeof prefill === 'object') {
        if (typeEl && prefill.topic) {
            const opt = Array.from(typeEl.options).find(o => o.value === prefill.topic);
            if (opt) typeEl.value = prefill.topic;
        }
        if (msgEl && typeof prefill.message === 'string') {
            msgEl.value = prefill.message;
        }
    }

    modal.classList.add('active');
    if (prefill && msgEl) {
        try { msgEl.focus(); } catch (_) { }
    }
}

function reportSpamFalsePositive(content) {
    const body = content
        ? `The following message was incorrectly flagged by the spam filter:\n\n\`\`\`\n${content}\n\`\`\``
        : 'A message was incorrectly flagged by the spam filter.';
    showAbout({ topic: 'Spam false positive', message: body });
}

async function sendAboutContact() {
    const btn = document.getElementById('aboutContactSendBtn');
    const typeEl = document.getElementById('aboutContactType');
    const msgEl = document.getElementById('aboutContactMessage');
    const status = document.getElementById('aboutContactStatus');

    const setStatus = (text, ok) => {
        if (!status) return;
        status.textContent = text;
        status.style.color = ok ? 'var(--secondary)' : 'var(--danger)';
    };

    const text = (msgEl?.value || '').trim();
    if (!text) {
        setStatus('Please enter a message.', false);
        return;
    }
    if (!nym.connected) {
        setStatus('Not connected to relay. Try again once connected.', false);
        return;
    }

    const topic = typeEl?.value || 'General feedback';
    const body = `[Nymchat contact — ${topic}]\n\n${text}`;

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Sending...';
    }
    setStatus('', true);

    try {
        const ok = await nym.sendPM(body, nym.verifiedDeveloper.pubkey);
        if (ok) {
            setStatus('Message sent. Thanks for reaching out!', true);
            if (msgEl) msgEl.value = '';
        } else {
            setStatus('Failed to send. Please try again.', false);
        }
    } catch (e) {
        setStatus('Failed to send. Please try again.', false);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Send Message';
        }
    }
}

let legacyKeypairRotating = null;

function takeLegacyKeypairMode() {
    if (legacyKeypairRotating !== null) return legacyKeypairRotating;
    let rotating = false;
    try {
        const mode = localStorage.getItem('nym_keypair_mode');
        rotating = mode === 'random' || mode === 'hardcore' || (!mode && localStorage.getItem('nym_random_keypair_per_session') === 'true');
        localStorage.removeItem('nym_keypair_mode');
        localStorage.removeItem('nym_random_keypair_per_session');
    } catch (_) { }
    legacyKeypairRotating = rotating;
    return rotating;
}

async function checkSavedConnection() {
    localStorage.removeItem('nym_connection_mode');
    localStorage.removeItem('nym_nsec');
    localStorage.removeItem('nym_bunker_uri');
    localStorage.removeItem('nym_relay_url');

    // Nostr login takes priority, auto-connecting with the stored persistent identity.
    if (isNostrLoggedIn()) {
        try {
            const method = localStorage.getItem('nym_nostr_login_method');
            const pubkey = localStorage.getItem('nym_nostr_login_pubkey');
            if (!pubkey) throw new Error('No stored pubkey');

            // Set early so logged-in UI features work even if later async steps fail.
            nym.nostrLoginMethod = method;

            let secretKey = null;
            if (method === 'nsec') {
                const nsec = nymSecretGet('nym_nostr_login_nsec');
                if (nsec) secretKey = nym.decodeNsec(nsec);
            }

            if (method === 'extension') {
                for (let attempt = 0; attempt < 10; attempt++) {
                    if (window.nostr?.getPublicKey) break;
                    await new Promise(r => setTimeout(r, 300));
                }
                let live = null;
                try { live = window.nostr?.getPublicKey ? await window.nostr.getPublicKey() : null; } catch (_) { live = null; }
                if (typeof live === 'string' && /^[0-9a-f]{64}$/.test(live) && live !== pubkey) {
                    document.getElementById('setupModal').classList.remove('active');
                    nym.pubkey = pubkey;
                    if (typeof nym.acctExtensionMismatch === 'function') nym.acctExtensionMismatch(pubkey);
                    return;
                }
            }

            if (method === 'nip46') {
                await _nip46RestoreSession();
            }

            const bootView = bootViewMark();
            const setupModal = document.getElementById('setupModal');
            setupModal.classList.remove('active');

            // Override the base ephemeral keypair with the nostr identity before connecting.
            await nym.generateKeypair();
            nym.pubkey = pubkey;
            if (secretKey) {
                nym.privkey = secretKey;
            } else {
                // Extension login: clear the ephemeral privkey so signEvent() uses the extension.
                nym.privkey = null;
            }
            nym.nostrLoginPubkey = pubkey;
            nym.nostrLoginSecretKey = secretKey;
            nym.nostrLoginMethod = method;
            dropReplacedSessionNym();
            const resume = takeLoginResume(pubkey);
            if (resume && resume.pq && typeof nym.pqRootPresetFor === 'function') nym.pqRootPresetFor(pubkey, resume.pq, !!resume.fresh);

            // Apply the cached profile before relays connect; fresh data overwrites later.
            nym.nym = 'nym'; // fallback until kind 0 profile is fetched
            try {
                const cached = JSON.parse(localStorage.getItem('nym_nostr_login_profile') || '{}');
                if (cached.name) nym.nym = nym._kind0Nym(cached.name, pubkey);
                if (cached.name && nym.nym && cached.name !== nym.nym) {
                    localStorage.setItem('nym_nostr_login_profile', JSON.stringify(Object.assign({}, cached, { name: nym.nym })));
                }
                if (cached.avatar) {
                    nym.userAvatars.set(pubkey, cached.avatar);
                    nym.cacheAvatarImage(pubkey, cached.avatar);
                }
            } catch (_) { }

            document.getElementById('currentNym').innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
            nym.updateSidebarAvatar();
            if (typeof nym.meshRestoreOnLoad === 'function') nym.meshRestoreOnLoad().catch(() => { });

            await nym.connectToRelays();

            nym.applyCachedShopItemsToNewIdentity();

            applyNostrLogin(pubkey, secretKey, method);
            if (resume) finishLoginResume(resume);

            if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                Notification.requestPermission();
            }

            // Wait for synced settings so a returning user isn't re-prompted.
            startOnboardingWhenHydrated(!!(resume && resume.fresh));

            restoreBootView(bootView);

            // A URL channel overrides the saved one.
            await routeToUrlChannel();
            if (typeof nym._notifTapsReady === 'function') nym._notifTapsReady();

            return;
        } catch (error) {
            nym.nostrLoginMethod = null;
        }
    }

    const autoEphemeral = localStorage.getItem('nym_auto_ephemeral');
    if (autoEphemeral === 'true') {
        try {
            const bootView = bootViewMark();
            const setupModal = document.getElementById('setupModal');
            setupModal.classList.remove('active');

            let isDeveloperLogin = false;
            const wasRotating = takeLegacyKeypairMode();

            const storedNick = localStorage.getItem('nym_auto_ephemeral_nick');
            const savedNick = storedNick ? window.NymSuffix.normalizeLabel(storedNick) : storedNick;
            if (savedNick && nym.isReservedNick(savedNick)) {
                const savedNsec = nymSecretGet('nym_dev_nsec');
                if (savedNsec) {
                    const result = nym.verifyDeveloperNsec(savedNsec);
                    if (result.valid) {
                        nym.applyDeveloperIdentity(result.secretKey, result.pubkey);
                        isDeveloperLogin = true;
                        nym.displaySystemMessage('Auto-starting verified session...');
                    } else {
                        nymSecretRemove('nym_dev_nsec');
                        await nym.generateKeypair();
                        nym.nym = nym.generateRandomNym();
                        nym.connectionMode = 'ephemeral';
                    }
                } else {
                    await nym.generateKeypair();
                    nym.nym = nym.generateRandomNym();
                    nym.connectionMode = 'ephemeral';
                }
            } else {
                const savedNsec = wasRotating ? null : nymSecretGet('nym_session_nsec');
                const keptNick = wasRotating ? null : savedNick;
                if (savedNsec) {
                    try {
                        const secretKey = nym.decodeNsec(savedNsec);
                        const pubkey = window.NostrTools.getPublicKey(secretKey);
                        nym.privkey = secretKey;
                        nym.pubkey = pubkey;
                        nym.nym = (keptNick ? nym._kind0Nym(keptNick, nym.pubkey) : '') || nym.generateRandomNym();
                        nym.connectionMode = 'ephemeral';
                    } catch (e) {
                        nymSecretRemove('nym_session_nsec');
                        await nym.generateKeypair();
                        nym.nym = (keptNick ? nym._kind0Nym(keptNick, nym.pubkey) : '') || nym.generateRandomNym();
                        nym.connectionMode = 'ephemeral';
                    }
                } else {
                    await nym.generateKeypair();
                    nym.nym = (keptNick ? nym._kind0Nym(keptNick, nym.pubkey) : '') || nym.generateRandomNym();
                    nym.connectionMode = 'ephemeral';
                    if (typeof nym.pqRootPresetNew === 'function') nym.pqRootPresetNew();
                    try {
                        const nsec = window.NostrTools.nip19.nsecEncode(nym.privkey);
                        nymSecretSet('nym_session_nsec', nsec);
                    } catch (e) { }
                }
                if (nym.nym && storedNick !== nym.nym) {
                    try { localStorage.setItem('nym_auto_ephemeral_nick', nym.nym); } catch (e) { }
                }
            }
            document.getElementById('currentNym').innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
            nym.updateSidebarAvatar();
            if (typeof nym.meshRestoreOnLoad === 'function') nym.meshRestoreOnLoad().catch(() => { });

            await nym.connectToRelays();

            nym.applyCachedShopItemsToNewIdentity();

            nym._loadGroupConversations();
            nym._loadEphemeralKeys();
            if (typeof nym.duressChats === 'function') nym.duressChats().catch(() => { });
            if (typeof nym._sfLoad === 'function') nym._sfLoad(); if (typeof nym._shLoad === 'function') nym._shLoad(); if (typeof nym._giReady === 'function') nym._giReady();
            nym._loadBotAnonState();
            nym._loadLastPMSyncTime();
            nym._refreshPmSupportBadges();
            nym._loadLeftGroups();

            // Load synced settings from D1 (encrypted), falling back to relays.
            settingsLoad();

            if (isDeveloperLogin) {
                await nym.loadLightningAddress();
            } else if (wasRotating) {
                nym._lnDropStored();
                nym._dropThrowawayLeftovers();
            } else {
                const globalLnAddress = localStorage.getItem('nym_lightning_address_global');
                if (globalLnAddress) {
                    nym.lightningAddress = globalLnAddress;
                    localStorage.setItem(`nym_lightning_address_${nym.pubkey}`, globalLnAddress);
                    nym.updateLightningAddressDisplay();
                }

                const savedAvatarUrl = localStorage.getItem('nym_avatar_url');
                if (savedAvatarUrl) {
                    nym.userAvatars.set(nym.pubkey, savedAvatarUrl);
                    nym.cacheAvatarImage(nym.pubkey, savedAvatarUrl);
                    nym.updateSidebarAvatar();
                }

                const savedBannerUrl = localStorage.getItem('nym_banner_url');
                if (savedBannerUrl) {
                    nym.userBanners.set(nym.pubkey, savedBannerUrl);
                }

                const savedBio = localStorage.getItem('nym_bio');
                if (savedBio) {
                    nym.userBios.set(nym.pubkey, savedBio);
                }

                await nym.saveToNostrProfile();

                setTimeout(() => { nym.saveToNostrProfile(); }, 5000);
            }

            if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                Notification.requestPermission();
            }

            // Wait for synced settings so a returning user isn't re-prompted.
            startOnboardingWhenHydrated();

            restoreBootView(bootView);

            // A URL channel overrides the saved one.
            await routeToUrlChannel();
            if (typeof nym._notifTapsReady === 'function') nym._notifTapsReady();

            return;
        } catch (error) {
            localStorage.removeItem('nym_auto_ephemeral');
            localStorage.removeItem('nym_auto_ephemeral_nick');
            document.getElementById('setupModal').classList.add('active');
            updateSetupInviteBanner();
            return;
        }
    }
    if (nym && typeof nym._resetAppBadge === 'function') nym._resetAppBadge();
    document.getElementById('setupModal').classList.add('active');
    updateSetupInviteBanner();
    updateSetupDeletedNotice();
}

async function initializeNym() {
    if (!window.nym) {
        for (let i = 0; i < 100 && !window.nym; i++) await new Promise(r => setTimeout(r, 30));
        if (!window.nym) return;
    }

    const enterBtn = document.getElementById('enterNymBtn');
    const originalBtnText = enterBtn.innerHTML;
    enterBtn.disabled = true;
    enterBtn.innerHTML = '<span class="loader"></span> Connecting...';

    try {
        const nymInput = window.NymSuffix.normalize(document.getElementById('nymInput').value);
        let isDeveloperLogin = false;

        const nostrLoginActive = isNostrLoggedIn();
        let nostrPubkey = null, nostrSecretKey = null, nostrMethod = null;
        if (nostrLoginActive) {
            nostrMethod = localStorage.getItem('nym_nostr_login_method');
            nostrPubkey = localStorage.getItem('nym_nostr_login_pubkey');
            if (nostrMethod === 'nsec') {
                try {
                    const nsec = nymSecretGet('nym_nostr_login_nsec');
                    if (nsec) nostrSecretKey = nym.decodeNsec(nsec);
                } catch (_) { }
            }
        }

        if (nymInput && nym.isReservedNick(nymInput)) {
            const result = await showDevNsecModal('init');
            if (!result) {
                enterBtn.disabled = false;
                enterBtn.innerHTML = originalBtnText;
                return;
            }
            // Verified developer uses their persistent keypair, discarding any setup modal keypair.
            setupKeypair = null;
            setupAvatarUrl = null;
            nym.applyDeveloperIdentity(result.secretKey, result.pubkey);
            isDeveloperLogin = true;
            localStorage.removeItem('nym_connection_mode');
        } else {
            // Reuse the keypair if one was already created from avatar upload.
            nym.connectionMode = 'ephemeral';
            if (nostrPubkey) {
                nym.pubkey = nostrPubkey;
                nym.privkey = nostrSecretKey || null;
            } else {
                if (!setupKeypair) {
                    await nym.generateKeypair();
                }
                if (typeof nym.pqRootPresetNew === 'function') nym.pqRootPresetNew();
            }
            nym.nym = (nostrPubkey ? nym.nym : nymInput) || nym.generateRandomNym();
            document.getElementById('currentNym').innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
            nym.updateSidebarAvatar();
            localStorage.removeItem('nym_connection_mode');
        }

        localStorage.setItem('nym_auto_ephemeral', 'true');
        if (!nymInput && !nostrPubkey && !isDeveloperLogin && nym.nym) {
            try { localStorage.setItem('nym_auto_ephemeral_nick', nym.nym); } catch (e) { }
        }
        if (nymInput) {
            if (!nostrPubkey) {
                localStorage.setItem('nym_auto_ephemeral_nick', nymInput);
                try { localStorage.setItem('nym_custom_nick', nymInput); } catch (e) { }
            }
            if (nym.isReservedNick(nymInput)) {
                const nsecVal = document.getElementById('devNsecInput').value.trim();
                if (nsecVal) {
                    // Canonicalize: the field accepts a hex private key too.
                    nymSecretSet('nym_dev_nsec', nym.nsecFromPrivkeyInput(nsecVal) || nsecVal);
                }
            }
        }

        if (!isDeveloperLogin && !nostrPubkey && nym.privkey) {
            try {
                const nsec = window.NostrTools.nip19.nsecEncode(nym.privkey);
                nymSecretSet('nym_session_nsec', nsec);
            } catch (e) { }
        }

        const setupBioVal = document.getElementById('setupBioInput');
        if (setupBioVal && setupBioVal.value.trim()) {
            localStorage.setItem('nym_bio', setupBioVal.value.trim());
        }

        // Apply identity keys before connecting so relay subscriptions (especially DMs) use the right pubkey.
        if (nostrLoginActive) {
            if (nostrPubkey) {
                nym.pubkey = nostrPubkey;
                if (nostrSecretKey) {
                    nym.privkey = nostrSecretKey;
                } else {
                    // Extension login: clear the ephemeral privkey so signEvent() uses the extension.
                    nym.privkey = null;
                }
                nym.nostrLoginPubkey = nostrPubkey;
                nym.nostrLoginSecretKey = nostrSecretKey;
                nym.nostrLoginMethod = nostrMethod;
            }
        }
        if (typeof nym.meshRestoreOnLoad === 'function') nym.meshRestoreOnLoad().catch(() => { });

        nym.connectToRelays();

        nym.applyCachedShopItemsToNewIdentity();

        nym._loadGroupConversations();
        nym._loadEphemeralKeys();
        if (typeof nym.duressChats === 'function') nym.duressChats().catch(() => { });
        if (typeof nym._sfLoad === 'function') nym._sfLoad(); if (typeof nym._shLoad === 'function') nym._shLoad(); if (typeof nym._giReady === 'function') nym._giReady();
        nym._loadBotAnonState();
        nym._loadLastPMSyncTime();
        nym._refreshPmSupportBadges();
        nym._loadLeftGroups();
        if (typeof nym._restorePMDepositQueue === 'function') nym._restorePMDepositQueue().catch(() => { });

        // Load synced settings from D1 (encrypted), falling back to relays.
        settingsLoad();

        if (isDeveloperLogin) {
            await nym.loadLightningAddress();
        } else if (!nostrLoginActive && takeLegacyKeypairMode()) {
            nym._lnDropStored();
            nym._dropThrowawayLeftovers();
        } else if (!nostrLoginActive) {
            const globalLnAddress = localStorage.getItem('nym_lightning_address_global');
            if (globalLnAddress) {
                nym.lightningAddress = globalLnAddress;
                localStorage.setItem(`nym_lightning_address_${nym.pubkey}`, globalLnAddress);
                nym.updateLightningAddressDisplay();
            }

            if (setupAvatarUrl) {
                nym.userAvatars.set(nym.pubkey, setupAvatarUrl);
                nym.cacheAvatarImage(nym.pubkey, setupAvatarUrl);
                localStorage.setItem('nym_avatar_url', setupAvatarUrl);
                nym.updateSidebarAvatar();
                setupAvatarUrl = null;
                setupKeypair = null;
            } else {
                const savedAvatarUrl = localStorage.getItem('nym_avatar_url');
                if (savedAvatarUrl) {
                    nym.userAvatars.set(nym.pubkey, savedAvatarUrl);
                    nym.cacheAvatarImage(nym.pubkey, savedAvatarUrl);
                    nym.updateSidebarAvatar();
                }
            }

            if (setupBannerUrl) {
                nym.userBanners.set(nym.pubkey, setupBannerUrl);
                localStorage.setItem('nym_banner_url', setupBannerUrl);
                setupBannerUrl = null;
            } else {
                const savedBannerUrl2 = localStorage.getItem('nym_banner_url');
                if (savedBannerUrl2) {
                    nym.userBanners.set(nym.pubkey, savedBannerUrl2);
                }
            }

            const setupBioInput = document.getElementById('setupBioInput');
            if (setupBioInput && setupBioInput.value.trim()) {
                nym.userBios.set(nym.pubkey, setupBioInput.value.trim());
                localStorage.setItem('nym_bio', setupBioInput.value.trim());
            } else {
                const savedBio2 = localStorage.getItem('nym_bio');
                if (savedBio2) {
                    nym.userBios.set(nym.pubkey, savedBio2);
                }
            }

            await nym.saveToNostrProfile();

            setTimeout(() => { nym.saveToNostrProfile(); }, 5000);
        }

        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            Notification.requestPermission();
        }

        enterBtn.disabled = false;
        enterBtn.innerHTML = originalBtnText;

        closeModal('setupModal');

        if (nostrLoginActive && nostrPubkey) {
            applyNostrLogin(nostrPubkey, nostrSecretKey, nostrMethod);
        }

        await routeToUrlChannel();
        if (typeof nym._notifTapsReady === 'function') nym._notifTapsReady();

        // Wait for synced settings so a returning user isn't re-prompted.
        startOnboardingWhenHydrated(!nostrLoginActive && !isDeveloperLogin);

    } catch (error) {
        enterBtn.disabled = false;
        enterBtn.innerHTML = originalBtnText;
        window.showAppAlert(nymUiArgs('Failed to initialize: {error}', { error: error.message }));
    }
}

function isNymchatApp() {
    return /NymchatApp\//i.test(navigator.userAgent);
}

function isNostrLoggedIn() {
    return localStorage.getItem('nym_nostr_login_method') !== null;
}

function prepareNostrLoginUI() {
    const nsecInput = document.getElementById('nostrLoginNsecInput');
    if (nsecInput) nsecInput.value = '';
    for (const id of ['nostrLoginError', 'nostrLoginExtensionError', 'nostrLoginSignerError']) {
        const errorEl = document.getElementById(id);
        if (errorEl) errorEl.style.display = 'none';
    }
    const rsConnect = document.getElementById('nostrLoginRemoteSignerConnect');
    if (rsConnect) rsConnect.style.display = 'none';
    const rsBtn = document.getElementById('nostrLoginShowCodeBtn');
    if (rsBtn) {
        rsBtn.style.display = '';
        rsBtn.disabled = false;
        rsBtn.textContent = 'Show a code instead';
    }
    const bunkerInput = document.getElementById('nostrLoginBunkerInput');
    if (bunkerInput) bunkerInput.value = '';
    const bunkerBtn = document.getElementById('nostrLoginBunkerConnectBtn');
    if (bunkerBtn) { bunkerBtn.disabled = false; bunkerBtn.textContent = 'Connect'; }
    // Restore the block the bunker flow hid so a later nostrconnect attempt shows it.
    const connStringGroup = document.getElementById('nostrLoginConnectStringGroup');
    if (connStringGroup) connStringGroup.style.display = '';
}

function switchSetupTab(tab) {
    const step = tab === 'login' || tab === 'signer' ? tab : 'start';
    const modal = document.getElementById('setupModal');
    const steps = document.querySelectorAll('#setupModal [data-setup-step]');
    const was = modal && modal.dataset.step;
    if (was === 'signer' && step !== 'signer') stopRemoteSigner();
    if (modal) modal.dataset.step = step;
    steps.forEach(el => { el.classList.toggle('nm-hidden', el.dataset.setupStep !== step); });
    if (step !== 'start') prepareNostrLoginUI();
    refreshExtensionLogin();
    const scroller = document.querySelector('#setupModal .setup-modal-content');
    if (scroller) scroller.scrollTop = 0;
    const field = step === 'login' ? 'nostrLoginNsecInput' : step === 'signer' ? 'nostrLoginBunkerInput' : null;
    if (field && was !== step) document.getElementById(field).focus();
}

function refreshExtensionLogin() {
    const btn = document.getElementById('nostrLoginExtensionBtn');
    if (btn) btn.classList.toggle('nm-hidden', isNymchatApp() || !window.nostr);
}

function uiVars(text, vars) {
    let out = nym && typeof nym.uiText === 'function' ? nym.uiText(text) : text;
    if (vars) for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k]));
    return out;
}

function identityLabel(name, pubkey) {
    if (nym && typeof nym._acctLabel === 'function') return nym._acctLabel({ nym: name, pubkey });
    return (String(name || '').replace(/#[0-9a-f]{4}$/i, '') || uiVars('Unnamed')) + '#' + pubkey.slice(-4);
}

function savedLoginLabel(pubkey, npub) {
    if (!/^[0-9a-f]{64}$/i.test(pubkey)) return npub || uiVars('this identity');
    let name = '';
    try {
        const saved = window.NymAccounts && window.NymAccounts.read().accounts.find((a) => a.pubkey === pubkey);
        if (saved) name = saved.nym;
    } catch (_) { }
    if (!name) {
        try {
            const p = JSON.parse(localStorage.getItem('nym_nostr_login_profile') || '{}');
            if (p && typeof p.name === 'string') name = p.name;
        } catch (_) { }
    }
    return identityLabel(name, pubkey);
}

async function openNostrLogin() {
    if (isNostrLoggedIn()) {
        const method = localStorage.getItem('nym_nostr_login_method') || '';
        const how = uiVars({ extension: 'Extension (NIP-07)', nip46: 'Bunker (NIP-46)' }[method] || method);
        const who = savedLoginLabel(localStorage.getItem('nym_nostr_login_pubkey') || '', localStorage.getItem('nym_nostr_login_npub') || '');
        if (await window.showAppConfirm(uiVars('Already logged in via {method} as {nym}. Log out of it? You will stay on the welcome screen.', { method: how, nym: who }), { okLabel: uiVars('Log out'), danger: true })) {
            nostrLogout();
        }
        return;
    }
    // Show a close button so the user isn't trapped in the welcome screen.
    if (nym.connected) {
        const closeBtn = document.getElementById('setupCloseBtn');
        if (closeBtn) closeBtn.classList.remove('nm-hidden');
        document.getElementById('setupModal').classList.add('active');
    }
    switchSetupTab('login');
}

async function nostrLoginWithExtension() {
    const errorEl = document.getElementById('nostrLoginExtensionError');
    errorEl.style.display = 'none';
    const btn = document.getElementById('nostrLoginExtensionBtn');
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    try {
        if (!window.nostr) {
            throw new Error('No NIP-07 extension detected. Install Alby, nos2x, or another Nostr signer.');
        }
        const pubkey = await window.nostr.getPublicKey();
        if (!pubkey || typeof pubkey !== 'string' || pubkey.length !== 64) {
            throw new Error('Extension returned an invalid public key.');
        }
        localStorage.setItem('nym_nostr_login_method', 'extension');
        localStorage.setItem('nym_nostr_login_pubkey', pubkey);
        try {
            const npub = window.NostrTools.nip19.npubEncode(pubkey);
            localStorage.setItem('nym_nostr_login_npub', npub);
        } catch (_) { }

        if (typeof nym.remotePanicNoteLogin === 'function') nym.remotePanicNoteLogin();
        if (await nostrLoginRestart(pubkey, null)) return;
        applyNostrLogin(pubkey, null, 'extension');

        await finishNostrLogin('Logged in with Nostr extension.');
    } catch (err) {
        errorEl.textContent = nymUiArgs('Login failed: {error}', { error: (err && err.message) || 'unknown error' });
        errorEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        btn.textContent = 'Use my browser extension';
    }
}

async function nostrLoginWithNsec() {
    const errorEl = document.getElementById('nostrLoginError');
    errorEl.style.display = 'none';
    const nsecInput = document.getElementById('nostrLoginNsecInput').value.trim();
    if (!nsecInput) {
        errorEl.textContent = 'Please enter your nsec.';
        errorEl.style.display = 'block';
        return;
    }
    let secretKey, pubkey;
    try {
        // Accepts either `nsec1…` or a bare 64-char hex private key.
        secretKey = nym.decodeNsec(nsecInput);
        pubkey = window.NostrTools.getPublicKey(secretKey);
    } catch (err) {
        if (typeof nym.duressTry === 'function' && nym.duressCovered() && !nym.unlockWait('setup')) {
            nym.unlockTake('setup');
            if (await nym.duressTry(nsecInput)) return;
        }
        errorEl.textContent = 'Invalid private key. Paste an nsec1… or a 64-character hex key.';
        errorEl.style.display = 'block';
        return;
    }

    await nostrLoginApplyKey(nsecInput, secretKey, pubkey);
}

async function nostrLoginImportKey(privkeyInput, opts) {
    const secretKey = nym.decodeNsec(privkeyInput);
    const pubkey = window.NostrTools.getPublicKey(secretKey);
    return nostrLoginApplyKey(privkeyInput, secretKey, pubkey, opts);
}

function adoptGeneratedNym() {
    nym.nym = nym.generateRandomNym();
    try { localStorage.setItem(`nym_nickname_${nym.pubkey}`, nym.nym); } catch (_) { }
    const user = nym.users.get(nym.pubkey);
    if (user) user.nym = nym.nym;
    const el = document.getElementById('currentNym');
    if (el) el.innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
    nym.updateSidebarAvatar();
    try {
        localStorage.setItem('nym_nostr_login_profile', JSON.stringify({
            name: nym.nym,
            avatar: nym.userAvatars.get(nym.pubkey) || null
        }));
    } catch (_) { }
    Promise.resolve(nym.saveToNostrProfile()).catch(() => { });
}

async function nostrLoginApplyKey(nsecInput, secretKey, pubkey, opts) {
    // Always store the canonical nsec, since Settings reveals it back to the user.
    localStorage.setItem('nym_nostr_login_method', 'nsec');
    localStorage.setItem('nym_nostr_login_pubkey', pubkey);
    nymSecretSet('nym_nostr_login_nsec', nym.nsecFromPrivkeyInput(nsecInput) || nsecInput);
    try {
        const npub = window.NostrTools.nip19.npubEncode(pubkey);
        localStorage.setItem('nym_nostr_login_npub', npub);
    } catch (_) { }

    if (typeof nym.remotePanicNoteLogin === 'function') nym.remotePanicNoteLogin();
    const resume = opts && (opts.fresh || opts.pq || opts.pqBad || opts.strong)
        ? { fresh: !!opts.fresh, pq: typeof opts.pq === 'string' ? opts.pq : null, pqBad: !!opts.pqBad, strong: !!opts.strong }
        : null;
    if (await nostrLoginRestart(pubkey, resume)) return 'restart';
    applyNostrLogin(pubkey, secretKey, 'nsec');

    await finishNostrLogin('Logged in with Nostr identity.');
    if (opts && opts.fresh) adoptGeneratedNym();
    return 'done';
}

const LOGIN_RESUME_KEY = 'nym_login_resume';

function nymLiveConnection() {
    if (!window.nym) return false;
    if (nym.connected) return true;
    try { if (typeof nym._isAnyPoolOpen === 'function' && nym._isAnyPoolOpen()) return true; } catch (_) { }
    try {
        for (const r of nym.relayPool.values()) {
            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) return true;
        }
    } catch (_) { }
    return false;
}

async function nostrLoginRestart(pubkey, resume) {
    if (!nym.pubkey || nym.pubkey === pubkey || !nymLiveConnection()) return false;
    const overlay = document.getElementById('acctSwitchOverlay');
    if (overlay) overlay.classList.add('active');
    try { if (typeof nym._sendAsShutdown === 'function') nym._sendAsShutdown(); } catch (_) { }
    try { if (typeof nym._acctPrepareLeave === 'function') await nym._acctPrepareLeave(); } catch (_) { }
    if (resume) {
        try { await nymSecretSet(LOGIN_RESUME_KEY, JSON.stringify(Object.assign({ pubkey }, resume))); } catch (_) { }
    }
    location.reload();
    return true;
}

function takeLoginResume(pubkey) {
    let raw = null;
    try { raw = nymSecretGet(LOGIN_RESUME_KEY); } catch (_) { raw = null; }
    if (raw == null) return null;
    nymSecretRemove(LOGIN_RESUME_KEY);
    let r = null;
    try { r = JSON.parse(raw); } catch (_) { r = null; }
    return r && r.pubkey === pubkey ? r : null;
}

function finishLoginResume(r) {
    if (r.fresh) adoptGeneratedNym();
    const KB = window.NymKeyBackup;
    if (KB && typeof KB.afterSignIn === 'function') KB.afterSignIn(r);
}

let _nip46State = null; // holds active connection state during login flow

function nostrLoginStartRemoteSigner() {
    const errorEl = document.getElementById('nostrLoginSignerError');
    errorEl.style.display = 'none';
    const btn = document.getElementById('nostrLoginShowCodeBtn');
    btn.disabled = true;
    btn.textContent = 'Connecting...';

    try {
        const clientSecretKey = window.NostrTools.generateSecretKey();
        const clientPubkey = window.NostrTools.getPublicKey(clientSecretKey);

        const secretBytes = new Uint8Array(32);
        crypto.getRandomValues(secretBytes);
        const secret = Array.from(secretBytes).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);

        const relayUrl = document.getElementById('nostrLoginSignerRelay').value.trim() || 'wss://relay.primal.net';
        if (!/^wss:\/\/[^\s/]+/i.test(relayUrl)) throw new Error(uiVars('A relay address starts with wss://.'));

        // Build nostrconnect:// URI per NIP-46.
        const params = new URLSearchParams();
        params.set('relay', relayUrl);
        params.set('metadata', JSON.stringify({ name: 'Nymchat' }));
        params.set('secret', secret);
        const connectURI = `nostrconnect://${clientPubkey}?${params.toString()}`;

        btn.style.display = 'none';
        document.getElementById('nostrLoginSignerRelayRow').classList.add('nm-hidden');
        const connectDiv = document.getElementById('nostrLoginRemoteSignerConnect');
        connectDiv.classList.remove('nm-hidden');
        connectDiv.style.display = '';
        // A prior bunker attempt may have hidden the connection-string block.
        const connStringGroup = document.getElementById('nostrLoginConnectStringGroup');
        if (connStringGroup) connStringGroup.style.display = '';

        document.getElementById('nostrLoginBunkerURI').value = connectURI;

        const qrContainer = document.getElementById('nostrLoginRemoteSignerQR');
        qrContainer.innerHTML = '';
        (async () => {
            try {
                if (typeof QRCode === 'undefined') await window.loadScriptOnce(window.NYM_CDN.qrcode);
                new QRCode(qrContainer, {
                    text: connectURI,
                    width: 220,
                    height: 220,
                    colorDark: '#000000',
                    colorLight: '#ffffff',
                    correctLevel: QRCode.CorrectLevel.L
                });
            } catch (qrErr) {
                qrContainer.textContent = 'QR code generation failed';
            }
        })();

        _nip46State = {
            clientSecretKey,
            clientPubkey,
            relayUrl,
            secret,
            ws: null,
            remotePubkey: null,
            subId: 'nip46-auth-' + Date.now(),
            pendingRequests: new Map(),
            connected: false
        };

        _nip46OpenRelay();
    } catch (err) {
        errorEl.textContent = nymUiArgs('Failed to start remote signer connection: {error}', { error: err.message });
        errorEl.style.display = 'block';
        btn.disabled = false;
        btn.textContent = 'Show a code instead';
        btn.style.display = '';
    }
}

// In proxy pool mode the NIP-46 socket goes through the app relay proxy; falls back to direct.
function _nip46WsUrl(state) {
    if (state && state._useDirectRelay) return state.relayUrl;
    try {
        if (typeof nym !== 'undefined' && typeof nym._getProxiedRelayUrl === 'function') {
            return nym._getProxiedRelayUrl(state.relayUrl);
        }
    } catch (_) { }
    return state.relayUrl;
}

function _nip46OpenRelay() {
    const state = _nip46State;
    if (!state) return;

    const url = _nip46WsUrl(state);
    const usingProxy = url !== state.relayUrl;
    let opened = false;
    const ws = new WebSocket(url);
    state.ws = ws;

    ws.onopen = () => {
        opened = true;
        const filter = {
            kinds: [24133],
            '#p': [state.clientPubkey],
            since: Math.floor(Date.now() / 1000) - 10
        };
        ws.send(JSON.stringify(['REQ', state.subId, filter]));
    };

    ws.onmessage = async (evt) => {
        try {
            const msg = JSON.parse(evt.data);
            if (msg[0] === 'EVENT' && msg[1] === state.subId) {
                await _nip46HandleEvent(msg[2]);
            }
        } catch (_) { }
    };

    ws.onerror = () => {
        const statusEl = document.getElementById('nostrLoginRemoteSignerStatus');
        if (statusEl) statusEl.textContent = 'Relay connection error. Try again.';
    };

    ws.onclose = () => {
        if (!_nip46State || _nip46State !== state || state.connected) return;
        // A proxied socket that never opened means the proxy couldn't reach the signer relay, so retry directly once.
        if (usingProxy && !opened && !_nip46State._useDirectRelay) {
            _nip46State._useDirectRelay = true;
            _nip46OpenRelay();
            return;
        }
        setTimeout(() => {
            if (_nip46State === state && !state.connected) {
                _nip46OpenRelay();
            }
        }, 3000);
    };
}

// Throttle "authorize in your signer app" prompts, since group sends fan out one request per member.
let _nip46AuthPromptTs = 0;
function _nip46NotifyAuthNeeded(url) {
    try {
        const now = Date.now();
        if (now - _nip46AuthPromptTs < 30000) return;
        _nip46AuthPromptTs = now;
        const msg = url ? 'Your remote signer needs authorization to continue. Approve the request in your signer app, or open the auth page it provided.'
            : 'Your remote signer needs authorization to continue. Approve the request in your signer app.';
        if (typeof nym !== 'undefined' && typeof nym.displaySystemMessage === 'function') {
            nym.displaySystemMessage(msg);
        }
    } catch (_) { }
}

async function _nip46HandleEvent(event) {
    const state = _nip46State;
    if (!state || !event) return;
    if (state.remotePubkey && event.pubkey !== state.remotePubkey) return;

    try {
        if (!window.NostrTools.verifyEvent(event)) return;
        const { nip44 } = window.NostrTools;
        const ck = nip44.getConversationKey(state.clientSecretKey, event.pubkey);
        const decrypted = nip44.decrypt(event.content, ck);
        const response = JSON.parse(decrypted);

        if (response.result === 'auth_url') {
            if (!state.remotePubkey || event.pubkey !== state.remotePubkey) return;
            // The signer queues the request until approved, so don't settle here; surface the auth URL and wait.
            const rawUrl = (response.error && /^https?:\/\//i.test(response.error)) ? response.error : null;
            const statusEl = document.getElementById('nostrLoginRemoteSignerStatus');
            if (statusEl) {
                const safeUrl = rawUrl ? rawUrl.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[m]) : '#';
                statusEl.innerHTML = `Signer requires authorization. <a href="${safeUrl}" target="_blank" rel="noopener" class="nm-secondary">Open auth page</a>`;
            } else {
                // Post-login there's no status element, so tell the user to approve in their signer app.
                _nip46NotifyAuthNeeded(rawUrl);
            }
            return;
        }

        if (!state.remotePubkey) {
            const statusEl = document.getElementById('nostrLoginRemoteSignerStatus');
            if (response.id && response.error) {
                if (statusEl) statusEl.textContent = nymUiArgs('Remote signer rejected the connection: {error}', { error: response.error });
                return;
            }
            const echoed = !!state.secret && (response.method === 'connect'
                ? Array.isArray(response.params) && response.params.includes(state.secret)
                : typeof response.result === 'string' && response.result === state.secret);
            if (!echoed) {
                if (response.result === 'ack' || response.method === 'connect') {
                    state.sawBareAck = true;
                    if (statusEl) statusEl.textContent = 'A signer answered without the connection secret, so Nymchat did not trust it. Update your signer app, or paste a bunker:// link instead.';
                }
                return;
            }
            state.remotePubkey = event.pubkey;
            state.connected = true;
            await _nip46CompleteLogin(event.pubkey);
            return;
        }

        if (response.method === 'connect') {
            return;
        }

        if (response.id) {
            // Settle on a result or an error so callers fail fast instead of waiting out the 60s timeout.
            const pending = state.pendingRequests.get(response.id);
            if (pending && (response.result !== undefined || response.error)) {
                state.pendingRequests.delete(response.id);
                if (response.error) {
                    pending.reject(new Error(typeof response.error === 'string' ? response.error : 'Remote signer returned an error'));
                } else {
                    pending.resolve(response.result);
                }
            }
        }
    } catch (err) {
        console.warn('[NIP-46] Failed to handle event:', err.message);
    }
}

async function _nip46CompleteLogin(remotePubkey) {
    const state = _nip46State;
    if (!state) return;

    const statusEl = document.getElementById('nostrLoginRemoteSignerStatus');
    if (statusEl) statusEl.textContent = 'Connected! Fetching public key...';

    try {
        const pubkey = await _nip46SendRequest('get_public_key', []);

        if (!pubkey || typeof pubkey !== 'string' || pubkey.length !== 64) {
            throw new Error('Remote signer returned an invalid public key.');
        }

        localStorage.setItem('nym_nostr_login_method', 'nip46');
        localStorage.setItem('nym_nostr_login_pubkey', pubkey);
        nymSecretSet('nym_nip46_client_secret', Array.from(state.clientSecretKey).map(b => b.toString(16).padStart(2, '0')).join(''));
        localStorage.setItem('nym_nip46_remote_pubkey', remotePubkey);
        localStorage.setItem('nym_nip46_relay', state.relayUrl);
        try {
            const npub = window.NostrTools.nip19.npubEncode(pubkey);
            localStorage.setItem('nym_nostr_login_npub', npub);
        } catch (_) { }

        // Close the subscription but keep the WebSocket alive for signing.
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify(['CLOSE', state.subId]));
            const persistentSubId = 'nip46-session-' + Date.now();
            state.subId = persistentSubId;
            state.ws.send(JSON.stringify(['REQ', persistentSubId, {
                kinds: [24133],
                '#p': [state.clientPubkey],
                since: Math.floor(Date.now() / 1000) - 5
            }]));
        }

        if (typeof nym.remotePanicNoteLogin === 'function') nym.remotePanicNoteLogin();
        if (await nostrLoginRestart(pubkey, null)) return;
        applyNostrLogin(pubkey, null, 'nip46');

        await finishNostrLogin('Logged in with remote signer (NIP-46).');
    } catch (err) {
        if (statusEl) statusEl.textContent = nymUiArgs('Login failed: {error}', { error: err.message });
        const errorEl = document.getElementById('nostrLoginSignerError');
        if (errorEl) { errorEl.textContent = nymUiArgs('Remote signer login failed: {error}', { error: err.message }); errorEl.style.display = 'block'; }
        console.error('[NIP-46] Login failed:', err);
    }
}

// After a reload the session restores asynchronously, so wait for it rather than failing instantly.
async function _nip46WaitReady(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const state = _nip46State;
        if (state && state.ws && state.ws.readyState === WebSocket.OPEN && state.remotePubkey) return true;
        if (!state) return false;
        await new Promise(r => setTimeout(r, 150));
    }
    return false;
}

async function _nip46SendRequest(method, params) {
    let state = _nip46State;
    if (!state || !state.remotePubkey) {
        return Promise.reject(new Error('NIP-46 remote signer not connected'));
    }
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        const ready = await _nip46WaitReady();
        state = _nip46State;
        if (!ready || !state || !state.ws || state.ws.readyState !== WebSocket.OPEN || !state.remotePubkey) {
            return Promise.reject(new Error('NIP-46 remote signer not connected'));
        }
    }

    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const request = JSON.stringify({ id, method, params });

    const { nip44 } = window.NostrTools;
    const ck = nip44.getConversationKey(state.clientSecretKey, state.remotePubkey);
    const encrypted = nip44.encrypt(request, ck);

    const event = {
        kind: 24133,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', state.remotePubkey]],
        content: encrypted,
        pubkey: state.clientPubkey
    };

    const signed = window.NostrTools.finalizeEvent(event, state.clientSecretKey);
    state.ws.send(JSON.stringify(['EVENT', signed]));

    return new Promise((resolve, reject) => {
        state.pendingRequests.set(id, { resolve, reject });
        // Timeout after 60 seconds (remote signer may prompt user).
        setTimeout(() => {
            if (state.pendingRequests.has(id)) {
                state.pendingRequests.delete(id);
                reject(new Error('Remote signer request timed out'));
            }
        }, 60000);
    });
}

async function _nip46SignEvent(event) {
    const author = event.pubkey || localStorage.getItem('nym_nostr_login_pubkey') || '';
    const unsigned = {
        kind: event.kind,
        created_at: event.created_at,
        tags: event.tags,
        content: event.content,
        pubkey: author
    };
    const resultStr = await _nip46SendRequest('sign_event', [JSON.stringify(unsigned)]);
    // The result is the signed event JSON string.
    const signed = typeof resultStr === 'string' ? JSON.parse(resultStr) : resultStr;
    if (!signed || typeof signed !== 'object' ||
        (author && signed.pubkey !== author) ||
        signed.kind !== unsigned.kind ||
        signed.created_at !== unsigned.created_at ||
        signed.content !== unsigned.content ||
        JSON.stringify(signed.tags) !== JSON.stringify(unsigned.tags) ||
        (window.NostrTools && typeof window.NostrTools.verifyEvent === 'function' && !window.NostrTools.verifyEvent(signed))) {
        throw new Error('Remote signer returned an invalid or modified event');
    }
    return signed;
}

async function _nip46Encrypt(thirdPartyPubkey, plaintext) {
    return await _nip46SendRequest('nip44_encrypt', [thirdPartyPubkey, plaintext]);
}

async function _nip46Decrypt(thirdPartyPubkey, ciphertext) {
    return await _nip46SendRequest('nip44_decrypt', [thirdPartyPubkey, ciphertext]);
}

function nostrLoginCopyBunkerURI() {
    const input = document.getElementById('nostrLoginBunkerURI');
    if (!input) return;
    navigator.clipboard.writeText(input.value).then(() => {
        const btn = input.nextElementSibling;
        if (btn) {
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
        }
    }).catch(() => {
        input.select();
        document.execCommand('copy');
    });
}

function nostrLoginCancelRemoteSigner() {
    switchSetupTab('login');
}

function stopRemoteSigner() {
    document.getElementById('nostrLoginSignerError').style.display = 'none';
    document.getElementById('nostrLoginSignerRelayRow').classList.remove('nm-hidden');
    if (_nip46State) {
        if (_nip46State.ws) {
            try { _nip46State.ws.close(); } catch (_) { }
        }
        _nip46State = null;
    }
    document.getElementById('nostrLoginRemoteSignerConnect').style.display = 'none';
    document.getElementById('nostrLoginShowCodeBtn').style.display = '';
    document.getElementById('nostrLoginShowCodeBtn').disabled = false;
    document.getElementById('nostrLoginShowCodeBtn').textContent = 'Show a code instead';
    document.getElementById('nostrLoginRemoteSignerQR').innerHTML = '';
    document.getElementById('nostrLoginRemoteSignerStatus').textContent = 'Waiting for remote signer...';
    const connStringGroup = document.getElementById('nostrLoginConnectStringGroup');
    if (connStringGroup) connStringGroup.style.display = '';
}

// bunker://<remote-signer-pubkey-hex>?relay=wss://...&relay=...&secret=...; returns { remotePubkey, relays, secret } or null.
function _parseBunkerUri(uri) {
    if (typeof uri !== 'string' || !/^bunker:\/\//i.test(uri.trim())) return null;
    const rest = uri.trim().slice('bunker://'.length);
    const qIdx = rest.indexOf('?');
    const remotePubkey = (qIdx === -1 ? rest : rest.slice(0, qIdx)).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(remotePubkey)) return null;

    const relays = [];
    let secret = null;
    if (qIdx !== -1) {
        let params;
        try { params = new URLSearchParams(rest.slice(qIdx + 1)); } catch (_) { return null; }
        for (const r of params.getAll('relay')) {
            if (r && /^wss?:\/\//i.test(r) && !relays.includes(r)) relays.push(r);
        }
        secret = params.get('secret');
    }
    if (relays.length === 0) return null;
    return { remotePubkey, relays, secret };
}

// Signer-initiated flow: we know the signer's pubkey and relay and send the connect request ourselves.
async function nostrLoginConnectBunker() {
    const errorEl = document.getElementById('nostrLoginSignerError');
    if (errorEl) errorEl.style.display = 'none';

    const input = document.getElementById('nostrLoginBunkerInput');
    const parsed = _parseBunkerUri(input ? input.value : '');
    if (!parsed) {
        if (errorEl) {
            errorEl.textContent = 'Enter a valid bunker:// connection string (from Amber, nsecbunker, nsec.app, etc.).';
            errorEl.style.display = 'block';
        }
        return;
    }

    const btn = document.getElementById('nostrLoginBunkerConnectBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }

    try {
        const clientSecretKey = window.NostrTools.generateSecretKey();
        const clientPubkey = window.NostrTools.getPublicKey(clientSecretKey);

        if (_nip46State && _nip46State.ws) { try { _nip46State.ws.close(); } catch (_) { } }
        _nip46State = {
            clientSecretKey,
            clientPubkey,
            relayUrl: parsed.relays[0],
            secret: parsed.secret || null,
            ws: null,
            remotePubkey: parsed.remotePubkey, // known up front for bunker flow
            subId: 'nip46-auth-' + Date.now(),
            pendingRequests: new Map(),
            connected: false,
            isBunker: true
        };

        // The bunker flow has no outgoing connection string or QR, so hide that block.
        const connectDiv = document.getElementById('nostrLoginRemoteSignerConnect');
        if (connectDiv) { connectDiv.classList.remove('nm-hidden'); connectDiv.style.display = ''; }
        const connStringGroup = document.getElementById('nostrLoginConnectStringGroup');
        if (connStringGroup) connStringGroup.style.display = 'none';
        const qr = document.getElementById('nostrLoginRemoteSignerQR');
        if (qr) qr.innerHTML = '';
        const statusEl = document.getElementById('nostrLoginRemoteSignerStatus');
        if (statusEl) statusEl.textContent = 'Connecting to remote signer...';

        _nip46OpenRelay();

        // Only include the secret when the bunker URI carried one; an empty string can read as a mismatch.
        const connectParams = parsed.secret ? [parsed.remotePubkey, parsed.secret] : [parsed.remotePubkey];
        await _nip46SendRequest('connect', connectParams);

        _nip46State.connected = true;
        await _nip46CompleteLogin(parsed.remotePubkey);
    } catch (err) {
        if (errorEl) {
            errorEl.textContent = nymUiArgs('Remote signer connection failed: {error}', { error: err.message });
            errorEl.style.display = 'block';
        }
        if (_nip46State && !_nip46State.connected) {
            if (_nip46State.ws) { try { _nip46State.ws.close(); } catch (_) { } }
            _nip46State = null;
        }
        const connectDiv = document.getElementById('nostrLoginRemoteSignerConnect');
        if (connectDiv) connectDiv.style.display = 'none';
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Connect'; }
    }
}

async function _nip46RestoreSession() {
    const clientSecretHex = nymSecretGet('nym_nip46_client_secret');
    const remotePubkey = localStorage.getItem('nym_nip46_remote_pubkey');
    const relayUrl = localStorage.getItem('nym_nip46_relay');
    if (!clientSecretHex || !remotePubkey || !relayUrl) return false;

    try {
        const clientSecretKey = new Uint8Array(clientSecretHex.match(/.{1,2}/g).map(b => parseInt(b, 16)));
        const clientPubkey = window.NostrTools.getPublicKey(clientSecretKey);

        _nip46State = {
            clientSecretKey,
            clientPubkey,
            relayUrl,
            secret: null,
            ws: null,
            remotePubkey,
            subId: 'nip46-session-' + Date.now(),
            pendingRequests: new Map(),
            connected: true
        };

        // Routed through the app relay proxy in pool mode (see _nip46WsUrl).
        const ws = new WebSocket(_nip46WsUrl(_nip46State));
        _nip46State.ws = ws;

        ws.onopen = () => {
            ws.send(JSON.stringify(['REQ', _nip46State.subId, {
                kinds: [24133],
                '#p': [clientPubkey],
                since: Math.floor(Date.now() / 1000) - 10
            }]));
        };

        ws.onmessage = async (evt) => {
            try {
                const msg = JSON.parse(evt.data);
                if (msg[0] === 'EVENT' && msg[1] === _nip46State.subId) {
                    await _nip46HandleEvent(msg[2]);
                }
            } catch (_) { }
        };

        ws.onclose = () => {
            if (_nip46State && _nip46State.connected) {
                setTimeout(() => {
                    if (_nip46State && _nip46State.connected) {
                        const newWs = new WebSocket(_nip46WsUrl(_nip46State));
                        _nip46State.ws = newWs;
                        newWs.onopen = ws.onopen;
                        newWs.onmessage = ws.onmessage;
                        newWs.onclose = ws.onclose;
                    }
                }, 3000);
            }
        };

        return true;
    } catch (err) {
        console.warn('[NIP-46] Failed to restore session:', err.message);
        return false;
    }
}

async function nostrLoginBypassSetup() {
    await initializeNym();
}

// Runs the full setup bypass during the welcome flow; post-setup it just closes the modal.
async function finishNostrLogin(message) {
    const closeBtn = document.getElementById('setupCloseBtn');
    if (closeBtn) closeBtn.classList.add('nm-hidden');
    if (!nym.connected) {
        // initializeNym() closes the setup modal once relays are connected.
        await nostrLoginBypassSetup();
    } else {
        closeModal('setupModal');
        switchSetupTab('signup');
        nym.displaySystemMessage(message);
    }
}

function dropReplacedSessionNym() {
    let replaced = null;
    try {
        const nsec = nymSecretGet('nym_session_nsec');
        if (nsec) replaced = window.NostrTools.getPublicKey(nym.decodeNsec(nsec));
    } catch (_) { replaced = null; }
    nymSecretRemove('nym_session_nsec');
    localStorage.removeItem('nym_auto_ephemeral_nick');
    localStorage.removeItem('nym_custom_nick');
    if (replaced && typeof nym.pqRootForget === 'function') nym.pqRootForget(replaced);
}

function applyNostrLogin(pubkey, secretKey, method) {
    nym.nostrLoginPubkey = pubkey;
    nym.nostrLoginSecretKey = secretKey; // null for extension
    nym.nostrLoginMethod = method;

    localStorage.removeItem('nym_avatar_url');
    localStorage.removeItem('nym_banner_url');

    const identitySwitched = nym.pubkey !== pubkey;
    if (secretKey) {
        nym.privkey = secretKey;
    } else {
        // Extension login: clear the ephemeral privkey so signEvent() uses the extension.
        nym.privkey = null;
    }
    nym.pubkey = pubkey;
    if (identitySwitched && typeof nym.pqResetIdentityState === 'function') nym.pqResetIdentityState();
    if (identitySwitched && typeof nym.ensureAttestBadge === 'function') {
        try { nym.ensureAttestBadge(); } catch (_) { }
    }
    if (identitySwitched) {
        dropReplacedSessionNym();
        nym.nym = nym.generateRandomNym();
        const shown = document.getElementById('currentNym');
        if (shown) shown.innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
    }

    function updateSidebarFromProfile() {
        const user = nym.users.get(pubkey);
        if (user && user.nym) {
            nym.nym = user.nym;
        }
        if (nym.nym) {
            document.getElementById('currentNym').innerHTML = nym.formatNymWithPubkey(nym.nym, nym.pubkey);
        }
        nym.updateSidebarAvatar();
        nym.loadLightningAddress();

        const avatarUrl = nym.userAvatars.get(pubkey);
        if (nym.nym || avatarUrl) {
            try {
                localStorage.setItem('nym_nostr_login_profile', JSON.stringify({
                    name: nym.nym || null,
                    avatar: avatarUrl || null
                }));
            } catch (_) { }
        }
    }

    nym.fetchProfileDirect(pubkey).then(() => {
        updateSidebarFromProfile();
        if (!nym.hasResolvedNym(pubkey)) {
            setTimeout(() => {
                nym.fetchProfileDirect(pubkey).then(() => {
                    updateSidebarFromProfile();
                }).catch(() => {
                    updateSidebarFromProfile();
                });
            }, 3000);
        }
    }).catch(() => {
        updateSidebarFromProfile();
        setTimeout(() => {
            nym.fetchProfileDirect(pubkey).then(() => {
                updateSidebarFromProfile();
            }).catch(() => {
                updateSidebarFromProfile();
            });
        }, 3000);
    });

    // The batched profile path is D1-only in pool mode, so fetch our own profile from relays and mirror it to D1.
    if (typeof nym.fetchOwnProfileFromRelaysOneShot === 'function') {
        nym._ownProfileFetchRetries = 0;
        nym.fetchOwnProfileFromRelaysOneShot().catch(() => { });
    }

    nym.blurOthersImages = nym.loadImageBlurSettings();

    // Restore groups and ephemeral keys before relay history arrives.
    nym._loadGroupConversations();
    nym._loadEphemeralKeys();
    if (typeof nym.duressChats === 'function') nym.duressChats().catch(() => { });
    if (typeof nym._sfLoad === 'function') nym._sfLoad(); if (typeof nym._shLoad === 'function') nym._shLoad(); if (typeof nym._giReady === 'function') nym._giReady();
    nym._loadBotAnonState();
    nym._loadLastPMSyncTime();
    nym._refreshPmSupportBadges();
    nym._loadLeftGroups();

    nym._updateNotificationBadge();

    // Update isOwn for messages loaded before this identity was applied.
    nym.messages.forEach(channelMessages => {
        channelMessages.forEach(msg => {
            const shouldBeOwn = msg.pubkey === pubkey;
            if (msg.isOwn !== shouldBeOwn) {
                msg.isOwn = shouldBeOwn;
                const el = document.querySelector(`[data-message-id="${msg.id}"]`);
                if (el) el.classList.toggle('self', shouldBeOwn);
            }
        });
    });
    nym.pmMessages?.forEach(pmMessages => {
        pmMessages.forEach(msg => {
            const shouldBeOwn = msg.pubkey === pubkey;
            if (msg.isOwn !== shouldBeOwn) {
                msg.isOwn = shouldBeOwn;
                const pmDomId = (msg.isPM && msg.nymMessageId) ? msg.nymMessageId : msg.id;
                const el = document.querySelector(`[data-message-id="${pmDomId}"]`);
                if (el) el.classList.toggle('self', shouldBeOwn);
            }
        });
    });

    // Refresh subscriptions so purchase/flair events for this identity reach the main handler.
    nym.resubscribeAllRelays();

    settingsLoad();
    nym.loadShopFromServer();
    if (typeof nym.pmRestoreFromD1 === 'function') {
        nym.pmRestoreFromD1().catch(() => { });
    }
    if (typeof nym._restorePMDepositQueue === 'function') {
        nym._restorePMDepositQueue().catch(() => { });
    }
    // Group messages are wrapped to our per-group ephemeral keys, so pull those D1 inboxes too.
    if (typeof nym._recoverEphemeralHistory === 'function' &&
        typeof nym._getAllSelfEphemeralPubkeys === 'function') {
        const ephPks = nym._getAllSelfEphemeralPubkeys();
        if (ephPks && ephPks.length) {
            nym._recoverEphemeralHistory(ephPks).catch(() => { });
        }
    }
}

function nostrLogout() {
    localStorage.removeItem('nym_nostr_login_method');
    localStorage.removeItem('nym_nostr_login_pubkey');
    nymSecretRemove('nym_nostr_login_nsec');
    localStorage.removeItem('nym_nostr_login_npub');
    localStorage.removeItem('nym_nostr_login_profile');
    nymSecretRemove('nym_nip46_client_secret');
    localStorage.removeItem('nym_nip46_remote_pubkey');
    localStorage.removeItem('nym_nip46_relay');
    localStorage.removeItem('nym_bio');
    localStorage.removeItem('nym_lightning_address_global');
    localStorage.removeItem('nym_avatar_url');
    localStorage.removeItem('nym_banner_url');
    localStorage.removeItem('nym_auto_ephemeral_nick');
    if (_nip46State) {
        if (_nip46State.ws) {
            try { _nip46State.ws.close(); } catch (_) { }
        }
        _nip46State = null;
    }
    nym.nostrLoginPubkey = null;
    nym.nostrLoginSecretKey = null;
    nym.nostrLoginMethod = null;
    nym.nym = null;
    nym.lightningAddress = null;
    nym.userBios = new Map();
    nym.userBanners = new Map();
    nym.userAvatars = new Map();
    nym._d1ProfileCache = new Map();
    if (typeof nym.resetCache === 'function') {
        nym.resetCache().catch(() => { });
    }
    nym.displaySystemMessage('Nostr identity logged out. Settings will no longer sync.');
}


// Defer the tutorial and Nymbot welcome until synced settings load; each self-gates on its flag.
function startOnboardingWhenHydrated(brandNew = false) {
    if (brandNew) window.maybeStartTutorial(false);
    const run = () => {
        window.maybeStartTutorial(false);
        if (nym && typeof nym._maybeSendBotWelcomePM === 'function') nym._maybeSendBotWelcomePM();
    };
    if (nym && typeof nym._onSettingsHydrated === 'function') nym._onSettingsHydrated(run);
    else run();
}

async function nostrSettingsSave(opts) {
    if (nym && nym._applyingRemoteSettings) {
        if (opts && opts.flush && typeof nym._holdSettingsSave === 'function') nym._holdSettingsSave(opts.since);
        return;
    }
    if (nym && nym._restoreFromD1Depth > 0 && !(opts && opts.flush)) {
        if (typeof nym._holdSettingsSaveForReplay === 'function') nym._holdSettingsSaveForReplay();
        return;
    }
    if (!isNostrLoggedIn()) {
        if (nym && typeof nym.saveSyncedSettings === 'function') {
            await nym.saveSyncedSettings();
        }
        return;
    }
    if (!nym || !nym.pubkey) return;

    try {
        await nym._publishEncryptedSettings(nym._buildSettingsPayload());
    } catch (err) {
        console.warn('[NostrSync] Failed to save settings to relays:', err.message);
    }
}

// D1 settings read retry count and backoff (2s, 4s, 8s, 16s).
const SETTINGS_LOAD_MAX_RETRIES = 4;
const SETTINGS_LOAD_REUSE_MS = 10000;

async function settingsLoad(attempt = 0) {
    const recent = nym && nym._settingsBootLoaded;
    if (attempt === 0 && recent && recent.pubkey === nym.pubkey && Date.now() - recent.at < SETTINGS_LOAD_REUSE_MS) return;
    let status = 'failed';
    if (nym && attempt === 0 && typeof nym._awaitReadState === 'function') nym._awaitReadState(12000);
    if (nym && typeof nym.settingsLoadFromD1 === 'function') {
        try { status = await nym.settingsLoadFromD1(); } catch (_) { status = 'failed'; }
        if (status === 'loaded') nym._settingsBootLoaded = { pubkey: nym.pubkey, at: Date.now() };
    }
    if (nym && typeof nym._markReadStateKnown === 'function') nym._markReadStateKnown();
    if (status !== 'loaded') nostrSettingsLoad();

    // Under the relay proxy D1 is the only source, so retry rather than let defaults overwrite unread rows.
    if (status === 'failed' && nym && nym.useRelayProxy) {
        if (attempt < SETTINGS_LOAD_MAX_RETRIES) {
            setTimeout(() => settingsLoad(attempt + 1), 2000 * Math.pow(2, attempt));
            return;
        }
        // Out of retries: run on defaults, but never persist them.
        nym._settingsRestoreUnreadable = true;
        return;
    }

    // Safety net: never block saves indefinitely if neither source responds.
    if (nym && typeof nym._markSettingsHydrated === 'function') {
        setTimeout(() => nym._markSettingsHydrated(), 10000);
    }
}

function nostrSettingsLoad() {
    // In relay-proxy mode D1 is the source of truth, so only subscribe to nym-sync wraps in direct mode.
    if (nym && nym.useRelayProxy) return;

    const pubkey = isNostrLoggedIn()
        ? localStorage.getItem('nym_nostr_login_pubkey')
        : (nym && nym.pubkey);
    if (!pubkey) return;

    const subId = Math.random().toString(36).substring(2);
    // Match via the shared 'k' marker so dynamic per-group and per-section d-tags share one filter.
    const filter = {
        kinds: [1059],
        '#p': [pubkey],
        '#k': ['nym-sync'],
        limit: 200
    };

    nym._settingsLoadBuffer = nym._settingsLoadBuffer || new Map();
    nym._settingsLoadBuffer.set(subId, { newestSettings: null, newestTs: 0 });

    nym.relayPool.forEach((relay, url) => {
        if (!relay.ws || relay.ws.readyState !== WebSocket.OPEN) return;

        const handler = (evt) => {
            try {
                const msg = JSON.parse(evt.data);
                if (msg[0] === 'EVENT' && msg[1] === subId && msg[2]) {
                    nym.handleGiftWrapDM(msg[2], { settingsLoadSubId: subId }).catch(() => { });
                }
                if (msg[0] === 'EOSE' && msg[1] === subId) {
                    relay.ws.removeEventListener('message', handler);
                    try { relay.ws.send(JSON.stringify(['CLOSE', subId])); } catch (_) { }
                    nym._flushSettingsLoadBuffer(subId);
                }
            } catch (_) { }
        };
        relay.ws.addEventListener('message', handler);
        relay.ws.send(JSON.stringify(['REQ', subId, filter]));

        setTimeout(() => {
            relay.ws.removeEventListener('message', handler);
            try { relay.ws.send(JSON.stringify(['CLOSE', subId])); } catch (_) { }
            nym._flushSettingsLoadBuffer(subId);
        }, 10000);
    });
}

async function applyNostrSettingsAdditive(s) {
    if (!s || typeof s !== 'object') return;
    // Depth counter, not save/restore: these applies run concurrently.
    nym._applyRemoteDepth = (nym._applyRemoteDepth || 0) + 1;
    nym._applyingRemoteSettings = true;
    let awayRun = null;
    try {

    if (typeof nym._applySyncExtras === 'function') {
        try { nym._applySyncExtras(s); } catch (_) { }
    }

    // Merge seen-notification keys additively, then mark matching local entries viewed.
    if (s.seenNotifications && typeof s.seenNotifications === 'object') {
        try {
            if (!nym.seenNotificationKeys) nym.seenNotificationKeys = new Map();
            const seenCutoff = Date.now() - 48 * 60 * 60 * 1000;
            let added = false;
            for (const [k, ts] of Object.entries(s.seenNotifications)) {
                if (typeof k !== 'string' || typeof ts !== 'number' || ts <= seenCutoff) continue;
                if (!nym.seenNotificationKeys.has(k)) {
                    nym.seenNotificationKeys.set(k, ts);
                    added = true;
                }
            }
            if (added) {
                nym._saveSeenNotificationKeys();
                let retroChanged = false;
                for (const n of nym.notificationHistory || []) {
                    if (!n || n.viewed === true) continue;
                    if (nym._isNotificationSeen(n)) {
                        n.viewed = true;
                        retroChanged = true;
                    }
                }
                if (retroChanged) {
                    if (typeof nym._saveNotificationHistory === 'function') nym._saveNotificationHistory();
                    if (typeof nym._updateNotificationBadge === 'function') nym._updateNotificationBadge();
                }
            }
        } catch (_) { }
    }

    if (typeof s.notificationLastReadTime === 'number'
        && s.notificationLastReadTime > (nym.notificationLastReadTime || 0)) {
        nym.notificationLastReadTime = s.notificationLastReadTime;
        try { localStorage.setItem('nym_notification_last_read', String(s.notificationLastReadTime)); } catch (_) { }
        if (Array.isArray(nym.notificationHistory)) {
            let retroChanged = false;
            for (const n of nym.notificationHistory) {
                if (!n || n.viewed === true) continue;
                const observedAt = n.receivedAt || n.timestamp || 0;
                if (observedAt <= nym.notificationLastReadTime) {
                    n.viewed = true;
                    nym._rememberNotificationSeen(n, false, true);
                    retroChanged = true;
                }
            }
            if (retroChanged) {
                nym._saveSeenNotificationKeys();
                if (typeof nym._saveNotificationHistory === 'function') nym._saveNotificationHistory();
            }
        }
        if (typeof nym._updateNotificationBadge === 'function') nym._updateNotificationBadge();
    }

    if (Array.isArray(s.notificationHistory) && s.notificationHistory.length > 0) {
        try {
            if (typeof nym._mergeSyncedNotificationHistory === 'function') nym._mergeSyncedNotificationHistory(s.notificationHistory);
        } catch (_) { }
    }

    if (Array.isArray(s.closedPMs)) {
        for (const pk of s.closedPMs) if (!nym._pmQuietReopenWins(pk, s.closedPMTimes)) nym.closedPMs.add(pk);
        try { localStorage.setItem('nym_closed_pms', JSON.stringify([...nym.closedPMs])); } catch (_) { }
    }
    if (s.closedPMTimes && typeof s.closedPMTimes === 'object') {
        if (!nym.closedPMTimes) nym.closedPMTimes = new Map();
        for (const [pk, v] of Object.entries(s.closedPMTimes)) {
            if (typeof v !== 'number' || v <= 0 || nym._pmQuietReopenWins(pk, s.closedPMTimes)) continue;
            const cur = nym.closedPMTimes.get(pk) || 0;
            if (v > cur) nym.closedPMTimes.set(pk, v);
        }
        try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(nym.closedPMTimes))); } catch (_) { }
    }

    if (Array.isArray(s.leftGroups)) {
        for (const gid of s.leftGroups) nym.leftGroups.add(gid);
        if (typeof nym._saveLeftGroups === 'function') nym._saveLeftGroups();
    }
    if (s.leftGroupTimes && typeof s.leftGroupTimes === 'object') {
        if (!nym.leftGroupTimes) nym.leftGroupTimes = new Map();
        for (const [gid, v] of Object.entries(s.leftGroupTimes)) {
            if (typeof v !== 'number' || v <= 0) continue;
            const cur = nym.leftGroupTimes.get(gid) || 0;
            if (v > cur) nym.leftGroupTimes.set(gid, v);
        }
        try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(nym.leftGroupTimes))); } catch (_) { }
    }
    if (s.leftGroupRoles && typeof s.leftGroupRoles === 'object' && typeof nym._giMergeLeftRoles === 'function') {
        nym._giMergeLeftRoles(s.leftGroupRoles).catch(() => { });
    }

    if (s.channelLastRead && typeof s.channelLastRead === 'object' && typeof nym._applySyncedLastRead === 'function') {
        nym._applySyncedLastRead(s.channelLastRead);
    }

    const applyGroupData = (groupData) => {
        for (const [groupId, group] of Object.entries(groupData)) {
            // A group the user has left must never come back from synced data.
            if (nym.leftGroups && nym.leftGroups.has(groupId)) continue;
            if (!nym.groupConversations.has(groupId)) {
                nym.addGroupConversation(groupId, window.NymGroupTools.guardName(group.name) || '', group.members || [], group.lastMessageTime || Date.now(), { createdBy: group.createdBy, banner: group.banner, avatar: group.avatar, description: group.description, banned: group.banned, memberAtMap: (group.memberAt && typeof group.memberAt === 'object') ? group.memberAt : {} });
                const g = nym.groupConversations.get(groupId);
                if (g) {
                    if (group.createdBy) g.createdBy = group.createdBy;
                    if (group.memberRemovedAt && typeof group.memberRemovedAt === 'object') g.memberRemovedAt = { ...group.memberRemovedAt };
                    nym._gcAdoptClaims(g, group.memberClaimAt);
                    g.mods = Array.isArray(group.mods) ? [...group.mods] : [];
                    g.banned = Array.isArray(group.banned) ? [...group.banned] : [];
                    if (group.banner) g.banner = group.banner;
                    if (group.avatar) g.avatar = group.avatar;
                    if (group.description) g.description = group.description;
                    if (group.allowMemberInvites === false) g.allowMemberInvites = false;
                    if (group.inviteEnabled === true) g.inviteEnabled = true;
                    if (group.inviteEpoch) g.inviteEpoch = group.inviteEpoch;
                    if (group.shareHistory === true) g.shareHistory = true;
                    if (group.metaUpdatedAt) g.metaUpdatedAt = group.metaUpdatedAt;
                    g.admins = Array.isArray(group.admins) ? [...group.admins] : [];
                    if (group.genesisOwner) g.genesisOwner = group.genesisOwner;
                    if (group.genesisNonce) g.genesisNonce = group.genesisNonce;
                    if (typeof nym._gnAdopt === 'function') nym._gnAdopt(g, group);
                    if (group.metaUpdatedBy) g.metaUpdatedBy = group.metaUpdatedBy;
                    const syncedBy = nym._cleanGroupMetaBy(group.metaBy);
                    if (syncedBy) g.metaBy = syncedBy;
                    if (typeof nym._mergeSyncedMetaAdmins === 'function') nym._mergeSyncedMetaAdmins(g, group);
                    g.modLog = Array.isArray(group.modLog) ? [...group.modLog] : [];
                    nym._gcGuardFields(g);
                }
            } else {
                const g = nym.groupConversations.get(groupId);
                if (g) {
                    if (!g.createdBy && group.createdBy) g.createdBy = group.createdBy;
                    const incomingMetaTs = group.metaUpdatedAt || 0;
                    if (incomingMetaTs > (g.metaUpdatedAt || 0)) {
                        if (group.name) g.name = group.name;
                        g.banner = group.banner || null;
                        g.avatar = group.avatar || null;
                        g.description = group.description || null;
                        if (group.allowMemberInvites !== undefined) g.allowMemberInvites = group.allowMemberInvites !== false;
                        g.inviteEnabled = group.inviteEnabled === true;
                        g.inviteEpoch = group.inviteEpoch || 0;
                        // Absence-safe: older clients' blobs have no shareHistory key.
                        if (group.shareHistory !== undefined) g.shareHistory = group.shareHistory === true;
                        g.metaUpdatedAt = incomingMetaTs;
                        if (group.metaUpdatedBy) g.metaUpdatedBy = group.metaUpdatedBy;
                        const syncedBy = nym._cleanGroupMetaBy(group.metaBy);
                        if (syncedBy) g.metaBy = syncedBy;
                        else delete g.metaBy;
                        nym.updateGroupConversationUI(groupId);
                    } else {
                        for (const f of nym._groupMetaFields()) {
                            if (g[f] || !group[f]) continue;
                            g[f] = group[f];
                            nym._adoptGroupMetaBy(g, f, nym._syncedGroupMetaBy(group, f));
                        }
                    }
                    if (typeof nym._mergeSyncedMetaAdmins === 'function') nym._mergeSyncedMetaAdmins(g, group);
                    if ((Array.isArray(group.members) && group.members.length) || group.memberRemovedAt) {
                        nym._gcMergeSynced(groupId, group);
                    }
                    if (Array.isArray(group.admins)) {
                        const cur = new Set(Array.isArray(g.admins) ? g.admins : []);
                        for (const pk of group.admins) cur.add(pk);
                        g.admins = [...cur];
                    }
                    if (!g.genesisOwner && group.genesisOwner) g.genesisOwner = group.genesisOwner;
                    if (!g.genesisNonce && group.genesisNonce) g.genesisNonce = group.genesisNonce;
                    if (Array.isArray(group.mods)) {
                        const cur = new Set(Array.isArray(g.mods) ? g.mods : []);
                        for (const pk of group.mods) cur.add(pk);
                        g.mods = [...cur];
                    }
                    if (Array.isArray(group.banned)) {
                        const cur = new Set(Array.isArray(g.banned) ? g.banned : []);
                        for (const pk of group.banned) cur.add(pk);
                        g.banned = [...cur];
                    }
                    if (Array.isArray(group.modLog) && group.modLog.length > 0) {
                        const seen = new Set((g.modLog || []).map(e => `${e.type}:${e.actor}:${e.target}:${e.ts}`));
                        const merged = [...(g.modLog || [])];
                        for (const e of group.modLog) {
                            const k = `${e.type}:${e.actor}:${e.target}:${e.ts}`;
                            if (!seen.has(k)) { merged.push(e); seen.add(k); }
                        }
                        merged.sort((a, b) => (a.ts || 0) - (b.ts || 0));
                        g.modLog = merged.slice(-50);
                    }
                    nym._gcGuardFields(g);
                }
            }
        }
        nym._saveGroupConversations();
        nym.updateViewMoreButton('pmList');
    };

    if (s.groupConversations && typeof s.groupConversations === 'object') {
        try { applyGroupData(s.groupConversations); } catch (_) { }
    }

    if (s.botAnon && typeof s.botAnon === 'object') {
        try { nym.botAnonApplySynced(s.botAnon); } catch (_) { }
    }

    if (s.awayStatus && typeof nym.applySyncedAway === 'function') {
        try { awayRun = Promise.resolve(nym.applySyncedAway(s.awayStatus)).catch(() => { }); } catch (_) { }
    }
    if (s.savedMessages && typeof s.savedMessages === 'object' && typeof nym.applySyncedSaved === 'function') {
        try { nym.applySyncedSaved(s.savedMessages); } catch (_) { }
    }

    if (s.pinnedChats && typeof s.pinnedChats === 'object' && typeof nym.applySyncedPinned === 'function') {
        try { nym.applySyncedPinned(s.pinnedChats); } catch (_) { }
    }

    if (s.sidebarFolders && typeof s.sidebarFolders === 'object' && typeof nym.applySyncedFolders === 'function') {
        try { nym.applySyncedFolders(s.sidebarFolders); } catch (_) { }
    }

    if (s.groupInvites && typeof s.groupInvites === 'object' && typeof nym.applySyncedGroupInvites === 'function') {
        try { nym.applySyncedGroupInvites(s.groupInvites); } catch (_) { }
    }

    if (s.lockedChats && typeof s.lockedChats === 'object' && typeof nym.applySyncedLocked === 'function') {
        try { nym.applySyncedLocked(s.lockedChats); } catch (_) { }
    }

    // Always merge so no device's keys are dropped when events arrive out of order.
    if (s.groupEphemeralKeys && typeof s.groupEphemeralKeys === 'object') {
        try {
            const beforePks = new Set(nym._getAllKnownEphemeralPubkeys());
            for (const [groupId, entry] of Object.entries(s.groupEphemeralKeys)) {
                nym._mergeEphemeralKeys(groupId, entry);
            }
            nym._saveEphemeralKeys();
            const afterPks = nym._getAllKnownEphemeralPubkeys();
            const newPks = afterPks.filter(pk => !beforePks.has(pk));
            if (newPks.length > 0 && nym.connected) {
                nym._refreshEphemeralSubscriptions();
                nym._recoverEphemeralHistory(newPks);
            }
        } catch (_) { }
    }

    // Always merge so older device saves with unique messages are never discarded.
    if (s.groupMessageHistory && typeof s.groupMessageHistory === 'object') {
        try {
            const refreshedConvKeys = new Set();
            for (const [groupConvKey, backupMessages] of Object.entries(s.groupMessageHistory)) {
                if (!Array.isArray(backupMessages) || backupMessages.length === 0) continue;

                const inflated = backupMessages.map(m => {
                    if (m.conversationKey && m.isPM) return m;
                    return Object.assign({
                        author: nym.resolveDisplayNym(m.pubkey, '') || 'nym',
                        timestamp: new Date((m.created_at || 0) * 1000),
                        isPM: true,
                        isGroup: true,
                        conversationKey: groupConvKey,
                        isHistorical: true,
                        _seq: ++nym._msgSeq
                    }, m);
                });

                const existing = nym.pmMessages.get(groupConvKey) || [];
                const existingIds = new Set(existing.map(m => m.id));
                const newMsgs = inflated.filter(m => m.id && !existingIds.has(m.id));

                if (newMsgs.length === 0) continue;

                const merged = [...existing, ...newMsgs];
                merged.sort((a, b) => nym._compareMessages(a, b));
                const capped = merged.length > nym.pmStorageLimit
                    ? merged.slice(-nym.pmStorageLimit)
                    : merged;

                nym.pmMessages.set(groupConvKey, capped);
                nym.channelDOMCache.delete(groupConvKey);
                refreshedConvKeys.add(groupConvKey);
            }

            if (refreshedConvKeys.size > 0 && nym.inPMMode && nym.currentGroup) {
                const activeKey = nym.getGroupConversationKey(nym.currentGroup);
                if (refreshedConvKeys.has(activeKey)) {
                    nym.loadPMMessages(activeKey);
                }
            }
        } catch (_) { }
    }
    } finally {
        nym._applyRemoteDepth = Math.max(0, (nym._applyRemoteDepth || 1) - 1);
        nym._applyingRemoteSettings = nym._applyRemoteDepth > 0;
        if (!nym._applyingRemoteSettings && nym._notifSyncRepairDue) {
            nym._notifSyncRepairDue = false;
            if (typeof nym._debouncedNostrSettingsSave === 'function') nym._debouncedNostrSettingsSave(8000);
        }
        if (!nym._applyingRemoteSettings && typeof nym._flushHeldSettingsSave === 'function') nym._flushHeldSettingsSave();
    }
    if (awayRun) await awayRun;
}

const SWIPE_REACT_SHORTCODE_RE = /^:[A-Za-z0-9_]{1,48}:$/;

const SWIPE_REACT_TEXTISH_RE = /[A-Za-z0-9\s]/;
function isValidSwipeReactEmoji(v) {
    if (typeof v !== 'string' || !v.length) return false;
    if (SWIPE_REACT_SHORTCODE_RE.test(v)) return true;
    return v.length <= 16 && !SWIPE_REACT_TEXTISH_RE.test(v);
}

async function applyNostrSettings(s, opts) {
    if (!s || typeof s !== 'object') return;
    const lsSave = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { } };
    const accepted = !!(opts && opts.accepted);
    const M = window.NymSyncMerge;
    const colGate = !accepted && M && typeof M.colGate === 'function' && typeof nym._colState === 'function' && typeof nym._colListForSync === 'function' && typeof nym._prefStamps === 'function'
        ? M.colGate(s, nym._colState(), nym._colListForSync(), nym._prefStamps().columnsLayout || 0, 0, opts && opts.rowTs, Date.now())
        : null;
    if (colGate) s = colGate.payload;
    const gate = !accepted && M && typeof M.prefGate === 'function' && typeof nym._prefStamps === 'function'
        ? M.prefGate(s, nym._prefStamps(), M.STAMPED, opts && opts.rowTs)
        : null;
    const gateIn = s;
    if (gate) s = gate.payload;
    const setGate = !accepted && M && typeof M.setGate === 'function' && typeof nym._setStates === 'function'
        ? M.setGate(M.setRowStamp(s, opts && opts.rowTs), nym._setStates(), nym._setListsForSync(), Date.now())
        : null;
    if (setGate) s = setGate.payload;
    nym._applyRemoteDepth = (nym._applyRemoteDepth || 0) + 1;
    nym._applyingRemoteSettings = true;
    try {

    // Only ever flip on, so once seen on any device they stay suppressed everywhere.
    if (s.tutorialSeen === true) {
        try { localStorage.setItem('nym_tutorial_seen', 'true'); } catch (_) { }
    }
    if (s.botPmWelcomed === true) {
        try { localStorage.setItem('nym_botpm_welcomed', 'true'); } catch (_) { }
    }
    // ?clear marker is monotonic: take the newest clear time seen on any device.
    if (typeof s.botPmClearedAt === 'number' && s.botPmClearedAt > 0 &&
        typeof nym._getBotPmClearedAt === 'function' &&
        s.botPmClearedAt > nym._getBotPmClearedAt()) {
        try { nym._setBotPmClearedAt(s.botPmClearedAt); } catch (_) { }
    }
    if (typeof s.botMaxRuns === 'number' && typeof nym.setBotMaxRuns === 'function') {
        try { nym.setBotMaxRuns(s.botMaxRuns, { fromSync: true }); } catch (_) { }
    }
    if (typeof s.botProModel === 'string' && typeof nym._applySyncedBotProModel === 'function') {
        try { nym._applySyncedBotProModel(s.botProModel); } catch (_) { }
    }
    if (typeof s.streetDetail === 'boolean' && typeof nym._applySyncedStreetDetail === 'function') {
        try { nym._applySyncedStreetDetail(s.streetDetail); } catch (_) { }
    }
    if (typeof s.strictForwardSecrecy === 'boolean' && typeof nym.setStrictForwardSecrecy === 'function') {
        try { nym.setStrictForwardSecrecy(s.strictForwardSecrecy, true); } catch (_) { }
    }
    if (typeof s.keepServerHistory === 'boolean' && typeof nym.setKeepsServerHistory === 'function') {
        try { nym.setKeepsServerHistory(s.keepServerHistory, true); } catch (_) { }
    }
    if (typeof s.coverTraffic === 'boolean' && typeof nym.setCoverTraffic === 'function') {
        try { nym.setCoverTraffic(s.coverTraffic, true); } catch (_) { }
    }
    if (typeof nym.applySyncedMeshSettings === 'function') {
        try { nym.applySyncedMeshSettings(s); } catch (_) { }
    }

    if (s.encryptAtRestPreferred === true) {
        try { localStorage.setItem('nym_encrypt_at_rest_pref', '1'); } catch (_) { }
    }
    if (typeof s.remotePanic === 'boolean' && typeof nym.remotePanicApplySynced === 'function') {
        try { nym.remotePanicApplySynced(s.remotePanic); } catch (_) { }
    }

    if (s.theme && typeof s.theme === 'string') {
        nym.settings.theme = s.theme;
        nym.applyTheme(s.theme);
        lsSave('nym_theme', s.theme);
    }

    if (s.colorMode) {
        lsSave('nym_color_mode', s.colorMode);
        nym.applyColorMode();
    }

    if (s.sound) {
        nym.settings.sound = s.sound;
        lsSave('nym_sound', s.sound);
    }

    if (typeof s.autoscroll === 'boolean') {
        nym.settings.autoscroll = s.autoscroll;
        lsSave('nym_autoscroll', String(s.autoscroll));
    }

    if (typeof s.showTimestamps === 'boolean') {
        nym.settings.showTimestamps = s.showTimestamps;
        lsSave('nym_timestamps', String(s.showTimestamps));
    }

    if (s.timeFormat) {
        nym.settings.timeFormat = s.timeFormat;
        lsSave('nym_time_format', s.timeFormat);
    }

    if (s.dateFormat) {
        nym.settings.dateFormat = s.dateFormat;
        lsSave('nym_date_format', s.dateFormat);
    }

    if (typeof s.sortByProximity === 'boolean') {
        nym.settings.sortByProximity = s.sortByProximity;
        lsSave('nym_sort_proximity', String(s.sortByProximity));
    }

    if (typeof s.dmForwardSecrecyEnabled === 'boolean') {
        nym.settings.dmForwardSecrecyEnabled = s.dmForwardSecrecyEnabled;
        lsSave('nym_dm_fwdsec_enabled', String(s.dmForwardSecrecyEnabled));
    }
    if (s.dmTTLSeconds) {
        nym.settings.dmTTLSeconds = s.dmTTLSeconds;
        lsSave('nym_dm_ttl_seconds', String(s.dmTTLSeconds));
    }

    const VALID_SCOPES = ['disabled', 'pms', 'groups', 'pms-groups', 'everywhere'];
    if (typeof s.readReceiptsScope === 'string' && VALID_SCOPES.includes(s.readReceiptsScope)) {
        nym.settings.readReceiptsScope = s.readReceiptsScope;
        nym.settings.readReceiptsEnabled = s.readReceiptsScope !== 'disabled';
        lsSave('nym_read_receipts_scope', s.readReceiptsScope);
        lsSave('nym_read_receipts_enabled', String(s.readReceiptsScope !== 'disabled'));
    } else if (typeof s.readReceiptsEnabled === 'boolean') {
        const scope = s.readReceiptsEnabled ? 'everywhere' : 'disabled';
        nym.settings.readReceiptsScope = scope;
        nym.settings.readReceiptsEnabled = s.readReceiptsEnabled;
        lsSave('nym_read_receipts_scope', scope);
        lsSave('nym_read_receipts_enabled', String(s.readReceiptsEnabled));
    }

    if (typeof s.typingIndicatorsScope === 'string' && VALID_SCOPES.includes(s.typingIndicatorsScope)) {
        nym.settings.typingIndicatorsScope = s.typingIndicatorsScope;
        nym.settings.typingIndicatorsEnabled = s.typingIndicatorsScope !== 'disabled';
        lsSave('nym_typing_indicators_scope', s.typingIndicatorsScope);
        lsSave('nym_typing_indicators_enabled', String(s.typingIndicatorsScope !== 'disabled'));
    } else if (typeof s.typingIndicatorsEnabled === 'boolean') {
        const scope = s.typingIndicatorsEnabled ? 'everywhere' : 'disabled';
        nym.settings.typingIndicatorsScope = scope;
        nym.settings.typingIndicatorsEnabled = s.typingIndicatorsEnabled;
        lsSave('nym_typing_indicators_scope', scope);
        lsSave('nym_typing_indicators_enabled', String(s.typingIndicatorsEnabled));
    }
    if (typeof nym._scheduleSidebarTypingSync === 'function') nym._scheduleSidebarTypingSync();

    if (typeof s.showStatus === 'boolean' || s.showStatus === 'friends') {
        nym.settings.showStatus = s.showStatus;
        lsSave('nym_show_status', String(s.showStatus));
        if (typeof nym._syncGeoPresenceSend === 'function') nym._syncGeoPresenceSend();
    }

    if (typeof s.channelCounts === 'boolean') {
        nym.settings.channelCounts = s.channelCounts;
        lsSave('nym_channel_counts', String(s.channelCounts));
        const channelCountsToggle = document.getElementById('channelCountsToggle');
        if (channelCountsToggle) channelCountsToggle.checked = s.channelCounts;
        if (typeof nym._syncGeoPresenceSend === 'function') nym._syncGeoPresenceSend();
    }

    if (s.nickStyle) {
        nym.settings.nickStyle = s.nickStyle;
        lsSave('nym_nick_style', s.nickStyle);
    }

    const VALID_SWIPE_ACTIONS = ['quote', 'translate', 'copy', 'react', 'zap', 'slap', 'hug', 'none'];
    if (typeof s.gesturesEnabled === 'boolean') {
        nym.settings.gesturesEnabled = s.gesturesEnabled;
        lsSave('nym_gestures_enabled', String(s.gesturesEnabled));
    }
    if (typeof s.swipeLeftAction === 'string' && VALID_SWIPE_ACTIONS.includes(s.swipeLeftAction)) {
        nym.settings.swipeLeftAction = s.swipeLeftAction;
        lsSave('nym_swipe_left_action', s.swipeLeftAction);
    }
    if (typeof s.swipeRightAction === 'string' && VALID_SWIPE_ACTIONS.includes(s.swipeRightAction)) {
        nym.settings.swipeRightAction = s.swipeRightAction;
        lsSave('nym_swipe_right_action', s.swipeRightAction);
    }
    if (typeof s.swipeThreshold === 'number' && s.swipeThreshold >= 30 && s.swipeThreshold <= 120) {
        nym.settings.swipeThreshold = s.swipeThreshold;
        lsSave('nym_swipe_threshold', String(s.swipeThreshold));
    }
    if (Array.isArray(s.hoverActions) && window.NymMessageActions) setHoverActions(s.hoverActions);
    if (isValidSwipeReactEmoji(s.swipeReactEmoji)) {
        const remoteTs = typeof s.swipeReactEmojiTs === 'number' ? Math.floor(s.swipeReactEmojiTs) : 0;
        const localTs = parseInt(localStorage.getItem('nym_swipe_react_emoji_ts') || '0', 10) || 0;
        if (remoteTs >= localTs) {
            nym.settings.swipeReactEmoji = s.swipeReactEmoji;
            lsSave('nym_swipe_react_emoji', s.swipeReactEmoji);
            lsSave('nym_swipe_react_emoji_ts', String(remoteTs));
        } else if (s.swipeReactEmoji !== nym.settings.swipeReactEmoji) {
            setTimeout(() => { if (typeof nym.saveSyncedSettings === 'function') nym.saveSyncedSettings(); }, 1000);
        }
    }

    if (s.wallpaperCustomUrl) {
        lsSave('nym_wallpaper_custom_url', s.wallpaperCustomUrl);
    }
    if (s.wallpaperType) {
        const prevType = localStorage.getItem('nym_wallpaper_type') || '';
        const prevUrl = localStorage.getItem('nym_wallpaper_custom_url') || '';
        const sameAsCurrent = prevType === s.wallpaperType
            && (s.wallpaperType !== 'custom' || prevUrl === (s.wallpaperCustomUrl || ''));
        lsSave('nym_wallpaper_type', s.wallpaperType);
        if (s.wallpaperType === 'custom' && s.wallpaperCustomUrl) {
            if (!sameAsCurrent || !nym.wallpaperBlobUrl) {
                nym.applyWallpaper('custom', s.wallpaperCustomUrl);
                nym.saveWallpaper('custom', s.wallpaperCustomUrl);
                nym._ensureWallpaperCached(s.wallpaperCustomUrl);
            }
        } else if (!sameAsCurrent && typeof selectWallpaper === 'function') {
            selectWallpaper(s.wallpaperType);
        }
    }

    if (s.chatLayout) {
        nym.settings.chatLayout = s.chatLayout;
        lsSave('nym_chat_layout', s.chatLayout);
        if (typeof applyMessageLayout === 'function') {
            applyMessageLayout(s.chatLayout);
        }
    }

    if (Array.isArray(s.columnsLayout)) {
        nym.columnsLayout = s.columnsLayout;
        try { localStorage.setItem('nym_columns_layout', JSON.stringify(s.columnsLayout)); } catch (e) { }
        if (typeof nym._cvApplySyncedLayout === 'function') nym._cvApplySyncedLayout();
    }

    if (typeof s.threadsEnabled === 'boolean') {
        const prevThreads = nym.settings.threadsEnabled !== false;
        nym.settings.threadsEnabled = s.threadsEnabled;
        lsSave('nym_threads_enabled', String(s.threadsEnabled));
        const threadsToggle = document.getElementById('threadsToggle');
        if (threadsToggle) threadsToggle.checked = s.threadsEnabled;
        if (prevThreads !== s.threadsEnabled && typeof nym.applyThreadsEnabled === 'function') {
            nym.applyThreadsEnabled();
        }
    }

    if (s.chatViewMode === 'single' || s.chatViewMode === 'columns') {
        nym.settings.chatViewMode = s.chatViewMode;
        lsSave('nym_chat_view_mode', s.chatViewMode);
        document.querySelectorAll('.view-option').forEach(opt => {
            opt.classList.toggle('selected', opt.dataset.view === s.chatViewMode);
        });
        if (typeof nym.applyChatViewMode === 'function') nym.applyChatViewMode(s.chatViewMode);
    }

    if (s.lightningAddress) {
        lsSave('nym_lightning_address_global', s.lightningAddress);
        if (nym.pubkey) lsSave(`nym_lightning_address_${nym.pubkey}`, s.lightningAddress);
        nym.lightningAddress = s.lightningAddress;
    } else if ('lightningAddress' in s && s.lightningAddressFp && Number(s.lightningAddressTs) > (nym._prefStamps().lightningAddress || 0)) {
        try {
            localStorage.removeItem('nym_lightning_address_global');
            if (nym.pubkey) localStorage.removeItem(`nym_lightning_address_${nym.pubkey}`);
        } catch (_) { }
        nym.lightningAddress = null;
        if (typeof nym.updateLightningAddressDisplay === 'function') nym.updateLightningAddressDisplay();
    }

    if (typeof s.powDifficulty === 'number') {
        nym.powDifficulty = s.powDifficulty;
        nym.enablePow = normalizePowDifficulty(s.powDifficulty) > 0;
        lsSave('nym_pow_difficulty', String(s.powDifficulty));
    }

    if (typeof s.appVerifiedFilter === 'string') {
        nym.appVerifiedFilter = normalizeAppVerifiedFilter(s.appVerifiedFilter);
        lsSave('nym_app_verified_filter', nym.appVerifiedFilter);
    }

    if (Array.isArray(s.filterPacks)) {
        if (typeof nym.setFilterPacks === 'function') nym.setFilterPacks(s.filterPacks);
        else nym.filterPacks = normalizeFilterPacks(s.filterPacks);
    }

    if (typeof s.hideNonPinned === 'boolean') {
        nym.hideNonPinned = s.hideNonPinned;
        lsSave('nym_hide_non_pinned', String(s.hideNonPinned));
    }

    // Supports boolean or 'friends'.
    if (typeof s.blurOthersImages === 'boolean' || s.blurOthersImages === 'friends') {
        nym.blurOthersImages = s.blurOthersImages;
        lsSave('nym_image_blur', String(s.blurOthersImages));
        if (nym.pubkey) {
            lsSave(`nym_image_blur_${nym.pubkey}`, String(s.blurOthersImages));
        }
    }

    if (s.pinnedLandingChannel && typeof s.pinnedLandingChannel === 'object') {
        const landing = s.pinnedLandingChannel.geohash === 'nym'
            ? { type: 'geohash', geohash: 'nymchat' }
            : s.pinnedLandingChannel;
        nym.pinnedLandingChannel = landing;
        nym.settings.pinnedLandingChannel = landing;
        lsSave('nym_pinned_landing_channel', JSON.stringify(landing));
    }

    if (typeof s.textSize === 'number' && s.textSize >= 12 && s.textSize <= 28) {
        nym.settings.textSize = s.textSize;
        lsSave('nym_text_size', String(s.textSize));
        document.documentElement.style.setProperty('--user-text-size', s.textSize + 'px');
    }

    if (typeof s.transparencyEnabled === 'boolean') {
        nym.settings.transparencyEnabled = s.transparencyEnabled;
        lsSave('nym_transparency_enabled', String(s.transparencyEnabled));
        applyTransparency(s.transparencyEnabled);
    }

    if (typeof s.columnsWallpaper === 'boolean') {
        nym.settings.columnsWallpaper = s.columnsWallpaper;
        lsSave('nym_columns_wallpaper', String(s.columnsWallpaper));
        const cwToggle = document.getElementById('columnsWallpaperToggle');
        if (cwToggle) cwToggle.checked = s.columnsWallpaper;
        applyColumnsWallpaper(s.columnsWallpaper);
    }

    if (typeof s.lowDataMode === 'boolean') {
        const changed = nym.settings.lowDataMode !== s.lowDataMode;
        nym.settings.lowDataMode = s.lowDataMode;
        lsSave('nym_low_data_mode', String(s.lowDataMode));
        if (changed) nym.applyLowDataMode(s.lowDataMode);
    }

    // Only apply navigation side effects when the mode actually changes; settings sync is async.
    if (typeof s.groupChatPMOnlyMode === 'boolean') {
        const changed = nym.settings.groupChatPMOnlyMode !== s.groupChatPMOnlyMode;
        nym.settings.groupChatPMOnlyMode = s.groupChatPMOnlyMode;
        lsSave('nym_groupchat_pm_only_mode', String(s.groupChatPMOnlyMode));
        if (changed) {
            nym.applyGroupChatPMOnlyMode(s.groupChatPMOnlyMode);
        }
    }

    if (Array.isArray(s.pinnedChannels)) {
        nym.pinnedChannels = new Set(s.pinnedChannels);
        lsSave('nym_pinned_channels', JSON.stringify(s.pinnedChannels));
        if (typeof nym._pinAfterLegacyChange === 'function') {
            try { nym._pinAfterLegacyChange(); } catch (_) { }
        }
    }

    let filtersSynced = false;
    if (Array.isArray(s.blockedChannels)) {
        const blockedBefore = new Set(nym.blockedChannels || []);
        nym.blockedChannels = new Set(s.blockedChannels);
        lsSave('nym_blocked_channels', JSON.stringify(s.blockedChannels));
        if (typeof nym._applySyncedChannelBlocks === 'function') nym._applySyncedChannelBlocks(blockedBefore);
        filtersSynced = true;
    }

    if (Array.isArray(s.blockedEmojiPacks) && typeof nym._applySyncedEmojiBlocks === 'function') {
        nym._applySyncedEmojiBlocks(s.blockedEmojiPacks);
        filtersSynced = true;
    }

    if (Array.isArray(s.userJoinedChannels)) {
        // Migrate the legacy default channel key to the renamed default.
        const joined = [...new Set(s.userJoinedChannels.map(key => key === 'nym' ? 'nymchat' : key))];
        // Bulk-guarded to avoid O(n^2) DOM sweeps from per-add refreshes.
        const addJoined = () => joined.forEach(key => {
            nym.userJoinedChannels.add(key);
            if (!nym.channels.has(key)) {
                nym.addChannel(key, key);
            }
        });
        if (typeof nym._withBulkChannelAdd === 'function') nym._withBulkChannelAdd(addJoined);
        else addJoined();
        if (setGate) {
            const keep = new Set(joined);
            for (const key of [...nym.userJoinedChannels]) {
                if (keep.has(key) || key === 'nymchat') continue;
                const ch = nym.channels.get(key);
                const current = nym.currentGeohash === key || (!nym.currentGeohash && nym.currentChannel === key);
                if (ch && !current && typeof nym.removeChannel === 'function') nym.removeChannel(ch.channel, ch.geohash || '');
                nym.userJoinedChannels.delete(key);
            }
        }

        lsSave('nym_user_joined_channels', JSON.stringify(joined));
        lsSave('nym_user_channels', JSON.stringify(
            joined.map(key => ({
                key: key,
                channel: key,
                geohash: key
            }))
        ));
    }

    if (Array.isArray(s.hiddenChannels)) {
        nym.hiddenChannels = new Set(s.hiddenChannels);
        lsSave('nym_hidden_channels', JSON.stringify(s.hiddenChannels));
        if (typeof nym.applyHiddenChannels === 'function') {
            nym.applyHiddenChannels();
        }
        filtersSynced = true;
    }

    if (Array.isArray(s.blockedUsers)) {
        const usersBefore = new Set(nym.blockedUsers || []);
        nym.blockedUsers = new Set(s.blockedUsers);
        lsSave('nym_blocked', JSON.stringify(s.blockedUsers));
        for (const pk of nym.blockedUsers) {
            if (!usersBefore.has(pk) && typeof nym.hideMessagesFromBlockedUser === 'function') nym.hideMessagesFromBlockedUser(pk);
        }
        for (const pk of usersBefore) {
            if (!nym.blockedUsers.has(pk) && typeof nym.showMessagesFromUnblockedUser === 'function') nym.showMessagesFromUnblockedUser(pk);
        }
        filtersSynced = true;
    }

    if (Array.isArray(s.friends)) {
        nym.friends = new Set(s.friends);
        lsSave('nym_friends', JSON.stringify(s.friends));
        if (typeof nym.reapplyImageBlur === 'function') nym.reapplyImageBlur();
        if (typeof nym.updateFriendsList === 'function') nym.updateFriendsList();
        nym._userListSig = '';
        if (typeof nym.updateUserList === 'function') nym.updateUserList();
    }

    if (s.acceptPMs) {
        nym.settings.acceptPMs = s.acceptPMs;
        lsSave('nym_accept_pms', s.acceptPMs);
    }

    if (s.acceptCalls) {
        nym.settings.acceptCalls = s.acceptCalls;
        lsSave('nym_accept_calls', s.acceptCalls);
        const acceptCallsSel = document.getElementById('acceptCallsSelect');
        if (acceptCallsSel) acceptCallsSel.value = s.acceptCalls;
    }

    if (s.seenCalls && typeof nym._mergeSeenCalls === 'function') {
        nym._mergeSeenCalls(s.seenCalls);
    }

    if (Array.isArray(s.blockedKeywords)) {
        nym.blockedKeywords = new Set(s.blockedKeywords);
        lsSave('nym_blocked_keywords', JSON.stringify(s.blockedKeywords));
        if (typeof nym._hideRenderedKeywordMatches === 'function') nym._hideRenderedKeywordMatches();
        filtersSynced = true;
    }
    if ((filtersSynced || Array.isArray(s.friends)) && typeof nym._contentFiltersChanged === 'function') nym._contentFiltersChanged();

    if (s.blockedRelays && typeof s.blockedRelays === 'object' && typeof nym.applySyncedBlockedRelays === 'function') {
        nym.applySyncedBlockedRelays(s.blockedRelays);
    }

    if (typeof s.translateLanguage === 'string') {
        nym.settings.translateLanguage = s.translateLanguage;
        lsSave('nym_translate_language', s.translateLanguage);
        if (typeof nym.populateTranslateLanguageSelect === 'function') nym.populateTranslateLanguageSelect();
    }

    if (Array.isArray(s.translateFavoriteLanguages)) {
        nym._translateFavorites = s.translateFavoriteLanguages.slice();
        lsSave('nym_translate_favorites', JSON.stringify(nym._translateFavorites));
        if (typeof nym._renderTranslateDropdownList === 'function') nym._renderTranslateDropdownList();
    }

    if (typeof s.uiLanguage === 'string' && s.uiLanguage !== (nym.getUiLanguage ? nym.getUiLanguage() : '')) {
        if (typeof nym.applyUiLanguage === 'function') {
            nym.applyUiLanguage(s.uiLanguage).catch(() => { });
        } else {
            nym.settings.uiLanguage = s.uiLanguage;
            try { localStorage.setItem('nym_ui_language', s.uiLanguage); } catch (_) { }
        }
        if (typeof nym.populateUiLanguageSelect === 'function') nym.populateUiLanguageSelect();
    }


    const pickerFavs = () => JSON.stringify([
        typeof nym._getEmojiPackFavorites === 'function' ? nym._getEmojiPackFavorites() : null,
        typeof nym._getDefaultCategoryFavorites === 'function' ? nym._getDefaultCategoryFavorites() : null,
    ]);
    const pickerFavsBefore = pickerFavs();
    if (Array.isArray(s.emojiPackFavorites)) {
        nym._emojiPackFavorites = s.emojiPackFavorites.filter(k => typeof k === 'string');
        lsSave('nym_emoji_pack_favorites', JSON.stringify(nym._emojiPackFavorites));
        if (typeof nym._scheduleEmojiCoordFetch === 'function') nym._scheduleEmojiCoordFetch();
    }

    // Merge so an empty or stale remote list can't wipe local picks.
    if (Array.isArray(s.favoriteGifs) && (s.favoriteGifs.length || setGate)) {
        const remote = s.favoriteGifs
            .filter(g => g && typeof g.url === 'string')
            .map(g => ({ url: g.url, title: typeof g.title === 'string' ? g.title : '' }));
        const local = setGate ? [] : (typeof nym._getFavoriteGifs === 'function' ? nym._getFavoriteGifs() : (nym._favoriteGifs || []));
        const merged = [];
        const seen = new Set();
        for (const g of [...local, ...remote]) {
            if (seen.has(g.url)) continue;
            seen.add(g.url);
            merged.push(g);
        }
        nym._favoriteGifs = merged.slice(0, 100);
        lsSave('nym_favorite_gifs', JSON.stringify(nym._favoriteGifs));
    }

    // Replace with the remote set so an unfavorite propagates.
    if (Array.isArray(s.emojiCategoryFavorites)) {
        const allCats = nym.allEmojis ? new Set(Object.keys(nym.allEmojis)) : null;
        nym._defaultCategoryFavorites = s.emojiCategoryFavorites
            .filter(c => typeof c === 'string' && (!allCats || allCats.has(c)));
        lsSave('nym_emoji_category_favorites', JSON.stringify(nym._defaultCategoryFavorites));
    }
    if (pickerFavs() !== pickerFavsBefore) {
        nym._emojiPickerDirty = true;
        if (typeof nym._refreshEmojiFavoritesInPlace === 'function') nym._refreshEmojiFavoritesInPlace();
    }

    const olderRecents = !Array.isArray(s.recentEmojis) && Array.isArray(gateIn.recentEmojis);
    const remoteRecents = olderRecents ? gateIn.recentEmojis : s.recentEmojis;
    if (Array.isArray(remoteRecents) && remoteRecents.length > 0) {
        const own = nym.recentEmojis || [];
        nym.recentEmojis = nym.sanitizeRecentEmojis(olderRecents ? [...own, ...remoteRecents] : [...remoteRecents, ...own]);
        try { localStorage.setItem('nym_recent_emojis', JSON.stringify(nym.recentEmojis)); } catch (_) { }
    }

    if (Array.isArray(s.sidebarSectionOrder) && typeof nym._applySidebarSectionOrder === 'function') {
        nym._applySidebarSectionOrder(s.sidebarSectionOrder);
        lsSave('nym_sidebar_section_order', JSON.stringify(s.sidebarSectionOrder));
    }

    if (typeof s.cachePMs === 'boolean') {
        const wasOn = nym.settings.cachePMs !== false;
        nym.settings.cachePMs = s.cachePMs;
        lsSave('nym_cache_pms', String(s.cachePMs));
        if (wasOn && !s.cachePMs && typeof nym.clearPMCache === 'function') {
            nym.clearPMCache().catch(() => { });
        }
    }

    if (typeof s.syncMLSHistory === 'boolean') {
        nym.settings.syncMLSHistory = s.syncMLSHistory;
        lsSave('nym_sync_mls_history', String(s.syncMLSHistory));
    }

    if (typeof s.notificationsEnabled === 'boolean') {
        nym.notificationsEnabled = s.notificationsEnabled;
        lsSave('nym_notifications_enabled', String(s.notificationsEnabled));
        if (typeof nym._updateNotificationBadge === 'function') nym._updateNotificationBadge();
    }
    if (typeof s.groupNotifyMentionsOnly === 'boolean') {
        nym.groupNotifyMentionsOnly = s.groupNotifyMentionsOnly;
        lsSave('nym_group_notify_mentions_only', String(s.groupNotifyMentionsOnly));
    }
    if (typeof s.threadNotifyMentionsOnly === 'boolean') {
        nym.threadNotifyMentionsOnly = s.threadNotifyMentionsOnly;
        lsSave('nym_thread_notify_mentions_only', String(s.threadNotifyMentionsOnly));
    }
    if (typeof s.notifyFriendsOnly === 'boolean') {
        nym.notifyFriendsOnly = s.notifyFriendsOnly;
        lsSave('nym_notify_friends_only', String(s.notifyFriendsOnly));
        if (typeof nym._contentFiltersChanged === 'function') nym._contentFiltersChanged();
    }
    if (s.eventToasts && typeof s.eventToasts === 'object' && typeof nym.applyEventToastSettings === 'function') {
        nym.applyEventToastSettings(s.eventToasts);
    }

    // Take the later of local vs relay.
    if (typeof s.notificationLastReadTime === 'number' && s.notificationLastReadTime > nym.notificationLastReadTime) {
        nym.notificationLastReadTime = s.notificationLastReadTime;
        lsSave('nym_notification_last_read', String(s.notificationLastReadTime));
        nym._updateNotificationBadge();
    }

    if (Array.isArray(s.closedPMs)) {
        for (const pk of s.closedPMs) if (!nym._pmQuietReopenWins(pk, s.closedPMTimes)) nym.closedPMs.add(pk);
        lsSave('nym_closed_pms', JSON.stringify([...nym.closedPMs]));
    }
    if (s.closedPMTimes && typeof s.closedPMTimes === 'object') {
        if (!nym.closedPMTimes) nym.closedPMTimes = new Map();
        for (const [pk, v] of Object.entries(s.closedPMTimes)) {
            if (typeof v !== 'number' || v <= 0 || nym._pmQuietReopenWins(pk, s.closedPMTimes)) continue;
            const cur = nym.closedPMTimes.get(pk) || 0;
            if (v > cur) nym.closedPMTimes.set(pk, v);
        }
        try { localStorage.setItem('nym_closed_pm_times', JSON.stringify(Object.fromEntries(nym.closedPMTimes))); } catch { }
    }

    if (Array.isArray(s.leftGroups)) {
        for (const gid of s.leftGroups) nym.leftGroups.add(gid);
        nym._saveLeftGroups();
    }
    if (s.leftGroupTimes && typeof s.leftGroupTimes === 'object') {
        if (!nym.leftGroupTimes) nym.leftGroupTimes = new Map();
        for (const [gid, v] of Object.entries(s.leftGroupTimes)) {
            if (typeof v !== 'number' || v <= 0) continue;
            const cur = nym.leftGroupTimes.get(gid) || 0;
            if (v > cur) nym.leftGroupTimes.set(gid, v);
        }
        try { localStorage.setItem('nym_left_group_times', JSON.stringify(Object.fromEntries(nym.leftGroupTimes))); } catch { }
    }
    if (s.leftGroupRoles && typeof s.leftGroupRoles === 'object' && typeof nym._giMergeLeftRoles === 'function') {
        nym._giMergeLeftRoles(s.leftGroupRoles).catch(() => { });
    }

    // Keep the later timestamp per channel so badges don't resurface messages read elsewhere.
    if (s.channelLastRead && typeof s.channelLastRead === 'object' && typeof nym._applySyncedLastRead === 'function') {
        nym._applySyncedLastRead(s.channelLastRead);
    }

    const applyGroupData = (groupData) => {
        for (const [groupId, group] of Object.entries(groupData)) {
            // Same left-group guard as the additive path, to avoid a sidebar flash.
            if (nym.leftGroups && nym.leftGroups.has(groupId)) continue;
            if (!nym.groupConversations.has(groupId)) {
                nym.addGroupConversation(groupId, window.NymGroupTools.guardName(group.name) || '', group.members || [], group.lastMessageTime || Date.now(), { banner: group.banner, avatar: group.avatar, description: group.description, banned: group.banned, memberAtMap: (group.memberAt && typeof group.memberAt === 'object') ? group.memberAt : {} });
                const g = nym.groupConversations.get(groupId);
                if (g) {
                    if (group.createdBy) g.createdBy = group.createdBy;
                    if (group.memberRemovedAt && typeof group.memberRemovedAt === 'object') g.memberRemovedAt = { ...group.memberRemovedAt };
                    nym._gcAdoptClaims(g, group.memberClaimAt);
                    if (group.banner) g.banner = group.banner;
                    if (group.avatar) g.avatar = group.avatar;
                    if (group.description) g.description = group.description;
                    if (group.allowMemberInvites === false) g.allowMemberInvites = false;
                    if (group.inviteEnabled === true) g.inviteEnabled = true;
                    if (group.inviteEpoch) g.inviteEpoch = group.inviteEpoch;
                    if (group.shareHistory === true) g.shareHistory = true;
                    if (group.metaUpdatedAt) g.metaUpdatedAt = group.metaUpdatedAt;
                    if (group.metaUpdatedBy) g.metaUpdatedBy = group.metaUpdatedBy;
                    const syncedBy = nym._cleanGroupMetaBy(group.metaBy);
                    if (syncedBy) g.metaBy = syncedBy;
                    if (typeof nym._mergeSyncedMetaAdmins === 'function') nym._mergeSyncedMetaAdmins(g, group);
                    if (typeof nym._gnAdopt === 'function') nym._gnAdopt(g, group);
                    nym._gcGuardFields(g);
                }
            } else {
                const g = nym.groupConversations.get(groupId);
                if (g) {
                    const incomingMetaTs = group.metaUpdatedAt || 0;
                    if (incomingMetaTs > (g.metaUpdatedAt || 0)) {
                        if (group.name) g.name = group.name;
                        g.banner = group.banner || null;
                        g.avatar = group.avatar || null;
                        g.description = group.description || null;
                        if (group.allowMemberInvites !== undefined) g.allowMemberInvites = group.allowMemberInvites !== false;
                        g.inviteEnabled = group.inviteEnabled === true;
                        g.inviteEpoch = group.inviteEpoch || 0;
                        // Absence-safe: older clients' blobs have no shareHistory key.
                        if (group.shareHistory !== undefined) g.shareHistory = group.shareHistory === true;
                        g.metaUpdatedAt = incomingMetaTs;
                        if (group.metaUpdatedBy) g.metaUpdatedBy = group.metaUpdatedBy;
                        const syncedBy = nym._cleanGroupMetaBy(group.metaBy);
                        if (syncedBy) g.metaBy = syncedBy;
                        else delete g.metaBy;
                        nym.updateGroupConversationUI(groupId);
                    } else {
                        for (const f of nym._groupMetaFields()) {
                            if (g[f] || !group[f]) continue;
                            g[f] = group[f];
                            nym._adoptGroupMetaBy(g, f, nym._syncedGroupMetaBy(group, f));
                        }
                    }
                    if (typeof nym._mergeSyncedMetaAdmins === 'function') nym._mergeSyncedMetaAdmins(g, group);
                    if ((Array.isArray(group.members) && group.members.length) || group.memberRemovedAt) {
                        nym._gcMergeSynced(groupId, group);
                    }
                    if (Array.isArray(group.admins)) {
                        const cur = new Set(Array.isArray(g.admins) ? g.admins : []);
                        for (const pk of group.admins) cur.add(pk);
                        g.admins = [...cur];
                    }
                    if (!g.genesisOwner && group.genesisOwner) g.genesisOwner = group.genesisOwner;
                    if (!g.genesisNonce && group.genesisNonce) g.genesisNonce = group.genesisNonce;
                    nym._gcGuardFields(g);
                }
            }
        }
        nym._saveGroupConversations();
        nym.updateViewMoreButton('pmList');
    };

    if (s.groupConversations && typeof s.groupConversations === 'object') {
        try { applyGroupData(s.groupConversations); } catch (_) { }
    }

    if (s.botAnon && typeof s.botAnon === 'object') {
        try { nym.botAnonApplySynced(s.botAnon); } catch (_) { }
    }
    if (typeof s.botAnonEnabled === 'boolean') {
        try {
            nym._botAnonOn = s.botAnonEnabled;
            lsSave('nym_botanon_enabled', s.botAnonEnabled ? 'true' : 'false');
        } catch (_) { }
    }

    if (s.groupEphemeralKeys && typeof s.groupEphemeralKeys === 'object') {
        try {
            const beforePks = new Set(nym._getAllKnownEphemeralPubkeys());
            for (const [groupId, entry] of Object.entries(s.groupEphemeralKeys)) {
                nym._mergeEphemeralKeys(groupId, entry);
            }
            nym._saveEphemeralKeys();
            const afterPks = nym._getAllKnownEphemeralPubkeys();
            const newPks = afterPks.filter(pk => !beforePks.has(pk));
            if (newPks.length > 0 && nym.connected) {
                nym._refreshEphemeralSubscriptions();
                nym._recoverEphemeralHistory(newPks);
            }
        } catch (_) { }
    }

    if (s.groupMessageHistory && typeof s.groupMessageHistory === 'object') {
        try {
            const refreshedConvKeys = new Set();
            for (const [groupConvKey, backupMessages] of Object.entries(s.groupMessageHistory)) {
                if (!Array.isArray(backupMessages) || backupMessages.length === 0) continue;

                // Inflate stripped backup messages with the fields needed for display and filtering.
                const inflated = backupMessages.map(m => {
                    if (m.conversationKey && m.isPM) return m; // already full-fidelity
                    return Object.assign({
                        author: nym.resolveDisplayNym(m.pubkey, '') || 'nym',
                        timestamp: new Date((m.created_at || 0) * 1000),
                        isPM: true,
                        isGroup: true,
                        conversationKey: groupConvKey,
                        isHistorical: true,
                        _seq: ++nym._msgSeq
                    }, m);
                });

                const existing = nym.pmMessages.get(groupConvKey) || [];
                const existingIds = new Set(existing.map(m => m.id));

                const newMsgs = inflated.filter(m => m.id && !existingIds.has(m.id));

                if (newMsgs.length === 0) continue;

                const merged = [...existing, ...newMsgs];
                merged.sort((a, b) => nym._compareMessages(a, b));
                const capped = merged.length > nym.pmStorageLimit
                    ? merged.slice(-nym.pmStorageLimit)
                    : merged;

                nym.pmMessages.set(groupConvKey, capped);
                nym.channelDOMCache.delete(groupConvKey);
                refreshedConvKeys.add(groupConvKey);
            }

            if (refreshedConvKeys.size > 0 && nym.inPMMode && nym.currentGroup) {
                const activeKey = nym.getGroupConversationKey(nym.currentGroup);
                if (refreshedConvKeys.has(activeKey)) {
                    nym.loadPMMessages(activeKey);
                }
            }
        } catch (_) { }
    }

    // Remove left groups re-added by gift wraps that arrived before this sync completed.
    if (nym.leftGroups.size > 0) {
        let groupsChanged = false;
        for (const gid of nym.leftGroups) {
            if (nym.groupConversations.has(gid)) {
                nym.groupConversations.delete(gid);
                const groupConvKey = nym.getGroupConversationKey(gid);
                nym.pmMessages.delete(groupConvKey);
                nym.channelDOMCache.delete(groupConvKey);
                const pmList = document.getElementById('pmList');
                const item = pmList?.querySelector(`[data-group-id="${gid}"]`);
                if (item) item.remove();
                groupsChanged = true;
            }
        }
        if (groupsChanged) {
            nym._saveGroupConversations();
            nym.updateViewMoreButton('pmList');
        }
    }

    // Remove closed PMs re-added by gift wraps that arrived before this sync completed.
    if (nym.closedPMs.size > 0) {
        for (const pk of nym.closedPMs) {
            if (nym.pmConversations.has(pk)) {
                nym.pmConversations.delete(pk);
                const convKey = nym.getPMConversationKey(pk);
                nym.pmMessages.delete(convKey);
                const item = document.getElementById('pmList')?.querySelector(`.pm-item[data-pubkey="${pk}"]`);
                if (item) item.remove();
            }
        }
        nym.updateViewMoreButton('pmList');
    }
    if (typeof nym._cvDropGone === 'function') nym._cvDropGone();

    if (typeof nym._applyStampedPrefs === 'function') {
        try {
            if (nym._applyStampedPrefs(s)) setTimeout(() => nym._debouncedNostrSettingsSave(2000), 0);
        } catch (_) { }
    }
    if (gate) {
        for (const name of Object.keys(gate.take)) nym._prefStampSet(name, gate.take[name]);
        if (gate.skipped) {
            const kept = Object.keys(M.STAMPED).filter((name) => !(name in gate.take) && M.STAMPED[name].some((k) => k in gateIn));
            if (typeof nym._forgetPublishedPrefs === 'function') nym._forgetPublishedPrefs(kept);
            setTimeout(() => { if (!nym._settingsSaveTimer) nym._debouncedNostrSettingsSave(2000); }, 0);
        }
    }
    if (setGate && typeof nym._setStatesAdopt === 'function') {
        try { nym._setStatesAdopt(setGate.states, setGate.behind); } catch (_) { }
    }
    if (colGate && colGate.state) nym._colStateSave(colGate.state);
    if (colGate && colGate.behind) {
        if (typeof nym._forgetPublishedPrefs === 'function') nym._forgetPublishedPrefs(['columnsLayout']);
        setTimeout(() => { if (!nym._settingsSaveTimer) nym._debouncedNostrSettingsSave(2000, { wanted: true }); }, 0);
    }
    if (!gate && accepted && M && typeof nym._prefStampSet === 'function') {
        const now = Date.now();
        for (const name of Object.keys(M.STAMPED)) if (M.STAMPED[name].some((k) => k in s)) nym._prefStampSet(name, now);
    }

    nym._updateNotificationBadge();
    if (!nym._settingsSyncMessageShown) {
        nym._settingsSyncMessageShown = true;
    }
    } finally {
        nym._applyRemoteDepth = Math.max(0, (nym._applyRemoteDepth || 1) - 1);
        nym._applyingRemoteSettings = nym._applyRemoteDepth > 0;
        if (!nym._applyingRemoteSettings && typeof nym._flushHeldSettingsSave === 'function') nym._flushHeldSettingsSave();
    }
}

async function signOut() {
    if (nym && typeof nym.acctLogout === 'function' && await nym.acctLogout()) return;
    const who = nym && nym.pubkey ? identityLabel(nym.nym, nym.pubkey) : uiVars('this identity');
    const keys = nym && typeof nym._acctKeyLine === 'function'
        ? nym._acctKeyLine(nym._acctLiveMethod())
        : uiVars('Its key is stored only on this device: back up the nsec first or you lose this identity.');
    const pocket = nym && typeof nym._ecashLeaveLine === 'function' ? nym._ecashLeaveLine() : '';
    const ask = [uiVars('Sign out of {nym} and disconnect from Nymchat?', { nym: who }), keys, pocket, uiVars('You will return to the welcome screen.')].filter(Boolean).join('\n\n');
    if (!(await window.showAppConfirm(ask, { okLabel: uiVars('Sign out'), danger: true }))) return;
    if (nym && typeof nym._stopAllAnonPresence === 'function') nym._stopAllAnonPresence();
    if (nym && typeof nym._notifOwnerReset === 'function') await Promise.race([nym._notifOwnerReset(), new Promise((r) => setTimeout(r, 1000))]);
    localStorage.removeItem('nym_auto_ephemeral');
    localStorage.removeItem('nym_auto_ephemeral_nick');
    localStorage.removeItem('nym_auto_ephemeral_channel');
    localStorage.removeItem('nym_last_view');
    nymSecretRemove('nym_session_nsec');
    nymSecretRemove('nym_dev_nsec');
    localStorage.removeItem('nym_color_mode');
    localStorage.removeItem('nym_purchases_cache');
    localStorage.removeItem('nym_active_style');
    localStorage.removeItem('nym_active_flair');
    localStorage.removeItem('nym_nostr_login_method');
    localStorage.removeItem('nym_nostr_login_pubkey');
    nymSecretRemove('nym_nostr_login_nsec');
    localStorage.removeItem('nym_nostr_login_npub');
    localStorage.removeItem('nym_bio');
    localStorage.removeItem('nym_lightning_address_global');
    localStorage.removeItem('nym_avatar_url');
    localStorage.removeItem('nym_banner_url');
    nym.cmdQuit();
}

function markScrollers(doc, restMs) {
    const timers = new Map();
    doc.addEventListener('scroll', (e) => {
        const el = e.target;
        if (!el || el.nodeType !== 1 || el === doc.body || el === doc.documentElement) return;
        const t = timers.get(el);
        if (t) clearTimeout(t);
        if (!el.classList.contains('is-scrolling')) el.classList.add('is-scrolling');
        timers.set(el, setTimeout(() => {
            timers.delete(el);
            el.classList.remove('is-scrolling');
        }, restMs));
    }, { passive: true, capture: true });
}

// Native-app "Open Wallet" compatibility.
function installNativeWalletBridgeCompat(n) {
    if (!n || typeof n.openInWallet !== 'function') return;
    try {
        if (n._openInWalletOverridden) {
            // Bridge already wrapped it; restore the real launcher it saved.
            if (typeof n._originalOpenInWallet === 'function') {
                n.openInWallet = n._originalOpenInWallet;
            }
        } else {
            // Pre-empt the bridge so it calls through instead of re-wrapping.
            n._originalOpenInWallet = n.openInWallet.bind(n);
            n._openInWalletOverridden = true;
        }
    } catch (e) { /* non-fatal: fall back to native bridge behavior */ }
}

document.addEventListener('DOMContentLoaded', async () => {
    if (window.NymAccounts && window.NymAccounts.recovering) {
        document.getElementById('acctSwitchOverlay')?.classList.add('active');
        return;
    }
    // Construct now that all module scripts have attached their methods to NYM.prototype.
    nym = new NYM();
    window.nym = nym;
    installNativeWalletBridgeCompat(nym);
    if (typeof nym.acctSetup === 'function') nym.acctSetup();

    markScrollers(document, 900);

    // Unlock the key vault before any identity-restore code reads secrets.
    try { await nym.unlockVaultAtBoot(); } catch (e) { /* proceed; secrets read as absent */ }

    // Parse URL for channel routing before initialization.
    parseUrlChannel();
    updateSetupInviteBanner();

    await nym.initialize();
    if (typeof nym._coverArm === 'function') nym._coverArm();
    if (typeof nym.checkTor === 'function' && typeof nym._addedRelayActive === 'function' && nym._addedRelayActive().some((u) => NymRelayAdd.isOnion(u))) nym.checkTor();
    startRelayStatsSampling();

    if (nym.settings.groupChatPMOnlyMode) {
        const channelsSection = document.querySelector('#channelList')?.closest('.nav-section');
        if (channelsSection) channelsSection.style.display = 'none';
    }

    if (localStorage.getItem('nym_auto_ephemeral') === 'true') {
        const cb = document.getElementById('autoEphemeralCheckbox');
        if (cb) cb.checked = true;
    }

    async function preConnect() {
        // Pool mode: the pool handles all connections after login.
        if (nym.useRelayProxy) return;
        for (const relayUrl of nym.defaultRelays) {
            await nym.connectToRelay(relayUrl, 'relay');
            const r = nym.relayPool.get(relayUrl);
            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                nym.updateConnectionStatus('Ready');
                return;
            }
        }
    }

    preConnect();

    refreshExtensionLogin();
    for (const ms of [500, 1500, 4000]) setTimeout(refreshExtensionLogin, ms);
    window.addEventListener('focus', refreshExtensionLogin);

    document.getElementById('timestampToggle').addEventListener('change', (e) => {
        const timeFormatGroup = document.getElementById('timeFormatGroup');
        if (timeFormatGroup) {
            timeFormatGroup.style.display = e.target.checked ? 'block' : 'none';
        }
        const dateFormatGroup = document.getElementById('dateFormatGroup');
        if (dateFormatGroup) {
            dateFormatGroup.style.display = e.target.checked ? 'block' : 'none';
        }
    });

    setTimeout(() => {
        if (nym.settings.sortByProximity === true) {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    nym.userLocation = {
                        lat: position.coords.latitude,
                        lng: position.coords.longitude
                    };
                    nym.sortChannelsByActivity();
                },
                (error) => {
                    nym.settings.sortByProximity = false;
                    localStorage.setItem('nym_sort_proximity', 'false');
                }
            );
        }
    }, 1000);

    nym._setManagedInterval('connectionHealth', () => {
        if (document.hidden) return;
        if (nym.initialConnectionInProgress) return;
        if (nym.connected) {
            nym.updateConnectionStatus();
        }
        if (nym.connected || nym.relayPool.size > 0) {
            nym.checkConnectionHealth();
        }
    }, 1000);

    setTimeout(() => {
        checkSavedConnection();
    }, 100);

    nym._setManagedInterval('userListRefresh', () => {
        if (document.hidden) return;
        if (nym.connected) {
            nym.updateUserList();
        }
    }, 5000);

    nym._initialStatusVisibilityBroadcast = false;
    nym._setManagedInterval('initialStatusVisibility', () => {
        if (nym._initialStatusVisibilityBroadcast) return;
        if (!nym.connected || !nym.pubkey) return;
        nym._initialStatusVisibilityBroadcast = true;
        if (nym.settings.showStatus !== true && typeof nym.publishStatusVisibility === 'function') {
            nym.publishStatusVisibility();
        }
    }, 2000);

    nym._setManagedInterval('messageCleanup', () => {
        nym._trimClosedLists();

        if (nym.eventDeduplication.size > 10000) {
            const entriesToDelete = nym.eventDeduplication.size - 7500;
            let deleted = 0;
            for (const key of nym.eventDeduplication.keys()) {
                if (deleted >= entriesToDelete) break;
                nym.eventDeduplication.delete(key);
                deleted++;
            }
        }
    }, 60000);

    nym._setManagedInterval('blacklistExpiry', () => {
        if (nym.connected) {
            const expiredRelays = [];
            nym.blacklistedRelays.forEach(relayUrl => {
                if (nym.isBlacklistExpired(relayUrl)) {
                    expiredRelays.push(relayUrl);
                }
            });

            if (!nym.useRelayProxy) {
                expiredRelays.forEach(relayUrl => {
                    if (nym.defaultRelays.includes(relayUrl) && !nym.relayPool.has(relayUrl)) {
                        nym.connectToRelay(relayUrl, 'relay').then(() => {
                            const r = nym.relayPool.get(relayUrl);
                            if (r && r.ws && r.ws.readyState === WebSocket.OPEN) {
                                nym.subscribeToSingleRelay(relayUrl);
                                nym.updateConnectionStatus();
                            }
                        });
                    }
                });
            }
        }
    }, 60000);

    const messageInput = document.getElementById('messageInput');
    const messagesContainer = document.getElementById('messagesContainer');
    const messagesScroller = document.getElementById('messagesScroller');
    const scrollToBottomBtn = document.getElementById('scrollToBottomBtn');
    if (messagesScroller) nym._readerTrack(messagesScroller);
    if (messagesScroller && scrollToBottomBtn) {
        // rAF-coalesce layout reads to avoid forced reflows on every scroll tick.
        let _scrollRafPending = false;
        const processScroll = () => {
            _scrollRafPending = false;
            // Reverse-column container: scrollTop is 0 at the bottom, negative scrolling up.
            const distanceFromBottom = Math.abs(messagesScroller.scrollTop);
            const distanceFromTop = (messagesScroller.scrollHeight - messagesScroller.clientHeight) - distanceFromBottom;
            const threadOpen = !!(nym.activeThread && typeof nym._threadViewOccupies === 'function' && nym._threadViewOccupies(messagesContainer));
            if (threadOpen && typeof nym._threadOnScroll === 'function') nym._threadOnScroll(messagesContainer);
            const threadAway = threadOpen && typeof nym._threadWinDetached === 'function' && nym._threadWinDetached(messagesContainer);

            if (distanceFromTop <= 5 && !threadOpen) {
                if (nym.inPMMode) {
                    const convKey = nym.currentGroup
                        ? nym.getGroupConversationKey(nym.currentGroup)
                        : (nym.currentPM ? nym.getPMConversationKey(nym.currentPM) : null);
                    if (convKey && !nym._pmLoadingOlder) {
                        const startIdx = nym.pmRenderedStart.get(convKey);
                        if (startIdx !== undefined && startIdx > 0) {
                            nym._pmLoadingOlder = true;
                            requestAnimationFrame(() => {
                                nym.loadOlderPMMessages(convKey);
                                nym._pmLoadingOlder = false;
                            });
                        } else if ((startIdx === 0 || startIdx === undefined)
                            && typeof nym.pmLazyLoadOlderForConversation === 'function'
                            && !nym._pmD1NoMore && !nym._pmD1Loading) {
                            nym._pmLoadingOlder = true;
                            nym.pmLazyLoadOlderForConversation(convKey)
                                .catch(() => { })
                                .finally(() => { nym._pmLoadingOlder = false; });
                        }
                    }
                } else if (messagesContainer && !nym._channelLoadingOlder) {
                    const storageKey = nym.currentGeohash ? `#${nym.currentGeohash}` : nym.currentChannel;
                    const startIdx = typeof nym._chWinStart === 'function' ? nym._chWinStart(storageKey) : nym.channelRenderedStart.get(storageKey);
                    if (startIdx !== undefined && startIdx > 0) {
                        nym._channelLoadingOlder = true;
                        requestAnimationFrame(() => {
                            nym.loadOlderChannelMessages(storageKey);
                            nym._channelLoadingOlder = false;
                        });
                    }
                }
            }

            const windowKey = !threadOpen && !nym.inPMMode && !nym._cvActive ? (nym.currentGeohash ? `#${nym.currentGeohash}` : nym.currentChannel) : null;
            const detached = !!(windowKey && typeof nym._chWinDetached === 'function' && nym._chWinDetached(windowKey));
            if (detached && distanceFromBottom < messagesScroller.clientHeight && !nym._channelLoadingNewer) {
                nym._channelLoadingNewer = true;
                requestAnimationFrame(() => {
                    nym.loadNewerChannelMessages(windowKey);
                    nym._channelLoadingNewer = false;
                });
            }

            const wasScrolledUp = nym.userScrolledUp;
            nym.userScrolledUp = detached || threadAway || distanceFromBottom > 150 || nym._readerJumping(messagesScroller);
            if (wasScrolledUp && !nym.userScrolledUp) {
                if (!nym.inPMMode && typeof nym.markVisibleChannelMessagesRead === 'function') {
                    nym.markVisibleChannelMessagesRead();
                } else if (nym.currentGroup && typeof nym._markVisibleGroupMessagesRead === 'function') {
                    nym._markVisibleGroupMessagesRead();
                }
            }

            if (distanceFromBottom < 50 && !detached && !threadOpen) {
                if (nym.inPMMode) {
                    const collapseKey = nym.currentGroup
                        ? nym.getGroupConversationKey(nym.currentGroup)
                        : (nym.currentPM ? nym.getPMConversationKey(nym.currentPM) : null);
                    if (collapseKey) {
                        clearTimeout(nym._pmCollapseTimer);
                        nym._pmCollapseTimer = setTimeout(() => {
                            if (Math.abs(messagesScroller.scrollTop) < 50) nym.collapsePMToLatest(collapseKey);
                        }, 600);
                    }
                } else {
                    const storageKey = nym.currentGeohash ? `#${nym.currentGeohash}` : nym.currentChannel;
                    if (storageKey) {
                        clearTimeout(nym._channelCollapseTimer);
                        nym._channelCollapseTimer = setTimeout(() => {
                            if (Math.abs(messagesScroller.scrollTop) < 50 && !(typeof nym._chWinDetached === 'function' && nym._chWinDetached(storageKey))) nym.collapseChannelToLatest(storageKey);
                        }, 600);
                    }
                }
            }

            scrollToBottomBtn.classList.toggle('visible', detached || threadAway || window.NymChatNav.bottomShown(distanceFromBottom, scrollToBottomBtn.classList.contains('visible')));
        };
        messagesScroller.addEventListener('scroll', () => {
            if (_scrollRafPending) return;
            _scrollRafPending = true;
            requestAnimationFrame(processScroll);
        }, { passive: true });
    }

    if (messageInput && messagesScroller) {
        messageInput.addEventListener('focus', function () {
            if (window.innerWidth > 768) return;
            if (document.body.classList.contains('columns-mode')) {
                setTimeout(() => nym._cvScrollFocusedToBottom(), 300);
            } else if (!nym.userScrolledUp) {
                setTimeout(() => nym._scheduleScrollToBottom(), 300);
            }
        });
    }
});

// Clamps a stored PoW-filter difficulty onto the offered options.
function normalizePowDifficulty(raw) {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n) || n <= 0) return 0;   // Disabled
    if (n <= 16) return 16;                        // 8 / 12 -> the real floor
    if (n <= 20) return 20;
    return 24;
}

function normalizeFilterPacks(raw) {
    let list = raw;
    if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch (_) { list = []; }
    }
    if (!Array.isArray(list)) return [];
    const known = ['profanity', 'scams', 'crypto', 'politics'];
    return list.filter((id) => known.includes(id));
}

function normalizeAppVerifiedFilter(raw) {
    return (raw === 'on' || raw === 'verified' || raw === 'any') ? 'on' : 'off';
}

function updateSetupInviteBanner() {
    const banner = document.getElementById('setupInviteBanner');
    if (!banner) return;
    let token = window.pendingGroupInvite;
    if (!token) { try { token = localStorage.getItem('nym_pending_group_invite'); } catch (e) { } }
    const payload = token && window.nym && typeof nym.parseGroupInviteInput === 'function'
        ? nym.parseGroupInviteInput(token) : null;
    if (payload) {
        const rawName = (nym.sanitizeGroupName && nym.sanitizeGroupName(payload.n || '')) || 'a group';
        const name = nym.escapeHtml ? nym.escapeHtml(rawName) : rawName;
        const groupSvg = `<svg class="inline-group-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
        banner.innerHTML = `${groupSvg}You've been invited to join "${name}". Pick a nym or log in below to continue.`;
        banner.classList.remove('nm-hidden');
    } else {
        banner.classList.add('nm-hidden');
    }
}
window.updateSetupInviteBanner = updateSetupInviteBanner;

function updateSetupDeletedNotice() {
    const el = document.getElementById('setupDeletedNotice');
    if (!el) return;
    let raw = null;
    try { raw = localStorage.getItem('nymnotice:deleted'); } catch (e) { raw = null; }
    if (!raw || !window.nym || typeof nym._deletedNoticeHtml !== 'function') {
        el.classList.add('nm-hidden');
        return;
    }
    try { localStorage.removeItem('nymnotice:deleted'); } catch (e) { }
    el.innerHTML = nym._deletedNoticeHtml(raw);
    el.classList.remove('nm-hidden');
}

// Invite links opened while loaded only change the hash, so route them live here too.
window.addEventListener('hashchange', () => {
    const call = window.location.hash.match(/^#call=([A-Za-z0-9_-]+)/);
    if (call) {
        window.pendingCallLink = call[1];
        if (window.nym && nym.pubkey && typeof nym.handleCallLinkFromUrl === 'function') routeToUrlChannel();
        return;
    }
    if (/^#p=/.test(window.location.hash)) {
        window.pendingProfileLink = window.location.hash.slice(1);
        if (window.nym && nym.pubkey) routeToUrlChannel();
        return;
    }
    const m = window.location.hash.match(/^#gjoin=([A-Za-z0-9_-]+)/);
    if (!m) return;
    window.pendingGroupInvite = m[1];
    try { localStorage.setItem('nym_pending_group_invite', m[1]); } catch (e) { }
    if (window.nym && nym.pubkey && typeof nym._canSendGiftWraps === 'function' && nym._canSendGiftWraps()) {
        routeToUrlChannel();
    } else {
        updateSetupInviteBanner();
    }
});

function parseUrlChannel() {
    const hash = window.location.hash;
    if (hash && hash.length > 1) {
        // Group invite tokens are case-sensitive base64url; never lowercase.
        const callMatch = hash.match(/^#call=([A-Za-z0-9_-]+)/);
        if (callMatch) {
            window.pendingCallLink = callMatch[1];
            return;
        }
        const inviteMatch = hash.match(/^#gjoin=([A-Za-z0-9_-]+)/);
        if (inviteMatch) {
            window.pendingGroupInvite = inviteMatch[1];
            // Persist so a new user still resumes the join after setup or reload.
            try { localStorage.setItem('nym_pending_group_invite', inviteMatch[1]); } catch (e) { }
            return;
        }
        if (/^#p=/.test(hash)) {
            window.pendingProfileLink = hash.slice(1);
            return;
        }
        const channelFromUrl = hash.substring(1).toLowerCase();

        window.pendingChannel = channelFromUrl;
    }
}

function bootViewMark() {
    let saved = null;
    let lastView = null;
    try { saved = JSON.parse(localStorage.getItem('nym_auto_ephemeral_channel') || 'null'); } catch (_) { }
    try { lastView = localStorage.getItem('nym_last_view'); } catch (_) { }
    return { nav: nym._navSeq || 0, taps: nym._notifTapSeq || 0, saved, lastView };
}

function bootViewMoved(mark) {
    if ((nym._notifTapSeq || 0) !== mark.taps) return true;
    const nav = nym._navSeq || 0;
    return nav !== mark.nav && nav !== nym._landingNavSeq;
}

function restoreBootView(mark) {
    if (bootViewMoved(mark)) return;
    const restoredView = !window.pendingChannel && typeof nym._restoreLastView === 'function' && nym._restoreLastView(mark.lastView);
    if (!restoredView && nym.settings.groupChatPMOnlyMode) {
        setTimeout(() => { if (!nym._notifTapSeq && !bootViewMoved(mark)) nym.navigateToLatestPMOrGroup(); }, 500);
        return;
    }
    const saved = mark.saved;
    if (restoredView || !saved || !saved.channel || saved.channel === nym.currentChannel) return;
    if (saved.geohash) nym.addChannel(saved.channel, saved.geohash);
    nym.switchChannel(saved.channel, saved.geohash || '');
}

async function routeToUrlChannel() {
    if (window.pendingCallLink) {
        const callToken = window.pendingCallLink;
        delete window.pendingCallLink;
        history.replaceState(null, null, window.location.pathname);
        try { await nym.handleCallLinkFromUrl(callToken); } catch (e) { console.warn('[CallLink]', e); }
        return;
    }
    if (window.pendingProfileLink) {
        const frag = window.pendingProfileLink;
        delete window.pendingProfileLink;
        history.replaceState(null, null, window.location.pathname);
        if (typeof nym.shareInbound === 'function') nym.shareInbound('https://web.nymchat.app/#' + frag, 'deepLink');
        return;
    }
    let pendingInvite = window.pendingGroupInvite;
    if (!pendingInvite) {
        try { pendingInvite = localStorage.getItem('nym_pending_group_invite'); } catch (e) { }
    }
    if (pendingInvite) {
        delete window.pendingGroupInvite;
        history.replaceState(null, null, window.location.pathname);
        try { await nym.handleGroupInviteFromUrl(pendingInvite); } catch (e) { console.warn('[GroupInvite]', e); }
        return;
    }
    if (window.pendingChannel) {
        window.urlChannelRouted = true;
        const channelInput = window.pendingChannel;
        delete window.pendingChannel;

        // Strip legacy g: prefix from old shared URLs.
        let channelName = channelInput;
        if (channelInput.startsWith('g:')) {
            channelName = channelInput.substring(2);
        }
        const parsedLink = window.NymShareLinks ? window.NymShareLinks.parseShareInput('https://web.nymchat.app/#' + channelInput, { fromAddress: true }) : null;
        const namedChannel = parsedLink && parsedLink.kind === 'channel' && !parsedLink.geohash ? parsedLink.channel : '';
        if (parsedLink && parsedLink.kind === 'channel' && parsedLink.geohash) channelName = parsedLink.channel;
        channelName = nym.sanitizeChannelName(channelName);
        if (namedChannel) {
            await nym.handleChannelLink(namedChannel);
        } else if (nym.isValidGeohash(channelName)) {
            nym.addChannel(channelName, channelName);
            nym.switchChannel(channelName, channelName);
            nym.userJoinedChannels.add(channelName);
            nym.saveUserChannels();
            nym.displaySystemMessage(nym.uiText(`Joined geohash channel #{channelName} from URL`, { channelName }));
        } else {
            nym.displaySystemMessage(nym.uiText(`Invalid geohash channel: {channelName}`, { channelName }));
        }

        history.replaceState(null, null, window.location.pathname);
    }
}

function openRelayStats() {
    const modal = document.getElementById('relayStatsModal');
    if (!modal) return;
    const search = rsEnsureRelaySearch();
    nym._relaySearchQuery = '';
    if (search) search.value = '';
    _rsExpandedRelay = null;
    rsResetAddRelay();
    syncLowDataToggleFromState();
    modal.classList.add('active');
    startRelayStatsLoop();
}

function syncLowDataToggleFromState() {
    const toggle = document.getElementById('rsLowDataToggle');
    if (!toggle || typeof nym === 'undefined') return;
    toggle.checked = !!(nym.settings && nym.settings.lowDataMode);
    const state = toggle.checked ? 'true' : 'false';
    if (toggle.getAttribute('aria-checked') !== state) toggle.setAttribute('aria-checked', state);
}

function toggleLowDataModeFromStats(e) {
    if (typeof nym === 'undefined') return;
    const enabled = !!(e && e.target && e.target.checked);
    if (e && e.target && e.target.setAttribute) e.target.setAttribute('aria-checked', enabled ? 'true' : 'false');
    const wasEnabled = !!(nym.settings && nym.settings.lowDataMode);
    if (enabled === wasEnabled) return;

    nym.settings.lowDataMode = enabled;
    localStorage.setItem('nym_low_data_mode', String(enabled));

    const settingsToggle = document.getElementById('lowDataModeToggle');
    if (settingsToggle) settingsToggle.checked = enabled;

    nym.applyLowDataMode(enabled);
    nym.notePrefChanged('lowDataMode');
    nym.displaySystemMessage(enabled ? 'Low Data Mode enabled' : 'Low Data Mode disabled');
}

window.toggleLowDataModeFromStats = toggleLowDataModeFromStats;

async function toggleRelayTransportFromStats(which) {
    if (typeof nym === 'undefined' || typeof nym.requestRelayTransportToggle !== 'function') return;
    const pending = nym.requestRelayTransportToggle(typeof which === 'string' ? which : undefined);
    renderRelayTransportButton();
    try { await pending; } catch (_) { }
    renderRelayStats();
}

window.toggleRelayTransportFromStats = toggleRelayTransportFromStats;
window.useDirectRelaysFromStats = () => toggleRelayTransportFromStats('direct');

function renderRelayTransportButton() {
    const btn = document.getElementById('rsTransportBtn');
    if (!btn || typeof nym === 'undefined') return;
    const action = typeof nym.relayTransportAction === 'function' ? nym.relayTransportAction() : null;
    if (!action) {
        btn.hidden = true;
        return;
    }
    const ui = (s) => (typeof nym.uiText === 'function' ? nym.uiText(s) : s);
    let label;
    let tip;
    if (action === 'direct') {
        label = ui('Use direct');
        tip = ui('Disconnect from the proxy and connect to relays directly');
    } else if (action === 'proxy') {
        label = ui('Use proxy');
        tip = ui('Reconnect through the relay pool proxy');
    } else {
        label = ui('Use proxy');
        tip = ui('Try reconnecting to the proxy now');
    }
    btn.hidden = false;
    if (btn.textContent !== label) btn.textContent = label;
    if (btn.title !== tip) btn.title = tip;
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
    btn.dataset.transport = action;
    const switching = !!nym._relayTransportSwitching;
    btn.disabled = switching;
    const actions = typeof nym.relayTransportActions === 'function' ? nym.relayTransportActions() : [action];
    const directBtn = document.getElementById('rsTransportDirectBtn');
    if (directBtn) {
        const show = action === 'retry' && actions.includes('direct');
        directBtn.hidden = !show;
        if (show) {
            const dLabel = ui('Use direct');
            const dTip = ui('Stay on direct connections');
            if (directBtn.textContent !== dLabel) directBtn.textContent = dLabel;
            if (directBtn.title !== dTip) directBtn.title = dTip;
            if (directBtn.getAttribute('aria-label') !== dLabel) directBtn.setAttribute('aria-label', dLabel);
            directBtn.disabled = switching;
        }
    }
    const noteEl = document.getElementById('rsTransportNote');
    if (noteEl) {
        const note = typeof nym.relayTransportNote === 'function' ? nym.relayTransportNote() : '';
        let text = '';
        if (note === 'switching') text = ui('Switching...');
        else if (note === 'proxyUnreachable') text = ui("Couldn't reach the proxy. Staying on direct connections; the app keeps retrying.");
        else if (note === 'offline') text = ui('No network right now. Try again when you are back online.');
        else if (note === 'failed') text = ui("Couldn't switch. Try again.");
        noteEl.hidden = !text;
        noteEl.dataset.note = note;
        if (noteEl.textContent !== text) noteEl.textContent = text;
    }
}

function closeRelayStatsModal() {
    stopRelayStatsLoop();
    closeModal('relayStatsModal');
}

(function () {
    const observer = new MutationObserver(() => {
        const modal = document.getElementById('relayStatsModal');
        if (!modal) return;
        observer.disconnect();

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeRelayStatsModal();
        });

        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) {
            closeBtn.onclick = (e) => { e.stopPropagation(); closeRelayStatsModal(); };
        }

        const mo = new MutationObserver(() => {
            if (!modal.classList.contains('active')) stopRelayStatsLoop();
        });
        mo.observe(modal, { attributes: true, attributeFilter: ['class'] });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const modal = document.getElementById('relayStatsModal');
    if (modal) {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeRelayStatsModal();
        });
        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) {
            closeBtn.onclick = (e) => { e.stopPropagation(); closeRelayStatsModal(); };
        }
        const mo = new MutationObserver(() => {
            if (!modal.classList.contains('active')) stopRelayStatsLoop();
        });
        mo.observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
})();

let _rsSampleInterval = null;
let _rsRenderInterval = null;

function noteOnline(s) {
    if (!nym._anyRelayOpen()) s.onlineSince = 0;
    else if (!s.onlineSince) s.onlineSince = Date.now();
}

function startRelayStatsSampling() {
    if (_rsSampleInterval) return;
    _rsSampleInterval = setInterval(() => {
        if (typeof nym === 'undefined') return;
        const s = nym.relayStats;
        noteOnline(s);
        if (document.hidden) return;
        s.throughputHistory.push(s.eventsThisSecond);
        if (s.throughputHistory.length > 60) s.throughputHistory.shift();
        s.eventsThisSecond = 0;
    }, 1000);
}

function startRelayStatsLoop() {
    startRelayStatsSampling();
    if (_rsRenderInterval) clearInterval(_rsRenderInterval);
    _rsRenderInterval = setInterval(renderRelayStats, 1000);
    renderRelayStats();
}

function stopRelayStatsLoop() {
    if (_rsRenderInterval) { clearInterval(_rsRenderInterval); _rsRenderInterval = null; }
}

function formatBytes(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
}

function formatUptime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + (m % 60) + 'm';
    return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

function renderRelayStats() {
    if (typeof nym === 'undefined') return;
    // Skip per-second DOM reads and redraws while the tab is hidden.
    if (document.hidden) return;
    syncLowDataToggleFromState();
    const s = nym.relayStats;
    const pool = nym.relayPool;
    const writeOnly = nym.writeOnlyRelays || new Set();

    let connected = 0;
    if (nym.useRelayProxy && nym._isAnyPoolOpen()) {
        connected = nym.poolConnectedRelays.filter(u => !writeOnly.has(u)).length;
    } else {
        pool.forEach((relay, url) => {
            if (writeOnly.has(url)) return;
            if (relay.ws && relay.ws.readyState === WebSocket.OPEN) connected++;
        });
    }

    let latSum = 0, latCount = 0;
    s.latencyPerRelay.forEach((ms, url) => {
        if (writeOnly.has(url)) return;
        if (nym.useRelayProxy || pool.has(url)) { latSum += ms; latCount++; }
    });
    const avgLat = latCount > 0 ? Math.round(latSum / latCount) : null;

    const modeEl = document.getElementById('rsConnectionModeValue');
    const modeHint = document.getElementById('rsConnectionModeHint');
    const proxyMode = !!(nym.useRelayProxy && nym._isAnyPoolOpen());
    if (modeEl) {
        let modeText;
        let hint;
        const ui = (t) => (typeof nym.uiText === 'function' ? nym.uiText(t) : t);
        const offline = navigator.onLine === false && !nym._anyRelayOpen()
            && typeof nym._connNoticeArmed === 'function' && nym._connNoticeArmed();
        if (offline) {
            modeText = 'Offline';
            hint = ui('No internet. Relays reconnect on their own when the network is back.')
                + (nym._mesh && nym._mesh.running ? ' ' + ui('Nearby chats keep working over the Bluetooth mesh.') : '');
        } else if (proxyMode) {
            modeText = 'Proxy';
            hint = 'Relay pool proxy: one multiplexed connection, relays only see the proxy, spam filtering applies.';
        } else if (nym._userDirectMode) {
            modeText = 'Direct';
            hint = typeof nym.uiText === 'function'
                ? nym.uiText("Direct relay connections, chosen by you: relays and media hosts see your IP address and the proxy's spam filtering doesn't apply.")
                : "Direct relay connections, chosen by you: relays and media hosts see your IP address and the proxy's spam filtering doesn't apply.";
        } else if (connected > 0 || !nym.useRelayProxy) {
            modeText = 'Direct';
            hint = nym._poolFallbackActive
                ? 'Direct relay connections: the proxy was unreachable, so the app talks to relays itself and will switch back when it recovers.'
                : 'Direct relay connections: the app talks to each relay itself.';
        } else {
            modeText = 'Connecting...';
            hint = '';
        }
        if (modeEl.textContent !== modeText) modeEl.textContent = modeText;
        if (modeHint && modeHint.textContent !== hint) modeHint.textContent = hint;
    }
    renderRelayTransportButton();

    const elConn = document.getElementById('rsConnected');
    const elLat = document.getElementById('rsLatency');
    const elEvt = document.getElementById('rsEventsTotal');
    const elData = document.getElementById('rsDataTransfer');
    const elDataOut = document.getElementById('rsDataOut');

    if (elConn) elConn.textContent = connected;
    noteOnline(s);
    const elUp = document.getElementById('rsUptime');
    if (elUp) elUp.textContent = s.onlineSince ? formatUptime(Date.now() - s.onlineSince) : '--';
    if (elLat) elLat.textContent = avgLat !== null ? avgLat + 'ms' : '--';
    if (elEvt) elEvt.textContent = s.totalEvents > 9999 ? (s.totalEvents / 1000).toFixed(1) + 'k' : s.totalEvents;
    if (elData) elData.textContent = formatBytes(s.bytesReceived);
    if (elDataOut) elDataOut.textContent = formatBytes(s.bytesSent || 0);

    drawThroughputGraph(s.throughputHistory);

    // Shard fan-in summary: worker count and relays connected to each.
    const listEl = document.getElementById('rsRelayList');
    if (listEl && listEl.parentNode) {
        let shardLine = document.getElementById('rsShardLine');
        if (!shardLine) {
            shardLine = document.createElement('div');
            shardLine.id = 'rsShardLine';
            shardLine.className = 'rs-shard-line';
            const searchWrap = document.getElementById('rsRelaySearchWrap');
            const anchor = searchWrap && searchWrap.parentNode === listEl.parentNode ? searchWrap : listEl;
            listEl.parentNode.insertBefore(shardLine, anchor);
        }
        const si = Array.isArray(s.shardInfo) ? s.shardInfo : [];
        if (si.length) {
            const totalConn = si.reduce((a, sh) => a + (sh[2] || 0), 0);
            shardLine.style.display = '';
            shardLine.textContent = `${si.length} shard(s) · ${totalConn} relays connected · ` +
                si.map(sh => `${sh[2]}/${sh[3]}${sh[1] && sh[1] !== 'connected' ? '(' + sh[1] + ')' : ''}`).join('  ');
        } else {
            shardLine.style.display = 'none';
        }
    }

    renderRelayList(pool, s);
}

function drawThroughputGraph(history) {
    const canvas = document.getElementById('rsThroughputCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    // Cap the canvas at 1x to keep fill rate cheap, especially on mobile.
    const rect = canvas.getBoundingClientRect();
    const dpr = 1;
    const w = rect.width;
    const h = rect.height;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.scale(dpr, dpr);
    }

    ctx.clearRect(0, 0, w, h);

    const data = history.length > 0 ? history : [0];
    const maxVal = Math.max(1, ...data);
    const points = 60;
    const stepX = w / (points - 1);

    const primaryColor = nym.themeToken('--primary', '#00ff00');

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, hexToRgba(primaryColor, 0.25));
    grad.addColorStop(1, hexToRgba(primaryColor, 0.02));

    ctx.beginPath();
    const startIdx = Math.max(0, points - data.length);
    ctx.moveTo(startIdx * stepX, h);
    for (let i = 0; i < data.length; i++) {
        const x = (startIdx + i) * stepX;
        const y = h - (data[i] / maxVal) * (h - 4) - 2;
        if (i === 0) ctx.lineTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.lineTo((startIdx + data.length - 1) * stepX, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
        const x = (startIdx + i) * stepX;
        const y = h - (data[i] / maxVal) * (h - 4) - 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.fillStyle = nym.themeToken('--text-dim', '#8a8a9a');
    ctx.font = '9px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(maxVal + '/s', w - 2, 10);
    ctx.fillText('0', w - 2, h - 2);
}

function hexToRgba(hex, alpha) {
    if (hex.startsWith('rgb')) {
        const match = hex.match(/[\d.]+/g);
        if (match && match.length >= 3) {
            return `rgba(${match[0]}, ${match[1]}, ${match[2]}, ${alpha})`;
        }
    }
    hex = hex.replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

let _rsExpandedRelay = null;

function rsRenderRelayDetail(row, url, stats) {
    let detail = row.querySelector('.relay-stats-detail');
    if (_rsExpandedRelay !== url) { if (detail) detail.remove(); return; }
    if (!detail) {
        detail = document.createElement('div');
        detail.className = 'relay-stats-detail';
        row.appendChild(detail);
    }
    if (url === '__api__') {
        const perAction = stats.apiActionStats;
        if (!perAction || perAction.size === 0) {
            detail.innerHTML = '<div class="rs-kind-row nm-app-5">No app data recorded yet.</div>';
            return;
        }
        const labels = {
            'channel-get': 'Channel history', 'channel-activity': 'Channel activity',
            'channel-active': 'Active channels', 'channel-delete': 'Channel cleanup',
            'pm-get': 'Private messages', 'pm-get:inbox': 'Group messages', 'pm-put': 'Message backup',
            'pm-cover': 'Decoy traffic', 'pm-deposit': 'Message delivery', 'pm-delete': 'Message cleanup', 'pm-forget': 'Message cleanup', 'pm-keep': 'Message backup',
            'profile-get': 'Profiles', 'profile-set': 'Profile updates',
            'emoji-get': 'Emoji', 'settings-get': 'Settings', 'settings-set': 'Settings sync',
            'settings-delete': 'Settings cleanup', 'settings-fs-get': 'Settings sync', 'settings-fs-set': 'Settings sync',
            'shop-status': 'Shop status', 'filter-get': 'Filters', 'call-ice': 'Call relays',
            'auth': 'Sign-in', 'other': 'Other'
        };
        const uiLabel = (s) => (typeof nym.uiText === 'function' ? nym.uiText(s) : s);
        // Fall back to a title-cased name so no raw hyphenated action ever shows.
        const labelFor = (a) => uiLabel(labels[a] || String(a).replace(/[-_:]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()));
        const rows = [...perAction.entries()]
            .map(([action, s]) => ({ label: labelFor(action), count: s.count, bytes: (s.bytesSent || 0) + (s.bytesReceived || 0) }))
            .sort((a, b) => b.bytes - a.bytes);
        detail.innerHTML = rows.map(r =>
            `<div class="rs-kind-row"><span>${nym.escapeHtml(r.label)}</span><span>${r.count}×</span><span>${formatBytes(r.bytes)}</span></div>`
        ).join('');
        return;
    }
    let kindsEl = detail.querySelector('.rs-kind-rows');
    if (!kindsEl) {
        detail.textContent = '';
        kindsEl = document.createElement('div');
        kindsEl.className = 'rs-kind-rows';
        detail.appendChild(kindsEl);
    }
    const perKind = stats.kindStatsPerRelay && stats.kindStatsPerRelay.get(url);
    if (!perKind || perKind.size === 0) {
        kindsEl.innerHTML = '<div class="rs-kind-row nm-app-5">No events recorded from this relay yet.</div>';
    } else {
        const rows = [...perKind.entries()]
            .map(([kind, s]) => ({ kind, count: s.count, bytes: s.bytes }))
            .sort((a, b) => b.bytes - a.bytes);
        kindsEl.innerHTML = rows.map(r =>
            `<div class="rs-kind-row"><span>kind ${r.kind}</span><span>${r.count} evt</span><span>${formatBytes(r.bytes)}</span></div>`
        ).join('');
    }
    rsRenderRelayActions(detail, url);
}

function rsText(s) {
    return (typeof nym !== 'undefined' && typeof nym.uiText === 'function') ? nym.uiText(s) : s;
}

function rsRenderRelayActions(detail, url) {
    if (typeof nym === 'undefined' || typeof nym.relayBlockGuard !== 'function') return;
    const why = nym.relayBlockGuard(url);
    const sig = why;
    let el = detail.querySelector('.rs-relay-actions');
    if (el && el.dataset.sig === sig) return;
    if (!el) {
        el = document.createElement('div');
        el.className = 'rs-relay-actions';
        el.addEventListener('click', (e) => e.stopPropagation());
        detail.appendChild(el);
    }
    el.dataset.sig = sig;
    el.textContent = '';
    if (why === 'required') {
        const tag = document.createElement('span');
        tag.className = 'rs-relay-required';
        tag.textContent = rsText('Required');
        const note = document.createElement('span');
        note.className = 'rs-relay-note';
        note.textContent = rsText("The app relay carries Nymchat's own channels and can't be blocked.");
        el.append(tag, note);
        return;
    }
    if (why === 'invalid' || why === 'already') return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rs-relay-block-btn';
    btn.textContent = rsText('Block');
    if (why === 'last-default') {
        btn.disabled = true;
        const note = document.createElement('span');
        note.className = 'rs-relay-note';
        note.textContent = rsText('Keep at least one default relay unblocked: direct connections read from these.');
        el.append(btn, note);
        return;
    }
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        rsConfirmBlockRelay(url);
    });
    el.appendChild(btn);
}

async function rsConfirmBlockRelay(url) {
    if (typeof nym === 'undefined' || typeof nym.blockRelay !== 'function') return;
    const why = nym.relayBlockGuard(url);
    if (why !== 'ok' && why !== 'signer') return;
    const shown = NymRelayBlock.shown(url);
    const parts = [];
    if (why === 'signer') {
        parts.push(rsText('{relay} is the relay your remote signer uses. Your signer keeps its own connection, so signing still works.').replace('{relay}', shown));
    }
    parts.push(rsText('Block {relay}? The app stops connecting to it for this account, here and on your other devices.').replace('{relay}', shown));
    const bare = typeof nym.relayBlockLeavesGeoBare === 'function' ? nym.relayBlockLeavesGeoBare(url) : '';
    if (bare) {
        parts.push(rsText('Live messages in #{geohash} need one of its nearest relays, and this is the last one you have not blocked.').replace('{geohash}', bare));
    }
    parts.push(rsText("History the app backend already stored can't be filtered by relay, and blocking doesn't reduce app backend traffic."));
    const ok = await window.showAppConfirm(parts.join('\n\n'), { title: rsText('Block relay?'), okLabel: rsText('Block'), danger: true });
    if (!ok) return;
    const res = nym.blockRelay(url, { confirmed: why === 'signer' });
    if (res === 'blocked' && _rsExpandedRelay === url) _rsExpandedRelay = null;
    if (res === 'blocked' && _rsAdd.url === url && (_rsAdd.mode === 'added' || _rsAdd.mode === 'restored')) rsSetAddStatus('', '', '', '');
    renderRelayStats();
}

function rsUnblockRelay(url) {
    if (typeof nym === 'undefined' || typeof nym.unblockRelay !== 'function') return;
    nym.unblockRelay(url);
    rsNoteRestored(url);
    renderRelayStats();
}

function rsNoteRestored(url) {
    if (typeof nym.addedRelayList !== 'function' || !nym.addedRelayList().includes(url)) return false;
    const over = typeof nym.addedRelayOverCap === 'function' && nym.addedRelayOverCap(url);
    rsSetAddStatus('restored', rsAddMsg(over ? 'restoredCap' : 'restored', rsAddVars(url)), over ? 'warn' : 'ok', url);
    return true;
}

function rsEnsureRelaySearch() {
    const input = document.getElementById('rsRelaySearch');
    if (!input || typeof nym === 'undefined') return null;
    if (!input.dataset.bound) {
        input.dataset.bound = '1';
        input.addEventListener('input', () => {
            nym._relaySearchQuery = input.value;
            renderRelayList(nym.relayPool, nym.relayStats);
        });
        const modal = document.getElementById('relayStatsModal');
        const clearOnEscape = (e) => {
            if (!(nym._relaySearchQuery || '').trim() && !input.value) return false;
            e.preventDefault();
            rsClearRelaySearch(true);
            return true;
        };
        if (modal) {
            modal.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape' || e.defaultPrevented) return;
                clearOnEscape(e);
            });
            modal.addEventListener('nym-sheet-escape', (e) => { clearOnEscape(e); });
        }
    }
    const label = rsText('Search relays');
    if (input.placeholder !== label) input.placeholder = label;
    if (input.getAttribute('aria-label') !== label) input.setAttribute('aria-label', label);
    return input;
}

function rsClearRelaySearch(focus) {
    const input = document.getElementById('rsRelaySearch');
    nym._relaySearchQuery = '';
    if (input) {
        input.value = '';
        if (focus) { try { input.focus(); } catch (_) { } }
    }
    renderRelayList(nym.relayPool, nym.relayStats);
}

function rsRenderBlockedRelays(query) {
    const box = document.getElementById('rsBlockedRelays');
    if (!box || typeof nym === 'undefined' || typeof nym.blockedRelayList !== 'function') return;
    const all = nym.blockedRelayList();
    const list = query ? all.filter(u => NymRelayBlock.searchMatch(u, query)) : all;
    const notes = list.map(u => (typeof nym.relayBlockGeoNote === 'function' ? nym.relayBlockGeoNote(u) : ''));
    const sig = JSON.stringify([all.length, list, notes, rsText('Blocked ({n})')]);
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.textContent = '';
    const title = document.createElement('div');
    title.className = 'relay-stats-section-title relay-stats-blocked-title';
    title.textContent = rsText('Blocked ({n})').replace('{n}', String(all.length));
    box.appendChild(title);
    const rows = document.createElement('div');
    rows.className = 'relay-stats-blocked-list';
    if (!all.length) {
        const empty = document.createElement('div');
        empty.className = 'relay-stats-blocked-empty';
        empty.textContent = rsText('No blocked relays. Open a relay above to block it.');
        rows.appendChild(empty);
    } else if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'relay-stats-blocked-empty';
        empty.textContent = rsText("No blocked relays match '{query}'").replace('{query}', query);
        rows.appendChild(empty);
    }
    list.forEach((url, i) => {
        const row = document.createElement('div');
        row.className = 'relay-stats-blocked-row';
        row.dataset.rsUrl = url;
        const name = document.createElement('span');
        name.className = 'relay-stats-url';
        name.title = url;
        name.textContent = NymRelayBlock.shown(url);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rs-relay-unblock-btn';
        btn.textContent = rsText('Unblock');
        btn.setAttribute('aria-label', rsText('Unblock {relay}').replace('{relay}', NymRelayBlock.shown(url)));
        btn.addEventListener('click', (e) => { e.stopPropagation(); rsUnblockRelay(url); });
        row.append(name, btn);
        if (notes[i]) {
            const note = document.createElement('div');
            note.className = 'rs-relay-note relay-stats-blocked-note';
            note.textContent = rsText('Live messages in #{geohash} need one of its nearest relays. Unblock one of them to receive them.').replace('{geohash}', notes[i]);
            row.appendChild(note);
        }
        rows.appendChild(row);
    });
    box.appendChild(rows);
    const hint = document.createElement('div');
    hint.className = 'relay-stats-blocked-hint';
    hint.textContent = rsText("Blocking stops live traffic with a relay for this account on every device. History the app backend already stored can't be filtered by relay, because the backend doesn't record which relay a message came from, and blocking doesn't reduce app backend traffic.");
    box.appendChild(hint);
    const publishOnly = [...(nym.writeOnlyRelays || [])].map(u => NymRelayBlock.shown(u));
    if (publishOnly.length) {
        const pub = document.createElement('div');
        pub.className = 'relay-stats-blocked-hint relay-stats-blocked-publish';
        pub.textContent = rsText("Messages you send are also published to {relay}, a publish-only relay. It isn't listed here and can't be blocked.").replace('{relay}', publishOnly.join(', '));
        box.appendChild(pub);
    }
}

const RS_ADD_STATUS = { connected: 'Connected', connecting: 'Connecting…', offline: 'Not connected', unused: 'Over the limit' };

let _rsAdd = { seq: 0, url: '', mode: '', text: '', tone: '' };

function rsAddMsg(code, vars) {
    if (typeof NymRelayAdd === 'undefined') return '';
    return NymRelayAdd.fill(rsText(NymRelayAdd.MESSAGES[code] || ''), vars || {});
}

function rsAddVars(url, extra) {
    const RA = typeof NymRelayAdd !== 'undefined' ? NymRelayAdd : null;
    const defaults = (nym && nym.defaultRelays) || [];
    return Object.assign({
        relay: url ? NymRelayBlock.shown(url) : '',
        cap: RA ? RA.cap(defaults) : 0,
        defaults: defaults.length
    }, extra || {});
}

function rsEnsureAddRelayForm(box) {
    let form = box.querySelector('.relay-stats-add');
    if (form) return form;
    form = document.createElement('div');
    form.className = 'relay-stats-add';
    const row = document.createElement('div');
    row.className = 'relay-stats-add-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'rsAddRelayInput';
    input.className = 'form-input relay-stats-add-input';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('inputmode', 'url');
    input.setAttribute('enterkeyhint', 'done');
    input.addEventListener('input', () => {
        if (_rsAdd.mode && _rsAdd.mode !== 'checking') rsSetAddStatus('', '', '', '');
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            rsAddRelaySubmit();
        }
    });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'rsAddRelayBtn';
    btn.className = 'rs-relay-add-btn';
    btn.addEventListener('click', (e) => { e.stopPropagation(); rsAddRelaySubmit(); });
    row.append(input, btn);
    const status = document.createElement('div');
    status.id = 'rsAddRelayStatus';
    status.className = 'relay-stats-add-status';
    status.setAttribute('aria-live', 'polite');
    const msg = document.createElement('span');
    msg.className = 'relay-stats-add-msg';
    const actions = document.createElement('span');
    actions.className = 'relay-stats-add-actions';
    status.append(msg, actions);
    form.append(row, status);
    box.appendChild(form);
    return form;
}

function rsSetAddStatus(mode, text, tone, url) {
    _rsAdd.mode = mode;
    _rsAdd.text = text;
    _rsAdd.tone = tone;
    _rsAdd.url = url || '';
    rsPaintAddStatus();
}

function rsPaintAddStatus() {
    const status = document.getElementById('rsAddRelayStatus');
    const btn = document.getElementById('rsAddRelayBtn');
    const input = document.getElementById('rsAddRelayInput');
    if (!status) return;
    const msg = status.querySelector('.relay-stats-add-msg');
    const actions = status.querySelector('.relay-stats-add-actions');
    const atCap = typeof nym !== 'undefined' && typeof nym.addedRelayList === 'function' && typeof nym.addedRelayCap === 'function'
        && nym.addedRelayList().length >= nym.addedRelayCap();
    let text = _rsAdd.text;
    let tone = _rsAdd.tone;
    const capped = atCap && _rsAdd.mode !== 'checking';
    if (capped) {
        const capText = rsAddMsg('cap', rsAddVars(''));
        text = _rsAdd.mode === 'added' || _rsAdd.mode === 'restored' ? text + ' ' + capText : capText;
        tone = 'warn';
    }
    if (msg.textContent !== text) msg.textContent = text;
    status.dataset.tone = tone || '';
    status.hidden = !text;
    const sig = capped ? 'cap' : _rsAdd.mode + '|' + _rsAdd.url;
    if (actions.dataset.sig !== sig) {
        actions.dataset.sig = sig;
        actions.textContent = '';
        const make = (label, cls, fn) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.textContent = rsText(label);
            b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
            actions.appendChild(b);
            return b;
        };
        if (!capped && _rsAdd.mode === 'failed') {
            make('Add anyway', 'rs-relay-add-btn rs-relay-add-anyway', () => rsAddRelayNow(_rsAdd.url, null));
            make('Cancel', 'rs-relay-clear-btn', () => rsSetAddStatus('', '', '', ''));
        } else if (!capped && _rsAdd.mode === 'blocked') {
            make('Unblock', 'rs-relay-unblock-btn', () => rsAddRelayUnblock(_rsAdd.url));
            make('Cancel', 'rs-relay-clear-btn', () => rsSetAddStatus('', '', '', ''));
        }
    }
    if (btn) {
        const label = rsText('Add relay');
        if (btn.textContent !== label) btn.textContent = label;
        btn.disabled = _rsAdd.mode === 'checking' || atCap;
    }
    if (input) {
        const ph = 'wss://relay.example.com';
        if (input.placeholder !== ph) input.placeholder = ph;
        const al = rsText('Relay address');
        if (input.getAttribute('aria-label') !== al) input.setAttribute('aria-label', al);
        input.disabled = capped;
    }
}

function rsResetAddRelay() {
    _rsAdd.seq++;
    const input = document.getElementById('rsAddRelayInput');
    if (input) input.value = '';
    rsSetAddStatus('', '', '', '');
}

async function rsAddRelaySubmit() {
    if (typeof nym !== 'undefined' && typeof nym.checkTor === 'function' && /\.onion/i.test((document.getElementById('rsAddRelayInput') || {}).value || '')) await nym.checkTor();
    if (typeof nym === 'undefined' || typeof nym.addedRelayCheck !== 'function') return;
    const input = document.getElementById('rsAddRelayInput');
    if (!input || _rsAdd.mode === 'checking') return;
    const r = nym.addedRelayCheck(input.value);
    if (r.status === 'blocked') {
        rsSetAddStatus('blocked', rsAddMsg('blocked', rsAddVars(r.url)), 'warn', r.url);
        return;
    }
    if (r.status !== 'ok') {
        rsSetAddStatus('refused', rsAddMsg(r.status, rsAddVars(r.url, { host: r.host || '' })), 'error', r.url || '');
        return;
    }
    const seq = ++_rsAdd.seq;
    const viaPool = typeof nym.relayCheckViaPool === 'function' ? nym.relayCheckViaPool() : !!nym.useRelayProxy;
    rsSetAddStatus('checking', rsAddMsg(viaPool ? 'checkingPool' : 'checkingDirect', rsAddVars(r.url)), '', r.url);
    let res = null;
    try { res = await nym.checkRelayReachable(r.url); } catch (_) { res = { ok: false, code: viaPool ? 'poolDown' : 'unreachable' }; }
    if (seq !== _rsAdd.seq) return;
    const vars = rsAddVars(r.url, { ms: res.ms, s: res.s, reason: res.reason || '' });
    if (res.ok) {
        rsAddRelayNow(r.url, rsAddMsg('reachable', vars));
        return;
    }
    rsSetAddStatus('failed', rsAddMsg(res.code, vars), 'error', r.url);
}

function rsAddRelayNow(url, lead) {
    if (typeof nym === 'undefined' || typeof nym.addRelay !== 'function') return;
    _rsAdd.seq++;
    const got = nym.addRelay(url);
    if (got !== 'ok') {
        rsSetAddStatus(got === 'blocked' ? 'blocked' : 'refused', rsAddMsg(got, rsAddVars(url)), got === 'blocked' ? 'warn' : 'error', url);
        return;
    }
    const input = document.getElementById('rsAddRelayInput');
    if (input) input.value = '';
    const done = rsAddMsg('done', rsAddVars(url));
    rsSetAddStatus('added', lead ? lead + ' ' + done : done, 'ok', url);
    renderRelayStats();
}

function rsAddRelayUnblock(url) {
    if (typeof nym === 'undefined' || typeof nym.unblockRelay !== 'function') return;
    nym.unblockRelay(url);
    const isDefault = (nym.defaultRelays || []).some(u => NymRelayBlock.canon(u) === url);
    if (isDefault) {
        rsSetAddStatus('unblocked', rsAddMsg('unblocked', rsAddVars(url)), 'ok', url);
        renderRelayStats();
        return;
    }
    if (rsNoteRestored(url)) {
        const input = document.getElementById('rsAddRelayInput');
        if (input) input.value = '';
        renderRelayStats();
        return;
    }
    rsSetAddStatus('', '', '', '');
    const input = document.getElementById('rsAddRelayInput');
    if (input) input.value = url;
    rsAddRelaySubmit();
}

function rsRemoveAddedRelay(url) {
    if (typeof nym === 'undefined' || typeof nym.removeAddedRelay !== 'function') return;
    nym.removeAddedRelay(url);
    if (_rsAdd.url === url && (_rsAdd.mode === 'added' || _rsAdd.mode === 'restored')) rsSetAddStatus('', '', '', '');
    renderRelayStats();
}

function rsRenderAddedRelays(query) {
    const box = document.getElementById('rsAddedRelays');
    if (!box || typeof nym === 'undefined' || typeof nym.addedRelayList !== 'function') return;
    let title = box.querySelector('.relay-stats-added-title');
    if (!title) {
        title = document.createElement('div');
        title.className = 'relay-stats-section-title relay-stats-added-title';
        box.appendChild(title);
    }
    let rows = box.querySelector('.relay-stats-added-list');
    if (!rows) {
        rows = document.createElement('div');
        rows.className = 'relay-stats-added-list';
        box.appendChild(rows);
    }
    rsEnsureAddRelayForm(box);
    let hint = box.querySelector('.relay-stats-added-hint');
    if (!hint) {
        hint = document.createElement('div');
        hint.className = 'relay-stats-blocked-hint relay-stats-added-hint';
        box.appendChild(hint);
    }
    const all = nym.addedRelayList();
    const list = query ? all.filter(u => NymRelayBlock.searchMatch(u, query)) : all;
    const states = list.map(u => (typeof nym.addedRelayStatus === 'function' ? nym.addedRelayStatus(u) : 'offline'));
    const titleText = rsText('Added by you ({n})').replace('{n}', String(all.length));
    if (title.textContent !== titleText) title.textContent = titleText;
    const pool = !!nym.useRelayProxy;
    const waiting = typeof nym._addedRelaysWaitForPool === 'function' && nym._addedRelaysWaitForPool() && !pool;
    const hintText = waiting
        ? rsText("The relay pool can't be reached, so relays you added wait until it's back: your device never connects to them itself.")
        : pool
            ? rsText('Relays you add are used like the default relays, by this identity only: the relay pool connects to them for you. Anonymous posts and Send as never use them.')
            : rsText('Relays you add are used like the default relays, by this identity only: your device connects to them directly. Anonymous posts and Send as never use them.');
    if (hint.textContent !== hintText) hint.textContent = hintText;
    const sig = JSON.stringify([all.length, list, states, titleText, query]);
    if (rows.dataset.sig !== sig) {
        rows.dataset.sig = sig;
        rows.textContent = '';
        rows.hidden = !all.length;
        if (all.length && !list.length) {
            const empty = document.createElement('div');
            empty.className = 'relay-stats-blocked-empty';
            empty.textContent = rsText("No added relays match '{query}'").replace('{query}', query);
            rows.appendChild(empty);
        }
        list.forEach((url, i) => {
            const row = document.createElement('div');
            row.className = 'relay-stats-added-row';
            row.dataset.rsUrl = url;
            const dot = document.createElement('span');
            dot.className = 'relay-stats-dot ' + (states[i] === 'connected' ? 'open' : (states[i] === 'connecting' ? 'pending' : 'closed'));
            const name = document.createElement('span');
            name.className = 'relay-stats-url';
            name.title = url;
            name.textContent = NymRelayBlock.shown(url);
            const st = document.createElement('span');
            st.className = 'relay-stats-added-state';
            st.textContent = rsText(RS_ADD_STATUS[states[i]] || RS_ADD_STATUS.offline);
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'rs-relay-unblock-btn rs-relay-remove-btn';
            btn.textContent = rsText('Remove');
            btn.setAttribute('aria-label', rsText('Remove {relay}').replace('{relay}', NymRelayBlock.shown(url)));
            btn.addEventListener('click', (e) => { e.stopPropagation(); rsRemoveAddedRelay(url); });
            row.append(dot, name, st, btn);
            rows.appendChild(row);
        });
    }
    rsPaintAddStatus();
}

function renderRelayList(pool, stats) {
    const listEl = document.getElementById('rsRelayList');
    if (!listEl) return;

    const writeOnly = (typeof nym !== 'undefined' && nym.writeOnlyRelays) ? nym.writeOnlyRelays : new Set();
    const entries = [];

    if (typeof nym !== 'undefined' && nym.useRelayProxy && nym._isAnyPoolOpen()) {
        // Render every known relay so a shard hiccup doesn't make rows flicker.
        const connectedSet = new Set(nym.poolConnectedRelays);
        const known = new Set([...connectedSet]);
        if (nym._poolRelayLastSeen) {
            nym._poolRelayLastSeen.forEach((_, url) => known.add(url));
        }
        known.forEach(url => {
            if (url === 'relay-pool') return;
            if (writeOnly.has(url)) return;
            if (nym.isRelayBlocked(url)) return;
            entries.push({
                url,
                open: connectedSet.has(url),
                events: stats.eventsPerRelay.get(url) || 0,
                latency: stats.latencyPerRelay.get(url) || null
            });
        });
    } else {
        pool.forEach((relay, url) => {
            if (writeOnly.has(url)) return;
            if (nym.isRelayBlocked(url)) return;
            const isOpen = relay.ws && relay.ws.readyState === WebSocket.OPEN;
            entries.push({
                url,
                open: isOpen,
                events: stats.eventsPerRelay.get(url) || 0,
                latency: stats.latencyPerRelay.get(url) || null
            });
        });
    }

    entries.sort((a, b) => {
        if (a.open !== b.open) return a.open ? -1 : 1;
        return b.events - a.events;
    });

    const query = String((typeof nym !== 'undefined' && nym._relaySearchQuery) || '').trim();
    const searching = query.length > 0;
    rsEnsureRelaySearch();
    rsRenderAddedRelays(query);
    rsRenderBlockedRelays(query);
    const countEl = document.getElementById('rsRelaySearchCount');
    const total = entries.length;
    const shown = searching ? entries.filter(e => NymRelayBlock.searchMatch(e.url, query)) : entries;
    const countText = searching ? rsText('{n} of {m}').replace('{n}', String(shown.length)).replace('{m}', String(total)) : '';
    if (countEl && countEl.textContent !== countText) countEl.textContent = countText;

    const apiHasData = !searching && typeof nym !== 'undefined' && nym.relayStats &&
        ((nym.relayStats.apiBytesReceived || 0) + (nym.relayStats.apiBytesSent || 0)) > 0;

    if (!searching && entries.length === 0 && !apiHasData) {
        listEl.innerHTML = '<div class="nm-app-5">No relays connected</div>';
        return;
    }

    const ordered = [];
    if (searching && shown.length === 0) {
        ordered.push({ url: '__empty__', isEmpty: true });
    }
    if (apiHasData) {
        const apiOpen = [nym._apiSock, nym._apiOpenSock].some((s) => !!(s && s.ws && s.ws.readyState === WebSocket.OPEN));
        ordered.push({ url: '__apihdr__', isHeader: true, label: 'App data' });
        ordered.push({
            url: '__api__', isApi: true, open: apiOpen, latency: null, events: 0,
            bytesSent: nym.relayStats.apiBytesSent || 0,
            bytesReceived: nym.relayStats.apiBytesReceived || 0
        });
    }
    if (shown.length) {
        ordered.push({ url: '__relayhdr__', isHeader: true, label: 'Relay data' });
        for (const e of shown) ordered.push(e);
    }

    listEl.querySelectorAll(':scope > .nm-app-5').forEach(n => n.remove());
    const existing = new Map();
    listEl.querySelectorAll('.relay-stats-row, .relay-stats-section-title, .relay-stats-empty').forEach(row => {
        const url = row.dataset.rsUrl;
        if (url) existing.set(url, row);
    });

    const seen = new Set();
    let prevRow = null;
    const place = (row) => {
        if (prevRow) {
            if (prevRow.nextElementSibling !== row) prevRow.parentNode.insertBefore(row, prevRow.nextElementSibling);
        } else if (listEl.firstElementChild !== row) {
            listEl.insertBefore(row, listEl.firstElementChild);
        }
        if (!row.parentNode) listEl.appendChild(row);
        prevRow = row;
    };
    ordered.forEach(e => {
        seen.add(e.url);
        let row = existing.get(e.url);
        if (e.isEmpty) {
            if (!row) {
                row = document.createElement('div');
                row.className = 'relay-stats-empty';
                row.dataset.rsUrl = e.url;
                const msg = document.createElement('span');
                const clear = document.createElement('button');
                clear.type = 'button';
                clear.className = 'rs-relay-clear-btn';
                clear.addEventListener('click', (ev) => { ev.stopPropagation(); rsClearRelaySearch(true); });
                row.append(msg, clear);
            }
            const msgText = rsText("No relays match '{query}'").replace('{query}', query);
            if (row.firstChild.textContent !== msgText) row.firstChild.textContent = msgText;
            const clearText = rsText('Clear');
            if (row.lastChild.textContent !== clearText) row.lastChild.textContent = clearText;
            place(row);
            return;
        }
        if (e.isHeader) {
            if (!row) {
                row = document.createElement('div');
                row.className = 'relay-stats-section-title';
                row.dataset.rsUrl = e.url;
            }
            if (row.textContent !== e.label) row.textContent = e.label;
            place(row);
            return;
        }
        const shortUrl = e.isApi ? 'app backend' : e.url.replace('wss://', '').replace('ws://', '');
        const metric = e.isApi ? `${formatBytes(e.bytesReceived)} ↓` : `${e.events} evt`;
        if (!row) {
            row = document.createElement('div');
            row.className = 'relay-stats-row';
            row.dataset.rsUrl = e.url;
            row.innerHTML =
                `<span class="relay-stats-dot ${e.open ? 'open' : 'closed'}"></span>` +
                `<span class="relay-stats-url" title="${nym.escapeHtml(e.isApi ? 'App backend (D1 storage, profiles, messages)' : e.url)}">${nym.escapeHtml(shortUrl)}</span>` +
                `<span class="relay-stats-latency">${e.latency !== null ? e.latency + 'ms' : '--'}</span>` +
                `<span class="relay-stats-events">${metric}</span>`;
            const tag = document.createElement('span');
            tag.className = 'relay-stats-added-tag';
            tag.hidden = true;
            row.querySelector('.relay-stats-url').after(tag);
            row.addEventListener('click', () => {
                const url = row.dataset.rsUrl;
                _rsExpandedRelay = (_rsExpandedRelay === url) ? null : url;
                renderRelayStats();
            });
        } else {
            const dot = row.querySelector('.relay-stats-dot');
            if (dot) dot.className = `relay-stats-dot ${e.open ? 'open' : 'closed'}`;
            const evtEl = row.querySelector('.relay-stats-events');
            if (evtEl) evtEl.textContent = metric;
            const latEl = row.querySelector('.relay-stats-latency');
            if (latEl) latEl.textContent = e.latency !== null ? e.latency + 'ms' : '--';
        }
        const addedTag = row.querySelector('.relay-stats-added-tag');
        if (addedTag) {
            const isAdded = !e.isApi && typeof nym._isAddedRelay === 'function' && nym._isAddedRelay(e.url);
            addedTag.hidden = !isAdded;
            const tagText = rsText('Added');
            if (addedTag.textContent !== tagText) addedTag.textContent = tagText;
            const tagTitle = rsText('Added by you');
            if (addedTag.title !== tagTitle) addedTag.title = tagTitle;
        }
        rsRenderRelayDetail(row, e.url, stats);
        place(row);
    });

    existing.forEach((row, url) => { if (!seen.has(url)) row.remove(); });
}