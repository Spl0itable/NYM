import 'dart:convert';
import 'dart:typed_data';

import '../../core/crypto/keys.dart';

const int kEcashNoteMax = 140;
const int _maxLength = 60000;
const int _maxProofs = 200;
const int _maxAmount = 2100000000000000;
const int _maxSafe = 9007199254740991;

final RegExp rxCashuTrigger = RegExp(r'cashu[AB][A-Za-z0-9_-]{40,}');
final RegExp _rxToken = RegExp(
  r'''(?<![\w/.#=&?"'-])(?:(?:web\+)?cashu:(?://)?)?(cashu[AB][A-Za-z0-9_-]{40,}={0,2})(?![\w-])''',
);
final RegExp _rxWhole = RegExp(r'^cashu([AB])([A-Za-z0-9_-]+={0,2})$');
final RegExp _rxScheme = RegExp(
  r'^(?:web\+)?cashu:(?://)?',
  caseSensitive: false,
);
final RegExp _rxHex = RegExp(r'^[0-9a-f]+$');
final RegExp _rxHex64 = RegExp(r'^[0-9a-f]{64}$');
final RegExp _rxHidden = RegExp(
  '[\\x00-\\x1F\\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFDD0-\uFDEF\uFFFD]',
);

class CashuDleq {
  const CashuDleq(this.e, this.s, this.r);
  final String e;
  final String s;
  final String r;
}

class CashuProof {
  const CashuProof({
    required this.id,
    required this.a,
    required this.s,
    required this.c,
    this.d,
  });

  final String id;
  final int a;
  final String s;
  final String c;
  final CashuDleq? d;

  CashuProof withId(String next) =>
      CashuProof(id: next, a: a, s: s, c: c, d: d);

  Map<String, dynamic> toJson() => {
    'id': id,
    'a': a,
    's': s,
    'c': c,
    if (d != null) 'd': {'e': d!.e, 's': d!.s, 'r': d!.r},
  };

  static CashuProof fromJson(Map<String, dynamic> m) {
    final d = m['d'];
    return CashuProof(
      id: m['id'] as String,
      a: m['a'] as int,
      s: m['s'] as String,
      c: m['c'] as String,
      d: d is Map
          ? CashuDleq(d['e'] as String, d['s'] as String, d['r'] as String)
          : null,
    );
  }

  static CashuProof? checked(
    Object? id,
    Object? amount,
    Object? secret,
    Object? c, [
    Object? e,
    Object? s,
    Object? r,
  ]) {
    if (id is! String ||
        !_rxHex.hasMatch(id) ||
        id.length < 16 ||
        id.length > 66) {
      return null;
    }
    if (amount is! int || amount <= 0 || amount > _maxAmount) return null;
    if (secret is! String || secret.isEmpty || secret.length > 4096)
      return null;
    if (c is! String ||
        !_rxHex.hasMatch(c) ||
        (c.length != 66 && c.length != 96)) {
      return null;
    }
    bool ok(Object? v) => v is String && _rxHex64.hasMatch(v);
    return CashuProof(
      id: id,
      a: amount,
      s: secret,
      c: c,
      d: ok(e) && ok(s) && ok(r)
          ? CashuDleq(e as String, s as String, r as String)
          : null,
    );
  }
}

int sumProofs(Iterable<CashuProof> list) => list.fold(0, (n, p) => n + p.a);

class CashuToken {
  const CashuToken({
    required this.token,
    required this.mint,
    required this.unit,
    required this.amount,
    required this.note,
    required this.proofs,
    required this.locked,
    required this.newer,
  });

  final String token;
  final String mint;
  final String unit;
  final int amount;
  final String note;
  final List<CashuProof> proofs;
  final bool locked;
  final bool newer;

  bool get usable => unit == 'sat' && !locked && !newer;
}

Uint8List _fromBase64(String text) {
  final t = text
      .replaceAll(RegExp(r'=+$'), '')
      .replaceAll('-', '+')
      .replaceAll('_', '/');
  return base64.decode(t.padRight((t.length + 3) ~/ 4 * 4, '='));
}

class _CborReader {
  _CborReader(this.bytes);
  final Uint8List bytes;
  int at = 0;

  void _need(int n) {
    if (n < 0 || at + n > bytes.length) throw const FormatException('cbor');
  }

