import 'dart:io' show HttpDate;

import 'package:http/http.dart' as http;

class ServerClock {
  ServerClock._();

  static int _aheadMs = 0;

  static void note(String method, Map<String, String> headers) {
    if (method.toUpperCase() != 'POST') return;
    final raw = headers['date'];
    if (raw == null) return;
    final DateTime at;
    try {
      at = HttpDate.parse(raw);
    } catch (_) {
      return;
    }
    final age = int.tryParse((headers['age'] ?? '').trim()) ?? 0;
    final ahead = DateTime.now().millisecondsSinceEpoch -
        (at.millisecondsSinceEpoch + (age > 0 ? age * 1000 : 0));
    _aheadMs = ahead > 5000 ? ahead : 0;
  }

  static int nowSec() =>
      (DateTime.now().millisecondsSinceEpoch - _aheadMs) ~/ 1000;
}

class ServerClockClient extends http.BaseClient {
  ServerClockClient(this._inner, this._host);

  final http.Client _inner;
  final String _host;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final res = await _inner.send(request);
    if (_host.isNotEmpty && request.url.host == _host) {
      ServerClock.note(request.method, res.headers);
    }
    return res;
  }

  @override
  void close() => _inner.close();
}
