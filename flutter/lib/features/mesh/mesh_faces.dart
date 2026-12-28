import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:cryptography/cryptography.dart' show Sha256;
import 'package:flutter/foundation.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';
import 'package:http/http.dart' as http;
import 'package:image/image.dart' as img;
import 'package:path_provider/path_provider.dart';

import '../../core/utils/isolate_gate.dart';
import '../../services/mesh/mesh_avatar_registry.dart';
import '../../services/mesh/mesh_events.dart';
import '../../services/mesh/mesh_peer.dart';
import '../../services/mesh/mesh_service.dart';
import '../../services/mesh/protocol/mesh_profile.dart';
import '../../services/storage/mesh_file_store.dart';
import '../../widgets/common/nym_avatar.dart' show proxiedAvatarUrl;
import '../identity/panic_wipe.dart';
import '../messages/inline_network_image.dart';

enum MeshFace {
  avatar(200, [(160, 160), (96, 96)], 82),
  banner(40, [(640, 214), (480, 160)], 72);

  const MeshFace(this.max, this.sizes, this.quality);

  final int max;
  final List<(int, int)> sizes;
  final int quality;

  MeshAvatarRegistry get registry => this == avatar
      ? MeshAvatarRegistry.instance
      : MeshAvatarRegistry.banners;
}

Uri meshProfileImageUri(String url) => Uri.parse(proxiedAvatarUrl(url) ?? url);

Future<http.Response> meshProfileImageGet(String url) {
  final uri = meshProfileImageUri(url);
  return http.get(uri,
      headers: InlineNetworkImage.imageHeadersFor(uri.toString()));
}

const int meshFaceMaxBytes = 48 * 1024;
const int _maxSide = 2048;

({int width, int height, String mime})? meshFaceInfo(Uint8List b) {
  if (b.length < 24 || b.length > meshFaceMaxBytes) return null;
  int be(int o) => (b[o] << 8) | b[o + 1];
  int le(int o) => b[o] | (b[o + 1] << 8);
  bool at(int o, String s) {
    for (var i = 0; i < s.length; i++) {
      if (b[o + i] != s.codeUnitAt(i)) return false;
    }
    return true;
  }

  (int, int, String)? found;
  if (b[0] == 0x89 && at(1, 'PNG') && at(12, 'IHDR')) {
    found = (be(16) * 65536 + be(18), be(20) * 65536 + be(22), 'image/png');
  } else if (b[0] == 0xFF && b[1] == 0xD8) {
    for (var o = 2; o + 9 < b.length;) {
      if (b[o] != 0xFF) return null;
      final m = b[o + 1];
      if (m == 0xFF) {
        o++;
        continue;
      }
      if (m >= 0xC0 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC) {
        found = (be(o + 7), be(o + 5), 'image/jpeg');
        break;
      }
      o += 2 + be(o + 2);
    }
  } else if (b.length >= 30 && at(0, 'RIFF') && at(8, 'WEBP')) {
    if (at(12, 'VP8 ')) {
      found = (le(26) & 0x3FFF, le(28) & 0x3FFF, 'image/webp');
    } else if (at(12, 'VP8L')) {
      found = (
        1 + (le(21) & 0x3FFF),
        1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0F) << 10)),
        'image/webp'
      );
    } else if (at(12, 'VP8X')) {
      found = (
        1 + le(24) + b[26] * 65536,
        1 + le(27) + b[29] * 65536,
        'image/webp'
      );
    }
  }
  if (found == null) return null;
  final (w, h, mime) = found;
  if (w < 1 || h < 1 || w > _maxSide || h > _maxSide) return null;
  return (width: w, height: h, mime: mime);
}

Uint8List? shrinkMeshFace(({Uint8List bytes, MeshFace kind}) args) {
  final decoded = img.decodeImage(args.bytes, frame: 0);
  if (decoded == null) return null;
  final photo = img.bakeOrientation(decoded);
  for (final (w, h) in args.kind.sizes) {
    final k = math.max(w / photo.width, h / photo.height);
    final wide = math.max(w, (photo.width * k).round());
    final tall = math.max(h, (photo.height * k).round());
    var out = img.copyCrop(
      img.copyResize(photo,
          width: wide, height: tall, interpolation: img.Interpolation.average),
      x: (wide - w) ~/ 2,
      y: (tall - h) ~/ 2,
      width: w,
      height: h,
    );
    var clear = false;
    if (out.hasAlpha) {
      final solid = out.maxChannelValue * 0.98;
      clear = out.any((p) => p.a < solid);
      if (!clear || args.kind == MeshFace.banner) {
        out = img.compositeImage(
            img.Image(width: w, height: h)..clear(img.ColorRgb8(0, 0, 0)), out);
        clear = false;
      }
    }
    final bytes = clear
        ? img.encodePng(out)
        : img.encodeJpg(out, quality: args.kind.quality);
    if (bytes.length <= meshFaceMaxBytes) return bytes;
  }
  return null;
}