  int _head(int low) {
    if (low < 24) return low;
    final size = switch (low) {
      24 => 1,
      25 => 2,
      26 => 4,
      27 => 8,
      _ => 0,
    };
    if (size == 0) throw const FormatException('cbor');
    _need(size);
    var n = 0;
    for (var i = 0; i < size; i++) {
      n = n * 256 + bytes[at++];
      if (n > _maxSafe || n < 0) throw const FormatException('cbor');
    }
    return n;
  }

  Object? item(int depth) {
    if (depth > 12) throw const FormatException('cbor');
    _need(1);
    final b = bytes[at++];
    final major = b >> 5, low = b & 31;
    if (major == 7) {
      if (low == 20 || low == 21) return low == 21;
      if (low == 22 || low == 23) return null;
      throw const FormatException('cbor');
    }
    final n = _head(low);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
      case 3:
        _need(n);
        final part = Uint8List.sublistView(bytes, at, at + n);
        at += n;
        return major == 2 ? part : utf8.decode(part);
      case 4:
        if (n > bytes.length) throw const FormatException('cbor');
        return [for (var i = 0; i < n; i++) item(depth + 1)];
      case 5:
        if (n > bytes.length) throw const FormatException('cbor');
        final out = <Object?, Object?>{};
        for (var i = 0; i < n; i++) {
          final k = item(depth + 1);
          if (out.containsKey(k)) throw const FormatException('cbor');
          out[k] = item(depth + 1);
        }
        return out;
      default:
        return item(depth + 1);
    }
  }

  Object? read() {
    final v = item(0);
    if (at != bytes.length) throw const FormatException('cbor');
    return v;
  }
}

void _cborHead(BytesBuilder out, int major, int n) {
  final m = major << 5;
  if (n < 24) {
    out.addByte(m | n);
    return;
  }
  final size = n < 0x100
      ? 1
      : n < 0x10000
      ? 2
      : n < 0x100000000
      ? 4
      : 8;
  out.addByte(
    m |
        (size == 1
            ? 24
            : size == 2
            ? 25
            : size == 4
            ? 26
            : 27),
  );
  for (var i = size - 1; i >= 0; i--) {
    out.addByte((n >> (8 * i)) & 255);
  }
}

void _cborWrite(BytesBuilder out, Object? v) {
  if (v is int) {
    _cborHead(out, 0, v);
  } else if (v is String) {
    final b = utf8.encode(v);
    _cborHead(out, 3, b.length);
    out.add(b);
  } else if (v is Uint8List) {
    _cborHead(out, 2, v.length);
    out.add(v);
  } else if (v is List) {
    _cborHead(out, 4, v.length);
    for (final x in v) {
      _cborWrite(out, x);
    }
  } else if (v is Map) {
    _cborHead(out, 5, v.length);
    v.forEach((k, x) {
      _cborWrite(out, k);
      _cborWrite(out, x);
    });
  }
}

String mintUrlOf(String? raw) {
  final text = (raw ?? '').trim();
  if (text.isEmpty || text.contains(RegExp(r'\s'))) return '';
  final u = Uri.tryParse(
    RegExp(r'^[a-z][a-z0-9+.-]*://', caseSensitive: false).hasMatch(text)
        ? text
        : 'https://$text',
  );
  if (u == null ||
      u.scheme != 'https' ||
      u.userInfo.isNotEmpty ||
      u.hasQuery ||
      u.hasFragment ||
      !u.host.contains('.')) {
    return '';
  }
  final port = u.hasPort && u.port != 443 ? ':${u.port}' : '';
  return 'https://${u.host.toLowerCase()}$port${u.path}'.replaceAll(
    RegExp(r'/+$'),
    '',
  );
}

String mintLabelOf(String url) {
  final s = url.replaceFirst('https://', '');
  return s.length > 80 ? s.substring(0, 80) : s;
}

String mintHostOf(String url) => mintLabelOf(url).split('/').first;

