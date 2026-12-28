import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_webrtc/flutter_webrtc.dart';

import 'mesh_transport.dart';
import 'multi_transport.dart';

class LinkCandidate {
  const LinkCandidate(this.kind, this.bytes, this.port);
  final int kind;
  final Uint8List bytes;
  final int port;

  String get address {
    if (kind == 4) return bytes.join('.');
    if (kind == 7) {
      final h = [for (final b in bytes) b.toRadixString(16).padLeft(2, '0')]
          .join();
      return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}'
          '-${h.substring(16, 20)}-${h.substring(20)}.local';
    }
    return [
      for (var i = 0; i < 16; i += 2)
        ((bytes[i] << 8) | bytes[i + 1]).toRadixString(16)
    ].join(':');
  }
}

class LinkSignal {
  const LinkSignal(
      this.isOffer, this.ufrag, this.pwd, this.fingerprint, this.candidates);

  static const String prefix = 'NYMLINK1:';
  static const int maxCandidates = 6;

  static bool isLocalIp(List<int> b) => b.length == 16
      ? (b[0] & 0xFE) == 0xFC || (b[0] == 0xFE && (b[1] & 0xC0) == 0x80)
      : b[0] == 10 ||
          (b[0] == 172 && (b[1] & 0xF0) == 16) ||
          (b[0] == 192 && b[1] == 168) ||
          (b[0] == 169 && b[1] == 254) ||
          (b[0] == 100 && (b[1] & 0xC0) == 64);

  final bool isOffer;
  final String ufrag;
  final String pwd;
  final Uint8List fingerprint;
  final List<LinkCandidate> candidates;

  static LinkSignal? fromSdp(bool isOffer, String sdp) {
    String? pick(String re) =>
        RegExp(re, multiLine: true, caseSensitive: false)
            .firstMatch(sdp)?[1]
            ?.trim();
    final ufrag = pick(r'^a=ice-ufrag:(.+)$');
    final pwd = pick(r'^a=ice-pwd:(.+)$');
    final print = pick(r'^a=fingerprint:sha-256 (.+)$');
    if (ufrag == null || pwd == null || print == null) return null;
    final fp = [for (final h in print.split(':')) int.tryParse(h, radix: 16)];
    if (fp.length != 32 || fp.contains(null)) return null;
    final cands = _candidates(sdp);
    if (cands.isEmpty) return null;
    return LinkSignal(isOffer, ufrag, pwd,
        Uint8List.fromList(fp.cast<int>()), cands);
  }

  static List<LinkCandidate> _candidates(String sdp) {
    final out = <LinkCandidate>[];
    final seen = <String>{};
    final re = RegExp(r'^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host',
        caseSensitive: false);
    for (final line in const LineSplitter().convert(sdp)) {
      final m = re.firstMatch(line);
      if (m == null || !seen.add('${m[1]}${m[2]}')) continue;
      final host = m[1]!;
      final port = int.parse(m[2]!);
      if (RegExp(r'^[0-9a-f-]{36}\.local$', caseSensitive: false)
          .hasMatch(host)) {
        final h = host.substring(0, 36).replaceAll('-', '');
        if (h.length != 32) continue;
        out.add(LinkCandidate(
            7,
            Uint8List.fromList([
              for (var i = 0; i < 32; i += 2)
                int.parse(h.substring(i, i + 2), radix: 16)
            ]),
            port));
        continue;
      }
      final ip = InternetAddress.tryParse(host);
      if (ip == null || ip.isLoopback) continue;
      final raw = ip.rawAddress;
      if (!isLocalIp(raw)) continue;
      if (raw.length == 16 && raw[0] == 0xFE && (raw[1] & 0xC0) == 0x80) {
        continue;
      }
      out.add(LinkCandidate(raw.length == 4 ? 4 : 6, raw, port));
    }
    const rank = {4: 0, 7: 1, 6: 2};
    final sorted = [
      for (final r in const [0, 1, 2])
        for (final c in out)
          if (rank[c.kind] == r) c
    ];
    return sorted.take(maxCandidates).toList();
  }

  String encode() {
    final u = utf8.encode(ufrag), p = utf8.encode(pwd);
    return prefix +
        base64Url.encode([
          1, isOffer ? 0 : 1, u.length, ...u, p.length, ...p, //
          ...fingerprint, candidates.length,
          for (final c in candidates) ...[
            c.kind, ...c.bytes, c.port >> 8, c.port & 0xFF, //
          ],
        ]).replaceAll('=', '');
  }

