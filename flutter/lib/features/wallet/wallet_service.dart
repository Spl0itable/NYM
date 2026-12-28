import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../services/api/api_config.dart';
import '../../services/relay/relay_connection.dart'
    show defaultRelayChannelFactory;
import '../../services/storage/secure_store.dart';
import '../../state/nostr_controller.dart';
import '../i18n/i18n.dart';
import 'nwc.dart';

const Map<String, String> kNwcErrors = {
  'net': "Couldn't reach your wallet. Check your connection and try again.",
  'late': "Your wallet didn't answer. Check that it is online and try again.",
  'lost': "Couldn't reach your wallet. Check your connection and try again.",
  'short': 'Not enough in your Lightning wallet.',
  'quota':
      'This is over the spending limit you set for this link in your wallet app.',
  'refused':
      "Your wallet doesn't let Nymchat do this. Change what the link may do in your wallet app.",
  'unlinked':
      'Your wallet no longer accepts this link. Make a new one and link it again.',
  'slow': 'Your wallet is busy. Try again in a moment.',
  'cannot': "Your wallet can't do this over the link.",
  'failed': "Your wallet couldn't do that. Try again.",
  'link': "This isn't a wallet link. It starts with nostr+walletconnect://",
};

const String kNwcUnsure =
    "Your wallet hasn't confirmed yet. The payment may still go through, so "
    'check your wallet before you pay again.';

String nwcErrorText(Object e) {
  if (e is! NwcError) return tr(kNwcErrors['failed']!);
  if (e.code == 'failed' && e.reason.isNotEmpty) {
    return tr('Your wallet refused: {reason}', {'reason': e.reason});
  }
  return tr(kNwcErrors[e.code] ?? kNwcErrors['failed']!);
}

class LinkedWallet {
  LinkedWallet(this.name, this.client);

  final String name;
  final NwcClient client;

  String get label => name.isEmpty ? tr('Lightning wallet') : name;
}

class WalletService extends ChangeNotifier {
  WalletService({
    required this.pubkey,
    Future<String?> Function(String key)? read,
    Future<void> Function(String key, String? value)? write,
    this.dial = defaultRelayChannelFactory,
    this.route,
    this.changed,
  }) : _read = read ?? SecureStore().get,
       _write = write ?? _secureWrite;

  static Future<void> _secureWrite(String key, String? value) =>
      value == null ? SecureStore().remove(key) : SecureStore().set(key, value);

  final String Function() pubkey;
  final Future<String?> Function(String key) _read;
  final Future<void> Function(String key, String? value) _write;
  final NwcDial dial;
  final String Function(String relay)? route;
  final void Function()? changed;

  String _owner = '';
  LinkedWallet? _wallet;
  Future<LinkedWallet?>? _loading;
  bool _closed = false;

  static const Duration _ahead = Duration(days: 1);

