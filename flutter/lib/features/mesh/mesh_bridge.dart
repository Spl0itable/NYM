// Ingests Bluetooth mesh traffic into the normal chat stores and routes sends for mesh-backed conversations back over the mesh.

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/crypto/bitchat_react.dart';
import '../../features/pms/pm_logic.dart' show PmLogic, ReceiptInfo;
import '../../models/channel.dart';
import '../../models/message.dart';
import '../../models/nostr_event.dart';
import '../../services/mesh/mesh_events.dart';
import '../../services/platform/deep_links.dart' show sanitizeChannelName;
import '../../services/mesh/mesh_peer.dart';
import '../../services/mesh/mesh_service.dart';
import '../../services/mesh/transport/mesh_transport.dart';
import '../../services/mesh/noise/noise_crypto.dart';
import '../../services/mesh/protocol/mesh_message_identity.dart'
    show privateMediaName;
import '../../services/mesh/protocol/mesh_profile.dart';
import '../../services/mesh/protocol/route_exchange.dart';
import '../../core/constants/storage_keys.dart';
import '../../core/utils/media_strip.dart';
import '../../core/utils/nick_parse.dart' show lineQuote;
import '../../core/utils/nym_utils.dart' show isPlaceholderNym;
import '../../state/settings_provider.dart';
import '../calls/call_mesh.dart';
import '../identity/panic_wipe.dart';
import '../chat_tools/chat_tools.dart' show meshKeepId, parseMeshKeepId;
import '../chat_tools/chat_tools_providers.dart';
import '../media_notes/media_note_stores.dart';
import '../media_notes/media_notes.dart';
import '../i18n/i18n.dart';
import 'ghost_mode.dart';
import '../../state/app_state.dart';
import '../../state/bitchat_react_tx.dart';
import '../../state/nostr_controller.dart';
import 'mesh_channel.dart';
import 'mesh_controller.dart';
import 'mesh_diagnostics.dart';
import 'mesh_outbox.dart';
import '../../services/mesh/protocol/nostr_carrier_packet.dart';
import '../../services/storage/at_rest_cipher.dart';
import '../../services/storage/key_value_store.dart';
import '../../services/storage/mesh_file_store.dart';
import '../../services/storage/sealed_key_value.dart';

export 'mesh_channel.dart';

enum MeshRoute { meshOnly, meshFirst, nostr }

enum MeshReach { none, relayed, direct }

const Duration kMeshFailoverDelay = Duration(seconds: 4);
const Duration kMeshReachVerified = Duration(seconds: 60);
const Duration kMeshReachUnverified = Duration(seconds: 45);
const int kMeshPmMaxBytes = 255;
const Duration kMeshChannelRecent = Duration(minutes: 10);
const Duration kMeshReachTick = Duration(seconds: 15);

bool meshPmFits(String content) =>
    utf8.encode(lineQuote(content, short: true)).length <= kMeshPmMaxBytes;

final Set<String> _forgotPwGroups = <String>{};

class MeshGroupSecrets {
  MeshGroupSecrets({
    Map<String, String>? kinds,
    Map<String, String>? passwords,
    this.fresh = false,
  })  : kinds = kinds ?? <String, String>{},
        passwords = passwords ?? <String, String>{};

  final Map<String, String> kinds;
  final Map<String, String> passwords;

  final bool fresh;

  void coverUnknown(Iterable<String> groups) {
    if (!fresh) return;
    for (final g in groups) {
      kinds.putIfAbsent(g, () => '?');
    }
  }

  String encode(Set<String> groups) => jsonEncode({
        'kinds': {
          for (final e in kinds.entries)
            if (groups.contains(e.key)) e.key: e.value,
        },
        'pw': {
          for (final e in passwords.entries)
            if (groups.contains(e.key) && kinds[e.key] == 'pw') e.key: e.value,
        },
      });
}

Future<MeshGroupSecrets> readMeshGroupSecrets(SealedKeyValue sealed) async {
  try {
    final read = await sealed.readDetailed(StorageKeys.meshGroupSecrets);
    final raw = read.value;
    if (raw == null ||
        raw.isEmpty ||
        (read.status != SealedReadStatus.sealed &&
            read.status != SealedReadStatus.plain)) {
      return MeshGroupSecrets(fresh: true);
    }
    final decoded = jsonDecode(raw);
    final kinds = <String, String>{};
    final pw = <String, String>{};
    if (decoded is Map) {
      final k = decoded['kinds'];
      if (k is Map) {
        for (final e in k.entries) {
          final v = e.value;
          if (e.key is String && (v == 'pw' || v == '?')) {
            kinds[(e.key as String).toLowerCase()] = v as String;
          }
        }
      }
      final p = decoded['pw'];
      if (p is Map) {
        for (final e in p.entries) {
          final v = e.value;
          if (e.key is String && v is String && v.isNotEmpty) {
            pw[(e.key as String).toLowerCase()] = v;
          }
        }
      }
    }
    return MeshGroupSecrets(kinds: kinds, passwords: pw);
  } catch (_) {
    return MeshGroupSecrets(fresh: true);
  }
}

Future<bool> editStoredMeshGroups(
    SealedKeyValue sealed, String name, {required bool add}) async {
  final key = name.toLowerCase();
  if (key.isEmpty || isBluetoothMeshChannel(key)) return false;
  final groups = await readMeshGroups(sealed);
  final secrets = await readMeshGroupSecrets(sealed)
    ..coverUnknown(groups);
  final changed = add ? groups.add(key) : groups.remove(key);
  if (!changed) return false;
  if (add) {
    if (_forgotPwGroups.remove(key)) secrets.kinds[key] = 'pw';
  } else {
    if (secrets.kinds.remove(key) != null) _forgotPwGroups.add(key);
    secrets.passwords.remove(key);
  }
  add ? meshGroupNames.add(key) : meshGroupNames.remove(key);
  sealed.write(StorageKeys.meshGroups, jsonEncode(groups.toList()..sort()));
  sealed.write(StorageKeys.meshGroupSecrets, secrets.encode(groups));
  await sealed.idle;
  return true;
}

Future<Set<String>> readMeshGroups(SealedKeyValue sealed) async {
  try {
    final raw = await sealed.read(StorageKeys.meshGroups);
    if (raw == null || raw.isEmpty) return <String>{};
    final decoded = jsonDecode(raw);
    if (decoded is! List) return <String>{};
    final names = {
      for (final e in decoded)
        if (e is String && e.isNotEmpty) e.toLowerCase(),
    };
    meshGroupNames
      ..clear()
      ..addAll(names);
    return names;
  } catch (_) {
    return <String>{};
  }
}

class _PendingFailover {
  _PendingFailover({
    required this.peerId,
    required this.entry,
    required this.queued,
  });
  final String peerId;
  final MeshOutboxEntry entry;
  final bool queued;
  Timer? timer;
}

String _hex(Uint8List b) {
  final sb = StringBuffer();
  for (final x in b) {
    sb.write(x.toRadixString(16).padLeft(2, '0'));
  }
  return sb.toString();
}

String _short(String s) => s.length <= 8 ? s : s.substring(0, 8);

/// Stable conversation pubkey `SHA-256("mesh:" + peerID)`, so opened DMs and replies share one thread.
String meshStablePubkeyForPeerId(String peerID) => _hex(NoiseCrypto.sha256(
    Uint8List.fromList(utf8.encode('mesh:${peerID.toLowerCase()}'))));

typedef RouteSigner = ({String pubkey, String? Function(String digestHex) sign});

