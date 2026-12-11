import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';
import 'package:http/http.dart' as http;

import 'avif.dart';

export 'avif.dart';

HttpExceptionWithStatus _refused(String url) =>
    HttpExceptionWithStatus(415, avifRefusedText, uri: Uri.tryParse(url));

class _NoAvifClient extends http.BaseClient {
  _NoAvifClient(this._inner);

  final http.Client _inner;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final resp = await _inner.send(request);
    if (!isAvifContentType(resp.headers['content-type'])) return resp;
    unawaited(resp.stream.listen(null).cancel());
    return http.StreamedResponse(const Stream<List<int>>.empty(), 415,
        request: request, reasonPhrase: avifRefusedText);
  }

  @override
  void close() => _inner.close();
}

class NoAvifFileService extends HttpFileService {
  NoAvifFileService({http.Client? httpClient})
      : super(httpClient: _NoAvifClient(httpClient ?? http.Client()));

  @override
  Future<FileServiceResponse> get(String url,
      {Map<String, String>? headers}) async {
    if (isAvifUrl(url)) throw _refused(url);
    return super.get(url, headers: headers);
  }
}

ImageProvider<Object> noAvifNetworkImage(String url,
        {Map<String, String>? headers}) =>
    CachedNetworkImageProvider(url,
        headers: headers, cacheManager: NymImageCache.instance);

class NymImageCache extends CacheManager with ImageCacheManager {
  NymImageCache.withConfig(super.config);

  static final NymImageCache instance = NymImageCache.withConfig(
      Config(DefaultCacheManager.key, fileService: NoAvifFileService()));

  static void install() =>
      CachedNetworkImageProvider.defaultCacheManager = instance;

  static final Set<String> _refusedUrls = {};

  static bool _known(String url) =>
      isAvifUrl(url) || _refusedUrls.contains(url);

  static void _noteRefused(String url) {
    if (_refusedUrls.length > 2000) _refusedUrls.clear();
    _refusedUrls.add(url);
  }

  @override
  Stream<FileResponse> getFileStream(String url,
      {String? key, Map<String, String>? headers, bool withProgress = false}) {
    if (_known(url)) return Stream.error(_refused(url));
    return _refuseAvif(
        super.getFileStream(url,
            key: key, headers: headers, withProgress: withProgress),
        key ?? url,
        url);
  }

  @override
  Stream<FileResponse> getImageFile(String url,
      {String? key,
      Map<String, String>? headers,
      bool withProgress = false,
      int? maxHeight,
      int? maxWidth}) {
    if (_known(url)) return Stream.error(_refused(url));
    return _refuseAvif(
        super.getImageFile(url,
            key: key,
            headers: headers,
            withProgress: withProgress,
            maxHeight: maxHeight,
            maxWidth: maxWidth),
        key ?? url,
        url);
  }

  Stream<FileResponse> _refuseAvif(
      Stream<FileResponse> source, String key, String url) async* {
    try {
      await for (final r in source) {
        if (r is FileInfo && await _isAvifFile(r)) {
          unawaited(removeFile(key).catchError((_) {}));
          throw _refused(url);
        }
        yield r;
      }
    } on HttpExceptionWithStatus catch (e) {
      if (e.statusCode == 415) _noteRefused(url);
      rethrow;
    }
  }

  static Future<bool> _isAvifFile(FileInfo info) async {
    try {
      final raf = await info.file.open();
      try {
        return isAvifBytes(await raf.read(64));
      } finally {
        await raf.close();
      }
    } on Exception {
      return false;
    }
  }
}
