import 'dart:collection';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:video_player/video_player.dart';

import '../../features/messages/inline_network_image.dart'
    show InlineNetworkImage;
import 'tor_route.dart';

const int _kTorMediaMaxBytes = 100 * 1024 * 1024;
const int _kTorMediaKeepFiles = 8;

final Random _torRng = Random.secure();
final LinkedHashSet<String> _torTempFiles = LinkedHashSet<String>();
final Set<String> _torOpenVideos = <String>{};

bool torMediaInUse(String path) =>
    _torTempFiles.contains(path) || _torOpenVideos.contains(path);

class _TorVideoController extends VideoPlayerController {
  _TorVideoController(this._file) : super.file(_file) {
    _torTempFiles.remove(_file.path);
    _torOpenVideos.add(_file.path);
  }

  final File _file;

  @override
  Future<void> dispose() async {
    await super.dispose();
    _torOpenVideos.remove(_file.path);
    try {
      if (_file.existsSync()) await _file.delete();
    } catch (_) {}
  }
}

String _torRandomHex() {
  final sb = StringBuffer();
  for (var i = 0; i < 16; i++) {
    sb.write(_torRng.nextInt(256).toRadixString(16).padLeft(2, '0'));
  }
  return sb.toString();
}

String _torExtFor(String url, String? contentType) {
  final ct = (contentType ?? '').split(';').first.trim().toLowerCase();
  switch (ct) {
    case 'video/mp4':
      return 'mp4';
    case 'video/webm':
      return 'webm';
    case 'video/quicktime':
      return 'mov';
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/mp4':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/webm':
      return 'webm';
  }
  final uriExt = p.extension(Uri.tryParse(url)?.path ?? '').replaceAll('.', '');
  final clean = uriExt.replaceAll(RegExp(r'[^A-Za-z0-9]'), '').toLowerCase();
  return clean.isEmpty || clean.length > 6 ? 'bin' : clean;
}

Future<void> sweepTorMediaTemp() async {
  final tracked = [..._torTempFiles, ..._torOpenVideos];
  _torTempFiles.clear();
  _torOpenVideos.clear();
  for (final path in tracked) {
    try {
      final f = File(path);
      if (f.existsSync()) await f.delete();
    } catch (_) {}
  }
  try {
    final dir = await getTemporaryDirectory();
    if (!dir.existsSync()) return;
    await for (final entity in dir.list(followLinks: false)) {
      if (entity is File && p.basename(entity.path).startsWith('nymtor_')) {
        try {
          await entity.delete();
        } catch (_) {}
      }
    }
  } catch (_) {}
}

Future<File> torFetch(String url, {http.Client? client}) async {
  final c = client ?? http.Client();
  try {
    final req = http.Request('GET', Uri.parse(url))
      ..headers.addAll(InlineNetworkImage.imageHeadersFor(url));
    final res = await c.send(req);
    if (res.statusCode != 200) {
      throw HttpException('HTTP ${res.statusCode}');
    }
    final declared = res.contentLength;
    if (declared != null && declared > _kTorMediaMaxBytes) {
      throw const HttpException('Media too large');
    }
    final out = BytesBuilder(copy: false);
    await for (final chunk in res.stream) {
      if (out.length + chunk.length > _kTorMediaMaxBytes) {
        throw const HttpException('Media too large');
      }
      out.add(chunk);
    }
    final ext = _torExtFor(url, res.headers['content-type']);
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/nymtor_${_torRandomHex()}.$ext');
    await file.writeAsBytes(out.takeBytes(), flush: true);
    _torTempFiles.add(file.path);
    while (_torTempFiles.length > _kTorMediaKeepFiles) {
      final oldest = _torTempFiles.first;
      _torTempFiles.remove(oldest);
      try {
        final f = File(oldest);
        if (f.existsSync()) await f.delete();
      } catch (_) {}
    }
    return file;
  } finally {
    if (client == null) c.close();
  }
}

Future<VideoPlayerController> openNetworkVideo(Uri uri) async =>
    TorRoute.enabled
        ? _TorVideoController(await torFetch('$uri'))
        : VideoPlayerController.networkUrl(uri);

Future<Source> openNetworkAudio(String url, {String? mimeType}) async =>
    TorRoute.enabled
        ? DeviceFileSource((await torFetch(url)).path, mimeType: mimeType)
        : UrlSource(url, mimeType: mimeType);
