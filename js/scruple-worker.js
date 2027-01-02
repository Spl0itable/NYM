(function (root) {
    const te = new TextEncoder();
    const td = new TextDecoder();

    async function open(source) {
        let wasm = null;
        const env = {
            scr_random(ptr, len) {
                const buf = new Uint8Array(wasm.memory.buffer, ptr, len);
                for (let i = 0; i < len; i += 65536) crypto.getRandomValues(buf.subarray(i, Math.min(len, i + 65536)));
            }
        };
        const made = await WebAssembly.instantiate(source, { env });
        wasm = (made.instance || made).exports;
        const give = (text, use) => {
            const bytes = te.encode(text);
            const ptr = wasm.scr_alloc(bytes.length);
            new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
            try { return use(ptr, bytes.length); } finally { wasm.scr_free(ptr, bytes.length); }
        };
        return {
            begin(input) { return give(JSON.stringify(input), (p, n) => wasm.scr_begin(p, n)); },
            step(id, input) {
                const out = give(JSON.stringify(input || {}), (p, n) => wasm.scr_step(id, p, n));
                const len = new DataView(wasm.memory.buffer).getUint32(out, true);
                const text = td.decode(new Uint8Array(wasm.memory.buffer, out + 4, len));
                wasm.scr_drop(out);
                return JSON.parse(text);
            },
            end(id) { wasm.scr_end(id); }
        };
    }

    if (typeof module === 'object' && module.exports) { module.exports = { open }; return; }

    let engine = null;
    const handles = new Map();
    const load = () => engine || (engine = fetch(new URL(root.location.hash.slice(1), root.location.href))
        .then((r) => { if (!r.ok) throw new Error('engine ' + r.status); return r.arrayBuffer(); })
        .then(open)
        .catch((e) => { engine = null; throw e; }));

    root.onmessage = async (ev) => {
        const m = ev.data || {};
        try {
            const eng = await load();
            if (m.t === 'end') {
                if (handles.has(m.id)) eng.end(handles.get(m.id));
                handles.delete(m.id);
                return;
            }
            if (m.t === 'begin') {
                const h = eng.begin(m.input);
                if (!h) throw new Error('begin');
                handles.set(m.id, h);
            }
            const out = eng.step(handles.get(m.id), m.t === 'begin' ? { now: m.input.now } : m.input);
            if (out.done !== undefined || out.fail !== undefined) {
                eng.end(handles.get(m.id));
                handles.delete(m.id);
            }
            root.postMessage({ id: m.id, out });
        } catch (e) {
            root.postMessage({ id: m.id, out: { fail: { code: 'crash', detail: String(e && e.message || e) } } });
        }
    };
})(typeof self !== 'undefined' ? self : globalThis);
