import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import '../../../core/crypto/keys.dart';
import '../noise/noise_identity.dart';
import '../protocol/bitchat_packet.dart';

class MeshNotice {
  MeshNotice.post({
    required this.id,
    required this.geohash,
    required this.content,
    required this.authorKey,
    required this.nickname,
    required this.createdAt,
    required this.expiresAt,
    required this.flags,
    Uint8List? signature,
  })  : isTombstone = false,
        deletedAt = 0,
        signature = signature ?? Uint8List(64);

  MeshNotice.tombstone({
    required this.id,
    required this.authorKey,
    required this.deletedAt,
    Uint8List? signature,
  })  : isTombstone = true,
        geohash = '',
        content = '',
        nickname = '',
        createdAt = 0,
        expiresAt = 0,
        flags = 0,
        signature = signature ?? Uint8List(64);

  static const int kindPost = 0x01;
  static const int kindTombstone = 0x02;
  static const int flagUrgent = 0x01;
  static const int contentMaxBytes = 512;
  static const int nicknameMaxBytes = 64;
  static const int maxLifetimeMs = 7 * 24 * 60 * 60 * 1000;
  static const List<int> lifetimesMs = [
    3600000,
    6 * 3600000,
    24 * 3600000,
    maxLifetimeMs,
  ];
  static const String sosMark = '\u{1F198}';

  final bool isTombstone;
  final Uint8List id;
  final String geohash;
  final String content;
  final Uint8List authorKey;
  final String nickname;
  final int createdAt;
  final int expiresAt;
  final int flags;
  final int deletedAt;
  Uint8List signature;

  String get idHex => bytesToHex(id);
  String get authorHex => bytesToHex(authorKey);
  bool get isUrgent => !isTombstone && (flags & flagUrgent) != 0;

  static Uint8List _u64(int v) {
    final out = Uint8List(8);
    for (var i = 7; i >= 0; i--) {
      out[i] = v & 0xFF;
      v >>= 8;
    }
    return out;
  }

  static int? _readU64(Uint8List b) {
    if (b.length > 8) return null;
    if (b.length == 8 && b[0] >= 0x80) return 0x1FFFFFFFFFFFFF;
    var v = 0;
    for (final x in b) {
      v = (v << 8) | x;
    }
    return math.min(v, 0x1FFFFFFFFFFFFF);
  }

  static String clipUtf8(String text, int max) {
    final bytes = utf8.encode(text);
    if (bytes.length <= max) return text;
    var end = max;
    while (end > 0 && (bytes[end] & 0xC0) == 0x80) {
      end--;
    }
    return utf8.decode(bytes.sublist(0, end));
  }

  Uint8List signingBytes() {
    final out = BytesBuilder();
    void context(String s) {
      final b = utf8.encode(s);
      out.addByte(b.length);
      out.add(b);
    }

    void prefixed(String s) {
      final b = utf8.encode(s);
      out.addByte((b.length >> 8) & 0xFF);
      out.addByte(b.length & 0xFF);
      out.add(b);
    }

    if (isTombstone) {
      context('bitchat-board-del-v1');
      out.add(id);
      out.add(_u64(deletedAt));
      return out.toBytes();
    }
    context('bitchat-board-v1');
    out.add(id);
    prefixed(geohash);
    prefixed(content);
    out.add(authorKey);
    prefixed(nickname);
    out.add(_u64(createdAt));
    out.add(_u64(expiresAt));
    out.addByte(flags);
    return out.toBytes();
  }

  Uint8List encode() {
    final out = BytesBuilder();
    void tlv(int t, List<int> v) {
      out.addByte(t);
      out.addByte((v.length >> 8) & 0xFF);
      out.addByte(v.length & 0xFF);
      out.add(v);
    }

    tlv(0x01, [isTombstone ? kindTombstone : kindPost]);
    tlv(0x02, id);
    if (isTombstone) {
      tlv(0x05, authorKey);
      tlv(0x0B, _u64(deletedAt));
      tlv(0x0A, signature);
      return out.toBytes();
    }
    tlv(0x03, utf8.encode(geohash));
    tlv(0x04, utf8.encode(content));
    tlv(0x05, authorKey);
    tlv(0x06, utf8.encode(nickname));
    tlv(0x07, _u64(createdAt));
    tlv(0x08, _u64(expiresAt));
    tlv(0x09, [flags]);
    tlv(0x0A, signature);
    return out.toBytes();
  }

  static final RegExp _geohash = RegExp(r'^[0-9b-hjkmnp-z]*$');

