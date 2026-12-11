import 'dart:collection';

enum OwnSendVerdict { none, failed, cleared }

typedef OwnSendResult = void Function(
    String id, bool accepted, String reason, String? relayUrl);

class OwnSendRefusals {
  OwnSendRefusals({DateTime Function()? clock})
      : _clock = clock ?? DateTime.now;

  static const int _cap = 500;

  static const Duration badgeForceGap = Duration(minutes: 10);

  static final RegExp _badge = RegExp(
      r'^restricted:\s*attestation badge required',
      caseSensitive: false);

  static final RegExp _limit = RegExp(
      r'^restricted:\s*channel message limit reached',
      caseSensitive: false);

  static final RegExp _rate = RegExp(r'^rate-limited\b', caseSensitive: false);

  static bool needsBadge(String reason) => _badge.hasMatch(reason);

  static bool refusesSend(String reason) =>
      _badge.hasMatch(reason) || _limit.hasMatch(reason) || _rate.hasMatch(reason);

  static final Set<OwnSendResult> _listeners = <OwnSendResult>{};

  static void note(String id, bool accepted, String reason, String? relayUrl) {
    if (_listeners.isEmpty) return;
    for (final listener in _listeners.toList(growable: false)) {
      listener(id, accepted, reason, relayUrl);
    }
  }

  static void Function() listen(OwnSendResult listener) {
    _listeners.add(listener);
    return () => _listeners.remove(listener);
  }

  final DateTime Function() _clock;
  final LinkedHashSet<String> _taken = LinkedHashSet<String>();
  final LinkedHashSet<String> _failed = LinkedHashSet<String>();
  DateTime? _badgeForcedAt;

  OwnSendVerdict answer(
      String id, bool accepted, String reason, String? relayUrl) {
    if (id.isEmpty) return OwnSendVerdict.none;
    if (accepted) {
      _remember(_taken, id);
      return _failed.remove(id) ? OwnSendVerdict.cleared : OwnSendVerdict.none;
    }
    if (relayUrl != null || _taken.contains(id)) return OwnSendVerdict.none;
    return refusesSend(reason) ? OwnSendVerdict.failed : OwnSendVerdict.none;
  }

  void markedFailed(String id) => _remember(_failed, id);

  void forget(String id) => _failed.remove(id);

  bool takeBadgeForce() {
    final now = _clock();
    final last = _badgeForcedAt;
    if (last != null && now.difference(last) < badgeForceGap) return false;
    _badgeForcedAt = now;
    return true;
  }

  static void _remember(LinkedHashSet<String> set, String id) {
    set.remove(id);
    set.add(id);
    while (set.length > _cap) {
      set.remove(set.first);
    }
  }
}
