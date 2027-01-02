import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;

import '../../core/constants/app_distribution.dart';
import '../../services/storage/secure_store.dart';
import '../../state/nostr_controller.dart';
import '../i18n/i18n.dart';
import '../toasts/toast_center.dart';
import '../toasts/toast_model.dart';
import 'ecash_service.dart';
import 'scruple_engine.dart';
import 'scruple_pocket.dart';
import 'scruple_token.dart';

const Map<String, String> kScrupleErrors = {
  'net': "Couldn't reach the mint. Check your connection and try again.",
  'mint': 'The mint refused: {reason}',
  'setup': 'Pick a mint first.',
  'address': "That isn't a mint address. It starts with https://",
  'amount': 'Enter an amount in XSL.',
  'least': 'The smallest amount is {n} XSL.',
  'most': 'The largest amount is {n} XSL.',
  'full': 'The pocket holds at most {cap} XSL. Cash some out first.',
  'short': 'Not enough in the pocket.',
  'shortNeed': 'Not enough in the pocket. This needs {need} XSL with the fee.',
  'have': 'This ecash is already in your pocket.',
  'spent': 'Someone already claimed this ecash.',
  'pending': "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
  'slow': "The mint hasn't confirmed yet. The money is safe, and Nymchat checks again by itself.",
  'moving':
      'Part of this money is on the move. Try again when it has arrived.',
  'retry': "That didn't go through. Try again.",
  'missing': "The mint doesn't know this ecash.",
  'network': 'This ecash belongs to another Scruple network.',
  'locked-token':
      'This ecash is locked to one key. Open it in the wallet it was made for.',
  'token': "This isn't valid ecash.",
  'badmint': 'The mint sent a wrong answer. Pick another mint.',
  'inuse': 'This mint still holds money or has something in progress.',
  'words': "These 24 words aren't right. Check the spelling and the order.",
  'notempty': 'Empty the pocket first. Restoring replaces it.',
  'storage':
      "This device couldn't save the pocket. Free some space and try again.",
  'locked':
      "The pocket can't be opened right now. Reopen Nymchat and try again.",
  'payout': 'Enter a Scruple address.',
  'exact': "You're offline and don't hold the right coins for that. You can send {n} XSL now.",
  'crash':
      "This device couldn't do the calculation. Reopen Nymchat and try again.",
};

const String kScrupleWorking =
    'Working on it. This can take 10 seconds or more.';

@visibleForTesting
bool? debugScrupleOn;

bool get kScrupleOn =>
    kEcashOn && (debugScrupleOn ?? (Platform.isAndroid || Platform.isIOS));

String xslText(int grains) => scrupleAmount(grains);

String xsl(int grains) => tr('{n} XSL', {'n': xslText(grains)});

String labelScruple(String text) => replaceScrupleTokens(
  text,
  (t, _) => '${tr('Scruple ecash')} · ${xsl(t.amount)}',
);

String scrupleErrorText(Object e) {
  if (e is! ScrupleError) return tr(kScrupleErrors['retry']!);
  switch (e.code) {
    case 'mint':
      return e.reason.isEmpty
          ? tr(kScrupleErrors['retry']!)
          : tr(kScrupleErrors['mint']!, {'reason': e.reason});
    case 'full':
      return tr(kScrupleErrors['full']!, {
        'cap': xslText(e.cap > 0 ? e.cap : kScrupleCap),
      });
    case 'short' when e.need > 0:
      return tr(kScrupleErrors['shortNeed']!, {'need': xslText(e.need)});
    case 'exact' || 'least' || 'most':
      return tr(kScrupleErrors[e.code]!, {'n': xslText(e.n)});
  }
  return tr(kScrupleErrors[e.code] ?? kScrupleErrors['retry']!);
}

const int _maxAnswer = 8 * 1024 * 1024;

Future<({int status, String body})> scrupleHttp(
  String url,
  String method,
  String? body,
  Future<void> stop,
) async {
  final uri = Uri.parse(url);
  if (!uri.isScheme('https')) throw const SocketException('scheme');
  final client = http.Client();
  unawaited(stop.then((_) => client.close(), onError: (_) => client.close()));
  try {
    final req = http.Request(method, uri)..followRedirects = false;
    if (body != null) {
      req.headers['Content-Type'] = 'application/json';
      req.body = body;
    }
    final res = await client.send(req);
    final out = BytesBuilder(copy: false);
    await for (final part in res.stream) {
      out.add(part);
      if (out.length > _maxAnswer) throw const SocketException('size');
    }
    return (
      status: res.statusCode,
      body: utf8.decode(out.takeBytes(), allowMalformed: true),
    );
  } finally {
    client.close();
  }
}

class ScrupleService extends ChangeNotifier {
  ScrupleService({
    required this.pubkey,
    ScrupleEngine? engine,
    Future<String?> Function(String key)? read,
    Future<void> Function(String key, String? value)? write,
    this.call = scrupleHttp,
    this.visible = _alwaysVisible,
    this.now,
    this.network = 'mainnet',
    this.mints = kScrupleMints,
    this.anyUrl = false,
  }) : _given = engine,
       _read = read ?? SecureStore().get,
       _write = write ?? _secureWrite;

  static Future<void> _secureWrite(String key, String? value) =>
      value == null ? SecureStore().remove(key) : SecureStore().set(key, value);

  static bool _alwaysVisible() => true;

  static const Duration _tick = Duration(seconds: 20);
  static const int _sentMs = 5 * 60 * 1000;