class MeshBridge implements CallMesh {
  MeshBridge({
    required this._ref,
    required this._service,
    required this._selfNym,
    this._cipher,
    this._routeSigner,
    this.failoverDelay = kMeshFailoverDelay,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final Duration failoverDelay;
  final DateTime Function() _clock;

  final RouteSigner? Function()? _routeSigner;

  final Ref _ref;
  final AtRestCipher? _cipher;
  final MeshService _service;
  final String Function() _selfNym;

  final List<StreamSubscription<dynamic>> _subs = [];

  /// peerID (16-hex) -> 64-hex PM store key.
  final Map<String, String> _pubkeyByPeerId = {};

  /// pubkey -> peerID, for routing outgoing DMs.
  final Map<String, String> _peerIdByPubkey = {};

  /// Nym per peer pubkey, for inbound message authors.
  final Map<String, String> _nymByPubkey = {};

  /// Lowercase mesh-backed channel keys, for the sidebar glyph and send routing.
  final Set<String> _meshChannelKeys = {kMeshNearbyChannel};
  final Set<String> _meshGroupKeys = {kMeshNearbyChannel};

  final Map<String, String> _groupKinds = {};
  final Map<String, String> _groupPasswords = {};

  /// Pubkeys whose PM conversation is mesh-backed.
  final Set<String> _meshPmPubkeys = {};

  /// Unlinked peers whose pseudo-pubkey Nostr can't address, so their DMs always go over the mesh.
  final Set<String> _meshOnlyPmPubkeys = {};

  AppStateNotifier get _app => _ref.read(appStateProvider.notifier);
  AppState get _appState => _ref.read(appStateProvider);

  bool isMeshChannelKey(String key) =>
      _meshChannelKeys.contains(key.toLowerCase());
  bool isMeshGroupKey(String key) =>
      _meshGroupKeys.contains(key.toLowerCase());
  bool isMeshPmPubkey(String pubkey) =>
      _meshPmPubkeys.contains(pubkey.toLowerCase());

  Set<String> get meshChannelKeys => _meshChannelKeys;
  Set<String> get meshPmPubkeys => _meshPmPubkeys;

  bool get _online => _appState.relayLinked;

  /// Channels can always broadcast; a DM needs the peer in radio range.
  bool _canSendToView(ChatView view) {
    if (view.kind == ViewKind.channel) return true;
    if (view.kind == ViewKind.pm) return peerIdForPubkey(view.id) != null;
    return false;
  }

  bool shouldSendOverMesh(ChatView view) => routeFor(view) != MeshRoute.nostr;

  bool meshOnly(ChatView view) => routeFor(view) == MeshRoute.meshOnly;

  bool get radioReady =>
      _service.isRunning &&
      _service.availability == MeshTransportAvailability.ready;

  MeshRoute routeFor(ChatView view) {
    if (view.kind == ViewKind.channel) {
      final key = view.id.toLowerCase();
      if (isBluetoothMeshChannel(key)) return MeshRoute.meshOnly;
      if (key == kLegacyMeshChannel) return MeshRoute.nostr;
      if (_meshGroupKeys.contains(key)) return MeshRoute.meshOnly;
      return _online ? MeshRoute.nostr : MeshRoute.meshOnly;
    }
    if (view.kind != ViewKind.pm) return MeshRoute.nostr;
    final id = view.id.toLowerCase();
    if (_ghostPinnedPms.contains(id)) return MeshRoute.meshOnly;
    if (!_canSendToView(view)) return MeshRoute.nostr;
    if (_meshOnlyPmPubkeys.contains(id)) return MeshRoute.meshOnly;
    if (!_online) {
      return _carriedPms.contains(id) && !isMeshReachableNow(id)
          ? MeshRoute.nostr
          : MeshRoute.meshOnly;
    }
    if (_ref.read(ghostModeProvider).enabled) return MeshRoute.nostr;
    if (_ref.read(settingsProvider).meshPrefer && isMeshReachableNow(id)) {
      return MeshRoute.meshFirst;
    }
    return MeshRoute.nostr;
  }

  bool groupLocked(ChatView view) {
    if (view.kind != ViewKind.channel) return false;
    final key = view.id.toLowerCase();
    if (isBluetoothMeshChannel(key) || !_meshGroupKeys.contains(key)) {
      return false;
    }
    return _groupKinds.containsKey(key) && !_service.hasChannelKey('#$key');
  }

  bool groupNeedsRadio(ChatView view) {
    if (view.kind != ViewKind.channel) return false;
    final key = view.id.toLowerCase();
    return (isBluetoothMeshChannel(key) || _meshGroupKeys.contains(key)) &&
        !radioReady;
  }

  final Map<String, DateTime> _channelMeshAt = {};

  bool wantsChannelMeshCopy(ChatView view) {
    if (view.kind != ViewKind.channel) return false;
    final key = view.id.toLowerCase();
    if (isBluetoothMeshChannel(key) || _meshGroupKeys.contains(key)) {
      return false;
    }
    if (!radioReady || !_online) return false;
    try {
      if (_ref.read(ghostModeProvider).enabled) return false;
    } catch (_) {
      return false;
    }
    final at = _channelMeshAt[key];
    return at != null && _clock().difference(at) < kMeshChannelRecent;
  }

  Future<String?> sendChannelCopy(String key, String content) async {
    try {
      final id = await _service.sendPublicMessage(lineQuote(content),
          channel: '#${key.toLowerCase()}');
      return id.isEmpty ? null : id;
    } catch (_) {
      return null;
    }
  }

  Set<String> get meshRecentChannels {
    final now = _clock();
    return {
      for (final e in _channelMeshAt.entries)
        if (now.difference(e.value) < kMeshChannelRecent) e.key,
    };
  }

  MeshReach reachOf(String pubkey) {
    if (!isMeshReachableNow(pubkey)) return MeshReach.none;
    final id = peerIdForPubkey(pubkey);
    final peer = id == null ? null : _service.peerById(id);
    return peer?.isDirectLink == true ? MeshReach.direct : MeshReach.relayed;
  }

  MeshPeer? _callPeer(String pubkey) {
    if (_ref.read(ghostModeProvider).enabled) return null;
    final key = pubkey.toLowerCase();
    if (_ghostPinnedPms.contains(key) || !isMeshReachableNow(key)) return null;
    final id = peerIdForPubkey(key);
    final peer = id == null ? null : _service.peerById(id);
    if (peer == null || !peer.nostrLinkVerified) return null;
    if (peer.nostrPubkey?.toLowerCase() != key) return null;
    return peer;
  }

  @override
  bool get offline => !_online;

  @override
  bool canCall(String pubkey) => _callPeer(pubkey)?.takesCalls ?? false;

  @override
  bool canVoice(String pubkey) => _callPeer(pubkey)?.takesVoice ?? false;

  @override
  Future<bool> sendCallSignal(String pubkey, Map<String, dynamic> signal) {
    final peer = _callPeer(pubkey);
    if (peer == null || !peer.takesCalls) return Future<bool>.value(false);
    return _service.sendCallSignal(peer.peerID, {
      ...signal,
      'nym': _selfNym(),
      't': _clock().millisecondsSinceEpoch ~/ 1000,
    });
  }

  @override
  bool sendVoice(String pubkey, int tag, Uint8List datagram) {
    final peer = _callPeer(pubkey);
    if (peer == null) return false;
    return _service.sendVoice(peer.peerID, tag, datagram);
  }

  @override
  void Function(String pubkey, int tag, Uint8List datagram)? onVoice;

  String? _callSender(String peerID) {
    if (_ref.read(ghostModeProvider).enabled) return null;
    final peer = _service.peerById(peerID);
    final pk = peer?.nostrPubkey?.toLowerCase();
    if (peer == null || !peer.nostrLinkVerified || pk == null) return null;
    return pk.length == 64 ? pk : null;
  }

  void _onMeshCallSignal(String peerID, Map<String, dynamic> signal) {
    final pk = _callSender(peerID);
    if (pk == null) return;
    final t = signal['t'];
    _ref.read(nostrControllerProvider).deliverCallSignal({
      'pubkey': pk,
      'created_at':
          t is int ? t : _clock().millisecondsSinceEpoch ~/ 1000,
      'tags': const <List<String>>[],
      'content': signal,
    });
  }

  void _onMeshVoice(String peerID, int tag, Uint8List datagram) {
    final pk = _callSender(peerID);
    if (pk != null) onVoice?.call(pk, tag, datagram);
  }

  Map<String, MeshReach> get meshReach {
    final out = <String, MeshReach>{};
    for (final p in _service.peers) {
      final pubkey = _pubkeyByPeerId[p.peerID];
      if (pubkey == null) continue;
      final r = reachOf(pubkey);
      if (r != MeshReach.none) out[pubkey] = r;
    }
    return out;
  }

  void refreshReach() {
    try {
      _ref.read(meshControllerProvider.notifier).refreshReach();
    } catch (_) {}
  }

  Timer? _reachTimer;

  bool forgetGroup(String channel) {
    final name =
        (channel.startsWith('#') ? channel.substring(1) : channel).toLowerCase();
    if (name.isEmpty || isBluetoothMeshChannel(name)) return false;
    if (!_meshGroupKeys.remove(name)) return false;
    meshGroupNames.remove(name);
    if (_groupKinds.remove(name) != null) _forgotPwGroups.add(name);
    _groupPasswords.remove(name);
    _meshChannelKeys.remove(name);
    _channelMeshAt.remove(name);
    try {
      _service.leaveChannel('#$name');
    } catch (_) {}
    _persistGroups();
    _refreshMarkers();
    return true;
  }

  bool isMeshReachableNow(String pubkey) {
    final id = peerIdForPubkey(pubkey);
    if (id == null) return false;
    final peer = _service.peerById(id);
    if (peer == null) return false;
    if (peer.isDirectLink) return true;
    if (_service.connectedLinkCount <= 0) return false;
    final age = DateTime.now().difference(peer.lastSeen);
    return age <=
        (peer.isVerified ? kMeshReachVerified : kMeshReachUnverified);
  }

  /// Conversations that must never traverse Nostr; persisted beyond the ghost epoch and restarts.
  final Set<String> _ghostPinnedPms = {};

  final Set<String> _carriedPms = {};

  bool isMeshOnlyPubkey(String pubkey) =>
      _meshOnlyPmPubkeys.contains(pubkey.toLowerCase());

  bool isSyntheticPubkey(String pubkey) {
    final key = pubkey.toLowerCase();
    if (_meshOnlyPmPubkeys.contains(key)) return true;
    final id = _peerIdByPubkey[key];
    return id != null && meshStablePubkeyForPeerId(id) == key;
  }

  bool isLinkedPubkey(String pubkey) {
    final key = pubkey.toLowerCase();
    return _peerIdByPubkey.containsKey(key) && !isSyntheticPubkey(key);
  }

  bool isGhostPinned(String pubkey) =>
      _ghostPinnedPms.contains(pubkey.toLowerCase());

  /// Mesh-pinned view with the peer out of range, so sends stall; drives the composer notice.
  bool isAwaitingMeshRange(ChatView view) {
    if (view.kind != ViewKind.pm) return false;
    if (!_ghostPinnedPms.contains(view.id.toLowerCase())) return false;
    return peerIdForPubkey(view.id) == null;
  }

  SealedKeyValue? _sealedStore;
  bool _gossipLocked = false;
  bool _prekeysLocked = false;
  bool _retryingLocked = false;

  SealedKeyValue get _sealed {
    final kv = _ref.read(keyValueStoreProvider);
    final existing = _sealedStore;
    if (existing != null && identical(existing.kv, kv)) return existing;
    return _sealedStore = SealedKeyValue(kv,
        cipher: _cipher, blocked: () => PanicWipe.inProgress);
  }

  Future<void> _restoreGossipArchive() async {
    try {
      final read = await _sealed.readDetailed(StorageKeys.meshGossipArchive);
      _gossipLocked = read.locked;
      _service.restoreGossipArchive(read.value);
    } catch (_) {}
    _service.onGossipArchiveChanged = (archive) {
      if (_gossipLocked) {
        unawaited(_retryLockedStores());
        return;
      }
      try {
        _sealed.write(StorageKeys.meshGossipArchive, archive);
      } catch (_) {}
    };
  }

  Future<void> _restorePrekeys() async {
    try {
      final read = await _sealed.readDetailed(StorageKeys.meshPrekeys);
      _prekeysLocked = read.locked;
      _service.prekeys.decode(read.value);
    } catch (_) {
      _prekeysLocked = true;
      _service.prekeys.clear();
    }
    _service.prekeysReady = () {
      if (_prekeysLocked) unawaited(_retryLockedStores());
      return !_prekeysLocked;
    };
    _service.onPrekeysChanged = (encoded) {
      if (_prekeysLocked) {
        unawaited(_retryLockedStores());
        return;
      }
      try {
        _sealed.write(StorageKeys.meshPrekeys, encoded);
      } catch (_) {}
    };
  }

  Future<void> _retryLockedStores() async {
    if (_retryingLocked || !(_gossipLocked || _prekeysLocked)) return;
    _retryingLocked = true;
    try {
      if (_gossipLocked) {
        final read = await _sealed.readDetailed(StorageKeys.meshGossipArchive);
        if (!read.locked) {
          _service.restoreGossipArchive(read.value);
          _gossipLocked = false;
          _sealed.write(
              StorageKeys.meshGossipArchive, _service.gossip.encodeArchive());
        }
      }
      if (_prekeysLocked) {
        final read = await _sealed.readDetailed(StorageKeys.meshPrekeys);
        if (!read.locked) {
          _service.prekeys.decode(read.value);
          _prekeysLocked = false;
          unawaited(_service.publishPrekeyBundle());
        }
      }
    } catch (_) {
    } finally {
      _retryingLocked = false;
    }
  }

  /// Verifies a gateway-carried event against its originator's signature before acting; gateways can't author.
  void _onNostrCarrier(NostrCarrierPacket carrier, String fromPeerID) {
    final event = carrier.event();
    if (event == null) return;
    unawaited(_ref
        .read(nostrControllerProvider)
        .handleMeshCarriedEvent(
          event: event,
          geohash: carrier.geohash,
          publish: carrier.direction == NostrCarrierDirection.toGateway ||
              carrier.direction == NostrCarrierDirection.toBridge,
          depositor: fromPeerID,
        ));
  }

  void _loadGhostPins() {
    _ghostPinnedPms.addAll(
      _ref
          .read(keyValueStoreProvider)
          .getStringSet(StorageKeys.ghostPinnedPms)
          .map((e) => e.toLowerCase()),
    );
  }

  /// Pins [pubkey] to the mesh when the exchange happened while ghosted.
  void _pinIfGhosted(String pubkey) {
    if (!_ref.read(ghostModeProvider).enabled) return;
    if (!_ghostPinnedPms.add(pubkey.toLowerCase())) return;
    // JSON array of hex pubkeys, as getStringSet reads back.
    _ref.read(keyValueStoreProvider).setString(
          StorageKeys.ghostPinnedPms,
          '[${_ghostPinnedPms.map((e) => '"$e"').join(',')}]',
        );
  }

  ProviderSubscription<ChatView>? _viewSub;

  Future<void> _restoreGroups() async {
    final groups = await readMeshGroups(_sealed);
    final secrets = await readMeshGroupSecrets(_sealed)
      ..coverUnknown(groups);
    for (final g in groups) {
      _meshGroupKeys.add(g);
      _meshChannelKeys.add(g);
      final kind = secrets.kinds[g];
      if (kind == null) continue;
      _groupKinds[g] = kind;
      final pw = secrets.passwords[g];
      if (kind == 'pw' && pw != null && pw.isNotEmpty) _groupPasswords[g] = pw;
    }
    if (secrets.fresh && groups.isNotEmpty) _persistGroups();
    for (final e in _groupPasswords.entries.toList()) {
      if (_service.hasChannelKey('#${e.key}')) continue;
      try {
        await _service.setChannelPassword('#${e.key}', e.value);
      } catch (_) {}
    }
  }

  void _persistGroups() {
    final names = [
      for (final g in _meshGroupKeys)
        if (!isBluetoothMeshChannel(g)) g,
    ]..sort();
    try {
      _sealed.write(StorageKeys.meshGroups, jsonEncode(names));
      _sealed.write(
          StorageKeys.meshGroupSecrets,
          MeshGroupSecrets(kinds: _groupKinds, passwords: _groupPasswords)
              .encode(names.toSet()));
    } catch (_) {}
  }

  Future<void> start() async {
    _loadGhostPins();
    await _restoreGroups();
    _reachTimer?.cancel();
    _reachTimer = Timer.periodic(kMeshReachTick, (_) => refreshReach());
    await _restoreGossipArchive();
    // Courier gates need the ghost state, which only the bridge holds.
    _service.isGhostMode = () => _ref.read(ghostModeProvider).enabled;
    _service.isGhostPinned = (staticKeyHex) {
      final pubkey = _pubkeyForNoiseKey(staticKeyHex);
      return pubkey != null && _ghostPinnedPms.contains(pubkey.toLowerCase());
    };
    await _restorePrekeys();
    _service.onNostrCarrier = _onNostrCarrier;
    MeshService.debugLog = MeshDiagnostics.instance.log;
    _subs.add(_service.peersStream.listen(_onPeers));
    _subs.add(_service.onPublicMessage.listen(_onPublic));
    _subs.add(_service.onPrivateMessage.listen(_onPrivate));
    _subs.add(_service.onRouteLink.listen((l) => unawaited(_onRouteLink(l))));
    _service.acksPrivateMessage = _acksPrivate;
    _subs.add(_service.onReceipt.listen(_onReceipt));
    _subs.add(_service.onFile.listen(_onFile));
    _subs.add(_service.onTyping.listen(_onTyping));
    _subs.add(_service.onReaction.listen(_onReaction));
    _service.onCallSignal = _onMeshCallSignal;
    _service.onVoice = _onMeshVoice;
    _service.voiceOn = () => meshVoiceSupported;
    // Register the always-present Nearby channel.
    _app.addChannel(kMeshNearbyChannel);
    // Send mesh read receipts when a mesh DM becomes active.
    _viewSub = _ref.listen<ChatView>(
      appStateProvider.select((s) => s.view),
      (_, view) {
        if (view.kind == ViewKind.pm && isMeshPmPubkey(view.id)) {
          markMeshPmRead(view.id);
        }
      },
      fireImmediately: true,
    );
  }

  Future<void> dispose() async {
    _reachTimer?.cancel();
    _reachTimer = null;
    for (final id in _pending.keys.toList()) {
      try {
        _failover(id);
      } catch (_) {}
    }
    for (final p in _pending.values) {
      p.timer?.cancel();
    }
    _pending.clear();
    _viewSub?.close();
    _viewSub = null;
    _service.onCallSignal = null;
    _service.onVoice = null;
    onVoice = null;
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
  }

  /// Message ids already acked, so each inbound DM is acked once.
  final Set<String> _readAcked = {};

  /// Acks every not-yet-acked inbound message in [pubkey]'s thread; idempotent.
  void markMeshPmRead(String pubkey) {
    final peerId = peerIdForPubkey(pubkey);
    if (peerId == null) return;
    final list = _appState.messages['pm-${pubkey.toLowerCase()}'];
    if (list == null) return;
    final st = _appState;
    for (final m in list) {
      if (m.isOwn || st.isMessageFiltered(m)) continue;
      final id = m.nymMessageId ?? m.id;
      if (id.isEmpty || !_readAcked.add(id)) continue;
      unawaited(_service.sendReadReceipt(peerId, id));
    }
  }

  /// Registers a joined mesh group [channel] as an app channel.
  void registerChannel(String channel, {String password = ''}) {
    final name = channel.startsWith('#') ? channel.substring(1) : channel;
    if (name.isEmpty) return;
    final key = name.toLowerCase();
    _meshChannelKeys.add(key);
    var changed = _meshGroupKeys.add(key);
    if (!isBluetoothMeshChannel(key)) meshGroupNames.add(key);
    if (password.isNotEmpty) {
      _forgotPwGroups.remove(key);
      _groupKinds[key] = 'pw';
      _groupPasswords[key] = password;
      changed = true;
    } else if (_forgotPwGroups.remove(key)) {
      _groupKinds[key] = 'pw';
      changed = true;
    } else if (_groupKinds[key] == '?') {
      _groupKinds.remove(key);
      changed = true;
    }
    if (changed) _persistGroups();
    _app.addChannel(name);
  }

  /// Same resolve-once cache as inbound messages, so both key the identical thread.
  String pubkeyForPeer(MeshPeer peer) => _pubkeyForPeerId(peer.peerID);

  /// Conversation pubkey for a Noise static key, or null if never met (the courier gate then falls through).
  String? _pubkeyForNoiseKey(String staticKeyHex) {
    if (staticKeyHex.length != 64) return null;
    final bytes = Uint8List(32);
    for (var i = 0; i < 32; i++) {
      final b =
          int.tryParse(staticKeyHex.substring(i * 2, i * 2 + 2), radix: 16);
      if (b == null) return null;
      bytes[i] = b;
    }
    // peerID is the first 16 hex of SHA-256 over the static key.
    final peerID = _hex(NoiseCrypto.sha256(bytes)).substring(0, 16);
    return _pubkeyByPeerId[peerID];
  }

  String _pubkeyForPeerId(String peerID) {
    final peer = _service.peerById(peerID);
    final cached = _pubkeyByPeerId[peerID];
    if (cached != null) {
      // Refresh the nym but never re-key an existing conversation.
      if (peer != null) _nymByPubkey[cached] = peer.displayName;
      return cached;
    }
    final pubkey = (peer != null &&
            peer.nostrLinkVerified &&
            peer.nostrPubkey != null &&
            peer.nostrPubkey!.length == 64)
        ? peer.nostrPubkey!.toLowerCase()
        : meshStablePubkeyForPeerId(peerID);
    _pubkeyByPeerId[peerID] = pubkey;
    _peerIdByPubkey[pubkey] = peerID;
    if (peer != null) _nymByPubkey[pubkey] = peer.displayName;
    return pubkey;
  }

  /// Radio peerID for an outgoing DM to [pubkey].
  String? peerIdForPubkey(String pubkey) =>
      _peerIdByPubkey[pubkey.toLowerCase()];

  bool takesLongText(String peerID) => _service.takesLongText(peerID);

  /// Opens a mesh DM with [peer] and returns the pubkey to switch to.
  String openPeerDm(MeshPeer peer) {
    final pubkey = pubkeyForPeer(peer);
    _pubkeyByPeerId[peer.peerID] = pubkey;
    _peerIdByPubkey[pubkey] = peer.peerID;
    _nymByPubkey[pubkey] = peer.displayName;
    _classifyPeer(peer, pubkey);
    if (_meshPmPubkeys.add(pubkey)) _refreshMarkers();
    if (peer.nickname != null && peer.nickname!.isNotEmpty) {
      _app.upsertUserNym(pubkey, peer.nickname!);
    }
    _app.ensurePMConversation(pubkey, nym: peer.displayName);
    return pubkey;
  }

  void _onPeers(List<MeshPeer> peers) {
    if (_prekeysLocked || _gossipLocked) unawaited(_retryLockedStores());
    if (_pending.isNotEmpty) {
      final present = {for (final p in peers) p.peerID};
      for (final id in _pending.keys.toList()) {
        if (!present.contains(_pending[id]!.peerId)) _failover(id);
      }
    }
    for (final p in peers) {
      final pubkey = pubkeyForPeer(p);
      _pubkeyByPeerId[p.peerID] = pubkey;
      _peerIdByPubkey[pubkey] = p.peerID;
      _nymByPubkey[pubkey] = p.displayName;
      _classifyPeer(p, pubkey);
      if (p.carriesEvents && p.nostrLinkVerified) _carriedPms.add(pubkey);
      // Seed the nym so the PM header shows the peer's nickname before any message.
      if (p.nickname != null && p.nickname!.isNotEmpty) {
        _app.upsertUserNym(pubkey, p.nickname!);
      }
    }
    refreshReach();
  }

  /// Verified Nostr link means dual-transport; unlinked peers are mesh-only.
  void _classifyPeer(MeshPeer p, String pubkey) {
    final linked = p.nostrLinkVerified &&
        p.nostrPubkey != null &&
        p.nostrPubkey!.length == 64;
    if (linked) {
      _meshOnlyPmPubkeys.remove(pubkey);
    } else {
      _meshOnlyPmPubkeys.add(pubkey);
    }
  }

  void _onPublic(MeshPublicMessage msg) {
    // Validate the frame's channel name like the Nostr ingest, so peers can't file under impossible channels.
    final raw = (msg.channel == null || msg.channel!.isEmpty)
        ? kMeshNearbyChannel
        : (msg.channel!.startsWith('#')
            ? msg.channel!.substring(1)
            : msg.channel!);
    // Invalid names fall back to Nearby rather than being dropped.
    final sanitized = sanitizeChannelName(raw);
    final key = sanitized.isEmpty || sanitized == kLegacyMeshChannel
        ? kMeshNearbyChannel
        : sanitized;
    final channelName = key;
    if (_meshChannelKeys.add(key)) _refreshMarkers();
    final storageKey = '#$key';
    final isOwn = msg.senderPeerID == _service.myPeerID;
    if (!isOwn) {
      final fresh = !meshRecentChannels.contains(key);
      _channelMeshAt[key] = _clock();
      if (fresh) refreshReach();
    }
    final pubkey =
        isOwn ? _appState.selfPubkey : _pubkeyForPeerId(msg.senderPeerID);
    final m = Message(
      id: msg.messageId,
      author: isOwn ? _selfNym() : msg.senderNickname,
      pubkey: pubkey,
      content: msg.content,
      createdAt: msg.timestampMs ~/ 1000,
      ms: msg.timestampMs,
      isOwn: isOwn,
      channel: channelName,
      // The channel's Nostr kind, so reactions carry the same `k` as the relay copy.
      eventKind:
          isBluetoothMeshChannel(key) ? 20000 : channelWire(key).kind,
      deliveryStatus: DeliveryStatus.sent,
      viaMesh: true,
    );
    final before = _appState.messages[storageKey]?.length ?? 0;
    final landed = _app.ingestMeshChannelMessage(m, channelKey: storageKey);
    final after = _appState.messages[storageKey]?.length ?? 0;
    final vis = visibleMessagesFor(_appState, storageKey).length;
    MeshDiagnostics.instance.log(
        '#chan rx peer=${msg.senderPeerID} key=$storageKey store=$before→$after '
        'vis=$vis view=${_appState.view.kind == ViewKind.pm ? 'pm' : _appState.view.storageKey} own=$isOwn '
        '${landed ? 'LANDED' : 'DROPPED'}');
    if (landed && !isOwn) _maybeNotifyChannelMention(m, channelName);
  }

  bool _acksPrivate(MeshPrivateMessage msg) {
    final pubkey = _pubkeyForPeerId(msg.senderPeerID);
    if (_pmRefused(pubkey)) return false;
    if (RouteExchange.isFavoriteNotice(msg.content)) return true;
    final nym = _nymByPubkey[pubkey] ?? 'nym';
    final m = _pmMessage(
      id: msg.messageId,
      pubkey: pubkey,
      author: nym,
      content: msg.content,
      timestampMs: msg.timestampMs,
      isOwn: false,
    );
    return !_appState.isMessageFiltered(m);
  }

  bool _pmRefused(String pubkey) {
    final st = _appState;
    if (pubkey == st.selfPubkey) return false;
    if (st.blockedUsers.contains(pubkey)) return true;
    final scope = _ref.read(settingsProvider).acceptPMs;
    if (scope == 'disabled') return true;
    if (scope == 'friends' && !st.isFriend(pubkey)) return true;
    return false;
  }

  bool _favoriteNotice(MeshPrivateMessage msg) {
    if (!RouteExchange.isFavoriteNotice(msg.content)) return false;
    final binding = _service.verifyRouteBinding(msg.senderPeerID, msg.content);
    if (binding != null) {
      unawaited(_onRouteLink(MeshRouteLink(
          peerID: msg.senderPeerID, pubkey: binding.pubkey)));
    }
    return true;
  }

  static Map<String, String> _accountsIn(KeyValueStore kv) {
    try {
      final raw = kv.getString(StorageKeys.bitchatAccountPeers);
      final v = raw == null ? null : jsonDecode(raw);
      return v is Map ? v.map((k, e) => MapEntry('$k', '$e')) : {};
    } catch (_) {
      return {};
    }
  }

  static Map<String, (String, int)> _linkedNamesIn(KeyValueStore kv) {
    try {
      final raw = kv.getString(StorageKeys.bitchatAccountNames);
      final v = raw == null ? null : jsonDecode(raw);
      if (v is! Map) return {};
      final out = <String, (String, int)>{};
      v.forEach((k, e) {
        if (e is Map && e['n'] is String && e['at'] is int) {
          out['$k'] = (e['n'] as String, e['at'] as int);
        }
      });
      return out;
    } catch (_) {
      return {};
    }
  }

  static void restoreLinkedNames(KeyValueStore kv, AppStateNotifier app) {
    final bound = _accountsIn(kv);
    _linkedNamesIn(kv).forEach((pubkey, kept) {
      if (bound.containsKey(pubkey)) {
        app.noteTaggedName(pubkey, kept.$1, kept.$2);
      }
    });
  }

  Map<String, String> _bitchatAccounts() =>
      _accountsIn(_ref.read(keyValueStoreProvider));

  bool isBitchatAccountPeer(String pubkey) =>
      _bitchatAccounts().containsKey(pubkey.toLowerCase());

  Future<void> _noteBitchatAccount(String pubkey, String noiseHex,
      {String? nick, int at = 0}) async {
    final kv = _ref.read(keyValueStoreProvider);
    if (nick != null) {
      final names = {
        for (final e in _linkedNamesIn(kv).entries)
          e.key: {'n': e.value.$1, 'at': e.value.$2},
      };
      names[pubkey] = {'n': nick, 'at': at};
      try {
        await kv.setString(StorageKeys.bitchatAccountNames, jsonEncode(names));
      } catch (_) {}
    }
    final all = _bitchatAccounts();
    all[pubkey] = noiseHex;
    try {
      await kv.setString(StorageKeys.bitchatAccountPeers, jsonEncode(all));
    } catch (_) {}
  }

  @visibleForTesting
  Future<void> noteBitchatAccountForTest(String pubkey, String noiseHex) =>
      _noteBitchatAccount(pubkey, noiseHex);

  Future<bool> _onRouteLink(MeshRouteLink link) async {
    final peer = _service.peerById(link.peerID);
    final pk = link.pubkey.toLowerCase();
    if (peer == null || pk == _appState.selfPubkey) return false;
    final noise = peer.noisePublicKey;
    if (noise == null || noise.length != 32) return false;
    final noiseHex = _hex(noise);
    final meshKey = meshStablePubkeyForPeerId(link.peerID);
    final blocked = _appState.blockedUsers;
    if (blocked.contains(meshKey) || blocked.contains(pk)) return false;
    for (final other in _service.peers) {
      if (identical(other, peer) || !other.nostrLinkVerified) continue;
      if (other.nostrPubkey != pk) continue;
      final otherNoise = other.noisePublicKey;
      if (otherNoise == null || _hex(otherNoise) != noiseHex) return false;
    }
    final bound = _bitchatAccounts()[pk];
    if (bound != null && bound.isNotEmpty && bound != noiseHex) return false;
    if (peer.nostrLinkVerified &&
        peer.nostrPubkey != null &&
        peer.nostrPubkey != pk) {
      return false;
    }
    final viaAnnounce = peer.nostrLinkVerified && !peer.linkedByRoute;
    if (!_service.linkPeer(link.peerID, pk)) return false;
    final old = _pubkeyByPeerId[link.peerID];
    _pubkeyByPeerId[link.peerID] = pk;
    _peerIdByPubkey[pk] = link.peerID;
    _nymByPubkey[pk] = peer.displayName;
    _classifyPeer(peer, pk);
    if (_meshPmPubkeys.contains(meshKey) || old == meshKey) {
      _meshPmPubkeys.remove(meshKey);
      _meshPmPubkeys.add(pk);
      _meshOnlyPmPubkeys.remove(meshKey);
      _peerIdByPubkey.remove(meshKey);
      _app.movePmThread(meshKey, pk);
      _refreshMarkers();
    }
    final nick = peer.nickname;
    final named = nick != null && !isPlaceholderNym(nick);
    final at = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    if (named) _app.noteTaggedName(pk, nick, at);
    if (!viaAnnounce) {
      await _noteBitchatAccount(pk, noiseHex, nick: named ? nick : null, at: at);
    }
    if (link.viaRoute) await maybeSendRoute(link.peerID);
    return true;
  }

  bool _mutualDm(Iterable<String> pubkeys) {
    var mine = false;
    var theirs = false;
    for (final k in pubkeys) {
      for (final m in _appState.messages['pm-$k'] ?? const <Message>[]) {
        if (m.isSystemRow) continue;
        if (m.isOwn) {
          mine = true;
        } else {
          theirs = true;
        }
      }
    }
    return mine && theirs;
  }

  String? routePayload() {
    final signer = _routeSigner?.call();
    if (signer == null) return null;
    final id = _service.identity;
    return RouteExchange.sign(
      pubkeyHex: signer.pubkey,
      noisePublicKey: id.staticPublic,
      signingPublicKey: id.signingPublic,
      signer: signer.sign,
    );
  }

  Future<bool> maybeSendRoute(String peerID) async {
    final peer = _service.peerById(peerID);
    if (peer == null || peer.noisePublicKey == null) return false;
    if (_service.routeExchangeSent(peerID)) return false;
    final meshKey = meshStablePubkeyForPeerId(peerID);
    final linked = peer.nostrLinkVerified &&
            peer.nostrPubkey != null &&
            peer.nostrPubkey!.length == 64
        ? peer.nostrPubkey!.toLowerCase()
        : null;
    final keys = {
      meshKey,
      _pubkeyByPeerId[peerID] ?? meshKey,
      ?linked,
    };
    final st = _appState;
    if (keys.any(st.blockedUsers.contains)) return false;
    if (keys.any(_ghostPinnedPms.contains)) return false;
    final trusted = linked != null && st.isFriend(linked);
    if (!trusted && !_mutualDm(keys)) return false;
    final payload = routePayload();
    if (payload == null) return false;
    return _service.sendRouteExchange(peerID, payload);
  }

  void _onPrivate(MeshPrivateMessage msg) {
    if (_favoriteNotice(msg)) return;
    final pubkey = _pubkeyForPeerId(msg.senderPeerID);
    if (_pmRefused(pubkey)) return;
    final rx = BitchatReact.parse(msg.content);
    if (rx != null) {
      _app.takeBitchatReaction(
        id: 'dm:${msg.messageId.toUpperCase()}',
        pubkey: pubkey,
        createdAt: msg.timestampMs ~/ 1000,
        shortId: rx.shortId,
        emoji: rx.emoji,
        key: 'pm-$pubkey',
      );
      return;
    }
    // Mesh-only until a linked announce upgrades the peer, since a DM can precede its announce.
    final peer = _service.peerById(msg.senderPeerID);
    if (peer != null) {
      _classifyPeer(peer, pubkey);
    } else {
      _meshOnlyPmPubkeys.add(pubkey);
    }
    _pinIfGhosted(pubkey);
    if (_meshPmPubkeys.add(pubkey)) _refreshMarkers();
    final nym = _nymByPubkey[pubkey] ?? 'nym';
    if (nym.isNotEmpty && nym != 'nym') _app.upsertUserNym(pubkey, nym);
    final m = _pmMessage(
      id: msg.messageId,
      pubkey: pubkey,
      author: nym,
      content: msg.content,
      timestampMs: msg.timestampMs,
      isOwn: false,
    );
    final storeKey = 'pm-$pubkey';
    final before = _appState.messages[storeKey]?.length ?? 0;
    _app.ingestMeshPm(m, nym: nym);
    final after = _appState.messages[storeKey]?.length ?? 0;
    final vis = visibleMessagesFor(_appState, storeKey).length;
    MeshDiagnostics.instance
        .log('PM rx peer=${msg.senderPeerID} id=${_short(msg.messageId)} '
            'key=$storeKey store=$before→$after vis=$vis '
            'view=${_appState.view.storageKey} '
            '${after > before ? 'LANDED' : 'DROPPED'}');
    _notifyPm(
        pubkey: pubkey,
        nym: nym,
        body: msg.content,
        ts: msg.timestampMs,
        messageId: msg.messageId);
    // Ack immediately if this thread is on screen.
    final view = _appState.view;
    if (view.kind == ViewKind.pm && view.id.toLowerCase() == pubkey) {
      markMeshPmRead(pubkey);
    }
    unawaited(maybeSendRoute(msg.senderPeerID));
  }

  void _onReceipt(MeshReceipt receipt) {
    final late = _queuedAfterHold[receipt.messageId];
    if (late != null && late.$1 == receipt.fromPeerID) {
      _queuedAfterHold.remove(receipt.messageId);
      try {
        _ref.read(nostrControllerProvider).dropMeshOutboxEntry(late.$2);
      } catch (_) {}
    }
    final pending = _pending[receipt.messageId];
    if (pending != null && pending.peerId == receipt.fromPeerID) {
      _pending.remove(receipt.messageId)?.timer?.cancel();
      if (pending.queued) {
        try {
          _ref
              .read(nostrControllerProvider)
              .dropMeshOutboxEntry(pending.entry.localId);
        } catch (_) {}
      }
    }
    if (parseMeshKeepId(receipt.messageId) != null) {
      if (receipt.isRead) {
        _ref.read(chatToolsProvider).handleMeshKeep(
            receipt.messageId, _pubkeyForPeerId(receipt.fromPeerID));
      }
      return;
    }
    final onceId = parseMeshOnceReceiptId(receipt.messageId);
    if (onceId.isNotEmpty) {
      if (receipt.isRead &&
          _ref
              .read(onceStoreProvider)
              .markRemoteOpened(onceId, 'mesh:${receipt.fromPeerID}')) {
        _ref.read(onceRevisionProvider.notifier).state++;
      }
      return;
    }
    _app.applyReceipt(ReceiptInfo(
      messageId: receipt.messageId,
      receiptType: receipt.isRead ? 'read' : 'delivered',
      readerPubkey: _pubkeyForPeerId(receipt.fromPeerID),
    ));
  }

  void _onTyping(MeshTypingEvent e) {
    final pubkey = _pubkeyForPeerId(e.senderPeerID);
    final String storageKey;
    if (e.isDirect) {
      storageKey = 'pm-$pubkey';
    } else {
      final ch = (e.channel == null || e.channel!.isEmpty)
          ? kMeshNearbyChannel
          : (e.channel!.startsWith('#') ? e.channel!.substring(1) : e.channel!);
      final lower = ch.toLowerCase();
      storageKey =
          '#${lower == kLegacyMeshChannel ? kMeshNearbyChannel : lower}';
    }
    if (_appState.isPersonHidden(pubkey, e.nickname)) return;
    _app.setTyping(
      storageKey: storageKey,
      pubkey: pubkey,
      typing: e.isStart,
      nym: e.nickname,
    );
  }

  void _onReaction(MeshReactionEvent e) {
    if (e.emoji.isEmpty || e.targetId.isEmpty) return;
    if (e.toggle) {
      final reactor = _pubkeyForPeerId(e.senderPeerID);
      if (reactor == _appState.selfPubkey || e.packetId.isEmpty) return;
      _app.takeBitchatReaction(
        id: 'mesh:${e.packetId}',
        pubkey: reactor,
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        shortId: e.targetId,
        emoji: e.emoji,
        key: '#$kMeshNearbyChannel',
        nym: e.reactorNick,
      );
      return;
    }
    // Only react to a message we hold, canonicalized to its stored id.
    final existing = _app.messageById(e.targetId);
    if (existing == null) return;
    final pubkey = _pubkeyForPeerId(e.senderPeerID);
    // Never apply an inbound reaction as if it were ours.
    if (pubkey == _appState.selfPubkey) return;
    if (_appState.blockedUsers.contains(pubkey)) return;
    _app.applyReaction(
      messageId: existing.id,
      emoji: e.emoji,
      reactor: pubkey,
      removed: e.isRemove,
      reactorNym: e.reactorNick,
    );
  }

  BitchatReactTx get _bitchatTx =>
      BitchatReactTx(_ref.read(keyValueStoreProvider), _appState.selfPubkey);

  /// Sends an emoji reaction to [targetId] over the mesh.
  void sendReaction(ChatView view, String targetId, String emoji,
      {required bool remove, Message? row}) {
    if (view.kind == ViewKind.channel) {
      if (isBluetoothMeshChannel(view.id) || groupLocked(view)) return;
      unawaited(_service.sendChannelReaction(targetId, emoji, remove));
    } else if (view.kind == ViewKind.pm) {
      final peerId = peerIdForPubkey(view.id);
      if (peerId == null || row == null) return;
      if (!BitchatReact.isStrictReactionEmoji(emoji)) return;
      final tx = _bitchatTx;
      final entry = 'dm|${row.id}|$emoji';
      if (remove != tx.has(entry)) return;
      unawaited(_service
          .sendPrivateMessage(
              peerId, BitchatReact.encode(PmLogic.bitchatTargetId(row), emoji))
          .then((_) => tx.note(entry, !remove), onError: (_) {}));
    }
  }

  static final RegExp _stableIdRe = RegExp(r'^[0-9a-f]{32}$');

  String? bitchatMeshStableId(Message? m) {
    if (m == null || !_service.isRunning) return null;
    if (!isBluetoothMeshChannel(m.channel ?? '')) return null;
    final alias = m.meshAlias;
    if (alias != null && alias.isNotEmpty) return alias;
    if (m.viaMesh && _stableIdRe.hasMatch(m.id)) return m.id;
    return null;
  }

  void sendBitchatChannelReaction(
      String messageId, String stableId, String emoji,
      {required bool remove}) {
    if (!BitchatReact.isStrictReactionEmoji(emoji)) return;
    final tx = _bitchatTx;
    final entry = 'mesh|$messageId|$emoji';
    if (remove != tx.has(entry)) return;
    unawaited(_service
        .sendPublicMessage(BitchatReact.encode(stableId, emoji))
        .then((_) => tx.note(entry, !remove), onError: (_) {}));
  }

  /// Typing indicator for the active mesh view; the receiver expires it after ~5s.
  void sendTyping(ChatView view, bool start) {
    if (view.kind == ViewKind.channel) {
      if (groupLocked(view)) return;
      final ch = view.id.toLowerCase();
      unawaited(_service.sendTyping(
        channel: isBluetoothMeshChannel(ch) ? null : '#$ch',
        start: start,
      ));
    } else if (view.kind == ViewKind.pm) {
      final peerId = peerIdForPubkey(view.id);
      if (peerId != null) {
        unawaited(_service.sendTyping(toPeerID: peerId, start: start));
      }
    }
  }

  Future<void> _onFile(MeshFileReceived event) async {
    final sender = _pubkeyForPeerId(event.fromPeerID);
    if (event.isDirect && _pmRefused(sender)) return;
    if (!event.isDirect) {
      final ch = (event.channel == null || event.channel!.isEmpty)
          ? kMeshNearbyChannel
          : event.channel!;
      if (_appState.blockedUsers.contains(sender) ||
          _appState.isChannelBlockedKey(ch)) {
        return;
      }
    }
    final path = await _saveFile(event.fileName, event.bytes);
    if (path == null) return;
    if (event.isDirect) {
      final pubkey = _pubkeyForPeerId(event.fromPeerID);
      _meshPmPubkeys.add(pubkey);
      final nym = _nymByPubkey[pubkey] ?? 'nym';
      final m = _pmMessage(
        id: 'file-${DateTime.now().microsecondsSinceEpoch}',
        pubkey: pubkey,
        author: nym,
        content: '',
        timestampMs: DateTime.now().millisecondsSinceEpoch,
        isOwn: false,
      )
        ..localMediaPath = path
        ..localMediaMime = event.mimeType
        ..localMediaName = event.fileName;
      _app.ingestMeshPm(m, nym: nym);
      final note = parseMeshFileName(event.fileName, event.mimeType);
      _notifyPm(
          pubkey: pubkey,
          nym: nym,
          body: note != null
              ? plainLabel(note, tr)
              : (event.isImage ? '📷 Photo' : '📎 ${event.fileName}'),
          ts: m.timestamp);
    } else {
      final named = (event.channel == null || event.channel!.isEmpty)
          ? kMeshNearbyChannel
          : (event.channel!.startsWith('#')
              ? event.channel!.substring(1)
              : event.channel!);
      final channelName =
          named.toLowerCase() == kLegacyMeshChannel ? kMeshNearbyChannel : named;
      final key = channelName.toLowerCase();
      _meshChannelKeys.add(key);
      final pubkey = _pubkeyForPeerId(event.fromPeerID);
      final m = Message(
        id: 'file-${DateTime.now().microsecondsSinceEpoch}',
        author: event.senderNickname.isNotEmpty ? event.senderNickname : 'nym',
        pubkey: pubkey,
        content: '',
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        ms: DateTime.now().millisecondsSinceEpoch,
        isOwn: false,
        channel: channelName,
        eventKind: 20000,
        deliveryStatus: DeliveryStatus.sent,
        viaMesh: true,
      )
        ..localMediaPath = path
        ..localMediaMime = event.mimeType
        ..localMediaName = event.fileName;
      _app.ingestMeshChannelMessage(m, channelKey: '#$key');
    }
  }

  Message _pmMessage({
    required String id,
    required String pubkey,
    required String author,
    required String content,
    required int timestampMs,
    required bool isOwn,
  }) {
    return Message(
      id: id,
      author: author,
      pubkey: pubkey,
      content: content,
      createdAt: timestampMs ~/ 1000,
      ms: timestampMs,
      isOwn: isOwn,
      isPM: true,
      conversationKey: 'pm-$pubkey',
      conversationPubkey: pubkey,
      nymMessageId: id,
      eventKind: 1059,
      senderVerified: isOwn ? null : true,
      deliveryStatus: isOwn ? DeliveryStatus.sent : DeliveryStatus.delivered,
      viaMesh: true,
    );
  }

  void _refreshMarkers() {
    _ref.read(meshControllerProvider.notifier).refreshMarkers();
  }

  /// Routes a composer send for the active mesh [view].
  Future<void> sendFromComposer(ChatView view, String content,
      {String? threadRoot}) async {
    if (view.kind == ViewKind.channel) {
      if (groupLocked(view)) return;
      content = lineQuote(content);
      final echo = _app.sendLocal(content, threadRoot: threadRoot)
        ?..viaMesh = true;
      final channel = '#${view.id.toLowerCase()}';
      final meshId = await _service.sendPublicMessage(
        content,
        channel: isBluetoothMeshChannel(view.id) ? null : channel,
        timestampMs: echo?.ms,
      );
      echo?.meshAlias = meshId;
      // The echo stays; the round trip is deduped on ingest.
      _queueForNostr(
        kind: MeshOutboxKind.channel,
        target: view.id,
        content: content,
        threadRoot: threadRoot,
        echo: echo,
        meshMessageId: meshId,
      );
    } else if (view.kind == ViewKind.pm) {
      _pinIfGhosted(view.id);
      final peerId = peerIdForPubkey(view.id);
      if (peerId != null) content = lineQuote(content, short: true);
      if (peerId == null) {
        // Out of range: keep the local echo and queue for Nostr where allowed; for pinned peers this fails closed.
        final echo = _app.sendLocal(content, threadRoot: threadRoot)
          ?..viaMesh = true;
        _queueForNostr(
          kind: MeshOutboxKind.pm,
          target: view.id,
          content: content,
          threadRoot: threadRoot,
          echo: echo,
        );
        // Last resort: sealed copies to in-range peers to carry, the only path when neither side has internet.
        unawaited(_depositWithCouriers(view.id, content, echo));
        return;
      }
      final route = routeFor(view);
      final id = await _service.sendPrivateMessage(peerId, content);
      final echo = _app.sendLocal(content,
          nymMessageId: id, threadRoot: threadRoot)
        ?..viaMesh = true;
      unawaited(maybeSendRoute(peerId));
      if (route == MeshRoute.meshFirst) {
        _armFailover(
          peerId: peerId,
          id: id,
          target: view.id,
          content: content,
          threadRoot: threadRoot,
          echo: echo,
          queued: false,
        );
        return;
      }
      final queued = _queueForNostr(
        kind: MeshOutboxKind.pm,
        target: view.id,
        content: content,
        threadRoot: threadRoot,
        echo: echo,
        meshMessageId: id,
        nymMessageId: id,
        holdUntilMs:
            DateTime.now().add(failoverDelay).millisecondsSinceEpoch,
      );
      if (queued) {
        _armFailover(
          peerId: peerId,
          id: id,
          target: view.id,
          content: content,
          threadRoot: threadRoot,
          echo: echo,
          queued: true,
        );
      }
      if (!isMeshReachableNow(view.id)) {
        unawaited(_depositWithCouriers(view.id, content, echo));
      }
    }
  }

  final Map<String, _PendingFailover> _pending = {};

  bool _failoverBlocked(String pubkey) {
    if (_ghostPinnedPms.contains(pubkey.toLowerCase())) return true;
    try {
      return _ref.read(ghostModeProvider).enabled;
    } catch (_) {
      return true;
    }
  }

  void _armFailover({
    required String peerId,
    required String id,
    required String target,
    required String content,
    required String? threadRoot,
    required Message? echo,
    required bool queued,
  }) {
    if (echo == null || id.isEmpty || _failoverBlocked(target)) return;
    final owner = _appState.selfPubkey;
    final entry = MeshOutboxEntry(
      kind: MeshOutboxKind.pm,
      target: target,
      content: content,
      createdAtSec: echo.createdAt,
      localId: echo.id,
      threadRoot: threadRoot,
      meshMessageId: id,
      nymMessageId: id,
      owner: owner.isEmpty ? null : owner,
    );
    final pending =
        _PendingFailover(peerId: peerId, entry: entry, queued: queued);
    _pending.remove(id)?.timer?.cancel();
    _pending[id] = pending;
    pending.timer = Timer(failoverDelay, () => _expire(id));
  }

  void _expire(String id) {
    final p = _pending[id];
    if (p == null) return;
    if (!p.queued) {
      _failover(id);
      return;
    }
    _pending.remove(id);
    _queuedAfterHold[id] = (p.peerId, p.entry.localId);
    while (_queuedAfterHold.length > 256) {
      _queuedAfterHold.remove(_queuedAfterHold.keys.first);
    }
    if (_online) {
      try {
        unawaited(_ref.read(nostrControllerProvider).flushMeshOutbox());
      } catch (_) {}
    }
  }

  final Map<String, (String, String)> _queuedAfterHold = {};

  void _failover(String id) {
    final p = _pending.remove(id);
    if (p == null) return;
    p.timer?.cancel();
    if (_failoverBlocked(p.entry.target)) return;
    try {
      final ctl = _ref.read(nostrControllerProvider);
      if (p.queued) ctl.dropMeshOutboxEntry(p.entry.localId);
      unawaited(ctl.failoverMeshPm(p.entry).catchError((_) => false));
    } catch (_) {}
  }

  /// Seals an out-of-range DM to the peer's Noise key for couriers; ghosted senders and pinned conversations never deposit.
  Future<void> _depositWithCouriers(
      String pubkey, String content, Message? echo) async {
    final staticKeyHex = _noiseKeyHexForPubkey(pubkey);
    if (staticKeyHex == null) return;
    try {
      final payload = MeshService.privateMessagePayload(
        messageId: echo?.nymMessageId ?? echo?.id ?? '',
        content: content,
      );
      if (payload == null) return;
      final handed = await _service.depositWithCouriers(
        recipientStaticKeyHex: staticKeyHex,
        payload: payload,
      );
      MeshDiagnostics.instance.log('courier deposit for '
          '${_short(pubkey)}: $handed carrier(s)');
    } catch (_) {
      // Best-effort: a refused deposit leaves the message no worse off.
    }
  }

  /// Last Noise static key seen for a pubkey, or null if never met.
  String? _noiseKeyHexForPubkey(String pubkey) {
    for (final entry in _pubkeyByPeerId.entries) {
      if (entry.value.toLowerCase() != pubkey.toLowerCase()) continue;
      final hex = _service.noiseKeyHexForPeer(entry.key);
      if (hex != null && hex.length == 64) return hex;
    }
    return null;
  }

  /// Queues a mesh send for Nostr on reconnect, except ghost-pinned PMs, mesh-only peers, and sends made online.
  bool _queueForNostr({
    required MeshOutboxKind kind,
    required String target,
    required String content,
    required Message? echo,
    String? threadRoot,
    String? meshMessageId,
    String? nymMessageId,
    int holdUntilMs = 0,
  }) {
    if (echo == null) return false;
    if (_online) return false;
    if (kind == MeshOutboxKind.channel && isBluetoothMeshChannel(target)) {
      return false;
    }
    final id = target.toLowerCase();
    if (kind == MeshOutboxKind.pm) {
      if (_ghostPinnedPms.contains(id)) return false;
      if (_meshOnlyPmPubkeys.contains(id)) return false;
    } else if (_meshGroupKeys.contains(id)) {
      return false;
    }
    try {
      _ref.read(nostrControllerProvider).enqueueMeshOutbox(
            MeshOutboxEntry(
              kind: kind,
              target: target,
              content: content,
              // Replay with the original send time so the message keeps its place.
              createdAtSec: echo.createdAt,
              localId: echo.id,
              threadRoot: threadRoot,
              meshMessageId: meshMessageId,
              nymMessageId: nymMessageId,
              holdUntilMs: holdUntilMs,
            ),
          );
    } catch (_) {
      return false;
    }
    // Sign once so gateway and outbox publish identical bytes (same id); after enqueue so mining can't delay queueing.
    unawaited(_signAndOfferToGateways(
      kind: kind,
      target: target,
      content: content,
      echo: echo,
      threadRoot: threadRoot,
      meshMessageId: meshMessageId,
    ));
    return true;
  }

  Future<void> _signAndOfferToGateways({
    required MeshOutboxKind kind,
    required String target,
    required String content,
    required Message echo,
    String? threadRoot,
    String? meshMessageId,
  }) async {
    final signed = await _buildOutboxEvent(
      kind: kind,
      target: target,
      content: content,
      echo: echo,
      threadRoot: threadRoot,
      meshMessageId: meshMessageId,
    );
    if (signed == null) return;
    unawaited(_service.offerEvent(signed));
    // Gateways may publish sooner; the entry stays queued either way.
    await _askGateways(target, signed);
  }

  /// Channels only (a PM wrap would reveal who we talk to); null while ghosted, since it signs with the real key.
  Future<NostrEvent?> _buildOutboxEvent({
    required MeshOutboxKind kind,
    required String target,
    required String content,
    required Message echo,
    String? threadRoot,
    String? meshMessageId,
  }) async {
    if (kind != MeshOutboxKind.channel) return null;
    if (_ref.read(ghostModeProvider).enabled) return null;
    // No signed copy isn't a failure; the outbox replays it later.
    return _ref.read(nostrControllerProvider).buildMeshOutboxEvent(
          channelKey: target,
          content: content,
          createdAtSec: echo.createdAt,
          threadRoot: threadRoot,
          meshMessageId: meshMessageId,
          localId: echo.id,
        );
  }

  /// Asks every verified nearby peer to publish [event]; peers without internet decline.
  Future<void> _askGateways(String geohash, NostrEvent event) async {
    if (!_service.isRunning) return;
    if (_meshGroupKeys.contains(geohash.toLowerCase())) return;
    var asked = 0;
    for (final peer in _service.peers) {
      if (!peer.isVerified) continue;
      final ok = await _service.carryToGateway(
        gatewayPeerID: peer.peerID,
        geohash: geohash,
        event: event.toJson(),
      );
      if (ok) asked++;
    }
    if (asked > 0) {
      MeshDiagnostics.instance.log('asked $asked peer(s) to publish for us');
    }
  }

  /// Sniffs the real image MIME from magic bytes, since bitchat rejects mislabeled or unsupported types.
  static String _sniffMime(Uint8List b, String fallback) {
    if (b.length >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) {
      return 'image/jpeg';
    }
    if (b.length >= 8 &&
        b[0] == 0x89 &&
        b[1] == 0x50 &&
        b[2] == 0x4E &&
        b[3] == 0x47) {
      return 'image/png';
    }
    if (b.length >= 6 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46) {
      return 'image/gif';
    }
    if (b.length >= 12 &&
        b[0] == 0x52 &&
        b[1] == 0x49 &&
        b[2] == 0x46 &&
        b[3] == 0x46 &&
        b[8] == 0x57 &&
        b[9] == 0x45 &&
        b[10] == 0x42 &&
        b[11] == 0x50) {
      return 'image/webp';
    }
    return fallback;
  }

  Future<bool> sendKeep(String pubkey, String nid, bool kept) async {
    final peerId = peerIdForPubkey(pubkey);
    if (peerId == null) return false;
    await _service.sendReadReceipt(peerId, meshKeepId(nid, kept));
    return true;
  }

  Future<void> sendOnceOpened(String senderPubkey, String onceId) async {
    final peerId = peerIdForPubkey(senderPubkey);
    if (peerId == null) return;
    await _service.sendReadReceipt(peerId, meshOnceReceiptId(onceId));
  }

  bool fileFits(ChatView view, String fileName, String mimeType, Uint8List bytes) {
    if (view.kind == ViewKind.pm) {
      final peerId = peerIdForPubkey(view.id);
      return _service.fileFits(fileName, mimeType, bytes, peerID: peerId ?? '00');
    }
    return _service.fileFits(fileName, mimeType, bytes);
  }

  Future<bool> sendFileFromComposer(
    ChatView view,
    String fileName,
    String mimeTypeIn,
    Uint8List original,
  ) async {
    final bytes = await cleanMedia(original);
    final mimeType = _sniffMime(bytes, mimeTypeIn);
    if (groupLocked(view)) return false;
    if (!meshSizeCheck(bytes.length).ok || !fileFits(view, fileName, mimeType, bytes)) {
      return false;
    }
    final path = await _saveFile(fileName, bytes);
    if (view.kind == ViewKind.channel) {
      final name = view.id.toLowerCase();
      if (!await _service.sendFileBroadcast(fileName, mimeType, bytes)) {
        return false;
      }
      final m = Message(
        id: 'file-${DateTime.now().microsecondsSinceEpoch}',
        author: _selfNym(),
        pubkey: _appState.selfPubkey,
        content: '',
        createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
        ms: DateTime.now().millisecondsSinceEpoch,
        isOwn: true,
        channel: name,
        eventKind: 20000,
        deliveryStatus: DeliveryStatus.sent,
        viaMesh: true,
      )
        ..localMediaPath = path
        ..localMediaMime = mimeType
        ..localMediaName = fileName;
      _app.ingestMeshChannelMessage(m, channelKey: '#$name');
    } else if (view.kind == ViewKind.pm) {
      final peerId = peerIdForPubkey(view.id);
      final sentId = peerId == null
          ? 'file-${DateTime.now().microsecondsSinceEpoch}'
          : await _service.sendFileToPeer(
              peerId, _wireName(peerId, fileName, mimeType), mimeType, bytes);
      if (sentId == null) return false;
      final m = _pmMessage(
        id: sentId,
        pubkey: view.id,
        author: _selfNym(),
        content: '',
        timestampMs: DateTime.now().millisecondsSinceEpoch,
        isOwn: true,
      )
        ..localMediaPath = path
        ..localMediaMime = mimeType
        ..localMediaName = fileName;
      _app.ingestPMMessage(m);
    }
    return true;
  }

  String _wireName(String peerId, String fileName, String mimeType) {
    if (_service.takesLongText(peerId) ||
        (parseMeshFileName(fileName, mimeType)?.once ?? false)) {
      return fileName;
    }
    return privateMediaName(mimeType, const Uuid().v4()) ?? fileName;
  }

  void _notifyPm({
    required String pubkey,
    required String nym,
    required String body,
    required int ts,
    String messageId = '',
  }) {
    _ref.read(nostrControllerProvider).dispatchMeshNotification(
          title: nym,
          body: body,
          senderPubkey: pubkey,
          isMention: false,
          historyType: 'pm',
          route: pubkey,
          tsMs: ts,
          eventId:
              messageId.isNotEmpty ? messageId : 'mesh-pm-$ts-$pubkey',
        );
  }

  void _maybeNotifyChannelMention(Message m, String channelName) {
    final nym = _selfNym().toLowerCase();
    if (nym.isEmpty) return;
    if (_appState.isChannelHidden(channelName) ||
        _appState.isMessageFiltered(m)) {
      return;
    }
    final body = m.content.toLowerCase();
    if (!body.contains('@$nym') && !body.contains(nym)) return;
    _ref.read(nostrControllerProvider).dispatchMeshNotification(
          title: channelHashLabel(channelName),
          body: m.content,
          senderPubkey: m.pubkey,
          isMention: true,
          historyType: 'mention',
          route: channelName,
          tsMs: m.timestamp,
          eventId: 'mesh-mention-${m.id}',
          contextLabel: channelHashLabel(channelName),
        );
  }

  Future<String?> _saveFile(String fileName, Uint8List bytes) =>
      MeshFileStore.instance.save(fileName, bytes);
}

/// Exposes a peer's rich profile (avatar bytes) to the bridge.
typedef MeshProfileSink = void Function(String peerID, MeshProfile profile);
