import 'dart:async';
import 'dart:math';

import 'package:bluetooth_low_energy/bluetooth_low_energy.dart';
import 'package:flutter/foundation.dart';

import '../mesh_constants.dart';
import 'bluetooth_name_repair.dart';
import 'link_queue.dart';
import 'mesh_transport.dart';

/// Production BLE transport running both GATT roles at once, bitchat's dual-role flood; frames are opaque here.
class BleMeshTransport
    implements MeshTransport, MeshLinkTransport, MeshLinkControl {
  /// [advertisedName] is our peerID; bitchat advertises it as the BLE device name.
  BleMeshTransport(
    String advertisedName, {
    CentralManager? central,
    PeripheralManager? peripheral,
    Random? random,
    DateTime Function()? now,
  })  : _advertisedNameString = advertisedName,
        _central = central ?? CentralManager(),
        _peripheral = peripheral ?? PeripheralManager(),
        _random = random ?? Random(),
        _now = now ?? DateTime.now;

  /// Diagnostic sink for the on-screen mesh log; null in tests.
  static void Function(String line)? debugLog;

  void _log(String line) => debugLog?.call('ble: $line');

  final CentralManager _central;
  final PeripheralManager _peripheral;
  final Random _random;
  final DateTime Function() _now;

  final UUID _serviceUuid = UUID.fromString(MeshConstants.serviceUuid);
  final UUID _characteristicUuid =
      UUID.fromString(MeshConstants.characteristicUuid);

  final _inbound = StreamController<MeshInboundFrame>.broadcast();
  final _links = StreamController<MeshLinkEvent>.broadcast();
  final _availabilityChanges =
      StreamController<MeshTransportAvailability>.broadcast();

  /// Fires on availability changes; iOS reports `unknown` at start and flips to `ready` later.
  Stream<MeshTransportAvailability> get availabilityChanged =>
      _availabilityChanges.stream;

  void _setAvailability(MeshTransportAvailability next) {
    if (next == _availability) return;
    _availability = next;
    if (!_availabilityChanges.isClosed) _availabilityChanges.add(next);
  }

  final List<StreamSubscription<dynamic>> _subs = [];

  /// Peripherals we are connected to as central, keyed by peer UUID.
  final Map<String, _CentralLink> _centralLinks = {};

  /// Centrals subscribed to our characteristic (peripheral role).
  final Map<String, _PeripheralLink> _subscribedCentrals = {};

  static const Duration watchInterval = Duration(seconds: 20);
  static const Duration quietRescan = Duration(seconds: 60);
  static const Duration linkedRescan = Duration(minutes: 8);
  static const Duration silentAfter = Duration(seconds: 75);
  static const Duration silentLimit = Duration(minutes: 4);
  static const Duration _stepTimeout = Duration(seconds: 8);
  static const Duration _shortTimeout = Duration(seconds: 3);

  Timer? _watch;
  DateTime? _scanStartedAt;
  int _epoch = 0;
  bool _serviceReady = false;
  final Map<String, DateTime> _heardAt = {};
  final Set<String> _lostWhileConnecting = {};
  final Set<String> _refreshing = {};
  final Set<String> _muted = {};
  final Map<String, DateTime> _callingUs = {};

  static const Duration _callGrace = Duration(seconds: 10);
  static const int _dialSpreadMs = 1200;

  bool _theyDialledUs(String id) {
    if (_subscribedCentrals.containsKey(id)) {
      final heard = _heardAt[id];
      return heard != null && _now().difference(heard) < silentAfter;
    }
    final since = _callingUs[id];
    return since != null && _now().difference(since) < _callGrace;
  }

  GATTCharacteristic? _localCharacteristic;

  MeshTransportAvailability _availability = MeshTransportAvailability.unknown;
  bool _started = false;

  /// Per-role active flags so repeated power-on events can't double-start; reset on power-off.
  bool _scanning = false;
  bool _advertising = false;

  /// Single-flight guards: overlapping bring-ups could advertise the service with an empty GATT.
  bool _centralStarting = false;
  bool _peripheralStarting = false;

  final String _advertisedNameString;

  @visibleForTesting
  static Advertisement meshAdvertisement({required UUID serviceUuid}) =>
      Advertisement(
        serviceUUIDs: [serviceUuid],
      );

  @visibleForTesting
  static bool acceptsDiscovered(Advertisement advertisement, UUID serviceUuid) =>
      advertisement.serviceUUIDs.isEmpty ||
      advertisement.serviceUUIDs.contains(serviceUuid);

  @override
  MeshTransportAvailability get availability => _availability;

  @override
  int get connectedLinkCount =>
      _centralLinks.length + _subscribedCentrals.length;

  @override
  Set<String> get linkIds =>
      {..._centralLinks.keys, ..._subscribedCentrals.keys};

  @override
  Stream<MeshInboundFrame> get inbound => _inbound.stream;

  @override
  Stream<MeshLinkEvent> get links => _links.stream;

  @override
  Future<MeshTransportAvailability> start() async {
    if (_started) return _availability;
    _started = true;
    _log(
        'start(): bringing up central+peripheral (peerID=$_advertisedNameString)');

    // Wire state listeners before awaiting authorize(), or iOS's early power-on event can be missed.
    _wireCentral();
    _wirePeripheral();

    _subs.add(_central.stateChanged.listen((e) {
      _setAvailability(_mapState(e.state));
      _log('central state → ${e.state.name}');
      if (e.state == BluetoothLowEnergyState.poweredOn) {
        unawaited(_beginCentral());
      } else {
        _scanning = false;
        _forgetCentralLinks();
      }
    }));
    // iOS peripheral role has its own state; advertising must start when the peripheral manager powers on.
    _subs.add(_peripheral.stateChanged.listen((e) {
      _log('peripheral state → ${e.state.name}');
      if (e.state == BluetoothLowEnergyState.poweredOn) {
        unawaited(_beginPeripheral());
      } else {
        _advertising = false;
        _serviceReady = false;
        _localCharacteristic = null;
        _forgetSubscribers();
      }
    }));

    try {
      await _central.authorize();
      await _peripheral.authorize();
    } catch (e) {
      // authorize() throws on platforms that grant implicitly.
      _log('authorize() threw (implicit-grant platform?): $e');
    }

    _setAvailability(_mapState(_central.state));
    _log('initial state: central=${_central.state.name} '
        'peripheral=${_peripheral.state.name} → ${_availability.name}');

    // A manager may already be powered on; the listener only covers future transitions.
    if (_central.state == BluetoothLowEnergyState.poweredOn) {
      await _beginCentral();
    }
    if (_peripheral.state == BluetoothLowEnergyState.poweredOn) {
      await _beginPeripheral();
    }
    if (_started) {
      _watch?.cancel();
      _watch = Timer.periodic(watchInterval, (_) => unawaited(tend()));
    }
    return _availability;
  }

  @override
  Future<void> stop() async {
    _started = false;
    _scanning = false;
    _advertising = false;
    _centralStarting = false;
    _peripheralStarting = false;
    _cooldownUntil.clear();
    _failStreak.clear();
    _connecting.clear();
    _epoch++;
    _watch?.cancel();
    _watch = null;
    _scanStartedAt = null;
    _serviceReady = false;
    _heardAt.clear();
    _muted.clear();
    _callingUs.clear();
    _lostWhileConnecting.clear();
    _log('stop(): tearing down radio');
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    final centrals = _centralLinks.values.toList();
    final subscribers = _subscribedCentrals.values.toList();
    _centralLinks.clear();
    _subscribedCentrals.clear();
    for (final link in centrals) {
      link.queue.close();
    }
    for (final link in subscribers) {
      link.queue.close();
    }
    try {
      await _central.stopDiscovery().timeout(_shortTimeout);
    } catch (_) {}
    await Future.wait([
      for (final link in centrals) _disconnect(link.peripheral),
      for (final link in subscribers) _disconnectCentral(link.central),
    ]);
    try {
      await _peripheral.stopAdvertising().timeout(_shortTimeout);
    } catch (_) {}
    try {
      await _peripheral.removeAllServices().timeout(_shortTimeout);
    } catch (_) {}
    _localCharacteristic = null;
  }

  @override
  Future<void> broadcast(Uint8List frame) => _write(frame);

  @override
  Future<void> broadcastExcept(Uint8List frame, String exceptLinkId) =>
      _write(frame, except: exceptLinkId);

  @override
  Future<void> sendTo(String linkId, Uint8List frame) =>
      _write(frame, only: linkId);

  Future<void> _write(Uint8List frame, {String? except, String? only}) {
    bool skip(String id) =>
        (except != null && id == except) || (only != null && id != only);
    return Future.wait([
      for (final e in _centralLinks.entries.toList())
        if (!skip(e.key)) e.value.queue.add(frame),
      for (final e in _subscribedCentrals.entries.toList())
        if (!skip(e.key)) e.value.queue.add(frame),
    ]);
  }

  @visibleForTesting
  static int usableFrame(int length) =>
      length <= 20 ? MeshLinkControl.unknownFrame : min(length, 512);

  @override
  int maxFrame(String linkId) {
    var size = MeshLinkControl.fullFrame;
    for (final m in [
      _centralLinks[linkId]?.maxFrame,
      _subscribedCentrals[linkId]?.maxFrame,
    ]) {
      if (m != null && m < size) size = m;
    }
    return size;
  }

  Future<void> _measureCentral(String id) async {
    final link = _centralLinks[id];
    if (link == null) return;
    try {
      link.maxFrame = usableFrame(await _central
          .getMaximumWriteLength(link.peripheral,
              type: GATTCharacteristicWriteType.withoutResponse)
          .timeout(_shortTimeout));
    } catch (_) {}
  }

  Future<void> _measureSubscriber(String id) async {
    final link = _subscribedCentrals[id];
    if (link == null) return;
    try {
      link.maxFrame = usableFrame(await _peripheral
          .getMaximumNotifyLength(link.central)
          .timeout(_shortTimeout));
    } catch (_) {}
  }

  Future<void> _disconnect(Peripheral peripheral) async {
    try {
      await _central.disconnect(peripheral).timeout(_shortTimeout);
    } catch (_) {}
  }

  Future<void> _disconnectCentral(Central central) async {
    try {
      await _peripheral.disconnect(central).timeout(_shortTimeout);
    } catch (_) {}
  }

  void _linkGone(String id) {
    if (_centralLinks.containsKey(id) || _subscribedCentrals.containsKey(id)) {
      return;
    }
    _heardAt.remove(id);
    _links.add(MeshLinkEvent(id, MeshLinkChange.disconnected));
  }

  void _forgetCentralLinks() {
    _epoch++;
    _cooldownUntil.clear();
    _failStreak.clear();
    final gone = Map.of(_centralLinks);
    _centralLinks.clear();
    for (final e in gone.entries) {
      e.value.queue.close();
      _linkGone(e.key);
    }
  }

  void _forgetSubscribers() {
    final gone = Map.of(_subscribedCentrals);
    _subscribedCentrals.clear();
    _muted.clear();
    _callingUs.clear();
    for (final e in gone.entries) {
      e.value.queue.close();
      _linkGone(e.key);
    }
  }

  @override
  Future<void> dropLink(String linkId) async {
    final link = _centralLinks.remove(linkId);
    if (link == null) return;
    link.queue.close();
    _log('dropping link $linkId');
    _noteLinkFailure(linkId);
    _linkGone(linkId);
    if (!_theyDialledUs(linkId)) await _disconnect(link.peripheral);
  }

  @override
  Future<void> dropRepeats(String linkId, Iterable<String> others) async {
    if (!_centralLinks.containsKey(linkId)) return;
    for (final id in others.toList()) {
      if (id == linkId || _subscribedCentrals.containsKey(id)) continue;
      if (!_centralLinks.containsKey(id)) continue;
      _log('peer on $linkId also held as $id; closing the older link');
      await dropLink(id);
    }
  }

  void _adoptSubscriber(String id, Central central) {
    _muted.remove(id);
    _callingUs.remove(id);
    _heardAt[id] = _now();
    _subscribedCentrals.remove(id)?.queue.close();
    final link = _PeripheralLink(central);
    link.queue = LinkQueue(
      (frame) async {
        final characteristic = _localCharacteristic;
        if (characteristic == null) return;
        await _peripheral.notifyCharacteristic(link.central, characteristic,
            value: frame);
      },
      onDead: () => _dropSubscriber(id),
    );
    _subscribedCentrals[id] = link;
    _log('central $id subscribed (peripheral role) — '
        '$connectedLinkCount link(s)');
    unawaited(_measureSubscriber(id).then((_) {
      if (_subscribedCentrals[id] == link) {
        _links.add(MeshLinkEvent(id, MeshLinkChange.connected));
      }
    }));
    Timer(const Duration(seconds: 2), () => unawaited(_measureSubscriber(id)));
  }

  void _dropSubscriber(String id) {
    final link = _subscribedCentrals.remove(id);
    if (link == null) return;
    _muted.add(id);
    link.queue.close();
    _log('central $id stopped answering');
    _linkGone(id);
    unawaited(_disconnectCentral(link.central));
  }

  @visibleForTesting
  Future<void> tend() async {
    if (!_started) return;
    if (_central.state == BluetoothLowEnergyState.poweredOn) {
      if (!_scanning) {
        await _beginCentral();
      } else {
        final since = _scanStartedAt;
        final due = connectedLinkCount == 0 ? quietRescan : linkedRescan;
        if (since != null && _now().difference(since) >= due) await _rescan();
      }
    }
    if (_started &&
        !_advertising &&
        _peripheral.state == BluetoothLowEnergyState.poweredOn) {
      await _beginPeripheral();
    }
    for (final id in _centralLinks.keys.toList()) {
      final silent = _now().difference(_heardAt[id] ?? _now());
      if (silent >= silentLimit) {
        _log('peer $id silent for ${silent.inSeconds}s');
        await dropLink(id);
      } else if (silent >= silentAfter) {
        await _refresh(id);
      }
    }
  }

  Future<void> _rescan() async {
    if (_centralStarting) return;
    try {
      await _central.stopDiscovery().timeout(_shortTimeout);
    } catch (_) {}
    _scanning = false;
    if (_started) await _beginCentral();
  }

  Future<void> _refresh(String id) async {
    final link = _centralLinks[id];
    if (link == null || !_refreshing.add(id)) return;
    try {
      final services =
          await _central.discoverGATT(link.peripheral).timeout(_stepTimeout);
      final characteristic = _findCharacteristic(services);
      if (characteristic == null) throw StateError('no mesh characteristic');
      await _central
          .setCharacteristicNotifyState(link.peripheral, characteristic,
              state: true)
          .timeout(_stepTimeout);
      if (_centralLinks[id] != link) return;
      link.characteristic = characteristic;
      _log('peer $id was quiet; subscribed again');
      _links.add(MeshLinkEvent(id, MeshLinkChange.connected));
    } catch (err) {
      _log('peer $id no longer answers: $err');
      if (_centralLinks[id] == link) await dropLink(id);
    } finally {
      _refreshing.remove(id);
    }
  }

  // Central role

  void _wireCentral() {
    _subs.add(_central.discovered.listen((e) => _onDiscovered(e)));
    _subs
        .add(_central.connectionStateChanged.listen(_onCentralConnectionState));
    try {
      _subs.add(_central.mtuChanged.listen(
          (e) => unawaited(_measureCentral(e.peripheral.uuid.toString()))));
    } catch (_) {}
    _subs.add(_central.characteristicNotified.listen((e) {
      if (e.characteristic.uuid != _characteristicUuid) return;
      _heardAt[e.peripheral.uuid.toString()] = _now();
      _inbound.add(MeshInboundFrame(
        data: Uint8List.fromList(e.value),
        linkId: e.peripheral.uuid.toString(),
      ));
    }));
  }

  Future<void> _beginCentral() async {
    if (_scanning || _centralStarting) return;
    _centralStarting = true;
    try {
      await _central
          .startDiscovery(serviceUUIDs: [_serviceUuid]).timeout(_stepTimeout);
      _scanning = true;
      _scanStartedAt = _now();
      _log('scanning for mesh service');
    } catch (e) {
      _log('startDiscovery failed: $e');
    } finally {
      _centralStarting = false;
    }
  }

  final Set<String> _connecting = {};

  /// Exponential per-peer cooldown after link failures so unlinkable peers don't churn the radio.
  final Map<String, DateTime> _cooldownUntil = {};
  final Map<String, int> _failStreak = {};

  static const Duration _cooldownBase = Duration(seconds: 4);
  // Kept short so a briefly unready peer doesn't look dead for long.
  static const Duration _cooldownMax = Duration(minutes: 1);

  /// Bounds on each connect / GATT-discovery step, since iOS provides none.
  static Duration get _connectTimeout =>
      defaultTargetPlatform == TargetPlatform.android
          ? const Duration(seconds: 35)
          : const Duration(seconds: 10);
  static const Duration _discoverTimeout = Duration(seconds: 8);

  void _noteLinkFailure(String id) {
    // Prune expired entries so rotating iOS peer UUIDs can't grow these maps unbounded.
    final now = _now();
    if (_cooldownUntil.length > 128) {
      _cooldownUntil.removeWhere((_, until) => now.isAfter(until));
      _failStreak.removeWhere((k, _) => !_cooldownUntil.containsKey(k));
    }
    final n = (_failStreak[id] ?? 0) + 1;
    _failStreak[id] = n;
    var shift = n - 1;
    if (shift > 10) shift = 10;
    final ms = ((_cooldownBase.inMilliseconds << shift)
                .clamp(0, _cooldownMax.inMilliseconds) *
            (0.6 + _random.nextDouble() * 0.8))
        .round();
    _cooldownUntil[id] = now.add(Duration(milliseconds: ms));
  }

  void _noteLinkSuccess(String id) {
    _failStreak.remove(id);
    _cooldownUntil.remove(id);
  }

  Future<void> _onDiscovered(DiscoveredEventArgs e) async {
    if (!acceptsDiscovered(e.advertisement, _serviceUuid)) return;
    final id = e.peripheral.uuid.toString();
    if (_centralLinks.containsKey(id) || _connecting.contains(id)) return;
    final until = _cooldownUntil[id];
    if (until != null && _now().isBefore(until)) return;
    if (_theyDialledUs(id)) return;
    _connecting.add(id);
    _lostWhileConnecting.remove(id);
    final epoch = _epoch;
    void stillOn() {
      if (!_started || epoch != _epoch) throw StateError('radio stopped');
    }

    _log('discovered peer $id (rssi ${e.rssi}) — connecting');
    try {
      await Future<void>.delayed(
          Duration(milliseconds: _random.nextInt(_dialSpreadMs)));
      stillOn();
      if (_theyDialledUs(id)) return;
      // iOS connect() has no timeout, so bound it or a stuck peer is never retried.
      await _central.connect(e.peripheral).timeout(_connectTimeout);
      stillOn();
      // Best-effort MTU bump; iOS throws UnsupportedError because Core Bluetooth negotiates MTU itself.
      try {
        await _central
            .requestMTU(e.peripheral, mtu: MeshConstants.desiredMtu)
            .timeout(_stepTimeout);
      } catch (err) {
        _log(
            'requestMTU unsupported (${err.runtimeType}); using negotiated MTU');
      }
      var services =
          await _central.discoverGATT(e.peripheral).timeout(_discoverTimeout);
      var characteristic = _findCharacteristic(services);
      if (characteristic == null) {
        // Retry once: iOS may surface the service before its characteristics populate.
        await Future<void>.delayed(const Duration(milliseconds: 400));
        services =
            await _central.discoverGATT(e.peripheral).timeout(_discoverTimeout);
        characteristic = _findCharacteristic(services);
      }
      if (characteristic == null) {
        // Log the peer's GATT to tell an empty GATT from a stale cache or UUID mismatch.
        final dump = services
            .map((s) => '${_shortUuid(s.uuid)}'
                '[${s.characteristics.map((ch) => _shortUuid(ch.uuid)).join(' ')}]')
            .join(' ');
        _log('peer $id has no mesh characteristic — dropping (backing off); '
            'gatt: ${dump.isEmpty ? '(no services)' : dump}');
        _noteLinkFailure(id);
        if (!_theyDialledUs(id)) await _disconnect(e.peripheral);
        return;
      }
      await _central
          .setCharacteristicNotifyState(e.peripheral, characteristic,
              state: true)
          .timeout(_stepTimeout);
      stillOn();
      if (_lostWhileConnecting.remove(id)) throw StateError('link went down');
      final link = _CentralLink(e.peripheral, characteristic);
      link.queue = LinkQueue(
        (frame) => _central.writeCharacteristic(
          link.peripheral,
          link.characteristic,
          value: frame,
          type: GATTCharacteristicWriteType.withoutResponse,
        ),
        gap: defaultTargetPlatform == TargetPlatform.iOS
            ? const Duration(milliseconds: 6)
            : Duration.zero,
        onDead: () => unawaited(dropLink(id)),
      );
      _centralLinks[id] = link;
      _heardAt[id] = _now();
      _noteLinkSuccess(id);
      await _measureCentral(id);
      if (_centralLinks[id] != link) return;
      Timer(const Duration(seconds: 2), () => unawaited(_measureCentral(id)));
      _log('linked to peer $id (central role) — $connectedLinkCount link(s)');
      _links.add(MeshLinkEvent(id, MeshLinkChange.connected, rssi: e.rssi));
    } catch (err) {
      _log('connect to $id failed: $err');
      _noteLinkFailure(id);
      if (_theyDialledUs(id)) {
        _log('$id is already linked from its side; leaving that link up');
      } else {
        unawaited(_disconnect(e.peripheral));
      }
    } finally {
      _connecting.remove(id);
    }
  }

  void _onCentralConnectionState(PeripheralConnectionStateChangedEventArgs e) {
    if (e.state == ConnectionState.disconnected) {
      final id = e.peripheral.uuid.toString();
      if (_connecting.contains(id)) _lostWhileConnecting.add(id);
      final link = _centralLinks.remove(id);
      if (link != null) {
        link.queue.close();
        _log('peer $id disconnected (central role)');
        _linkGone(id);
      }
    }
  }

  static String _shortUuid(UUID uuid) {
    final s = uuid.toString().replaceAll('-', '');
    return s.length > 8 ? s.substring(0, 8) : s;
  }

  GATTCharacteristic? _findCharacteristic(List<GATTService> services) {
    for (final service in services) {
      if (service.uuid != _serviceUuid) continue;
      for (final c in service.characteristics) {
        if (c.uuid == _characteristicUuid) return c;
      }
    }
    return null;
  }

  // Peripheral role

  void _wirePeripheral() {
    _subs.add(_peripheral.characteristicWriteRequested.listen((e) async {
      if (e.characteristic.uuid == _characteristicUuid) {
        final id = e.central.uuid.toString();
        _heardAt[id] = _now();
        if (_muted.contains(id)) _adoptSubscriber(id, e.central);
        _inbound.add(MeshInboundFrame(
          data: Uint8List.fromList(e.request.value),
          linkId: e.central.uuid.toString(),
        ));
      }
      try {
        await _peripheral.respondWriteRequest(e.request);
      } catch (_) {}
    }));
    _subs.add(_peripheral.characteristicNotifyStateChanged.listen((e) {
      if (e.characteristic.uuid != _characteristicUuid) return;
      final id = e.central.uuid.toString();
      if (e.state) {
        _adoptSubscriber(id, e.central);
      } else {
        final link = _subscribedCentrals.remove(id);
        if (link != null) {
          link.queue.close();
          _log('central $id unsubscribed (peripheral role)');
          _linkGone(id);
        }
      }
    }));
    // Android surfaces central connect/disconnect; other platforms throw.
    try {
      _subs.add(_peripheral.connectionStateChanged.listen((e) {
        final id = e.central.uuid.toString();
        if (e.state == ConnectionState.connected) {
          if (!_centralLinks.containsKey(id)) _callingUs[id] = _now();
        } else if (e.state == ConnectionState.disconnected) {
          _callingUs.remove(id);
          final link = _subscribedCentrals.remove(id);
          if (link != null) {
            link.queue.close();
            _linkGone(id);
          }
        }
      }));
      _subs.add(_peripheral.mtuChanged.listen(
          (e) => unawaited(_measureSubscriber(e.central.uuid.toString()))));
    } catch (_) {
      // connectionStateChanged is unsupported on this platform.
    }
  }

  Future<void> _beginPeripheral() async {
    if (_advertising || _peripheralStarting) return;
    _peripheralStarting = true;
    try {
      if (!_serviceReady) await _publishService();
      final advertisement = meshAdvertisement(serviceUuid: _serviceUuid);
      try {
        await _peripheral.startAdvertising(advertisement).timeout(_stepTimeout);
      } catch (err) {
        if (!'$err'.contains('error code: 3')) rethrow;
      }
      _advertising = _started;
      _log('advertising mesh service');
    } catch (e) {
      _log('startAdvertising failed: $e');
    } finally {
      _peripheralStarting = false;
    }
  }

  Future<void> _publishService() async {
    await BluetoothNameRepair().run().timeout(_stepTimeout, onTimeout: () {});
    await _peripheral.removeAllServices().timeout(_stepTimeout);
    final characteristic = GATTCharacteristic.mutable(
      uuid: _characteristicUuid,
      properties: [
        GATTCharacteristicProperty.read,
        GATTCharacteristicProperty.write,
        GATTCharacteristicProperty.writeWithoutResponse,
        GATTCharacteristicProperty.notify,
      ],
      permissions: [
        GATTCharacteristicPermission.read,
        GATTCharacteristicPermission.write,
      ],
      descriptors: [],
    );
    _localCharacteristic = characteristic;
    await _peripheral
        .addService(GATTService(
          uuid: _serviceUuid,
          isPrimary: true,
          includedServices: [],
          characteristics: [characteristic],
        ))
        .timeout(_stepTimeout);
    _serviceReady = true;
  }

  @override
  Future<void> openSystemSettings() async {
    try {
      await _central.showAppSettings();
    } catch (_) {
      try {
        await _peripheral.showAppSettings();
      } catch (_) {}
    }
  }

  MeshTransportAvailability _mapState(BluetoothLowEnergyState state) {
    switch (state) {
      case BluetoothLowEnergyState.poweredOn:
        return MeshTransportAvailability.ready;
      case BluetoothLowEnergyState.poweredOff:
        return MeshTransportAvailability.poweredOff;
      case BluetoothLowEnergyState.unauthorized:
        return MeshTransportAvailability.unauthorized;
      case BluetoothLowEnergyState.unsupported:
        return MeshTransportAvailability.unsupported;
      case BluetoothLowEnergyState.unknown:
        return MeshTransportAvailability.unknown;
    }
  }
}

class _CentralLink {
  _CentralLink(this.peripheral, this.characteristic);
  final Peripheral peripheral;
  GATTCharacteristic characteristic;
  late final LinkQueue queue;
  int maxFrame = MeshLinkControl.unknownFrame;
}

class _PeripheralLink {
  _PeripheralLink(this.central);
  final Central central;
  late final LinkQueue queue;
  int maxFrame = MeshLinkControl.unknownFrame;
}
