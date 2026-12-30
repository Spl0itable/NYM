import 'dart:io' show RawZLibFilter;
import 'dart:typed_data';

import 'message_padding.dart';
import 'packet_payload_limits.dart';

/// Broadcast recipient id: all `0xFF`, as bitchat's `SpecialRecipients`.
final Uint8List kBroadcastRecipient = Uint8List(8)..fillRange(0, 8, 0xFF);

/// A bitchat mesh packet, a 1:1 port of `BitchatPacket` + `BinaryProtocol` whose layout interop depends on.
class BitchatPacket {
  BitchatPacket({
    this.version = 1,
    required this.type,
    required this.senderID,
    this.recipientID,
    required this.timestamp,
    required this.payload,
    this.signature,
    required this.ttl,
    this.route,
    this.isRSR = false,
    this.wireCompressed,
  });

  final int version;
  final int type;
  final Uint8List senderID;
  final Uint8List? recipientID;
  final int timestamp; // u64 milliseconds, big-endian on the wire.
  final Uint8List payload;
  Uint8List? signature;
  int ttl;
  final List<Uint8List>? route; // v2 source route, 8 bytes per hop.
  final bool isRSR;
  final Uint8List? wireCompressed;

  bool get isBroadcast =>
      recipientID == null || _bytesEqual(recipientID!, kBroadcastRecipient);

  Uint8List? toBytes({bool padding = true}) =>
      BinaryProtocol.encode(this, padding: padding);

  Uint8List? _unsignedEncoding() => BinaryProtocol.encode(
        BitchatPacket(
          version: version,
          type: type,
          senderID: senderID,
          recipientID: recipientID,
          timestamp: timestamp,
          payload: payload,
          signature: null,
          ttl: 0,
          route: route,
          wireCompressed: wireCompressed,
        ),
        padding: false,
      );

  /// Signing bytes: no signature, TTL 0, and padded like bitchat's `toBinaryDataForSigning`, or interop breaks.
  Uint8List? toBytesForSigning() {
    final unsigned = _unsignedEncoding();
    if (unsigned == null) return null;
    return MessagePadding.pad(
        unsigned, MessagePadding.signingBlockSize(unsigned.length));
  }

  List<Uint8List> signingPreimagesForVerification() {
    final unsigned = _unsignedEncoding();
    if (unsigned == null) return const [];
    final old = MessagePadding.pad(
        unsigned, MessagePadding.signingBlockSize(unsigned.length));
    final stride = MessagePadding.pad(
        unsigned, MessagePadding.optimalBlockSize(unsigned.length));
    return stride.length == old.length ? [old] : [old, stride];
  }

  BitchatPacket copyWith(
          {int? ttl,
          Uint8List? signature,
          bool? isRSR,
          int? version,
          List<Uint8List>? route}) =>
      BitchatPacket(
        version: version ?? this.version,
        type: type,
        senderID: senderID,
        recipientID: recipientID,
        timestamp: timestamp,
        payload: payload,
        signature: signature ?? this.signature,
        ttl: ttl ?? this.ttl,
        route: route ?? this.route,
        isRSR: isRSR ?? this.isRSR,
        wireCompressed: wireCompressed,
      );

  static bool _bytesEqual(Uint8List a, Uint8List b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }
}

/// Binary codec for [BitchatPacket] v1 and v2, compatible with bitchat's `BinaryProtocol`.
class BinaryProtocol {
  const BinaryProtocol._();

  static const int headerSizeV1 = 14;
  static const int headerSizeV2 = 16;
  static const int senderIdSize = 8;
  static const int recipientIdSize = 8;
  static const int signatureSize = 64;

  /// bitchat's `MAX_PAYLOAD_LENGTH` (10 MiB), against hostile lengths and decompression bombs.
  static const int maxPayloadLength = 10 * 1024 * 1024;

  static const int flagHasRecipient = 0x01;
  static const int flagHasSignature = 0x02;
  static const int flagIsCompressed = 0x04;
  static const int flagHasRoute = 0x08;
  static const int flagIsRSR = 0x10;

  static Uint8List? _inflateBounded(Uint8List data, int exactSize) {
    if (exactSize <= 0 || exactSize > maxPayloadLength) return null;
    final filter = RawZLibFilter.inflateFilter(raw: true);
    final out = Uint8List(exactSize);
    var total = 0;
    bool drain({bool end = false}) {
      while (true) {
        final chunk = filter.processed(flush: false, end: end);
        if (chunk == null) return true;
        if (total + chunk.length > exactSize) return false;
        out.setRange(total, total + chunk.length, chunk);
        total += chunk.length;
      }
    }

    try {
      for (var i = 0; i < data.length; i += 1024) {
        final stop = i + 1024 < data.length ? i + 1024 : data.length;
        filter.process(data, i, stop);
        if (!drain()) return null;
      }
      if (!drain(end: true)) return null;
    } catch (_) {
      return null;
    }
    return total == exactSize ? out : null;
  }

