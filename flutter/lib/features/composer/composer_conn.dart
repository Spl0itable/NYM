import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/app_state.dart';
import '../../state/network_down.dart';
import '../mesh/mesh_controller.dart';

const int kConnNoticeGraceMs = 2000;
const int kConnNoticeHoldMs = 5000;

class ComposerConnStrings {
  const ComposerConnStrings._();

  static const String connecting =
      'Connecting… messages will send when connected';
  static const String offline =
      'Offline – messages will send when you reconnect';
  static const String mesh = 'Offline – sending over the Bluetooth mesh';
  static const String meshWaiting =
      'No mesh device in range — waiting for Bluetooth range.';
  static const String queued = 'Waiting to send';
  static const String offlineTip =
      'No internet. Relays reconnect on their own when the network is back.';
  static const String meshTip =
      'Nearby chats keep working over the Bluetooth mesh.';

  static Map<String, String> toJson() => {
        'connecting': connecting,
        'offline': offline,
        'mesh': mesh,
        'meshWaiting': meshWaiting,
      };

  static const Map<String, String> placeholders = {
    'connecting': '',
    'offline': offline,
    'mesh': mesh,
    'meshWaiting': meshWaiting,
  };

  static String forState(String state) => toJson()[state] ?? '';

  static String cueFor(String state) => placeholders[state] ?? '';
}

String composerConnState({
  required bool relayOpen,
  required bool meshCarries,
  bool meshLinked = true,
  required bool deviceOffline,
  required bool connectFailed,
}) {
  if (relayOpen) return '';
  if (meshCarries) return meshLinked ? 'mesh' : 'meshWaiting';
  if (deviceOffline || connectFailed) return 'offline';
  return 'connecting';
}

bool composerConnectFailedFor({
  required bool everConnected,
  required bool statusFailed,
}) =>
    everConnected || statusFailed;

class ConnNoticeGrace {
  ConnNoticeGrace({this.graceMs = kConnNoticeGraceMs, this.holdMs = kConnNoticeHoldMs});

  final int graceMs;
  final int holdMs;
  int? _since;
  bool _armed = false;
  int? _armedAt;
  String? _shownKey;

  bool get armed => _armed;

  int? get due => _since == null || _armed ? null : _since! + graceMs;

  int? get hideDue => _armed && _armedAt != null ? _armedAt! + holdMs : null;

  void restart() {
    _since = null;
    _armed = false;
    _armedAt = null;
    _shownKey = null;
  }

  void arm() {
    if (_since == null || _armed) return;
    _armed = true;
    _armedAt = _since! + graceMs;
    _shownKey = null;
  }

  String step(int t, String state, {bool restart = false}) {
    if (restart) this.restart();
    if (state.isEmpty) {
      this.restart();
      return '';
    }
    final since = _since ??= t;
    if (!_armed) {
      if (t - since < graceMs) return '';
      _armed = true;
      _armedAt = since + graceMs;
      _shownKey = state;
    } else {
      _armedAt ??= since + graceMs;
      if (_shownKey != null && _shownKey != state) _armedAt = t;
      _shownKey = state;
    }
    return t - _armedAt! < holdMs ? state : '';
  }
}

class ConnNoticeGate extends StateNotifier<int> with WidgetsBindingObserver {
  ConnNoticeGate(this._now) : super(0) {
    try {
      WidgetsBinding.instance.addObserver(this);
      _observing = true;
    } catch (_) {}
  }

  final int Function() _now;
  final ConnNoticeGrace grace = ConnNoticeGrace();
  bool _observing = false;
  bool _away = false;
  bool _open = true;
  bool _everConnected = false;

  bool get everConnected => _everConnected;

  void noteRelays(bool open) {
    if (open) _everConnected = true;
  }

  int now() => _now();

  String show(String state) {
    final was = grace.armed;
    final shown = grace.step(_now(), state);
    if (!was && grace.armed) scheduleMicrotask(_bump);
    return shown;
  }

  void _bump() {
    if (mounted) state = state + 1;
  }

  void track(bool open) {
    _open = open;
    grace.step(_now(), open ? '' : 'connecting');
  }

  void elapse(int due) {
    if (grace.due == due) {
      grace.arm();
    } else if (grace.hideDue != due) {
      return;
    }
    state = state + 1;
  }

  void restart() {
    grace.step(_now(), _open ? '' : 'connecting', restart: true);
    state = state + 1;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      _away = true;
    } else if ((state == AppLifecycleState.inactive ||
            state == AppLifecycleState.resumed) &&
        _away) {
      _away = false;
      restart();
    }
  }

  @override
  void dispose() {
    if (_observing) WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

final Provider<int Function()> connNoticeClockProvider =
    Provider<int Function()>((ref) {
  final watch = Stopwatch()..start();
  return () => watch.elapsedMilliseconds;
});

final StateNotifierProvider<ConnNoticeGate, int> connNoticeGateProvider =
    StateNotifierProvider<ConnNoticeGate, int>((ref) {
  final gate = ConnNoticeGate(ref.watch(connNoticeClockProvider));
  ref.listen<bool>(
      appStateProvider
          .select((s) => s.selfPubkey.isEmpty || s.relayLinked),
      (_, open) => gate.track(open),
      fireImmediately: true);
  ref.listen<bool>(appStateProvider.select((s) => s.relayLinked),
      (_, open) => gate.noteRelays(open),
      fireImmediately: true);
  return gate;
});

class ConnNoticeTimer {
  Timer? _timer;
  int? _due;

  void wait(ConnNoticeGate gate, bool Function() alive) {
    final hide = gate.grace.hideDue;
    final due = gate.grace.due ?? (hide != null && hide > gate.now() ? hide : null);
    if (due == _due && (_timer?.isActive ?? false)) return;
    cancel();
    _due = due;
    if (due == null) return;
    final left = due - gate.now();
    _timer = Timer(Duration(milliseconds: left < 0 ? 0 : left), () {
      _timer = null;
      if (alive()) gate.elapse(due);
    });
  }

  void cancel() {
    _timer?.cancel();
    _timer = null;
    _due = null;
  }
}

final Provider<String> composerConnCueProvider = Provider<String>((ref) {
  if (ref.watch(appStateProvider.select((s) => s.relayLinked))) return '';
  ref.watch(connNoticeGateProvider);
  final gate = ref.read(connNoticeGateProvider.notifier);
  if (!gate.grace.armed) return '';
  final view = ref.watch(appStateProvider.select((s) => s.view));
  final mesh = ref.watch(meshControllerProvider);
  final bridge = ref.read(meshControllerProvider.notifier).bridge;
  final state = composerConnState(
    relayOpen: false,
    meshCarries: bridge?.shouldSendOverMesh(view) ?? false,
    meshLinked: mesh.linkCount > 0,
    deviceOffline: ref.watch(networkDownProvider),
    connectFailed: composerConnectFailedFor(
        everConnected: gate.everConnected, statusFailed: false),
  );
  return state == 'connecting' ? '' : state;
});

final Provider<bool> connOfflineProvider = Provider<bool>((ref) {
  if (!ref.watch(networkDownProvider)) return false;
  if (ref.watch(appStateProvider.select((s) => s.relayLinked))) return false;
  ref.watch(connNoticeGateProvider);
  return ref.read(connNoticeGateProvider.notifier).grace.armed;
});
