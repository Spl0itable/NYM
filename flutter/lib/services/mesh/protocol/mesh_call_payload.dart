import 'dart:convert';
import 'dart:io' show ZLibDecoder, ZLibEncoder;
import 'dart:typed_data';

import 'mesh_message_type.dart';
import 'noise_payload.dart';

const int kMeshCallVersion = 1;
const int kMeshCallMaxBytes = 64 * 1024;
const int kMeshVoiceMaxDatagram = 1400;

int meshCallTag(String callId) {
  var h = 0x811c9dc5;
  for (final b in utf8.encode(callId)) {
    h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF;
  }
  return h;
}

class _Capped implements Sink<List<int>> {
  final BytesBuilder out = BytesBuilder(copy: false);
  @override
  void add(List<int> data) {
    if (out.length + data.length > kMeshCallMaxBytes) {
      throw const FormatException('too large');
    }
    out.add(data);
  }

  @override
  void close() {}
}

Uint8List? encodeMeshCall(Map<String, dynamic> signal) {
  final raw = utf8.encode(jsonEncode(signal));
  if (raw.length > kMeshCallMaxBytes) return null;
  final small = ZLibEncoder(raw: true, level: 9).convert(raw);
  final deflated = small.length < raw.length;
  return NoisePayload(
    NoisePayloadType.nymCall,
    Uint8List.fromList(
        [kMeshCallVersion, deflated ? 1 : 0, ...(deflated ? small : raw)]),
  ).encode();
}

Map<String, dynamic>? decodeMeshCall(Uint8List data) {
  if (data.length < 3 || data[0] != kMeshCallVersion) return null;
  try {
    final body = Uint8List.sublistView(data, 2);
    List<int> raw = body;
    if (data[1] & 1 == 1) {
      final sink = _Capped();
      ZLibDecoder(raw: true).startChunkedConversion(sink)
        ..add(body)
        ..close();
      raw = sink.out.takeBytes();
    } else if (body.length > kMeshCallMaxBytes) {
      return null;
    }
    final decoded = jsonDecode(utf8.decode(raw));
    return decoded is Map<String, dynamic> ? decoded : null;
  } catch (_) {
    return null;
  }
}

Uint8List encodeMeshVoice(int tag, Uint8List datagram) {
  final out = Uint8List(5 + datagram.length);
  out[0] = NoisePayloadType.nymVoice;
  ByteData.sublistView(out).setUint32(1, tag);
  out.setRange(5, out.length, datagram);
  return out;
}

({int tag, Uint8List datagram})? decodeMeshVoice(Uint8List data) {
  if (data.length < 5 || data.length > 4 + kMeshVoiceMaxDatagram) return null;
  return (
    tag: ByteData.sublistView(data).getUint32(0),
    datagram: Uint8List.fromList(Uint8List.sublistView(data, 4)),
  );
}

bool isRtpMedia(Uint8List d) =>
    d.length >= 12 && d[0] >= 128 && d[0] < 192 && (d[1] < 192 || d[1] > 223);
