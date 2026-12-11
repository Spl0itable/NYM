import 'dart:convert';

import '../../services/storage/key_value_store.dart';

class PmBlockList {
  const PmBlockList(this.d, this.t, [this.p = const []]);

  final List<String> d;
  final List<String> t;
  final List<String> p;
}

class PmBlockState {
  PmBlockState(List<String> d, List<String> t, [List<String> p = const []])
      : d = List.unmodifiable(d),
        t = List.unmodifiable(t),
        p = List.unmodifiable(p),
        domains = {...d},
        keys = {...p},
        key = jsonEncode([d, t, p]) {
    for (final term in t) {
      if (term.length < 3) {
        short.add(term);
        continue;
      }
      grams.putIfAbsent(_gram(term, 0), () => <String>[]).add(term);
    }
  }

  final List<String> d;
  final List<String> t;
  final List<String> p;
  final Set<String> domains;
  final Set<String> keys;
  final String key;
  final Map<int, List<String>> grams = <int, List<String>>{};
  final List<String> short = <String>[];

  static int _gram(String s, int i) =>
      (s.codeUnitAt(i) << 32) | (s.codeUnitAt(i + 1) << 16) | s.codeUnitAt(i + 2);

  bool termHit(String s) {
    for (final term in short) {
      if (s.contains(term)) return true;
    }
    if (grams.isEmpty) return false;
    for (var i = 0; i + 3 <= s.length; i++) {
      final c = grams[_gram(s, i)];
      if (c == null) continue;
      for (final term in c) {
        if (s.startsWith(term, i)) return true;
      }
    }
    return false;
  }

  bool get empty => d.isEmpty && t.isEmpty;

  bool get none => empty && keys.isEmpty;
}

class PmBlock {
  PmBlock._();

  static const String storageKey = 'nym_global_pm_blocks';
  static const String domainField = 'dd';
  static const String termField = 'dt';
  static const String keyField = 'dp';
  static const int maxEntries = 2000;
  static const int maxKeys = 20000;
  static const int maxScan = 65536;
  static const int maxDomain = 253;
  static const int minTerm = 3;
  static const int maxTerm = 200;
  static const List<int> kinds = [14, 15, 7, 9735];
  static const List<String> textTags = [
    'subject',
    'name',
    'title',
    'description',
    'about',
    'summary',
    'alt',
    'r',
    'url',
  ];
  static const List<String> imetaKeys = [
    'url',
    'alt',
    'summary',
    'fallback',
    'thumb',
    'image',
  ];
  static const List<String> groupControlKeep = [
    'group-join-request',
    'group-add-member',
    'group-remove-member',
    'group-promote-mod',
    'group-revoke-mod',
    'group-promote-admin',
    'group-revoke-admin',
    'group-roster-req',
    'group-roster',
    'group-transfer-owner',
    'group-metadata',
    'group-delete-message',
    'group-leave',
    'group-unban',
    'key-resync',
    'group-join-pending',
    'group-join-waiting',
    'group-join-declined',
    'group-join-resolved',
  ];
  static const List<String> groupMetaTags = [
    'subject',
    'name',
    'description',
    'about',
  ];

  static final RegExp _odd = RegExp(r'[^\x20-\x7e]');
  static final RegExp _invisible = RegExp('[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]');
  static final RegExp _fullwidth = RegExp('[\uff01-\uff5e]');
  static final RegExp _dots = RegExp('[\u3002\uff61\ufe52]');
  static final RegExp _spaces = RegExp('[\t\n\u000b\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+');
  static final RegExp _scheme = RegExp(r'^[a-z][a-z0-9+.-]*://');
  static final RegExp _rest = RegExp(r'[/?# ].*$');
  static final RegExp _port = RegExp(r':\d*$');
  static final RegExp _edgeDots = RegExp(r'^\.+|\.+$');
  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');
  static final RegExp _domain = RegExp(r'^[a-z0-9-]+(?:\.[a-z0-9-]+)+$');
  static final RegExp _token =
      RegExp(r'(?<![a-z0-9-])[a-z0-9-]+(?:\.[a-z0-9-]+)+');
  static final RegExp _percentByte = RegExp(r'%([0-9a-f]{2})');

  static String fold(String? v) {
    var s = v ?? '';
    if (s.isEmpty) return '';
    if (s.length > maxScan) s = s.substring(0, maxScan);
    if (_odd.hasMatch(s)) {
      s = s
          .replaceAll(_invisible, '')
          .replaceAllMapped(_fullwidth,
              (m) => String.fromCharCode(m[0]!.codeUnitAt(0) - 0xfee0))
          .replaceAll(_dots, '.');
    }
    return s.replaceAll(_spaces, ' ').toLowerCase().trim();
  }

