import 'dart:async';
import 'dart:convert';

import '../../models/nostr_event.dart';
import 'cashu_token.dart' show cleanEcashNote;
import 'scruple_pocket.dart';
import 'scruple_token.dart';

const List<String> _channelKinds = ['20000', '23333'];
const int _foundMs = 10 * 60 * 1000;
const int _missingMs = 60 * 1000;
const int _seenMax = 2000;
const int _treesMax = 24;
const int _catchMs = 30 * 60 * 1000;
const int _openAgainMs = 30 * 60 * 1000;
final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');
final RegExp _zapKey = RegExp(r'^s:[0-9a-f]{64}$');

String scrupleZapKey(ScrupleToken t) => 's:${t.key}';

bool scrupleChannelKind(String kind) => _channelKinds.contains(kind);

class ScrupleZapPlace {
  const ScrupleZapPlace({
    this.public = false,
    this.kind = '',
    this.geohash = '',
    this.channel = '',
    this.group = '',
    this.peer = '',
  });

  final bool public;
  final String kind;
  final String geohash;
  final String channel;
  final String group;
  final String peer;
}

abstract class ScrupleZapHost {
  String get self;
  ScruplePocket? get pocket;
  bool get online;
  Future<NostrEvent?> sign(
    int kind,
    List<List<String>> tags,
    String content, {
    int after = 0,
  });
  Future<void> publish(NostrEvent event, String geohash);
  Future<List<NostrEvent>> ask({
    required int kind,
    String author = '',
    String to = '',
    int limit = 1,
  });
  Future<void> wrap(
    List<List<String>> tags, {
    String group = '',
    List<String> to = const [],
  });
  bool record(
    String messageId,
    String from,
    int grains,
    String key, {
    required bool verified,
  });
  void tell({
    required String messageId,
    required String from,
    required int grains,
    required int at,
    required String eventId,
  });
  void archive(NostrEvent event);
  bool knowsMessage(String id);
  bool sharesChat(String pubkey);
  bool blocked(String pubkey);
}

class ScrupleZaps {
  ScrupleZaps(this.host, {int Function()? now})
    : now = now ?? (() => DateTime.now().millisecondsSinceEpoch);

  final ScrupleZapHost host;
  final int Function() now;

  final Map<String, ({int stamp, int at, ScrupleConfig? config})> _configs = {};
  final Map<String, Future<ScrupleConfig?>> _asked = {};
  final Set<String> _seen = {};
  final Map<String, _Taking> _taking = {};
  final Map<String, Object?> _trees = {};
  bool _sending = false;
  int _caught = 0;
  Future<void>? _opening;
  ({ScruplePocket pocket, int at})? _openAgain;

  void onConfig(NostrEvent event) {
    if (event.kind != kScrupleConfigKind || !_hex64.hasMatch(event.pubkey)) {
      return;
    }
    final had = _configs[event.pubkey];
    if (had != null && had.stamp > event.createdAt) return;
    _configs[event.pubkey] = (
      stamp: event.createdAt,
      at: now(),
      config: readScrupleConfig(event),
    );
    if (_configs.length > _seenMax) _configs.remove(_configs.keys.first);
  }

  Future<ScrupleConfig?> configOf(String pubkey) {
    if (!_hex64.hasMatch(pubkey)) return Future.value();
    final had = _configs[pubkey];
    if (had != null &&
        now() - had.at < (had.config == null ? _missingMs : _foundMs)) {
      return Future.value(had.config);
    }
    return _asked[pubkey] ??= () async {
      try {
        final found = await host.ask(kind: kScrupleConfigKind, author: pubkey);
        for (final e in found) {
          if (e.pubkey == pubkey) onConfig(e);
        }
      } catch (_) {}
      final got = _configs[pubkey];
      _configs[pubkey] = (
        stamp: got?.stamp ?? 0,
        at: now(),
        config: got?.config,
      );
      unawaited(_asked.remove(pubkey));
      return got?.config;
    }();
  }

  Future<void> setPublic(bool on) async {
    final pocket = host.pocket;
    if (pocket == null) throw const ScrupleError('setup');
    if (!host.online) throw const ScrupleError('net');
    await _opening;
    await _announce(pocket, on);
  }

  Future<void> _announce(ScruplePocket pocket, bool on) async {
    final key = on ? await pocket.publicKey() : '';
    final v = pocket.view();
    final signed = await host.sign(
      kScrupleConfigKind,
      on
          ? scrupleConfigTags(key, [
              for (final f in v.feds) (fed: f.id, url: f.url),
            ])
          : const [],
      '',
      after: _configs[host.self]?.stamp ?? 0,
    );
    if (signed == null) throw const ScrupleError('retry');
    await host.publish(signed, '');
    onConfig(signed);
    await pocket.setPublic(on, v.zapMints);
    if (on) unawaited(catchTips());
  }

