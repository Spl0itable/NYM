import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as h;
import 'package:http/http.dart' as http;

import '../zaps/ln_invoice.dart';
import 'cashu.dart';
import 'cashu_token.dart';

const int kEcashCap = 100000;
const int _keysForMs = 60 * 60 * 1000;
const int _settleMs = 45 * 1000;
const int _quoteGraceS = 24 * 3600;
const int _logMax = 60;
const int _scan = 100;
const int _sendMax = 16;

int? _invoiceSats(String pr) => decodeLnInvoice(pr)?.sats?.ceil();

const List<({String url, String name})> kEcashMints = [
  (url: 'https://mint.minibits.cash/Bitcoin', name: 'Minibits'),
  (url: 'https://mint.cubabitcoin.org', name: 'Cuba Bitcoin'),
];

class EcashError implements Exception {
  const EcashError(
    this.code, {
    this.reason = '',
    this.number = 0,
    this.need = 0,
    this.n = 0,
  });
  final String code;
  final String reason;
  final int number;
  final int need;
  final int n;

  @override
  String toString() => 'EcashError($code)';
}

Never _fail(String code, {String reason = '', int number = 0, int need = 0}) =>
    throw EcashError(code, reason: reason, number: number, need: need);

class EcashSet {
  EcashSet({
    required this.fee,
    required this.on,
    required this.end,
    required this.keys,
  });
  int fee;
  bool on;
  int end;
  Map<int, String> keys;

  Map<String, dynamic> toJson() => {
    'fee': fee,
    'on': on,
    'end': end,
    'keys': {for (final e in keys.entries) '${e.key}': e.value},
  };

  static EcashSet fromJson(Map<String, dynamic> m) => EcashSet(
    fee: m['fee'] as int,
    on: m['on'] as bool,
    end: m['end'] as int? ?? 0,
    keys: {
      for (final e in (m['keys'] as Map).entries)
        int.parse(e.key as String): e.value as String,
    },
  );
}

class EcashMint {
  EcashMint({this.name = '', Map<String, int>? next}) : next = next ?? {};
  String name;
  Map<String, EcashSet> sets = {};
  List<CashuProof> notes = [];
  Map<String, int> next;
  int at = 0;
  bool? change;

  int get balance => sumProofs(notes);

  String get active {
    final on = sets.keys.where((id) => sets[id]!.on).toList()
      ..sort((a, b) {
        final d = sets[a]!.fee - sets[b]!.fee;
        return d != 0 ? d : b.compareTo(a);
      });
    return on.isEmpty ? '' : on.first;
  }

  int fee(String id) => sets[id]?.fee ?? 0;

  List<int> denoms(String id) => sets[id]!.keys.keys.toList()..sort();

  Map<String, dynamic> toJson() => {
    'name': name,
    'sets': {for (final e in sets.entries) e.key: e.value.toJson()},
    'notes': [for (final p in notes) p.toJson()],
    'next': next,
    'at': at,
    if (change != null) 'change': change,
  };

  static EcashMint fromJson(Map<String, dynamic> m) =>
      EcashMint(
          name: m['name'] as String? ?? '',
          next: Map<String, int>.from(m['next'] as Map),
        )
        ..sets = {
          for (final e in (m['sets'] as Map).entries)
            e.key as String: EcashSet.fromJson(
              Map<String, dynamic>.from(e.value as Map),
            ),
        }
        ..notes = _proofs(m['notes'])
        ..at = m['at'] as int? ?? 0
        ..change = m['change'] as bool?;
}

List<CashuProof> _proofs(Object? raw) => [
  for (final p in (raw as List? ?? const []))
    CashuProof.fromJson(Map<String, dynamic>.from(p as Map)),
];

class EcashOuts {
  const EcashOuts(this.id, this.from, this.amounts);
  final String id;
  final int from;
  final List<int> amounts;

  Map<String, dynamic> toJson() => {'id': id, 'from': from, 'amounts': amounts};

  static EcashOuts? of(Object? m) => m is Map
      ? EcashOuts(
          m['id'] as String,
          m['from'] as int,
          List<int>.from(m['amounts'] as List),
        )
      : null;
}

class EcashOp {
  EcashOp({
    required this.kind,
    required this.mint,
    this.id = '',
    this.at = 0,
    this.amount = 0,
    this.quote = '',
    this.pr = '',
    this.exp = 0,
    this.why = '',
    this.ins = const [],
    this.outs,
    this.give = const [],
    this.note = '',
    this.wait = '',
    this.key = '',
    this.sound = false,
    this.to = '',
  });

  final String kind;
  final String mint;
  String id;
  int at;
  final int amount;
  final String quote;
  final String pr;
  final int exp;
  final String why;
  final List<CashuProof> ins;
  EcashOuts? outs;
  final List<int> give;
  final String note;
  final String wait;
  final String key;
  final bool sound;
  final String to;

  Map<String, dynamic> toJson() => {
    'k': kind,
    'mint': mint,
    'id': id,
    'at': at,
    'amount': amount,
    'quote': quote,
    'pr': pr,
    'exp': exp,
    'why': why,
    'ins': [for (final p in ins) p.toJson()],
    if (outs != null) 'outs': outs!.toJson(),
    'give': give,
    'note': note,
    'wait': wait,
    'key': key,
    'sound': sound,
    'to': to,
  };

  static EcashOp fromJson(Map<String, dynamic> m) => EcashOp(
    kind: m['k'] as String,
    mint: m['mint'] as String,
    id: m['id'] as String,
    at: m['at'] as int,
    amount: m['amount'] as int? ?? 0,
    quote: m['quote'] as String? ?? '',
    pr: m['pr'] as String? ?? '',
    exp: m['exp'] as int? ?? 0,
    why: m['why'] as String? ?? '',
    ins: _proofs(m['ins']),
    outs: EcashOuts.of(m['outs']),
    give: List<int>.from(m['give'] as List? ?? const []),
    note: m['note'] as String? ?? '',
    wait: m['wait'] as String? ?? '',
    key: m['key'] as String? ?? '',
    sound: m['sound'] as bool? ?? false,
    to: m['to'] as String? ?? '',
  );
}

class EcashSent {
  EcashSent({
    required this.id,
    required this.token,
    required this.notes,
    required this.amount,
    required this.at,
    required this.mint,
    this.done = '',
  });
  final String id;
  String token;
  List<CashuProof> notes;
  final int amount;
  final int at;
  final String mint;
  String done;

