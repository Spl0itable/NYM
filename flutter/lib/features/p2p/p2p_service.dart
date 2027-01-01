import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../i18n/i18n.dart';
import '../../services/tor/tor_route.dart';
import '../calls/call_ip_notice.dart';
import '../../core/utils/peer_connection_release.dart';
import '../share/share_origin.dart';
import 'p2p_models.dart';

/// Relay transport for kind-25051/25052 events, gift-wrapped or plain; implemented by NostrController.
abstract class P2PTransport {
  String get selfPubkey;

  /// Publishes a plain event signed with the local identity.
  Future<void> publishP2P({
    required int kind,
    required List<List<String>> tags,
    required String content,
  });

  bool get canSeal;

  Future<void> publishSealedP2P({
    required int kind,
    required List<String> to,
    required String content,
    required int ttlSec,
  });

  /// Subscribes to kind-25051/25052 events addressed to us; the returned callback unsubscribes.
  void Function() subscribeP2P(
    void Function(String senderPubkey, int kind, String content,
            {bool sealed})
        onEvent,
  );
}

/// One side of a peer connection keyed by `peerPubkey-transferId`.
class _P2PConnection {
  _P2PConnection(this.pc);
  final RTCPeerConnection pc;
  RTCDataChannel? channel;
  bool haveRemote = false;
  final List<RTCIceCandidate> pending = [];

  /// 30s establish timeout; a transfer stuck connecting is errored and cleaned up.
  Timer? connectTimeout;

  /// 5s grace after `disconnected` before declaring the connection lost.
  Timer? disconnectGrace;
}

/// Direct WebRTC data-channel file sharing; the PWA's optional WebTorrent route is intentionally not ported.
class P2PService extends ChangeNotifier {
  P2PService(this._transport);

  @visibleForTesting
  static Future<RTCPeerConnection> Function(Map<String, dynamic> config)?
      peerConnectionFactory;

  final P2PTransport _transport;
  void Function()? _unsub;

  /// Files we are seeding, by offerId.
  final Map<String, Uint8List> _pendingFiles = {};

  /// Known offers (ours and peers'), by offerId.
  final Map<String, FileOffer> _offers = {};

  final Map<String, P2PTransfer> _transfers = {};

  final Map<String, _P2PConnection> _connections = {};

  final Map<String, List<Uint8List>> _received = {};

  final Map<String, List<String> Function()> _audiences = {};

  final Map<String, List<Map<String, dynamic>>> _iceOut = {};

  final Map<String, List<RTCIceCandidate>> _iceEarly = {};

  /// Offers the seeder has stopped serving.
  final Set<String> _unseeded = {};

  void Function(String message)? onSystemMessage;

  bool Function(String pubkey)? peerHidden;

  /// Completed-download sink; unset saves to disk and opens the share sheet so the file always lands somewhere.
  void Function(String filename, Uint8List bytes)? onDownloadReady;

  List<P2PTransfer> get transfers => _transfers.values.toList(growable: false);
  Map<String, FileOffer> get seeding => {
        for (final id in _pendingFiles.keys)
          if (_offers[id] != null) id: _offers[id]!,
      };
  bool isUnseeded(String offerId) => _unseeded.contains(offerId);
  FileOffer? offer(String offerId) => _offers[offerId];

  /// Begins listening for inbound signaling and status; idempotent.
  void start() {
    _unsub ??= _transport.subscribeP2P(_onSignalEvent);
  }

  @override
  void dispose() {
    _unsub?.call();
    for (final c in _connections.values) {
      c.connectTimeout?.cancel();
      c.disconnectGrace?.cancel();
      try {
        c.channel?.close();
      } catch (_) {}
      unawaited(releasePeerConnection(c.pc));
    }
    _connections.clear();
    super.dispose();
  }

  /// Hashes and registers a [FileOffer] for seeding; the caller announces it with an `['offer', JSON]` tag.
  FileOffer shareFile({
    required Uint8List bytes,
    required String name,
    required String type,
    List<String> Function()? audience,
  }) {
    final offer = FileOffer.fromBytes(
      bytes: bytes,
      name: name,
      type: type,
      seederPubkey: _transport.selfPubkey,
      sealed: _transport.canSeal,
    );
    if (audience != null) _audiences[offer.offerId] = audience;
    _pendingFiles[offer.offerId] = bytes;
    _offers[offer.offerId] = offer;
    notifyListeners();
    return offer;
  }

