import 'dart:typed_data';

import 'mesh_constants.dart';
import 'protocol/bitchat_packet.dart';
import 'protocol/fragment_payload.dart';
import 'protocol/mesh_message_type.dart';
import 'protocol/packet_payload_limits.dart';

/// Splits and reassembles oversized packets, byte-compatible with bitchat's `FragmentManager`.
class PacketFragmenter {
  const PacketFragmenter._();

  /// Returns [packet] when it fits, else its fragments, or empty when it cannot be fragmented.
  static List<BitchatPacket> fragment(BitchatPacket packet,
      {int limit = MeshConstants.fragmentSizeThreshold, bool padded = false}) {
    final small = limit < MeshConstants.fragmentSizeThreshold;
    final fullData = packet.toBytes(padding: small && padded);
    if (packet.type == MeshMessageType.fragment) {
      return small && fullData != null && fullData.length > limit
          ? const []
          : [packet];
    }
    if (fullData == null) return const [];
    if (fullData.length <= limit) return [packet];

    final hasRoute = packet.route != null && packet.route!.isNotEmpty;
    final headerSize = hasRoute ? 15 : 13;
    final recipientSize = packet.recipientID != null ? 8 : 0;
    final routeSize = hasRoute ? (1 + packet.route!.length * 8) : 0;
    const fragmentHeaderSize = FragmentPayload.headerSize;
    const paddingBuffer = 16;
    final overhead = headerSize +
        8 +
        recipientSize +
        routeSize +
        fragmentHeaderSize +
        paddingBuffer;
    var maxDataSize = limit - overhead;
    if (maxDataSize > MeshConstants.maxFragmentSize) {
      maxDataSize = MeshConstants.maxFragmentSize;
    }
    if (maxDataSize <= 0) return const [];

    final fragmentID = FragmentPayload.generateFragmentID();
    final chunks = <Uint8List>[];
    for (var offset = 0; offset < fullData.length; offset += maxDataSize) {
      final end = (offset + maxDataSize < fullData.length)
          ? offset + maxDataSize
          : fullData.length;
      chunks.add(Uint8List.sublistView(fullData, offset, end));
    }
    // bitchat caps reassembly at 256 fragments per id.
    if (chunks.length > (small ? 1024 : 256)) return const [];

    final out = <BitchatPacket>[];
    for (var i = 0; i < chunks.length; i++) {
      final payload = FragmentPayload(
        fragmentID: fragmentID,
        index: i,
        total: chunks.length,
        originalType: packet.type,
        data: Uint8List.fromList(chunks[i]),
      ).encode();
      out.add(BitchatPacket(
        version: hasRoute ? 2 : 1,
        type: MeshMessageType.fragment,
        senderID: packet.senderID,
        recipientID: packet.recipientID,
        timestamp: packet.timestamp,
        payload: payload,
        ttl: packet.ttl,
        route: packet.route,
        isRSR: packet.isRSR,
      ));
    }
    return out;
  }
}

class FragmentReassembler {
  static const int maxTotal = 10000;
  static const int budgetBytes = 16 * 1024 * 1024;

  final Map<String, _Assembly> _assemblies = {};
  int _bytes = 0;

  int get assemblyCount => _assemblies.length;

  /// Returns the original packet bytes once the last missing fragment arrives, else null.
  Uint8List? accept(FragmentPayload fragment, {Uint8List? senderID}) {
    _evictExpired();
    if (fragment.total < 1 ||
        fragment.index < 0 ||
        fragment.index >= fragment.total ||
        fragment.total > maxTotal ||
        fragment.originalType == MeshMessageType.fragment) {
      return null;
    }
    final sender = senderID == null
        ? ''
        : senderID.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    final key = '$sender:${fragment.fragmentIdHex}';
    final assembly = _assemblies.putIfAbsent(
        key, () => _Assembly(fragment.total, fragment.originalType));
    if (assembly.total != fragment.total ||
        assembly.originalType != fragment.originalType) {
      return null;
    }
    if (assembly.chunks.containsKey(fragment.index)) return null;
    if (assembly.bytes + fragment.data.length >
        PacketPayloadLimits.maxFrameBytes(assembly.originalType)) {
      _drop(key);
      return null;
    }
    assembly.chunks[fragment.index] = fragment.data;
    assembly.bytes += fragment.data.length;
    _bytes += fragment.data.length;
    if (_bytes > budgetBytes) {
      for (final k in _assemblies.keys.toList()) {
        if (_bytes <= budgetBytes) break;
        if (k != key) _drop(k);
      }
      if (_bytes > budgetBytes) {
        _drop(key);
        return null;
      }
    }

    if (assembly.chunks.length != assembly.total) return null;
    final builder = BytesBuilder();
    for (var i = 0; i < assembly.total; i++) {
      final chunk = assembly.chunks[i];
      if (chunk == null) return null;
      builder.add(chunk);
    }
    _drop(key);
    return builder.toBytes();
  }

  void _drop(String key) {
    final a = _assemblies.remove(key);
    if (a != null) _bytes -= a.bytes;
  }

  void _evictExpired() {
    final now = DateTime.now();
    for (final e in _assemblies.entries.toList()) {
      if (now.difference(e.value.startedAt) > MeshConstants.fragmentTimeout) {
        _drop(e.key);
      }
    }
  }

  void clear() {
    _assemblies.clear();
    _bytes = 0;
  }
}

class _Assembly {
  _Assembly(this.total, this.originalType) : startedAt = DateTime.now();
  final int total;
  final int originalType;
  final DateTime startedAt;
  final Map<int, Uint8List> chunks = {};
  int bytes = 0;
}
