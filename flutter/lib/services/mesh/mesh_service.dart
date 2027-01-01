import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:uuid/uuid.dart';

import '../../core/crypto/bitchat_react.dart';
import '../../core/crypto/keys.dart' show randomBytes;
import '../../core/crypto/schnorr.dart' as nostr;
import '../../core/utils/nym_utils.dart';
import '../../features/messages/bitchat_verify.dart' show isBitchatVerifyContent;
import '../../models/nostr_event.dart';
import 'dedup.dart';
import 'fragmentation.dart';
import 'mesh_constants.dart';
import 'mesh_events.dart';
import 'mesh_peer.dart';
import 'noise/channel_encryption.dart';
import 'noise/noise_crypto.dart';
import 'noise/noise_identity.dart';
import 'noise/noise_session_manager.dart';
import 'noise/nostr_link.dart';
import 'protocol/authenticated_peer_state.dart';
import 'protocol/bitchat_file_packet.dart';
import 'protocol/bitchat_message.dart';
import 'protocol/bitchat_packet.dart';
import 'protocol/fragment_payload.dart';
import 'protocol/identity_announcement.dart';
import 'protocol/mesh_call_payload.dart';
import 'protocol/mesh_message_identity.dart';
import 'protocol/mesh_diagnostics_packets.dart';
import 'protocol/mesh_message_type.dart';
import 'protocol/nostr_carrier_packet.dart';
import 'protocol/nym_share_payload.dart';
import 'protocol/packet_payload_limits.dart';
import 'protocol/route_exchange.dart';
import 'courier/courier_envelope.dart';
import 'courier/local_prekeys.dart';
import 'courier/prekey_bundle.dart';
import 'courier/courier_store.dart';
import 'offline/mesh_cover.dart';
import 'offline/mesh_event_codec.dart';
import 'offline/mesh_notice.dart';
import 'offline/mesh_topology.dart';
import 'sync/gossip_sync.dart';
import 'sync/request_sync_packet.dart';
import 'protocol/mesh_profile.dart';
import 'protocol/noise_payload.dart';
import 'transport/mesh_transport.dart';
import 'transport/multi_transport.dart' show isFastMeshLink;

const int kMeshVoiceBlindTtl = 4;

/// Bluetooth mesh core: radio, Noise sessions, peers, dedup, relay and fragmentation, byte-compatible with bitchat.
class MeshService {
  MeshService({
    required this.identity,
    required this._transport,
    required this._nicknameProvider,
    this._nostrLinkProvider,
    this._profileProvider,
  });

  final NoiseIdentity identity;
  final MeshTransport _transport;
  final String Function() _nicknameProvider;

  /// Supplies our [NostrLink] to advertise, or null without a local Nostr key.
  final Uint8List? Function()? _nostrLinkProvider;

  /// Builds our [MeshProfile] for an inbound request; null when there is none to share.
  final Future<MeshProfile?> Function(MeshProfileRequest request)?
      _profileProvider;

  late final NoiseSessionManager _noise = NoiseSessionManager(identity);
  final MeshChannelEncryption _channelCrypto = MeshChannelEncryption();
  final SeenPackets _seen = SeenPackets();
  final FragmentReassembler _reassembler = FragmentReassembler();
  final _uuid = const Uuid();
  final _random = Random();

  final Map<String, MeshPeer> _peers = {};

  /// Plaintext owed to a peer, queued until the Noise session establishes.
  final Map<String, List<Uint8List>> _pendingPlaintext = {};

  bool Function(MeshPrivateMessage msg)? acksPrivateMessage;

  @visibleForTesting
  Future<void> dispatchNoisePayloadForTest(
          String senderPeerID, Uint8List plaintext) =>
      _dispatchNoisePayload(senderPeerID, plaintext);

  @visibleForTesting
  Future<void> flushPendingForTest(String peerID) => _flushPending(peerID);

  @visibleForTesting
  List<Uint8List> pendingPlaintextForTest(String peerID) =>
      List.of(_pendingPlaintext[peerID] ?? const <Uint8List>[]);

  @visibleForTesting
  NoiseSessionManager get noiseForTest => _noise;

  @visibleForTesting
  Future<void> syncTickForTest() => _gossipTick();

  @visibleForTesting
  void closeSyncWindowForTest() {
    _syncAskedAtMs = 0;
    _peers.keys.forEach(gossip.forgetAsked);
  }

  final Map<String, Uint8List> _signingPins = {};
  final Map<String, DateTime> _skewedPeers = {};
  DateTime? _skewLoggedAt;
  int _syncAskedAtMs = 0;

  /// Encrypted frames that beat our own handshake completion; drained on establish.
  final Map<String, List<Uint8List>> _pendingEncrypted = {};

  final _publicMessages = StreamController<MeshPublicMessage>.broadcast();
  final _privateMessages = StreamController<MeshPrivateMessage>.broadcast();
  final _receipts = StreamController<MeshReceipt>.broadcast();
  final _profiles = StreamController<MeshProfileReceived>.broadcast();
  final _files = StreamController<MeshFileReceived>.broadcast();
  final _typing = StreamController<MeshTypingEvent>.broadcast();
  final _reactions = StreamController<MeshReactionEvent>.broadcast();
  final _nymShares = StreamController<MeshNymShare>.broadcast();
  final _niTokens = StreamController<MeshNiToken>.broadcast();
  final _peersChanged = StreamController<List<MeshPeer>>.broadcast();
  final _routeLinks = StreamController<MeshRouteLink>.broadcast();
  final Set<String> _routeSent = {};

  /// Peers already asked for a profile, so announce beacons don't re-request.
  final Map<(String, int), DateTime> _profileSent = {};

  StreamSubscription<MeshInboundFrame>? _inboundSub;
  StreamSubscription<MeshLinkEvent>? _linkSub;
  Timer? _announceTimer;
  Timer? _cleanupTimer;
  Timer? _syncTimer;
  bool _running = false;

  /// Recent public history reconciled with neighbors; policy lives in [GossipSync].
  final GossipSync gossip = GossipSync(refuses: isBitchatVerifyMeshPacket);

  /// Mail carried for other peers; policy lives in [CourierStore].
  final CourierStore couriers = CourierStore();

  final NoticeStore notices = NoticeStore();
  final EventBag events = EventBag();
  final MeshTopology topology = MeshTopology();
  final LinkGate _eventGate = LinkGate();
  final Map<String, ({String peerID, int at})> _linkPeers = {};
  final Map<String, ({Set<String> heard, Timer timer})> _pendingRelays = {};
  final Map<String, ({int at, bool quiet})> _eventAsked = {};
  final Map<String, int> _eventAnswered = {};
  final Map<String, (BitchatPacket, String)> _eventWaiting = {};
  final Map<String, int> _routeTried = {};
  final Map<String, int> _routeRest = {};

  void Function(List<MeshNotice> notices)? onNotices;
  void Function(MeshNotice notice)? onNoticeArrived;
  void Function(NostrEvent event)? onNymEvent;
  Future<bool> Function(NostrEvent event)? verifyCarried;
  bool Function()? hasInternet;
  bool Function()? coverOn;
  bool Function()? boxOn;

  @visibleForTesting
  double Function()? coverRoll;
  final Map<String, int> _coverSeen = {};
  final Map<String, Timer> _heldTimers = {};
  Timer? _coverTimer;
  bool Function(MeshPeer peer)? refusesPeer;
  void Function(String store)? onStoreChanged;
  Uint8List? Function()? lanAddress;
  void Function(Uint8List address, String peerID)? onLanHint;

  static const int _linkPeerMs = 3 * 60 * 1000;

  static int _nowMs() => DateTime.now().millisecondsSinceEpoch;

  bool get _ghosted => isGhostMode?.call() ?? false;

  /// Ghost Mode state; a ghosted device never deposits courier mail.
  bool Function()? isGhostMode;

  /// Whether a conversation is mesh-pinned from a ghost identity; such mail never leaves the radio.
  bool Function(String recipientStaticKeyHex)? isGhostPinned;

  /// One-time prekeys, deleted after use so captured courier mail stays unreadable.
  final LocalPrekeys prekeys = LocalPrekeys();

  /// Peers' newest published bundles, fed by gossip.
  final Map<String, PrekeyBundle> _peerPrekeys = <String, PrekeyBundle>{};

  /// Called when the prekey batch changes, so the bridge persists it; null in tests.
  void Function(String encoded)? onPrekeysChanged;

  bool Function()? prekeysReady;

  Stream<MeshPingResult> get onPingResult => _pingResults.stream;
  final _pingResults = StreamController<MeshPingResult>.broadcast();

  /// Outstanding probes: nonce hex to (peerID, sent-at, origin TTL).
  final Map<String, (String, int, int)> _pendingPings = {};

  /// Carried Nostr events to publish or display, wired by the bridge; null when not a gateway.
  void Function(NostrCarrierPacket carrier, String fromPeerID)? onNostrCarrier;

  /// Called when the gossip store is worth persisting; null in tests.
  void Function(String archive)? onGossipArchiveChanged;

  /// Dirty flag so the tick, not every packet, encodes the archive.
  bool _gossipDirty = false;

  // Public API

  String get myPeerID => identity.peerID;

  /// Live peer record for [peerID], or null if unknown.
  MeshPeer? peerById(String peerID) => _peers[peerID];

  /// Peer's Noise static key hex from its announce or established session; the canonical mesh identity.
  String? noiseKeyHexForPeer(String peerID) {
    final fromPeer = _peers[peerID]?.noisePublicKey;
    if (fromPeer != null && fromPeer.length == 32) return _hex(fromPeer);
    final fromSession = _noise.remoteStaticKey(peerID);
    if (fromSession != null && fromSession.length == 32) {
      return _hex(fromSession);
    }
    return null;
  }

  bool get isRunning => _running;
  int get connectedLinkCount => _transport.connectedLinkCount;
  MeshTransportAvailability get availability => _transport.availability;

  Future<void> openSystemSettings() => _transport.openSystemSettings();

  List<MeshPeer> get peers {
    final direct = directPeers().toSet();
    for (final p in _peers.values) {
      p.isDirectLink = direct.contains(p.peerID);
      if (p.isDirectLink) p.hops = 1;
    }
    return _peers.values.toList(growable: false);
  }

  List<String> directPeers() {
    final cutoff = _nowMs() - _linkPeerMs;
    return {
      for (final v in _linkPeers.values)
        if (v.at >= cutoff) v.peerID
    }.toList();
  }

  String? linkFor(String peerID) {
    final cutoff = _nowMs() - _linkPeerMs;
    String? found;
    var at = 0;
    for (final e in _linkPeers.entries) {
      if (e.value.peerID != peerID || e.value.at < cutoff) continue;
      final fast = isFastMeshLink(e.key);
      final held = found != null && isFastMeshLink(found);
      if (held && !fast) continue;
      if ((fast && !held) || e.value.at > at) {
        found = e.key;
        at = e.value.at;
      }
    }
    return found;
  }

  List<MeshEdge> get meshEdges => topology.edges();

  List<MeshPeer> get eventCarriers =>
      [for (final p in _peers.values) if (p.carriesEvents) p];
  Stream<List<MeshPeer>> get peersStream => _peersChanged.stream;
  Stream<MeshPublicMessage> get onPublicMessage => _publicMessages.stream;
  Stream<MeshPrivateMessage> get onPrivateMessage => _privateMessages.stream;
  Stream<MeshReceipt> get onReceipt => _receipts.stream;
  Stream<MeshProfileReceived> get onProfile => _profiles.stream;
  Stream<MeshFileReceived> get onFile => _files.stream;
  Stream<MeshTypingEvent> get onTyping => _typing.stream;
  Stream<MeshReactionEvent> get onReaction => _reactions.stream;
  Stream<MeshNymShare> get onNymShare => _nymShares.stream;
  Stream<MeshNiToken> get onNiToken => _niTokens.stream;
  Stream<MeshRouteLink> get onRouteLink => _routeLinks.stream;

  bool routeExchangeSent(String peerID) => _routeSent.contains(peerID);

  Future<bool> sendRouteExchange(String peerID, String payload) async {
    if (!_running || (isGhostMode?.call() ?? false)) return false;
    if (!_routeSent.add(peerID)) return false;
    try {
      await _sendOrQueueEncrypted(
          peerID,
          NoisePayload(NoisePayloadType.nostrRouteExchange,
                  Uint8List.fromList(utf8.encode(payload)))
              .encode());
      return true;
    } catch (_) {
      _routeSent.remove(peerID);
      return false;
    }
  }

  RouteBinding? verifyRouteBinding(String peerID, String text) {
    final binding = RouteExchange.parse(text);
    if (binding == null) return null;
    final peer = _peers[peerID];
    final noiseKey = _noise.remoteStaticKey(peerID) ?? peer?.noisePublicKey;
    if (noiseKey == null || !_sameBytes(noiseKey, binding.noisePublicKey)) {
      return null;
    }
    final signing = peer?.signingPublicKey;
    if (signing == null || !_sameBytes(signing, binding.signingPublicKey)) {
      return null;
    }
    return binding;
  }

  bool linkPeer(String peerID, String pubkey) {
    final peer = _peers[peerID];
    if (peer == null || !RegExp(r'^[0-9a-f]{64}$').hasMatch(pubkey)) {
      return false;
    }
    peer.nostrPubkey = pubkey;
    peer.nostrLinkVerified = true;
    peer.linkedByRoute = true;
    _emitPeers();
    return true;
  }

  @visibleForTesting
  void clearRouteExchangeSentForTest() => _routeSent.clear();

  @visibleForTesting
  void forgetPeerForTest(String peerID) => _removePeer(peerID);

  @visibleForTesting
  Future<void> announceForTest() => _broadcastAnnounce();

