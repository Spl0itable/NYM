import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import '../../core/crypto/gift_wrap.dart' show bitchatNow, randomNow;
import '../../core/crypto/keys.dart';
import '../../core/crypto/pq.dart' show b64uEncode;
import '../../core/crypto/pq_day.dart' show pq3Prefix;
import '../../core/crypto/schnorr.dart';
import '../../models/nostr_event.dart';

typedef CoverSelfWrap = Future<NostrEvent?> Function(
    UnsignedEvent rumor, String form);

class CoverShape {
  const CoverShape(this.frame, this.length, this.form,
      {this.self = false, this.to = 0});

  static CoverShape? of(NostrEvent e, int frame, String? self) {
    if (e.kind != 1059 ||
        e.tags.any((t) => t.isEmpty || (t[0] != 'p' && t[0] != 'expiration'))) {
      return null;
    }
    final p = e.tagValue('p');
    if (p == null) return null;
    final form = _dayForm.stringMatch(e.content) ??
        const ['v2:', 'pq1.', 'pq2.']
            .firstWhere(e.content.startsWith, orElse: () => '');
    return CoverShape(frame, e.content.length, form, self: p == self, to: p);
  }

  static final RegExp _dayForm = RegExp(r'^pq3\.\d+\.');

  bool get dayKeyed => form.startsWith(pq3Prefix);

  CoverShape onDay(int day) {
    final next = '$pq3Prefix$day.';
    final more = next.length - form.length;
    return CoverShape(frame + more, length + more, next, self: self, to: to);
  }

  final int frame;
  final int length;
  final String form;
  final bool self;
  final Object to;

  static const int _pqHead = 1456;
  static const int _kemCt = 1088;

  static String? _nip44(int n, Random random) {
    for (var pad = 0; pad < 3; pad++) {
      final size = n ~/ 4 * 3 - pad;
      if (size < 99 || (size - 67) % 32 != 0) continue;
      return base64.encode(_bytes(size, random)..[0] = 2);
    }
    return null;
  }

  static Uint8List _bytes(int n, Random random) =>
      Uint8List.fromList([for (var i = 0; i < n; i++) random.nextInt(256)]);

  String? filler(Random random) {
    String raw(int n) => b64uEncode(_bytes(n, random));
    String? out;
    if (form == '') {
      out = _nip44(length, random);
    } else if (form == 'v2:') {
      out = '$form${raw((length - 3) * 3 ~/ 4)}';
    } else if (length > _pqHead) {
      final left = length - _pqHead + 4 - form.length;
      final rest = form == 'pq1.' ? _nip44(left, random) : raw(left * 3 ~/ 4);
      if (rest != null) out = '$form${raw(_kemCt)}.$rest';
    }
    return out != null && out.length == length ? out : null;
  }

  static int _padded(int len) {
    if (len <= 32) return 32;
    final next = 1 << (len - 1).bitLength;
    final chunk = next <= 256 ? 32 : next ~/ 8;
    return chunk * ((len - 1) ~/ chunk + 1);
  }

  static int _sealed(String form, int len) {
    final inner = ((67 + _padded(len)) / 3).ceil() * 4;
    if (form == '') return inner;
    return _pqHead -
        4 +
        form.length +
        (form == 'pq1.' ? inner : ((inner + 16) * 4 / 3).ceil());
  }

  static final String _h64 = '0' * 64;
  static final int _rumorJson = jsonEncode({
    'id': _h64,
    'pubkey': _h64,
    'created_at': 1700000000,
    'kind': CoverTraffic.decoyKind,
    'tags': const <Object>[],
    'content': '',
  }).length;
  static final int _sealJson = jsonEncode(NostrEvent(
    id: _h64,
    pubkey: _h64,
    createdAt: 1700000000,
    kind: 13,
    tags: const [],
    content: '',
    sig: _h64 + _h64,
  ).toJson())
      .length;

  int get noteLength {
    if (form == 'v2:') return 0;
    for (var len = 256; len <= 32768; len = _padded(len + 1)) {
      if (len <= _rumorJson) continue;
      final n = _sealed(form, _sealJson + _sealed(dayKeyed ? 'pq2.' : form, len));
      if (n == length) return len - _rumorJson;
      if (n > length) return 0;
    }
    return 0;
  }
}

