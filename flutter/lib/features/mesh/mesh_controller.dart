import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import '../../core/crypto/schnorr.dart' show signId;
import '../../core/utils/nym_utils.dart' show stripPubkeySuffix;
import '../../services/mesh/mesh_avatar_registry.dart';
import '../../services/mesh/mesh_events.dart';
import '../../services/mesh/mesh_peer.dart';
import '../../services/mesh/mesh_service.dart';
import '../../services/mesh/noise/noise_identity.dart';
import 'ghost_mode.dart';
import '../../services/mesh/noise/nostr_link.dart';
import '../../services/mesh/protocol/mesh_diagnostics_packets.dart';
import '../../services/mesh/protocol/mesh_profile.dart';
import '../../services/mesh/transport/ble_mesh_transport.dart';
import '../../services/mesh/transport/bluetooth_name_repair.dart';
import '../../services/mesh/transport/mesh_transport.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../../widgets/common/nym_avatar.dart' show proxiedAvatarUrl;
import '../messages/inline_network_image.dart' show InlineNetworkImage;
import '../../core/constants/storage_keys.dart';
import '../../services/mesh/offline/mesh_notice.dart';
import '../../services/mesh/offline/mesh_topology.dart';
import '../../services/mesh/transport/lan_links.dart';
import '../../services/mesh/transport/multi_transport.dart';
import '../../services/mesh/transport/rtc_links.dart';
import 'mesh_bridge.dart';
import 'mesh_carry.dart';
import 'mesh_diagnostics.dart';
import '../share/nearby/nearby_share_entry.dart';

/// One peer's echo probe state, showing whether a listed peer is actually reachable.
@immutable
class MeshPingState {
  const MeshPingState.waiting()
      : roundTripMs = null,
        hops = null,
        lost = false;
  const MeshPingState.lost()
      : roundTripMs = null,
        hops = null,
        lost = true;
  const MeshPingState.result({required this.roundTripMs, required this.hops})
      : lost = false;

  final int? roundTripMs;

  /// Null when the reply's TTL pair was impossible (packet rewritten, not relayed).
  final int? hops;
  final bool lost;

  bool get isWaiting => !lost && roundTripMs == null;
}

/// Mesh radio and discovery status plus markers for mesh-backed conversations; messages live in [AppState].
@immutable
class MeshUiState {
  const MeshUiState({
    this.enabled = false,
    this.running = false,
    this.availability = MeshTransportAvailability.unknown,
    this.myPeerID,
    this.linkCount = 0,
    this.peers = const [],
    this.pings = const {},
    this.meshChannelKeys = const {},
    this.meshPmPubkeys = const {},
    this.meshReach = const {},
    this.meshRecentChannels = const {},
    this.notices = const [],
    this.carried = 0,
    this.helpers = 0,
    this.gatewayOn = true,
    this.coverOn = false,
    this.boxOn = false,
    this.wifiOn = true,
    this.edges = const [],
    this.error,
  });

  final bool enabled;
  final bool running;
  final MeshTransportAvailability availability;
  final String? myPeerID;
  final int linkCount;
  final List<MeshPeer> peers;

  /// peerID -> last probe state, only for probed peers.
  final Map<String, MeshPingState> pings;

  /// Lowercase bare channel keys that are mesh-backed.
  final Set<String> meshChannelKeys;

  /// PM peer pubkeys that are mesh-backed.
  final Set<String> meshPmPubkeys;

  final Map<String, MeshReach> meshReach;

  final Set<String> meshRecentChannels;

  final List<MeshNotice> notices;
  final int carried;
  final int helpers;
  final bool gatewayOn;
  final bool coverOn;
  final bool boxOn;
  final bool wifiOn;
  final List<MeshEdge> edges;

  final String? error;

  bool isMeshChannelKey(String key) =>
      meshChannelKeys.contains(key.toLowerCase());
  bool isMeshPmPubkey(String pubkey) =>
      meshPmPubkeys.contains(pubkey.toLowerCase());