  static String normDomain(String? v) {
    var s = fold(v);
    if (s.isEmpty) return '';
    s = s.replaceFirst(_scheme, '').replaceFirst(_rest, '');
    final at = s.lastIndexOf('@');
    if (at != -1) s = s.substring(at + 1);
    s = s.replaceFirst(_port, '').replaceAll(_edgeDots, '');
    if (s.startsWith('www.')) s = s.substring(4);
    if (s.isEmpty || s.length > maxDomain || !_domain.hasMatch(s)) return '';
    return s;
  }

  static String normTerm(String? v) {
    final s = fold(v);
    return s.length >= minTerm && s.length <= maxTerm ? s : '';
  }

  static List<String> _listOf(List<dynamic> arr, String Function(String) norm) {
    final out = <String>[];
    final seen = <String>{};
    for (final v in arr) {
      if (out.length >= maxEntries) break;
      if (v is! String) continue;
      final n = norm(v);
      if (n.isEmpty || !seen.add(n)) continue;
      out.add(n);
    }
    out.sort();
    return out;
  }

  static List<String> _keysOf(Object? arr) {
    if (arr is! List) return <String>[];
    final seen = <String>{};
    for (final v in arr) {
      if (seen.length >= maxKeys) break;
      if (v is! String || v.length != 64) continue;
      final k = v.toLowerCase();
      if (_hex64.hasMatch(k)) seen.add(k);
    }
    return seen.toList()..sort();
  }

  static PmBlockList? parse(Object? payload) {
    if (payload is! Map) return null;
    final dd = payload[domainField];
    final dt = payload[termField];
    if (dd is! List || dt is! List) return null;
    return PmBlockList(_listOf(dd, normDomain), _listOf(dt, normTerm),
        _keysOf(payload[keyField]));
  }

  static PmBlockList? fromStored(Object? raw) {
    if (raw is! Map) return null;
    final d = raw['d'];
    final t = raw['t'];
    if (d is! List || t is! List) return null;
    return parse({domainField: d, termField: t, keyField: raw['p']});
  }

  static PmBlockState compile(PmBlockList? list) => PmBlockState(
      list?.d ?? const [], list?.t ?? const [], list?.p ?? const []);

  static bool _domainHit(Set<String> set, String tok) {
    if (tok.length <= maxDomain && set.contains(tok)) return true;
    final from = tok.length - maxDomain - 1;
    var i = tok.indexOf('.', from > 0 ? from : 0);
    while (i != -1) {
      if (set.contains(tok.substring(i + 1))) return true;
      i = tok.indexOf('.', i + 1);
    }
    return false;
  }

  static String percentDecodeOnce(String s) =>
      s.replaceAllMapped(_percentByte, (m) {
        final c = int.parse(m[1]!, radix: 16);
        return c >= 0x20 && c <= 0x7e
            ? String.fromCharCode(c).toLowerCase()
            : m[0]!;
      });

  static bool _foldedHit(PmBlockState st, String s) {
    if (s.isEmpty) return false;
    if (st.termHit(s)) return true;
    if (st.domains.isEmpty) return false;
    if (_tokenHit(st, s)) return true;
    if (!s.contains('%')) return false;
    final dec = percentDecodeOnce(s);
    return dec != s && _tokenHit(st, dec);
  }

  static bool _tokenHit(PmBlockState st, String s) {
    if (!s.contains('.')) return false;
    for (final m in _token.allMatches(s)) {
      final raw = m[0]!;
      var a = 0;
      var b = raw.length;
      while (a < b && raw.codeUnitAt(a) == 45) {
        a++;
      }
      while (b > a && raw.codeUnitAt(b - 1) == 45) {
        b--;
      }
      if (a < b &&
          _domainHit(st.domains,
              a == 0 && b == raw.length ? raw : raw.substring(a, b))) {
        return true;
      }
    }
    return false;
  }

  static bool textHit(PmBlockState st, String? text) {
    if (st.empty || text == null || text.isEmpty) return false;
    return _foldedHit(st, fold(text));
  }

  static String _typeOf(List<dynamic> tags) {
    for (final t in tags) {
      if (t is List && t.length > 1 && t[0] == 'type' && t[1] is String) {
        return t[1] as String;
      }
    }
    return '';
  }

  static bool _controlType(String type) =>
      type == 'group-history' || groupControlKeep.contains(type);

  static String _groupOf(List<dynamic> tags) {
    for (final t in tags) {
      if (t is List &&
          t.length > 1 &&
          t[0] == 'g' &&
          t[1] is String &&
          (t[1] as String).isNotEmpty) {
        return t[1] as String;
      }
    }
    return '';
  }

