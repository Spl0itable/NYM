import 'dart:async';
import 'dart:convert';
import 'dart:math';

abstract interface class CoverSender {
  bool get coverViaProxy;
  bool get coverReady;
  int sendCover(String frame);
}

class CoverTraffic {
  CoverTraffic({
    required bool Function() enabled,
    required this._pool,
    required this._groupSizes,
    required this._deposit,
    Random? random,
    DateTime Function()? now,
  })  : _enabled = enabled,
        _random = random ?? Random.secure(),
        _now = now ?? DateTime.now;

  static const int meanMs = 45000;
  static const int minMs = 4000;
  static const int maxMs = 180000;
  static const int directSlowdown = 3;
  static const List<List<int>> defaultBursts = [
    [2009, 2226, 7492],
    [2009, 2226, 7492],
    [2097, 2314, 7580],
  ];
  static const int groupFrame = 7492;
  static const int burstMax = 12;
  static const int burstMemory = 20;
  static const int burstGapMs = 1500;
  static const int minFrame = 200;
  static const int maxFrame = 60000;

  static void Function(int size)? onSent;

  final bool Function() _enabled;
  final Object? Function() _pool;
  final List<int> Function() _groupSizes;
  final Future<void> Function(String pad) _deposit;
  final Random _random;
  final DateTime Function() _now;
  final List<List<int>> bursts = [];
  DateTime? _notedAt;
  Timer? _timer;
  bool _disposed = false;

  bool get armed => _timer != null;

  static const String _alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  static String pad(int n, Random random) => String.fromCharCodes([
        for (var i = 0; i < n; i++) _alphabet.codeUnitAt(random.nextInt(64))
      ]);

  static String poolFrame(int size, Random random) {
    const head = '["COVER","', tail = '"]';
    return '$head${pad(max(0, size - head.length - tail.length), random)}$tail';
  }

  static String relayFrame(String id, int size, Random random) =>
      jsonEncode([
        'REQ',
        id,
        {
          'ids': [
            for (var i = 0; i < max(1, ((size - 40) / 67).round()); i++)
              _hex(32, random)
          ],
          'limit': 1,
        }
      ]);

  static String _hex(int n, Random random) => [
        for (var i = 0; i < n; i++)
          random.nextInt(256).toRadixString(16).padLeft(2, '0')
      ].join();

  static int nextDelayMs(double r) =>
      (-log(1 - r) * meanMs).round().clamp(minMs, maxMs);

  static List<int> burstFrom(
      List<List<int>> learned, double r, List<int> groupSizes, double r2) {
    if (learned.isNotEmpty && r < 0.7) {
      return List.of(learned[(r / 0.7 * learned.length).floor()]);
    }
    if (groupSizes.isNotEmpty && r2 < 0.4) {
      final n = groupSizes[(r2 / 0.4 * groupSizes.length).floor()];
      return List.filled(n.clamp(2, burstMax), groupFrame);
    }
    return List.of(defaultBursts[(r2 * defaultBursts.length).floor()]);
  }

  void start() {
    _disposed = false;
    onSent = note;
    arm();
  }

  void arm() {
    _timer?.cancel();
    _timer = null;
    if (_disposed || !_enabled()) return;
    final pool = _pool();
    final slow = pool is CoverSender && !pool.coverViaProxy;
    _timer = Timer(
        Duration(
            milliseconds: nextDelayMs(_random.nextDouble()) *
                (slow ? directSlowdown : 1)), () async {
      _timer = null;
      try {
        await burst();
      } catch (_) {}
      arm();
    });
  }

  void note(int size) {
    if (!armed || size < minFrame || size > maxFrame) return;
    final at = _now();
    final last = _notedAt;
    if (bursts.isNotEmpty &&
        last != null &&
        at.difference(last).inMilliseconds < burstGapMs) {
      if (bursts.last.length < burstMax) bursts.last.add(size);
    } else {
      bursts.add([size]);
      if (bursts.length > burstMemory) bursts.removeAt(0);
    }
    _notedAt = at;
  }

  Future<int> burst() async {
    final pool = _pool();
    if (_disposed || pool is! CoverSender || !pool.coverReady) return 0;
    final sizes = burstFrom(
        bursts, _random.nextDouble(), _groupSizes(), _random.nextDouble());
    final viaProxy = pool.coverViaProxy;
    final id = _hex(6, _random);
    for (final size in sizes) {
      pool.sendCover(viaProxy
          ? poolFrame(size, _random)
          : relayFrame(id, size, _random));
      await Future<void>.delayed(
          Duration(milliseconds: 5 + _random.nextInt(40)));
    }
    if (viaProxy) {
      final size = sizes.fold<int>(0, (a, b) => a + b) - sizes.last;
      Timer(Duration(milliseconds: 4000 + _random.nextInt(1000)), () {
        if (_disposed || !_enabled()) return;
        unawaited(_deposit(pad(min(size, maxFrame), _random))
            .catchError((_) {}));
      });
    } else {
      Timer(Duration(milliseconds: 5000 + _random.nextInt(15000)), () {
        if (!_disposed) pool.sendCover(jsonEncode(['CLOSE', id]));
      });
    }
    return sizes.length;
  }

  void stop() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
    if (onSent == note) onSent = null;
  }
}
