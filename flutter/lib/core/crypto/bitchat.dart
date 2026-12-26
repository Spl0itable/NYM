import 'dart:convert';
import 'dart:io' show RawZLibFilter;
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:pointycastle/ecc/curves/secp256k1.dart';
import 'package:pointycastle/macs/hmac.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:pointycastle/api.dart' show KeyParameter;

import '../../services/mesh/protocol/bitchat_packet.dart' as mesh;
import '../utils/nick_parse.dart' show lineQuote;
import 'keys.dart';

/// bitchat transport: HKDF(compressed shared point, info "nip44-v2") key, XChaCha20-Poly1305, `v2:<base64url>`.

final _secp = ECCurve_secp256k1();
final _xchacha = Xchacha20.poly1305Aead();

Uint8List _hmacSha256(Uint8List key, Uint8List data) {
  final mac = HMac(SHA256Digest(), 64)..init(KeyParameter(key));
  return mac.process(data);
}

Uint8List _hkdfExtract(Uint8List salt, Uint8List ikm) => _hmacSha256(salt, ikm);

Uint8List _hkdfExpand(Uint8List prk, Uint8List info, int length) {
  const hashLen = 32;
  final n = (length + hashLen - 1) ~/ hashLen;
  final okm = Uint8List(n * hashLen);
  var prev = Uint8List(0);
  var pos = 0;
  for (var i = 1; i <= n; i++) {
    final input = Uint8List(prev.length + info.length + 1)
      ..setRange(0, prev.length, prev)
      ..setRange(prev.length, prev.length + info.length, info)
      ..[prev.length + info.length] = i;
    prev = _hmacSha256(prk, input);
    okm.setRange(pos, pos + hashLen, prev);
    pos += hashLen;
  }
  return okm.sublist(0, length);
}

/// 33-byte compressed `sk * lift(pubkeyHex)` with [parityPrefix] '02' or '03'.
Uint8List _sharedPointCompressed(
    Uint8List sk, String pubkeyHex, String parityPrefix) {
  final compressed = hexToBytes('$parityPrefix${pubkeyHex.padLeft(64, '0')}');
  final point = _secp.curve.decodePoint(compressed);
  if (point == null) {
    throw FormatException('Invalid public key: $pubkeyHex');
  }
  final d = _bytesToBigInt(sk);
  final shared = (point * d)!;
  return Uint8List.fromList(shared.getEncoded(true));
}

Uint8List _deriveKey(Uint8List sharedPoint) {
  final prk = _hkdfExtract(Uint8List(0), sharedPoint);
  return _hkdfExpand(
    prk,
    Uint8List.fromList(utf8.encode('nip44-v2')),
    32,
  );
}

String _b64UrlNoPad(Uint8List bytes) {
  return base64
      .encode(bytes)
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
}

Uint8List _b64UrlDecode(String s) {
  var t = s.replaceAll('-', '+').replaceAll('_', '/');
  while (t.length % 4 != 0) {
    t += '=';
  }
  return base64.decode(t);
}

Future<String> encryptBitchat(
    String plaintext, Uint8List sk, String recipientPub) async {
  final sharedPoint = _sharedPointCompressed(sk, recipientPub, '02');
  final key = _deriveKey(sharedPoint);
  final nonce = randomBytes(24);
  final secretBox = await _xchacha.encrypt(
    utf8.encode(plaintext),
    secretKey: SecretKey(key),
    nonce: nonce,
  );
  // nonce || ciphertext || mac, matching the JS layout.
  final payload = secretBox.concatenation();
  return 'v2:${_b64UrlNoPad(payload)}';
}

/// Decrypts a `v2:` payload, trying both even and odd lifts of [senderPub] as the PWA does.
Future<String> decryptBitchat(
    String content, String senderPub, Uint8List sk) async {
  var c = content;
  if (c.startsWith('v2:')) c = c.substring(3);
  final payload = _b64UrlDecode(c);
  if (payload.length < 24 + 16) {
    throw FormatException('bitchat payload too short');
  }
  final secretBox = SecretBox.fromConcatenation(
    payload,
    nonceLength: 24,
    macLength: 16,
  );
  for (final prefix in const ['02', '03']) {
    try {
      final sharedPoint = _sharedPointCompressed(sk, senderPub, prefix);
      final key = _deriveKey(sharedPoint);
      final clear = await _xchacha.decrypt(
        secretBox,
        secretKey: SecretKey(key),
      );
      return utf8.decode(clear);
    } catch (_) {
      // Try the next parity.
    }
  }
  throw FormatException('bitchat decrypt failed');
}