  final String Function() pubkey;
  final ScrupleEngine? _given;
  final Future<String?> Function(String key) _read;
  final Future<void> Function(String key, String? value) _write;
  final ScrupleHttp call;
  final bool Function() visible;
  final int Function()? now;
  final String network;
  final List<ScrupleMint> mints;
  final bool anyUrl;

  ScruplePocket? _pocket;
  NativeScrupleEngine? _own;
  String _owner = '';
  Timer? _timer;
  bool _closed = false;
  bool _syncing = false;
  int _lastSent = 0;
  Future<void> _writing = Future.value();
  void Function()? onWorking;
  Future<void> Function()? onTurn;
  void Function()? onZapsDue;

  static String keyOf(String pubkey) => 'nym_scruple_$pubkey';

  ScruplePocket? get pocket {
    final pk = pubkey();
    if (!kScrupleOn || _closed || !RegExp(r'^[0-9a-f]{64}$').hasMatch(pk)) {
      return null;
    }
    if (_pocket != null && _owner == pk) return _pocket;
    _owner = pk;
    final key = keyOf(pk);
    final p = ScruplePocket(
      engine: _given ?? (_own ??= NativeScrupleEngine()),
      load: () => _read(key),
      save: (json) {
        if (_closed) return Future.error(StateError('closed'));
        final next = _writing.then((_) => _write(key, json));
        _writing = next.then((_) {}, onError: (_) {});
        return next;
      },
      call: (url, method, body, stop) async {
        await _writing;
        return call(url, method, body, stop);
      },
      now: now,
      network: network,
      mints: mints,
      anyUrl: anyUrl,
      changed: () {
        if (_closed) return;
        notifyListeners();
        if (_pocket?.view().zapsDue ?? false) onZapsDue?.call();
      },
      working: () => onWorking?.call(),
    );
    _pocket = p;
    unawaited(p.open());
    return p;
  }

  ScrupleView get view => pocket?.view() ?? const ScrupleView();

  bool get ready => view.ready;

  ScrupleLook? look(ScrupleToken t) {
    try {
      return pocket?.look(t);
    } catch (_) {
      return null;
    }
  }

  void start() {
    if (!kScrupleOn || _closed || _timer != null) return;
    _timer = Timer.periodic(_tick, (_) => turn());
    turn();
  }

  Future<void> turn() async {
    final p = pocket;
    if (p == null || !visible()) return;
    await p.open();
    final t = DateTime.now().millisecondsSinceEpoch;
    if (p.busy || (view.sent.isNotEmpty && t - _lastSent > _sentMs)) {
      _lastSent = t;
      await sync();
    }
    try {
      await onTurn?.call();
    } catch (_) {}
  }

  Future<void> sync() async {
    final p = pocket;
    if (p == null || _syncing) return;
    final v = p.view();
    if (v.locked || (!v.ready && v.waiting.isEmpty)) return;
    _syncing = true;
    try {
      final got = await p.sync();
      if (got > 0 && !_closed) {
        showToast(
          tr('{amount} arrived in your Scruple pocket.', {'amount': xsl(got)}),
          kind: ToastKind.success,
        );
      }
    } catch (_) {
    } finally {
      _syncing = false;
    }
  }

  Future<String> leaveLine() async {
    final p = pocket;
    if (p == null) return '';
    try {
      await p.open().timeout(const Duration(seconds: 4));
    } catch (_) {}
    final held = p.view().worth;
    return held == 0
        ? ''
        : tr(
            'Your Scruple pocket holds {amount}. It is deleted too. Without its 24 words that money is lost.',
            {'amount': xsl(held)},
          );
  }

  Future<({bool ok, String code, String text})> claim(
    ScrupleToken t,
    bool trust,
  ) async {
    final p = pocket;
    if (p == null) {
      return (ok: false, code: 'locked', text: tr(kScrupleErrors['locked']!));
    }
    try {
      final r = await p.receive(t, trust: trust);
      if (r.waiting) {
        showToast(
          tr(
            "{amount} kept for when you're online. It isn't yours until the mint confirms it.",
            {'amount': xsl(t.amount)},
          ),
        );
      } else {
        showToast(
          tr('{amount} added to your Scruple pocket.', {
            'amount': xsl(r.got),
          }),
          kind: ToastKind.success,
        );
      }
      return (ok: true, code: '', text: '');
    } catch (e) {
      final text = scrupleErrorText(e);
      final code = e is ScrupleError ? e.code : '';
      if (code != 'unknown') showToast(text);
      return (ok: false, code: code, text: text);
    }
  }

  Future<void> close() async {
    _timer?.cancel();
    _timer = null;
    _closed = true;
    _own?.dispose();
    await _writing;
  }

  static Future<void> forget(String pubkey) async {
    try {
      await SecureStore().remove(keyOf(pubkey));
    } catch (_) {}
  }

  @override
  void dispose() {
    _timer?.cancel();
    _closed = true;
    _own?.dispose();
    super.dispose();
  }
}

final scrupleProvider = Provider<ScrupleService>((ref) {
  final s = ScrupleService(
    pubkey: () => ref.read(nostrControllerProvider).identity?.pubkey ?? '',
    visible: () {
      final s = WidgetsBinding.instance.lifecycleState;
      return s == null || s == AppLifecycleState.resumed;
    },
  );
  ref.onDispose(s.dispose);
  return s;
});

Future<String> pocketLeaveLine(WidgetRef ref) async {
  final lines = await Future.wait([
    ref.read(ecashProvider).leaveLine(),
    ref.read(scrupleProvider).leaveLine(),
  ]);
  return lines.where((l) => l.isNotEmpty).join(' ');
}
