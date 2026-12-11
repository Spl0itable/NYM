import 'dart:async';

class SessionBans {
  SessionBans(this._now, this._release, this._hold);

  static const Duration ttl = Duration(minutes: 60);
  static const Duration _minWait = Duration(seconds: 1);

  final DateTime Function() _now;
  final void Function(List<String> urls) _release;
  final bool Function() _hold;
  final Map<String, DateTime> _at = {};
  Timer? _timer;
  bool _stopped = false;

  void note(String url) {
    if (_stopped) return;
    _at[url] = _now();
    _schedule();
  }

  void expire({bool all = false}) {
    if (_stopped || _at.isEmpty) return;
    if (_hold()) {
      _timer ??= Timer(ttl, _fire);
      return;
    }
    if (all) {
      _timer?.cancel();
      _timer = null;
    }
    final now = _now();
    final out = [
      for (final e in _at.entries)
        if (all || now.difference(e.value) >= ttl) e.key,
    ];
    for (final url in out) {
      _at.remove(url);
    }
    if (out.isNotEmpty) _release(out);
    _schedule();
  }

  void stop() {
    _stopped = true;
    _timer?.cancel();
    _timer = null;
  }

  void resume() {
    _stopped = false;
    _schedule();
  }

  void _fire() {
    _timer = null;
    expire();
  }

  void _schedule() {
    if (_stopped || _timer != null || _at.isEmpty) return;
    var first = _at.values.first;
    for (final at in _at.values) {
      if (at.isBefore(first)) first = at;
    }
    var wait = first.add(ttl).difference(_now());
    if (wait < _minWait) wait = _minWait;
    _timer = Timer(wait, _fire);
  }
}