BigInt _bytesToBigInt(Uint8List bytes) {
  var r = BigInt.zero;
  for (final b in bytes) {
    r = (r << 8) | BigInt.from(b);
  }
  return r;
}

/// Decoded `bitchat1:` NoisePayload: a private message's text and UUID, or a receipt's message id.
class BitchatPacket {
  const BitchatPacket({required this.type, this.content, this.messageId});

  final int type;
  final String? content;
  final String? messageId;

  bool get isPrivateMessage => type == privateMessage;

  static const int privateMessage = 0x01;
  static const int readReceipt = 0x02;
  static const int delivered = 0x03;
}

/// True for a `bitchat1:` envelope, which must be decoded rather than shown raw.
bool isBitchatPacket(String content) => content.startsWith('bitchat1:');

BitchatPacket? decodeBitchatPacket(String content) {
  if (!isBitchatPacket(content)) return null;
  Uint8List bytes;
  try {
    bytes = _b64UrlDecode(content.substring(9));
  } catch (_) {
    return null;
  }
  if (!_compressionWithinCaps(bytes)) return null;
  final packet = mesh.BinaryProtocol.decode(bytes);
  if (packet == null || packet.type != _noiseEncrypted) return null;
  return parseBitchatPayload(packet.payload);
}

const int _noiseEncrypted = 0x11;
const int _maxInflated = 64 * 1024;
const int _maxInflateRatio = 32;

bool _compressionWithinCaps(Uint8List b) {
  if (b.length < 14) return false;
  final version = b[0];
  if (version != 1 && version != 2) return false;
  final flags = b[11];
  if (flags & 0x04 == 0) return true;
  final v2 = version >= 2;
  final header = v2 ? 16 : 14;
  if (b.length < header) return false;
  final payloadLength = v2
      ? (b[12] << 24) | (b[13] << 16) | (b[14] << 8) | b[15]
      : (b[12] << 8) | b[13];
  var offset = header + 8 + ((flags & 0x01) != 0 ? 8 : 0);
  if (v2 && (flags & 0x08) != 0) {
    if (b.length <= offset) return false;
    offset += 1 + b[offset] * 8;
  }
  final lenField = v2 ? 4 : 2;
  if (b.length < offset + lenField || payloadLength <= lenField) return false;
  final original = v2
      ? (b[offset] << 24) | (b[offset + 1] << 16) | (b[offset + 2] << 8) | b[offset + 3]
      : (b[offset] << 8) | b[offset + 1];
  final compressed = payloadLength - lenField;
  if (!(original > 0 &&
      compressed < original &&
      original <= _maxInflated &&
      original <= _maxInflateRatio * compressed)) {
    return false;
  }
  final start = offset + lenField;
  if (b.length < start + compressed) return false;
  return _inflatesTo(Uint8List.sublistView(b, start, start + compressed), original);
}

bool _inflatesTo(Uint8List data, int size) {
  final filter = RawZLibFilter.inflateFilter(raw: true);
  var total = 0;
  bool drain({bool end = false}) {
    while (true) {
      final out = filter.processed(flush: false, end: end);
      if (out == null) return true;
      total += out.length;
      if (total > size) return false;
    }
  }

  try {
    for (var i = 0; i < data.length; i += 1024) {
      final stop = i + 1024 < data.length ? i + 1024 : data.length;
      filter.process(data, i, stop);
      if (!drain()) return false;
    }
    if (!drain(end: true)) return false;
  } catch (_) {
    return false;
  }
  return total == size;
}

BitchatPacket? parseBitchatPayload(Uint8List payload) {
  if (payload.isEmpty) return null;
  final type = payload[0];
  final body = Uint8List.sublistView(payload, 1);
  if (type == BitchatPacket.readReceipt || type == BitchatPacket.delivered) {
    return BitchatPacket(type: type, content: null, messageId: _receiptId(body));
  }
  if (type != BitchatPacket.privateMessage) {
    return BitchatPacket(type: type, content: null, messageId: null);
  }
  return _parsePm(body);
}

