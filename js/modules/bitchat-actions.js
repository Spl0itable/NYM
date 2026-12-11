(function () {
    const G = (typeof self !== 'undefined' ? self : window);
    const HUG = '\u{1FAC2}';
    const FISH = '\u{1F41F}';
    const TROUT = ' around a bit with a large trout';
    const ACTOR_MAX = 50;
    const TARGET_MAX = 32;
    const BLANK = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]/;

    const stripSuffix = (name) => String(name == null ? '' : name).replace(/#[0-9a-f]{4}$/i, '');

    function nameToken(token, max) {
        if (token === 'you') return true;
        if (!token || Array.from(token).length > max) return false;
        if (BLANK.test(token) || !/\S/.test(token)) return false;
        const lower = token.toLowerCase();
        return !lower.includes('://') && !lower.includes('www.') && !lower.includes('http');
    }

    function segment(kind, pre, target, post) {
        return { kind, target, pre, post, text: pre + target + post };
    }

    function parse(content, ctx) {
        const c = ctx || {};
        if (typeof content !== 'string') return null;
        const s = content.trim();
        if (s.length < 5 || !s.startsWith('* ') || !s.endsWith(' *')) return null;
        if (c.sender == null) return null;
        const actor = stripSuffix(c.sender);
        if (!nameToken(actor, ACTOR_MAX) || actor === 'you') return null;
        const inner = s.slice(2, -2);
        const hugPrefix = HUG + ' ' + actor + ' hugs ';
        if (inner.startsWith(hugPrefix)) {
            const target = inner.slice(hugPrefix.length);
            return nameToken(target, TARGET_MAX) ? segment('hug', 'hugs ', target, ' ' + HUG) : null;
        }
        const slapPrefix = FISH + ' ' + actor + ' slaps ';
        if (inner.startsWith(slapPrefix) && inner.endsWith(TROUT) && inner.length > slapPrefix.length + TROUT.length) {
            const target = inner.slice(slapPrefix.length, inner.length - TROUT.length);
            return nameToken(target, TARGET_MAX) ? segment('slap', 'slaps ', target, TROUT + ' ' + FISH) : null;
        }
        if (c.isPM && inner === actor + ' took a screenshot') return segment('screenshot', 'took a screenshot', '', '');
        return null;
    }

    function mentions(target, ctx) {
        const c = ctx || {};
        const t = String(target == null ? '' : target);
        if (t === 'you') return !!c.isPM;
        const me = stripSuffix(c.me);
        if (!me) return false;
        const lower = t.toLowerCase();
        if (lower === me.toLowerCase()) return true;
        return !!c.suffix && lower === (me + '#' + c.suffix).toLowerCase();
    }

    function targetsMe(content, ctx) {
        const c = ctx || {};
        const me = stripSuffix(c.me);
        if (!me || typeof content !== 'string') return false;
        const s = content.trim();
        if (s.length < 5 || !s.startsWith('* ') || !s.endsWith(' *')) return false;
        let inner = s.slice(2, -2);
        let lead, verb;
        if (inner.startsWith(HUG + ' ')) { lead = HUG + ' '; verb = ' hugs '; }
        else if (inner.startsWith(FISH + ' ') && inner.endsWith(TROUT)) { lead = FISH + ' '; verb = ' slaps '; inner = inner.slice(0, -TROUT.length); }
        else return false;
        const lower = inner.toLowerCase();
        const names = [me];
        if (c.suffix) names.push(me + '#' + c.suffix);
        for (const name of names) {
            const tail = (verb + name).toLowerCase();
            if (!lower.endsWith(tail)) continue;
            const actor = inner.slice(lead.length, inner.length - tail.length);
            if (actor && actor !== 'you' && nameToken(actor, ACTOR_MAX) && nameToken(inner.slice(inner.length - name.length), TARGET_MAX)) return true;
        }
        return false;
    }

    function resolve(target, ctx) {
        const c = ctx || {};
        const t = String(target == null ? '' : target);
        if (!t || t === 'you') return null;
        const hex = (h) => (h && !h.ambiguous && typeof h.pubkey === 'string' && /^[0-9a-f]{64}$/i.test(h.pubkey)) ? h.pubkey.toLowerCase() : null;
        const m = /^(.+)#([0-9a-f]{4})$/i.exec(t);
        if (m) return typeof c.bySuffix === 'function' ? hex(c.bySuffix(m[1], m[2].toLowerCase())) : null;
        const NP = G.NymNickParse;
        return NP && Array.isArray(c.participants) ? hex(NP.resolveMention(t, '', c.participants)) : null;
    }

    function chip(pubkey, name, esc, cls) {
        const m = /^(.+)#([0-9a-f]{4})$/i.exec(name);
        const base = m ? m[1] : name;
        const tail = m ? '<span class="nym-suffix">#' + esc(m[2]) + '</span>' : '';
        return '<span class="' + cls + '" data-mention-pubkey="' + esc(pubkey) + '"><bdi>' + esc(base) + '</bdi>' + tail + '</span>';
    }

    function textHtml(parsed, esc) {
        if (!parsed) return '';
        const target = parsed.targetPubkey ? chip(parsed.targetPubkey, parsed.target, esc, 'nm-mention') : esc(parsed.target);
        return esc(parsed.pre) + target + esc(parsed.post);
    }

    function build(kind, actor, target) {
        if (kind === 'hug') return '* ' + HUG + ' ' + actor + ' hugs ' + target + ' *';
        if (kind === 'slap') return '* ' + FISH + ' ' + actor + ' slaps ' + target + TROUT + ' *';
        return null;
    }

    G.NymBitchatActions = { parse, mentions, build, stripSuffix, targetsMe, resolve, textHtml, chip };
})();
