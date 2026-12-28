import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show visibleForTesting;

import 'mesh_transport.dart';
import 'multi_transport.dart';

class LanAddress {
  const LanAddress(this.ip, this.port);

  final Uint8List ip;
  final int port;

  String get host => ip.join('.');

  Uint8List encode() =>
      Uint8List.fromList([...ip, (port >> 8) & 0xFF, port & 0xFF]);

  static LanAddress? decode(Uint8List b) {
    if (b.length != 6) return null;
    final port = (b[4] << 8) | b[5];
    final ip = Uint8List.fromList(b.sublist(0, 4));
    return port < 1024 || !isPrivate(ip) ? null : LanAddress(ip, port);
  }

  @visibleForTesting
  static bool loopbackForTest = false;

  static bool isPrivate(List<int> ip) =>
      ip.length == 4 &&
      (ip[0] == 10 ||
          (loopbackForTest && ip[0] == 127) ||
          (ip[0] == 172 && ip[1] >= 16 && ip[1] < 32) ||
          (ip[0] == 192 && ip[1] == 168) ||
          (ip[0] == 169 && ip[1] == 254));

  static bool sameNetwork(List<int> a, List<int> b) =>
      a[0] == b[0] && a[1] == b[1] && a[2] == b[2];
}

class FrameReader {
  FrameReader(this._onFrame);

  static const int maxFrame = 2 * 1024 * 1024;

  final void Function(Uint8List frame) _onFrame;
  final BytesBuilder _buf = BytesBuilder(copy: false);
  int _need = 4;
  bool _head = true;

  bool add(Uint8List data) {
    _buf.add(data);
    while (_buf.length >= _need) {
      final all = _buf.takeBytes();
      final chunk = Uint8List.sublistView(all, 0, _need);
      if (all.length > _need) _buf.add(Uint8List.sublistView(all, _need));
      if (_head) {
        final len = ByteData.sublistView(chunk).getUint32(0);
        if (len == 0 || len > maxFrame) return false;
        _need = len;
      } else {
        _onFrame(Uint8List.fromList(chunk));
        _need = 4;
      }
      _head = !_head;
    }
    return true;
  }

  static Uint8List wrap(Uint8List frame) {
    final out = Uint8List(frame.length + 4);
    ByteData.view(out.buffer).setUint32(0, frame.length);
    out.setRange(4, out.length, frame);
    return out;
  }
}

class _LanLink {
  _LanLink(this.id, this.socket, this.peerID, this.host);
  final String id;
  final Socket socket;
  final String? peerID;
  final String host;
  bool open = false;
  int unsent = 0;
  Timer? hello;
}

class LanLinks implements MeshLinkPart {
  LanLinks(this.peerIDHex, {this.log, this.localAddresses, this.beaconPort = 47531});

  static final Uint8List _magic = Uint8List.fromList('NYMLAN1'.codeUnits);
  static const int maxLinks = 12;
  static const int maxPerHost = 3;
  static const int _maxUnsent = 4 * 1024 * 1024;
  static const Duration _beaconEvery = Duration(seconds: 15);
  static const Duration _retryAfter = Duration(seconds: 30);
  static final RegExp _skip =
      RegExp(r'^(rmnet|pdp_ip|ccmni|tun|utun|ppp|ipsec|lo|dummy|awdl|llw)');

  final String peerIDHex;
  final void Function(String line)? log;
  final Future<List<Uint8List>> Function()? localAddresses;
  final int beaconPort;

  final _inbound = StreamController<MeshInboundFrame>.broadcast();
  final _events = StreamController<MeshLinkEvent>.broadcast();
  final Map<String, _LanLink> _links = {};
  final Map<String, DateTime> _tried = {};

  ServerSocket? _server;
  RawDatagramSocket? _udp;
  Timer? _tick;
  List<Uint8List> _mine = const [];
  int _seq = 0;
  bool _running = false;

  int get port => _server?.port ?? 0;

  Uint8List? get address => _mine.isEmpty || _server == null
      ? null
      : LanAddress(_mine.first, port).encode();

  @override
  Stream<MeshInboundFrame> get inbound => _inbound.stream;

  @override
  Stream<MeshLinkEvent> get links => _events.stream;

  @override
  Iterable<String> get linkIds =>
      [for (final l in _links.values) if (l.open) l.id];

  @override
  Future<void> start() async {
    if (_running) return;
    _running = true;
    _server = await ServerSocket.bind(InternetAddress.anyIPv4, 0);
    _server!.listen((s) => _wire(s, null), onError: (_) {});
    await _refreshAddresses();
    try {
      _udp = await RawDatagramSocket.bind(
          InternetAddress.anyIPv4, beaconPort,
          reuseAddress: true);
      _udp!.broadcastEnabled = true;
      _udp!.listen(_onDatagram, onError: (_) {});
    } catch (e) {
      log?.call('lan: no beacon socket: $e');
    }
    _tick = Timer.periodic(_beaconEvery, (_) => unawaited(_beat()));
    unawaited(_beat());
  }

  Future<void> _beat() async {
    await _refreshAddresses();
    if (!_running) return;
    for (final ip in _mine) {
      _sendBeacon(
          InternetAddress('${ip[0]}.${ip[1]}.${ip[2]}.255'), beaconPort, true);
    }
  }

