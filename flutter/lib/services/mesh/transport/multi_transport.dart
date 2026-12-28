import 'dart:async';
import 'dart:typed_data';

import 'mesh_transport.dart';

bool isFastMeshLink(String linkId) =>
    linkId.startsWith('lan-') || linkId.startsWith('wifi-');

abstract class MeshLinkPart implements MeshLinkTransport {
  Future<void> start();
  Future<void> stop();
  Stream<MeshInboundFrame> get inbound;
  Stream<MeshLinkEvent> get links;
}

class MultiMeshTransport
    implements MeshTransport, MeshLinkTransport, MeshLinkControl {
  MultiMeshTransport({
    required this.radio,
    this.parts = const [],
    Stream<MeshTransportAvailability>? radioAvailability,
  }) {
    _subs.add(radio.inbound.listen(_inbound.add));
    _subs.add(radio.links.listen(_links.add));
    if (radioAvailability != null) {
      _subs.add(radioAvailability.listen((_) => _refresh()));
    }
    for (final p in parts) {
      _subs.add(p.inbound.listen(_inbound.add));
      _subs.add(p.links.listen((e) {
        _links.add(e);
        _refresh();
      }));
    }
  }

  final MeshTransport radio;
  final List<MeshLinkPart> parts;

  final List<StreamSubscription<dynamic>> _subs = [];
  final _inbound = StreamController<MeshInboundFrame>.broadcast();
  final _links = StreamController<MeshLinkEvent>.broadcast();
  final _availability = StreamController<MeshTransportAvailability>.broadcast();

  Stream<MeshTransportAvailability> get availabilityChanged =>
      _availability.stream;

  void _refresh() {
    if (!_availability.isClosed) _availability.add(availability);
  }

  int get _partLinks => parts.fold(0, (n, p) => n + p.linkIds.length);

  @override
  MeshTransportAvailability get availability =>
      _partLinks > 0 ? MeshTransportAvailability.ready : radio.availability;

  @override
  int get connectedLinkCount => radio.connectedLinkCount + _partLinks;

  @override
  Iterable<String> get linkIds => [
        if (radio case final MeshLinkTransport r) ...r.linkIds,
        for (final p in parts) ...p.linkIds,
      ];

  @override
  Stream<MeshInboundFrame> get inbound => _inbound.stream;

  @override
  Stream<MeshLinkEvent> get links => _links.stream;

  @override
  Future<MeshTransportAvailability> start() async {
    for (final p in parts) {
      try {
        await p.start();
      } catch (_) {}
    }
    await radio.start();
    return availability;
  }

  @override
  Future<void> stop() async {
    for (final p in parts) {
      try {
        await p.stop();
      } catch (_) {}
    }
    await radio.stop();
  }

  Future<void> close() async {
    for (final s in _subs) {
      await s.cancel();
    }
    _subs.clear();
    await _inbound.close();
    await _links.close();
    await _availability.close();
  }

  @override
  Future<void> broadcast(Uint8List frame) => Future.wait([
        for (final p in parts) p.broadcastExcept(frame, ''),
        radio.broadcast(frame),
      ]);

  @override
  Future<void> broadcastExcept(Uint8List frame, String exceptLinkId) =>
      Future.wait([
        for (final p in parts) p.broadcastExcept(frame, exceptLinkId),
        if (radio case final MeshLinkTransport r)
          r.broadcastExcept(frame, exceptLinkId)
        else
          radio.broadcast(frame),
      ]);

  @override
  Future<void> sendTo(String linkId, Uint8List frame) async {
    for (final p in parts) {
      if (p.linkIds.contains(linkId)) return p.sendTo(linkId, frame);
    }
    if (radio case final MeshLinkTransport r) return r.sendTo(linkId, frame);
  }

  @override
  int maxFrame(String linkId) {
    if (radio case final MeshLinkControl r) return r.maxFrame(linkId);
    return MeshLinkControl.fullFrame;
  }

  @override
  Future<void> dropLink(String linkId) async {
    if (radio case final MeshLinkControl r) await r.dropLink(linkId);
  }

  @override
  Future<void> dropRepeats(String linkId, Iterable<String> others) async {
    if (radio case final MeshLinkControl r) await r.dropRepeats(linkId, others);
  }

  @override
  Future<void> openSystemSettings() => radio.openSystemSettings();
}
