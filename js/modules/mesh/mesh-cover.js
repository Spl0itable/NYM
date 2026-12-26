(function () {
    const G = typeof globalThis !== 'undefined' ? globalThis : self;

    const TYPE = 0x72;
    const DUMMY = 0, INNER = 1, STEM = 2, ANSWER = 3;
    const HEADER = 6;
    const SIZES = [1024, 2048, 4096, 8192, 16384, 32768, 65536];
    const WEIGHTS = [50, 25, 15, 8, 2];
    const MEAN_MS = 20000, MIN_MS = 3000, MAX_MS = 75000;
    const FLOOD_CHANCE = 0.5, ANSWER_CHANCE = 0.5;
    const HOLD_MIN_MS = 30000, HOLD_MAX_MS = 80000;
    const RECENT_MS = 10 * 60 * 1000;

    function encode(kind, body) {
        body = body || new Uint8Array(0);
        const need = HEADER + body.length;
        const size = SIZES.find((s) => s >= need);
        if (!size) return null;
        return build(kind, body, size);
    }

    function build(kind, body, size) {
        const out = new Uint8Array(size);
        out[0] = TYPE;
        out[1] = kind;
        out[2] = (body.length >>> 24) & 255;
        out[3] = (body.length >>> 16) & 255;
        out[4] = (body.length >>> 8) & 255;
        out[5] = body.length & 255;
        out.set(body, HEADER);
        return out;
    }

    function decode(plain) {
        if (!plain || plain.length < HEADER || plain[0] !== TYPE || plain[1] > ANSWER) return null;
        const len = plain[2] * 16777216 + (plain[3] << 16) + (plain[4] << 8) + plain[5];
        if (HEADER + len > plain.length) return null;
        return { kind: plain[1], body: plain.slice(HEADER, HEADER + len) };
    }

    function dummySize(random) {
        let at = (random || Math.random)() * WEIGHTS.reduce((a, b) => a + b, 0);
        for (let i = 0; i < WEIGHTS.length; i++) { at -= WEIGHTS[i]; if (at < 0) return SIZES[i]; }
        return SIZES[0];
    }

    const dummy = (kind, random) => build(kind, new Uint8Array(0), kind === ANSWER ? SIZES[0] : dummySize(random));

    const nextDelay = (random) => Math.min(MAX_MS, Math.max(MIN_MS, Math.round(-Math.log(1 - (random || Math.random)()) * MEAN_MS)));
    const holdDelay = (random) => Math.round(HOLD_MIN_MS + (random || Math.random)() * (HOLD_MAX_MS - HOLD_MIN_MS));

    G.NymMeshCover = {
        TYPE, DUMMY, INNER, STEM, ANSWER, SIZES, MEAN_MS, MIN_MS, MAX_MS, FLOOD_CHANCE, ANSWER_CHANCE, RECENT_MS,
        encode, decode, dummy, dummySize, nextDelay, holdDelay,
    };
})();