  /// Registers a peer's offer and starts signaling so the offer card is live on render.
  void registerOffer(FileOffer offer) {
    _offers[offer.offerId] = offer;
    start();
    notifyListeners();
  }

  /// Creates the transfer state and the initiating WebRTC connection.
  Future<void> requestFile(String offerId) async {
    // A pure receiver may never have shared a file, so start signaling or the seeder's answer never arrives.
    start();
    final offer = _offers[offerId];
    if (offer == null) {
      _system('File offer not found');
      return;
    }
    if (offer.seederPubkey == _transport.selfPubkey) {
      _system('Cannot download your own file');
      return;
    }
    if (peerHidden?.call(offer.seederPubkey) == true) return;
    if (TorRoute.enabled) {
      _system(tr(kTorNoTransfers));
      return;
    }
    if (_unseeded.contains(offerId)) {
      _system('This file is no longer being seeded by the owner');
      return;
    }
    if (offer.sealed && !_transport.canSeal) {
      _system(tr(
          "Your signer isn't available, so the download can't be set up privately. Unlock or reconnect it and try again."));
      return;
    }
    final transferId =
        '$offerId-${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}';
    _transfers[transferId] = P2PTransfer(
      transferId: transferId,
      offerId: offerId,
      offer: offer,
      startTime: DateTime.now().millisecondsSinceEpoch,
      sealed: offer.sealed,
    );
    _received[transferId] = [];
    notifyListeners();
    await _createConnection(offer.seederPubkey, transferId, true);
  }

  Future<void> stopSeeding(String offerId,
      {String? geohash, String? channelName}) async {
    final offer = _offers[offerId];
    _pendingFiles.remove(offerId);
    _unseeded.add(offerId);
    // Cancel active transfers for this offer.
    for (final id in _transfers.keys
        .where((id) => _transfers[id]!.offerId == offerId)
        .toList()) {
      cancelTransfer(id, silent: true);
    }
    final audience = _audiences.remove(offerId);
    if (audience != null) {
      final to = audience()
          .where((pk) => pk.isNotEmpty && pk != _transport.selfPubkey)
          .toList();
      if (to.isNotEmpty && _transport.canSeal) {
        unawaited(_transport
            .publishSealedP2P(
              kind: P2PConstants.fileStatusKind,
              to: to,
              content: jsonEncode({'offerId': offerId, 'status': 'unseeded'}),
              ttlSec: P2PConstants.statusTtlSec,
            )
            .catchError(
                (Object e) => debugPrint('P2P unseeded send failed: $e')));
      }
    } else if (offer != null) {
      final payload = buildUnseededPayload(
          offer: offer, geohash: geohash, channelName: channelName);
      try {
        await _transport.publishP2P(
          kind: P2PConstants.fileStatusKind,
          tags: payload.tags,
          content: payload.content,
        );
      } catch (e) {
        debugPrint('P2P unseeded broadcast failed: $e');
      }
    }
    _system('Stopped seeding file${offer != null ? ': ${offer.name}' : ''}');
    notifyListeners();
  }

  String _peerOf(String transferId) {
    for (final id in _connections.keys) {
      if (id.endsWith('-$transferId')) {
        return id.substring(0, id.length - transferId.length - 1);
      }
    }
    final t = _transfers[transferId];
    if (t != null && !t.isOutgoing) return t.offer.seederPubkey;
    return '';
  }

  bool _transferPeerHidden(String transferId) {
    final peer = _peerOf(transferId);
    return peer.isNotEmpty &&
        peer != _transport.selfPubkey &&
        peerHidden?.call(peer) == true;
  }

  void _dropTransfer(String transferId) {
    _transfers.remove(transferId);
    _received.remove(transferId);
    for (final id in _connections.keys
        .where((id) => id.endsWith('-$transferId'))
        .toList()) {
      _cleanupConnection(id);
    }
  }