  void close(String how) {
    done = how;
    notes = [];
    token = '';
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'token': token,
    'notes': [for (final p in notes) p.toJson()],
    'amount': amount,
    'at': at,
    'mint': mint,
    if (done.isNotEmpty) 'done': done,
  };

  static EcashSent fromJson(Map<String, dynamic> m) => EcashSent(
    id: m['id'] as String,
    token: m['token'] as String,
    notes: _proofs(m['notes']),
    amount: m['amount'] as int,
    at: m['at'] as int,
    mint: m['mint'] as String,
    done: m['done'] as String? ?? '',
  );
}

class EcashWait {
  const EcashWait(
    this.id,
    this.token,
    this.amount,
    this.mint,
    this.at,
    this.ok, {
    this.busy = false,
  });
  final String id;
  final String token;
  final int amount;
  final String mint;
  final int at;
  final bool ok;
  final bool busy;

  Map<String, dynamic> toJson() => {
    'id': id,
    'token': token,
    'amount': amount,
    'mint': mint,
    'at': at,
    'ok': ok,
  };

  static EcashWait fromJson(Map<String, dynamic> m) => EcashWait(
    m['id'] as String,
    m['token'] as String,
    m['amount'] as int,
    m['mint'] as String,
    m['at'] as int,
    m['ok'] as bool,
  );
}

class EcashEntry {
  const EcashEntry(
    this.kind,
    this.amount,
    this.mint,
    this.at, {
    this.fee = 0,
    this.to = '',
    this.key = '',
  });
  final String kind;
  final int amount;
  final String mint;
  final int at;
  final int fee;
  final String to;
  final String key;

  Map<String, dynamic> toJson() => {
    'k': kind,
    'amount': amount,
    'mint': mint,
    'at': at,
    if (fee > 0) 'fee': fee,
    if (to.isNotEmpty) 'to': to,
    if (key.isNotEmpty) 'key': key,
  };

  static EcashEntry fromJson(Map<String, dynamic> m) => EcashEntry(
    m['k'] as String,
    m['amount'] as int,
    m['mint'] as String,
    m['at'] as int,
    fee: m['fee'] as int? ?? 0,
    to: m['to'] as String? ?? '',
    key: m['key'] as String? ?? '',
  );
}

class EcashState {
  EcashState({required this.words});
  String words;
  bool backedUp = false;
  String main = '';
  Map<String, EcashMint> mints = {};
  List<EcashOp> ops = [];
  List<EcashSent> sent = [];
  List<EcashWait> wait = [];
  List<EcashEntry> log = [];
  Map<String, Map<String, int>> old = {};

  String encode() => jsonEncode({
    'v': 1,
    'words': words,
    'backedUp': backedUp,
    'main': main,
    'mints': {for (final e in mints.entries) e.key: e.value.toJson()},
    'ops': [for (final o in ops) o.toJson()],
    'sent': [for (final x in sent) x.toJson()],
    'wait': [for (final w in wait) w.toJson()],
    'log': [for (final l in log) l.toJson()],
    'old': old,
  });

  static EcashState decode(String raw) {
    final m = jsonDecode(raw) as Map<String, dynamic>;
    if (m['v'] != 1) throw const EcashError('locked');
    List<T> rows<T>(String k, T Function(Map<String, dynamic>) f) => [
      for (final x in (m[k] as List? ?? const []))
        f(Map<String, dynamic>.from(x as Map)),
    ];
    return EcashState(words: m['words'] as String)
      ..backedUp = m['backedUp'] as bool? ?? false
      ..main = m['main'] as String? ?? ''
      ..mints = {
        for (final e in (m['mints'] as Map).entries)
          e.key as String: EcashMint.fromJson(
            Map<String, dynamic>.from(e.value as Map),
          ),
      }
      ..ops = rows('ops', EcashOp.fromJson)
      ..sent = rows('sent', EcashSent.fromJson)
      ..wait = rows('wait', EcashWait.fromJson)
      ..log = rows('log', EcashEntry.fromJson)
      ..old = {
        for (final e in (m['old'] as Map? ?? const {}).entries)
          e.key as String: Map<String, int>.from(e.value as Map),
      };
  }
}

class EcashQuote {
  const EcashQuote({
    required this.mint,
    required this.quote,
    required this.pr,
    required this.amount,
    required this.reserve,
    this.inFee = 0,
  });
  final String mint;
  final String quote;
  final String pr;
  final int amount;
  final int reserve;
  final int inFee;
}

enum EcashPaid { paid, pending, failed }

class EcashLook {
  const EcashLook(this.token, this.key, this.known, this.status);
  final CashuToken token;
  final String key;
  final bool known;
  final String status;
}

typedef EcashReceipt = ({bool waiting, bool checked, int amount});
typedef EcashFetch = Future<({int status, Object? body})> Function(
  String url,
  Object? post,
  Duration timeout,
);

String ecashKeyOf(Iterable<CashuProof> proofs) {
  final s = [for (final p in proofs) p.s]..sort();
  return h.sha256.convert(utf8.encode(s.join('|'))).toString().substring(0, 16);
}

Future<({int status, Object? body})> ecashHttp(
  String url,
  Object? post,
  Duration timeout,
) async {
  final client = http.Client();
  try {
    final uri = Uri.parse(url);
    final r =
        await (post == null
                ? client.get(uri)
                : client.post(
                    uri,
                    headers: const {'Content-Type': 'application/json'},
                    body: jsonEncode(post),
                  ))
            .timeout(timeout);
    return (status: r.statusCode, body: jsonDecode(utf8.decode(r.bodyBytes)));
  } finally {
    client.close();
  }
}

class EcashPocket {
  EcashPocket({
    required this.load,
    required this.save,
    this.fetch = ecashHttp,
    int Function()? now,
    this.changed,
  }) : now = now ?? (() => DateTime.now().millisecondsSinceEpoch);

  final Future<String?> Function() load;
  final Future<void> Function(String? json) save;
  final EcashFetch fetch;
  final int Function() now;
  final void Function()? changed;

  EcashState? state;
  bool loaded = false;
  bool broken = false;
  Future<void>? _loading;
  Future<void> _tail = Future.value();
  (String, Uint8List)? _seed;
  static final Random _rng = Random.secure();

