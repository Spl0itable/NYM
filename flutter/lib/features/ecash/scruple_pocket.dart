import 'dart:async';
import 'dart:convert';
import 'dart:math';

import '../../models/nostr_event.dart';
import 'cashu_token.dart' show cleanEcashNote;
import 'scruple_engine.dart';
import 'scruple_token.dart';

const int kScrupleCap = 100 * kScrupleUnit;
const int kScruplePiecesMax = 10;
const int _logMax = 60;
const int _tookMax = 500;
const int _lookMs = 12 * 3600 * 1000;
const Set<String> _over = {'ISSUED', 'EXPIRED', 'DOUBLE_SPEND_DETECTED'};
const Set<String> _ended = {'CONFIRMED', 'REFUNDED', 'EXPIRED'};
const Set<String> _later = {'net', 'pending', 'slow', 'moving'};
const Set<String> _lost = {
  'spent',
  'have',
  'token',
  'locked-token',
  'unknown',
};
final RegExp _rxTipMemo = RegExp(r'^tip:([0-9a-f]{64})$');

class ScrupleError implements Exception {
  const ScrupleError(
    this.code, {
    this.reason = '',
    this.need = 0,
    this.cap = 0,
    this.n = 0,
    this.fed = '',
  });

  factory ScrupleError.of(Map<String, dynamic> m) => ScrupleError(
    m['code'] as String? ?? 'retry',
    reason: m['reason'] is String ? m['reason'] as String : '',
    need: _int(m['need']),
    cap: _int(m['cap']),
    n: _int(m['n']),
    fed: m['fed'] is String ? m['fed'] as String : '',
  );

  final String code;
  final String reason;
  final int need;
  final int cap;
  final int n;
  final String fed;

  @override
  String toString() => 'ScrupleError($code)';
}

typedef ScrupleHttp =
    Future<({int status, String body})> Function(
      String url,
      String method,
      String? body,
      Future<void> stop,
    );

typedef _Map = Map<String, dynamic>;

int _int(Object? v) => v is num ? v.toInt() : 0;
String _str(Object? v) => v is String ? v : '';
List<_Map> _maps(Object? v) => v is List ? v.cast<_Map>() : const [];
List<String> _strs(Object? v) => v is List ? v.cast<String>() : const [];

class ScrupleFed {
  const ScrupleFed({
    required this.id,
    required this.name,
    required this.urls,
    required this.main,
    required this.balance,
    required this.moving,
    required this.count,
    required this.keepers,
    required this.need,
    required this.fee,
    required this.outFee,
    required this.minIn,
    required this.maxIn,
    required this.minOut,
    required this.maxOut,
  });

  final String id;
  final String name;
  final List<String> urls;
  final bool main;
  final int balance;
  final int moving;
  final int count;
  final int keepers;
  final int need;
  final int fee;
  final int outFee;
  final int minIn;
  final int maxIn;
  final int minOut;
  final int maxOut;

  String get url => urls.isEmpty ? '' : urls.first;
}

class ScruplePending {
  const ScruplePending({
    required this.id,
    required this.kind,
    required this.amount,
    this.fed = '',
    this.address = '',
    this.seen = 0,
    this.need = 0,
    this.paid = false,
    this.sent = false,
    this.expires = 0,
  });

  final String id;
  final String kind;
  final int amount;
  final String fed;
  final String address;
  final int seen;
  final int need;
  final bool paid;
  final bool sent;
  final int expires;
}

class ScrupleSent {
  const ScrupleSent(this.id, this.token, this.amount, this.at, this.fed);
  final String id;
  final String token;
  final int amount;
  final int at;
  final String fed;
}

class ScrupleWait {
  const ScrupleWait(this.id, this.amount, this.fed, this.at, this.busy);
  final String id;
  final int amount;
  final String fed;
  final int at;
  final bool busy;
}

class ScrupleLog {
  const ScrupleLog(this.kind, this.amount, this.at, this.key, this.fee);
  final String kind;
  final int amount;
  final int at;
  final String key;
  final int fee;
}

class ScrupleUnsent {
  const ScrupleUnsent({
    required this.token,
    required this.salt,
    required this.fed,
    required this.url,
    required this.amount,
    required this.event,
    required this.to,
    required this.sender,
    required this.kind,
    required this.geohash,
    required this.channel,
    required this.note,
  });

  final String token;
  final String salt;
  final String fed;
  final String url;
  final int amount;
  final String event;
  final String to;
  final String sender;
  final String kind;
  final String geohash;
  final String channel;
  final String note;
}

class ScrupleView {
  const ScrupleView({
    this.locked = false,
    this.main = '',
    this.backedUp = false,
    this.public = false,
    this.zapsNew = false,
    this.zapsDue = false,
    this.zapMints = '',
    this.key = '',
    this.feds = const [],
    this.pending = const [],
    this.sent = const [],
    this.pieces = const [],
    this.waiting = const [],
    this.log = const [],
  });

  final bool locked;
  final String main;
  final bool backedUp;
  final bool public;
  final bool zapsNew;
  final bool zapsDue;
  final String zapMints;
  final String key;
  final List<ScrupleFed> feds;
  final List<ScruplePending> pending;
  final List<ScrupleSent> sent;
  final List<ScrupleSent> pieces;
  final List<ScrupleWait> waiting;
  final List<ScrupleLog> log;

