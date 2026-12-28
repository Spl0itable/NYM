import 'dart:async';
import 'dart:convert';
import 'dart:collection';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../../core/constants/relays.dart';
import '../../features/messages/bridge_block.dart';
import '../../features/relays/relay_add.dart';
import '../../features/relays/relay_block.dart';
import '../nostr/event_provenance.dart';
import '../../models/nostr_event.dart';
import 'cover_traffic.dart';
import 'held_publishes.dart';
import 'live_sub_retry.dart';
import 'publish_tap.dart';
import 'relay_connection.dart';
import 'relay_message.dart';
import 'relay_stats.dart';
import 'session_bans.dart';

/// Bounded seen-id set that surfaces cross-relay duplicates once; evicts oldest first.
class EventDeduper {
  EventDeduper({this.maxIds = 10000});

  final int maxIds;
  final Set<String> _seen = <String>{};

  /// Records [id]; true when new, false when already seen.
  bool add(String id) {
    if (_seen.contains(id)) return false;
    _seen.add(id);
    if (_seen.length > maxIds) {
      // Evict oldest; Dart Sets preserve insertion order.
      final overflow = _seen.length - maxIds;
      final toRemove = _seen.take(overflow).toList();
      _seen.removeAll(toRemove);
    }
    return true;
  }

  bool contains(String id) => _seen.contains(id);
  void forget(String id) => _seen.remove(id);
  int get length => _seen.length;
  void clear() => _seen.clear();
}

String copyKey(NostrEvent event) => '${event.id}:${event.sig}';

String generateSubId([Random? rng]) {
  final r = rng ?? Random();
  // 11 base36 chars, about 56 bits, like JS `Math.random().toString(36)`.
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  final sb = StringBuffer();
  for (var i = 0; i < 11; i++) {
    sb.write(chars[r.nextInt(36)]);
  }
  return sb.toString();
}

const Duration kSubRetireGrace = Duration(milliseconds: 1500);

const Duration kSubRetireCap = Duration(seconds: 10);

void Function() retireAfterAnswer(
  Subscription old,
  Subscription next, {
  Duration grace = kSubRetireGrace,
  Duration cap = kSubRetireCap,
  void Function()? onRetired,
}) {
  var done = false;
  Timer? graceTimer;
  Timer? capTimer;
  void retire() {
    if (done) return;
    done = true;
    graceTimer?.cancel();
    capTimer?.cancel();
    unawaited(old.close());
    onRetired?.call();
  }

  capTimer = Timer(cap, retire);
  unawaited(next.firstEose.then((_) {
    if (done) return;
    graceTimer = Timer(grace, retire);
  }));
  return retire;
}

/// Injected async signature verifier; defaults to accept-all so this layer needs no crypto.
typedef EventVerifier = Future<bool> Function(NostrEvent event);

Future<bool> _acceptAll(NostrEvent _) async => true;

/// Pool surface shared by direct [RelayPool] and `RelayPoolProxy`.
abstract interface class PoolTransport {
  void closeSubscription(Subscription sub);

  Subscription subscribe(List<NostrFilter> filters, {String? subId});

  void connectAll();

  /// Applies the geo-relay set: proxy mode re-shards, direct mode opens sockets and back-fills subs.
  void updateGeoRelays(List<String> geoRelayUrls);

  /// Broadcasts [event]; returns how many relays/shards accepted it.
  Future<int> publish(NostrEvent event);

  /// Publishes a kind-1059 DM; proxy mode sends `["DM_EVENT",e]` so default relays get priority.
  Future<int> publishDm(NostrEvent event);

  /// Publishes a geohash event; proxy mode sends `["GEO_EVENT",e,[urls]]` when [closestRelayUrls] is set.
  Future<int> publishGeo(NostrEvent event, List<String> closestRelayUrls);

  int get connectedCount;

  /// Connected relay URLs, used by the geo-relay keep-alive to spot drops.
  Set<String> get connectedRelayUrls;

  /// Admission check for geohash events by delivering relay; null admits all, and unjudgeable events pass.
  set geoOriginAllows(bool Function(NostrEvent event, String? relayUrl)? fn);

  /// Live traffic counters aggregated across every socket, for the Network Stats modal.
  RelayStats get stats;

  Future<void> disconnectAll();
}

/// Multi-relay subscription emitting deduped, optionally verified events; [eose] completes on quorum or timeout.
class Subscription {
  Subscription._(
    this.subId,
    this._transport,
    this._verify,
    this._relayCount, {
    required this._eoseQuorum,
    required this._eoseTimeout,
    this._onRejected,
    this._countsRelays = true,
  });

  /// Transport-agnostic constructor used by both pool transports.
  factory Subscription.forTransport(
    String subId,
    PoolTransport transport,
    EventVerifier verify,
    int relayCount, {
    required double eoseQuorum,
    required Duration eoseTimeout,
    void Function(NostrEvent event)? onRejected,
    bool countsRelays = true,
  }) =>
      Subscription._(
        subId,
        transport,
        verify,
        relayCount,
        eoseQuorum: eoseQuorum,
        eoseTimeout: eoseTimeout,
        onRejected: onRejected,
        countsRelays: countsRelays,
      );

