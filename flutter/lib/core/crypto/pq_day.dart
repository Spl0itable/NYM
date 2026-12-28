import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';

import 'keys.dart';
import 'ml_kem.dart';
import 'nip44.dart' as nip44;
import 'pq.dart';

const String pq3Prefix = 'pq3.';

bool isPq3Payload(String? content) =>
    content != null && content.startsWith(pq3Prefix);

final RegExp _pq3Head = RegExp(r'^pq3\.(\d{1,6})\.');

int pq3Day(String content) {
  final m = _pq3Head.firstMatch(content);
  return m == null ? -1 : int.parse(m[1]!);
}

Uint8List _utf8(String s) => Uint8List.fromList(utf8.encode(s));

class FsChain {
  const FsChain(this.id, this.day, this.value, {this.replacedOn = 0});

  final String id;
  final int day;
  final String value;
  final int replacedOn;

  static final RegExp _id = RegExp(r'^[0-9a-f]{16}$');
  static final RegExp _value = RegExp(r'^[A-Za-z0-9_-]{43}$');

  static FsChain? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final g = raw['g'], d = raw['d'], c = raw['c'], x = raw['x'];
    if (g is! String || !_id.hasMatch(g)) return null;
    if (d is! int || d < 0 || d >= 1000000) return null;
    if (c is! String || !_value.hasMatch(c)) return null;
    return FsChain(g, d, c, replacedOn: x is int ? x : 0);
  }

  factory FsChain.fresh(int day) =>
      FsChain(bytesToHex(randomBytes(8)), day, b64uEncode(randomBytes(32)));

  FsChain replaced(int on) => FsChain(id, day, value, replacedOn: on);

  FsChain advancedTo(int to) {
    if (to <= day) return this;
    if (to - day > 4000) throw ArgumentError('chain too far behind');
    var c = b64uDecode(value);
    for (var d = day; d < to; d++) {
      c = nip44.hkdfExpand(c, _utf8('nymchat-fs/next'), 32);
    }
    return FsChain(id, to, b64uEncode(c), replacedOn: replacedOn);
  }

  FsDayKeys? keysFor(int on) {
    if (on < day) return null;
    final c = b64uDecode(advancedTo(on).value);
    final kem = mlKem768.keygen(nip44.hkdfExpand(c, _utf8('nymchat-fs/kem'), 64));
    final sk = nip44.hkdfExpand(c, _utf8('nymchat-fs/ec'), 32);
    return FsDayKeys(
        day: on,
        kemSk: kem.secretKey,
        kemPk: kem.publicKey,
        sk: sk,
        pk: getPublicKeyHex(sk));
  }

  Map<String, dynamic> toJson() => {
        'g': id,
        'd': day,
        'c': value,
        if (replacedOn > 0) 'x': replacedOn,
      };
}

class FsDayKeys {
  const FsDayKeys({
    required this.day,
    required this.kemSk,
    required this.kemPk,
    required this.sk,
    required this.pk,
  });

  final int day;
  final Uint8List kemSk;
  final Uint8List kemPk;
  final Uint8List sk;
  final String pk;

  FsPublic get public => FsPublic(day, kemPk, pk);

  Map<String, dynamic> toJson() => {
        'd': day,
        'ks': bytesToHex(kemSk),
        'kp': bytesToHex(kemPk),
        's': bytesToHex(sk),
        'p': pk,
      };

  static FsDayKeys fromJson(Map<dynamic, dynamic> m) => FsDayKeys(
        day: m['d'] as int,
        kemSk: hexToBytes(m['ks'] as String),
        kemPk: hexToBytes(m['kp'] as String),
        sk: hexToBytes(m['s'] as String),
        pk: m['p'] as String,
      );
}

class FsPublic {
  const FsPublic(this.day, this.kem, this.ec);

  final int day;
  final Uint8List kem;
  final String ec;

  static final RegExp _hex = RegExp(r'^[0-9a-f]{64}$');

  static FsPublic? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final d = raw['d'], k = raw['k'], x = raw['x'];
    if (d is! int || d < 0 || d >= 1000000) return null;
    if (k is! String || x is! String || !_hex.hasMatch(x)) return null;
    try {
      final kem = b64uDecode(k);
      return kem.length == mlKemPublicKeyLength ? FsPublic(d, kem, x) : null;
    } catch (_) {
      return null;
    }
  }

  Map<String, dynamic> toJson() => {'d': day, 'k': b64uEncode(kem), 'x': ec};
}