  MeshUiState copyWith({
    bool? enabled,
    bool? running,
    MeshTransportAvailability? availability,
    String? myPeerID,
    int? linkCount,
    List<MeshPeer>? peers,
    Map<String, MeshPingState>? pings,
    Set<String>? meshChannelKeys,
    Set<String>? meshPmPubkeys,
    Map<String, MeshReach>? meshReach,
    Set<String>? meshRecentChannels,
    List<MeshNotice>? notices,
    int? carried,
    int? helpers,
    bool? gatewayOn,
    bool? coverOn,
    bool? boxOn,
    bool? wifiOn,
    List<MeshEdge>? edges,
    String? error,
    bool clearError = false,
  }) {
    return MeshUiState(
      enabled: enabled ?? this.enabled,
      running: running ?? this.running,
      availability: availability ?? this.availability,
      myPeerID: myPeerID ?? this.myPeerID,
      linkCount: linkCount ?? this.linkCount,
      peers: peers ?? this.peers,
      pings: pings ?? this.pings,
      meshChannelKeys: meshChannelKeys ?? this.meshChannelKeys,
      meshPmPubkeys: meshPmPubkeys ?? this.meshPmPubkeys,
      meshReach: meshReach ?? this.meshReach,
      meshRecentChannels: meshRecentChannels ?? this.meshRecentChannels,
      notices: notices ?? this.notices,
      carried: carried ?? this.carried,
      helpers: helpers ?? this.helpers,
      gatewayOn: gatewayOn ?? this.gatewayOn,
      coverOn: coverOn ?? this.coverOn,
      boxOn: boxOn ?? this.boxOn,
      wifiOn: wifiOn ?? this.wifiOn,
      edges: edges ?? this.edges,
      error: clearError ? null : (error ?? this.error),
    );
  }

  MeshPeer? peerById(String peerID) {
    for (final p in peers) {
      if (p.peerID == peerID) return p;
    }
    return null;
  }
}

Uri meshProfileImageUri(String url) => Uri.parse(proxiedAvatarUrl(url) ?? url);

Future<http.Response> meshProfileImageGet(String url) {
  final uri = meshProfileImageUri(url);
  return http.get(uri,
      headers: InlineNetworkImage.imageHeadersFor(uri.toString()));
}

/// Owns the [MeshService] lifecycle and the [MeshBridge], powering the radio from the `meshEnabled` setting.
class MeshController extends StateNotifier<MeshUiState> {
  MeshController({
    required this._ref,
    required this._nickname,
    this._nostrPubkey,
    this._signSchnorr,
    this._avatarUrlOf,
    this._bannerUrlOf,
    this._routeSigner,
  })  : super(const MeshUiState());

  final Ref _ref;
  final String Function() _nickname;
  final String? Function()? _nostrPubkey;
  final String? Function(String messageHex)? _signSchnorr;
  final String? Function(String pubkey)? _avatarUrlOf;
  final String? Function(String pubkey)? _bannerUrlOf;
  final RouteSigner? Function()? _routeSigner;

  Uint8List? _nostrLink;

  MeshService? _service;
  MeshBridge? _bridge;
  final List<StreamSubscription<dynamic>> _subs = [];
  bool _busy = false;

  /// Active bridge for routing mesh sends and badging; null while the mesh is off.
  MeshBridge? get bridge => _bridge;

  MeshService? get service => _service;

  void Function(MeshService? service)? onServiceChanged;

  MeshCarry? _carry;
  RtcLinks? _rtc;
  MultiMeshTransport? _transport;
  Timer? _offlineTimer;

  MeshCarry? get carry => _carry;
  RtcLinks? get rtc => _rtc;

  bool get wifiOn =>
      !_ref.read(keyValueStoreProvider).getBool(StorageKeys.meshWifiOff);