  bool get ready => feds.isNotEmpty;
  int get balance => feds.fold(0, (n, f) => n + f.balance);
  int get moving => feds.fold(0, (n, f) => n + f.moving);
  int get worth =>
      balance +
      moving +
      sent.fold<int>(0, (n, x) => n + x.amount) +
      pieces.fold<int>(0, (n, x) => n + x.amount);

  ScrupleFed? fed(String id) {
    for (final f in feds) {
      if (f.id == id) return f;
    }
    return null;
  }
}

class ScrupleLook {
  const ScrupleLook({
    required this.token,
    required this.status,
    required this.usable,
    required this.known,
    required this.mine,
    required this.id,
  });

  final ScrupleToken token;
  final String status;
  final bool usable;
  final bool known;
  final bool mine;
  final String id;
}

class ScrupleTopUp {
  const ScrupleTopUp({
    this.done = false,
    this.got = 0,
    this.over = '',
    this.seen = 0,
    this.need = 0,
    this.paid = false,
  });

  final bool done;
  final int got;
  final String over;
  final int seen;
  final int need;
  final bool paid;
}

typedef ScrupleSend = ({String id, String token, int amount, String fed});

class ScruplePocket {
  ScruplePocket({
    required this.engine,
    required this.load,
    required this.save,
    required this.call,
    int Function()? now,
    this.changed,
    this.working,
    this.network = 'mainnet',
    this.mints = kScrupleMints,
    this.anyUrl = false,
  }) : now = now ?? (() => DateTime.now().millisecondsSinceEpoch);

  final ScrupleEngine engine;
  final Future<String?> Function() load;
  final Future<void> Function(String? json) save;
  final ScrupleHttp call;
  final int Function() now;
  final void Function()? changed;
  final void Function()? working;
  final String network;
  final List<ScrupleMint> mints;
  final bool anyUrl;

  static int _seq = 0;

  _Map? _state;
  _Map? _kept;
  String? _text;
  bool loaded = false;
  bool broken = false;
  ScrupleView? _view;
  Future<void>? _loading;
  Future<void> _tail = Future.value();
  final Map<String, String> _keys = {};

  Future<void> open() => _loading ??= () async {
    try {
      final text = await load();
      final m = text == null || text.isEmpty ? null : jsonDecode(text) as _Map;
      if (m != null && m['v'] != 1) throw const ScrupleError('locked');
      _text = m == null ? null : text;
      _kept = m;
      broken = false;
    } catch (_) {
      broken = true;
      _loading = null;
    }
    _view = null;
    loaded = true;
    changed?.call();
  }();

  void _read() {
    _state = _text == null ? null : jsonDecode(_text!) as _Map;
  }

  Future<void> _put(String? text) async {
    try {
      await save(text);
    } catch (_) {
      throw const ScrupleError('storage');
    }
    _text = text;
    _kept = text == null ? null : jsonDecode(text) as _Map;
    _view = null;
    changed?.call();
  }

  Future<void> _save() => _put(jsonEncode(_state));

  Future<T> _lock<T>(Future<T> Function() fn) {
    final next = _tail.then((_) async {
      await open();
      if (broken) throw const ScrupleError('locked');
      return fn();
    });
    _tail = next.then((_) {}, onError: (_) {});
    return next;
  }

  Future<_Map> _run(String op, [_Map args = const {}]) async {
    final id = ++_seq;
    final calls = <Object, Completer<void>>{};
    final timers = <Object, Timer>{};
    var http = <_Map>[];
    var woke = <Object>[];
    Completer<void>? ring;
    var over = false;
    void wake() {
      ring?.complete();
      ring = null;
    }

    Future<void> fetch(_Map c) async {
      final key = c['id'] as Object;
      final stop = calls[key] = Completer<void>();
      _Map got;
      try {
        final r = await call(
          c['url'] as String,
          c['method'] as String? ?? 'GET',
          c['body'] as String?,
          stop.future,
        );
        got = {'id': key, 'status': r.status, 'body': r.body};
      } catch (e) {
        got = {'id': key, 'error': '$e'};
      }
      if (!identical(calls[key], stop)) return;
      calls.remove(key);
      http.add(got);
      wake();
    }

    try {
      var out = await engine.begin(id, {
        'now': now(),
        'op': op,
        'args': args,
        'state': _state?['wallet'],
      });
      while (true) {
        if (out['save'] != null) await _keep(out);
        if (out.containsKey('done')) {
          over = true;
          final d = out['done'];
          return d is _Map ? d : {};
        }
        if (out.containsKey('fail')) {
          over = true;
          final f = out['fail'];
          throw ScrupleError.of(f is _Map ? f : const {});
        }
        for (final d in (out['drop'] as List?) ?? const []) {
          calls.remove(d)?.complete();
        }
        for (final c in _maps(out['http'])) {
          unawaited(fetch(c));
        }
        for (final s in _maps(out['sleep'])) {
          final key = s['id'] as Object;
          timers[key] = Timer(Duration(milliseconds: _int(s['ms'])), () {
            timers.remove(key);
            woke.add(key);
            wake();
          });
        }
        if (out['busy'] == true) {
          working?.call();
          out = await engine.step(id, {'now': now()});
          continue;
        }
        if (http.isEmpty && woke.isEmpty) {
          ring = Completer<void>();
          await ring!.future;
        }
        final a = http, b = woke;
        http = [];
        woke = [];
        out = await engine.step(id, {'now': now(), 'http': a, 'woke': b});
      }
    } finally {
      final left = [...calls.values];
      calls.clear();
      for (final c in left) {
        c.complete();
      }
      for (final t in timers.values) {
        t.cancel();
      }
      if (!over) engine.end(id);
    }
  }

