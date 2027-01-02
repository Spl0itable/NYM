import 'dart:convert';

import '../../models/nostr_event.dart';
import '../../services/storage/key_value_store.dart';

class ChannelBlockList {
  const ChannelBlockList(this.d, this.t);

  final List<String> d;
  final List<String> t;
}

class ChannelBlockState {
  ChannelBlockState(List<String> d, List<String> t)
      : d = List.unmodifiable(d),
        t = List.unmodifiable(t),
        domains = {...d},
        key = jsonEncode([d, t]) {
    final byGram = <int, Map<int, Set<String>>>{};
    for (final term in t) {
      if (term.length < 3) {
        short.add(term);
        continue;
      }
      byGram
          .putIfAbsent(ChannelBlock._gram(term, 0), () => <int, Set<String>>{})
          .putIfAbsent(term.length, () => <String>{})
          .add(term);
    }
    for (final e in byGram.entries) {
      grams[e.key] = [for (final l in e.value.entries) (l.key, l.value)];
    }
  }

  final List<String> d;
  final List<String> t;
  final Set<String> domains;
  final String key;
  final Map<int, List<(int, Set<String>)>> grams =
      <int, List<(int, Set<String>)>>{};
  final List<String> short = <String>[];

  bool get empty => d.isEmpty && t.isEmpty;
}

class ChannelBlock {
  ChannelBlock._();

  static const String storageKey = 'nym_global_channel_blocks';
  static const String domainField = 'cd';
  static const String termField = 'ct';
  static const int maxEntries = 2000;
  static const int maxScan = 16384;
  static const int maxNick = 4096;
  static const int maxHost = 253;
  static const List<int> alwaysKinds = [20000, 20001, 23333, 24420, 24421];
  static const List<int> channelTaggedKinds = [5, 7, 9735, 9322];
  static const List<String> channelTags = ['20000', '23333'];
  static const int typedKind = 30078;
  static const List<String> typedTypes = [
    'nym-poll',
    'nym-poll-vote',
    'nym-presence',
  ];

  static final RegExp _host = RegExp(r'^[a-z0-9.-]+$');
  static final RegExp _nickSuffix = RegExp(r'#[0-9a-f]{4}$', caseSensitive: false);
  static final RegExp _percentByte = RegExp(r'%([0-9a-f]{2})');
  static final RegExp _cased = RegExp(r'^\p{Cased}$', unicode: true);
  static final RegExp _caseIgnorable =
      RegExp(r'^\p{Case_Ignorable}$', unicode: true);

  static const List<List<int>> _lowerRanges = [
    [895, 895, 116, 1],
    [1316, 1326, 1, 2],
    [4295, 4295, 7264, 1],
    [4301, 4301, 7264, 1],
    [5024, 5103, 38864, 1],
    [5104, 5109, 8, 1],
    [7305, 7305, 1, 1],
    [7312, 7354, -3008, 1],
    [7357, 7359, -3008, 1],
    [11311, 11311, 48, 1],
    [11376, 11376, -10782, 1],
    [11390, 11391, -10815, 1],
    [11499, 11501, 1, 2],
    [11506, 11506, 1, 1],
    [42592, 42592, 1, 1],
    [42648, 42650, 1, 2],
    [42893, 42893, -42280, 1],
    [42896, 42898, 1, 2],
    [42902, 42920, 1, 2],
    [42922, 42922, -42308, 1],
    [42923, 42923, -42319, 1],
    [42924, 42924, -42315, 1],
    [42925, 42925, -42305, 1],
    [42926, 42926, -42308, 1],
    [42928, 42928, -42258, 1],
    [42929, 42929, -42282, 1],
    [42930, 42930, -42261, 1],
    [42931, 42931, 928, 1],
    [42932, 42946, 1, 2],
    [42948, 42948, -48, 1],
    [42949, 42949, -42307, 1],
    [42950, 42950, -35384, 1],
    [42951, 42953, 1, 2],
    [42955, 42955, -42343, 1],
    [42956, 42970, 1, 2],
    [42972, 42972, -42561, 1],
    [42997, 42997, 1, 1],
    [66736, 66771, 40, 1],
    [66928, 66938, 39, 1],
    [66940, 66954, 39, 1],
    [66956, 66962, 39, 1],
    [66964, 66965, 39, 1],
    [68736, 68786, 64, 1],
    [68944, 68965, 32, 1],
    [71840, 71871, 32, 1],
    [93760, 93791, 32, 1],
    [93856, 93880, 27, 1],
    [125184, 125217, 34, 1],
  ];