  Future<void> openZaps() {
    final pocket = host.pocket;
    if (_opening != null || pocket == null || !host.online) {
      return _opening ?? Future.value();
    }
    final again = _openAgain;
    if (again != null && identical(again.pocket, pocket) && now() < again.at) {
      return Future.value();
    }
    if (!pocket.view().zapsDue) return Future.value();
    return _opening = () async {
      try {
        if (pocket.view().zapsNew) {
          final self = host.self;
          await configOf(self);
          if (!identical(host.pocket, pocket) || host.self != self) return;
          final had = _configs[self];
          if (had != null && had.stamp > 0 && had.config == null) {
            await pocket.setPublic(false);
            return;
          }
        }
        await _announce(pocket, true);
      } catch (_) {
        _openAgain = (pocket: pocket, at: now() + _openAgainMs);
      } finally {
        _opening = null;
      }
    }();
  }

  Future<void> publicZap({
    required ScrupleConfig config,
    required ScrupleZapPlace place,
    required String messageId,
    required String recipient,
    required int amount,
    String note = '',
  }) async {
    final pocket = host.pocket;
    if (pocket == null) throw const ScrupleError('setup');
    await pocket.tip(
      amount: amount,
      feds: [for (final m in config.mints) m.fed],
      pubkey: config.pubkey,
      sender: host.self,
      recipient: recipient,
      event: messageId,
      kind: place.kind,
      geohash: place.geohash,
      channel: place.channel,
      note: cleanEcashNote(note),
    );
    await sendTips();
  }

  Future<void> sendTips() async {
    final pocket = host.pocket;
    if (pocket == null || _sending || !host.online) return;
    final rows = pocket.unpublished();
    if (rows.isEmpty) return;
    _sending = true;
    try {
      for (final r in rows) {
        if (r.sender != host.self) continue;
        final t = decodeScruple(r.token);
        if (t == null) {
          await pocket.published(r.token);
          continue;
        }
        final kind = r.kind.isEmpty ? '20000' : r.kind;
        final signed = await host.sign(kScrupleTipKind, [
          ['scash', r.token],
          ['salt', r.salt],
          ['p', r.to],
          ['u', r.fed],
          ['amount', '${t.amount}'],
          if (r.event.isNotEmpty) ...[
            ['e', r.event],
            ['k', kind],
          ],
          if (r.geohash.isNotEmpty)
            ['g', r.geohash]
          else if (r.channel.isNotEmpty && kind == '23333')
            ['d', r.channel],
        ], r.note);
        if (signed == null) return;
        host.record(
          r.event,
          host.self,
          t.amount,
          scrupleZapKey(t),
          verified: true,
        );
        await host.publish(signed, r.geohash);
        host.archive(signed);
        await host.wrap([
          if (r.event.isNotEmpty) ['e', r.event],
          ['p', r.to],
          ['k', kind],
          ['scruple', '${t.amount}', r.fed, r.token],
        ], to: [r.to]);
        await pocket.published(r.token);
      }
    } catch (_) {
    } finally {
      _sending = false;
    }
  }

  void privateZap({
    required ScrupleZapPlace place,
    required String messageId,
    required String recipient,
    required String token,
  }) {
    final t = decodeScruple(token);
    if (t == null ||
        messageId.isEmpty ||
        (place.group.isEmpty && place.peer.isEmpty)) {
      return;
    }
    final key = scrupleZapKey(t);
    host.record(messageId, host.self, t.amount, key, verified: true);
    final tags = [
      ['e', messageId],
      ['p', recipient],
      ['k', place.group.isEmpty ? '1059' : '14'],
      ['scruple', '${t.amount}', t.fed, '', key],
    ];
    unawaited(
      host
          .wrap(
            tags,
            group: place.group,
            to: [if (place.group.isEmpty) ...[host.self, place.peer]],
          )
          .then((_) {}, onError: (_) {}),
    );
  }

  bool onPrivate(Map<String, dynamic> rumor, String wrapId) {
    final tags = [
      for (final t in rumor['tags'] as List? ?? const [])
        if (t is List) [for (final x in t) '$x'],
    ];
    List<String>? tag(String name) {
      for (final t in tags) {
        if (t.length > 1 && t[0] == name && t[1].isNotEmpty) return t;
      }
      return null;
    }

    final zap = tag('scruple');
    if (zap == null) return false;
    final sender = rumor['pubkey'] as String? ?? '';
    final e = tag('e')?[1] ?? '', p = tag('p')?[1] ?? '';
    final amount = int.tryParse(zap[1]) ?? 0;
    final at = (rumor['created_at'] as num?)?.toInt() ?? 0;
    if (amount < 1 || host.blocked(sender)) return true;
    final token = zap.length > 3 ? zap[3] : '';
    if (token.isNotEmpty) {
      final t = decodeScruple(token);
      if (t != null && p == host.self && sender != host.self) {
        unawaited(_take(_Taking(t, sender, e, at, wrapId)));
      }
      return true;
    }
    final key = zap.length > 4 ? zap[4] : '';
    if (e.isEmpty ||
        !_zapKey.hasMatch(key) ||
        (sender != host.self && !host.sharesChat(sender))) {
      return true;
    }
    if (host.record(e, sender, amount, key, verified: true) &&
        sender != host.self &&
        p == host.self) {
      host.tell(
        messageId: e,
        from: sender,
        grains: amount,
        at: at,
        eventId: wrapId,
      );
    }
    return true;
  }

