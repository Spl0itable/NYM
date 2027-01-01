import 'dart:typed_data';

import 'noise_identity.dart';
import 'noise_session.dart';

/// One Noise XX session per peer; simultaneous initiation is tie-broken by peerID as in bitchat.
class NoiseSessionManager {
  NoiseSessionManager(this.identity);

  static const Duration initiatorTimeout = Duration(seconds: 10);
  static const Duration responderTimeout = Duration(seconds: 20);
  static const int maxInitiationsPerMinute = 10;
  static const int maxUnreadable = 3;

  final NoiseIdentity identity;
  final Map<String, NoiseSession> _sessions = {};
  final Map<String, NoiseSession> _pendingHandshakes = {};
  final Map<String, DateTime> _pendingStartedAt = {};
  final Map<String, DateTime> _startedAt = {};
  final Map<String, List<DateTime>> _initiations = {};
  final Map<String, List<DateTime>> _incoming = {};
  DateTime Function() now = DateTime.now;
  Future<void> _lane = Future.value();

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
    final s = _newInitiator(peerID);
    _sessions[peerID] = s;
    _startedAt[peerID] = now();
    return s.startHandshake();
  }

  NoiseSession _newInitiator(String peerID) {
    (_initiations[peerID] ??= <DateTime>[]).add(now());
    return NoiseSession(
      peerID: peerID,
      isInitiator: true,
      staticPrivate: identity.staticPrivate,
      staticPublic: identity.staticPublic,
    );
  }

  NoiseSession _newResponder(String peerID) => NoiseSession(
        peerID: peerID,
        isInitiator: false,
        staticPrivate: identity.staticPrivate,
        staticPublic: identity.staticPublic,
      );

  NoiseSession? _waiting(String peerID) {
    final cand = _pendingHandshakes[peerID];
    if (cand == null) return null;
    final started = _pendingStartedAt[peerID];
    final limit = cand.isInitiator ? initiatorTimeout : responderTimeout;
    if (started != null && now().difference(started) <= limit) return cand;
    _pendingHandshakes.remove(peerID);
    _pendingStartedAt.remove(peerID);
    return null;
  }

  bool needsRenewal(String peerID) {
    final s = _sessions[peerID];
    return s != null && s.isEstablished && s.unreadable >= maxUnreadable;
  }

  Future<Uint8List?> renewHandshake(String peerID) async {
    if (_waiting(peerID) != null || !canInitiate(peerID)) return null;
    final s = _newInitiator(peerID);
    _pendingHandshakes[peerID] = s;
    _pendingStartedAt[peerID] = now();
    return s.startHandshake();
  }

  /// Handles a handshake payload; returns the response to broadcast, or null.
  Future<Uint8List?> handleHandshake(String peerID, Uint8List data) {
    final run = _lane.then((_) => _handleHandshake(peerID, data));
    _lane = run.then<void>((_) {}, onError: (_) {});
    return run;
  }

  Future<Uint8List?> _handleHandshake(String peerID, Uint8List data) async {
    final opens = data.length == 32;
    if (opens && !_noteIncoming(peerID)) return null;
    final existing = _sessions[peerID];

    // Keep an established session intact until a replacement handshake proves peerID binding in message 3.
    if (existing != null && existing.isEstablished) {
      var cand = _waiting(peerID);
      if (opens) {
        if (cand != null &&
            cand.isInitiator &&
            identity.peerID.compareTo(peerID) > 0) {
          return null;
        }
        cand = _newResponder(peerID);
      } else if (cand == null) {
        throw StateError(
            'Unexpected handshake frame for established peer $peerID');
      }
      final response = await cand.processHandshakeMessage(data);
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
      } else {
        _pendingHandshakes[peerID] = cand;
        if (opens) _pendingStartedAt[peerID] = now();
      }
      return response;
    }

    // Collision: both sides sent message 1; pick a deterministic winner.
    if (existing != null &&
        existing.isInitiator &&
        existing.state == NoiseSessionState.handshaking &&
        opens &&
        identity.peerID.compareTo(peerID) > 0) {
      return null;
    }

    final held = opens ? null : existing;
    if (held == null && !opens) return null;
    final s = held ?? _newResponder(peerID);
    final before = _startedAt[peerID];
    if (held == null) {
      _sessions[peerID] = s;
      _startedAt[peerID] = now();
    }

    final Uint8List? response;
    try {
      response = await s.processHandshakeMessage(data);
    } catch (_) {
      if (held == null && identical(_sessions[peerID], s)) {
        if (existing == null) {
          remove(peerID);
        } else {
          _sessions[peerID] = existing;
          if (before != null) _startedAt[peerID] = before;
        }
      }
      rethrow;
    }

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