abstract interface class CoverSender {
  bool get coverViaProxy;
  bool get coverReady;
  int sendCover(String frame, {bool self = false});
}

class CoverTraffic {
  CoverTraffic({
    required bool Function() enabled,
    required this._pool,
    required this._groupSizes,
    required this._deposit,
    required this._publish,
    required this._wrapSelf,
    String? Function()? self,
    int Function()? expiresIn,
    int Function()? waiting,
    int? Function()? day,
    Random? random,
    DateTime Function()? now,
  })  : _enabled = enabled,
        _self = self ?? (() => null),
        _expiresIn = expiresIn ?? (() => 0),
        _waiting = waiting ?? (() => 0),
        _day = day ?? (() => null),
        _random = random ?? Random.secure(),
        _now = now ?? DateTime.now;

  static const int meanMs = 45000;
  static const int minMs = 4000;
  static const int maxMs = 180000;
  static const int directSlowdown = 3;
  static const double relayShare = 1 / 3;
  static const Duration selfGap = Duration(minutes: 10);
  static const int decoyKind = 69421;
  static const List<List<CoverShape>> defaultBursts = [
    [
      CoverShape(2009, 1579, 'v2:'),
      CoverShape(2226, 1796, ''),
      CoverShape(7492, 7062, 'pq2.', self: true, to: 1),
    ],
    [
      CoverShape(7492, 7062, 'pq2.'),
      CoverShape(7492, 7062, 'pq2.', self: true, to: 1),
    ],
    [
      CoverShape(2097, 1667, 'v2:'),
      CoverShape(2314, 1884, ''),
      CoverShape(7580, 7150, 'pq2.', self: true, to: 1),
    ],
  ];
  static const int burstMax = 12;
  static const int burstMemory = 20;
  static const int burstGapMs = 1500;
  static const int minFrame = 200;
  static const int maxFrame = 60000;

  static void Function(NostrEvent event, int size)? onSent;

  final bool Function() _enabled;
  final Object? Function() _pool;
  final List<int> Function() _groupSizes;
  final Future<void> Function(String pad) _deposit;
  final void Function(NostrEvent event) _publish;
  final CoverSelfWrap _wrapSelf;
  final String? Function() _self;
  final int Function() _expiresIn;
  final int Function() _waiting;
  final int? Function() _day;
  final Random _random;
  final DateTime Function() _now;
  final List<List<CoverShape>> bursts = [];
  final List<String> _peers = [];
  DateTime? _selfAt;
  bool _sending = false;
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

  static int nextDelayMs(double r) =>
      (-log(1 - r) * meanMs).round().clamp(minMs, maxMs);