  final String subId;
  PoolTransport _transport;
  final EventVerifier _verify;
  final int _relayCount;
  final double _eoseQuorum;
  final Duration _eoseTimeout;
  final void Function(NostrEvent event)? _onRejected;
  final bool _countsRelays;

  final EventDeduper _deduper = EventDeduper();
  final EventDeduper _delivered = EventDeduper();
  final StreamController<NostrEvent> _events =
      StreamController<NostrEvent>.broadcast();
  final Completer<void> _eose = Completer<void>();
  final Completer<void> _firstEose = Completer<void>();
  final Set<String> _eosedRelays = <String>{};
  final Set<String> _relaysAnswered = <String>{};
  Completer<void>? _everyRelay;
  Timer? _eoseTimer;
  bool _closed = false;
  bool _answered = false;

  Stream<NostrEvent> get events => _events.stream;

  bool get answered => _answered;

  int _verifying = 0;
  Completer<void>? _drained;

  Future<void> get drained => _verifying == 0
      ? Future<void>.value()
      : (_drained ??= Completer<void>()).future;

  Future<void> get eose => _eose.future;

  bool get everyRelayAnswered =>
      _countsRelays && _relaysAnswered.length >= max(1, _relayCount);

  Future<void> get everyRelay => everyRelayAnswered || _closed
      ? Future<void>.value()
      : (_everyRelay ??= Completer<void>()).future;

  void _settleEveryRelay() {
    final waiting = _everyRelay;
    _everyRelay = null;
    waiting?.complete();
  }

  Future<void> get firstEose => _firstEose.future;

  /// True once closed; cached subscriptions must be re-created, not reused.
  bool get isClosed => _closed;

  void _start() => startEose();

  void adoptTransport(PoolTransport transport) {
    _transport = transport;
  }

  /// Arms the EOSE timeout; public so the proxy transport can drive it.
  void startEose() {
    _eoseTimer = Timer(_eoseTimeout, _completeEose);
  }

  /// Handles an EVENT from [relayUrl]; the proxy dedupes globally first, making this pass a no-op.
  Future<void> onEvent(String relayUrl, NostrEvent event) async {
    if (_closed) return;
    if (_delivered.contains(event.id)) return;
    final key = copyKey(event);
    if (!_deduper.add(key)) return;
    _verifying++;
    try {
      final ok = await _verify(event);
      if (!ok) {
        _deduper.forget(key);
        _onRejected?.call(event);
        return;
      }
      if (_closed) return;
      if (!_delivered.add(event.id)) return;
      _answered = true;
      if (!_events.isClosed) _events.add(event);
    } finally {
      if (--_verifying == 0) {
        final waiting = _drained;
        _drained = null;
        waiting?.complete();
      }
    }
  }

  void onEose(String relayUrl, {bool closed = false}) {
    if (_closed) return;
    if (!closed) {
      _answered = true;
      if (!_firstEose.isCompleted) _firstEose.complete();
      _relaysAnswered.add(relayUrl);
      if (everyRelayAnswered) _settleEveryRelay();
    }
    _eosedRelays.add(relayUrl);
    final needed = max(1, (_relayCount * _eoseQuorum).ceil());
    if (_eosedRelays.length >= needed) {
      _completeEose();
    }
  }

  void _completeEose() {
    _eoseTimer?.cancel();
    _eoseTimer = null;
    if (!_eose.isCompleted) _eose.complete();
  }

  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    _eoseTimer?.cancel();
    _eoseTimer = null;
    _transport.closeSubscription(this);
    if (!_eose.isCompleted) _eose.complete();
    if (!_firstEose.isCompleted) _firstEose.complete();
    _settleEveryRelay();
    await _events.close();
  }
}

/// Direct WebSocket relay pool; transport only, with verification injected.
class RelayPool implements PoolTransport, CoverSender {
  RelayPool({
    required List<String> relays,
    EventVerifier? verify,
    Set<String>? writeOnlyRelays,
    Iterable<String>? blockedRelays,
    RelayConnection Function(String url)? connectionFactory,
    DialGate? gate,
    this._appRelayVia,
    RelayConnection Function(String url, String via)? appConnectionFactory,
    Random? random,
    this.eoseQuorum = 0.6,
    this.eoseTimeout = const Duration(seconds: 4),
    Duration heldWait = const Duration(seconds: 15),
  })  : _verify = verify ?? _acceptAll,
        _held = HeldPublishes(max: heldMax, wait: heldWait),
        _writeOnly = writeOnlyRelays ?? RelayConfig.writeOnlyRelays,
        _blocked = RelayBlock.toSet(blockedRelays),
        _connectionFactory =
            connectionFactory ?? _gatedFactory(gate ?? DialGate()),
        _appConnectionFactory =
            appConnectionFactory ?? RelayConnection.viaPool,
        _rng = random ?? Random() {
    _baseRelays.addAll(relays);
    for (final url in relays) {
      if (url == RelayConfig.appRelay && _appRelayVia == null) continue;
      _wanted.add(url);
      _addRelayInternal(url);
    }
  }

