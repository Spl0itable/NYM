import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import '../../../core/crypto/keys.dart';
import '../../../models/nostr_event.dart';
import '../sync/gcs_filter.dart';
import '../sync/request_sync_packet.dart';

class MeshCaps {
  const MeshCaps._();
  static const int events = 0x01;
  static const int internet = 0x02;
  static const int cover = 0x04;
  static const int box = 0x08;
  static const int calls = 0x10;
  static const int voice = 0x20;
}

class MeshEventCodec {
  const MeshEventCodec._();

  static const int version = 1;
  static const int maxEncodedBytes = 48 * 1024;
  static const int maxTags = 400;
  static const int kindWrap = 1059;
  static const Set<int> carriedKinds = {
    0, 5, 7, kindWrap, 20000, 23333, 30078, //
  };
  static const Set<String> _appTopics = {
    'nym-poll', 'nym-poll-vote', 'nym-pq', 'nym-vouches', //
  };

  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');
  static final RegExp _hexSig = RegExp(r'^[0-9a-f]{128}$');
  static final RegExp _hexAny = RegExp(r'^[0-9a-f]+$');
  static final RegExp _b64 = RegExp(r'^[A-Za-z0-9+/]+={0,2}$');
  static final RegExp _b64Url = RegExp(r'^[A-Za-z0-9_-]+$');
  static final RegExp _printable = RegExp(r'^[\x21-\x7e]*$');

  static ({int mode, String prefix, Uint8List body}) _pack(String content) {
    final colon = content.lastIndexOf(
        ':', math.min(15, math.max(0, content.length - 1)));
    final head = colon >= 0 ? content.substring(0, colon + 1) : '';
    final prefix = _printable.hasMatch(head) ? head : '';
    final body = content.substring(prefix.length);
    if (body.length >= 16 && _b64.hasMatch(body)) {
      try {
        final raw = base64.decode(body);
        if (base64.encode(raw) == body) {
          return (mode: 1, prefix: prefix, body: raw);
        }
      } catch (_) {}
    }
    if (body.length >= 16 && _b64Url.hasMatch(body)) {
      try {
        final raw = base64Url.decode(base64Url.normalize(body));
        if (_url(raw) == body) return (mode: 2, prefix: prefix, body: raw);
      } catch (_) {}
    }
    return (mode: 0, prefix: '', body: utf8.encode(content));
  }

  static String _url(List<int> b) => base64Url.encode(b).replaceAll('=', '');

  static Uint8List? encode(NostrEvent ev) {
    if (!_hex64.hasMatch(ev.pubkey) || !_hexSig.hasMatch(ev.sig)) return null;
    if (ev.kind < 0 || ev.kind > 0xFFFF) return null;
    if (ev.createdAt < 0 || ev.createdAt > 0xFFFFFFFF) return null;
    if (ev.tags.length > maxTags) return null;
    final out = BytesBuilder();
    void varint(int n) {
      do {
        out.addByte((n & 0x7F) | (n > 0x7F ? 0x80 : 0));
        n >>= 7;
      } while (n > 0);
    }

    final c = _pack(ev.content);
    out.add([
      version, c.mode, ev.kind >> 8, ev.kind & 0xFF, //
      (ev.createdAt >> 24) & 0xFF, (ev.createdAt >> 16) & 0xFF,
      (ev.createdAt >> 8) & 0xFF, ev.createdAt & 0xFF,
    ]);
    out.add(hexToBytes(ev.pubkey));
    out.add(hexToBytes(ev.sig));
    varint(ev.tags.length);
    for (final tag in ev.tags) {
      varint(tag.length);
      for (final item in tag) {
        final hex =
            item.length >= 32 && item.length.isEven && _hexAny.hasMatch(item);
        final bytes = hex ? hexToBytes(item) : utf8.encode(item);
        varint(bytes.length * 2 + (hex ? 1 : 0));
        out.add(bytes);
      }
    }
    if (c.mode != 0) {
      final pre = utf8.encode(c.prefix);
      out.addByte(pre.length);
      out.add(pre);
    }
    varint(c.body.length);
    out.add(c.body);
    return out.length > maxEncodedBytes ? null : out.toBytes();
  }

