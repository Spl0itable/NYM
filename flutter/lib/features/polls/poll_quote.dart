import 'dart:math' as math;

import '../../models/channel.dart';
import '../../models/message.dart';
import '../../models/poll.dart';
import '../dm_polls/dm_polls.dart';

class PollQuote {
  PollQuote._();

  static final RegExp head = RegExp(r'^\s*(?:📊\s*Poll|\[Poll\])', unicode: true);
  static final RegExp bareHead = RegExp(r'^\s*📊\s*Poll\s*$', unicode: true);
  static final RegExp listed = RegExp(r' 1\. .* 2\. ', dotAll: true);
  static final RegExp _rxLoose = RegExp(r'[^\p{L}\p{N}]+', unicode: true);
  static const int matchLead = 24;

  static String textOf(String question, Iterable<String> options) {
    final lines = <String>[
      '📊 ${DmPollStrings.previewPrefix}'
          '${DmPolls.cleanText(question, DmPollLimits.questionMax)}',
    ];
    for (final option in options) {
      final text = DmPolls.cleanText(option, DmPollLimits.optionMax);
      if (text.isNotEmpty) lines.add('${lines.length}. $text');
    }
    return lines.join('\n');
  }

  static String ofPoll(Poll poll) =>
      textOf(poll.question, [for (final o in poll.options) o.text]);

  static String? ofContent(String content) {
    final poll = DmPolls.parsePoll(content);
    return poll == null ? null : textOf(poll.question, poll.options);
  }

  static bool isQuote(String text) => head.hasMatch(text);

  static String _loose(String s) => s.toLowerCase().replaceAll(_rxLoose, '');

  static int match(String text, String question) {
    final ask = question.trim();
    if (ask.isEmpty || !isQuote(text)) return 0;
    final q = _loose(ask);
    if (q.isEmpty) return text.contains(ask) ? 1 : 0;
    final n = _loose(text);
    final at = n.indexOf(q);
    if (at >= 0 && at <= matchLead) return 1 + q.length;
    final cut = n.startsWith('poll') ? n.substring(4) : n;
    return cut.length >= 8 && q.startsWith(cut) ? 1 + cut.length : 0;
  }
}

class PollMessage {
  PollMessage._();

  static final Expando<Message> _made = Expando<Message>();

  static String keyOf(Poll poll) => '#${poll.geohash.toLowerCase()}';

  static bool inChat(Poll poll, String storageKey) =>
      storageKey.toLowerCase() == keyOf(poll);

  static Message of(Poll poll, {required bool isOwn}) {
    final held = _made[poll];
    if (held != null && held.isOwn == isOwn) return held;
    final name = poll.geohash.toLowerCase();
    final wire = channelWire(name);
    return _made[poll] = Message(
      id: poll.id,
      author: poll.nym.isEmpty ? 'nym' : poll.nym,
      pubkey: poll.pubkey,
      content: PollQuote.ofPoll(poll),
      createdAt: poll.createdAt,
      timestamp: math.min(
          poll.createdAt * 1000, DateTime.now().millisecondsSinceEpoch),
      isOwn: isOwn,
      eventKind: wire.kind,
      isHistorical: true,
      deliveryStatus: DeliveryStatus.sent,
      channel: wire.isGeohash ? null : name,
      geohash: wire.isGeohash ? name : null,
      poll: poll,
    );
  }
}

class PollCache {
  PollCache._();

  static const int maxPolls = 200;
  static const int maxVotes = 20000;
  static const int windowSec = 86400;
  static final RegExp _hex = RegExp(r'^[0-9a-fA-F]{64}$');

  static int _now(int? nowSec) =>
      nowSec ?? DateTime.now().millisecondsSinceEpoch ~/ 1000;

  static List<Map<String, dynamic>> rows(Iterable<Poll> polls, {int? nowSec}) {
    final floor = _now(nowSec) - windowSec;
    final held = [
      for (final p in polls)
        if (p.createdAt > floor) p
    ]..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final out = <Map<String, dynamic>>[];
    var room = maxVotes;
    for (final p in held) {
      if (out.length >= maxPolls || room <= 0) break;
      final votes = [
        for (final v in p.votes.entries.take(room)) [v.key, v.value]
      ];
      room -= votes.length;
      out.add({
        'id': p.id,
        'pk': p.pubkey,
        'n': p.nym,
        'g': p.geohash,
        't': p.createdAt,
        'q': p.question,
        'o': [
          for (final o in p.options) [o.index, o.text]
        ],
        'v': votes,
      });
    }
    return out;
  }

  static List<Poll> read(Object? rows, {int? nowSec}) {
    if (rows is! List) return const [];
    final floor = _now(nowSec) - windowSec;
    final out = <Poll>[];
    for (final r in rows.take(maxPolls)) {
      if (r is! Map) continue;
      final id = r['id'];
      final pk = r['pk'];
      final question = r['q'];
      final channel = r['g'];
      final at = r['t'];
      final opts = r['o'];
      if (id is! String || !_hex.hasMatch(id)) continue;
      if (pk is! String || !_hex.hasMatch(pk)) continue;
      if (question is! String || channel is! String || channel.isEmpty) continue;
      if (at is! int || at <= floor || opts is! List) continue;
      final options = <PollOption>[
        for (final o in opts)
          if (o is List && o.length > 1 && o[0] is int && o[1] is String)
            PollOption(index: o[0] as int, text: o[1] as String)
      ];
      if (options.length < 2) continue;
      final known = {for (final o in options) o.index};
      final votes = <String, int>{};
      final held = r['v'];
      if (held is List) {
        for (final v in held) {
          if (v is List &&
              v.length > 1 &&
              v[0] is String &&
              _hex.hasMatch(v[0] as String) &&
              v[1] is int &&
              known.contains(v[1])) {
            votes.putIfAbsent(v[0] as String, () => v[1] as int);
          }
        }
      }
      final nym = r['n'];
      out.add(Poll(
        id: id,
        question: question,
        options: options,
        votes: votes,
        pubkey: pk,
        nym: nym is String && nym.isNotEmpty ? nym : 'nym',
        geohash: channel,
        createdAt: at,
      ));
    }
    return out;
  }
}
