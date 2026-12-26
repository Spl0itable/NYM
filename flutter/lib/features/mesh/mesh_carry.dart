import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/constants/storage_keys.dart';
import '../../models/message.dart';
import '../../models/nostr_event.dart';
import '../../services/mesh/mesh_service.dart';
import '../../services/mesh/offline/mesh_event_codec.dart';
import '../../services/mesh/offline/mesh_notice.dart';
import '../../services/relay/publish_tap.dart';
import '../../services/relay/queued_sends.dart';
import '../../services/relay/relay_pool.dart';
import '../../services/storage/mesh_file_store.dart';
import '../../state/app_state.dart';
import '../../state/nostr_controller.dart';
import '../../state/settings_provider.dart';
import '../groups/wrap_outbox.dart' show WrapTier;
import '../i18n/i18n.dart';
import '../identity/panic_wipe.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import 'ghost_mode.dart';
import 'mesh_bridge.dart' show meshStablePubkeyForPeerId;
import 'mesh_channel.dart';
import 'mesh_controller.dart' show meshScreenOpenProvider;
import 'mesh_diagnostics.dart';

class MeshCarry {
  MeshCarry(this._ref, this.service, {required this.onChanged});

  static const int uplinkPerMinute = 90;
  static const int gatewayPeers = 8;
  static const Duration saveDelay = Duration(milliseconds: 1500);
  static const List<String> stores = ['events', 'notices', 'courier'];

  final Ref _ref;
  final MeshService service;
  final void Function() onChanged;

  final Set<String> _uplinked = {};
  final List<int> _uplinkAt = [];
  final Map<String, Subscription> _gateway = {};
  final Set<String> _due = {};
  final Set<String> hiddenNotices = {};
  Timer? _saveTimer;
  Timer? _retry;
  Timer? _tick;
  ProviderSubscription<bool>? _onlineSub;
  bool _disposed = false;

  AppState get _app => _ref.read(appStateProvider);
  NostrController get _ctl => _ref.read(nostrControllerProvider);
  bool get _ghost => _ref.read(ghostModeProvider).enabled;
  bool get online => _app.relayLinked;

  bool get gatewayOn => !_ref
      .read(keyValueStoreProvider)
      .getBool(StorageKeys.meshGatewayOff);

  void setGateway(bool on) {
    unawaited(_ref
        .read(keyValueStoreProvider)
        .setBool(StorageKeys.meshGatewayOff, !on));
    unawaited(service.announceNow());
    _gatewayTick();
    onChanged();
  }