String cleanEcashNote(Object? text) {
  if (text is! String) return '';
  final t = text
      .replaceAll(_rxHidden, ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  final runes = t.runes.toList();
  return runes.length > kEcashNoteMax
      ? '${String.fromCharCodes(runes.take(kEcashNoteMax - 1)).trimRight()}…'
      : t;
}

({List<String> mints, Object? unit, Object? note, List<CashuProof?> proofs})
_readA(String body) {
  final o = jsonDecode(utf8.decode(_fromBase64(body))) as Map;
  final rows = o['token'] is List ? o['token'] as List : const [];
  final proofs = <CashuProof?>[];
  final mints = <String>{};
  for (final row in rows) {
    mints.add(mintUrlOf('${(row as Map)['mint'] ?? ''}'));
    for (final p in (row['proofs'] as List? ?? const [])) {
      final m = p as Map;
      final d = m['dleq'];
      proofs.add(
        CashuProof.checked(
          '${m['id'] ?? ''}'.toLowerCase(),
          m['amount'],
          m['secret'],
          '${m['C'] ?? ''}'.toLowerCase(),
          d is Map ? d['e'] : null,
          d is Map ? d['s'] : null,
          d is Map ? d['r'] : null,
        ),
      );
    }
  }
  return (
    mints: mints.toList(),
    unit: o['unit'],
    note: o['memo'],
    proofs: proofs,
  );
}

({List<String> mints, Object? unit, Object? note, List<CashuProof?> proofs})
_readB(String body) {
  final o = _CborReader(_fromBase64(body)).read() as Map;
  String h(Object? v) => v is Uint8List ? bytesToHex(v) : '';
  final proofs = <CashuProof?>[];
  for (final row in o['t'] as List) {
    final id = h((row as Map)['i']);
    for (final p in row['p'] as List) {
      final m = p as Map;
      final d = m['d'];
      proofs.add(
        CashuProof.checked(
          id,
          m['a'],
          m['s'],
          h(m['c']),
          d is Map ? h(d['e']) : null,
          d is Map ? h(d['s']) : null,
          d is Map ? h(d['r']) : null,
        ),
      );
    }
  }
  final mint = o['m'];
  return (
    mints: [mintUrlOf(mint is String ? mint : '')],
    unit: o['u'],
    note: o['d'],
    proofs: proofs,
  );
}

CashuToken? decodeCashuToken(String raw, {bool anyMint = false}) {
  final text = raw.trim().replaceFirst(_rxScheme, '');
  final m = _rxWhole.firstMatch(text);
  if (m == null || text.length > _maxLength) return null;
  try {
    final t = m[1] == 'A' ? _readA(m[2]!) : _readB(m[2]!);
    if (t.mints.length != 1 || (t.mints.first.isEmpty && !anyMint)) return null;
    if (t.proofs.isEmpty ||
        t.proofs.length > _maxProofs ||
        t.proofs.contains(null)) {
      return null;
    }
    final proofs = t.proofs.cast<CashuProof>();
    if ({for (final p in proofs) p.s}.length != proofs.length) return null;
    final u = t.unit;
    final unit = u is String && u.isNotEmpty ? u.toLowerCase() : 'sat';
    if (!RegExp(r'^[a-z0-9_-]{1,12}$').hasMatch(unit)) return null;
    final amount = sumProofs(proofs);
    if (amount > _maxSafe) return null;
    return CashuToken(
      token: text,
      mint: t.mints.first,
      unit: unit,
      amount: amount,
      note: cleanEcashNote(t.note),
      proofs: proofs,
      locked: proofs.any((p) => p.s.startsWith('[')),
      newer: proofs.any((p) => !RegExp(r'^0[01]').hasMatch(p.id)),
    );
  } catch (_) {
    return null;
  }
}

String encodeCashuToken({
  required String mint,
  String unit = 'sat',
  String note = '',
  required List<CashuProof> proofs,
}) {
  final rows = <String, List<Object?>>{};
  for (final p in proofs) {
    rows.putIfAbsent(p.id, () => []).add({
      'a': p.a,
      's': p.s,
      'c': hexToBytes(p.c),
      if (p.d != null)
        'd': {
          'e': hexToBytes(p.d!.e),
          's': hexToBytes(p.d!.s),
          'r': hexToBytes(p.d!.r),
        },
    });
  }
  final out = BytesBuilder();
  _cborWrite(out, {
    't': [
      for (final e in rows.entries) {'i': hexToBytes(e.key), 'p': e.value},
    ],
    if (note.isNotEmpty) 'd': note,
    'm': mint,
    'u': unit,
  });
  return 'cashuB${base64Url.encode(out.toBytes()).replaceAll('=', '')}';
}

String replaceCashuTokens(
  String text,
  String Function(CashuToken token, String raw) build,
) {
  if (!rxCashuTrigger.hasMatch(text)) return text;
  return text.replaceAllMapped(_rxToken, (m) {
    final t = decodeCashuToken(m[1]!);
    return t == null ? m[0]! : build(t, m[1]!);
  });
}
