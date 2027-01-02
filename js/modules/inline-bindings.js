// Cached per URL so heavy libs load only when first needed.
window.loadScriptOnce = function (url) {
    window._loadedScripts = window._loadedScripts || new Map();
    if (window._loadedScripts.has(url)) return window._loadedScripts.get(url);
    const p = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => { window._loadedScripts.delete(url); reject(new Error('Failed to load ' + url)); };
        document.head.appendChild(s);
    });
    window._loadedScripts.set(url, p);
    return p;
};

// Vendored libs, served same-origin and covered by the build manifest.
window.NYM_CDN = {
    qrcode: '/js/vendor/qrcode.min.js',
    jsqr: '/js/vendor/jsqr.min.js',
    webtorrent: '/js/vendor/webtorrent.min.js'
};

window.persistSettingsSectionState = function (key, collapsed) {
    if (!key) return;
    try {
        var map = JSON.parse(localStorage.getItem('nym_settings_sections_collapsed') || '{}');
        if (collapsed) map[key] = 1; else delete map[key];
        localStorage.setItem('nym_settings_sections_collapsed', JSON.stringify(map));
    } catch (e) {}
};
window.restoreSettingsSectionState = function () {
    var map;
    try { map = JSON.parse(localStorage.getItem('nym_settings_sections_collapsed') || '{}'); }
    catch (e) { map = {}; }
    try {
        if (!localStorage.getItem('nym_settings_sections_split')) {
            if (map.privacy) { map.pms = 1; map.safety = 1; }
            localStorage.setItem('nym_settings_sections_collapsed', JSON.stringify(map));
            localStorage.setItem('nym_settings_sections_split', '1');
        }
    } catch (e) {}
    document.querySelectorAll('.settings-section[data-section-key]').forEach(function (sec) {
        var collapsed = !!map[sec.dataset.sectionKey];
        sec.classList.toggle('collapsed', collapsed);
        var btn = sec.querySelector('.settings-section-header');
        if (btn) btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
};

// Matching sections are force-expanded; an empty query restores the saved layout.
window.filterSettings = function (query) {
    var q = (query || '').trim().toLowerCase();
    var modal = document.getElementById('settingsModal');
    if (!modal) return;
    var sections = modal.querySelectorAll('.settings-section[data-section-key]');
    var anyResult = false;
    sections.forEach(function (sec) {
        if (sec.classList.contains('nm-hidden')) return;
        var headerSpan = sec.querySelector('.settings-section-header span');
        var sectionTitle = headerSpan ? headerSpan.textContent.toLowerCase() : '';
        var sectionMatches = !!q && sectionTitle.indexOf(q) !== -1;
        var groups = sec.querySelectorAll('.settings-section-body > .form-group, .settings-section-body > .settings-destructive > .form-group');
        var anyVisible = false;
        groups.forEach(function (g) {
            var text = (g.textContent || '').toLowerCase();
            var placeholders = '';
            g.querySelectorAll('[placeholder]').forEach(function (el) {
                placeholders += ' ' + (el.getAttribute('placeholder') || '');
            });
            var match = !q || sectionMatches || text.indexOf(q) !== -1 ||
                placeholders.toLowerCase().indexOf(q) !== -1;
            g.style.display = match ? '' : 'none';
            if (match) anyVisible = true;
        });
        if (!q) {
            sec.style.display = '';
        } else {
            sec.style.display = anyVisible ? '' : 'none';
            if (anyVisible) {
                sec.classList.remove('collapsed');
                var btn = sec.querySelector('.settings-section-header');
                if (btn) btn.setAttribute('aria-expanded', 'true');
                anyResult = true;
            }
        }
    });
    var noResults = document.getElementById('settingsNoResults');
    if (noResults) noResults.classList.toggle('nm-hidden', !q || anyResult);
    if (!q) window.restoreSettingsSectionState();
};

(function () {
    var dims = new Map();
    window.NymImgDims = dims;
    function markImgLoaded(e) {
        var t = e.target;
        if (t && t.tagName === 'IMG' && t.classList && t.classList.contains('msg-img')) {
            t.classList.add('img-loaded');
            if (e.type !== 'load' || !(t.naturalWidth > 0) || !(t.naturalHeight > 0)) return;
            var key = t._nymDimKey || t.getAttribute('src');
            if (!key || /^(blob|data):/i.test(key)) return;
            dims.delete(key);
            dims.set(key, [t.naturalWidth, t.naturalHeight]);
            if (dims.size > 500) dims.delete(dims.keys().next().value);
        }
    }
    document.addEventListener('load', markImgLoaded, true);
    document.addEventListener('error', markImgLoaded, true);
})();

window.NYM_HAPTIC_MS = { selection: 8, light: 15, medium: 30 };

window.nymHaptic = function (kind) {
    try {
        var ms = window.NYM_HAPTIC_MS[kind] || window.NYM_HAPTIC_MS.medium;
        if (window.Haptics && typeof window.Haptics.postMessage === 'function') {
            window.Haptics.postMessage('tap');
            return;
        }
        if (!navigator || typeof navigator.vibrate !== 'function') return;
        if (window.matchMedia && !window.matchMedia('(pointer: coarse)').matches) return;
        navigator.vibrate(ms);
    } catch (_) { }
};

(function () {
    function hiddenSpoilerFrom(target) {
        var el = target && target.nodeType === 1 ? target : (target && target.parentElement);
        if (!el || typeof el.closest !== 'function') return null;
        var sp = el.closest('.spoiler');
        if (!sp || sp.classList.contains('spoiler-revealed')) return null;
        return sp;
    }

    function reveal(e, sp) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        if (window.NymFormat && typeof window.NymFormat.revealSpoiler === 'function') {
            window.NymFormat.revealSpoiler(sp);
        }
    }

    document.addEventListener('click', function (e) {
        var sp = hiddenSpoilerFrom(e.target);
        if (sp) { reveal(e, sp); return; }
        var el = e.target && e.target.nodeType === 1 ? e.target : null;
        var ts = el && typeof el.closest === 'function' ? el.closest('time.nm-ts') : null;
        document.querySelectorAll('time.nm-ts.nm-ts-open').forEach(function (open) {
            if (open !== ts) open.classList.remove('nm-ts-open');
        });
        if (ts) ts.classList.toggle('nm-ts-open');
    }, true);

    ['mousedown', 'pointerdown', 'touchstart', 'contextmenu', 'dblclick'].forEach(function (type) {
        document.addEventListener(type, function (e) {
            var sp = hiddenSpoilerFrom(e.target);
            if (!sp || e.target === sp) return;
            e.stopPropagation();
        }, true);
    });

    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        var t = e.target;
        if (!t || !t.classList || !t.classList.contains('spoiler') || t.classList.contains('spoiler-revealed')) return;
        reveal(e, t);
    }, true);

    function tick() {
        if (document.hidden || !window.NymFormat) return;
        try {
            if (typeof window.NymFormat.refreshTimestamps === 'function') window.NymFormat.refreshTimestamps(document);
            if (typeof window.NymFormat.refreshComposerTimestamps === 'function') window.NymFormat.refreshComposerTimestamps(document);
            if (typeof window.NymFormat.refreshSpoilerLabels === 'function') window.NymFormat.refreshSpoilerLabels(document);
            if (typeof window.NymFormat.refreshInvoices === 'function') window.NymFormat.refreshInvoices(document);
            if (window.nym && typeof window.nym._refreshHeldLabels === 'function') window.nym._refreshHeldLabels();
        } catch (_) { }
    }
    setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);
})();

