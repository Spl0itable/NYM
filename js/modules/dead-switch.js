(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const DAY = 86400;
    const PERIODS = [7, 14, 30, 60, 90, 180];
    const DEFAULT_PERIOD = 30;
    const MAX_CHATS = 10;
    const MAX_TEXT = 4000;
    const CHECK_EVERY_S = 3600;
    const RESIGN_LOCAL_S = DAY;
    const RESIGN_SIGNER_S = 7 * DAY;
    const KEY = 'nym_deadman';

    const isInt = (n) => typeof n === 'number' && Number.isInteger(n);

    function chatOk(c) {
        if (!c || typeof c !== 'object' || typeof c.k !== 'string') return false;
        if (c.t === 'dm') return /^[0-9a-f]{64}$/.test(c.k);
        return c.t === 'group' && c.k.length > 0 && c.k.length <= 128;
    }

    function cleanChats(list) {
        const seen = new Set();
        const out = [];
        for (const c of Array.isArray(list) ? list : []) {
            if (!chatOk(c) || seen.has(c.t + c.k) || out.length >= MAX_CHATS) continue;
            seen.add(c.t + c.k);
            out.push({ t: c.t, k: c.k });
        }
        return out;
    }

    function noteJson(text, chats) {
        return JSON.stringify({ v: 1, text: String(text || '').slice(0, MAX_TEXT), chats: cleanChats(chats) });
    }

    function noteParse(json) {
        try {
            const o = JSON.parse(json);
            if (!o || o.v !== 1) return null;
            return { text: typeof o.text === 'string' ? o.text.slice(0, MAX_TEXT) : '', chats: cleanChats(o.chats) };
        } catch (_) { return null; }
    }

    function fromServer(raw) {
        if (!raw || typeof raw !== 'object' || (raw.status !== 'armed' && raw.status !== 'fired')) return null;
        if (!isInt(raw.due) || !isInt(raw.period) || !isInt(raw.rev)) return null;
        return {
            status: raw.status, period: raw.period, due: raw.due, rev: raw.rev,
            signedAt: isInt(raw.signedAt) ? raw.signedAt : 0, firedAt: isInt(raw.firedAt) ? raw.firedAt : 0,
            data: raw.data === true, devices: raw.devices === true, count: isInt(raw.count) ? raw.count : 0,
            note: typeof raw.note === 'string' ? raw.note : ''
        };
    }

    function wantsCheckIn(i) {
        if (!i || !i.pubkey || !i.visible || !i.online || i.busy) return false;
        return !isInt(i.last) || i.now - i.last >= CHECK_EVERY_S || i.last > i.now;
    }

    function needsResign(sw, nextDue, o) {
        if (!sw || (!sw.count && !sw.devices)) return false;
        if (sw.count && !(o && o.local)) return false;
        if (o && isInt(o.loginAt) && sw.signedAt <= o.loginAt) return true;
        return nextDue - sw.signedAt >= (o && o.local ? RESIGN_LOCAL_S : RESIGN_SIGNER_S);
    }

    function formError(f) {
        if (!PERIODS.includes(f.period)) return 'Choose how long to wait.';
        if (!f.message && !f.data && !f.devices) return 'Choose what the switch should do.';
        if (f.message && !String(f.text || '').trim()) return 'Write the message to send.';
        if (f.message && String(f.text).trim().startsWith('/')) return "Commands can't be sent by the switch.";
        if (f.message && !cleanChats(f.chats).length) return 'Pick at least one chat to send it to.';
        return '';
    }

    G.NymDeadSwitch = {
        DAY, PERIODS, DEFAULT_PERIOD, MAX_CHATS, MAX_TEXT, CHECK_EVERY_S, RESIGN_LOCAL_S, RESIGN_SIGNER_S, KEY,
        cleanChats, noteJson, noteParse, fromServer, wantsCheckIn, needsResign, formError
    };
})();
