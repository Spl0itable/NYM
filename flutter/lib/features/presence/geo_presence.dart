import 'dart:convert';
import 'dart:math' as math;

import '../../core/utils/channel_name.dart' as channel_name;

class GeoPresenceVerdict {
  const GeoPresenceVerdict(this.ok, this.reason, this.atMs);
  final bool ok;
  final String reason;
  final int atMs;
  Map<String, dynamic> toJson() => {'ok': ok, 'reason': reason, 'atMs': atMs};
}

class GeoPresenceActivity {
  const GeoPresenceActivity(this.counts, this.seenMs, this.shownSeenMs);
  final bool counts;
  final int seenMs;
  final int shownSeenMs;
  Map<String, dynamic> toJson() =>
      {'counts': counts, 'seenMs': seenMs, 'shownSeenMs': shownSeenMs};
}

class GeoPresenceSendInput {
  const GeoPresenceSendInput({
    this.type = 'geohash',
    required this.geohash,
    this.name,
    required this.onScreen,
    required this.foreground,
    required this.focused,
    required this.idle,
    required this.presence,
    required this.status,
    required this.connected,
    required this.meshOnly,
    required this.locked,
    this.showInCounts = true,
    this.sendAs,
  });

  factory GeoPresenceSendInput.fromJson(Map<String, dynamic> i) =>
      GeoPresenceSendInput(
        type: i['type'] is String ? i['type'] as String : '',
        geohash: i['geohash'] is String ? i['geohash'] as String : null,
        name: i['name'] is String ? i['name'] as String : null,
        onScreen: i['onScreen'] == true,
        foreground: i['foreground'] == true,
        focused: i['focused'] == true,
        idle: i['idle'] != false,
        presence: i['presence'] == true,
        status: i['status'] is String ? i['status'] as String : null,
        connected: i['connected'] == true,
        meshOnly: i['meshOnly'] == true,
        locked: i['locked'] == true,
        showInCounts: i['showInCounts'] == true,
        sendAs: i['sendAs'] is String ? i['sendAs'] as String : null,
      );

  final String type;
  final String? geohash;
  final String? name;
  final bool onScreen;
  final bool foreground;
  final bool focused;
  final bool idle;
  final bool presence;
  final String? status;
  final bool connected;
  final bool meshOnly;
  final bool locked;
  final bool showInCounts;
  final String? sendAs;
}

class GeoPresenceSendPlan {
  const GeoPresenceSendPlan(this.send, this.reason, this.key);
  final bool send;
  final String reason;
  final String? key;
  Map<String, dynamic> toJson() => {'send': send, 'reason': reason, 'key': key};
}

class GeoPresenceShape {
  const GeoPresenceShape(this.ok, this.reason, this.type, this.channel, this.atMs);
  final bool ok;
  final String reason;
  final String? type;
  final String? channel;
  final int atMs;
  Map<String, dynamic> toJson() => {
        'ok': ok,
        'reason': reason,
        'type': type,
        'channel': channel,
        'atMs': atMs,
      };
}

class GeoPresence {
  GeoPresence._();

  static const int kind = 20001;
  static const int futureSkewSec = 600;
  static const int sinceWindowSec = 120;
  static const int maxSendPrecision = 5;
  static const List<int> firstDelayMs = [2000, 5000];
  static const List<int> loopDelayMs = [40000, 80000];
  static const List<int> tailDelayMs = [5000, 120000];
  static const int channelCap = 500;
  static const int namedBusyThreshold = 50;
  static const int namedMaxLoopMs = 240000;
  static const List<String> winningStatuses = ['away', 'hidden', 'offline'];
  static const List<String> listingStatuses = ['online', 'active'];

  static final RegExp _geohashRe = RegExp(r'^[0-9bcdefghjkmnpqrstuvwxyz]{1,12}$');
  static final RegExp _hex64Re = RegExp(r'^[0-9a-f]{64}$');
  static final RegExp _upperOrTitleRe =
      RegExp(r'[\p{Lu}\p{Lt}]', unicode: true);
  static final RegExp _asciiUpperRe = RegExp('[A-Z]');

  static String _asciiLower(String v) =>
      v.replaceAllMapped(_asciiUpperRe, (m) => m.group(0)!.toLowerCase());

  static Map<String, dynamic> config() => {
        'kind': kind,
        'futureSkewSec': futureSkewSec,
        'sinceWindowSec': sinceWindowSec,
        'maxSendPrecision': maxSendPrecision,
        'firstDelayMs': firstDelayMs,
        'loopDelayMs': loopDelayMs,
        'tailDelayMs': tailDelayMs,
        'channelCap': channelCap,
        'winningStatuses': winningStatuses,
        'namedBusyThreshold': namedBusyThreshold,
        'namedMaxLoopMs': namedMaxLoopMs,
      };

