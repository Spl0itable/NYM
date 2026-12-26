import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

class TorRoute {
  TorRoute._();

  static const Duration readyWait = Duration(seconds: 20);
  static const Duration handshakeWait = Duration(seconds: 60);

  static bool _enabled = false;
  static int? _port;
  static String? _secret;
  static Completer<void>? _ready;
  static final Set<Socket> _open = {};

  static bool get enabled => _enabled;
  static bool get ready => _enabled && _port != null;
  static int? get port => _port;
  static int get openSockets => _open.length;

  static final RegExp _onion = RegExp(r'^(?:[a-z0-9-]+\.)*[a-z2-7]{56}\.onion$');

  static bool isOnionHost(String host) => _onion.hasMatch(host.toLowerCase());

  static bool isOnionUrl(String url) {
    final host = Uri.tryParse(url)?.host.toLowerCase() ?? '';
    return host.endsWith('.onion');
  }

  static void enable() {
    if (_enabled) return;
    _enabled = true;
    _port = null;
    _dropAll();
  }

  static void disable() {
    if (!_enabled) return;
    _enabled = false;
    _port = null;
    _secret = null;
    _wake();
    _dropAll();
  }

  static void setReady(int port, {String? secret}) {
    if (!_enabled) return;
    if (_port == port && _secret == secret) return;
    _port = port;
    _secret = secret;
    _wake();
  }

  static void setWaiting() {
    if (_port == null) return;
    _port = null;
    _dropAll();
  }

  static void _wake() {
    final r = _ready;
    _ready = null;
    if (r != null && !r.isCompleted) r.complete();
  }

  static void _dropAll() {
    for (final s in _open.toList()) {
      s.destroy();
    }
    _open.clear();
  }

  static Socket _keep(Socket s) {
    _open.add(s);
    s.done.then((_) => _open.remove(s), onError: (_) => _open.remove(s));
    return s;
  }

  static bool _isSecure(Uri url) => url.isScheme('https') || url.isScheme('wss');

  static int portOf(Uri url) =>
      url.port > 0 ? url.port : (_isSecure(url) ? 443 : 80);

  static Future<ConnectionTask<Socket>> connect(
      Uri url, String? proxyHost, int? proxyPort) async {
    if (_enabled) return _throughTor(url);
    if (url.host.toLowerCase().endsWith('.onion')) {
      throw SocketException('Tor is off', port: portOf(url));
    }
    final ConnectionTask<Socket> task = proxyHost != null
        ? await Socket.startConnect(proxyHost, proxyPort!)
        : _isSecure(url)
            ? await SecureSocket.startConnect(url.host, portOf(url))
            : await Socket.startConnect(url.host, portOf(url));
    return ConnectionTask.fromSocket(
      task.socket.then((s) {
        if (_enabled) {
          s.destroy();
          throw const SocketException('Tor was turned on');
        }
        return _keep(s);
      }),
      task.cancel,
    );
  }

  static ConnectionTask<Socket> _throughTor(Uri url) {
    Socket? raw;
    var cancelled = false;
    Future<Socket> run() async {
      final at = await _whenReady();
      if (cancelled) throw const SocketException('Connection cancelled');
      final s = await Socket.connect(InternetAddress.loopbackIPv4, at,
          timeout: const Duration(seconds: 5));
      raw = s;
      try {
        final open = await _tunnel(s, url).timeout(handshakeWait);
        if (cancelled || !_enabled) {
          throw const SocketException('Connection cancelled');
        }
        return _keep(open);
      } on TimeoutException {
        s.destroy();
        throw const SocketException('Tor timed out');
      } catch (_) {
        s.destroy();
        rethrow;
      }
    }

    return ConnectionTask.fromSocket(run(), () {
      cancelled = true;
      raw?.destroy();
    });
  }

  static Future<int> _whenReady() async {
    if (_port == null && _enabled) {
      try {
        await (_ready ??= Completer<void>()).future.timeout(readyWait);
      } on TimeoutException {
        throw const SocketException('Tor is not ready');
      }
    }
    final p = _port;
    if (!_enabled || p == null) throw const SocketException('Tor is not ready');
    return p;
  }

  static Future<Socket> _tunnel(Socket raw, Uri url) async {
    raw.setOption(SocketOption.tcpNoDelay, true);
    final host = url.host.toLowerCase();
    final port = portOf(url);
    final reader = _Reader(raw);
    final secret = _secret;
    raw.add([5, 1, secret == null ? 0 : 2]);
    var got = await reader.take(2);
    if (got[0] != 5 || got[1] != (secret == null ? 0 : 2)) {
      throw const SocketException('Tor refused the connection');
    }
    if (secret != null) {
      final user = utf8.encode('nym');
      final full = utf8.encode('$secret:$host');
      final pass = full.length > 255 ? full.sublist(0, 255) : full;
      raw.add([1, user.length, ...user, pass.length, ...pass]);
      got = await reader.take(2);
      if (got[1] != 0) {
        throw const SocketException('Tor refused the connection');
      }
    }
    raw.add([5, 1, 0, ..._address(host), port >> 8, port & 255]);
    final head = await reader.take(4);
    if (head[1] != 0) {
      throw SocketException('Tor could not reach the server (${head[1]})');
    }
    final rest = switch (head[3]) {
      1 => 4,
      4 => 16,
      _ => (await reader.take(1))[0],
    };
    await reader.take(rest + 2);
    if (!_isSecure(url)) return reader.release();
    reader.pause();
    return SecureSocket.secure(raw, host: url.host);
  }