  bool get gatewayOn =>
      !_ref.read(keyValueStoreProvider).getBool(StorageKeys.meshGatewayOff);
  bool get coverOn =>
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.meshCover);
  bool get boxOn =>
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.meshBox);

  void _noted(String name, bool fromSync) {
    if (!fromSync) _ref.read(settingsProvider.notifier).notePrefChanged(name);
  }

  Future<void> setGateway(bool on, {bool fromSync = false}) async {
    await _ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.meshGatewayOff, !on);
    _carry?.gatewayChanged();
    state = state.copyWith(gatewayOn: on);
    _noted('meshGateway', fromSync);
  }

  Future<void> setCover(bool on, {bool fromSync = false}) async {
    await _ref.read(keyValueStoreProvider).setBool(StorageKeys.meshCover, on);
    _carry?.coverChanged();
    state = state.copyWith(coverOn: on);
    _noted('meshCover', fromSync);
  }

  Future<void> setBox(bool on) async {
    await _ref.read(keyValueStoreProvider).setBool(StorageKeys.meshBox, on);
    _carry?.boxChanged();
    state = state.copyWith(boxOn: on);
  }

  Future<void> setWifi(bool on, {bool fromSync = false}) async {
    await _ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.meshWifiOff, !on);
    state = state.copyWith(wifiOn: on);
    _noted('meshWifi', fromSync);
    await restart();
  }

  void _refreshOffline() {
    _offlineTimer ??= Timer(const Duration(milliseconds: 250), () {
      _offlineTimer = null;
      final carry = _carry;
      final service = _service;
      if (!mounted || carry == null || service == null) return;
      state = state.copyWith(
        notices: carry.visibleNotices,
        carried: carry.carried,
        helpers: carry.helpers,
        gatewayOn: carry.gatewayOn,
        coverOn: carry.coverOn,
        boxOn: carry.boxOn,
        wifiOn: wifiOn,
        edges: service.meshEdges,
      );
    });
  }

  Future<MeshNotice?> postNotice(String content,
      {bool urgent = false, int? lifetimeMs}) async {
    final n = await _service?.postNotice(content,
        urgent: urgent, lifetimeMs: lifetimeMs);
    _refreshOffline();
    return n;
  }

  Future<void> withdrawNotice(MeshNotice notice) async {
    await _service?.withdrawNotice(notice.idHex);
    _refreshOffline();
  }

  /// Mesh runs only where BLE central and peripheral are available.
  static bool get isSupportedPlatform =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS);

  /// Restarts the mesh on the current identity; Ghost Mode needs a new service per identity.
  Future<void>? _restartChain;

  Future<void> restart() {
    if (!state.enabled) return Future.value();
    // Serialized so overlapping restarts can't tear down and then skip the restart.
    final prev = _restartChain ?? Future<void>.value();
    return _restartChain = prev.then((_) async {
      if (!state.enabled) return;
      await _stop();
      await _start();
    }).catchError((_) {});
  }

  Future<void> setEnabled(bool enabled) async {
    if (enabled == state.enabled && (!enabled || _service != null)) return;
    state = state.copyWith(enabled: enabled, clearError: true);
    if (enabled) {
      await _start();
    } else {
      await _stop();
    }
  }

  Future<void> _start() async {
    if (_busy || _service != null) return;
    _busy = true;
    try {
      if (!isSupportedPlatform) {
        state = state.copyWith(
          availability: MeshTransportAvailability.unsupported,
          running: false,
        );
        return;
      }
      // Re-arm a persisted Ghost Mode session before choosing an identity, or boot would announce the real one.
      await _ref.read(ghostModeProvider.notifier).ensureRestored();
      final ghost = _ref.read(ghostModeProvider);
      final identity = ghost.enabled && ghost.current != null
          ? ghost.current!.meshIdentity
          : await NoiseIdentity.loadOrCreate();
      _nostrLink = _computeNostrLink(identity);
      // Route radio lifecycle logs into the on-screen diagnostics panel.
      BleMeshTransport.debugLog = MeshDiagnostics.instance.log;
      final radio = BleMeshTransport(identity.peerID);
      final wifi = !ghost.enabled && wifiOn;
      final lan = wifi
          ? LanLinks(identity.peerID, log: MeshDiagnostics.instance.log)
          : null;
      final rtc = ghost.enabled
          ? null
          : RtcLinks(log: MeshDiagnostics.instance.log);
      final transport = MultiMeshTransport(
        radio: radio,
        parts: [?lan, ?rtc],
        radioAvailability: radio.availabilityChanged,
      );
      _transport = transport;
      _rtc = rtc;
      final service = MeshService(
        identity: identity,
        transport: transport,
        nicknameProvider: _nickname,
        nostrLinkProvider: () => _nostrLink,
        profileProvider: _buildMyProfile,
      );
      service.lanAddress = lan == null ? null : () => lan.address;
      service.onLanHint = lan?.offer;
      _service = service;
      onServiceChanged?.call(service);

      final bridge = MeshBridge(
        ref: _ref,
        service: service,
        selfNym: _nickname,
        routeSigner: _routeSigner,
      );
      _bridge = bridge;

      _subs.add(service.peersStream.listen((peers) {
        for (final p in peers) {
          final pubkey = p.nostrPubkey;
          if (pubkey != null) {
            p.avatarUrl ??= _avatarUrlOf?.call(pubkey);
            p.bannerUrl ??= _bannerUrlOf?.call(pubkey);
          }
          unawaited(_hydratePeerAvatar(service, p));
        }
        state = state.copyWith(
          peers: List.of(peers),
          linkCount: service.connectedLinkCount,
          meshChannelKeys: Set.of(bridge.meshChannelKeys),
          meshPmPubkeys: Set.of(bridge.meshPmPubkeys),
        );
        _refreshOffline();
      }));
      _subs.add(service.onProfile.listen(_onProfile));
      _subs.add(service.onPingResult.listen(_onPingResult));
      // BLE reports `unknown` at start and `ready` once powered, so listen rather than read once.
      _subs.add(transport.availabilityChanged.listen((availability) {
        state = state.copyWith(availability: availability);
      }));

      await bridge.start();
      final carry =
          MeshCarry(_ref, service, onChanged: _refreshOffline);
      _carry = carry;
      await carry.start();

      await service.start();
      state = state.copyWith(
        running: true,
        // Read live availability; start()'s captured value may be stale and would clobber `ready`.
        availability: service.availability,
        myPeerID: service.myPeerID,
        meshChannelKeys: Set.of(bridge.meshChannelKeys),
        clearError: true,
      );
    } catch (e) {
      // Drop the peer list with the radio so stale unreachable peers aren't shown.
      await _teardown();
      if (!mounted) return;
      state = state.copyWith(
          error: '$e',
          running: false,
          linkCount: 0,
          peers: const [],
          pings: const {});
    } finally {
      _busy = false;
    }
  }

  /// Joins or creates mesh group [name]; a non-empty [password] encrypts it.
  Future<void> joinChannel(String name, {String password = ''}) async {
    final channel = name.startsWith('#') ? name : '#$name';
    if (password.isNotEmpty) {
      await _service?.setChannelPassword(channel, password);
    }
    _bridge?.registerChannel(channel, password: password);
    refreshMarkers();
  }

  bool hasChannelKey(String channel) =>
      _service?.hasChannelKey(channel) ?? false;

  /// Copies the bridge's mesh markers into UI state as traffic lands.
  void refreshMarkers() {
    final b = _bridge;
    if (b == null) return;
    state = state.copyWith(
      meshChannelKeys: Set.of(b.meshChannelKeys),
      meshPmPubkeys: Set.of(b.meshPmPubkeys),
    );
    refreshReach();
  }

  void refreshReach() {
    if (!mounted) return;
    final b = bridge;
    if (b == null) {
      if (state.meshReach.isEmpty && state.meshRecentChannels.isEmpty) return;
      state = state.copyWith(meshReach: const {}, meshRecentChannels: const {});
      return;
    }
    final reach = b.meshReach;
    final recent = b.meshRecentChannels;
    if (mapEquals(reach, state.meshReach) &&
        setEquals(recent, state.meshRecentChannels)) {
      return;
    }
    state = state.copyWith(meshReach: reach, meshRecentChannels: recent);
  }

  Uint8List? _computeNostrLink(NoiseIdentity identity) {
    final pubkey = _nostrPubkey?.call();
    final signer = _signSchnorr;
    if (pubkey == null || pubkey.length != 64 || signer == null) return null;
    final sigHex = signer(NostrLink.messageHex(identity.staticPublic));
    if (sigHex == null || sigHex.isEmpty) return null;
    return NostrLink.build(pubkey, sigHex);
  }

  static const int _maxAvatarBytes = 96 * 1024;
  static const int _maxBannerBytes = 384 * 1024;

  final Set<String> _profileAsked = {};

  Future<MeshProfile?> _buildMyProfile(MeshProfileRequest request) async {
    // An avatar relinks Ghost Mode epochs instantly, so refuse outright.
    if (_ref.read(ghostModeProvider).enabled) return null;
    final pubkey = _nostrPubkey?.call();
    (Uint8List, String?)? avatar;
    (Uint8List, String?)? banner;
    if (request.wantAvatar && pubkey != null) {
      avatar = await _fetchCapped(_avatarUrlOf?.call(pubkey), _maxAvatarBytes);
    }
    if (request.wantBanner && pubkey != null) {
      banner = await _fetchCapped(_bannerUrlOf?.call(pubkey), _maxBannerBytes);
    }
    return MeshProfile(
      nickname: _nickname(),
      nostrPubkey: pubkey,
      avatar: avatar?.$1,
      avatarMime: avatar?.$2,
      banner: banner?.$1,
      bannerMime: banner?.$2,
    );
  }

  Future<(Uint8List, String?)?> _fetchCapped(String? url, int maxBytes) async {
    if (url == null || url.isEmpty) return null;
    try {
      final resp =
          await meshProfileImageGet(url).timeout(const Duration(seconds: 10));
      if (resp.statusCode != 200 || resp.bodyBytes.length > maxBytes) {
        return null;
      }
      return (resp.bodyBytes, resp.headers['content-type']);
    } catch (_) {
      return null;
    }
  }

  Future<void> _onProfile(MeshProfileReceived event) async {
    final profile = event.profile;
    final avatar = profile.avatar;
    if (avatar == null || avatar.isEmpty) return;
    _publishAvatar(event.peerID, avatar);
    try {
      final dir = Directory('${(await getApplicationDocumentsDirectory()).path}'
          '/mesh_avatars');
      if (!dir.existsSync()) dir.createSync(recursive: true);
      final file = File('${dir.path}/${event.peerID}.img');
      await file.writeAsBytes(avatar, flush: true);
      final peers = List.of(state.peers);
      for (final p in peers) {
        if (p.peerID == event.peerID) p.avatarFilePath = file.path;
      }
      state = state.copyWith(peers: peers);
    } catch (_) {
      // Non-fatal: the registry still holds the in-memory bytes.
    }
  }

  void _publishAvatar(String peerID, Uint8List bytes) {
    // Register under every seed a row for this peer might key on, so the avatar renders in all cases.
    final seeds = <String>{peerID, meshStablePubkeyForPeerId(peerID)};
    final peer = state.peerById(peerID);
    if (peer != null) {
      seeds.add(
          _bridge?.pubkeyForPeer(peer) ?? meshStablePubkeyForPeerId(peerID));
      if (peer.nostrLinkVerified && peer.nostrPubkey != null) {
        seeds.add(peer.nostrPubkey!);
      }
    }
    MeshAvatarRegistry.instance.register(seeds.toList(), bytes);
  }

  Future<void> _hydratePeerAvatar(MeshService service, MeshPeer peer) async {
    if (peer.avatarUrl != null ||
        peer.avatarFilePath != null ||
        _profileAsked.contains(peer.peerID)) {
      return;
    }
    _profileAsked.add(peer.peerID);
    try {
      final path = '${(await getApplicationDocumentsDirectory()).path}'
          '/mesh_avatars/${peer.peerID}.img';
      final file = File(path);
      if (file.existsSync()) {
        final bytes = await file.readAsBytes();
        _publishAvatar(peer.peerID, bytes);
        final peers = List.of(state.peers);
        for (final p in peers) {
          if (p.peerID == peer.peerID) p.avatarFilePath = path;
        }
        state = state.copyWith(peers: peers);
        return;
      }
    } catch (_) {
      // Fall through to a fresh request.
    }
    unawaited(service.requestProfile(peer.peerID));
  }

  /// How long a probe waits before reporting silence.
  static const Duration pingTimeout = Duration(seconds: 10);

  final Map<String, Timer> _pingTimeouts = <String, Timer>{};

  /// Probes whether [peerID] is there and how many links away.
  Future<void> ping(String peerID) async {
    final service = _service;
    // Report a stopped radio like an unanswered ping so the tap always gets a reaction.
    if (service == null || !state.running) {
      _setPing(peerID, const MeshPingState.lost());
      return;
    }
    _setPing(peerID, const MeshPingState.waiting());
    _pingTimeouts.remove(peerID)?.cancel();
    _pingTimeouts[peerID] = Timer(pingTimeout, () {
      _pingTimeouts.remove(peerID);
      // Reading `state` after dispose throws, and a timer outlives it.
      if (!mounted) return;
      if (state.pings[peerID]?.isWaiting ?? false) {
        _setPing(peerID, const MeshPingState.lost());
      }
    });
    if (await service.ping(peerID)) return;
    _pingTimeouts.remove(peerID)?.cancel();
    _setPing(peerID, const MeshPingState.lost());
  }

  void _onPingResult(MeshPingResult result) {
    _pingTimeouts.remove(result.peerID)?.cancel();
    _setPing(
      result.peerID,
      MeshPingState.result(roundTripMs: result.roundTripMs, hops: result.hops),
    );
  }

  void _setPing(String peerID, MeshPingState value) {
    if (!mounted) return;
    state = state.copyWith(
        pings: {...state.pings, peerID: value});
  }

  Future<void> _stop() async {
    if (_busy) return;
    _busy = true;
    try {
      await _teardown();
      // A round trip to an unreachable peer is stale, not a reading.
      state = state.copyWith(
          running: false, linkCount: 0, peers: const [], pings: const {});
    } finally {
      _busy = false;
    }
  }

  Future<void> _teardown() async {
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    for (final t in _pingTimeouts.values) {
      t.cancel();
    }
    _pingTimeouts.clear();
    _offlineTimer?.cancel();
    _offlineTimer = null;
    await _carry?.dispose();
    _carry = null;
    _rtc = null;
    await _bridge?.dispose();
    _bridge = null;
    if (mounted) refreshReach();
    final service = _service;
    _service = null;
    if (service != null) onServiceChanged?.call(null);
    _profileAsked.clear();
    if (service != null) {
      await service.stop();
      service.dispose();
    }
    await _transport?.close();
    _transport = null;
  }

  /// Opens OS settings so the user can grant Bluetooth permission.
  Future<void> openSystemSettings() async => _service?.openSystemSettings();

  Future<void> shutdown() async => _teardown();
}