  static RelayConnection Function(String url) _gatedFactory(DialGate gate) =>
      (url) => RelayConnection(url, gate: gate);

  String? _appRelayVia;

  final RelayConnection Function(String url, String via) _appConnectionFactory;

  String? get appRelayVia => _appRelayVia;

  void setAppRelayVia(String? via) {
    if (via == _appRelayVia) return;
    _appRelayVia = via;
    const app = RelayConfig.appRelay;
    if (_connections.containsKey(app)) unawaited(removeRelay(app));
    if (via == null) {
      _wanted.remove(app);
      return;
    }
    if (_started) {
      addRelay(app);
    } else {
      _wanted.add(app);
      _addRelayInternal(app);
    }
  }

  Set<String> _blocked;

  final Set<String> _wanted = {};

  bool _started = false;

  Set<String> get blockedRelays => Set.unmodifiable(_blocked);

  bool isRelayBlocked(String url) => RelayBlock.isBlocked(_blocked, url);

  void setBlockedRelays(Iterable<String> urls) {
    final next = RelayBlock.toSet(urls);
    if (next.length == _blocked.length && next.containsAll(_blocked)) return;
    _blocked = next;
    for (final url in _connections.keys.toList()) {
      if (isRelayBlocked(url)) unawaited(removeRelay(url));
    }
    for (final url in _wanted) {
      if (isRelayBlocked(url) || _connections.containsKey(url)) continue;
      if (_started) {
        addRelay(url);
      } else {
        _addRelayInternal(url);
      }
    }
  }

  List<String> _added = const [];

  final Set<String> _geoUrls = {};

  List<String> get addedRelays => List.unmodifiable(_added);

  bool isConnecting(String url) {
    final c = _connections[url];
    if (c == null) return false;
    return c.status == RelayStatus.connecting || c.reconnectPending;
  }

  Set<String> Function()? anonKeys;

  Set<String> Function()? anonLane;

  bool _anonEventFor(String url, NostrEvent event) =>
      _added.contains(url) && _isAnon(event);

  bool _isAnon(NostrEvent event) {
    return RelayAdd.anonEvent(event.toJson(), anonKeys?.call() ?? const <String>{},
        anonLane?.call() ?? const <String>{});
  }

  void setAddedRelays(Iterable<String> urls) {
    final next = [
      for (final u in urls)
        if (u != RelayConfig.appRelay) u
    ];
    final gone = [
      for (final u in _added)
        if (!next.contains(u)) u
    ];
    final fresh = [
      for (final u in next)
        if (!_added.contains(u)) u
    ];
    _added = next;
    for (final u in gone) {
      if (RelayConfig.defaultRelays.contains(u) || _geoUrls.contains(u)) continue;
      _wanted.remove(u);
      unawaited(removeRelay(u));
    }
    for (final u in fresh) {
      if (_started) {
        addRelay(u);
      } else {
        _wanted.add(u);
        _addRelayInternal(u);
      }
    }
  }

  final Set<String> _baseRelays = {};

  bool _geoOnly(String url) =>
      _geoUrls.contains(url) &&
      !_baseRelays.contains(url) &&
      !_added.contains(url) &&
      url != RelayConfig.appRelay &&
      !RelayConfig.defaultRelays.contains(url);

  static bool _geoShaped(NostrFilter f) => (f.tags['g'] ?? const []).isNotEmpty;

  bool Function(NostrEvent event)? quietEvent;

  List<NostrFilter> Function(List<NostrFilter> filters)? quietFilters;

  void Function(Subscription sub)? onSubClosed;

  List<NostrFilter>? _filtersFor(String url, List<NostrFilter> filters) {
    final quiet = quietFilters;
    if (url == RelayConfig.appRelay && quiet != null) {
      final own = quiet(filters);
      return own.isEmpty ? null : own;
    }
    if (_geoOnly(url)) {
      final geo = [
        for (final f in filters)
          if (_geoShaped(f)) f
      ];
      return geo.isEmpty ? null : geo;
    }
    if (!_added.contains(url)) return filters;
    final keys = anonKeys?.call() ?? const <String>{};
    if (keys.isEmpty) return filters;
    final frame = <dynamic>['REQ', '', for (final f in filters) f.toJson()];
    final out = RelayAdd.stripKeys(frame, keys);
    if (identical(out, frame)) return filters;
    if (out == null) return null;
    return [
      for (final f in out.skip(2))
        NostrFilter.fromJson(Map<String, dynamic>.from(f as Map))
    ];
  }

  void _subscribeOn(String url, RelayConnection conn, String subId,
      List<NostrFilter> filters) {
    final routes = _routes[subId];
    final own = routes == null ? filters : routes[url];
    if (own == null || own.isEmpty) return;
    final f = _filtersFor(url, own);
    if (f != null) _reqOn(url, conn, subId, f);
  }

  static const int maxFiltersPerReq = 10;

  final Map<String, int> _filterCap = {};

  final Map<String, Map<String, _Parts>> _parts = {};

  final Map<String, Map<String, List<NostrFilter>>> _routes = {};

  static String _parentOf(String subId) {
    final i = subId.indexOf('~c');
    return i > 0 ? subId.substring(0, i) : subId;
  }