  Future<void> open() => _loading ??= () async {
    try {
      final raw = await load();
      state = raw == null || raw.isEmpty ? null : EcashState.decode(raw);
      broken = false;
    } catch (_) {
      broken = true;
      _loading = null;
    }
    loaded = true;
    changed?.call();
  }();

  bool get ready => !broken && (state?.main.isNotEmpty ?? false);
  int get balance =>
      state?.mints.values.fold<int>(0, (n, m) => n + m.balance) ?? 0;
  int get worth => balance + (openSent.fold<int>(0, (n, x) => n + x.amount));
  List<EcashSent> get openSent => [
    ...?state?.sent.where((x) => x.done.isEmpty),
  ];
  List<EcashOp> get pending => [
    ...?state?.ops.where((o) => o.why != 'receive'),
  ];
  List<EcashWait> get waiting {
    final s = state;
    if (s == null) return const [];
    return [
      for (final o in s.ops)
        if (o.why == 'receive' && !s.wait.any((w) => w.id == o.key))
          EcashWait(
            o.key,
            '',
            sumProofs(o.ins),
            o.mint,
            o.at,
            o.sound,
            busy: true,
          ),
      ...s.wait,
    ];
  }

  bool get busy =>
      state != null && (state!.ops.isNotEmpty || state!.wait.isNotEmpty);

  String nameOf(String url) {
    final n = state?.mints[url]?.name ?? '';
    if (n.isNotEmpty) return n;
    for (final m in kEcashMints) {
      if (m.url == url) return m.name;
    }
    return mintLabelOf(url);
  }

  Future<T> _lock<T>(Future<T> Function() fn) {
    final next = _tail.then((_) async {
      await open();
      if (broken) _fail('locked');
      return fn();
    });
    _tail = next.then((_) {}, onError: (_) {});
    return next;
  }

  Future<void> _save() async {
    try {
      await save(state?.encode());
    } catch (_) {
      _fail('storage');
    }
    changed?.call();
  }

  void _note(
    String kind,
    int amount,
    String mint, {
    int fee = 0,
    String to = '',
    String key = '',
  }) {
    final log = state!.log;
    log.insert(
      0,
      EcashEntry(kind, amount, mint, now(), fee: fee, to: to, key: key),
    );
    if (log.length > _logMax) log.length = _logMax;
  }

  Future<Uint8List> _seedBytes() async {
    final words = state!.words;
    if (_seed?.$1 != words) _seed = (words, cashuSeedOf(words));
    return _seed!.$2;
  }

  Future<Map<String, dynamic>> _call(
    String mint,
    String path, [
    Object? body,
    int seconds = 20,
  ]) async {
    final ({int status, Object? body}) r;
    try {
      r = await fetch('$mint/v1/$path', body, Duration(seconds: seconds));
    } catch (_) {
      _fail('net');
    }
    final data = r.body;
    if (r.status >= 200 && r.status < 300 && data is Map) {
      return Map<String, dynamic>.from(data);
    }
    if (r.status >= 400 &&
        r.status < 500 &&
        data is Map &&
        (data['detail'] != null || data['code'] != null)) {
      final d = data['detail'];
      final code = data['code'];
      final reason = d is String ? d : '';
      _fail(
        'mint',
        reason: reason.length > 200 ? reason.substring(0, 200) : reason,
        number: code is int ? code : int.tryParse('$code') ?? 0,
      );
    }
    _fail('net');
  }

  static int _int(Object? v) => v is int
      ? v
      : v is num
      ? v.toInt()
      : int.tryParse('$v') ?? 0;

  Future<EcashMint> _keysets(
    String mint, {
    bool all = false,
    int forMs = _keysForMs,
  }) async {
    final m = state!.mints[mint]!;
    if (!all && m.at > 0 && now() - m.at < forMs && m.active.isNotEmpty) {
      return m;
    }
    final list = (await _call(mint, 'keysets'))['keysets'];
    if (list is! List) _fail('net');
    final mine = [
      for (final k in list)
        if (k is Map && k['unit'] == 'sat' && k['id'] is String) k,
    ];
    for (final k in mine) {
      final id = k['id'] as String;
      if (!RegExp(r'^(00[0-9a-f]{14}|01[0-9a-f]{64})$').hasMatch(id)) continue;
      final fee = _int(k['input_fee_ppk']);
      final on = k['active'] != false;
      final had = m.sets[id];
      if (had != null) {
        had.on = on;
        if (id.startsWith('00')) had.fee = fee;
        continue;
      }
      if (!on && !m.notes.any((p) => p.id == id) && !all) continue;
      if (_setTaken(mint, id)) _fail('badmint');
      final got = (await _call(mint, 'keys/$id'))['keysets'];
      Map? full;
      if (got is List) {
        for (final x in got) {
          if (x is Map && x['id'] == id) full = x;
        }
      }
      final keys = full?['keys'];
      if (keys is! Map) continue;
      final typed = Map<String, dynamic>.from(keys);
      final end = _int(k['final_expiry']);
      if (cashuKeysetId(
            id: id,
            unit: 'sat',
            keys: typed,
            fee: fee,
            expiry: end,
          ) !=
          id) {
        continue;
      }
      m.sets[id] = EcashSet(
        fee: fee,
        on: on,
        end: end,
        keys: cashuUsableKeys(typed),
      );
    }
    for (final e in m.sets.entries) {
      if (!mine.any((k) => k['id'] == e.key)) e.value.on = false;
    }
    m.at = now();
    await _save();
    if (m.active.isEmpty) {
      _fail(
        mine.any(
              (k) =>
                  k['active'] != false &&
                  RegExp(r'^0[2-9a-f]').hasMatch(k['id'] as String),
            )
            ? 'newer'
            : 'nosats',
      );
    }
    return m;
  }

  bool _setTaken(String mint, String id) =>
      state!.mints.entries.any(
        (e) => e.key != mint && e.value.sets.containsKey(id),
      ) ||
      state!.old.entries.any((e) => e.key != mint && e.value.containsKey(id));

  Future<void> _info(String mint) async {
    final m = state!.mints[mint]!;
    if (m.change != null) return;
    final info = await _call(mint, 'info');
    final nuts = info['nuts'];
    final name = info['name'];
    if (name is String) {
      final n = name
          .replaceAll(
            RegExp('[\\x00-\\x1F\\x7F\u200B-\u200F\u202A-\u202E\u2066-\u2069]'),
            ' ',
          )
          .trim();
      m.name = String.fromCharCodes(n.runes.take(40));
    }
    final eight = nuts is Map ? nuts['8'] : null;
    m.change = eight is Map && eight['supported'] == true;
    await _save();
  }