  Future<void> _keep(_Map out) async {
    final s = _state ??= {
      'v': 1,
      'main': '',
      'backedUp': false,
      'zaps': '',
      'zapMints': '',
      'key': '',
      'wallet': '',
      'view': null,
      'log': <dynamic>[],
      'wait': <dynamic>[],
      'ready': <dynamic>[],
      'tips': <dynamic>[],
      'took': <dynamic>[],
    };
    s['wallet'] = out['save'];
    s['view'] = out['view'];
    await _save();
  }

  String _keyOf(String token) {
    final had = _keys[token];
    if (had != null) return had;
    if (_keys.length > 400) _keys.clear();
    return _keys[token] = decodeScruple(token)?.key ?? '';
  }

  ScrupleMint? _known(String fed) {
    for (final k in mints) {
      if (k.id == fed) return k;
    }
    return null;
  }

  String _name(String fed, List<String> urls) {
    final k = _known(fed);
    if (k != null) return k.name;
    final host = (urls.isEmpty ? '' : urls.first).replaceFirst(
      RegExp('^https?://'),
      '',
    );
    return host.length > 80 ? host.substring(0, 80) : host;
  }

  List<String> _urls(String fed, String url) =>
      _known(fed)?.urls ?? [if (url.isNotEmpty) url];

  _Map get _wallet => _state!['view'] as _Map;
  List<dynamic> _list(String key) => _state![key] as List<dynamic>;

  ScrupleView view() {
    if (broken) return const ScrupleView(locked: true);
    final s = _kept;
    if (s == null || s['view'] is! _Map) return const ScrupleView();
    return _view ??= _build(s);
  }

  static String _zapMints(_Map wallet) =>
      ([for (final f in _maps(wallet['feds'])) _str(f['id'])]..sort()).join(' ');

  ScrupleView _build(_Map s) {
    final v = s['view'] as _Map;
    final main = _str(s['main']);
    final wait = _maps(s['wait']);
    final ready = _strs(s['ready']);
    final receiving = _maps(v['receiving']);
    final open = [
      for (final x in _maps(v['sent']))
        if (x['state'] == 'UNCLAIMED' && x['locked'] != true)
          ScrupleSent(
            _str(x['id']),
            _str(x['token']),
            _int(x['amount']),
            _int(x['at']) * 1000,
            _str(x['fed']),
          ),
    ]..sort((a, b) => b.at.compareTo(a.at));
    final zaps = _str(s['zaps']);
    final zapMints = _zapMints(v);
    return ScrupleView(
      main: main,
      backedUp: s['backedUp'] == true,
      public: zaps != 'off',
      zapsNew: zaps.isEmpty,
      zapsDue: main.isNotEmpty &&
          zaps != 'off' &&
          (zaps.isEmpty || _str(s['zapMints']) != zapMints),
      zapMints: zapMints,
      key: _str(s['key']),
      feds: [
        for (final f in _maps(v['feds']))
          ScrupleFed(
            id: _str(f['id']),
            name: _name(_str(f['id']), _strs(f['urls'])),
            urls: _strs(f['urls']),
            main: f['id'] == main,
            balance: _int(f['balance']),
            moving: _int(f['held']) + _int(f['moving']),
            count: (f['notes'] as List).length,
            keepers: (f['names'] as List).length,
            need: _int(f['need']),
            fee: _int(f['fee']),
            outFee: _int(f['outFee']),
            minIn: _int(f['minIn']),
            maxIn: _int(f['maxIn']),
            minOut: _int(f['minOut']),
            maxOut: _int(f['maxOut']),
          ),
      ],
      pending: [
        for (final q in _maps(v['quotes']))
          if (!_over.contains(q['state']))
            ScruplePending(
              id: _str(q['id']),
              kind: 'top',
              fed: _str(q['fed']),
              amount: _int(q['amount']),
              address: _str(q['address']),
              seen: _int(q['seen']),
              need: _int(q['need']),
              paid: q['state'] != 'UNPAID',
              expires: _int(q['expires']) * 1000,
            ),
        for (final m in _maps(v['melts']))
          if (!_ended.contains(m['state']))
            ScruplePending(
              id: _str(m['id']),
              kind: 'out',
              fed: _str(m['fed']),
              amount: _int(m['amount']),
              address: _str(m['address']),
              sent: m['state'] == 'BROADCAST',
            ),
        for (final x in _maps(v['sending']))
          ScruplePending(
            id: _str(x['id']),
            kind: 'send',
            fed: _str(x['fed']),
            amount: _int(x['amount']),
          ),
        for (final r in receiving)
          if (!wait.any((w) => w['token'] == r['token']))
            ScruplePending(
              id: _keyOf(_str(r['token'])),
              kind: 'in',
              amount: _int(r['amount']),
            ),
      ],
      sent: [
        for (final x in open)
          if (!ready.contains(x.id)) x,
      ],
      pieces: [
        for (final x in open)
          if (ready.contains(x.id)) x,
      ],
      waiting: [
        for (final w in wait)
          ScrupleWait(
            _str(w['id']),
            _int(w['amount']),
            _str(w['fed']),
            _int(w['at']),
            receiving.any((r) => r['token'] == w['token']),
          ),
      ],
      log: [
        for (final l in _maps(s['log']))
          ScrupleLog(
            _str(l['k']),
            _int(l['amount']),
            _int(l['at']),
            _str(l['key']),
            _int(l['fee']),
          ),
      ],
    );
  }