  static bool _scopedFilter(NostrFilter f) =>
      (f.authors?.isNotEmpty ?? false) ||
      (f.tags['p']?.isNotEmpty ?? false) ||
      (f.tags['#p']?.isNotEmpty ?? false);

  static List<List<NostrFilter>> _split(List<NostrFilter> filters, int cap) {
    if (filters.length <= cap) return [filters];
    final out = <List<NostrFilter>>[];
    for (final scoped in const [false, true]) {
      final group = [
        for (final f in filters)
          if (_scopedFilter(f) == scoped) f
      ];
      for (var i = 0; i < group.length; i += cap) {
        out.add(group.sublist(i, min(i + cap, group.length)));
      }
    }
    return out;
  }

  void _reqOn(String url, RelayConnection conn, String subId,
      List<NostrFilter> filters) {
    final pieces = _split(filters, _filterCap[url] ?? maxFiltersPerReq);
    final ids = pieces.length == 1
        ? [subId]
        : [for (var i = 0; i < pieces.length; i++) '$subId~c$i'];
    final byParent = _parts.putIfAbsent(url, () => {});
    final before = byParent[subId]?.ids ?? [subId];
    for (final id in before) {
      if (!ids.contains(id)) conn.unsubscribe(id);
    }
    if (ids.length == 1) {
      byParent.remove(subId);
    } else {
      byParent[subId] = _Parts(ids, pieces);
    }
    for (var i = 0; i < ids.length; i++) {
      conn.subscribe(ids[i], pieces[i]);
    }
  }

  void _unsubscribeOn(String url, RelayConnection conn, String subId) {
    final parts = _parts[url]?.remove(subId);
    for (final id in parts?.ids ?? const <String>[]) {
      conn.unsubscribe(id);
    }
    conn.unsubscribe(subId);
  }

  bool _partDone(String url, String parent, String id, {required bool eose}) {
    final parts = _parts[url]?[parent];
    if (parts == null) return true;
    parts.waiting.remove(id);
    if (eose) parts.eosed = true;
    return parts.waiting.isEmpty;
  }

  bool _partEosed(String url, String parent) =>
      _parts[url]?[parent]?.eosed ?? false;

  static final RegExp _tooManyFilters = RegExp(
      r'max[_\s-]?filters|too many filters|filters?[;,]?\s+the limit is|\barr too big\b|at most \d+ filters',
      caseSensitive: false);

  static final RegExp _filterLimit = RegExp(
      r'max[_\s-]?filters\D{0,3}(\d+)|the limit is (\d+)|at most (\d+) filters',
      caseSensitive: false);

  bool _resplit(String url, String subId, String reason) {
    if (!_tooManyFilters.hasMatch(reason)) return false;
    final parent = _parentOf(subId);
    final conn = _connections[url];
    final sub = _subscriptions[parent];
    if (_disposed || conn == null || sub == null || sub.isClosed) return false;
    final parts = _parts[url]?[parent];
    final i = parts?.ids.indexOf(subId) ?? -1;
    final routes = _routes[parent];
    final all = _filtersFor(url,
        (routes == null ? _activeFilters[parent] : routes[url]) ?? const []);
    if (all == null) return false;
    final sent = parts == null ? all.length : (i < 0 ? 0 : parts.pieces[i].length);
    if (sent < 2) return false;
    final m = _filterLimit.firstMatch(reason);
    final named =
        int.tryParse(m?.group(1) ?? m?.group(2) ?? m?.group(3) ?? '') ?? 0;
    final next = named >= 1 && named < sent ? named : (sent + 1) ~/ 2;
    _filterCap[url] = min(_filterCap[url] ?? maxFiltersPerReq, next);
    _reqOn(url, conn, parent, all);
    return true;
  }

  static final RegExp _authReason = RegExp(
      r'auth[\s\-_:]*required|\bauthentic|nip-?42',
      caseSensitive: false);

  bool _scopedOn(String url, String parent) {
    final routes = _routes[parent];
    final filters = _filtersFor(url,
            (routes == null ? _activeFilters[parent] : routes[url]) ?? const []) ??
        const [];
    return filters.any(_scopedFilter);
  }

  static const int _dmIdCap = 256;

  final LinkedHashSet<String> _dmIds = LinkedHashSet<String>();

  void _noteDm(NostrEvent event) {
    if (event.kind != 1059) return;
    _dmIds.add(event.id);
    while (_dmIds.length > _dmIdCap) {
      _dmIds.remove(_dmIds.first);
    }
  }

  final LinkedHashMap<String, int> _sentKinds = LinkedHashMap<String, int>();

  final Map<String, Set<int>> _writeRefused = {};

  void _noteSentKind(NostrEvent event) {
    if (event.id.isEmpty || event.kind == 1059) return;
    _sentKinds.remove(event.id);
    _sentKinds[event.id] = event.kind;
    while (_sentKinds.length > 1000) {
      _sentKinds.remove(_sentKinds.keys.first);
    }
  }

  bool _refusesWrite(String url, int kind) =>
      _writeRefused[url]?.contains(kind) ?? false;

