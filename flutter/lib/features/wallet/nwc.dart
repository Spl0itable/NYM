import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../../core/crypto/keys.dart';
import '../../core/crypto/nip44.dart' as nip44;
import '../../core/crypto/schnorr.dart' as schnorr;
import '../../models/nostr_event.dart';
import '../zaps/ln_invoice.dart';

class NwcError implements Exception {
  const NwcError(this.code, [this.reason = '']);

  final String code;
  final String reason;

  @override
  String toString() => 'NwcError($code)';
}

final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');

bool _relayOk(String raw) {
  final u = Uri.tryParse(raw);
  if (u == null || u.host.isEmpty || u.userInfo.isNotEmpty) return false;
  return u.scheme == 'wss' ||
      (u.scheme == 'ws' &&
          (u.host.endsWith('.onion') ||
              u.host == 'localhost' ||
              u.host == '127.0.0.1'));
}

class NwcLink {
  const NwcLink({
    required this.wallet,
    required this.secret,
    required this.relays,
    this.lud16 = '',
  });

  static const int relaysMax = 4;

  static final RegExp _shape = RegExp(
    r'^nostr\+?walletconnect:(?://)?([0-9a-f]{64})/?\?([^#\s]+)$',
    caseSensitive: false,
  );
  static final RegExp _address = RegExp(
    r'^[^\s@]{1,64}@[a-z0-9.-]{1,190}$',
    caseSensitive: false,
  );

  final String wallet;
  final String secret;
  final List<String> relays;
  final String lud16;

  static NwcLink? parse(String? raw) {
    final m = _shape.firstMatch((raw ?? '').trim());
    if (m == null) return null;
    try {
      final q = Uri(query: m[2]).queryParametersAll;
      final wallet = m[1]!.toLowerCase();
      final secret = (q['secret']?.first ?? '').toLowerCase();
      final relays = {
        for (final r in q['relay'] ?? const <String>[]) r.trim(),
      }.where(_relayOk).take(relaysMax).toList();
      if (!_hex64.hasMatch(secret) || relays.isEmpty) return null;
      if (BigInt.parse(secret, radix: 16) == BigInt.zero) return null;
      if (getPublicKeyHex(hexToBytes(secret)) == wallet) return null;
      final lud16 = (q['lud16']?.first ?? '').trim();
      return NwcLink(
        wallet: wallet,
        secret: secret,
        relays: relays,
        lud16: _address.hasMatch(lud16) ? lud16 : '',
      );
    } catch (_) {
      return null;
    }
  }
}

Uint8List _cbc(bool encrypt, Uint8List key, Uint8List iv, Uint8List data) =>
    (PaddedBlockCipherImpl(PKCS7Padding(), CBCBlockCipher(AESEngine()))..init(
          encrypt,
          PaddedBlockCipherParameters<ParametersWithIV<KeyParameter>, Null>(
            ParametersWithIV(KeyParameter(key), iv),
            null,
          ),
        ))
        .process(data);

String nip04Encrypt(String text, Uint8List privkey, String pubkey) {
  final iv = randomBytes(16);
  final out = _cbc(
    true,
    nip44.ecdhSharedX(privkey, pubkey),
    iv,
    Uint8List.fromList(utf8.encode(text)),
  );
  return '${base64.encode(out)}?iv=${base64.encode(iv)}';
}

String nip04Decrypt(String payload, Uint8List privkey, String pubkey) {
  final parts = payload.split('?iv=');
  return utf8.decode(
    _cbc(
      false,
      nip44.ecdhSharedX(privkey, pubkey),
      base64.decode(parts[1]),
      base64.decode(parts[0]),
    ),
  );
}

class _Conn {
  _Conn(this.channel);

  final WebSocketChannel channel;
  final String sub = 'nwc${Random.secure().nextInt(1 << 32).toRadixString(36)}';
  final Completer<void> known = Completer<void>();

  void settle() {
    if (!known.isCompleted) known.complete();
  }

  void send(Object frame) => channel.sink.add(jsonEncode(frame));
}

class _Ask {
  _Ask(this.method, this.conn, this.v2);

  final String method;
  final _Conn conn;
  final bool v2;
  final Completer<Map<String, dynamic>> done =
      Completer<Map<String, dynamic>>();
}

typedef NwcDial = WebSocketChannel Function(Uri url);

class NwcClient {
  NwcClient(this.link, {required this.dial, this.route})
    : _key = hexToBytes(link.secret) {
    _pubkey = getPublicKeyHex(_key);
  }

