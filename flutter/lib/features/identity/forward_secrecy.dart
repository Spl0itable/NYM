import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show visibleForTesting;

import '../../core/crypto/gift_wrap.dart' show fsKeepWrap, sealOf;
import '../../core/crypto/pq_day.dart';
import '../../models/nostr_event.dart';

const int fsKeepDays = 14;
const int fsStrictDays = 2;
const int fsSendBack = 8;
const int fsSendAhead = 2;
const int fsMaxChains = 4;

typedef FsRequest = Future<Map<String, dynamic>> Function(
    String action, Map<String, dynamic> body);

List<FsChain> _trim(List<FsChain> chains, int today, [int keep = fsKeepDays]) {
  final out = <FsChain>[];
  for (final c in chains) {
    if (out.any((o) => o.id == c.id)) continue;
    if (c.replacedOn > 0 && today - c.replacedOn > keep) continue;
    out.add(c);
    if (out.length == fsMaxChains) break;
  }
  return out;
}

List<FsChain> fsMerge(List<FsChain> remote, List<FsChain> mine, int today) {
  final here = _trim(mine, today);
  final there = _trim(remote, today);
  if (there.isEmpty) return here;
  final out = <FsChain>[
    for (final c in there)
      () {
        final own = here.where((m) => m.id == c.id).firstOrNull;
        final pick = own != null && own.day < c.day ? own : c;
        return FsChain(pick.id, pick.day, pick.value, replacedOn: c.replacedOn);
      }(),
  ];
  for (final m in here) {
    if (!out.any((c) => c.id == m.id)) {
      out.add(m.replacedOn > 0 ? m : m.replaced(today));
    }
  }
  if (out.first.replacedOn > 0) out[0] = out.first.replaced(0);
  return out.take(fsMaxChains).toList();
}

List<FsChain> fsAdvanceAll(List<FsChain> chains, int today,
        [int keep = fsKeepDays]) =>
    [for (final c in _trim(chains, today, keep)) c.advancedTo(today - keep)];

List<FsChain> fsRowFor(
    List<FsChain> chains, List<FsChain> remote, int today, int keep) {
  return [
    for (final c in fsAdvanceAll(chains, today, keep))
      () {
        final there = remote.where((r) => r.id == c.id).firstOrNull;
        return there != null && there.day > c.day && there.day <= today
            ? c.advancedTo(there.day)
            : c;
      }(),
  ];
}

bool fsSame(List<FsChain> a, List<FsChain> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i].id != b[i].id ||
        a[i].day != b[i].day ||
        a[i].replacedOn != b[i].replacedOn) {
      return false;
    }
  }
  return true;
}

Map<String, List<FsChain>> fsReadStore(String? raw) {
  final out = <String, List<FsChain>>{};
  try {
    final m = jsonDecode(raw ?? '{}');
    if (m is! Map) return out;
    for (final e in m.entries) {
      final v = e.value;
      final list = v is Map ? v['chains'] : null;
      if (list is! List) continue;
      final chains = [for (final c in list) ?FsChain.fromJson(c)];
      if (chains.isNotEmpty) out['${e.key}'] = chains;
    }
  } catch (_) {}
  return out;
}