  void _noteWriteRefusal(
      String relayUrl, String eventId, bool accepted, String reason) {
    if (!isWriteRefusal(accepted, reason)) return;
    if (relayUrl == RelayConfig.appRelay) return;
    if (RelayConfig.defaultRelays.contains(relayUrl)) return;
    if (_added.contains(relayUrl)) return;
    final kind = _sentKinds[eventId];
    if (kind == null) return;
    final kinds = _writeRefused[relayUrl];
    if (kinds == null) {
      if (_writeRefused.length >= 256) return;
      _writeRefused[relayUrl] = {kind};
    } else if (kinds.length < 64) {
      kinds.add(kind);
    }
  }

  static const int sendWaitMax = 64;

  static const Duration sendWait = Duration(seconds: 15);

  int _sendWaiting = 0;

  void _sendWhenOpen(RelayConnection conn, NostrEvent event) {
    if (_sendWaiting >= sendWaitMax) return;
    _sendWaiting++;
    unawaited(conn.statusStream
        .firstWhere((s) => s == RelayStatus.connected)
        .timeout(sendWait)
        .then<Object?>((_) => conn.publish(event), onError: (Object _) => null)
        .whenComplete(() => _sendWaiting--));
  }

  Subscription subscribeRouted(Map<String, List<NostrFilter>> routes,
      {String? subId}) {
    final id = subId ?? generateSubId(_rng);
    final readable = [
      for (final e in routes.entries)
        if (_connections.containsKey(e.key) &&
            _isReadable(e.key) &&
            e.value.isNotEmpty &&
            _filtersFor(e.key, e.value) != null)
          e.key
    ].length;
    final sub = Subscription._(
      id,
      this,
      _verify,
      readable,
      eoseQuorum: eoseQuorum,
      eoseTimeout: eoseTimeout,
    );
    _subscriptions[id] = sub;
    _routes[id] = Map<String, List<NostrFilter>>.unmodifiable(routes);
    _activeFilters[id] = [for (final f in routes.values) ...f];
    sub._start();
    for (final entry in _connections.entries) {
      if (_isReadable(entry.key)) {
        _subscribeOn(entry.key, entry.value, id, const []);
      }
    }
    return sub;
  }

  static const int heldMax = 16;

  final EventVerifier _verify;
  final HeldPublishes<PoolTransport> _held;
  bool _disposed = false;
  final Set<String> _writeOnly;
  final RelayConnection Function(String url) _connectionFactory;
  final Random _rng;

  /// Fraction of relays that must EOSE before [Subscription.eose] completes (at least one).
  final double eoseQuorum;
  final Duration eoseTimeout;

  final Map<String, RelayConnection> _connections = {};
  final Map<String, StreamSubscription<RelayMessage>> _msgSubs = {};
  final Map<String, StreamSubscription<RelayStatus>> _statusSubs = {};

  final Map<String, Subscription> _subscriptions = {};

  /// Pool-level throughput history (last 60 per-second counts), fed by [_sampler].
  final List<int> _throughputHistory = [];

  /// 1s sampler that aggregates per-socket counts into [_throughputHistory] and resets them.
  Timer? _sampler;

  bool get _isWritable => true;
  bool _isReadable(String url) => !_writeOnly.contains(url);

  List<String> get relayUrls => _connections.keys.toList();

  @override
  int get connectedCount =>
      _connections.values.where((c) => c.isConnected).length;

  Map<String, bool> get connectionStatus =>
      {for (final e in _connections.entries) e.key: e.value.isConnected};

  @override
  Set<String> get connectedRelayUrls => {
        for (final e in _connections.entries)
          if (e.value.isConnected) e.key,
      };

  /// Fresh aggregate of every socket's counters plus the pool-owned throughput history.
  @override
  RelayStats get stats {
    final agg = RelayStats(
      throughputHistory: List<int>.from(_throughputHistory),
    );
    for (final conn in _connections.values) {
      final s = conn.stats;
      agg.bytesReceived += s.bytesReceived;
      agg.bytesSent += s.bytesSent;
      agg.totalEvents += s.totalEvents;
      agg.eventsThisSecond += s.eventsThisSecond;
      s.eventsPerRelay.forEach((url, n) {
        agg.eventsPerRelay[url] = (agg.eventsPerRelay[url] ?? 0) + n;
      });
      // One socket per url here, so latency is a straight copy.
      s.latencyPerRelay.forEach((url, ms) {
        agg.latencyPerRelay[url] = ms;
      });
      s.kindStatsPerRelay.forEach((url, perKind) {
        agg.kindStatsPerRelay[url] = {
          for (final e in perKind.entries) e.key: e.value.copy(),
        };
      });
    }
    return agg;
  }

  /// Starts the 1s throughput sampler (idempotent).
  void _startSampler() {
    if (_sampler != null) return;
    _sampler = Timer.periodic(const Duration(seconds: 1), (_) {
      var events = 0;
      for (final conn in _connections.values) {
        events += conn.stats.eventsThisSecond;
        conn.stats.eventsThisSecond = 0;
      }
      _throughputHistory.add(events);
      while (_throughputHistory.length > RelayStats.throughputCap) {
        _throughputHistory.removeAt(0);
      }
    });
  }