Future<Uint8List> meshFaceHash(Uint8List bytes) async => Uint8List.fromList(
    (await Sha256().hash(bytes)).bytes.sublist(0, MeshProfile.hashBytes));

class MeshFaces {
  MeshFaces({
    required this.service,
    required this.urlOf,
    required this.pubkeyFor,
    this.ghost = _no,
    this.loadBytes = _load,
  });

  final MeshService service;
  final String? Function(MeshFace kind, String pubkey) urlOf;
  final String Function(MeshPeer peer) pubkeyFor;
  final bool Function() ghost;
  final Future<Uint8List?> Function(String url) loadBytes;

  static const Duration retry = Duration(seconds: 60);
  static const Duration refresh = Duration(minutes: 30);
  static const int tries = 3;

  static bool _no() => false;

  static Future<Uint8List?> _load(String url) async {
    final proxied = proxiedAvatarUrl(url);
    if (proxied == null) return null;
    try {
      final hit = await DefaultCacheManager()
          .getFileFromCache(proxied)
          .timeout(const Duration(seconds: 3));
      if (hit != null) return await hit.file.readAsBytes();
    } catch (_) {}
    try {
      final r =
          await meshProfileImageGet(url).timeout(const Duration(seconds: 12));
      return r.statusCode == 200 && r.bodyBytes.isNotEmpty ? r.bodyBytes : null;
    } catch (_) {
      return null;
    }
  }

  final Map<(MeshFace, String), ({int n, DateTime next})> _asks = {};
  final Map<MeshFace, Map<String, ({List<String> seeds, Uint8List bytes})>>
      _held = {for (final k in MeshFace.values) k: {}};
  final Map<MeshFace, ({String url, Uint8List bytes})> _own = {};
  bool _closed = false;
  Future<void> _saving = Future.value();

  Future<File> _file() async => File(
      '${(await MeshFileStore.instance.directory()).path}/mesh_faces');

  Future<void> restore() async {
    try {
      final old = Directory(
          '${(await getApplicationDocumentsDirectory()).path}/mesh_avatars');
      if (old.existsSync()) await old.delete(recursive: true);
    } catch (_) {}
    try {
      final file = await _file();
      if (!file.existsSync()) return;
      final data = jsonDecode(
          utf8.decode(await MeshFileStore.instance.read(file.path))) as Map;
      for (final kind in MeshFace.values) {
        final own = (data['own'] as Map?)?[kind.name];
        if (own is Map) {
          final bytes = base64Decode('${own['b']}');
          if (meshFaceInfo(bytes) != null) {
            _own[kind] = (url: '${own['u']}', bytes: bytes);
          }
        }
        for (final row in (data[kind.name] as List? ?? const [])) {
          final bytes = base64Decode('${(row as Map)['b']}');
          final seeds = [for (final s in row['s'] as List) '$s'];
          if (seeds.isEmpty || meshFaceInfo(bytes) == null) continue;
          _put(kind, seeds, bytes);
        }
      }
    } catch (_) {}
  }

  void _put(MeshFace kind, List<String> seeds, Uint8List bytes) {
    final held = _held[kind]!;
    held.remove(seeds.first);
    held[seeds.first] = (seeds: seeds, bytes: bytes);
    kind.registry.register(seeds, bytes);
    while (held.length > kind.max) {
      kind.registry.forget(held.remove(held.keys.first)!.seeds);
    }
  }

  Future<void> _save() => _saving = _saving.then((_) async {
        if (_closed || PanicWipe.inProgress) return;
        try {
          await MeshFileStore.instance.replace(
              await _file(),
              utf8.encode(jsonEncode({
                'own': {
                  for (final e in _own.entries)
                    e.key.name: {
                      'u': e.value.url,
                      'b': base64Encode(e.value.bytes)
                    }
                },
                for (final kind in MeshFace.values)
                  kind.name: [
                    for (final r in _held[kind]!.values)
                      {'s': r.seeds, 'b': base64Encode(r.bytes)}
                  ],
              })));
        } catch (_) {}
      });