  EcashOuts _reserve(EcashMint m, String id, List<int> amounts) {
    final from = m.next[id] ?? 0;
    m.next[id] = from + amounts.length;
    return EcashOuts(id, from, amounts);
  }

  Future<List<CashuOutput>> _blinded(EcashOuts? o) async => o == null
      ? const []
      : cashuOutputs(await _seedBytes(), o.id, o.from, o.amounts);

  List<CashuSig> _sigs(Object? raw) => [
    for (final x in (raw as List? ?? const []))
      CashuSig.of(x) ?? _fail('badmint'),
  ];

  Future<List<CashuProof>> _collect(
    EcashMint m,
    List<CashuOutput> outs,
    List<CashuSig> sigs, {
    bool blank = false,
  }) async {
    if (sigs.isEmpty) return const [];
    if (!blank) {
      for (var i = 0; i < sigs.length; i++) {
        if (sigs[i].amount != outs[i].amount) _fail('badmint');
      }
    }
    final notes = await cashuFinish(
      outs.sublist(0, sigs.length),
      sigs,
      m.sets[outs.first.id]!.keys,
    );
    if (notes.contains(null)) _fail('badmint');
    return notes.cast<CashuProof>();
  }

  Future<List<(CashuOutput, CashuSig)>> _restore(
    String mint,
    List<CashuOutput> outs,
  ) async {
    if (outs.isEmpty) return const [];
    final r = await _call(mint, 'restore', {
      'outputs': [for (final b in outs) b.message()],
    });
    final sigs = (r['signatures'] ?? r['promises'] ?? const []) as List;
    final got = (r['outputs'] ?? const []) as List;
    final by = {for (final b in outs) b.b: b};
    final found = <(CashuOutput, CashuSig)>[];
    for (var i = 0; i < got.length && i < sigs.length; i++) {
      final b = by[(got[i] as Map)['B_']];
      final s = CashuSig.of(sigs[i]);
      if (b != null && s != null) found.add((b, s));
    }
    return found;
  }

  List<CashuSig>? _matched(
    List<CashuOutput> outs,
    List<(CashuOutput, CashuSig)> found,
  ) {
    final out = <CashuSig>[];
    for (final b in outs) {
      CashuSig? sig;
      for (final f in found) {
        if (identical(f.$1, b)) sig = f.$2;
      }
      if (sig == null || sig.amount != b.amount) return null;
      out.add(sig);
    }
    return out;
  }

  Future<List<String>> _states(String mint, List<CashuProof> notes) async {
    final out = <String>[];
    for (var i = 0; i < notes.length; i += _scan) {
      final part = notes.sublist(i, min(i + _scan, notes.length));
      final ys = await cashuSpendPoints([for (final p in part) p.s]);
      final rows = (await _call(mint, 'checkstate', {'Ys': ys}))['states'];
      if (rows is! List) _fail('net');
      final by = {
        for (final r in rows)
          if (r is Map) r['Y']: '${r['state']}',
      };
      out.addAll([for (final y in ys) by[y] ?? 'UNKNOWN']);
    }
    return out;
  }

  static bool _open(String s) => s != 'SPENT' && s != 'UNSPENT';

  void _drop(EcashOp op) => state!.ops.removeWhere((o) => o.id == op.id);

  void _add(String mint, Iterable<CashuProof> notes) {
    final m = state!.mints[mint]!;
    for (final p in notes) {
      if (!m.notes.any((x) => x.s == p.s)) m.notes.add(p);
    }
  }

  void _take(String mint, List<CashuProof> notes) {
    final gone = {for (final p in notes) p.s};
    state!.mints[mint]!.notes.removeWhere((p) => gone.contains(p.s));
  }

  Future<EcashOp> _op(EcashOp op) async {
    op.id =
        '${now().toRadixString(36)}${_rng.nextInt(1 << 30).toRadixString(36)}';
    op.at = now();
    state!.ops.add(op);
    await _save();
    return op;
  }

  EcashSent? _ownOf(List<CashuProof> notes) {
    final s = {for (final p in notes) p.s};
    for (final x in openSent) {
      if (x.notes.any((p) => s.contains(p.s))) return x;
    }
    return null;
  }

  Future<({int got, String token})> _finishSwap(
    EcashOp op,
    List<CashuProof> notes,
  ) async {
    _drop(op);
    final mine = <CashuProof>[], away = <CashuProof>[];
    for (var i = 0; i < notes.length; i++) {
      (op.give.contains(i) ? away : mine).add(notes[i]);
    }
    _add(op.mint, mine);
    final got = sumProofs(mine);
    if (op.why == 'receive') {
      state!.wait.removeWhere((w) => w.id == op.wait);
      final own = _ownOf(op.ins);
      own?.close('back');
      _note(own != null ? 'back' : 'in', got, op.mint, key: op.key);
    }
    final token = away.isEmpty ? '' : _handOver(op.mint, away, op.note);
    await _save();
    return (got: got, token: token);
  }

  String _handOver(String mint, List<CashuProof> notes, String note) {
    final token = encodeCashuToken(mint: mint, note: note, proofs: notes);
    final amount = sumProofs(notes);
    final key = ecashKeyOf(notes);
    state!.sent.insert(
      0,
      EcashSent(
        id: key,
        token: token,
        notes: [
          for (final p in notes) CashuProof(id: p.id, a: p.a, s: p.s, c: p.c),
        ],
        amount: amount,
        at: now(),
        mint: mint,
      ),
    );
    final closed = state!.sent.where((x) => x.done.isNotEmpty).toList();
    if (closed.length > _logMax) {
      final old = closed.sublist(_logMax).toSet();
      state!.sent.removeWhere(old.contains);
    }
    _note('out', amount, mint, key: key);
    return token;
  }

  static Map<String, dynamic> _bare(CashuProof p) => {
    'amount': p.a,
    'id': p.id,
    'secret': p.s,
    'C': p.c,
  };

  Future<({int got, String token})> _runSwap(EcashOp op) async {
    final m = state!.mints[op.mint]!;
    final outs = await _blinded(op.outs);
    try {
      final r = await _call(op.mint, 'swap', {
        'inputs': [for (final p in op.ins) _bare(p)],
        'outputs': [for (final b in outs) b.message()],
      }, 30);
      final sigs = r['signatures'];
      if (sigs is! List || sigs.length != outs.length) _fail('net');
      return await _finishSwap(op, await _collect(m, outs, _sigs(sigs)));
    } on EcashError catch (e) {
      if (e.code != 'net' && e.code != 'mint') rethrow;
      return _settleSwap(op, e, outs);
    }
  }