  void _log(String kind, int amount, String fed, [_Map extra = const {}]) {
    final log = _list('log')
      ..insert(0, {
        'k': kind,
        'amount': amount,
        'fed': fed,
        'at': now(),
        ...extra,
      });
    if (log.length > _logMax) log.length = _logMax;
  }

  void _need() {
    _read();
    if (_state == null || _str(_state!['main']).isEmpty) {
      throw const ScrupleError('setup');
    }
  }

  _Map? _fed(String id) {
    for (final f in _maps(_wallet['feds'])) {
      if (f['id'] == id) return f;
    }
    return null;
  }

  List<_Map> _order(String fed) {
    final feds = [..._maps(_wallet['feds'])];
    if (fed.isNotEmpty) return feds.where((f) => f['id'] == fed).toList();
    final main = _state!['main'];
    return feds..sort((a, b) {
      final first = (b['id'] == main ? 1 : 0) - (a['id'] == main ? 1 : 0);
      return first != 0
          ? first
          : _int(b['balance']).compareTo(_int(a['balance']));
    });
  }

  Future<void> _begin() =>
      _run('create', {'network': network, 'cap': kScrupleCap});

  Future<String> addMint(String raw, {bool main = true}) {
    final pick = _known(raw);
    final url = pick != null
        ? ''
        : anyUrl
        ? raw
        : scrupleMintUrl(raw);
    if (pick == null && url.isEmpty) {
      return Future.error(const ScrupleError('address'));
    }
    return _lock(() async {
      _read();
      final fresh = _state == null;
      try {
        if (fresh) await _begin();
        final r = await _run(
          'join',
          pick != null
              ? {'urls': pick.urls, 'fed': pick.id}
              : {
                  'urls': [url],
                },
        );
        final fed = _str(r['fed']);
        if (main || _str(_state!['main']).isEmpty) _state!['main'] = fed;
        await _save();
        return fed;
      } catch (_) {
        if (fresh) {
          _state = null;
          await _put(null);
        }
        rethrow;
      }
    });
  }

  Future<void> setMain(String fed) => _lock(() async {
    _need();
    if (_fed(fed) == null) return;
    _state!['main'] = fed;
    await _save();
  });

  Future<void> removeMint(String fed) => _lock(() async {
    _need();
    if (_state!['main'] == fed ||
        _maps(_list('wait')).any((w) => w['fed'] == fed)) {
      throw const ScrupleError('inuse');
    }
    await _run('leave', {'fed': fed});
  });

  Future<ScruplePending> topUp(int amount, [String fed = '']) =>
      _lock(() async {
        _need();
        final f = _fed(fed.isEmpty ? _str(_state!['main']) : fed);
        if (f == null) throw const ScrupleError('setup');
        if (amount < 1) throw const ScrupleError('amount');
        if (amount < _int(f['minIn'])) {
          throw ScrupleError('least', n: _int(f['minIn']));
        }
        if (amount > _int(f['maxIn'])) {
          throw ScrupleError('most', n: _int(f['maxIn']));
        }
        final held = _maps(
          _wallet['feds'],
        ).fold<int>(0, (n, x) => n + _int(x['balance']));
        if (held + amount > kScrupleCap) {
          throw const ScrupleError('full', cap: kScrupleCap);
        }
        final r = await _run('topUp', {'fed': f['id'], 'amount': amount});
        return ScruplePending(
          id: _str(r['id']),
          kind: 'top',
          amount: _int(r['amount']),
          fed: _str(f['id']),
          address: _str(r['address']),
          expires: _int(_quote(_str(r['id']))?['expires']) * 1000,
        );
      });

  _Map? _quote(String id) {
    for (final q in _maps(_wallet['quotes'])) {
      if (q['id'] == id) return q;
    }
    return null;
  }

  Future<ScrupleTopUp> checkTopUp(String id) => _lock(() async {
    _need();
    final q = _quote(id);
    return q == null ? const ScrupleTopUp(done: true) : _settleTop(q);
  });

