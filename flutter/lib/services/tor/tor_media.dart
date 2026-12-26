import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';
import 'package:video_player/video_player.dart';

import 'tor_route.dart';

Future<File> torFetch(String url) => DefaultCacheManager().getSingleFile(url);

Future<VideoPlayerController> openNetworkVideo(Uri uri) async =>
    TorRoute.enabled
        ? VideoPlayerController.file(await torFetch('$uri'))
        : VideoPlayerController.networkUrl(uri);

Future<Source> openNetworkAudio(String url, {String? mimeType}) async =>
    TorRoute.enabled
        ? DeviceFileSource((await torFetch(url)).path, mimeType: mimeType)
        : UrlSource(url, mimeType: mimeType);