  static bool _groupTagged(List<dynamic> tags) => _groupOf(tags).isNotEmpty;

  static List<String> partsOf(Map<String, dynamic> rumor) {
    final raw = rumor['tags'];
    final tags = raw is List ? raw : const <dynamic>[];
    final out = <String>[];
    final type = _typeOf(tags);
    final skipMeta = type != 'group-invite' && _groupTagged(tags);
    final content = rumor['content'];
    if (content is String && content.isNotEmpty && !_controlType(type)) {
      out.add(content);
    }
    for (final t in tags) {
      if (t is! List || t.isEmpty || t[0] is! String) continue;
      final name = t[0] as String;
      if (name == 'imeta') {
        for (var i = 1; i < t.length; i++) {
          final p = t[i];
          if (p is! String) continue;
          final sp = p.indexOf(' ');
          if (sp <= 0 || !imetaKeys.contains(p.substring(0, sp))) continue;
          final val = p.substring(sp + 1);
          if (val.isNotEmpty) out.add(val);
        }
      } else if (textTags.contains(name) &&
          t.length > 1 &&
          t[1] is String &&
          (t[1] as String).isNotEmpty &&
          !(skipMeta && groupMetaTags.contains(name))) {
        out.add(t[1] as String);
      }
    }
    return out;
  }

  static bool canonicalKey(String pubkey) => _hex64.hasMatch(pubkey);

  static bool senderHit(PmBlockState st, Map<String, dynamic> rumor,
      {String? self,
      bool Function(String pubkey)? exempt,
      bool verified = false,
      bool Function(String groupId, String pubkey)? keepGroup}) {
    if (st.keys.isEmpty || !verified) return false;
    final raw = rumor['pubkey'];
    final pk = raw is String ? raw : '';
    if (pk.length != 64) return false;
    final low = pk.toLowerCase();
    if (!_hex64.hasMatch(low) || !st.keys.contains(low)) return false;
    if (_hex64.hasMatch(pk)) {
      if (self != null && pk == self) return false;
      if (exempt != null && exempt(pk)) return false;
    }
    final rawTags = rumor['tags'];
    final tags = rawTags is List ? rawTags : const <dynamic>[];
    if (!groupControlKeep.contains(_typeOf(tags))) return true;
    final g = _groupOf(tags);
    if (g.isEmpty || keepGroup == null) return true;
    return !keepGroup(g, pk);
  }

  static bool rumorHit(PmBlockState st, Map<String, dynamic> rumor,
      {String? self,
      bool Function(String pubkey)? exempt,
      bool verified = false}) {
    if (st.empty) return false;
    if (!kinds.contains(rumor['kind'])) return false;
    final raw = rumor['pubkey'];
    final pk = raw is String ? raw : '';
    if (verified && _hex64.hasMatch(pk)) {
      if (self != null && pk == self) return false;
      if (exempt != null && exempt(pk)) return false;
    }
    for (final p in partsOf(rumor)) {
      if (textHit(st, p)) return true;
    }
    return false;
  }
}

class PmBlockStore {
  PmBlockStore._();

  static PmBlockState _state = PmBlock.compile(null);
  static KeyValueStore? _kv;
  static int revision = 0;
  static final List<void Function()> _listeners = [];

  static PmBlockState get state => _state;

  static void attach(KeyValueStore? kv) {
    _kv = kv;
    if (kv == null) return;
    try {
      final raw = kv.getString(PmBlock.storageKey);
      if (raw == null || raw.isEmpty) return;
      final list = PmBlock.fromStored(jsonDecode(raw));
      if (list == null) return;
      final next = PmBlock.compile(list);
      if (next.key == _state.key) return;
      _state = next;
      revision++;
    } catch (_) {}
  }

  static bool apply(Object? payload) {
    final next = PmBlock.parse(payload);
    if (next == null) return false;
    final st = PmBlock.compile(next);
    if (st.key == _state.key) return false;
    _state = st;
    revision++;
    final kv = _kv;
    if (kv != null) {
      try {
        kv.setString(
            PmBlock.storageKey, jsonEncode({'d': st.d, 't': st.t, 'p': st.p}));
      } catch (_) {}
    }
    for (final l in List.of(_listeners)) {
      try {
        l();
      } catch (_) {}
    }
    return true;
  }

  static void Function() listen(void Function() fn) {
    _listeners.add(fn);
    return () => _listeners.remove(fn);
  }

  static void reset() {
    _state = PmBlock.compile(null);
    _kv = null;
    revision = 0;
    _listeners.clear();
  }
}
