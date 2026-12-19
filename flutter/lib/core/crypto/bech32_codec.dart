import 'dart:typed_data';

import 'package:bech32/bech32.dart' as b32;

import 'keys.dart';

const int _maxLen = 1000; // npub/nsec are ~63 chars.

/// Regroups [from]-bit groups into [to]-bit groups, zero-padding the last when [pad].
List<int> _convertBits(List<int> data, int from, int to, {required bool pad}) {
  var acc = 0;
  var bits = 0;
  final result = <int>[];
  final maxv = (1 << to) - 1;
  for (final value in data) {
    if (value < 0 || (value >> from) != 0) {
      throw FormatException('Invalid value for bit conversion: $value');
    }
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      result.add((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) {
      result.add((acc << (to - bits)) & maxv);
    }
  } else if (bits >= from || ((acc << (to - bits)) & maxv) != 0) {
    throw const FormatException('Invalid padding in bit conversion');
  }
  return result;
}

String _encode(String hrp, List<int> data8) {
  final data5 = _convertBits(data8, 8, 5, pad: true);
  return b32.bech32.encode(b32.Bech32(hrp, data5), _maxLen);
}

({String hrp, Uint8List data}) _decode(String input) {
  final decoded = b32.bech32.decode(input, _maxLen);
  final data8 = _convertBits(decoded.data, 5, 8, pad: false);
  return (hrp: decoded.hrp, data: Uint8List.fromList(data8));
}

String encodeNpub(String hexPubkey) => _encode('npub', hexToBytes(hexPubkey));

String decodeNpub(String npub) {
  final r = _decode(npub);
  if (r.hrp != 'npub') {
    throw FormatException('Expected npub, got ${r.hrp}');
  }
  return bytesToHex(r.data);
}

/// Pubkey from an `nprofile` TLV (type 0), so a pasted nprofile works wherever a pubkey does.
String decodeNprofilePubkey(String nprofile) {
  final r = _decode(nprofile);
  if (r.hrp != 'nprofile') {
    throw FormatException('Expected nprofile, got ${r.hrp}');
  }
  final data = r.data;
  var i = 0;
  while (i + 2 <= data.length) {
    final type = data[i];
    final len = data[i + 1];
    final start = i + 2;
    if (start + len > data.length) break;
    if (type == 0) {
      if (len != 32) {
        throw const FormatException('nprofile pubkey must be 32 bytes');
      }
      return bytesToHex(data.sublist(start, start + len));
    }
    i = start + len;
  }
  throw const FormatException('nprofile has no pubkey record');
}

String encodeNsec(String hexPrivkey) => _encode('nsec', hexToBytes(hexPrivkey));

String encodeNsecBytes(Uint8List privkey) => _encode('nsec', privkey);

Uint8List decodeNsec(String nsec) {
  final r = _decode(nsec);
  if (r.hrp != 'nsec') {
    throw FormatException('Expected nsec, got ${r.hrp}');
  }
  return r.data;
}

String encodeNote(String hexId) => _encode('note', hexToBytes(hexId));

String decodeNote(String note) {
  final r = _decode(note);
  if (r.hrp != 'note') {
    throw FormatException('Expected note, got ${r.hrp}');
  }
  return bytesToHex(r.data);
}

/// HRP for a post-quantum root secret, matching the PWA's `nip19.encodeBytes('nympq', ...)`.
const String nymPqHrp = 'nympq';

String encodeNymPq(Uint8List root) => _encode(nymPqHrp, root);

/// Decodes `nympq1…`; throws on a wrong HRP or bad checksum.
Uint8List decodeNymPq(String code) {
  final r = _decode(code.trim());
  if (r.hrp != nymPqHrp) {
    throw FormatException('Expected $nymPqHrp, got ${r.hrp}');
  }
  return r.data;
}

enum NostrRefKind { event, profile, addr }

/// A decoded NIP-19 reference or a bare 64-hex event id.
class NostrRef {
  const NostrRef({
    required this.kind,
    this.id = '',
    this.pubkey = '',
    this.eventKind,
    this.identifier = '',
    this.relays = const [],
  });

  final NostrRefKind kind;

  final String id;

  /// Author (nevent), subject (npub/nprofile) or addressable author (naddr).
  final String pubkey;

  /// Kind hint from nevent, or naddr's required kind.
  final int? eventKind;

  /// naddr's `d` tag.
  final String identifier;

  final List<String> relays;

  String get key => switch (kind) {
        NostrRefKind.event => 'e:$id',
        NostrRefKind.profile => 'p:$pubkey',
        NostrRefKind.addr => 'a:$eventKind:$pubkey:$identifier',
      };
}

List<({int type, Uint8List value})> _tlv(Uint8List data) {
  final out = <({int type, Uint8List value})>[];
  var i = 0;
  while (i + 2 <= data.length) {
    final type = data[i];
    final len = data[i + 1];
    final start = i + 2;
    if (start + len > data.length) break;
    out.add((type: type, value: data.sublist(start, start + len)));
    i = start + len;
  }
  return out;
}

int _int32(Uint8List b) {
  var v = 0;
  for (final byte in b) {
    v = (v << 8) | byte;
  }
  return v;
}

/// Decodes nevent, note, naddr, npub, nprofile or bare hex; null otherwise, including nsec.
NostrRef? decodeNostrRef(String token) {
  var raw = token.trim();
  if (raw.toLowerCase().startsWith('nostr:')) raw = raw.substring(6);
  if (raw.isEmpty) return null;
  if (RegExp(r'^[0-9a-f]{64}$', caseSensitive: false).hasMatch(raw)) {
    return NostrRef(kind: NostrRefKind.event, id: raw.toLowerCase());
  }
  ({String hrp, Uint8List data}) r;
  try {
    r = _decode(raw);
  } catch (_) {
    return null;
  }
  try {
    switch (r.hrp) {
      case 'note':
        if (r.data.length != 32) return null;
        return NostrRef(kind: NostrRefKind.event, id: bytesToHex(r.data));
      case 'npub':
        if (r.data.length != 32) return null;
        return NostrRef(kind: NostrRefKind.profile, pubkey: bytesToHex(r.data));
      case 'nevent':
        var id = '';
        var author = '';
        int? kind;
        final relays = <String>[];
        for (final rec in _tlv(r.data)) {
          switch (rec.type) {
            case 0 when rec.value.length == 32:
              id = bytesToHex(rec.value);
            case 1:
              relays.add(String.fromCharCodes(rec.value));
            case 2 when rec.value.length == 32:
              author = bytesToHex(rec.value);
            case 3 when rec.value.length == 4:
              kind = _int32(rec.value);
          }
        }
        if (id.isEmpty) return null;
        return NostrRef(
            kind: NostrRefKind.event,
            id: id,
            pubkey: author,
            eventKind: kind,
            relays: relays);
      case 'nprofile':
        var pubkey = '';
        final relays = <String>[];
        for (final rec in _tlv(r.data)) {
          if (rec.type == 0 && rec.value.length == 32) {
            pubkey = bytesToHex(rec.value);
          } else if (rec.type == 1) {
            relays.add(String.fromCharCodes(rec.value));
          }
        }
        if (pubkey.isEmpty) return null;
        return NostrRef(
            kind: NostrRefKind.profile, pubkey: pubkey, relays: relays);
      case 'naddr':
        var identifier = '';
        var pubkey = '';
        int? kind;
        final relays = <String>[];
        for (final rec in _tlv(r.data)) {
          switch (rec.type) {
            case 0:
              identifier = String.fromCharCodes(rec.value);
            case 1:
              relays.add(String.fromCharCodes(rec.value));
            case 2 when rec.value.length == 32:
              pubkey = bytesToHex(rec.value);
            case 3 when rec.value.length == 4:
              kind = _int32(rec.value);
          }
        }
        if (pubkey.isEmpty || kind == null) return null;
        return NostrRef(
            kind: NostrRefKind.addr,
            pubkey: pubkey,
            eventKind: kind,
            identifier: identifier,
            relays: relays);
      default:
        return null;
    }
  } catch (_) {
    return null;
  }
}

/// Encodes an `nevent` (TLV 0 id, 1 relays, 2 author); returns [hexId] unchanged if it is not one.
String encodeNevent(String hexId,
    {String author = '', List<String> relays = const [], int? kind}) {
  if (!RegExp(r'^[0-9a-f]{64}$', caseSensitive: false).hasMatch(hexId)) {
    return '';
  }
  final data = <int>[];
  void tlv(int type, List<int> value) {
    data
      ..add(type)
      ..add(value.length)
      ..addAll(value);
  }

  tlv(0, hexToBytes(hexId.toLowerCase()));
  for (final relay in relays.take(3)) {
    tlv(1, relay.codeUnits);
  }
  if (RegExp(r'^[0-9a-f]{64}$', caseSensitive: false).hasMatch(author)) {
    tlv(2, hexToBytes(author.toLowerCase()));
  }
  if (kind != null && kind >= 0 && kind <= 0xffffffff) {
    tlv(3, [(kind >> 24) & 0xff, (kind >> 16) & 0xff, (kind >> 8) & 0xff, kind & 0xff]);
  }
  return _encode('nevent', data);
}