  Future<({int got, String token})> _settleSwap(
    EcashOp op,
    EcashError? error, [
    List<CashuOutput>? outs,
  ]) async {
    final s = state!;
    final m = s.mints[op.mint]!;
    outs ??= await _blinded(op.outs);
    final found = await _restore(op.mint, outs);
    final sigs = _matched(outs, found);
    if (sigs != null) return _finishSwap(op, await _collect(m, outs, sigs));
    final states = await _states(op.mint, op.ins);
    if (states.any(_open)) _fail('pending');
    final sure = error?.code == 'mint';
    if (states.every((x) => x == 'UNSPENT') &&
        !sure &&
        now() - op.at < _settleMs) {
      _fail('pending');
    }
    _drop(op);
    final spent = states.contains('SPENT');
    if (op.why == 'receive') {
      if (spent) {
        s.wait.removeWhere((w) => w.id == op.wait);
        _ownOf(op.ins)?.close('claimed');
        _note('late', sumProofs(op.ins), op.mint, key: op.key);
      } else if (!sure && !s.wait.any((w) => w.id == op.key)) {
        _hold(
          op.mint,
          op.key,
          encodeCashuToken(mint: op.mint, proofs: op.ins),
          sumProofs(op.ins),
          op.sound,
        );
      }
    } else {
      _add(op.mint, [
        for (var i = 0; i < op.ins.length; i++)
          if (states[i] == 'UNSPENT') op.ins[i],
      ]);
    }
    if (found.isNotEmpty || error?.number == 11003) {
      m.next[op.outs!.id] = (m.next[op.outs!.id] ?? 0) + _scan;
    }
    await _save();
    if (spent) {
      if (op.why != 'receive') await _rescan(op.mint, 1);
      _fail(op.why == 'receive' ? 'spent' : 'recount');
    }
    throw sure ? error! : const EcashError('retry');
  }

  void _hold(String mint, String key, String token, int amount, bool sound) =>
      state!.wait.insert(0, EcashWait(key, token, amount, mint, now(), sound));

  Future<({int got, String token})> _swap(
    String mint,
    List<CashuProof> ins, {
    required String why,
    int give = 0,
    String note = '',
    String wait = '',
    String key = '',
    bool sound = false,
  }) async {
    final m = await _keysets(mint, forMs: _settleMs);
    final id = m.active;
    final denoms = m.denoms(id);
    final total = sumProofs(ins) - cashuFeeOf(ins, m.fee);
    if (total <= 0 || total < give) _fail('small');
    final taken = {for (final p in ins) p.s};
    final held = [
      for (final p in m.notes)
        if (!taken.contains(p.s)) p.a,
    ];
    final parts = <(int, bool)>[
      if (give > 0)
        for (final a in cashuSplit(give, denoms)!) (a, true),
      if (total > give)
        for (final a in cashuSpread(total - give, held, denoms)!) (a, false),
    ]..sort((a, b) => a.$1 - b.$1);
    final outs = _reserve(m, id, [for (final p in parts) p.$1]);
    _take(mint, ins);
    final op = await _op(
      EcashOp(
        kind: 'swap',
        why: why,
        mint: mint,
        ins: ins,
        outs: outs,
        amount: give > 0 ? give : total,
        give: [
          for (var i = 0; i < parts.length; i++)
            if (parts[i].$2) i,
        ],
        note: note,
        wait: wait,
        key: key,
        sound: sound,
      ),
    );
    return _runSwap(op);
  }

  Future<int> _rescan(String mint, int limit) async {
    final m = await _keysets(mint, all: true);
    final seed = await _seedBytes();
    var added = 0;
    final known = await _states(mint, m.notes);
    m.notes = [
      for (var i = 0; i < m.notes.length; i++)
        if (known[i] != 'SPENT') m.notes[i],
    ];
    final away = {
      for (final o in state!.ops) ...o.ins.map((p) => p.s),
      for (final x in state!.sent) ...x.notes.map((p) => p.s),
    };
    for (final id in m.sets.keys.toList()) {
      final last = m.next[id] ?? 0;
      var empty = 0,
          at = limit > 0 ? max(0, last - _scan * limit) : 0,
          top = last;
      while (limit > 0 ? at < last : empty < 3) {
        final outs = await cashuOutputs(seed, id, at, List.filled(_scan, 1));
        final found = await _restore(mint, outs);
        empty = found.isEmpty ? empty + 1 : 0;
        for (final f in found) {
          top = max(top, at + outs.indexOf(f.$1) + 1);
        }
        final notes = found.isEmpty
            ? const <CashuProof>[]
            : (await cashuFinish(
                [for (final f in found) f.$1],
                [for (final f in found) f.$2],
                m.sets[id]!.keys,
              )).whereType<CashuProof>().toList();
        final states = await _states(mint, notes);
        final mine = [
          for (var i = 0; i < notes.length; i++)
            if (states[i] == 'UNSPENT' &&
                !away.contains(notes[i].s) &&
                !m.notes.any((x) => x.s == notes[i].s))
              notes[i],
        ];
        added += sumProofs(mine);
        _add(mint, mine);
        at += _scan;
      }
      m.next[id] = top;
    }
    await _save();
    return added;
  }

  void _start(String mint) {
    final s = state ??= EcashState(words: cashuNewPhrase());
    s.mints.putIfAbsent(
      mint,
      () => EcashMint(next: Map<String, int>.from(s.old[mint] ?? {})),
    );
  }

  void _room(int extra) {
    if (balance + extra > kEcashCap) _fail('full');
  }

  Future<void> _undo(String? before) async {
    state = before == null ? null : EcashState.decode(before);
    await _save();
  }

  Future<String> addMint(String raw, {bool main = true}) {
    final mint = mintUrlOf(raw);
    if (mint.isEmpty) return Future.error(const EcashError('address'));
    return _lock(() async {
      final before = state?.encode();
      _start(mint);
      try {
        await _keysets(mint, all: true);
        try {
          await _info(mint);
        } on EcashError catch (e) {
          if (e.code == 'storage') rethrow;
        }
      } catch (_) {
        await _undo(before);
        rethrow;
      }
      if (main || state!.main.isEmpty) state!.main = mint;
      await _save();
      return mint;
    });
  }

