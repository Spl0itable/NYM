(function () {
    const G = (typeof self !== 'undefined' ? self : window);

    const N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
    const HARD = 0x80000000;
    const KEEP_UP_TO = 1 << 20;

    const enc = new TextEncoder();
    const T = () => G.NymCashuToken;
    const NT = () => (G.window || G).NostrTools;
    const P = () => NT()._secp256k1.ProjectivePoint;
    const sha = (b) => NT()._sha256(b);
    const hex = (b) => T().hex(b);
    const unhex = (s) => T().unhex(s);

    function cat(...parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out;
    }

    const big = (b) => BigInt('0x' + hex(b));
    const scalarHex = (v) => v.toString(16).padStart(64, '0');

    function be(n, size) {
        const out = new Uint8Array(size);
        for (let i = size - 1; i >= 0; i--) { out[i] = n % 256; n = Math.floor(n / 256); }
        return out;
    }

    async function hmac(hash, key, data) {
        const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash }, false, ['sign']);
        return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
    }

    function hashToCurve(message) {
        const base = sha(cat(enc.encode('Secp256k1_HashToCurve_Cashu_'), message));
        for (let i = 0; i < 65536; i++) {
            const le = new Uint8Array([i & 255, (i >> 8) & 255, 0, 0]);
            try { return P().fromHex('02' + hex(sha(cat(base, le)))); } catch (_) { }
        }
        throw new Error('hash-to-curve');
    }

    const secretPoint = (secret) => hashToCurve(enc.encode(secret));

    function blind(secret, r) {
        return secretPoint(secret).add(P().BASE.multiply(r)).toHex(true);
    }

    function unblind(signature, r, key) {
        return P().fromHex(signature).subtract(P().fromHex(key).multiply(r)).toHex(true);
    }

    function challenge(...points) {
        return hex(sha(enc.encode(points.map((p) => p.toHex(false)).join(''))));
    }

    function verifyDleq(key, blinded, signature, e, s) {
        try {
            const ev = BigInt('0x' + e), sv = BigInt('0x' + s);
            if (ev <= 0n || ev >= N || sv <= 0n || sv >= N) return false;
            const A = P().fromHex(key), B = P().fromHex(blinded), C = P().fromHex(signature);
            const r1 = P().BASE.multiply(sv).subtract(A.multiply(ev));
            const r2 = B.multiply(sv).subtract(C.multiply(ev));
            return challenge(r1, r2, A, C) === e;
        } catch (_) { return false; }
    }

    function verifyProof(proof, key) {
        if (!proof.d) return false;
        try {
            const r = BigInt('0x' + proof.d.r);
            const C = P().fromHex(proof.c).add(P().fromHex(key).multiply(r)).toHex(true);
            return verifyDleq(key, blind(proof.s, r), C, proof.d.e, proof.d.s);
        } catch (_) { return false; }
    }

    function sortedKeys(keys) {
        return Object.keys(keys).filter((k) => /^\d{1,20}$/.test(k) && /^0[23][0-9a-f]{64}$/.test(keys[k]))
            .sort((a, b) => (a.length - b.length) || (a < b ? -1 : 1));
    }

    function keysetId(set) {
        const amounts = sortedKeys(set.keys);
        if (String(set.id).startsWith('00')) {
            return '00' + hex(sha(cat(...amounts.map((a) => unhex(set.keys[a]))))).slice(0, 14);
        }
        let text = amounts.map((a) => a + ':' + set.keys[a]).join(',') + '|unit:' + String(set.unit).toLowerCase();
        if (set.input_fee_ppk) text += '|input_fee_ppk:' + set.input_fee_ppk;
        if (set.final_expiry) text += '|final_expiry:' + set.final_expiry;
        return '01' + hex(sha(enc.encode(text)));
    }

    function usableKeys(keys) {
        const out = {};
        for (const a of sortedKeys(keys)) if (Number(a) <= KEEP_UP_TO) out[a] = keys[a];
        return out;
    }

    let wordList = null;
    function words() {
        if (!wordList) wordList = G.NYM_BIP39.split(' ');
        return wordList;
    }

    function phraseFrom(entropy) {
        const bits = Array.from(cat(entropy, sha(entropy).slice(0, 1))).map((b) => b.toString(2).padStart(8, '0')).join('');
        const out = [];
        for (let i = 0; i < 12; i++) out.push(words()[parseInt(bits.substr(i * 11, 11), 2)]);
        return out.join(' ');
    }

    function newPhrase() {
        return phraseFrom(crypto.getRandomValues(new Uint8Array(16)));
    }

    function cleanPhrase(text) {
        return String(text || '').toLowerCase().normalize('NFKD').trim().split(/[\s,]+/).filter(Boolean).join(' ');
    }

    function phraseOk(text) {
        const list = cleanPhrase(text).split(' ');
        if (list.length !== 12) return false;
        const at = list.map((w) => words().indexOf(w));
        if (at.includes(-1)) return false;
        const bits = at.map((n) => n.toString(2).padStart(11, '0')).join('');
        const entropy = new Uint8Array(16);
        for (let i = 0; i < 16; i++) entropy[i] = parseInt(bits.substr(i * 8, 8), 2);
        return phraseFrom(entropy) === list.join(' ');
    }

    async function seedOf(phrase) {
        const key = await crypto.subtle.importKey('raw', enc.encode(phrase), 'PBKDF2', false, ['deriveBits']);
        return new Uint8Array(await crypto.subtle.deriveBits(
            { name: 'PBKDF2', hash: 'SHA-512', salt: enc.encode('mnemonic'), iterations: 2048 }, key, 512));
    }

    async function childKey(node, index) {
        const data = index >= HARD ? cat(new Uint8Array(1), unhex(scalarHex(node.k)), be(index, 4))
            : cat(unhex(P().BASE.multiply(node.k).toHex(true)), be(index, 4));
        const i = await hmac('SHA-512', node.c, data);
        return { k: (big(i.slice(0, 32)) + node.k) % N, c: i.slice(32) };
    }

    async function deriver(seed, id) {
        if (id.startsWith('01')) {
            const base = cat(enc.encode('Cashu_KDF_HMAC_SHA256'), unhex(id));
            return async (n) => {
                const at = cat(base, be(n, 8));
                const s = await hmac('SHA-256', seed, cat(at, new Uint8Array([0])));
                const r = await hmac('SHA-256', seed, cat(at, new Uint8Array([1])));
                return { s: hex(s), r: big(r) % N };
            };
        }
        if (!/^00[0-9a-f]{14}$/.test(id)) throw new Error('keyset');
        const root = await hmac('SHA-512', enc.encode('Bitcoin seed'), seed);
        let node = { k: big(root.slice(0, 32)), c: root.slice(32) };
        for (const n of [129372, 0, Number(BigInt('0x' + id) % 2147483647n)]) node = await childKey(node, n + HARD);
        return async (n) => {
            const at = await childKey(node, n + HARD);
            return { s: scalarHex((await childKey(at, 0)).k), r: (await childKey(at, 1)).k };
        };
    }

    async function outputs(seed, id, from, amounts) {
        const at = await deriver(seed, id);
        const out = [];
        for (let i = 0; i < amounts.length; i++) {
            const { s, r } = await at(from + i);
            out.push({ s, r, msg: { amount: amounts[i], id, B_: blind(s, r) } });
        }
        return out;
    }

    function finish(out, sig, keys) {
        const key = keys[String(sig.amount)];
        if (!key || !Number.isSafeInteger(sig.amount) || sig.id !== out.msg.id || typeof sig.C_ !== 'string') throw new Error('signature');
        const p = { id: sig.id, a: sig.amount, s: out.s, c: unblind(sig.C_, out.r, key) };
        if (sig.dleq) {
            if (!verifyDleq(key, out.msg.B_, sig.C_, sig.dleq.e, sig.dleq.s)) throw new Error('signature');
            p.d = { e: sig.dleq.e, s: sig.dleq.s, r: scalarHex(out.r) };
        }
        return p;
    }

    function split(amount, denoms) {
        const out = [];
        for (let i = denoms.length - 1; i >= 0; i--) {
            while (amount >= denoms[i]) { out.push(denoms[i]); amount -= denoms[i]; }
        }
        return amount === 0 ? out.reverse() : null;
    }

    function spread(amount, held, denoms, target = 2) {
        const out = [];
        for (const d of denoms) {
            for (let have = held.filter((a) => a === d).length; have < target && amount >= d; have++) { out.push(d); amount -= d; }
        }
        const rest = split(amount, denoms);
        return rest && out.concat(rest).sort((a, b) => a - b);
    }

    function exact(proofs, amount) {
        const out = [];
        for (const p of [...proofs].sort((a, b) => b.a - a.a)) {
            if (p.a <= amount) { out.push(p); amount -= p.a; }
            if (!amount) return out;
        }
        return amount ? null : out;
    }

    function feeOf(proofs, feeFor) {
        return Math.ceil(proofs.reduce((n, p) => n + feeFor(p.id), 0) / 1000);
    }

    function pick(proofs, amount, feeFor) {
        const up = [...proofs].sort((a, b) => a.a - b.a);
        const out = [];
        for (let turn = 0; turn <= up.length; turn++) {
            const missing = amount + feeOf(out, feeFor) - out.reduce((n, p) => n + p.a, 0);
            if (missing <= 0) return out;
            const left = up.filter((p) => !out.includes(p));
            if (!left.length) return null;
            const under = left.filter((p) => p.a <= missing);
            const enough = under.reduce((n, p) => n + p.a, 0) >= missing;
            out.push(enough ? under[under.length - 1] : left.find((p) => p.a > missing) || left[left.length - 1]);
        }
        return null;
    }

    function cover(proofs, amount, feeFor) {
        for (let fee = 0; fee < 6; fee++) {
            const hit = exact(proofs, amount + fee);
            if (hit && feeOf(hit, feeFor) === fee) return hit;
        }
        return pick(proofs, amount, feeFor);
    }

    G.NymCashu = {
        hashToCurve, secretPoint, blind, unblind, challenge, verifyDleq, verifyProof, keysetId, usableKeys,
        newPhrase, cleanPhrase, phraseOk, seedOf, deriver, outputs, finish, split, spread, exact, pick, cover, feeOf, scalarHex
    };
})();
