import 'dart:typed_data';

import '../../core/utils/nym_utils.dart';

/// A mesh peer; [isVerified] once its peerID is bound to the announced Noise static key.
class MeshPeer {
  MeshPeer({
    required this.peerID,
    String? nickname,
    this.noisePublicKey,
    this.signingPublicKey,
    this.rssi = 0,
    this.isDirectLink = false,
    this.isVerified = false,
    this.nostrPubkey,
    this.nostrLinkVerified = false,
    this.avatarUrl,
    this.bannerUrl,
    this.avatarFilePath,
    this.supportsPrivateMedia = false,
    DateTime? lastSeen,
  })  : _nickname = nickname == null ? null : nymWellFormed(nickname),
        lastSeen = lastSeen ?? DateTime.now();

  /// 16-hex mesh id: first 8 bytes of SHA-256(noise pubkey).
  final String peerID;

  String? _nickname;

  String? get nickname => _nickname == null
      ? null
      : meshNym(_nickname!, nostrLinkVerified ? nostrPubkey : null);

  set nickname(String? v) => _nickname = v;

  /// Curve25519 static key (Noise identity) from the announcement.
  Uint8List? noisePublicKey;

  /// Ed25519 signing key from the announcement.
  Uint8List? signingPublicKey;

  int rssi;

  /// True for a direct BLE link, false when reached via relay.
  bool isDirectLink;

  /// True once the announcement signature verified and the peerID matched the Noise key.
  bool isVerified;

  /// Linked Nostr pubkey (64-hex) from the peer's signed npub-link TLV.
  String? nostrPubkey;

  /// True when the schnorr signature binding [nostrPubkey] to this Noise key verified.
  bool nostrLinkVerified;

  bool linkedByRoute = false;

  /// Avatar URL from the linked Nostr profile, served from the image cache when offline.
  String? avatarUrl;
  String? bannerUrl;

  /// Local path of an avatar transferred over the mesh, used when no Nostr avatar is cached.
  String? avatarFilePath;

  /// True once an authenticated peer-state advertised the `privateMedia` bit.
  bool supportsPrivateMedia;

  Uint8List? authSigningPublicKey;
  List<Uint8List>? directNeighbors;
  String? bridgeGeohash;
  int nymCaps = 0;
  int hops = 0;

  bool get carriesEvents => (nymCaps & 0x01) != 0;
  bool get hasInternet => (nymCaps & 0x02) != 0;
  bool get isBox => (nymCaps & 0x08) != 0;
  bool get takesCalls => (nymCaps & 0x10) != 0;
  bool get takesVoice => (nymCaps & 0x20) != 0;

  DateTime lastSeen;

  /// Announced nickname, or a short peerID fallback.
  String get displayName =>
      (nickname != null && nickname!.isNotEmpty) ? nickname! : peerID;

  void touch() => lastSeen = DateTime.now();
}
