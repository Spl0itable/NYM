import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../../services/storage/mesh_file_store.dart';
import '../../services/tor/tor_media.dart' show torMediaInUse;
import '../messages/format/message_content.dart' show proxiedMedia;
import '../messages/inline_network_image.dart' show InlineNetworkImage;
import 'media_notes.dart';

class MediaNoteFiles {
  MediaNoteFiles._();

  static final Random _rng = Random.secure();
  static final Set<String> _liveTempPaths = <String>{};

  static String _randomToken() {
    final sb = StringBuffer();
    for (var i = 0; i < 16; i++) {
      sb.write(_rng.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return sb.toString();
  }

  static Future<String> writeTemp(Uint8List bytes, String mime) =>
      writeTempExt(bytes, extForMime(mime));

  static Future<String> writeTempExt(Uint8List bytes, String ext) async {
    final dir = await getTemporaryDirectory();
    final safeExt = ext.replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
    final suffix = safeExt.isEmpty ? 'bin' : safeExt;
    final name = 'nymnote_${_randomToken()}.$suffix';
    final f = File('${dir.path}/$name');
    await f.writeAsBytes(bytes, flush: true);
    _liveTempPaths.add(f.path);
    return f.path;
  }

  static Future<void> deleteQuietly(String? path) async {
    if (path == null || path.isEmpty) return;
    _liveTempPaths.remove(path);
    try {
      final f = File(path);
      if (f.existsSync()) await f.delete();
    } catch (_) {}
  }

  static Future<void> sweepTempFiles({bool includeLive = false}) async {
    if (includeLive) _liveTempPaths.clear();
    try {
      final dir = await getTemporaryDirectory();
      if (!dir.existsSync()) return;
      await for (final entity in dir.list(followLinks: false)) {
        if (entity is! File) continue;
        final base = p.basename(entity.path);
        if (!base.startsWith('nymnote_') && !base.startsWith('nymtor_')) {
          continue;
        }
        if (!includeLive &&
            (_liveTempPaths.contains(entity.path) ||
                torMediaInUse(entity.path))) {
          continue;
        }
        try {
          await entity.delete();
        } catch (_) {}
      }
    } catch (_) {}
  }

  static Future<Uint8List> readLocal(String storePath) =>
      MeshFileStore.instance.read(storePath);

  static Future<Uint8List> fetch(String url, {http.Client? client}) async {
    final c = client ?? http.Client();
    try {
      final src = proxiedMedia(url);
      final res = await c.get(Uri.parse(src),
          headers: InlineNetworkImage.imageHeadersFor(src));
      if (res.statusCode != 200) throw HttpException('HTTP ${res.statusCode}');
      return res.bodyBytes;
    } finally {
      if (client == null) c.close();
    }
  }

  static Future<Uint8List> fetchBounded(String url, int maxBytes,
      {http.Client? client}) async {
    final c = client ?? http.Client();
    try {
      final src = proxiedMedia(url);
      final req = http.Request('GET', Uri.parse(src))
        ..headers.addAll(InlineNetworkImage.imageHeadersFor(src));
      final res = await c.send(req);
      if (res.statusCode != 200) throw HttpException('HTTP ${res.statusCode}');
      final declared = res.contentLength;
      if (declared != null && declared > maxBytes) {
        throw const HttpException('too large');
      }
      final out = BytesBuilder(copy: false);
      await for (final chunk in res.stream) {
        if (out.length + chunk.length > maxBytes) {
          throw const HttpException('too large');
        }
        out.add(chunk);
      }
      return out.takeBytes();
    } finally {
      if (client == null) c.close();
    }
  }
}
