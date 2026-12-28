import 'dart:convert';
import 'dart:isolate';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as h;
import 'package:pointycastle/ecc/api.dart';
import 'package:pointycastle/ecc/curves/secp256k1.dart';

import '../../core/crypto/keys.dart';
import 'bip39_words.dart';
import 'cashu_token.dart';

final ECDomainParameters _secp = ECCurve_secp256k1();
BigInt get _n => _secp.n;
const int _hard = 0x80000000;
const int _keepUpTo = 1 << 20;

Uint8List _sha(List<int> b) => Uint8List.fromList(h.sha256.convert(b).bytes);
Uint8List _hmac(h.Hash hash, List<int> key, List<int> data) =>
    Uint8List.fromList(h.Hmac(hash, key).convert(data).bytes);

BigInt _big(List<int> b) =>
    BigInt.parse(bytesToHex(Uint8List.fromList(b)), radix: 16);

String cashuScalarHex(BigInt v) => v.toRadixString(16).padLeft(64, '0');

Uint8List _be(int n, int size) {
  final out = Uint8List(size);
  for (var i = size - 1; i >= 0; i--) {
    out[i] = n & 255;
    n >>= 8;
  }
  return out;
}

ECPoint cashuPoint(String hex) {
  final p = _secp.curve.decodePoint(hexToBytes(hex));
  if (p == null || p.isInfinity) throw const FormatException('point');
  return p;
}

String cashuPointHex(ECPoint p) => bytesToHex(p.getEncoded(true));

ECPoint cashuBase(BigInt k) => (_secp.G * k)!;

ECPoint cashuHashToCurve(List<int> message) {
  final base = _sha([
    ...utf8.encode('Secp256k1_HashToCurve_Cashu_'),
    ...message,
  ]);
  for (var i = 0; i < 65536; i++) {
    final d = _sha([...base, i & 255, (i >> 8) & 255, 0, 0]);
    try {
      final p = _secp.curve.decodePoint(Uint8List.fromList([2, ...d]));
      if (p != null && !p.isInfinity) return p;
    } catch (_) {}
  }
  throw StateError('hash-to-curve');
}

ECPoint cashuSecretPoint(String secret) =>
    cashuHashToCurve(utf8.encode(secret));

String cashuBlind(String secret, BigInt r) =>
    cashuPointHex((cashuSecretPoint(secret) + cashuBase(r))!);

String cashuUnblind(String signature, BigInt r, String key) =>
    cashuPointHex((cashuPoint(signature) - (cashuPoint(key) * r)!)!);

String cashuChallenge(List<ECPoint> points) => bytesToHex(
  _sha(utf8.encode(points.map((p) => bytesToHex(p.getEncoded(false))).join())),
);

bool cashuVerifyDleq(
  String key,
  String blinded,
  String signature,
  String e,
  String s,
) {
  try {
    final ev = BigInt.parse(e, radix: 16), sv = BigInt.parse(s, radix: 16);
    if (ev <= BigInt.zero || ev >= _n || sv <= BigInt.zero || sv >= _n) {
      return false;
    }
    final a = cashuPoint(key),
        b = cashuPoint(blinded),
        c = cashuPoint(signature);
    final r1 = (cashuBase(sv) - (a * ev)!)!;
    final r2 = ((b * sv)! - (c * ev)!)!;
    return cashuChallenge([r1, r2, a, c]) == e;
  } catch (_) {
    return false;
  }
}

bool cashuVerifyProof(CashuProof p, String key) {
  final d = p.d;
  if (d == null) return false;
  try {
    final r = BigInt.parse(d.r, radix: 16);
    final c = cashuPointHex((cashuPoint(p.c) + (cashuPoint(key) * r)!)!);
    return cashuVerifyDleq(key, cashuBlind(p.s, r), c, d.e, d.s);
  } catch (_) {
    return false;
  }
}

final RegExp _rxKey = RegExp(r'^0[23][0-9a-f]{64}$');

List<int> _amounts(Map<String, dynamic> keys) =>
    [
        for (final e in keys.entries)
          if (RegExp(r'^\d{1,20}$').hasMatch(e.key) &&
              e.value is String &&
              _rxKey.hasMatch(e.value as String))
            BigInt.parse(e.key),
      ].map((b) => b.isValidInt ? b.toInt() : -1).where((n) => n > 0).toList()
      ..sort();

List<String> _sortedKeyNames(Map<String, dynamic> keys) => [
  for (final e in keys.entries)
    if (RegExp(r'^\d{1,20}$').hasMatch(e.key) &&
        e.value is String &&
        _rxKey.hasMatch(e.value as String))
      e.key,
]..sort((a, b) => a.length != b.length ? a.length - b.length : a.compareTo(b));

