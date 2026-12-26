import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import '../../services/mesh/protocol/mesh_call_payload.dart';

const int kTunnelMaxVoiceBytes = 400;
const int kTunnelBytesPerSec = 7500;
const int kTunnelBurst = 1500;
const int kTunnelPacketCost = 110;
const int kTunnelHold = 12;
const int kTunnelRelockMs = 3000;
const int kTunnelCarryMs = 2500;

class MeshVoiceTunnel {
  MeshVoiceTunnel._(this._socket, this._addresses, this._send, this._now) {
    _sub = _socket.listen((event) {
      if (event != RawSocketEvent.read) return;
      Datagram? d;
      while ((d = _socket.receive()) != null) {
        _fromLocal(d!);
      }
    }, onError: (_) {});
  }

  static Future<MeshVoiceTunnel?> open(bool Function(Uint8List datagram) send,
      {int Function()? now}) async {
    try {
      final socket =
          await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      return MeshVoiceTunnel._(socket, await _ownAddresses(), send,
          now ?? () => DateTime.now().millisecondsSinceEpoch);
    } catch (_) {
      return null;
    }
  }

  static Future<List<String>> _ownAddresses() async {
    try {
      final list = await NetworkInterface.list(type: InternetAddressType.IPv4);
      return [
        for (final n in list)
          for (final a in n.addresses)
            if (!a.isLoopback) a.address,
      ];
    } catch (_) {
      return const [];
    }
  }

  final RawDatagramSocket _socket;
  List<String> _addresses;
  int _addressesAt = 0;
  final bool Function(Uint8List datagram) _send;
  final int Function() _now;
  StreamSubscription<RawSocketEvent>? _sub;
  InternetAddress? _srcAddress;
  int _srcPort = 0;
  int _srcAt = 0;
  final List<Uint8List> _held = [];
  int _outAt = 0;
  int _inAt = 0;
  double _tokens = kTunnelBurst.toDouble();
  int _tokensAt = 0;
  bool _closed = false;

  int get port => _socket.port;

  List<String> get candidates => [
        for (final (i, a) in ['127.0.0.1', ..._addresses.take(3)].indexed)
          'candidate:${i + 1} 1 udp ${8 - i} $a $port typ relay raddr 0.0.0.0 rport 0',
      ];

  bool _own(InternetAddress a) {
    if (a.isLoopback || _addresses.contains(a.address)) return true;
    final now = _now();
    if (now - _addressesAt > 2000) {
      _addressesAt = now;
      unawaited(_ownAddresses().then((list) => _addresses = list));
    }
    return false;
  }

  bool get carrying {
    final now = _now();
    return now - _outAt < kTunnelCarryMs || now - _inAt < kTunnelCarryMs;
  }

  void _fromLocal(Datagram d) {
    if (!_own(d.address)) return;
    final now = _now();
    final same =
        _srcAddress?.address == d.address.address && _srcPort == d.port;
    if (!same) {
      if (_srcAddress != null && now - _srcAt < kTunnelRelockMs) return;
      _srcAddress = d.address;
      _srcPort = d.port;
    }
    _srcAt = now;
    if (_held.isNotEmpty) {
      final held = List.of(_held);
      _held.clear();
      for (final h in held) {
        _toLocal(h);
      }
    }
    final data = d.data;
    if (isRtpMedia(data)) {
      _outAt = now;
      if (data.length > kTunnelMaxVoiceBytes) return;
      if (!_spend(data.length + kTunnelPacketCost, now)) return;
    }
    _send(data);
  }

  bool _spend(int bytes, int now) {
    if (_tokensAt != 0) {
      _tokens += (now - _tokensAt) * kTunnelBytesPerSec / 1000;
      if (_tokens > kTunnelBurst) _tokens = kTunnelBurst.toDouble();
    }
    _tokensAt = now;
    if (_tokens < bytes) return false;
    _tokens -= bytes;
    return true;
  }

  void fromMesh(Uint8List datagram) {
    if (_closed) return;
    if (isRtpMedia(datagram)) _inAt = _now();
    if (_srcAddress == null) {
      _held.add(datagram);
      if (_held.length > kTunnelHold) _held.removeAt(0);
      return;
    }
    _toLocal(datagram);
  }

  void _toLocal(Uint8List datagram) {
    final to = _srcAddress;
    if (to == null || _closed) return;
    try {
      _socket.send(datagram, to, _srcPort);
    } catch (_) {}
  }

  void close() {
    if (_closed) return;
    _closed = true;
    unawaited(_sub?.cancel());
    _socket.close();
  }
}