  static bool isGeohash(String? g) => g != null && _geohashRe.hasMatch(g);

  static bool isChannelName(String? name) {
    if (name == null || name.isEmpty) return false;
    final lower = channel_name.sanitizeChannelName(name);
    return lower.isNotEmpty &&
        !isGeohash(lower) &&
        utf8.encode(lower).length <= wideMaxNameBytes;
  }

  static List? _firstTag(Object? tags, String name) {
    if (tags is! List) return null;
    for (final t in tags) {
      if (t is List && t.isNotEmpty && t[0] == name) return t;
    }
    return null;
  }

  static String _tagValue(List? t) =>
      t != null && t.length > 1 && t[1] is String
          ? (t[1] as String).toLowerCase()
          : '';

  static GeoPresenceVerdict _refuse(String reason) =>
      GeoPresenceVerdict(false, reason, 0);

  static GeoPresenceVerdict accept(
      Map<String, dynamic> ev, Map<String, dynamic> ctx) {
    if (ev['kind'] != kind) return _refuse('kind');
    final pubkey = ev['pubkey'];
    if (pubkey is! String || !_hex64Re.hasMatch(pubkey)) {
      return _refuse('pubkey');
    }
    if (ctx['verified'] != true) return _refuse('sig');
    final content = ev['content'];
    if (content is! String || content.trim().isNotEmpty) {
      return _refuse('content');
    }
    final g = _firstTag(ev['tags'], 'g');
    final d = _firstTag(ev['tags'], 'd');
    if ((g == null) == (d == null)) return _refuse('tags');
    final channelRaw = ctx['channel'];
    final channel = channelRaw is String ? channelRaw.toLowerCase() : '';
    if (ctx['type'] == 'named') {
      final dv = _tagValue(d);
      if (!isChannelName(dv) || dv != channel) return _refuse('name');
    } else {
      final gv = _tagValue(g);
      if (!isGeohash(gv) || gv != channel) return _refuse('geohash');
    }
    final at = ev['created_at'];
    if (at is! num || at != at.roundToDouble() || at <= 0) {
      return _refuse('time');
    }
    final nowMsRaw = ctx['nowMs'];
    final nowMs = nowMsRaw is num
        ? nowMsRaw.toInt()
        : DateTime.now().millisecondsSinceEpoch;
    final atSec = at.toInt();
    if (atSec > nowMs ~/ 1000 + futureSkewSec) return _refuse('future');
    final own = ctx['own'];
    if (own is List && own.contains(pubkey)) return _refuse('own');
    final excluded = ctx['excluded'];
    if (excluded is List && excluded.contains(pubkey)) {
      return _refuse('excluded');
    }
    return GeoPresenceVerdict(true, 'ok', math.min(atSec * 1000, nowMs));
  }

  static GeoPresenceActivity activity({
    required int geoAtMs,
    required int nowMs,
    int prevSeenMs = 0,
    String? status,
    int statusAtMs = 0,
  }) {
    final now = nowMs > 0 ? nowMs : 0;
    final prev = math.min(prevSeenMs > 0 ? prevSeenMs : 0, now);
    final at = math.min(geoAtMs > 0 ? geoAtMs : 0, now);
    final hidden = status == 'hidden';
    int shown(int seen) => hidden ? 0 : seen;
    if (at <= 0) return GeoPresenceActivity(false, prev, shown(prev));
    if (winningStatuses.contains(status) && statusAtMs >= at) {
      return GeoPresenceActivity(false, prev, shown(prev));
    }
    final seen = math.max(prev, at);
    return GeoPresenceActivity(true, seen, shown(seen));
  }

  static bool listsFromPresence(bool known, String? status) =>
      known || listingStatuses.contains(status);

  static GeoPresenceSendPlan sendPlan(GeoPresenceSendInput o) {
    GeoPresenceSendPlan no(String reason) =>
        GeoPresenceSendPlan(false, reason, null);
    if (o.type == 'named') {
      if (!isChannelName(o.name)) return no('not-named');
    } else if (o.type == 'geohash') {
      final g = o.geohash;
      if (!isGeohash(g)) return no('not-geohash');
      if (g!.length > maxSendPrecision) return no('precision');
    } else {
      return no('not-channel');
    }
    if (!o.onScreen) return no('not-on-screen');
    if (o.locked) return no('locked');
    if (!o.foreground || !o.focused || o.idle) return no('inactive');
    if (!o.presence || o.status != 'online') return no('status');
    if (!o.showInCounts) return no('counts-off');
    if (!o.connected || o.meshOnly) return no('offline');
    return const GeoPresenceSendPlan(true, 'ok', 'identity');
  }

