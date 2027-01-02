window.nymSecretGet = function (name) {
  try { return (window.nym && window.nym.secretGet) ? window.nym.secretGet(name) : localStorage.getItem(name); }
  catch (e) { return null; }
};
window.nymSecretSet = function (name, val) {
  if (window.nym && window.nym.secretSet) return window.nym.secretSet(name, val);
  try { localStorage.setItem(name, val); } catch (e) {}
};
window.nymSecretRemove = function (name) {
  if (window.nym && window.nym.secretRemove) return window.nym.secretRemove(name);
  try { localStorage.removeItem(name); } catch (e) {}
};

Object.assign(NYM.prototype, {

  // `nym_pq_root` seeds the ML-KEM identity key, so it is protected and reset exactly like the nsec (spec §5.3).
  _VAULT_KEYS: ['nym_session_nsec', 'nym_dev_nsec', 'nym_nostr_login_nsec', 'nym_nip46_client_secret',
    'nym_pq_root', 'nym_fs_chain', 'nym_botpm_git', 'nym_login_resume'],

  // Prefixes of extra secrets encrypted alongside the identity keys (per-pubkey group ephemeral keys).
  _VAULT_EXTRA_PREFIXES: ['nym_ephemeral_keys_', 'nym_sidebar_folders:', 'nym_search_history:', 'nym_forward_recents:', 'nym_viewed_chats:', 'nym_group_invites_', 'nym_nostr_ref_cache'],

  _VAULT_SEALED_ONLY: ['nym_mesh_group_pw'],

  _vaultExtraKeyNames() {
    const names = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (name && (this._VAULT_EXTRA_PREFIXES.some(p => name.startsWith(p)) || /^nym_(botanon|ecash|scruple|nwc)_[0-9a-f]{64}$/.test(name))) names.push(name);
      }
    } catch (e) {}
    return names;
  },

  // Vault must be unlocked.
  async _vaultProtectExtras() {
    if (!this._vaultKey) return;
    for (const name of this._vaultExtraKeyNames()) {
      try {
        const cur = localStorage.getItem(name);
        if (cur == null || String(cur).startsWith('enc:v1:')) continue;
        localStorage.setItem(name, await this._vaultEncrypt(cur));
      } catch (e) {}
    }
  },

  // Vault must be unlocked.
  async _vaultUnprotectExtras() {
    if (!this._vaultKey) return;
    for (const name of this._vaultExtraKeyNames()) {
      try {
        const cur = localStorage.getItem(name);
        if (!cur || !String(cur).startsWith('enc:v1:')) continue;
        localStorage.setItem(name, await this._vaultDecrypt(cur));
      } catch (e) {}
    }
  },

  _vaultDiscardExtras() {
    for (const name of this._vaultExtraKeyNames()) {
      try {
        const cur = localStorage.getItem(name);
        if (cur && String(cur).startsWith('enc:v1:')) localStorage.removeItem(name);
      } catch (e) {}
    }
  },

  // The PM/group cache mirrors E2E conversations, so it must not stay readable on disk with the vault on.
  async _vaultProtectPmCache() {
    if (!this._vaultKey || typeof this._cacheGetAll !== 'function') return;
    try {
      const all = await this._cacheGetAll('pms');
      for (const rec of all) {
        if (!rec || !rec.key || !Array.isArray(rec.messages)) continue;
        try {
          const payload = await this._vaultEncrypt(JSON.stringify(rec.messages));
          await this._cachePut('pms', { key: rec.key, enc: 'v1', payload });
        } catch (e) {}
      }
    } catch (e) {}
  },

  // Runs while the vault key is still in memory so records don't become unreadable.
  async _vaultUnprotectPmCache() {
    if (!this._vaultKey || typeof this._cacheGetAll !== 'function') return;
    try {
      const all = await this._cacheGetAll('pms');
      for (const rec of all) {
        if (!rec || !rec.key || rec.enc !== 'v1' || typeof rec.payload !== 'string') continue;
        try {
          const messages = JSON.parse(await this._vaultDecrypt(rec.payload));
          await this._cachePut('pms', { key: rec.key, messages });
        } catch (e) {}
      }
    } catch (e) {}
  },

  vaultEnabled() {
    try { return localStorage.getItem('nym_vault_enabled') === '1'; } catch (e) { return false; }
  },
  vaultMethod() {
    try { return localStorage.getItem('nym_vault_method') || 'password'; } catch (e) { return 'password'; }
  },
  vaultUnlocked() { return !!this._vaultKey; },

  secretGet(name) {
    try {
      if (this.vaultEnabled()) {
        if (this._vaultMem && this._vaultMem.has(name)) return this._vaultMem.get(name);
        return null;
      }
      return localStorage.getItem(name);
    } catch (e) { return null; }
  },

  async secretSet(name, val) {
    try {
      if (this.vaultEnabled() && this._vaultKey) {
        if (!this._vaultMem) this._vaultMem = new Map();
        this._vaultMem.set(name, val);
        const key = this._vaultKey;
        let blob = await this._vaultEncWith(key, val);
        if (this._vaultKey && this._vaultKey !== key) blob = await this._vaultEncWith(this._vaultKey, val);
        localStorage.setItem(name, blob);
      } else {
        localStorage.setItem(name, val);
      }
    } catch (e) { }
  },

  secretRemove(name) {
    try { if (this._vaultMem) this._vaultMem.delete(name); } catch (e) {}
    try { localStorage.removeItem(name); } catch (e) {}
  },

  _vb64(bytes) { let s = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); },
  _vb64d(str) { const s = atob(str); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; },

  async _vaultEncrypt(plaintext) { return this._vaultEncWith(this._vaultKey, plaintext); },
  async _vaultDecrypt(blob) { return this._vaultDecWith(this._vaultKey, blob); },
  async _vaultEncWith(key, plaintext) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
    return 'enc:v1:' + this._vb64(iv) + ':' + this._vb64(new Uint8Array(ct));
  },
  async _vaultDecWith(key, blob) {
    const p = String(blob).split(':');
    if (p.length !== 4 || p[0] !== 'enc' || p[1] !== 'v1') throw new Error('bad blob');
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this._vb64d(p[2]) }, key, this._vb64d(p[3]));
    return new TextDecoder().decode(pt);
  },

  _VAULT_PBKDF2_ITERS: 600000,
  _VAULT_PBKDF2_LEGACY_ITERS: 310000,
  _VAULT_MIN_LEN: 6,

  async _deriveKeyFromPassword(password, salt, iterations) {
    const iters = Number(iterations) > 0 ? Number(iterations) : this._VAULT_PBKDF2_ITERS;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: iters, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  },

  async _matchPasswordKey(password, salt, checkBlob) {
    for (const iters of [this._VAULT_PBKDF2_ITERS, this._VAULT_PBKDF2_LEGACY_ITERS]) {
      try {
        const key = await this._deriveKeyFromPassword(String(password), salt, iters);
        if ((await this._vaultDecWith(key, checkBlob)) === 'nymchat-vault-ok') return key;
      } catch (e) {}
    }
    return null;
  },

  webauthnAvailable() {
    return !!(window.PublicKeyCredential && navigator.credentials &&
      navigator.credentials.create && navigator.credentials.get);
  },

  async biometricAvailable() {
    try {
      if (!this.webauthnAvailable()) return false;
      if (!PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) return false;
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch (e) { return false; }
  },

  _vaultIsWebAuthn(method) { return method === 'biometric' || method === 'passkey'; },

  // On Apple platforms Biometric and Passkey are the same Face/Touch ID flow, so Biometric is hidden.
  _biometricRedundantWithPasskey() {
    try {
      const ua = navigator.userAgent || '';
      const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      const macSafari = /Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR/.test(ua);
      return iOS || macSafari;
    } catch (e) { return false; }
  },

  // platformOnly pins the built-in authenticator; otherwise the OS picker may offer synced passkeys and security keys.
  _webauthnRpId() { return location.hostname; },

  async _webauthnEnroll(salt, platformOnly) {
    const userId = crypto.getRandomValues(new Uint8Array(16));
    const authenticatorSelection = { userVerification: 'required', residentKey: 'required' };
    if (platformOnly) authenticatorSelection.authenticatorAttachment = 'platform';
    const method = platformOnly ? 'biometric' : 'passkey';
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Nymchat', id: this._webauthnRpId() },
        user: { id: userId, name: 'nym-vault', displayName: 'Nymchat Vault' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection,
        timeout: 60000,
        extensions: { prf: {} }
      }});
    } catch (e) { throw this._webauthnError(e, method); }
    if (!cred) throw this._webauthnError(null, method);
    // Derive via a follow-up get(), since PRF results are only reliable on get; also fails fast without PRF.
    const credId = this._vb64(new Uint8Array(cred.rawId));
    const key = await this._webauthnDeriveKey(credId, salt, method);
    return { credId, key };
  },

  _vaultErr(text) {
    const e = new Error(text);
    e.vaultText = text;
    return e;
  },

  _webauthnError(e, method) {
    const bio = method === 'biometric';
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'AbortError') {
      return this._vaultErr(bio ? 'Biometric unlock was canceled.' : 'The passkey request was canceled or timed out.');
    }
    if (name === 'SecurityError') {
      return this._vaultErr(bio ? 'Biometric unlock can\'t be used on this address.' : 'Passkeys can\'t be used on this address.');
    }
    return this._vaultErr(bio ? 'Biometric authentication failed.' : 'Your passkey could not be used.');
  },

  _vaultWrongSecret(method) {
    if (method === 'passkey') return 'That passkey did not unlock this identity. Try again.';
    if (method === 'biometric') return 'Biometric authentication failed.';
    return 'Wrong password or PIN. Try again.';
  },

  async _webauthnDeriveKey(credId, salt, method) {
    let assertion;
    try {
      assertion = await navigator.credentials.get({ publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ id: this._vb64d(credId), type: 'public-key' }],
        userVerification: 'required',
        timeout: 60000,
        extensions: { prf: { eval: { first: salt } } }
      }});
    } catch (e) { throw this._webauthnError(e, method); }
    if (!assertion) throw this._webauthnError(null, method);
    const ext = assertion.getClientExtensionResults ? assertion.getClientExtensionResults() : {};
    if (!ext.prf || !ext.prf.results || !ext.prf.results.first) {
      throw this._vaultErr('This passkey/authenticator does not support key derivation (WebAuthn PRF). Try a different passkey, or use a password or PIN instead.');
    }
    const prfOut = new Uint8Array(ext.prf.results.first);
    const base = await crypto.subtle.importKey('raw', prfOut, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', salt: new Uint8Array(0), info: new TextEncoder().encode('nym-vault'), hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  },

  _UNLOCK_KEY: 'nym_unlock_guard',
  _UNLOCK_FREE: 5,
  _UNLOCK_WAITS: [30, 60, 300, 900, 3600],

  _unlockAfter(fails) {
    const w = this._UNLOCK_WAITS;
    return fails < this._UNLOCK_FREE ? 0 : w[Math.min(fails - this._UNLOCK_FREE, w.length - 1)];
  },

  _unlockAll() {
    try {
      const j = JSON.parse(localStorage.getItem(this._UNLOCK_KEY) || '{}');
      return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch (e) { return {}; }
  },

  _unlockState(slot) {
    const s = this._unlockAll()[slot] || {};
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    return { n: n(s.n), u: n(s.u) };
  },

  _unlockPut(slot, state) {
    const all = this._unlockAll();
    all[slot] = state;
    try { localStorage.setItem(this._UNLOCK_KEY, JSON.stringify(all)); } catch (e) {}
  },

  unlockWait(slot = 'vault') {
    const s = this._unlockState(slot);
    const full = this._unlockAfter(s.n) * 1000;
    if (!full) return 0;
    const now = Date.now();
    let left = s.u - now;
    if (left > full) {
      left = full;
      this._unlockPut(slot, { n: s.n, u: now + full });
    }
    const held = (this._unlockHeld && this._unlockHeld[slot] || 0) - performance.now();
    left = Math.max(left, held);
    return left > 0 ? Math.ceil(left / 1000) : 0;
  },

  unlockTake(slot = 'vault') {
    const wait = this.unlockWait(slot);
    if (wait > 0) {
      const e = this._vaultErr(this._unlockWaitText(wait));
      e.unlockWait = wait;
      throw e;
    }
    const n = this._unlockState(slot).n + 1;
    const ms = this._unlockAfter(n) * 1000;
    if (!this._unlockHeld) this._unlockHeld = {};
    this._unlockHeld[slot] = ms ? performance.now() + ms : 0;
    this._unlockPut(slot, { n, u: ms ? Date.now() + ms : 0 });
  },

  unlockClear() {
    this._unlockHeld = {};
    try { localStorage.removeItem(this._UNLOCK_KEY); } catch (e) {}
  },

  _unlockWaitText(seconds) {
    return seconds < 120
      ? this._vt('Too many tries. Wait {n} seconds.', { n: seconds })
      : this._vt('Too many tries. Wait {n} minutes.', { n: Math.ceil(seconds / 60) });
  },

  async enableVault(method, password) {
    if (this.vaultEnabled()) throw this._vaultErr('Encryption is already enabled.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    let credId = null;
    if (this._vaultIsWebAuthn(method)) {
      const r = await this._webauthnEnroll(salt, method === 'biometric');
      this._vaultKey = r.key;
      credId = r.credId;
    } else {
      if (!password || String(password).length < this._VAULT_MIN_LEN) throw this._vaultErr('Choose a password or PIN of at least 6 characters.');
      this._vaultKey = await this._deriveKeyFromPassword(String(password), salt);
    }
    this._vaultMem = new Map();
    for (const name of this._VAULT_KEYS) {
      let cur = null;
      try { cur = localStorage.getItem(name); } catch (e) {}
      if (cur == null || String(cur).startsWith('enc:v1:')) continue;
      this._vaultMem.set(name, cur);
      try { localStorage.setItem(name, await this._vaultEncrypt(cur)); } catch (e) {}
    }
    await this._vaultProtectExtras();
    await this._vaultProtectPmCache();
    try { if (typeof this._meshPwKeepSession === 'function') this._meshPwKeepSession(); } catch (e) {}
    try {
      localStorage.setItem('nym_vault_salt', this._vb64(salt));
      localStorage.setItem('nym_vault_method', this._vaultIsWebAuthn(method) ? method : 'password');
      if (credId) localStorage.setItem('nym_vault_cred', credId);
      // A known token under the vault key lets unlock verify the key even with no identity secret stored.
      localStorage.setItem('nym_vault_check', await this._vaultEncrypt('nymchat-vault-ok'));
      localStorage.setItem('nym_vault_enabled', '1');
      // Only the non-sensitive preference syncs; clearing "don't ask" re-enables prompting on new devices.
      localStorage.setItem('nym_encrypt_at_rest_pref', '1');
      localStorage.removeItem('nym_encrypt_at_rest_prompt_dismissed');
    } catch (e) {
      throw this._vaultErr('Could not persist encryption settings.');
    }
    try { this.notePrefChanged('encryptAtRestPreferred'); } catch (e) {}
  },

  // Requires the vault to be unlocked.
  async disableVault() {
    if (!this.vaultEnabled()) return;
    if (!this._vaultKey) throw this._vaultErr('Unlock first to disable encryption.');
    for (const name of this._VAULT_KEYS) {
      let plain = this._vaultMem && this._vaultMem.has(name) ? this._vaultMem.get(name) : null;
      if (plain == null) {
        try {
          const blob = localStorage.getItem(name);
          if (blob && String(blob).startsWith('enc:v1:')) plain = await this._vaultDecrypt(blob);
        } catch (e) {}
      }
      try {
        if (plain != null) localStorage.setItem(name, plain);
      } catch (e) {}
    }
    await this._vaultUnprotectExtras();
    await this._vaultUnprotectPmCache();
    for (const name of this._VAULT_SEALED_ONLY) { try { localStorage.removeItem(name); } catch (e) {} }
    try {
      localStorage.removeItem('nym_vault_enabled');
      localStorage.removeItem('nym_vault_salt');
      localStorage.removeItem('nym_vault_method');
      localStorage.removeItem('nym_vault_cred');
      localStorage.removeItem('nym_vault_check');
    } catch (e) {}
    this._vaultKey = null;
    this._vaultMem = null;
    this._vaultShort = false;
  },

  // Proves passkey/biometric unlock with a fresh authenticator round-trip; password/PIN needs none.
  async testVaultUnlock() {
    if (!this.vaultEnabled() || !this._vaultIsWebAuthn(this.vaultMethod())) return true;
    try {
      const salt = this._vb64d(localStorage.getItem('nym_vault_salt') || '');
      const credId = localStorage.getItem('nym_vault_cred');
      if (!credId) return false;
      const freshKey = await this._webauthnDeriveKey(credId, salt, this.vaultMethod());
      const blob = localStorage.getItem('nym_vault_check');
      if (!blob) return false;
      const p = String(blob).split(':');
      if (p.length !== 4 || p[0] !== 'enc' || p[1] !== 'v1') return false;
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: this._vb64d(p[2]) }, freshKey, this._vb64d(p[3]));
      return new TextDecoder().decode(pt) === 'nymchat-vault-ok';
    } catch (e) { return false; }
  },

  async unlockVault(password, given) {
    if (!this.vaultEnabled()) return true;
    let salt;
    try { salt = this._vb64d(localStorage.getItem('nym_vault_salt') || ''); } catch (e) { throw this._vaultErr('Vault metadata is corrupt.'); }
    const method = this.vaultMethod();
    let short = false;
    if (given) {
      this._vaultKey = given.key || given;
      short = !!given.short;
    } else if (this._vaultIsWebAuthn(method)) {
      const credId = localStorage.getItem('nym_vault_cred');
      if (!credId) throw this._vaultErr('Passkey credential is missing.');
      this._vaultKey = await this._webauthnDeriveKey(credId, salt, method);
    } else {
      if (!password) throw this._vaultErr('Enter your password or PIN.');
      this.unlockTake();
      short = String(password).length < this._VAULT_MIN_LEN;
      const check0 = localStorage.getItem('nym_vault_check');
      if (check0 && String(check0).startsWith('enc:v1:')) {
        const matched = await this._matchPasswordKey(String(password), salt, check0);
        if (!matched) throw this._vaultErr(this._vaultWrongSecret(method));
        this._vaultKey = matched;
      } else {
        this._vaultKey = await this._deriveKeyFromPassword(String(password), salt);
      }
    }
    // Verify against the check token first; _vaultDecrypt throws on the AES-GCM tag if the key is wrong.
    const mem = new Map();
    let verifiedOne = false;
    try {
      const check = localStorage.getItem('nym_vault_check');
      if (check && String(check).startsWith('enc:v1:')) {
        const v = await this._vaultDecrypt(check);
        if (v !== 'nymchat-vault-ok') throw this._vaultErr('Vault verification failed.');
        verifiedOne = true;
      }
    } catch (e) {
      throw this._vaultErr(this._vaultWrongSecret(method));
    }
    for (const name of this._VAULT_KEYS) {
      let blob = null;
      try { blob = localStorage.getItem(name); } catch (e) {}
      if (!blob) continue;
      if (String(blob).startsWith('enc:v1:')) {
        mem.set(name, await this._vaultDecrypt(blob));
        verifiedOne = true;
      } else {
        mem.set(name, blob);
      }
    }
    if (!verifiedOne) {
      // Nothing encrypted to verify against: the freshly-enabled empty-identity case.
    }
    this._vaultMem = mem;
    if (!this._vaultIsWebAuthn(method)) this.unlockClear();
    this._vaultShort = short;
    try { if (typeof this._meshRestoreGroupKeys === 'function') this._meshRestoreGroupKeys().catch(() => {}); } catch (e) {}
    return true;
  },

  async changeVaultPassword(current, next) {
    if (!this.vaultEnabled() || this._vaultIsWebAuthn(this.vaultMethod())) return false;
    if (String(next || '').length < this._VAULT_MIN_LEN) throw this._vaultErr('Use at least 6 characters.');
    if (typeof this.duressMatches === 'function' && await this.duressMatches(next)) throw this._vaultErr('That is your duress PIN. Choose a different one.');
    const saltB64 = localStorage.getItem('nym_vault_salt');
    const check = localStorage.getItem('nym_vault_check');
    if (!saltB64 || !check) return false;
    let oldKey;
    if (current == null) {
      if (!this._vaultShort || !this._vaultKey) return false;
      oldKey = this._vaultKey;
    } else {
      if (!current) return false;
      this.unlockTake();
      try {
        oldKey = await this._matchPasswordKey(String(current), this._vb64d(saltB64), check);
        if (!oldKey) return false;
      } catch (e) { return false; }
      this.unlockClear();
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await this._deriveKeyFromPassword(String(next), salt);
    const writes = new Map();
    for (const name of [...this._VAULT_KEYS, ...this._vaultExtraKeyNames(), ...this._VAULT_SEALED_ONLY]) {
      const blob = localStorage.getItem(name);
      if (!blob || !String(blob).startsWith('enc:v1:')) continue;
      writes.set(name, await this._vaultEncWith(key, await this._vaultDecWith(oldKey, blob)));
    }
    writes.set('nym_vault_check', await this._vaultEncWith(key, 'nymchat-vault-ok'));
    writes.set('nym_vault_salt', this._vb64(salt));
    const before = new Map();
    for (const name of writes.keys()) before.set(name, localStorage.getItem(name));
    try {
      for (const [name, value] of writes) localStorage.setItem(name, value);
    } catch (e) {
      for (const [name, value] of before) {
        try { if (value == null) localStorage.removeItem(name); else localStorage.setItem(name, value); } catch (e2) {}
      }
      throw e;
    }
    this._vaultKey = key;
    this._vaultShort = false;
    if (typeof this._cacheGetAll === 'function') {
      try {
        const all = await this._cacheGetAll('pms');
        for (const rec of all) {
          if (!rec || !rec.key || rec.enc !== 'v1' || typeof rec.payload !== 'string') continue;
          try {
            const payload = await this._vaultEncWith(key, await this._vaultDecWith(oldKey, rec.payload));
            await this._cachePut('pms', { key: rec.key, enc: 'v1', payload });
          } catch (e) {}
        }
      } catch (e) {}
    }
    return true;
  },

  // Escape hatch for a forgotten password; the encrypted identity is unrecoverable and discarded.
  resetVault() {
    this.unlockClear();
    for (const name of this._VAULT_KEYS) { try { localStorage.removeItem(name); } catch (e) {} }
    try { if (typeof this.pqRootWipe === 'function') this.pqRootWipe(); } catch (e) {}
    // Extras and PM cache records under the discarded key are unrecoverable, so drop them.
    this._vaultDiscardExtras();
    for (const name of this._VAULT_SEALED_ONLY) { try { localStorage.removeItem(name); } catch (e) {} }
    try { if (typeof this.clearPMCache === 'function') this.clearPMCache(); } catch (e) {}
    try {
      localStorage.removeItem('nym_vault_enabled');
      localStorage.removeItem('nym_vault_salt');
      localStorage.removeItem('nym_vault_method');
      localStorage.removeItem('nym_vault_cred');
      localStorage.removeItem('nym_vault_check');
    } catch (e) {}
    this._vaultKey = null;
    this._vaultMem = null;
    this._vaultShort = false;
  },

  // Reloads to a bare URL so no half-logged-in or stale route state survives.
  _forgetIdentityAndReload() {
    // Bounded, and before resetVault takes the key that signs it.
    try {
      Promise.race([
        this.purgeServerRecords('nymchat'),
        new Promise((done) => setTimeout(done, 2500))
      ]).catch(() => { }).then(() => this._forgetIdentityNow());
      return;
    } catch (e) { }
    this._forgetIdentityNow();
  },

  async _forgetIdentityNow() {
    this.resetVault();
    try { if (typeof this.acctForget === 'function' && await this.acctForget()) return; } catch (e) {}
    for (const name of [
      'nym_nostr_login_method', 'nym_nostr_login_pubkey', 'nym_nostr_login_npub',
      'nym_auto_ephemeral', 'nym_auto_ephemeral_nick',
      'nym_auto_ephemeral_channel', 'nym_last_view', 'nym_purchases_cache', 'nym_active_style', 'nym_active_flair',
      'nym_bio', 'nym_lightning_address_global', 'nym_avatar_url', 'nym_banner_url', 'nym_nostr_ref_cache'
    ]) { try { localStorage.removeItem(name); } catch (e) {} }
    try { location.replace(location.origin + location.pathname); }
    catch (e) { try { location.reload(); } catch (e2) {} }
  },

  async unlockVaultAtBoot() {
    if (!this.vaultEnabled() || this._vaultKey) return;
    await this._unlockVaultAtBoot();
    if (this._vaultShort) setTimeout(() => this.maybePromptLongerPin(), 3000);
  },

  async _unlockVaultAtBoot() {
    try { this.applyColorMode(); } catch (e) {}
    try {
      const pass = typeof this._duressTakePass === 'function' ? await this._duressTakePass() : null;
      if (pass && await this.unlockVault('', pass)) return;
    } catch (e) { this._vaultKey = null; }
    const result = await this._vaultPromptModal();
    if (result === 'reset') this._forgetIdentityAndReload();
  },

  _vt(text, vars) {
    if (typeof this._ac === 'function') return this._ac(text, vars);
    let s = text;
    if (vars) for (const k of Object.keys(vars)) s = s.split('{' + k + '}').join(String(vars[k]));
    return s;
  },

  _vaultPromptModal() {
    return new Promise((resolve) => {
      const method = this.vaultMethod();
      const webauthn = this._vaultIsWebAuthn(method);
      const label = this._vaultGateLabels(method);
      const o = this._vaultOverlay('gate');
      o.box.innerHTML =
        '<h1 class="nm-vault-title">Unlock your identity</h1>' +
        '<p class="nm-vault-lede"></p>' +
        (webauthn ? '' : '<label class="nm-vault-label" for="nymVaultPw">Password or PIN</label>' +
          '<input id="nymVaultPw" type="password" autocomplete="off" class="form-input">') +
        '<p id="nymVaultErr" class="nm-vault-error-line" role="alert" hidden></p>' +
        '<div class="nm-vault-actions">' +
        '<button id="nymVaultGo" class="send-btn"></button>' +
        '<button id="nymVaultReset" class="icon-btn"></button>' +
        '</div>' +
        '<p id="nymVaultBusy" class="nm-vault-busy" role="status" hidden>Unlocking…</p>';
      o.box.querySelector('.nm-vault-lede').textContent = label.lede;
      o.box.querySelector('#nymVaultGo').textContent = label.go;
      o.box.querySelector('#nymVaultReset').textContent = label.forget;
      this._vaultWordmark(o);
      const inp = o.box.querySelector('#nymVaultPw');
      const goBtn = o.box.querySelector('#nymVaultGo');
      const resetBtn = o.box.querySelector('#nymVaultReset');
      const err = o.box.querySelector('#nymVaultErr');
      const busy = o.box.querySelector('#nymVaultBusy');
      let working = false;
      const setWorking = (on) => {
        working = on;
        busy.hidden = !on;
        goBtn.disabled = on;
        resetBtn.disabled = on;
        if (inp) inp.disabled = on;
      };
      let ticking = null;
      const waiting = () => {
        const left = inp ? this.unlockWait() : 0;
        if (!left) return false;
        err.textContent = this._unlockWaitText(left);
        err.hidden = false;
        inp.disabled = true;
        goBtn.disabled = true;
        if (!ticking) {
          ticking = setInterval(() => {
            const now = this.unlockWait();
            if (now > 0) { err.textContent = this._unlockWaitText(now); return; }
            clearInterval(ticking);
            ticking = null;
            err.hidden = true;
            inp.disabled = false;
            goBtn.disabled = false;
            inp.focus();
          }, 1000);
        }
        return true;
      };
      const go = async () => {
        if (working || ticking) return;
        err.hidden = true;
        setWorking(true);
        try {
          await this.unlockVault(inp ? (inp.value || '') : '');
        } catch (e) {
          this._vaultKey = null;
          if (inp && !(e && e.unlockWait) && typeof this.duressTry === 'function' && await this.duressTry(inp.value)) return;
          setWorking(false);
          if (waiting()) { inp.value = ''; return; }
          err.textContent = this._vt(e && e.vaultText ? e.vaultText : 'Unlock failed.');
          err.hidden = false;
          if (inp) { inp.value = ''; inp.focus(); } else goBtn.focus();
          return;
        }
        o.close();
        resolve('ok');
      };
      goBtn.onclick = go;
      resetBtn.onclick = async () => {
        if (working) return;
        o.hide();
        const t = typeof this.acctForgetTarget === 'function' ? this.acctForgetTarget() : null;
        const ok = await this._vaultConfirm(this._vaultForgetMessage(), {
          title: this._vt('Forget this identity?'),
          danger: true,
          okLabel: t && t.to ? this._vt('Forget') : this._vt('Delete and start over')
        });
        if (ok) { clearInterval(ticking); o.close(); resolve('reset'); return; }
        o.show();
        if (inp) inp.focus(); else goBtn.focus();
      };
      if (inp) { inp.focus(); inp.onkeydown = (e) => { if (e.key === 'Enter') go(); }; } else goBtn.focus();
      waiting();
    });
  },

  _vaultGateLabels(method) {
    if (method === 'passkey') {
      return {
        lede: this._vt('Your Nymchat identity is encrypted on this device. Use your passkey to unlock it.'),
        go: this._vt('Unlock with passkey'),
        forget: this._vt('Lost your passkey?')
      };
    }
    if (method === 'biometric') {
      return {
        lede: this._vt('Your Nymchat identity is encrypted on this device. Use your fingerprint, face or device unlock to open it.'),
        go: this._vt('Unlock with biometrics'),
        forget: this._vt('Can\'t unlock?')
      };
    }
    return {
      lede: this._vt('Your Nymchat identity is encrypted on this device. Enter your password or PIN to unlock it.'),
      go: this._vt('Unlock'),
      forget: this._vt('Forgot your password or PIN?')
    };
  },

  _vaultForgetMessage() {
    const t = typeof this.acctForgetTarget === 'function' ? this.acctForgetTarget() : null;
    if (t && t.to) return this._vt('This permanently deletes {nym} and its data on this device, and you will switch to {next}. Continue?', { nym: t.from, next: t.to });
    const vars = { nym: t && t.from ? t.from : this._vt('this identity') };
    const method = this.vaultMethod();
    if (method === 'passkey') return this._vt('Without your passkey, {nym} cannot be recovered. Starting over permanently deletes it and its data on this device, and you will return to the welcome screen. If you saved your nsec somewhere else, you can sign back in with it there.', vars);
    if (method === 'biometric') return this._vt('Without your biometrics, {nym} cannot be recovered. Starting over permanently deletes it and its data on this device, and you will return to the welcome screen. If you saved your nsec somewhere else, you can sign back in with it there.', vars);
    return this._vt('Without the password or PIN, {nym} cannot be recovered. Starting over permanently deletes it and its data on this device, and you will return to the welcome screen. If you saved your nsec somewhere else, you can sign back in with it there.', vars);
  },

  _hasPersistedSecret() {
    for (const name of this._VAULT_KEYS) {
      try { if (localStorage.getItem(name)) return true; } catch (e) {}
    }
    return false;
  },

  maybePromptLongerPin() {
    if (!this._vaultShort || this._longerPinShown) return;
    const at = document.activeElement;
    const typing = at && at !== document.body && (at.value || (at.isContentEditable && at.textContent));
    if (typing || document.querySelector('.modal.active, .tutorial-overlay.active, [data-sheet].active')) {
      setTimeout(() => this.maybePromptLongerPin(), 2000);
      return;
    }
    this._longerPinShown = true;
    this.openVaultSettings({ longer: true });
  },

  // Only the boolean preference crosses devices, so each device creates its own factor here.
  maybePromptEncryptAtRest() {
    if (this._atRestPromptShown) return;
    try {
      if (this.vaultEnabled()) return;
      if (localStorage.getItem('nym_encrypt_at_rest_pref') !== '1') return;
      if (localStorage.getItem('nym_encrypt_at_rest_prompt_dismissed') === '1') return;
      if (!this._hasPersistedSecret()) return;
    } catch (e) { return; }
    this._atRestPromptShown = true;
    const dismiss = () => { try { localStorage.setItem('nym_encrypt_at_rest_prompt_dismissed', '1'); } catch (e) {} };
    const o = this._vaultOverlay();
    o.box.innerHTML =
      '<div class="modal-header">Protect your identity here too?</div>' +
      '<div class="modal-body"><p class="form-hint nm-vault-text">You protect your identity key with encryption on another device. ' +
      'Set it up on this device as well so your saved key can\'t be read without unlocking. ' +
      'You\'ll choose a password, PIN, or passkey for this device.</p></div>' +
      '<div class="modal-actions">' +
      '<button id="nymAREskip" class="icon-btn">Not now</button>' +
      '<button id="nymAREgo" class="send-btn">Set up</button>' +
      '</div>';
    o.box.querySelector('#nymAREskip').onclick = () => { dismiss(); o.close(); };
    o.box.querySelector('#nymAREgo').onclick = () => { dismiss(); o.close(); try { this.openVaultSettings(); } catch (e) {} };
  },

  _vaultConfirm(msg, opts) {
    return (typeof window.showAppConfirm === 'function') ? window.showAppConfirm(msg, opts) : Promise.resolve(confirm(msg));
  },
  _vaultAlert(msg, opts) {
    return (typeof window.showAppAlert === 'function') ? window.showAppAlert(msg, opts) : Promise.resolve(alert(msg));
  },

  _vaultWordmark(o) {
    try {
      const src = document.querySelector('pre.logo-ascii');
      const mark = document.createElement('pre');
      mark.className = 'logo-ascii nm-vault-wordmark';
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', 'Nymchat');
      mark.textContent = src ? src.textContent : 'Nymchat';
      o.box.insertBefore(mark, o.box.firstChild);
      if (typeof this.bindPanicHold === 'function') {
        this.bindPanicHold(mark, () => {
          o.close();
          this.panicWipe();
        });
      }
    } catch (e) {}
  },

  _vaultOverlay(kind) {
    const ov = document.createElement('div');
    ov.className = 'modal active nm-vault-overlay' + (kind === 'gate' ? ' nm-vault-gate' : '');
    const box = document.createElement('div');
    box.className = 'modal-content nm-vault-box';
    ov.appendChild(box);
    document.body.appendChild(ov);
    return {
      box,
      close: () => { try { document.body.removeChild(ov); } catch (e) {} },
      hide: () => { ov.style.display = 'none'; },
      show: () => { ov.style.display = ''; }
    };
  },

  async _verifyPassword(password) {
    try {
      if (!password) return false;
      const salt = this._vb64d(localStorage.getItem('nym_vault_salt') || '');
      const blob = localStorage.getItem('nym_vault_check');
      if (!blob || !String(blob).startsWith('enc:v1:')) return false;
      return !!(await this._matchPasswordKey(String(password), salt, blob));
    } catch (e) { return false; }
  },

  _vaultMethodName() {
    const m = this.vaultMethod();
    if (m === 'passkey') return 'Passkey (device, security key, or synced)';
    if (m === 'biometric') return 'Biometrics';
    return 'Password or PIN';
  },

  _vaultManage(o, opts) {
    const webauthn = this._vaultIsWebAuthn(this.vaultMethod());
    const view = document.createElement('div');
    view.className = 'nm-vault-view';
    o.box.appendChild(view);
    let working = false;
    const field = (id, label, auto) =>
      '<div class="form-group"><label class="form-label" for="' + id + '">' + label + '</label>' +
      '<input id="' + id + '" type="password" autocomplete="' + auto + '" class="form-input"></div>';
    const statusLine = '<p id="nymVStatus" class="form-hint nm-vault-status" role="status"></p>';
    const status = (msg) => { const el = view.querySelector('#nymVStatus'); if (el) el.textContent = msg ? this._vt(msg) : ''; };
    const plain = (msg) => { view.querySelector('#nymVStatus').textContent = msg; };
    const lock = (on) => {
      working = on;
      view.querySelectorAll('button, input').forEach((el) => { el.disabled = on; });
    };
    const main = () => {
      view.innerHTML =
        '<div class="modal-header">Identity encryption</div>' +
        '<div class="modal-body"><p class="form-hint nm-vault-text" id="nymVMethodText"></p></div>' +
        '<div class="modal-actions nm-vault-manage-actions">' +
        (webauthn ? '' : '<button id="nymVChange" class="icon-btn">Change password or PIN</button>') +
        '<button id="nymVClose" class="icon-btn" data-sheet-close>Close</button>' +
        '<button id="nymVDisable" class="send-btn danger">Turn off</button>' +
        '</div>';
      view.querySelector('#nymVMethodText').textContent =
        this._vt('Your identity key is encrypted at rest ({method}).', { method: this._vt(this._vaultMethodName()) });
      view.querySelector('#nymVClose').onclick = o.close;
      const ch = view.querySelector('#nymVChange');
      if (ch) ch.onclick = change;
      view.querySelector('#nymVDisable').onclick = off;
    };
    const change = (longer) => {
      view.innerHTML =
        '<div class="modal-header">' + (longer === true ? 'Choose a longer password or PIN' : 'Change password or PIN') + '</div>' +
        '<div class="modal-body">' +
        (longer === true
          ? '<p class="form-hint nm-vault-text">Your password or PIN has fewer than 6 characters, so it is easier to guess. Choose a new one with at least 6 characters to keep your identity safe on this device.</p>'
          : '<p class="form-hint nm-vault-text">Enter your current password or PIN, then choose a new one.</p>' +
            field('nymVCur', 'Current password or PIN', 'current-password')) +
        field('nymVNew', 'New password or PIN', 'new-password') +
        field('nymVNew2', 'Confirm', 'new-password') +
        statusLine +
        '</div>' +
        '<div class="modal-actions">' +
        '<button id="nymVCancel" class="icon-btn" data-sheet-close>' + (longer === true ? 'Not now' : 'Cancel') + '</button>' +
        '<button id="nymVChangeGo" class="send-btn">Change</button>' +
        '</div>';
      const cur = view.querySelector('#nymVCur');
      const next = view.querySelector('#nymVNew');
      const next2 = view.querySelector('#nymVNew2');
      const go = async () => {
        if (working) return;
        if (cur && !cur.value) { status('Enter your password or PIN.'); return; }
        if (next.value.length < 6) { status('Use at least 6 characters.'); return; }
        if (next.value !== next2.value) { status('The two entries do not match.'); return; }
        status('');
        lock(true);
        let ok = false;
        try { ok = await this.changeVaultPassword(cur ? cur.value : null, next.value); } catch (e) {
          if (e && e.unlockWait) { lock(false); cur.value = ''; plain(e.vaultText); return; }
          if (e && e.vaultText) { lock(false); next.value = ''; next2.value = ''; next.focus(); status(e.vaultText); return; }
          ok = false;
        }
        lock(false);
        if (!ok && !cur) { change(); return; }
        if (!ok) { cur.value = ''; cur.focus(); status('Your current password or PIN is incorrect.'); return; }
        o.close();
        this._vaultAlert(this._vt('Password or PIN changed.'));
      };
      view.querySelector('#nymVCancel').onclick = o.close;
      view.querySelector('#nymVChangeGo').onclick = go;
      next2.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      (cur || next).focus();
    };
    const off = () => {
      view.innerHTML =
        '<div class="modal-header">Turn off identity encryption</div>' +
        '<div class="modal-body">' +
        (webauthn
          ? '<p class="form-hint nm-vault-text">Confirm with your passkey or biometric to turn off identity encryption.</p>'
          : '<p class="form-hint nm-vault-text">Enter your password or PIN to turn off identity encryption.</p>' +
            field('nymVOffPw', 'Password or PIN', 'current-password')) +
        (typeof this.duressState === 'function' && this.duressState().id
          ? '<p class="form-hint nm-vault-text">Your duress PIN needs this lock. Turning it off can turn off the duress PIN and delete the decoy too.</p>' : '') +
        statusLine +
        '</div>' +
        '<div class="modal-actions">' +
        '<button id="nymVCancel" class="icon-btn" data-sheet-close>Cancel</button>' +
        '<button id="nymVOffGo" class="send-btn danger">Turn off</button>' +
        '</div>';
      const pw = view.querySelector('#nymVOffPw');
      const go = async () => {
        if (working) return;
        if (!this._vaultKey) { status('Unlock the app first, then turn off encryption.'); return; }
        if (pw && !pw.value) { status('Enter your password or PIN.'); return; }
        status('');
        lock(true);
        let ok = false;
        let wait = '';
        try {
          if (webauthn) ok = await this.testVaultUnlock();
          else {
            this.unlockTake();
            ok = await this._verifyPassword(pw.value);
            if (ok) this.unlockClear();
          }
        } catch (e) {
          ok = false;
          if (e && e.unlockWait) wait = e.vaultText;
        }
        if (!ok) {
          lock(false);
          if (pw) { pw.value = ''; pw.focus(); }
          if (wait) plain(wait);
          else status(webauthn ? 'Re-authentication failed. Encryption was not turned off.' : 'Your current password or PIN is incorrect.');
          return;
        }
        try { await this.disableVault(); } catch (e) {
          lock(false);
          status(e && e.vaultText ? e.vaultText : 'Re-authentication failed. Encryption was not turned off.');
          return;
        }
        o.close();
        if (typeof this.duressTidy === 'function') await this.duressTidy().catch(() => {});
        if (opts && opts.forDuress) { this.openVaultSettings(opts); return; }
        this._vaultAlert(this._vt('Encryption turned off.'));
      };
      view.querySelector('#nymVCancel').onclick = o.close;
      view.querySelector('#nymVOffGo').onclick = go;
      if (pw) { pw.onkeydown = (e) => { if (e.key === 'Enter') go(); }; pw.focus(); }
    };
    if (opts && opts.forDuress && webauthn) off();
    else if (opts && opts.longer && !webauthn) change(true);
    else main();
  },

  async openVaultSettings(opts) {
    const forDuress = !!(opts && opts.forDuress);
    const enabled = this.vaultEnabled();
    const bio = !forDuress && (await this.biometricAvailable()) && !this._biometricRedundantWithPasskey();
    const passkey = !forDuress && this.webauthnAvailable();
    const o = this._vaultOverlay();
    o.box.parentNode.setAttribute('data-sheet', '');
    if (enabled) {
      this._vaultManage(o, opts);
      return;
    }
    o.box.innerHTML =
      '<div class="modal-header">Encrypt identity key</div>' +
      '<div class="modal-body">' +
      '<p class="form-hint nm-vault-text">Protect your saved identity so it can\'t be read from this device without unlocking.</p>' +
      (forDuress ? '<p class="form-hint nm-vault-text" id="nymVStep">Step 1 of 2: choose your real PIN or password. Next, you choose the duress PIN.</p>' : '') +
      '<div class="form-group">' +
      '<label class="form-label">Method</label>' +
      '<select id="nymVMethod" class="form-select">' +
      '<option value="password">Password</option>' +
      '<option value="pin">PIN</option>' +
      (passkey ? '<option value="passkey">Passkey (device, security key, or synced)</option>' : '') +
      (bio ? '<option value="biometric">Biometrics</option>' : '') +
      '</select>' +
      '</div>' +
      '<div class="form-group"><label class="form-label" id="nymVPwLabel" for="nymVPw">Choose a password</label><input id="nymVPw" type="password" inputmode="text" autocomplete="new-password" class="form-input"></div>' +
      '<div class="form-group"><label class="form-label" for="nymVPw2">Confirm</label><input id="nymVPw2" type="password" autocomplete="new-password" class="form-input"></div>' +
      '<p id="nymVWaHint" class="form-hint nm-hidden">You\'ll be prompted to create/select a passkey. It must support the WebAuthn PRF extension; if it doesn\'t, pick a password or PIN instead.</p>' +
      (passkey || forDuress ? '' : '<p class="form-hint">Passkey/biometric unlock isn\'t available in this browser/app, so password or PIN is used.</p>') +
      '<p id="nymVStatus" class="form-hint nm-vault-status" role="status"></p>' +
      '</div>' +
      '<div class="modal-actions">' +
      '<button id="nymVCancel" class="icon-btn" data-sheet-close>Cancel</button>' +
      '<button id="nymVEnable" class="send-btn">' + (forDuress ? 'Next' : 'Enable') + '</button>' +
      '</div>';
    const methodSel = o.box.querySelector('#nymVMethod');
    if (forDuress) methodSel.value = 'pin';
    const pw = o.box.querySelector('#nymVPw');
    const pw2 = o.box.querySelector('#nymVPw2');
    const waHint = o.box.querySelector('#nymVWaHint');
    const statusEl = o.box.querySelector('#nymVStatus');
    const status = (msg) => { statusEl.textContent = msg; };
    const stripNonDigits = (el) => { if (methodSel.value === 'pin') el.value = el.value.replace(/[^0-9]/g, ''); };
    pw.addEventListener('input', () => stripNonDigits(pw));
    pw2.addEventListener('input', () => stripNonDigits(pw2));
    const syncPwVisibility = () => {
      const isWa = this._vaultIsWebAuthn(methodSel.value);
      const isPin = methodSel.value === 'pin';
      pw.parentNode.classList.toggle('nm-hidden', isWa);
      pw2.parentNode.classList.toggle('nm-hidden', isWa);
      if (waHint) waHint.classList.toggle('nm-hidden', !isWa);
      pw.setAttribute('inputmode', isPin ? 'numeric' : 'text');
      pw2.setAttribute('inputmode', isPin ? 'numeric' : 'text');
      o.box.querySelector('#nymVPwLabel').textContent = isPin ? 'Choose a PIN code' : 'Choose a password';
      if (isPin) { stripNonDigits(pw); stripNonDigits(pw2); }
    };
    methodSel.onchange = syncPwVisibility; syncPwVisibility();
    o.box.querySelector('#nymVCancel').onclick = o.close;
    o.box.querySelector('#nymVEnable').onclick = async () => {
      const method = this._vaultIsWebAuthn(methodSel.value) ? methodSel.value : 'password';
      try {
        if (!this._vaultIsWebAuthn(method)) {
          if ((pw.value || '').length < 6) { status('Use at least 6 characters.'); return; }
          if (pw.value !== pw2.value) { status('The two entries do not match.'); return; }
        }
        const btn = o.box.querySelector('#nymVEnable');
        await this.enableVault(method, pw.value);
        // Prove a real unlock works before relying on it; roll back if it can't so the user is never locked out.
        if (this._vaultIsWebAuthn(method)) {
          if (btn) { btn.textContent = 'Confirm unlock…'; btn.disabled = true; }
          const ok = await this.testVaultUnlock();
          if (!ok) {
            try { await this.disableVault(); } catch (e) { this.resetVault(); }
            o.close();
            this._vaultAlert('Could not verify your ' + (method === 'passkey' ? 'passkey' : 'biometric') +
              ' unlock, so encryption was NOT enabled and your identity is unchanged. ' +
              'Your authenticator may not support WebAuthn PRF — try a different passkey, or use a password/PIN.');
            return;
          }
        }
        o.close();
        if (forDuress) { this.openDuressSettings({ step: 2 }); return; }
        this._vaultAlert('Identity encryption enabled and verified. You\'ll be asked to unlock on next launch.');
      } catch (e) { status(e && e.vaultText ? e.vaultText : 'Could not enable encryption.'); }
    };
  }

});