  Future<int> _next(String pk) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    final last = (await _row(pk))?.at ?? 0;
    return now > last ? now : last + 1;
  }

  static final RegExp _hex64 = RegExp(r'^[0-9a-f]{64}$');

  static String keyOf(String pubkey) => 'nym_nwc_$pubkey';

  LinkedWallet? get wallet => _owner == pubkey() ? _wallet : null;

  NwcClient _client(NwcLink link) => NwcClient(link, dial: dial, route: route);

  Future<LinkedWallet?> load() {
    final pk = pubkey();
    if (_closed || !_hex64.hasMatch(pk)) return Future.value();
    if (_owner == pk && _loading != null) return _loading!;
    _drop();
    _owner = pk;
    return _loading = _open(pk);
  }

  Future<LinkedWallet?> _open(String pk) async {
    try {
      final row = await _row(pk);
      if (row == null || _owner != pk || _closed) return null;
      final link = NwcLink.parse(row.uri);
      if (link == null) return null;
      _wallet = LinkedWallet(row.name, _client(link));
      notifyListeners();
      return _wallet;
    } catch (_) {
      return null;
    }
  }

  Future<({String uri, String name, int at})?> _row(String pk) async {
    try {
      final raw = await _read(keyOf(pk));
      if (raw == null) return null;
      final m = jsonDecode(raw) as Map;
      final at = m['at'];
      return (
        uri: '${m['uri'] ?? ''}',
        name: '${m['name'] ?? ''}',
        at: at is int && at > 0 ? at : 0,
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> _store(String pk, String uri, String name, int at) =>
      _write(keyOf(pk), jsonEncode({'uri': uri, 'name': name, 'at': at}));

  Future<Map<String, dynamic>?> syncPayload() async {
    final pk = pubkey();
    if (_closed || !_hex64.hasMatch(pk)) return null;
    final row = await _row(pk);
    if (row == null || row.at == 0 || pubkey() != pk) return null;
    return {'uri': row.uri, 'name': row.name, 'at': row.at};
  }

  Future<void> applySynced(Map<String, dynamic> got) async {
    final pk = pubkey();
    final at = got['at'];
    if (_closed ||
        !_hex64.hasMatch(pk) ||
        at is! int ||
        at <= 0 ||
        at > DateTime.now().add(_ahead).millisecondsSinceEpoch) {
      return;
    }
    final uri = '${got['uri'] ?? ''}';
    if (uri.isNotEmpty && NwcLink.parse(uri) == null) return;
    final mine = await _row(pk);
    if (_closed || pubkey() != pk || (mine != null && mine.at >= at)) return;
    if (uri.isEmpty && mine == null) return;
    final name = '${got['name'] ?? ''}';
    try {
      await _store(
        pk,
        uri,
        String.fromCharCodes(name.runes.take(40)),
        at,
      );
    } catch (_) {
      return;
    }
    if (_closed || pubkey() != pk) return;
    _drop();
    if (await load() == null && !_closed) notifyListeners();
  }

  Future<LinkedWallet> connect(String uri) async {
    final pk = pubkey();
    final link = NwcLink.parse(uri);
    if (link == null) throw const NwcError('link');
    final client = _client(link);
    final String name;
    try {
      name = await client.name();
    } catch (_) {
      client.close();
      rethrow;
    }
    if (_closed || pubkey() != pk || !_hex64.hasMatch(pk)) {
      client.close();
      throw const NwcError('failed');
    }
    try {
      await _store(pk, uri.trim(), name, await _next(pk));
    } catch (_) {
      client.close();
      throw const NwcError('failed');
    }
    _drop();
    _owner = pk;
    final w = _wallet = LinkedWallet(name, client);
    _loading = Future.value(w);
    notifyListeners();
    changed?.call();
    return w;
  }

  Future<void> disconnect() async {
    final pk = pubkey();
    _drop();
    _owner = pk;
    _loading = Future.value();
    await _store(pk, '', '', await _next(pk));
    if (_closed) return;
    notifyListeners();
    changed?.call();
  }

  void _drop() {
    _wallet?.client.close();
    _wallet = null;
    _loading = null;
  }

  static Future<void> forget(String pubkey) async {
    try {
      await SecureStore().remove(keyOf(pubkey));
    } catch (_) {}
  }

  @override
  void dispose() {
    _closed = true;
    _drop();
    super.dispose();
  }
}

final walletProvider = Provider<WalletService>((ref) {
  final s = WalletService(
    pubkey: () => ref.read(nostrControllerProvider).identity?.pubkey ?? '',
    route: (relay) {
      final u = Uri.parse(relay);
      return u.scheme != 'wss' ||
              u.host.endsWith('.onion') ||
              ref.read(nostrControllerProvider).isUserDirectMode
          ? relay
          : ApiConfig.singleRelayUrl(relay);
    },
    changed: () =>
        unawaited(ref.read(nostrControllerProvider).walletChanged()),
  );
  ref.onDispose(s.dispose);
  return s;
});