  Future<ScrupleTopUp> _settleTop(_Map q) async {
    final r = await _run('checkTopUp', {'fed': q['fed'], 'id': q['id']});
    final state = _str(r['state']);
    if (state == 'DONE') {
      _log('top', _int(r['got']), _str(q['fed']));
      await _save();
      return ScrupleTopUp(done: true, got: _int(r['got']));
    }
    if (_over.contains(state)) {
      await _run('forgetTopUp', {'fed': q['fed'], 'id': q['id']});
      return ScrupleTopUp(done: true, over: state);
    }
    return ScrupleTopUp(
      seen: _int(r['seen']),
      need: _int(r['need']),
      paid: state != 'UNPAID',
    );
  }

  Future<void> cancelTopUp(String id) => _lock(() async {
    _need();
    final q = _quote(id);
    if (q == null || q['state'] != 'UNPAID') return;
    try {
      final r = await _settleTop(q);
      if (r.done || r.paid) return;
    } catch (_) {
      return;
    }
    await _run('forgetTopUp', {'fed': q['fed'], 'id': id});
  });

  List<int> offlineAmounts() {
    final v = _kept?['view'];
    if (v is! _Map) return const [];
    final out = <int>{for (final p in view().pieces) p.amount};
    for (final f in _maps(v['feds'])) {
      for (final n in f['notes'] as List) {
        out.add(_int((n as List)[1]));
      }
    }
    return out.toList()..sort();
  }

  Future<ScrupleSend> _sentToken(
    String id,
    String token,
    int amount,
    String fed,
  ) async {
    _log('out', amount, fed, {'key': _keyOf(token)});
    await _save();
    return (id: id, token: token, amount: amount, fed: fed);
  }

  Future<ScrupleSend> _sentRun(String op, _Map f, _Map args) async {
    final r = await _run(op, {'fed': f['id'], ...args});
    return _sentToken(
      _str(r['id']),
      _str(r['token']),
      _int(r['amount']),
      _str(f['id']),
    );
  }

  Future<ScrupleSend> send(
    int amount,
    String note, {
    String fed = '',
    bool offline = false,
  }) => _lock(() async {
    _need();
    if (amount < 1) throw const ScrupleError('amount');
    final args = {'amount': amount, 'memo': cleanEcashNote(note)};
    final order = _order(fed);
    var best = 0;
    for (final f in order) {
      if (_int(f['balance']) < amount) continue;
      try {
        return await _sentRun('offline', f, args);
      } on ScrupleError catch (e) {
        if (e.code != 'exact') rethrow;
        best = max(best, e.n);
      }
    }
    final pieces = view().pieces.where(
      (p) => p.amount == amount && (fed.isEmpty || p.fed == fed),
    );
    if (pieces.isNotEmpty &&
        (offline || !order.any((f) => _int(f['balance']) > amount))) {
      final p = pieces.first;
      _list('ready').remove(p.id);
      return _sentToken(p.id, p.token, p.amount, p.fed);
    }
    if (offline) {
      final less = offlineAmounts().where((n) => n < amount);
      final n = max(best, less.isEmpty ? 0 : less.last);
      throw n > 0 ? ScrupleError('exact', n: n) : const ScrupleError('net');
    }
    ScrupleError? last;
    for (final f in order) {
      final have = _int(f['balance']), want = amount + _int(f['fee']);
      if (have < want) {
        last ??= ScrupleError('short', need: have < amount ? 0 : want);
        continue;
      }
      return _sentRun('send', f, args);
    }
    throw last ?? const ScrupleError('short');
  });

  Future<int> prepare(int amount, int count) async {
    var made = 0;
    for (var i = 0; i < min(count, kScruplePiecesMax); i++) {
      try {
        await _lock(() async {
          _need();
          final f = _order('').where(
            (x) => _int(x['balance']) >= amount + _int(x['fee']),
          );
          if (f.isEmpty) throw const ScrupleError('short');
          final r = await _run('send', {
            'fed': f.first['id'],
            'amount': amount,
            'memo': '',
          });
          _list('ready').add(r['id']);
          await _save();
        });
        made++;
      } catch (_) {
        if (made == 0) rethrow;
        break;
      }
    }
    return made;
  }

  Future<void> tip({
    required int amount,
    required List<String> feds,
    required String pubkey,
    required String sender,
    required String recipient,
    String event = '',
    String kind = '',
    String geohash = '',
    String channel = '',
    String note = '',
  }) => _lock(() async {
    _need();
    if (amount < 1) throw const ScrupleError('amount');
    final fit = _order('').where(
      (x) =>
          feds.contains(x['id']) &&
          _int(x['balance']) >= amount + _int(x['fee']),
    );
    if (fit.isEmpty) throw const ScrupleError('short');
    final f = fit.first;
    final at = now();
    _list('tips').add({
      'at': at,
      'fed': f['id'],
      'kind': kind,
      'geohash': geohash,
      'channel': channel,
      'note': cleanEcashNote(note),
      'amount': amount,
      'e': event,
      'p': recipient,
      'sender': sender,
    });
    await _save();
    try {
      final r = await _run('tip', {
        'fed': f['id'],
        'amount': amount,
        'pubkey': pubkey,
        'sender': sender,
        'recipient': recipient,
        'event': event,
        'address': '',
      });
      for (final x in _maps(_list('tips'))) {
        if (x['at'] != at || x['token'] != null) continue;
        x['token'] = r['token'];
        x['salt'] = r['salt'];
        x['url'] = (f['urls'] as List).first;
        break;
      }
      _log('zap', _int(r['amount']), _str(f['id']), {
        'key': _keyOf(_str(r['token'])),
      });
      await _save();
    } on ScrupleError catch (e) {
      if (e.code != 'pending') {
        _list('tips').removeWhere((x) => (x as Map)['at'] == at);
        await _save();
      }
      rethrow;
    }
  });

