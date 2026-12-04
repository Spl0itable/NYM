import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/message.dart';
import '../../state/app_state.dart';

const int kFloodBlockMs = 900000;

/// Rate-flood window: more than [kRateFloodMax] messages inside it.
const int kRateFloodWindowMs = 2000;
const int kRateFloodMax = 10;

/// Immutable snapshot of which pubkeys are flooding in one conversation, against the real clock.
class FloodTracker {
  const FloodTracker._(this._blockedUntil);

  final Map<String, int> _blockedUntil;

  static const FloodTracker empty = FloodTracker._({});

  /// True while [pubkey]'s block hasn't elapsed on the real clock.
  bool isFlooding(String pubkey) {
    final until = _blockedUntil[pubkey];
    if (until == null) return false;
    return DateTime.now().millisecondsSinceEpoch < until;
  }

  factory FloodTracker.fromMessages(
    List<Message> messages, {
    required String selfPubkey,
  }) {
    if (messages.isEmpty) return empty;

    // `seq` is the monotonic arrival tiebreak.
    final ordered = [...messages]..sort((a, b) {
        final dt = a.timestamp - b.timestamp;
        if (dt != 0) return dt;
        return a.seq - b.seq;
      });

    final rateCount = <String, int>{};
    final rateFirst = <String, int>{};
    final rateBlocked = <String>{};

    final blockedUntil = <String, int>{};

    void block(String pubkey, int until) {
      final cur = blockedUntil[pubkey];
      if (cur == null || until > cur) blockedUntil[pubkey] = until;
    }

    for (final m in ordered) {
      final pubkey = m.pubkey;
      if (pubkey.isEmpty || pubkey == selfPubkey || m.isOwn) continue;
      if (m.isHistorical) continue;
      final now = m.timestamp;

      final first = rateFirst[pubkey];
      if (first == null) {
        rateCount[pubkey] = 1;
        rateFirst[pubkey] = now;
      } else if (now - first > kRateFloodWindowMs) {
        // Window elapsed: reset the counter and sticky block.
        rateCount[pubkey] = 1;
        rateFirst[pubkey] = now;
        rateBlocked.remove(pubkey);
      } else {
        final count = (rateCount[pubkey] ?? 0) + 1;
        rateCount[pubkey] = count;
        // Block once, on the first message past the threshold.
        if (count > kRateFloodMax && !rateBlocked.contains(pubkey)) {
          rateBlocked.add(pubkey);
          block(pubkey, now + kFloodBlockMs);
        }
      }
    }

    if (blockedUntil.isEmpty) return empty;
    return FloodTracker._(blockedUntil);
  }
}

final floodTrackerProvider = Provider<FloodTracker>((ref) {
  final s = ref.watch(appStateProvider);
  if (!s.clientGatesActive) return FloodTracker.empty;
  final messages = ref.watch(messagesForCurrentViewProvider);
  return FloodTracker.fromMessages(messages, selfPubkey: s.selfPubkey);
});
