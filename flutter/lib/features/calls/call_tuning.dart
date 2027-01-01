class SendCap {
  const SendCap(this.maxBitrate, this.maxFramerate, this.scaleDown);

  final int maxBitrate;
  final int maxFramerate;
  final double scaleDown;
}

SendCap cameraCap(int peers) {
  if (peers <= 1) return const SendCap(2000000, 30, 1);
  if (peers == 2) return const SendCap(1000000, 30, 1);
  if (peers <= 4) return const SendCap(500000, 24, 2);
  if (peers <= 6) return const SendCap(300000, 20, 2);
  return const SendCap(150000, 15, 4);
}

SendCap screenCap(int peers) {
  if (peers <= 1) return const SendCap(2500000, 15, 1);
  if (peers <= 4) return const SendCap(1200000, 10, 1);
  return const SendCap(600000, 8, 1);
}

const int kThinVoiceBitrate = 16000;
const int kThinVoicePtime = 60;

String thinVoiceSdp(String sdp) {
  final m = RegExp(r'a=rtpmap:(\d+) opus/48000', caseSensitive: false)
      .firstMatch(sdp);
  if (m == null) return sdp;
  final pt = m.group(1)!;
  final eol = sdp.contains('\r\n') ? '\r\n' : '\n';
  final lines = sdp.split(RegExp(r'\r?\n'));
  final out = <String>[];
  for (final line in lines) {
    if (line.startsWith('a=ptime:') || line.startsWith('a=maxptime:')) continue;
    if (line.startsWith('a=fmtp:$pt ')) continue;
    out.add(line);
    if (line.startsWith('a=rtpmap:$pt ')) {
      out
        ..add('a=fmtp:$pt minptime=10;useinbandfec=1;usedtx=1;'
            'maxaveragebitrate=$kThinVoiceBitrate;maxplaybackrate=16000')
        ..add('a=ptime:$kThinVoicePtime')
        ..add('a=maxptime:$kThinVoicePtime');
    }
  }
  return out.join(eol);
}

String firstMid(String? sdp) =>
    RegExp(r'^a=mid:(\S+)', multiLine: true).firstMatch(sdp ?? '')?.group(1) ??
    '0';

class LinkSample {
  const LinkSample({
    this.received = 0,
    this.lost = 0,
    this.rtt = 0,
    this.level = 0,
  });

  final int received;
  final int lost;
  final double rtt;
  final double level;

  static LinkSample from(
      Iterable<({String type, Map<dynamic, dynamic> values})> stats) {
    var received = 0, lost = 0;
    var rtt = 0.0, level = 0.0;
    double n(Object? v) =>
        v is num ? v.toDouble() : double.tryParse('${v ?? ''}') ?? 0;
    for (final s in stats) {
      final v = s.values;
      if (s.type == 'inbound-rtp') {
        received += n(v['packetsReceived']).toInt();
        lost += n(v['packetsLost']).toInt();
        if ((v['kind'] ?? v['mediaType']) == 'audio') {
          final l = n(v['audioLevel']);
          if (l > level) level = l;
        }
      } else if (s.type == 'candidate-pair' &&
          (v['nominated'] == true || v['nominated'] == 'true') &&
          (v['state'] == null || v['state'] == 'succeeded')) {
        final r = n(v['currentRoundTripTime']);
        if (r > rtt) rtt = r;
      }
    }
    return LinkSample(received: received, lost: lost, rtt: rtt, level: level);
  }
}

bool linkIsRelayed(
    Iterable<({String id, String type, Map<dynamic, dynamic> values})> stats) {
  final kinds = <String, Object?>{
    for (final s in stats)
      if (s.type == 'local-candidate') s.id: s.values['candidateType'],
  };
  return stats.any((s) =>
      s.type == 'candidate-pair' &&
      (s.values['nominated'] == true || s.values['nominated'] == 'true') &&
      (s.values['state'] == null || s.values['state'] == 'succeeded') &&
      kinds[s.values['localCandidateId']] == 'relay');
}

const double kSpeakingLevel = 0.02;
const double kWeakLoss = 0.08;
const double kWeakRtt = 0.8;

bool linkIsWeak(LinkSample? before, LinkSample now) {
  if (now.rtt > kWeakRtt) return true;
  if (before == null) return false;
  final got = now.received - before.received;
  final lost = now.lost - before.lost;
  if (got < 0 || lost <= 0) return false;
  return got + lost >= 20 && lost / (got + lost) > kWeakLoss;
}