  static LinkSignal? decode(String text) {
    final s = text.trim();
    if (!s.startsWith(prefix)) return null;
    try {
      final d =
          base64Url.decode(base64Url.normalize(s.substring(prefix.length)));
      if (d.length < 40 || d[0] != 1 || d[1] > 1) return null;
      var o = 2;
      Uint8List take(int n) {
        if (o + n > d.length) throw const FormatException('short');
        final v = Uint8List.fromList(d.sublist(o, o + n));
        o += n;
        return v;
      }

      final ufrag = utf8.decode(take(take(1)[0]));
      final pwd = utf8.decode(take(take(1)[0]));
      if (!RegExp(r'^[A-Za-z0-9+/]{4,}$').hasMatch(ufrag) ||
          !RegExp(r'^[A-Za-z0-9+/]{22,}$').hasMatch(pwd)) {
        return null;
      }
      final fp = take(32);
      final n = take(1)[0];
      if (n == 0 || n > maxCandidates) return null;
      final cands = <LinkCandidate>[];
      for (var i = 0; i < n; i++) {
        final k = take(1)[0];
        if (k != 4 && k != 6 && k != 7) return null;
        final bytes = take(k == 4 ? 4 : 16);
        final port = take(2);
        if (k != 7 && !isLocalIp(bytes)) continue;
        cands.add(LinkCandidate(k, bytes, (port[0] << 8) | port[1]));
      }
      if (o != d.length || cands.isEmpty) return null;
      return LinkSignal(d[1] == 0, ufrag, pwd, fp, cands);
    } catch (_) {
      return null;
    }
  }

  String toSdp() => [
        'v=0',
        'o=- 4611731' '400430051336 2 IN IP4 127.0.0.1',
        's=-',
        't=0 0',
        'a=group:BUNDLE 0',
        'a=msid-semantic: WMS',
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
        'c=IN IP4 0.0.0.0',
        for (var i = 0; i < candidates.length; i++)
          'a=candidate:${i + 1} 1 udp ${2113937151 - i * 256} '
              '${candidates[i].address} ${candidates[i].port} typ host generation 0',
        'a=ice-ufrag:$ufrag',
        'a=ice-pwd:$pwd',
        'a=fingerprint:sha-256 ${[
          for (final b in fingerprint)
            b.toRadixString(16).padLeft(2, '0').toUpperCase()
        ].join(':')}',
        'a=setup:${isOffer ? 'actpass' : 'active'}',
        'a=mid:0',
        'a=sctp-port:5000',
        'a=max-message-size:262144',
        '',
      ].join('\r\n');
}

class _RtcLink {
  _RtcLink(this.id, this.pc);
  final String id;
  final RTCPeerConnection pc;
  final Completer<void> gathered = Completer<void>();
  RTCDataChannel? dc;
  bool open = false;
  Timer? timer;
}

typedef PeerConnectionFactory = Future<RTCPeerConnection> Function(
    Map<String, dynamic> config);

class RtcLinks implements MeshLinkPart {
  RtcLinks({this.log, PeerConnectionFactory? create})
      : _create = create ?? ((c) => createPeerConnection(c));

  static const Duration _gather = Duration(milliseconds: 2500);
  static const Duration _open = Duration(seconds: 45);
  static const int _bufferLimit = 4 * 1024 * 1024;
  static const int maxMessage = 256 * 1024;

  final void Function(String line)? log;
  final PeerConnectionFactory _create;

  final _inbound = StreamController<MeshInboundFrame>.broadcast();
  final _events = StreamController<MeshLinkEvent>.broadcast();
  final Map<String, _RtcLink> _links = {};
  _RtcLink? _draft;
  int _seq = 0;

  @override
  Stream<MeshInboundFrame> get inbound => _inbound.stream;

  @override
  Stream<MeshLinkEvent> get links => _events.stream;

  @override
  Iterable<String> get linkIds =>
      [for (final l in _links.values) if (l.open) l.id];

  bool isOpen(String id) => _links[id]?.open ?? false;
  bool isPending(String id) => _links.containsKey(id);

  @override
  Future<void> start() async {}