  bool get coverOn =>
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.meshCover);

  Future<void> setCover(bool on) async {
    await _ref.read(keyValueStoreProvider).setBool(StorageKeys.meshCover, on);
    service.coverChanged();
    onChanged();
  }

  bool get boxOn =>
      _ref.read(keyValueStoreProvider).getBool(StorageKeys.meshBox);

  Future<void> setBox(bool on) async {
    await _ref.read(keyValueStoreProvider).setBool(StorageKeys.meshBox, on);
    service.events.becomeBox(on);
    unawaited(service.announceNow());
    onChanged();
  }

  int get carried => service.events.othersCount + service.couriers.length;

  int get helpers =>
      service.eventCarriers.where((p) => p.hasInternet).length;

  Future<void> start() async {
    service
      ..hasInternet = (() => gatewayOn && online)
      ..coverOn = (() => coverOn)
      ..boxOn = (() => boxOn)
      ..onNymEvent = _onEvent
      ..verifyCarried = _ctl.verifyMeshEvent
      ..refusesPeer = ((p) =>
          p.nostrPubkey != null && _app.blockedUsers.contains(p.nostrPubkey))
      ..onNoticeArrived = _onNotice
      ..onNotices = ((_) => onChanged())
      ..onStoreChanged = _save;
    service.events.becomeBox(boxOn);
    service.coverChanged();
    await _restore();
    if (_disposed) return;
    PublishTap.offer = offer;
    _onlineSub = _ref.listen<bool>(
        appStateProvider.select((s) => s.relayLinked), (_, linked) {
      unawaited(service.announceNow());
      if (linked) Timer(const Duration(seconds: 4), _uplinkAll);
      _gatewayTick();
    });
    _tick = Timer.periodic(const Duration(seconds: 15), (_) => _gatewayTick());
  }

  Future<void> dispose() async {
    _disposed = true;
    if (PublishTap.offer == offer) PublishTap.offer = null;
    _onlineSub?.close();
    _tick?.cancel();
    _retry?.cancel();
    for (final s in _gateway.values) {
      s.close();
    }
    _gateway.clear();
    if (_saveTimer != null) {
      _saveTimer!.cancel();
      _saveTimer = null;
      await _saveNow();
    }
  }

  void offer(NostrEvent ev, int tier) {
    if (_disposed ||
        tier == WrapTier.bulk ||
        _ghost ||
        !service.isRunning ||
        _uplinked.contains(ev.id) ||
        !MeshEventCodec.carriedKinds.contains(ev.kind)) {
      return;
    }
    final linked = online;
    if (linked) {
      final offline = service.eventCarriers.where((p) => !p.hasInternet);
      if (offline.isEmpty) return;
      final to = ev.kind == MeshEventCodec.kindWrap ? ev.tagValue('p') : null;
      if (to != null &&
          _app.users.containsKey(to) &&
          !offline.any((p) => p.nostrPubkey == to)) {
        return;
      }
    }
    unawaited(service.offerEvent(ev).then((n) {
      if (n > 0 && !linked) QueuedSends.instance.markOnMesh(ev.id);
    }, onError: (_) {}));
  }

  void _onEvent(NostrEvent ev) {
    if (_disposed) return;
    _ctl.receiveMeshEvent(ev);
    _uplink(ev);
    onChanged();
  }

  bool _uplink(NostrEvent ev) {
    final service = _ctl.relayService;
    if (_disposed || service == null || !online || !gatewayOn || _ghost) {
      return false;
    }
    if (_uplinked.contains(ev.id)) return false;
    final now = DateTime.now().millisecondsSinceEpoch;
    _uplinkAt.removeWhere((t) => now - t >= 60000);
    if (_uplinkAt.length >= uplinkPerMinute) {
      _retry ??= Timer(const Duration(seconds: 30), () {
        _retry = null;
        _uplinkAll();
      });
      return false;
    }
    _uplinkAt.add(now);
    _noteUplinked(ev.id);
    if (ev.kind == MeshEventCodec.kindWrap) {
      service.publishDmQueued(ev, tier: WrapTier.normal);
    } else {
      unawaited(service.pool.publish(ev));
    }
    MeshDiagnostics.instance.log('published a carried event');
    return true;
  }

  void _noteUplinked(String id) {
    _uplinked.add(id);
    while (_uplinked.length > 5000) {
      _uplinked.remove(_uplinked.first);
    }
  }

  void _uplinkAll() {
    if (_disposed) return;
    for (final r in service.events.rows.values.toList()) {
      if (!r.own) _uplink(r.event);
    }
  }

  void _gatewayTick() {
    if (_disposed) return;
    final nostr = _ctl.relayService;
    final want = <String>{};
    if (nostr != null &&
        service.isRunning &&
        online &&
        gatewayOn &&
        !_ghost) {
      final app = _app;
      for (final p in service.eventCarriers) {
        if (want.length >= gatewayPeers) break;
        final pk = p.nostrPubkey;
        if (p.hasInternet ||
            !p.nostrLinkVerified ||
            pk == null ||
            pk == app.selfPubkey ||
            app.blockedUsers.contains(pk)) {
          continue;
        }
        want.add(pk);
      }
    }
    for (final pk in _gateway.keys.toList()) {
      if (want.contains(pk) && !_gateway[pk]!.isClosed) continue;
      _gateway.remove(pk)?.close();
    }
    for (final pk in want) {
      if (_gateway.containsKey(pk)) continue;
      final sub = nostr!.subscribeForNearby(pk);
      _gateway[pk] = sub;
      sub.events.listen((ev) => unawaited(_carryDown(pk, ev)),
          onError: (_) {});
      MeshDiagnostics.instance
          .log('fetching messages for someone nearby without internet');
    }
  }

  Future<void> _carryDown(String pk, NostrEvent ev) async {
    if (_disposed ||
        ev.kind != MeshEventCodec.kindWrap ||
        ev.tagValue('p') != pk ||
        service.events.has(ev.id) ||
        !await _ctl.verifyMeshEvent(ev)) {
      return;
    }
    _noteUplinked(ev.id);
    if (await service.addCarriedEvent(ev)) onChanged();
  }

  ({bool own, String name, String pubkey}) authorOf(MeshNotice n) {
    if (service.ownsNotice(n)) {
      return (own: true, name: tr('You'), pubkey: _app.selfPubkey);
    }
    for (final p in service.peers) {
      final key = p.signingPublicKey;
      if (key == null || key.length != 32) continue;
      var same = true;
      for (var i = 0; i < 32; i++) {
        if (key[i] != n.authorKey[i]) same = false;
      }
      if (!same) continue;
      return (
        own: false,
        name: n.nickname.isEmpty ? p.displayName : n.nickname,
        pubkey: p.nostrLinkVerified && p.nostrPubkey != null
            ? p.nostrPubkey!
            : meshStablePubkeyForPeerId(p.peerID)
      );
    }
    return (
      own: false,
      name: n.nickname.isEmpty ? tr('Someone nearby') : n.nickname,
      pubkey: ''
    );
  }

  bool _hidden(MeshNotice n) {
    final a = authorOf(n);
    if (a.own) return false;
    return hiddenNotices.contains(n.idHex) ||
        _app.isPersonHidden(a.pubkey, n.nickname) ||
        _app.isMessageFiltered(Message(
          id: 'mesh-notice-${n.idHex}',
          author: n.nickname,
          pubkey: a.pubkey,
          content: n.content,
          createdAt: n.createdAt ~/ 1000,
          channel: kMeshNearbyChannel,
        ));
  }

  List<MeshNotice> get visibleNotices =>
      [for (final n in service.notices.list) if (!_hidden(n)) n];

  void hideNotice(String idHex) {
    hiddenNotices.add(idHex);
    onChanged();
  }

  static const Duration alertWindow = Duration(minutes: 5);
  static const int alertsPerWindow = 6;
  static const int alertsPerAuthor = 2;

  final List<({int at, String by})> _alerts = [];

  bool _mayAlert(MeshNotice n) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final by = base64Encode(n.authorKey);
    _alerts.removeWhere((a) => now - a.at >= alertWindow.inMilliseconds);
    if (_alerts.length >= alertsPerWindow ||
        _alerts.where((a) => a.by == by).length >= alertsPerAuthor) {
      return false;
    }
    _alerts.add((at: now, by: by));
    return true;
  }

  void _onNotice(MeshNotice n) {
    if (_disposed || n.isTombstone || !n.isUrgent || _hidden(n)) return;
    final a = authorOf(n);
    if (a.own || !_mayAlert(n)) return;
    final args = {'name': a.name, 'text': n.words};
    ToastCenter.instance.show(
      n.isSos
          ? tr('SOS from {name}: {text}', args)
          : tr('Urgent notice from {name}: {text}', args),
      kind: ToastKind.error,
      action: tr('Open'),
      onAction: () =>
          _ref.read(meshScreenOpenProvider.notifier).state = true,
    );
    _ctl.dispatchMeshNotification(
      title: n.isSos
          ? tr('SOS from {name}', {'name': a.name})
          : tr('Urgent notice from {name}', {'name': a.name}),
      body: n.words,
      senderPubkey: a.pubkey,
      isMention: true,
      historyType: 'mention',
      route: kMeshNearbyChannel,
      tsMs: n.createdAt,
      eventId: 'mesh-notice-${n.idHex}',
      contextLabel: kMeshNearbyLabel,
    );
  }

  Future<File> _file(String store) async =>
      File('${(await MeshFileStore.instance.directory()).path}/carry_$store');

  void _save(String store) {
    if (_disposed) return;
    _due.add(store);
    _saveTimer ??= Timer(saveDelay, () {
      _saveTimer = null;
      unawaited(_saveNow());
    });
    onChanged();
  }

  Future<void> _saveNow() async {
    final due = _due.toList();
    _due.clear();
    for (final store in due) {
      if (PanicWipe.inProgress) return;
      try {
        final rows = switch (store) {
          'events' => service.events.export(),
          'notices' => service.exportNotices(),
          _ => service.couriers.export(),
        };
        await MeshFileStore.instance.replace(await _file(store),
            Uint8List.fromList(utf8.encode(jsonEncode(rows))));
      } catch (_) {}
    }
  }

  Future<void> _restore() async {
    for (final store in stores) {
      try {
        final file = await _file(store);
        if (!file.existsSync()) continue;
        final rows =
            jsonDecode(utf8.decode(await MeshFileStore.instance.read(file.path)));
        switch (store) {
          case 'events':
            service.events.restore(rows);
          case 'notices':
            await service.restoreNotices(rows);
          default:
            service.couriers.restore(rows);
        }
      } catch (_) {}
    }
  }
}