  static MeshNotice? decode(Uint8List data) {
    String? text(Uint8List v) {
      try {
        return utf8.decode(v);
      } catch (_) {
        return null;
      }
    }

    int? kind, createdAt, expiresAt, flags, deletedAt;
    Uint8List? id, authorKey, signature;
    String? geohash, content, nickname;
    var off = 0;
    while (off + 3 <= data.length) {
      final t = data[off];
      final len = (data[off + 1] << 8) | data[off + 2];
      off += 3;
      if (off + len > data.length) return null;
      final v = Uint8List.fromList(Uint8List.sublistView(data, off, off + len));
      off += len;
      switch (t) {
        case 0x01:
          if (len != 1) return null;
          kind = v[0];
        case 0x02:
          if (len != 16) return null;
          id = v;
        case 0x03:
          if (len > 12) return null;
          geohash = text(v);
        case 0x04:
          if (len > contentMaxBytes || len == 0) return null;
          content = text(v);
        case 0x05:
          if (len != 32) return null;
          authorKey = v;
        case 0x06:
          if (len > nicknameMaxBytes) return null;
          nickname = text(v);
        case 0x07:
          createdAt = _readU64(v);
        case 0x08:
          expiresAt = _readU64(v);
        case 0x09:
          if (len != 1) return null;
          flags = v[0];
        case 0x0A:
          if (len != 64) return null;
          signature = v;
        case 0x0B:
          deletedAt = _readU64(v);
      }
    }
    if (id == null || authorKey == null || signature == null) return null;
    if (kind == kindTombstone) {
      if (deletedAt == null) return null;
      return MeshNotice.tombstone(
          id: id, authorKey: authorKey, deletedAt: deletedAt, signature: signature);
    }
    if (kind != kindPost ||
        geohash == null ||
        content == null ||
        nickname == null ||
        createdAt == null ||
        expiresAt == null ||
        flags == null) {
      return null;
    }
    if (!_geohash.hasMatch(geohash)) return null;
    if (expiresAt <= createdAt || expiresAt - createdAt > maxLifetimeMs) {
      return null;
    }
    return MeshNotice.post(
      id: id,
      geohash: geohash,
      content: content,
      authorKey: authorKey,
      nickname: nickname,
      createdAt: createdAt,
      expiresAt: expiresAt,
      flags: flags,
      signature: signature,
    );
  }

  static Future<MeshNotice?> create(
    NoiseIdentity identity, {
    required String content,
    required String nickname,
    String geohash = '',
    bool urgent = false,
    int? lifetimeMs,
    int? nowMs,
    Uint8List? id,
  }) async {
    final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
    final words = clipUtf8(
        content.replaceFirst(RegExp('^\u{FEFF}+'), '').trim(), contentMaxBytes);
    if (words.isEmpty) return null;
    final n = MeshNotice.post(
      id: id ?? randomBytes(16),
      geohash: geohash,
      content: words,
      authorKey: identity.signingPublic,
      nickname: clipUtf8(nickname, nicknameMaxBytes),
      createdAt: now,
      expiresAt:
          now + (lifetimeMs ?? lifetimesMs[2]).clamp(60000, maxLifetimeMs),
      flags: urgent ? flagUrgent : 0,
    );
    n.signature = await identity.sign(n.signingBytes());
    return n;
  }

  static Future<MeshNotice> withdrawal(NoiseIdentity identity, Uint8List id,
      {int? nowMs}) async {
    final n = MeshNotice.tombstone(
      id: id,
      authorKey: identity.signingPublic,
      deletedAt: nowMs ?? DateTime.now().millisecondsSinceEpoch,
    );
    n.signature = await identity.sign(n.signingBytes());
    return n;
  }

  Future<bool> verify() =>
      NoiseIdentity.verify(signingBytes(), signature, authorKey);

  static final RegExp _geo = RegExp(
      r'(?:^|\s)geo:(-?\d{1,2}(?:\.\d{1,7})?),(-?\d{1,3}(?:\.\d{1,7})?)((?:;[a-z]{1,10}=[A-Za-z0-9._-]{1,24})*)');

  bool get isSos => !isTombstone && content.startsWith(sosMark);

  MeshPlace? get place {
    final m = _geo.firstMatch(content);
    if (m == null) return null;
    final lat = double.parse(m[1]!), lon = double.parse(m[2]!);
    if (lat.abs() > 90 || lon.abs() > 180) return null;
    final u = RegExp(r';u=(\d+(?:\.\d+)?)').firstMatch(m[3] ?? '');
    return MeshPlace(lat, lon, u == null ? null : double.parse(u[1]!));
  }

  String get words => (isSos ? content.substring(sosMark.length) : content)
      .replaceFirst(_geo, '')
      .trim();

  static String sosText(String message, MeshPlace? at) {
    final words = message.replaceAll(RegExp(r'\s+'), ' ').trim();
    final tail = at == null
        ? ''
        : ' geo:${at.lat.toStringAsFixed(5)},${at.lon.toStringAsFixed(5)}'
            ';u=${math.max(1, (at.accuracy ?? 1).round())}';
    return '$sosMark ${clipUtf8(words.isEmpty ? 'SOS' : words, contentMaxBytes - 5 - utf8.encode(tail).length)}$tail';
  }
}

class MeshPlace {
  const MeshPlace(this.lat, this.lon, [this.accuracy]);

  final double lat;
  final double lon;
  final double? accuracy;

  static const double _rad = math.pi / 180;