  static int _headerSize(int version) =>
      version == 1 ? headerSizeV1 : headerSizeV2;

  /// Never compresses on send; returns null if the payload exceeds the length field.
  static Uint8List? encode(BitchatPacket packet, {bool padding = true}) {
    final payload = packet.payload;
    if (payload.length > maxPayloadLength) return null;

    final version = packet.version;
    final headerSize = _headerSize(version);
    final hasRecipient = packet.recipientID != null;
    final hasSignature = packet.signature != null;
    final hasRoute =
        version >= 2 && packet.route != null && packet.route!.isNotEmpty;
    final compressed = packet.wireCompressed != null &&
            packet.wireCompressed!.isNotEmpty
        ? packet.wireCompressed!
        : null;
    if (compressed != null && version < 2 && payload.length > 0xFFFF) {
      return null;
    }
    final body = compressed ?? payload;
    final bodyLength =
        body.length + (compressed != null ? (version >= 2 ? 4 : 2) : 0);

    final routeBytes =
        hasRoute ? 1 + (packet.route!.length.clamp(0, 255) * senderIdSize) : 0;
    final capacity = headerSize +
        senderIdSize +
        (hasRecipient ? recipientIdSize : 0) +
        routeBytes +
        bodyLength +
        (hasSignature ? signatureSize : 0) +
        16;

    final buf = _ByteWriter(capacity < 512 ? 512 : capacity);

    buf.u8(version);
    buf.u8(packet.type);
    buf.u8(packet.ttl);
    buf.u64(packet.timestamp);

    var flags = 0;
    if (hasRecipient) flags |= flagHasRecipient;
    if (hasSignature) flags |= flagHasSignature;
    if (hasRoute) flags |= flagHasRoute;
    if (compressed != null) flags |= flagIsCompressed;
    if (packet.isRSR) flags |= flagIsRSR;
    buf.u8(flags);

    if (version >= 2) {
      buf.u32(bodyLength);
    } else {
      if (bodyLength > 0xFFFF) return null;
      buf.u16(bodyLength);
    }

    buf.bytesFixed(packet.senderID, senderIdSize);

    if (hasRecipient) {
      buf.bytesFixed(packet.recipientID!, recipientIdSize);
    }

    if (hasRoute) {
      final count = packet.route!.length.clamp(0, 255);
      buf.u8(count);
      for (var i = 0; i < count; i++) {
        buf.bytesFixed(packet.route![i], senderIdSize);
      }
    }

    if (compressed != null) {
      if (version >= 2) {
        buf.u32(payload.length);
      } else {
        buf.u16(payload.length);
      }
    }
    buf.bytes(body);

    if (hasSignature) {
      buf.bytesFixed(packet.signature!, signatureSize);
    }

    final result = buf.toBytes();
    if (padding) {
      return MessagePadding.pad(
          result, MessagePadding.optimalBlockSize(result.length));
    }
    return result;
  }

  /// Tries the raw bytes, then again after stripping padding, as bitchat does.
  static BitchatPacket? decode(Uint8List data, {bool strict = false}) {
    final direct = _decodeCore(data, strict);
    if (direct != null) return direct;
    final count = MessagePadding.unpaddedCount(data);
    if (count == null) return null;
    return _decodeCore(Uint8List.sublistView(data, 0, count), strict);
  }