  static const int _infoKind = 13194;
  static const int _requestKind = 23194;
  static const int _responseKind = 23195;
  static const Duration _openWait = Duration(seconds: 8);
  static const Duration _infoWait = Duration(seconds: 4);
  static const Duration _askWait = Duration(seconds: 20);
  static const Duration _payWait = Duration(seconds: 60);
  static const Duration _idleWait = Duration(seconds: 60);

  static const Map<String, String> _codes = {
    'INSUFFICIENT_BALANCE': 'short',
    'QUOTA_EXCEEDED': 'quota',
    'RESTRICTED': 'refused',
    'UNAUTHORIZED': 'unlinked',
    'RATE_LIMITED': 'slow',
    'NOT_IMPLEMENTED': 'cannot',
    'UNSUPPORTED_ENCRYPTION': 'cannot',
    'PAYMENT_FAILED': 'failed',
  };

  final NwcLink link;
  final NwcDial dial;
  final String Function(String relay)? route;
  final Uint8List _key;
  late final String _pubkey;
  final Map<String, _Ask> _waiting = {};
  _Conn? _conn;
  Future<_Conn>? _dialing;
  ({Set<String> methods, bool v2})? _info;
  Timer? _idle;

  Future<_Conn> _open(String url) async {
    final WebSocketChannel ch;
    try {
      ch = dial(Uri.parse(url));
    } catch (_) {
      throw const NwcError('net');
    }
    final c = _Conn(ch);
    ch.stream.listen(
      (e) {
        if (e is String) _heard(c, e);
      },
      onError: (_) {},
      onDone: () => _lost(c),
      cancelOnError: false,
    );
    try {
      await ch.ready.timeout(_openWait);
    } catch (_) {
      unawaited(_shut(ch));
      throw const NwcError('net');
    }
    return c;
  }

  static Future<void> _shut(WebSocketChannel ch) async {
    try {
      await ch.sink.close();
    } catch (_) {}
  }

  Future<_Conn> _connect() async {
    for (final relay in link.relays) {
      for (final url in {route?.call(relay) ?? relay, relay}) {
        final _Conn c;
        try {
          c = await _open(url);
        } on NwcError {
          continue;
        }
        _conn = c;
        c.send([
          'REQ',
          c.sub,
          {
            'kinds': [_responseKind],
            'authors': [link.wallet],
            '#p': [_pubkey],
            'since': DateTime.now().millisecondsSinceEpoch ~/ 1000 - 30,
          },
        ]);
        if (_info == null) {
          c.send([
            'REQ',
            '${c.sub}i',
            {
              'kinds': [_infoKind],
              'authors': [link.wallet],
              'limit': 1,
            },
          ]);
          await c.known.future.timeout(_infoWait, onTimeout: () {});
          if (!identical(_conn, c)) continue;
        }
        return c;
      }
    }
    throw const NwcError('net');
  }

  Future<_Conn> _ready() async {
    final c = _conn;
    if (c != null && c.channel.closeCode == null) return c;
    return _dialing ??= _connect().whenComplete(() => _dialing = null);
  }

  void _lost(_Conn c) {
    c.settle();
    if (!identical(_conn, c)) return;
    _conn = null;
    for (final id in _waiting.keys.toList()) {
      if (identical(_waiting[id]!.conn, c)) {
        _waiting.remove(id)!.done.completeError(const NwcError('lost'));
      }
    }
  }

  void _heard(_Conn c, String raw) {
    try {
      final m = jsonDecode(raw);
      if (m is! List || m.length < 2) return;
      if (m[0] == 'EOSE' && m[1] == '${c.sub}i') return c.settle();
      if (m[0] == 'OK' && m.length > 2 && m[2] == false) {
        _waiting
            .remove(m[1])
            ?.done
            .completeError(NwcError('net', m.length > 3 ? '${m[3]}' : ''));
        return;
      }
      if (m[0] != 'EVENT' || m.length < 3 || m[2] is! Map) return;
      final ev = NostrEvent.fromJson(Map<String, dynamic>.from(m[2] as Map));
      if (ev.pubkey != link.wallet) return;
      String? tag(String name) => ev.tags
          .where((t) => t.length > 1 && t[0] == name)
          .map((t) => t[1])
          .firstOrNull;
      if (ev.kind == _infoKind) {
        if (!schnorr.verifyEvent(ev)) return;
        final space = RegExp(r'\s+');
        _info = (
          methods: ev.content.split(space).where((x) => x.isNotEmpty).toSet(),
          v2: (tag('encryption') ?? '').split(space).contains('nip44_v2'),
        );
        return c.settle();
      }
      if (ev.kind != _responseKind) return;
      final about = tag('e');
      final w = _waiting[about];
      if (w == null || !schnorr.verifyEvent(ev)) return;
      final r = jsonDecode(_unseal(ev.content, w.v2));
      if (r is! Map) return;
      final type = r['result_type'];
      if (type != null && type != w.method) return;
      _waiting.remove(about);
      final error = r['error'];
      if (error is Map) {
        final reason = '${error['message'] ?? ''}';
        w.done.completeError(
          NwcError(
            _codes[error['code']] ?? 'failed',
            reason.length > 200 ? reason.substring(0, 200) : reason,
          ),
        );
      } else {
        final result = r['result'];
        w.done.complete(
          result is Map ? Map<String, dynamic>.from(result) : {},
        );
      }
    } catch (_) {}
  }