String cashuKeysetId({
  required String id,
  required String unit,
  required Map<String, dynamic> keys,
  int fee = 0,
  int expiry = 0,
}) {
  final names = _sortedKeyNames(keys);
  if (id.startsWith('00')) {
    final all = BytesBuilder();
    for (final a in names) {
      all.add(hexToBytes(keys[a] as String));
    }
    return '00${bytesToHex(_sha(all.toBytes())).substring(0, 14)}';
  }
  var text =
      '${names.map((a) => '$a:${keys[a]}').join(',')}|unit:${unit.toLowerCase()}';
  if (fee > 0) text += '|input_fee_ppk:$fee';
  if (expiry > 0) text += '|final_expiry:$expiry';
  return '01${bytesToHex(_sha(utf8.encode(text)))}';
}

Map<int, String> cashuUsableKeys(Map<String, dynamic> keys) => {
  for (final a in _amounts(keys))
    if (a <= _keepUpTo) a: keys['$a'] as String,
};

String _phraseFrom(List<int> entropy) {
  final bits = [
    ...entropy,
    _sha(entropy)[0],
  ].map((b) => b.toRadixString(2).padLeft(8, '0')).join();
  return [
    for (var i = 0; i < 12; i++)
      bip39Words[int.parse(bits.substring(i * 11, i * 11 + 11), radix: 2)],
  ].join(' ');
}

String cashuNewPhrase() => _phraseFrom(randomBytes(16));

String cashuCleanPhrase(String text) => text
    .toLowerCase()
    .split(RegExp(r'[\s,]+'))
    .where((w) => w.isNotEmpty)
    .join(' ');

bool cashuPhraseOk(String text) {
  final list = cashuCleanPhrase(text).split(' ');
  if (list.length != 12) return false;
  final at = [for (final w in list) bip39Words.indexOf(w)];
  if (at.contains(-1)) return false;
  final bits = at.map((n) => n.toRadixString(2).padLeft(11, '0')).join();
  final entropy = [
    for (var i = 0; i < 16; i++)
      int.parse(bits.substring(i * 8, i * 8 + 8), radix: 2),
  ];
  return _phraseFrom(entropy) == list.join(' ');
}

Uint8List cashuSeedOf(String phrase) {
  final mac = h.Hmac(h.sha512, utf8.encode(phrase));
  var u = mac.convert([...utf8.encode('mnemonic'), 0, 0, 0, 1]).bytes;
  final out = Uint8List.fromList(u);
  for (var i = 1; i < 2048; i++) {
    u = mac.convert(u).bytes;
    for (var j = 0; j < out.length; j++) {
      out[j] ^= u[j];
    }
  }
  return out;
}

class _Node {
  _Node(this.k, this.c);
  final BigInt k;
  final Uint8List c;

  _Node child(int index) {
    final data = index >= _hard
        ? [0, ...hexToBytes(cashuScalarHex(k)), ..._be(index, 4)]
        : [...cashuBase(k).getEncoded(true), ..._be(index, 4)];
    final i = _hmac(h.sha512, c, data);
    return _Node((_big(i.sublist(0, 32)) + k) % _n, i.sublist(32));
  }
}

({String s, BigInt r}) Function(int) cashuDeriver(Uint8List seed, String id) {
  if (id.startsWith('01')) {
    final base = [...utf8.encode('Cashu_KDF_HMAC_SHA256'), ...hexToBytes(id)];
    return (n) {
      final at = [...base, ..._be(n, 8)];
      return (
        s: bytesToHex(_hmac(h.sha256, seed, [...at, 0])),
        r: _big(_hmac(h.sha256, seed, [...at, 1])) % _n,
      );
    };
  }
  if (!RegExp(r'^00[0-9a-f]{14}$').hasMatch(id)) {
    throw const FormatException('keyset');
  }
  final root = _hmac(h.sha512, utf8.encode('Bitcoin seed'), seed);
  var node = _Node(_big(root.sublist(0, 32)), root.sublist(32));
  final branch = (BigInt.parse(id, radix: 16) % BigInt.from(2147483647))
      .toInt();
  for (final n in [129372, 0, branch]) {
    node = node.child(n + _hard);
  }
  return (n) {
    final at = node.child(n + _hard);
    return (s: cashuScalarHex(at.child(0).k), r: at.child(1).k);
  };
}

class CashuOutput {
  const CashuOutput({
    required this.s,
    required this.r,
    required this.amount,
    required this.id,
    required this.b,
  });
  final String s;
  final String r;
  final int amount;
  final String id;
  final String b;

  Map<String, dynamic> message({bool blank = false}) => {
    'amount': blank ? 0 : amount,
    'id': id,
    'B_': b,
  };
}

List<CashuOutput> cashuOutputsSync(
  Uint8List seed,
  String id,
  int from,
  List<int> amounts,
) {
  final at = cashuDeriver(seed, id);
  return [
    for (var i = 0; i < amounts.length; i++)
      () {
        final x = at(from + i);
        return CashuOutput(
          s: x.s,
          r: cashuScalarHex(x.r),
          amount: amounts[i],
          id: id,
          b: cashuBlind(x.s, x.r),
        );
      }(),
  ];
}

class CashuSig {
  const CashuSig(this.id, this.amount, this.c, this.e, this.s);
  final String id;
  final int amount;
  final String c;
  final String? e;
  final String? s;

