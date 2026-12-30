import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/constants/storage_keys.dart';
import 'tor_media.dart';
import 'tor_route.dart';

enum TorState { off, starting, ready, failing, unsupported }

class TorService {
  TorService({MethodChannel? channel, Duration? poll, Duration? idlePoll})
      : _channel = channel ?? const MethodChannel(channelName),
        _poll = poll ?? const Duration(seconds: 1),
        _idlePoll = idlePoll ?? const Duration(seconds: 20);

  static const String channelName = 'app.nymchat/tor';

  static final TorService instance = TorService();

  final MethodChannel _channel;
  final Duration _poll;
  final Duration _idlePoll;

  final ValueNotifier<TorState> state = ValueNotifier(TorState.off);

  void Function()? onReady;

  Timer? _timer;
  bool _wanted = false;
  int _run = 0;

  static Future<void> boot() async {
    HttpOverrides.global = NymHttpOverrides();
    try {
      final prefs = await SharedPreferences.getInstance();
      if (prefs.getString(StorageKeys.tor) == 'true') instance.start();
    } catch (_) {}
  }

  Future<bool> supported() async {
    try {
      return await _channel.invokeMethod<bool>('supported') ?? false;
    } catch (_) {
      return false;
    }
  }

  void start() {
    if (_wanted) return;
    _wanted = true;
    TorRoute.enable();
    state.value = TorState.starting;
    unawaited(_tick(++_run));
  }

  Future<void> stop() async {
    _wanted = false;
    _run++;
    _timer?.cancel();
    TorRoute.disable();
    state.value = TorState.off;
    unawaited(sweepTorMediaTemp());
    try {
      await _channel.invokeMethod<void>('stop');
    } catch (_) {}
  }

  Future<void> _tick(int run, {bool restart = false}) async {
    _timer?.cancel();
    Map<Object?, Object?>? now;
    try {
      now = await _channel
          .invokeMethod<Map<Object?, Object?>>(restart ? 'restart' : 'start')
          .timeout(const Duration(seconds: 10));
    } on MissingPluginException {
      now = null;
    } catch (_) {
      now = null;
    }
    if (run != _run || !_wanted) return;
    final port = now?['port'];
    switch (now?['state']) {
      case 'ready' when port is int && port > 0:
        final fresh = !TorRoute.ready || TorRoute.port != port;
        TorRoute.setReady(port, secret: now?['secret'] as String?);
        state.value = TorState.ready;
        if (fresh) onReady?.call();
      case 'unsupported':
        TorRoute.setWaiting();
        state.value = TorState.unsupported;
        return;
      case 'failing':
        TorRoute.setWaiting();
        state.value = TorState.failing;
      default:
        TorRoute.setWaiting();
        if (state.value != TorState.failing) state.value = TorState.starting;
    }
    _timer = Timer(state.value == TorState.ready ? _idlePoll : _poll,
        () => unawaited(_tick(run)));
  }

  Future<void> onForeground() async {
    if (!_wanted) return;
    unawaited(_dormant(false));
    final port = TorRoute.port;
    var dead = false;
    if (port != null) {
      try {
        (await Socket.connect(InternetAddress.loopbackIPv4, port,
                timeout: const Duration(seconds: 2)))
            .destroy();
      } catch (_) {
        dead = true;
      }
    }
    if (!_wanted) return;
    if (dead) TorRoute.setWaiting();
    await _tick(++_run, restart: dead);
  }

  void onBackground() {
    if (_wanted) unawaited(_dormant(true));
  }

  Future<void> _dormant(bool on) async {
    try {
      await _channel.invokeMethod<void>('dormant', on);
    } catch (_) {}
  }

  Future<void> wipe() async {
    await sweepTorMediaTemp();
    try {
      await _channel.invokeMethod<void>('wipe');
    } catch (_) {}
  }
}