  static List<CoverShape> burstFrom(List<List<CoverShape>> learned, double r,
      List<int> groupSizes, double r2) {
    if (learned.isNotEmpty && r < 0.7) {
      return List.of(learned[(r / 0.7 * learned.length).floor()]);
    }
    if (groupSizes.isNotEmpty && r2 < 0.4) {
      final n = groupSizes[(r2 / 0.4 * groupSizes.length).floor()];
      return [
        for (var i = 0; i < n.clamp(2, burstMax); i++)
          CoverShape(7492, 7062, 'pq2.', to: i)
      ];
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

  void note(NostrEvent event, int size) {
    if (!armed || _sending || size < minFrame || size > maxFrame) return;
    final shape = CoverShape.of(event, size, _self());
    if (shape == null) return;
    final at = _now();
    final last = _notedAt;
    if (bursts.isNotEmpty &&
        last != null &&
        at.difference(last).inMilliseconds < burstGapMs) {
      if (bursts.last.length < burstMax) bursts.last.add(shape);
    } else {
      bursts.add([shape]);
      if (bursts.length > burstMemory) bursts.removeAt(0);
    }
    _notedAt = at;
  }

  Future<int> burst() async {
    final pool = _pool();
    if (_disposed || pool is! CoverSender || !pool.coverReady) return 0;
    if (_waiting() > 0) return 0;
    final day = _day();
    final learned = bursts.isNotEmpty;
    final shapes = [
      for (final s in burstFrom(
          bursts, _random.nextDouble(), _groupSizes(), _random.nextDouble()))
        day != null && (s.dayKeyed || (!learned && s.form == 'pq2.'))
            ? s.onDay(day)
            : s
    ];
    final viaProxy = pool.coverViaProxy;
    final wraps = !viaProxy || _random.nextDouble() < relayShare
        ? await _wraps(shapes)
        : null;
    final sizes = [
      if (wraps == null)
        for (final s in shapes) s.frame
      else
        for (final w in wraps) jsonEncode(w.toJson()).length + 13
    ];
    for (var i = 0; i < sizes.length; i++) {
      if (_disposed || !pool.coverReady) return i;
      if (wraps == null) {
        pool.sendCover(poolFrame(sizes[i], _random), self: shapes[i].self);
      } else {
        _sending = true;
        try {
          _publish(wraps[i]);
        } finally {
          _sending = false;
        }
      }
      await Future<void>.delayed(
          Duration(milliseconds: 5 + _random.nextInt(40)));
    }
    if (viaProxy && sizes.isNotEmpty) {
      final size = sizes.fold<int>(0, (a, b) => a + b) -
          (sizes.length > 1 ? sizes.last : 0);
      Timer(Duration(milliseconds: 4000 + _random.nextInt(1000)), () {
        if (_disposed || !_enabled()) return;
        unawaited(_deposit(pad(min(size, maxFrame), _random))
            .catchError((_) {}));
      });
    }
    return sizes.length;
  }

  static String _someone() => getPublicKeyHex(generatePrivateKey());

  Future<List<NostrEvent>> _wraps(List<CoverShape> shapes) async {
    final ttl = _expiresIn();
    final expiry =
        ttl > 0 ? DateTime.now().millisecondsSinceEpoch ~/ 1000 + ttl : 0;
    final direct = shapes.any((s) => s.self) ||
        {for (final s in shapes) s.to}.length < shapes.length;
    if (direct && _peers.isEmpty) {
      _peers.addAll([_someone(), _someone(), _someone()]);
    }
    final peer = direct ? _peers[_random.nextInt(_peers.length)] : '';
    final others = shapes.where((s) => !s.self);
    final first = others.isEmpty ? null : others.first.to;
    final to = <Object, String>{};
    final out = <NostrEvent>[];
    for (final s in shapes) {
      if (s.self) {
        final own = await _ownCopy(s);
        if (own != null) out.add(own);
        continue;
      }
      final content = s.filler(_random);
      if (content == null) continue;
      final p = to[s.to] ??= direct && s.to == first ? peer : _someone();
      final sk = generatePrivateKey();
      final v2 = s.form == 'v2:';
      out.add(finalizeEvent(
        UnsignedEvent(
          pubkey: getPublicKeyHex(sk),
          createdAt: v2 ? bitchatNow() : randomNow(),
          kind: 1059,
          tags: [
            ['p', p],
            if (expiry > 0 && !v2) ['expiration', '$expiry'],
          ],
          content: content,
        ),
        sk,
      ));
    }
    return out;
  }

  Future<NostrEvent?> _ownCopy(CoverShape shape) async {
    final self = _self();
    final last = _selfAt;
    if (self == null || (last != null && _now().difference(last) < selfGap)) {
      return null;
    }
    final day = _day();
    final own = day != null && shape.form.startsWith('pq')
        ? shape.onDay(day)
        : shape;
    final n = own.noteLength;
    if (n <= 0) return null;
    try {
      final wrap = await _wrapSelf(
          UnsignedEvent(
            pubkey: self,
            createdAt: DateTime.now().millisecondsSinceEpoch ~/ 1000,
            kind: decoyKind,
            tags: const [],
            content: pad(n, _random),
          ),
          own.form);
      if (wrap != null) _selfAt = _now();
      return wrap;
    } catch (_) {
      return null;
    }
  }

  void stop() {
    _disposed = true;
    _timer?.cancel();
    _timer = null;
    if (onSent == note) onSent = null;
  }
}
