import 'dart:convert';

import '../../core/constants/storage_keys.dart';
import '../../core/crypto/bech32_codec.dart' as bech32;
import '../../core/crypto/keys.dart' as keys;
import '../../core/utils/nym_utils.dart' show capNymBase;
import '../accounts/account_logic.dart';
import '../accounts/account_runtime.dart';
import '../i18n/i18n.dart';
import 'decoy_chats.dart';
import 'identity_vault.dart';

class DuressState {
  const DuressState({
    this.on = false,
    this.erase = false,
    this.covered = false,
    this.account,
  });

  final bool on;
  final bool erase;
  final bool covered;
  final AccountEntry? account;
}

class DuressMatch {
  const DuressMatch(this.current, this.target);

  final AccountEntry current;
  final AccountEntry target;

  bool get erase =>
      !current.isDecoy && target.decoy == AccountLogic.decoyErase;
}

class DuressException implements Exception {
  const DuressException(this.message);
  final String message;
  @override
  String toString() => message;
}

class DuressStore {
  DuressStore(this.runtime);

  final AccountRuntime runtime;

  static const String shownKey = 'nym_second_pin';
  static const int pinMin = 6;

  static const List<String> _lookKeys = [
    StorageKeys.theme,
    StorageKeys.colorMode,
    StorageKeys.textSize,
    StorageKeys.uiLanguage,
    StorageKeys.chatLayout,
    'nym_transparency_enabled',
    'nym_translate_language',
    'nym_time_format',
    'nym_date_format',
    'nym_timestamps',
    'nym_nick_style',
  ];

  AccountIndex get _index => runtime.index;

  String? _pref(String id, String key) => runtime.storedPref(id, key);

  bool _pinned(String id) =>
      _pref(id, StorageKeys.vaultEnabled) == 'true' &&
      (_pref(id, StorageKeys.vaultMethod) ?? 'password') != 'biometric';

  bool get ready {
    final id = _index.active;
    return id != null && _pinned(id);
  }

  DuressState get state {
    final index = _index;
    if (index.inDecoy) {
      final shown = runtime.prefs.getString(shownKey);
      return DuressState(
        covered: true,
        on: shown != null,
        erase: shown == '${AccountLogic.decoyErase}',
      );
    }
    final d = index.decoys;
    if (d.isEmpty) return const DuressState();
    return DuressState(
      on: true,
      erase: d.first.decoy == AccountLogic.decoyErase,
      account: d.first,
    );
  }

  Future<bool> _opens(AccountEntry a, String pin) async {
    if (!_pinned(a.id)) return false;
    final salt = _pref(a.id, StorageKeys.vaultSalt);
    final check = _pref(a.id, StorageKeys.vaultCheck);
    if (salt == null || check == null) return false;
    return IdentityVault.opens(pin, salt, check);
  }

  Future<DuressMatch?> find(String pin) async {
    final index = _index;
    final cur = index.activeAccount;
    if (cur == null || pin.isEmpty) return null;
    final others = cur.isDecoy ? index.reals : index.decoys;
    if (others.isEmpty) return null;
    final home = cur.isDecoy ? cur.returnTo : null;
    final ordered = [
      for (final a in others)
        if (a.id == home) a,
      for (final a in others)
        if (a.id != home) a,
    ];
    for (final a in ordered) {
      if (await _opens(a, pin)) return DuressMatch(cur, a);
    }
    return null;
  }

  Future<bool> matches(String pin) async =>
      !_index.inDecoy && await find(pin) != null;

  AccountPlan planFor(DuressMatch m) => runtime.plan(m.erase
      ? DecoyEraseOp(m.target.id)
      : SwitchAccountOp(m.target.id, unread: m.current.unread));

  Future<void> setUp({
    required String nym,
    required String pin,
    required bool erase,
  }) async {
    final mode = erase ? AccountLogic.decoyErase : AccountLogic.decoyHide;
    if (_index.inDecoy) {
      await runtime.prefs.setString(shownKey, '$mode');
      return;
    }
    if (!ready) {
      throw DuressException(
          tr('Turn on identity encryption with a password or PIN first.'));
    }
    if (pin.length < pinMin) {
      throw DuressException(tr('Use at least 6 characters.'));
    }
    for (final a in _index.reals) {
      if (await _opens(a, pin)) {
        throw DuressException(
            tr('Choose a PIN that is different from your real one.'));
      }
    }
    final sk = keys.generatePrivateKey();
    final pubkey = keys.getPublicKeyHex(sk);
    final nsec = bech32.encodeNsecBytes(sk);
    final npub = bech32.encodeNpub(pubkey);
    sk.fillRange(0, sk.length, 0);
    var base = nym.trim().replaceAll(
        RegExp(r'#[0-9a-f]{4}$', caseSensitive: false), '');
    base = capNymBase(base);
    if (base.isEmpty) base = 'nym';
    final full = '$base#${pubkey.substring(60)}';
    final sealed =
        await IdentityVault.seal(pin, {SecretKeys.nostrLoginNsec: nsec});
    final plan = runtime.plan(DecoyOp(
      id: runtime.newId(),
      pubkey: pubkey,
      method: 'nsec',
      nym: full,
      now: runtime.now(),
      mode: mode,
    ));
    if (!plan.ok) {
      throw DuressException(plan.error == 'cap'
          ? tr('Remove an identity first to make room for the decoy.')
          : tr('The duress PIN could not be saved. Try again.'));
    }
    final look = <String, Object>{};
    for (final k in _lookKeys) {
      final v = runtime.prefs.get(k);
      if (v != null) look[k] = v;
    }
    await runtime.addDecoy(plan, prefs: {
      ...look,
      'nym_nostr_login_method': 'nsec',
      'nym_nostr_login_pubkey': pubkey,
      'nym_nostr_login_npub': npub,
      'nym_nostr_login_profile': jsonEncode({'name': full, 'avatar': null}),
      'nym_nickname_$pubkey': full,
      'nym_tutorial_seen': 'true',
      StorageKeys.pqNoticeQuiet: '1',
      StorageKeys.botpmWelcomed: 'true',
      DecoyChats.key: '{}',
      StorageKeys.vaultEnabled: 'true',
      StorageKeys.vaultMethod: 'password',
      StorageKeys.vaultSalt: sealed.salt,
      StorageKeys.vaultCheck: sealed.check,
      StorageKeys.encryptAtRestPref: 'true',
    }, secrets: sealed.blobs);
  }

  Future<void> setErase(bool erase) async {
    final mode = erase ? AccountLogic.decoyErase : AccountLogic.decoyHide;
    if (_index.inDecoy) {
      await runtime.prefs.setString(shownKey, '$mode');
      return;
    }
    await runtime.commit(runtime.plan(DecoyModeOp(mode)));
  }

  Future<void> turnOff() async {
    if (_index.inDecoy) {
      await runtime.prefs.remove(shownKey);
      return;
    }
    await runtime.commit(runtime.plan(const DecoyOffOp()));
  }

  Future<void> tidy() async {
    final index = _index;
    if (index.inDecoy || index.active == null || index.decoys.isEmpty) return;
    if (index.reals.any((a) => _pinned(a.id))) return;
    await turnOff();
  }

  List<AccountEntry> get unprotected => _index.inDecoy
      ? const []
      : [
          for (final a in _index.reals)
            if (a.id != _index.active && !_pinned(a.id)) a,
        ];
}