  static BitchatPacket? _decodeCore(Uint8List raw, bool strict) {
    try {
      if (raw.length < headerSizeV1 + senderIdSize) return null;
      final r = _ByteReader(raw);

      final version = r.u8();
      if (version != 1 && version != 2) return null;

      final type = r.u8();
      final ttl = r.u8();
      final timestamp = r.u64();
      final flags = r.u8();
      final hasRecipient = (flags & flagHasRecipient) != 0;
      final hasSignature = (flags & flagHasSignature) != 0;
      final isCompressed = (flags & flagIsCompressed) != 0;
      final hasRoute = version >= 2 && (flags & flagHasRoute) != 0;
      final isRSR = (flags & flagIsRSR) != 0;

      final payloadLength = version >= 2 ? r.u32() : r.u16();
      if (payloadLength > PacketPayloadLimits.maxFramedFileBytes) return null;
      final typeCap = PacketPayloadLimits.maxPayloadBytes(type);

      // Bounds pre-check, as bitchat does, before consuming any section.
      var expected = _headerSize(version) + senderIdSize + payloadLength;
      if (hasRecipient) expected += recipientIdSize;
      var routeCount = 0;
      if (hasRoute) {
        var routeOffset = r.offset + senderIdSize;
        if (hasRecipient) routeOffset += recipientIdSize;
        if (raw.length >= routeOffset + 1) routeCount = raw[routeOffset];
        expected += 1 + (routeCount * senderIdSize);
      }
      if (hasSignature) expected += signatureSize;
      if (raw.length < expected) return null;

      final senderID = r.take(senderIdSize);
      final recipientID = hasRecipient ? r.take(recipientIdSize) : null;

      List<Uint8List>? route;
      if (hasRoute) {
        final count = r.u8();
        if (count > 0) {
          route = [for (var i = 0; i < count; i++) r.take(senderIdSize)];
        }
      }

      Uint8List payload;
      Uint8List? wireCompressed;
      if (isCompressed) {
        final lenFieldBytes = version >= 2 ? 4 : 2;
        if (payloadLength < lenFieldBytes) return null;
        final originalSize = version >= 2 ? r.u32() : r.u16();
        if (originalSize <= 0 || originalSize > typeCap) return null;
        final compressedSize = payloadLength - lenFieldBytes;
        if (compressedSize <= 0 || compressedSize > typeCap) return null;
        if (originalSize >
            compressedSize * PacketPayloadLimits.maxDeflateRatio(type)) {
          return null;
        }
        final compressed = r.take(compressedSize);
        final expanded = _inflateBounded(compressed, originalSize);
        if (expanded == null) return null;
        payload = expanded;
        wireCompressed = compressed;
      } else {
        if (payloadLength > typeCap) return null;
        payload = r.take(payloadLength);
      }

      final signature = hasSignature ? r.take(signatureSize) : null;
      if (strict && r.offset != raw.length) return null;

      return BitchatPacket(
        version: version,
        type: type,
        senderID: senderID,
        recipientID: recipientID,
        timestamp: timestamp,
        payload: payload,
        signature: signature,
        ttl: ttl,
        route: route,
        isRSR: isRSR,
        wireCompressed: wireCompressed,
      );
    } catch (_) {
      return null;
    }
  }
}

class _ByteWriter {
  _ByteWriter(int capacity) : _buf = Uint8List(capacity);
  Uint8List _buf;
  int _pos = 0;

  void _ensure(int extra) {
    if (_pos + extra <= _buf.length) return;
    var newLen = _buf.length * 2;
    while (newLen < _pos + extra) {
      newLen *= 2;
    }
    _buf = Uint8List(newLen)..setRange(0, _pos, _buf);
  }

  void u8(int v) {
    _ensure(1);
    _buf[_pos++] = v & 0xFF;
  }

  void u16(int v) {
    _ensure(2);
    _buf[_pos++] = (v >> 8) & 0xFF;
    _buf[_pos++] = v & 0xFF;
  }

  void u32(int v) {
    _ensure(4);
    _buf[_pos++] = (v >> 24) & 0xFF;
    _buf[_pos++] = (v >> 16) & 0xFF;
    _buf[_pos++] = (v >> 8) & 0xFF;
    _buf[_pos++] = v & 0xFF;
  }

  void u64(int v) {
    _ensure(8);
    // Write via BigInt so full-width millisecond timestamps stay safe.
    final b = BigInt.from(v);
    for (var i = 7; i >= 0; i--) {
      _buf[_pos++] = ((b >> (i * 8)) & BigInt.from(0xFF)).toInt();
    }
  }

  void bytes(Uint8List src) {
    _ensure(src.length);
    _buf.setRange(_pos, _pos + src.length, src);
    _pos += src.length;
  }

  /// Writes exactly [size] bytes from [src], zero-padding or truncating.
  void bytesFixed(Uint8List src, int size) {
    _ensure(size);
    final n = src.length < size ? src.length : size;
    _buf.setRange(_pos, _pos + n, src);
    for (var i = n; i < size; i++) {
      _buf[_pos + i] = 0;
    }
    _pos += size;
  }

  Uint8List toBytes() => Uint8List.sublistView(_buf, 0, _pos);
}

class _ByteReader {
  _ByteReader(this._buf);
  final Uint8List _buf;
  int offset = 0;

  int u8() => _buf[offset++];

  int u16() {
    final v = (_buf[offset] << 8) | _buf[offset + 1];
    offset += 2;
    return v;
  }

  int u32() {
    final v = (_buf[offset] << 24) |
        (_buf[offset + 1] << 16) |
        (_buf[offset + 2] << 8) |
        _buf[offset + 3];
    offset += 4;
    return v;
  }

  int u64() {
    var v = BigInt.zero;
    for (var i = 0; i < 8; i++) {
      v = (v << 8) | BigInt.from(_buf[offset + i]);
    }
    offset += 8;
    return v.toInt();
  }

  Uint8List take(int n) {
    final out = Uint8List.sublistView(_buf, offset, offset + n);
    offset += n;
    return Uint8List.fromList(out);
  }
}

int packetVersionForPayload(int length) => length > 0xFFFF ? 2 : 1;