  static int _tableLower(int cp) {
    var lo = 0;
    var hi = _lowerRanges.length - 1;
    while (lo <= hi) {
      final mid = (lo + hi) >> 1;
      final r = _lowerRanges[mid];
      if (cp < r[0]) {
        hi = mid - 1;
      } else if (cp > r[1]) {
        lo = mid + 1;
      } else {
        return (cp - r[0]) % r[3] == 0 ? cp + r[2] : -1;
      }
    }
    return -1;
  }

  static bool _special(int cp) =>
      cp == 0x130 || cp == 0x3a3 || _tableLower(cp) != -1;

  static bool _isCased(int cp) => _cased.hasMatch(String.fromCharCode(cp));

  static bool _isIgnorable(int cp) =>
      _caseIgnorable.hasMatch(String.fromCharCode(cp));

  static bool _finalSigma(List<int> runes, int i) {
    var before = false;
    for (var j = i - 1; j >= 0; j--) {
      final c = runes[j];
      if (_isIgnorable(c)) continue;
      before = _isCased(c);
      break;
    }
    if (!before) return false;
    for (var j = i + 1; j < runes.length; j++) {
      final c = runes[j];
      if (_isIgnorable(c)) continue;
      return !_isCased(c);
    }
    return true;
  }

  static String lower(String s) {
    var special = false;
    for (var i = 0; i < s.length; i++) {
      final c = s.codeUnitAt(i);
      if (c < 0x130) continue;
      var cp = c;
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        final n = s.codeUnitAt(i + 1);
        if (n >= 0xdc00 && n <= 0xdfff) {
          cp = 0x10000 + ((c - 0xd800) << 10) + (n - 0xdc00);
          i++;
        }
      }
      if (_special(cp)) {
        special = true;
        break;
      }
    }
    if (!special) return s.toLowerCase();
    final runes = s.runes.toList();
    final out = StringBuffer();
    for (var i = 0; i < runes.length; i++) {
      final cp = runes[i];
      if (cp == 0x130) {
        out.write('i̇');
        continue;
      }
      if (cp == 0x3a3) {
        out.writeCharCode(_finalSigma(runes, i) ? 0x3c2 : 0x3c3);
        continue;
      }
      final m = _tableLower(cp);
      if (m != -1) {
        out.writeCharCode(m);
        continue;
      }
      out.write(String.fromCharCode(cp).toLowerCase());
    }
    return out.toString();
  }

  static List<String> _listOf(List<dynamic> arr, bool Function(String) ok) {
    final seen = <String>{};
    for (final v in arr) {
      if (seen.length >= maxEntries) break;
      if (v is String && ok(v)) seen.add(v);
    }
    return seen.toList()..sort();
  }

  static bool _hostOk(String v) =>
      v.isNotEmpty && v.length <= maxHost && _host.hasMatch(v);

  static ChannelBlockList? parse(Object? payload) {
    if (payload is! Map) return null;
    final cd = payload[domainField];
    final ct = payload[termField];
    if (cd is! List || ct is! List) return null;
    return ChannelBlockList(
        _listOf(cd, _hostOk), _listOf(ct, (v) => v.isNotEmpty));
  }

  static ChannelBlockList? fromStored(Object? raw) {
    if (raw is! Map) return null;
    final d = raw['d'];
    final t = raw['t'];
    if (d is! List || t is! List) return null;
    return parse({domainField: d, termField: t});
  }

  static ChannelBlockState compile(ChannelBlockList? list) =>
      ChannelBlockState(list?.d ?? const [], list?.t ?? const []);

  static int _gram(String s, int i) =>
      (s.codeUnitAt(i) << 32) | (s.codeUnitAt(i + 1) << 16) | s.codeUnitAt(i + 2);

  static bool _termHit(ChannelBlockState st, String s) {
    for (final term in st.short) {
      if (s.contains(term)) return true;
    }
    if (st.grams.isEmpty) return false;
    final n = s.length;
    for (var i = 0; i + 3 <= n; i++) {
      final b = st.grams[_gram(s, i)];
      if (b == null) continue;
      for (final (len, set) in b) {
        if (i + len <= n && set.contains(s.substring(i, i + len))) return true;
      }
    }
    return false;
  }

  static bool _hostChar(int c) =>
      (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c == 46 || c == 45;

  static bool _endsHost(int c) =>
      c == 0 ||
      c == 47 ||
      c == 58 ||
      c == 34 ||
      c == 32 ||
      c == 63 ||
      c == 35 ||
      c == 41 ||
      c == 10;

  static bool _startsHost(String s, int i) {
    if (i == 0) return true;
    final p = s.codeUnitAt(i - 1);
    if (p == 0 || p == 32 || p == 64) return true;
    return i >= 3 &&
        p == 47 &&
        s.codeUnitAt(i - 2) == 47 &&
        s.codeUnitAt(i - 3) == 58;
  }

  static bool _hostScan(Set<String> set, String s) {
    final n = s.length;
    var i = 0;
    while (i < n) {
      if (!_hostChar(s.codeUnitAt(i))) {
        i++;
        continue;
      }
      final start = i;
      var dot = false;
      while (i < n) {
        final c = s.codeUnitAt(i);
        if (!_hostChar(c)) break;
        if (c == 46) dot = true;
        i++;
      }
      final end = i;
      if (!dot || !_endsHost(end < n ? s.codeUnitAt(end) : 0)) continue;
      if (end - start <= maxHost &&
          _startsHost(s, start) &&
          set.contains(s.substring(start, end))) {
        return true;
      }
      final from = end - maxHost - 1;
      for (var j = from > start ? from : start; j < end - 1; j++) {
        if (s.codeUnitAt(j) == 46 && set.contains(s.substring(j + 1, end))) {
          return true;
        }
      }
    }
    return false;
  }

  static String _percentDecodeOnce(String s) =>
      s.replaceAllMapped(_percentByte, (m) {
        final c = int.parse(m[1]!, radix: 16);
        return c >= 0x20 && c <= 0x7e
            ? String.fromCharCode(c).toLowerCase()
            : m[0]!;
      });

  static bool textHit(ChannelBlockState st, String? text) {
    if (st.empty || text == null || text.isEmpty) return false;
    final low =
        lower(text.length > maxScan ? text.substring(0, maxScan) : text);
    if (_termHit(st, low)) return true;
    if (st.domains.isEmpty) return false;
    if (_hostScan(st.domains, low)) return true;
    if (!low.contains('%')) return false;
    final dec = _percentDecodeOnce(low);
    return dec != low && _hostScan(st.domains, dec);
  }

  static bool nickHit(ChannelBlockState st, String? nick) {
    if (st.t.isEmpty || nick == null || nick.isEmpty) return false;
    final s = (nick.length > maxNick ? nick.substring(0, maxNick) : nick)
        .replaceFirst(_nickSuffix, '');
    if (s.isEmpty) return false;
    return _termHit(st, lower(s));
  }

  static String? _tagValue(List<List<String>> tags, String name) {
    for (final t in tags) {
      if (t.length > 1 && t[0] == name) return t[1];
    }
    return null;
  }

  static bool channelEvent(NostrEvent ev) {
    final k = ev.kind;
    if (alwaysKinds.contains(k)) return true;
    if (channelTaggedKinds.contains(k)) {
      for (final t in ev.tags) {
        if (t.length > 1 && t[0] == 'k' && channelTags.contains(t[1])) {
          return true;
        }
      }
      return false;
    }
    if (k == typedKind) {
      final type = _tagValue(ev.tags, 't');
      return type != null && typedTypes.contains(type);
    }
    return false;
  }

  static bool eventHit(ChannelBlockState st, NostrEvent ev,
      {String? self, bool Function(String pubkey)? isBot}) {
    if (st.empty || !channelEvent(ev)) return false;
    final pk = ev.pubkey;
    if (pk.isNotEmpty && self != null && pk == self) return false;
    if (textHit(st, ev.content)) return true;
    if (st.t.isEmpty) return false;
    if (pk.isNotEmpty && isBot != null && isBot(pk.toLowerCase())) return false;
    for (final t in ev.tags) {
      if (t.length > 1 && t[0] == 'n' && nickHit(st, t[1])) return true;
    }
    return false;
  }
}

class ChannelBlockStore {
  ChannelBlockStore._();

  static ChannelBlockState _state = ChannelBlock.compile(null);
  static KeyValueStore? _kv;
  static int revision = 0;

  static ChannelBlockState get state => _state;

  static void attach(KeyValueStore? kv) {
    _kv = kv;
    if (kv == null) return;
    try {
      final raw = kv.getString(ChannelBlock.storageKey);
      if (raw == null || raw.isEmpty) return;
      final list = ChannelBlock.fromStored(jsonDecode(raw));
      if (list == null) return;
      final next = ChannelBlock.compile(list);
      if (next.key == _state.key) return;
      _state = next;
      revision++;
    } catch (_) {}
  }

  static bool apply(Object? payload) {
    final next = ChannelBlock.parse(payload);
    if (next == null) return false;
    final st = ChannelBlock.compile(next);
    if (st.key == _state.key) return false;
    _state = st;
    revision++;
    final kv = _kv;
    if (kv != null) {
      try {
        kv.setString(
            ChannelBlock.storageKey, jsonEncode({'d': st.d, 't': st.t}));
      } catch (_) {}
    }
    return true;
  }

  static void reset() {
    _state = ChannelBlock.compile(null);
    _kv = null;
    revision = 0;
  }
}