  Future<void> setMain(String mint) => _lock(() async {
    if (state?.mints[mint] == null) return;
    state!.main = mint;
    await _save();
  });

  Future<void> removeMint(String mint) => _lock(() async {
    final s = state;
    final m = s?.mints[mint];
    if (s == null || m == null) return;
    if (m.notes.isNotEmpty ||
        s.main == mint ||
        s.ops.any((o) => o.mint == mint) ||
        s.wait.any((w) => w.mint == mint) ||
        openSent.any((x) => x.mint == mint)) {
      _fail('inuse');
    }
    s.old[mint] = m.next;
    s.mints.remove(mint);
    await _save();
  });

  void _need() {
    if (!ready) _fail('setup');
  }

  Future<EcashOp> topUp(int amount, {String? mint}) => _lock(() async {
    _need();
    final url = mint ?? state!.main;
    if (amount < 1) _fail('amount');
    _room(amount);
    await _keysets(url);
    final q = await _call(url, 'mint/quote/bolt11', {
      'amount': amount,
      'unit': 'sat',
    });
    if (q['quote'] is! String || q['request'] is! String) _fail('net');
    if ((_invoiceSats(q['request'] as String) ?? 0) > amount) _fail('badmint');
    return _op(
      EcashOp(
        kind: 'mint',
        mint: url,
        quote: q['quote'] as String,
        pr: q['request'] as String,
        amount: amount,
        exp: _int(q['expiry'] ?? 0),
      ),
    );
  });

  static ({bool paid, bool issued}) _paidOf(Map<String, dynamic> q) {
    final p = q['amount_paid'];
    if (p is num) {
      return (paid: p > 0, issued: p > 0 && _int(q['amount_issued']) >= p);
    }
    final st = q['state'] ?? (q['paid'] == true ? 'PAID' : 'UNPAID');
    return (paid: st == 'PAID' || st == 'ISSUED', issued: st == 'ISSUED');
  }

  Future<bool> _settleMint(EcashOp op) async {
    final m = state!.mints[op.mint]!;
    final q = await _call(
      op.mint,
      'mint/quote/bolt11/${Uri.encodeComponent(op.quote)}',
    );
    final st = _paidOf(q);
    if (!st.paid) {
      if (op.exp > 0 && now() / 1000 > op.exp + _quoteGraceS) {
        _drop(op);
        await _save();
      }
      return false;
    }
    if (op.outs == null) {
      if (st.issued) {
        _drop(op);
        await _save();
        return true;
      }
      await _keysets(op.mint);
      final id = m.active;
      op.outs = _reserve(
        m,
        id,
        cashuSpread(op.amount, [for (final p in m.notes) p.a], m.denoms(id))!,
      );
      await _save();
    }
    final outs = await _blinded(op.outs);
    List<CashuSig>? sigs;
    var clash = false;
    if (!st.issued) {
      try {
        final r = (await _call(op.mint, 'mint/bolt11', {
          'quote': op.quote,
          'outputs': [for (final b in outs) b.message()],
        }, 30))['signatures'];
        if (r is List && r.length == outs.length) sigs = _sigs(r);
      } on EcashError catch (e) {
        if (e.code == 'mint' && (e.number == 12001 || e.number == 12002)) {
          op.outs = null;
          m.at = 0;
          await _save();
          _fail('retry');
        }
        if (e.code != 'net' && e.code != 'mint') rethrow;
        clash = e.number == 11003;
      }
    }
    if (sigs == null) {
      final found = await _restore(op.mint, outs);
      sigs = _matched(outs, found);
      if (sigs == null) {
        if (st.issued) {
          _drop(op);
          await _save();
        } else if (clash || found.isNotEmpty) {
          m.next[op.outs!.id] = (m.next[op.outs!.id] ?? 0) + _scan;
          op.outs = null;
          await _save();
          _fail('retry');
        }
        _fail('pending');
      }
    }
    final notes = await _collect(m, outs, sigs);
    _drop(op);
    _add(op.mint, notes);
    _note('top', op.amount, op.mint);
    await _save();
    return true;
  }

  Future<bool> checkTopUp(String id) => _lock(() async {
    for (final o in [...?state?.ops]) {
      if (o.id == id) return _settleMint(o);
    }
    return true;
  });

  Future<void> cancelTopUp(String id) => _lock(() async {
    for (final o in [...?state?.ops]) {
      if (o.id != id || o.kind != 'mint' || o.outs != null) continue;
      try {
        if (await _settleMint(o)) return;
      } on EcashError {
        return;
      }
      _drop(o);
      await _save();
    }
  });

  bool canSendOffline(int amount) =>
      state?.mints.values.any((m) {
        final e = cashuExact(m.notes, amount);
        return e != null && e.length <= _sendMax;
      }) ??
      false;

  int bestOffline(int amount) {
    var best = 0;
    for (final m in [...?state?.mints.values]) {
      var left = amount, used = 0;
      for (final p in [...m.notes]..sort((a, b) => b.a - a.a)) {
        if (p.a <= left && used < _sendMax) {
          left -= p.a;
          used++;
        }
      }
      best = max(best, amount - left);
    }
    return best;
  }

  Future<({String token, int amount, String mint})> send(
    int amount, {
    String note = '',
    String? mint,
  }) => _lock(() async {
    _need();
    if (amount < 1) _fail('amount');
    final s = state!;
    final order = mint != null
        ? [mint]
        : [s.main, ...s.mints.keys.where((u) => u != s.main)];
    final text = String.fromCharCodes(note.runes.take(kEcashNoteMax));
    for (final url in order) {
      final notes = cashuExact(s.mints[url]!.notes, amount);
      if (notes == null || notes.length > _sendMax) continue;
      _take(url, notes);
      final token = _handOver(url, notes, text);
      await _save();
      return (token: token, amount: amount, mint: url);
    }
    for (final url in order) {
      final m = s.mints[url]!;
      if (m.balance < amount) continue;
      final ins = cashuPick(m.notes, amount, m.fee);
      if (ins == null) continue;
      final r = await _swap(url, ins, why: 'send', give: amount, note: text);
      return (token: r.token, amount: amount, mint: url);
    }
    _fail('short');
  });