  Future<_RtcLink> _make() async {
    final pc = await _create(
        {'iceServers': <Object>[], 'sdpSemantics': 'unified-plan'});
    final link = _RtcLink('wifi-${++_seq}', pc);
    pc.onIceGatheringState = (s) {
      if (s == RTCIceGatheringState.RTCIceGatheringStateComplete &&
          !link.gathered.isCompleted) {
        link.gathered.complete();
      }
    };
    pc.onConnectionState = (s) {
      if (s == RTCPeerConnectionState.RTCPeerConnectionStateFailed ||
          s == RTCPeerConnectionState.RTCPeerConnectionStateClosed) {
        _drop(link);
      }
    };
    return link;
  }

  void _wire(_RtcLink link, RTCDataChannel dc) {
    link.dc = dc;
    void up() {
      if (link.open || !_links.containsKey(link.id)) return;
      link.open = true;
      link.timer?.cancel();
      log?.call('wifi: link up');
      _events.add(MeshLinkEvent(link.id, MeshLinkChange.connected, rssi: -40));
    }

    dc.onDataChannelState = (s) {
      if (s == RTCDataChannelState.RTCDataChannelOpen) up();
      if (s == RTCDataChannelState.RTCDataChannelClosed) _drop(link);
    };
    dc.onMessage = (m) {
      if (!m.isBinary || m.binary.length > maxMessage) return;
      _inbound.add(MeshInboundFrame(
          data: Uint8List.fromList(m.binary), linkId: link.id, rssi: -40));
    };
    if (dc.state == RTCDataChannelState.RTCDataChannelOpen) up();
  }

  void _hold(_RtcLink link) {
    _links[link.id] = link;
    link.timer = Timer(_open, () => link.open ? null : _drop(link));
    final dc = link.dc;
    if (dc != null) _wire(link, dc);
  }

  void _drop(_RtcLink link) {
    final held = _links.remove(link.id) != null;
    if (!held && !identical(_draft, link)) return;
    if (identical(_draft, link)) _draft = null;
    link.timer?.cancel();
    final was = link.open;
    link.open = false;
    unawaited(link.pc.close().catchError((_) {}));
    if (was) log?.call('wifi: link down');
    if (!_events.isClosed) {
      _events.add(MeshLinkEvent(link.id, MeshLinkChange.disconnected));
    }
  }

  Future<String?> _codeFor(_RtcLink link, bool isOffer) async {
    await link.gathered.future.timeout(_gather, onTimeout: () {});
    final d = await link.pc.getLocalDescription();
    return LinkSignal.fromSdp(isOffer, d?.sdp ?? '')?.encode();
  }

  Future<String?> createOffer() async {
    cancelDraft();
    final link = await _make();
    _draft = link;
    _wire(link,
        await link.pc.createDataChannel('nym-mesh', RTCDataChannelInit()..ordered = true));
    await link.pc.setLocalDescription(await link.pc.createOffer({}));
    return _codeFor(link, true);
  }

  Future<({String code, String linkId})?> acceptOffer(String text) async {
    final s = LinkSignal.decode(text);
    if (s == null || !s.isOffer) return null;
    final link = await _make();
    link.pc.onDataChannel = (dc) => _wire(link, dc);
    await link.pc
        .setRemoteDescription(RTCSessionDescription(s.toSdp(), 'offer'));
    _hold(link);
    await link.pc.setLocalDescription(await link.pc.createAnswer({}));
    final code = await _codeFor(link, false);
    if (code == null) {
      _drop(link);
      return null;
    }
    return (code: code, linkId: link.id);
  }

  Future<String?> acceptAnswer(String text) async {
    final s = LinkSignal.decode(text);
    final link = _draft;
    if (s == null || s.isOffer || link == null) return null;
    _draft = null;
    _hold(link);
    await link.pc
        .setRemoteDescription(RTCSessionDescription(s.toSdp(), 'answer'));
    return link.id;
  }

  void cancelDraft() {
    final d = _draft;
    if (d != null) _drop(d);
  }

  @override
  Future<void> sendTo(String linkId, Uint8List frame) async {
    final l = _links[linkId];
    final dc = l?.dc;
    if (l == null || !l.open || dc == null) return;
    if ((dc.bufferedAmount ?? 0) > _bufferLimit) return;
    try {
      await dc.send(RTCDataChannelMessage.fromBinary(frame));
    } catch (_) {}
  }

  @override
  Future<void> broadcastExcept(Uint8List frame, String exceptLinkId) =>
      Future.wait([
        for (final id in linkIds)
          if (id != exceptLinkId) sendTo(id, frame)
      ]);

  @override
  Future<void> stop() async {
    cancelDraft();
    for (final l in _links.values.toList()) {
      _drop(l);
    }
  }
}