  static bool _sameBytes(Uint8List a, Uint8List b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  Future<void> sendChannelReaction(
      String targetId, String emoji, bool remove) async {
    await _sendPacket(await _buildPacket(
      type: MeshMessageType.nymReaction,
      payload: _encodeReaction(targetId, emoji, remove),
    ));
  }

  /// Sends an encrypted reaction to 1:1 message [targetId], handshaking first if needed.
  Future<void> sendPrivateReaction(
      String peerID, String targetId, String emoji, bool remove) async {
    final plaintext = NoisePayload(
      NoisePayloadType.reaction,
      _encodeReaction(targetId, emoji, remove),
    ).encode();
    await _sendOrQueueEncrypted(peerID, plaintext);
  }

  Uint8List _encodeReaction(String targetId, String emoji, bool remove) {
    final out = BytesBuilder();
    out.addByte(remove ? 0x01 : 0);
    void lp(String s) {
      var b = Uint8List.fromList(utf8.encode(s));
      if (b.length > 255) b = b.sublist(0, 255);
      out.addByte(b.length);
      out.add(b);
    }

    lp(targetId);
    lp(emoji);
    lp(_nicknameProvider());
    return out.toBytes();
  }

  static _ReactionData? _decodeReaction(Uint8List data) {
    if (data.isEmpty) return null;
    var off = 0;
    final remove = (data[off++] & 0x01) != 0;
    String? read() {
      if (off >= data.length) return null;
      final len = data[off++];
      if (off + len > data.length) return null;
      final s = utf8.decode(data.sublist(off, off + len), allowMalformed: true);
      off += len;
      return s;
    }

    final targetId = read();
    final emoji = read();
    final nick = read() ?? '';
    if (targetId == null ||
        emoji == null ||
        targetId.isEmpty ||
        emoji.isEmpty) {
      return null;
    }
    return _ReactionData(targetId, emoji, remove, nick);
  }

  /// Sends an ephemeral typing indicator: [channel] for a channel (null = nearby), [toPeerID] for a DM.
  Future<void> sendTyping({
    String? channel,
    String? toPeerID,
    bool start = true,
  }) async {
    final out = BytesBuilder();
    out.addByte((start ? 0x01 : 0) | (channel != null ? 0x02 : 0));
    void lenPrefixed(String s) {
      var b = Uint8List.fromList(utf8.encode(s));
      if (b.length > 255) b = b.sublist(0, 255);
      out.addByte(b.length);
      out.add(b);
    }

    lenPrefixed(_nicknameProvider());
    if (channel != null) lenPrefixed(channel);
    await _sendPacket(await _buildPacket(
      type: MeshMessageType.nymTyping,
      payload: out.toBytes(),
      recipientID: toPeerID != null ? _peerIdBytes(toPeerID) : null,
    ));
  }

  void _handleTyping(BitchatPacket packet, String senderPeerID) {
    final data = packet.payload;
    if (data.isEmpty) return;
    var offset = 0;
    final flags = data[offset++];
    final isStart = (flags & 0x01) != 0;
    final hasChannel = (flags & 0x02) != 0;
    String readStr() {
      if (offset >= data.length) return '';
      final len = data[offset++];
      if (offset + len > data.length) {
        offset = data.length;
        return '';
      }
      final s =
          utf8.decode(data.sublist(offset, offset + len), allowMalformed: true);
      offset += len;
      return s;
    }

    final nickname = readStr();
    final channel = hasChannel ? readStr() : null;
    _typing.add(MeshTypingEvent(
      senderPeerID: senderPeerID,
      nickname: nickname,
      isStart: isStart,
      isDirect: !packet.isBroadcast,
      channel: channel,
    ));
  }

  /// Powers up the radio and joins the mesh; returns availability.
  Future<MeshTransportAvailability> start() async {
    if (_running) return _transport.availability;
    // Subscribe before powering up so no early frame or link event is missed.
    _running = true;
    debugLog?.call('service.start(): peerID=$myPeerID');
    _inboundSub = _transport.inbound.listen(_onFrame);
    _linkSub = _transport.links.listen(_onLink);
    final availability = await _transport.start();
    debugLog?.call('transport up → availability=${availability.name}');
    _scheduleAnnounce();
    _cleanupTimer = Timer.periodic(
        const Duration(seconds: 30), (_) => _cleanupStalePeers());
    // Gossip heartbeat; the per-peer schedule lives in [GossipSync].
    _syncTimer = Timer.periodic(
        const Duration(seconds: 5), (_) => unawaited(_gossipTick()));
    coverChanged();
    await _broadcastAnnounce();
    // Publish our prekeys; broadcast and gossiped so they reach senders while we're away.
    unawaited(publishPrekeyBundle());
    debugLog?.call('sent initial identity announce — awaiting peers');
    return availability;
  }

  Future<void> stop() async {
    if (!_running) return;
    _running = false;
    coverChanged();
    for (final t in _heldTimers.values) {
      t.cancel();
    }
    _heldTimers.clear();
    for (final t in _greeting.values) {
      t.cancel();
    }
    _greeting.clear();
    _soonTimer?.cancel();
    _soonTimer = null;
    _answered.clear();
    _announceRows.clear();
    for (final t in _callUnacked.values) {
      t.cancel();
    }
    _callUnacked.clear();
    _callResetAt.clear();
    _voiceWaiting.clear();
    events.held.clear();
    // Best-effort LEAVE so peers drop us promptly.
    await _sendPacket(await _buildPacket(
      type: MeshMessageType.leave,
      payload: Uint8List.fromList(identity.peerID.codeUnits),
      sign: true,
    ));
    _announceTimer?.cancel();
    _cleanupTimer?.cancel();
    _syncTimer?.cancel();
    await _inboundSub?.cancel();
    await _linkSub?.cancel();
    await _transport.stop();
    _noise.clear();
    _seen.clear();
    _reassembler.clear();
    _peers.clear();
    _pendingPlaintext.clear();
    _pendingEncrypted.clear();
    _profileSent.clear();
    _routeSent.clear();
    _clearPaths();
  }

  void _clearPaths() {
    _linkPeers.clear();
    for (final r in _pendingRelays.values) {
      r.timer.cancel();
    }
    _pendingRelays.clear();
    _eventAsked.clear();
    _eventWaiting.clear();
    _routeTried.clear();
    _routeRest.clear();
    topology.clear();
  }

  /// Broadcasts a public [content] message, optionally to a [channel]; returns its id.
  Future<String> sendPublicMessage(
    String content, {
    String? channel,
    List<String>? mentions,
    int? timestampMs,
  }) async {
    final sentAtMs = timestampMs ?? DateTime.now().millisecondsSinceEpoch;
    // Named channels are Nymchat-only (0x54 TLV), AES-sealed when we hold the channel key.
    if (channel != null) {
      final encrypted = _channelCrypto.hasKey(channel);
      final msg = BitchatMessage(
        id: _uuid.v4(),
        sender: _nicknameProvider(),
        content: encrypted ? '' : content,
        timestampMs: sentAtMs,
        senderPeerID: identity.peerID,
        channel: channel,
        mentions: mentions,
        isEncrypted: encrypted,
        encryptedContent:
            encrypted ? await _channelCrypto.encrypt(channel, content) : null,
      );
      final packet = await _buildPacket(
        type: MeshMessageType.nymChannelMessage,
        payload: msg.toBinaryPayload(),
        recipientID: kBroadcastRecipient,
        sign: true,
        timestampMs: sentAtMs,
      );
      await _sendPacket(packet);
      _rememberOwnPublic(packet);
      return msg.id;
    }

    // #mesh payload is raw UTF-8 as bitchat expects, not a TLV; the id is content-derived.
    final payload = Uint8List.fromList(utf8.encode(content));
    final packet = await _buildPacket(
      type: MeshMessageType.message,
      payload: payload,
      // 0xFF×8 recipient as bitchat-android; iOS sends null but accepts either.
      recipientID: kBroadcastRecipient,
      sign: true,
      timestampMs: sentAtMs,
    );
    await _sendPacket(packet);
    _rememberOwnPublic(packet);
    return MeshMessageIdentity.stableId(
      senderIdHex: identity.peerID,
      timestampMs: packet.timestamp,
      content: content,
    );
  }

  /// Joins an encrypted group [channel] with a shared [password] (bitchat password channels).
  Future<void> setChannelPassword(String channel, String password) =>
      _channelCrypto.setChannelPassword(channel, password);

  bool hasChannelKey(String channel) => _channelCrypto.hasKey(channel);

  void leaveChannel(String channel) => _channelCrypto.removeChannel(channel);

  bool takesLongText(String peerID) => (_peers[peerID]?.nymCaps ?? 0) != 0;

  /// Sends a private message, handshaking first if needed; chunks at 255 bytes and returns the first id.
  Future<String> sendPrivateMessage(String peerID, String content) async {
    final whole = takesLongText(peerID) &&
        utf8.encode(content).length <= PrivateMessagePacket.maxLongBytes;
    final chunks = whole ? [content] : _chunkContent(content);
    String? firstId;
    for (final chunk in chunks) {
      final messageId = _uuid.v4();
      firstId ??= messageId;
      final pm = PrivateMessagePacket(messageID: messageId, content: chunk);
      final encoded = pm.encode(long: whole);
      if (encoded == null) continue;
      final plaintext =
          NoisePayload(NoisePayloadType.privateMessage, encoded).encode();
      await _sendOrQueueEncrypted(peerID, plaintext);
    }
    return firstId ?? '';
  }

  bool fileFits(String fileName, String mimeType, Uint8List bytes,
      {String? peerID}) {
    final encoded = BitchatFilePacket(
            fileName: fileName, mimeType: mimeType, content: bytes)
        .encode();
    if (encoded == null) return false;
    final bodyLength = peerID == null ? encoded.length : encoded.length + 21;
    final probe = BitchatPacket(
      version: packetVersionForPayload(bodyLength),
      type: peerID == null
          ? MeshMessageType.fileTransfer
          : MeshMessageType.noiseEncrypted,
      senderID: Uint8List(8),
      recipientID: peerID == null ? kBroadcastRecipient : Uint8List(8),
      timestamp: DateTime.now().millisecondsSinceEpoch,
      payload: Uint8List(bodyLength),
      signature: peerID == null ? Uint8List(64) : null,
      ttl: MeshConstants.messageTtl,
    );
    return PacketFragmenter.fragment(probe).isNotEmpty;
  }

  /// Sends [bytes] to [peerID] as a Noise-sealed, fragmented DM attachment.
  Future<String?> sendFileToPeer(
    String peerID,
    String fileName,
    String mimeType,
    Uint8List bytes,
  ) async {
    if (!fileFits(fileName, mimeType, bytes, peerID: peerID)) return null;
    final file = BitchatFilePacket(
        fileName: fileName, mimeType: mimeType, content: bytes);
    final encoded = file.encode();
    if (encoded == null) return null;
    final plaintext =
        NoisePayload(NoisePayloadType.fileTransfer, encoded).encode();
    await _sendOrQueueEncrypted(peerID, plaintext);
    return privateMediaId(identity.peerID, peerID, fileName) ??
        'file-${DateTime.now().microsecondsSinceEpoch}';
  }

  /// Broadcasts [bytes] as a fragmented FILE_TRANSFER packet.
  Future<bool> sendFileBroadcast(
    String fileName,
    String mimeType,
    Uint8List bytes,
  ) async {
    final file = BitchatFilePacket(
        fileName: fileName, mimeType: mimeType, content: bytes);
    final encoded = file.encode();
    if (encoded == null) return false;
    final packet = await _buildPacket(
      type: MeshMessageType.fileTransfer,
      payload: encoded,
      // bitchat drops unsigned raw file transfers, so broadcasts must be signed.
      recipientID: kBroadcastRecipient,
      sign: true,
    );
    if (PacketFragmenter.fragment(packet).isEmpty) return false;
    await _sendPacket(packet);
    return true;
  }

  Future<bool> sendNymShare(String peerID, String link) async {
    final plaintext = nymSharePlaintext(link);
    if (plaintext == null) return false;
    await _sendOrQueueEncrypted(peerID, plaintext);
    return true;
  }

  void Function(String peerID, Map<String, dynamic> signal)? onCallSignal;

  void Function(String peerID, int tag, Uint8List datagram)? onVoice;

  bool Function()? voiceOn;

  final Map<String, int> _voiceBusy = {};
  final Map<String, int> _voiceWaiting = {};

  final Map<String, Timer> _callUnacked = {};
  final Map<String, int> _callResetAt = {};

  static const Duration callAckWait = Duration(milliseconds: 2500);
  static const int callTries = 4;

  Future<bool> sendCallSignal(
      String peerID, Map<String, dynamic> signal) async {
    if (!_running || _ghosted) return false;
    final given = signal['sid'];
    final sid = given is String && given.isNotEmpty
        ? given
        : _hex(randomBytes(8));
    final plaintext = encodeMeshCall({...signal, 'sid': sid});
    if (plaintext == null) return false;
    _awaitCallAck(peerID, sid, plaintext, 1);
    await _sendOrQueueEncrypted(peerID, plaintext);
    return true;
  }

  void _awaitCallAck(String peerID, String sid, Uint8List plaintext, int tries) {
    _callUnacked.remove(sid)?.cancel();
    if (tries >= callTries) return;
    _callUnacked[sid] = Timer(callAckWait, () async {
      _callUnacked.remove(sid);
      if (!_running || _ghosted) return;
      _awaitCallAck(peerID, sid, plaintext, tries + 1);
      final open = _noise.isEstablished(peerID);
      try {
        if (!open || tries == 2) await _restartSession(peerID);
        if (open) await _sendOrQueueEncrypted(peerID, plaintext);
      } catch (_) {}
    });
  }

  Future<void> _restartSession(String peerID) async {
    final now = _nowMs();
    if (now - (_callResetAt[peerID] ?? 0) < callAckWait.inMilliseconds) return;
    if (!_noise.canInitiate(peerID)) return;
    _callResetAt[peerID] = now;
    _noise.remove(peerID);
    await _startHandshake(peerID);
  }

  bool _callAcked(String id) {
    final timer = _callUnacked.remove(id);
    timer?.cancel();
    return timer != null;
  }

  int? hopsTo(String peerID) {
    final link = linkFor(peerID);
    if (link != null && _transportHas(link)) return 1;
    topology.update(identity.peerID, directPeers());
    final hops = topology.route(identity.peerID, peerID);
    return hops == null ? null : hops.length + 1;
  }

  bool sendVoice(String peerID, int tag, Uint8List datagram) {
    if (!_running || _ghosted || datagram.length > kMeshVoiceMaxDatagram) {
      return false;
    }
    if (!_noise.isEstablished(peerID)) {
      final since = _voiceWaiting[peerID] ??= _nowMs();
      final stuck = _nowMs() - since > callAckWait.inMilliseconds;
      if (stuck) _voiceWaiting.remove(peerID);
      unawaited((stuck ? _restartSession(peerID) : _startHandshake(peerID))
          .catchError((_) {}));
      return false;
    }
    _voiceWaiting.remove(peerID);
    final busy = _voiceBusy[peerID] ?? 0;
    if (busy >= (isRtpMedia(datagram) ? 4 : 40)) return false;
    _voiceBusy[peerID] = busy + 1;
    unawaited(() async {
      try {
        await _sendDirected(
          peerID: peerID,
          type: MeshMessageType.noiseEncrypted,
          payload: await _noise.encrypt(peerID, encodeMeshVoice(tag, datagram)),
          ttl: min(MeshConstants.messageTtl,
              (hopsTo(peerID) ?? kMeshVoiceBlindTtl - 2) + 2),
        );
      } catch (_) {
      } finally {
        final left = (_voiceBusy[peerID] ?? 1) - 1;
        left <= 0 ? _voiceBusy.remove(peerID) : _voiceBusy[peerID] = left;
      }
    }());
    return true;
  }

  Future<bool> sendNiToken(String peerID, Uint8List token,
      {bool replyRequested = false}) async {
    final plaintext = niTokenPlaintext(token, replyRequested: replyRequested);
    if (plaintext == null) return false;
    await _sendOrQueueEncrypted(peerID, plaintext);
    return true;
  }

  Future<void> sendReadReceipt(String peerID, String messageId) async {
    await _sendOrQueueEncrypted(
        peerID, NoisePayload.readReceipt(messageId).encode());
  }

  void dispose() {
    _publicMessages.close();
    _privateMessages.close();
    _receipts.close();
    _profiles.close();
    _files.close();
    _typing.close();
    _reactions.close();
    _nymShares.close();
    _niTokens.close();
    _pingResults.close();
    _peersChanged.close();
    _routeLinks.close();
  }

  // Inbound handling

  /// Receive-pipeline debug sink for the mesh diagnostics panel; null unless set.
  static void Function(String line)? debugLog;

  Future<void> _onFrame(MeshInboundFrame frame) async {
    final packet = BinaryProtocol.decode(frame.data);
    if (packet == null) {
      debugLog?.call('frame ${frame.data.length}B — DECODE FAILED');
      return;
    }
    await _processPacket(packet, frame.linkId, frame.rssi);
  }

  Future<bool> _processPacket(BitchatPacket packet, String linkId, int rssi,
      {bool reassembled = false}) async {
    final senderPeerID = _hex(packet.senderID);
    if (senderPeerID == identity.peerID) return false;
    if (!_freshEnough(packet)) {
      debugLog?.call('  ↳ dropped: timestamp outside the window');
      return true;
    }

    debugLog?.call('pkt type=0x${packet.type.toRadixString(16)} '
        'from=$senderPeerID '
        'rcpt=${packet.recipientID == null ? 'null' : (packet.isBroadcast ? 'bcast' : 'direct')} '
        '${packet.payload.length}B');

    final key = SeenPackets.keyFor(packet);
    final nearAnnounce = packet.type == MeshMessageType.announce &&
        !packet.isRSR &&
        packet.ttl >= MeshConstants.messageTtl;
    if (!_seen.checkAndAdd(key)) {
      _pendingRelays[key]?.heard.add(linkId);
      if (nearAnnounce) _announcedOn(key, senderPeerID, linkId);
      debugLog
          ?.call('  ↳ deduped (seen) type=0x${packet.type.toRadixString(16)}');
      return false;
    }

    final forUs = packet.recipientID == null ||
        packet.isBroadcast ||
        _hex(packet.recipientID!) == identity.peerID;
    final directedToUs = packet.recipientID != null &&
        !packet.isBroadcast &&
        _hex(packet.recipientID!) == identity.peerID;

    _routeTried.remove(senderPeerID);
    var withheld = false;
    var unverified = false;
    switch (packet.type) {
      case MeshMessageType.announce:
        _announceRows[key] = (ok: false, links: {});
        while (_announceRows.length > 64) {
          _announceRows.remove(_announceRows.keys.first);
        }
        unverified = !await _handleAnnounce(packet, senderPeerID, rssi, linkId);
        final row = _announceRows[key];
        if (!unverified && row != null) {
          _announceRows[key] = (ok: true, links: const {});
          for (final l in row.links) {
            _bindLink(senderPeerID, l);
          }
        }
        break;
      case MeshMessageType.boardPost:
        unverified = !await _handleNotice(packet);
        break;
      case MeshMessageType.nymEvent:
        unverified = !await _handleNymEvent(packet, senderPeerID, linkId);
        break;
      case MeshMessageType.nymEventSync:
        if (forUs) await _handleEventSync(packet, senderPeerID, linkId);
        break;
      case MeshMessageType.message:
        if (!packet.isBroadcast) break;
        withheld = _handlePublicMessage(packet, senderPeerID);
        unverified = !withheld && !await _verifiedFrom(packet, senderPeerID);
        break;
      case MeshMessageType.nymChannelMessage:
        if (!packet.isBroadcast) break;
        withheld = await _handleChannelMessage(packet, senderPeerID);
        unverified = !withheld && !await _verifiedFrom(packet, senderPeerID);
        break;
      case MeshMessageType.leave:
        if (await _verifiedFrom(packet, senderPeerID)) {
          final near = _linkPeers[linkId]?.peerID == senderPeerID;
          _removePeer(senderPeerID);
          if (near && packet.ttl >= MeshConstants.messageTtl) {
            unawaited(_control?.dropLink(linkId));
          }
        }
        break;
      case MeshMessageType.noiseHandshake:
        if (forUs) await _handleHandshake(senderPeerID, packet.payload);
        break;
      case MeshMessageType.noiseEncrypted:
        if (forUs) await _handleEncrypted(senderPeerID, packet.payload);
        break;
      case MeshMessageType.fragment:
        withheld = await _handleFragment(packet, linkId, rssi);
        break;
      case MeshMessageType.fileTransfer:
        if (directedToUs) {
          if (!packet.isRSR &&
              _signerOf(senderPeerID, proven: true) != null &&
              await _verifiedFrom(packet, senderPeerID)) {
            _handleFile(packet, senderPeerID, direct: true);
          }
        } else if (packet.isBroadcast) {
          _handleFile(packet, senderPeerID, direct: false);
          unverified = !await _verifiedFrom(packet, senderPeerID);
        }
        break;
      case MeshMessageType.crewBeacon:
        withheld = !_passesBeacon(packet, senderPeerID);
        break;
      case MeshMessageType.nymProfileRequest:
        if (forUs) unawaited(_handleProfileRequest(senderPeerID, packet.payload));
        break;
      case MeshMessageType.nymProfileResponse:
        if (forUs) await _handleProfileResponse(packet, senderPeerID);
        break;
      case MeshMessageType.nymTyping:
        if (forUs) _handleTyping(packet, senderPeerID);
        break;
      case MeshMessageType.nymReaction:
        _handleReactionBroadcast(packet, senderPeerID);
        break;
      case MeshMessageType.courierEnvelope:
        // Directed mail: deliver it if ours, else carry it.
        if (forUs) await _handleCourierEnvelope(packet, senderPeerID);
        break;
      case MeshMessageType.ping:
        if (forUs) await _handlePing(packet, senderPeerID);
        break;
      case MeshMessageType.pong:
        if (forUs) _handlePong(packet, senderPeerID);
        break;
      case MeshMessageType.prekeyBundle:
        _handlePrekeyBundle(packet, senderPeerID);
        break;
      case MeshMessageType.nostrCarrier:
        // The handler verifies carried events; a gateway never vouches.
        _handleNostrCarrier(packet, senderPeerID, directedToUs);
        break;
      case MeshMessageType.requestSync:
        // Sync requests are answered locally and never relayed (TTL 0).
        if (forUs || packet.isBroadcast) {
          await _handleRequestSync(packet, senderPeerID, linkId);
        }
        break;
      default:
        break;
    }

    // Store syncable public traffic for peers who missed it; directed packets are refused inside.
    if (!unverified &&
        packet.isBroadcast &&
        GossipSync.isSyncable(packet.type)) {
      gossip.onPublicPacketSeen(packet);
      // Persist on the tick; encoding per packet is too expensive.
      _gossipDirty = true;
    }

    if (reassembled &&
        !withheld &&
        !unverified &&
        !directedToUs &&
        !packet.isRSR &&
        packet.type != MeshMessageType.leave &&
        PacketPayloadLimits.isRelayableType(packet.type)) {
      _relayToNarrowLinks(packet, linkId);
    }

    // Never relay packets addressed solely to us or directed packets we consumed.
    if (!withheld &&
        !unverified &&
        !reassembled &&
        !directedToUs &&
        !packet.isRSR &&
        min(packet.ttl, MeshConstants.messageTtl) > 1 &&
        packet.type != MeshMessageType.leave &&
        PacketPayloadLimits.isRelayableType(packet.type)) {
      _scheduleRelay(packet, linkId, key);
    }
    return withheld || unverified;
  }

  bool _freshEnough(BitchatPacket packet) {
    final now = DateTime.now().millisecondsSinceEpoch;
    const skew = 120000;
    if (packet.isRSR) {
      return now - _syncAskedAtMs <= 30000 && packet.timestamp <= now + skew;
    }
    if ((now - packet.timestamp).abs() <= skew) return true;
    if (packet.type == MeshMessageType.announce) {
      _noteSkew(_hex(packet.senderID));
    }
    return false;
  }

  void _noteSkew(String peerID) {
    final now = DateTime.now();
    _skewedPeers[peerID] = now;
    _skewedPeers.removeWhere(
        (_, t) => now.difference(t) > const Duration(minutes: 10));
    final logged = _skewLoggedAt;
    if (_skewedPeers.length >= 3 &&
        (logged == null ||
            now.difference(logged) > const Duration(minutes: 10))) {
      _skewLoggedAt = now;
      debugLog?.call('clock skew: announces from ${_skewedPeers.length} '
          'peers are more than 120 s off this device\'s clock');
    }
  }

  Uint8List? _signerOf(String peerID, {bool proven = false}) {
    final peer = _peers[peerID];
    if (peer == null || !peer.isVerified) return null;
    return peer.authSigningPublicKey ?? (proven ? null : peer.signingPublicKey);
  }

  final Map<String, int> _beaconAt = {};

  bool _passesBeacon(BitchatPacket packet, String senderPeerID) {
    if (!packet.isBroadcast ||
        packet.ttl > 2 ||
        packet.payload.length != 157 ||
        packet.payload[0] != 1) {
      return false;
    }
    final now = _nowMs();
    _beaconAt.removeWhere((_, at) => now - at >= 60000);
    final last = _beaconAt[senderPeerID];
    if (last != null && now - last < 5000 || _beaconAt.length >= 120) {
      return false;
    }
    _beaconAt[senderPeerID] = now;
    return true;
  }

  Future<bool> _verifiedFrom(BitchatPacket packet, String senderPeerID) async {
    final key = _signerOf(senderPeerID);
    final sig = packet.signature;
    if (key == null || sig == null) return false;
    for (final pre in packet.signingPreimagesForVerification()) {
      if (await NoiseIdentity.verify(pre, sig, key)) return true;
    }
    return false;
  }

  void _pinSigningKey(String noiseHex, Uint8List key) {
    _signingPins.remove(noiseHex);
    _signingPins[noiseHex] = key;
    while (_signingPins.length > 2000) {
      _signingPins.remove(_signingPins.keys.first);
    }
  }

  Future<bool> _handleAnnounce(BitchatPacket packet, String senderPeerID,
      int rssi, String linkId) async {
    final announcement = IdentityAnnouncement.decode(packet.payload);
    final sig = packet.signature;
    if (announcement == null || sig == null) return false;
    if (packet.isRSR &&
        DateTime.now().millisecondsSinceEpoch - packet.timestamp > 900000) {
      return false;
    }
    if (!NoiseIdentity.matchesClaimedPeerID(
        senderPeerID, announcement.noisePublicKey)) {
      return false;
    }
    final noiseHex = _hex(announcement.noisePublicKey);
    final pin = _signingPins[noiseHex];
    if (pin != null && _hex(pin) != _hex(announcement.signingPublicKey)) {
      debugLog?.call('  ↳ announce from $senderPeerID with a different '
          'signing key refused');
      return false;
    }
    var verified = false;
    for (final pre in packet.signingPreimagesForVerification()) {
      if (await NoiseIdentity.verify(pre, sig, announcement.signingPublicKey)) {
        verified = true;
        break;
      }
    }
    if (!verified) return false;
    if (pin == null) _pinSigningKey(noiseHex, announcement.signingPublicKey);

    final isNew = !(_peers[senderPeerID]?.isVerified ?? false);
    final peer =
        _peers.putIfAbsent(senderPeerID, () => MeshPeer(peerID: senderPeerID));
    peer.nickname = announcement.nickname;
    peer.noisePublicKey = announcement.noisePublicKey;
    peer.signingPublicKey = announcement.signingPublicKey;
    peer.isVerified = true;
    peer.rssi = rssi;
    peer.directNeighbors = announcement.directNeighbors;
    final wasLinked = linkFor(senderPeerID) != null;
    final hadEvents = peer.carriesEvents && wasLinked;
    peer.nymCaps = announcement.nymCaps;
    if (!packet.isRSR) {
      const top = MeshConstants.messageTtl;
      final hops = top - min<int>(packet.ttl, top) + 1;
      peer.hops = hops < 1 ? 1 : hops;
      if (packet.ttl >= top) {
        _linkPeers[linkId] = (peerID: senderPeerID, at: _nowMs());
        _dropRepeats(senderPeerID, linkId);
      }
      topology.update(senderPeerID, [
        for (final n in announcement.directNeighbors ?? const <Uint8List>[])
          _hex(n)
      ]);
      topology.noteRoutable(senderPeerID, announcement.capabilities != null);
      final lan = announcement.lan;
      if (lan != null) onLanHint?.call(lan, senderPeerID);
    }
    peer.bridgeGeohash = announcement.bridgeGeohash;

    // Adopt a Nostr link only when its schnorr signature binds it to the announced Noise key.
    final link = announcement.nostrLink;
    if (link != null) {
      final linkedPubkey = NostrLink.verify(link, announcement.noisePublicKey);
      if (linkedPubkey != null) {
        peer.nostrPubkey = linkedPubkey;
        peer.nostrLinkVerified = true;
      }
    }

    peer.touch();
    _emitPeers();
    _scheduleAnnounceSooner();
    if (isNew) {
      _announceSoon();
    } else if (!packet.isRSR && packet.ttl >= MeshConstants.messageTtl) {
      _answerAnnounce(peer, linkId);
    }
    // Meeting a peer is when mail can move; unawaited so the announce path never stalls.
    unawaited(_courierEncounter(peer));
    if (_pendingPlaintext.containsKey(senderPeerID) ||
        _pendingEncrypted.containsKey(senderPeerID)) {
      unawaited(_startHandshake(senderPeerID));
    }
    _askOnLink(peer, wasLinked: wasLinked, hadEvents: hadEvents);
    return true;
  }

  void _askOnLink(MeshPeer peer,
      {required bool wasLinked, required bool hadEvents}) {
    final linked = linkFor(peer.peerID) != null;
    if (!wasLinked && linked) unawaited(_askHistory(peer.peerID));
    if (!hadEvents && linked && peer.carriesEvents && !_ghosted) {
      unawaited(_askEvents(peer.peerID));
    }
  }

  final Map<String, ({bool ok, Set<String> links})> _announceRows = {};

  void _announcedOn(String key, String peerID, String linkId) {
    final row = _announceRows[key];
    if (row == null) return;
    row.ok ? _bindLink(peerID, linkId) : row.links.add(linkId);
  }

  void _dropRepeats(String peerID, String linkId) {
    final others = [
      for (final e in _linkPeers.entries)
        if (e.key != linkId && e.value.peerID == peerID) e.key
    ];
    if (others.isNotEmpty) {
      unawaited(_control?.dropRepeats(linkId, others));
    }
  }

  void _bindLink(String peerID, String linkId) {
    final peer = _peers[peerID];
    if (peer == null) return;
    final wasLinked = linkFor(peerID) != null;
    _linkPeers[linkId] = (peerID: peerID, at: _nowMs());
    if (!wasLinked) {
      peer.hops = 1;
      _emitPeers();
    }
    _answerAnnounce(peer, linkId);
    _askOnLink(peer,
        wasLinked: wasLinked, hadEvents: peer.carriesEvents && wasLinked);
  }

  final Map<String, Timer> _greeting = {};
  final Map<String, ({int count, int at})> _answered = {};

  MeshLinkControl? get _control {
    final t = _transport;
    return t is MeshLinkControl ? t as MeshLinkControl : null;
  }

  bool _knowsUs(MeshPeer? peer) =>
      peer?.directNeighbors
          ?.any((n) => _sameBytes(n, identity.peerIdBytes)) ??
      false;

  void _greet(String linkId, [int step = 0]) {
    _greeting.remove(linkId)?.cancel();
    if (step >= MeshConstants.greetAfter.length) return;
    if (step == 0) {
      unawaited(_broadcastAnnounce(onlyLinkId: linkId));
      _greet(linkId, 1);
      return;
    }
    final gap =
        MeshConstants.greetAfter[step] - MeshConstants.greetAfter[step - 1];
    _greeting[linkId] = Timer(gap, () {
      _greeting.remove(linkId);
      if (!_running) return;
      if (_transport is MeshLinkTransport && !_transportHas(linkId)) return;
      final near = _linkPeers[linkId];
      if (near != null && _knowsUs(_peers[near.peerID])) return;
      unawaited(_broadcastAnnounce(onlyLinkId: linkId));
      _greet(linkId, step + 1);
    });
  }

  void _answerAnnounce(MeshPeer peer, String linkId) {
    if (_knowsUs(peer) || _greeting.containsKey(linkId)) return;
    final row = _answered[linkId];
    if (row != null &&
        (row.count >= MeshConstants.answersPerLink ||
            _nowMs() - row.at < MeshConstants.answerGap.inMilliseconds)) {
      return;
    }
    _answered[linkId] = (count: (row?.count ?? 0) + 1, at: _nowMs());
    _greeting[linkId] =
        Timer(Duration(milliseconds: 100 + _random.nextInt(300)), () {
      _greeting.remove(linkId);
      if (_running) unawaited(_broadcastAnnounce(onlyLinkId: linkId));
    });
  }

  void _relayToNarrowLinks(BitchatPacket packet, String linkId) {
    final control = _control;
    final t = _transport;
    final ttl = min(packet.ttl, MeshConstants.messageTtl) - 1;
    if (control == null || t is! MeshLinkTransport || ttl < 1) return;
    for (final l in (t as MeshLinkTransport).linkIds.toList()) {
      if (l == linkId || control.maxFrame(l) >= MeshLinkControl.fullFrame) {
        continue;
      }
      unawaited(_sendPacket(packet.copyWith(ttl: ttl), onlyLinkId: l));
    }
  }

  /// bitchat public message: raw UTF-8, nickname from the announce, content-derived id.
  bool _handlePublicMessage(BitchatPacket packet, String senderPeerID) {
    final content = utf8.decode(packet.payload, allowMalformed: true);
    if (content.isEmpty) return false;
    if (isBitchatVerifyContent(content)) return true;
    final peer = _peers[senderPeerID];
    final nickname = peer?.displayName ?? senderPeerID;
    _touchPeer(senderPeerID);
    final stableId = MeshMessageIdentity.stableId(
      senderIdHex: senderPeerID,
      timestampMs: packet.timestamp,
      content: content,
    );
    final rx = BitchatReact.parse(content);
    if (rx != null) {
      _reactions.add(MeshReactionEvent(
        senderPeerID: senderPeerID,
        targetId: rx.shortId,
        emoji: rx.emoji,
        isRemove: false,
        reactorNick: nickname,
        isDirect: false,
        toggle: true,
        packetId: stableId,
      ));
      return false;
    }
    _publicMessages.add(MeshPublicMessage(
      senderPeerID: senderPeerID,
      senderNickname: nickname,
      content: content,
      messageId: stableId,
      timestampMs: packet.timestamp,
      channel: null,
    ));
    return false;
  }

  /// Nymchat named-channel broadcast, possibly AES-sealed; routes to that channel, not #mesh.
  Future<bool> _handleChannelMessage(
      BitchatPacket packet, String senderPeerID) async {
    final tlv = BitchatMessage.fromBinaryPayload(packet.payload);
    if (tlv == null || tlv.channel == null) return false;
    String content;
    if (tlv.isEncrypted) {
      final enc = tlv.encryptedContent;
      if (enc == null || !_channelCrypto.hasKey(tlv.channel!)) return false;
      try {
        content = await _channelCrypto.decrypt(tlv.channel!, enc);
      } catch (_) {
        return false;
      }
    } else {
      content = tlv.content;
    }
    if (isBitchatVerifyContent(content)) return true;
    _touchPeer(senderPeerID, nickname: tlv.sender);
    final sender = _peers[senderPeerID];
    _publicMessages.add(MeshPublicMessage(
      senderPeerID: tlv.senderPeerID ?? senderPeerID,
      senderNickname: meshNym(tlv.sender,
          sender != null && sender.nostrLinkVerified ? sender.nostrPubkey : null),
      content: content,
      messageId: tlv.id,
      timestampMs: tlv.timestampMs,
      channel: tlv.channel,
      mentions: tlv.mentions ?? const [],
      isRelay: tlv.isRelay,
    ));
    return false;
  }

  Future<void> _handleHandshake(String senderPeerID, Uint8List payload) async {
    try {
      if (payload.length == 32 && _noise.incomingLimited(senderPeerID)) return;
      final prevSession = _noise.session(senderPeerID);
      if (!_noise.isEstablished(senderPeerID)) {
        _peerStateSentTo.remove(senderPeerID);
      }
      final response = await _noise.handleHandshake(senderPeerID, payload);
      if (_noise.session(senderPeerID) != prevSession) {
        _peerStateSentTo.remove(senderPeerID);
      }
      if (response != null) {
        await _sendDirected(
          peerID: senderPeerID,
          type: MeshMessageType.noiseHandshake,
          payload: response,
        );
      }
      if (_noise.isEstablished(senderPeerID)) {
        // Send peer state before queued media so bitchat accepts our encrypted attachments.
        await _sendAuthenticatedPeerState(senderPeerID);
        await _flushPending(senderPeerID);
        await _drainPendingEncrypted(senderPeerID);
      }
    } catch (_) {
      // Handshake failed or peerID binding rejected; drop silently.
    }
  }

  /// Peers sent this session's peer-state proof; cleared when a new handshake begins.
  final Set<String> _peerStateSentTo = {};

  /// Sends the Noise 0x21 capability proof once per session so bitchat accepts our private media.
  Future<void> _sendAuthenticatedPeerState(String peerID) async {
    if (!_peerStateSentTo.add(peerID)) return;
    final encoded = AuthenticatedPeerStatePacket(
      capabilities: _capabilities,
      signingPublicKey: identity.signingPublic,
    ).encode();
    if (encoded == null) return;
    await _sendOrQueueEncrypted(
        peerID,
        NoisePayload(NoisePayloadType.authenticatedPeerState, encoded)
            .encode());
  }

  Future<void> _handleEncrypted(String senderPeerID, Uint8List payload) async {
    if (!_noise.isEstablished(senderPeerID)) {
      // Session still handshaking: queue the frame for establish.
      final held = (_pendingEncrypted.remove(senderPeerID) ?? [])..add(payload);
      if (held.length > 64) held.removeAt(0);
      _pendingEncrypted[senderPeerID] = held;
      while (_pendingEncrypted.length > 32) {
        _pendingEncrypted.remove(_pendingEncrypted.keys.first);
      }
      if (_signerOf(senderPeerID) != null) await _startHandshake(senderPeerID);
      return;
    }
    Uint8List plaintext;
    try {
      plaintext = await _noise.decrypt(senderPeerID, payload);
    } catch (_) {
      if (_signerOf(senderPeerID) != null &&
          _noise.needsRenewal(senderPeerID)) {
        await _renewHandshake(senderPeerID);
      }
      return;
    }
    await _dispatchNoisePayload(senderPeerID, plaintext);
  }

  /// Handles a decrypted payload, shared by live sessions and opened courier envelopes.
  Future<void> _dispatchNoisePayload(String senderPeerID, Uint8List plaintext,
      {bool viaCourier = false}) async {
    if (MeshCover.matches(plaintext)) {
      if (!viaCourier) {
        await _handleCover(senderPeerID, MeshCover.decode(plaintext));
      }
      return;
    }
    final noisePayload = NoisePayload.decode(plaintext);
    if (noisePayload == null) return;

    switch (noisePayload.type) {
      case NoisePayloadType.privateMessage:
        final pm = PrivateMessagePacket.decode(noisePayload.data);
        if (pm == null || isPrivateMediaId(pm.messageID)) return;
        _touchPeer(senderPeerID);
        final msg = MeshPrivateMessage(
          senderPeerID: senderPeerID,
          messageId: pm.messageID,
          content: pm.content,
          timestampMs: DateTime.now().millisecondsSinceEpoch,
        );
        _privateMessages.add(msg);
        await _ackPrivate(msg);
        break;
      case NoisePayloadType.delivered:
        if (_callAcked(noisePayload.receiptMessageId())) return;
        _receipts.add(MeshReceipt(
          fromPeerID: senderPeerID,
          messageId: noisePayload.receiptMessageId(),
          isRead: false,
        ));
        break;
      case NoisePayloadType.readReceipt:
        _receipts.add(MeshReceipt(
          fromPeerID: senderPeerID,
          messageId: noisePayload.receiptMessageId(),
          isRead: true,
        ));
        break;
      case NoisePayloadType.fileTransfer:
        final file = BitchatFilePacket.decode(noisePayload.data);
        if (file != null) {
          _touchPeer(senderPeerID);
          final mediaId = viaCourier
              ? null
              : privateMediaId(senderPeerID, identity.peerID, file.fileName);
          if (mediaId != null) {
            final again = _mediaSeen.contains(mediaId);
            final acked = await _ackPrivate(MeshPrivateMessage(
              senderPeerID: senderPeerID,
              messageId: mediaId,
              content: '',
              timestampMs: DateTime.now().millisecondsSinceEpoch,
            ));
            if (again) return;
            if (acked) _mediaSeen.add(mediaId);
            while (_mediaSeen.length > 256) {
              _mediaSeen.remove(_mediaSeen.first);
            }
          }
          _files.add(MeshFileReceived(
            fromPeerID: senderPeerID,
            fileName: file.fileName,
            mimeType: file.mimeType,
            bytes: file.content,
          ));
        }
        break;
      case NoisePayloadType.authenticatedPeerState:
        if (viaCourier) return;
        final state = AuthenticatedPeerStatePacket.decode(noisePayload.data);
        if (state != null) {
          final remote = _noise.remoteStaticKey(senderPeerID);
          if (remote != null) {
            _pinSigningKey(_hex(remote), state.signingPublicKey);
          }
          final peer = _peers[senderPeerID];
          if (peer != null) {
            peer.supportsPrivateMedia = state.supportsPrivateMedia;
            peer.authSigningPublicKey = state.signingPublicKey;
          }
          // Echo our proof once so the session is authenticated both ways.
          await _sendAuthenticatedPeerState(senderPeerID);
        }
        break;
      case NoisePayloadType.reaction:
        final r = _decodeReaction(noisePayload.data);
        if (r != null) {
          _touchPeer(senderPeerID);
          _reactions.add(MeshReactionEvent(
            senderPeerID: senderPeerID,
            targetId: r.targetId,
            emoji: r.emoji,
            isRemove: r.isRemove,
            reactorNick: r.reactorNick,
            isDirect: true,
          ));
        }
        break;
      case NoisePayloadType.nostrRouteExchange:
        if (viaCourier) return;
        final binding = verifyRouteBinding(
            senderPeerID, utf8.decode(noisePayload.data, allowMalformed: true));
        if (binding != null && !_routeLinks.isClosed) {
          _routeLinks.add(
              MeshRouteLink(peerID: senderPeerID, pubkey: binding.pubkey));
        }
        break;
      case NoisePayloadType.nymShare:
        if (viaCourier) return;
        final link = decodeNymShare(noisePayload.data);
        if (link != null) {
          _nymShares.add(MeshNymShare(senderPeerID: senderPeerID, link: link));
        }
        break;
      case NoisePayloadType.nymCall:
        if (viaCourier) return;
        final signal = decodeMeshCall(noisePayload.data);
        if (signal == null) return;
        final sid = signal['sid'];
        if (sid is String && sid.isNotEmpty && sid.length <= 64) {
          unawaited(_sendOrQueueEncrypted(
                  senderPeerID, NoisePayload.delivered(sid).encode())
              .catchError((_) {}));
        }
        onCallSignal?.call(senderPeerID, signal);
        break;
      case NoisePayloadType.nymVoice:
        if (viaCourier) return;
        final v = decodeMeshVoice(noisePayload.data);
        if (v != null) onVoice?.call(senderPeerID, v.tag, v.datagram);
        break;
      case NoisePayloadType.nymNiToken:
        if (viaCourier) return;
        final t = decodeNiToken(noisePayload.data);
        if (t != null) {
          _niTokens.add(MeshNiToken(
            senderPeerID: senderPeerID,
            token: t.token,
            replyRequested: t.replyRequested,
          ));
        }
        break;
      default:
        break;
    }
  }

  final Set<String> _mediaSeen = {};

  Future<bool> _ackPrivate(MeshPrivateMessage msg) async {
    try {
      if (acksPrivateMessage?.call(msg) == false) return false;
    } catch (_) {}
    await _sendOrQueueEncrypted(
        msg.senderPeerID, NoisePayload.delivered(msg.messageId).encode());
    return true;
  }

  void _handleReactionBroadcast(BitchatPacket packet, String senderPeerID) {
    final r = _decodeReaction(packet.payload);
    if (r == null) return;
    _reactions.add(MeshReactionEvent(
      senderPeerID: senderPeerID,
      targetId: r.targetId,
      emoji: r.emoji,
      isRemove: r.isRemove,
      reactorNick: r.reactorNick.isNotEmpty
          ? r.reactorNick
          : (_peers[senderPeerID]?.nickname ?? ''),
      isDirect: false,
    ));
  }

  void _handleFile(BitchatPacket packet, String senderPeerID,
      {required bool direct}) {
    final file = BitchatFilePacket.decode(packet.payload);
    if (file == null) return;
    final peer = _peers[senderPeerID];
    _files.add(MeshFileReceived(
      fromPeerID: senderPeerID,
      fileName: file.fileName,
      mimeType: file.mimeType,
      bytes: file.content,
      isDirect: direct,
      senderNickname: peer?.nickname ?? '',
    ));
  }

  Future<bool> _handleFragment(
      BitchatPacket packet, String linkId, int rssi) async {
    final fragment = FragmentPayload.decode(packet.payload);
    if (fragment == null ||
        fragment.originalType == MeshMessageType.fragment) {
      return true;
    }
    final reassembled =
        _reassembler.accept(fragment, senderID: packet.senderID);
    if (reassembled == null) return false;
    var inner = BinaryProtocol.decode(reassembled);
    if (inner == null || inner.type != fragment.originalType) return true;
    if (inner.isRSR && !packet.isRSR) return true;
    if (packet.isRSR) inner = inner.copyWith(isRSR: true);
    if (packet.ttl < inner.ttl) inner = inner.copyWith(ttl: packet.ttl);
    return await _processPacket(inner, linkId, rssi, reassembled: true) ||
        isBitchatVerifyMeshPacket(inner);
  }

  Future<void> requestProfile(String peerID,
      {bool avatar = true, bool banner = false, Uint8List? have}) async {
    if (!_running) return;
    await _sendDirected(
      peerID: peerID,
      type: MeshMessageType.nymProfileRequest,
      payload: MeshProfileRequest(
              wantAvatar: avatar, wantBanner: banner, have: have)
          .encode(),
    );
  }

  Future<void> _handleProfileRequest(
      String senderPeerID, Uint8List payload) async {
    final provider = _profileProvider;
    final peer = _peers[senderPeerID];
    final recipient = _peerIdBytes(senderPeerID);
    if (provider == null ||
        recipient == null ||
        peer == null ||
        !peer.isVerified ||
        (refusesPeer?.call(peer) ?? false)) {
      return;
    }
    final request = MeshProfileRequest.decode(payload);
    final now = DateTime.now();
    _profileSent.removeWhere((_, at) => now.difference(at).inSeconds >= 60);
    final slot = (senderPeerID, request.flags);
    final last = _profileSent[slot];
    if (_profileSent.length >= 30 ||
        (last != null && now.difference(last).inSeconds < 20)) {
      return;
    }
    _profileSent[slot] = now;
    final profile = await provider(request);
    if (profile == null || !_running) return;
    await _sendPacket(await _buildPacket(
      type: MeshMessageType.nymProfileResponse,
      payload: profile.encode(),
      recipientID: recipient,
      sign: true,
    ));
  }

  Future<void> _handleProfileResponse(
      BitchatPacket packet, String senderPeerID) async {
    final profile = MeshProfile.decode(packet.payload);
    if (profile == null || !await _verifiedFrom(packet, senderPeerID)) return;
    final peer = _peers[senderPeerID];
    if (peer != null) {
      if (profile.nickname.isNotEmpty) peer.nickname = profile.nickname;
      // A profile response is not a signed link, so its nostrPubkey is never adopted.
      peer.touch();
      _emitPeers();
    }
    _profiles.add(MeshProfileReceived(peerID: senderPeerID, profile: profile));
  }

  void _onLink(MeshLinkEvent event) {
    // Announce on a new link so the peer learns us immediately.
    if (event.change == MeshLinkChange.connected) {
      _answered.remove(event.linkId);
      _greet(event.linkId);
      _scheduleAnnounceSooner();
      return;
    }
    _greeting.remove(event.linkId)?.cancel();
    _answered.remove(event.linkId);
    final gone = _linkPeers.remove(event.linkId);
    if (gone != null && linkFor(gone.peerID) == null) {
      gossip.forgetPeer(gone.peerID);
      _eventAsked.remove(gone.peerID);
    }
    _emitPeers();
  }

  // Outbound helpers

  Future<void> _sendOrQueueEncrypted(String peerID, Uint8List plaintext) async {
    if (_noise.isEstablished(peerID)) {
      final ciphertext =
          await _noise.encrypt(peerID, _coverWrap(peerID, plaintext));
      await _sendDirected(
        peerID: peerID,
        type: MeshMessageType.noiseEncrypted,
        payload: ciphertext,
      );
      return;
    }
    _pendingPlaintext.putIfAbsent(peerID, () => []).add(plaintext);
    await _startHandshake(peerID);
  }

  Future<void> _startHandshake(String peerID) async {
    if (_noise.isEstablished(peerID) || _noise.isHandshaking(peerID)) return;
    if (!_noise.canInitiate(peerID)) return;
    // New session: the peer-state proof must be re-sent once it establishes.
    _peerStateSentTo.remove(peerID);
    final msg1 = await _noise.initiateHandshake(peerID);
    await _sendDirected(
      peerID: peerID,
      type: MeshMessageType.noiseHandshake,
      payload: msg1,
    );
  }

  Future<void> _renewHandshake(String peerID) async {
    final msg1 = await _noise.renewHandshake(peerID);
    if (msg1 == null) return;
    await _sendDirected(
      peerID: peerID,
      type: MeshMessageType.noiseHandshake,
      payload: msg1,
    );
  }

  Future<void> _drainPendingEncrypted(String peerID) async {
    final queued = _pendingEncrypted.remove(peerID);
    if (queued == null) return;
    for (final payload in queued) {
      await _handleEncrypted(peerID, payload);
    }
  }

  Future<void> _flushPending(String peerID) async {
    final queued = _pendingPlaintext.remove(peerID);
    if (queued == null) return;
    for (final plaintext in queued) {
      try {
        final ciphertext = await _noise.encrypt(peerID, plaintext);
        await _sendDirected(
          peerID: peerID,
          type: MeshMessageType.noiseEncrypted,
          payload: ciphertext,
        );
      } catch (_) {}
    }
  }

  /// Announce capabilities: bit 8 `privateMedia`, little-endian [0x00, 0x01], as bitchat `PeerCapabilities`.
  static final Uint8List _capabilities = Uint8List.fromList([0x00, 0x01]);

  /// Jittered, load-adaptive announce gap against rhythm fingerprinting; stays under the stale timeout.
  Timer? _soonTimer;

  void _announceSoon() {
    _soonTimer ??= Timer(Duration(milliseconds: 150 + _random.nextInt(500)), () {
      _soonTimer = null;
      if (!_running) return;
      unawaited(_broadcastAnnounce());
      _scheduleAnnounce();
    });
  }

  void _scheduleAnnounceSooner() {
    if (_announceGap != _announceBase) _scheduleAnnounce();
  }

  Duration? _announceGap;

  Duration get _announceBase => _peers.isNotEmpty
      ? MeshConstants.announceInterval
      : _transport.connectedLinkCount > 0
          ? MeshConstants.announceIntervalUnknown
          : MeshConstants.announceIntervalIdle;

  void _scheduleAnnounce() {
    _announceTimer?.cancel();
    if (!_running) return;
    final base = _announceBase;
    _announceGap = base;
    final spreadMs = MeshConstants.announceJitter.inMilliseconds;
    final jitterMs = _random.nextInt(spreadMs * 2 + 1) - spreadMs;
    var next = base + Duration(milliseconds: jitterMs);
    if (next < const Duration(seconds: 5)) next = const Duration(seconds: 5);
    _announceTimer = Timer(next, () {
      _broadcastAnnounce();
      _scheduleAnnounce();
    });
  }

  /// Broadcasts our announce; nickname, keys and nostrLink go out in clear, so only Ghost Mode cloaks them together.
  Future<void> _broadcastAnnounce({String? onlyLinkId}) async {
    if (!_running) return;
    final ghost = _ghosted;
    final direct = directPeers();
    topology.update(identity.peerID, direct);
    final announcement = IdentityAnnouncement(
      nickname: _nicknameProvider(),
      noisePublicKey: identity.staticPublic,
      signingPublicKey: identity.signingPublic,
      capabilities: _capabilities,
      nostrLink: _nostrLinkProvider?.call(),
      directNeighbors: ghost
          ? null
          : [for (final id in direct.take(10)) ?_peerIdBytes(id)],
      nymCaps: ghost
          ? 0
          : MeshCaps.events |
              MeshCaps.cover |
              MeshCaps.calls |
              ((voiceOn?.call() ?? false) ? MeshCaps.voice : 0) |
              ((boxOn?.call() ?? false) ? MeshCaps.box : 0) |
              ((hasInternet?.call() ?? false) ? MeshCaps.internet : 0),
      lan: ghost ? null : lanAddress?.call(),
    );
    final payload = announcement.encode();
    if (payload == null) return;
    final packet = await _buildPacket(
      type: MeshMessageType.announce,
      payload: payload,
      sign: true,
    );
    await _sendPacket(packet, onlyLinkId: onlyLinkId);
  }

  // Diagnostics: ping / pong

  /// Probes [peerID] for presence and hop count; the unguessable nonce binds the reply.
  Future<bool> ping(String peerID, {int ttl = MeshConstants.messageTtl}) async {
    final recipient = _peerIdBytes(peerID);
    if (recipient == null) return false;
    final nonce = Uint8List.fromList(List<int>.generate(
        MeshPingPayload.nonceLength, (_) => _random.nextInt(256)));
    final payload = MeshPingPayload.create(nonce: nonce, originTtl: ttl);
    if (payload == null) return false;
    _pendingPings[_hex(nonce)] =
        (peerID, DateTime.now().millisecondsSinceEpoch, ttl);
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.ping,
        payload: payload.encode(),
        recipientID: recipient,
        ttl: ttl,
      ));
      return true;
    } catch (_) {
      _pendingPings.remove(_hex(nonce));
      return false;
    }
  }

  /// Echoes the nonce with our launch TTL so the far end can measure the return path.
  Future<void> _handlePing(BitchatPacket packet, String senderPeerID) async {
    final probe = MeshPingPayload.decode(packet.payload);
    if (probe == null) return;
    final recipient = _peerIdBytes(senderPeerID);
    if (recipient == null) return;
    const ttl = MeshConstants.messageTtl;
    final reply = MeshPingPayload.create(nonce: probe.nonce, originTtl: ttl);
    if (reply == null) return;
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.pong,
        payload: reply.encode(),
        recipientID: recipient,
        ttl: ttl,
      ));
    } catch (_) {}
  }

  /// Completes a probe; unknown nonces are dropped.
  void _handlePong(BitchatPacket packet, String senderPeerID) {
    final reply = MeshPingPayload.decode(packet.payload);
    if (reply == null) return;
    final pending = _pendingPings.remove(_hex(reply.nonce));
    if (pending == null) return;
    final (peerID, sentAt, _) = pending;
    if (peerID != senderPeerID) return;
    final rtt = DateTime.now().millisecondsSinceEpoch - sentAt;
    final hops = MeshPingPayload.hopCount(
      originTtl: reply.originTtl,
      receivedTtl: packet.ttl,
    );
    debugLog?.call('pong from $senderPeerID rtt=${rtt}ms hops=${hops ?? '?'}');
    if (!_pingResults.isClosed) {
      _pingResults.add(MeshPingResult(
          peerID: senderPeerID, roundTripMs: rtt, hops: hops));
    }
  }

  // Gateway mode

  /// Asks [gatewayPeerID] to publish our signed event; the gateway cannot alter it.
  Future<bool> carryToGateway({
    required String gatewayPeerID,
    required String geohash,
    required Map<String, dynamic> event,
  }) async {
    final recipient = _peerIdBytes(gatewayPeerID);
    if (recipient == null) return false;
    final carrier = NostrCarrierPacket.fromEvent(
      direction: NostrCarrierDirection.toGateway,
      geohash: geohash,
      event: event,
    );
    if (carrier == null) return false;
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.nostrCarrier,
        payload: carrier.encode(),
        recipientID: recipient,
        ttl: MeshConstants.messageTtl,
      ));
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Rebroadcasts a relay event so mesh-only peers can read a geohash channel.
  Future<bool> broadcastFromGateway({
    required String geohash,
    required Map<String, dynamic> event,
  }) async {
    final carrier = NostrCarrierPacket.fromEvent(
      direction: NostrCarrierDirection.fromGateway,
      geohash: geohash,
      event: event,
    );
    if (carrier == null) return false;
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.nostrCarrier,
        payload: carrier.encode(),
        recipientID: kBroadcastRecipient,
        ttl: MeshConstants.messageTtl,
      ));
      return true;
    } catch (_) {
      return false;
    }
  }

  void _handleNostrCarrier(
      BitchatPacket packet, String senderPeerID, bool directedToUs) {
    final carrier = NostrCarrierPacket.decode(packet.payload);
    if (carrier == null) return;
    final outbound = carrier.direction == NostrCarrierDirection.toGateway ||
        carrier.direction == NostrCarrierDirection.toBridge;
    if (outbound ? !directedToUs : !packet.isBroadcast) return;
    debugLog?.call('nostr carrier ${carrier.direction.name} '
        'geo=${carrier.geohash} from $senderPeerID');
    // The bridge verifies the signature before publishing or displaying.
    onNostrCarrier?.call(carrier, senderPeerID);
  }

  // Prekey bundles

  /// Signs and broadcasts our prekey batch, gossiped so it reaches senders while we're away.
  Future<bool> publishPrekeyBundle() async {
    // Never while ghosted: courier mail to or from a ghost is refused anyway.
    if (isGhostMode?.call() ?? false) return false;
    if (!(prekeysReady?.call() ?? true)) return false;
    if (await prekeys.replenish()) {
      onPrekeysChanged?.call(prekeys.encode());
    }
    final available = prekeys.available;
    if (available.isEmpty) return false;
    final bundle = PrekeyBundle(
      noiseStaticPublicKey: identity.staticPublic,
      prekeys: [
        for (final k in available) Prekey(id: k.id, publicKey: k.publicKey),
      ],
      generatedAtMs: DateTime.now().millisecondsSinceEpoch,
      signature: Uint8List(PrekeyBundle.signatureLength),
    );
    final signed = PrekeyBundle(
      noiseStaticPublicKey: bundle.noiseStaticPublicKey,
      prekeys: bundle.prekeys,
      generatedAtMs: bundle.generatedAtMs,
      signature: await identity.sign(bundle.signableBytes()),
    );
    final bytes = signed.encode();
    if (bytes == null) return false;
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.prekeyBundle,
        payload: bytes,
        recipientID: kBroadcastRecipient,
        ttl: MeshConstants.messageTtl,
      ));
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Files a peer's bundle only after verifying it against their announce-bound signing key.
  void _handlePrekeyBundle(BitchatPacket packet, String senderPeerID) {
    final bundle = PrekeyBundle.decode(packet.payload);
    if (bundle == null) return;
    final ownerHex = _hex(bundle.noiseStaticPublicKey);
    // The signing key comes from the owner's verified announce, never the packet.
    final ownerPeerID = _peerIdForNoiseKey(bundle.noiseStaticPublicKey);
    final owner = _peers[ownerPeerID];
    final signingKey = owner?.signingPublicKey;
    if (owner == null || signingKey == null || !owner.isVerified) {
      debugLog?.call('prekey bundle from unknown/unverified owner — dropped');
      return;
    }
    final existing = _peerPrekeys[ownerHex];
    // Refuse older bundles so replays can't resurrect deleted keys.
    if (existing != null && existing.generatedAtMs >= bundle.generatedAtMs) {
      return;
    }
    unawaited(() async {
      final ok = await NoiseIdentity.verify(
        bundle.signableBytes(),
        bundle.signature,
        signingKey,
      );
      if (!ok) {
        debugLog?.call('prekey bundle signature FAILED — dropped');
        return;
      }
      _peerPrekeys[ownerHex] = bundle;
      debugLog?.call('prekey bundle from $ownerPeerID: '
          '${bundle.prekeys.length} key(s)');
    }());
  }

  // Couriers

  /// Session-less Noise payload for a private message; null when it exceeds one packet.
  static Uint8List? privateMessagePayload({
    required String messageId,
    required String content,
  }) {
    final body =
        PrivateMessagePacket(messageID: messageId, content: content).encode();
    if (body == null) return null;
    return NoisePayload(NoisePayloadType.privateMessage, body).encode();
  }

  /// Seals and hands copies to nearby couriers; returns how many took it, 0 when refused (not an error).
  Future<int> depositWithCouriers({
    required String recipientStaticKeyHex,
    required Uint8List payload,
    int copies = 4,
  }) async {
    final ghosted = isGhostMode?.call() ?? false;
    final pinned = isGhostPinned?.call(recipientStaticKeyHex) ?? false;
    final key = _fromHex(recipientStaticKeyHex);
    if (!CourierStore.mayDeposit(
      isGhostPinned: pinned,
      isGhostMode: ghosted,
      hasRecipientStaticKey: key != null && key.length == 32,
    )) {
      debugLog?.call('courier deposit refused (ghost/no key)');
      return 0;
    }
    final recipientPeerID = _peerIdForNoiseKey(key!);
    final now = DateTime.now().millisecondsSinceEpoch;
    // Prefer a one-time prekey over the static key when the recipient published one.
    final bundle = _peerPrekeys[recipientStaticKeyHex.toLowerCase()];
    final prekey = bundle == null ? null : prekeys.chooseFrom(bundle.prekeys);
    Uint8List sealed;
    try {
      sealed = await CourierSeal.seal(
        payload: payload,
        recipientStaticKey: prekey?.publicKey ?? key,
        senderStaticPrivate: identity.staticPrivate,
        senderStaticPublic: identity.staticPublic,
        prologue:
            prekey == null ? null : courierPrekeyPrologue(prekey.id),
      );
    } catch (e) {
      debugLog?.call('courier seal failed: $e');
      return 0;
    }
    final envelope = CourierEnvelope(
      // The tag always derives from the identity key so the recipient recognizes their mail.
      recipientTag: await CourierEnvelope.recipientTagFor(
        noiseStaticKey: key,
        epochDay: CourierEnvelope.epochDayFor(now),
      ),
      expiryMs: now + CourierEnvelope.maxLifetimeMs,
      ciphertext: sealed,
      copies: copies,
      prekeyId: prekey?.id,
    );
    final bytes = envelope.encode();
    if (bytes == null) return 0;

    var handed = 0;
    for (final peer in _peers.values) {
      if (handed >= couriers.maxCouriersPerDeposit) break;
      if (refusesPeer?.call(peer) ?? false) continue;
      if (!CourierStore.mayCourier(
        isVerified: peer.isVerified,
        isSelf: peer.peerID == identity.peerID,
        isRecipient: peer.peerID == recipientPeerID,
      )) {
        continue;
      }
      final recipient = _peerIdBytes(peer.peerID);
      if (recipient == null) continue;
      try {
        await _sendPacket(await _buildPacket(
          type: MeshMessageType.courierEnvelope,
          payload: bytes,
          recipientID: recipient,
          ttl: 0,
        ));
        handed++;
      } catch (_) {
        // A courier that refuses is not a failure; try the next.
      }
    }
    debugLog?.call('courier deposit: $handed carrier(s)');
    return handed;
  }

  /// Opens and delivers an envelope if ours, else carries it.
  Future<void> _handleCourierEnvelope(
      BitchatPacket packet, String senderPeerID) async {
    final envelope = CourierEnvelope.decode(packet.payload);
    if (envelope == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (envelope.isExpiredAt(now)) return;

    // Only the recipient can open it, so opening is the test.
    final pkId = envelope.prekeyId;
    final pkPriv = pkId == null ? null : prekeys.privateKeyFor(pkId);
    final pkPub = pkId == null ? null : prekeys.publicKeyFor(pkId);
    try {
      if (pkId != null && (pkPriv == null || pkPub == null)) {
        throw StateError('not our prekey');
      }
      final (plaintext, senderStatic) = await CourierSeal.open(
        ciphertext: envelope.ciphertext,
        localStaticPrivate: pkPriv ?? identity.staticPrivate,
        localStaticPublic: pkPub ?? identity.staticPublic,
        prologue: pkId == null ? null : courierPrekeyPrologue(pkId),
      );
      if (pkId != null && prekeys.markConsumed(pkId)) {
        // First open: republish the shrunken batch; the private half survives a grace window.
        onPrekeysChanged?.call(prekeys.encode());
        unawaited(publishPrekeyBundle());
      }
      // The `ss` DH authenticates the sender's static key, so this is the real author.
      final originPeerID = _peerIdForNoiseKey(senderStatic);
      debugLog?.call('courier envelope OPENED from $originPeerID '
          '(carried by $senderPeerID)');
      await _dispatchNoisePayload(originPeerID, plaintext, viaCourier: true);
      return;
    } catch (_) {
      // Not ours: carry it.
    }

    final key = _courierKey(envelope.ciphertext);
    if (couriers.accept(envelope, key)) {
      debugLog?.call('carrying courier envelope for someone (copies='
          '${envelope.copies})');
      couriers.markHandedTo(key, senderPeerID);
      onStoreChanged?.call('courier');
    }
  }

  /// Delivers mail carried for [peer] and sprays a share of anything still spreading.
  Future<void> _courierEncounter(MeshPeer peer) async {
    if (couriers.length == 0) return;
    final staticKey = peer.noisePublicKey;
    final recipient = _peerIdBytes(peer.peerID);
    if (recipient == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;

    // Delivery: mail addressed to this peer, matched on the rotating tag.
    if (staticKey != null && staticKey.length == 32) {
      final tags = await CourierEnvelope.candidateTagsFor(
        noiseStaticKey: staticKey,
        nowMs: now,
      );
      for (final entry in couriers.forTags(tags)) {
        final bytes = entry.value.envelope.encode();
        if (bytes == null) continue;
        try {
          await _sendPacket(await _buildPacket(
            type: MeshMessageType.courierEnvelope,
            payload: bytes,
            recipientID: recipient,
            ttl: 0,
          ));
          // Delivered: stop carrying it; the sender's retries cover a failed open.
          couriers.drop(entry.key);
          onStoreChanged?.call('courier');
          debugLog?.call('courier delivered to ${peer.peerID}');
        } catch (_) {}
      }
    }

    // Spray only to verified peers.
    if (!CourierStore.mayCourier(
      isVerified: peer.isVerified,
      isSelf: peer.peerID == identity.peerID,
      isRecipient: false,
    ) ||
        (refusesPeer?.call(peer) ?? false)) {
      return;
    }
    for (final entry in couriers.sprayableTo(peer.peerID)) {
      final copies = entry.value.envelope.copies;
      final share = CourierStore.sprayShare(copies);
      if (share <= 0) continue;
      final bytes = entry.value.envelope.withCopies(share).encode();
      if (bytes == null) continue;
      try {
        await _sendPacket(await _buildPacket(
          type: MeshMessageType.courierEnvelope,
          payload: bytes,
          recipientID: recipient,
          ttl: 0,
        ));
        couriers.setCopies(entry.key, CourierStore.keepShare(copies));
        couriers.markHandedTo(entry.key, peer.peerID);
        onStoreChanged?.call('courier');
      } catch (_) {}
    }
  }

  /// PeerID of a Noise static key: first 16 hex chars of its SHA-256.
  static String _peerIdForNoiseKey(Uint8List staticPublicKey) =>
      _hex(NoiseCrypto.sha256(staticPublicKey)).substring(0, 16);

  /// Stable key so the same mail from two couriers is carried once.
  String _courierKey(Uint8List ciphertext) =>
      _hex(NoiseCrypto.sha256(ciphertext)).substring(0, 32);

  static Uint8List? _fromHex(String hex) {
    if (hex.length.isOdd || hex.isEmpty) return null;
    final out = Uint8List(hex.length ~/ 2);
    for (var i = 0; i < out.length; i++) {
      final b = int.tryParse(hex.substring(i * 2, i * 2 + 2), radix: 16);
      if (b == null) return null;
      out[i] = b;
    }
    return out;
  }

  // Gossip sync

  void restoreGossipArchive(String? raw) {
    if (gossip.decodeArchive(raw)) _gossipDirty = true;
  }

  /// Files our own public sends, which the inbound path drops as self-echoes.
  void _rememberOwnPublic(BitchatPacket packet) {
    if (!packet.isBroadcast || !GossipSync.isSyncable(packet.type)) return;
    gossip.onPublicPacketSeen(packet);
    _gossipDirty = true;
  }

  /// Asks each peer on its own schedule to reconcile; directed with TTL 0, never relayed.
  Future<void> _gossipTick() async {
    if (!_running) return;
    if (gossip.prune()) _gossipDirty = true;
    // Carried mail expires too.
    if (couriers.prune()) onStoreChanged?.call('courier');
    await _offlineTick();
    // Delete consumed prekeys past their grace window; this is where forward secrecy happens.
    if (prekeys.prune()) onPrekeysChanged?.call(prekeys.encode());
    if (_gossipDirty) {
      _gossipDirty = false;
      _persistGossipArchive();
    }
    final peerIds = _peers.keys.toList(growable: false);
    if (peerIds.isEmpty) return;
    for (final peerID in peerIds) {
      if (gossip.shouldAsk(peerID)) await _askHistory(peerID);
    }
  }

  Future<void> _askHistory(String peerID) async {
    gossip.markAsked(peerID);
    final recipient = _peerIdBytes(peerID);
    if (recipient == null) return;
    _syncAskedAtMs = DateTime.now().millisecondsSinceEpoch;
    try {
      await _sendPacket(await _buildPacket(
        type: MeshMessageType.requestSync,
        payload: gossip.buildRequest(),
        recipientID: recipient,
        ttl: 0,
      ));
    } catch (_) {
      // Best-effort: a failed sync round costs history, never the session.
    }
  }

  /// Answers a sync request directed with TTL 0 so replies never re-flood.
  Future<void> _handleRequestSync(
      BitchatPacket packet, String senderPeerID, String linkId) async {
    if (!gossip.shouldAnswer(senderPeerID)) {
      debugLog?.call('  ↳ sync from $senderPeerID rate-limited');
      return;
    }
    final request = RequestSyncPacket.decode(packet.payload);
    if (request == null) {
      debugLog?.call('  ↳ sync from $senderPeerID — undecodable');
      return;
    }
    gossip.markAnswered(senderPeerID);
    final missing = gossip.packetsMissingFrom(request);
    if (missing.isEmpty) return;
    debugLog?.call('  ↳ sync to $senderPeerID: ${missing.length} packet(s)');
    for (final pkt in missing) {
      try {
        await _sendPacket(pkt.copyWith(ttl: 0, isRSR: true),
            onlyLinkId: linkId);
      } catch (_) {
        // One packet failing must not abandon the round.
      }
      await Future<void>.delayed(MeshConstants.interFragmentDelay);
    }
  }

  /// Sends to [peerID], or nothing when it is invalid; never falls back to an unaddressed packet.
  Future<void> _sendDirected({
    required String peerID,
    required int type,
    required Uint8List payload,
    int? ttl,
  }) async {
    final recipient = _peerIdBytes(peerID);
    if (recipient == null) {
      debugLog?.call('refusing to send type $type to malformed peerID');
      return;
    }
    await _sendPacket(await _buildPacket(
      type: type,
      payload: payload,
      recipientID: recipient,
      ttl: ttl,
    ));
  }

  /// The 8 raw bytes of a 16-hex peerID, or null.
  static Uint8List? _peerIdBytes(String peerID) {
    if (peerID.length != 16) return null;
    final out = Uint8List(8);
    for (var i = 0; i < 8; i++) {
      final byte = int.tryParse(peerID.substring(i * 2, i * 2 + 2), radix: 16);
      if (byte == null) return null;
      out[i] = byte;
    }
    return out;
  }

  void _persistGossipArchive() {
    final hook = onGossipArchiveChanged;
    if (hook == null) return;
    try {
      hook(gossip.encodeArchive());
    } catch (_) {}
  }

  Future<BitchatPacket> _buildPacket({
    required int type,
    required Uint8List payload,
    Uint8List? recipientID,
    Uint8List? senderID,
    bool sign = false,
    int? ttl,
    int? timestampMs,
  }) async {
    final packet = BitchatPacket(
      version: packetVersionForPayload(payload.length),
      type: type,
      senderID: senderID ?? identity.peerIdBytes,
      recipientID: recipientID,
      timestamp: timestampMs ?? DateTime.now().millisecondsSinceEpoch,
      payload: payload,
      ttl: ttl ?? MeshConstants.messageTtl,
    );
    if (sign) {
      final signable = packet.toBytesForSigning();
      if (signable != null) {
        packet.signature = await identity.sign(signable);
      }
    }
    return packet;
  }

  /// Serializes, fragments and broadcasts; paces fragments so iOS's bounded send queue doesn't drop them.
  Future<void> _sendPacket(BitchatPacket packet,
      {String? exceptLinkId, String? onlyLinkId}) async {
    if (exceptLinkId == null && onlyLinkId == null) {
      final path = _directedPath(packet);
      if (path != null) {
        onlyLinkId = path.$1;
        final route = path.$2;
        if (route != null) packet = packet.copyWith(version: 2, route: route);
      }
    }
    if (onlyLinkId != null && isFastMeshLink(onlyLinkId)) {
      final whole = packet.toBytes(padding: false);
      if (whole != null && whole.length <= 240 * 1024) {
        await _broadcast(whole, onlyLinkId: onlyLinkId);
        return;
      }
    }
    final control = _control;
    if (control != null) {
      final t = _transport;
      final bySize = <int, List<String>>{};
      for (final l in onlyLinkId != null
          ? [onlyLinkId]
          : t is MeshLinkTransport
              ? (t as MeshLinkTransport).linkIds.toList()
              : const <String>[]) {
        if (l == exceptLinkId) continue;
        (bySize[control.maxFrame(l)] ??= []).add(l);
      }
      if (bySize.keys.any((n) => n < MeshLinkControl.fullFrame)) {
        await Future.wait([
          for (final e in bySize.entries) _sendSized(packet, e.key, e.value)
        ]);
        return;
      }
    }
    final fragments = PacketFragmenter.fragment(packet);
    final paced = fragments.length > 1;
    for (var i = 0; i < fragments.length; i++) {
      final bytes =
          fragments[i].toBytes(padding: _padsType(fragments[i].type));
      if (bytes != null) {
        await _broadcast(bytes,
            exceptLinkId: exceptLinkId, onlyLinkId: onlyLinkId);
      }
      if (paced && i != fragments.length - 1) {
        await Future<void>.delayed(MeshConstants.interFragmentDelay);
      }
    }
  }

  Future<void> _sendSized(
      BitchatPacket packet, int limit, List<String> links) async {
    final fragments = PacketFragmenter.fragment(packet,
        limit: limit, padded: _padsType(packet.type));
    for (var i = 0; i < fragments.length; i++) {
      final bytes =
          fragments[i].toBytes(padding: _padsType(fragments[i].type));
      if (bytes != null) {
        await Future.wait(
            [for (final l in links) _broadcast(bytes, onlyLinkId: l)]);
      }
      if (i != fragments.length - 1) {
        await Future<void>.delayed(MeshConstants.interFragmentDelay);
      }
    }
  }

  static bool _padsType(int type) =>
      type == MeshMessageType.noiseHandshake ||
      type == MeshMessageType.noiseEncrypted;

  Future<void> _broadcast(Uint8List? bytes,
      {String? exceptLinkId, String? onlyLinkId}) async {
    if (bytes == null) return;
    final t = _transport;
    if (t is MeshLinkTransport) {
      final linked = t as MeshLinkTransport;
      if (onlyLinkId != null) return linked.sendTo(onlyLinkId, bytes);
      if (exceptLinkId != null) {
        return linked.broadcastExcept(bytes, exceptLinkId);
      }
    }
    await t.broadcast(bytes);
  }

  (String, List<Uint8List>?)? _directedPath(BitchatPacket packet) {
    final to = packet.recipientID;
    if (to == null ||
        packet.isBroadcast ||
        !_sameBytes(packet.senderID, identity.peerIdBytes)) {
      return null;
    }
    final peerID = _hex(to);
    final link = linkFor(peerID);
    if (link != null && _transportHas(link)) return (link, null);
    if (packet.type != MeshMessageType.noiseEncrypted || packet.ttl <= 1) {
      return null;
    }
    final now = _nowMs();
    final tried = _routeTried[peerID];
    if (tried != null && now - tried > 10000) {
      _routeTried.remove(peerID);
      _routeRest[peerID] = now;
    }
    if (now - (_routeRest[peerID] ?? 0) < 60000) return null;
    topology.update(identity.peerID, directPeers());
    final hops =
        topology.route(identity.peerID, peerID, relays: packet.ttl - 1);
    final first = hops == null ? null : linkFor(hops.first);
    if (first == null || !_transportHas(first)) return null;
    _routeTried.putIfAbsent(peerID, () => now);
    return (first, [for (final h in hops!) ?_peerIdBytes(h)]);
  }

  bool _transportHas(String linkId) {
    final t = _transport;
    return t is MeshLinkTransport &&
        (t as MeshLinkTransport).linkIds.contains(linkId);
  }

  String? _nextHopLink(BitchatPacket packet) {
    final hops = packet.route;
    if (hops == null || packet.version < 2 || packet.isBroadcast) return null;
    final route = [for (final h in hops) _hex(h)];
    final at = route.indexOf(identity.peerID);
    if (at < 0 || route.lastIndexOf(identity.peerID) != at) return null;
    return linkFor(
        at + 1 < route.length ? route[at + 1] : _hex(packet.recipientID!));
  }

  void _scheduleRelay(BitchatPacket packet, String linkId, String key) {
    final plan = relayPlan(
      ttl: packet.ttl,
      degree: _transport.connectedLinkCount,
      handshake: packet.type == MeshMessageType.noiseHandshake,
      directed: !packet.isBroadcast,
      fragment: packet.type == MeshMessageType.fragment ||
          packet.type == MeshMessageType.voiceFrame,
      priority: packet.type == MeshMessageType.announce ||
          packet.type == MeshMessageType.boardPost,
      rand: _random.nextDouble,
    );
    if (plan == null) return;
    final relayed = packet.copyWith(ttl: plan.ttl, isRSR: false);
    final next = _nextHopLink(packet);
    final heard = {linkId};
    final routed = next != null && next != linkId && _transportHas(next);
    final timer = Timer(Duration(milliseconds: routed ? 0 : plan.delayMs), () {
      _pendingRelays.remove(key);
      if (!_running) return;
      if (next != null && next != linkId && _transportHas(next)) {
        unawaited(_sendPacket(relayed, onlyLinkId: next));
        return;
      }
      final t = _transport;
      if (heard.length <= 1 || t is! MeshLinkTransport) {
        unawaited(_sendPacket(relayed, exceptLinkId: linkId));
        return;
      }
      for (final l in (t as MeshLinkTransport).linkIds) {
        if (!heard.contains(l)) {
          unawaited(_sendPacket(relayed, onlyLinkId: l));
        }
      }
    });
    _pendingRelays[key] = (heard: heard, timer: timer);
  }

  // Offline store: notices, carried events and mail packs

  Future<void> _offlineTick() async {
    topology.prune();
    if (notices.prune()) _noticesChanged();
    if (events.prune()) onStoreChanged?.call('events');
    if (_ghosted) return;
    for (final peer in peers) {
      if (!peer.isDirectLink || !peer.carriesEvents) continue;
      final row = _eventAsked[peer.peerID];
      if (row != null &&
          _nowMs() - row.at < (row.quiet ? 75000 : 20000)) {
        continue;
      }
      await _askEvents(peer.peerID);
    }
  }

  Future<void> _askEvents(String peerID) async {
    final recipient = _peerIdBytes(peerID);
    if (recipient == null) return;
    _eventAsked[peerID] =
        (at: _nowMs(), quiet: _eventAsked.containsKey(peerID));
    for (final payload in events.requests()) {
      try {
        await _sendPacket(await _buildPacket(
          type: MeshMessageType.nymEventSync,
          payload: payload,
          recipientID: recipient,
          ttl: 0,
        ));
      } catch (_) {}
    }
  }

  Future<void> _handleEventSync(
      BitchatPacket packet, String senderPeerID, String linkId) async {
    if (_ghosted || packet.payload.length < 4) return;
    final key = '$senderPeerID:${packet.payload[1]}';
    final early = 3000 - (_nowMs() - (_eventAnswered[key] ?? 0));
    if (early > 0) {
      final waiting = _eventWaiting.containsKey(key);
      _eventWaiting[key] = (packet, linkId);
      if (!waiting) {
        Timer(Duration(milliseconds: early + 20), () {
          final w = _eventWaiting.remove(key);
          if (w != null && _running) {
            unawaited(_handleEventSync(w.$1, senderPeerID, w.$2));
          }
        });
      }
      return;
    }
    _eventAnswered[key] = _nowMs();
    if (_eventAnswered.length > 500) {
      _eventAnswered.remove(_eventAnswered.keys.first);
    }
    final rows =
        events.missingFrom(packet.payload, _peers[senderPeerID]?.nostrPubkey);
    if (rows.isEmpty) return;
    debugLog?.call('events -> $senderPeerID: ${rows.length}');
    for (final r in rows) {
      await _sendEventBytes(r.bytes, onlyLinkId: linkId);
    }
  }

  Future<void> _sendEventBytes(Uint8List bytes, {String? onlyLinkId}) async {
    try {
      await _sendPacket(
          BitchatPacket(
            version: packetVersionForPayload(bytes.length),
            type: MeshMessageType.nymEvent,
            senderID: randomBytes(8),
            recipientID: kBroadcastRecipient,
            timestamp: _nowMs(),
            payload: bytes,
            ttl: MeshConstants.messageTtl - _random.nextInt(2),
          ),
          onlyLinkId: onlyLinkId);
    } catch (_) {}
  }

  bool get _canFloodEvents =>
      _running && !_ghosted && connectedLinkCount > 0 && eventCarriers.isNotEmpty;

  Future<int> offerEvent(NostrEvent ev) async {
    if (!_running || _ghosted) return 0;
    final fresh = events.add(ev, own: true);
    final row = events.row(ev.id);
    if (row == null) return 0;
    if (fresh) onStoreChanged?.call('events');
    final carriers = connectedLinkCount > 0 ? eventCarriers.length : 0;
    if (fresh && carriers > 0 && !await _stemEvent(row, null)) {
      await _sendEventBytes(row.bytes);
    }
    return carriers;
  }

  Future<bool> addCarriedEvent(NostrEvent ev) async {
    if (events.has(ev.id) || !events.add(ev)) return false;
    onStoreChanged?.call('events');
    if (_canFloodEvents) await _sendEventBytes(events.row(ev.id)!.bytes);
    return true;
  }

  Future<bool> _takeEvent(NostrEvent ev) async {
    if (events.has(ev.id)) return false;
    final why = MeshEventCodec.refusal(ev, _nowMs());
    if (why != null) {
      debugLog?.call('event not carried: $why');
      return false;
    }
    events.markKnown(ev.id);
    var ok = false;
    try {
      final check = verifyCarried;
      ok = check != null ? await check(ev) : nostr.verifyEvent(ev);
    } catch (_) {}
    if (!ok) {
      events.unmarkKnown(ev.id);
      return false;
    }
    events.add(ev);
    onStoreChanged?.call('events');
    onNymEvent?.call(ev);
    return true;
  }

  Future<bool> _handleNymEvent(
      BitchatPacket packet, String senderPeerID, String linkId) async {
    final ev = MeshEventCodec.decode(packet.payload);
    if (ev != null && events.held.contains(ev.id)) {
      _releaseEvent(ev.id, false);
      return true;
    }
    if (ev == null || events.has(ev.id)) return false;
    if (!_eventGate.allows(linkId)) return false;
    final near = _linkPeers[linkId]?.peerID ?? senderPeerID;
    final row = _eventAsked[near];
    if (row != null) _eventAsked[near] = (at: row.at, quiet: false);
    return _takeEvent(ev);
  }

  double _roll() => coverRoll?.call() ?? _random.nextDouble();

  bool get _covering => _running && !_ghosted && (coverOn?.call() ?? false);

  List<MeshPeer> get coverPeers => _ghosted
      ? const []
      : [
          for (final p in peers)
            if (p.nymCaps & MeshCaps.cover != 0 &&
                !(refusesPeer?.call(p) ?? false))
              p
        ];

  @visibleForTesting
  bool get coverArmed => _coverTimer != null;

  void coverChanged() {
    _coverTimer?.cancel();
    _coverTimer = null;
    if (!_covering) return;
    _coverTimer = Timer(MeshCover.nextDelay(_roll()), () async {
      _coverTimer = null;
      try {
        await coverTick();
      } catch (_) {}
      coverChanged();
    });
  }

  @visibleForTesting
  Future<void> coverTick() async {
    if (!_covering || connectedLinkCount == 0) return;
    final pool = coverPeers;
    if (pool.isEmpty) return;
    final to = pool[(_roll() * pool.length).floor() % pool.length].peerID;
    if (!_noise.isEstablished(to)) {
      await _startHandshake(to);
      return;
    }
    await _sendOrQueueEncrypted(to, MeshCover.dummy(_roll()));
  }

  Uint8List _coverWrap(String peerID, Uint8List plaintext) {
    if (plaintext.isEmpty || plaintext[0] == MeshCover.type || _ghosted) {
      return plaintext;
    }
    final peer = _peers[peerID];
    if (peer == null || peer.nymCaps & MeshCaps.cover == 0) return plaintext;
    if (!_covering &&
        _nowMs() - (_coverSeen[peerID] ?? 0) > MeshCover.recentMs) {
      return plaintext;
    }
    return MeshCover.encode(MeshCover.innerKind, plaintext) ?? plaintext;
  }

  Future<void> _handleCover(String senderPeerID, CoverFrame? frame) async {
    if (frame == null) return;
    _coverSeen[senderPeerID] = _nowMs();
    if (_coverSeen.length > 200) _coverSeen.remove(_coverSeen.keys.first);
    switch (frame.kind) {
      case MeshCover.innerKind:
        if (frame.body.isNotEmpty && frame.body[0] != MeshCover.type) {
          await _dispatchNoisePayload(senderPeerID, frame.body);
        }
      case MeshCover.dummyKind:
        if (_roll() >= MeshCover.answerChance) return;
        Timer(Duration(milliseconds: 200 + (_roll() * 1500).floor()), () {
          if (_running && _noise.isEstablished(senderPeerID)) {
            unawaited(_sendOrQueueEncrypted(senderPeerID, MeshCover.answer())
                .catchError((_) {}));
          }
        });
      case MeshCover.stemKind:
        await _takeStem(senderPeerID, frame.body);
    }
  }

  Future<bool> _stemEvent(CarriedEvent row, String? fromPeerID) async {
    if (fromPeerID == null && !_covering) return false;
    final id = row.event.id;
    final body = MeshCover.encode(MeshCover.stemKind, row.bytes);
    final pool = [
      for (final p in coverPeers)
        if (p.isDirectLink && p.peerID != fromPeerID) p.peerID
    ];
    if (body == null || pool.isEmpty) return false;
    if (fromPeerID != null && _roll() < MeshCover.floodChance) return false;
    final to = pool[(_roll() * pool.length).floor() % pool.length];
    events.held.add(id);
    _heldTimers[id] = Timer(
        MeshCover.holdDelay(_roll()), () => _releaseEvent(id, true));
    try {
      await _sendOrQueueEncrypted(to, body);
    } catch (_) {
      _releaseEvent(id, true);
    }
    return true;
  }

  void _releaseEvent(String id, bool flood) {
    _heldTimers.remove(id)?.cancel();
    if (!events.held.remove(id)) return;
    final row = events.row(id);
    if (flood && row != null && _running && !_ghosted && connectedLinkCount > 0) {
      unawaited(_sendEventBytes(row.bytes));
    }
  }

  @visibleForTesting
  void releaseHeldForTest(String id) => _releaseEvent(id, true);

  Future<void> _takeStem(String senderPeerID, Uint8List bytes) async {
    if (_ghosted) return;
    final ev = MeshEventCodec.decode(bytes);
    if (ev == null ||
        events.has(ev.id) ||
        !_eventGate.allows('stem:$senderPeerID') ||
        !await _takeEvent(ev)) {
      return;
    }
    final row = events.row(ev.id);
    if (row != null && !await _stemEvent(row, senderPeerID)) {
      await _sendEventBytes(row.bytes);
    }
  }

  void _noticesChanged() {
    gossip.setNotices(notices.packets);
    onStoreChanged?.call('notices');
    onNotices?.call(notices.list);
  }

  Future<bool> _handleNotice(BitchatPacket packet) async {
    final notice = MeshNotice.decode(packet.payload);
    if (notice == null) return false;
    final res = await notices.ingest(notice, packet.copyWith(isRSR: false));
    if (res != NoticeResult.accepted) return false;
    _noticesChanged();
    onNoticeArrived?.call(notice);
    return true;
  }

  Future<bool> _postNotice(MeshNotice notice) async {
    final packet = await _buildPacket(
      type: MeshMessageType.boardPost,
      payload: notice.encode(),
      recipientID: kBroadcastRecipient,
      sign: true,
    );
    if (await notices.ingest(notice, packet) != NoticeResult.accepted) {
      return false;
    }
    _noticesChanged();
    if (_running) {
      try {
        await _sendPacket(packet);
      } catch (_) {}
    }
    return true;
  }

  Future<MeshNotice?> postNotice(String content,
      {bool urgent = false, int? lifetimeMs}) async {
    final n = await MeshNotice.create(identity,
        content: content,
        nickname: _nicknameProvider(),
        urgent: urgent,
        lifetimeMs: lifetimeMs);
    return n != null && await _postNotice(n) ? n : null;
  }

  Future<bool> withdrawNotice(String key) async {
    final held = notices.post(key);
    if (held == null || !ownsNotice(held)) return false;
    return _postNotice(await MeshNotice.withdrawal(identity, held.id));
  }

  bool ownsNotice(MeshNotice n) =>
      _sameBytes(n.authorKey, identity.signingPublic);

  List<String> exportNotices() => [
        for (final p in notices.packets)
          if (p.toBytes(padding: false) case final bytes?) base64Encode(bytes),
      ];

  Future<void> restoreNotices(Object? saved) async {
    if (saved is! List) return;
    for (final row in saved.whereType<String>()) {
      try {
        final packet = BinaryProtocol.decode(base64Decode(row));
        final notice =
            packet == null ? null : MeshNotice.decode(packet.payload);
        if (notice != null) await notices.ingest(notice, packet!);
      } catch (_) {}
    }
    gossip.setNotices(notices.packets);
    onNotices?.call(notices.list);
  }

  Future<({Uint8List bytes, int count})> exportPack() async {
    final frames = <Uint8List>[];
    final from = randomBytes(8);
    void put(BitchatPacket p) {
      final bytes = p.toBytes(padding: false);
      if (bytes != null) frames.add(bytes);
    }

    notices.packets.forEach(put);
    for (final c in couriers.carried) {
      final bytes = c.envelope.encode();
      if (bytes == null) continue;
      put(await _buildPacket(
          type: MeshMessageType.courierEnvelope,
          payload: bytes,
          senderID: from,
          ttl: 0));
    }
    final rows = events.rows.values.toList()
      ..sort((a, b) => b.at.compareTo(a.at));
    for (final r in rows) {
      put(await _buildPacket(
          type: MeshMessageType.nymEvent,
          payload: r.bytes,
          senderID: from,
          recipientID: kBroadcastRecipient));
    }
    return (bytes: MailPack.encode(frames), count: frames.length);
  }

  Future<int?> importPack(Uint8List bytes) async {
    final frames = MailPack.decode(bytes);
    if (frames == null) return null;
    var got = 0;
    for (final frame in frames) {
      final packet = BinaryProtocol.decode(frame);
      if (packet == null) continue;
      switch (packet.type) {
        case MeshMessageType.boardPost:
          if (await _handleNotice(packet)) got++;
        case MeshMessageType.courierEnvelope:
          final before = couriers.length;
          await _handleCourierEnvelope(packet, _hex(packet.senderID));
          if (couriers.length != before) got++;
        case MeshMessageType.nymEvent:
          final ev = MeshEventCodec.decode(packet.payload);
          if (ev == null || !await _takeEvent(ev)) continue;
          got++;
          if (_canFloodEvents) await _sendEventBytes(packet.payload);
      }
    }
    return got;
  }

  Future<void> announceNow() => _broadcastAnnounce();

  // Peer bookkeeping

  void _touchPeer(String peerID, {String? nickname}) {
    final peer = _peers[peerID];
    if (peer == null) return;
    if (nickname != null && nickname.isNotEmpty) peer.nickname = nickname;
    peer.touch();
    _emitPeers();
  }

  void _removePeer(String peerID) {
    _routeSent.remove(peerID);
    _forgetPath(peerID);
    if (_peers.remove(peerID) != null) {
      _noise.remove(peerID);
      _emitPeers();
    }
  }

  void _forgetPath(String peerID) {
    _linkPeers.removeWhere((_, v) => v.peerID == peerID);
    _eventAsked.remove(peerID);
    topology.forget(peerID);
  }

  void _cleanupStalePeers() {
    final now = DateTime.now();
    final removed = <String>[];
    _peers.removeWhere((id, peer) {
      final stale =
          now.difference(peer.lastSeen) > MeshConstants.stalePeerTimeout;
      if (stale) removed.add(id);
      return stale;
    });
    for (final id in removed) {
      _noise.remove(id);
      _forgetPath(id);
      _routeSent.remove(id);
    }
    if (removed.isNotEmpty) _emitPeers();
  }

  void _emitPeers() {
    if (!_peersChanged.isClosed) _peersChanged.add(peers);
  }

  // Utilities

  List<String> _chunkContent(String content) {
    // Chunk on UTF-8 boundaries for the 255-byte cap without splitting a rune.
    final chunks = <String>[];
    final buffer = StringBuffer();
    var byteCount = 0;
    for (final rune in content.runes) {
      final ch = String.fromCharCode(rune);
      final len = ch.codeUnits
          .fold<int>(0, (n, u) => n + (u <= 0x7F ? 1 : (u <= 0x7FF ? 2 : 3)));
      if (byteCount + len > PrivateMessagePacket.maxContentBytes) {
        chunks.add(buffer.toString());
        buffer.clear();
        byteCount = 0;
      }
      buffer.write(ch);
      byteCount += len;
    }
    if (buffer.isNotEmpty || chunks.isEmpty) chunks.add(buffer.toString());
    return chunks;
  }

  // Static so static derivations like [_peerIdForNoiseKey] can use it.
  static String _hex(Uint8List bytes) =>
      bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}

class _ReactionData {
  _ReactionData(this.targetId, this.emoji, this.isRemove, this.reactorNick);
  final String targetId;
  final String emoji;
  final bool isRemove;
  final String reactorNick;
}

bool isBitchatVerifyMeshPacket(BitchatPacket packet) {
  if (packet.type == MeshMessageType.message) {
    return isBitchatVerifyContent(
        utf8.decode(packet.payload, allowMalformed: true));
  }
  if (packet.type != MeshMessageType.nymChannelMessage) return false;
  final tlv = BitchatMessage.fromBinaryPayload(packet.payload);
  return tlv != null &&
      !tlv.isEncrypted &&
      isBitchatVerifyContent(tlv.content);
}
