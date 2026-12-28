import 'dart:typed_data';

import 'isolate_gate.dart';

String _text(Uint8List b, int at, int n) =>
    at + n > b.length || at < 0 ? '' : String.fromCharCodes(b, at, at + n);
int _u8(Uint8List b, int at) => at < b.length ? b[at] : 0;
int _u16(Uint8List b, int at) => (_u8(b, at) << 8) | _u8(b, at + 1);
int _u32(Uint8List b, int at) => (_u16(b, at) << 16) | _u16(b, at + 2);
int _u32le(Uint8List b, int at) =>
    (_u8(b, at + 3) << 24) |
    (_u8(b, at + 2) << 16) |
    (_u8(b, at + 1) << 8) |
    _u8(b, at);
int _u64(Uint8List b, int at) => _u32(b, at) * 4294967296 + _u32(b, at + 4);
int _min(int a, int b) => a < b ? a : b;

Uint8List _cut(Uint8List b, int from, int to) =>
    Uint8List.sublistView(b, from, _min(to, b.length));

Uint8List _join(List<Uint8List> parts) {
  final out = BytesBuilder(copy: false);
  parts.forEach(out.add);
  return out.toBytes();
}

String mediaStripKind(Uint8List b) {
  if (b.length < 12) return '';
  if (b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return 'jpeg';
  if (_u32(b, 0) == 0x89504E47 && _u32(b, 4) == 0x0D0A1A0A) return 'png';
  if (_text(b, 0, 4) == 'RIFF' && _text(b, 8, 4) == 'WEBP') return 'webp';
  if (_text(b, 0, 4) == 'GIF8') return 'gif';
  const heads = {'ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'};
  return heads.contains(_text(b, 4, 4)) ? 'bmff' : '';
}

int _orientationOf(Uint8List b, int at, int end) {
  if (end - at < 14) return 1;
  final le = b[at] == 0x49 && b[at + 1] == 0x49;
  if (!le && !(b[at] == 0x4D && b[at + 1] == 0x4D)) return 1;
  int r16(int p) => le ? _u8(b, p) | (_u8(b, p + 1) << 8) : _u16(b, p);
  final dir = at + (le ? _u32le(b, at + 4) : _u32(b, at + 4));
  if (dir + 2 > end) return 1;
  final n = r16(dir);
  for (var i = 0; i < n; i++) {
    final p = dir + 2 + i * 12;
    if (p + 12 > end) return 1;
    if (r16(p) != 0x0112) continue;
    final v = r16(p + 8);
    return v >= 1 && v <= 8 ? v : 1;
  }
  return 1;
}

Uint8List _orientationSegment(int v) => Uint8List.fromList([
      0xFF, 0xE1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, //
      0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v,
      0, 0, 0, 0, 0, 0,
    ]);

Uint8List _jpeg(Uint8List b) {
  final parts = [_cut(b, 0, 2)];
  var turn = 1, slot = 1, at = 2;
  while (at < b.length) {
    if (b[at] != 0xFF) {
      at++;
      continue;
    }
    while (at + 1 < b.length && b[at + 1] == 0xFF) {
      at++;
    }
    if (at + 1 >= b.length) break;
    final m = b[at + 1];
    if (m == 0xD9) {
      parts.add(_cut(b, at, at + 2));
      break;
    }
    if (m == 0 || m == 1 || m == 0xD8 || (m >= 0xD0 && m <= 0xD7)) {
      at += 2;
      continue;
    }
    if (at + 4 > b.length) break;
    final size = _u16(b, at + 2);
    final end = _min(b.length, at + 2 + (size < 2 ? 2 : size));
    final body = at + 4;
    var keep = true;
    if (m >= 0xE0 && m <= 0xEF) {
      keep = (m == 0xE0 && _text(b, body, 5) == 'JFIF\u0000') ||
          (m == 0xE2 && _text(b, body, 12) == 'ICC_PROFILE\u0000') ||
          (m == 0xEE && _text(b, body, 5) == 'Adobe');
      if (m == 0xE1 && turn == 1 && _text(b, body, 6) == 'Exif\u0000\u0000') {
        turn = _orientationOf(b, body + 6, end);
      }
    } else if (m == 0xFE) {
      keep = false;
    }
    if (keep) {
      parts.add(_cut(b, at, end));
      if (m == 0xE0) slot = parts.length;
    }
    at = end;
    if (m != 0xDA) continue;
    var scan = at;
    while (scan < b.length) {
      if (b[scan] == 0xFF) {
        final n = scan + 1 < b.length ? b[scan + 1] : -1;
        if (n != 0 && n != 0xFF && !(n >= 0xD0 && n <= 0xD7)) break;
      }
      scan++;
    }
    parts.add(_cut(b, at, scan));
    at = scan;
  }
  if (turn != 1) parts.insert(slot, _orientationSegment(turn));
  return _join(parts);
}

const _pngKeep = {
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', //
  'sBIT', 'bKGD', 'pHYs', 'hIST', 'sPLT', 'acTL', 'fcTL', 'fdAT', 'cICP',
  'mDCV', 'cLLI',
};

Uint8List _png(Uint8List b) {
  final parts = [_cut(b, 0, 8)];
  for (var at = 8; at + 12 <= b.length;) {
    final type = _text(b, at + 4, 4);
    final end = at + 12 + _u32(b, at);
    if (_pngKeep.contains(type)) parts.add(_cut(b, at, end));
    if (type == 'IEND') break;
    at = end;
  }
  return _join(parts);
}

const _webpKeep = {'VP8 ', 'VP8L', 'VP8X', 'ANIM', 'ANMF', 'ALPH', 'ICCP'};

Uint8List _webp(Uint8List b) {
  final parts = [_cut(b, 0, 12)];
  for (var at = 12; at + 8 <= b.length;) {
    final type = _text(b, at, 4);
    final size = _u32le(b, at + 4);
    final next = at + 8 + size + (size & 1);
    if (_webpKeep.contains(type)) {
      final chunk = Uint8List.fromList(_cut(b, at, next));
      if (type == 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0C;
      parts.add(chunk);
    }
    at = next;
  }
  final out = _join(parts);
  ByteData.sublistView(out).setUint32(4, out.length - 8, Endian.little);
  return out;
}

const _gifKeep = {'NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012'};

Uint8List _gif(Uint8List b) {
  int table(int flags) => flags & 0x80 != 0 ? 3 * (2 << (flags & 7)) : 0;
  int blocks(int at) {
    while (at < b.length && b[at] != 0) {
      at += b[at] + 1;
    }
    return at + 1;
  }

  var at = 13 + table(b[10]);
  final parts = [_cut(b, 0, at)];
  while (at < b.length) {
    final start = at;
    if (b[at] == 0x21) {
      final label = _u8(b, at + 1);
      at = blocks(at + 2);
      if (label == 0xFE ||
          (label == 0xFF && !_gifKeep.contains(_text(b, start + 3, 11)))) {
        continue;
      }
    } else if (b[at] == 0x2C) {
      at = blocks(at + 11 + table(_u8(b, at + 9)));
    } else {
      parts.add(Uint8List.fromList([0x3B]));
      break;
    }
    parts.add(_cut(b, start, at));
  }
  return _join(parts);
}

typedef _Box = ({String type, int at, int body, int end});

final _boxName = RegExp(r'^[\x20-\x7E\xA9]{4}$');

(List<_Box>, int) _walk(Uint8List b, int from, int to) {
  final out = <_Box>[];
  var at = from;
  while (at + 8 <= to) {
    var size = _u32(b, at), head = 8;
    if (size == 1) {
      if (at + 16 > to) break;
      size = _u64(b, at + 8);
      head = 16;
    } else if (size == 0) {
      size = to - at;
    }
    final type = _text(b, at + 4, 4);
    if (size < head || !_boxName.hasMatch(type)) break;
    out.add((type: type, at: at, body: at + head, end: _min(to, at + size)));
    at += size;
  }
  return (out, _min(at, to));
}

List<_Box> _inside(Uint8List b, _Box box, [int skip = 0]) =>
    _walk(b, box.body + skip, box.end).$1;

_Box? _find(Uint8List b, _Box? box, String type) {
  if (box == null) return null;
  for (final x in _inside(b, box)) {
    if (x.type == type) return x;
  }
  return null;
}

const _topKeep = {
  'ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide', 'moof', 'mfra', //
  'sidx', 'ssix', 'pdin', 'meta', 'idat',
};

void _fill(Uint8List b, int from, int to, [int v = 0]) {
  final end = _min(to, b.length);
  if (from >= 0 && from < end) b.fillRange(from, end, v);
}

void _clear(Uint8List b, _Box box) {
  b.setAll(box.at + 4, 'free'.codeUnits);
  _fill(b, box.body, box.end);
}

void _dropSamples(Uint8List b, _Box trak) {
  final stbl = _find(b, _find(b, _find(b, trak, 'mdia'), 'minf'), 'stbl');
  final sc = _find(b, stbl, 'stsc'), sz = _find(b, stbl, 'stsz');
  final co = _find(b, stbl, 'stco') ?? _find(b, stbl, 'co64');
  if (sc == null || sz == null || co == null) return;
  final long = co.type == 'co64';
  final runs = _min(_u32(b, sc.body + 4), (sc.end - sc.body - 8) ~/ 12);
  final same = _u32(b, sz.body + 4), count = _u32(b, sz.body + 8);
  final chunks =
      _min(_u32(b, co.body + 4), (co.end - co.body - 8) ~/ (long ? 8 : 4));
  var run = 0, sample = 0;
  for (var c = 0; c < chunks && sample < count; c++) {
    while (run + 1 < runs && _u32(b, sc.body + 8 + (run + 1) * 12) <= c + 1) {
      run++;
    }
    final per = runs > 0 ? _u32(b, sc.body + 12 + run * 12) : 1;
    var size = 0;
    for (var i = 0; i < per && sample < count; i++, sample++) {
      final p = sz.body + 12 + sample * 4;
      size += same != 0 ? same : (p + 4 <= sz.end ? _u32(b, p) : 0);
    }
    final from =
        long ? _u64(b, co.body + 8 + c * 8) : _u32(b, co.body + 8 + c * 4);
    _fill(b, from, from + size);
  }
}

void _movie(Uint8List b, _Box box) {
  for (final x in _inside(b, box)) {
    switch (x.type) {
      case 'udta' || 'meta' || 'uuid':
        _clear(b, x);
      case 'mvhd' || 'tkhd' || 'mdhd':
        _fill(b, x.body + 4,
            _min(x.end, x.body + (_u8(b, x.body) == 1 ? 20 : 12)));
      case 'trak':
        final hdlr = _find(b, _find(b, x, 'mdia'), 'hdlr');
        if (hdlr != null && _text(b, hdlr.body + 8, 4) == 'meta') {
          _dropSamples(b, x);
          _clear(b, x);
        } else {
          _movie(b, x);
        }
      case 'mdia':
        _movie(b, x);
    }
  }
}

const _emptyExif = [0, 0, 0, 0, 0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0];

bool _still(Uint8List b, _Box meta) {
  _Box? iinf, iloc, idat;
  for (final x in _inside(b, meta, 4)) {
    if (x.type == 'iinf') iinf ??= x;
    if (x.type == 'iloc') iloc ??= x;
    if (x.type == 'idat') idat ??= x;
  }
  if (iinf == null || iloc == null) return false;
  final hidden = <int, String>{};
  for (final x in _inside(b, iinf, _u8(b, iinf.body) != 0 ? 8 : 6)) {
    if (x.type != 'infe' || _u8(b, x.body) < 2) continue;
    final wide = b[x.body] == 3;
    final type = _text(b, x.body + (wide ? 10 : 8), 4);
    if (type == 'Exif' || type == 'mime' || type == 'uri ') {
      hidden[wide ? _u32(b, x.body + 4) : _u16(b, x.body + 4)] = type;
    }
  }
  final v = _u8(b, iloc.body);
  final sizes = _u16(b, iloc.body + 4);
  final oSize = sizes >> 12, lSize = (sizes >> 8) & 15;
  final bSize = (sizes >> 4) & 15, iSize = v != 0 ? sizes & 15 : 0;
  int number(int at, int n) =>
      n == 4 ? _u32(b, at) : (n == 8 ? _u64(b, at) : 0);
  var at = iloc.body + 6;
  final wide = v >= 2;
  final count = wide ? _u32(b, at) : _u16(b, at);
  at += wide ? 4 : 2;
  for (var i = 0; i < count && at < iloc.end; i++) {
    final id = wide ? _u32(b, at) : _u16(b, at);
    at += wide ? 4 : 2;
    var method = 0;
    if (v != 0) {
      method = _u16(b, at) & 15;
      at += 2;
    }
    at += 2;
    final base = number(at, bSize);
    at += bSize;
    final extents = _u16(b, at);
    at += 2;
    for (var e = 0; e < extents && at < iloc.end; e++) {
      at += iSize;
      final from =
          base + number(at, oSize) + (method == 1 ? idat?.body ?? 0 : 0);
      final size = number(at + oSize, lSize);
      at += oSize + lSize;
      final type = hidden[id];
      if (type == null || method > 1) continue;
      _fill(b, from, from + size, type == 'Exif' ? 0 : 32);
      if (type == 'Exif' &&
          e == 0 &&
          size >= _emptyExif.length &&
          from + size <= b.length) {
        b.setAll(from, _emptyExif);
      }
    }
  }
  return true;
}

Uint8List _bmff(Uint8List b) {
  final (top, stop) = _walk(b, 0, b.length);
  final out = Uint8List.fromList(_cut(b, 0, stop));
  for (final x in top) {
    if (x.type == 'moov') {
      _movie(out, x);
    } else if (x.type == 'meta') {
      if (!_still(out, x)) _clear(out, x);
    } else if (!_topKeep.contains(x.type)) {
      _clear(out, x);
    } else if (x.type == 'free' || x.type == 'skip') {
      _fill(out, x.body, x.end);
    }
  }
  return out;
}

Uint8List stripMediaDetails(Uint8List b) => switch (mediaStripKind(b)) {
      'jpeg' => _jpeg(b),
      'png' => _png(b),
      'webp' => _webp(b),
      'gif' => _gif(b),
      'bmff' => _bmff(b),
      _ => b,
    };

const int _kInlineMax = 1024 * 1024;

Future<Uint8List> cleanMedia(Uint8List b) async {
  if (mediaStripKind(b).isEmpty) return b;
  return b.length <= _kInlineMax
      ? stripMediaDetails(b)
      : gatedCompute(stripMediaDetails, b);
}
