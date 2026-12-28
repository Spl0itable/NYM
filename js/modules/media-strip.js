(function (root) {
    'use strict';

    const text = (b, at, n) => String.fromCharCode.apply(null, b.subarray(at, at + n));
    const u16 = (b, at) => (b[at] << 8) | b[at + 1];
    const u32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
    const u32le = (b, at) => ((b[at + 3] << 24) | (b[at + 2] << 16) | (b[at + 1] << 8) | b[at]) >>> 0;
    const u64 = (b, at) => u32(b, at) * 4294967296 + u32(b, at + 4);

    function join(parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out;
    }

    function kindOf(b) {
        if (!b || b.length < 12) return '';
        if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpeg';
        if (u32(b, 0) === 0x89504E47 && u32(b, 4) === 0x0D0A1A0A) return 'png';
        if (text(b, 0, 4) === 'RIFF' && text(b, 8, 4) === 'WEBP') return 'webp';
        if (text(b, 0, 4) === 'GIF8') return 'gif';
        if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(text(b, 4, 4))) return 'bmff';
        return '';
    }

    function orientationOf(b, at, end) {
        if (end - at < 14) return 1;
        const le = b[at] === 0x49 && b[at + 1] === 0x49;
        if (!le && !(b[at] === 0x4D && b[at + 1] === 0x4D)) return 1;
        const r16 = (p) => (le ? b[p] | (b[p + 1] << 8) : u16(b, p));
        const r32 = (p) => (le ? u32le(b, p) : u32(b, p));
        const dir = at + r32(at + 4);
        if (dir + 2 > end) return 1;
        const n = r16(dir);
        for (let i = 0; i < n; i++) {
            const p = dir + 2 + i * 12;
            if (p + 12 > end) return 1;
            if (r16(p) === 0x0112) { const v = r16(p + 8); return v >= 1 && v <= 8 ? v : 1; }
        }
        return 1;
    }

    const orientationSegment = (v) => Uint8Array.from([
        0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0,
        0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0
    ]);

    function jpeg(b) {
        const parts = [b.subarray(0, 2)];
        let turn = 1, slot = 1, at = 2;
        while (at < b.length) {
            if (b[at] !== 0xFF) { at++; continue; }
            while (at < b.length && b[at + 1] === 0xFF) at++;
            const m = b[at + 1];
            if (m === undefined) break;
            if (m === 0xD9) { parts.push(b.subarray(at, at + 2)); break; }
            if (m === 0 || m === 1 || m === 0xD8 || (m >= 0xD0 && m <= 0xD7)) { at += 2; continue; }
            if (at + 4 > b.length) break;
            const end = Math.min(b.length, at + 2 + Math.max(2, u16(b, at + 2)));
            const body = at + 4;
            let keep = true;
            if (m >= 0xE0 && m <= 0xEF) {
                keep = (m === 0xE0 && text(b, body, 5) === 'JFIF\0') || (m === 0xE2 && text(b, body, 12) === 'ICC_PROFILE\0') || (m === 0xEE && text(b, body, 5) === 'Adobe');
                if (m === 0xE1 && turn === 1 && text(b, body, 6) === 'Exif\0\0') turn = orientationOf(b, body + 6, end);
            } else if (m === 0xFE) keep = false;
            if (keep) {
                parts.push(b.subarray(at, end));
                if (m === 0xE0) slot = parts.length;
            }
            at = end;
            if (m !== 0xDA) continue;
            let scan = at;
            while (scan < b.length && !(b[scan] === 0xFF && b[scan + 1] !== 0 && b[scan + 1] !== 0xFF && !(b[scan + 1] >= 0xD0 && b[scan + 1] <= 0xD7))) scan++;
            parts.push(b.subarray(at, scan));
            at = scan;
        }
        if (turn !== 1) parts.splice(slot, 0, orientationSegment(turn));
        return join(parts);
    }

    const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'hIST', 'sPLT', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCV', 'cLLI']);

    function png(b) {
        const parts = [b.subarray(0, 8)];
        for (let at = 8; at + 12 <= b.length;) {
            const type = text(b, at + 4, 4);
            const end = at + 12 + u32(b, at);
            if (PNG_KEEP.has(type)) parts.push(b.subarray(at, Math.min(end, b.length)));
            if (type === 'IEND') break;
            at = end;
        }
        return join(parts);
    }

    const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ANIM', 'ANMF', 'ALPH', 'ICCP']);

    function webp(b) {
        const head = b.slice(0, 12);
        const parts = [head];
        for (let at = 12; at + 8 <= b.length;) {
            const type = text(b, at, 4);
            const size = u32le(b, at + 4);
            const end = Math.min(b.length, at + 8 + size + (size & 1));
            if (WEBP_KEEP.has(type)) {
                const chunk = b.slice(at, end);
                if (type === 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0C;
                parts.push(chunk);
            }
            at = at + 8 + size + (size & 1);
        }
        const out = join(parts);
        const n = out.length - 8;
        out[4] = n & 255; out[5] = (n >>> 8) & 255; out[6] = (n >>> 16) & 255; out[7] = (n >>> 24) & 255;
        return out;
    }

    const GIF_KEEP = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012']);

    function gif(b) {
        const table = (flags) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
        const blocks = (at) => { while (at < b.length && b[at]) at += b[at] + 1; return at + 1; };
        let at = 13 + table(b[10]);
        const parts = [b.subarray(0, at)];
        while (at < b.length) {
            const start = at;
            if (b[at] === 0x21) {
                const label = b[at + 1];
                at = blocks(at + 2);
                if (label === 0xFE || (label === 0xFF && !GIF_KEEP.has(text(b, start + 3, 11)))) continue;
            } else if (b[at] === 0x2C) at = blocks(at + 11 + table(b[at + 9]));
            else { parts.push(Uint8Array.of(0x3B)); break; }
            parts.push(b.subarray(start, at));
        }
        return join(parts);
    }

    function boxes(b, from, to) {
        const out = [];
        let at = from;
        while (at + 8 <= to) {
            let size = u32(b, at), head = 8;
            if (size === 1) { if (at + 16 > to) break; size = u64(b, at + 8); head = 16; } else if (size === 0) size = to - at;
            const type = text(b, at + 4, 4);
            if (size < head || !/^[\x20-\x7E\xA9]{4}$/.test(type)) break;
            out.push({ type, at, body: at + head, end: Math.min(to, at + size) });
            at += size;
        }
        out.stop = Math.min(at, to);
        return out;
    }

    const TOP_KEEP = new Set(['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide', 'moof', 'mfra', 'sidx', 'ssix', 'pdin', 'meta', 'idat']);
    const DATED = new Set(['mvhd', 'tkhd', 'mdhd']);

    function clear(b, box) {
        b[box.at + 4] = 0x66; b[box.at + 5] = 0x72; b[box.at + 6] = 0x65; b[box.at + 7] = 0x65;
        b.fill(0, box.body, box.end);
    }

    function dropSamples(b, trak, far) {
        const find = (box, type) => box && boxes(b, box.body, box.end).find((x) => x.type === type);
        const stbl = find(find(find(trak, 'mdia'), 'minf'), 'stbl');
        const sc = find(stbl, 'stsc'), sz = find(stbl, 'stsz'), co = find(stbl, 'stco') || find(stbl, 'co64');
        if (!sc || !sz || !co) return;
        const long = co.type === 'co64';
        const runs = Math.min(u32(b, sc.body + 4), Math.floor((sc.end - sc.body - 8) / 12));
        const same = u32(b, sz.body + 4), count = u32(b, sz.body + 8);
        const chunks = Math.min(u32(b, co.body + 4), Math.floor((co.end - co.body - 8) / (long ? 8 : 4)));
        let run = 0, sample = 0;
        for (let c = 0; c < chunks && sample < count; c++) {
            while (run + 1 < runs && u32(b, sc.body + 8 + (run + 1) * 12) <= c + 1) run++;
            const per = runs ? u32(b, sc.body + 12 + run * 12) : 1;
            let size = 0;
            for (let i = 0; i < per && sample < count; i++, sample++) {
                const p = sz.body + 12 + sample * 4;
                size += same || (p + 4 <= sz.end ? u32(b, p) : 0);
            }
            const from = long ? u64(b, co.body + 8 + c * 8) : u32(b, co.body + 8 + c * 4);
            if (far) far.push([from, from + size]);
            else b.fill(0, Math.min(from, b.length), Math.min(from + size, b.length));
        }
    }

    function movie(b, box, far) {
        for (const x of boxes(b, box.body, box.end)) {
            if (['udta', 'meta', 'uuid'].includes(x.type)) clear(b, x);
            else if (DATED.has(x.type)) b.fill(0, x.body + 4, Math.min(x.end, x.body + (b[x.body] === 1 ? 20 : 12)));
            else if (x.type === 'trak') {
                const mdia = boxes(b, x.body, x.end).find((y) => y.type === 'mdia');
                const hdlr = mdia && boxes(b, mdia.body, mdia.end).find((y) => y.type === 'hdlr');
                if (hdlr && text(b, hdlr.body + 8, 4) === 'meta') { dropSamples(b, x, far); clear(b, x); } else movie(b, x, far);
            } else if (x.type === 'mdia') movie(b, x, far);
        }
    }

    const EMPTY_EXIF = Uint8Array.of(0, 0, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0);

    function still(b, meta) {
        const inside = boxes(b, meta.body + 4, meta.end);
        const iinf = inside.find((x) => x.type === 'iinf'), iloc = inside.find((x) => x.type === 'iloc'), idat = inside.find((x) => x.type === 'idat');
        if (!iinf || !iloc) return false;
        const hidden = new Map();
        for (const x of boxes(b, iinf.body + (b[iinf.body] ? 8 : 6), iinf.end)) {
            if (x.type !== 'infe' || b[x.body] < 2) continue;
            const wide = b[x.body] === 3;
            const id = wide ? u32(b, x.body + 4) : u16(b, x.body + 4);
            const type = text(b, x.body + (wide ? 10 : 8), 4);
            if (type === 'Exif' || type === 'mime' || type === 'uri ') hidden.set(id, type);
        }
        const v = b[iloc.body];
        const sizes = u16(b, iloc.body + 4);
        const oSize = sizes >> 12, lSize = (sizes >> 8) & 15, bSize = (sizes >> 4) & 15, iSize = v ? sizes & 15 : 0;
        const num = (at, n) => (n === 4 ? u32(b, at) : n === 8 ? u64(b, at) : 0);
        let at = iloc.body + 6;
        const count = v < 2 ? u16(b, at) : u32(b, at);
        at += v < 2 ? 2 : 4;
        for (let i = 0; i < count && at < iloc.end; i++) {
            const id = v < 2 ? u16(b, at) : u32(b, at);
            at += v < 2 ? 2 : 4;
            let method = 0;
            if (v) { method = u16(b, at) & 15; at += 2; }
            at += 2;
            const base = num(at, bSize);
            at += bSize;
            const extents = u16(b, at);
            at += 2;
            for (let e = 0; e < extents && at < iloc.end; e++) {
                at += iSize;
                const from = base + num(at, oSize) + (method === 1 && idat ? idat.body : 0);
                const size = num(at + oSize, lSize);
                at += oSize + lSize;
                if (!hidden.has(id) || method > 1) continue;
                const exif = hidden.get(id) === 'Exif';
                b.fill(exif ? 0 : 32, Math.min(from, b.length), Math.min(from + size, b.length));
                if (exif && !e && size >= EMPTY_EXIF.length && from + size <= b.length) b.set(EMPTY_EXIF, from);
            }
        }
        return true;
    }

    function bmff(b) {
        const top = boxes(b, 0, b.length);
        const out = b.slice(0, top.stop);
        for (const x of top) {
            if (x.type === 'moov') movie(out, x);
            else if (x.type === 'meta') { if (!still(out, x)) clear(out, x); } else if (!TOP_KEEP.has(x.type)) clear(out, x);
            else if (x.type === 'free' || x.type === 'skip') out.fill(0, x.body, x.end);
        }
        return out;
    }

    const MAKERS = { jpeg, png, webp, gif, bmff };

    function strip(bytes) {
        const kind = kindOf(bytes);
        return kind ? MAKERS[kind](bytes) : bytes;
    }

    const WHOLE_MAX = 32 * 1024 * 1024;

    async function longVideo(file) {
        const parts = [], far = [];
        for (let at = 0; at + 8 <= file.size;) {
            const head = new Uint8Array(await file.slice(at, at + 16).arrayBuffer());
            let size = u32(head, 0);
            if (size === 1 && head.length === 16) size = u64(head, 8); else if (size === 0) size = file.size - at;
            const type = text(head, 4, 4);
            if (size < 8 || !/^[\x20-\x7E\xA9]{4}$/.test(type)) break;
            if (type === 'meta') return null;
            const end = Math.min(file.size, at + size);
            if (type === 'mdat') parts.push({ at, end });
            else if (end - at > WHOLE_MAX * 4) return null;
            else {
                const b = new Uint8Array(await file.slice(at, end).arrayBuffer());
                const box = boxes(b, 0, b.length)[0];
                if (type === 'moov') movie(b, box, far);
                else if (!TOP_KEEP.has(type)) clear(b, box);
                else if (type === 'free' || type === 'skip') b.fill(0, box.body, box.end);
                parts.push({ b });
            }
            at += size;
        }
        far.sort((a, b) => a[0] - b[0]);
        const out = [];
        for (const p of parts) {
            if (p.b) { out.push(p.b); continue; }
            let at = p.at;
            for (const [from, to] of far) {
                const a = Math.max(at, from, p.at + 8), z = Math.min(to, p.end);
                if (z <= a) continue;
                out.push(file.slice(at, a), new Uint8Array(z - a));
                at = z;
            }
            out.push(file.slice(at, p.end));
        }
        return out;
    }

    async function cleanFile(file, wholeMax = WHOLE_MAX) {
        if (!file || typeof file.arrayBuffer !== 'function' || typeof file.slice !== 'function') return file;
        const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        const kind = kindOf(head);
        if (!kind) return file;
        const out = (kind === 'bmff' && file.size > wholeMax && await longVideo(file)) || [strip(new Uint8Array(await file.arrayBuffer()))];
        return typeof File === 'function' && file.name ? new File(out, file.name, { type: file.type }) : new Blob(out, { type: file.type });
    }

    root.NymMediaStrip = { strip, cleanFile, kindOf };
})(typeof window !== 'undefined' ? window : globalThis);
