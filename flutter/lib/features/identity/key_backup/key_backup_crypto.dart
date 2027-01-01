import 'dart:convert';

import 'package:crypto/crypto.dart' as crypto;
import 'package:flutter/foundation.dart';

import '../../../core/crypto/keys.dart';
import '../../../core/crypto/nip44.dart' as nip44;
import '../../../core/crypto/pbkdf2.dart';
import '../../../core/crypto/pq.dart' as pq;
import '../pq_root.dart';

const String kKeyBackupFormat = 'nym-key-backup-v2';
const int kBackupPasswordMin = 12;
const int kBackupPasswordMax = 128;
const int kKeyBackupIterations = 600000;
const int kKeyBackupKeyBytes = 32;

enum BackupCloud {
  google('nym-google-backup', 'Google'),
  apple('nym-apple-backup', 'Apple');

  const BackupCloud(this.context, this.label);

  final String context;
  final String label;
}

typedef BackupKeyDeriver = Future<Uint8List> Function(
    String secret, Uint8List salt);

final RegExp _pinPattern = RegExp(r'^[0-9]{4,8}$');
final RegExp _digitsOnly = RegExp(r'^\p{Nd}+$', unicode: true);
final RegExp _sealedPattern =
    RegExp(r'^nymbk2\.([0-9a-f]{32})\.([A-Za-z0-9+/=]+)$');
final RegExp _secretPattern = RegExp(r'^[0-9a-f]{64}$');
final RegExp _pqTextPattern = RegExp(r'^nympq1[02-9ac-hj-np-z]+$');

bool isValidBackupPin(String pin) => _pinPattern.hasMatch(pin);

bool isBackupPasswordLength(String password) {
  final n = password.runes.length;
  return n >= kBackupPasswordMin && n <= kBackupPasswordMax;
}

enum BackupPasswordProblem { length, digits, same }

BackupPasswordProblem? backupPasswordProblem(String password) {
  if (!isBackupPasswordLength(password)) return BackupPasswordProblem.length;
  if (_digitsOnly.hasMatch(password)) return BackupPasswordProblem.digits;
  if (password.runes.toSet().length < 5) return BackupPasswordProblem.same;
  return null;
}

({Uint8List salt, String body})? splitSealedBackup(String payload) {
  final m = _sealedPattern.firstMatch(payload.trim());
  return m == null ? null : (salt: hexToBytes(m[1]!), body: m[2]!);
}

bool isOldBackup(String payload) => splitSealedBackup(payload) == null;

Uint8List backupSalt(BackupCloud cloud, String accountId) =>
    backupSaltFor(cloud.context, accountId);

Uint8List backupSaltFor(String context, String accountId) {
  final mac = crypto.Hmac(crypto.sha256, utf8.encode(context));
  return Uint8List.fromList(mac.convert(utf8.encode(accountId)).bytes);
}

Future<Uint8List> deriveBackupKey(String secret, Uint8List salt) {
  if (!isValidBackupPin(secret) && !isBackupPasswordLength(secret)) {
    return Future.error(ArgumentError('not a backup password or PIN'));
  }
  return pbkdf2Sha256(utf8.encode(secret), salt, kKeyBackupIterations);
}

Future<String> sealBackup(
  String secretHex,
  String password, {
  required BackupKeyDeriver deriver,
  String? pqCode,
  Uint8List? salt,
  Uint8List? nonce,
}) async {
  if (backupPasswordProblem(password) != null) {
    throw ArgumentError('the backup password is too weak');
  }
  final s = salt ?? randomBytes(16);
  final key = await deriver(password, s);
  try {
    return 'nymbk2.${bytesToHex(s)}.'
        '${encryptBackupSecret(secretHex, key, pqCode: pqCode, nonce: nonce)}';
  } finally {
    wipeBytes(key);
  }
}

class BackupSecret {
  const BackupSecret({
    required this.secretHex,
    this.pqCode,
    this.pqIgnored = false,
    this.created = false,
    this.strong = false,
  });

  final String secretHex;
  final String? pqCode;
  final bool pqIgnored;
  final bool created;
  final bool strong;
}

bool isValidBackupPqCode(String code) => pqRootFromCode(code) != null;

String newBackupPqCode() => pqRootToCode(pq.pqGenerateRoot());

String encodeBackupBundle(String secretHex, {String? pqCode}) {
  final sk = secretHex.toLowerCase();
  if (!_secretPattern.hasMatch(sk)) {
    throw ArgumentError('secret must be 64 hex characters');
  }
  final pq = pqCode?.trim();
  if (pq == null || pq.isEmpty) return '{"v":1,"sk":"$sk"}';
  if (!_pqTextPattern.hasMatch(pq)) {
    throw ArgumentError('pq must be a nympq1 code');
  }
  return '{"v":1,"sk":"$sk","pq":"$pq"}';
}

BackupSecret? parseBackupPlaintext(String plain) {
  if (_secretPattern.hasMatch(plain)) return BackupSecret(secretHex: plain);
  final Object? decoded;
  try {
    decoded = jsonDecode(plain);
  } catch (_) {
    return null;
  }
  if (decoded is! Map || decoded['v'] != 1) return null;
  final sk = decoded['sk'];
  if (sk is! String) return null;
  final secret = sk.toLowerCase();
  if (!_secretPattern.hasMatch(secret)) return null;
  if (hexToBytes(secret).length != 32) return null;
  if (!decoded.containsKey('pq') || decoded['pq'] == null) {
    return BackupSecret(secretHex: secret);
  }
  final pq = decoded['pq'];
  if (pq is String && isValidBackupPqCode(pq.trim())) {
    return BackupSecret(secretHex: secret, pqCode: pq.trim());
  }
  return BackupSecret(secretHex: secret, pqIgnored: true);
}

String encryptBackupSecret(String secretHex, Uint8List key,
    {String? pqCode, Uint8List? nonce}) {
  return nip44.encrypt(encodeBackupBundle(secretHex, pqCode: pqCode), key,
      nonce: nonce);
}

BackupSecret? decryptBackupSecret(String payload, Uint8List key) {
  try {
    return parseBackupPlaintext(nip44.decrypt(payload.trim(), key));
  } catch (_) {
    return null;
  }
}

void wipeBytes(Uint8List? bytes) {
  if (bytes == null) return;
  bytes.fillRange(0, bytes.length, 0);
}