  static int delayMs(String phase, double r) {
    final span = phase == 'loop'
        ? loopDelayMs
        : phase == 'tail'
            ? tailDelayMs
            : firstDelayMs;
    var x = r >= 0 ? r : 0.0;
    if (x >= 1) x = 0.999999;
    return (span[0] + x * (span[1] - span[0])).floor();
  }

  static int loopMs(String type, num? online, double r) {
    final base = delayMs('loop', r);
    final n = online != null && online.isFinite ? online : 0;
    if (type != 'named' || n <= namedBusyThreshold) return base;
    return math.min(namedMaxLoopMs, base * (n / namedBusyThreshold).ceil());
  }

  static Map<String, dynamic>? template(String geohash, int createdAt) {
    if (!isGeohash(geohash) || geohash.length > maxSendPrecision) return null;
    return {
      'kind': kind,
      'created_at': createdAt,
      'content': '',
      'tags': [
        ['g', geohash]
      ],
    };
  }

  static Map<String, dynamic>? filter(String geohash, int nowSec) {
    if (!isGeohash(geohash)) return null;
    return {
      'kinds': [kind],
      'since': nowSec - sinceWindowSec,
      '#g': [geohash],
    };
  }

  static Map<String, dynamic>? namedTemplate(String name, int createdAt) {
    if (!isChannelName(name)) return null;
    return {
      'kind': kind,
      'created_at': createdAt,
      'content': '',
      'tags': [
        ['d', channel_name.sanitizeChannelName(name)]
      ],
    };
  }

  static Map<String, dynamic>? namedFilter(String name, int nowSec) {
    if (!isChannelName(name)) return null;
    return {
      'kinds': [kind],
      'since': nowSec - sinceWindowSec,
      '#d': [channel_name.sanitizeChannelName(name)],
    };
  }

  static bool admits(int count, bool known) => known || count < channelCap;

  static const int wideFutureSkewSec = 120;
  static const int wideMaxAgeSec = 300;
  static const int wideDecayMs = 300000;
  static const int wideMaxNameBytes = 1024;
  static const int wideRatePerMin = 6;
  static const int wideMaxChannels = 1000;
  static const int wideMaxEntries = 20000;
  static const int wideDedupeMax = 4096;
  static const int wideRateKeysMax = 20000;
  static const int wideSweepMs = 60000;
  static const int wideUiFlushMs = 2000;

  static Map<String, dynamic> wideConfig() => {
        'sinceWindowSec': sinceWindowSec,
        'futureSkewSec': wideFutureSkewSec,
        'maxAgeSec': wideMaxAgeSec,
        'decayMs': wideDecayMs,
        'maxPrecision': maxSendPrecision,
        'maxNameBytes': wideMaxNameBytes,
        'ratePerMin': wideRatePerMin,
        'channelCap': channelCap,
        'maxChannels': wideMaxChannels,
        'maxEntries': wideMaxEntries,
        'dedupeMax': wideDedupeMax,
        'rateKeysMax': wideRateKeysMax,
        'sweepMs': wideSweepMs,
        'uiFlushMs': wideUiFlushMs,
      };

  static Map<String, dynamic> wideFilter(int nowSec) => {
        'kinds': [kind],
        'since': nowSec - sinceWindowSec,
      };

  static GeoPresenceShape _shapeRefuse(String reason) =>
      GeoPresenceShape(false, reason, null, null, 0);