const int _maxExtendedContent = 16000;
const String _mediaPrefix = '[bitchat-media:v1:';
const String kBitchatMediaPlaceholder =
    "[Bitchat photo or voice note. Nymchat can't open it.]";

bool isBitchatMediaMarker(String content) {
  final t = content.trim();
  return t.length > _mediaPrefix.length &&
      t.startsWith(_mediaPrefix) &&
      t.endsWith(']');
}

const int kBitchatMediaPlainMax = 2 * 1024 * 1024;
const int kBitchatMediaGcmOverhead = 28;

class BitchatMedia {
  const BitchatMedia({
    required this.url,
    required this.key,
    required this.cipherHash,
    required this.plainHash,
    required this.mime,
    required this.size,
    required this.kind,
  });

  final String url;
  final String key;
  final String cipherHash;
  final String plainHash;
  final String mime;
  final int size;
  final String kind;
}

final RegExp _bcMediaMime =
    RegExp(r'^(image/(jpeg|jpg|png|webp|gif)|audio/[a-z0-9.+-]{1,40})$');
final RegExp _bcHex64 = RegExp(r'^[0-9a-fA-F]{64}$');
final RegExp _bcPayload = RegExp(r'^[A-Za-z0-9_+/-]+$');
final RegExp _bcUrlBad = RegExp(r'[\s#<>"]');
final RegExp _bcLocalHost =
    RegExp(r'\.(local|localhost|internal|lan|home|arpa)$');

Uint8List? _bcB64Decode(String s) {
  try {
    final t = s.replaceAll('+', '-').replaceAll('/', '_');
    return Uint8List.fromList(base64Url.decode(base64Url.normalize(t)));
  } catch (_) {
    return null;
  }
}

bool _bcMediaUrlOk(String u) {
  if (u.isEmpty || u.length > 1024 || _bcUrlBad.hasMatch(u)) return false;
  final uri = Uri.tryParse(u);
  if (uri == null || uri.scheme != 'https' || uri.userInfo.isNotEmpty) {
    return false;
  }
  final host = uri.host.toLowerCase();
  if (host.isEmpty || !host.contains('.') || host.endsWith('.')) return false;
  if (host.contains(':') || RegExp(r'^[0-9.]+$').hasMatch(host)) return false;
  if (host == 'localhost' || _bcLocalHost.hasMatch(host)) return false;
  return true;
}

BitchatMedia? parseBitchatMediaMarker(String content) {
  if (!isBitchatMediaMarker(content)) return null;
  final t = content.trim();
  final payload = t.substring(_mediaPrefix.length, t.length - 1);
  if (payload.isEmpty || !_bcPayload.hasMatch(payload)) return null;
  final raw = _bcB64Decode(payload);
  if (raw == null) return null;
  final json = _strictUtf8(raw, 0, raw.length);
  if (json == null) return null;
  Object? d;
  try {
    d = jsonDecode(json);
  } catch (_) {
    return null;
  }
  if (d is! Map || d['v'] != 1) return null;
  final u = d['u'], k = d['k'], h = d['h'], p = d['p'], m = d['m'], n = d['n'];
  final s = d['s'];
  if (u is! String || k is! String || h is! String || p is! String) return null;
  if (m is! String || n is! String || s is! int) return null;
  if (s <= 0 || s > kBitchatMediaPlainMax) return null;
  if (!_bcMediaUrlOk(u) || !_bcHex64.hasMatch(h) || !_bcHex64.hasMatch(p)) {
    return null;
  }
  final key = _bcB64Decode(k);
  if (key == null || key.length != 32) return null;
  final keyB64 = base64Url.encode(key).replaceAll('=', '');
  key.fillRange(0, key.length, 0);
  final mime = m.trim().toLowerCase();
  if (!_bcMediaMime.hasMatch(mime)) return null;
  return BitchatMedia(
    url: u,
    key: keyB64,
    cipherHash: h.toLowerCase(),
    plainHash: p.toLowerCase(),
    mime: mime,
    size: s,
    kind: mime.startsWith('image/') ? 'photo' : 'voice',
  );
}

