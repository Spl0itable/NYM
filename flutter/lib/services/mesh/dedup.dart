import 'dart:collection';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' show sha256;

import 'mesh_constants.dart';
import 'protocol/bitchat_packet.dart';

/// Bounded, expiring seen-set (bitchat: 1000 entries, 5 minutes) that stops the flood mesh from looping.
class SeenPackets {
  SeenPackets({
    this._capacity = MeshConstants.seenPacketCapacity,
    this._ttl = MeshConstants.seenPacketTtl,
  });

  final int _capacity;
  final Duration _ttl;

  // Insertion-ordered, so iteration runs oldest first; value is the insertion time.
  final LinkedHashMap<String, DateTime> _seen = LinkedHashMap();

  /// Content key over every field except the mutable TTL, so relayed copies dedupe against the original.
  static String keyFor(BitchatPacket packet) {
    final out = BytesBuilder(copy: false);
    void number(int v) =>
        out.add((ByteData(8)..setInt64(0, v)).buffer.asUint8List());
    void field(Uint8List? bytes) {
      number(bytes?.length ?? -1);
      if (bytes != null) out.add(bytes);
    }

    number(packet.version);
    number(packet.type);
    number(packet.timestamp);
    field(packet.senderID);
    field(packet.recipientID);
    number(packet.route?.length ?? -1);
    for (final hop in packet.route ?? const <Uint8List>[]) {
      field(hop);
    }
    field(packet.signature);
    field(packet.signature == null ? null : packet.wireCompressed);
    field(packet.payload);
    return sha256.convert(out.takeBytes()).toString();
  }

  /// Records [key]; returns true when it is new, false for a duplicate within the window.
  bool checkAndAdd(String key) {
    _evictExpired();
    final existing = _seen[key];
    if (existing != null && DateTime.now().difference(existing) < _ttl) {
      return false;
    }
    _seen.remove(key);
    _seen[key] = DateTime.now();
    while (_seen.length > _capacity) {
      _seen.remove(_seen.keys.first);
    }
    return true;
  }

  void _evictExpired() {
    final now = DateTime.now();
    final expired = <String>[];
    for (final entry in _seen.entries) {
      if (now.difference(entry.value) >= _ttl) {
        expired.add(entry.key);
      } else {
        break; // Insertion-ordered: the rest are newer.
      }
    }
    for (final k in expired) {
      _seen.remove(k);
    }
  }

  void clear() => _seen.clear();
}
