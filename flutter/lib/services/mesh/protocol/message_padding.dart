import 'dart:typed_data';

/// PKCS#7-style padding to fixed block sizes against traffic analysis, a port of bitchat's `MessagePadding`.
class MessagePadding {
  const MessagePadding._();

  static const List<int> blockSizes = [256, 512, 768, 1024, 1280, 1536, 1792, 2048];

  static const List<int> signingBlockSizes = [256, 512, 1024, 2048];

  static int optimalBlockSize(int dataSize) {
    for (final blockSize in blockSizes) {
      if (dataSize <= blockSize) return blockSize;
    }
    return dataSize;
  }

  static int signingBlockSize(int dataSize) {
    final totalSize = dataSize + 16;
    for (final blockSize in signingBlockSizes) {
      if (totalSize <= blockSize) return blockSize;
    }
    return dataSize;
  }

  static int? unpaddedCount(Uint8List data) {
    if (data.isEmpty) return null;
    final paddingLength = data[data.length - 1];
    if (paddingLength <= 0 || paddingLength > data.length) return null;
    final start = data.length - paddingLength;
    for (var i = start; i < data.length; i++) {
      if (data[i] != paddingLength) return null;
    }
    return start;
  }

  /// Strict PKCS#7 pad, since bitchat validates the whole trailing run; unchanged if over 255 bytes of padding.
  static Uint8List pad(Uint8List data, int targetSize) {
    if (data.length >= targetSize) return data;
    final paddingNeeded = targetSize - data.length;
    if (paddingNeeded <= 0 || paddingNeeded > 255) return data;

    final result = Uint8List(targetSize)..setRange(0, data.length, data);
    for (var i = data.length; i < targetSize; i++) {
      result[i] = paddingNeeded;
    }
    return result;
  }

  /// Removes PKCS#7 padding, returning [data] unchanged when the trailing run is not valid.
  static Uint8List unpad(Uint8List data) {
    if (data.isEmpty) return data;
    final paddingLength = data[data.length - 1];
    if (paddingLength <= 0 || paddingLength > data.length) return data;
    final start = data.length - paddingLength;
    for (var i = start; i < data.length; i++) {
      if (data[i] != paddingLength) return data;
    }
    return Uint8List.sublistView(data, 0, start);
  }
}