BitchatPacket? _parsePm(Uint8List body) {
  var pos = 0;
  final end = body.length;
  String? content;
  String? messageId;
  while (end - pos >= 2) {
    final field = body[pos++];
    if (field != 0x00 && field != 0x01 && field != 0x02) return null;
    int len;
    if (field == 0x02) {
      if (end - pos < 2) return null;
      len = (body[pos] << 8) | body[pos + 1];
      pos += 2;
      if (len > _maxExtendedContent) return null;
    } else {
      len = body[pos++];
    }
    if (end - pos < len) return null;
    final value = _strictUtf8(body, pos, pos + len);
    pos += len;
    if (value == null) return null;
    if (field == 0x00) {
      if (messageId != null) return null;
      messageId = value;
    } else {
      if (content != null) return null;
      content = value;
    }
  }
  if (content == null) return null;
  return BitchatPacket(
      type: BitchatPacket.privateMessage, content: content, messageId: messageId);
}

String? _receiptId(Uint8List body) {
  if (body.isEmpty) return null;
  if (body[0] == 0x00 && body.length >= 2 && body.length == 2 + body[1]) {
    final id = _strictUtf8(body, 2, body.length);
    return (id == null || id.isEmpty) ? null : id;
  }
  final raw = _strictUtf8(body, 0, body.length);
  if (raw == null) return null;
  if (_looksLikeUuid(raw)) return raw;
  return RegExp(r'^[\x21-\x7e]{1,128}$').hasMatch(raw) ? raw : null;
}

String? _strictUtf8(Uint8List bytes, int start, int end) {
  if (start < 0 || end > bytes.length || start > end) return null;
  try {
    return utf8.decode(Uint8List.sublistView(bytes, start, end));
  } catch (_) {
    return null;
  }
}

final RegExp _favoriteControl = RegExp(r'^\[(UN)?FAVORITED\](:|$)');

bool isBitchatFavoriteControl(String content) =>
    _favoriteControl.hasMatch(content.trim());

Map<String, dynamic>? bitchatRumorAsNym(Map<String, dynamic> rumor) {
  final content = rumor['content'];
  if (content is! String || !isBitchatPacket(content)) return rumor;
  final packet = decodeBitchatPacket(content);
  if (packet == null) return null;
  final id = packet.messageId;
  if (packet.type == BitchatPacket.readReceipt ||
      packet.type == BitchatPacket.delivered) {
    if (id == null || id.isEmpty) return null;
    return {
      ...rumor,
      'kind': 69420,
      'content': '',
      'tags': [
        ['receipt', packet.type == BitchatPacket.readReceipt ? 'read' : 'delivered'],
        ['x', id],
      ],
    };
  }
  if (!packet.isPrivateMessage) return null;
  final next = Map<String, dynamic>.of(rumor);
  next['content'] = packet.content ?? '';
  if (id != null && id.isNotEmpty) {
    final tags = (rumor['tags'] as List?)
            ?.whereType<List>()
            .map((t) => t.map((e) => e.toString()).toList())
            .toList() ??
        <List<String>>[];
    if (!tags.any((t) => t.isNotEmpty && t[0] == 'x')) {
      next['tags'] = [
        ...tags,
        ['x', id],
      ];
    }
  }
  return next;
}

bool _looksLikeUuid(String s) =>
    RegExp(r'^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$',
            caseSensitive: false)
        .hasMatch(s);

/// bitchat caps a TLV value at 255 bytes (1-byte length), so long text is sent as several messages.
const int kBitchatMaxContentBytes = 255;

/// Splits [content] into bitchat-sized pieces without cutting a multi-byte character.
List<String> chunkBitchatContent(String content) {
  content = lineQuote(content, short: true);
  final bytes = utf8.encode(content);
  if (bytes.length <= kBitchatMaxContentBytes) return [content];
  final out = <String>[];
  var start = 0;
  while (start < bytes.length) {
    var end = start + kBitchatMaxContentBytes;
    if (end > bytes.length) end = bytes.length;
    while (end > start && end < bytes.length && (bytes[end] & 0xC0) == 0x80) {
      end--;
    }
    out.add(utf8.decode(bytes.sublist(start, end)));
    start = end;
  }
  return out;
}

