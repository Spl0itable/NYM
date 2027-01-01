import 'dart:math' as math;
import 'dart:typed_data';

import '../../../core/crypto/bech32_codec.dart' as bech32;
import '../../../core/crypto/keys.dart';
import 'key_backup_crypto.dart';
import 'key_backup_store.dart';

class BackupCandidate {
  BackupCandidate({
    required this.secretHex,
    required this.pubkeyHex,
    required this.entries,
    this.pqCode,
    this.pqIgnored = false,
  });

  final String secretHex;
  final String? pqCode;
  final bool pqIgnored;
  final String pubkeyHex;
  final List<BackupEntry> entries;

  String get npub => bech32.encodeNpub(pubkeyHex);

  BackupSecret get backup =>
      BackupSecret(secretHex: secretHex, pqCode: pqCode, pqIgnored: pqIgnored);
}

String shortNpub(String npub) {
  if (npub.length <= 20) return npub;
  return '${npub.substring(0, 12)}…${npub.substring(npub.length - 6)}';
}

class KeyBackupSession {
  KeyBackupSession({
    required this.store,
    required this.accountId,
    required this._deriver,
  });

  final KeyBackupStore store;
  final String accountId;
  final BackupKeyDeriver _deriver;

  static Future<KeyBackupSession> open(
    KeyBackupStore store, {
    required BackupKeyDeriver deriver,
  }) async {
    final accountId = await store.signIn();
    return KeyBackupSession(store: store, accountId: accountId, deriver: deriver);
  }

  Future<List<BackupEntry>> load() async {
    final out = <BackupEntry>[];
    Object? failed;
    for (final entry in await store.list()) {
      try {
        out.add(BackupEntry(id: entry.id, payload: await store.read(entry)));
      } on KeyBackupAuthExpired {
        rethrow;
      } catch (e) {
        failed = e;
      }
    }
    if (out.isEmpty && failed != null) throw failed;
    return out;
  }

  Future<List<BackupCandidate>> openWith(
      String secret, List<BackupEntry> entries) async {
    final pin = isValidBackupPin(secret);
    final keys = <String, Uint8List>{};
    final opened = <(BackupEntry, BackupSecret)>[];
    try {
      for (final entry in entries) {
        final payload = entry.payload ?? '';
        final sealed = splitSealedBackup(payload);
        if (pin != (sealed == null)) continue;
        final id = sealed == null ? '' : bytesToHex(sealed.salt);
        final key = keys[id] ??= await _deriver(
            secret, sealed?.salt ?? backupSalt(store.cloud, accountId));
        final bundle = decryptBackupSecret(sealed?.body ?? payload, key);
        if (bundle != null) opened.add((entry, bundle));
      }
    } finally {
      keys.values.forEach(wipeBytes);
    }
    return _group(opened);
  }

  List<BackupCandidate> _group(List<(BackupEntry, BackupSecret)> opened) {
    final byPubkey = <String, BackupCandidate>{};
    for (final (entry, bundle) in opened) {
      final secret = bundle.secretHex;
      final sk = hexToBytes(secret);
      final String pubkey;
      try {
        pubkey = getPublicKeyHex(sk);
      } catch (_) {
        continue;
      } finally {
        wipeBytes(sk);
      }
      final existing = byPubkey[pubkey];
      if (existing != null) {
        existing.entries.add(entry);
        if (existing.pqCode == null &&
            (bundle.pqCode != null || bundle.pqIgnored)) {
          byPubkey[pubkey] = BackupCandidate(
            secretHex: secret,
            pubkeyHex: pubkey,
            entries: existing.entries,
            pqCode: bundle.pqCode,
            pqIgnored: bundle.pqCode == null,
          );
        }
      } else {
        byPubkey[pubkey] = BackupCandidate(
          secretHex: secret,
          pubkeyHex: pubkey,
          entries: [entry],
          pqCode: bundle.pqCode,
          pqIgnored: bundle.pqIgnored,
        );
      }
    }
    return byPubkey.values.toList();
  }

  Future<List<BackupEntry>> entriesFor(
      String secret, List<BackupEntry> entries, String pubkeyHex) async {
    final found = await openWith(secret, entries);
    return [
      for (final c in found)
        if (c.pubkeyHex == pubkeyHex.toLowerCase()) ...c.entries,
    ];
  }

  Future<void> upload(String password, String secretHex,
      {String? pqCode}) async {
    await store.write(await sealBackup(secretHex, password,
        deriver: _deriver, pqCode: pqCode));
  }

  Future<void> deleteEntries(List<BackupEntry> entries) async {
    for (final e in entries) {
      await store.delete(e);
    }
  }
}

class PinThrottle {
  PinThrottle({DateTime Function()? now}) : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  int _failures = 0;
  DateTime? _until;

  int get failures => _failures;

  Duration get remaining {
    final until = _until;
    if (until == null) return Duration.zero;
    final left = until.difference(_now());
    return left.isNegative ? Duration.zero : left;
  }

  static Duration delayAfter(int failures) {
    if (failures <= 0) return Duration.zero;
    final seconds = math.min(300, 1 << math.min(failures, 9));
    return Duration(seconds: seconds);
  }

  void fail() {
    _failures++;
    _until = _now().add(delayAfter(_failures));
  }

  void reset() {
    _failures = 0;
    _until = null;
  }

  static final Map<BackupCloud, PinThrottle> _shared = {};

  static PinThrottle forCloud(BackupCloud cloud) =>
      _shared.putIfAbsent(cloud, PinThrottle.new);

  static void resetAll() => _shared.clear();
}
