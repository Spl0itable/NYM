import 'dart:convert';
import 'dart:typed_data';

/// bitchat `IdentityAnnouncement` TLV; unknown types are preserved so re-encoding keeps bitchat extensions.
class IdentityAnnouncement {
  IdentityAnnouncement({
    required this.nickname,
    required this.noisePublicKey,
    required this.signingPublicKey,
    this.capabilities,
    this.nostrLink,
    this.directNeighbors,
    this.bridgeGeohash,
    this.nymCaps = 0,
    this.lan,
    this.unknownTlvs = const [],
  });

  final String nickname;
  final Uint8List noisePublicKey;
  final Uint8List signingPublicKey;
  final Uint8List? capabilities;

  /// Nymchat [NostrLink] `pubkey(32) ‖ sig(64)`; null for bitchat and remote-signer peers.
  final Uint8List? nostrLink;

  final List<Uint8List>? directNeighbors;
  final String? bridgeGeohash;
  final int nymCaps;
  final Uint8List? lan;
  final List<AnnouncementTlv> unknownTlvs;

  static const int _tlvNickname = 0x01;
  static const int _tlvNoisePublicKey = 0x02;
  static const int _tlvSigningPublicKey = 0x03;
  static const int _tlvDirectNeighbors = 0x04;
  static const int _tlvCapabilities = 0x05;
  static const int _tlvBridgeGeohash = 0x06;

  /// Nymchat extension TLV, above bitchat's 0x01–0x05 range.
  static const int _tlvNostrLink = 0x50;
  static const int _tlvNymCaps = 0x51;
  static const int _tlvLan = 0x52;

  /// Returns null when any value exceeds the 1-byte length field, as bitchat does.
  Uint8List? encode() {
    final nickBytes = utf8.encode(nickname);
    if (nickBytes.length > 255 ||
        noisePublicKey.length > 255 ||
        signingPublicKey.length > 255 ||
        unknownTlvs.any((t) => t.value.length > 255)) {
      return null;
    }
    final out = BytesBuilder();
    void tlv(int type, List<int> value) {
      out.addByte(type);
      out.addByte(value.length);
      out.add(value);
    }

    tlv(_tlvNickname, nickBytes);
    tlv(_tlvNoisePublicKey, noisePublicKey);
    tlv(_tlvSigningPublicKey, signingPublicKey);
    final neighbors = directNeighbors?.take(10).toList() ?? const <Uint8List>[];
    if (neighbors.isNotEmpty && neighbors.every((n) => n.length == 8)) {
      tlv(_tlvDirectNeighbors, [for (final n in neighbors) ...n]);
    }
    final caps = capabilities;
    if (caps != null && caps.length <= 255) {
      tlv(_tlvCapabilities, caps);
    }
    final bridge = bridgeGeohash == null ? null : utf8.encode(bridgeGeohash!);
    if (bridge != null && bridge.isNotEmpty && bridge.length <= 12) {
      tlv(_tlvBridgeGeohash, bridge);
    }
    final link = nostrLink;
    if (link != null && link.length <= 255) {
      tlv(_tlvNostrLink, link);
    }
    if (nymCaps != 0) tlv(_tlvNymCaps, [nymCaps & 0xFF]);
    final at = lan;
    if (at != null && at.length == 6) tlv(_tlvLan, at);
    for (final t in unknownTlvs) {
      tlv(t.type, t.value);
    }
    return out.toBytes();
  }

  static IdentityAnnouncement? decode(Uint8List data) {
    var offset = 0;
    String? nickname;
    Uint8List? noisePublicKey;
    Uint8List? signingPublicKey;
    Uint8List? capabilities;
    Uint8List? nostrLink;
    List<Uint8List>? neighbors;
    String? bridge;
    var nymCaps = 0;
    Uint8List? lan;
    final unknown = <AnnouncementTlv>[];

    while (offset + 2 <= data.length) {
      final type = data[offset];
      final length = data[offset + 1];
      offset += 2;
      if (offset + length > data.length) return null;
      final value = Uint8List.fromList(
          Uint8List.sublistView(data, offset, offset + length));
      offset += length;
      switch (type) {
        case _tlvNickname:
          nickname = utf8.decode(value, allowMalformed: true);
          break;
        case _tlvNoisePublicKey:
          noisePublicKey = value;
          break;
        case _tlvSigningPublicKey:
          signingPublicKey = value;
          break;
        case _tlvCapabilities:
          capabilities = value;
          break;
        case _tlvDirectNeighbors:
          if (value.isNotEmpty && value.length % 8 == 0) {
            neighbors = [
              for (var i = 0; i < value.length; i += 8)
                Uint8List.fromList(value.sublist(i, i + 8)),
            ];
          }
          break;
        case _tlvBridgeGeohash:
          if (value.length <= 12) {
            bridge = utf8.decode(value, allowMalformed: true);
          }
          break;
        case _tlvNostrLink:
          nostrLink = value;
          break;
        case _tlvNymCaps:
          nymCaps = value.isEmpty ? 0 : value[0];
          break;
        case _tlvLan:
          lan = value.length == 6 ? value : null;
          break;
        default:
          unknown.add(AnnouncementTlv(type, value));
      }
    }

    if (nickname == null ||
        noisePublicKey == null ||
        signingPublicKey == null) {
      return null;
    }
    return IdentityAnnouncement(
      nickname: nickname,
      noisePublicKey: noisePublicKey,
      signingPublicKey: signingPublicKey,
      capabilities: capabilities,
      nostrLink: nostrLink,
      directNeighbors: neighbors,
      bridgeGeohash: bridge,
      nymCaps: nymCaps,
      lan: lan,
      unknownTlvs: unknown,
    );
  }
}

class AnnouncementTlv {
  AnnouncementTlv(this.type, this.value);
  final int type;
  final Uint8List value;
}