Pq2LayerKeys pq3LayerKeys({
  required Uint8List kemSharedSecret,
  required Uint8List ecdhSharedX,
  required int day,
  required Uint8List kemCipherText,
  required Uint8List recipKemPublicKey,
  required String recipEcPubkey,
  required String wrapPubkey,
  required String recipPubkey,
}) {
  final b = BytesBuilder(copy: false)
    ..add(utf8.encode('nymchat-pq3'))
    ..add(hexToBytes(wrapPubkey))
    ..add(hexToBytes(recipPubkey))
    ..add([(day >> 24) & 255, (day >> 16) & 255, (day >> 8) & 255, day & 255])
    ..add(kemCipherText)
    ..add(recipKemPublicKey)
    ..add(hexToBytes(recipEcPubkey));
  final info = b.toBytes();
  final prk = nip44.hkdfExtract(_utf8('nymchat-pq3-v1'),
      Uint8List.fromList([...kemSharedSecret, ...ecdhSharedX]));
  Uint8List out(String label, int n) => nip44.hkdfExpand(
      prk, Uint8List.fromList([...info, ...utf8.encode(label)]), n);
  return Pq2LayerKeys(out('key', 32), out('nonce', 12), info);
}

final _aead = Chacha20.poly1305Aead();

Future<String> pq3Seal(
    String inner, Uint8List wrapSk, String recipPubkey, FsPublic fs) async {
  if (fs.kem.length != mlKemPublicKeyLength) throw ArgumentError('bad day key');
  final enc = mlKem768.encapsulate(fs.kem, randomBytes(32));
  final k = pq3LayerKeys(
    kemSharedSecret: enc.sharedSecret,
    ecdhSharedX: nip44.ecdhSharedX(wrapSk, fs.ec),
    day: fs.day,
    kemCipherText: enc.cipherText,
    recipKemPublicKey: fs.kem,
    recipEcPubkey: fs.ec,
    wrapPubkey: getPublicKeyHex(wrapSk),
    recipPubkey: recipPubkey,
  );
  final box = await _aead.encrypt(utf8.encode(inner),
      secretKey: SecretKey(k.key), nonce: k.nonce, aad: k.aad);
  final outer = Uint8List.fromList([...box.cipherText, ...box.mac.bytes]);
  return '$pq3Prefix${fs.day}.${b64uEncode(enc.cipherText)}.${b64uEncode(outer)}';
}

Future<String> pq3Encrypt(String plaintext, Uint8List wrapSk,
        String recipPubkey, FsPublic fs) =>
    pq3Seal(
        nip44.encrypt(
            plaintext, nip44.getConversationKey(wrapSk, recipPubkey)),
        wrapSk,
        recipPubkey,
        fs);

Future<String> pq3Open(String content, String wrapPubkey, String recipPubkey,
    FsDayKeys day) async {
  final parts = content.split('.');
  if (parts.length != 4 || pq3Day(content) != day.day) {
    throw ArgumentError('malformed pq3 payload');
  }
  final cipherText = b64uDecode(parts[2]);
  if (cipherText.length != mlKemCipherTextLength) {
    throw ArgumentError('bad ml-kem ciphertext');
  }
  final outer = b64uDecode(parts[3]);
  if (outer.length < 16) throw ArgumentError('malformed pq3 payload');
  final k = pq3LayerKeys(
    kemSharedSecret: mlKem768.decapsulate(cipherText, day.kemSk),
    ecdhSharedX: nip44.ecdhSharedX(day.sk, wrapPubkey),
    day: day.day,
    kemCipherText: cipherText,
    recipKemPublicKey: day.kemPk,
    recipEcPubkey: day.pk,
    wrapPubkey: wrapPubkey,
    recipPubkey: recipPubkey,
  );
  return utf8.decode(await _aead.decrypt(
    SecretBox(outer.sublist(0, outer.length - 16),
        nonce: k.nonce, mac: Mac(outer.sublist(outer.length - 16))),
    secretKey: SecretKey(k.key),
    aad: k.aad,
  ));
}

Future<String> pq3OpenAny(String content, String wrapPubkey,
    String recipPubkey, List<FsDayKeys> days) async {
  for (final day in days) {
    try {
      return await pq3Open(content, wrapPubkey, recipPubkey, day);
    } catch (_) {}
  }
  throw StateError('no day key opens this');
}
