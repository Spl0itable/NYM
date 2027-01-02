import 'dart:convert';
import 'dart:typed_data';

import 'package:intl/intl.dart';

import '../../core/crypto/keys.dart';
import '../../models/nostr_event.dart';
import '../messages/format/discord_timestamp.dart';
import 'cashu_token.dart' show cleanEcashNote;

const int kScrupleUnit = 100000000;
const int kScrupleTipKind = 9322;
const int kScrupleConfigKind = 10022;
const int kScrupleSubtree = 1024;
const int _places = 8;
const int _maxLength = 60000;
const int _maxNotes = 256;
const int _maxLeaf = 1 << 28;
const int _maxSafe = 9007199254740991;
const int _pk = 83;
const int _lockP2pk = 1 + _pk + 8 + _pk;
const int _lockHtlc = _lockP2pk + 32;

const String kScrupleSvg =
    '<svg viewBox="0 0 256 256" fill="currentColor"><path fill-rule="evenodd" '
    'd="M128 0a128 128 0 1 0 0 256a128 128 0 1 0 0-256Z'
    'M114.28 200Q96.23 200 85.64 195.88 75.04 191.76 70.33 185.29 65.63 178.81 65.63 171.36 '
    '65.63 162.92 71.02 158.11 76.42 153.31 85.64 153.31 86.81 168.02 93.78 177.73 100.74 187.44 '
    '114.87 187.44 126.05 187.44 133.31 180.48 140.57 173.51 144.3 161.45 148.02 149.38 148.42 133.69'
    'H102.31V121.92H148.42Q147.83 96.22 141.35 82.39 134.88 68.56 118.99 68.56 109.57 68.56 104.08 72.97 '
    '98.58 77.38 96.23 83.96 93.88 90.53 93.88 97.2 82.69 97.2 75.83 93.57 68.96 89.94 68.96 81.31 '
    '68.96 75.03 73.77 69.24 78.57 63.46 89.17 59.73 99.76 56 117.22 56 139.19 56 153.42 64.53 '
    '167.64 73.07 174.51 88.37 181.37 103.67 181.37 124.27 181.37 147.81 173.43 164.78 165.48 181.75 '
    '150.48 190.88 135.47 200 114.28 200Z"/></svg>';

class ScrupleMint {
  const ScrupleMint(this.id, this.name, this.urls);
  final String id;
  final String name;
  final List<String> urls;
}

const List<ScrupleMint> kScrupleMints = [
  ScrupleMint(
    '927995125a1100a2e1ee6d56d048632008d18a52911047bec85b2f7ffbf0f9f5',
    'Scruple',
    [
      'https://mint.scruple.eu',
      'https://scruple.grownostr.org',
      'https://scruple.nostrlobby.com',
      'https://scruple.satoshirouter.com',
      'https://scruple.peekbtc.com',
    ],
  ),
];

final RegExp rxScrupleTrigger = RegExp(r'scashA[A-Za-z0-9_-]{90,}');
final RegExp _rxToken = RegExp(
  r'''(?<![\w/.#=&?"'-])(?:(?:web\+)?scash:(?://)?)?(scashA[A-Za-z0-9_-]{90,}={0,2})(?![\w-])''',
);
final RegExp _rxWhole = RegExp(r'^scashA([A-Za-z0-9_-]+)={0,2}$');
final RegExp _rxScheme = RegExp(
  r'^(?:web\+)?scash:(?://)?',
  caseSensitive: false,
);
final RegExp _rxHex = RegExp(r'^[0-9a-f]+$');
final RegExp _rxUrlScheme = RegExp(
  r'^[a-z][a-z0-9+.-]*://',
  caseSensitive: false,
);

class ScrupleNote {
  const ScrupleNote({
    required this.tree,
    required this.leaf,
    required this.amount,
    required this.secret,
    required this.to,
    required this.locked,
    required this.timed,
    required this.cm,
  });

  final int tree;
  final int leaf;
  final int amount;
  final String secret;
  final String to;
  final bool locked;
  final bool timed;
  final String cm;
}

class ScrupleToken {
  const ScrupleToken({
    required this.raw,
    required this.fed,
    required this.url,
    required this.amount,
    required this.note,
    required this.notes,
    required this.key,
  });

  final String raw;
  final String fed;
  final String url;
  final int amount;
  final String note;
  final List<ScrupleNote> notes;
  final String key;

