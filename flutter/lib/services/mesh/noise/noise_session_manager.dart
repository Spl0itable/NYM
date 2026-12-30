import 'dart:typed_data';

import 'noise_identity.dart';
import 'noise_session.dart';

/// One Noise XX session per peer; simultaneous initiation is tie-broken by peerID as in bitchat.
class NoiseSessionManager {
  NoiseSessionManager(this.identity);

  static const Duration initiatorTimeout = Duration(seconds: 10);
  static const Duration responderTimeout = Duration(seconds: 20);
  static const int maxInitiationsPerMinute = 10;

  final NoiseIdentity identity;
  final Map<String, NoiseSession> _sessions = {};
  final Map<String, NoiseSession> _pendingHandshakes = {};
  final Map<String, DateTime> _pendingStartedAt = {};
  final Map<String, DateTime> _startedAt = {};
  final Map<String, List<DateTime>> _initiations = {};
  final Map<String, List<DateTime>> _incoming = {};
  DateTime Function() now = DateTime.now;

  bool isEstablished(String peerID) =>
      _sessions[peerID]?.isEstablished ?? false;

  NoiseSession? session(String peerID) => _sessions[peerID];

  bool isHandshaking(String peerID) {
    final s = _sessions[peerID];
    if (s == null || s.state != NoiseSessionState.handshaking) return false;
    final started = _startedAt[peerID];
    final limit = s.isInitiator ? initiatorTimeout : responderTimeout;
    if (started != null && now().difference(started) > limit) {
      remove(peerID);
      return false;
    }
    return true;
  }

  bool canInitiate(String peerID) {
    final t = now();
    final recent = (_initiations[peerID] ?? const <DateTime>[])
        .where((x) => t.difference(x) < const Duration(minutes: 1))
        .toList();
    _initiations[peerID] = recent;
    return recent.length < maxInitiationsPerMinute;
  }

  bool incomingLimited(String peerID) {
    final t = now();
    return (_incoming[peerID] ?? const <DateTime>[])
            .where((x) => t.difference(x) < const Duration(minutes: 1))
            .length >=
        maxInitiationsPerMinute;
  }

  bool _noteIncoming(String peerID) {
    final t = now();
    final recent = (_incoming[peerID] ?? const <DateTime>[])
        .where((x) => t.difference(x) < const Duration(minutes: 1))
        .toList();
    if (recent.length >= maxInitiationsPerMinute) {
      _incoming[peerID] = recent;
      return false;
    }
    recent.add(t);
    _incoming.remove(peerID);
    _incoming[peerID] = recent;
    while (_incoming.length > 500) {
      _incoming.remove(_incoming.keys.first);
    }
    return true;
  }

  void remove(String peerID) {
    _sessions.remove(peerID);
    _startedAt.remove(peerID);
    _pendingHandshakes.remove(peerID);
    _pendingStartedAt.remove(peerID);
  }

  /// Starts a handshake as initiator, replacing any session, and returns message 1.
  Future<Uint8List> initiateHandshake(String peerID) async {
    _pendingHandshakes.remove(peerID);
    _pendingStartedAt.remove(peerID);
    final s = NoiseSession(
      peerID: peerID,
      isInitiator: true,
      staticPrivate: identity.staticPrivate,
      staticPublic: identity.staticPublic,
    );
    _sessions[peerID] = s;
    final t = now();
    _startedAt[peerID] = t;
    (_initiations[peerID] ??= <DateTime>[]).add(t);
    return s.startHandshake();
  }

  /// Handles a handshake payload; returns the response to broadcast, or null.
  Future<Uint8List?> handleHandshake(String peerID, Uint8List data) async {
    if (data.length == 32 && !_noteIncoming(peerID)) return null;
    final existing = _sessions[peerID];

    // Keep an established session intact until a replacement handshake proves peerID binding in message 3.
    if (existing != null && existing.isEstablished) {
      var cand = _pendingHandshakes[peerID];
      final candStarted = _pendingStartedAt[peerID];
      if (data.length == 32 ||
          cand == null ||
          (candStarted != null &&
              now().difference(candStarted) > responderTimeout)) {
        if (data.length != 32) {
          _pendingHandshakes.remove(peerID);
          _pendingStartedAt.remove(peerID);
          throw StateError(
              'Unexpected handshake frame for established peer $peerID');
        }
        cand = NoiseSession(
          peerID: peerID,
          isInitiator: false,
          staticPrivate: identity.staticPrivate,
          staticPublic: identity.staticPublic,
        );
        _pendingHandshakes[peerID] = cand;
        _pendingStartedAt[peerID] = now();
      }
      final Uint8List? response;
      try {
        response = await cand.processHandshakeMessage(data);
      } catch (e) {
        _pendingHandshakes.remove(peerID);
        _pendingStartedAt.remove(peerID);
        rethrow;
      }
      if (cand.isEstablished) {
        final started = _pendingStartedAt.remove(peerID);
        _pendingHandshakes.remove(peerID);
        final remoteKey = cand.remoteStaticPublicKey;
        if (remoteKey == null ||
            !NoiseIdentity.matchesClaimedPeerID(peerID, remoteKey)) {
          throw StateError('Noise peerID binding failed for $peerID');
        }
        _sessions[peerID] = cand;
        _startedAt[peerID] = started ?? now();
      }
      return response;
    }

    // Collision: both sides sent message 1; pick a deterministic winner.
    if (existing != null &&
        existing.isInitiator &&
        existing.state == NoiseSessionState.handshaking &&
        data.length == 32) {
      final weWin = identity.peerID.compareTo(peerID) > 0;
      if (weWin) {
        // Ignore their message 1; they will accept ours.
        return null;
      }
      // Yield: drop our initiator attempt and answer as responder.
      remove(peerID);
    } else if (existing != null && data.length == 32) {
      remove(peerID);
    }

    final held = _sessions[peerID];
    final s = held ??
        NoiseSession(
          peerID: peerID,
          isInitiator: false,
          staticPrivate: identity.staticPrivate,
          staticPublic: identity.staticPublic,
        );
    _sessions[peerID] = s;
    if (held == null) _startedAt[peerID] = now();

    final response = await s.processHandshakeMessage(data);

    // The remote static key must hash to the claimed peerID, or the session is dropped.
    if (s.isEstablished) {
      final remoteKey = s.remoteStaticPublicKey;
      if (remoteKey == null ||
          !NoiseIdentity.matchesClaimedPeerID(peerID, remoteKey)) {
        remove(peerID);
        throw StateError('Noise peerID binding failed for $peerID');
      }
    }
    return response;
  }

  Uint8List? remoteStaticKey(String peerID) =>
      _sessions[peerID]?.remoteStaticPublicKey;

  Future<Uint8List> encrypt(String peerID, Uint8List plaintext) {
    final s = _sessions[peerID];
    if (s == null || !s.isEstablished) {
      throw StateError('No established session for $peerID');
    }
    return s.encrypt(plaintext);
  }

  Future<Uint8List> decrypt(String peerID, Uint8List payload) {
    final s = _sessions[peerID];
    if (s == null || !s.isEstablished) {
      throw StateError('No established session for $peerID');
    }
    return s.decrypt(payload);
  }

  void clear() {
    _sessions.clear();
    _startedAt.clear();
    _pendingHandshakes.clear();
    _pendingStartedAt.clear();
    _initiations.clear();
    _incoming.clear();
  }
}