  static NostrEvent? decode(Uint8List data) {
    if (data.length < 106 || data.length > maxEncodedBytes) return null;
    if (data[0] != version || data[1] > 2) return null;
    try {
      final mode = data[1];
      final kind = (data[2] << 8) | data[3];
      final createdAt =
          (data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7];
      final pubkey = bytesToHex(Uint8List.sublistView(data, 8, 40));
      final sig = bytesToHex(Uint8List.sublistView(data, 40, 104));
      var o = 104;
      int varint() {
        var v = 0;
        for (var i = 0; i < 4; i++) {
          final b = data[o++];
          v |= (b & 0x7F) << (7 * i);
          if (b & 0x80 == 0) return v;
        }
        throw const FormatException('varint');
      }

      Uint8List take(int n) {
        if (o + n > data.length) throw const FormatException('short');
        final v = Uint8List.sublistView(data, o, o + n);
        o += n;
        return v;
      }

      final count = varint();
      if (count > maxTags) return null;
      final tags = <List<String>>[];
      for (var i = 0; i < count; i++) {
        final items = varint();
        if (items > 1000) return null;
        final tag = <String>[];
        for (var j = 0; j < items; j++) {
          final head = varint();
          final bytes = take(head >> 1);
          tag.add(head.isOdd ? bytesToHex(bytes) : utf8.decode(bytes));
        }
        tags.add(tag);
      }
      final prefix = mode == 0 ? '' : utf8.decode(take(take(1)[0]));
      final body = take(varint());
      if (o != data.length) return null;
      final ev = NostrEvent(
        pubkey: pubkey,
        createdAt: createdAt,
        kind: kind,
        tags: tags,
        content: switch (mode) {
          1 => prefix + base64.encode(body),
          2 => prefix + _url(body),
          _ => utf8.decode(body),
        },
        sig: sig,
      );
      ev.id = ev.computeId();
      return ev;
    } catch (_) {
      return null;
    }
  }

  static String? refusal(NostrEvent ev, int nowMs) {
    final now = nowMs ~/ 1000;
    if (!carriedKinds.contains(ev.kind)) return 'kind';
    if (ev.kind == 30078 &&
        !_appTopics.contains(ev.tagValue('t')) &&
        !_appTopics.contains(ev.tagValue('d'))) {
      return 'kind';
    }
    if (ev.createdAt > now + 15 * 60) return 'future';
    if (ev.kind == kindWrap) {
      if (!_hex64.hasMatch(ev.tagValue('p') ?? '')) return 'recipient';
      if (ev.createdAt < now - 6 * 86400) return 'age';
    } else if (ev.kind != 0 &&
        ev.kind != 30078 &&
        ev.createdAt < now - 86400) {
      return 'age';
    }
    final exp = int.tryParse(ev.tagValue('expiration') ?? '') ?? 0;
    if (exp > 0 && exp < now + 600) return 'expiring';
    return null;
  }
}

class CarriedEvent {
  CarriedEvent(this.event, this.bytes, this.at, this.own)
      : group = event.kind == MeshEventCodec.kindWrap
            ? 'p${event.tagValue('p')}'
            : 'a${event.pubkey}';

  final NostrEvent event;
  final Uint8List bytes;
  final int at;
  bool own;
  final String group;
}

class EventBag {
  EventBag({
    int Function()? nowMs,
    this.maxEvents = 1000,
    this.maxBytes = 3 * 1024 * 1024,
  }) : _now = nowMs ?? (() => DateTime.now().millisecondsSinceEpoch);

  static const int perRecipient = 250;
  static const int perAuthor = 150;
  static const int holdWrapMs = 72 * 60 * 60 * 1000;
  static const int boxHoldWrapMs = 6 * 24 * 60 * 60 * 1000;
  static const int boxMaxEvents = 2000;
  static const int boxMaxBytes = 16 * 1024 * 1024;
  static const int holdPublicMs = 24 * 60 * 60 * 1000;
  static const int partSize = 250;
  static const int maxParts = 8;
  static const int replyMaxEvents = 64;
  static const int replyMaxBytes = 64 * 1024;

  int maxEvents;
  int maxBytes;
  int _holdMs = holdWrapMs;
  final int Function() _now;
  final Map<String, CarriedEvent> rows = {};
  final Map<String, int> _known = {};
  final Set<String> held = {};
  int bytes = 0;

