import 'dart:math';
import 'dart:typed_data';

class CoverFrame {
  const CoverFrame(this.kind, this.body);
  final int kind;
  final Uint8List body;
}

class MeshCover {
  const MeshCover._();

  static const int type = 0x72;
  static const int dummyKind = 0;
  static const int innerKind = 1;
  static const int stemKind = 2;
  static const int answerKind = 3;
  static const int header = 6;
  static const List<int> sizes = [
    1024, 2048, 4096, 8192, 16384, 32768, 65536, //
  ];
  static const List<int> weights = [50, 25, 15, 8, 2];
  static const int meanMs = 20000;
  static const int minMs = 3000;
  static const int maxMs = 75000;
  static const double floodChance = 0.5;
  static const double answerChance = 0.5;
  static const int recentMs = 10 * 60 * 1000;

  static bool matches(Uint8List plain) =>
      plain.isNotEmpty && plain[0] == type && sizes.contains(plain.length);

  static Uint8List? encode(int kind, Uint8List body) {
    for (final size in sizes) {
      if (size >= header + body.length) return _build(kind, body, size);
    }
    return null;
  }

  static Uint8List _build(int kind, Uint8List body, int size) {
    final out = Uint8List(size);
    out[0] = type;
    out[1] = kind;
    ByteData.sublistView(out).setUint32(2, body.length);
    out.setAll(header, body);
    return out;
  }

  static CoverFrame? decode(Uint8List plain) {
    if (plain.length < header || plain[0] != type || plain[1] > answerKind) {
      return null;
    }
    final len = ByteData.sublistView(plain).getUint32(2);
    if (header + len > plain.length) return null;
    return CoverFrame(plain[1],
        Uint8List.fromList(Uint8List.sublistView(plain, header, header + len)));
  }

  static int dummySize(double roll) {
    var at = roll * weights.fold<int>(0, (a, b) => a + b);
    for (var i = 0; i < weights.length; i++) {
      at -= weights[i];
      if (at < 0) return sizes[i];
    }
    return sizes.first;
  }

  static Uint8List dummy(double roll) =>
      _build(dummyKind, Uint8List(0), dummySize(roll));

  static Uint8List answer() => _build(answerKind, Uint8List(0), sizes.first);

  static Duration nextDelay(double roll) => Duration(
      milliseconds: (-log(1 - roll) * meanMs).round().clamp(minMs, maxMs));

  static Duration holdDelay(double roll) =>
      Duration(milliseconds: 30000 + (roll * 50000).round());
}