class ForwardSecrecy {
  ForwardSecrecy({
    required this.pubkey,
    required this.can,
    required this.devicesOk,
    required this.selfKem,
    required this.request,
    required this.seal,
    required this.open,
    required this.persist,
    required this.keepsHistory,
    required this.messagesRead,
    this.strict,
    this.replaceUnreadable,
    this.keepSave,
    this.keepLoad,
    this.historyRows,
    this.onReady,
    this.onKeys,
    this.announced,
    this.announce,
    this.openSeal,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  final String pubkey;
  final bool Function() can;
  final bool Function() devicesOk;
  final Uint8List? Function() selfKem;
  final FsRequest request;
  final Future<String?> Function(String plaintext) seal;
  final Future<String?> Function(String blob) open;
  final Future<void> Function(List<FsChain> chains) persist;
  final bool Function() keepsHistory;
  final bool Function() messagesRead;
  final bool Function()? strict;
  final bool Function()? replaceUnreadable;
  final Future<void> Function(Map<String, dynamic> state)? keepSave;
  final Future<Map<String, dynamic>> Function()? keepLoad;
  final Future<void> Function()? historyRows;
  final void Function()? onReady;
  final void Function()? onKeys;
  final FsPublic? Function()? announced;
  final void Function()? announce;
  final Future<NostrEvent?> Function(NostrEvent wrap)? openSeal;
  final DateTime Function() _now;

  static const Duration resync = Duration(hours: 12);
  static const Duration retry = Duration(minutes: 5);
  static const Duration tick = Duration(minutes: 15);
  static const Duration settle = Duration(minutes: 10);
  static const Duration keepFlush = Duration(seconds: 4);
  static const int keepBatch = 50;
  static const int keepMax = 600;

  List<FsChain> _chains = const [];
  final Map<String, FsDayKeys> _dayCache = {};
  bool _synced = false;
  bool _disposed = false;
  DateTime? _syncedAt;
  DateTime? _triedAt;
  DateTime? _readyAt;
  DateTime? _forgotAt;
  int? _skewMs;
  Future<bool>? _syncing;
  Timer? _timer;
  Timer? _keepTimer;
  bool _keepBusy = false;
  bool _gained = false;
  final Set<String> _kept = {};
  final List<Map<String, dynamic>> _queue = [];

  List<FsChain> get chains => _chains;
  bool get synced => _synced;
  int get keepPending => _queue.length;
  int get keepDays => (strict?.call() ?? false) ? fsStrictDays : fsKeepDays;

  void restore(List<FsChain> chains) {
    if (_chains.isNotEmpty || chains.isEmpty) return;
    _chains = List.unmodifiable(chains);
    onKeys?.call();
  }

  @visibleForTesting
  Future<void> store(List<FsChain> chains) async {
    _chains = List.unmodifiable(chains);
    _dayCache.clear();
    onKeys?.call();
    await persist(_chains);
  }

  @visibleForTesting
  void debugAge(Duration by) {
    _readyAt = _readyAt?.subtract(by);
    _triedAt = _triedAt?.subtract(by);
    _syncedAt = _syncedAt?.subtract(by);
  }

  int get today =>
      (_now().millisecondsSinceEpoch + (_skewMs ?? 0)) ~/ 86400000;

  bool get active =>
      !_disposed &&
      _chains.isNotEmpty &&
      can() &&
      devicesOk() &&
      selfKem() != null;

  FsDayKeys? _day(FsChain chain, int day) {
    if (day < chain.day) return null;
    final id = '${chain.id}:$day';
    final hit = _dayCache[id];
    if (hit != null) return hit;
    try {
      final k = chain.keysFor(day);
      if (k == null) return null;
      _dayCache[id] = k;
      if (_dayCache.length > 40) _dayCache.remove(_dayCache.keys.first);
      return k;
    } catch (_) {
      return null;
    }
  }

  FsPublic? get selfPublic {
    if (!active) return null;
    final c = _chains.first;
    return _day(c, c.day > today ? c.day : today)?.public;
  }

  FsPublic? usable(FsPublic? fs) =>
      fs != null && fs.day >= today - fsSendBack && fs.day <= today + fsSendAhead
          ? fs
          : null;

  bool stale(FsPublic? fs) => fs != null && fs.day < today - 1;

  List<FsDayKeys> keysFor(String content) {
    final day = pq3Day(content);
    if (day < 0 || day > today + 40) return const [];
    return [for (final c in _chains) ?_day(c, day)];
  }

  bool missing(String content) {
    final day = pq3Day(content);
    if (_chains.isEmpty ||
        day < _chains.first.day ||
        day > today + fsSendAhead) {
      return false;
    }
    final last = _triedAt;
    if (last == null || _now().difference(last) >= retry) {
      unawaited(sync(force: true));
    }
    return true;
  }

  Future<bool> sync({bool force = false}) {
    final running = _syncing;
    if (running != null) return running;
    if (_disposed || !can() || selfKem() == null) return Future.value(false);
    final now = _now();
    final last = _synced ? _syncedAt : _triedAt;
    if (!force &&
        last != null &&
        now.difference(last) < (_synced ? resync : retry)) {
      return Future.value(_synced);
    }
    _triedAt = now;
    return _syncing = _run()
        .catchError((Object _) => false)
        .whenComplete(() => _syncing = null);
  }

  Future<List<FsChain>?> _openRow(String blob) async {
    final plain = await open(blob);
    if (plain == null) return null;
    try {
      final o = jsonDecode(plain);
      if (o is! Map || o['v'] != 1 || o['chains'] is! List) return null;
      final out = [
        for (final c in o['chains'] as List) ?FsChain.fromJson(c),
      ];
      return out.isEmpty ? null : out;
    } catch (_) {
      return null;
    }
  }

  Future<bool> _run() async {
    var got = await request('settings-fs-get', const {});
    for (var i = 0; i < 4; i++) {
      final at = got['now'];
      if (_disposed || at is! num) return false;
      _skewMs = at.toInt() - _now().millisecondsSinceEpoch;
      final day = today;
      final raw = got['blob'];
      final remote =
          raw is String && raw.isNotEmpty ? await _openRow(raw) : null;
      if (_disposed) return false;
      if (raw is String &&
          raw.isNotEmpty &&
          remote == null &&
          !(replaceUnreadable?.call() ?? false)) {
        return false;
      }
      var next = fsMerge(remote ?? const [], _chains, day);
      if (next.isEmpty) next = [FsChain.fresh(day)];
      if (next.any((c) => !_chains.any((o) => o.id == c.id))) _gained = true;
      await store(next);
      final row = fsRowFor(next, remote ?? const [], day, keepDays);
      if (remote != null && fsSame(row, remote)) return _done();
      final blob = await seal(jsonEncode({
        'v': 1,
        'chains': [for (final c in row) c.toJson()],
      }));
      if (blob == null || _disposed) return false;
      got = await request('settings-fs-set',
          {'blob': blob, 'prev': (got['updatedAt'] as num?)?.toInt() ?? 0});
      if (got['ok'] == true) return !_disposed && _done();
      if (got['conflict'] != true) return false;
    }
    return false;
  }

  bool _done() {
    final first = !_synced;
    _synced = true;
    _syncedAt = _now();
    if (first) {
      _readyAt = _now();
      unawaited(_restoreKeep());
    }
    if (first || _gained) {
      _gained = false;
      onReady?.call();
    }
    _timer ??= Timer.periodic(tick, (_) => unawaited(onTick()));
    announceIfStale();
    return true;
  }

  void announceIfStale() {
    final p = selfPublic;
    if (p == null) return;
    final a = announced?.call();
    if (a != null && a.day == p.day && a.ec == p.ec) return;
    final last = _triedAt;
    if (a != null &&
        a.day >= p.day &&
        a.ec != p.ec &&
        (last == null || _now().difference(last) >= retry)) {
      unawaited(sync(force: true));
      return;
    }
    announce?.call();
  }

  Future<void> onTick() async {
    if (!_synced || _disposed || !can()) return;
    await sync();
    announceIfStale();
    await advance();
    if (!keepsHistory()) unawaited(forgetServer());
    unawaited(flushKeep());
  }

  Future<bool> advance() async {
    final ready = _readyAt;
    if (!_synced ||
        _skewMs == null ||
        ready == null ||
        _now().difference(ready) < settle ||
        !messagesRead()) {
      return false;
    }
    final next = fsAdvanceAll(_chains, today, keepDays);
    if (next.isEmpty || fsSame(next, _chains)) return false;
    await store(next);
    return true;
  }

  Future<void> applyKeepDays() async {
    final running = _syncing;
    if (running != null) await running;
    _syncedAt = null;
    if (await sync(force: true)) await advance();
  }

  Future<void> forgetServer({bool now = false}) async {
    final last = _forgotAt;
    if (_disposed ||
        (!now && last != null && _now().difference(last).inHours < 24)) {
      return;
    }
    _forgotAt = _now();
    final before = (today - fsKeepDays) * 86400;
    try {
      for (var i = 0; i < 50; i++) {
        final r = await request('pm-forget', {'before': before});
        if (_disposed || keepsHistory()) return;
        if (r['more'] != true) break;
      }
      await historyRows?.call();
    } catch (_) {
      _forgotAt = null;
    }
  }

  Future<void> keep(NostrEvent wrap, {NostrEvent? seal}) async {
    if (_disposed || !isPq3Payload(wrap.content)) return;
    if (!wrap.tags.any((t) => t.length > 1 && t[0] == 'p' && t[1] == pubkey)) {
      return;
    }
    final kem = selfKem();
    if (kem == null || !_kept.add(wrap.id)) return;
    if (_kept.length > 6000) {
      final last = _kept.skip(_kept.length - 4000).toList();
      _kept
        ..clear()
        ..addAll(last);
    }
    try {
      final from = seal ?? sealOf(wrap) ?? await openSeal?.call(wrap);
      if (from == null || _disposed) {
        _kept.remove(wrap.id);
        return;
      }
      final kept = await fsKeepWrap(wrap, from, kem);
      _queue.add({'id': wrap.id, 'event': kept.toJson()});
      while (_queue.length > keepMax) {
        _queue.removeAt(0);
      }
    } catch (_) {
      _kept.remove(wrap.id);
      return;
    }
    unawaited(_persistKeep());
    _armKeep(keepFlush);
  }

  void _armKeep(Duration after) {
    if (_disposed) return;
    _keepTimer ??= Timer(after, () {
      _keepTimer = null;
      unawaited(flushKeep());
    });
  }

  Future<void> _persistKeep() async {
    try {
      await keepSave?.call(_queue.isEmpty
          ? <String, dynamic>{}
          : {'pubkey': pubkey, 'items': List.of(_queue)});
    } catch (_) {}
  }

  Future<void> _restoreKeep() async {
    try {
      final st = await keepLoad?.call();
      if (st == null || _disposed || st['pubkey'] != pubkey) return;
      final items = st['items'];
      if (items is! List) return;
      for (final it in items) {
        if (it is! Map || it['id'] is! String || it['event'] is! Map) continue;
        if (_queue.any((q) => q['id'] == it['id'])) continue;
        _queue.add(it.cast<String, dynamic>());
      }
      if (_queue.isNotEmpty) _armKeep(keepFlush);
    } catch (_) {}
  }

  Future<void> flushKeep() async {
    if (_queue.isEmpty || _keepBusy || _disposed) return;
    if (!keepsHistory()) {
      _queue.clear();
      await _persistKeep();
      return;
    }
    _keepBusy = true;
    final items = _queue.take(keepBatch).toList();
    var ok = false;
    try {
      ok = (await request('pm-keep', {'items': items}))['ok'] == true;
    } catch (_) {}
    _keepBusy = false;
    if (_disposed) return;
    if (ok) {
      _queue.removeWhere(items.contains);
      await _persistKeep();
    }
    if (_queue.isNotEmpty) {
      _armKeep(ok ? keepFlush : const Duration(minutes: 1));
    }
  }

  String rowPlan(String dTag) {
    if (!dTag.startsWith('nymchat-history-') &&
        dTag != 'nymchat-notifications') {
      return '';
    }
    if (!keepsHistory()) return 'skip';
    return active ? 'server' : '';
  }

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    _keepTimer?.cancel();
    _chains = const [];
    _dayCache.clear();
    _queue.clear();
  }
}