  static CashuSig? of(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'], a = raw['amount'], c = raw['C_'], d = raw['dleq'];
    if (id is! String || a is! int || c is! String) return null;
    return CashuSig(
      id,
      a,
      c,
      d is Map ? '${d['e']}' : null,
      d is Map ? '${d['s']}' : null,
    );
  }
}

CashuProof cashuFinishSync(
  CashuOutput out,
  CashuSig sig,
  Map<int, String> keys,
) {
  final key = keys[sig.amount];
  if (key == null || sig.id != out.id) throw const FormatException('signature');
  final r = BigInt.parse(out.r, radix: 16);
  final c = cashuUnblind(sig.c, r, key);
  if (sig.e == null)
    return CashuProof(id: sig.id, a: sig.amount, s: out.s, c: c);
  if (!cashuVerifyDleq(key, out.b, sig.c, sig.e!, sig.s!)) {
    throw const FormatException('signature');
  }
  return CashuProof(
    id: sig.id,
    a: sig.amount,
    s: out.s,
    c: c,
    d: CashuDleq(sig.e!, sig.s!, out.r),
  );
}

Future<T> _away<T>(int work, T Function() fn) =>
    work < 1 ? Future.sync(fn) : Isolate.run(fn);

Future<List<CashuOutput>> cashuOutputs(
  Uint8List seed,
  String id,
  int from,
  List<int> amounts,
) => _away(amounts.length, () => cashuOutputsSync(seed, id, from, amounts));

Future<List<CashuProof?>> cashuFinish(
  List<CashuOutput> outs,
  List<CashuSig> sigs,
  Map<int, String> keys,
) => _away(
  sigs.length,
  () => [
    for (var i = 0; i < sigs.length; i++)
      () {
        try {
          return cashuFinishSync(outs[i], sigs[i], keys);
        } catch (_) {
          return null;
        }
      }(),
  ],
);

Future<List<String>> cashuSpendPoints(List<String> secrets) => _away(
  secrets.length,
  () => [for (final s in secrets) cashuPointHex(cashuSecretPoint(s))],
);

Future<bool> cashuVerifyAll(List<CashuProof> proofs, List<String> keys) =>
    _away(proofs.length, () {
      for (var i = 0; i < proofs.length; i++) {
        if (!cashuVerifyProof(proofs[i], keys[i])) return false;
      }
      return true;
    });

List<int>? cashuSplit(int amount, List<int> denoms) {
  final out = <int>[];
  for (var i = denoms.length - 1; i >= 0; i--) {
    while (amount >= denoms[i]) {
      out.add(denoms[i]);
      amount -= denoms[i];
    }
  }
  return amount == 0 ? out.reversed.toList() : null;
}

List<int>? cashuSpread(
  int amount,
  List<int> held,
  List<int> denoms, [
  int target = 2,
]) {
  final out = <int>[];
  for (final d in denoms) {
    for (
      var have = held.where((a) => a == d).length;
      have < target && amount >= d;
      have++
    ) {
      out.add(d);
      amount -= d;
    }
  }
  final rest = cashuSplit(amount, denoms);
  return rest == null
      ? null
      : (out
          ..addAll(rest)
          ..sort());
}

List<CashuProof>? cashuExact(List<CashuProof> proofs, int amount) {
  final out = <CashuProof>[];
  for (final p in [...proofs]..sort((a, b) => b.a - a.a)) {
    if (amount == 0) break;
    if (p.a <= amount) {
      out.add(p);
      amount -= p.a;
    }
  }
  return amount == 0 ? out : null;
}

int cashuFeeOf(Iterable<CashuProof> proofs, int Function(String id) fee) =>
    (proofs.fold<int>(0, (n, p) => n + fee(p.id)) + 999) ~/ 1000;

List<CashuProof>? cashuPick(
  List<CashuProof> proofs,
  int amount,
  int Function(String id) fee,
) {
  final up = [...proofs]..sort((a, b) => a.a - b.a);
  final out = <CashuProof>[];
  for (var turn = 0; turn <= up.length; turn++) {
    final missing = amount + cashuFeeOf(out, fee) - sumProofs(out);
    if (missing <= 0) return out;
    final left = up.where((p) => !out.contains(p)).toList();
    if (left.isEmpty) return null;
    final under = left.where((p) => p.a <= missing).toList();
    out.add(
      sumProofs(under) >= missing
          ? under.last
          : left.firstWhere((p) => p.a > missing, orElse: () => left.last),
    );
  }
  return null;
}

List<CashuProof>? cashuCover(
  List<CashuProof> proofs,
  int amount,
  int Function(String id) fee,
) {
  for (var f = 0; f < 6; f++) {
    final hit = cashuExact(proofs, amount + f);
    if (hit != null && cashuFeeOf(hit, fee) == f) return hit;
  }
  return cashuPick(proofs, amount, fee);
}

int cashuBlanks(int back) => back <= 0 ? 0 : min(20, max(1, (back).bitLength));