  List<ScrupleUnsent> unpublished() => [
    for (final t in _maps(_kept?['tips']))
      if (t['token'] is String)
        ScrupleUnsent(
          token: _str(t['token']),
          salt: _str(t['salt']),
          fed: _str(t['fed']),
          url: _str(t['url']),
          amount: _int(t['amount']),
          event: _str(t['e']),
          to: _str(t['p']),
          sender: _str(t['sender']),
          kind: _str(t['kind']),
          geohash: _str(t['geohash']),
          channel: _str(t['channel']),
          note: _str(t['note']),
        ),
  ];

  Future<void> published(String token) => _lock(() async {
    _read();
    if (_state == null) return;
    _list('tips').removeWhere((t) => (t as Map)['token'] == token);
    await _save();
  });

  void _matchTips() {
    final known = {for (final l in _maps(_list('log'))) l['key']};
    for (final row in _maps(_list('tips'))) {
      if (row['token'] != null) continue;
      for (final x in _maps(_wallet['sent'])) {
        final salt = _rxTipMemo.firstMatch(_str(x['memo']))?[1];
        final token = _str(x['token']);
        if (x['locked'] != true ||
            salt == null ||
            x['fed'] != row['fed'] ||
            x['amount'] != row['amount'] ||
            known.contains(_keyOf(token))) {
          continue;
        }
        final tip = readScrupleTip(
          NostrEvent(
            pubkey: _str(row['sender']),
            createdAt: 0,
            kind: kScrupleTipKind,
            tags: [
              ['scash', token],
              ['salt', salt],
              ['p', _str(row['p'])],
              ['u', _str(x['fed'])],
              if (_str(row['e']).isNotEmpty) ['e', _str(row['e'])],
            ],
            content: '',
          ),
        );
        if (tip == null) continue;
        final urls = _strs(_fed(_str(x['fed']))?['urls']);
        row['token'] = token;
        row['salt'] = salt;
        row['url'] = urls.isEmpty ? '' : urls.first;
        _log('zap', _int(x['amount']), _str(x['fed']), {'key': _keyOf(token)});
        break;
      }
    }
    if (_maps(_wallet['sending']).isEmpty) {
      _list('tips').removeWhere((t) => (t as Map)['token'] == null);
    }
  }

  bool _own(ScrupleToken t, _Map? s) {
    final key = _str(s?['key']);
    return key.isNotEmpty && t.notes.every((n) => n.to == key && !n.timed);
  }

  ScrupleLook? look(ScrupleToken t) {
    if (broken) return null;
    final s = _kept;
    final v = s?['view'] is _Map ? s!['view'] as _Map : null;
    _Map? mine;
    for (final x in _maps(v?['sent'])) {
      if (_keyOf(_str(x['token'])) == t.key) mine = x;
    }
    final rows = _maps(s?['log']).where((l) => l['key'] == t.key);
    final entry = rows.where((l) => l['k'] != 'out' && l['k'] != 'zap');
    final waiting =
        _maps(s?['wait']).any((w) => w['id'] == t.key) ||
        _maps(
          v?['receiving'],
        ).any((r) => _keyOf(_str(r['token'])) == t.key);
    final String status;
    if (entry.isNotEmpty) {
      status = switch (entry.first['k']) {
        'late' => 'spent',
        'back' => 'back',
        _ => 'added',
      };
    } else if (mine != null && mine['state'] != 'UNCLAIMED') {
      status = mine['state'] == 'RECLAIMED_BY_SELF' ? 'back' : 'claimed';
    } else if (waiting) {
      status = 'waiting';
    } else if (mine != null) {
      status = 'sent';
    } else {
      status = rows.isNotEmpty ? 'claimed' : 'new';
    }
    return ScrupleLook(
      token: t,
      status: status,
      usable: !t.locked || _own(t, s),
      known: _maps(v?['feds']).any((f) => f['id'] == t.fed),
      mine: mine != null,
      id: _str(mine?['id']),
    );
  }

  Future<({int got, bool waiting})> receive(
    ScrupleToken t, {
    bool trust = false,
    bool quiet = false,
  }) => _lock(() async {
    _read();
    final s = _state;
    if (s != null &&
        _maps(s['log']).any(
          (l) => l['key'] == t.key && (l['k'] == 'in' || l['k'] == 'back'),
        )) {
      throw const ScrupleError('have');
    }
    if (t.locked && !_own(t, s)) throw const ScrupleError('locked-token');
    final member = s != null && _fed(t.fed) != null;
    if (!member && !trust) throw ScrupleError('unknown', fed: t.fed);
    if (!member && _urls(t.fed, t.url).isEmpty) {
      throw const ScrupleError('token');
    }
    if (s == null) await _begin();
    if (!_maps(_list('wait')).any((w) => w['id'] == t.key)) {
      _list('wait').insert(0, {
        'id': t.key,
        'token': t.raw,
        'amount': t.amount,
        'fed': t.fed,
        'url': t.url,
        'at': now(),
      });
      await _save();
    }
    return _claim(t, quiet);
  });