  void becomeBox(bool on) {
    _holdMs = on ? boxHoldWrapMs : holdWrapMs;
    maxEvents = on ? boxMaxEvents : 1000;
    maxBytes = on ? boxMaxBytes : 3 * 1024 * 1024;
  }

  int get length => rows.length;
  int get othersCount => rows.values.where((r) => !r.own).length;
  bool has(String id) => rows.containsKey(id) || _known.containsKey(id);
  CarriedEvent? row(String id) => rows[id];

  void markKnown(String id) {
    _known.remove(id);
    _known[id] = _now();
    while (_known.length > 6000) {
      _known.remove(_known.keys.first);
    }
  }

  void unmarkKnown(String id) => _known.remove(id);

  static bool _replaceable(NostrEvent e) => e.kind == 0 || e.kind == 30078;
  static String _slot(NostrEvent e) =>
      '${e.kind}${e.pubkey}${e.tagValue('d') ?? ''}';

  bool add(NostrEvent ev, {bool own = false, Uint8List? encoded, int? at}) {
    final held = rows[ev.id];
    if (held != null) {
      if (own) held.own = true;
      return false;
    }
    final now = _now();
    if (MeshEventCodec.refusal(ev, now) != null) return false;
    final raw = encoded ?? MeshEventCodec.encode(ev);
    if (raw == null) return false;
    if (_replaceable(ev)) {
      final slot = _slot(ev);
      for (final r in rows.values.toList()) {
        if (!_replaceable(r.event) || _slot(r.event) != slot) continue;
        if (r.event.createdAt >= ev.createdAt) return false;
        drop(r.event.id);
      }
    }
    final row = CarriedEvent(ev, raw, at ?? now, own);
    rows[ev.id] = row;
    bytes += raw.length;
    _evict(row);
    return rows.containsKey(ev.id);
  }

  bool drop(String id) {
    held.remove(id);
    final r = rows.remove(id);
    if (r == null) return false;
    bytes -= r.bytes.length;
    markKnown(id);
    return true;
  }

  bool get _over => rows.length > maxEvents || bytes > maxBytes;

  void _evict(CarriedEvent added) {
    final cap =
        added.event.kind == MeshEventCodec.kindWrap ? perRecipient : perAuthor;
    final same = [
      for (final r in rows.values)
        if (r.group == added.group && !r.own) r.event.id
    ];
    for (final id in same.take(math.max(0, same.length - cap))) {
      drop(id);
    }
    for (final own in const [false, true]) {
      for (final r in rows.values.toList()) {
        if (!_over) return;
        if (r.own == own) drop(r.event.id);
      }
    }
  }

  bool prune() {
    final now = _now();
    var changed = false;
    for (final r in rows.values.toList()) {
      final hold =
          r.event.kind == MeshEventCodec.kindWrap ? _holdMs : holdPublicMs;
      final exp = int.tryParse(r.event.tagValue('expiration') ?? '') ?? 0;
      if (now - r.at > hold || (exp > 0 && exp * 1000 <= now)) {
        drop(r.event.id);
        changed = true;
      }
    }
    _known.removeWhere((_, at) => now - at > holdWrapMs * 2);
    return changed;
  }

  static BigInt _hash(String id) =>
      BigInt.parse(id.substring(0, 16), radix: 16) & GcsFilter.mask63;

  static int _part(String id, int n) =>
      int.parse(id.substring(62), radix: 16) % n;

  List<Uint8List> requests() {
    final n = (rows.length / partSize).ceil().clamp(1, maxParts);
    final lists = List.generate(n, (_) => <BigInt>[]);
    for (final id in rows.keys) {
      if (held.contains(id)) continue;
      lists[_part(id, n)].add(_hash(id));
    }
    return [
      for (var i = 0; i < n; i++)
        () {
          final f = GcsFilter.buildFromHashes(
              hashes: lists[i], maxBytes: 400, targetFpr: 0.01);
          return Uint8List.fromList([
            MeshEventCodec.version, i, n, //
            ...RequestSyncPacket(p: f.p, m: f.m, data: f.data).encode(),
          ]);
        }(),
    ];
  }