  Future<Uint8List?> own(MeshFace kind, String? pubkey) async {
    final url = pubkey == null ? null : urlOf(kind, pubkey);
    if (url == null || url.isEmpty) return Uint8List(0);
    final held = _own[kind];
    if (held != null && held.url == url) return held.bytes;
    final full = await loadBytes(url);
    if (full == null) return null;
    Uint8List? small;
    try {
      small = await gatedCompute(shrinkMeshFace, (bytes: full, kind: kind));
    } catch (_) {}
    if (small == null || _closed) return null;
    _own[kind] = (url: url, bytes: small);
    await _save();
    return small;
  }

  Future<MeshProfile?> profileFor(
      MeshProfileRequest request, String nickname, String? pubkey) async {
    final kind = request.wantAvatar
        ? MeshFace.avatar
        : request.wantBanner
            ? MeshFace.banner
            : null;
    if (kind == null || ghost()) return null;
    final bytes = await own(kind, pubkey);
    if (bytes == null) return null;
    final have = request.have;
    if (have != null &&
        bytes.isNotEmpty &&
        listEquals(have, await meshFaceHash(bytes))) {
      return MeshProfile(nickname: nickname, same: request.flags);
    }
    final mime = meshFaceInfo(bytes)?.mime;
    return kind == MeshFace.avatar
        ? MeshProfile(nickname: nickname, avatar: bytes, avatarMime: mime)
        : MeshProfile(nickname: nickname, banner: bytes, bannerMime: mime);
  }

  bool _due(MeshFace kind, String peerID) {
    final now = DateTime.now();
    final row = _asks[(kind, peerID)];
    if (row != null && row.next.isAfter(now)) return false;
    final n = (row?.n ?? 0) + 1;
    _asks.remove((kind, peerID));
    _asks[(kind, peerID)] =
        (n: n % tries, next: now.add(n < tries ? retry : refresh));
    while (_asks.length > 500) {
      _asks.remove(_asks.keys.first);
    }
    return true;
  }

  bool _canAsk(MeshPeer p) =>
      p.nymCaps != 0 &&
      !p.isBox &&
      p.isVerified &&
      !(service.refusesPeer?.call(p) ?? false);

  void peersChanged(Iterable<MeshPeer> peers) {
    for (final p in peers) {
      if (_canAsk(p) && _due(MeshFace.avatar, p.peerID)) {
        _ask(MeshFace.avatar, p).ignore();
      }
    }
  }

  void profileOpened(Iterable<MeshPeer> peers, String pubkey) {
    for (final p in peers) {
      if (pubkeyFor(p) != pubkey) continue;
      if (_canAsk(p) && _due(MeshFace.banner, p.peerID)) {
        _ask(MeshFace.banner, p).ignore();
      }
      return;
    }
  }

  Future<void> _ask(MeshFace kind, MeshPeer p) async {
    final pubkey = p.nostrLinkVerified ? p.nostrPubkey : null;
    final url = pubkey == null ? null : urlOf(kind, pubkey);
    if (url != null && url.isNotEmpty && await loadBytes(url) != null) return;
    if (_closed) return;
    final held = _held[kind]![p.peerID];
    await service.requestProfile(
      p.peerID,
      avatar: kind == MeshFace.avatar,
      banner: kind == MeshFace.banner,
      have: held == null || ghost() ? null : await meshFaceHash(held.bytes),
    );
  }

  Future<void> received(MeshProfileReceived event) async {
    final p = event.profile;
    final peer = service.peerById(event.peerID);
    if (peer == null) return;
    for (final (kind, bytes, same) in [
      (MeshFace.avatar, p.avatar, p.same & 0x01 != 0),
      (MeshFace.banner, p.banner, p.same & 0x02 != 0),
    ]) {
      if ((bytes == null && !same) ||
          !_asks.containsKey((kind, event.peerID))) {
        continue;
      }
      _asks[(kind, event.peerID)] =
          (n: 0, next: DateTime.now().add(refresh));
      if (bytes == null) continue;
      final seeds = {
        event.peerID,
        pubkeyFor(peer),
        if (peer.nostrLinkVerified && peer.nostrPubkey != null)
          peer.nostrPubkey!,
      }.toList();
      if (bytes.isEmpty) {
        final held = _held[kind]!.remove(event.peerID);
        kind.registry.forget([...seeds, ...?held?.seeds]);
      } else if (meshFaceInfo(bytes) != null) {
        _put(kind, seeds, bytes);
      } else {
        continue;
      }
      await _save();
    }
  }

  Future<void> close() async {
    await _saving;
    _closed = true;
  }
}
