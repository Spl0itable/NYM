(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const RX_FORMAT_TRIGGERS = /[^\x20-\x7E\n]|[*_~`#>@:;/\\&<>"|]/;
    const RX_BLOCK_TRIGGER = /^[ \t]*(?:[-*]|\d{1,9}\.) \S/m;
    const SPOILER_MASK = '\u2592\u2592\u2592\u2592';
    const SPOILER_LABEL = 'Spoiler, tap to reveal';
    const RX_SPOILER = /\|\|([^\s|](?:[^\n]*?[^\s|])??)\|\|/g;
    const RX_TIMESTAMP_RAW = /<t:(-?\d{1,17})(?::([tTdDfFR]))?>/g;
    const RX_TIMESTAMP_ESC = /&lt;t:(-?\d{1,17})(?::([tTdDfFR]))?&gt;/g;
    const MAX_TS_SECONDS = 8640000000000;
    const RX_LIST_LINE = /^(\t| {2,})?([-*]|\d{1,9}\.) (\S.*)$/;
    const RX_SUBTEXT_LINE = /^-# (\S.*)$/;
    const BLOCK_TAGS = { ul: 1, ol: 1, li: 1, div: 1 };
    const BLOCK_START_LB = '(?<=<li>|<h[1-3]>|<\\/h[1-3]>|<div class="nm-subtext">|<\\/div>|<\\/ul>|<\\/ol>|<blockquote>|<\\/blockquote>)';
    const BLOCK_END_LA = '(?=<\\/li>|<\\/h[1-3]>|<h[1-3]>|<\\/div>|<div class="nm-subtext">|<ul>|<ol[ >]|<\\/blockquote>|<blockquote>)';
    const SMILEYS = {
        ':)': '\u{1F60A}', ':-)': '\u{1F60A}', ':(': '\u{1F622}', ':-(': '\u{1F622}',
        ':D': '\u{1F603}', ':P': '\u{1F61B}', ';)': '\u{1F609}', ';-)': '\u{1F609}',
        ':o': '\u{1F62E}', ':|': '\u{1F610}', '&lt;3': '\u2764\uFE0F', '/\\': '\u26A0\uFE0F'
    };
    const RX_SMILEY = new RegExp(`(<[^>]+>)|(^|\\s|${BLOCK_START_LB})(:-?\\)|:-?\\(|:D|:P|;-?\\)|:o|:O|:\\||&lt;3|\\/\\\\)(?=$|\\s|${BLOCK_END_LA})`, 'g');
    const GEOHASH = /^[0-9bcdefghjkmnpqrstuvwxyz]{1,12}$/;
    const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };

    function escapeHtml(text) {
        return String(text).replace(/[&<>"']/g, m => ESC[m]);
    }

    function safeUrl(url) {
        if (typeof url !== 'string') return '';
        const trimmed = url.replace(/[\u0000-\u0020\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u3000\ufeff]/g, '');
        return /^https?:\/\//i.test(trimmed) ? url : '';
    }

    const RX_LINK_HOST = /(?<![a-z0-9-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{1,59}))(?![a-z0-9])/g;
    const RX_LINK_IGNORABLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;
    const RX_LINK_DOTS = /[\u2024\u3002\uFE12\uFE52\uFF61]/g;
    const RX_LINK_MARKERS = /[*_~|`\\\u201C\u201D\u00AB\u00BB]/g;
    const RX_LINK_RUN = /[\p{L}\p{N}\p{M}.-]+/gu;
    const LINK_FILE_EXTS = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'md', 'mdx', 'py', 'ipynb', 'rb', 'php', 'kt', 'kts', 'swift', 'dart', 'go', 'cpp', 'hpp', 'cs', 'css', 'scss', 'sass', 'less', 'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'txt', 'csv', 'tsv', 'log', 'lock', 'sql', 'bash', 'zsh', 'bat', 'cmd', 'vue', 'svelte', 'lua', 'scala', 'exs', 'erl', 'hs', 'clj', 'gradle', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'tar', 'gz', 'tgz', 'exe', 'dll', 'dmg', 'apk', 'ipa', 'wasm', 'wav']);
    const RX_MD_LINK = /!?\[([^\[\]\n]*)\]\((?:&lt;((?:(?!&gt;)[^\s])+)&gt;|((?:[^\s()]|\([^\s()]*\))+))\)/g;
    const RX_URL_CANDIDATE = /(<[^>]+>)|(https?:\/\/(?:(?!&(?:lt|gt|quot);)[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9\u3001\u3002\u3008-\u3011\uFF01\uFF08\uFF09\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F\u2018\u2019\u201C\u201D\u00AB\u00BB\u2026])+)(?!__)/g;

    function unescapeHtml(text) {
        return String(text).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
    }

    function linkHost(url) {
        try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch (_) { return ''; }
    }

    function linkLabelText(label) {
        return String(label)
            .replace(RX_LINK_IGNORABLE, '')
            .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
            .replace(RX_LINK_DOTS, '.')
            .replace(RX_LINK_MARKERS, '')
            .trim()
            .toLowerCase();
    }

    function linkLabelDisguises(label, target) {
        const host = linkHost(target);
        const text = linkLabelText(label);
        if (!host || !text || /^https?:\/\//.test(text)) return true;
        const tld = host.slice(host.lastIndexOf('.') + 1);
        RX_LINK_HOST.lastIndex = 0;
        let m;
        while ((m = RX_LINK_HOST.exec(text)) !== null) {
            const named = m[1].replace(/^www\./, '');
            const ext = named.slice(named.lastIndexOf('.') + 1);
            if (LINK_FILE_EXTS.has(ext) && ext !== tld) continue;
            if (host !== named && !host.endsWith('.' + named)) return true;
        }
        const runs = text.replace(RX_LINK_HOST, ' ').match(RX_LINK_RUN) || [];
        return runs.some((run) => /\p{L}\.\p{L}/u.test(run) && /[^\x00-\x7F]/.test(run));
    }

    function trimLinkEnd(url) {
        let u = url;
        const count = (s, ch) => s.split(ch).length - 1;
        for (;;) {
            const last = u.charAt(u.length - 1);
            if (last === ';' && /&(?:[a-z]+|#[0-9]+|#x[0-9a-f]+);$/i.test(u)) break;
            if ('.,;:!?\''.indexOf(last) !== -1) { u = u.slice(0, -1); continue; }
            if (last === ')' && count(u, '(') < count(u, ')')) { u = u.slice(0, -1); continue; }
            if (last === ']' && count(u, '[') < count(u, ']')) { u = u.slice(0, -1); continue; }
            if (last === '}' && count(u, '{') < count(u, '}')) { u = u.slice(0, -1); continue; }
            break;
        }
        return u;
    }

    function proxied(url, base) {
        if (!base) return url;
        return `${base}?url=${encodeURIComponent(url)}`;
    }

    const VIDEO_TYPES = { mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', mov: 'video/mp4' };

    function fallbackAttr(url, ctx) {
        const mirrors = ctx.mediaFallbacks ? ctx.mediaFallbacks[url] : null;
        if (!mirrors || !mirrors.length) return '';
        const list = mirrors.map(m => proxied(m, ctx.proxyBase));
        return ` data-media-fallbacks="${escapeHtml(list.join('|'))}"`;
    }

    function mediaHeld(url, ctx) {
        return !!ctx.lowData && !(ctx.ldOpen && Object.prototype.hasOwnProperty.call(ctx.ldOpen, unescapeHtml(url)));
    }

    function heldMediaHtml(kind, url, ctx) {
        const t = ctx.ldText || {};
        const label = escapeHtml(kind === 'video' ? t.video || 'Video' : t.image || 'Picture');
        return `<button type="button" class="ld-media" data-action="ldLoadMedia" data-ld-kind="${kind}" data-ld-url="${url.replace(/"/g, '&quot;')}">`
            + `<span class="ld-media-icon">${kind === 'video' ? ONCE_ICONS.video : ONCE_ICONS.photo}</span>`
            + `<span class="ld-media-text"><span class="ld-media-label">${label}</span><span class="ld-media-hint">${escapeHtml(t.hint || 'Tap to load')}</span></span></button>`;
    }

    function mediaHtml(kind, url, ctx) {
        const src = proxied(url, ctx.proxyBase);
        const fb = fallbackAttr(url, ctx);
        if (kind === 'video') {
            const ext = (/\.(mp4|webm|ogg|mov)(?:\?|$)/i.exec(url) || [])[1];
            const type = VIDEO_TYPES[String(ext || '').toLowerCase()] || 'video/mp4';
            return `<span class="video-container" data-action="stopPropagation"${fb}><video controls playsinline webkit-playsinline preload="metadata" class="message-video"><source src="${src}" type="${type}"></video><button class="video-expand-btn" data-video-src="${src.replace(/"/g, '&quot;')}" data-action="expandVideoFromContainer">⛶</button></span>`;
        }
        return `<img src="${src}" alt="Image" class="msg-img" decoding="async" loading="lazy" data-action="expandImageFromData"${fb} />`;
    }

    const RX_MEDIA_NOTE = /((?:View-once (?:photo|video|voice message): )?)(https?:\/\/[^\s#<>"﷐-﷕]+|nymlocal:[A-Za-z0-9]{1,40})#(nym:[A-Za-z0-9=;:.\/_+-]+)/g;
    const NOTE_PLAY_SVG = '<svg class="nym-ico-play" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>'
        + '<svg class="nym-ico-pause" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';
    const ONCE_ICONS = {
        photo: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
        video: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="m22 8-6 4 6 4z"/></svg>',
        voice: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4"/></svg>',
    };

    function noteSrc(note, ctx) {
        return note.local ? '' : proxied(note.url, ctx.proxyBase);
    }

    function noteCommonAttrs(note, ctx) {
        const localId = note.local ? note.url.slice('nymlocal:'.length) : '';
        return ` data-src="${escapeHtml(noteSrc(note, ctx))}" data-raw="${escapeHtml(note.local ? '' : note.url)}"`
            + ` data-local-id="${escapeHtml(localId)}" data-mime="${escapeHtml(note.mime)}"`
            + ` data-dur="${note.duration == null ? '' : escapeHtml(String(note.duration))}"`;
    }

    function renderMediaNote(note, ctx) {
        const N = G.NymMediaNotes;
        if (note.bc && !note.local) {
            const kind = note.kind === 'voice' ? 'voice' : 'photo';
            const bc = note.bc;
            return `<span class="nym-once nym-bcmedia" data-nym-note="bcmedia" data-kind="${kind}" data-raw="${escapeHtml(note.url)}"`
                + ` data-mime="${escapeHtml(note.mime)}" data-size="${escapeHtml(String(note.size))}" data-key="${escapeHtml(bc.key)}"`
                + ` data-h="${escapeHtml(bc.cipherHash)}" data-p="${escapeHtml(bc.plainHash)}">`
                + `<button type="button" class="nym-once-open" data-action="nymBcMediaOpen">`
                + `<span class="nym-once-icon">${ONCE_ICONS[kind]}</span>`
                + `<span class="nym-once-text"><span class="nym-once-label">${kind === 'voice' ? 'Voice message' : 'Photo'}</span>`
                + `<span class="nym-once-state"></span></span></button></span>`;
        }
        if (note.once) {
            const kind = note.kind === 'round' ? 'video' : note.kind;
            return `<span class="nym-once" data-nym-note="once" data-kind="${kind}" data-once-id="${escapeHtml(note.onceId)}"`
                + ` data-key="${escapeHtml(note.key)}" data-nonce="${escapeHtml(note.nonce)}"${noteCommonAttrs(note, ctx)}>`
                + `<button type="button" class="nym-once-open" data-action="nymOnceOpen">`
                + `<span class="nym-once-icon">${ONCE_ICONS[kind] || ONCE_ICONS.photo}</span>`
                + `<span class="nym-once-text"><span class="nym-once-label">${escapeHtml(N.onceLabel(kind))}</span>`
                + `<span class="nym-once-state">Tap to view</span></span></button></span>`;
        }
        if (note.kind === 'photo' || note.kind === 'video') {
            const tag = note.kind === 'video'
                ? `<video class="message-video nym-local-media" controls playsinline preload="metadata"></video>`
                : `<img class="msg-img nym-local-media" alt="Image" decoding="async">`;
            return `<span class="nym-local" data-nym-note="${note.kind}"${noteCommonAttrs(note, ctx)}>${tag}</span>`;
        }
        if (note.kind === 'round') {
            const src = noteSrc(note, ctx);
            const clock = note.duration == null ? '' : N.formatClock(note.duration);
            const held = !!src && !!ctx.lowData;
            return `<span class="nym-round${held ? ' ld-held' : ''}" data-nym-note="round"${noteCommonAttrs(note, ctx)}>`
                + `<video class="nym-round-video" muted loop playsinline autoplay preload="metadata"${src && !held ? ` src="${escapeHtml(src)}"` : ''}></video>`
                + `<span class="nym-round-badge" aria-hidden="true">${clock}</span>`
                + `<button type="button" class="nym-round-hit" data-action="nymRoundToggle" aria-label="Play video note with sound"></button></span>`;
        }
        const levels = note.waveform && note.waveform.length ? note.waveform : new Array(N.LIMITS.waveformBars).fill(8);
        const bars = levels.map((v) => `<span class="nym-voice-bar h${Math.round(Math.max(0, Math.min(63, v)) / 63 * 15)}"></span>`).join('');
        const clock = note.duration == null ? '0:00' : N.formatClock(note.duration);
        return `<span class="nym-voice" data-nym-note="voice"${noteCommonAttrs(note, ctx)}>`
            + `<span class="nym-voice-row"><button type="button" class="nym-voice-play" data-action="nymVoiceToggle" aria-label="Play voice message">${NOTE_PLAY_SVG}</button>`
            + `<span class="nym-voice-wave" data-action="nymVoiceSeek" role="slider" tabindex="0" aria-label="Seek" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">${bars}</span>`
            + `<span class="nym-voice-time">${clock}</span>`
            + `<button type="button" class="nym-voice-speed" data-action="nymVoiceSpeed" aria-label="Playback speed">1×</button></span>`
            + `<span class="nym-voice-foot"><button type="button" class="nym-voice-tx" data-action="nymVoiceTranscribe">Transcribe</button>`
            + `<span class="nym-voice-transcript" hidden></span></span></span>`;
    }

    function proxiedEmoji(url, base) {
        if (!base) return url;
        return `${base}?emoji=1&url=${encodeURIComponent(url)}`;
    }

    function renderCustomEmojiImg(code, ctx) {
        const url = ctx.customEmojis ? ctx.customEmojis[code] : null;
        if (!url) return null;
        const safeUrl = escapeHtml(proxiedEmoji(url, ctx.proxyBase));
        const safeCode = escapeHtml(code);
        return `<img class="custom-emoji" src="${safeUrl}" alt=":${safeCode}:" data-tip="" data-tip-raw=":${safeCode}:" data-emoji-code="${safeCode}" width="30" height="30" decoding="async" loading="lazy" draggable="false">`;
    }

    function geohashValid(str) {
        return GEOHASH.test(String(str).toLowerCase());
    }

    function geohashLocation(geohash) {
        try {
            const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
            let latLo = -90, latHi = 90, lngLo = -180, lngHi = 180, isEven = true;
            for (let i = 0; i < geohash.length; i++) {
                const cd = BASE32.indexOf(geohash[i].toLowerCase());
                if (cd === -1) return '';
                for (let j = 4; j >= 0; j--) {
                    const bit = (cd & (1 << j)) ? 1 : 0;
                    if (isEven) {
                        const mid = (lngLo + lngHi) / 2;
                        if (bit) lngLo = mid; else lngHi = mid;
                    } else {
                        const mid = (latLo + latHi) / 2;
                        if (bit) latLo = mid; else latHi = mid;
                    }
                    isEven = !isEven;
                }
            }
            const lat = (latLo + latHi) / 2, lng = (lngLo + lngHi) / 2;
            const latStr = Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'N' : 'S');
            const lngStr = Math.abs(lng).toFixed(2) + '°' + (lng >= 0 ? 'E' : 'W');
            return `${latStr}, ${lngStr}`;
        } catch (_) { return ''; }
    }

    function b64uDecode(token) {
        let b64 = token.replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
    }

    function parseGroupInvite(token) {
        if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
        try {
            const obj = JSON.parse(b64uDecode(token));
            if (!obj || obj.v !== 1) return null;
            if (!/^([0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(obj.g || '')) return null;
            if (!/^[0-9a-f]{64}$/i.test(obj.a || '')) return null;
            obj.e = parseInt(obj.e, 10) || 0;
            return obj;
        } catch (_) { return null; }
    }

    function parseCallLinkToken(token) {
        if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
        try {
            const obj = JSON.parse(b64uDecode(token));
            if (!obj || obj.v !== 1) return null;
            if (!/^[0-9a-f]{16}$/.test(obj.i || '') || !/^[0-9a-f]{64}$/.test(obj.h || '') || !/^[0-9a-f]{32}$/.test(obj.s || '')) return null;
            if (obj.k !== 'audio' && obj.k !== 'video') return null;
            return obj;
        } catch (_) { return null; }
    }

    // NIP-19 entities and bare 64-hex ids at a word boundary outside URLs.
    const NOSTR_BECH32 = /(?<![\w/:.#=&?"'-])(nostr:)?((?:nevent|naddr|nprofile|note|npub)1[023456789acdefghjklmnpqrstuvwxyz]{20,})(?![\w-])(?![^<]*>)/gi;
    const NOSTR_HEX_ID = /(?<![\w/:.#=&?"'-])([0-9a-f]{64})(?![\w-])(?![^<]*>)/gi;

    // NIP-19 entities trip none of RX_FORMAT_TRIGGERS, so the fast path must check them separately.
    const NOSTR_TRIGGER = /(?:nevent|naddr|nprofile|note|npub)1[023456789acdefghjklmnpqrstuvwxyz]{20,}|[0-9a-f]{64}/i;

    const BTC_ICON = '<svg class="btc-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.638 14.904c-1.602 6.43-8.113 10.34-14.542 8.736C2.67 22.05-1.244 15.525.362 9.105 1.962 2.67 8.475-1.243 14.9.358c6.43 1.605 10.342 8.115 8.738 14.548v-.002zm-6.35-4.613c.24-1.59-.974-2.45-2.64-3.03l.54-2.153-1.315-.33-.525 2.107c-.345-.087-.705-.167-1.064-.25l.526-2.127-1.32-.33-.54 2.165c-.285-.067-.565-.132-.84-.2l-1.815-.45-.35 1.407s.975.225.955.236c.535.136.63.486.615.766l-1.477 5.92c-.075.166-.24.406-.614.314.015.02-.96-.24-.96-.24l-.66 1.51 1.71.426.93.242-.54 2.19 1.32.327.54-2.17c.36.1.705.19 1.05.273l-.51 2.154 1.32.33.545-2.19c2.24.427 3.93.257 4.64-1.774.57-1.637-.03-2.58-1.217-3.196.854-.193 1.5-.76 1.68-1.93h.01zm-3.01 4.22c-.404 1.64-3.157.75-4.05.53l.72-2.9c.896.23 3.757.67 3.33 2.37zm.41-4.24c-.37 1.49-2.662.735-3.405.55l.654-2.64c.744.18 3.137.524 2.75 2.084v.006z"/></svg>';
    const LN_TEXT = { title: 'Lightning invoice', amount: '{n} sats', any: 'Any amount', expires: 'Expires {time}', expired: 'Expired', pay: 'Pay', test: 'Test network', ecash: 'Ecash', scruple: 'Scruple ecash', xsl: '{n} XSL', open: 'Open' };

    function lnText(ctx, key, params) {
        const table = ctx && ctx.lnText;
        let s = (table && table[key]) || '';
        if (!s) {
            const nym = G.nym;
            s = nym && typeof nym.uiText === 'function' ? nym.uiText(LN_TEXT[key]) : LN_TEXT[key];
        }
        return params ? s.replace(/\{(\w+)\}/g, (m, k) => k in params ? params[k] : m) : s;
    }

    function lnAmount(invoice, ctx) {
        return invoice.sats == null ? lnText(ctx, 'any')
            : lnText(ctx, 'amount', { n: G.NymLnInvoice.formatSats(invoice.sats, tsLocale(ctx && ctx.locale)) });
    }

    const EC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="6"/><path d="M15.6 8.2a6 6 0 1 1-7.4 7.4"/><path d="M9 6.5v5"/></svg>';

    function ecAmount(token, ctx) {
        const n = G.NymLnInvoice ? G.NymLnInvoice.formatSats(token.amount, tsLocale(ctx && ctx.locale)) : String(token.amount);
        return token.unit === 'sat' ? lnText(ctx, 'amount', { n }) : `${n} ${token.unit}`;
    }

    function renderEcash(token, ctx, inQuote) {
        const raw = escapeHtml(token.token);
        const amount = escapeHtml(ecAmount(token, ctx));
        const title = escapeHtml(lnText(ctx, 'ecash'));
        const btc = token.unit === 'sat';
        const icon = btc ? BTC_ICON : EC_ICON;
        if (inQuote) {
            return `<span class="channel-link ln-chip ec-chip${btc ? ' btc-chip' : ''}" data-no-i18n data-action="ecashOpen" data-ecash="${raw}">${icon}${title} · ${amount}</span>`;
        }
        return `<span class="ln-card ec-card${btc ? ' btc-card' : ''}" data-no-i18n data-ecash="${raw}">`
            + `<span class="ln-card-icon">${icon}</span>`
            + `<span class="ln-card-text"><span class="ln-card-title">${title}</span>`
            + `<span class="ln-card-amount">${amount}</span>`
            + (token.note ? `<span class="ln-card-note"><bdi>${escapeHtml(token.note)}</bdi></span>` : '')
            + `<span class="ln-card-expiry"><bdi>${escapeHtml(G.NymCashuToken.mintLabel(token.mint).split('/')[0])}</bdi></span></span>`
            + `<button type="button" class="ln-card-pay" data-action="ecashOpen">${escapeHtml(lnText(ctx, 'open'))}</button></span>`;
    }

    function scAmount(token, ctx) {
        return lnText(ctx, 'xsl', { n: G.NymScrupleToken.amountText(token.amount, tsLocale(ctx && ctx.locale)) });
    }

    function renderScruple(token, ctx, inQuote) {
        const raw = escapeHtml(token.token);
        const amount = escapeHtml(scAmount(token, ctx));
        const title = escapeHtml(lnText(ctx, 'scruple'));
        const icon = G.NymScrupleToken.ICON;
        if (inQuote) {
            return `<span class="channel-link ln-chip ec-chip sc-chip" data-no-i18n data-action="scrupleOpen" data-scruple="${raw}">${icon}${title} · ${amount}</span>`;
        }
        return `<span class="ln-card ec-card sc-card" data-no-i18n data-scruple="${raw}">`
            + `<span class="ln-card-icon">${icon}</span>`
            + `<span class="ln-card-text"><span class="ln-card-title">${title}</span>`
            + `<span class="ln-card-amount">${amount}</span>`
            + (token.note ? `<span class="ln-card-note"><bdi>${escapeHtml(token.note)}</bdi></span>` : '')
            + `<span class="ln-card-expiry"><bdi>${escapeHtml(G.NymScrupleToken.mintLabel(token).split('/')[0])}</bdi></span></span>`
            + `<button type="button" class="ln-card-pay" data-action="scrupleOpen">${escapeHtml(lnText(ctx, 'open'))}</button></span>`;
    }

    function lnExpiry(expiresAt, ctx) {
        return G.NymLnInvoice.expired(expiresAt, ctx && ctx.nowMs) ? lnText(ctx, 'expired')
            : lnText(ctx, 'expires', { time: tsRelative(Number(expiresAt), tsLocale(ctx && ctx.locale), ctx && ctx.nowMs) });
    }

    function renderInvoice(invoice, ctx, inQuote) {
        const pr = escapeHtml(invoice.pr);
        const amount = escapeHtml(lnAmount(invoice, ctx));
        const title = escapeHtml(lnText(ctx, 'title'));
        if (inQuote) {
            return `<span class="channel-link ln-chip" data-no-i18n data-action="openLnInvoice" data-ln-invoice="${pr}">${BTC_ICON}${title} · ${amount}</span>`;
        }
        const gone = G.NymLnInvoice.expired(invoice.expiresAt, ctx && ctx.nowMs);
        return `<span class="ln-card${gone ? ' expired' : ''} btc-card" data-no-i18n data-ln-invoice="${pr}" data-ln-expires="${invoice.expiresAt}">`
            + `<span class="ln-card-icon">${BTC_ICON}</span>`
            + `<span class="ln-card-text"><span class="ln-card-title">${title}${invoice.test ? ` · ${escapeHtml(lnText(ctx, 'test'))}` : ''}</span>`
            + `<span class="ln-card-amount">${amount}</span>`
            + (invoice.note ? `<span class="ln-card-note"><bdi>${escapeHtml(invoice.note)}</bdi></span>` : '')
            + `<span class="ln-card-expiry">${escapeHtml(lnExpiry(invoice.expiresAt, ctx))}</span></span>`
            + `<button type="button" class="ln-card-pay" data-action="openLnInvoice"${gone ? ' disabled' : ''}>${escapeHtml(lnText(ctx, 'pay'))}</button></span>`;
    }

    function invoiceSummary(invoice, ctx) {
        return { amount: lnAmount(invoice, ctx), expiry: lnExpiry(invoice.expiresAt, ctx), test: invoice.test ? lnText(ctx, 'test') : '' };
    }

    function refreshInvoices(root, opts) {
        if (!root || !G.NymLnInvoice || typeof root.querySelectorAll !== 'function') return 0;
        let n = 0;
        root.querySelectorAll('.ln-card[data-ln-expires]').forEach((el) => {
            const at = Number(el.getAttribute('data-ln-expires'));
            const label = el.querySelector('.ln-card-expiry');
            const text = lnExpiry(at, opts);
            if (label && label.textContent !== text) { label.textContent = text; n++; }
            const payText = lnText(opts, 'pay');
            const payEl = el.querySelector('.ln-card-pay');
            if (payEl && payEl.textContent !== payText) {
                const invoice = G.NymLnInvoice.decode(el.getAttribute('data-ln-invoice'));
                payEl.textContent = payText;
                if (invoice) {
                    el.querySelector('.ln-card-title').textContent = lnText(opts, 'title') + (invoice.test ? ` · ${lnText(opts, 'test')}` : '');
                    el.querySelector('.ln-card-amount').textContent = lnAmount(invoice, opts);
                }
            }
            const gone = G.NymLnInvoice.expired(at, opts && opts.nowMs);
            el.classList.toggle('expired', gone);
            if (payEl) payEl.disabled = gone;
        });
        return n;
    }

    function labelInvoices(text, opts) {
        const out = G.NymLnInvoice ? G.NymLnInvoice.replace(text, (inv) => `${lnText(opts, 'title')} · ${lnAmount(inv, opts)}`) : text;
        const ec = G.NymCashuToken ? G.NymCashuToken.replace(out, (t) => `${lnText(opts, 'ecash')} · ${ecAmount(t, opts)}`) : out;
        return G.NymScrupleToken ? G.NymScrupleToken.replace(ec, (t) => `${lnText(opts, 'scruple')} · ${scAmount(t, opts)}`) : ec;
    }

    function shortenNostrRef(token) {
        return token.length > 20 ? token.slice(0, 12) + '…' + token.slice(-6) : token;
    }

    function sanitizeGroupName(name) {
        return (name || '').replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    }

    function tsValid(raw) {
        if (!/^-?\d{1,17}$/.test(String(raw))) return false;
        const n = Number(raw);
        return Number.isSafeInteger(n) && Math.abs(n) <= MAX_TS_SECONDS;
    }

    function tsLocale(locale) {
        if (locale) {
            try { return Intl.DateTimeFormat.supportedLocalesOf([locale]).length ? locale : undefined; }
            catch (_) { return undefined; }
        }
        if (G.nym && typeof G.nym.getUiLanguage === 'function') {
            try {
                const lang = G.nym.getUiLanguage();
                if (lang && Intl.DateTimeFormat.supportedLocalesOf([lang]).length) return lang;
            } catch (_) { }
        }
        return undefined;
    }

    function tsClean(s) {
        return String(s).replace(/[  ]/g, ' ');
    }

    function tsParts(date, opts, locale) {
        return tsClean(new Intl.DateTimeFormat(locale, opts).format(date));
    }

    const TS_REL_UNITS = [
        ['second', 1, 60],
        ['minute', 60, 60],
        ['hour', 3600, 24],
        ['day', 86400, 30],
        ['month', 2592000, 12],
        ['year', 31536000, Infinity]
    ];

    function tsRelative(seconds, locale, nowMs) {
        const roundHalfUp = (x) => Math.floor(x + 0.5);
        const diff = roundHalfUp((seconds * 1000 - (nowMs == null ? Date.now() : nowMs)) / 1000);
        let unit = 'second', value = diff;
        for (const [name, size, limit] of TS_REL_UNITS) {
            const v = roundHalfUp(diff / size);
            unit = name;
            value = v;
            if (Math.abs(v) < limit) break;
        }
        try {
            return tsClean(new Intl.RelativeTimeFormat(locale, { numeric: 'always' }).format(value, unit));
        } catch (_) {
            return tsClean(new Intl.RelativeTimeFormat('en', { numeric: 'always' }).format(value, unit));
        }
    }

    function formatTimestamp(seconds, style, locale, nowMs) {
        const loc = tsLocale(locale);
        const date = new Date(Number(seconds) * 1000);
        const time = (sec) => tsParts(date, sec
            ? { hour: 'numeric', minute: '2-digit', second: '2-digit' }
            : { hour: 'numeric', minute: '2-digit' }, loc);
        const longDate = (weekday) => tsParts(date, weekday
            ? { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }
            : { year: 'numeric', month: 'long', day: 'numeric' }, loc);
        switch (style) {
            case 't': return time(false);
            case 'T': return time(true);
            case 'd': return tsParts(date, { year: 'numeric', month: 'numeric', day: 'numeric' }, loc);
            case 'D': return longDate(false);
            case 'F': return longDate(true) + ' ' + time(false);
            case 'R': return tsRelative(Number(seconds), loc, nowMs);
            default: return longDate(false) + ' ' + time(false);
        }
    }

    function renderTimestamp(seconds, style, ctx) {
        const st = style || 'f';
        const loc = tsLocale(ctx && ctx.locale);
        const text = formatTimestamp(seconds, st, loc, ctx && ctx.nowMs);
        const full = formatTimestamp(seconds, 'F', loc);
        const iso = new Date(Number(seconds) * 1000).toISOString();
        return `<time class="nm-ts" datetime="${escapeHtml(iso)}" data-ts="${escapeHtml(String(Number(seconds)))}" data-ts-style="${st}" data-ts-locale="${escapeHtml(loc || '')}" title="${escapeHtml(full)}" tabindex="0">${escapeHtml(text)}</time>`;
    }

    function tagsBalanced(html) {
        const stack = [];
        const rx = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
        let m;
        while ((m = rx.exec(html)) !== null) {
            const name = m[2].toLowerCase();
            if (BLOCK_TAGS[name]) return false;
            if (!m[1]) stack.push(name);
            else if (stack.pop() !== name) return false;
        }
        return stack.length === 0;
    }

    function replaceBalanced(str, rx, build) {
        let out = '', last = 0, m;
        rx.lastIndex = 0;
        while ((m = rx.exec(str)) !== null) {
            if (!tagsBalanced(m[1])) {
                rx.lastIndex = m.index + 1;
                continue;
            }
            out += str.slice(last, m.index) + build(m[1]);
            last = m.index + m[0].length;
            rx.lastIndex = last;
        }
        return out + str.slice(last);
    }

    function applyInlineMarkup(text, ctx) {
        const label = escapeHtml((ctx && ctx.spoilerLabel) || spoilerLabel());
        let s = replaceBalanced(text, RX_SPOILER, (inner) =>
            `<span class="spoiler" role="button" tabindex="0" aria-label="${label}">${inner}</span>`);
        s = replaceBalanced(s, /\*\*(.+?)\*\*/g, (inner) => `<strong>${inner}</strong>`);
        const under = ctx && ctx.commonMark ? 'strong' : 'u';
        s = replaceBalanced(s, /(?<![\p{L}\p{N}_])__(.+?)__(?![\p{L}\p{N}_])/gu, (inner) => `<${under}>${inner}</${under}>`);
        s = replaceBalanced(s, /(?<![:/])\*([^*\s][^*]*)\*/g, (inner) => `<em>${inner}</em>`);
        s = replaceBalanced(s, /(?<![:/\p{L}\p{N}_])_([^_\s][^_]*)_(?![\p{L}\p{N}_])/gu, (inner) => `<em>${inner}</em>`);
        s = replaceBalanced(s, /~~(.+?)~~/g, (inner) => `<del>${inner}</del>`);
        return s;
    }

    function verifyLabel(ctx) {
        if (ctx && typeof ctx.verifyLabel === 'string' && ctx.verifyLabel) return ctx.verifyLabel;
        const BV = G.NymBitchatVerify;
        const label = (BV && BV.LABEL) || 'bitchat verification link';
        if (G.nym && typeof G.nym.uiText === 'function') {
            try { return G.nym.uiText(label) || label; } catch (_) { }
        }
        return label;
    }

    function verifyLinkSpans(text) {
        const BV = G.NymBitchatVerify;
        return BV && typeof BV.findBitchatVerifyLinks === 'function' ? BV.findBitchatVerifyLinks(text) : [];
    }

    function labelVerifyLinks(text) {
        const spans = verifyLinkSpans(text);
        if (!spans.length) return text;
        const label = verifyLabel();
        let out = text;
        for (let i = spans.length - 1; i >= 0; i--) out = out.slice(0, spans[i].start) + label + out.slice(spans[i].end);
        return out;
    }

    function spoilerLabel() {
        if (G.nym && typeof G.nym.uiText === 'function') {
            try { return G.nym.uiText(SPOILER_LABEL) || SPOILER_LABEL; } catch (_) { }
        }
        return SPOILER_LABEL;
    }

    function renderListSeq(nodes) {
        let html = '';
        let i = 0;
        while (i < nodes.length) {
            const head = nodes[i].item;
            const tag = head.ordered ? 'ol' : 'ul';
            html += head.ordered && head.num !== 1 ? `<ol start="${head.num}">` : `<${tag}>`;
            while (i < nodes.length && nodes[i].item.ordered === head.ordered) {
                const node = nodes[i++];
                html += '<li>' + node.item.text + (node.children.length ? renderListSeq(node.children) : '') + '</li>';
            }
            html += `</${tag}>`;
        }
        return html;
    }

    function renderList(items) {
        const top = [];
        for (const item of items) {
            if (item.level === 1 && top.length) top[top.length - 1].children.push({ item, children: [] });
            else top.push({ item, children: [] });
        }
        return renderListSeq(top);
    }

    function applyBlocks(text, inQuote) {
        const lines = text.split('\n');
        const segs = [];
        let list = null;
        const flushList = () => {
            if (!list) return;
            segs.push({ html: renderList(list), block: true });
            list = null;
        };
        for (const line of lines) {
            const sub = inQuote ? null : RX_SUBTEXT_LINE.exec(line);
            if (sub) {
                flushList();
                segs.push({ html: `<div class="nm-subtext">${sub[1]}</div>`, block: true });
                continue;
            }
            const li = RX_LIST_LINE.exec(line);
            if (li) {
                const marker = li[2];
                const ordered = marker !== '-' && marker !== '*';
                let level = li[1] ? 1 : 0;
                if (!list) { list = []; level = 0; }
                list.push({ level, ordered, num: ordered ? parseInt(marker, 10) : 0, text: li[3] });
                continue;
            }
            flushList();
            segs.push({ html: line, block: false });
        }
        flushList();
        let out = '';
        for (let i = 0; i < segs.length; i++) {
            if (i > 0 && !segs[i - 1].block) out += '\n';
            out += segs[i].html;
        }
        return out;
    }

    function mapOutsideCode(text, fn) {
        const rx = /```[\s\S]*?```|```[\s\S]*$|`[^`\n]+?`/g;
        let out = '', last = 0, m;
        while ((m = rx.exec(text)) !== null) {
            out += fn(text.slice(last, m.index)) + m[0];
            last = m.index + m[0].length;
        }
        return out + fn(text.slice(last));
    }

    const RX_SLOT_CHARS = /[\uFDD8\uFDD9]/g;
    const noneKnown = () => false;

    function outsideMentions(text, fn, known) {
        const slots = [];
        const held = placeMentions(text.replace(RX_SLOT_CHARS, ''), (m, raw) => { slots.push(raw); return `\uFDD8${slots.length - 1}\uFDD9`; }, known || noneKnown);
        const out = fn(held);
        return slots.length ? out.replace(/\uFDD8(\d+)\uFDD9/g, (m, i) => slots[Number(i)] === undefined ? m : slots[Number(i)]) : out;
    }

    function maskSpoilers(text, opts) {
        if (typeof text !== 'string' || text.indexOf('||') === -1) return text;
        const known = opts && opts.known;
        return mapOutsideCode(text, (part) => outsideMentions(part, (p) => p.replace(RX_SPOILER, SPOILER_MASK), known));
    }

    function stripForPreview(text, opts) {
        if (typeof text !== 'string' || !text) return text;
        const locale = opts && opts.locale;
        const known = opts && opts.known;
        return mapOutsideCode(text, (part) => outsideMentions(labelInvoices(labelVerifyLinks(part), opts), (p) => p.replace(RX_SPOILER, SPOILER_MASK), known)
            .replace(RX_TIMESTAMP_RAW, (m, sec, style) => tsValid(sec) ? formatTimestamp(sec, style || 'f', locale) : m)
            .replace(/(^|\n)-# (?=\S)/g, '$1'));
    }

    function parseTimestampInput(input) {
        const parts = String(input || '').trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return null;
        let style = 'f';
        if (parts.length > 1 && /^[tTdDfFR]$/.test(parts[parts.length - 1])) style = parts.pop();
        const raw = parts.join(' ');
        let seconds = null;
        if (/^-?\d{1,17}$/.test(raw)) {
            seconds = Number(raw);
        } else {
            const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(raw);
            if (!m) return null;
            const y = +m[1], mo = +m[2], d = +m[3], h = m[4] != null ? +m[4] : 0, mi = m[5] != null ? +m[5] : 0;
            if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
            const date = new Date(y, mo - 1, d, h, mi, 0, 0);
            if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
            seconds = Math.floor(date.getTime() / 1000);
        }
        if (!tsValid(String(seconds))) return null;
        return { seconds, style, tag: `<t:${seconds}:${style}>` };
    }

    function revealSpoiler(el) {
        if (!el || !el.classList || !el.classList.contains('spoiler')) return false;
        if (el.classList.contains('spoiler-revealed')) return false;
        el.classList.add('spoiler-revealed');
        el.removeAttribute('role');
        el.removeAttribute('tabindex');
        el.removeAttribute('aria-label');
        return true;
    }

    function refreshSpoilerLabels(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return 0;
        const label = spoilerLabel();
        let n = 0;
        root.querySelectorAll('.spoiler:not(.spoiler-revealed)').forEach((el) => {
            if (el.getAttribute('aria-label') !== label) { el.setAttribute('aria-label', label); n++; }
        });
        return n;
    }

    function refreshComposerTimestamps(root, opts) {
        if (!root || typeof root.querySelectorAll !== 'function') return 0;
        let n = 0;
        root.querySelectorAll('.rich-md-timestamp').forEach((el) => {
            const mark = el.querySelector('[data-mark]');
            const m = mark ? /^<t:(-?\d{1,17})(?::([tTdDfFR]))?>$/.exec(mark.dataset.mark || '') : null;
            if (!m || !tsValid(m[1])) return;
            const label = formatTimestamp(m[1], m[2] || 'f', opts && opts.locale, opts && opts.nowMs);
            if (el.dataset.label !== label) { el.dataset.label = label; n++; }
        });
        return n;
    }

    function refreshTimestamps(root, opts) {
        if (!root || typeof root.querySelectorAll !== 'function') return 0;
        const locale = tsLocale(opts && opts.locale);
        const want = locale || '';
        let n = 0;
        root.querySelectorAll('time.nm-ts').forEach((el) => {
            const style = el.getAttribute('data-ts-style') || 'f';
            const stale = (el.getAttribute('data-ts-locale') || '') !== want;
            if (style !== 'R' && !stale) return;
            const sec = el.getAttribute('data-ts');
            if (!tsValid(sec)) return;
            const text = formatTimestamp(sec, style, locale, opts && opts.nowMs);
            if (el.textContent !== text) { el.textContent = text; n++; }
            if (stale) {
                el.setAttribute('data-ts-locale', want);
                el.setAttribute('title', formatTimestamp(sec, 'F', locale));
            }
        });
        return n;
    }

    function format(content, ctx, inQuote) {
        ctx = ctx || {};
        if (!RX_FORMAT_TRIGGERS.test(content) && !NOSTR_TRIGGER.test(content) && !RX_BLOCK_TRIGGER.test(content)
            && !(G.NymLnInvoice && G.NymLnInvoice.TRIGGER.test(content))
            && !(G.NymCashuToken && G.NymCashuToken.TRIGGER.test(content))
            && !(G.NymScrupleToken && G.NymScrupleToken.TRIGGER.test(content))) {
            return content.indexOf('\n') === -1 ? content : content.replace(/\n/g, '<br>');
        }

        let formatted = content.indexOf('\uFDD8') === -1 && content.indexOf('\uFDD9') === -1 ? content : content.replace(RX_SLOT_CHARS, '');

        const escapeText = (str) => str
            .replace(/&(?![a-z]+;|#[0-9]+;|#x[0-9a-f]+;)/gi, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const verifyLinks = [];
        const verifySpans = verifyLinkSpans(formatted);
        for (let i = verifySpans.length - 1; i >= 0; i--) {
            verifyLinks[i] = formatted.slice(verifySpans[i].start, verifySpans[i].end);
            formatted = formatted.slice(0, verifySpans[i].start) + `\uFDD6${i}\uFDD7` + formatted.slice(verifySpans[i].end);
        }
        const verifyRaw = (str) => verifyLinks.length ? str.replace(/\uFDD6(\d+)\uFDD7/g, (m, i) => verifyLinks[i] === undefined ? m : escapeText(verifyLinks[i])) : str;

        const mentionSlots = [];
        const mentionRaw = [];
        const info = ctx.mentionInfo;
        const known = info ? (name, sfx) => { const e = info[mentionKey(name, sfx)]; return !!(e && e.known); } : undefined;
        formatted = placeMentions(formatted, (m, raw) => {
            mentionSlots.push(renderMention(m, ctx));
            mentionRaw.push(raw);
            return `\uFDD8${mentionSlots.length - 1}\uFDD9`;
        }, known);
        const slotText = (str) => mentionRaw.length ? str.replace(/\uFDD8(\d+)\uFDD9/g, (m, i) => mentionRaw[Number(i)] === undefined ? m : escapeHtml(mentionRaw[Number(i)])) : str;

        formatted = escapeText(formatted);

        const HL = G.NymHighlight;
        const codePlaceholders = [];
        const splitCodeLang = (body) => {
            const m = body.match(/^[ \t]*([A-Za-z0-9_+#.-]{1,20})[ \t]*\r?\n/);
            return m ? { lang: m[1], body: body.slice(m[0].length) } : { lang: null, body: body };
        };
        const pushCodeBlock = (code) => {
            const { lang, body } = splitCodeLang(code);
            const trimmedCode = body.replace(/^\s*\n/, '').replace(/\s+$/, '');
            const rawCode = trimmedCode
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&amp;/g, '&');
            const normLang = HL ? HL.normalize(lang) : null;
            const hc = ctx.highlightCode
                ? ctx.highlightCode(rawCode, normLang, trimmedCode)
                : { codeHtml: trimmedCode, hlAttr: '' };
            const langClass = normLang ? ` class="language-${normLang}"` : '';
            const langLabel = normLang ? `<span class="code-lang-label">${normLang}</span>` : '';
            const encodedRaw = btoa(unescape(encodeURIComponent(rawCode)));
            const idx = codePlaceholders.length;
            codePlaceholders.push(`<div class="code-block-wrapper">${langLabel}<pre><code${langClass}${hc.hlAttr}>${hc.codeHtml}</code></pre><button class="code-copy-btn" data-code="${encodedRaw}" data-action="codeBlockCopy">Copy</button></div>`);
            return `﷐${idx}﷑`;
        };
        formatted = formatted.replace(/```([\s\S]*?)```/g, (match, code) => pushCodeBlock(verifyRaw(code)));
        formatted = formatted.replace(/```([\s\S]+)$/, (match, code) => pushCodeBlock(verifyRaw(code)));
        const inlineSlots = new Set();
        formatted = formatted.replace(/`([^`]+?)`/g, (match, code) => {
            const idx = codePlaceholders.length;
            inlineSlots.add(idx);
            codePlaceholders.push(`<code>${verifyRaw(code)}</code>`);
            return `﷐${idx}﷑`;
        });

        if (formatted.indexOf('#nym:') !== -1 && G.NymMediaNotes) {
            formatted = formatted.replace(RX_MEDIA_NOTE, (match, prefix, base, frag) => {
                const note = G.NymMediaNotes.parseMediaUrl(base + '#' + frag);
                if (!note) return match;
                const idx = codePlaceholders.length;
                codePlaceholders.push(renderMediaNote(note, ctx));
                return `﷐${idx}﷑`;
            });
        }

        if (G.NymLnInvoice) {
            formatted = G.NymLnInvoice.replace(formatted, (invoice) => {
                const idx = codePlaceholders.length;
                if (inQuote) inlineSlots.add(idx);
                codePlaceholders.push(renderInvoice(invoice, ctx, inQuote));
                return `\uFDD0${idx}\uFDD1`;
            });
        }

        if (G.NymCashuToken) {
            formatted = G.NymCashuToken.replace(formatted, (token) => {
                const idx = codePlaceholders.length;
                if (inQuote) inlineSlots.add(idx);
                codePlaceholders.push(renderEcash(token, ctx, inQuote));
                return `\uFDD0${idx}\uFDD1`;
            });
        }

        if (G.NymScrupleToken) {
            formatted = G.NymScrupleToken.replace(formatted, (token) => {
                const idx = codePlaceholders.length;
                if (inQuote) inlineSlots.add(idx);
                codePlaceholders.push(renderScruple(token, ctx, inQuote));
                return `\uFDD0${idx}\uFDD1`;
            });
        }

        formatted = formatted.replace(RX_TIMESTAMP_ESC, (match, sec, style) => {
            if (!tsValid(sec)) return match;
            const idx = codePlaceholders.length;
            inlineSlots.add(idx);
            codePlaceholders.push(renderTimestamp(sec, style, ctx));
            return `\uFDD0${idx}\uFDD1`;
        });

        if (ctx.commonMark) {
            formatted = formatted.replace(RX_MD_LINK, (match, label, angled, plain) => {
                const target = angled || plain;
                if (/[\uFDD0-\uFDD5\uFDD8\uFDD9]/.test(target) || label.includes('\uFDD6')) return match;
                const raw = unescapeHtml(target);
                if (!/^https?:\/\/./i.test(raw) || !safeUrl(raw)) return label;
                let inlineOnly = true;
                const labelHtml = applyInlineMarkup(label, ctx).replace(/\uFDD0(\d+)\uFDD1/g, (m, i) => {
                    if (!inlineSlots.has(Number(i))) { inlineOnly = false; return m; }
                    return codePlaceholders[Number(i)];
                });
                if (!inlineOnly) return match;
                const shown = unescapeHtml(slotText(labelHtml).replace(/<[^>]*>/g, ''));
                const text = linkLabelDisguises(shown, raw) ? target : labelHtml;
                const idx = codePlaceholders.length;
                codePlaceholders.push(`<a href="${target}" target="_blank" rel="noopener">${text}</a>`);
                return `\uFDD0${idx}\uFDD1`;
            });
            formatted = formatted.replace(/\[(https?:\/\/[^\s\[\]<>"\uFDD0-\uFDD5\uFDD8\uFDD9]+)\](?!\()/g, '$1');
            formatted = formatted.replace(/&lt;(https?:\/\/(?:(?!&(?:lt|gt);)[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9])+)&gt;/g, '$1');
        }

        formatted = applyBlocks(formatted, !!inQuote);
        formatted = applyInlineMarkup(formatted, ctx);
        formatted = formatted.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
        formatted = formatted.replace(/^### (.+)$\n?/gm, '<h3>$1</h3>');
        formatted = formatted.replace(/^## (.+)$\n?/gm, '<h2>$1</h2>');
        formatted = formatted.replace(/^# (.+)$\n?/gm, '<h1>$1</h1>');

        const mediaPlaceholders = [];
        // Audio uses its own placeholder so it stays out of image/video gallery grouping; .ogg/.webm stay video.
        const audioPlaceholders = [];
        formatted = formatted.replace(
            /(https?:\/\/[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]+\.(mp3|m4a|aac|wav|flac|opus|oga)(\?[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]*)?)/gi,
            (match, url, ext) => {
                const audioTypes = {
                    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
                    wav: 'audio/wav', flac: 'audio/flac', opus: 'audio/ogg',
                    oga: 'audio/ogg'
                };
                const type = audioTypes[ext.toLowerCase()] || 'audio/mpeg';
                const proxiedUrl = proxied(url, ctx.proxyBase);
                // The proxied URL is same-origin, so `download` works instead of navigating away.
                let name = '';
                try {
                    name = decodeURIComponent((new URL(url).pathname.split('/').pop() || '')).slice(0, 60);
                } catch (e) { name = ''; }
                const idx = audioPlaceholders.length;
                audioPlaceholders.push(
                    `<span class="audio-container" data-action="stopPropagation">` +
                    `<audio controls preload="${ctx.lowData ? 'none' : 'metadata'}" class="message-audio">` +
                    `<source src="${proxiedUrl}" type="${type}"></audio>` +
                    `<a class="audio-download" href="${proxiedUrl}" download="${escapeHtml(name)}" ` +
                    `target="_blank" rel="noopener noreferrer">Download${name ? ' ' + escapeHtml(name) : ''}</a>` +
                    `</span>`
                );
                return `\uFDD4${idx}\uFDD5`;
            }
        );

        formatted = formatted.replace(
            /(https?:\/\/[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]+\.(mp4|webm|ogg|mov)(\?[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]*)?)/gi,
            (match, url) => {
                const idx = mediaPlaceholders.length;
                mediaPlaceholders.push({
                    kind: 'video',
                    html: mediaHeld(url, ctx) ? heldMediaHtml('video', url, ctx) : mediaHtml('video', url, ctx)
                });
                return `﷒${idx}﷓`;
            }
        );

        formatted = formatted.replace(
            /(https?:\/\/[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]+\.(jpg|jpeg|png|gif|webp)(\?[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]*)?)/gi,
            (match, url) => {
                const idx = mediaPlaceholders.length;
                mediaPlaceholders.push({
                    kind: 'image',
                    html: mediaHeld(url, ctx) ? heldMediaHtml('image', url, ctx) : mediaHtml('image', url, ctx)
                });
                return `﷒${idx}﷓`;
            }
        );

        formatted = formatted.replace(
            /https?:\/\/web\.nymchat\.app\/#([egc]):([^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]+)/gi,
            (match, prefix, channelId) => {
                return `<span class="channel-link" data-action="channelLink" data-channel-ref="${prefix}:${escapeHtml(channelId)}">${match}</span>`;
            }
        );

        formatted = formatted.replace(
            /https?:\/\/[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]*#gjoin=([A-Za-z0-9_-]+)/g,
            (match, token) => {
                const invite = parseGroupInvite(token);
                if (!invite) return match;
                const name = escapeHtml(sanitizeGroupName(invite.n || '') || 'group');
                const groupSvg = `<svg class="inline-group-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="7" r="2.75"/><path d="M5 21v-1.5a7 7 0 0 1 14 0V21"/><circle cx="4.5" cy="9.5" r="2"/><path d="M1 20v-1a4.5 4.5 0 0 1 5.5-4.35"/><circle cx="19.5" cy="9.5" r="2"/><path d="M23 20v-1a4.5 4.5 0 0 0-5.5-4.35"/></svg>`;
                return `<span class="channel-link group-invite-chip" data-action="joinGroupFromInvite" data-invite="${escapeHtml(token)}">${groupSvg}Join ${name}</span>`;
            }
        );

        formatted = formatted.replace(
            /https?:\/\/[^\s<>"\uFDD0-\uFDD5\uFDD8\uFDD9]*#call=([A-Za-z0-9_-]+)/g,
            (match, token) => {
                const link = parseCallLinkToken(token);
                if (!link) return match;
                const name = escapeHtml(String(link.n || '').replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'call');
                const callSvg = G.NymCallLinkIcon.svg({ cls: 'inline-group-ico' });
                return `<span class="channel-link call-link-chip" data-action="gtJoinCallLink" data-call-link="${escapeHtml(token)}">${callSvg}${link.k === 'video' ? 'Join video call' : 'Join voice call'}: ${name}</span>`;
            }
        );

        formatted = formatted.replace(
            NOSTR_BECH32,
            (match, scheme, token) => {
                const safeToken = escapeHtml(token);
                return `<span class="nostr-ref" data-action="openNostrRef" data-nostr-ref="${safeToken}" title="${safeToken}">${escapeHtml(shortenNostrRef(token))}</span>`;
            }
        );

        formatted = formatted.replace(
            NOSTR_HEX_ID,
            (match, id) => {
                const safeId = escapeHtml(id.toLowerCase());
                return `<span class="nostr-ref nostr-ref-raw" data-nostr-ref="${safeId}">${escapeHtml(id)}</span>`;
            }
        );

        formatted = formatted.replace(
            RX_URL_CANDIDATE,
            (match, tag, url) => {
                if (tag) return tag;
                const link = trimLinkEnd(url);
                const safe = /^https?:\/\/./i.test(link) ? safeUrl(link) : '';
                return safe ? `<a href="${safe}" target="_blank" rel="noopener">${link}</a>${url.slice(link.length)}` : match;
            }
        );

        formatted = formatted.replace(
            /(?:﷒(\d+)﷓)(?:[ \t\r\n]*﷒(\d+)﷓)+/g,
            (run) => {
                const indices = [];
                run.replace(/﷒(\d+)﷓/g, (_m, idx) => { indices.push(parseInt(idx, 10)); return ''; });
                const inner = indices.map(i => mediaPlaceholders[i].html).join('');
                const count = indices.length;
                const sizeClass = count === 2 ? 'gallery-2' : count === 3 ? 'gallery-3' : 'gallery-4plus';
                return `<div class="message-gallery ${sizeClass}" data-count="${count}">${inner}</div>`;
            }
        );
        formatted = formatted.replace(/﷒(\d+)﷓/g, (_m, idx) => mediaPlaceholders[parseInt(idx, 10)].html);
        formatted = formatted.replace(/\uFDD4(\d+)\uFDD5/g, (_m, idx) => audioPlaceholders[parseInt(idx, 10)]);

        formatted = formatted.replace(
            new RegExp(`(<[^>]+>)|(?:(^|\\s|${BLOCK_START_LB})(#[a-z0-9_-]+)(?=\\s|$|[.,!?]|${BLOCK_END_LA}))(?![^<]*>)`, 'gi'),
            (match, tag, whitespace, channel) => {
                if (tag) return tag;
                if (channel) {
                    const channelName = channel.substring(1).trim().toLowerCase();
                    if (!channelName) return match;
                    const isGeohash = geohashValid(channelName);
                    const isActive = isGeohash
                        ? ctx.currentGeohash === channelName
                        : ctx.currentChannel === channelName;
                    const classes = ['channel-reference'];
                    if (isGeohash) classes.push('geohash-reference');
                    if (isActive) classes.push('active-channel');
                    let title;
                    if (isGeohash) {
                        const location = geohashLocation(channelName);
                        title = `Geohash channel`;
                        if (location) title += `: ${escapeHtml(location)}`;
                    } else {
                        title = `Channel: #${channelName}`;
                    }
                    return `${whitespace || ''}<span class="${classes.join(' ')} nm-underline" title="${title}" data-action="channelLink" data-channel-ref="g:${channelName}">${channel}</span>`;
                }
            }
        );

        formatted = formatted.replace(/(<[^>]+>)|:([a-zA-Z0-9_]+):/g, (match, tag, code) => {
            if (tag) return tag;
            const emoji = ctx.emojiMap ? ctx.emojiMap[code.toLowerCase()] : null;
            if (emoji) return emoji;
            if (ctx.blockedEmoji && ctx.blockedEmoji[code]) return '';
            if (ctx.customEmojis && ctx.customEmojis[code]) {
                return renderCustomEmojiImg(code, ctx) || match;
            }
            return match;
        });

        formatted = formatted.replace(RX_SMILEY, (match, tag, lead, sym) => tag ? tag : lead + SMILEYS[sym === ':O' ? ':o' : sym]);

        formatted = formatted.replace(
            /(?:<[^>]+>)|((?:[\u{1F1E0}-\u{1F1FF}]{2})|(?:[#*0-9]\u{FE0F}?\u{20E3})|(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\u{FE0F}|\u{FE0E})?(?:[\u{1F3FB}-\u{1F3FF}])?(?:\u{200D}(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\u{FE0F}|\u{FE0E})?(?:[\u{1F3FB}-\u{1F3FF}])?)*)(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)/gu,
            (match, emoji) => {
                if (!emoji) return match;
                return `<span class="emoji">${match}</span>`;
            }
        );

        formatted = formatted.replace(/﷐(\d+)﷑/g, (m, idx) => codePlaceholders[idx]);
        if (verifyLinks.length) {
            const labelHtml = `<span class="bitchat-verify-link">${escapeHtml(verifyLabel(ctx))}</span>`;
            formatted = formatted.replace(/\uFDD6(\d+)\uFDD7/g, (m, i) => verifyLinks[i] === undefined ? m : labelHtml);
        }
        formatted = formatted.replace(/\n\[gc:([A-Za-z0-9+/=]+)\]/g, '<span class="game-token" aria-hidden="true">[gc:$1]</span>');
        formatted = formatted.replace(/\n/g, '<br>');

        if (mentionSlots.length) formatted = formatted.replace(/\uFDD8(\d+)\uFDD9/g, (m, i) => mentionSlots[Number(i)] === undefined ? m : mentionSlots[Number(i)]);

        return formatted;
    }

    function mentionKey(name, suffix) {
        const NP = G.NymNickParse;
        const n = NP ? NP.mentionName(name) : String(name || '').trim();
        return n.toLowerCase() + (suffix ? '#' + String(suffix).toLowerCase() : '');
    }

    function placeMentions(text, put, known) {
        const NP = G.NymNickParse;
        if (!NP || text.indexOf('@') === -1) return text;
        const ms = NP.mentions(text, known);
        if (!ms.length) return text;
        let out = '', at = 0;
        for (const m of ms) {
            out += text.slice(at, m.start) + put(m, text.slice(m.start, m.end));
            at = m.end;
        }
        return out + text.slice(at);
    }

    function renderMention(m, ctx) {
        const name = escapeHtml(m.name);
        if (!m.suffix) return `<span class="nm-mention" data-nym="${name}">@<bdi>${name}</bdi></span>`;
        const sfx = escapeHtml(m.suffix);
        const info = ctx && ctx.mentionInfo ? ctx.mentionInfo[mentionKey(m.name, m.suffix)] : null;
        return `<span class="nm-mention" data-nym="${name}" data-sfx="${sfx.toLowerCase()}">${(info && info.avatar) || ''}@<bdi>${name}</bdi><span class="nym-suffix">#${sfx}</span>${(info && info.flair) || ''}</span>`;
    }

    function quoteHead(line) {
        const NP = G.NymNickParse;
        if (NP) return NP.quoteHeader(line);
        const m = /^@([^:]+):\s*(.*)/.exec(line);
        return m ? { author: m[1].trim(), suffix: '', body: m[2] } : null;
    }

    function formatWithQuotes(content, ctx, depth) {
        ctx = ctx || {};
        depth = depth || 0;
        const MAX_QUOTE_DEPTH = 5;
        const lines = content.split('\n');
        let html = '';
        let i = 0;

        while (i < lines.length) {
            if (lines[i].startsWith('>')) {
                const quoteLines = [];
                while (i < lines.length && lines[i].startsWith('>')) {
                    quoteLines.push(lines[i].substring(1).trim());
                    i++;
                }
                if (depth >= MAX_QUOTE_DEPTH) continue;

                const firstLine = quoteLines[0];
                const head = quoteHead(firstLine);
                if (head) {
                    const messageParts = [];
                    if (head.body) messageParts.push(head.body);
                    for (let j = 1; j < quoteLines.length; j++) messageParts.push(quoteLines[j]);
                    const quotedMessage = messageParts.join('\n');

                    const label = head.author + (head.suffix ? '#' + head.suffix : '');
                    const info = (ctx.quoteInfo && ctx.quoteInfo[label]) || null;
                    const avatarHtml = (info && info.avatar) || '';
                    const flairHtml = (info && info.flair) || '';
                    const shownBase = G.NymSuffix ? G.NymSuffix.capBase(head.author) : head.author;
                    const displayAuthor = `${avatarHtml}<bdi>${escapeHtml(shownBase)}</bdi>${head.suffix ? `<span class="nym-suffix">#${escapeHtml(head.suffix)}</span>` : ''}${flairHtml}`;

                    html += `<blockquote><span class="quote-author">${displayAuthor}:</span> ${formatWithQuotes(quotedMessage, ctx, depth + 1)}</blockquote>`;
                } else {
                    const quotedMessage = quoteLines.join('\n');
                    html += `<blockquote>${formatWithQuotes(quotedMessage, ctx, depth + 1)}</blockquote>`;
                }
            } else if (lines[i].trim() === '') {
                i++;
            } else {
                const textLines = [];
                while (i < lines.length && !lines[i].startsWith('>')) {
                    textLines.push(lines[i]);
                    i++;
                }
                const text = textLines.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
                if (text) html += format(text, ctx, depth > 0);
            }
        }

        if (!html) return format(content, ctx, depth > 0);
        return html;
    }

    function extractQuoteAuthors(content, depth, out, seen) {
        depth = depth || 0;
        if (depth === 0) { out = []; seen = new Set(); }
        if (depth >= 5 || !content || content.indexOf('>') === -1) return out;
        const lines = content.split('\n');
        let i = 0;
        while (i < lines.length) {
            if (lines[i].startsWith('>')) {
                const quoteLines = [];
                while (i < lines.length && lines[i].startsWith('>')) {
                    quoteLines.push(lines[i].substring(1).trim());
                    i++;
                }
                const head = quoteHead(quoteLines[0]);
                if (head) {
                    const a = head.author + (head.suffix ? '#' + head.suffix : '');
                    if (!seen.has(a)) { seen.add(a); out.push(a); }
                    const messageParts = [];
                    if (head.body) messageParts.push(head.body);
                    for (let j = 1; j < quoteLines.length; j++) messageParts.push(quoteLines[j]);
                    extractQuoteAuthors(messageParts.join('\n'), depth + 1, out, seen);
                } else {
                    extractQuoteAuthors(quoteLines.join('\n'), depth + 1, out, seen);
                }
            } else { i++; }
        }
        return out;
    }

    function extractMentions(content) {
        const NP = G.NymNickParse;
        if (!NP || !content || content.indexOf('@') === -1) return [];
        const out = [];
        const seen = new Set();
        for (const m of NP.mentions(content)) {
            if (!m.suffix) continue;
            const k = mentionKey(m.name, m.suffix);
            if (!seen.has(k)) { seen.add(k); out.push({ name: m.name, suffix: m.suffix }); }
        }
        return out;
    }

    G.NymFormat = {
        format, formatWithQuotes, extractQuoteAuthors, extractMentions, mentionKey, safeUrl,
        maskSpoilers, stripForPreview, formatTimestamp, parseTimestampInput, revealSpoiler, refreshTimestamps, refreshInvoices, invoiceSummary, labelInvoices, LN_TEXT, refreshComposerTimestamps, refreshSpoilerLabels,
        SPOILER_MASK, SPOILER_LABEL, renderMediaNote, mediaHtml, BTC_ICON
    };
})();