String meshSelfNickname(String selfNym) {
  final wire = stripPubkeySuffix(selfNym);
  return wire.isNotEmpty ? wire : 'nym';
}

String meshAnnounceNickname(GhostState ghost, String selfNym) {
  if (ghost.enabled && ghost.current != null) return ghost.current!.nickname;
  return meshSelfNickname(selfNym);
}

/// Whether the mesh overlay is showing inside the home shell.
final meshScreenOpenProvider = StateProvider<bool>((ref) => false);

final meshControllerProvider =
    StateNotifierProvider<MeshController, MeshUiState>((ref) {
  final controller = MeshController(
    ref: ref,
    nickname: () => meshAnnounceNickname(
        ref.read(ghostModeProvider), ref.read(appStateProvider).selfNym),
    // Ghost Mode advertises a real but ephemeral nostrLink, not the user's npub.
    nostrPubkey: () {
      final ghost = ref.read(ghostModeProvider);
      if (ghost.enabled && ghost.current != null) return ghost.current!.pubkey;
      return ref.read(nostrControllerProvider).identity?.pubkey;
    },
    signSchnorr: (messageHex) {
      final ghost = ref.read(ghostModeProvider);
      final priv = ghost.enabled && ghost.current != null
          ? ghost.current!.privkey
          : ref.read(nostrControllerProvider).identity?.privkey;
      return priv == null ? null : signId(messageHex, priv);
    },
    routeSigner: () {
      if (ref.read(ghostModeProvider).enabled) return null;
      final id = ref.read(nostrControllerProvider).identity;
      final priv = id?.privkey;
      if (id == null || id.loginMethod != 'nsec' || priv == null) return null;
      return (pubkey: id.pubkey, sign: (String d) => signId(d, priv));
    },
    avatarUrlOf: (pubkey) =>
        ref.read(appStateProvider).users[pubkey]?.profile?.picture,
    bannerUrlOf: (pubkey) =>
        ref.read(appStateProvider).users[pubkey]?.profile?.banner,
  );
  ref.listen<bool>(
    settingsProvider.select((s) => s.meshEnabled),
    (_, next) => controller.setEnabled(next),
    fireImmediately: true,
  );
  ref.onDispose(controller.shutdown);
  unawaited(BluetoothNameRepair().run());
  startNearbyInbox(ref, controller);
  return controller;
});