  List<CarriedEvent> missingFrom(Uint8List payload, String? peerPubkey) {
    if (payload.length < 4 || payload[0] != MeshEventCodec.version) {
      return const [];
    }
    final part = payload[1], n = payload[2];
    if (n == 0 || n > maxParts || part >= n) return const [];
    final req =
        RequestSyncPacket.decode(Uint8List.fromList(payload.sublist(3)));
    if (req == null) return const [];
    final sorted =
        GcsFilter.decodeToSortedSet(p: req.p, m: req.m, data: req.data);
    int forPeer(CarriedEvent r) => peerPubkey != null &&
            r.event.kind == MeshEventCodec.kindWrap &&
            r.event.tagValue('p') == peerPubkey
        ? 1
        : 0;
    final missing = [
      for (final e in rows.entries)
        if (!held.contains(e.key) &&
            _part(e.key, n) == part &&
            !GcsFilter.contains(
                sorted, GcsFilter.bucketOfHash(_hash(e.key), req.m)))
          e.value
    ]..sort((a, b) {
        final p = forPeer(b) - forPeer(a);
        return p != 0 ? p : b.at.compareTo(a.at);
      });
    final out = <CarriedEvent>[];
    var size = 0;
    for (final r in missing) {
      if (out.length >= replyMaxEvents) break;
      if (out.isNotEmpty && size + r.bytes.length > replyMaxBytes) continue;
      size += r.bytes.length;
      out.add(r);
    }
    return out;
  }

  List<Map<String, dynamic>> export() => [
        for (final r in rows.values)
          {'at': r.at, 'own': r.own, 'b': base64Encode(r.bytes)},
      ];

  void restore(Object? saved) {
    if (saved is! List) return;
    for (final r in saved) {
      try {
        final raw = base64Decode((r as Map)['b'] as String);
        final ev = MeshEventCodec.decode(raw);
        if (ev != null) {
          add(ev,
              own: r['own'] == true,
              encoded: raw,
              at: (r['at'] as num?)?.toInt());
        }
      } catch (_) {}
    }
    prune();
  }

  void clear() {
    held.clear();
    rows.clear();
    _known.clear();
    bytes = 0;
  }
}

class LinkGate {
  LinkGate({int Function()? nowMs})
      : _now = nowMs ?? (() => DateTime.now().millisecondsSinceEpoch);

  final int Function() _now;
  final Map<String, ({double tokens, int at})> _rows = {};

  bool allows(String linkId) {
    final t = _now();
    final r = _rows[linkId] ?? (tokens: 200.0, at: t);
    final tokens = math.min(200.0, r.tokens + (t - r.at) / 1000 * 2);
    final ok = tokens >= 1;
    _rows[linkId] = (tokens: ok ? tokens - 1 : tokens, at: t);
    if (_rows.length > 200) _rows.remove(_rows.keys.first);
    return ok;
  }
}

class MailPack {
  const MailPack._();

  static final Uint8List _magic = Uint8List.fromList('NYMPACK1'.codeUnits);
  static const int maxBytes = 24 * 1024 * 1024;
  static const String fileName = 'nymchat-mail.nympack';

  static Uint8List encode(Iterable<Uint8List> frames) {
    final out = BytesBuilder()..add(_magic);
    for (final f in frames) {
      if (f.isEmpty || out.length + f.length + 4 > maxBytes) continue;
      final head = Uint8List(4);
      ByteData.view(head.buffer).setUint32(0, f.length);
      out.add(head);
      out.add(f);
    }
    return out.toBytes();
  }

  static List<Uint8List>? decode(Uint8List bytes) {
    if (bytes.length < 8 || bytes.length > maxBytes) return null;
    for (var i = 0; i < 8; i++) {
      if (bytes[i] != _magic[i]) return null;
    }
    final view = ByteData.sublistView(bytes);
    final out = <Uint8List>[];
    var o = 8;
    while (o + 4 <= bytes.length) {
      final len = view.getUint32(o);
      o += 4;
      if (len == 0 || o + len > bytes.length) return null;
      out.add(Uint8List.fromList(Uint8List.sublistView(bytes, o, o + len)));
      o += len;
    }
    return o == bytes.length ? out : null;
  }
}