  void refreshForFilters() {
    final drop = <String>{};
    for (final id in _connections.keys) {
      if (id.length > 65 && id[64] == '-') {
        final peer = id.substring(0, 64);
        if (peer != _transport.selfPubkey && peerHidden?.call(peer) == true) {
          drop.add(id.substring(65));
        }
      }
    }
    for (final e in _transfers.entries) {
      if (_transferPeerHidden(e.key)) drop.add(e.key);
    }
    if (drop.isEmpty) return;
    for (final id in drop) {
      _dropTransfer(id);
    }
    notifyListeners();
  }

  void cancelTransfer(String transferId, {bool silent = false}) {
    final transfer = _transfers.remove(transferId);
    _received.remove(transferId);
    for (final id
        in _connections.keys.where((id) => id.endsWith('-$transferId')).toList()) {
      _cleanupConnection(id);
    }
    if (transfer != null && !silent) _system('Transfer canceled');
    notifyListeners();
  }

  void _onSignalEvent(String senderPubkey, int kind, String content,
      {bool sealed = false}) {
    if (senderPubkey.isEmpty || peerHidden?.call(senderPubkey) == true) return;
    if (kind == P2PConstants.fileStatusKind) {
      try {
        final data = jsonDecode(content);
        if (data is Map &&
            data['status'] == 'unseeded' &&
            data['offerId'] != null) {
          final offerId = data['offerId'].toString();
          final offer = _offers[offerId];
          if (offer == null ||
              senderPubkey.isEmpty ||
              offer.seederPubkey != senderPubkey) {
            return;
          }
          _unseeded.add(offerId);
          notifyListeners();
        }
      } catch (_) {}
      return;
    }
    if (kind != P2PConstants.signalingKind) return;
    try {
      final data = jsonDecode(content);
      if (data is! Map<String, dynamic>) return;
      switch (data['type']) {
        case 'offer':
          _guard(_handleOffer(senderPubkey, data, sealed));
        case 'answer':
          _guard(_handleAnswer(senderPubkey, data));
        case 'ice-candidate':
          _guard(_handleIce(senderPubkey, data));
      }
    } catch (e) {
      debugPrint('P2P signaling error: $e');
    }
  }

  void _guard(Future<void> work) => unawaited(work
      .catchError((Object e) => debugPrint('P2P signaling error: $e')));

