import 'dart:convert';
import 'dart:typed_data';

import '../noise/noise_crypto.dart';

/// Stable id for public mesh messages, derived from signed fields since the BLE wire carries none (bitchat port).
class MeshMessageIdentity {
  const MeshMessageIdentity._();

  /// `hex(SHA256("<senderHexLower>|<timestampMs>|<content.trim()>")).prefix(32)`.
  static String stableId({
    required String senderIdHex,
    required int timestampMs,
    required String content,
  }) {
    final input = '${senderIdHex.toLowerCase()}|$timestampMs|${content.trim()}';
    final digest = NoiseCrypto.sha256(Uint8List.fromList(utf8.encode(input)));
    final hex = StringBuffer();
    for (final b in digest) {
      hex.write(b.toRadixString(16).padLeft(2, '0'));
    }
    return hex.toString().substring(0, 32);
  }
}

final _mediaName = RegExp(
    r'^(?:img_(?:[^/]*_)?[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}_*\.[jJ][pP][eE]?[gG]'
    r'|voice_(?:[0-9a-fA-F]{16}|(?:[^/]*_)?[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}_*)\.[mM]4[aA])$');
final _mediaId = RegExp(r'^media-[0-9a-f]{32}$');

bool isPrivateMediaId(String id) => _mediaId.hasMatch(id);

String? privateMediaId(
    String senderPeerID, String recipientPeerID, String fileName) {
  if (!_mediaName.hasMatch(fileName)) return null;
  final input = BytesBuilder()
    ..add(utf8.encode('bitchat-private-media-message-v1'));
  for (final field in [
    senderPeerID.toLowerCase(),
    recipientPeerID.toLowerCase(),
    fileName,
  ]) {
    final bytes = utf8.encode(field);
    input
      ..add((ByteData(4)..setUint32(0, bytes.length)).buffer.asUint8List())
      ..add(bytes);
  }
  final hex = NoiseCrypto.sha256(input.takeBytes())
      .map((b) => b.toRadixString(16).padLeft(2, '0'))
      .join();
  return 'media-${hex.substring(0, 32)}';
}

String? privateMediaName(String mimeType, String uuid) {
  final mime = mimeType.toLowerCase().split(';').first.trim();
  final id = uuid.toUpperCase();
  if (mime == 'image/jpeg' || mime == 'image/jpg') return 'img_$id.jpg';
  if (const {'audio/mp4', 'audio/m4a', 'audio/x-m4a'}.contains(mime)) {
    return 'voice_$id.m4a';
  }
  return null;
}