  Future<void> onTip(NostrEvent event) async {
    if (event.kind != kScrupleTipKind ||
        host.blocked(event.pubkey) ||
        !_seen.add(event.id)) {
      return;
    }
    if (_seen.length > _seenMax) _seen.remove(_seen.first);
    final tip = readScrupleTip(event);
    if (tip == null) return;
    final onMessage =
        _hex64.hasMatch(tip.event) &&
        (_channelKinds.contains(tip.kind) || host.knowsMessage(tip.event));
    if (onMessage) host.archive(event);
    if (tip.to == host.self && tip.from != host.self) {
      return _take(_Taking(tip.token, tip.from, tip.event, tip.at, event.id));
    }
    if (!onMessage) return;
    final key = scrupleZapKey(tip.token);
    if (tip.from == host.self) {
      host.record(tip.event, tip.from, tip.amount, key, verified: true);
      return;
    }
    final config = await configOf(tip.to);
    if (config != null && !scrupleTipFits(tip, config)) return;
    final real = config == null ? null : await _inTree(tip.token, config);
    if (real == false) return;
    host.record(
      tip.event,
      tip.from,
      tip.amount,
      key,
      verified: real ?? false,
    );
  }

  Future<void> _take(_Taking x) async {
    final pocket = host.pocket;
    if (pocket == null) return;
    await pocket.open();
    final key = x.token.key;
    void show(bool fresh) {
      if (x.event.isNotEmpty) {
        host.record(
          x.event,
          x.from,
          x.token.amount,
          scrupleZapKey(x.token),
          verified: true,
        );
      }
      if (!fresh) return;
      host.tell(
        messageId: x.event,
        from: x.from,
        grains: x.token.amount,
        at: x.at,
        eventId: x.id,
      );
    }

    if (pocket.look(x.token)?.status == 'added') return show(false);
    if (_taking.containsKey(key) || pocket.tookTip(key)) return;
    _taking[key] = x;
    try {
      final got = await pocket.takeTip(x.token);
      _taking.remove(key);
      if (got > 0) show(true);
    } catch (_) {
      x.later = true;
    }
  }

  void retryTips() {
    if (!host.online) return;
    for (final e in [..._taking.entries]) {
      if (!e.value.later) continue;
      _taking.remove(e.key);
      e.value.later = false;
      unawaited(_take(e.value));
    }
  }

  Future<bool?> _inTree(ScrupleToken t, ScrupleConfig config) async {
    final pocket = host.pocket;
    final urls =
        scrupleKnown(t.fed)?.urls ??
        [
          for (final m in config.mints)
            if (m.fed == t.fed && m.url.isNotEmpty) m.url,
        ];
    if (pocket == null || urls.isEmpty) return null;
    for (final note in t.notes) {
      final bucket = note.leaf ~/ kScrupleSubtree;
      final name = '${t.fed}:${note.tree}:$bucket';
      var leaves = _trees[name];
      if (!scrupleInTree(note, leaves)) {
        leaves = null;
        for (final url in urls.take(2)) {
          try {
            final r = await pocket
                .call(
                  '$url/v1/merkle/subtree/${note.tree}/$bucket',
                  'GET',
                  null,
                  Completer<void>().future,
                )
                .timeout(const Duration(seconds: 20));
            if (r.status != 200) continue;
            leaves = (jsonDecode(r.body) as Map)['leaves'];
            break;
          } catch (_) {}
        }
        if (leaves is! List) return null;
        _trees[name] = leaves;
        if (_trees.length > _treesMax) _trees.remove(_trees.keys.first);
      }
      if (!scrupleInTree(note, leaves)) {
        return leaves is List && note.leaf % kScrupleSubtree < leaves.length
            ? false
            : null;
      }
    }
    return true;
  }

  Future<void> catchTips() async {
    final pocket = host.pocket;
    if (pocket == null || !host.online || !pocket.view().public) return;
    try {
      final tips = await host.ask(
        kind: kScrupleTipKind,
        to: host.self,
        limit: 100,
      );
      for (final e in tips) {
        unawaited(onTip(e));
      }
    } catch (_) {}
  }

  Future<void> turn() async {
    final pocket = host.pocket;
    if (pocket == null || !host.online || !pocket.view().ready) return;
    await openZaps();
    await sendTips();
    retryTips();
    if (now() - _caught < _catchMs) return;
    _caught = now();
    await catchTips();
  }
}

class _Taking {
  _Taking(this.token, this.from, this.event, this.at, this.id);

  final ScrupleToken token;
  final String from;
  final String event;
  final int at;
  final String id;
  bool later = false;
}