  Future<_P2PConnection> _createConnection(
      String peerPubkey, String transferId, bool isInitiator) async {
    final connectionId = '$peerPubkey-$transferId';
    final config = <String, dynamic>{'iceServers': P2PConstants.iceServers};
    final factory = peerConnectionFactory;
    final pc = factory != null
        ? await factory(config)
        : await createPeerConnection(config);
    final conn = _P2PConnection(pc);
    _connections[connectionId] = conn;

    pc.onIceCandidate = (c) {
      // Skip the empty end-of-gathering marker flutter_webrtc emits.
      if (c.candidate == null || c.candidate!.isEmpty) return;
      _sendCandidate(peerPubkey, transferId, {
        'candidate': c.candidate,
        'sdpMid': c.sdpMid,
        'sdpMLineIndex': c.sdpMLineIndex,
      });
    };

    pc.onIceConnectionState = (s) {
      final transfer = _transfers[transferId];
      if (s == RTCIceConnectionState.RTCIceConnectionStateFailed) {
        conn.connectTimeout?.cancel();
        if (transfer != null) {
          _updateStatus(transferId, P2PStatus.error,
              'Connection failed - peer may be offline');
        }
        _cleanupConnection(connectionId);
      } else if (s == RTCIceConnectionState.RTCIceConnectionStateDisconnected) {
        // Give it a moment to recover before declaring error.
        conn.disconnectGrace?.cancel();
        conn.disconnectGrace = Timer(const Duration(seconds: 5), () {
          final st = conn.pc.iceConnectionState;
          if (st == RTCIceConnectionState.RTCIceConnectionStateDisconnected ||
              st == RTCIceConnectionState.RTCIceConnectionStateFailed) {
            final t = _transfers[transferId];
            if (t != null && t.status != P2PStatus.complete) {
              _updateStatus(transferId, P2PStatus.error, 'Connection lost');
            }
            _cleanupConnection(connectionId);
          }
        });
      } else if (s == RTCIceConnectionState.RTCIceConnectionStateConnected ||
          s == RTCIceConnectionState.RTCIceConnectionStateCompleted) {
        conn.connectTimeout?.cancel();
        conn.disconnectGrace?.cancel();
        if (transfer != null && transfer.status == P2PStatus.connecting) {
          transfer.status = P2PStatus.transferring;
          notifyListeners();
        }
      }
    };

    // Peer offline or no answer: error out and tear down after 30s.
    conn.connectTimeout = Timer(const Duration(seconds: 30), () {
      final t = _transfers[transferId];
      if (t != null && t.status == P2PStatus.connecting) {
        _updateStatus(transferId, P2PStatus.error,
            'Connection timed out - peer may be offline');
        _cleanupConnection(connectionId);
      }
    });

    if (isInitiator) {
      // The receiver opens the data channel to pull the file.
      final dc = await pc.createDataChannel(
          'fileTransfer', RTCDataChannelInit()..ordered = true);
      conn.channel = dc;
      _setupDataChannel(dc, transferId, isSender: false);

      final offerDesc = await pc.createOffer();
      await pc.setLocalDescription(offerDesc);
      final transfer = _transfers[transferId];
      _sendSignal(
        peerPubkey,
        offerSignal(
          sdp: {'type': offerDesc.type, 'sdp': offerDesc.sdp},
          transferId: transferId,
          offerId: transfer?.offerId ?? '',
        ),
      );
    } else {
      pc.onDataChannel = (dc) {
        conn.channel = dc;
        _setupDataChannel(dc, transferId, isSender: true);
      };
    }
    return conn;
  }

  void _setupDataChannel(RTCDataChannel dc, String transferId,
      {required bool isSender}) {
    dc.onDataChannelState = (state) {
      if (state == RTCDataChannelState.RTCDataChannelOpen) {
        if (isSender) {
          unawaited(_startSending(transferId, dc));
        } else {
          _updateStatus(transferId, P2PStatus.transferring, 'Receiving...');
        }
      } else if (state == RTCDataChannelState.RTCDataChannelClosed) {
        final t = _transfers[transferId];
        if (t != null &&
            t.status != P2PStatus.complete &&
            t.status != P2PStatus.error) {
          _updateStatus(transferId, P2PStatus.error, 'Connection closed');
        }
      }
    };
    dc.onMessage = (msg) {
      if (!isSender) _handleChunk(transferId, msg);
    };
  }

  /// Sends metadata JSON, then 16 KiB chunks with backpressure, then `{type:'complete'}`.
  Future<void> _startSending(String transferId, RTCDataChannel dc) async {
    final transfer = _transfers[transferId];
    if (transfer == null) return;
    if (_transferPeerHidden(transferId)) {
      _dropTransfer(transferId);
      notifyListeners();
      return;
    }
    final bytes = _pendingFiles[transfer.offerId];
    if (bytes == null) {
      try {
        await dc.send(RTCDataChannelMessage(jsonEncode(
            {'type': 'error', 'message': 'File no longer available'})));
      } catch (_) {}
      _updateStatus(transferId, P2PStatus.error, 'File no longer available');
      return;
    }

    await dc.send(RTCDataChannelMessage(jsonEncode({
      'type': 'metadata',
      'name': transfer.offer.name,
      'size': transfer.offer.size,
      'mimeType': transfer.offer.type,
    })));
    await Future<void>.delayed(const Duration(milliseconds: 50));

    final chunks = chunkBytes(bytes);
    for (final chunk in chunks) {
      if (!_transfers.containsKey(transferId) ||
          _transferPeerHidden(transferId)) {
        _dropTransfer(transferId);
        notifyListeners();
        return;
      }
      if (dc.state != RTCDataChannelState.RTCDataChannelOpen) {
        _updateStatus(
            transferId, P2PStatus.error, 'Connection closed during transfer');
        return;
      }
      // Pause above the high-water mark and poll until below low-water.
      var guard = 0;
      while ((await _bufferedAmount(dc)) > P2PConstants.highWater &&
          guard++ < 1000) {
        await Future<void>.delayed(const Duration(milliseconds: 20));
        if (dc.state != RTCDataChannelState.RTCDataChannelOpen) return;
      }
      await dc.send(RTCDataChannelMessage.fromBinary(chunk));
      transfer.bytesSent += chunk.length;
      _notifyProgress();
    }

    await Future<void>.delayed(const Duration(milliseconds: 100));
    transfer.status = P2PStatus.complete;
    try {
      await dc.send(RTCDataChannelMessage(jsonEncode({'type': 'complete'})));
    } catch (_) {}
    notifyListeners();
  }