  double metersTo(MeshPlace b) {
    final dLat = (b.lat - lat) * _rad, dLon = (b.lon - lon) * _rad;
    final h = math.pow(math.sin(dLat / 2), 2) +
        math.cos(lat * _rad) *
            math.cos(b.lat * _rad) *
            math.pow(math.sin(dLon / 2), 2);
    return 2 * 6371000 * math.asin(math.min(1, math.sqrt(h)));
  }

  double bearingTo(MeshPlace b) {
    final y = math.sin((b.lon - lon) * _rad) * math.cos(b.lat * _rad);
    final x = math.cos(lat * _rad) * math.sin(b.lat * _rad) -
        math.sin(lat * _rad) *
            math.cos(b.lat * _rad) *
            math.cos((b.lon - lon) * _rad);
    return (math.atan2(y, x) / _rad + 360) % 360;
  }
}

enum NoticeResult { accepted, duplicate, rejected }

class NoticeStore {
  NoticeStore({int Function()? nowMs, Future<bool> Function(MeshNotice)? verify})
      : _now = nowMs ?? (() => DateTime.now().millisecondsSinceEpoch),
        _verify = verify ?? ((n) => n.verify());

  static const int maxPosts = 200;
  static const int maxPerAuthor = 5;
  static const int maxOrphans = 100;
  static const int maxOrphansPerAuthor = 5;
  static const int clockSkewMs = 60 * 60 * 1000;

  final int Function() _now;
  final Future<bool> Function(MeshNotice) _verify;
  final Map<String, ({MeshNotice notice, BitchatPacket packet})> _posts = {};
  final Map<String,
          ({MeshNotice notice, BitchatPacket packet, int until, bool orphan})>
      _tombstones = {};

  String _tombKey(MeshNotice n) => n.idHex + n.authorHex;

  MeshNotice? post(String idHex) => _posts[idHex]?.notice;

  Future<NoticeResult> ingest(MeshNotice notice, BitchatPacket packet) async {
    final now = _now();
    prune();
    final key = notice.idHex;
    if (notice.isTombstone) {
      if (_tombstones.containsKey(_tombKey(notice))) {
        return NoticeResult.duplicate;
      }
      final held = _posts[key];
      if (held != null && held.notice.authorHex != notice.authorHex) {
        return NoticeResult.rejected;
      }
      final until = held?.notice.expiresAt ??
          math.min(notice.deletedAt + MeshNotice.maxLifetimeMs,
              now + MeshNotice.maxLifetimeMs + clockSkewMs);
      if (until <= now) return NoticeResult.rejected;
      if (!await _verify(notice)) return NoticeResult.rejected;
      _posts.remove(key);
      _tombstones[_tombKey(notice)] = (
        notice: notice,
        packet: packet,
        until: until,
        orphan: held == null
      );
      if (held == null) _capOrphans(notice.authorHex);
      return NoticeResult.accepted;
    }
    if (_posts.containsKey(key)) return NoticeResult.duplicate;
    if (notice.expiresAt <= now ||
        notice.createdAt > now + clockSkewMs ||
        notice.expiresAt > now + MeshNotice.maxLifetimeMs + clockSkewMs ||
        _tombstones.containsKey(_tombKey(notice)) ||
        !await _verify(notice)) {
      return NoticeResult.rejected;
    }
    _posts[key] = (notice: notice, packet: packet);
    _evict([
      for (final e in _posts.values)
        if (e.notice.authorHex == notice.authorHex) e.notice
    ], maxPerAuthor);
    _evict([for (final e in _posts.values) e.notice], maxPosts);
    return NoticeResult.accepted;
  }

  void _evict(List<MeshNotice> rows, int keep) {
    if (rows.length <= keep) return;
    rows.sort((a, b) => a.createdAt.compareTo(b.createdAt));
    for (final n in rows.take(rows.length - keep)) {
      _posts.remove(n.idHex);
    }
  }

  void _capOrphans(String author) {
    void trim(Iterable<String> keys, int keep) {
      final list = keys.toList();
      for (final k in list.take(math.max(0, list.length - keep))) {
        _tombstones.remove(k);
      }
    }

    trim([
      for (final e in _tombstones.entries)
        if (e.value.orphan && e.value.notice.authorHex == author) e.key
    ], maxOrphansPerAuthor);
    trim([
      for (final e in _tombstones.entries)
        if (e.value.orphan) e.key
    ], maxOrphans);
  }

  bool prune() {
    final now = _now();
    final before = _posts.length + _tombstones.length;
    _posts.removeWhere((_, v) => v.notice.expiresAt <= now);
    _tombstones.removeWhere((_, v) => v.until <= now);
    return _posts.length + _tombstones.length != before;
  }

  List<MeshNotice> get list {
    final now = _now();
    return [
      for (final v in _posts.values)
        if (v.notice.expiresAt > now) v.notice
    ]..sort((a, b) {
        final u = (b.isUrgent ? 1 : 0) - (a.isUrgent ? 1 : 0);
        return u != 0 ? u : b.createdAt.compareTo(a.createdAt);
      });
  }

  List<BitchatPacket> get packets => [
        for (final v in _posts.values) v.packet,
        for (final v in _tombstones.values) v.packet,
      ];

  void clear() {
    _posts.clear();
    _tombstones.clear();
  }
}
