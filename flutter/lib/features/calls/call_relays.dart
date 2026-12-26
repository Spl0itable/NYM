import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/nostr_controller.dart';

final callRelaysProvider = Provider<CallRelays>((ref) => CallRelays(() =>
    ref.read(nostrControllerProvider).callIceRelays()));

List<Map<String, dynamic>> parseIceRelays(Object? raw) {
  final out = <Map<String, dynamic>>[];
  if (raw is! List) return out;
  for (final s in raw) {
    if (s is! Map) continue;
    final urls = [
      for (final u in s['urls'] is List ? s['urls'] as List : [s['urls']])
        if (u is String && RegExp(r'^turns?:\S+$').hasMatch(u)) u,
    ];
    final user = s['username'], credential = s['credential'];
    if (urls.isEmpty || user is! String || credential is! String) continue;
    out.add({'urls': urls, 'username': user, 'credential': credential});
  }
  return out;
}

class CallRelays {
  CallRelays(this._fetch, {int Function()? now})
      : _now = now ?? (() => DateTime.now().millisecondsSinceEpoch);

  static const int retryMs = 10 * 60 * 1000;

  final Future<Map<String, dynamic>?> Function() _fetch;
  final int Function() _now;
  List<Map<String, dynamic>> _servers = const [];
  int _until = 0;
  Future<List<Map<String, dynamic>>>? _pending;

  Future<List<Map<String, dynamic>>> servers() {
    if (_now() < _until) return Future.value(_servers);
    return _pending ??= _load().whenComplete(() => _pending = null);
  }

  Future<List<Map<String, dynamic>>> _load() async {
    try {
      final reply = await _fetch();
      final ttl = reply?['ttl'];
      _servers = parseIceRelays(reply?['iceServers']);
      final keep = ttl is num ? (ttl * 500).toInt() : 0;
      _until = _now() + (_servers.isEmpty || keep < retryMs ? retryMs : keep);
    } catch (_) {
      _servers = const [];
      _until = _now() + 30000;
    }
    return _servers;
  }
}