  Future<int> _bufferedAmount(RTCDataChannel dc) async {
    try {
      return dc.bufferedAmount ?? 0;
    } catch (_) {
      return 0;
    }
  }

  /// Accumulates chunks and verifies size and SHA-256 on `complete`.
  void _handleChunk(String transferId, RTCDataChannelMessage msg) {
    final transfer = _transfers[transferId];
    if (transfer == null) return;
    if (_transferPeerHidden(transferId)) {
      _dropTransfer(transferId);
      notifyListeners();
      return;
    }

    if (!msg.isBinary) {
      try {
        final data = jsonDecode(msg.text);
        if (data is Map) {
          if (data['type'] == 'metadata') {
            transfer.message = 'Receiving ${data['name']}';
            notifyListeners();
          } else if (data['type'] == 'complete') {
            _complete(transferId);
          } else if (data['type'] == 'error') {
            _updateStatus(transferId, P2PStatus.error,
                data['message']?.toString() ?? 'Transfer error');
          }
        }
      } catch (_) {}
      return;
    }

    final bin = msg.binary;
    final chunks = _received[transferId];
    if (chunks == null) return;
    final newTotal = transfer.bytesReceived + bin.length;
    if (newTotal > P2PConstants.maxFileSize) {
      _abort(transferId, 'Transfer aborted: file exceeds maximum allowed size');
      return;
    }
    if (newTotal > transfer.offer.size) {
      _abort(
          transferId, 'Transfer aborted: received more data than advertised');
      return;
    }
    chunks.add(bin);
    transfer.bytesReceived += bin.length;
    // Progress percent (clamped to 100) and throughput since the transfer started.
    if (transfer.offer.size > 0) {
      final pct =
          ((transfer.bytesReceived / transfer.offer.size) * 100).clamp(0, 100);
      final elapsed =
          (DateTime.now().millisecondsSinceEpoch - transfer.startTime) / 1000;
      final speed = elapsed > 0 ? transfer.bytesReceived / elapsed : 0;
      transfer.message =
          '${pct.toStringAsFixed(1)}% • ${formatFileSize(speed.round())}/s';
    }
    _notifyProgress();
  }

  DateTime _progressAt = DateTime.fromMillisecondsSinceEpoch(0);

  void _notifyProgress() {
    final now = DateTime.now();
    if (now.difference(_progressAt).abs() < const Duration(milliseconds: 100)) {
      return;
    }
    _progressAt = now;
    notifyListeners();
  }

  void _complete(String transferId) {
    final transfer = _transfers[transferId];
    final chunks = _received[transferId];
    if (transfer == null || chunks == null) return;
    final offer = transfer.offer;

    if (transfer.bytesReceived != offer.size) {
      _abort(transferId,
          'Transfer rejected: received size does not match advertised size');
      return;
    }
    final bytes = reassembleChunks(chunks);
    if (offer.hash.isNotEmpty) {
      final got = sha256Hex(bytes);
      if (got != offer.hash.toLowerCase()) {
        _abort(transferId,
            'Transfer rejected: file content does not match advertised hash');
        return;
      }
    }
    _updateStatus(transferId, P2PStatus.complete, 'Download complete!');
    _received.remove(transferId);
    for (final id in _connections.keys
        .where((id) => id.endsWith('-$transferId'))
        .toList()) {
      _cleanupConnection(id);
    }
    final safeName = sanitizeDownloadFilename(offer.name);
    final handler = onDownloadReady;
    if (handler != null) {
      handler(safeName, bytes);
    } else {
      // No host save handler: persist and offer the OS share sheet.
      unawaited(_saveDownload(safeName, bytes));
    }
    _system('File "${offer.name}" downloaded successfully');
  }

