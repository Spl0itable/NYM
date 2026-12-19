import 'dart:convert';

import '../../core/constants/storage_keys.dart';

class ForwardRecentsConfig {
  const ForwardRecentsConfig._();

  static const int keep = 20;
  static const int show = 4;
  static const int version = 1;

  static Map<String, dynamic> toJson() =>
      {'keep': keep, 'show': show, 'version': version};
}

class ForwardRecentsKeys {
  const ForwardRecentsKeys._();

  static const String state = StorageKeys.forwardRecentsPrefix;

  static Map<String, dynamic> toJson() => {'state': state};
}

class ForwardRecent {
  const ForwardRecent(this.k, this.at);

  final String k;
  final int at;

  Map<String, dynamic> toJson() => {'k': k, 'at': at};

  @override
  bool operator ==(Object other) =>
      other is ForwardRecent && other.k == k && other.at == at;

  @override
  int get hashCode => Object.hash(k, at);
}

final RegExp _channel = RegExp(r'^#[^\s#]{1,64}$');
final RegExp _pm = RegExp(r'^pm-[0-9a-f]{64}$');
final RegExp _group = RegExp(r'^group-[^\s]{1,128}$');

String? normalizeForwardKey(Object? raw) {
  if (raw is! String) return null;
  final k = raw.trim();
  if (_channel.hasMatch(k)) return k.toLowerCase();
  if (_pm.hasMatch(k.toLowerCase())) return k.toLowerCase();
  if (_group.hasMatch(k)) return k;
  return null;
}

int _stamp(Object? at) {
  if (at is! num || !at.isFinite || at <= 0) return 0;
  return at.floor();
}

List<ForwardRecent> addForwardRecent(
    List<ForwardRecent> items, Object? raw, num now) {
  final k = normalizeForwardKey(raw);
  if (k == null) return items;
  final out = <ForwardRecent>[ForwardRecent(k, _stamp(now))];
  for (final e in items) {
    if (e.k == k) continue;
    out.add(e);
    if (out.length >= ForwardRecentsConfig.keep) break;
  }
  return List.unmodifiable(out);
}

List<ForwardRecent> removeForwardRecent(
    List<ForwardRecent> items, Object? raw) {
  final k = normalizeForwardKey(raw);
  if (k == null) return items;
  final out = [
    for (final e in items)
      if (e.k != k) e,
  ];
  return out.length == items.length ? items : List.unmodifiable(out);
}

List<String> pickForwardRecents(
    List<ForwardRecent> items, Iterable<Object?> available, Object? exclude) {
  final have = <String>{
    for (final a in available) ?normalizeForwardKey(a),
  };
  final skip = normalizeForwardKey(exclude);
  final out = <String>[];
  for (final e in items) {
    if (e.k == skip || !have.contains(e.k)) continue;
    out.add(e.k);
    if (out.length >= ForwardRecentsConfig.show) break;
  }
  return List.unmodifiable(out);
}

List<ForwardRecent> decodeForwardRecents(String? json) {
  if (json == null || json.isEmpty) return const [];
  Object? rec;
  try {
    rec = jsonDecode(json);
  } catch (_) {
    return const [];
  }
  if (rec is! Map || rec['v'] != ForwardRecentsConfig.version) return const [];
  final items = rec['items'];
  if (items is! List) return const [];
  final out = <ForwardRecent>[];
  final seen = <String>{};
  for (final it in items) {
    if (it is! Map) continue;
    final k = normalizeForwardKey(it['k']);
    if (k == null || !seen.add(k)) continue;
    out.add(ForwardRecent(k, _stamp(it['at'])));
    if (out.length >= ForwardRecentsConfig.keep) break;
  }
  return List.unmodifiable(out);
}

String encodeForwardRecents(List<ForwardRecent> items) => jsonEncode({
      'v': ForwardRecentsConfig.version,
      'items': [for (final e in items) e.toJson()],
    });