({String content, String messageId}) encodeBitchatMessage(
  String content,
  String senderPubkey, {
  String? recipientPubkey,
  String? messageId,
  int? nowMs,
}) {
  final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
  final msgId = messageId ?? _uuidV4();
  final messageBytes = utf8.encode(content);
  final messageIdBytes = utf8.encode(msgId);

  // One-byte lengths only: bitchat drops any packet with an unknown (0x80-flagged) type.
  final tlv = <int>[];
  void pushTlv(int type, List<int> value) {
    if (value.length > 0xFF) {
      throw ArgumentError('bitchat TLV value over 255 bytes — chunk first');
    }
    tlv
      ..add(type)
      ..add(value.length);
    tlv.addAll(value);
  }

  pushTlv(0x00, messageIdBytes); // MESSAGE_ID
  pushTlv(0x01, messageBytes); // CONTENT

  final noisePayload = <int>[0x01, ...tlv]; // 0x01 = PRIVATE_MESSAGE

  final parts = <int>[
    0x01, // version 1
    0x11, // type = NOISE_ENCRYPTED
    0x07, // TTL 7
  ];

  // Timestamp: 8 bytes big-endian milliseconds.
  final ts = BigInt.from(now);
  for (var i = 7; i >= 0; i--) {
    parts.add(((ts >> (i * 8)) & BigInt.from(0xFF)).toInt());
  }

  final hasRecipient = recipientPubkey != null && recipientPubkey.isNotEmpty;
  parts.add(hasRecipient ? 0x01 : 0x00); // flags: 0x01 = HAS_RECIPIENT

  final payloadLen = noisePayload.length;
  parts
    ..add((payloadLen >> 8) & 0xFF)
    ..add(payloadLen & 0xFF);

  for (var i = 0; i < 8; i++) {
    parts.add(int.parse(senderPubkey.substring(i * 2, i * 2 + 2), radix: 16));
  }
  if (hasRecipient) {
    for (var i = 0; i < 8; i++) {
      parts.add(
          int.parse(recipientPubkey.substring(i * 2, i * 2 + 2), radix: 16));
    }
  }

  parts.addAll(noisePayload);

  _padPkcs7(parts);

  return (
    content: 'bitchat1:${_b64UrlNoPad(Uint8List.fromList(parts))}',
    messageId: msgId,
  );
}

void _padPkcs7(List<int> parts) {
  const blockSizes = [256, 512, 768, 1024, 1280, 1536, 1792, 2048];
  for (final size in blockSizes) {
    if (size >= parts.length) {
      final n = size - parts.length;
      if (n >= 1 && n <= 255) parts.addAll(List<int>.filled(n, n));
      return;
    }
  }
}

String encodeBitchatReceipt(
  int type,
  String messageId,
  String senderPubkey,
  String recipientPubkey, {
  int? nowMs,
}) {
  final now = BigInt.from(nowMs ?? DateTime.now().millisecondsSinceEpoch);
  final payload = <int>[type, ...utf8.encode(messageId)];
  final parts = <int>[0x01, 0x11, 0x07];
  for (var i = 7; i >= 0; i--) {
    parts.add(((now >> (i * 8)) & BigInt.from(0xFF)).toInt());
  }
  parts
    ..add(0x01)
    ..add((payload.length >> 8) & 0xFF)
    ..add(payload.length & 0xFF);
  for (var i = 0; i < 8; i++) {
    parts.add(int.parse(senderPubkey.substring(i * 2, i * 2 + 2), radix: 16));
  }
  for (var i = 0; i < 8; i++) {
    parts.add(int.parse(recipientPubkey.substring(i * 2, i * 2 + 2), radix: 16));
  }
  parts.addAll(payload);
  _padPkcs7(parts);
  return 'bitchat1:${_b64UrlNoPad(Uint8List.fromList(parts))}';
}

String _uuidV4() {
  final b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10
  String hex(int start, int end) {
    final sb = StringBuffer();
    for (var i = start; i < end; i++) {
      sb.write(b[i].toRadixString(16).padLeft(2, '0'));
    }
    return sb.toString();
  }

  return '${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}';
}