  /// Writes a temp file and opens the OS share sheet; failures only surface a system message.
  Future<void> _saveDownload(String filename, Uint8List bytes) async {
    try {
      final dir = await getTemporaryDirectory();
      final path = '${dir.path}/$filename';
      final file = File(path);
      await file.writeAsBytes(bytes, flush: true);
      await SharePlus.instance.share(ShareParams(
          files: [XFile(path)], subject: filename, sharePositionOrigin: shareOriginOf(null)));
    } catch (e) {
      debugPrint('P2P save download failed: $e');
      _system('Downloaded "$filename" but could not open the save dialog');
    }
  }

  void _abort(String transferId, String message) {
    _updateStatus(transferId, P2PStatus.error, message);
    _received.remove(transferId);
    for (final id
        in _connections.keys.where((id) => id.endsWith('-$transferId')).toList()) {
      _cleanupConnection(id);
    }
    _system(message);
  }

  bool _busy(String transferId) {
    final t = _transfers[transferId];
    return t != null &&
        t.status != P2PStatus.complete &&
        t.status != P2PStatus.error;
  }

  bool _atCapacity() {
    if (_transfers.keys.where(_busy).length >= 32) return true;
    if (_connections.length < 32) return false;
    for (final e in _connections.entries.toList()) {
      if (e.key.length > 65 && _busy(e.key.substring(65))) continue;
      if ((e.value.channel?.bufferedAmount ?? 0) > 0) continue;
      _cleanupConnection(e.key);
    }
    return _connections.length >= 32;
  }

  Future<void> _handleOffer(
      String senderPubkey, Map<String, dynamic> data, bool sealed) async {
    final offerId = data['offerId']?.toString() ?? '';
    final transferId = data['transferId']?.toString() ?? '';
    if (offerId.isEmpty ||
        transferId.isEmpty ||
        transferId.length > 128 ||
        !transferId.startsWith('$offerId-') ||
        _transfers.containsKey(transferId)) {
      return;
    }
    if (_atCapacity()) return;
    if (!_pendingFiles.containsKey(offerId)) return; // we don't have this file
    if (TorRoute.enabled) return;
    final fileOffer = _offers[offerId];
    if (fileOffer == null || fileOffer.seederPubkey != _transport.selfPubkey) {
      return;
    }
    if (fileOffer.sealed && !sealed) return;
    final audience = _audiences[offerId];
    if (audience != null && !audience().contains(senderPubkey)) {
      return;
    }
    _transfers[transferId] = P2PTransfer(
      transferId: transferId,
      offerId: offerId,
      offer: fileOffer,
      startTime: DateTime.now().millisecondsSinceEpoch,
      isOutgoing: true,
      sealed: sealed,
    );
    notifyListeners();

    final conn = await _createConnection(senderPubkey, transferId, false);
    conn.pending
        .addAll(_iceEarly.remove('$senderPubkey-$transferId') ?? const []);
    final sdp = data['sdp'];
    if (sdp is Map) {
      await conn.pc.setRemoteDescription(
          RTCSessionDescription(sdp['sdp'] as String?, sdp['type'] as String?));
      conn.haveRemote = true;
      await _flushPending(conn);
    }
    final answer = await conn.pc.createAnswer();
    await conn.pc.setLocalDescription(answer);
    _sendSignal(
      senderPubkey,
      answerSignal(
        sdp: {'type': answer.type, 'sdp': answer.sdp},
        transferId: transferId,
      ),
    );
  }

  Future<void> _handleAnswer(
      String senderPubkey, Map<String, dynamic> data) async {
    final transferId = data['transferId']?.toString() ?? '';
    final conn = _connections['$senderPubkey-$transferId'];
    final sdp = data['sdp'];
    if (conn != null && sdp is Map) {
      await conn.pc.setRemoteDescription(
          RTCSessionDescription(sdp['sdp'] as String?, sdp['type'] as String?));
      conn.haveRemote = true;
      await _flushPending(conn);
    }
  }