  Future<void> _refreshAddresses() async {
    final custom = localAddresses;
    try {
      if (custom != null) {
        _mine = await custom();
        return;
      }
      final list = await NetworkInterface.list(
          type: InternetAddressType.IPv4, includeLinkLocal: true);
      _mine = [
        for (final i in list)
          if (!_skip.hasMatch(i.name.toLowerCase()))
            for (final a in i.addresses)
              if (LanAddress.isPrivate(a.rawAddress)) a.rawAddress,
      ];
    } catch (_) {
      _mine = const [];
    }
  }

  void _sendBeacon(InternetAddress to, int port, bool ask) {
    try {
      _udp?.send([
        ..._magic, ask ? 1 : 0, this.port >> 8, this.port & 0xFF, //
        for (var i = 0; i < 16; i += 2)
          int.parse(peerIDHex.substring(i, i + 2), radix: 16),
      ], to, port);
    } catch (_) {}
  }

  void _onDatagram(RawSocketEvent event) {
    if (event != RawSocketEvent.read) return;
    final d = _udp?.receive();
    if (d == null || d.data.length != 18) return;
    for (var i = 0; i < 7; i++) {
      if (d.data[i] != _magic[i]) return;
    }
    final peer = [
      for (final b in d.data.sublist(10, 18)) b.toRadixString(16).padLeft(2, '0')
    ].join();
    if (peer == peerIDHex) return;
    if (d.data[7] == 1) _sendBeacon(d.address, d.port, false);
    offer(
        Uint8List.fromList(
            [...d.address.rawAddress.take(4), d.data[8], d.data[9]]),
        peer);
  }

  void offer(Uint8List raw, String peerID) {
    if (!_running || peerID.compareTo(peerIDHex) <= 0) return;
    final at = LanAddress.decode(raw);
    if (at == null || !_mine.any((m) => LanAddress.sameNetwork(m, at.ip))) {
      return;
    }
    if (_links.length >= maxLinks ||
        _links.values.any((l) => l.peerID == peerID)) {
      return;
    }
    final now = DateTime.now();
    final last = _tried[peerID];
    if (last != null && now.difference(last) < _retryAfter) return;
    _tried[peerID] = now;
    if (_tried.length > 200) _tried.remove(_tried.keys.first);
    unawaited(_connect(at, peerID));
  }

  Future<void> _connect(LanAddress at, String peerID) async {
    try {
      final s = await Socket.connect(at.host, at.port,
          timeout: const Duration(seconds: 5));
      if (!_running) {
        s.destroy();
        return;
      }
      _wire(s, peerID);
    } catch (_) {
      log?.call('lan: peer did not answer');
    }
  }

  bool _full(Socket socket) {
    final host = _hostOf(socket);
    return host.isNotEmpty &&
        _links.values.where((l) => l.host == host).length >= maxPerHost;
  }

  static String _hostOf(Socket socket) {
    try {
      return socket.remoteAddress.address;
    } catch (_) {
      return '';
    }
  }

  void _wire(Socket socket, String? peerID) {
    if (!_running || _links.length >= maxLinks || _full(socket)) {
      socket.destroy();
      return;
    }
    final link = _LanLink('lan-${++_seq}', socket, peerID, _hostOf(socket));
    _links[link.id] = link;
    try {
      socket.setOption(SocketOption.tcpNoDelay, true);
      socket.add(_magic);
    } catch (_) {}
    link.hello =
        Timer(const Duration(seconds: 6), () => link.open ? null : _drop(link));
    final hello = BytesBuilder();
    final reader = FrameReader((f) => _inbound
        .add(MeshInboundFrame(data: f, linkId: link.id, rssi: -40)));
    socket.listen((data) {
      if (!link.open) {
        hello.add(data);
        if (hello.length < 7) return;
        final all = hello.takeBytes();
        for (var i = 0; i < 7; i++) {
          if (all[i] != _magic[i]) return _drop(link);
        }
        link.open = true;
        link.hello?.cancel();
        log?.call('lan: link up');
        _events.add(MeshLinkEvent(link.id, MeshLinkChange.connected, rssi: -40));
        data = Uint8List.sublistView(all, 7);
      }
      if (data.isNotEmpty && !reader.add(data)) _drop(link);
    }, onError: (_) => _drop(link), onDone: () => _drop(link));
    socket.done.then((_) {}, onError: (_) => _drop(link));
  }

  void _drop(_LanLink link) {
    if (_links.remove(link.id) == null) return;
    link.hello?.cancel();
    final was = link.open;
    link.open = false;
    try {
      link.socket.destroy();
    } catch (_) {}
    if (was && !_events.isClosed) {
      log?.call('lan: link down');
      _events.add(MeshLinkEvent(link.id, MeshLinkChange.disconnected));
    }
  }

  @override
  Future<void> sendTo(String linkId, Uint8List frame) async {
    final l = _links[linkId];
    if (l == null || !l.open) return;
    if (l.unsent > _maxUnsent) return;
    try {
      l.socket.add(FrameReader.wrap(frame));
      l.unsent += frame.length + 4;
      if (l.unsent > 256 * 1024) {
        await l.socket.flush();
        l.unsent = 0;
      }
    } catch (_) {
      _drop(l);
    }
  }

  @override
  Future<void> broadcastExcept(Uint8List frame, String exceptLinkId) =>
      Future.wait([
        for (final id in linkIds)
          if (id != exceptLinkId) sendTo(id, frame)
      ]);

  @override
  Future<void> stop() async {
    _running = false;
    _tick?.cancel();
    _tick = null;
    _udp?.close();
    _udp = null;
    for (final l in _links.values.toList()) {
      _drop(l);
    }
    _tried.clear();
    await _server?.close();
    _server = null;
  }
}
