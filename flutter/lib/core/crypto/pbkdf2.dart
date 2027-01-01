import 'dart:typed_data';

import 'package:flutter/foundation.dart' show kIsWeb, visibleForTesting;
import 'package:pointycastle/export.dart'
    show
        HMac,
        KeyParameter,
        PBKDF2KeyDerivator,
        Pbkdf2Parameters,
        SHA256Digest;

import '../utils/isolate_gate.dart';

const int _mask = 0xffffffff;

const List<int> _round = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const List<int> _start = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

void _compress(Uint32List k, Uint32List w, Uint32List from, Uint32List to) {
  for (var i = 16; i < 64; i++) {
    final x = w[i - 15], y = w[i - 2];
    final xx = x | (x << 32), yy = y | (y << 32);
    w[i] = (w[i - 16] +
            w[i - 7] +
            (((xx >> 7) ^ (xx >> 18) ^ (x >> 3)) & _mask) +
            (((yy >> 17) ^ (yy >> 19) ^ (y >> 10)) & _mask)) &
        _mask;
  }
  var a = from[0], b = from[1], c = from[2], d = from[3];
  var e = from[4], f = from[5], g = from[6], h = from[7];
  for (var i = 0; i < 64; i++) {
    final ee = e | (e << 32), aa = a | (a << 32);
    final t1 = h +
        (((ee >> 6) ^ (ee >> 11) ^ (ee >> 25)) & _mask) +
        (g ^ (e & (f ^ g))) +
        k[i] +
        w[i];
    final t2 = (((aa >> 2) ^ (aa >> 13) ^ (aa >> 22)) & _mask) +
        ((a & b) | (c & (a | b)));
    h = g;
    g = f;
    f = e;
    e = (d + t1) & _mask;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) & _mask;
  }
  to[0] = from[0] + a;
  to[1] = from[1] + b;
  to[2] = from[2] + c;
  to[3] = from[3] + d;
  to[4] = from[4] + e;
  to[5] = from[5] + f;
  to[6] = from[6] + g;
  to[7] = from[7] + h;
}

Uint8List pbkdf2Sha256Sync(List<int> password, List<int> salt, int iterations) {
  if (iterations < 1) throw ArgumentError.value(iterations, 'iterations');
  final pass = Uint8List.fromList(password);
  if (kIsWeb) {
    return (PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
          ..init(Pbkdf2Parameters(Uint8List.fromList(salt), iterations, 32)))
        .process(pass);
  }
  final k = Uint32List.fromList(_round);
  final w = Uint32List(64);
  final start = Uint32List.fromList(_start);
  final pad = Uint8List(64);
  final short = pass.length > 64 ? SHA256Digest().process(pass) : pass;
  pad.setRange(0, short.length, short);
  final padWords = ByteData.sublistView(pad);

  Uint32List keyed(int x) {
    final v = x | (x << 8) | (x << 16) | (x << 24);
    for (var i = 0; i < 16; i++) {
      w[i] = padWords.getUint32(i * 4) ^ v;
    }
    final out = Uint32List(8);
    _compress(k, w, start, out);
    return out;
  }

  final inner = keyed(0x36);
  final outer = keyed(0x5c);
  final first = (HMac(SHA256Digest(), 64)..init(KeyParameter(pass)))
      .process(Uint8List.fromList([...salt, 0, 0, 0, 1]));
  final firstWords = ByteData.sublistView(first);
  final u = Uint32List(8);
  for (var i = 0; i < 8; i++) {
    u[i] = firstWords.getUint32(i * 4);
  }
  final t = Uint32List.fromList(u);

  void load() {
    for (var i = 0; i < 8; i++) {
      w[i] = u[i];
    }
    w[8] = 0x80000000;
    for (var i = 9; i < 15; i++) {
      w[i] = 0;
    }
    w[15] = 768;
  }

  for (var n = 1; n < iterations; n++) {
    load();
    _compress(k, w, inner, u);
    load();
    _compress(k, w, outer, u);
    for (var i = 0; i < 8; i++) {
      t[i] ^= u[i];
    }
  }
  final out = Uint8List(32);
  final outWords = ByteData.sublistView(out);
  for (var i = 0; i < 8; i++) {
    outWords.setUint32(i * 4, t[i]);
  }
  return out;
}

Uint8List _run((Uint8List, Uint8List, int) a) =>
    pbkdf2Sha256Sync(a.$1, a.$2, a.$3);

@visibleForTesting
bool pbkdf2Inline = false;

Future<Uint8List> pbkdf2Sha256(
    List<int> password, List<int> salt, int iterations) async {
  if (pbkdf2Inline) return pbkdf2Sha256Sync(password, salt, iterations);
  return gatedCompute(_run,
      (Uint8List.fromList(password), Uint8List.fromList(salt), iterations));
}