  EcashLook? look(CashuToken t) {
    final key = ecashKeyOf(t.proofs);
    final s = state;
    EcashSent? mine;
    EcashEntry? entry;
    for (final x in [...?s?.sent]) {
      if (x.id == key) mine ??= x;
    }
    for (final l in [...?s?.log]) {
      if (l.key == key && l.kind != 'out') entry ??= l;
    }
    final waiting =
        s != null &&
        (s.wait.any((w) => w.id == key) ||
            s.ops.any((o) => o.kind == 'swap' && o.key == key));
    final status = entry != null
        ? switch (entry.kind) {
            'late' => 'spent',
            'back' => 'back',
            _ => 'added',
          }
        : mine != null && mine.done.isNotEmpty
        ? mine.done
        : waiting
        ? 'waiting'
        : mine != null
        ? 'sent'
        : 'new';
    return EcashLook(t, key, s?.mints.containsKey(t.mint) ?? false, status);
  }

  Future<EcashReceipt> receive(CashuToken? t, {bool trust = false}) {
    String? bad;
    if (t == null) {
      bad = 'token';
    } else if (t.unit != 'sat') {
      bad = 'unit';
    } else if (t.locked) {
      bad = 'locked-token';
    } else if (t.newer) {
      bad = 'newer';
    }
    if (bad != null) return Future.error(EcashError(bad));
    final token = t!;
    final key = ecashKeyOf(token.proofs);
    return _lock(() async {
      final s0 = state;
      if (s0 != null &&
          s0.log.any(
            (l) => l.key == key && (l.kind == 'in' || l.kind == 'back'),
          )) {
        _fail('have');
      }
      if (s0 != null && s0.ops.any((o) => o.key == key)) _fail('pending');
      if (!(s0?.mints.containsKey(token.mint) ?? false) && !trust) {
        _fail('unknown');
      }
      _start(token.mint);
      final s = state!;
      if (s.main.isEmpty) s.main = token.mint;
      _room(token.amount);
      final m = s.mints[token.mint]!;
      try {
        await _keysets(token.mint);
        final ins =
            _full(m, token.proofs) ??
            (await _keysets(
              token.mint,
              all: true,
            ).then((m) => _full(m, token.proofs))) ??
            _fail('token');
        final sound = await _sound(m, token.proofs);
        final r = await _swap(
          token.mint,
          ins,
          why: 'receive',
          key: key,
          wait: key,
          sound: sound,
        );
        return (waiting: false, checked: true, amount: r.got);
      } on EcashError catch (e) {
        if (e.code == 'net' || e.code == 'pending') {
          for (final o in s.ops) {
            if (o.key == key) {
              return (waiting: true, checked: o.sound, amount: token.amount);
            }
          }
        }
        if (e.code != 'net') rethrow;
        for (final w in s.wait) {
          if (w.id == key) {
            return (waiting: true, checked: w.ok, amount: token.amount);
          }
        }
        final ok = await _sound(m, token.proofs);
        _hold(token.mint, key, token.token, token.amount, ok);
        await _save();
        return (waiting: true, checked: ok, amount: token.amount);
      }
    });
  }

  Future<bool> _sound(EcashMint m, List<CashuProof> proofs) async {
    final full = _full(m, proofs);
    if (full == null) return false;
    final keys = <String>[];
    for (final p in full) {
      final key = m.sets[p.id]!.keys[p.a];
      if (p.d == null || key == null) return false;
      keys.add(key);
    }
    if (!await cashuVerifyAll(full, keys)) _fail('forged');
    return true;
  }

  Future<void> forget(String id) => _lock(() async {
    if (state == null) return;
    state!.wait.removeWhere((w) => w.id == id);
    await _save();
  });

  List<CashuProof>? _full(EcashMint m, List<CashuProof> proofs) {
    final out = <CashuProof>[];
    for (final p in proofs) {
      final hit = m.sets.keys
          .where(
            (id) =>
                id == p.id ||
                (p.id.length == 16 &&
                    p.id.startsWith('01') &&
                    id.startsWith(p.id)),
          )
          .toList();
      if (hit.length != 1) return null;
      out.add(p.withId(hit.first));
    }
    return out;
  }

  Future<EcashReceipt?> takeBack(String id) async {
    await open();
    for (final x in openSent) {
      if (x.id == id) return receive(decodeCashuToken(x.token));
    }
    return null;
  }

  Future<EcashQuote> quote(String pr, {String? mint}) => _lock(() async {
    _need();
    final s = state!;
    final due = _invoiceSats(pr);
    EcashError? last;
    for (final url
        in mint != null
            ? [mint]
            : [s.main, ...s.mints.keys.where((u) => u != s.main)]) {
      final m = s.mints[url]!;
      if (m.notes.isEmpty) continue;
      try {
        final q = await _call(url, 'melt/quote/bolt11', {
          'request': pr,
          'unit': 'sat',
        });
        final amount = _int(q['amount']), reserve = _int(q['fee_reserve'] ?? 0);
        if (q['quote'] is! String || amount < 1 || reserve < 0) {
          _fail('net');
        }
        if (due != null && amount > due + 1) _fail('badmint');
        await _keysets(url);
        final ins = cashuCover(m.notes, amount + reserve, m.fee);
        if (ins != null) {
          return EcashQuote(
            mint: url,
            quote: q['quote'] as String,
            pr: pr,
            amount: amount,
            reserve: reserve,
            inFee: cashuFeeOf(ins, m.fee),
          );
        }
        last = EcashError('short', need: amount + reserve);
      } on EcashError catch (e) {
        last = e;
      }
    }
    throw last ?? const EcashError('short');
  });