  static List<int> _address(String host) {
    final bare = host.startsWith('[') ? host.substring(1, host.length - 1) : host;
    final ip = InternetAddress.tryParse(bare);
    if (ip != null) {
      return [ip.type == InternetAddressType.IPv4 ? 1 : 4, ...ip.rawAddress];
    }
    final name = utf8.encode(bare);
    if (name.isEmpty || name.length > 255) {
      throw const SocketException('That address is not valid');
    }
    return [3, name.length, ...name];
  }
}

class NymHttpOverrides extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) =>
      super.createHttpClient(context)..connectionFactory = TorRoute.connect;

  @override
  String findProxyFromEnvironment(Uri url, Map<String, String>? environment) =>
      TorRoute.enabled
          ? 'DIRECT'
          : super.findProxyFromEnvironment(url, environment);
}

class _Reader {
  _Reader(this._socket) {
    _sub = _socket.listen(_onData, onError: _onError, onDone: _onDone);
  }

  final Socket _socket;
  late final StreamSubscription<Uint8List> _sub;
  final List<int> _held = [];
  Completer<void>? _more;
  Object? _error;
  bool _ended = false;
  StreamController<Uint8List>? _out;

  void _onData(Uint8List d) {
    final out = _out;
    if (out != null) {
      out.add(d);
      return;
    }
    _held.addAll(d);
    _signal();
  }

  void _onError(Object e, StackTrace st) {
    final out = _out;
    if (out != null) {
      out.addError(e, st);
      return;
    }
    _error = e;
    _signal();
  }

  void _onDone() {
    _ended = true;
    _out?.close();
    _signal();
  }

  void _signal() {
    final m = _more;
    _more = null;
    if (m != null && !m.isCompleted) m.complete();
  }

  Future<List<int>> take(int n) async {
    while (_held.length < n) {
      if (_error != null || _ended) {
        throw const SocketException('Tor closed the connection');
      }
      await (_more ??= Completer<void>()).future;
    }
    final out = _held.sublist(0, n);
    _held.removeRange(0, n);
    return out;
  }

  void pause() => _sub.pause();

  Socket release() {
    final out = StreamController<Uint8List>(
      onPause: _sub.pause,
      onResume: _sub.resume,
      onCancel: _sub.cancel,
    );
    _out = out;
    if (_held.isNotEmpty) out.add(Uint8List.fromList(_held));
    _held.clear();
    if (_ended) out.close();
    return _TunnelSocket(_socket, out.stream);
  }
}

class _TunnelSocket extends StreamView<Uint8List> implements Socket {
  _TunnelSocket(this._inner, super.stream);

  final Socket _inner;

  @override
  Encoding get encoding => _inner.encoding;
  @override
  set encoding(Encoding value) => _inner.encoding = value;
  @override
  void add(List<int> data) => _inner.add(data);
  @override
  void addError(Object error, [StackTrace? stackTrace]) =>
      _inner.addError(error, stackTrace);
  @override
  Future<dynamic> addStream(Stream<List<int>> stream) =>
      _inner.addStream(stream);
  @override
  InternetAddress get address => _inner.address;
  @override
  Future<dynamic> close() => _inner.close();
  @override
  void destroy() => _inner.destroy();
  @override
  Future<dynamic> get done => _inner.done;
  @override
  Future<dynamic> flush() => _inner.flush();
  @override
  Uint8List getRawOption(RawSocketOption option) => _inner.getRawOption(option);
  @override
  int get port => _inner.port;
  @override
  InternetAddress get remoteAddress => _inner.remoteAddress;
  @override
  int get remotePort => _inner.remotePort;
  @override
  bool setOption(SocketOption option, bool enabled) =>
      _inner.setOption(option, enabled);
  @override
  void setRawOption(RawSocketOption option) => _inner.setRawOption(option);
  @override
  void write(Object? object) => _inner.write(object);
  @override
  void writeAll(Iterable<dynamic> objects, [String separator = '']) =>
      _inner.writeAll(objects, separator);
  @override
  void writeCharCode(int charCode) => _inner.writeCharCode(charCode);
  @override
  void writeln([Object? object = '']) => _inner.writeln(object);
}