  String _seal(String text, bool v2) => v2
      ? nip44.encrypt(text, nip44.getConversationKey(_key, link.wallet))
      : nip04Encrypt(text, _key, link.wallet);

  String _unseal(String text, bool v2) => v2
      ? nip44.decrypt(text, nip44.getConversationKey(_key, link.wallet))
      : nip04Decrypt(text, _key, link.wallet);

  Future<Map<String, dynamic>> ask(
    String method, [
    Map<String, dynamic> params = const {},
    Duration wait = _askWait,
  ]) async {
    final c = await _ready();
    final info = _info;
    if (info != null &&
        info.methods.isNotEmpty &&
        !info.methods.contains(method)) {
      _rest();
      throw const NwcError('cannot');
    }
    final v2 = info?.v2 ?? false;
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final ev = schnorr.finalizeEvent(
      UnsignedEvent(
        pubkey: _pubkey,
        createdAt: now,
        kind: _requestKind,
        tags: [
          ['p', link.wallet],
          ['expiration', '${now + wait.inSeconds}'],
          if (v2) ['encryption', 'nip44_v2'],
        ],
        content: _seal(jsonEncode({'method': method, 'params': params}), v2),
      ),
      _key,
    );
    _idle?.cancel();
    final w = _waiting[ev.id] = _Ask(method, c, v2);
    try {
      c.send(['EVENT', ev.toJson()]);
    } catch (_) {
      _waiting.remove(ev.id);
      throw const NwcError('net');
    }
    try {
      return await w.done.future.timeout(
        wait,
        onTimeout: () => throw const NwcError('late'),
      );
    } finally {
      _waiting.remove(ev.id);
      _rest();
    }
  }

  void _rest() {
    _idle?.cancel();
    _idle = Timer(_idleWait, () {
      if (_waiting.isEmpty) close();
    });
  }

  void close() {
    _idle?.cancel();
    final c = _conn;
    if (c == null) return;
    _lost(c);
    unawaited(_shut(c.channel));
  }

  Future<int> balance() async {
    final n = (await ask('get_balance'))['balance'];
    if (n is! num || !n.isFinite || n < 0) throw const NwcError('failed');
    return n ~/ 1000;
  }

  static final RegExp _odd = RegExp(
    '[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]',
  );

  Future<String> name() async {
    try {
      final s = '${(await ask('get_info'))['alias'] ?? ''}'
          .replaceAll(_odd, '')
          .trim();
      return String.fromCharCodes(s.runes.take(40));
    } on NwcError catch (e) {
      if (e.code == 'cannot' || e.code == 'refused') return '';
      rethrow;
    }
  }

  Future<bool> pay(String pr) async {
    try {
      await ask('pay_invoice', {'invoice': pr}, _payWait);
      return true;
    } on NwcError catch (e) {
      if (e.code != 'late' && e.code != 'lost') rethrow;
      return settled(pr);
    }
  }

  Future<bool> settled(String pr) async {
    try {
      final r = await ask('lookup_invoice', {'invoice': pr});
      final state = r['state'];
      if (state != null) return state == 'settled';
      final at = r['settled_at'];
      return at is num && at > 0;
    } catch (_) {
      return false;
    }
  }

  Future<String> invoice(int sats, [String note = '']) async {
    final r = await ask('make_invoice', {
      'amount': sats * 1000,
      'description': note,
    });
    final inv = decodeLnInvoice('${r['invoice'] ?? ''}');
    if (inv == null || inv.sats != sats) throw const NwcError('failed');
    return inv.pr;
  }
}