(function () {
    'use strict';

    var ACTIONS = (window.NYM_ACTIONS = window.NYM_ACTIONS || {});

    function closestWithAttr(el, attr) {
        while (el && el.nodeType === 1) {
            if (el.hasAttribute && el.hasAttribute(attr)) return el;
            el = el.parentNode;
        }
        return null;
    }

    function dispatch(eventType, attr, event) {
        var node = closestWithAttr(event.target, attr);
        if (!node) return;
        var name = node.getAttribute(attr);
        var handler = ACTIONS[name];
        if (typeof handler === 'function') {
            try { handler(event, node); }
            catch (e) { console.error('[inline-bindings] handler error for', name, e); }
        } else if (name) {
            console.warn('[inline-bindings] no handler registered for', name);
        }
    }

    document.addEventListener('click',    function (e) { dispatch('click',    'data-action',     e); }, false);
    document.addEventListener('change',   function (e) { dispatch('change',   'data-on-change',  e); }, false);
    document.addEventListener('input',    function (e) { dispatch('input',    'data-on-input',   e); }, false);
    document.addEventListener('keyup',    function (e) { dispatch('keyup',    'data-on-keyup',   e); }, false);
    document.addEventListener('keydown',  function (e) { dispatch('keydown',  'data-on-keydown', e); }, false);

    // `error` events do not bubble, so this listens in the capture phase.
    document.addEventListener('error', function (e) {
        var t = e.target;
        if (!t || t.tagName !== 'IMG') return;
        if (typeof t.src === 'string' && t.src.indexOf('/api/proxy?') !== -1 && !(t.complete && t.naturalHeight > 0)) {
            var host = nym();
            if (host && typeof host._noteProxiedMediaFailure === 'function') host._noteProxiedMediaFailure();
        }
        if (t.dataset && t.dataset.avatarPubkey && window.nym && typeof window.nym.generateAvatarSvg === 'function') {
            // If the image actually decoded (error from a canceled load), don't replace it.
            if (t.complete && t.naturalHeight > 0) return;
            var fallback = window.nym.generateAvatarSvg(t.dataset.avatarPubkey);
            if (t.src === fallback) return;
            t.onerror = null;
            t.src = fallback;
            return;
        }
        // Retry custom emoji a couple of times so a transient miss can populate the edge cache.
        if (t.classList && t.classList.contains('custom-emoji')) {
            if (t.complete && t.naturalHeight > 0) return;
            var tries = parseInt(t.dataset.emojiRetry || '0', 10);
            if (tries < 2) {
                t.dataset.emojiRetry = String(tries + 1);
                if (!t.dataset.emojiBaseSrc) {
                    t.dataset.emojiBaseSrc = t.src.split('&_r=')[0].split('?_r=')[0];
                }
                var baseSrc = t.dataset.emojiBaseSrc;
                var sep = baseSrc.indexOf('?') === -1 ? '?' : '&';
                setTimeout(function () {
                    t.src = baseSrc + sep + '_r=' + (tries + 1);
                }, 800 * (tries + 1));
            } else {
                var n = nym();
                if (n && typeof n._recoverFromEdgeChallenge === 'function') n._recoverFromEdgeChallenge().catch(function () { });
            }
            return;
        }
        if (t.dataset && t.dataset.errorAction) {
            var fn = ACTIONS[t.dataset.errorAction];
            if (typeof fn === 'function') {
                try { fn(e, t); } catch (err) { console.error(err); }
            }
        }
    }, true);

    function nym() { return window.nym; }
    function byId(id) { return document.getElementById(id); }

    Object.assign(ACTIONS, {
        'closeModal':                 function (_e, t) { window.closeModal(t.dataset.modalId); },
        'noop':                       function () {},
        'stopPropagation':            function (e) { e.stopPropagation(); },

        'closeSidebar':               function () { nym().closeSidebar(); },
        'closeChatList':              function () { if (typeof nym()._closeChatList === 'function') nym()._closeChatList(); },
        'openNotificationsModal':     function () { nym().openNotificationsModal(); },
        'openNotificationsAndCloseSidebar': function () { nym().openNotificationsModal(); nym().closeSidebar(); },
        'closeNotificationsModal':    function () { nym().closeNotificationsModal(); },
        'markAllNotificationsRead':   function () { nym().markAllNotificationsRead(); },
        'toggleSidebar':              function () { window.toggleSidebar(); },
        'openShop':                   function () { nym().openShop(); },
        'openVaultSettings':          function () { nym().openVaultSettings(); },
        'openDuressSettings':         function () { nym().openDuressSettings(); },
        'openWallet':                 function () { nym().openEcash({ to: 'wallet' }); },
        'openWalletAndCloseSidebar':  function () { nym().openEcash({ to: 'wallet' }); nym().closeSidebar(); },
        'nwcPayInvoice':              function () { nym().nwcPayInvoice(); },
        'nwcLinkHere':                function () { nym().openEcash({ to: 'link' }); },
        'zapShowQr':                  function () { nym().zapShowQr(); },
        'zapWithEcash':               function () { nym().zapWithEcash(); },
        'ecashSendHere':              function () { nym().openPocket({ to: 'send' }); },
        'ecashOpen':                  function (e, t) { e.stopPropagation(); nym().ecashCardOpen(t); },
        'scrupleOpen':                function (e, t) { e.stopPropagation(); nym().scrupleCardOpen(t); },
        'zapWithScruple':             function () { nym().zapWithScruple(); },
        'ecashPayInvoice':            function () { var i = nym().currentZapInvoice; if (i) nym().openEcash({ to: 'pay', pr: i.pr }); },
        'openDeadSwitchSettings':     function () { nym().openDeadSwitchSettings(); },
        'closeShop':                  function () { nym().closeShop(); },
        'retryShopRecord':            function () { nym().retryShopRecord(); },
        'openShopAndCloseSidebar':    function () { nym().openShop(); nym().closeSidebar(); },
        'showSettingsAndCloseSidebar':function () { window.showSettings(); nym().closeSidebar(); },
        'showAboutAndCloseSidebar':   function () { window.showAbout(); nym().closeSidebar(); },
        'showSettings':               function () { window.showSettings(); },
        'filterSettingsFromInput':    function (_e, t) { window.filterSettings(t.value); },
        'toggleSettingsSection':      function (_e, t) {
            var sec = t.closest('.settings-section');
            if (!sec) return;
            var collapsed = sec.classList.toggle('collapsed');
            t.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            window.persistSettingsSectionState(sec.dataset.sectionKey, collapsed);
        },
        'showAbout':                  function () { window.showAbout(); },
        'sendAboutContact':           function () { window.sendAboutContact(); },
        'reportSpamFalsePositive':    function (_e, t) { window.reportSpamFalsePositive(t.dataset.spamContent || ''); },
        'signOut':                    function () { window.signOut(); },
        'openAccountSwitcher':        function () { nym().openAccountSwitcher(); },
        'acctSwitch':                 function (_e, t) { nym().acctSwitch(t.dataset.acctId); },
        'acctAdd':                    function () { nym().acctAdd(); },
        'acctCancelAdd':              function () { nym().acctCancelAdd(); },
        'acctRemove':                 function (_e, t) { nym().acctRemove(t.dataset.acctId); },
        'acctCopyNsec':               function (_e, t) { nym().acctCopyNsec(t.dataset.acctId); },
        'acctLogoutAll':              function () { nym().acctLogoutAll(); },
        'acctNotify':                 function (_e, t) { Promise.resolve(nym().acctSetNotify(t.dataset.acctId, t.checked)).then((ok) => { if (!ok) t.checked = false; }); },
        'openNostrLogin':             function () { window.openNostrLogin(); },
        'editNick':                   function () { window.editNick(); },
        'openRelayStats':             function () { window.openRelayStats(); },
        'openMeshPanel':              function () { nym().openMeshPanel(); nym().closeSidebar(); },
        'meshToggle':                 function () { nym().toggleMesh(); },
        'settingsSyncNow':            function () { nym().settingsSyncNow(); },
        'meshOpenSettings':           function () { window.openSettingsAt('mesh'); },
        'meshTogglePrefer':           function (_e, t) { nym().setMeshPrefer(!!t.checked); },
        'meshAddPeer':                function () { nym().addMeshPeer(); },
        'meshToggleGhost':            function () { var n = nym(); n.setMeshGhostMode(!(n._mesh && n._mesh.ghostEnabled)); },
        'meshBackToList':             function () { nym().meshBackToList(); },
        'closeMeshPage':              function () { nym().closeMeshPage(); },
        'meshOpenChannel':            function () { nym().meshOpenChannel(); },
        'meshOpenGroup':              function (_e, t) { nym().meshOpenGroup(t.dataset.name); },
        'meshMore':                   function (_e, t) { nym().meshMore(t.dataset.kind, t.dataset.go); },
        'meshOpenJoin':               function () { nym().openMeshJoin(); },
        'meshOpenPeer':               function (_e, t) { nym().meshOpenPeer(t.dataset.peerId); },
        'meshJoinSubmit':             function () { nym().meshJoinSubmit(); },
        'meshJoinKey':                function (e) { if (e.key === 'Enter') { e.preventDefault(); nym().meshJoinSubmit(); } },
        'meshGhostConfirm':           function () { nym().meshGhostConfirm(); },
        'meshToggleDiag':             function () { nym().meshToggleDiag(); },
        'meshCopyDiag':               function () { nym().meshCopyDiag(); },
        'meshClearDiag':              function () { nym().meshClearDiag(); },
        'meshForgetPeer':             function (_e, t) { nym().meshForgetPeer(t.dataset.peerId); },
        'meshOpenSos':                function () { nym().openMeshSos(); },
        'meshOpenNotice':             function () { nym().openMeshNotice(); },
        'meshOpenPlace':              function (_e, t) { nym().meshOpenPlace(t.dataset.lat, t.dataset.lon); },
        'meshWithdrawNotice':         function (_e, t) { nym().meshWithdrawNotice(t.dataset.noticeId); },
        'meshHideNotice':             function (_e, t) { nym().meshHideNotice(t.dataset.noticeId); },
        'meshToggleGateway':          function (_e, t) { nym().setMeshGateway(!!t.checked); },
        'onCoverTrafficChange':       function (_e, t) { nym().setCoverTraffic(!!t.checked); },
        'onKeepServerHistoryChange':  function (_e, t) { nym().onKeepServerHistoryChange(!!t.checked); },
        'onStrictForwardSecrecyChange': function (_e, t) { nym().onStrictForwardSecrecyChange(!!t.checked); },
        'meshToggleCover':            function (_e, t) { nym().setMeshCover(!!t.checked); },
        'meshExportPack':             function () { nym().meshExportPack(); },
        'meshImportPack':             function () { nym().meshImportPack(); },
        'meshOpenLink':               function () { nym().openMeshLink(); },
        'meshPingPeer':               function (_e, t) { nym().meshPingPeer(t.dataset.peerId); },
        'showGeohashExplorer':        function () { nym().showGeohashExplorer(); },
        'closeGeohashExplorer':       function () { nym().closeGeohashExplorer(); },
        'resetGlobeView':             function () { nym().resetGlobeView(); },
        'zoomMapIn':                  function () { nym().zoomMapIn(); },
        'zoomMapOut':                 function () { nym().zoomMapOut(); },
        'toggleHeatmap':              function () { nym().toggleHeatmap(); },
        'toggleDaynight':             function () { nym().toggleDaynight(); },
        'toggleGeohashGrid':          function () { nym().toggleGeohashGrid(); },
        'toggleStreetDetail':         function () { nym().toggleStreetDetail(); },
        'setActiveWindow':            function (_e, t) { nym().setGeohashActiveWindow(t.dataset.hours); },
        'setActiveWindowFromSelect':  function (_e, t) { nym().setGeohashActiveWindow(t.value); },
        'closeGeohashInfo':           function () { nym().closeGeohashInfo(); },

        'expandImageFromSrcStop':     function (e, t) {
            e.stopPropagation();
            nym().expandImage(t.src);
            nym().closeContextMenu();
            if (typeof nym().closeGroupContextMenu === 'function') nym().closeGroupContextMenu();
        },
        'expandImageFromSrc':         function (_e, t) { nym().expandImage(t.src); },
        'expandImageFromData':        function (_e, t) {
            if (Date.now() < (window._nymMediaClickSuppressUntil || 0)) return;
            const gallery = t.closest('.message-gallery');
            if (gallery) {
                const imgs = Array.from(gallery.querySelectorAll('img'));
                const idx = imgs.indexOf(t);
                nym().expandImage(t.currentSrc || t.src, { gallery: imgs.map(i => i.currentSrc || i.src), index: idx >= 0 ? idx : 0 });
            } else {
                nym().expandImage(t.currentSrc || t.src);
            }
        },
        'ldLoadMedia':                function (e, t) { e.stopPropagation(); nym()._ldLoadMedia(t); },
        'closeImageModal':            function () { window.closeImageModal(); },
        'downloadModalMedia':         function (e) { window.downloadModalMedia(e); },
        'imageModalPrev':             function (e) { e.stopPropagation(); if (window.navigateImageModalGallery) window.navigateImageModalGallery(-1); },
        'imageModalNext':             function (e) { e.stopPropagation(); if (window.navigateImageModalGallery) window.navigateImageModalGallery(1); },
        'videoModalStop':             function (e) { e.stopPropagation(); },
        'imageModalRevealSpoiler':    function (e) { e.stopPropagation(); nym().viewerRevealSpoiler(); },

        'openMessageThread':          function (_e, t) { nym().openMessageThread(t); },
        'closeThreadView':            function () { nym().closeThreadView(); },
        'onThreadsEnabledChange':     function (_e, t) { window.onThreadsEnabledChange(!!t.checked); },
        'onSettingPillChange':        function (_e, t) { window.onSettingPillChange(t); },

        'navigateBack':               function () { nym().navigateBack(); },
        'navigateForward':            function () { nym().navigateForward(); },
        'shareChannel':               function () { nym().shareChannel(); },
        'toggleFavoriteCurrentChannel': function () { nym().toggleFavoriteCurrentChannel(); },
        'initiateAudioCall':          function () { nym().initiateAudioCall(); },
        'initiateVideoCall':          function () { nym().initiateVideoCall(); },
        'acceptIncomingCall':         function () { nym().acceptCall(); },
        'rejectIncomingCall':         function () { nym().rejectCall(); },
        'hangupCall':                 function () { nym().hangupCall(); },
        'toggleCallMute':             function () { nym().toggleCallMute(); },
        'minimizeCall':               function () { nym().minimizeCall(); },
        'restoreCall':                function () { nym().restoreCall(); },
        'toggleCallVideo':            function () { nym().toggleCallVideo(); },
        'switchCamera':               function () { nym().switchCamera(); },
        'toggleScreenShare':          function () { nym().toggleScreenShare(); },
        'toggleCallReactions':        function () { nym().toggleCallReactions(); },
        'sendCallReaction':           function (_e, t) { nym().sendCallReaction(t.dataset.emoji); },
        'openCallReactionPicker':     function () { nym().openCallReactionPicker(); },
        'toggleCallChat':             function () { nym().toggleCallChat(); },
        'sendCallChat':               function () { nym().sendCallChat(); },
        'callChatKeydown':            function (e) { nym().handleCallChatKeydown(e); },
        'callChatInput':              function (e) { nym().handleCallChatInput(e); },
        'callNickMenu':               function (e, t) { nym().showCallUserMenu(e, t.dataset.pubkey); },
        'callChatReact':              function (e, t) { nym().callChatReact(e, t); },
        'callChatReactBadge':         function (_e, t) { nym().callChatReactBadge(t); },
        'selectCallMention':          function (_e, t) { nym().selectCallMention(t); },
        'toggleCallPresenterMenu':    function () { nym().toggleCallPresenterMenu(); },
        'toggleCallOutputMenu':       function () { nym().toggleCallOutputMenu(); },
        'rejoinGroupCall':            function () { nym().rejoinGroupCall(); },
        'selectCallOutput':           function (_e, t) { nym().selectCallAudioOutput(t.dataset.deviceId); },
        'toggleScreenShareRestricted':function () { nym().toggleScreenShareRestricted(); },
        'makeCallPresenter':          function (_e, t) { nym().assignPresenter(t.dataset.pubkey); },
        'clearCallPresenter':         function () { nym().assignPresenter(null); },
        'openViewedChats':            function () { nym().openViewedChats(); },
        'toggleSectionCollapse':      function (e, t) { e.stopPropagation(); window.toggleSectionCollapse(t.dataset.sectionTarget); },
        'setPublicMode':              function (_e, t) { nym().setPublicMode(t.dataset.psMode); },

        'selectImage':                function () { window.selectImage(); },
        'selectP2PFile':              function () { window.selectP2PFile(); },
        'toggleEmojiPicker':          function () { nym().toggleEmojiPicker(); },
        'closeEnhancedEmojiModal':    function () { nym().closeEnhancedEmojiModal(); },
        'blockEmojiPack':             function (e, t) { e && e.stopPropagation && e.stopPropagation(); nym().blockEmojiPack(t && t.dataset ? t.dataset.packKey : ''); },
        'unblockEmojiPackFromSettings': function (_e, t) { nym().unblockEmojiPackFromSettings(t && t.dataset ? t.dataset.coord : ''); },
        'toggleEmojiPackFavorite':    function (e, t) { e && e.stopPropagation && e.stopPropagation(); nym().toggleEmojiPackFavorite(t && t.dataset ? t.dataset.packKey : ''); },
        'toggleEmojiCategoryFavorite':function (e, t) { e && e.stopPropagation && e.stopPropagation(); nym().toggleEmojiCategoryFavorite(t && t.dataset ? t.dataset.category : ''); },
        'toggleGifPicker':            function () { nym().toggleGifPicker(); },
        'closeGifPicker':             function () { nym().closeGifPicker(); },
        'scrollToBottom':             function () { window.scrollToBottom(); },

        'focusPmRecipient':           function () { var i = byId('pmRecipientInput'); if (i) i.focus(); },
        'onNewPMRecipientInput':      function (_e, t) { nym().onNewPMRecipientInput(t.value); },
        'onNewPMRecipientKeydown':    function (e)    { nym().onNewPMRecipientKeydown(e); },
        'startNewPMFromModal':        function () { nym().startNewPMFromModal(); },
        'openNewPMModal':             function () { nym().openNewPMModal(); },
        'closeReportModal':           function () { nym().closeReportModal(); },
        'submitReport':               function () { nym().submitReport(); },

        'addPollOption':              function () { window.addPollOption(); },
        'removePollOption':           function (_e, t) { window.removePollOption(t); },
        'submitPoll':                 function () { window.submitPoll(); },

        'cancelDevNsec':              function () { window.cancelDevNsec(); },
        'verifyDevNsec':              function () { window.verifyDevNsec(); },

        'nostrLoginWithExtension':    function () { window.nostrLoginWithExtension(); },
        'nostrLoginStartRemoteSigner':function () { window.nostrLoginStartRemoteSigner(); },
        'nostrLoginConnectBunker':    function () { window.nostrLoginConnectBunker(); },
        'nostrLoginCopyBunkerURI':    function () { window.nostrLoginCopyBunkerURI(); },
        'nostrLoginCancelRemoteSigner': function () { window.nostrLoginCancelRemoteSigner(); },
        'nostrLoginWithNsec':         function () { window.nostrLoginWithNsec(); },

        'handleNickEditAvatarSelect': function (e) { window.handleNickEditAvatarSelect(e); },
        'triggerNickEditAvatarUpload':function () { window.triggerNickEditAvatarUpload(); },
        'removeNickEditAvatar':       function () { window.removeNickEditAvatar(); },
        'handleNickEditBannerSelect': function (e) { window.handleNickEditBannerSelect(e); },
        'triggerNickEditBannerUpload':function () { var i = byId('nickEditBannerInput'); if (i) i.click(); },
        'removeNickEditBanner':       function () { window.removeNickEditBanner(); },
        'updateBioCharCount':         function () { window.updateBioCharCount(); },
        'updateFieldCharCount':       function (_e, t) { window.updateFieldCharCount(t); },
        'toggleNsecVisibility':       function () { window.toggleNsecVisibility(); },
        'copyRevealedNsec':           function () { window.copyRevealedNsec(); },
        'togglePqRootVisibility':     function () { window.togglePqRootVisibility(); },
        'copyPqRoot':                 function () { window.copyPqRoot(); },
        'linkPqRoot':                 function () { window.linkPqRoot(); },
        'replacePqRoot':              function () { window.replacePqRoot(); },
        'randomizeNick':              function () { window.randomizeNick(); },
        'changeNick':                 function () { window.changeNick(); },

        'handleSetupAvatarSelect':    function (e) { window.handleSetupAvatarSelect(e); },
        'triggerSetupAvatarUpload':   function () { window.triggerSetupAvatarUpload(); },
        'removeSetupAvatar':          function () { window.removeSetupAvatar(); },
        'handleSetupBannerSelect':    function (e) { window.handleSetupBannerSelect(e); },
        'triggerSetupBannerUpload':   function () { var i = byId('setupBannerInput'); if (i) i.click(); },
        'removeSetupBanner':          function () { window.removeSetupBanner(); },
        'updateSetupBioCharCount':    function () { window.updateSetupBioCharCount(); },
        'initializeNym':              function () { window.initializeNym(); },
        'switchSetupTab':             function (_e, t) { window.switchSetupTab(t.dataset.setupTab); },

        'selectWallpaper':            function (_e, t) { window.selectWallpaper(t.dataset.wallpaper); },
        'triggerWallpaperUpload':     function () { window.triggerWallpaperUpload(); },
        'handleWallpaperUpload':      function (e) { window.handleWallpaperUpload(e); },
        'selectMessageLayout':        function (_e, t) { window.selectMessageLayout(t.dataset.layout); },
        'selectChatView':             function (_e, t) { window.selectChatView(t.dataset.view); },
        'resetColumnView':            function () { window.resetColumnView(); },
        'previewTextSize':            function (_e, t) { window.previewTextSize(t.value); },
        'commitTextSize':             function (_e, t) { window.commitTextSize(t.value); },
        'resetTextSize':              function () { window.resetTextSize(); },
        'toggleLowDataModeFromStats': function (e) { window.toggleLowDataModeFromStats(e); },
        'toggleRelayTransportFromStats': function () { window.toggleRelayTransportFromStats(); },
        'useDirectRelaysFromStats': function () { window.useDirectRelaysFromStats(); },
        'onTransparencyChange':       function (_e, t) { window.onTransparencyChange(t.value); },
        'onColumnsWallpaperChange':   function (_e, t) { window.onColumnsWallpaperChange(!!t.checked); },
        'addBlockedKeyword':          function () { nym().addBlockedKeyword(); },
        'executeSettingsTransfer':    function () { nym().executeSettingsTransfer(); },
        'clearLocalStorageCache':     function () { window.clearLocalStorageCache(); },
        'resetSettings':              function () { window.resetSettings(); },
        'deleteAccountAndWipe':       function () { window.deleteAccountAndWipe(); },
        'onSettingFieldChange':       function (_e, t) { window.onSettingFieldChange(t); },
        'onAutoEphemeralChange':      function (_e, t) { window.onAutoEphemeralChange(t); },

        'restorePurchasesFromInput':  function () {
            var i = byId('recoveryCodeInput');
            nym().restorePurchases(i ? i.value : '');
        },
        'switchShopTab':              function (e, t) { nym().switchShopTab(t.dataset.shopTab, e); },

        'closeZapModal':              function () { nym().closeZapModal(); },
        'openLnInvoice':              function (e, t) {
            e.stopPropagation();
            var card = t.closest('[data-ln-invoice]');
            if (card) nym().openInvoiceCard(card.getAttribute('data-ln-invoice'));
        },
        'copyZapInvoice':             function (e, node) { nym().copyZapInvoice(node); },
        'openInWallet':               function () { nym().openInWallet(); },
        'manualCheckPayment':         function () { nym().manualCheckPayment(); },

        'botSetTier':                 function (_e, t) { nym().botSetTier(t.dataset.tier); },
        'openBotModelModal':          function () { nym().openBotModelModal(); },
        'botSelectModel':             function (_e, t) { nym()._botSelectModel(t.dataset.model || ''); },
        'botPickGenerator':           function (_e, t) { nym()._botPickGenerator(t.dataset.generator || '', t.dataset.res || ''); },
        'botRetryPM':                 function (_e, t) { nym()._botRetryPM(t.dataset.retryId || ''); },
        'pmLongToggle':               function (e, t) { if (e && e.stopPropagation) e.stopPropagation(); nym()._pmLongToggle(t); },
        'openBotCreditsModal':        function () { nym().openBotCreditsModal(); },
        'openBotAnonModal':           function () { nym().openBotAnonModal(); },
        'botRunStop':                 function (_e, t) { nym().botRunStop(t.dataset.runId || ''); },
        'botRunSteer':                function (_e, t) { nym().botRunOpenSteer(t.dataset.runId || ''); },
        'botRunCapStart':             function (_e, t) { nym().botRunCapStart(t.dataset.runId || ''); },
        'botRunCapAlways':            function (_e, t) { nym().botRunCapAlways(t.dataset.runId || ''); },
        'botRunCapWait':              function (_e, t) { nym().botRunCapWait(t.dataset.runId || ''); },
        'botRunRetry':                function (_e, t) { nym().botRunRetry(t.dataset.runId || ''); },
        'botRunSendSteer':            function (_e, t) { nym().botRunSendSteerNote(t.dataset.runId || ''); },
        'botRunStopAll':              function () { nym().botRunStopAll(); },
        'botAnonToggle':              function (_e, t) { nym().botAnonToggleFromModal(t.checked); },
        'botAnonMove':                function () { nym().botAnonMoveFromModal(); },
        'botAnonRotate':              function () { nym().botAnonRotateFromModal(); },

        'copyShareUrl':               function () { nym().copyShareUrl(); },

        'toggleNotificationsEnabled': function (_e, t) { nym().toggleNotificationsEnabled(t.checked); },
        'toggleGroupMentionsOnly':    function (_e, t) { nym().toggleGroupMentionsOnly(t.checked); },
        'toggleThreadMentionsOnly':   function (_e, t) { nym().toggleThreadMentionsOnly(t.checked); },
        'toggleNotifyFriendsOnly':    function (_e, t) { nym().toggleNotifyFriendsOnly(t.checked); },
        'onNotifSoundChange':         function (_e, t) { nym().setNotificationSound(t.value); },

        'reactionShowPicker':         function (_e, t) { nym().showReactionPicker(t.dataset.messageId, t); },
        'translateHoverMessage':      function (_e, t) { nym().translateHoverMessage(t); },
        'hoverBarAction':             function (_e, t) { nym().hoverBarAction(t); },
        'stopSeeding':                function (_e, t) { nym().stopSeeding(t.dataset.offerId); },
        'cancelTransfer':             function (_e, t) { nym().cancelTransfer(t.dataset.transferId); },
        'downloadTorrent':            function (_e, t) { nym().downloadTorrent(t.dataset.offerId); },
        'requestP2PFile':             function (_e, t) { nym().requestP2PFile(t.dataset.offerId); },
        'votePoll':                   function (_e, t) { nym().votePoll(t.dataset.pollId, parseInt(t.dataset.optionIndex, 10)); },
        'showPollVoters':             function (e, t) { nym().showPollVotersModal(t.dataset.pollId, t, e); },
        'expandVideoFromContainer':   function (e, t) {
            e.stopPropagation();
            if (Date.now() < (window._nymMediaClickSuppressUntil || 0)) return;
            var v = t.previousElementSibling;
            var source = v && v.querySelector && v.querySelector('source');
            var src = (v && v.dataset && v.dataset.blobSrc)
                || (v && v.currentSrc)
                || (source && source.src)
                || t.dataset.videoSrc;
            nym().expandVideo(src);
        },
        'channelLink':                function (e, t) {
            e.preventDefault();
            e.stopPropagation();
            nym().handleChannelLink(t.dataset.channelRef, e);
            return false;
        },
        'openNostrRef':               function (e, t) {
            if (e && e.preventDefault) e.preventDefault();
            if (e && e.stopPropagation) e.stopPropagation();
            nym().openNostrRef(t && t.dataset ? t.dataset.nostrRef : '', e);
            return false;
        },
        'jumpToNostrRef':             function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            var card = t && typeof t.closest === 'function' ? t.closest('[data-nostr-event-id]') : null;
            nym().jumpToNostrRef(card ? card.getAttribute('data-nostr-event-id') : '');
        },
        'openNostrProfileCard':       function (e, t) {
            if (e && e.preventDefault) e.preventDefault();
            if (e && e.stopPropagation) e.stopPropagation();
            nym().openNostrProfileCard(t && t.dataset ? t.dataset.nostrPubkey : '', e);
            return false;
        },
        'refreshPqDiagnostics':       function (e, t) { nym().refreshPqDiagnostics(); },
        'copyPqDiagnostics':          function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            nym().copyPqDiagnostics();
        },
        'copyNostrEventRef':          function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            nym().copyNostrEventRef(t && t.dataset ? t.dataset.nostrCopy : '', t);
        },
        'openEventDetails':           function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            nym().openEventDetails(t && t.dataset ? t.dataset.eventId : '');
        },
        'closeEventDetails':          function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            nym().closeEventDetails();
        },
        'showFullTimestamp':          function (e, t) {
            if (e && e.stopPropagation) e.stopPropagation();
            var n = nym();
            var full = '';
            var msgEl = t && t.closest ? t.closest('[data-timestamp]') : null;
            if (msgEl && msgEl.dataset && msgEl.dataset.timestamp && typeof n._formatFullTimestamp === 'function') {
                full = n._formatFullTimestamp(parseInt(msgEl.dataset.timestamp));
            }
            if (!full) full = (t && t.dataset && t.dataset.fullTime) || (t && t.getAttribute && t.getAttribute('title')) || '';
            if (full) n.showTimestampPopup(t, full);
        },
        'showVerificationInfo':       function (e, t) {
            if (e && e.preventDefault) e.preventDefault();
            if (e && e.stopPropagation) e.stopPropagation();
            nym().showVerificationPopup(t, t && t.dataset && t.dataset.verified);
            return false;
        },
        'showPqInfo':                 function (e, t) {
            if (e && e.preventDefault) e.preventDefault();
            if (e && e.stopPropagation) e.stopPropagation();
            nym().showPqPopup(t, t && t.dataset && t.dataset.pq);
            return false;
        },
        'codeBlockCopy':              function (_e, t) {
            try {
                var code = t.dataset.code;
                if (!code) return;
                var text = decodeURIComponent(escape(atob(code)));
                navigator.clipboard.writeText(text).then(function () {
                    t.textContent = 'Copied!';
                    setTimeout(function () { t.textContent = 'Copy'; }, 1500);
                }).catch(function () {});
            } catch (e) {}
        },
        'dismissShopSuccess':         function () { nym().dismissShopSuccess(); },
        'cancelUpload':               function () { nym().cancelUpload(); },

        // Target pubkey lives on nym().contextMenuData, set when the menu was opened.
        'kickMemberFromContext':      function () {
            var d = nym().contextMenuData;
            if (d && d.pubkey) nym().kickFromGroup(d.pubkey);
        },
        'banMemberFromContext':       function () {
            var d = nym().contextMenuData;
            if (!d || !d.pubkey) return;
            window.showAppConfirm('Ban this user from the group? They cannot be re-invited unless an owner or moderator unbans them.', { danger: true, okLabel: 'Ban' }).then(function (ok) {
                if (ok) nym().banFromGroup(d.pubkey);
            });
        },
        'addModFromContext':          function () {
            var d = nym().contextMenuData;
            if (d && d.pubkey) nym().promoteModerator(d.pubkey);
        },
        'removeModFromContext':       function () {
            var d = nym().contextMenuData;
            if (d && d.pubkey) nym().revokeModerator(d.pubkey);
        },
        'addAdminFromContext':        function () {
            var d = nym().contextMenuData;
            if (d && d.pubkey) nym().promoteAdmin(d.pubkey);
        },
        'removeAdminFromContext':     function () {
            var d = nym().contextMenuData;
            if (d && d.pubkey) nym().revokeAdmin(d.pubkey);
        },
        'addToGroupFromContext':      function () {
            var n = nym();
            var d = n.contextMenuData;
            n.closeContextMenu();
            if (d && d.pubkey) n.startGroupFromPM(d.pubkey);
        },
        'transferOwnerFromContext':   function () {
            var d = nym().contextMenuData;
            if (!d || !d.pubkey) return;
            window.showAppConfirm('Transfer group ownership to this user? You will lose owner privileges.', { danger: true, okLabel: 'Transfer' }).then(function (ok) {
                if (ok) nym().transferOwner(d.pubkey);
            });
        },
        'deleteMessageFromContext':   function () {
            var n = nym();
            var d = n.contextMenuData;
            if (!d || !d.messageId) { n.closeContextMenu(); return; }
            var isOwn = d.pubkey === n.pubkey;
            n.closeContextMenu();
            if (isOwn) {
                window.showAppConfirm('Are you sure you want to delete this message? This will send a deletion request to relays.', { danger: true, okLabel: 'Delete' }).then(function (ok) {
                    if (!ok) return;
                    n.publishDeletionEvent(d.messageId, n.inPMMode ? 1059 : n.channelWire(n.currentGeohash).kind).then(function (sent) {
                        if (sent !== false) n.displaySystemMessage('Deletion request sent to relays');
                    });
                });
            } else if (n.inPMMode && n.currentGroup) {
                window.showAppConfirm("Delete this member's message for everyone in the group?", { danger: true, okLabel: 'Delete' }).then(function (ok) {
                    if (ok) n.modDeleteGroupMessage(d.messageId, d.pubkey);
                });
            }
        },

        'closeGroupContextMenu':      function () { nym().closeGroupContextMenu(); },
        'groupCtxEditName':           function () { nym().groupCtxEditName(); },
        'groupCtxEditDescription':    function () { nym().groupCtxEditDescription(); },
        'groupCtxChangeBanner':       function () { nym().groupCtxChangeBanner(); },
        'groupCtxRemoveBanner':       function () { nym().groupCtxRemoveBanner(); },
        'groupCtxChangeAvatar':       function () { nym().groupCtxChangeAvatar(); },
        'groupCtxRemoveAvatar':       function () { nym().groupCtxRemoveAvatar(); },
        'groupCtxAddMembers':         function () { nym().groupCtxAddMembers(); },
        'groupCtxCopyInviteLink':     function () { nym().groupCtxCopyInviteLink(); },
        'groupCtxShareGroup':         function () { nym().groupCtxShareGroup(); },
        'openShareScanner':           function () { nym().openShareScanner(); },
        'shareOwnProfile':            function () { nym().shareProfile(nym().pubkey); },
        'openShareApp':               function () { if (typeof window.closeModal === 'function' && document.getElementById('aboutModal')) window.closeModal('aboutModal'); nym().openShareApp(); },
        'shareRunAction':             function (_e, t) { nym().shareRunAction(t.dataset.shareAction); },
        'joinGroupFromInvite':        function (_e, t) { nym().handleGroupInviteFromUrl(t.dataset.invite); },
        'groupCtxToggleInvites':      function () { nym().groupCtxToggleInvites(); },
        'groupCtxToggleShareHistory': function () { nym().groupCtxToggleShareHistory(); },
        'groupCtxToggleInviteJoin':   function () { nym().groupCtxToggleInviteJoin(); },
        'groupCtxResetInviteLink':    function () { nym().groupCtxResetInviteLink(); },
        'groupCtxTransferOwner':      function () { nym().groupCtxTransferOwner(); },
        'groupCtxLeave':              function () { nym().groupCtxLeave(); },
        'groupCtxUnban':              function (e, t) {
            e.stopPropagation();
            if (t && t.dataset.pubkey) nym().groupCtxUnban(t.dataset.pubkey);
        },
        'groupCtxMemberClick':        function (_e, t) {
            nym()._openMemberFromGroupCtx(t.dataset.pubkey, t.dataset.nym);
        },
        'ctxBack':                    function () { nym().ctxBackToGroup(); },

        'newGroupPickAvatar':         function () { nym().newGroupPickAvatar(); },
        'newGroupPickBanner':         function () { nym().newGroupPickBanner(); },

        'groupImgError':              function (_e, t) {
            if (t.complete && t.naturalHeight > 0) return;
            var wrap = t.parentElement;
            if (!wrap) return;
            wrap.classList.remove('has-image');
            wrap.classList.add('group-img-fallback');
            wrap.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>';
        },

        'errorHideElement':           function (_e, t) { t.style.display = 'none'; },

        'removeElementById':          function (_e, t) {
            var el = byId(t.dataset.removeId);
            if (el) el.remove();
        },

        'purchaseItem':               function (_e, t) { nym().purchaseItem(t.dataset.itemId); },
        'activateMessageStyle':       function (_e, t) { nym().activateMessageStyle(t.dataset.itemId); },
        'activateFlair':              function (_e, t) { nym().activateFlair(t.dataset.itemId); },
        'activateAvatarRing':         function (_e, t) { nym().activateAvatarRing(t.dataset.itemId); },
        'activateCosmetic':           function (_e, t) { nym().activateCosmetic(t.dataset.itemId); },
        'activateSupporter':          function () { nym().activateSupporter(); },
        'promptTransferShopItem':     function (_e, t) { nym().promptTransferShopItem(t.dataset.itemId); },
        'executeTransferShopItem':    function (_e, t) { nym().executeTransferShopItem(t.dataset.itemId); },
        'promptGiftShopItem':         function (_e, t) { nym().promptGiftShopItem(t.dataset.itemId); },
        'executeGiftShopItem':        function (_e, t) { nym().executeGiftShopItem(t.dataset.itemId); },
        'copyTextFromData':           function (_e, t) {
            try {
                navigator.clipboard.writeText(t.dataset.copyText || '').then(function () {
                    var orig = t.textContent;
                    t.textContent = 'Copied!';
                    setTimeout(function () { t.textContent = orig; }, 1500);
                }).catch(function () {});
            } catch (e) {}
        },
        'acceptSettingsTransfer':     function (_e, t) { nym().acceptSettingsTransfer(t.dataset.eventId); },
        'rejectSettingsTransfer':     function (_e, t) { nym().rejectSettingsTransfer(t.dataset.eventId); },

        'selectSpecificAutocomplete': function (_e, t) {
            nym().selectSpecificAutocomplete(t.dataset.acNym, t.dataset.acPubkey);
        },
        'selectSpecificEmojiAutocomplete': function (_e, t) {
            nym().selectSpecificEmojiAutocomplete(t.dataset.emoji);
        },
        'selectChannelAutocompleteItem': function (_e, t) {
            nym().selectChannelAutocompleteItem(t.dataset.channelName);
        },
        'selectKaomoji': function (_e, t) {
            nym().selectKaomoji(t.dataset.kaomoji);
        },

        'unblockChannelFromSettings': function (_e, t) { nym().unblockChannelFromSettings(t.dataset.channelKey); },
        'unhideChannelFromSettings':  function (_e, t) { nym().unhideChannelFromSettings(t.dataset.channelKey); },
        'unfavoriteChannelFromSettings': function (_e, t) { nym().unfavoriteChannelFromSettings(t.dataset.channelKey); },

        'openPMItem':                 function (_e, t) { nym().openPM(t.dataset.nym, t.dataset.pubkey); },
        'openGroupItem':              function (_e, t) { nym().openGroup(t.dataset.groupId); },
        // This fires instead of the row's open action, but the row's own click listener in sidebar-sections.js needs suppressing.
        'sidebarRowMenu':             function (e, t) {
            e.preventDefault();
            e.stopPropagation();
            var row = t.closest('.pm-item, .channel-item');
            if (!row) return;
            var n = nym();
            var items = n._buildSidebarMenuItems(row);
            if (!items || !items.length) return;
            var r = t.getBoundingClientRect();
            n._showSidebarActionMenu(items, r.left + r.width / 2, r.bottom);
        },

        'removeNewPMRecipient':       function (_e, t) { nym().removeNewPMRecipient(t.dataset.pubkey); }
    });
})();

(function () {
    var vv = window.visualViewport;
    if (!vv) return;
    var root = document.documentElement;
    var raf = 0;
    var base = 0;
    function typing() {
        var a = document.activeElement;
        if (!a || a === document.body) return false;
        if (a.isContentEditable) return true;
        var tag = a.tagName;
        if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (tag !== 'INPUT') return false;
        return !/^(button|checkbox|radio|range|color|file|image|reset|submit|hidden)$/i.test(a.type || '');
    }
    function update() {
        raf = 0;
        var gap = Math.max(0, Math.round(window.innerHeight - vv.height));
        if (!typing()) base = gap;
        var inset = Math.max(0, gap - base);
        root.style.setProperty('--keyboard-inset', inset + 'px');
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(update); }
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    document.addEventListener('focusin', schedule, true);
    document.addEventListener('focusout', schedule, true);
    update();
})();
