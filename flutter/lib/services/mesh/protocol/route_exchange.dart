import 'dart:convert';
import 'dart:typed_data';

import 'package:bip340/bip340.dart' as bip340;

import '../../../core/crypto/bech32_codec.dart' show decodeNpub, encodeNpub;
import '../../../core/crypto/keys.dart' show bytesToHex;
import '../noise/noise_crypto.dart';

class RouteBinding {
  const RouteBinding({
    required this.pubkey,
    required this.noisePublicKey,
    required this.signingPublicKey,
  });

  final String pubkey;
  final Uint8List noisePublicKey;
  final Uint8List signingPublicKey;
}

class RouteExchange {
  const RouteExchange._();

  static const String domain = 'bitchat-invite-v1';
  static const String _alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  static final RegExp _notice = RegExp(r'^\[(UN)?FAVORITED\](:|$)');
  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');

  static bool isFavoriteNotice(String text) => _notice.hasMatch(text.trim());

  static String b64uEncode(List<int> bytes) =>
      base64Url.encode(bytes).replaceAll('=', '');

  static Uint8List? b64uDecode(String s) {
    if (s.length % 4 == 1) return null;
    final vals = <int>[];
    for (final unit in s.codeUnits) {
      final ch = String.fromCharCode(unit);
      var v = _alphabet.indexOf(ch);
      if (ch == '+') v = 62;
      if (ch == '/') v = 63;
      if (v < 0) return null;
      vals.add(v);
    }
    final out = <int>[];
    for (var i = 0; i < vals.length; i += 4) {
      final a = vals[i];
      final b = i + 1 < vals.length ? vals[i + 1] : 0;
      final c = i + 2 < vals.length ? vals[i + 2] : 0;
      final d = i + 3 < vals.length ? vals[i + 3] : 0;
      final n = (a << 18) | (b << 12) | (c << 6) | d;
      out.add((n >> 16) & 255);
      if (i + 2 < vals.length) out.add((n >> 8) & 255);
      if (i + 3 < vals.length) out.add(n & 255);
    }
    return Uint8List.fromList(out);
  }

  static Uint8List digest(Uint8List noisePublicKey, Uint8List signingPublicKey) =>
      NoiseCrypto.sha256(<int>[
        ...utf8.encode(domain),
        ...noisePublicKey,
        ...signingPublicKey,
      ]);

  static String build(String pubkeyHex, Uint8List noisePublicKey,
          Uint8List signingPublicKey, Uint8List signature) =>
      '[FAVORITED]:${encodeNpub(pubkeyHex.toLowerCase())}:'
      '${b64uEncode(noisePublicKey)}:${b64uEncode(signingPublicKey)}:'
      '${b64uEncode(signature)}';

  static String? sign({
    required String pubkeyHex,
    required Uint8List noisePublicKey,
    required Uint8List signingPublicKey,
    required String? Function(String digestHex) signer,
  }) {
    if (noisePublicKey.length != 32 || signingPublicKey.length != 32) {
      return null;
    }
    if (!_hex64.hasMatch(pubkeyHex.toLowerCase())) return null;
    final sigHex = signer(bytesToHex(digest(noisePublicKey, signingPublicKey)));
    if (sigHex == null || sigHex.length != 128) return null;
    final sig = Uint8List(64);
    for (var i = 0; i < 64; i++) {
      sig[i] = int.parse(sigHex.substring(i * 2, i * 2 + 2), radix: 16);
    }
    return build(pubkeyHex, noisePublicKey, signingPublicKey, sig);
  }

  static String? _pubkeyFromNpub(String raw) {
    final s = raw.trim().toLowerCase();
    if (_hex64.hasMatch(s)) return s;
    if (!s.startsWith('npub1')) return null;
    try {
      final hex = decodeNpub(s);
      return _hex64.hasMatch(hex) ? hex : null;
    } catch (_) {
      return null;
    }
  }

  static RouteBinding? parse(String text) {
    final s = text.trim();
    if (!s.startsWith('[FAVORITED]:')) return null;
    final parts = s.split(':');
    if (parts.length < 5) return null;
    final pubkey = _pubkeyFromNpub(parts[1]);
    if (pubkey == null) return null;
    if (parts[2].contains('=') ||
        parts[3].contains('=') ||
        parts[4].contains('=')) {
      return null;
    }
    final noise = b64uDecode(parts[2]);
    final signing = b64uDecode(parts[3]);
    final sig = b64uDecode(parts[4]);
    if (noise == null || noise.length != 32) return null;
    if (signing == null || signing.length != 32) return null;
    if (sig == null || sig.length != 64) return null;
    try {
      if (!bip340.verify(
          pubkey, bytesToHex(digest(noise, signing)), bytesToHex(sig))) {
        return null;
      }
    } catch (_) {
      return null;
    }
    return RouteBinding(
        pubkey: pubkey, noisePublicKey: noise, signingPublicKey: signing);
  }
}