  bool get locked => notes.any((n) => n.locked);
}

const int _m32 = 0xffffffff;
const List<int> _iv = [
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
];
const List<int> _order = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];

int _rotr(int x, int n) => ((x >> n) | (x << (32 - n))) & _m32;

List<int> _compress(
  List<int> cv,
  List<int> words,
  int count,
  int size,
  int flags,
) {
  final v = <int>[
    ...cv,
    ..._iv.take(4),
    count & _m32,
    (count >> 32) & _m32,
    size,
    flags,
  ];
  var m = words;
  void g(int a, int b, int c, int d, int x, int y) {
    v[a] = (v[a] + v[b] + x) & _m32;
    v[d] = _rotr(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & _m32;
    v[b] = _rotr(v[b] ^ v[c], 12);
    v[a] = (v[a] + v[b] + y) & _m32;
    v[d] = _rotr(v[d] ^ v[a], 8);
    v[c] = (v[c] + v[d]) & _m32;
    v[b] = _rotr(v[b] ^ v[c], 7);
  }

  for (var r = 0; r < 7; r++) {
    g(0, 4, 8, 12, m[0], m[1]);
    g(1, 5, 9, 13, m[2], m[3]);
    g(2, 6, 10, 14, m[4], m[5]);
    g(3, 7, 11, 15, m[6], m[7]);
    g(0, 5, 10, 15, m[8], m[9]);
    g(1, 6, 11, 12, m[10], m[11]);
    g(2, 7, 8, 13, m[12], m[13]);
    g(3, 4, 9, 14, m[14], m[15]);
    final from = m;
    m = [for (final i in _order) from[i]];
  }
  return [for (var i = 0; i < 8; i++) v[i] ^ v[i + 8]];
}

class _Node {
  const _Node(this.cv, this.words, this.count, this.size, this.flags);
  final List<int> cv;
  final List<int> words;
  final int count;
  final int size;
  final int flags;

  List<int> finish(bool root) =>
      _compress(cv, words, count, size, flags | (root ? 8 : 0));
}

Uint8List scrupleBlake3(Uint8List bytes) {
  List<int> block(int at, int size) {
    final w = List<int>.filled(16, 0);
    for (var i = 0; i < size; i++) {
      w[i >> 2] |= bytes[at + i] << (8 * (i & 3));
    }
    return w;
  }

  _Node leaf(int at, int size, int index) {
    var cv = _iv;
    final blocks = size == 0 ? 1 : (size + 63) ~/ 64;
    for (var i = 0; i < blocks - 1; i++) {
      cv = _compress(cv, block(at + i * 64, 64), index, 64, i == 0 ? 1 : 0);
    }
    final last = (blocks - 1) * 64;
    return _Node(
      cv,
      block(at + last, size - last),
      index,
      size - last,
      (blocks == 1 ? 1 : 0) | 2,
    );
  }

  _Node tree(int at, int size, int index) {
    if (size <= 1024) return leaf(at, size, index);
    final chunks = (size + 1023) ~/ 1024;
    final left = (1 << ((chunks - 1).bitLength - 1)) * 1024;
    return _Node(
      _iv,
      [
        ...tree(at, left, index).finish(false),
        ...tree(at + left, size - left, index + left ~/ 1024).finish(false),
      ],
      0,
      64,
      4,
    );
  }

  final out = ByteData(32);
  final words = tree(0, bytes.length, 0).finish(true);
  for (var i = 0; i < 8; i++) {
    out.setUint32(i * 4, words[i], Endian.little);
  }
  return out.buffer.asUint8List();
}

Uint8List _join(List<List<int>> parts) {
  final b = BytesBuilder(copy: false);
  for (final p in parts) {
    b.add(p);
  }
  return b.takeBytes();
}

Uint8List _tagged(String domain, [List<List<int>> parts = const []]) =>
    scrupleBlake3(_join([utf8.encode(domain), ...parts]));

Uint8List _le(int value, int size) {
  final out = Uint8List(size);
  for (var i = 0, n = value; i < size; i++, n >>= 8) {
    out[i] = n & 255;
  }
  return out;
}

bool _isHex(Object? s, int size) =>
    s is String && s.length == size && _rxHex.hasMatch(s);

bool _same(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

Uint8List _fromBase64(String body) {
  final out = base64Url.decode(base64Url.normalize(body));
  if (base64Url.encode(out).replaceAll('=', '') != body) {
    throw const FormatException('token');
  }
  return out;
}

String scrupleMintUrl(String? raw) {
  try {
    final text = (raw ?? '').trim();
    final u = Uri.parse(_rxUrlScheme.hasMatch(text) ? text : 'https://$text');
    if (u.scheme != 'https' ||
        u.userInfo.isNotEmpty ||
        u.hasQuery ||
        u.hasFragment ||
        !u.host.contains('.')) {
      return '';
    }
    final port = u.hasPort && u.port != 443 ? ':${u.port}' : '';
    return 'https://${u.host}$port${u.path}'.replaceFirst(RegExp(r'/+$'), '');
  } catch (_) {
    return '';
  }
}

ScrupleMint? scrupleKnown(String fed) {
  for (final k in kScrupleMints) {
    if (k.id == fed) return k;
  }
  return null;
}

String scrupleMintLabel(ScrupleToken t) {
  final k = scrupleKnown(t.fed);
  if (k != null) return k.name;
  final host = t.url.replaceFirst('https://', '');
  if (host.isEmpty) return '${t.fed.substring(0, 12)}…';
  return host.length > 80 ? host.substring(0, 80) : host;
}

({String to, bool timed, Uint8List hash}) _lockOf(Uint8List raw) {
  if (raw.length == _lockP2pk && raw[0] == 1) {
    final to = raw.sublist(1, 1 + _pk);
    final time = raw.sublist(1 + _pk, 9 + _pk);
    final refund = raw.sublist(9 + _pk);
    return (
      to: bytesToHex(to),
      timed: time.any((b) => b != 0),
      hash: _tagged('scruple-ecash-p2pk-v1', [to, time, refund]),
    );
  }
  if (raw.length == _lockHtlc && (raw[0] == 2 || raw[0] == 3)) {
    return (
      to: '',
      timed: true,
      hash: _tagged(
        raw[0] == 2
            ? 'scruple-ecash-htlc-v1'
            : 'scruple-ecash-htlc-sha256-v1',
        [raw.sublist(1)],
      ),
    );
  }
  throw const FormatException('token');
}

({String fed, String url, String memo, List<ScrupleNote> notes}) _read(
  Uint8List bytes,
) {
  var at = 0;
  Uint8List take(int n) {
    if (at + n > bytes.length) throw const FormatException('token');
    at += n;
    return bytes.sublist(at - n, at);
  }

  int varint(int max) {
    var n = 0;
    for (var i = 0; i < 9; i++) {
      final b = take(1)[0];
      n += (b & 127) << (7 * i);
      if (n > max || n < 0) throw const FormatException('token');
      if (b < 128) {
        if (i > 0 && b == 0) throw const FormatException('token');
        return n;
      }
    }
    throw const FormatException('token');
  }

  String text() => utf8.decode(take(varint(256)));

  final head = take(2);
  if (head[0] != 1 || head[1] != 1) throw const FormatException('token');
  final fed = take(32);
  final url = text();
  final memo = text();
  final count = varint(_maxNotes);
  if (count == 0) throw const FormatException('token');
  final notes = <ScrupleNote>[];
  for (var i = 0; i < count; i++) {
    final tree = varint(_m32);
    final leaf = varint(_maxLeaf - 1);
    final amount = varint(_maxSafe);
    final flags = take(1)[0];
    if (amount == 0 || flags > 1) throw const FormatException('token');
    final secret = take(32);
    ({String to, bool timed, Uint8List hash})? lock;
    if (flags == 1) {
      final size = varint(512);
      if (size == 0) throw const FormatException('token');
      lock = _lockOf(take(size));
    }
    final id = _tagged('scruple-ecash-noteid-v1', [secret]);
    final cm = _tagged('scruple-ecash-cm-v1', [
      fed,
      _le(tree, 4),
      _le(amount, 8),
      lock?.hash ?? Uint8List(32),
      id,
    ]);
    notes.add(
      ScrupleNote(
        tree: tree,
        leaf: leaf,
        amount: amount,
        secret: bytesToHex(secret),
        to: lock?.to ?? '',
        locked: lock != null,
        timed: lock?.timed ?? false,
        cm: bytesToHex(cm),
      ),
    );
  }
  if (at != bytes.length) throw const FormatException('token');
  return (fed: bytesToHex(fed), url: url, memo: memo, notes: notes);
}

ScrupleToken? decodeScruple(String? raw) {
  if (raw == null) return null;
  final text = raw.trim().replaceFirst(_rxScheme, '');
  if (text.length > _maxLength) return null;
  final m = _rxWhole.firstMatch(text);
  if (m == null) return null;
  try {
    final all = _fromBase64(m[1]!);
    if (all.length < 5) return null;
    final body = all.sublist(0, all.length - 4);
    final sum = _tagged('scruple-ecash-token-v1', [body]).sublist(0, 4);
    if (!_same(sum, all.sublist(all.length - 4))) return null;
    final t = _read(body);
    final cms = [for (final n in t.notes) n.cm]..sort();
    if (cms.toSet().length != cms.length) return null;
    var amount = 0;
    for (final n in t.notes) {
      amount += n.amount;
      if (amount > _maxSafe) return null;
    }
    return ScrupleToken(
      raw: 'scashA${m[1]}',
      fed: t.fed,
      url: scrupleMintUrl(t.url),
      amount: amount,
      note: cleanEcashNote(t.memo),
      notes: t.notes,
      key: bytesToHex(scrupleBlake3(utf8.encode(cms.join()))),
    );
  } catch (_) {
    return null;
  }
}

String replaceScrupleTokens(
  String text,
  String Function(ScrupleToken token, String match) fn,
) {
  if (!rxScrupleTrigger.hasMatch(text)) return text;
  return text.replaceAllMapped(_rxToken, (m) {
    final t = decodeScruple(m[1]);
    return t == null ? m[0]! : fn(t, m[0]!);
  });
}

String scrupleAmount(int grains, [String? locale]) {
  final f = NumberFormat.decimalPattern(locale ?? resolveTimestampLocale(null))
    ..maximumFractionDigits = _places;
  return f.format(grains / kScrupleUnit);
}

int scrupleGrains(String text, [String? locale]) {
  var s = text
      .trim()
      .replaceAllMapped(
        RegExp('[\u0660-\u0669\u06f0-\u06f9]'),
        (m) => '${m[0]!.codeUnitAt(0) & 15}',
      )
      .replaceAll('\u066b', '.')
      .replaceAll('\u066c', '')
      .replaceAll(RegExp("[\\s\u00a0\u202f'’]"), '');
  if (!RegExp(r'^[0-9.,]+$').hasMatch(s)) return 0;
  final marks = s.replaceAll(RegExp('[0-9]'), '');
  final last = marks.isEmpty ? '' : marks[marks.length - 1];
  var point = '.';
  try {
    point = NumberFormat.decimalPattern(
      locale ?? resolveTimestampLocale(null),
    ).symbols.DECIMAL_SEP;
  } catch (_) {}
  final groups =
      last.isNotEmpty &&
      ((marks.length > 1 && marks.split('').toSet().length == 1) ||
          (marks.length == 1 &&
              last != point &&
              RegExp(r'^[1-9]\d{0,2}[.,]\d{3}$').hasMatch(s)));
  final cut = groups || last.isEmpty ? s.length : s.lastIndexOf(last);
  final whole = s.substring(0, cut);
  if (RegExp('[.,]').hasMatch(whole) &&
      !RegExp(r'^\d{1,3}(?:[.,]\d{2,3})*[.,]\d{3}$').hasMatch(whole)) {
    return 0;
  }
  s =
      whole.replaceAll(RegExp('[.,]'), '') +
      (cut < s.length ? '.${s.substring(cut + 1)}' : '');
  final m = RegExp(r'^(\d{0,8})(?:\.(\d{0,8}))?$').firstMatch(s);
  final a = m?[1] ?? '', b = m?[2] ?? '';
  if (m == null || (a.isEmpty && b.isEmpty)) return 0;
  return (int.tryParse(a) ?? 0) * kScrupleUnit +
      int.parse(b.padRight(_places, '0'));
}

class ScrupleConfig {
  const ScrupleConfig({
    required this.pubkey,
    required this.old,
    required this.mints,
    required this.at,
  });

  final String pubkey;
  final List<String> old;
  final List<({String fed, String url})> mints;
  final int at;
}

List<List<String>> _tags(NostrEvent ev, String name) => [
  for (final t in ev.tags)
    if (t.isNotEmpty && t[0] == name) t,
];

String _at(List<String> t, int i) => t.length > i ? t[i] : '';

ScrupleConfig? readScrupleConfig(NostrEvent ev) {
  if (ev.kind != kScrupleConfigKind) return null;
  final keys = _tags(ev, 'pubkey');
  if (keys.length != 1 || !_isHex(_at(keys[0], 1), _pk * 2)) return null;
  final mints = [
    for (final t in _tags(ev, 'mint'))
      if (_isHex(_at(t, 1), 64) && scrupleMintUrl(_at(t, 2)).isNotEmpty)
        (fed: _at(t, 1), url: scrupleMintUrl(_at(t, 2))),
  ];
  if (mints.isEmpty) return null;
  return ScrupleConfig(
    pubkey: keys[0][1],
    old: [
      for (final t in _tags(ev, 'pubkey_prev'))
        if (_isHex(_at(t, 1), _pk * 2)) t[1],
    ],
    mints: mints,
    at: ev.createdAt,
  );
}

List<List<String>> scrupleConfigTags(
  String pubkey,
  List<({String fed, String url})> mints,
) => [
  ['pubkey', pubkey],
  for (final m in mints) ['mint', m.fed, m.url],
];

class ScrupleTip {
  const ScrupleTip({
    required this.id,
    required this.from,
    required this.to,
    required this.lockedTo,
    required this.token,
    required this.event,
    required this.kind,
    required this.note,
    required this.at,
  });

  final String id;
  final String from;
  final String to;
  final String lockedTo;
  final ScrupleToken token;
  final String event;
  final String kind;
  final String note;
  final int at;

  String get fed => token.fed;
  int get amount => token.amount;
}

Uint8List _context(String sender, String recipient, String e, String a) {
  List<int> part(String s) {
    final b = utf8.encode(s);
    return _join([_le(b.length, 4), b]);
  }

  return _tagged('scruple-nostr-tip-v1', [
    hexToBytes(sender),
    hexToBytes(recipient),
    part(e),
    part(a),
  ]);
}

ScrupleTip? readScrupleTip(NostrEvent ev) {
  if (ev.kind != kScrupleTipKind || !_isHex(ev.pubkey, 64)) return null;
  String? one(String name) {
    final t = _tags(ev, name);
    return t.length == 1 ? _at(t[0], 1) : null;
  }

  final token = one('scash'), p = one('p'), u = one('u'), salt = one('salt');
  if (token == null ||
      !_isHex(p, 64) ||
      !_isHex(u, 64) ||
      !_isHex(salt, 64)) {
    return null;
  }
  final e = _tags(ev, 'e'), a = _tags(ev, 'a'), k = _tags(ev, 'k');
  if (e.length > 1 || a.length > 1) return null;
  final event = e.isEmpty ? '' : _at(e[0], 1);
  final address = a.isEmpty ? '' : _at(a[0], 1);
  if (event.isNotEmpty && !_isHex(event, 64)) return null;
  final t = decodeScruple(token);
  if (t == null || t.fed != u) return null;
  final context = _context(ev.pubkey, p!, event, address);
  final to = t.notes.first.to;
  for (var i = 0; i < t.notes.length; i++) {
    final n = t.notes[i];
    if (n.to.isEmpty || n.to != to || n.timed) return null;
    final want = _tagged('scruple-ecash-context-v1', [
      context,
      _le(i, 4),
      hexToBytes(salt!),
    ]);
    if (n.secret != bytesToHex(want)) return null;
  }
  return ScrupleTip(
    id: ev.id,
    from: ev.pubkey,
    to: p,
    lockedTo: to,
    token: t,
    event: event,
    kind: k.isEmpty ? '' : _at(k[0], 1),
    note: cleanEcashNote(ev.content),
    at: ev.createdAt,
  );
}

bool scrupleTipFits(ScrupleTip tip, ScrupleConfig config) =>
    (config.pubkey == tip.lockedTo || config.old.contains(tip.lockedTo)) &&
    config.mints.any((m) => m.fed == tip.fed);

bool scrupleInTree(ScrupleNote note, Object? leaves) {
  final at = note.leaf % kScrupleSubtree;
  return leaves is List &&
      leaves.length > at &&
      leaves[at] ==
          bytesToHex(_tagged('scruple-ecash-mleaf-v1', [hexToBytes(note.cm)]));
}