  Future<({EcashPaid result, int fee})> pay(EcashQuote q, {String to = ''}) =>
      _lock(() async {
        _need();
        if (state!.ops.any((o) => o.kind == 'melt' && o.pr == q.pr)) {
          _fail('pending');
        }
        final m = await _keysets(q.mint);
        await _info(q.mint);
        final need = q.amount + q.reserve;
        var ins = cashuCover(m.notes, need, m.fee) ?? _fail('short');
        if (m.change != true &&
            sumProofs(ins) > need + cashuFeeOf(ins, m.fee)) {
          await _swap(q.mint, ins, why: 'split');
          ins = cashuCover(m.notes, need, m.fee) ?? _fail('short');
        }
        final back = sumProofs(ins) - q.amount - cashuFeeOf(ins, m.fee);
        final blanks = m.change == true ? cashuBlanks(back) : 0;
        final outs = blanks > 0
            ? _reserve(m, m.active, List.filled(blanks, 1))
            : null;
        _take(q.mint, ins);
        final op = await _op(
          EcashOp(
            kind: 'melt',
            mint: q.mint,
            quote: q.quote,
            pr: q.pr,
            amount: q.amount,
            ins: ins,
            outs: outs,
            to: to.length > 80 ? to.substring(0, 80) : to,
          ),
        );
        final blinded = await _blinded(outs);
        final Map<String, dynamic> r;
        try {
          r = await _call(q.mint, 'melt/bolt11', {
            'quote': q.quote,
            'inputs': [for (final p in ins) _bare(p)],
            if (blanks > 0)
              'outputs': [for (final b in blinded) b.message(blank: true)],
          }, 90);
        } on EcashError catch (e) {
          if (e.code != 'net' && e.code != 'mint') rethrow;
          return _settleMelt(op, e);
        }
        if (r['state'] == 'PAID' || r['paid'] == true) {
          return _paid(op, r, blinded);
        }
        return _settleMelt(op, null);
      });

  Future<({EcashPaid result, int fee})> _paid(
    EcashOp op,
    Map<String, dynamic> r, [
    List<CashuOutput>? blinded,
  ]) async {
    final m = state!.mints[op.mint]!;
    var change = const <CashuProof>[];
    if (op.outs != null) {
      blinded ??= await _blinded(op.outs);
      final sigs = r['change'];
      if (sigs is List) {
        change = await _collect(
          m,
          blinded,
          _sigs(sigs.take(blinded.length).toList()),
          blank: true,
        );
      } else {
        final found = await _restore(op.mint, blinded);
        final notes = await cashuFinish(
          [for (final f in found) f.$1],
          [for (final f in found) f.$2],
          m.sets[op.outs!.id]!.keys,
        );
        change = notes.whereType<CashuProof>().toList();
      }
    }
    _drop(op);
    _add(op.mint, change);
    final fee = sumProofs(op.ins) - sumProofs(change) - op.amount;
    _note('pay', op.amount, op.mint, fee: fee, to: op.to);
    await _save();
    return (result: EcashPaid.paid, fee: fee);
  }

  Future<({EcashPaid result, int fee})> _settleMelt(
    EcashOp op,
    EcashError? error,
  ) async {
    const wait = (result: EcashPaid.pending, fee: 0);
    final q = await _call(
      op.mint,
      'melt/quote/bolt11/${Uri.encodeComponent(op.quote)}',
    );
    final st = q['state'] ?? (q['paid'] == true ? 'PAID' : 'UNPAID');
    if (st == 'PAID') return _paid(op, q);
    if (st != 'UNPAID' && st != 'FAILED') return wait;
    final states = await _states(op.mint, op.ins);
    if (states.any(_open)) return wait;
    if (error?.code != 'mint' && now() - op.at < _settleMs) return wait;
    _drop(op);
    _add(op.mint, [
      for (var i = 0; i < op.ins.length; i++)
        if (states[i] == 'UNSPENT') op.ins[i],
    ]);
    await _save();
    if (states.contains('SPENT')) {
      await _rescan(op.mint, 1);
      _fail('recount');
    }
    if (error == null) return (result: EcashPaid.failed, fee: 0);
    throw error;
  }

  static Future<T?> _quiet<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } on EcashError catch (e) {
      if (e.code == 'storage') rethrow;
      return null;
    }
  }

  Future<int> sync() => _lock(() async {
    final s = state;
    if (s == null) return 0;
    var got = 0;
    for (final op in [...s.ops]) {
      switch (op.kind) {
        case 'mint':
          if (await _quiet(() => _settleMint(op)) == true) got += op.amount;
        case 'melt':
          await _quiet(() => _settleMelt(op, null));
        default:
          final r = await _quiet(() => _settleSwap(op, null));
          if (op.why == 'receive') got += r?.got ?? 0;
      }
    }
    for (final w in [...s.wait]) {
      if (s.ops.any((o) => o.key == w.id)) continue;
      final t = decodeCashuToken(w.token);
      final r = await _quiet(() async {
        var m = await _keysets(w.mint);
        var ins = t == null ? null : _full(m, t.proofs);
        if (ins == null && t != null) {
          m = await _keysets(w.mint, all: true);
          ins = _full(m, t.proofs);
        }
        if (ins == null) {
          s.wait.remove(w);
          _note('late', w.amount, w.mint, key: w.id);
          await _save();
          return null;
        }
        return _swap(w.mint, ins, why: 'receive', key: w.id, wait: w.id);
      });
      got += r?.got ?? 0;
    }
    for (final url in s.mints.keys.toList()) {
      final m = s.mints[url]!;
      if (m.notes.isNotEmpty) await _quiet(() => _keysets(url));
      final mine = openSent.where((x) => x.mint == url).toList();
      if (mine.isNotEmpty) {
        await _quiet(() async {
          final st = await _states(url, [for (final x in mine) x.notes.first]);
          for (var i = 0; i < mine.length; i++) {
            if (st[i] == 'SPENT') mine[i].close('claimed');
          }
          await _save();
        });
      }
      final old = [
        for (final p in m.notes)
          if (m.sets[p.id]?.on == false) p,
      ];
      if (old.isNotEmpty) await _quiet(() => _swap(url, old, why: 'renew'));
    }
    return got;
  });

  Future<void> markBackedUp() => _lock(() async {
    if (state == null) return;
    state!.backedUp = true;
    await _save();
  });

  Future<int> restore(String phrase, String raw) {
    final words = cashuCleanPhrase(phrase);
    if (!cashuPhraseOk(words)) return Future.error(const EcashError('words'));
    final mint = mintUrlOf(raw);
    if (mint.isEmpty) return Future.error(const EcashError('address'));
    return _lock(() async {
      final s = state;
      final other = s != null && s.words != words;
      if (other && (balance > 0 || busy || openSent.isNotEmpty)) {
        _fail('notempty');
      }
      final before = s?.encode();
      if (other) {
        for (final m in s.mints.values) {
          m.next = {};
        }
        s.old = {};
        s.words = words;
      }
      _start(mint);
      state!.words = words;
      try {
        final got = await _rescan(mint, 0);
        state!.backedUp = true;
        if (state!.main.isEmpty) state!.main = mint;
        if (got > 0) _note('found', got, mint);
        await _save();
        return got;
      } catch (_) {
        await _undo(before);
        rethrow;
      }
    });
  }
}