  Future<({int got, bool waiting})> _claim(ScrupleToken t, bool quiet) async {
    void gone() =>
        _list('wait').removeWhere((w) => (w as Map)['id'] == t.key);
    try {
      final r = await _run('receive', {
        'token': t.raw,
        'join': true,
        'urls': _urls(t.fed, t.url),
      });
      gone();
      if (_str(_state!['main']).isEmpty) _state!['main'] = r['fed'];
      _log('in', _int(r['got']), _str(r['fed']), {'key': t.key});
      await _save();
      return (got: _int(r['got']), waiting: false);
    } on ScrupleError catch (e) {
      if (_state == null) rethrow;
      if (_later.contains(e.code)) {
        if (quiet) rethrow;
        return (got: t.amount, waiting: true);
      }
      if (e.code != 'storage' && e.code != 'crash') {
        gone();
        if (e.code == 'spent') _log('late', t.amount, t.fed, {'key': t.key});
        await _save();
      }
      rethrow;
    }
  }

  Future<void> forget(String id) => _lock(() async {
    _read();
    if (_state == null) return;
    _list('wait').removeWhere((w) => (w as Map)['id'] == id);
    await _save();
  });

  Future<int?> takeBack(String id) => _lock(() async {
    _need();
    _Map? x;
    for (final s in _maps(_wallet['sent'])) {
      if (s['id'] == id) x = s;
    }
    if (x == null || x['state'] != 'UNCLAIMED') return null;
    final key = _keyOf(_str(x['token']));
    final r = await _run('takeBack', {'id': id});
    _list('ready').remove(id);
    _log('back', _int(r['got']), _str(x['fed']), {'key': key});
    await _save();
    return _int(r['got']);
  });

  int mostOut(String fed) {
    final f = view().fed(fed);
    if (f == null) return 0;
    final merges = f.count > 4 ? ((f.count - 4) / 3).ceil() : 0;
    return max(0, min(f.maxOut, f.balance - f.outFee - merges * f.fee));
  }

  Future<void> checkAddress(String address) =>
      _run('checkAddress', {'network': network, 'address': address});

  Future<({String id, String state, int fee})> cashOut(
    String address,
    int amount, [
    String fed = '',
  ]) => _lock(() async {
    _need();
    if (amount < 1) throw const ScrupleError('amount');
    final f = _order(fed).first;
    if (amount < _int(f['minOut'])) {
      throw ScrupleError('least', n: _int(f['minOut']));
    }
    if (amount > _int(f['maxOut'])) {
      throw ScrupleError('most', n: _int(f['maxOut']));
    }
    final r = await _run('cashOut', {
      'fed': f['id'],
      'address': address,
      'amount': amount,
    });
    _log('pay', amount, _str(f['id']), {'fee': r['fee'], 'to': address});
    await _save();
    return (id: _str(r['id']), state: _str(r['state']), fee: _int(r['fee']));
  });

  Future<String> publicKey() => _lock(() async {
    _need();
    if (_str(_state!['key']).isEmpty) {
      _state!['key'] = (await _run('pubkey'))['pubkey'];
      await _save();
    }
    return _str(_state!['key']);
  });

  Future<void> setPublic(bool on, [String? mints]) => _lock(() async {
    _need();
    _state!['zaps'] = on ? 'on' : 'off';
    _state!['zapMints'] = on ? mints ?? _zapMints(_wallet) : '';
    await _save();
  });

  bool tookTip(String key) => _strs(_kept?['took']).contains(key);

  Future<int> takeTip(ScrupleToken t) async {
    if (tookTip(t.key)) return 0;
    var got = 0;
    try {
      got = (await receive(t, quiet: true)).got;
    } on ScrupleError catch (e) {
      if (!_lost.contains(e.code)) rethrow;
    }
    await _lock(() async {
      _read();
      if (_state == null) return;
      final took = _list('took')..insert(0, t.key);
      if (took.length > _tookMax) took.length = _tookMax;
      await _save();
    });
    return got;
  }

  bool get busy {
    final v = view();
    return v.pending.isNotEmpty ||
        v.waiting.isNotEmpty ||
        _maps(_kept?['tips']).isNotEmpty;
  }

