import '../../core/constants/event_kinds.dart';
import '../../models/nostr_event.dart';
import 'cover_traffic.dart';
import 'relay_message.dart';

String quietRecipient(NostrEvent event) =>
    event.kind == EventKind.giftWrap ? event.tagValue('p') ?? '' : '';

({List<NostrFilter> mine, List<NostrFilter> theirs}) quietSplit(
    List<NostrFilter> filters, String self, Set<String> peers) {
  final mine = <NostrFilter>[];
  final theirs = <NostrFilter>[];
  for (final f in filters) {
    final to = f.tags['p'] ?? const <String>[];
    if (to.isNotEmpty &&
        f.kinds?.length == 1 &&
        f.kinds!.first == EventKind.giftWrap) {
      final rest = [
        for (final pk in to)
          if (pk != self) pk
      ];
      if (rest.length < to.length) {
        mine.add(f.copyWith(tags: {
          ...f.tags,
          'p': [self]
        }));
      }
      if (rest.isNotEmpty) theirs.add(f.copyWith(tags: {...f.tags, 'p': rest}));
      continue;
    }
    final who = f.authors ?? const <String>[];
    if (!who.any((pk) => pk != self && peers.contains(pk))) {
      mine.add(f);
      continue;
    }
    if (who.contains(self)) mine.add(f.copyWith(authors: [self]));
    theirs.add(f.copyWith(authors: [
      for (final pk in who)
        if (pk != self) pk
    ]));
  }
  return (mine: mine, theirs: theirs);
}

class SplitCover implements CoverSender {
  SplitCover(this._main, this._others);

  final CoverSender _main;
  final CoverSender? _others;

  @override
  bool get coverViaProxy => _main.coverViaProxy;

  @override
  bool get coverReady =>
      _main.coverReady && (_others == null || _others.coverReady);

  @override
  int sendCover(String frame, {bool self = false}) =>
      (self ? _main : _others ?? _main).sendCover(frame, self: self);
}
