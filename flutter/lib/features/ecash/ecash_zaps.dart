import 'dart:math';

import 'ecash_pocket.dart';
import 'scruple_zaps.dart';

final RegExp _ecashZapKey = RegExp(r'^c:[0-9a-f]{64}$');

class EcashZapNote {
  const EcashZapNote(this.messageId, this.recipient, this.sats, this.key);

  final String messageId;
  final String recipient;
  final int sats;
  final String key;
}

String newEcashZapKey([Random? random]) {
  final r = random ?? Random.secure();
  return 'c:${[for (var i = 0; i < 32; i++) r.nextInt(256).toRadixString(16).padLeft(2, '0')].join()}';
}

List<List<String>> ecashZapTags(ScrupleZapPlace place, EcashZapNote zap) => [
  ['e', zap.messageId],
  ['p', zap.recipient],
  ['k', place.group.isEmpty ? '1059' : '14'],
  ['ecash', '${zap.sats}', zap.key],
];

EcashZapNote? readEcashZap(List<List<String>> tags) {
  List<String>? tag(String name) {
    for (final t in tags) {
      if (t.length > 1 && t[0] == name && t[1].isNotEmpty) return t;
    }
    return null;
  }

  final zap = tag('ecash');
  final e = tag('e')?[1] ?? '';
  if (zap == null || zap.length < 3 || e.isEmpty) return null;
  final sats = int.tryParse(zap[1]) ?? 0;
  if (sats < 1 || sats > kEcashCap || !_ecashZapKey.hasMatch(zap[2])) {
    return null;
  }
  return EcashZapNote(e, tag('p')?[1] ?? '', sats, zap[2]);
}