  void _stopSampler() {
    _sampler?.cancel();
    _sampler = null;
  }

  void _addRelayInternal(String url) {
    if (_connections.containsKey(url)) return;
    if (isRelayBlocked(url)) return;
    final via = _appRelayVia;
    final conn = url == RelayConfig.appRelay && via != null
        ? _appConnectionFactory(url, via)
        : _connectionFactory(url);
    _connections[url] = conn;
    _msgSubs[url] = conn.messages.listen((msg) => _onRelayMessage(url, msg));
    _statusSubs[url] = conn.statusStream.listen((status) {
      if (status == RelayStatus.connected) _held.flush(this);
      _noteCount();
    });
  }

  void Function()? onConnectedChanged;

  int _notedCount = 0;

  void _noteCount() {
    if (_disposed) return;
    final n = connectedCount;
    if (n == _notedCount) return;
    _notedCount = n;
    onConnectedChanged?.call();
  }

  final Set<String> _bannedRelays = {};

  Set<String> get bannedRelays => Set.unmodifiable(_bannedRelays);

  /// Adds a relay; when already connected it connects and back-fills active subscriptions.
  void addRelay(String url) {
    if (url == RelayConfig.appRelay && _appRelayVia == null) return;
    _wanted.add(url);
    if (_bannedRelays.contains(url)) return;
    if (isRelayBlocked(url)) return;
    if (_connections.containsKey(url)) return;
    _addRelayInternal(url);
    final conn = _connections[url]!;
    conn.connect();
    if (_isReadable(url)) {
      for (final sub in _subscriptions.values) {
        _subscribeOn(url, conn, sub.subId, _activeFilters[sub.subId] ?? const []);
      }
    }
  }

  Future<void> removeRelay(String url) async {
    final conn = _connections.remove(url);
    _parts.remove(url);
    await _msgSubs.remove(url)?.cancel();
    await _statusSubs.remove(url)?.cancel();
    await conn?.close();
  }

  @override
  void connectAll() {
    _disposed = false;
    _started = true;
    _sessionBans.resume();
    _startSampler();
    for (final conn in _connections.values) {
      conn.connect();
    }
    if (connectedCount > 0) _held.flush(this);
  }

  static const Duration resumeProbeTimeout = Duration(seconds: 3);

  bool _livenessHeld = false;

  void holdLiveness() {
    _livenessHeld = true;
    for (final conn in _connections.values) {
      conn.hold();
    }
  }

  static const int wakeBatch = 32;
  static const Duration wakeStep = Duration(milliseconds: 250);
  Timer? _wakeTimer;

  bool Function()? holdSessionBans;

  late final SessionBans _sessionBans = SessionBans(() => relayClock(),
      _releaseSessionBans, () => holdSessionBans?.call() ?? false);

  void _releaseSessionBans(List<String> urls) {
    for (final url in urls) {
      _bannedRelays.remove(url);
      if (_disposed || !_started) continue;
      if (!_wanted.contains(url) || _connections.containsKey(url)) continue;
      addRelay(url);
    }
  }

  void wake({bool network = false}) {
    if (_disposed || !_started || _livenessHeld) return;
    if (network) _sessionBans.expire(all: true);
    _wakeTimer?.cancel();
    final queue = ListQueue<String>.from([
      for (final u in _connections.keys)
        if (!_geoOnly(u)) u,
      for (final u in _connections.keys)
        if (_geoOnly(u)) u,
    ]);
    void step() {
      _wakeTimer = null;
      if (_disposed || !_started || _livenessHeld) return;
      for (var i = 0; i < wakeBatch && queue.isNotEmpty; i++) {
        final conn = _connections[queue.removeFirst()];
        if (conn == null) continue;
        if (conn.isConnected) {
          conn.checkAlive(resumeProbeTimeout);
        } else {
          conn.reconnectNow();
        }
      }
      if (queue.isNotEmpty) _wakeTimer = Timer(wakeStep, step);
    }

    step();
  }

  void retryNow() {
    if (_disposed || !_started || _livenessHeld) return;
    for (final conn in _connections.values.toList()) {
      conn.retryNow();
    }
  }

  /// Direct mode: opens and back-fills a socket per new geo relay url; skips present or blocked urls.
  @override
  void updateGeoRelays(List<String> geoRelayUrls) {
    for (final url in geoRelayUrls) {
      if (!url.startsWith('wss://')) continue;
      _geoUrls.add(url);
      if (_connections.containsKey(url)) continue;
      addRelay(url);
    }
  }

  @override
  Future<void> disconnectAll() async {
    _disposed = true;
    _sessionBans.stop();
    _liveRetry.dispose();
    _started = false;
    for (final c in _connections.values) {
      c.retire();
    }
    _wakeTimer?.cancel();
    _wakeTimer = null;
    _held.dropAll();
    _stopSampler();
    _parts.clear();
    _routes.clear();
    final subs = _subscriptions.values.toList();
    for (final s in subs) {
      await s.close();
    }
    for (final s in _msgSubs.values.toList()) {
      await s.cancel();
    }
    for (final s in _statusSubs.values.toList()) {
      await s.cancel();
    }
    _msgSubs.clear();
    _statusSubs.clear();
    final conns = _connections.values.toList();
    _connections.clear();
    for (final c in conns) {
      await c.close();
    }
  }

