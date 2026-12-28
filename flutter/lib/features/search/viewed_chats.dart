import 'dart:convert';

import 'search_history.dart' show searchHistoryStamp;

class ViewedChatsConfig {
  const ViewedChatsConfig._();

  static const int keep = 100;
  static const int version = 1;

  static Map<String, dynamic> toJson() => {'keep': keep, 'version': version};
}

const Map<String, String> kViewedChatsStrings = {
  'title': 'Recently viewed',
  'empty': 'Nothing viewed yet',
  'emptyHint':
      'Channels, private messages and groups you open show up here, so you can find your way back to them.',
  'off': 'Viewed chats are not being remembered',
  'offHint':
      'Turn on “Remember searches and viewed chats” in Settings to keep a list here.',
  'foot': 'This list stays on this device and is never sent anywhere.',
  'channel': 'Public channel',
  'dm': 'Private message',
  'group': 'Group',
  'remove': 'Remove {chat} from recently viewed',
  'removed': 'Removed from recently viewed',
  'clear': 'Clear recently viewed',
  'cleared': 'Recently viewed cleared',
  'close': 'Close',
};

class ViewedChat {
  const ViewedChat(this.k, this.at);

  final String k;
  final int at;

  Map<String, dynamic> toJson() => {'k': k, 'at': at};

  @override
  bool operator ==(Object other) =>
      other is ViewedChat && other.k == k && other.at == at;

  @override
  int get hashCode => Object.hash(k, at);

  @override
  String toString() => 'ViewedChat($k, $at)';
}

final RegExp _channel = RegExp(r'^#[^\s#]{1,64}$');
final RegExp _pm = RegExp(r'^pm-[0-9a-f]{64}$');
final RegExp _group = RegExp(r'^group-[^\s]{1,128}$');

String? normalizeViewedChat(Object? raw) {
  if (raw is! String) return null;
  final k = raw.trim();
  if (_group.hasMatch(k)) return k;
  final low = k.toLowerCase();
  return _channel.hasMatch(low) || _pm.hasMatch(low) ? low : null;
}

List<ViewedChat> addViewedChat(
    List<ViewedChat> items, Object? raw, num now) {
  final k = normalizeViewedChat(raw);
  if (k == null) return items;
  final out = <ViewedChat>[ViewedChat(k, searchHistoryStamp(now))];
  for (final e in items) {
    if (e.k == k) continue;
    out.add(e);
    if (out.length >= ViewedChatsConfig.keep) break;
  }
  return List.unmodifiable(out);
}

List<ViewedChat> removeViewedChat(
    List<ViewedChat> items, Object? raw) {
  final k = normalizeViewedChat(raw);
  if (k == null) return items;
  final out = [
    for (final e in items)
      if (e.k != k) e,
  ];
  return out.length == items.length ? items : List.unmodifiable(out);
}

List<ViewedChat> pickViewedChats(
    List<ViewedChat> items, Object? current, Iterable<Object?> hidden) {
  final skip = normalizeViewedChat(current);
  final not = {
    for (final h in hidden) ?normalizeViewedChat(h),
  };
  return [
    for (final e in items)
      if (e.k != skip && !not.contains(e.k)) e,
  ];
}

List<ViewedChat> decodeViewedChats(String? json) {
  if (json == null || json.isEmpty) return const [];
  Object? rec;
  try {
    rec = jsonDecode(json);
  } catch (_) {
    return const [];
  }
  if (rec is! Map || rec['v'] != ViewedChatsConfig.version) return const [];
  final items = rec['items'];
  if (items is! List) return const [];
  final out = <ViewedChat>[];
  final seen = <String>{};
  for (final it in items) {
    if (it is! Map) continue;
    final k = normalizeViewedChat(it['k']);
    if (k == null || !seen.add(k)) continue;
    out.add(ViewedChat(k, searchHistoryStamp(it['at'])));
    if (out.length >= ViewedChatsConfig.keep) break;
  }
  return List.unmodifiable(out);
}

String encodeViewedChats(List<ViewedChat> items) => jsonEncode({
      'v': ViewedChatsConfig.version,
      'items': [for (final e in items) e.toJson()],
    });
