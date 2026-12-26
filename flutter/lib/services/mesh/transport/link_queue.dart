import 'dart:async';
import 'dart:collection';
import 'dart:typed_data';

class LinkQueue {
  LinkQueue(
    this._send, {
    this.onDead,
    this.gap = Duration.zero,
    this.timeout = const Duration(seconds: 4),
    this.retryDelays = const [
      Duration(milliseconds: 15),
      Duration(milliseconds: 40),
      Duration(milliseconds: 90),
      Duration(milliseconds: 180),
      Duration(milliseconds: 350),
    ],
    this.capacity = 512,
  });

  final Future<void> Function(Uint8List frame) _send;
  final void Function()? onDead;
  final Duration gap;
  final Duration timeout;
  final List<Duration> retryDelays;
  final int capacity;

  static const int lostBeforeDead = 3;

  final Queue<(Uint8List, Completer<void>)> _waiting = Queue();
  bool _busy = false;
  bool _closed = false;
  int _lost = 0;

  int get length => _waiting.length;

  Future<void> add(Uint8List frame) {
    if (_closed || _waiting.length >= capacity) return Future.value();
    final done = Completer<void>();
    _waiting.add((frame, done));
    if (!_busy) unawaited(_pump());
    return done.future;
  }

  void close() {
    _closed = true;
    while (_waiting.isNotEmpty) {
      _waiting.removeFirst().$2.complete();
    }
  }

  Future<void> _pump() async {
    _busy = true;
    while (!_closed && _waiting.isNotEmpty) {
      final (frame, done) = _waiting.removeFirst();
      final sent = await _deliver(frame);
      done.complete();
      if (_closed) break;
      _lost = sent ? 0 : _lost + 1;
      if (_lost >= lostBeforeDead) {
        close();
        onDead?.call();
        break;
      }
      if (gap > Duration.zero) await Future<void>.delayed(gap);
    }
    _busy = false;
  }

  Future<bool> _deliver(Uint8List frame) async {
    for (var i = 0;; i++) {
      try {
        await _send(frame).timeout(timeout);
        return true;
      } on TimeoutException {
        return false;
      } catch (_) {
        if (_closed || i >= retryDelays.length) return false;
        await Future<void>.delayed(retryDelays[i]);
        if (_closed) return false;
      }
    }
  }
}