  /// Active filters per subId, for back-filling newly added relays.
  final Map<String, List<NostrFilter>> _activeFilters = {};

  /// Subscribes across all readable relays.
  @override
  Subscription subscribe(List<NostrFilter> filters, {String? subId}) {
    final id = subId ?? generateSubId(_rng);
    final readable = _connections.keys
        .where((u) => _isReadable(u) && _filtersFor(u, filters) != null)
        .length;
    final sub = Subscription._(
      id,
      this,
      _verify,
      readable,
      eoseQuorum: eoseQuorum,
      eoseTimeout: eoseTimeout,
    );
    _subscriptions[id] = sub;
    _activeFilters[id] = filters;
    sub._start();
    for (final entry in _connections.entries) {
      if (_isReadable(entry.key)) {
        _subscribeOn(entry.key, entry.value, id, filters);
      }
    }
    return sub;
  }

  @override
  void closeSubscription(Subscription sub) {
    _subscriptions.remove(sub.subId);
    _activeFilters.remove(sub.subId);
    onSubClosed?.call(sub);
    for (final entry in _connections.entries) {
      if (_isReadable(entry.key)) {
        _unsubscribeOn(entry.key, entry.value, sub.subId);
      }
    }
    _routes.remove(sub.subId);
  }

  /// Live subscriptions and filters, for replay onto a replacement pool after a swap.
  Map<String, ({Subscription sub, List<NostrFilter> filters})>
      activeSubscriptions() => {
            for (final e in _subscriptions.entries)
              e.key: (
                sub: e.value,
                filters: _activeFilters[e.key] ?? const [],
              ),
          };

  /// Adopts [sub] from a previous pool and re-issues its REQ; its dedup suppresses repeats.
  void replaySubscription(Subscription sub, List<NostrFilter> filters) {
    if (sub.isClosed) return;
    sub.adoptTransport(this);
    final id = sub.subId;
    _subscriptions[id] = sub;
    _activeFilters[id] = filters;
    for (final entry in _connections.entries) {
      if (_isReadable(entry.key)) {
        _subscribeOn(entry.key, entry.value, id, filters);
      }
    }
  }

  void handOverHeld(PoolTransport next) => _held.flush(next);

  List<NostrEvent> get heldEvents => _held.events;

  /// Closes sockets but keeps [Subscription]s alive for the direct/proxy swap.
  Future<void> disconnectSocketsOnly() async {
    _liveRetry.dispose();
    _wakeTimer?.cancel();
    _wakeTimer = null;
    _stopSampler();
    _subscriptions.clear();
    _activeFilters.clear();
    _parts.clear();
    _routes.clear();
    for (final c in _connections.values) {
      c.retire();
    }
    final closing = [for (final c in _connections.values) c.close()];
    _connections.clear();
    for (final s in _msgSubs.values) {
      await s.cancel();
    }
    for (final s in _statusSubs.values) {
      await s.cancel();
    }
    _msgSubs.clear();
    _statusSubs.clear();
    await Future.wait(closing);
  }

  /// Broadcasts [event]; returns how many relays accepted it.
  @override
  Future<int> publish(NostrEvent event) => _publishTo(event, null);

  Future<int> _publishTo(NostrEvent event, Set<String>? geoTargets) async {
    if (!_disposed && !PublishTap.take(event, anon: _isAnon(event))) return 0;
    if (!_disposed && connectedCount == 0) {
      return _held.hold(
          (via) => geoTargets == null
              ? via.publish(event)
              : via.publishGeo(event, geoTargets.toList()),
          event: event);
    }
    final geoTagged = (event.tagValue('g') ?? '').isNotEmpty;
    _noteDm(event);
    _noteSentKind(event);
    final futures = <Future<OkMessage>>[];
    for (final entry in _connections.entries) {
      if (_anonEventFor(entry.key, event)) continue;
      if (entry.key == RelayConfig.appRelay &&
          (quietEvent?.call(event) ?? false)) {
        continue;
      }
      if (_refusesWrite(entry.key, event.kind)) continue;
      if (_geoOnly(entry.key) &&
          !(geoTargets?.contains(entry.key) ?? geoTagged)) {
        continue;
      }
      if (!entry.value.isConnected &&
          _writeOnly.contains(entry.key) &&
          isConnecting(entry.key)) {
        _sendWhenOpen(entry.value, event);
        continue;
      }
      // Write-only relays still receive EVENTs.
      if (_isWritable) {
        futures.add(entry.value.publish(event));
      }
    }
    if (futures.isEmpty) return 0;
    final results = await Future.wait(futures);
    return results.where((r) => r.accepted).length;
  }

  /// Direct mode has no proxy frames: DMs publish as plain EVENTs.
  @override
  Future<int> publishDm(NostrEvent event) {
    if (CoverTraffic.onSent != null) {
      CoverTraffic.onSent!(event, jsonEncode(event.toJson()).length + 13);
    }
    return publish(event);
  }

  @override
  bool get coverViaProxy => false;