  Future<void> _handleIce(
      String senderPubkey, Map<String, dynamic> data) async {
    final transferId = data['transferId']?.toString() ?? '';
    final connectionId = '$senderPubkey-$transferId';
    final conn = _connections[connectionId];
    final raw = data['candidates'];
    final candidates = <RTCIceCandidate>[];
    for (final c in (raw is List ? raw.take(40) : [data['candidate']])) {
      if (c is! Map) continue;
      final line = c['candidate'];
      // Drop the empty end-of-gathering marker.
      if (line is! String || line.isEmpty) continue;
      final index = c['sdpMLineIndex'];
      candidates.add(RTCIceCandidate(
        line,
        c['sdpMid']?.toString(),
        index is num ? index.toInt() : null,
      ));
    }
    if (candidates.isEmpty) return;
    if (conn == null) {
      final cut = transferId.lastIndexOf('-');
      if (transferId.length > 128 ||
          cut <= 0 ||
          !_pendingFiles.containsKey(transferId.substring(0, cut))) {
        return;
      }
      final held = _iceEarly.remove(connectionId) ?? <RTCIceCandidate>[];
      _iceEarly[connectionId] =
          held.followedBy(candidates).take(40).toList();
      while (_iceEarly.length > 50) {
        _iceEarly.remove(_iceEarly.keys.first);
      }
      return;
    }
    if (!conn.haveRemote) {
      conn.pending.addAll(candidates);
      return;
    }
    for (final candidate in candidates) {
      try {
        await conn.pc.addCandidate(candidate);
      } catch (_) {}
    }
  }

  Future<void> _flushPending(_P2PConnection conn) async {
    for (final c in conn.pending) {
      try {
        await conn.pc.addCandidate(c);
      } catch (_) {}
    }
    conn.pending.clear();
  }

  void _cleanupConnection(String connectionId) {
    final c = _connections.remove(connectionId);
    if (c == null) return;
    c.connectTimeout?.cancel();
    c.disconnectGrace?.cancel();
    try {
      c.channel?.close();
    } catch (_) {}
    unawaited(releasePeerConnection(c.pc));
  }

  void _updateStatus(String transferId, P2PStatus status, String message) {
    final t = _transfers[transferId];
    if (t == null) return;
    t.status = status;
    t.message = message;
    if (status == P2PStatus.error) _received.remove(transferId);
    notifyListeners();
  }

  void _sendCandidate(
      String peerPubkey, String transferId, Map<String, dynamic> candidate) {
    if (_transfers[transferId]?.sealed != true) {
      _sendSignal(peerPubkey,
          iceSignal(candidate: candidate, transferId: transferId));
      return;
    }
    final held = _iceOut[transferId];
    if (held != null) {
      held.add(candidate);
      return;
    }
    _iceOut[transferId] = [candidate];
    Timer(P2PConstants.iceBatch, () {
      final batch = _iceOut.remove(transferId);
      if (batch == null || !_transfers.containsKey(transferId)) return;
      _sendSignal(peerPubkey,
          iceBatchSignal(candidates: batch, transferId: transferId));
    });
  }

  void _sendSignal(String targetPubkey, Map<String, dynamic> data) {
    if (targetPubkey != _transport.selfPubkey &&
        peerHidden?.call(targetPubkey) == true) {
      return;
    }
    final payload = buildSignalPayload(targetPubkey: targetPubkey, data: data);
    final sent = _transfers[data['transferId']]?.sealed == true
        ? _transport.publishSealedP2P(
            kind: P2PConstants.signalingKind,
            to: [targetPubkey],
            content: payload.content,
            ttlSec: P2PConstants.signalTtlSec,
          )
        : _transport.publishP2P(
            kind: P2PConstants.signalingKind,
            tags: payload.tags,
            content: payload.content,
          );
    unawaited(sent.catchError(
        (Object e) => debugPrint('P2P signal publish failed: $e')));
  }

  void _system(String message) => onSystemMessage?.call(message);
}
