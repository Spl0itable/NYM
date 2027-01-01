import 'dart:async';
import 'dart:convert';

import '../../services/storage/key_value_store.dart';
import '../i18n/i18n.dart';

class UnlockWaitException implements Exception {
  const UnlockWaitException(this.seconds);
  final int seconds;
  @override
  String toString() => unlockWaitText(seconds);
}

String unlockWaitText(int seconds) => seconds < 120
    ? tr('Too many tries. Wait {n} seconds.', {'n': seconds})
    : tr('Too many tries. Wait {n} minutes.', {'n': (seconds / 60).ceil()});

class UnlockGuard {
  UnlockGuard(this._kv, {this.slot = 'vault', int Function()? now, int Function()? steady})
      : _now = now ?? _wall,
        _steady = steady ?? _uptime;

  static const String storageKey = 'nym_unlock_guard';
  static const int free = 5;
  static const List<int> waits = [30, 60, 300, 900, 3600];

  final KeyValueStore _kv;
  final String slot;
  final int Function() _now;
  final int Function() _steady;
  int _held = 0;

  static final Stopwatch _watch = Stopwatch()..start();
  static int _wall() => DateTime.now().millisecondsSinceEpoch;
  static int _uptime() => _watch.elapsedMilliseconds;

  static int waitAfter(int fails) => fails < free
      ? 0
      : waits[fails - free < waits.length ? fails - free : waits.length - 1];

  Map<String, dynamic> _all() {
    try {
      final j = jsonDecode(_kv.getString(storageKey) ?? '{}');
      return j is Map<String, dynamic> ? j : {};
    } catch (_) {
      return {};
    }
  }

  ({int fails, int until}) _state() {
    final s = _all()[slot];
    int n(Object? v) => v is num && v.isFinite && v > 0 ? v.floor() : 0;
    return s is Map ? (fails: n(s['n']), until: n(s['u'])) : (fails: 0, until: 0);
  }

  Future<void> _write(Map<String, int> state) =>
      _kv.setString(storageKey, jsonEncode(_all()..[slot] = state));

  int get fails => _state().fails;

  int get waitSeconds {
    final s = _state();
    final full = waitAfter(s.fails) * 1000;
    if (full == 0) return 0;
    final now = _now();
    var left = s.until - now;
    if (left > full) {
      left = full;
      unawaited(_write({'n': s.fails, 'u': now + full}));
    }
    final steady = _held - _steady();
    if (steady > left) left = steady;
    return left > 0 ? (left / 1000).ceil() : 0;
  }

  Future<void> take() async {
    final wait = waitSeconds;
    if (wait > 0) throw UnlockWaitException(wait);
    final fails = _state().fails + 1;
    final ms = waitAfter(fails) * 1000;
    _held = ms > 0 ? _steady() + ms : 0;
    await _write({'n': fails, 'u': ms > 0 ? _now() + ms : 0});
  }

  Future<void> clear() async {
    _held = 0;
    if (_kv.getString(storageKey) != null) await _kv.remove(storageKey);
  }
}