  @override
  bool get coverReady => connectedCount > 0;

  @override
  int sendCover(String frame, {bool self = false}) {
    var n = 0;
    for (final c in _connections.values.toList()) {
      if (c.sendRaw(frame)) n++;
    }
    return n;
  }

  /// Direct mode has no proxy frames: geo events publish as plain EVENTs.
  @override
  Future<int> publishGeo(NostrEvent event, List<String> closestRelayUrls) =>
      _publishTo(event, closestRelayUrls.toSet());

  bool Function(NostrEvent event, String? relayUrl)? _geoOriginAllows;
  @override
  set geoOriginAllows(bool Function(NostrEvent event, String? relayUrl)? fn) =>
      _geoOriginAllows = fn;

  void _onRelayMessage(String relayUrl, RelayMessage msg) {
    switch (msg) {
      case EventMessage(:final subId, :final event):
        if (RelayConfig.isAppRelayOnly(
                event.kind, event.tagValue('g'), event.tagValue('d')) &&
            relayUrl != RelayConfig.appRelay) {
          return;
        }
        if (isBridgeBlockedEvent(event)) return;
        // Gate before verification and dedup, so a wrong-relay copy can't claim the id.
        final geoGate = _geoOriginAllows;
        if (geoGate != null && !geoGate(event, relayUrl)) return;
        // Record before dedup, since the discarded copies are the relay list.
        eventProvenance.record(event, relayUrl);
        final sub = _subscriptions[_parentOf(subId)];
        if (sub != null) {
          // Fire and forget; verification is async.
          unawaited(sub.onEvent(relayUrl, event));
        }
      case EoseMessage(:final subId):
        final parent = _parentOf(subId);
        if (_partDone(relayUrl, parent, subId, eose: true)) {
          _subscriptions[parent]?.onEose(relayUrl);
        }
      case ClosedMessage(:final subId, :final reason):
        if (_resplit(relayUrl, subId, reason)) return;
        final parent = _parentOf(subId);
        // Count a relay-side CLOSED as EOSE so the quorum doesn't stall.
        if (_partDone(relayUrl, parent, subId, eose: false)) {
          _subscriptions[parent]?.onEose(relayUrl,
              closed: !_partEosed(relayUrl, parent));
        }
        _noteLiveClosed(relayUrl, parent, reason);
        if (!_scopedOn(relayUrl, parent)) {
          _dropIfRelayWideRejection(relayUrl, reason);
        }
      case OkMessage(:final id, :final accepted, :final message):
        // OKs are handled per connection via publish() futures.
        if (!_dmIds.contains(id)) {
          _noteWriteRefusal(relayUrl, id, accepted, message);
        }
      case NoticeMessage(:final message):
        _dropIfRelayWideRejection(relayUrl, message);
    }
  }

  void Function(DateTime at)? onLiveSubClosed;

  void Function()? onLiveSubResent;

  bool Function(Subscription sub)? retiredSub;

  bool Function(Subscription sub)? liveSub;

  late final LiveSubRetry _liveRetry = LiveSubRetry(() => relayClock());

  void _noteLiveClosed(String url, String subId, String reason) {
    final sub = _subscriptions[subId];
    if (_disposed || sub == null || sub.isClosed) return;
    if (retiredSub?.call(sub) ?? false) return;
    if (!(liveSub?.call(sub) ?? true)) return;
    final at = _liveRetry.note(
        url, subId, reason, (ids, gap) => _resendClosed(url, ids, gap),
        gap: LiveSubRetry.opensGap(_activeFilters[subId]));
    if (at != null) onLiveSubClosed?.call(at);
  }

  void _resendClosed(String url, Set<String> ids, bool gap) {
    final conn = _connections[url];
    if (_disposed || conn == null || !conn.isConnected || !_isReadable(url)) {
      return;
    }
    for (final id in ids) {
      final sub = _subscriptions[id];
      final filters = _activeFilters[id];
      if (sub == null || sub.isClosed || filters == null) continue;
      if (retiredSub?.call(sub) ?? false) continue;
      if (!(liveSub?.call(sub) ?? true)) continue;
      _subscribeOn(url, conn, id, filters);
    }
    if (gap) onLiveSubResent?.call();
  }

  void _dropIfRelayWideRejection(String relayUrl, String reason) {
    if (_authReason.hasMatch(reason)) return;
    if (isRateLimitReason(reason)) return;
    if (isUnsupportedKindRejection(reason)) return;
    if (!isRelayWideRejection(reason)) return;
    if (relayUrl == RelayConfig.appRelay) return;
    if (RelayConfig.defaultRelays.contains(relayUrl)) return;
    if (_added.contains(relayUrl)) return;
    if (!_bannedRelays.add(relayUrl)) return;
    _sessionBans.note(relayUrl);
    debugPrint('[RelayPool] dropping $relayUrl for the session: $reason');
    unawaited(removeRelay(relayUrl));
  }
}

class _Parts {
  _Parts(this.ids, this.pieces) : waiting = {...ids};

  final List<String> ids;
  final List<List<NostrFilter>> pieces;
  final Set<String> waiting;
  bool eosed = false;
}