  static GeoPresenceShape shape(
      Map<String, dynamic> ev, Map<String, dynamic> ctx) {
    if (ev['kind'] != kind) return _shapeRefuse('kind');
    final pubkey = ev['pubkey'];
    if (pubkey is! String || !_hex64Re.hasMatch(pubkey)) {
      return _shapeRefuse('pubkey');
    }
    final id = ev['id'];
    if (id is! String || !_hex64Re.hasMatch(id)) return _shapeRefuse('id');
    if (ctx['verified'] != true) return _shapeRefuse('sig');
    if (ev['content'] != '') return _shapeRefuse('content');
    final tags = ev['tags'];
    if (tags is! List || tags.length != 1) return _shapeRefuse('tags');
    final t = tags[0];
    if (t is! List ||
        t.length != 2 ||
        (t[0] != 'g' && t[0] != 'd') ||
        t[1] is! String) {
      return _shapeRefuse('tags');
    }
    final value = _asciiLower(t[1] as String);
    final cased = _upperOrTitleRe.hasMatch(value);
    final String type;
    if (t[0] == 'g') {
      if (cased || !isGeohash(value)) return _shapeRefuse('geohash');
      if (value.length > maxSendPrecision) return _shapeRefuse('precision');
      type = 'geohash';
    } else {
      if (cased || !isChannelName(value)) {
        return _shapeRefuse('name');
      }
      type = 'named';
    }
    final at = ev['created_at'];
    if (at is! num || at != at.roundToDouble() || at <= 0) {
      return _shapeRefuse('time');
    }
    final nowMsRaw = ctx['nowMs'];
    final nowMs = nowMsRaw is num
        ? nowMsRaw.toInt()
        : DateTime.now().millisecondsSinceEpoch;
    final nowSec = nowMs ~/ 1000;
    final atSec = at.toInt();
    if (atSec > nowSec + wideFutureSkewSec) return _shapeRefuse('future');
    if (atSec < nowSec - wideMaxAgeSec) return _shapeRefuse('stale');
    final own = ctx['own'];
    if (own is List && own.contains(pubkey)) return _shapeRefuse('own');
    final excluded = ctx['excluded'];
    if (excluded is List && excluded.contains(pubkey)) {
      return _shapeRefuse('excluded');
    }
    return GeoPresenceShape(
        true, 'ok', type, value, math.min(atSec * 1000, nowMs));
  }
}

class GeoPresenceTracker {
  final Set<String> _seen = <String>{};
  final Map<String, List<int>> _rate = <String, List<int>>{};
  final Map<String, Map<String, int>> _chans = <String, Map<String, int>>{};
  int _entries = 0;
  int _lastSweep = 0;

  void _dropOld(Map<String, int> members, int nowMs) {
    members.removeWhere((pk, at) {
      final old = nowMs - at >= GeoPresence.wideDecayMs;
      if (old) _entries--;
      return old;
    });
  }

  void sweep(int nowMs) {
    _chans.removeWhere((ch, m) {
      _dropOld(m, nowMs);
      return m.isEmpty;
    });
    _rate.removeWhere((pk, list) => list.isEmpty || nowMs - list.last >= 60000);
    _lastSweep = nowMs;
  }

  GeoPresenceShape ingest(Map<String, dynamic> ev, Map<String, dynamic> ctx) {
    final v = GeoPresence.shape(ev, ctx);
    if (!v.ok) return v;
    final nowRaw = ctx['nowMs'];
    final nowMs =
        nowRaw is num ? nowRaw.toInt() : DateTime.now().millisecondsSinceEpoch;
    final id = ev['id'] as String;
    if (_seen.contains(id)) return GeoPresence._shapeRefuse('dup');
    _seen.add(id);
    if (_seen.length > GeoPresence.wideDedupeMax) _seen.remove(_seen.first);
    if (nowMs - _lastSweep >= GeoPresence.wideSweepMs) sweep(nowMs);
    final pk = ev['pubkey'] as String;
    final list = (_rate.remove(pk) ?? <int>[])
        .where((x) => nowMs - x < 60000)
        .toList();
    if (list.length >= GeoPresence.wideRatePerMin) {
      _rate[pk] = list;
      return GeoPresence._shapeRefuse('rate');
    }
    list.add(nowMs);
    _rate[pk] = list;
    if (_rate.length > GeoPresence.wideRateKeysMax) {
      _rate.remove(_rate.keys.first);
    }
    final ch = v.channel!;
    var members = _chans.remove(ch);
    if (members != null) {
      _dropOld(members, nowMs);
    } else {
      members = <String, int>{};
    }
    _chans[ch] = members;
    final prev = members[pk];
    if (prev == null && members.length >= GeoPresence.channelCap) {
      return GeoPresence._shapeRefuse('cap');
    }
    if (prev == null) _entries++;
    members[pk] = math.max(prev ?? 0, v.atMs);
    while (_chans.length > GeoPresence.wideMaxChannels ||
        _entries > GeoPresence.wideMaxEntries) {
      final first = _chans.keys.first;
      if (first == ch) break;
      _entries -= _chans.remove(first)!.length;
    }
    return v;
  }

  List<String> active(String channel, int nowMs,
      [List<String> excluded = const []]) {
    final m = _chans[channel.toLowerCase()];
    if (m == null) return const [];
    return [
      for (final e in m.entries)
        if (nowMs - e.value < GeoPresence.wideDecayMs &&
            !excluded.contains(e.key))
          e.key
    ]..sort();
  }

  int count(String channel, int nowMs, [List<String> excluded = const []]) =>
      active(channel, nowMs, excluded).length;

  Map<String, int> stats() => {
        'channels': _chans.length,
        'entries': _entries,
        'seen': _seen.length,
        'rateKeys': _rate.length,
      };
}
