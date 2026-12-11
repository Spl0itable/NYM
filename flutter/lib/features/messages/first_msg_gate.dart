import 'dart:collection';
import 'dart:math' as math;

import '../../core/crypto/pow.dart' show kNymchatPowFloor;

class FirstMsgLimits {
  const FirstMsgLimits({
    required this.knownMax,
    required this.pendingMax,
    required this.pendingTtlSec,
    required this.knownTtlSec,
  });

  static const FirstMsgLimits defaults = FirstMsgLimits(
    knownMax: 5000,
    pendingMax: 2000,
    pendingTtlSec: 7 * 24 * 60 * 60,
    knownTtlSec: 90 * 24 * 60 * 60,
  );

  final int knownMax;
  final int pendingMax;
  final int pendingTtlSec;
  final int knownTtlSec;
}

class _Waiting {
  const _Waiting(this.id, this.at);
  final String id;
  final int at;
}

class FirstMsgGate {
  FirstMsgGate({this.limits = FirstMsgLimits.defaults});

  final FirstMsgLimits limits;
  final LinkedHashMap<String, int> _known = LinkedHashMap<String, int>();
  final LinkedHashMap<String, _Waiting> _pending =
      LinkedHashMap<String, _Waiting>();

  static int _stamp(int at) => at > 0 ? at : 0;

  static final RegExp _mark = RegExp(r'^[1-9][0-9]{0,15}$');

  static bool clientMark(List<List<String>> tags) {
    for (final t in tags) {
      if (t.length >= 2 && t[0] == 'ms' && _mark.hasMatch(t[1])) return true;
    }
    return false;
  }

  static bool nymchatSender(List<List<String>> tags,
          {bool verified = false, int powBits = 0}) =>
      verified || (clientMark(tags) && powBits >= kNymchatPowFloor);

  void _cap(LinkedHashMap<String, Object> map, int max) {
    while (map.length > max) {
      map.remove(map.keys.first);
    }
  }

  void _remember(String pk, int at) {
    final prev = _known.remove(pk) ?? 0;
    _known[pk] = math.max(prev, at);
    _cap(_known, limits.knownMax);
  }

  bool isKnown(String pk) => _known.containsKey(pk);

  bool isPending(String pk) => _pending.containsKey(pk);

  String note(String pk, String id, int at) {
    if (pk.isEmpty || id.isEmpty) return 'skip';
    final t = _stamp(at);
    if (_known.containsKey(pk)) {
      _remember(pk, t);
      return 'known';
    }
    final p = _pending[pk];
    if (p != null && p.id == id) return 'first';
    if (p != null) {
      _pending.remove(pk);
      _remember(pk, math.max(p.at, t));
      return 'promoted';
    }
    _pending[pk] = _Waiting(id, t);
    _cap(_pending, limits.pendingMax);
    return 'first';
  }

  String admit(String pk, String id, int at, {bool nymchat = false}) {
    if (!nymchat) return note(pk, id, at);
    if (pk.isEmpty || id.isEmpty) return 'skip';
    final t = _stamp(at);
    if (_known.containsKey(pk)) {
      _remember(pk, t);
      return 'known';
    }
    final p = _pending.remove(pk);
    _remember(pk, p == null ? t : math.max(p.at, t));
    return p == null ? 'nymchat' : 'promoted';
  }

  int seed(Iterable<String> pks, int at) {
    final t = _stamp(at);
    var added = 0;
    for (final pk in pks) {
      if (pk.isEmpty || _known.containsKey(pk)) continue;
      _pending.remove(pk);
      _remember(pk, t);
      added++;
    }
    return added;
  }

  int prune(int now) {
    if (now <= 0) return 0;
    final before = _known.length + _pending.length;
    _known.removeWhere((_, at) => at < now - limits.knownTtlSec);
    _pending.removeWhere((_, p) => p.at < now - limits.pendingTtlSec);
    return before - _known.length - _pending.length;
  }

  List<String> knownKeys() => _known.keys.toList();

  List<String> pendingKeys() => _pending.keys.toList();

  Map<String, dynamic> toJson() => {
        'v': 1,
        'known': [
          for (final e in _known.entries) [e.key, e.value]
        ],
        'pending': [
          for (final e in _pending.entries) [e.key, e.value.id, e.value.at]
        ],
      };

  void load(Map<String, dynamic>? data) {
    if (data == null) return;
    final known = data['known'];
    if (known is List) {
      for (final e in known) {
        if (e is! List || e.length < 2) continue;
        final pk = e[0];
        final at = e[1];
        if (pk is! String || pk.isEmpty || at is! num) continue;
        if (_known.containsKey(pk)) continue;
        _pending.remove(pk);
        _remember(pk, _stamp(at.toInt()));
      }
    }
    final pending = data['pending'];
    if (pending is List) {
      for (final e in pending) {
        if (e is! List || e.length < 3) continue;
        final pk = e[0];
        final id = e[1];
        final at = e[2];
        if (pk is! String || id is! String || at is! num) continue;
        note(pk, id, at.toInt());
      }
    }
  }
}
