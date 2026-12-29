(function () {
    const VERSION_URL = '/version.json';
    const TRIED_KEY = 'nym_update_tried';
    const STAMP = /^[0-9a-f]{8,64}$/;
    const CHECK_MS = 30 * 60 * 1000;
    const MIN_GAP_MS = 60 * 1000;
    const RETRY_MS = 10 * 60 * 1000;
    const SNOOZE_MS = 24 * 60 * 60 * 1000;
    const CALL_POLL_MS = 5 * 1000;
    const FETCH_MS = 15 * 1000;
    const LEAVE_MS = 8 * 1000;

    const root = document.documentElement;
    const bar = document.getElementById('updateBanner');
    const reloadBtn = document.getElementById('updateBannerReload');
    const closeBtn = document.getElementById('updateBannerClose');
    const meta = document.querySelector('meta[name="nym-build"]');
    const loaded = meta && STAMP.test(meta.content || '') ? meta.content : '';
    if (!bar || !reloadBtn || !closeBtn || !loaded) return;

    let remote = '';
    let snoozed = '';
    let snoozedAt = 0;
    let checkedAt = 0;
    let asking = null;
    let callTimer = null;
    let leaving = false;

    function tried() {
        try {
            const t = JSON.parse(sessionStorage.getItem(TRIED_KEY) || 'null');
            return t && t.id === remote && Date.now() - t.at < RETRY_MS;
        } catch (_) {
            return false;
        }
    }

    function wanted() {
        if (!remote || remote === loaded) return false;
        if (snoozed === remote && Date.now() - snoozedAt < SNOOZE_MS) return false;
        return !tried();
    }

    function inCall() {
        const n = window.nym;
        return !!(n && (n.activeCall || n.incomingCall || n._callStarting));
    }

    function measure() {
        const h = bar.hidden ? 0 : Math.ceil(bar.getBoundingClientRect().height);
        root.style.setProperty('--update-bar', h + 'px');
        root.classList.toggle('has-update-bar', h > 0);
    }

    function render() {
        clearTimeout(callTimer);
        callTimer = null;
        let show = leaving || wanted();
        if (show && !leaving) {
            callTimer = setTimeout(render, CALL_POLL_MS);
            show = !inCall();
        }
        if (bar.hidden === show) {
            bar.hidden = !show;
            measure();
        }
    }

    async function latest() {
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), FETCH_MS);
        try {
            const resp = await fetch(VERSION_URL, { cache: 'no-store', credentials: 'same-origin', signal: stop.signal });
            const doc = resp.ok ? await resp.json() : null;
            return doc && STAMP.test(doc.build || '') ? doc.build : '';
        } catch (_) {
            return '';
        } finally {
            clearTimeout(timer);
        }
    }

    function check(force) {
        if (asking) return asking;
        if (leaving || navigator.onLine === false || (!force && Date.now() - checkedAt < MIN_GAP_MS)) {
            render();
            return Promise.resolve();
        }
        checkedAt = Date.now();
        asking = latest().then((id) => {
            asking = null;
            if (id) remote = id;
            render();
        });
        return asking;
    }

    async function dropPacks() {
        if (typeof caches === 'undefined') return;
        for (const name of await caches.keys()) {
            const cache = await caches.open(name);
            for (const req of await cache.keys()) {
                if (new URL(req.url).pathname.startsWith('/i18n/')) await cache.delete(req);
            }
        }
    }

    async function reload() {
        if (leaving) return;
        const n = window.nym;
        if (inCall()) {
            render();
            return;
        }
        leaving = true;
        reloadBtn.disabled = true;
        closeBtn.disabled = true;
        bar.setAttribute('aria-busy', 'true');
        try { sessionStorage.setItem(TRIED_KEY, JSON.stringify({ id: remote, at: Date.now() })); } catch (_) { }
        try {
            if (n && n.pubkey && typeof n._acctBeforeReload === 'function') {
                await Promise.race([n._acctBeforeReload(), new Promise((r) => setTimeout(r, LEAVE_MS))]);
            }
        } catch (_) { }
        try { await Promise.race([dropPacks(), new Promise((r) => setTimeout(r, 2000))]); } catch (_) { }
        location.reload();
    }

    reloadBtn.addEventListener('click', reload);
    closeBtn.addEventListener('click', () => {
        snoozed = remote;
        snoozedAt = Date.now();
        render();
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(bar);
    else window.addEventListener('resize', measure);

    const visible = () => document.visibilityState === 'visible';
    document.addEventListener('visibilitychange', () => { if (visible()) check(); });
    window.addEventListener('pageshow', (e) => { if (e.persisted) check(true); });
    window.addEventListener('online', () => check());
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('controllerchange', () => check(true));
    setInterval(() => { if (visible()) check(); }, CHECK_MS);
    window.addEventListener('load', () => check(true));

    window.nymUpdate = { check, get loaded() { return loaded; }, get remote() { return remote; } };
})();
