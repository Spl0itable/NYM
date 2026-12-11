(function () {
    const B = () => window.NymChannelBlock;

    Object.assign(NYM.prototype, {
        _channelBlockState() {
            const C = B();
            if (!C) return null;
            if (!this._cbState) {
                let raw = null;
                try { raw = JSON.parse(localStorage.getItem(C.STORAGE_KEY) || 'null'); } catch (_) { raw = null; }
                this._cbState = C.compile(C.fromStored(raw));
            }
            return this._cbState;
        },

        _setGlobalChannelBlocks(payload) {
            const C = B();
            if (!C) return false;
            const next = C.parse(payload);
            if (!next) return false;
            const prev = this._channelBlockState();
            const st = C.compile(next);
            if (prev && prev.key === st.key) return false;
            this._cbState = st;
            try { localStorage.setItem(C.STORAGE_KEY, JSON.stringify({ d: st.d, t: st.t })); } catch (_) { }
            return true;
        },

        _channelBlockHit(ev) {
            const st = this._channelBlockState();
            if (!st || st.empty) return false;
            return B().eventHit(st, ev, {
                self: this.pubkey,
                isBot: (pk) => typeof this.isVerifiedBot === 'function' && !!this.isVerifiedBot(pk)
            });
        }
    });
})();