  int _settled(_Map before, _Map r) {
    final now = _wallet;
    final openSent = {
      for (final x in _maps(before['sent']))
        if (x['state'] == 'UNCLAIMED') _keyOf(_str(x['token'])): x,
    };
    var got = 0;
    for (final row in _maps(before['receiving'])) {
      final token = _str(row['token']), key = _keyOf(token);
      if (_maps(now['receiving']).any((x) => x['token'] == token)) continue;
      final own = openSent[key];
      _list('wait').removeWhere((w) => (w as Map)['id'] == key);
      if (own != null &&
          _maps(now['sent']).any(
            (x) =>
                x['id'] == own['id'] && x['state'] == 'CLAIMED_BY_RECIPIENT',
          )) {
        continue;
      }
      _log(
        own == null ? 'in' : 'back',
        _int(row['amount']),
        decodeScruple(token)?.fed ?? '',
        {'key': key},
      );
      if (own == null) got += _int(row['amount']);
    }
    var minted = 0;
    var strange = false;
    for (final id in _strs(r['minted'])) {
      final q = _maps(before['quotes']).where((x) => x['id'] == id);
      if (q.isEmpty) {
        strange = true;
        continue;
      }
      _log('top', _int(q.first['amount']), _str(q.first['fed']));
      minted += _int(q.first['amount']);
    }
    if (strange &&
        _maps(before['sending']).isEmpty &&
        _maps(before['receiving']).isEmpty) {
      final more = _int(r['after']) - _int(r['before']) - minted;
      if (more > 0) {
        _log('top', more, _str(_state!['main']));
        minted += more;
      }
    }
    _matchTips();
    for (final x in _maps(r['sent'])) {
      final token = _str(x['token']), key = _keyOf(token);
      if (_maps(_list('log')).any((l) => l['key'] == key)) continue;
      _log('out', _int(x['amount']), decodeScruple(token)?.fed ?? '', {
        'key': key,
      });
    }
    _list('ready').removeWhere(
      (id) => !_maps(
        now['sent'],
      ).any((x) => x['id'] == id && x['state'] == 'UNCLAIMED'),
    );
    return got + minted;
  }

  Future<int> sync({bool sent = true}) => _lock(() async {
    _read();
    if (_state == null || _state!['view'] is! _Map) return 0;
    Future<T?> quiet<T>(Future<T> Function() fn) async {
      try {
        return await fn();
      } on ScrupleError {
        return null;
      }
    }

    var got = 0;
    final v = _wallet;
    final notes = sent && now() - _int(_state!['looked']) > _lookMs;
    if (_maps(v['sending']).isNotEmpty ||
        _maps(v['receiving']).isNotEmpty ||
        _maps(v['melts']).isNotEmpty ||
        (sent && _maps(v['feds']).isNotEmpty)) {
      final r = await quiet(() => _run('sync', {'sent': sent, 'notes': notes}));
      if (r != null) {
        got += _settled(v, r);
        if (notes) _state!['looked'] = now();
        await _save();
        for (final m in [..._maps(_wallet['melts'])]) {
          if (!_ended.contains(m['state'])) continue;
          if (m['state'] != 'CONFIRMED') {
            _log('found', _int(m['amount']), _str(m['fed']));
          }
          await quiet(() => _run('forgetCashOut', {'id': m['id']}));
        }
      }
    }
    for (final q in [..._maps(_wallet['quotes'])]) {
      got += (await quiet(() => _settleTop(q)))?.got ?? 0;
    }
    for (final w in [..._maps(_list('wait'))]) {
      final t = decodeScruple(_str(w['token']));
      if (t == null) continue;
      got += (await quiet(() => _claim(t, true)))?.got ?? 0;
    }
    return got;
  });

  Future<List<String>> words() => _lock(() async {
    _need();
    final w = (await _run('words'))['words'];
    return w is String ? w.split(' ') : _strs(w);
  });

  Future<void> markBackedUp() => _lock(() async {
    _need();
    _state!['backedUp'] = true;
    await _save();
  });

  Future<int> restore(String words, [String raw = '']) {
    final clean = words.trim().toLowerCase().split(RegExp(r'\s+')).join(' ');
    final known = raw.isEmpty || _known(raw) != null;
    final extra = known
        ? ''
        : anyUrl
        ? raw
        : scrupleMintUrl(raw);
    if (!known && extra.isEmpty) {
      return Future.error(const ScrupleError('address'));
    }
    return _lock(() async {
      final before = _text;
      _read();
      final v = view();
      if (_state != null &&
          (v.balance > 0 ||
              v.moving > 0 ||
              v.pending.isNotEmpty ||
              v.waiting.isNotEmpty ||
              v.sent.isNotEmpty ||
              v.pieces.isNotEmpty)) {
        throw const ScrupleError('notempty');
      }
      await _run('checkWords', {'words': clean});
      _state = null;
      try {
        final r = await _run('restore', {
          'network': network,
          'words': clean,
          'cap': kScrupleCap,
          'feds': [
            for (final k in mints) {'fed': k.id, 'urls': k.urls},
            if (extra.isNotEmpty)
              {
                'urls': [extra],
              },
          ],
        });
        final feds = [..._maps(_wallet['feds'])]
          ..sort((a, b) => _int(b['balance']).compareTo(_int(a['balance'])));
        final main = feds.isEmpty ? '' : _str(feds.first['id']);
        final found = _int(r['found']);
        _state!['main'] = main;
        _state!['backedUp'] = true;
        if (found > 0) _log('found', found, main);
        await _save();
        return found;
      } catch (_) {
        _state = null;
        await _put(before);
        rethrow;
      }
    });
  }
}
