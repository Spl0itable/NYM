import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/nostr_controller.dart';

final callRelaysProvider = Provider<CallRelays>((ref) => CallRelays((call) =>
    ref.read(nostrControllerProvider).callIceRelays(call)));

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

String callRelayTag(String callId) =>
    sha256.convert(utf8.encode('nymchat-call:$callId')).toString();

class CallRelays {
  CallRelays(this._fetch, {int Function()? now})
      : _now = now ?? (() => DateTime.now().millisecondsSinceEpoch);

  static const Duration retry = Duration(seconds: 30);
  static const Duration offRetry = Duration(minutes: 10);

  final Future<Map<String, dynamic>?> Function(String callTag) _fetch;
  final int Function() _now;
  String? _callId;
  List<Map<String, dynamic>> _servers = const [];
  int _until = 0;
  int _next = 0;
  Timer? _timer;
  Future<List<Map<String, dynamic>>>? _pending;

  void Function(String callId)? onRenewed;

  List<Map<String, dynamic>> held(String callId) =>
      _callId == callId && _now() < _until ? _servers : const [];

  Future<List<Map<String, dynamic>>> servers(String callId) {
    if (_callId != callId) {
      drop();
      _callId = callId;
    }
    final pending = _pending;
    if (pending != null) return pending;
    if (_now() < _next) return Future.value(held(callId));
    late final Future<List<Map<String, dynamic>>> load;
    load = _load(callId).whenComplete(() {
      if (identical(_pending, load)) _pending = null;
    });
    return _pending = load;
  }

  void drop() {
    _timer?.cancel();
    _timer = null;
    _pending = null;
    _callId = null;
    _servers = const [];
    _until = 0;
    _next = 0;
  }

  Future<List<Map<String, dynamic>>> _load(String callId) async {
    final had = held(callId).isNotEmpty;
    var found = const <Map<String, dynamic>>[];
    var wait = retry;
    try {
      final reply = await _fetch(callRelayTag(callId));
      if (_callId != callId) return const [];
      final ttl = reply?['ttl'];
      found = parseIceRelays(reply?['iceServers']);
      if (found.isEmpty) {
        wait = offRetry;
      } else {
        final life = ttl is num && ttl > 60 ? ttl.toInt() : 60;
        wait = Duration(seconds: life ~/ 2);
        _servers = found;
        _until = _now() + (life - 30) * 1000;
      }
    } catch (_) {}
    if (_callId != callId) return const [];
    _next = _now() + wait.inMilliseconds;
    _timer?.cancel();
    _timer = Timer(wait, () {
      if (_callId != callId) return;
      _next = 0;
      unawaited(servers(callId));
    });
    if (had && found.isNotEmpty) onRenewed?.call(callId);
    return held(callId);
  }
}
